import { can } from './access.js';
import { choice, DEVICE_KINDS, forAccounts, gets, prefixOf } from './alertchoice.js';
import { eachChannel, hears, sendToChannel, tellChannels } from './channels.js';
import { allUsers, currentUser, db, getSetting, personalAlert, runAs } from './db.js';
import { describeDevice } from './devicemail.js';
import { mailReady, sendMail, SMTP_DEFAULTS } from './mailer.js';
import { NTFY_DEFAULTS, sendNtfy } from './ntfy.js';
import { HttpError, counted, logLine, text } from './util.js';

const MAX_GROUPS = 100;

export function groupsByDevice() {
  const out = new Map();
  for (const r of db.prepare('SELECT device_id, group_id FROM notify_group_devices ORDER BY group_id').all()) {
    out.set(r.device_id, [...(out.get(r.device_id) || []), r.group_id]);
  }
  return out;
}
export const groupsOf = (id) => db.prepare('SELECT group_id FROM notify_group_devices WHERE device_id = ? ORDER BY group_id').all(id).map((r) => r.group_id);

/** the groups the current account can switch: all of them with the right to see the network, else those it is in */
export function myGroups() {
  return db.prepare(`SELECT g.id, g.name, (SELECT COUNT(*) FROM notify_group_devices d WHERE d.group_id = g.id) AS devices, u.muted
    FROM notify_groups g LEFT JOIN notify_group_users u ON u.group_id = g.id AND u.user_id = @me WHERE @all OR u.user_id IS NOT NULL
    ORDER BY g.name COLLATE NOCASE`).all({ me: currentUser().id, all: can('network') ? 1 : 0 })
    .map(({ muted, ...g }) => ({ ...g, on: muted === 0 }));
}
/**
 * `changes`: { id: true | false }. Whoever switches a group off stays in it, so that an admin sees that and does not add
 * the person again.
 */
export function chooseGroups(changes) {
  const join = db.prepare('INSERT INTO shared.notify_group_users (group_id, user_id) VALUES (?, ?) ON CONFLICT(group_id, user_id) DO UPDATE SET muted = 0');
  const leave = db.prepare('UPDATE shared.notify_group_users SET muted = 1 WHERE group_id = ? AND user_id = ?');
  for (const { id, on } of myGroups()) {
    const next = changes?.[id];
    if (typeof next === 'boolean' && next !== on) (next ? join : leave).run(id, currentUser().id);
  }
}

export function groupList({ people = false } = {}) {
  const collect = (sql) => {
    const map = new Map();
    for (const r of db.prepare(sql).all()) map.set(r.g, [...(map.get(r.g) || []), r.id]);
    return (g) => map.get(g.id) || [];
  };
  const devices = collect('SELECT group_id AS g, device_id AS id FROM notify_group_devices');
  const users = people && collect('SELECT group_id AS g, user_id AS id FROM notify_group_users');
  const muted = people && collect('SELECT group_id AS g, user_id AS id FROM notify_group_users WHERE muted = 1');
  return db.prepare('SELECT id, name FROM notify_groups ORDER BY name COLLATE NOCASE').all()
    .map((g) => ({ ...g, devices: devices(g), ...(people && { users: users(g), muted: muted(g) }) }));
}

const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0);
const needGroup = (id) => {
  const g = db.prepare('SELECT id, name FROM notify_groups WHERE id = ?').get(Number(id) || 0);
  if (!g) throw new HttpError(404, 'Diese Gruppe gibt es nicht mehr');
  return g;
};
export const checkGroups = (v) => ids(v).map((id) => needGroup(id).id);

const LINKS = {
  devices: { table: 'notify_group_devices', column: 'device_id', of: 'net_devices' },
  users: { table: 'notify_group_users', column: 'user_id', of: 'users' },
};
function link(kind, group, list) {
  const { table, column, of } = LINKS[kind];
  const add = db.prepare(`INSERT OR IGNORE INTO ${table} (group_id, ${column}) SELECT ?, id FROM ${of} WHERE id = ?`);
  return ids(list).reduce((n, id) => n + add.run(group, id).changes, 0);
}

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
      const { table, column } = LINKS[kind];
      db.prepare(`DELETE FROM ${table} WHERE group_id = ? AND ${column} NOT IN (SELECT value FROM json_each(?))`).run(group, JSON.stringify(ids(body[kind])));
      link(kind, group, body[kind]);
    }
    return group;
  })();
}
export const deleteGroup = (id) => db.prepare('DELETE FROM notify_groups WHERE id = ?').run(needGroup(id).id);

export function setDeviceGroups(device, groups) {
  db.transaction(() => {
    db.prepare('DELETE FROM notify_group_devices WHERE device_id = ?').run(device);
    for (const g of groups) link('devices', g, [device]);
  })();
}
export function moveDevices(group, devices, into) {
  const { id } = needGroup(group);
  const remove = db.prepare('DELETE FROM notify_group_devices WHERE group_id = ? AND device_id = ?');
  return db.transaction(() => (into ? link('devices', id, devices) : ids(devices).reduce((n, d) => n + remove.run(id, d).changes, 0)))();
}

const NAMED = 'SELECT g.id, g.name FROM notify_groups g JOIN notify_group_devices d ON d.group_id = g.id WHERE d.device_id = ? ORDER BY g.name COLLATE NOCASE';
const namesOf = (groups) => groups.map((g) => g.name);
export const groupNames = (device) => namesOf(db.prepare(NAMED).all(device));
const groupText = (names) => `${names.length > 1 ? 'Gruppen' : 'Gruppe'} ${names.join(', ')}`;

const ownAddress = () => getSetting('smtp', SMTP_DEFAULTS).to;
/**
 * How messages about devices reach the current account. An admin may put people into a group who never open the
 * settings: without any other way they get an e-mail about its devices (`all` is false then).
 */
function ways(c) {
  const push = c.ntfy && Boolean(getSetting('ntfy', NTFY_DEFAULTS).topic);
  if (push || c.email) return { push, mail: c.email, all: true };
  return { push, mail: mailReady() && Boolean(ownAddress()), all: false };
}

/** for the dialog of a group: what an admin has to know to see who will hear about its devices */
export const people = () => allUsers().map((user) => runAs(user, () => {
  const c = choice();
  const { push, mail, all } = ways(c);
  return {
    id: user.id, name: user.username, push, mail: (mail && mailReady() && ownAddress()) || null,
    all: all && c.devices === 'all' && can('network'), off: !DEVICE_KINDS.some((kind) => c[kind]),
  };
})).sort((a, b) => a.name.localeCompare(b.name, 'de'));

/** The devices the current account gets a message about: id → { names: of the groups, own: it is in one of them } */
function heard(kind, devices, c) {
  const { push, mail, all } = ways(c);
  const out = new Map();
  if (!c[kind] || !(push || mail)) return out;
  const named = db.prepare(NAMED);
  const others = all && can('network');
  for (const id of devices) {
    const groups = named.all(id);
    const mine = groups.filter((g) => c.groups.includes(g.id));
    if (mine.length) out.set(id, { names: namesOf(mine), own: true });
    else if (others && (c.devices === 'all' || (c.ungrouped && !groups.length))) out.set(id, { names: namesOf(groups), own: false });
  }
  return out;
}

const MAX_DESCRIBED = 5;
async function deviceMail({ level, message, about, names, describe }) {
  const parts = [];
  for (const [id, x] of [...about].slice(0, MAX_DESCRIBED)) {
    const write = await describe(id);
    if (write) parts.push(write(x.names));
  }
  if (about.size > MAX_DESCRIBED) parts.push(`Dazu ${counted(about.size - MAX_DESCRIBED, 'weiteres Gerät', 'weitere Geräte')}, siehe oben.`);
  const own = [...new Set([...about.values()].filter((x) => x.own).flatMap((x) => x.names))];
  if (own.length) parts.push(`Du bekommst diese E-Mail, weil du in Nexus in ${own.length > 1 ? 'den Gruppen' : 'der Gruppe'} ${own.join(', ')} bist. Was dir gemeldet wird, stellst du unter Einstellungen → Meldungen ein.`);
  await sendMail(logLine(`[Nexus] ${names.length ? `${groupText(names)} · ` : ''}${prefixOf(level)}: ${message}`),
    [`${message}\n${new Date().toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })} Uhr`, ...parts].join('\n\n'));
}

function describer() {
  const made = new Map();
  return (id) => {
    if (!made.has(id)) made.set(id, describeDevice(id).catch((e) => { console.error('Gerät für die E-Mail beschreiben:', e.message); return null; }));
    return made.get(id);
  };
}

/** `about`: as from heard() */
function send(c, { level, message, about, describe }, failed = []) {
  const names = [...new Set([...about.values()].flatMap((x) => x.names))];
  const { push, mail } = ways(c);
  const caught = (how) => (e) => { failed.push(e); console.error(`${how} fehlgeschlagen:`, e.message); };
  return Promise.all([
    mail && deviceMail({ level, message, about, names, describe }).catch(caught('E-Mail')),
    push && sendNtfy(level, `Nexus ${prefixOf(level)}: ${names.length ? groupText(names) : 'Netzwerk'}`, message).catch(caught('ntfy')),
  ]);
}

export function notifyDevice(kind, level, message, device) {
  const describe = describer();
  forAccounts(() => {
    const c = choice();
    const about = heard(kind, [device], c);
    if (about.size) send(c, { level, message, about, describe });
  });
  tellChannels(kind, level, message, [device]);
}

const list = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} und ${names.at(-1)}` : names[0]);

function behindText(level, news) {
  const names = news.map((x) => `"${x.name}"`);
  const causes = [...new Set(news.flatMap((x) => x.gates.map((g) => `"${g.name}"`)))];
  const state = level === 'ok' ? 'wieder erreichbar' : `nicht erreichbar, weil ${list(causes)} ausgefallen ${causes.length > 1 ? 'sind' : 'ist'}`;
  return news.length === 1 ? `${names[0]} ist ${state}` : `${news.length} Geräte sind ${state}: ${names.join(', ')}`;
}
// what is not a device is a Proxmox node
const deviceOf = ({ key }) => Number(/^dev:(\d+)$/.exec(key)?.[1]) || null;

/**
 * `items`: [{ id, name, gates: [{ key, name }] }], gates = the causes, which were reported. Whoever heard about a cause
 * gets nothing here. Returns the ids of the devices somebody was told about.
 */
export function notifyBehind(level, items) {
  const told = new Set();
  const describe = describer();
  forAccounts(() => {
    const c = choice();
    const about = heard('deviceDown', items.map((x) => x.id), c);
    const knows = (gate) => {
      const cause = deviceOf(gate);
      return cause ? heard('deviceDown', [cause], c).size > 0 : ways(c).all && gets('proxmoxDown', null, c);
    };
    const news = items.filter((x) => about.has(x.id) && !x.gates.some(knows));
    if (!news.length) return;
    for (const x of news) told.add(x.id);
    const message = behindText(level, news);
    personalAlert('Netzwerk', message, level);
    send(c, { level, message, about: new Map(news.map((x) => [x.id, about.get(x.id)])), describe });
  });
  eachChannel((c) => {
    const knows = (gate) => { const cause = deviceOf(gate); return cause ? hears(c, 'deviceDown', cause) : hears(c, 'proxmoxDown'); };
    const news = items.filter((x) => hears(c, 'deviceDown', x.id) && !x.gates.some(knows));
    if (!news.length) return;
    for (const x of news) told.add(x.id);
    sendToChannel(c, 'deviceDown', level, behindText(level, news), news.map((x) => x.id));
  });
  return told;
}

export async function testGroup(id) {
  const group = needGroup(id);
  const device = db.prepare(`SELECT d.id, d.hostname FROM net_devices d JOIN notify_group_devices g ON g.device_id = d.id WHERE g.group_id = ?
    ORDER BY d.status = 'up' DESC, d.hostname COLLATE NOCASE LIMIT 1`).get(group.id);
  if (!device) throw new HttpError(400, 'In der Gruppe ist noch kein Gerät');
  const muted = new Map(db.prepare('SELECT user_id, muted FROM notify_group_users WHERE group_id = ?').all(group.id).map((r) => [r.user_id, r.muted]));
  const people = allUsers().filter((u) => muted.has(u.id));
  if (!people.length) throw new HttpError(400, 'In der Gruppe ist noch kein Benutzer');
  const describe = describer();
  const about = new Map([[device.id, { names: [group.name], own: true }]]);
  const result = { sent: [], failed: [] };
  for (const user of people) {
    const error = await runAs(user, async () => {
      const c = choice();
      const { push, mail } = ways(c);
      if (muted.get(user.id)) return 'hat die Gruppe bei sich ausgeschaltet';
      if (!DEVICE_KINDS.some((kind) => c[kind])) return 'hat Meldungen zu Geräten bei sich ausgeschaltet';
      if (!push && !mail) return mailReady() ? 'keine E-Mail-Adresse' : 'kein Push und noch kein Mailserver';
      const failed = [];
      await send(c, { level: 'test', message: `So sehen Meldungen zu "${device.hostname}" aus`, about, describe }, failed);
      return failed.map((e) => e.message).join(' · ');
    });
    if (error) result.failed.push({ name: user.username, error });
    else result.sent.push(user.username);
  }
  return result;
}
