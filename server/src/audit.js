import express from 'express';
import { adminOnly } from './access.js';
import { toCsv } from './csv.js';
import { currentUser, db, getSetting, runAsSystem, setSetting } from './db.js';
import { HttpError, isoDay, text } from './util.js';

// Who changed what in the areas everybody shares. Private data never gets in here, and of passwords and keys only that
// they were changed.
db.exec(`CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  user_id INTEGER,
  username TEXT,
  ip TEXT,
  area TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  n INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_audit_log ON audit_log(ts);`);

export const AUDIT_AREAS = {
  login: 'Anmeldung', users: 'Benutzer', settings: 'Einstellungen', backup: 'Backup', planner: 'Planer', docs: 'Dokumente', files: 'Dateien',
  inventory: 'Inventar', proxmox: 'Proxmox', services: 'Dienste', network: 'Netzwerk', rack: 'Serverschrank', homeassistant: 'Home Assistant',
};

const AREA_NAMES = {
  planner: 'Planer', finance: 'Finanzen', food: 'Essen', wishlist: 'Wunschliste', travel: 'Reisen', journal: 'Tagebuch', photos: 'Fotos', media: 'Filme & Serien',
  games: 'Spiele', music: 'Musik', draw: 'Zeichnen', proxmox: 'Proxmox', services: 'Dienste', network: 'Netzwerk', rack: 'Serverschrank', inventory: 'Inventar',
  docs: 'Dokumente', files: 'Dateien', letters: 'Briefe', homeassistant: 'Home Assistant',
};
const LEVEL = { view: 'ansehen', edit: 'bearbeiten' };
/** before: null for something new */
export function rightsChanged(before, after = {}) {
  return Object.entries(AREA_NAMES).filter(([id]) => (before?.[id] || '') !== (after[id] || ''))
    .map(([id, f]) => ({ f, a: before ? LEVEL[before[id]] || 'kein Zugriff' : '', b: LEVEL[after[id]] || 'kein Zugriff' }));
}

const MERGE = 15 * 60000;
const DAYS = { min: 30, max: 3650, normal: 365 };
export const auditDays = () => Number(getSetting('audit', {}).days) || DAYS.normal;

const list = (json) => { try { const v = JSON.parse(json || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

function merged(old, next) {
  const out = [...old];
  for (const d of next) {
    const i = out.findIndex((x) => x.f === d.f);
    if (i < 0) out.push(d);
    else if ('b' in d) out[i] = { ...out[i], b: d.b };
  }
  return out.slice(0, 40);
}

const readable = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? v.split('-').reverse().join('.') : v);

/** detail: [{ f: field, a: before, b: after }], a and b only where the values may be shown */
export function record(area, action, target = null, changed = [], { user = currentUser(), ip = user?.ip } = {}) {
  try {
    const detail = changed.map((d) => ('b' in d ? { ...d, a: readable(d.a), b: readable(d.b) } : d));
    runAsSystem(() => {
      const now = Date.now();
      const row = { ts: now, user_id: user?.id ?? null, username: user?.username ?? null, ip: ip ?? null, area, action, target: text(target, 200) };
      const last = db.prepare(`SELECT id, detail FROM audit_log WHERE user_id IS @user_id AND username IS @username AND ip IS @ip AND area = @area AND action = @action
        AND target IS @target AND ts > @since ORDER BY ts DESC LIMIT 1`).get({ ...row, ts: undefined, since: now - MERGE });
      if (last) db.prepare('UPDATE audit_log SET ts = ?, n = n + 1, detail = ? WHERE id = ?').run(now, JSON.stringify(merged(list(last.detail), detail)), last.id);
      else db.prepare('INSERT INTO audit_log (ts, user_id, username, ip, area, action, target, detail) VALUES (@ts, @user_id, @username, @ip, @area, @action, @target, @detail)').run({ ...row, detail: JSON.stringify(detail) });
    });
  } catch (e) { console.error('Protokoll:', e.message); }
}

export const trimAudit = () => db.prepare('DELETE FROM audit_log WHERE ts < ?').run(Date.now() - auditDays() * 86400000);

// Columns that are not listed here do not count as a change (status, times, counters).
const LABELS = {
  title: 'Titel', name: 'Name', hostname: 'Name', folder: 'Ordner', content: 'Text', category: 'Kategorie', manufacturer: 'Hersteller', model: 'Modell',
  serial: 'Seriennummer', purchase_date: 'Kaufdatum', price: 'Preis', vendor: 'Händler', warranty_until: 'Garantie bis', location: 'Ort', notes: 'Notizen',
  image: 'Bild', board_id: 'Board', extra: 'Zusatzfelder', categories: 'Kategorien', fields: 'Felder', custom: 'Zusatzfelder', url: 'Adresse',
  check_type: 'Prüfung', check_target: 'Prüfziel', expect_status: 'Statuscode', keyword: 'Stichwort', embed: 'Einbetten', notify: 'Meldungen', paused: 'Pausiert',
  maintenance: 'Wartungsfenster', icon: 'Symbol', units: 'Höhe', kind: 'Typ', position: 'Position', height: 'Höhe', side: 'Seite', color: 'Farbe', ip: 'IP-Adresse',
  mac: 'MAC-Adresse', vlan: 'VLAN', ports: 'Ports', port_count: 'Ports', inventory_id: 'Inventar', switch_device: 'Switch', switch_port: 'Switch-Port',
  monitor: 'Überwachung', snmp_community: 'SNMP-Zugang', snmp_profile: 'SNMP-Zugang', community: 'Community', auth_key: 'Anmelde-Passwort', priv_key: 'Verschlüsselungs-Passwort',
  username: 'Benutzername', version: 'Version', limits: 'Grenzwerte', may_be_off: 'Darf aus sein', plan_id: 'Netzplan', cidr: 'Netz', gateway: 'Gateway', dns: 'DNS',
  dhcp_range: 'DHCP-Bereich', label: 'Beschriftung', a: 'Von', b: 'Nach', due_date: 'Fällig am', due_time: 'Uhrzeit', priority: 'Priorität', repeat: 'Wiederholung',
  remind: 'Erinnerung', list_id: 'Liste', start_date: 'Datum', start_time: 'Uhrzeit', end_date: 'Ende', end_time: 'Endzeit', is_admin: 'Admin', archived: 'Archiviert',
};
const SHOWN = new Set(['title', 'name', 'hostname', 'folder', 'category', 'manufacturer', 'model', 'serial', 'purchase_date', 'price', 'vendor', 'warranty_until', 'location',
  'url', 'check_target', 'ip', 'mac', 'vlan', 'cidr', 'gateway', 'due_date', 'due_time', 'start_date', 'start_time', 'end_date', 'end_time', 'username']);

function changes(before, after) {
  const out = [];
  for (const [key, f] of Object.entries(LABELS)) {
    if (!(key in before) || (before[key] ?? '') === (after[key] ?? '')) continue;
    const [a, b] = [before[key], after[key]].map((v) => String(v ?? ''));
    out.push(SHOWN.has(key) && a.length <= 80 && b.length <= 80 ? { f, a, b } : { f });
  }
  return out;
}

const VERBS = { POST: 'angelegt', PUT: 'geändert', DELETE: 'gelöscht' };
// The routes take DOCS/0x5 for docs/5, so the log has to as well.
const plain = (path) => path.split('/').map((p) => (p && Number.isInteger(Number(p)) ? String(Number(p)) : p)).join('/');
const crud = (path, area, what, table, name = 'name', more = {}) => ({ re: new RegExp(`^${path}(?:/(\\d+))?$`, 'i'), area, what, table, name, ...more });
const one = (method, re, area, action, target = () => null, more = {}) => ({ method, re: new RegExp(re.source, 'i'), area, action, target, ...more });

const nameById = (table, id, column = 'name') => db.prepare(`SELECT ${column} AS n FROM ${table} WHERE id = ?`).get(Number(id) || 0)?.n ?? null;
const isPrivate = (row) => row.owner_id != null;
const guest = (id) => { const n = db.prepare('SELECT name FROM pve_backups WHERE vmid = ?').get(Number(id) || 0)?.name; return n ? `${n} (${id})` : `VM ${id}`; };
const count = (n, what) => `${n} ${what}`;

const POWER = { start: 'gestartet', stop: 'hart gestoppt', shutdown: 'heruntergefahren', reboot: 'neu gestartet', reset: 'zurückgesetzt', suspend: 'pausiert', resume: 'fortgesetzt' };
const SETTINGS = {
  proxmox: 'Proxmox', smtp: 'E-Mail', immich: 'Immich', airtrail: 'AirTrail', tmdb: 'TMDB', jellyfin: 'Jellyfin', igdb: 'IGDB', homeassistant: 'Home Assistant',
  spotify: 'Spotify', unifi: 'UniFi', oidc: 'Firmenkonto',
};

const RULES = [
  crud('docs', 'docs', 'Dokument', 'docs', 'title', { gone: (r) => r.deleted_at != null }),
  crud('inventory', 'inventory', 'Eintrag', 'inventory'),
  crud('inventory-boards', 'inventory', 'Board', 'inventory_boards'),
  crud('services', 'services', 'Dienst', 'services'),
  crud('subnets', 'network', 'Subnetz', 'subnets'),
  crud('net-devices', 'network', 'Gerät', 'net_devices', 'hostname'),
  crud('snmp-profiles', 'network', 'SNMP-Zugang', 'snmp_profiles'),
  crud('net-plans', 'network', 'Netzplan', 'net_plans'),
  crud('net-links', 'network', 'Verbindung im Netzplan', 'net_links', 'label'),
  crud('racks', 'rack', 'Rack', 'racks'),
  crud('rack-devices', 'rack', 'Rack-Gerät', 'rack_devices'),
  crud('rack-cables', 'rack', 'Kabel', 'rack_cables', 'label'),
  crud('notify-groups', 'settings', 'Benachrichtigungsgruppe', 'notify_groups'),
  crud('planner/lists', 'planner', 'Aufgabenliste', 'task_lists'),
  crud('planner/tasks', 'planner', 'Aufgabe', 'tasks', 'title', { hidden: isPrivate }),
  crud('planner/events', 'planner', 'Termin', 'events', 'title', { hidden: isPrivate }),
  one('POST', /^docs\/trash\/(\d+)\/restore$/, 'docs', () => 'Dokument wiederhergestellt', (m) => nameById('docs', m[1], 'title')),
  one('DELETE', /^docs\/trash\/(\d+)$/, 'docs', () => 'Dokument endgültig gelöscht', (m) => nameById('docs', m[1], 'title')),
  one('DELETE', /^docs\/trash$/, 'docs', () => 'Papierkorb geleert'),
  one('POST', /^docs\/(\d+)\/versions\/\d+\/restore$/, 'docs', () => 'Ältere Fassung wiederhergestellt', (m) => nameById('docs', m[1], 'title')),
  one('POST', /^planner\/tasks\/(\d+)\/done$/, 'planner', (m, req) => (req.body?.done === false ? 'Aufgabe wieder geöffnet' : 'Aufgabe erledigt'), (m) => nameById('tasks', m[1], 'title'),
    { skip: (m) => db.prepare('SELECT owner_id FROM tasks WHERE id = ?').get(Number(m[1]))?.owner_id != null }),
  one('POST', /^planner\/tasks\/clear-done$/, 'planner', () => 'Erledigte Aufgaben gelöscht', (m, req) => (req.body?.list_id ? nameById('task_lists', req.body.list_id) : Array.isArray(req.body?.ids) ? count(req.body.ids.length, req.body.ids.length === 1 ? 'Aufgabe' : 'Aufgaben') : 'alle Listen'), { skip: (m, req, answer) => answer && !answer.deleted }),
  one('PUT', /^planner\/settings$/, 'settings', () => 'Einstellungen geändert', () => 'Planer', { skip: (m, req) => !req.user.admin || !(req.body?.waste || 'state' in (req.body || {})) }),
  one('POST', /^racks\/(\d+)\/devices$/, 'rack', () => 'Rack-Gerät eingebaut', (m, req) => req.body?.name),
  one('POST', /^racks\/(\d+)\/cables$/, 'rack', () => 'Kabel angelegt', (m) => nameById('racks', m[1])),
  one('POST', /^net-devices\/bulk$/, 'network', (m, req) => ({ delete: 'Geräte gelöscht', set: 'Geräte geändert', group: 'Gruppe zugeordnet' })[req.body?.action], (m, req) => {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).slice(0, 2000);
    const names = ids.slice(0, 8).map((id) => nameById('net_devices', id, 'hostname')).filter(Boolean);
    return `${names.join(', ')}${ids.length > names.length ? ` und ${ids.length - names.length} weitere` : ''}`;
  }, { skip: (m, req) => !['delete', 'set', 'group'].includes(req.body?.action), detail: (m, req) => Object.keys(req.body?.values || {}).filter((k) => LABELS[k]).map((k) => ({ f: LABELS[k] })) }),
  one('POST', /^net-devices\/unifi\/import$/, 'network', () => 'Geräte aus UniFi übernommen'),
  one('PUT', /^net-devices\/(\d+)\/port-watch$/, 'network', () => 'Port-Überwachung geändert', (m) => nameById('net_devices', m[1], 'hostname')),
  one('POST', /^net-devices\/(\d+)\/wake$/, 'network', () => 'Gerät aufgeweckt', (m) => nameById('net_devices', m[1], 'hostname')),
  one('POST', /^net-neighbors\/ignore$/, 'network', (m, req) => (req.body?.ignored === false ? 'Neue Geräte wieder angezeigt' : 'Neue Geräte ausgeblendet'), (m, req) => count(req.body?.macs?.length || 0, 'Geräte')),
  one('POST', /^scan$/, 'network', () => 'Netz durchsucht', (m, req) => req.body?.cidr),
  one('PUT', /^wan\/settings$/, 'network', () => 'Internet-Überwachung geändert'),
  one('DELETE', /^wan\/speedtest$/, 'network', () => 'Geschwindigkeitstests gelöscht'),
  one('POST', /^proxmox\/action\/(qemu|lxc|vm|ct)\/(\d+)\/([a-z]+)$/, 'proxmox', (m) => `Gast ${POWER[m[3]] || m[3]}`, (m) => guest(m[2])),
  one('POST', /^proxmox\/console\/([a-z]+)\/(\d+)$/, 'proxmox', () => 'Konsole geöffnet', (m) => guest(m[2])),
  one('PUT', /^proxmox\/maintenance\/([^/]+)$/, 'proxmox', () => 'Wartungsfenster geändert', (m) => m[1]),
  one('PUT', /^proxmox\/backups\/(\d+)$/, 'proxmox', (m, req) => (req.body?.ignored ? 'Backup-Überwachung ausgeschaltet' : 'Backup-Überwachung eingeschaltet'), (m) => guest(m[1])),
  one('PUT', /^proxmox\/meta$/, 'proxmox', () => 'Inventar-Verknüpfung geändert', (m, req) => req.body?.node),
  one('DELETE', /^proxmox\/disks$/, 'proxmox', () => 'Fehlende Platte entfernt', (m, req) => req.query.id),
  one('POST', /^widgets\/ha\/toggle$/, 'homeassistant', () => 'Geschaltet', (m, req) => req.body?.entity_id ?? req.body?.id),
  one('PUT', /^widgets\/ha\/entities$/, 'homeassistant', () => 'Auswahl fürs Dashboard geändert'),
  one('PUT', /^modules$/, 'settings', () => 'Module geändert', (m, req) => (req.body?.off?.length ? `aus: ${req.body.off.join(', ')}` : 'alle an')),
  one('PUT', /^updates$/, 'settings', () => 'Einstellungen geändert', () => 'Updates'),
  one('PUT', /^settings\/([a-z]+)$/, 'settings', () => 'Einstellungen geändert', (m) => SETTINGS[m[1].toLowerCase()], { skip: (m, req) => !req.user.admin || !Object.hasOwn(SETTINGS, m[1].toLowerCase()) }),
  one('DELETE', /^settings\/unifi\/(\d+)$/, 'settings', () => 'UniFi-Anbindung entfernt', (m) => nameById('net_plans', m[1])),
  one('POST', /^settings\/unifi$/, 'settings', () => 'UniFi-Anbindung angelegt', (m, req) => req.body?.name),
  one('PUT', /^settings\/unifi\/(\d+)$/, 'settings', () => 'UniFi-Anbindung geändert', (m) => nameById('net_plans', m[1])),
];

function observe(rule, m, req, answer) {
  if (rule.table) {
    const read = (id) => db.prepare(`SELECT * FROM ${rule.table} WHERE id = ?`).get(Number(id));
    const before = m[1] ? read(m[1]) : null;
    if (m[1] && !before) return null;
    return () => {
      const after = read(before ? before.id : answer()?.id);
      const gone = !after || rule.gone?.(after);
      if (!before && !after) return null;
      if (rule.hidden && (after ? rule.hidden(after) : true) && (before ? rule.hidden(before) : true)) return null;
      const method = req.method === 'DELETE' && !gone ? 'PUT' : req.method;
      const detail = method === 'PUT' ? changes(before, after) : [];
      // it was private or becomes so: only that it happened, not what it says
      if (rule.hidden && before && after && rule.hidden(before) !== rule.hidden(after)) return [`${rule.what} ${rule.hidden(after) ? 'auf privat gestellt' : 'für alle freigegeben'}`, rule.hidden(after) ? before[rule.name] : after[rule.name], []];
      if (method === 'PUT' && !detail.length) return null;
      return [`${rule.what} ${VERBS[method]}`, (gone ? before : after)?.[rule.name], detail];
    };
  }
  if (rule.skip?.(m, req)) return null;
  const known = [rule.action(m, req), rule.target(m, req), rule.detail?.(m, req) || []];
  return () => (rule.skip?.(m, req, answer()) ? null : known);
}

export function audit(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  let path = '';
  try { path = plain(decodeURIComponent(req.path).replace(/^\/|\/$/g, '')); } catch { return next(); }
  const rule = RULES.find((r) => (!r.method || r.method === req.method) && r.re.test(path));
  if (!rule) return next();
  let body = null;
  let finish = null;
  try { finish = runAsSystem(() => observe(rule, rule.re.exec(path), req, () => body)); } catch (e) { console.error('Protokoll:', e.message); }
  if (!finish) return next();
  const { json } = res;
  // before the answer goes out, so that whoever has it also finds the entry
  res.json = (data) => {
    body = data;
    if (res.statusCode < 400) {
      try {
        const entry = runAsSystem(finish);
        if (entry) record(rule.area, ...entry, { user: req.user });
      } catch (e) { console.error('Protokoll:', e.message); }
    }
    return json.call(res, data);
  };
  return next();
}

export const auditRouter = express.Router();
auditRouter.use(['/audit', '/audit.csv'], adminOnly);

function* entries({ user, area, q, before }) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const [ts, id] = String(before || '').split('-').map(Number);
  const rows = db.prepare(`SELECT * FROM audit_log WHERE (@user IS NULL OR username = @user) AND (@area IS NULL OR area = @area)
    AND (@ts IS NULL OR ts < @ts OR (ts = @ts AND id < @id)) ORDER BY ts DESC, id DESC`)
    .iterate({ user: user ? String(user) : null, area: Object.hasOwn(AUDIT_AREAS, area) ? area : null, ts: Number.isFinite(ts) && before ? ts : null, id: Number.isFinite(id) ? id : 0 });
  for (const r of rows) {
    const e = { ...r, detail: list(r.detail) };
    const hay = `${e.username} ${e.action} ${e.target} ${e.ip} ${AUDIT_AREAS[e.area]} ${e.detail.map((d) => `${d.f} ${d.a ?? ''} ${d.b ?? ''}`).join(' ')}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) yield e;
  }
}

auditRouter.get('/audit', (req, res) => {
  const limit = Math.min(Math.max(Math.trunc(Number(req.query.limit)) || 100, 1), 500);
  const items = [];
  let more = false;
  for (const e of entries(req.query)) {
    if (items.length === limit) { more = true; break; }
    items.push(e);
  }
  res.json({
    items, more, days: auditDays(), areas: AUDIT_AREAS,
    users: db.prepare('SELECT DISTINCT username FROM shared.audit_log WHERE username IS NOT NULL ORDER BY username COLLATE NOCASE').all().map((r) => r.username),
  });
});

export const detailText = (detail) => detail.map((d) => ('b' in d ? `${d.f}: ${d.a ? `${d.a} → ` : ''}${d.b || '(leer)'}` : d.f)).join(', ');

auditRouter.get('/audit.csv', (req, res) => {
  const rows = [['Zeit', 'Benutzer', 'IP-Adresse', 'Bereich', 'Aktion', 'Eintrag', 'Einzelheiten', 'Anzahl']];
  for (const e of entries(req.query)) {
    rows.push([new Date(e.ts).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'medium' }), e.username, e.ip, AUDIT_AREAS[e.area] || e.area, e.action, e.target, detailText(e.detail), e.n]);
  }
  record('settings', 'Protokoll heruntergeladen');
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="nexus-protokoll-${isoDay()}.csv"`, 'Cache-Control': 'no-store' }).send(toCsv(rows));
});

auditRouter.put('/audit/settings', adminOnly, (req, res) => {
  const days = Math.round(Number(req.body?.days));
  if (!(days >= DAYS.min && days <= DAYS.max)) throw new HttpError(400, `Aufbewahren geht von ${DAYS.min} bis ${DAYS.max} Tagen`);
  const before = auditDays();
  setSetting('audit', { days });
  if (before !== days) record('settings', 'Einstellungen geändert', 'Protokoll', [{ f: 'Aufbewahren in Tagen', a: String(before), b: String(days) }]);
  trimAudit();
  res.json({ days });
});
