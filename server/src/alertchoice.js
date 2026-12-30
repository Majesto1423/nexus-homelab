import { can } from './access.js';
import { ALERT_DEFAULTS, allUsers, currentUser, db, getSetting, runAs, setSetting } from './db.js';

// Every account chooses its own messages (Einstellungen → Meldungen, web/src/components/AlertSettings.jsx). `area`: the
// right it takes, without one it is for admins. `device`: about one network device, so its groups count as well.
export const KINDS = {
  serviceDown: { source: 'Dienst', area: 'services' },
  certs: { source: 'Dienst', area: 'services' },
  proxmoxDown: { source: 'Proxmox', area: 'proxmox' },
  guestDown: { source: 'Proxmox', area: 'proxmox' },
  storageFull: { source: 'Proxmox', area: 'proxmox' },
  backupAlerts: { source: 'Backup', area: 'proxmox' },
  diskHealth: { source: 'Festplatte', area: 'proxmox' },
  wanDown: { source: 'Internet', area: 'network' },
  ipChange: { source: 'Internet', area: 'network' },
  newDevices: { source: 'Netzwerk', area: 'network' },
  deviceDown: { source: 'Netzwerk', area: 'network', device: true },
  deviceLimits: { source: 'Netzwerk', area: 'network', device: true },
  deviceEvents: { source: 'Netzwerk', area: 'network', device: true },
  printerAlerts: { source: 'Netzwerk', area: 'network', device: true },
  warranty: { source: 'Inventar', area: 'inventory' },
  loans: { source: 'Inventar', area: 'inventory' },
  loginAlerts: { source: 'Anmeldung' },
  ownBackup: { source: 'Nexus-Backup' },
};
export const DEVICE_KINDS = Object.keys(KINDS).filter((kind) => KINDS[kind].device);
// sent to one account only
const PERSONAL = ['eventReminders', 'taskReminders', 'events', 'tasks', 'shares', 'lent', 'wishPrices'];
const PREFIX = { ok: 'OK', warning: 'Warnung', test: 'Test' };
export const prefixOf = (level) => PREFIX[level] || 'Fehler';
const LISTS = { dashboard: ['all', 'chosen'], devices: ['all', 'groups'] };

const memberships = () => db.prepare('SELECT group_id AS id, muted FROM notify_group_users WHERE user_id = ? ORDER BY group_id').all(currentUser().id);

/**
 * What the current account chose. Until it has, an admin gets what used to be switched on for everybody, and anybody
 * else only what comes from the groups an admin put them into.
 */
export function choice() {
  const { admin } = currentUser();
  const before = getSetting('alerts', ALERT_DEFAULTS);
  return {
    ...Object.fromEntries(Object.entries(KINDS).map(([kind, k]) => [kind, Boolean(admin || k.device) && before[kind] !== false])),
    ...Object.fromEntries(PERSONAL.map((kind) => [kind, true])),
    dashboard: admin ? 'chosen' : 'all',
    devices: admin ? 'all' : 'groups',
    ungrouped: false,
    ...getSetting('notify', {}),
    email: Boolean(before.email), ntfy: Boolean(before.ntfy),
    groups: memberships().filter((g) => !g.muted).map((g) => g.id),
  };
}

const allowed = ({ area }) => Boolean(currentUser().admin || (area && can(area)));
// everybody may hear about logins to the own account
const offered = (kind) => kind === 'loginAlerts' || allowed(KINDS[kind]) || (KINDS[kind].device && memberships().length > 0);

/** whether the current account gets this message; for one about a device see heard() in notify.js */
export const gets = (kind, ref = null, c = choice()) => Boolean(c[kind]) && (allowed(KINDS[kind]) || (kind === 'loginAlerts' && ref === `user:${currentUser().id}`));

/** `all` is what somebody may see, except for what used to be off for everybody: that takes somebody who switches it on */
export const onDashboard = (kind, c = choice()) => Boolean(c[kind]) || (c.dashboard === 'all' && getSetting('alerts', ALERT_DEFAULTS)[kind] !== false);

function reaches(kind, c) {
  if (!offered(kind)) return false;
  if (c.dashboard === 'all' && onDashboard(kind, c)) return true;
  return Boolean(c[kind]) && (!KINDS[kind].device || c.groups.length > 0 || (allowed(KINDS[kind]) && (c.devices === 'all' || c.ungrouped)));
}

/** a broken account must not keep the others from hearing something */
function safely(user, fn) {
  try { return runAs(user, fn); } catch (e) { console.error(`Meldungen (${user.username}):`, e.message); return undefined; }
}
export const forAccounts = (fn) => allUsers().forEach((user) => safely(user, () => fn(user)));

const inChannel = (kind) => Boolean(db.prepare(`SELECT 1 FROM notify_channels c WHERE NOT c.paused AND EXISTS (SELECT 1 FROM json_each(c.kinds) WHERE value = @kind)
  AND (NOT @device OR c.devices = 'all' OR EXISTS (SELECT 1 FROM notify_channel_groups g WHERE g.channel_id = c.id))`).get({ kind, device: KINDS[kind].device ? 1 : 0 }));

/** Is there anybody, or a channel, who wants to know? If not, it is neither stored nor remembered as told. Before the first account it is. */
export function wanted(kind) {
  const users = allUsers();
  return !users.length || inChannel(kind) || users.some((user) => safely(user, () => reaches(kind, choice())));
}

/** `b`: only what changed. The rest of the page is stored with it, so what somebody saw there stays. */
export function saveChoice(b) {
  const now = choice();
  const kinds = [...Object.keys(KINDS).filter(offered), ...PERSONAL];
  if (![...kinds, ...Object.keys(LISTS), 'ungrouped', 'groups', 'email', 'ntfy'].some((k) => k in b)) return;
  const next = { ...getSetting('notify', {}), ungrouped: Boolean(b.ungrouped ?? now.ungrouped) };
  for (const kind of kinds) next[kind] = Boolean(b[kind] ?? now[kind]);
  for (const [key, values] of Object.entries(LISTS)) next[key] = values.includes(b[key]) ? b[key] : now[key];
  setSetting('notify', next);
}

// Older entries do not say of what kind they are; without a match it is the first one of their source. Entries are kept
// for 90 days, so this can go again some time after the update.
const FORMER = [
  ['certs', 'Dienst', /^Zertifikat von /],
  ['guestDown', 'Proxmox', /^(VM|LXC) \d+ .* läuft nicht mehr/],
  ['storageFull', 'Proxmox', / % voll$| ist wieder unter \d+ % /],
  ['ipChange', 'Internet', /^Öffentliche IP-Adresse/],
  ['loans', 'Inventar', / die Rückgabe war am /],
  ['deviceDown', 'Netzwerk', /" ist (nicht|wieder) erreichbar/],
  ['deviceEvents', 'Netzwerk', /" wurde neu gestartet$|": (Port|SNMP) /],
  ['deviceLimits', 'Netzwerk', /": (CPU-Auslastung|RAM-Auslastung|Temperatur) /],
  ['printerAlerts', 'Netzwerk', /": /],
];
const kindOf = (a) => a.kind || FORMER.find(([, source, re]) => source === a.source && re.test(a.message))?.[0]
  || Object.keys(KINDS).find((k) => KINDS[k].source === a.source);

/** the list on the dashboard: everything the account may see, or only what it chose */
export function shownAlerts(limit) {
  const c = choice();
  const { since } = getSetting('alerts_cleared', { since: 0 });
  if (c.dashboard === 'all') return db.prepare('SELECT * FROM alerts WHERE ts > ? ORDER BY ts DESC LIMIT ?').all(since, limit);
  const devices = c.devices === 'all' ? null : new Set(db.prepare(`SELECT device_id AS id FROM notify_group_devices WHERE group_id IN (SELECT value FROM json_each(@groups))
    UNION SELECT id FROM net_devices WHERE @rest AND id NOT IN (SELECT device_id FROM notify_group_devices)`).all({ groups: JSON.stringify(c.groups), rest: c.ungrouped ? 1 : 0 }).map((r) => r.id));
  const chosen = (a) => {
    const kind = a.user_id === null && kindOf(a);
    return !kind || (c[kind] && (!KINDS[kind].device || !devices || devices.has(Number(a.ref?.slice('netdevice:'.length)))));
  };
  const out = [];
  for (const a of db.prepare('SELECT * FROM alerts WHERE ts > ? ORDER BY ts DESC').iterate(since)) {
    if (chosen(a) && out.push(a) >= limit) break;
  }
  return out;
}

/** What is for everybody stays for the others, it goes after 90 days. */
export function clearAlerts() {
  db.prepare('DELETE FROM shared.alerts WHERE user_id = ?').run(currentUser().id);
  setSetting('alerts_cleared', { since: Date.now() });
}
