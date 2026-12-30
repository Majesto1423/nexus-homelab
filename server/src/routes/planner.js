import crypto from 'node:crypto';
import express from 'express';
import { db, getSetting, setSetting, ALERT_DEFAULTS, addColumn, allUsers, currentUser, runAs } from '../db.js';
import { can } from '../access.js';
import { choice } from '../alertchoice.js';
import { sendNtfy } from '../ntfy.js';
import { sendMail, testMessage } from '../mailer.js';
import { parseWindows } from '../maintenance.js';
import { allNodeWindows } from '../pvemaint.js';
import { calendarAgenda } from '../calendars.js';
import { fromOthers } from '../shares.js';
import { tell } from '../tell.js';
import { HttpError, ah, isDate, isoDay, ownKey, text, optDate } from '../util.js';
import { moduleJob, moduleOn, urlFilter } from '../modules.js';

db.exec(`
CREATE TABLE IF NOT EXISTS task_lists (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  icon TEXT,
  kind TEXT NOT NULL DEFAULT 'tasks',
  sort INTEGER DEFAULT 0,
  archived INTEGER DEFAULT 0,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY,
  list_id INTEGER NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  notes TEXT,
  due_date TEXT,
  due_time TEXT,
  priority INTEGER DEFAULT 0,
  repeat TEXT,
  remind INTEGER,
  done_at INTEGER,
  sort INTEGER DEFAULT 0,
  link_type TEXT,
  link_id TEXT,
  created_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tasks_list ON tasks(list_id, done_at, sort);
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date);
CREATE TABLE IF NOT EXISTS task_log (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  due_date TEXT,
  done_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_log ON task_log(task_id, done_at);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  start_date TEXT NOT NULL,
  start_time TEXT,
  end_date TEXT,
  end_time TEXT,
  location TEXT,
  notes TEXT,
  color TEXT,
  repeat TEXT,
  remind INTEGER,
  created_at INTEGER,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_events_start ON events(start_date);
CREATE TABLE IF NOT EXISTS waste_dates (
  day TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  color TEXT,
  PRIMARY KEY (day, type)
);
CREATE TABLE IF NOT EXISTS planner_checks (
  key TEXT PRIMARY KEY,
  done_at INTEGER NOT NULL
);
`);

// A task with an owner is seen by that person and by whoever it is assigned to (see the views in db.js). What is linked
// to private data can't be assigned.
addColumn('tasks', 'owner_id', 'INTEGER', () => {
  db.prepare("UPDATE tasks SET owner_id = (SELECT MIN(id) FROM users) WHERE link_type IN ('letter', 'trip', 'journal')").run();
});
const PRIVATE_LINKS = ['letter', 'trip', 'journal'];

// An event with an owner is seen by that person and by whoever it is assigned to (see the views in db.js).
addColumn('events', 'owner_id', 'INTEGER');
db.exec(`CREATE TABLE IF NOT EXISTS event_people (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_event_people_user ON event_people(user_id);
CREATE TABLE IF NOT EXISTS task_people (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_task_people_user ON task_people(user_id);
CREATE TABLE IF NOT EXISTS task_tags (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS task_tag_links (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES task_tags(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, tag_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_task_tag_links_tag ON task_tag_links(tag_id);`);

if (!db.prepare('SELECT id FROM task_lists LIMIT 1').get()) {
  db.prepare("INSERT INTO task_lists (name, color, icon, sort, created_at) VALUES ('Eingang', '#64748b', 'inbox', 0, ?)").run(Date.now());
}

export const LAYERS = {
  holidays: 'Feiertage',
  waste: 'Müllabfuhr',
  warranty: 'Garantien',
  trips: 'Reisen',
  maintenance: 'Wartungsfenster',
  food: 'Essensplan',
};

export const PLANNER_DEFAULTS = {
  layers: { holidays: true, waste: true, warranty: true, trips: true, maintenance: false, food: true },
  state: '',
  summary: true,
  summaryHour: 7,
  wasteReminder: true,
  wasteHour: 19,
  waste: { service: 'mymuell', city_id: '', city: '', street: '', street_id: '', area_id: '', bins: {} },
  icsToken: '',
};

export const plannerSettings = () => {
  const s = getSetting('planner', {});
  return {
    ...PLANNER_DEFAULTS,
    ...s,
    layers: Object.fromEntries(Object.keys(LAYERS).map((k) => [k, s.layers && k in s.layers ? !!s.layers[k] : PLANNER_DEFAULTS.layers[k]])),
    waste: { ...PLANNER_DEFAULTS.waste, ...(s.waste || {}) },
  };
};

// UTC math on ISO dates, so DST never shifts a day

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const toUtc = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const fromUtc = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso, n) => fromUtc(toUtc(iso) + n * 86400000);
const weekday = (iso) => new Date(toUtc(iso)).getUTCDay();
const diffDays = (a, b) => Math.round((toUtc(b) - toUtc(a)) / 86400000);

// the 31st becomes the 30th/28th and returns to the 31st later
export function addMonths(iso, months, day) {
  const y = +iso.slice(0, 4);
  const m = +iso.slice(5, 7) - 1 + months;
  const target = new Date(Date.UTC(y, m, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day || +iso.slice(8, 10), last));
  return fromUtc(target.getTime());
}

const optTime = (v, label) => {
  if (v === '' || v == null) return null;
  const t = String(v).trim().padStart(5, '0');
  if (!TIME_RE.test(t)) throw new HttpError(400, `${label}: bitte als HH:MM angeben`);
  return t;
};
const color = (v) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v : null);
const MAX_REMIND_DAYS = 28; // the longest choice in the form
const optMinutes = (v) => {
  if (v === '' || v == null || v === false) return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, 'Ungültige Erinnerung');
  if (n > MAX_REMIND_DAYS * 1440) throw new HttpError(400, 'Erinnern geht höchstens 4 Wochen vorher');
  return n;
};

// { every: n, unit: 'day'|'week'|'month'|'year', days: [0..6] (weekly only), from: 'due'|'done', until: date, skip:
// [dates] }

const UNITS = ['day', 'week', 'month', 'year'];

export function normalizeRepeat(input) {
  if (input === null || input === undefined || input === '' || input === false) return null;
  let r = input;
  if (typeof r === 'string') {
    try { r = JSON.parse(r); } catch { throw new HttpError(400, 'Ungültige Wiederholung'); }
  }
  if (!r || !UNITS.includes(r.unit)) throw new HttpError(400, 'Ungültige Wiederholung');
  const every = Math.min(Math.max(Math.round(Number(r.every) || 1), 1), 365);
  const out = { every, unit: r.unit };
  if (r.unit === 'week' && Array.isArray(r.days)) {
    const days = [...new Set(r.days.map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    if (days.length) out.days = days;
  }
  if ((r.unit === 'month' || r.unit === 'year') && Number.isInteger(Number(r.day)) && r.day >= 1 && r.day <= 31) out.day = Number(r.day);
  if (r.from === 'done') out.from = 'done';
  if (r.until) out.until = optDate(r.until, 'Wiederholen bis');
  if (Array.isArray(r.skip)) {
    const skip = [...new Set(r.skip.filter(isDate))].sort().slice(-200);
    if (skip.length) out.skip = skip;
  }
  return JSON.stringify(out);
}

export const parseRepeat = (json) => {
  if (!json) return null;
  try { return typeof json === 'string' ? JSON.parse(json) : json; } catch { return null; }
};

const monday = (iso) => addDays(iso, -((weekday(iso) + 6) % 7));

// `anchor` is the series start: it keeps the day of month and the week rhythm
export function nextOccurrence(rule, iso, anchor = iso) {
  const n = rule.every || 1;
  switch (rule.unit) {
    case 'day': return addDays(iso, n);
    case 'week': {
      if (!rule.days?.length) return addDays(iso, 7 * n);
      const order = (d) => (d + 6) % 7;
      const days = [...rule.days].sort((a, b) => order(a) - order(b));
      const later = days.find((d) => order(d) > order(weekday(iso)));
      if (later !== undefined) return addDays(iso, order(later) - order(weekday(iso)));
      const weeks = Math.floor(diffDays(monday(anchor), monday(iso)) / 7);
      const skipWeeks = n - (((weeks % n) + n) % n);
      return addDays(monday(iso), 7 * (skipWeeks || n) + order(days[0]));
    }
    case 'month': return addMonths(iso, n, rule.day || +anchor.slice(8, 10));
    case 'year': return addMonths(iso, 12 * n, rule.day || +anchor.slice(8, 10));
    default: return null;
  }
}

export function occurrences(start, rule, from, to, limit = 800) {
  if (!rule) return start >= from && start <= to ? [start] : [];
  const out = [];
  const skip = new Set(rule.skip || []);
  let d = start;
  if (rule.unit === 'week' && rule.days?.length && !rule.days.includes(weekday(d))) d = nextOccurrence(rule, d, start);
  // weekly ones a round early, so that no chosen day is missed
  if (rule.unit === 'day' && d < from) d = addDays(d, Math.floor(diffDays(d, from) / rule.every) * rule.every);
  if (rule.unit === 'week' && d < from) d = addDays(d, Math.max(0, Math.floor(diffDays(d, from) / 7 / rule.every) - 1) * 7 * rule.every);
  for (let i = 0; d && d <= to && i < 5000; i++) {
    if (rule.until && d > rule.until) break;
    if (d >= from && !skip.has(d)) {
      out.push(d);
      if (out.length >= limit) break;
    }
    d = nextOccurrence(rule, d, start);
  }
  return out;
}

function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export const STATES = {
  '': 'Nur bundesweite',
  BW: 'Baden-Württemberg', BY: 'Bayern', BE: 'Berlin', BB: 'Brandenburg', HB: 'Bremen', HH: 'Hamburg', HE: 'Hessen',
  MV: 'Mecklenburg-Vorpommern', NI: 'Niedersachsen', NW: 'Nordrhein-Westfalen', RP: 'Rheinland-Pfalz', SL: 'Saarland',
  SN: 'Sachsen', ST: 'Sachsen-Anhalt', SH: 'Schleswig-Holstein', TH: 'Thüringen',
};

export function holidays(year, state = '') {
  const e = easter(year);
  const y = (md) => `${year}-${md}`;
  const list = [
    [y('01-01'), 'Neujahr'], [addDays(e, -2), 'Karfreitag'], [addDays(e, 1), 'Ostermontag'], [y('05-01'), 'Tag der Arbeit'],
    [addDays(e, 39), 'Christi Himmelfahrt'], [addDays(e, 50), 'Pfingstmontag'], [y('10-03'), 'Tag der Deutschen Einheit'],
    [y('12-25'), '1. Weihnachtstag'], [y('12-26'), '2. Weihnachtstag'],
  ];
  const has = (...states) => states.includes(state);
  if (has('BW', 'BY', 'ST')) list.push([y('01-06'), 'Heilige Drei Könige']);
  if (has('BE', 'MV')) list.push([y('03-08'), 'Frauentag']);
  if (has('BB')) list.push([e, 'Ostersonntag'], [addDays(e, 49), 'Pfingstsonntag']);
  if (has('BW', 'BY', 'HE', 'NW', 'RP', 'SL')) list.push([addDays(e, 60), 'Fronleichnam']);
  if (has('SL', 'BY')) list.push([y('08-15'), 'Mariä Himmelfahrt']);
  if (has('TH')) list.push([y('09-20'), 'Weltkindertag']);
  if (has('BB', 'HB', 'HH', 'MV', 'NI', 'SN', 'ST', 'SH', 'TH')) list.push([y('10-31'), 'Reformationstag']);
  if (has('BW', 'BY', 'NW', 'RP', 'SL')) list.push([y('11-01'), 'Allerheiligen']);
  if (has('SN')) {
    // Wednesday before 23 November
    let d = y('11-22');
    while (weekday(d) !== 3) d = addDays(d, -1);
    list.push([d, 'Buß- und Bettag']);
  }
  return list.map(([date, name]) => ({ date, name })).sort((a, b) => a.date.localeCompare(b.date));
}

const WASTE_SERVICES = new Set(['mymuell']);
const wasteUrl = (service) => process.env.WASTE_API_URL || `https://${service}.jumomind.com/mmapp/api.php`;
const wasteCache = new Map();

async function wasteGet(service, params, ttl = 0) {
  if (!WASTE_SERVICES.has(service)) throw new HttpError(400, 'Unbekannter Abfall-Dienst');
  const url = `${wasteUrl(service)}?${new URLSearchParams(params)}`;
  const hit = wasteCache.get(url);
  if (ttl && hit && Date.now() - hit.at < ttl) return hit.value;
  const res = await fetch(url, { headers: { Accept: 'application/json', 'Accept-Encoding': 'identity' }, signal: AbortSignal.timeout(15000) })
    .catch((e) => { throw new HttpError(502, `Abfallkalender nicht erreichbar (${e.cause?.code || e.message})`); });
  if (!res.ok) throw new HttpError(502, `Abfallkalender antwortet mit ${res.status}`);
  const value = await res.json().catch(() => { throw new HttpError(502, 'Abfallkalender liefert keine gültigen Daten'); });
  if (ttl) {
    // the address holds values from the request, so the cache must not grow without end
    if (wasteCache.size >= 200) {
      for (const [k, v] of wasteCache) if (Date.now() - v.at >= DAY) wasteCache.delete(k);
      if (wasteCache.size >= 200) wasteCache.clear();
    }
    wasteCache.set(url, { at: Date.now(), value });
  }
  return value;
}

const DAY = 86400000;
export const wasteCities = (service = 'mymuell') => wasteGet(service, { r: 'cities_web' }, DAY)
  .then((list) => list.map((c) => ({ id: String(c.id), name: c.name, area_id: String(c.area_id), has_streets: !!c.has_streets })));
export const wasteStreets = (service, cityId) => wasteGet(service, { r: 'streets', city_id: cityId }, DAY)
  .then((list) => list.map((s) => ({ id: String(s.id), name: s.name, area_id: String(s.area_id), houseNumbers: s.houseNumbers || null })));
export const wasteTypes = (service, cityId, areaId) => wasteGet(service, { r: 'trash', city_id: cityId, area_id: areaId }, DAY)
  .then((list) => list.map((t) => ({ type: t.name, title: t.title, color: t.color ? `#${String(t.color).replace(/^#/, '')}` : null })));

export async function refreshWaste() {
  const w = plannerSettings().waste;
  if (!w.city_id || !w.area_id) return { configured: false, count: 0 };
  const [types, dates] = await Promise.all([
    wasteTypes(w.service, w.city_id, w.area_id),
    wasteGet(w.service, { r: 'dates/0', city_id: w.city_id, area_id: w.area_id, ws: 3 }),
  ]);
  const byType = new Map(types.map((t) => [t.type, t]));
  const today = isoDay();
  const rows = (Array.isArray(dates) ? dates : []).filter((d) => isDate(d.day) && d.trash_name);
  db.transaction(() => {
    db.prepare('DELETE FROM waste_dates WHERE day >= ?').run(today);
    const ins = db.prepare('INSERT OR REPLACE INTO waste_dates (day, type, title, color) VALUES (?, ?, ?, ?)');
    for (const d of rows) {
      if (d.day < today) continue;
      const t = byType.get(d.trash_name);
      ins.run(d.day, d.trash_name, t?.title || d.title || d.trash_name, t?.color || (d.color ? `#${d.color}` : null));
    }
  })();
  setSetting('planner_waste_state', { at: Date.now(), count: rows.length, last: rows.map((r) => r.day).sort().pop() || null, error: null });
  return { configured: true, count: rows.length };
}

const wasteBins = () => plannerSettings().waste.bins || {};
export function wasteOn(from, to) {
  const bins = wasteBins();
  return db.prepare('SELECT * FROM waste_dates WHERE day >= ? AND day <= ? ORDER BY day, title').all(from, to).filter((r) => bins[r.type] !== false);
}

function listValues(b) {
  const name = text(b?.name, 60);
  if (!name) throw new HttpError(400, 'Bitte einen Namen angeben');
  return { name, color: color(b.color), icon: text(b.icon, 30), archived: b.archived ? 1 : 0 };
}

function taskValues(b, prev = {}) {
  const v = { ...prev };
  if ('title' in b || !prev.title) {
    v.title = text(b.title, 300);
    if (!v.title) throw new HttpError(400, 'Bitte einen Titel angeben');
  }
  if ('list_id' in b || !prev.list_id) {
    const id = Number(b.list_id) || db.prepare("SELECT id FROM task_lists WHERE archived = 0 AND kind = 'tasks' ORDER BY sort, id LIMIT 1").get()?.id;
    if (!db.prepare("SELECT id FROM task_lists WHERE id = ? AND kind = 'tasks'").get(id)) throw new HttpError(400, 'Die Liste gibt es nicht');
    v.list_id = id;
  }
  if ('parent_id' in b) {
    v.parent_id = Number(b.parent_id) || null;
    if (v.parent_id) {
      const parent = db.prepare('SELECT id, list_id, parent_id, owner_id FROM tasks WHERE id = ?').get(v.parent_id);
      if (!parent) throw new HttpError(400, 'Die übergeordnete Aufgabe gibt es nicht');
      if (parent.parent_id) throw new HttpError(400, 'Unteraufgaben können keine eigenen Unteraufgaben haben');
      if (prev.id && parent.id === prev.id) throw new HttpError(400, 'Eine Aufgabe kann nicht ihre eigene Unteraufgabe sein');
      v.list_id = parent.list_id;
      v.owner_id = parent.owner_id;
    }
  }
  if ('notes' in b) v.notes = text(b.notes, 20000);
  if ('due_date' in b) v.due_date = optDate(b.due_date, 'Fälligkeit');
  if ('due_time' in b) v.due_time = optTime(b.due_time, 'Uhrzeit');
  if (!v.due_date) v.due_time = null;
  if ('priority' in b) v.priority = Math.min(Math.max(Math.round(Number(b.priority) || 0), 0), 3);
  if ('repeat' in b) v.repeat = normalizeRepeat(b.repeat);
  if (v.repeat && !v.due_date) throw new HttpError(400, 'Für eine Wiederholung bitte ein Fälligkeitsdatum angeben');
  if (v.repeat && ('due_date' in b || 'repeat' in b)) {
    const r = JSON.parse(v.repeat);
    if (r.unit === 'month' || r.unit === 'year') v.repeat = normalizeRepeat({ ...r, day: +v.due_date.slice(8, 10) });
  }
  if ('remind' in b) v.remind = optMinutes(b.remind);
  if ('link_type' in b) {
    v.link_type = ['trip', 'inventory', 'service', 'doc', 'journal', 'letter'].includes(b.link_type) ? b.link_type : null;
    v.link_id = v.link_type ? text(b.link_id, 40) : null;
    if (!v.link_id) v.link_type = null;
  }
  if (!v.parent_id) {
    if ('private' in b) v.owner_id = b.private ? currentUser().id : null;
    if (PRIVATE_LINKS.includes(v.link_type)) v.owner_id = currentUser().id;
  }
  return v;
}

const foreign = (t) => t.owner_id != null && t.owner_id !== currentUser()?.id;
const taskRow = (t) => (t ? { ...t, repeat: parseRepeat(t.repeat), private: t.owner_id != null } : t);

function linkTitle(type, id) {
  const q = {
    trip: 'SELECT title AS t FROM trips WHERE id = ?',
    inventory: 'SELECT name AS t FROM inventory WHERE id = ?',
    service: 'SELECT name AS t FROM services WHERE id = ?',
    doc: 'SELECT title AS t FROM docs WHERE id = ?',
    journal: 'SELECT COALESCE(title, date) AS t FROM journal_entries WHERE date = ?',
    letter: 'SELECT title AS t FROM letters WHERE id = ?',
  }[type];
  try { return q ? db.prepare(q).get(id)?.t || null : null; } catch { return null; }
}
const LINK_MODULE = { trip: 'travel', inventory: 'inventory', service: 'services', doc: 'docs', journal: 'journal', letter: 'letters' };
const LINK_URL = {
  trip: (id) => `/travel/${id}`, inventory: () => '/inventory', service: (id) => `/services/${id}`,
  doc: (id) => `/docs/${id}`, journal: (id) => `/journal/${id}`,
  letter: (id) => `/docs/briefe/${id}`,
};
const withLink = (t) => (t.link_type && moduleOn(LINK_MODULE[t.link_type]) ? { ...t, link: { type: t.link_type, id: t.link_id, title: linkTitle(t.link_type, t.link_id), url: LINK_URL[t.link_type]?.(t.link_id) } } : t);

export function listsWithCounts() {
  const today = isoDay();
  return db.prepare(`SELECT l.*,
      (SELECT COUNT(*) FROM tasks t WHERE t.list_id = l.id AND t.done_at IS NULL AND t.parent_id IS NULL) AS open,
      (SELECT COUNT(*) FROM tasks t WHERE t.list_id = l.id AND t.done_at IS NULL AND t.parent_id IS NULL AND t.due_date IS NOT NULL AND t.due_date < ?) AS overdue,
      (SELECT COUNT(*) FROM tasks t WHERE t.list_id = l.id AND t.done_at IS NOT NULL AND t.parent_id IS NULL) AS done
    FROM task_lists l WHERE l.kind = 'tasks' ORDER BY l.archived, l.sort, l.id`).all(today);
}

function setDone(task, done) {
  setDoneInner(task, done);
  if (task.link_type !== 'letter') return;
  const now = db.prepare('SELECT done_at FROM tasks WHERE id = ?').get(task.id);
  try {
    db.prepare('UPDATE letters SET status = ?, updated_at = ? WHERE id = ? AND task_id = ?').run(now?.done_at ? 'done' : 'open', Date.now(), Number(task.link_id), task.id);
  } catch (e) {
    console.error('Brief-Status nicht aktualisiert:', e.message);
  }
}

function setDoneInner(task, done) {
  const now = Date.now();
  const rule = parseRepeat(task.repeat);
  if (done) {
    if (task.done_at) return;
    if (rule && task.due_date) {
      db.prepare('INSERT INTO task_log (task_id, due_date, done_at) VALUES (?, ?, ?)').run(task.id, task.due_date, now);
      const today = isoDay();
      const base = rule.from === 'done' && today > task.due_date ? today : task.due_date;
      let next = nextOccurrence(rule, base, task.due_date);
      while (next && rule.skip?.includes(next)) next = nextOccurrence(rule, next, task.due_date);
      if (next && (!rule.until || next <= rule.until)) {
        db.prepare('UPDATE shared.tasks SET due_date = ?, updated_at = ? WHERE id = ?').run(next, now, task.id);
        db.prepare('UPDATE shared.tasks SET done_at = NULL WHERE parent_id = ?').run(task.id);
        return;
      }
    }
    db.prepare('UPDATE shared.tasks SET done_at = ?, updated_at = ? WHERE id = ?').run(now, now, task.id);
    return;
  }
  if (rule && !task.done_at) {
    const last = db.prepare('SELECT * FROM task_log WHERE task_id = ? ORDER BY done_at DESC, id DESC LIMIT 1').get(task.id);
    if (!last) return;
    db.prepare('DELETE FROM task_log WHERE id = ?').run(last.id);
    db.prepare('UPDATE shared.tasks SET due_date = ?, updated_at = ? WHERE id = ?').run(last.due_date, now, task.id);
    return;
  }
  if (rule && task.done_at) db.prepare('DELETE FROM task_log WHERE id = (SELECT id FROM task_log WHERE task_id = ? ORDER BY done_at DESC, id DESC LIMIT 1)').run(task.id);
  db.prepare('UPDATE shared.tasks SET done_at = NULL, updated_at = ? WHERE id = ?').run(now, task.id);
}

function eventValues(b) {
  const title = text(b?.title, 300);
  if (!title) throw new HttpError(400, 'Bitte einen Titel angeben');
  const start_date = optDate(b.start_date, 'Datum');
  if (!start_date) throw new HttpError(400, 'Bitte ein Datum angeben');
  const v = {
    title,
    start_date,
    start_time: optTime(b.start_time, 'Beginn'),
    end_date: optDate(b.end_date, 'Enddatum'),
    end_time: optTime(b.end_time, 'Ende'),
    location: text(b.location, 200),
    notes: text(b.notes, 20000),
    color: color(b.color),
    repeat: normalizeRepeat(b.repeat),
    remind: optMinutes(b.remind),
  };
  if (v.end_date && v.end_date < v.start_date) throw new HttpError(400, 'Das Ende liegt vor dem Beginn');
  if (v.end_date === v.start_date) v.end_date = null;
  if (!v.start_time) v.end_time = null;
  if (v.start_time && v.end_time && !v.end_date && v.end_time <= v.start_time) throw new HttpError(400, 'Das Ende liegt vor dem Beginn');
  return v;
}

const plannerPeople = () => allUsers().filter((u) => can('planner', 'view', u));
const nameOf = (id) => allUsers().find((u) => u.id === id)?.username || null;
const peopleOf = (id) => db.prepare('SELECT user_id FROM event_people WHERE event_id = ? ORDER BY user_id').all(id).map((r) => r.user_id);

function eventRow(id) {
  const e = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(id));
  if (!e) throw new HttpError(404, 'Termin nicht gefunden');
  const { owner_id, ...rest } = e;
  return { ...rest, repeat: parseRepeat(e.repeat), private: owner_id != null, people: peopleOf(e.id), owner: owner_id ? nameOf(owner_id) : null, mayEdit: owner_id == null || owner_id === currentUser().id };
}

function editable(id) {
  const e = eventRow(id);
  if (!e.mayEdit) throw new HttpError(403, `Diesen Termin kann nur ${e.owner || 'die Person'} ändern, die ihn angelegt hat`);
  return e;
}

const idsOf = (input) => [...new Set((Array.isArray(input) ? input : []).map((x) => Number(x?.id ?? x)))];
function allowedPeople(input) {
  const allowed = new Set(plannerPeople().map((u) => u.id));
  return idsOf(input).filter((u) => allowed.has(u));
}

function savePeople(id, input) {
  const people = allowedPeople(input);
  db.prepare('DELETE FROM shared.event_people WHERE event_id = ?').run(id);
  const add = db.prepare('INSERT INTO shared.event_people (event_id, user_id) VALUES (?, ?)');
  for (const u of people) add.run(id, u);
}

/** Returns the function that adds people, tags and a foreign owner to a task; with `id` only for that one. */
function taskExtras(id = null) {
  const names = new Map(allUsers().map((u) => [u.id, u.username]));
  const people = new Map();
  const tags = new Map();
  const put = (map, key, value) => (map.has(key) ? map.get(key).push(value) : map.set(key, [value]));
  for (const r of db.prepare('SELECT task_id, user_id FROM task_people WHERE @id IS NULL OR task_id = @id ORDER BY user_id').all({ id })) put(people, r.task_id, { id: r.user_id, name: names.get(r.user_id) });
  for (const { task_id, ...tag } of db.prepare(`SELECT l.task_id, g.id, g.name, g.color FROM task_tag_links l JOIN task_tags g ON g.id = l.tag_id
    WHERE @id IS NULL OR l.task_id = @id ORDER BY g.name COLLATE NOCASE`).all({ id })) put(tags, task_id, tag);
  return (t) => ({ ...t, people: people.get(t.id) || [], tags: tags.get(t.id) || [], owner: foreign(t) ? names.get(t.owner_id) || null : null });
}
const fullTask = (id) => withLink(taskExtras(id)(taskRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id))));

/** Returns whom the task was not assigned to before. */
function saveTaskLinks(task, b) {
  if (task.parent_id) return [];
  const before = db.prepare('SELECT user_id FROM task_people WHERE task_id = ?').all(task.id).map((r) => r.user_id);
  const people = PRIVATE_LINKS.includes(task.link_type) ? [] : 'people' in b ? allowedPeople(b.people) : before;
  if (people.join() !== before.join()) {
    db.prepare('DELETE FROM shared.task_people WHERE task_id = ?').run(task.id);
    const add = db.prepare('INSERT INTO shared.task_people (task_id, user_id) VALUES (?, ?)');
    for (const u of people) add.run(task.id, u);
  }
  if ('tags' in b) {
    db.prepare('DELETE FROM shared.task_tag_links WHERE task_id = ?').run(task.id);
    const add = db.prepare('INSERT INTO shared.task_tag_links (task_id, tag_id) SELECT ?, id FROM task_tags WHERE id = ?');
    for (const tag of idsOf(b.tags)) add.run(task.id, tag);
  }
  return people.filter((u) => !before.includes(u));
}

function tellAssigned(people, t) {
  const me = currentUser();
  const when = t.due_date ? `fällig ${new Date(`${t.due_date}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${t.due_time ? `, ${t.due_time} Uhr` : ''}` : 'ohne Datum';
  for (const id of people.filter((p) => p !== me.id)) {
    tell(id, 'tasks', 'Planer', `${me.username}: Neue Aufgabe „${t.title}“ (${when})`, {
      title: `Neue Aufgabe „${t.title}“`, text: `${when[0].toUpperCase()}${when.slice(1)}\nvon ${me.username}`,
      extra: { tags: ['clipboard'], click: `homelab://open/planner/tasks?task=${t.id}` },
    });
  }
}

// A tag that is only on tasks this person can't see is left out, its name may say too much.
function visibleTags() {
  return db.prepare(`SELECT g.id, g.name, g.color, (SELECT COUNT(*) FROM task_tag_links l JOIN tasks t ON t.id = l.task_id WHERE l.tag_id = g.id) AS tasks,
    EXISTS (SELECT 1 FROM task_tag_links l WHERE l.tag_id = g.id) AS used FROM task_tags g`).all()
    .filter((g) => g.tasks || !g.used).map(({ used, ...g }) => g).sort((a, b) => a.name.localeCompare(b.name, 'de'));
}
const TAG_COLORS = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#64748b'];
const sameName = (name) => db.prepare('SELECT id, name, color FROM task_tags').all().find((g) => g.name.toLocaleLowerCase('de') === name.toLocaleLowerCase('de'));
function tagName(b) {
  const name = text(String(b?.name ?? '').replace(/^[\s#]+/, ''), 40);
  if (!name) throw new HttpError(400, 'Bitte einen Namen angeben');
  return name;
}

function eventWhen(e) {
  const day = new Date(`${e.start_date}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return `${day}${e.start_time ? `, ${e.start_time} Uhr` : ''}${e.location ? `, ${e.location}` : ''}`;
}

/** never for the person who made the change */
function tellPeople(people, title, e) {
  const me = currentUser();
  for (const id of people.filter((p) => p !== me.id)) {
    tell(id, 'events', 'Planer', `${me.username}: ${title} „${e.title}“ (${eventWhen(e)})`, {
      title: `${title} „${e.title}“`, text: `${eventWhen(e)}\nvon ${me.username}`,
      extra: { tags: ['calendar'], click: `homelab://open/planner?event=${e.id}&edate=${e.start_date}` },
    });
  }
}

// item: { key, source, kind, date, end_date?, time?, end_time?, title, sub?, color?, url?, id?, done?, projected?, people?, others? }

const SOURCE_COLOR = {
  holidays: '#dc2626', waste: '#78716c', food: '#ea580c', warranty: '#d97706', trips: '#7c3aed', maintenance: '#64748b',
};
const safe = (fn) => { try { return fn(); } catch (e) { if (!/no such table|no such column/.test(e.message)) console.error('Planer:', e.message); return []; } };

function taskItems(from, to, { projected = true } = {}) {
  const lists = new Map(db.prepare("SELECT id, name, color FROM task_lists WHERE kind = 'tasks'").all().map((l) => [l.id, l]));
  const items = [];
  const me = currentUser()?.id;
  const extras = taskExtras();
  const rows = db.prepare(`SELECT * FROM tasks WHERE due_date IS NOT NULL AND parent_id IS NULL
    AND ((done_at IS NULL AND (due_date <= ? OR repeat IS NOT NULL)) OR (done_at IS NOT NULL AND due_date >= ? AND due_date <= ?))`).all(to, from, to);
  for (const t of rows) {
    const list = lists.get(t.list_id);
    const { people } = extras(t);
    const base = { people: people.map((p) => p.name).filter(Boolean), others: people.length > 0 && !people.some((p) => p.id === me), source: 'task', kind: 'task', id: t.id, time: t.due_time, title: t.title, sub: list?.name, color: list?.color, priority: t.priority, url: `/planner/tasks?task=${t.id}`, repeat: !!t.repeat, list_id: t.list_id };
    if (t.due_date >= from && t.due_date <= to) items.push({ ...base, key: `task:${t.id}`, date: t.due_date, done: !!t.done_at });
    const rule = parseRepeat(t.repeat);
    if (projected && rule && !t.done_at) {
      // an overdue repeating task does not fill the past with copies
      const start = [addDays(t.due_date, 1), from, isoDay()].sort().pop();
      const later = occurrences(t.due_date, rule, start, to, 120).filter((d) => d > t.due_date);
      for (const d of later) items.push({ ...base, key: `task:${t.id}:${d}`, date: d, projected: true });
    }
  }
  for (const l of db.prepare(`SELECT g.due_date, g.done_at, t.id, t.title, t.list_id, t.due_time FROM task_log g JOIN tasks t ON t.id = g.task_id
      WHERE g.due_date >= ? AND g.due_date <= ? AND t.parent_id IS NULL`).all(from, to)) {
    const list = lists.get(l.list_id);
    items.push({ key: `tasklog:${l.id}:${l.due_date}`, source: 'task', kind: 'task', id: l.id, date: l.due_date, time: l.due_time, title: l.title, sub: list?.name, color: list?.color, done: true, logged: true, url: `/planner/tasks?task=${l.id}` });
  }
  return items;
}

function eventItems(from, to) {
  const items = [];
  const me = currentUser()?.id;
  const names = new Map(allUsers().map((u) => [u.id, u.username]));
  const assigned = new Map();
  for (const r of db.prepare('SELECT event_id, user_id FROM event_people ORDER BY user_id').all()) assigned.set(r.event_id, [...(assigned.get(r.event_id) || []), r.user_id]);
  for (const e of db.prepare('SELECT * FROM events WHERE start_date <= ? AND (repeat IS NOT NULL OR COALESCE(end_date, start_date) >= ?)').all(to, from)) {
    const rule = parseRepeat(e.repeat);
    const span = e.end_date ? diffDays(e.start_date, e.end_date) : 0;
    const people = assigned.get(e.id) || [];
    for (const d of occurrences(e.start_date, rule, addDays(from, -span), to)) {
      items.push({
        key: `event:${e.id}:${d}`, source: 'event', kind: 'event', id: e.id, date: d, end_date: span ? addDays(d, span) : null,
        time: e.start_time, end_time: e.end_time, title: e.title, sub: e.location, color: e.color, url: `/planner/calendar?event=${e.id}&date=${d}`,
        repeat: !!rule, remind: e.remind, private: e.owner_id != null, people: people.map((p) => names.get(p)).filter(Boolean),
        others: people.length > 0 && !people.includes(me),
      });
    }
  }
  return items;
}

const LAYER_ITEMS = {
  holidays(from, to, s) {
    const out = [];
    for (let y = +from.slice(0, 4); y <= +to.slice(0, 4); y++) {
      for (const h of holidays(y, s.state)) if (h.date >= from && h.date <= to) out.push({ key: `holiday:${h.date}`, date: h.date, title: h.name, sub: 'Feiertag' });
    }
    return out;
  },
  waste(from, to) {
    return wasteOn(from, to).map((w) => ({ key: `waste:${w.day}:${w.type}`, date: w.day, title: w.title, sub: 'Abholung', color: w.color, wasteType: w.type }));
  },
  warranty(from, to) {
    return db.prepare('SELECT id, name, warranty_until FROM inventory WHERE warranty_until >= ? AND warranty_until <= ?').all(from, to)
      .map((i) => ({ key: `warranty:${i.id}`, date: i.warranty_until, title: `Garantie endet: ${i.name}`, sub: 'Inventar', url: '/inventory' }));
  },
  trips(from, to) {
    const out = [];
    const LABEL = { flight: 'Flug', train: 'Zug', bus: 'Bus', car: 'Mietwagen', ferry: 'Fähre', stay: 'Check-in', other: 'Termin' };
    const add = (t, owner) => {
      const [mark, of] = owner ? [`${owner.id}-`, `?of=${owner.id}`] : ['', ''];
      if (t.start_date <= to && t.end_date >= from) {
        out.push({ key: `trip:${mark}${t.id}`, date: t.start_date, end_date: t.end_date !== t.start_date ? t.end_date : null, title: t.title, sub: [t.destination, owner && `von ${owner.name}`].filter(Boolean).join(' · ') || null, url: `/travel/${t.id}${of}`, color: color(t.color) || undefined });
      }
      for (const b of db.prepare('SELECT * FROM trip_bookings WHERE trip_id = ? AND start_date >= ? AND start_date <= ?').all(t.id, from, to)) {
        const route = [b.from_place, b.to_place].filter(Boolean).join(' → ');
        out.push({ key: `booking:${mark}${b.id}`, date: b.start_date, time: TIME_RE.test(b.start_time || '') ? b.start_time : null, title: `${LABEL[b.kind] || 'Termin'}: ${route || b.title}`, sub: b.booking_ref ? `Buchung ${b.booking_ref}` : b.title, url: `/travel/${b.trip_id}/bookings${of}` });
      }
    };
    for (const t of db.prepare('SELECT * FROM trips').all()) add(t, null);
    fromOthers('trip', (t, { owner }) => add(t, owner));
    return out;
  },
  food(from, to) {
    const MEAL = { breakfast: 'Frühstück', lunch: 'Mittag', dinner: 'Abend', snack: 'Snack' };
    const ORDER = { breakfast: '07:00', lunch: '12:00', dinner: '18:30', snack: '15:00' };
    return db.prepare('SELECT p.id, p.date, p.meal, p.title, p.servings, p.cooked_at, r.title AS recipe FROM meal_plan p LEFT JOIN recipes r ON r.id = p.recipe_id WHERE p.date >= ? AND p.date <= ? ORDER BY p.date, p.sort')
      .all(from, to).map((p) => ({ key: `food:${p.id}`, date: p.date, title: `${MEAL[p.meal] || ''}: ${p.recipe || p.title || 'Essen'}`, sub: p.servings && p.servings !== 1 ? `${String(p.servings).replace('.', ',')} Portionen` : 'Essensplan', url: `/food?date=${p.date}`, done: !!p.cooked_at, order: ORDER[p.meal] }));
  },
  maintenance(from, to) {
    const out = [];
    const span = diffDays(from, to);
    if (span > 62) return out;
    for (const s of db.prepare("SELECT id, name, maintenance FROM services WHERE maintenance IS NOT NULL AND maintenance != ''").all()) {
      for (const w of parseWindows(s.maintenance)) {
        for (let i = 0; i <= span; i++) {
          const d = addDays(from, i);
          if (w.days.includes(weekday(d))) out.push({ key: `maint:${s.id}:${d}:${w.start}`, date: d, time: w.start, end_time: w.end, title: `Wartung: ${s.name}`, url: `/services/${s.id}` });
        }
      }
    }
    for (const { node, windows } of allNodeWindows()) {
      for (const w of windows) {
        for (let i = 0; i <= span; i++) {
          const d = addDays(from, i);
          if (w.days.includes(weekday(d))) out.push({ key: `maint:pve:${node}:${d}:${w.start}`, date: d, time: w.start, end_time: w.end, title: `Wartung: ${node}`, sub: 'Proxmox-Node', url: '/proxmox' });
        }
      }
    }
    return out;
  },
};

export function agenda(from, to, { layers, projected = true, calendars = true } = {}) {
  const s = plannerSettings();
  const on = layers || s.layers;
  const items = [...taskItems(from, to, { projected }), ...safe(() => eventItems(from, to))];
  for (const [layer, fn] of Object.entries(LAYER_ITEMS)) {
    if (!on[layer]) continue;
    for (const it of safe(() => fn(from, to, s))) items.push({ source: layer, kind: 'layer', ...it, color: it.color || SOURCE_COLOR[layer] });
  }
  if (calendars) for (const it of safe(() => calendarAgenda(from, to))) items.push({ kind: 'layer', ...it });
  const checks = new Set(db.prepare('SELECT key FROM planner_checks').all().map((c) => c.key));
  for (const it of items) if (it.source === 'waste') it.done = checks.has(`waste:${it.date}`);
  if (on.food) {
    for (const p of safe(() => db.prepare("SELECT p.date, r.title, r.prep_note FROM meal_plan p JOIN recipes r ON r.id = p.recipe_id WHERE r.prep_note IS NOT NULL AND r.prep_note != '' AND p.cooked_at IS NULL AND p.date > ? AND p.date <= ?").all(from, addDays(to, 1)))) {
      items.push({ key: `prep:${p.date}:${p.title}`, source: 'food', kind: 'layer', date: addDays(p.date, -1), title: `Vorbereiten: ${p.prep_note}`, sub: `für ${p.title}`, color: SOURCE_COLOR.food, url: `/food?date=${p.date}` });
    }
  }
  return items.filter(urlFilter()).sort((a, b) => a.date.localeCompare(b.date) || (a.time ? 1 : 0) - (b.time ? 1 : 0) || (a.time || '').localeCompare(b.time || '') || (a.order || '').localeCompare(b.order || '') || a.title.localeCompare(b.title, 'de'));
}

export const plannerRouter = express.Router();

plannerRouter.get('/planner/lists', (req, res) => res.json(listsWithCounts()));

plannerRouter.post('/planner/lists', (req, res) => {
  const v = listValues(req.body);
  v.sort = (db.prepare('SELECT MAX(sort) AS m FROM task_lists').get().m ?? -1) + 1;
  const { lastInsertRowid } = db.prepare('INSERT INTO task_lists (name, color, icon, archived, sort, created_at) VALUES (@name, @color, @icon, @archived, @sort, @created_at)').run({ ...v, created_at: Date.now() });
  res.json(listsWithCounts().find((l) => l.id === lastInsertRowid));
});

plannerRouter.put('/planner/lists/:id', (req, res) => {
  const id = Number(req.params.id);
  const v = listValues(req.body);
  if (!db.prepare('UPDATE task_lists SET name = @name, color = @color, icon = @icon, archived = @archived WHERE id = @id').run({ ...v, id }).changes) throw new HttpError(404, 'Liste nicht gefunden');
  res.json(listsWithCounts().find((l) => l.id === id));
});

plannerRouter.put('/planner/lists-order', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : [];
  const upd = db.prepare("UPDATE task_lists SET sort = ? WHERE id = ? AND kind = 'tasks'");
  db.transaction(() => ids.forEach((id, i) => upd.run(i, id)))();
  res.json({ ok: true });
});

plannerRouter.delete('/planner/lists/:id', (req, res) => {
  const id = Number(req.params.id);
  const other = db.prepare('SELECT id FROM task_lists WHERE id != ? ORDER BY archived, sort, id LIMIT 1').get(id);
  if (!other) throw new HttpError(409, 'Die letzte Liste kann nicht gelöscht werden');
  db.transaction(() => {
    db.prepare('UPDATE shared.tasks SET list_id = ? WHERE list_id = ? AND owner_id IS NOT NULL AND owner_id != ?').run(other.id, id, currentUser().id);
    db.prepare('DELETE FROM task_lists WHERE id = ?').run(id);
  })();
  res.json({ ok: true });
});

plannerRouter.get('/planner/tasks', (req, res) => {
  const since = req.query.done === 'all' ? 0 : Date.now() - 30 * DAY;
  const rows = db.prepare('SELECT * FROM tasks WHERE done_at IS NULL OR done_at >= ? ORDER BY sort, id').all(since);
  const logs = db.prepare('SELECT task_id, COUNT(*) AS n, MAX(done_at) AS last FROM task_log GROUP BY task_id').all();
  const byTask = new Map(logs.map((l) => [l.task_id, l]));
  const extras = taskExtras();
  res.json(rows.map((t) => withLink({ ...extras(taskRow(t)), log: byTask.get(t.id) || null })));
});

plannerRouter.get('/planner/tasks/:id', (req, res) => {
  const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(req.params.id));
  if (!t) throw new HttpError(404, 'Aufgabe nicht gefunden');
  const subtasks = db.prepare('SELECT * FROM tasks WHERE parent_id = ? ORDER BY sort, id').all(t.id).map(taskRow);
  const log = db.prepare('SELECT due_date, done_at FROM task_log WHERE task_id = ? ORDER BY done_at DESC LIMIT 50').all(t.id);
  res.json({ ...fullTask(t.id), subtasks, history: log });
});

plannerRouter.post('/planner/tasks', (req, res) => {
  const v = taskValues(req.body || {});
  const now = Date.now();
  v.sort = (db.prepare('SELECT MIN(sort) AS m FROM tasks WHERE list_id = ? AND parent_id IS ?').get(v.list_id, v.parent_id ?? null).m ?? 1) - 1;
  if (v.parent_id) v.sort = (db.prepare('SELECT MAX(sort) AS m FROM tasks WHERE parent_id = ?').get(v.parent_id).m ?? -1) + 1;
  else if (req.body?.end) v.sort = (db.prepare('SELECT MAX(sort) AS m FROM tasks WHERE list_id = ? AND parent_id IS NULL').get(v.list_id).m ?? -1) + 1;
  const row = {
    list_id: v.list_id, parent_id: v.parent_id ?? null, title: v.title, notes: v.notes ?? null, due_date: v.due_date ?? null, due_time: v.due_time ?? null,
    priority: v.priority ?? 0, repeat: v.repeat ?? null, remind: v.remind ?? null, sort: v.sort, link_type: v.link_type ?? null, link_id: v.link_id ?? null, owner_id: v.owner_id ?? null, created_at: now, updated_at: now,
  };
  const add = db.prepare(`INSERT INTO shared.tasks (list_id, parent_id, title, notes, due_date, due_time, priority, repeat, remind, sort, link_type, link_id, owner_id, created_at, updated_at)
    VALUES (@list_id, @parent_id, @title, @notes, @due_date, @due_time, @priority, @repeat, @remind, @sort, @link_type, @link_id, @owner_id, @created_at, @updated_at)`);
  const [id, added] = db.transaction(() => {
    const made = Number(add.run(row).lastInsertRowid);
    return [made, saveTaskLinks({ ...row, id: made }, req.body)];
  })();
  const t = fullTask(id);
  tellAssigned(added, t);
  res.json(t);
});

plannerRouter.put('/planner/tasks/:id', (req, res) => {
  const prev = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(req.params.id));
  if (!prev) throw new HttpError(404, 'Aufgabe nicht gefunden');
  const b = req.body || {};
  if (foreign(prev) && ['private', 'people', 'link_type', 'parent_id'].some((k) => k in b)) throw new HttpError(403, `Wer diese Aufgabe sieht, kann nur ${nameOf(prev.owner_id) || 'die Person'} ändern, die sie angelegt hat`);
  const v = taskValues(b, prev);
  const added = db.transaction(() => {
    db.prepare(`UPDATE shared.tasks SET list_id = @list_id, parent_id = @parent_id, title = @title, notes = @notes, due_date = @due_date, due_time = @due_time,
      priority = @priority, repeat = @repeat, remind = @remind, link_type = @link_type, link_id = @link_id, owner_id = @owner_id, updated_at = @updated_at WHERE id = @id`).run({ ...v, updated_at: Date.now() });
    db.prepare('UPDATE shared.tasks SET list_id = ?, owner_id = ? WHERE parent_id = ?').run(v.list_id, v.owner_id ?? null, prev.id);
    if ('done' in b) setDone(db.prepare('SELECT * FROM tasks WHERE id = ?').get(prev.id), !!b.done);
    return saveTaskLinks(v, b);
  })();
  const t = fullTask(prev.id);
  tellAssigned(added, t);
  res.json(t);
});

// The same click may arrive twice (double click, a second device, a lost answer), and then the next date must not be
// ticked off too. `due` is the date the browser showed.
function handled(t, done, due) {
  if (!due || !t.repeat || t.done_at) return false;
  const logged = !!db.prepare('SELECT 1 FROM task_log WHERE task_id = ? AND due_date = ?').get(t.id, String(due));
  return done ? logged && due !== t.due_date : !logged;
}

plannerRouter.post('/planner/tasks/:id/done', (req, res) => {
  const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(req.params.id));
  if (!t) throw new HttpError(404, 'Aufgabe nicht gefunden');
  const done = req.body?.done !== false;
  if (!handled(t, done, req.body?.due)) db.transaction(() => setDone(t, done))();
  res.json(withLink(taskRow(db.prepare('SELECT * FROM tasks WHERE id = ?').get(t.id))));
});

plannerRouter.put('/planner/tasks-order', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : [];
  const upd = db.prepare('UPDATE shared.tasks SET sort = ? WHERE id IN (SELECT id FROM tasks WHERE id = ?)');
  db.transaction(() => ids.forEach((id, i) => upd.run(i, id)))();
  res.json({ ok: true });
});

plannerRouter.delete('/planner/tasks/:id', (req, res) => {
  const t = db.prepare('SELECT id, parent_id, owner_id FROM tasks WHERE id = ?').get(Number(req.params.id));
  if (!t) return res.json({ ok: true });
  if (foreign(t) && !t.parent_id) throw new HttpError(403, `Diese Aufgabe kann nur ${nameOf(t.owner_id) || 'die Person'} löschen, die sie angelegt hat`);
  db.prepare('DELETE FROM shared.tasks WHERE id = ?').run(t.id);
  res.json({ ok: true });
});

plannerRouter.post('/planner/tasks/clear-done', (req, res) => {
  const { list_id: list, ids } = req.body || {};
  const info = db.prepare(`DELETE FROM shared.tasks WHERE id IN (SELECT id FROM tasks WHERE done_at IS NOT NULL AND parent_id IS NULL AND (owner_id IS NULL OR owner_id = @me)
    AND (@list IS NULL OR list_id = @list) AND (@ids IS NULL OR id IN (SELECT value FROM json_each(@ids))))`)
    .run({ me: req.user.id, list: Number(list) || null, ids: Array.isArray(ids) ? JSON.stringify(idsOf(ids)) : null });
  res.json({ deleted: info.changes });
});

plannerRouter.get('/planner/tags', (req, res) => res.json(visibleTags()));

plannerRouter.post('/planner/tags', (req, res) => {
  const name = tagName(req.body);
  const known = sameName(name);
  if (known) return res.json(known);
  const tag = { name, color: color(req.body.color) || TAG_COLORS[db.prepare('SELECT COUNT(*) AS n FROM task_tags').get().n % TAG_COLORS.length] };
  const { lastInsertRowid } = db.prepare('INSERT INTO task_tags (name, color, created_at) VALUES (?, ?, ?)').run(tag.name, tag.color, Date.now());
  res.json({ id: Number(lastInsertRowid), ...tag });
});

plannerRouter.put('/planner/tags/:id', (req, res) => {
  const tag = visibleTags().find((g) => g.id === Number(req.params.id));
  if (!tag) throw new HttpError(404, 'Tag nicht gefunden');
  const b = req.body || {};
  const name = 'name' in b ? tagName(b) : tag.name;
  const known = sameName(name);
  if (known && known.id !== tag.id) throw new HttpError(409, `Den Tag „${known.name}“ gibt es schon`);
  db.prepare('UPDATE task_tags SET name = ?, color = ? WHERE id = ?').run(name, color(b.color) || tag.color, tag.id);
  res.json(visibleTags().find((g) => g.id === tag.id));
});

plannerRouter.delete('/planner/tags/:id', (req, res) => {
  const tag = visibleTags().find((g) => g.id === Number(req.params.id));
  if (tag) db.prepare('DELETE FROM task_tags WHERE id = ?').run(tag.id);
  res.json({ ok: true });
});

plannerRouter.get('/planner/people', (req, res) => res.json(plannerPeople().map((u) => ({ id: u.id, name: u.username, me: u.id === req.user.id }))));

plannerRouter.get('/planner/events/:id', (req, res) => res.json(eventRow(req.params.id)));

plannerRouter.post('/planner/events', (req, res) => {
  const b = req.body || {};
  const v = eventValues(b);
  const id = db.transaction(() => {
    const { lastInsertRowid } = db.prepare(`INSERT INTO shared.events (title, start_date, start_time, end_date, end_time, location, notes, color, repeat, remind, owner_id, created_at, updated_at)
      VALUES (@title, @start_date, @start_time, @end_date, @end_time, @location, @notes, @color, @repeat, @remind, @owner_id, @now, @now)`).run({ ...v, owner_id: b.private ? req.user.id : null, now: Date.now() });
    savePeople(lastInsertRowid, b.people);
    return Number(lastInsertRowid);
  })();
  const e = eventRow(id);
  tellPeople(e.people, 'Neuer Termin', e);
  res.json(e);
});

plannerRouter.put('/planner/events/:id', (req, res) => {
  const prev = editable(req.params.id);
  const b = req.body || {};
  const v = eventValues(b);
  const isPrivate = 'private' in b ? Boolean(b.private) : prev.private;
  db.transaction(() => {
    db.prepare(`UPDATE shared.events SET title = @title, start_date = @start_date, start_time = @start_time, end_date = @end_date, end_time = @end_time,
      location = @location, notes = @notes, color = @color, repeat = @repeat, remind = @remind, owner_id = @owner_id, updated_at = @now WHERE id = @id`)
      .run({ ...v, owner_id: isPrivate ? req.user.id : null, now: Date.now(), id: prev.id });
    if ('people' in b) savePeople(prev.id, b.people);
  })();
  const e = eventRow(prev.id);
  tellPeople(e.people.filter((p) => !prev.people.includes(p)), 'Neuer Termin', e);
  if (['start_date', 'start_time', 'location'].some((k) => e[k] !== prev[k])) tellPeople(e.people.filter((p) => prev.people.includes(p)), 'Termin geändert:', e);
  tellPeople(prev.people.filter((p) => !e.people.includes(p)), 'Du bist nicht mehr eingeplant für', prev);
  res.json(e);
});

plannerRouter.delete('/planner/events/:id', (req, res) => {
  if (!db.prepare('SELECT 1 FROM events WHERE id = ?').get(Number(req.params.id))) return res.json({ ok: true });
  const e = editable(req.params.id);
  if (e.repeat && isDate(req.query.date)) {
    e.repeat.skip = [...(e.repeat.skip || []), req.query.date];
    db.prepare('UPDATE shared.events SET repeat = ?, updated_at = ? WHERE id = ?').run(normalizeRepeat(e.repeat), Date.now(), e.id);
    tellPeople(e.people, 'Termin fällt aus:', { ...e, start_date: req.query.date });
    return res.json({ ok: true, skipped: req.query.date });
  }
  db.prepare('DELETE FROM shared.events WHERE id = ?').run(e.id);
  tellPeople(e.people, 'Termin abgesagt:', e);
  res.json({ ok: true });
});

plannerRouter.get('/planner/agenda', (req, res) => {
  const from = isDate(req.query.from) ? req.query.from : isoDay();
  let to = isDate(req.query.to) ? req.query.to : addDays(from, 41);
  if (to < from) throw new HttpError(400, 'Ungültiger Zeitraum');
  if (diffDays(from, to) > 400) to = addDays(from, 400);
  res.json(agenda(from, to));
});

plannerRouter.get('/planner/overview', (req, res) => {
  const today = isoDay();
  const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 31);
  const overdue = db.prepare('SELECT * FROM tasks WHERE done_at IS NULL AND parent_id IS NULL AND due_date < ? ORDER BY due_date, priority DESC, sort').all(today).map((t) => withLink(taskRow(t)));
  const lists = new Map(db.prepare('SELECT id, name, color FROM task_lists').all().map((l) => [l.id, l]));
  res.json({
    today,
    overdue: overdue.map((t) => ({ ...t, list: lists.get(t.list_id) || null })),
    items: agenda(today, addDays(today, days - 1), { projected: false }),
    lists: listsWithCounts(),
  });
});

plannerRouter.post('/planner/check', (req, res) => {
  const key = text(req.body?.key, 100);
  if (!key) throw new HttpError(400, 'Ungültiger Eintrag');
  if (req.body.done === false) db.prepare('DELETE FROM planner_checks WHERE key = ?').run(key);
  else db.prepare('INSERT OR REPLACE INTO planner_checks (key, done_at) VALUES (?, ?)').run(key, Date.now());
  db.prepare('DELETE FROM planner_checks WHERE done_at < ?').run(Date.now() - 120 * DAY);
  res.json({ ok: true });
});

function publicSettings() {
  const s = plannerSettings();
  const state = getSetting('planner_waste_state', {});
  return { ...s, icsToken: undefined, ics: s.icsToken ? `/ics/${s.icsToken}.ics` : null, wasteState: state, states: STATES, layerNames: LAYERS };
}

plannerRouter.get('/planner/settings', (req, res) => res.json(publicSettings()));

plannerRouter.put('/planner/settings', ah(async (req, res) => {
  const b = { ...req.body };
  if (!currentUser().admin) { delete b.state; delete b.waste; }
  const prev = plannerSettings();
  const hour = (v, d) => Math.min(Math.max(Math.round(Number(v ?? d)), 0), 23);
  const next = {
    ...prev,
    layers: Object.fromEntries(Object.keys(LAYERS).map((k) => [k, b.layers && k in b.layers ? !!b.layers[k] : prev.layers[k]])),
    state: ownKey(STATES, b.state) ? b.state : prev.state,
    summary: 'summary' in b ? !!b.summary : prev.summary,
    summaryHour: 'summaryHour' in b ? hour(b.summaryHour, 7) : prev.summaryHour,
    wasteReminder: 'wasteReminder' in b ? !!b.wasteReminder : prev.wasteReminder,
    wasteHour: 'wasteHour' in b ? hour(b.wasteHour, 19) : prev.wasteHour,
  };
  let wasteChanged = false;
  if (b.waste) {
    const w = { ...prev.waste };
    if (b.waste.bins && typeof b.waste.bins === 'object') w.bins = Object.fromEntries(Object.entries(b.waste.bins).slice(0, 40).map(([k, v]) => [String(k).slice(0, 40), !!v]));
    if ('city_id' in b.waste || 'street_id' in b.waste) {
      const cityId = String(b.waste.city_id ?? w.city_id ?? '');
      const streetId = String(b.waste.street_id ?? '');
      if (!cityId) {
        Object.assign(w, { city_id: '', city: '', street: '', street_id: '', area_id: '' });
      } else {
        const city = (await wasteCities(w.service)).find((c) => c.id === cityId);
        if (!city) throw new HttpError(400, 'Ort nicht gefunden');
        Object.assign(w, { city_id: city.id, city: city.name, street: '', street_id: '', area_id: city.has_streets ? '' : city.area_id });
        if (city.has_streets && streetId) {
          const street = (await wasteStreets(w.service, city.id)).find((s) => s.id === streetId);
          if (!street) throw new HttpError(400, 'Straße nicht gefunden');
          Object.assign(w, { street: street.name, street_id: street.id, area_id: street.area_id });
        }
      }
      wasteChanged = w.area_id !== prev.waste.area_id || w.city_id !== prev.waste.city_id;
      if (wasteChanged) w.bins = {};
    }
    next.waste = w;
  }
  setSetting('planner', next);
  if (wasteChanged) {
    db.prepare('DELETE FROM waste_dates WHERE day >= ?').run(isoDay());
    setSetting('planner_waste_state', {});
    if (next.waste.area_id) await refreshWaste().catch((e) => setSetting('planner_waste_state', { at: Date.now(), error: e.message }));
  }
  res.json(publicSettings());
}));

plannerRouter.get('/planner/waste/cities', ah(async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const list = await wasteCities();
  res.json(list.filter((c) => !q || c.name.toLowerCase().includes(q)).slice(0, 30));
}));

plannerRouter.get('/planner/waste/streets', ah(async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const cityId = String(req.query.city_id || plannerSettings().waste.city_id || '');
  if (!cityId) throw new HttpError(400, 'Bitte zuerst einen Ort wählen');
  const list = await wasteStreets('mymuell', cityId);
  const norm = (s) => s.toLowerCase().replace(/str\.?$|straße$/, 'str');
  res.json(list.filter((s) => !q || norm(s.name).includes(norm(q)) || s.name.toLowerCase().includes(q))
    .sort((a, b) => (b.name.toLowerCase().startsWith(q) ? 1 : 0) - (a.name.toLowerCase().startsWith(q) ? 1 : 0) || a.name.localeCompare(b.name, 'de')).slice(0, 30));
}));

plannerRouter.get('/planner/waste/types', ah(async (req, res) => {
  const w = plannerSettings().waste;
  if (!w.area_id) return res.json([]);
  const bins = w.bins || {};
  res.json((await wasteTypes(w.service, w.city_id, w.area_id)).map((t) => ({ ...t, on: bins[t.type] !== false })));
}));

plannerRouter.post('/planner/waste/refresh', ah(async (req, res) => {
  try {
    const r = await refreshWaste();
    res.json({ ...r, state: getSetting('planner_waste_state', {}) });
  } catch (e) {
    setSetting('planner_waste_state', { ...getSetting('planner_waste_state', {}), error: e.message });
    throw e;
  }
}));

plannerRouter.post('/planner/ics/token', (req, res) => {
  const s = getSetting('planner', {});
  setSetting('planner', { ...s, icsToken: req.body?.off ? '' : crypto.randomBytes(24).toString('hex') });
  res.json(publicSettings());
});

plannerRouter.get('/planner/summary/preview', (req, res) => res.json({ text: summaryText() }));
plannerRouter.post('/planner/summary/test', ah(async (req, res) => {
  await testMessage((failed) => push('Nexus · Heute', summaryText() || 'Heute steht nichts an.', { tags: ['spiral_calendar_pad'], click: 'homelab://open/planner' }, failed));
  res.json({ ok: true });
}));

// a lone \r ends the line for many calendar programs as well
const icsEscape = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
// lines longer than 75 octets are folded
const fold = (line) => {
  const buf = Buffer.from(line, 'utf8');
  if (buf.length <= 75) return line;
  const parts = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch, 'utf8') > (parts.length ? 74 : 75)) { parts.push(cur); cur = ''; }
    cur += ch;
  }
  parts.push(cur);
  return parts.join('\r\n ');
};
const icsDate = (iso) => iso.replace(/-/g, '');
const icsDateTime = (iso, time) => `${icsDate(iso)}T${time.replace(':', '')}00`;
const addMinutesTo = (iso, time, minutes) => {
  const total = +time.slice(0, 2) * 60 + +time.slice(3) + minutes;
  const day = addDays(iso, Math.floor(total / 1440));
  const m = ((total % 1440) + 1440) % 1440;
  return [day, `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`];
};

export function icsFeed() {
  const today = isoDay();
  const s = plannerSettings();
  // holidays and the other calendars are in every phone already; maintenance windows would flood it
  const layers = { ...s.layers, holidays: false, maintenance: false };
  const items = agenda(addDays(today, -60), addDays(today, 365), { layers, calendars: false }).filter((i) => !i.logged);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Nexus//Planer//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Nexus', 'X-WR-TIMEZONE:Europe/Berlin', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const it of items) {
    const title = it.kind === 'task' ? `${it.done ? '✓ ' : ''}${it.title}` : it.source === 'waste' ? `🗑 ${it.title}` : it.title;
    lines.push('BEGIN:VEVENT', `UID:${it.key.replace(/[^\w:.-]/g, '')}@nexus`, `DTSTAMP:${stamp}`, `SUMMARY:${icsEscape(title)}`);
    if (it.time) {
      const [endDay, endTime] = it.end_time
        ? [it.end_date || (it.end_time > it.time ? it.date : addDays(it.date, 1)), it.end_time]
        : addMinutesTo(it.date, it.time, it.kind === 'task' ? 30 : 60);
      lines.push(`DTSTART:${icsDateTime(it.date, it.time)}`, `DTEND:${icsDateTime(endDay, endTime)}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${icsDate(it.date)}`, `DTEND;VALUE=DATE:${icsDate(addDays(it.end_date || it.date, 1))}`, 'TRANSP:TRANSPARENT');
    }
    const desc = [it.sub, it.people?.length ? `Für ${it.people.join(', ')}` : null, it.kind === 'task' ? 'Aufgabe im Nexus-Planer' : null].filter(Boolean).join('\n');
    if (desc) lines.push(`DESCRIPTION:${icsEscape(desc)}`);
    if (it.kind === 'event' && it.sub) lines.push(`LOCATION:${icsEscape(it.sub)}`);
    if (it.kind === 'event' && it.remind != null && it.time && !it.others) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(it.title)}`, `TRIGGER:-PT${it.remind}M`, 'END:VALARM');
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

export const icsRouter = express.Router();
icsRouter.get('/ics/:token.ics', (req, res) => {
  const given = Buffer.from(String(req.params.token || ''));
  const user = allUsers().find((u) => runAs(u, () => {
    const token = Buffer.from(plannerSettings().icsToken || '');
    return token.length > 0 && given.length === token.length && crypto.timingSafeEqual(given, token) && moduleOn('planner');
  }));
  if (!user) return res.status(404).type('text/plain').send('Nicht gefunden');
  res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': 'inline; filename="nexus.ics"' });
  res.send(runAs(user, icsFeed));
});

async function push(title, message, extra, failed = []) {
  const alerts = getSetting('alerts', ALERT_DEFAULTS);
  const jobs = [];
  if (alerts.ntfy) jobs.push(sendNtfy('ok', title, message, undefined, extra).catch((e) => { failed.push(e); console.error('ntfy fehlgeschlagen:', e.message); }));
  if (alerts.email) jobs.push(sendMail(`[Nexus] ${title}`, `${message}\n\nNexus → Planer`).catch((e) => { failed.push(e); console.error('E-Mail fehlgeschlagen:', e.message); }));
  if (!jobs.length) throw new HttpError(400, 'Weder ntfy noch E-Mail sind unter Meldungen eingeschaltet');
  await Promise.all(jobs);
}

const atTime = (iso, time) => new Date(`${iso}T${time || '09:00'}:00`).getTime();
const remindLabel = (m) => (m === 0 ? 'jetzt' : m < 60 ? `in ${m} Min` : m < 1440 ? `in ${Math.round(m / 60)} Std` : `in ${Math.round(m / 1440)} T`);

// what is assigned to others only is no reminder for this person
const FOR_ME = '(id NOT IN (SELECT task_id FROM task_people) OR id IN (SELECT task_id FROM task_people WHERE user_id = @me))';

export function summaryText(now = new Date()) {
  const today = isoDay(now);
  const lines = [];
  const overdue = db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE done_at IS NULL AND parent_id IS NULL AND due_date < @today AND ${FOR_ME}`).get({ today, me: currentUser()?.id ?? null }).n;
  if (overdue) lines.push(`⚠ ${overdue} ${overdue === 1 ? 'Aufgabe ist' : 'Aufgaben sind'} überfällig`);
  const items = agenda(today, today, { projected: false }).filter((i) => !i.done && !i.others);
  const fmt = (i) => `${i.time ? `${i.time} ` : ''}${i.title}`;
  const events = items.filter((i) => i.kind === 'event' || ['trips', 'maintenance', 'calendar'].includes(i.source));
  const tasks = items.filter((i) => i.kind === 'task');
  const other = items.filter((i) => ['holidays', 'warranty', 'food'].includes(i.source));
  const waste = items.filter((i) => i.source === 'waste');
  for (const h of other.filter((i) => i.source === 'holidays')) lines.push(`🎉 ${h.title}`);
  if (events.length) lines.push(`Termine: ${events.slice(0, 5).map(fmt).join(', ')}${events.length > 5 ? ' …' : ''}`);
  if (tasks.length) lines.push(`Aufgaben (${tasks.length}): ${tasks.slice(0, 5).map(fmt).join(', ')}${tasks.length > 5 ? ' …' : ''}`);
  if (waste.length) lines.push(`Müllabfuhr heute: ${waste.map((w) => w.title).join(', ')}`);
  for (const o of other.filter((i) => i.source !== 'holidays')) lines.push(`${o.title}${o.sub ? ` (${o.sub})` : ''}`);
  return lines.join('\n');
}

const sentState = () => new Set(getSetting('planner_sent', { sent: [] }).sent);
const saveSent = (set) => setSetting('planner_sent', { sent: [...set].slice(-500) });

function dueText(task, today) {
  const day = task.due_date === today ? 'heute' : new Date(`${task.due_date}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
  if (task.due_time) return `Fällig ${day} um ${task.due_time}`;
  if (task.due_date === today) return 'Heute fällig';
  const n = diffDays(today, task.due_date);
  return `Fällig ${day}${n > 1 ? ` (in ${n} Tagen)` : n === 1 ? ' (morgen)' : ''}`;
}

export function dueReminders(now = new Date()) {
  const out = [];
  const t = now.getTime();
  const today = isoDay(now);
  const window = (at) => t >= at && t - at < 6 * 3600000;
  for (const task of db.prepare(`SELECT * FROM tasks WHERE done_at IS NULL AND remind IS NOT NULL AND due_date >= @from AND due_date <= @to AND ${FOR_ME}`).all({ from: addDays(today, -1), to: addDays(today, 70), me: currentUser()?.id ?? null })) {
    const at = atTime(task.due_date, task.due_time) - task.remind * 60000;
    if (window(at)) out.push({ kind: 'taskReminders', key: `task:${task.id}:${task.due_date}:${task.due_time || ''}:${task.remind}`, title: task.title, message: `${dueText(task, today)}${task.notes ? `\n${task.notes.slice(0, 200)}` : ''}`, click: `homelab://open/planner/tasks?task=${task.id}` });
  }
  for (const e of eventItems(addDays(today, -1), addDays(today, MAX_REMIND_DAYS + 1))) {
    if (e.remind == null || e.others) continue;
    const at = atTime(e.date, e.time) - e.remind * 60000;
    if (window(at)) out.push({ kind: 'eventReminders', key: `${e.key}:${e.time || ''}:${e.remind}`, title: e.title, message: `${e.time ? `${e.time}${e.end_time ? `–${e.end_time}` : ''} · ${remindLabel(Math.max(0, Math.round((atTime(e.date, e.time) - t) / 60000)))}` : 'Heute'}${e.sub ? `\n📍 ${e.sub}` : ''}`, click: `homelab://open${e.url}` });
  }
  return out;
}

export function checkReminders(now = new Date()) {
  const c = choice();
  if (!c.ntfy && !c.email) return;
  const s = plannerSettings();
  const sent = sentState();
  const before = sent.size;
  const today = isoDay(now);
  const send = (key, title, message, extra) => {
    if (sent.has(key)) return;
    sent.add(key);
    push(title, message, extra).catch((e) => console.error('Planer: Erinnerung fehlgeschlagen', e.message));
  };
  for (const r of dueReminders(now)) if (c[r.kind]) send(r.key, r.title, r.message, { tags: ['bell'], click: r.click });
  if (s.summary && now.getHours() >= s.summaryHour && now.getHours() < s.summaryHour + 4) {
    const msg = summaryText(now);
    if (msg) send(`summary:${today}`, 'Heute', msg, { tags: ['spiral_calendar_pad'], click: 'homelab://open/planner' });
  }
  if (s.layers.waste && s.wasteReminder && now.getHours() >= s.wasteHour) {
    const tomorrow = addDays(today, 1);
    const bins = wasteOn(tomorrow, tomorrow);
    if (bins.length) send(`waste:${tomorrow}`, 'Müll rausstellen', `Morgen wird abgeholt: ${bins.map((b) => b.title).join(', ')}`, { tags: ['wastebasket'], click: 'homelab://open/planner' });
  }
  if (sent.size !== before) saveSent(sent);
}

export function startPlanner() {
  const remind = moduleJob('planner', () => { try { checkReminders(); } catch (e) { console.error('Planer: Erinnerung fehlgeschlagen', e); } }, { perUser: true });
  setTimeout(remind, 50 * 1000);
  setInterval(remind, 60 * 1000);
  const waste = moduleJob('planner', () => refreshWaste().catch((e) => {
    console.error('Planer: Abfallkalender', e.message);
    setSetting('planner_waste_state', { ...getSetting('planner_waste_state', {}), error: e.message });
  }));
  setTimeout(waste, 70 * 1000);
  setInterval(waste, 12 * 3600 * 1000);
}
