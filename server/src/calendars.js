import express from 'express';
import { isAdmin } from './access.js';
import { db, perUser, personalAlert, personalSchema } from './db.js';
import { calendarItems, parseCalendar } from './ical.js';
import { moduleJob } from './modules.js';
import { HttpError, ah, isoDay, text } from './util.js';
import { fetchCalendar } from './webfetch.js';

// Calendars from elsewhere (Google, Apple, Outlook, Nextcloud) for reading only. They belong to one account, and so does
// their address, which often is a secret itself.
personalSchema(() => db.exec(`CREATE TABLE IF NOT EXISTS calendars (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  color TEXT,
  shown INTEGER NOT NULL DEFAULT 1,
  data TEXT,
  fetched_at INTEGER,
  tried_at INTEGER,
  error TEXT,
  told INTEGER NOT NULL DEFAULT 0
)`));

const HOUR = 3600000;
const EVERY = 2 * HOUR;
const MAX_CALENDARS = 20;
const COLORS = ['#0891b2', '#7c3aed', '#db2777', '#65a30d', '#ea580c', '#475569'];
const COLUMNS = 'id, name, url, color, shown, fetched_at, tried_at, error';

const parsed = perUser(() => new Map());
function dataOf(c) {
  const known = parsed().get(c.id);
  if (known?.at === c.fetched_at) return known.data;
  let data = { events: [] };
  try { data = JSON.parse(db.prepare('SELECT data FROM calendars WHERE id = ?').get(c.id).data) || data; } catch {}
  parsed().set(c.id, { at: c.fetched_at, data });
  return data;
}

export function calendarAgenda(from, to) {
  return db.prepare(`SELECT ${COLUMNS} FROM calendars WHERE shown = 1 AND fetched_at IS NOT NULL ORDER BY id`).all().flatMap((c) => calendarItems(dataOf(c), from, to).map((i) => ({
    key: `cal:${c.id}:${i.uid}:${i.date}:${i.time || ''}`, source: 'calendar', calendar: c.name, date: i.date, time: i.time, end_date: i.end_date, end_time: i.end_time,
    title: i.title, sub: i.place || c.name, notes: i.notes, color: c.color, repeat: i.repeat,
  })));
}

const shown = (c) => {
  let host = '';
  try { host = new URL(c.url).hostname; } catch {}
  const { url, ...rest } = c;
  return { ...rest, shown: Boolean(c.shown), host, events: c.fetched_at ? dataOf(c).events.length : 0 };
};
const need = (id) => {
  const c = db.prepare(`SELECT ${COLUMNS} FROM calendars WHERE id = ?`).get(Number(id) || 0);
  if (!c) throw new HttpError(404, 'Diesen Kalender gibt es nicht mehr');
  return c;
};
const list = () => db.prepare(`SELECT ${COLUMNS} FROM calendars ORDER BY id`).all().map(shown);

async function load(url) {
  const body = await fetchCalendar(url, { maxBytes: 8 * 1024 * 1024, lan: isAdmin() });
  const data = parseCalendar(body, { since: Date.now() - 400 * 24 * HOUR });
  if (!data) throw new HttpError(400, 'Unter dieser Adresse liegt kein Kalender. Gebraucht wird die Adresse im iCal-Format (oft mit .ics am Ende).');
  return data;
}

async function refresh(c) {
  const now = Date.now();
  try {
    const data = await load(c.url);
    db.prepare('UPDATE calendars SET data = ?, fetched_at = ?, tried_at = ?, error = NULL, told = 0 WHERE id = ?').run(JSON.stringify(data), now, now, c.id);
  } catch (e) {
    db.prepare('UPDATE calendars SET tried_at = ?, error = ? WHERE id = ?').run(now, e.message, c.id);
    throw e;
  }
}

export const refreshCalendars = moduleJob('planner', async () => {
  for (const c of db.prepare(`SELECT ${COLUMNS}, told FROM calendars WHERE COALESCE(tried_at, 0) < ?`).all(Date.now() - EVERY)) {
    await refresh(c).catch(() => {
      // what was read last stays visible, so only a longer failure is worth a message
      if (c.told || Date.now() - (c.fetched_at || 0) < 24 * HOUR) return;
      personalAlert('Planer', `Der Kalender „${c.name}“ lässt sich seit über einem Tag nicht abrufen`, 'warning');
      db.prepare('UPDATE calendars SET told = 1 WHERE id = ?').run(c.id);
    });
  }
}, { perUser: true });

const addressOf = (v) => {
  const s = (text(v, 2000) || '').replace(/^webcals?:\/\//i, 'https://');
  if (!/^https?:\/\//i.test(s)) throw new HttpError(400, 'Bitte die Adresse des Kalenders angeben, sie beginnt mit https:// oder webcal://');
  return s;
};
const colorOf = (v, fallback) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v : fallback);

export const calendarsRouter = express.Router();

calendarsRouter.get('/planner/calendars', (req, res) => res.json(list()));

calendarsRouter.post('/planner/calendars', ah(async (req, res) => {
  const b = req.body || {};
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM calendars').get();
  if (n >= MAX_CALENDARS) throw new HttpError(400, `Höchstens ${MAX_CALENDARS} Kalender`);
  const url = addressOf(b.url);
  if (db.prepare('SELECT 1 FROM calendars WHERE url = ?').get(url)) throw new HttpError(409, 'Dieser Kalender ist schon eingetragen');
  const data = await load(url);
  const now = Date.now();
  db.prepare('INSERT INTO calendars (name, url, color, data, fetched_at, tried_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(text(b.name, 80) || data.name || new URL(url).hostname, url, colorOf(b.color, COLORS[n % COLORS.length]), JSON.stringify(data), now, now);
  res.json(list());
}));

calendarsRouter.put('/planner/calendars/:id', ah(async (req, res) => {
  const c = need(req.params.id);
  const b = req.body || {};
  const url = b.url ? addressOf(b.url) : c.url;
  const data = url === c.url ? null : await load(url);
  db.prepare('UPDATE calendars SET name = ?, color = ?, shown = ? WHERE id = ?')
    .run('name' in b ? text(b.name, 80) || c.name : c.name, colorOf(b.color, c.color), 'shown' in b ? Number(Boolean(b.shown)) : c.shown, c.id);
  if (data) db.prepare('UPDATE calendars SET url = ?, data = ?, fetched_at = ?, tried_at = ?, error = NULL, told = 0 WHERE id = ?').run(url, JSON.stringify(data), Date.now(), Date.now(), c.id);
  res.json(list());
}));

calendarsRouter.post('/planner/calendars/:id/refresh', ah(async (req, res) => {
  await refresh(need(req.params.id));
  res.json(list());
}));

calendarsRouter.delete('/planner/calendars/:id', (req, res) => {
  db.prepare('DELETE FROM calendars WHERE id = ?').run(need(req.params.id).id);
  parsed().delete(Number(req.params.id));
  res.json(list());
});

export function startCalendars() {
  setTimeout(refreshCalendars, 60000);
  setInterval(refreshCalendars, 15 * 60000);
}
