import { currentUser, db, setSourceCheck } from './db.js';

// Who may do what. Every account has, for each area, no access, 'view' or 'edit'; an admin may do everything.
// An area is a module (modules.js) or one of EXTRA_AREAS. This file decides for every address of the API which
// area it belongs to. An address that is not listed is open to admins only, so a new route that was forgotten here
// is locked and not public.

// Keep in sync with web/src/access.js
export const EXTRA_AREAS = ['letters', 'homeassistant'];

// [first part of the address after /api, area]; the first match counts
const AREA_OF = [
  ['planner', 'planner'],
  ['finance', 'finance'],
  ['food', 'food'],
  ['wishlist', 'wishlist'],
  ['travel', 'travel'],
  ['journal', 'journal'],
  ['immich', 'photos'], ['widgets/immich', 'photos'],
  ['media', 'media'],
  ['games', 'games'],
  ['spotify', 'music'],
  ['drawings', 'draw'],
  ['proxmox', 'proxmox'], ['widgets/updates', 'proxmox'],
  ['services', 'services'], ['widgets/uptime', 'services'], ['widgets/certs', 'services'],
  ['net-devices', 'network'], ['net-neighbors', 'network'], ['subnets', 'network'], ['snmp-profiles', 'network'], ['snmp-test', 'network'],
  ['scan', 'network'], ['ping', 'network'], ['net-plan', 'network'], ['net-plans', 'network'], ['notify-groups', 'network'], ['net-links', 'network'], ['wan', 'network'], ['tools', 'network'], ['rack-live', 'rack'], ['widgets/traffic', 'network'], ['widgets/internet', 'network'],
  ['racks', 'rack'], ['rack-devices', 'rack'], ['rack-cables', 'rack'],
  ['inventory', 'inventory'], ['inventory-boards', 'inventory'],
  ['docs', 'docs'], ['widgets/recent-docs', 'docs'],
  ['letters', 'letters'],
  ['files', 'files'],
  ['widgets/ha', 'homeassistant'],
  // how much space is left, shown under Dateien
  ['system', 'files'],
];

// for everybody who is signed in: the handlers themselves only return or change what belongs to the person
const OPEN = [
  ['GET', /^modules$/], ['GET', /^search$/], ['GET', /^links$/], ['GET', /^dashboard(\/today)?$/],
  ['*', /^dashboard\/layout$/], ['*', /^appearance$/], ['*', /^widgets\/(notes|bookmarks)$/], ['*', /^widgets\/weather(\/|$)/],
  // pictures have random names; uploading one is needed by many editors
  ['*', /^images(\/|$)/],
  ['*', /^alerts$/],
  // the own part of the settings; routes/system.js keeps the rest for admins
  ['GET', /^settings$/], ['*', /^settings\/(alerts|ntfy|smtp|steam|jellyfin|airtrail|spotify)(\/test|\/login)?$/],
];

// Changes nothing, although it is not a GET: allowed with 'view'
const READING = [
  /^ping$/, /^wan\/check$/, /^services\/\d+\/check$/,
  // listening does not change anything of the portal's data
  /^spotify\/(play|player\/.*|token)$/,
  // the own calendar feed and reminders of somebody who may only look at the planner
  /^planner\/(settings|ics\/token|summary\/test)$/,
];

export const isAdmin = () => Boolean(currentUser()?.admin);

/** may the person this code runs for see (or edit) an area? Code that runs for nobody (monitoring) may */
export function can(area, level = 'view', user = currentUser()) {
  if (!user || user.admin) return true;
  const have = user.perms?.[area];
  return level === 'view' ? have === 'view' || have === 'edit' : have === 'edit';
}

const matches = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

export function guard(req, res, next) {
  const user = req.user;
  if (user.admin) return next();
  let path;
  try { path = decodeURIComponent(req.path); } catch { return res.status(400).json({ error: 'Ungültige Adresse' }); }
  path = path.replace(/\/+/g, '/').replace(/^\/|\/$/g, '').toLowerCase();
  const reading = req.method === 'GET' || req.method === 'HEAD';
  if (OPEN.some(([m, re]) => (m === '*' || reading) && re.test(path))) return next();
  const area = AREA_OF.find(([prefix]) => matches(path, prefix))?.[1];
  if (!area) return res.status(403).json({ error: 'Das darf nur ein Admin', code: 'forbidden' });
  if (!can(area, 'view', user)) return res.status(403).json({ error: 'Dafür fehlt dir das Recht', code: 'forbidden' });
  if (!reading && !can(area, 'edit', user) && !READING.some((re) => re.test(path))) {
    return res.status(403).json({ error: 'Du darfst das nur ansehen', code: 'forbidden' });
  }
  next();
}

export function adminOnly(req, res, next) {
  if (req.user?.admin) return next();
  res.status(403).json({ error: 'Das darf nur ein Admin', code: 'forbidden' });
}

// Connections that stay open (a VM console, live values) are only checked when they start, so they are closed as soon
// as the account behind them changes or their session ends; the page connects again if it still may
const live = new Map(); // user id → Set of { session, close }
export function whileAllowed(user, close) {
  const connection = { session: user.session, close };
  if (!live.has(user.id)) live.set(user.id, new Set());
  live.get(user.id).add(connection);
  return () => live.get(user.id)?.delete(connection);
}
/** after sessions were deleted (signed out, new password, run out): ends what is still open in them */
export function sessionsEnded() {
  const session = db.prepare('SELECT 1 FROM sessions WHERE rowid = ?');
  for (const connections of live.values()) {
    for (const c of [...connections]) {
      if (session.get(c.session)) continue;
      connections.delete(c);
      try { c.close(); } catch {}
    }
  }
}
/** on shutdown: end every open console and live connection */
export function closeAllLive() {
  for (const userId of [...live.keys()]) accountChanged(userId);
}
export function accountChanged(userId) {
  const list = [...(live.get(userId) || [])];
  live.delete(userId);
  for (const { close } of list) try { close(); } catch {}
}

/** for handlers that also write to another area, e.g. a wish that goes into the inventory */
export const mayWrite = (area) => can(area, 'edit');

// what an alert is about; alerts about logins and the internet connection are for admins
const SOURCE_AREA = { Dienst: 'services', Proxmox: 'proxmox', Backup: 'proxmox', Festplatte: 'proxmox', Netzwerk: 'network', Inventar: 'inventory' };
setSourceCheck((source) => isAdmin() || (SOURCE_AREA[source] ? can(SOURCE_AREA[source]) : false));
