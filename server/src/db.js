import { AsyncLocalStorage } from 'node:async_hooks';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { splitDatabase } from './split.js';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
export const IMAGES_DIR = path.join(DATA_DIR, 'images');
for (const dir of [DATA_DIR, IMAGES_DIR]) fs.mkdirSync(dir, { recursive: true });

// Several people can use one Nexus. What they share (homelab, planner, documentation …) is in homelab.db. What is
// private to a person (diary, finances, trips …) is in a database of their own: users/<id>/personal.db. A query
// for private data therefore can only ever see the data of the person it runs for; forgetting a WHERE leaks nothing.
//
// Code runs "as" a person inside runAs(user, fn): every request does (index.js), and background jobs loop over the
// accounts. There `db` is the personal database with homelab.db attached as `shared`, so plain table names find
// both. Outside of runAs `db` is homelab.db alone and the private tables do not exist.
const BASE_FILE = path.join(DATA_DIR, 'homelab.db');
const base = new Database(BASE_FILE);
base.pragma('journal_mode = WAL');
base.pragma('foreign_keys = ON');

const als = new AsyncLocalStorage();
export const currentUser = () => als.getStore() || null;
const conn = () => { const u = currentUser(); return u ? personalDb(u.id) : base; };

// statements are prepared on the connection that is current when they run, so they can be kept in constants
const statements = new WeakMap();
function statement(sql, fresh = false) {
  const c = conn();
  // `shared.` names the common database explicitly, e.g. to write to a table that is shadowed by a view (see below)
  const text = c === base ? sql.replace(/\bshared\./g, 'main.') : sql;
  if (fresh) return c.prepare(text);
  let cache = statements.get(c);
  if (!cache) statements.set(c, cache = new Map());
  let s = cache.get(text);
  if (!s) {
    if (cache.size >= 800) cache.clear();
    cache.set(text, s = c.prepare(text));
  }
  return s;
}

export const db = {
  prepare: (sql) => ({
    get: (...a) => statement(sql).get(...a),
    all: (...a) => statement(sql).all(...a),
    run: (...a) => statement(sql).run(...a),
    iterate: (...a) => statement(sql, true).iterate(...a),
  }),
  exec: (sql) => { const c = conn(); c.exec(c === base ? sql.replace(/\bshared\./g, 'main.') : sql); statements.delete(c); },
  pragma: (...a) => conn().pragma(...a),
  transaction: (fn) => (...a) => conn().transaction(fn)(...a),
};

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT,
  category TEXT,
  icon TEXT,
  check_type TEXT DEFAULT 'http',
  check_target TEXT,
  embed INTEGER DEFAULT 1,
  notify INTEGER DEFAULT 1,
  sort INTEGER DEFAULT 0,
  status TEXT DEFAULT 'unknown',
  latency INTEGER,
  last_check INTEGER,
  last_change INTEGER,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS service_checks (
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  latency INTEGER
);
CREATE INDEX IF NOT EXISTS idx_service_checks ON service_checks(service_id, ts);
-- the 24-hour views and the cleanup filter by time across all services; "last failure" only needs the failures
CREATE INDEX IF NOT EXISTS idx_service_checks_ts ON service_checks(ts);
CREATE INDEX IF NOT EXISTS idx_service_checks_fail ON service_checks(service_id, ts) WHERE ok = 0;
CREATE TABLE IF NOT EXISTS docs (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  folder TEXT DEFAULT '',
  content TEXT DEFAULT '',
  created_at INTEGER,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  manufacturer TEXT,
  model TEXT,
  serial TEXT,
  purchase_date TEXT,
  price REAL,
  vendor TEXT,
  warranty_until TEXT,
  location TEXT,
  notes TEXT,
  warranty_notified INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS racks (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  units INTEGER NOT NULL DEFAULT 24,
  location TEXT,
  notes TEXT
);
CREATE TABLE IF NOT EXISTS rack_devices (
  id INTEGER PRIMARY KEY,
  rack_id INTEGER NOT NULL REFERENCES racks(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT DEFAULT 'server',
  position INTEGER NOT NULL,
  height INTEGER NOT NULL DEFAULT 1,
  side TEXT DEFAULT 'front',
  full_depth INTEGER DEFAULT 0,
  color TEXT,
  ip TEXT,
  ports TEXT,
  notes TEXT,
  inventory_id INTEGER REFERENCES inventory(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS subnets (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  cidr TEXT NOT NULL,
  vlan INTEGER,
  gateway TEXT,
  dns TEXT,
  dhcp_range TEXT,
  notes TEXT
);
CREATE TABLE IF NOT EXISTS net_devices (
  id INTEGER PRIMARY KEY,
  hostname TEXT NOT NULL,
  ip TEXT,
  mac TEXT,
  vlan INTEGER,
  kind TEXT,
  ports TEXT,
  location TEXT,
  notes TEXT,
  inventory_id INTEGER REFERENCES inventory(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  level TEXT NOT NULL,
  source TEXT,
  message TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rack_cables (
  id INTEGER PRIMARY KEY,
  rack_id INTEGER NOT NULL REFERENCES racks(id) ON DELETE CASCADE,
  a_device INTEGER NOT NULL REFERENCES rack_devices(id) ON DELETE CASCADE,
  a_port INTEGER NOT NULL,
  b_device INTEGER NOT NULL REFERENCES rack_devices(id) ON DELETE CASCADE,
  b_port INTEGER NOT NULL,
  color TEXT,
  label TEXT
);
`);

// Columns added after the first release; older databases get them here.
// `fill` runs once, right after the column was added
export function addColumn(table, column, type, fill) {
  if (db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = '${column}'`).get()) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  fill?.();
}
addColumn('rack_devices', 'model', 'TEXT');
addColumn('rack_devices', 'port_count', 'INTEGER');
// a network device can sit on one switch port in the rack
addColumn('net_devices', 'switch_device', 'INTEGER REFERENCES rack_devices(id) ON DELETE SET NULL');
addColumn('net_devices', 'switch_port', 'INTEGER');
// monitoring by ping or SNMP; status columns are written by the poller
addColumn('net_devices', 'monitor', 'TEXT');
addColumn('net_devices', 'snmp_community', 'TEXT');
addColumn('net_devices', 'snmp_version', 'TEXT');
addColumn('net_devices', 'notify', 'INTEGER DEFAULT 1');
addColumn('net_devices', 'status', "TEXT DEFAULT 'unknown'");
addColumn('net_devices', 'latency', 'INTEGER');
addColumn('net_devices', 'last_check', 'INTEGER');
addColumn('net_devices', 'last_change', 'INTEGER');
addColumn('net_devices', 'last_error', 'TEXT');
addColumn('net_devices', 'snmp_info', 'TEXT');
addColumn('net_devices', 'snmp_ports', 'TEXT');
addColumn('inventory', 'image', 'TEXT');
// service checks: expected HTTP status, keyword in the body, maintenance mode and TLS certificate expiry
addColumn('services', 'expect_status', 'TEXT');
addColumn('services', 'keyword', 'TEXT');
addColumn('services', 'paused', 'INTEGER DEFAULT 0');
addColumn('services', 'cert_expires', 'INTEGER');
addColumn('services', 'cert_checked', 'INTEGER');
addColumn('services', 'cert_alerted', 'INTEGER DEFAULT 0');
// recurring maintenance windows as JSON, see maintenance.js
addColumn('services', 'maintenance', 'TEXT');
// two-factor login (TOTP) and session details for the security settings
addColumn('users', 'totp_secret', 'TEXT');
addColumn('users', 'totp_pending', 'TEXT');
addColumn('users', 'totp_last', 'INTEGER');
addColumn('users', 'recovery_codes', 'TEXT');
addColumn('sessions', 'created_at', 'INTEGER');
addColumn('sessions', 'last_seen', 'INTEGER');
addColumn('sessions', 'ip', 'TEXT');
addColumn('sessions', 'user_agent', 'TEXT');
// several accounts: rights as JSON { area: 'view' | 'edit' }, see access.js; alerts of a person's own modules carry its id
addColumn('users', 'is_admin', 'INTEGER DEFAULT 0');
addColumn('users', 'permissions', 'TEXT');
addColumn('users', 'created_at', 'INTEGER');
addColumn('alerts', 'user_id', 'INTEGER');
// every login attempt; the lockout counts failures from here so it survives restarts
db.exec(`CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  ip TEXT,
  username TEXT,
  ok INTEGER NOT NULL,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts(ts);`);
// invitations by e-mail (routes/users.js): only the hash of the link is kept. joined_at: the first time the person
// signed in; accounts from before this column count as used when there is a trace of it
addColumn('users', 'invite_hash', 'TEXT');
addColumn('users', 'invite_expires', 'INTEGER');
addColumn('users', 'joined_at', 'INTEGER', () => db.prepare(`UPDATE users SET joined_at = COALESCE(created_at, ?) WHERE totp_secret IS NOT NULL
  OR EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = users.id) OR EXISTS (SELECT 1 FROM login_attempts l WHERE l.ok = 1 AND l.username = users.username)`).run(Date.now()));

// inventory is split into boards (Hardware, Möbel, …) that are configured in the UI
db.exec(`CREATE TABLE IF NOT EXISTS inventory_boards (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  icon TEXT,
  categories TEXT,
  fields TEXT,
  custom TEXT,
  sort INTEGER DEFAULT 0
)`);
addColumn('inventory', 'board_id', 'INTEGER REFERENCES inventory_boards(id) ON DELETE SET NULL');
addColumn('inventory', 'extra', 'TEXT');

// port throughput per SNMP poll, for the traffic chart on the dashboard
db.exec(`CREATE TABLE IF NOT EXISTS net_traffic (
  device_id INTEGER NOT NULL REFERENCES net_devices(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  port INTEGER NOT NULL,
  in_rate INTEGER,
  out_rate INTEGER
);
CREATE INDEX IF NOT EXISTS idx_net_traffic ON net_traffic(device_id, port, ts);`);
// SNMP access data that several devices share; devices without a profile use their own community
db.exec(`CREATE TABLE IF NOT EXISTS snmp_profiles (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '2c',
  port INTEGER NOT NULL DEFAULT 161,
  community TEXT,
  username TEXT,
  auth_protocol TEXT,
  auth_key TEXT,
  priv_protocol TEXT,
  priv_key TEXT
)`);
addColumn('net_devices', 'snmp_profile', 'INTEGER REFERENCES snmp_profiles(id) ON DELETE SET NULL');
// own thresholds as JSON { cpu, mem, temp, toner }: missing = global value, 0 = off
addColumn('net_devices', 'limits', 'TEXT');
// names of the ports that are watched, as a JSON list
addColumn('net_devices', 'port_watch', 'TEXT');
// recurring maintenance windows as JSON, see maintenance.js
addColumn('net_devices', 'maintenance', 'TEXT');
// printers and the like: being switched off is nothing to report
addColumn('net_devices', 'may_be_off', 'INTEGER DEFAULT 0');
// what the alert logic remembers between two checks, see netalerts.js
addColumn('net_devices', 'alert_state', 'TEXT');
// the entry an alert is about, e.g. "netdevice:3"
addColumn('alerts', 'ref', 'TEXT');
// one row per device check (kept 3 days) and the 15-minute averages of it (kept 90 days), see nethistory.js
db.exec(`CREATE TABLE IF NOT EXISTS net_metrics (
  device_id INTEGER NOT NULL REFERENCES net_devices(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  latency REAL,
  cpu REAL,
  mem REAL,
  temp REAL
);
CREATE INDEX IF NOT EXISTS idx_net_metrics ON net_metrics(device_id, ts);
CREATE INDEX IF NOT EXISTS idx_net_metrics_ts ON net_metrics(ts);
CREATE TABLE IF NOT EXISTS net_metrics_15 (
  device_id INTEGER NOT NULL REFERENCES net_devices(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  n INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  latency REAL,
  cpu REAL,
  mem REAL,
  temp REAL,
  PRIMARY KEY (device_id, ts)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS net_traffic_15 (
  device_id INTEGER NOT NULL REFERENCES net_devices(id) ON DELETE CASCADE,
  port INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  in_rate INTEGER,
  out_rate INTEGER,
  PRIMARY KEY (device_id, port, ts)
) WITHOUT ROWID;
-- backups of Proxmox guests: last result per guest and the finished runs of the last 90 days
CREATE TABLE IF NOT EXISTS pve_backups (
  vmid INTEGER PRIMARY KEY,
  name TEXT, type TEXT, node TEXT,
  in_job INTEGER,
  first_seen INTEGER NOT NULL,
  last_ok INTEGER, last_try INTEGER, error TEXT, size INTEGER,
  ignored INTEGER DEFAULT 0, stale_told INTEGER DEFAULT 0, fail_told INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pve_backup_runs (
  upid TEXT PRIMARY KEY, node TEXT, start INTEGER, end INTEGER, status TEXT, ok TEXT, failed TEXT
);
-- disks and ZFS pools of the nodes; told = problems already reported
CREATE TABLE IF NOT EXISTS pve_disks (
  id TEXT PRIMARY KEY, node TEXT, kind TEXT, data TEXT, told TEXT, seen INTEGER, missing INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS net_neighbors (
  mac TEXT PRIMARY KEY,
  ip TEXT,
  name TEXT,
  source INTEGER REFERENCES net_devices(id) ON DELETE SET NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  ignored INTEGER NOT NULL DEFAULT 0
);
-- connections drawn in the network plan, see netplan.js; a and b are keys like "dev:3", "rack:7", "vm:105" or
-- "inet:1" (the internet of plan 1; up to 1.8 just "inet"). hidden = 1 switches off a connection the plan found by itself
CREATE TABLE IF NOT EXISTS net_links (
  id INTEGER PRIMARY KEY,
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'cable',
  a_port TEXT,
  b_port TEXT,
  label TEXT,
  hidden INTEGER NOT NULL DEFAULT 0
);
-- the internet line, see wan.js: one row per minute, outages, public addresses and speed tests
CREATE TABLE IF NOT EXISTS wan_checks (
  ts INTEGER PRIMARY KEY,
  ok INTEGER NOT NULL,
  latency REAL,
  loss REAL,
  dns INTEGER
);
CREATE TABLE IF NOT EXISTS wan_outages (
  id INTEGER PRIMARY KEY,
  start INTEGER NOT NULL,
  end INTEGER,
  checks INTEGER NOT NULL DEFAULT 1,
  reason TEXT,
  alerted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS wan_outages_start ON wan_outages(start);
CREATE TABLE IF NOT EXISTS wan_ips (
  id INTEGER PRIMARY KEY,
  ip TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wan_speed (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  down REAL,
  up REAL,
  ping REAL,
  jitter REAL,
  server TEXT,
  error TEXT
);`);
// network plans, see netplans.js: one per UniFi controller (unifi = its connection as JSON) or made by hand.
// main = the network Nexus itself runs in, where its internet check belongs; pos = boxes moved by hand
db.exec(`CREATE TABLE IF NOT EXISTS net_plans (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  main INTEGER NOT NULL DEFAULT 0,
  unifi TEXT,
  pos TEXT
)`);
// the plan a device or subnet belongs to when nothing else tells (empty = found out by the plan)
addColumn('net_devices', 'plan_id', 'INTEGER REFERENCES net_plans(id) ON DELETE SET NULL');
addColumn('subnets', 'plan_id', 'INTEGER REFERENCES net_plans(id) ON DELETE SET NULL');
// notification groups, see notify.js: the people of a group get the messages about its devices
db.exec(`CREATE TABLE IF NOT EXISTS notify_groups (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notify_group_users (
  group_id INTEGER NOT NULL REFERENCES notify_groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS notify_group_devices (
  group_id INTEGER NOT NULL REFERENCES notify_groups(id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL REFERENCES net_devices(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, device_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_notify_group_users ON notify_group_users(user_id);
CREATE INDEX IF NOT EXISTS idx_notify_group_devices ON notify_group_devices(device_id);`);
if (!db.prepare('SELECT COUNT(*) AS n FROM inventory_boards').get().n) {
  const { lastInsertRowid } = db.prepare('INSERT INTO inventory_boards (name, icon, categories, fields, custom, sort) VALUES (?, ?, ?, ?, ?, 0)').run(
    'Hardware', 'server',
    JSON.stringify(['Server', 'Netzwerk', 'Storage', 'Festplatte / SSD', 'RAM', 'USV / Strom', 'Kabel & Zubehör', 'Smart Home', 'Sonstiges']),
    JSON.stringify(['category', 'manufacturer', 'model', 'serial', 'location', 'purchase_date', 'price', 'vendor', 'warranty_until', 'notes', 'image']),
    '[]',
  );
  db.prepare('UPDATE inventory SET board_id = ? WHERE board_id IS NULL').run(lastInsertRowid);
}

// ---------- accounts ----------

export function parseUser(row) {
  if (!row) return null;
  let perms = {};
  try { perms = JSON.parse(row.permissions || '{}') || {}; } catch {}
  return { id: row.id, username: row.username, admin: Boolean(row.is_admin), perms };
}
const USER_COLS = 'id, username, is_admin, permissions';
const userRow = base.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`);
export const userById = (id) => parseUser(userRow.get(id));
export const allUsers = () => base.prepare(`SELECT ${USER_COLS} FROM users ORDER BY id`).all().map(parseUser);

/** run `fn` for this person (object from userById or its id); everything it starts keeps the person */
export function runAs(user, fn) {
  const u = typeof user === 'object' ? user : userById(user);
  if (!u?.id) throw new Error('Unbekannter Benutzer');
  return als.run(u, fn);
}
/** for middleware that loses track of the person, like multer, which answers from stream events */
export const keepUser = (middleware) => (req, res, next) => middleware(req, res, (e) => (e ? next(e) : runAs(req.user, next)));
/** run `fn` for nobody: only the common tables and settings */
export const runAsSystem = (fn) => als.run(null, fn);

// state that modules keep in memory, separately for each person
const stores = [];
export function perUser(make) {
  const map = new Map();
  stores.push(map);
  return () => {
    const id = currentUser()?.id;
    if (!id) throw new Error('Kein Benutzer im Kontext');
    if (!map.has(id)) map.set(id, make());
    return map.get(id);
  };
}

// folders: the first account keeps the ones from before there were several accounts (data/files, data/letters …)
export const SHARED_FILES_DIR = path.join(DATA_DIR, 'shared');
fs.mkdirSync(SHARED_FILES_DIR, { recursive: true });
const homeDir = (id) => path.join(DATA_DIR, 'users', String(id));
export const firstOwner = () => readShared('files_owner')?.id ?? null;
export function userDir(name, id = currentUser()?.id) {
  if (!id) throw new Error('Kein Benutzer im Kontext');
  return firstOwner() === id ? path.join(DATA_DIR, name) : path.join(homeDir(id), name);
}
// the root of the own files; it shows the common folder as "Gemeinsam"
export const SHARED_FOLDER = 'Gemeinsam';
export function filesRoot() {
  const dir = userDir('files');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------- the personal databases ----------

const schemas = [];
/** tables and data fixes of a private module; runs for every personal database when it is opened */
export const personalSchema = (fn) => { schemas.push(fn); };

// alerts of a common module are shown to those who may see that module
let seesSource = () => false;
export const setSourceCheck = (fn) => { seesSource = fn; };

const open = new Map();
function personalDb(id) {
  const known = open.get(id);
  if (known) return known;
  const user = userById(id);
  if (!user) throw new Error('Dieses Konto gibt es nicht mehr');
  fs.mkdirSync(homeDir(id), { recursive: true });
  const c = new Database(path.join(homeDir(id), 'personal.db'));
  try {
    c.pragma('journal_mode = WAL');
    c.pragma('foreign_keys = ON');
    c.exec('CREATE TABLE IF NOT EXISTS user_settings (key TEXT PRIMARY KEY, value TEXT)');
    c.prepare('ATTACH DATABASE ? AS shared').run(BASE_FILE);
    c.function('sees_source', { deterministic: false }, (source) => (seesSource(source) ? 1 : 0));
    // tasks and alerts that belong to somebody else do not exist here. Reading uses the plain name, writing shared.<name>
    c.exec(`
      CREATE TEMP VIEW tasks AS SELECT * FROM shared.tasks WHERE owner_id IS NULL OR owner_id = ${Number(id)};
      CREATE TEMP VIEW alerts AS SELECT * FROM shared.alerts WHERE user_id = ${Number(id)} OR (user_id IS NULL AND sees_source(source));
    `);
    open.set(id, c);
    als.run(user, () => { for (const fn of schemas) fn(); });
  } catch (e) {
    open.delete(id);
    c.close();
    throw e;
  }
  return c;
}

/** an entry under Meldungen that only this person sees */
export const personalAlert = (source, message, level = 'ok') => db.prepare('INSERT INTO shared.alerts (ts, level, source, message, user_id) VALUES (?, ?, ?, ?, ?)')
  .run(Date.now(), level, source, message, currentUser().id);

/** forget a deleted account: memory, database and folders */
export function dropPersonal(id) {
  open.get(id)?.close();
  open.delete(id);
  for (const map of stores) map.delete(id);
  fs.rmSync(homeDir(id), { recursive: true, force: true });
  if (firstOwner() === id) {
    for (const name of PRIVATE_DIRS) fs.rmSync(path.join(DATA_DIR, name), { recursive: true, force: true });
    writeShared('files_owner', { id: null });
  }
}
export const PRIVATE_DIRS = ['files', 'letters', 'drawings', 'travel-covers'];

/** on shutdown: write the WAL back into the database files and close them; the personal ones first, they attach homelab.db */
export function closeDatabases() {
  for (const [id, c] of open) {
    try { c.pragma('wal_checkpoint(TRUNCATE)'); c.close(); } catch (e) { console.error(`Datenbank von Konto ${id}:`, e.message); }
  }
  open.clear();
  base.pragma('wal_checkpoint(TRUNCATE)');
  base.close();
}

/** paths of all databases for the backup */
export const databaseFiles = () => [
  { name: 'homelab.db', backup: (to) => base.backup(to) },
  ...allUsers().filter((u) => fs.existsSync(path.join(homeDir(u.id), 'personal.db')))
    .map((u) => ({ name: `users/${u.id}/personal.db`, backup: (to) => personalDb(u.id).backup(to) })),
];
export const optimize = (first) => {
  const how = first ? 'optimize=0x10002' : 'optimize';
  base.pragma(how);
  for (const c of open.values()) c.pragma(`main.${how}`);
};

// ---------- settings ----------

// Settings of a person, by key. `true`: the whole entry; a list: only these fields, the rest is common to all.
export const PERSONAL_SETTINGS = {
  dashboard: true, appearance: true, dashboard_notes: true, dashboard_bookmarks: true, weather: true,
  steam: true, jellyfin_state: true, food: true,
  finance_reminder: true, travel_reminders: true, planner_sent: true, ntfy: true,
  alerts: ['email', 'ntfy', 'newEpisodes', 'gameReleases', 'financeReminder', 'financeReminderDay', 'financeReminderHour', 'travelReminders', 'travelReminderHour'],
  smtp: ['to'],
  airtrail: ['apiKey'],
  jellyfin: ['userId', 'userName', 'importWatched', 'autoAdd', 'pushWatched'],
  planner: ['layers', 'summary', 'summaryHour', 'wasteReminder', 'wasteHour', 'icsToken'],
  // everything but the registered app: tokens, account, playlist …
  spotify: { except: ['clientId', 'clientSecret', 'redirectUri'] },
};
const isPersonalField = (rule, field) => rule === true || (Array.isArray(rule) ? rule.includes(field) : !rule.except.includes(field));
export function splitSetting(key, value) {
  const rule = PERSONAL_SETTINGS[key];
  if (!rule) return { common: value, own: null };
  if (rule === true) return { common: null, own: value };
  const common = {};
  const own = {};
  for (const [k, v] of Object.entries(value || {})) (isPersonalField(rule, k) ? own : common)[k] = v;
  return { common, own };
}

const parsed = (row) => { try { return row ? JSON.parse(row.value) : null; } catch { return null; } };
const readShared = (key) => parsed(db.prepare('SELECT value FROM shared.settings WHERE key = ?').get(key));
const readOwn = (key) => parsed(db.prepare('SELECT value FROM user_settings WHERE key = ?').get(key));
const UPSERT = 'VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';
const writeShared = (key, value) => db.prepare(`INSERT INTO shared.settings (key, value) ${UPSERT}`).run(key, JSON.stringify(value));
const writeOwn = (key, value) => db.prepare(`INSERT INTO user_settings (key, value) ${UPSERT}`).run(key, JSON.stringify(value));

export function getSetting(key, fallback = {}) {
  const common = readShared(key);
  const own = PERSONAL_SETTINGS[key] && currentUser() ? readOwn(key) : null;
  if (!common && !own) return fallback;
  return { ...fallback, ...common, ...own };
}

// The common part is only written when it changes, and for a person without admin rights never
export function setSetting(key, value) {
  const { common, own } = splitSetting(key, value);
  const user = currentUser();
  if (own) {
    if (!user) throw new Error(`Einstellung ${key} gehört zu einem Benutzer`);
    writeOwn(key, own);
  }
  if (common && (!PERSONAL_SETTINGS[key] || !user || user.admin)) writeShared(key, common);
}

export function dropSetting(key) {
  if (currentUser()) db.prepare('DELETE FROM user_settings WHERE key = ?').run(key);
  if (!PERSONAL_SETTINGS[key]) db.prepare('DELETE FROM shared.settings WHERE key = ?').run(key);
}

export const ALERT_DEFAULTS = {
  email: false,
  ntfy: false,
  serviceDown: true,
  guestDown: true,
  proxmoxDown: true,
  deviceDown: true,
  // thresholds of network devices (0 = off) and what else is reported about them
  deviceLimits: true,
  netCpu: 90,
  netMem: 90,
  netTemp: 80,
  deviceEvents: true,
  // printers: supplies at or below netToner percent (0 = off), paper jam and other faults
  printerAlerts: true,
  netToner: 10,
  newDevices: false,
  diskThreshold: 90,
  // Proxmox: failed, missing or too old backups (days, 0 = off) and disks with errors or little life left (percent)
  backupAlerts: true,
  backupDays: 8,
  diskHealth: true,
  diskWear: 10,
  warrantyDays: 30,
  certDays: 14,
  loginAlerts: true,
  ipChange: true,
  wanDown: true,
  newEpisodes: true,
  gameReleases: true,
  // weekly reminder to enter bookings in Finanzen; weekday 0 = Sunday … 6 = Saturday
  financeReminder: true,
  financeReminderDay: 6,
  financeReminderHour: 10,
  // evening push before travel days: departure, check-in, transport, open packing list
  travelReminders: true,
  travelReminderHour: 18,
};

// databases from before there were several accounts: move the private tables of the only account to its own file
splitDatabase({ base, file: BASE_FILE, homeDir, splitSetting, PERSONAL_SETTINGS });

// "Gemeinsam" is the common folder now; an own folder that already had this name gets another one
const clash = firstOwner() && path.join(DATA_DIR, 'files', SHARED_FOLDER);
if (clash && fs.existsSync(clash)) fs.renameSync(clash, `${clash} (privat ${new Date().toISOString().slice(0, 10)})`);
