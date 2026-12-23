import { allUsers, currentUser, db, getSetting, runAs } from './db.js';
import { describeDevice } from './devicemail.js';
import { mailReady, sendMail, SMTP_DEFAULTS } from './mailer.js';
import { alertSettings } from './monitor.js';
import { sendNtfy } from './ntfy.js';
import { HttpError, counted, logLine, text } from './util.js';

// Notification groups (Einstellungen → Meldungen): people and network devices. Whoever is in a group gets the messages
// about its devices by mail, whatever they have chosen for their own messages, and as a push message if they use ntfy.
// Admins still get every message through the channels they switched on; being in a group as well makes it one mail, not two.

const PREFIX = { ok: 'OK', warning: 'Warnung', test: 'Test' };
export const prefixOf = (level) => PREFIX[level] || 'Fehler';

// ---------- the groups ----------

const MAX_GROUPS = 100;

/** Map device id → ids of its groups */
export function groupsByDevice() {
  const out = new Map();
  for (const r of db.prepare('SELECT device_id, group_id FROM notify_group_devices ORDER BY group_id').all()) {
    out.set(r.device_id, [...(out.get(r.device_id) || []), r.group_id]);
  }
  return out;
}
export const groupsOf = (id) => db.prepare('SELECT group_id FROM notify_group_devices WHERE device_id = ? ORDER BY group_id').all(id).map((r) => r.group_id);

/** the names of the groups the signed-in person is in */
export function myGroups() {
  return db.prepare(`SELECT g.name FROM notify_groups g JOIN notify_group_users u ON u.group_id = g.id WHERE u.user_id = ? ORDER BY g.name COLLATE NOCASE`).all(currentUser().id).map((r) => r.name);
}

/** every group with the ids of its devices, and with `people` those of its users */
export function groupList({ people = false } = {}) {
  const collect = (sql) => {
    const map = new Map();
    for (const r of db.prepare(sql).all()) map.set(r.g, [...(map.get(r.g) || []), r.id]);
    return map;
  };
  const devices = collect('SELECT group_id AS g, device_id AS id FROM notify_group_devices');
  const users = people ? collect('SELECT group_id AS g, user_id AS id FROM notify_group_users') : null;
  return db.prepare('SELECT id, name FROM notify_groups ORDER BY name COLLATE NOCASE').all()
    .map((g) => ({ ...g, devices: devices.get(g.id) || [], ...(users && { users: users.get(g.id) || [] }) }));
}

const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0);
const needGroup = (id) => {
  const g = db.prepare('SELECT id, name FROM notify_groups WHERE id = ?').get(Number(id) || 0);
  if (!g) throw new HttpError(404, 'Diese Gruppe gibt es nicht mehr');
  return g;
};
/** checks the groups chosen for a device */
export const checkGroups = (v) => ids(v).map((id) => needGroup(id).id);

const LINKS = {
  devices: { table: 'notify_group_devices', column: 'device_id', of: 'net_devices' },
  users: { table: 'notify_group_users', column: 'user_id', of: 'users' },
};
// people and devices that were deleted in the meantime are left out
function link(kind, group, list) {
  const { table, column, of } = LINKS[kind];
  const add = db.prepare(`INSERT OR IGNORE INTO ${table} (group_id, ${column}) SELECT ?, id FROM ${of} WHERE id = ?`);
  return ids(list).reduce((n, id) => n + add.run(group, id).changes, 0);
}

/** a new group (id null) or changes to one; only what is in `body` changes */
export function saveGroup(id, body = {}) {
  if (id) needGroup(id);
  return db.transaction(() => {
    let group = Number(id);
    if (!id || 'name' in body) {
      const name = text(body.name, 60);
      if (!name) throw new HttpError(400, 'Bitte einen Namen angeben');
      const all = db.prepare('SELECT id, name FROM notify_groups').all();
      if (all.some((g) => g.id !== group && g.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, `Eine Gruppe „${name}“ gibt es schon`);
      if (!id && all.length >= MAX_GROUPS) throw new HttpError(400, 'Zu viele Gruppen');
      if (id) db.prepare('UPDATE notify_groups SET name = ? WHERE id = ?').run(name, group);
      else group = Number(db.prepare('INSERT INTO notify_groups (name) VALUES (?)').run(name).lastInsertRowid);
    }
    for (const kind of Object.keys(LINKS)) {
      if (!(kind in body)) continue;
      db.prepare(`DELETE FROM ${LINKS[kind].table} WHERE group_id = ?`).run(group);
      link(kind, group, body[kind]);
    }
    return group;
  })();
}
export const deleteGroup = (id) => db.prepare('DELETE FROM notify_groups WHERE id = ?').run(needGroup(id).id);

/** the groups of one device, already checked */
export function setDeviceGroups(device, groups) {
  db.transaction(() => {
    db.prepare('DELETE FROM notify_group_devices WHERE device_id = ?').run(device);
    for (const g of groups) link('devices', g, [device]);
  })();
}
/** several devices into a group or out of it; returns for how many that changed something */
export function moveDevices(group, devices, into) {
  const { id } = needGroup(group);
  const remove = db.prepare('DELETE FROM notify_group_devices WHERE group_id = ? AND device_id = ?');
  return db.transaction(() => (into ? link('devices', id, devices) : ids(devices).reduce((n, d) => n + remove.run(id, d).changes, 0)))();
}

// ---------- sending ----------

// who is in a group with one of these devices: Map user id → Map device id → [names of the groups]
function listeners(devices) {
  const out = new Map();
  const rows = db.prepare(`SELECT u.user_id, g.name FROM notify_group_devices d JOIN notify_groups g ON g.id = d.group_id
    JOIN notify_group_users u ON u.group_id = g.id WHERE d.device_id = ? ORDER BY g.name COLLATE NOCASE`);
  for (const device of devices) {
    for (const r of rows.all(device)) {
      if (!out.has(r.user_id)) out.set(r.user_id, new Map());
      const mine = out.get(r.user_id);
      mine.set(device, [...(mine.get(device) || []), r.name]);
    }
  }
  return out;
}
/** the names of the groups of a device */
export const groupNames = (device) => db.prepare('SELECT g.name FROM notify_groups g JOIN notify_group_devices d ON d.group_id = g.id WHERE d.device_id = ? ORDER BY g.name COLLATE NOCASE').all(device).map((r) => r.name);
const groupText = (names) => `${names.length > 1 ? 'Gruppen' : 'Gruppe'} ${names.join(', ')}`;

const ownAddress = () => getSetting('smtp', SMTP_DEFAULTS).to;

// one mail about one or more devices; `groups`: Map device id → names of the groups, `member`: the groups are the reader's own
const MAX_DESCRIBED = 5;
async function deviceMail({ level, message, groups, member, describe }) {
  const names = [...new Set([...groups.values()].flat())];
  const parts = [];
  for (const [id, own] of [...groups].slice(0, MAX_DESCRIBED)) {
    const about = await describe(id);
    if (about) parts.push(about(own));
  }
  if (groups.size > MAX_DESCRIBED) parts.push(`Dazu ${counted(groups.size - MAX_DESCRIBED, 'weiteres Gerät', 'weitere Geräte')}, siehe oben.`);
  if (member) parts.push(`Du bekommst diese E-Mail, weil du in Nexus in ${names.length > 1 ? 'den Gruppen' : 'der Gruppe'} ${names.join(', ')} bist.`);
  await sendMail(logLine(`[Nexus] ${names.length ? `${groupText(names)} · ` : ''}${prefixOf(level)}: ${message}`),
    [`${message}\n${new Date().toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })} Uhr`, ...parts].join('\n\n'));
}

// the description is the same for everybody, so it is made once, and only when somebody gets a mail
function describer() {
  const made = new Map();
  return (id) => {
    if (!made.has(id)) made.set(id, describeDevice(id).catch((e) => { console.error('Gerät für die E-Mail beschreiben:', e.message); return null; }));
    return made.get(id);
  };
}

const mailFailed = (e) => console.error('E-Mail fehlgeschlagen:', e.message);
const pushFailed = (e) => console.error('ntfy fehlgeschlagen:', e.message);

/** a message about a network device: to every admin as before, and to the people in its groups */
export function notifyDevice(level, source, message, device) {
  const members = listeners([device]);
  const describe = describer();
  for (const user of allUsers()) {
    const mine = members.get(user.id);
    if (!mine && !user.admin) continue;
    runAs(user, () => {
      const settings = alertSettings();
      const groups = mine || new Map([[device, groupNames(device)]]);
      if (mine ? mailReady() && ownAddress() : settings.email) deviceMail({ level, message, groups, member: Boolean(mine), describe }).catch(mailFailed);
      if (settings.ntfy) {
        const names = groups.get(device);
        sendNtfy(level, `Nexus ${prefixOf(level)}: ${names.length ? groupText(names) : source}`, message).catch(pushFailed);
      }
    });
  }
}

const list = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} und ${names.at(-1)}` : names[0]);

/**
 * Devices that are cut off (level 'error') or back again ('ok') because of something in front of them. `items`:
 * [{ id, name, gates: [{ key, name }] }], gates = the causes, which were reported. Tells the people in the groups of
 * the devices, unless they heard about the cause: one message for all of their devices. Returns the ids of the devices
 * somebody was told about.
 */
export function notifyBehind(level, items) {
  const told = new Set();
  const members = listeners(items.map((x) => x.id));
  const describe = describer();
  for (const user of allUsers()) {
    const mine = members.get(user.id);
    if (!mine) continue;
    runAs(user, () => {
      const settings = alertSettings();
      if (user.admin && (settings.email || settings.ntfy)) return;
      const news = items.filter((x) => mine.has(x.id) && !x.gates.some((g) => {
        const cause = Number(/^dev:(\d+)$/.exec(g.key)?.[1]);
        return cause && listeners([cause]).has(user.id);
      }));
      if (!news.length) return;
      for (const x of news) told.add(x.id);
      const names = news.map((x) => `"${x.name}"`);
      const causes = [...new Set(news.flatMap((x) => x.gates.map((g) => `"${g.name}"`)))];
      const one = news.length === 1;
      const state = level === 'ok' ? 'wieder erreichbar' : `nicht erreichbar, weil ${list(causes)} ausgefallen ${causes.length > 1 ? 'sind' : 'ist'}`;
      const message = one ? `${names[0]} ist ${state}` : `${news.length} Geräte sind ${state}: ${names.join(', ')}`;
      const groups = new Map(news.map((x) => [x.id, mine.get(x.id)]));
      if (mailReady() && ownAddress()) deviceMail({ level, message, groups, member: true, describe }).catch(mailFailed);
      if (settings.ntfy) sendNtfy(level, `Nexus ${prefixOf(level)}: ${groupText([...new Set([...groups.values()].flat())])}`, message).catch(pushFailed);
    });
  }
  return told;
}

/** a sample to everybody in a group, about one of its devices; returns { sent: [names], failed: [{ name, error }] } */
export async function testGroup(id) {
  const group = needGroup(id);
  if (!mailReady()) throw new HttpError(400, 'Es ist noch kein Mailserver eingerichtet (Einstellungen → E-Mail)');
  const device = db.prepare(`SELECT d.id, d.hostname FROM net_devices d JOIN notify_group_devices g ON g.device_id = d.id WHERE g.group_id = ?
    ORDER BY d.status = 'up' DESC, d.hostname COLLATE NOCASE LIMIT 1`).get(group.id);
  if (!device) throw new HttpError(400, 'In der Gruppe ist noch kein Gerät');
  const inGroup = new Set(db.prepare('SELECT user_id FROM notify_group_users WHERE group_id = ?').all(group.id).map((r) => r.user_id));
  const people = allUsers().filter((u) => inGroup.has(u.id));
  if (!people.length) throw new HttpError(400, 'In der Gruppe ist noch kein Benutzer');
  const describe = describer();
  const result = { sent: [], failed: [] };
  for (const user of people) {
    await runAs(user, async () => {
      if (!ownAddress()) { result.failed.push({ name: user.username, error: 'keine E-Mail-Adresse' }); return; }
      try {
        await deviceMail({ level: 'test', message: `So sehen Meldungen zu "${device.hostname}" aus`, groups: new Map([[device.id, [group.name]]]), member: true, describe });
        result.sent.push(user.username);
      } catch (e) { result.failed.push({ name: user.username, error: e.message }); }
    });
  }
  return result;
}
