import { currentUser, db, setSourceCheck } from './db.js';

// Which area each API address belongs to. An address that is not listed is open to admins only, so a forgotten route is
// locked, not public.

// Keep in sync with web/src/access.js
export const EXTRA_AREAS = ['letters', 'homeassistant'];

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
  ['inventory', 'inventory'], ['inventory.csv', 'inventory'], ['inventory-boards', 'inventory'],
  ['docs', 'docs'], ['widgets/recent-docs', 'docs'],
  ['letters', 'letters'],
  ['files', 'files'],
  ['widgets/ha', 'homeassistant'],
  ['system', 'files'],
];

// the handlers themselves only return or change what belongs to the person
const OPEN = [
  ['GET', /^modules$/], ['GET', /^search$/], ['GET', /^links$/], ['GET', /^dashboard(\/today)?$/],
  ['*', /^dashboard\/(layout|shared(\/\d+\/[a-z0-9-]+)?|boards\/[a-z0-9-]+\/share)$/], ['*', /^appearance$/], ['*', /^widgets\/(notes|bookmarks)$/], ['*', /^widgets\/weather(\/|$)/],
  ['*', /^images(\/|$)/],
  ['*', /^alerts$/],
  ['GET', /^settings$/], ['*', /^settings\/(alerts|ntfy|smtp|steam|jellyfin|airtrail|spotify)(\/test|\/login)?$/],
];

// Changes nothing, although it is not a GET: allowed with 'view'
const READING = [
  /^ping$/, /^wan\/check$/, /^services\/\d+\/check$/,
  /^spotify\/(play|player\/.*|token)$/,
  /^planner\/(settings|ics\/token|summary\/test|calendars(\/\d+(\/refresh)?)?)$/,
  /^(travel|food)\/shared\/\d+\/\d+$/,
];

export const isAdmin = () => Boolean(currentUser()?.admin);

/** code that runs for nobody (monitoring) may see everything */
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

// Rights of connections that stay open are only checked at the start, so they are closed when the account or session
// changes.
const live = new Map();
export function whileAllowed(user, close) {
  const connection = { session: user.session, close };
  if (!live.has(user.id)) live.set(user.id, new Set());
  live.get(user.id).add(connection);
  return () => live.get(user.id)?.delete(connection);
}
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
export function closeAllLive() {
  for (const userId of [...live.keys()]) accountChanged(userId);
}
export function accountChanged(userId) {
  const list = [...(live.get(userId) || [])];
  live.delete(userId);
  for (const { close } of list) try { close(); } catch {}
}

export const mayWrite = (area) => can(area, 'edit');

const SOURCE_AREA = { Dienst: 'services', Proxmox: 'proxmox', Backup: 'proxmox', Festplatte: 'proxmox', Netzwerk: 'network', Internet: 'network', Inventar: 'inventory' };
setSourceCheck((source) => isAdmin() || (SOURCE_AREA[source] ? can(SOURCE_AREA[source]) : false));
