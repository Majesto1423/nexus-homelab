import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { addColumn, db, filesRoot, getSetting, keepUser, personalAlert, personalSchema, setSetting, userDir, ALERT_DEFAULTS } from '../db.js';
import { can } from '../access.js';
import { HttpError, ah, isDate, isoDay, optAmount, ownKey, text, optDate, uploadLimit } from '../util.js';
import { decodeEntities, stripTags } from '../html.js';
import { sendNtfy } from '../ntfy.js';
import { sendMail, testMessage } from '../mailer.js';
import * as immich from '../immich.js';
import * as airtrail from '../airtrail.js';
import * as openverse from '../openverse.js';
import { tipsFor, currencyOf, localWeather } from '../travelTips.js';
import { nearby, parseBox, wikiInfo } from '../nearby.js';
import { bookExpense } from './finance.js';
import { moduleJob } from '../modules.js';

// Travel planning: trips with a day-by-day plan (places and activities), bookings (stays and transport),
// a packing list and costs. Dates are ISO strings (YYYY-MM-DD), times HH:MM, amounts in euros.

personalSchema(() => {
  db.exec(`
  CREATE TABLE IF NOT EXISTS trips (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    destination TEXT,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    color TEXT,
    budget REAL,
    notes TEXT,
    lat REAL,
    lng REAL,
    created_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS trip_items (
    id INTEGER PRIMARY KEY,
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    day TEXT,
    sort INTEGER DEFAULT 0,
    time TEXT,
    kind TEXT DEFAULT 'sight',
    title TEXT NOT NULL,
    address TEXT,
    lat REAL,
    lng REAL,
    cost REAL,
    url TEXT,
    notes TEXT,
    done INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_trip_items ON trip_items(trip_id, day, sort);
  CREATE TABLE IF NOT EXISTS trip_bookings (
    id INTEGER PRIMARY KEY,
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'stay',
    title TEXT NOT NULL,
    start_date TEXT,
    start_time TEXT,
    end_date TEXT,
    end_time TEXT,
    from_place TEXT,
    to_place TEXT,
    address TEXT,
    lat REAL,
    lng REAL,
    booking_ref TEXT,
    cost REAL,
    paid INTEGER DEFAULT 0,
    url TEXT,
    notes TEXT,
    file TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_trip_bookings ON trip_bookings(trip_id, start_date);
  CREATE TABLE IF NOT EXISTS trip_packing (
    id INTEGER PRIMARY KEY,
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    category TEXT,
    title TEXT NOT NULL,
    checked INTEGER DEFAULT 0,
    sort INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_trip_packing ON trip_packing(trip_id, sort);
  `);

  // added later: cover photo from Immich, and the booking in Finanzen a cost was transferred to
  addColumn('trips', 'cover', 'TEXT');
  // a cover photo from the internet (Openverse) is stored here instead; cover_credit is JSON with author, license and link
  addColumn('trips', 'cover_file', 'TEXT');
  addColumn('trips', 'cover_credit', 'TEXT');
  // country of the destination for the packing tips, found once per destination (country_key = what it was looked up from)
  addColumn('trips', 'country_code', 'TEXT');
  addColumn('trips', 'country_key', 'TEXT');
  addColumn('trips', 'country_lat', 'REAL');
  addColumn('trips', 'country_lng', 'REAL');
  addColumn('trip_items', 'fin_tx_id', 'INTEGER REFERENCES fin_transactions(id) ON DELETE SET NULL');
  addColumn('trip_bookings', 'fin_tx_id', 'INTEGER REFERENCES fin_transactions(id) ON DELETE SET NULL');
  addColumn('trip_bookings', 'airtrail_id', 'INTEGER'); // flight in AirTrail this booking was logged as
  // packing items: 0 = already owned, 1 = still to buy, 2 = bought for this trip; price in euros (estimate or paid)
  addColumn('trip_packing', 'buy', 'INTEGER DEFAULT 0');
  addColumn('trip_packing', 'price', 'REAL');
  addColumn('trip_packing', 'fin_tx_id', 'INTEGER REFERENCES fin_transactions(id) ON DELETE SET NULL');
  // money spent during the trip, possibly in another currency; eur is what counts (amount × rate)
  db.exec(`
  CREATE TABLE IF NOT EXISTS trip_expenses (
    id INTEGER PRIMARY KEY,
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    title TEXT NOT NULL,
    category TEXT,
    amount REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'EUR',
    rate REAL NOT NULL DEFAULT 1,
    eur REAL NOT NULL,
    fin_tx_id INTEGER REFERENCES fin_transactions(id) ON DELETE SET NULL,
    created_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_trip_expenses ON trip_expenses(trip_id, date);
  `);

  // files attached to a plan item (booking confirmations, tickets, QR codes); file = path below Dateien
  db.exec(`
  CREATE TABLE IF NOT EXISTS trip_item_files (
    id INTEGER PRIMARY KEY,
    item_id INTEGER NOT NULL REFERENCES trip_items(id) ON DELETE CASCADE,
    file TEXT NOT NULL,
    created_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_trip_item_files ON trip_item_files(item_id);
  `);
});

function coversDir() {
  const dir = userDir('travel-covers');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const COVER_FILE = /^trip-\d+-[0-9a-f]{1,32}\.(jpg|png|webp)$/;
function removeCoverFile(name) {
  if (name && COVER_FILE.test(name)) fs.rm(path.join(coversDir(), name), { force: true }, () => {});
}

// items of one trip (or the given rows) with their attachments as files: [{ id, file }]
function withFiles(items) {
  if (!items.length) return items;
  const by = new Map(items.map((it) => [it.id, (it.files = [])]));
  const rows = db.prepare(`SELECT id, item_id, file FROM trip_item_files WHERE item_id IN (${items.map(() => '?').join(',')}) ORDER BY id`).all(...items.map((it) => it.id));
  for (const r of rows) by.get(r.item_id)?.push({ id: r.id, file: r.file });
  return items;
}
const itemOf = (id) => withFiles([db.prepare('SELECT * FROM trip_items WHERE id = ?').get(Number(id))].filter(Boolean))[0];

export const travelRouter = express.Router();

const ITEM_KINDS = ['sight', 'food', 'activity', 'nature', 'shopping', 'other'];
const BOOKING_KINDS = ['stay', 'flight', 'train', 'bus', 'car', 'ferry', 'other'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const round = (n) => Math.round(n * 100) / 100;
const optTime = (v) => (TIME_RE.test(String(v || '')) ? v : null);
const coord = (v, max) => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && Math.abs(n) <= max ? n : null;
};
const optUrl = (v) => {
  const s = text(v, 500);
  if (!s) return null;
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
};

function tripOf(id) {
  const t = db.prepare('SELECT * FROM trips WHERE id = ?').get(Number(id));
  if (!t) throw new HttpError(404, 'Reise nicht gefunden');
  return t;
}

// ---------- Trips ----------

function tripValues(body) {
  const title = text(body?.title, 120);
  if (!title) throw new HttpError(400, 'Bitte einen Namen für die Reise angeben');
  if (!isDate(body.start_date)) throw new HttpError(400, 'Bitte das Startdatum angeben');
  if (!isDate(body.end_date)) throw new HttpError(400, 'Bitte das Enddatum angeben');
  if (body.end_date < body.start_date) throw new HttpError(400, 'Das Enddatum liegt vor dem Startdatum');
  const days = (Date.parse(body.end_date) - Date.parse(body.start_date)) / 86400000;
  if (days > 365) throw new HttpError(400, 'Eine Reise kann höchstens ein Jahr dauern');
  return {
    title,
    destination: text(body.destination, 160),
    start_date: body.start_date,
    end_date: body.end_date,
    color: /^#[0-9a-f]{6}$/i.test(body.color || '') ? body.color : null,
    budget: optAmount(body.budget, 'Budget'),
    notes: text(body.notes, 5000),
    lat: coord(body.lat, 90),
    lng: coord(body.lng, 180),
  };
}

const SUMMARY = `
  SELECT t.*,
    (SELECT COUNT(*) FROM trip_items WHERE trip_id = t.id) AS item_count,
    (SELECT COUNT(*) FROM trip_bookings WHERE trip_id = t.id) AS booking_count,
    COALESCE((SELECT SUM(cost) FROM trip_items WHERE trip_id = t.id), 0)
      + COALESCE((SELECT SUM(cost) FROM trip_bookings WHERE trip_id = t.id), 0)
      + COALESCE((SELECT SUM(eur) FROM trip_expenses WHERE trip_id = t.id), 0)
      + COALESCE((SELECT SUM(price) FROM trip_packing WHERE trip_id = t.id AND buy = 2), 0) AS cost,
    (SELECT COUNT(*) FROM trip_packing WHERE trip_id = t.id) AS pack_total,
    (SELECT COUNT(*) FROM trip_packing WHERE trip_id = t.id AND checked = 1) AS pack_done
  FROM trips t`;

travelRouter.get('/travel/trips', (req, res) => {
  res.json(db.prepare(`${SUMMARY} ORDER BY t.start_date DESC, t.id DESC`).all().map((t) => ({ ...t, cost: round(t.cost) })));
});

travelRouter.get('/travel/trips/:id', (req, res) => {
  const trip = tripOf(req.params.id);
  res.json({
    ...trip,
    items: withFiles(db.prepare('SELECT * FROM trip_items WHERE trip_id = ? ORDER BY day IS NULL, day, sort, id').all(trip.id)),
    bookings: db.prepare("SELECT * FROM trip_bookings WHERE trip_id = ? ORDER BY start_date IS NULL, start_date, COALESCE(start_time, ''), id").all(trip.id),
    packing: db.prepare('SELECT * FROM trip_packing WHERE trip_id = ? ORDER BY sort, id').all(trip.id),
    expenses: db.prepare('SELECT * FROM trip_expenses WHERE trip_id = ? ORDER BY date, id').all(trip.id),
    currency: currencyOf(trip.country_code),
  });
});

travelRouter.post('/travel/trips', (req, res) => {
  const v = tripValues(req.body);
  const { lastInsertRowid } = db.prepare(`INSERT INTO trips (title, destination, start_date, end_date, color, budget, notes, lat, lng, created_at)
    VALUES (@title, @destination, @start_date, @end_date, @color, @budget, @notes, @lat, @lng, @created_at)`).run({ ...v, created_at: Date.now() });
  res.json(db.prepare('SELECT * FROM trips WHERE id = ?').get(lastInsertRowid));
});

travelRouter.put('/travel/trips/:id', (req, res) => {
  const trip = tripOf(req.params.id);
  const v = tripValues(req.body);
  let moved = 0;
  withFinance(trip.id, () => {
    db.prepare(`UPDATE trips SET title = @title, destination = @destination, start_date = @start_date, end_date = @end_date,
      color = @color, budget = @budget, notes = @notes, lat = @lat, lng = @lng WHERE id = @id`).run({ ...v, id: trip.id });
    // when the dates move, the plan moves with them (same day number); days that fall off the end become ideas
    const shift = Math.round((Date.parse(v.start_date) - Date.parse(trip.start_date)) / 86400000);
    if (shift) {
      for (const it of db.prepare('SELECT id, day FROM trip_items WHERE trip_id = ? AND day IS NOT NULL').all(trip.id)) {
        const d = new Date(Date.parse(it.day) + shift * 86400000).toISOString().slice(0, 10);
        db.prepare('UPDATE trip_items SET day = ? WHERE id = ?').run(d, it.id);
      }
    }
    moved = db.prepare('UPDATE trip_items SET day = NULL WHERE trip_id = ? AND day IS NOT NULL AND (day < ? OR day > ?)').run(trip.id, v.start_date, v.end_date).changes;
  });
  res.json({ ...db.prepare('SELECT * FROM trips WHERE id = ?').get(trip.id), moved });
});

travelRouter.delete('/travel/trips/:id', (req, res) => {
  const id = Number(req.params.id);
  const old = db.prepare('SELECT cover_file FROM trips WHERE id = ?').get(id);
  db.transaction(() => {
    if (req.query.finance === 'delete') for (const type of Object.keys(COST_TABLES)) deleteExpenses(type, 'trip_id', id);
    db.prepare('DELETE FROM trips WHERE id = ?').run(id);
  })();
  removeCoverFile(old?.cover_file);
  res.json({ ok: true });
});

// ---------- Plan items ----------

function itemValues(body, trip) {
  const title = text(body?.title, 160);
  if (!title) throw new HttpError(400, 'Bitte einen Titel angeben');
  const day = body.day ? optDate(body.day, 'Tag') : null;
  if (day && (day < trip.start_date || day > trip.end_date)) throw new HttpError(400, 'Der Tag liegt außerhalb der Reise');
  return {
    day,
    time: optTime(body.time),
    kind: ITEM_KINDS.includes(body.kind) ? body.kind : 'sight',
    title,
    address: text(body.address, 300),
    lat: coord(body.lat, 90),
    lng: coord(body.lng, 180),
    cost: optAmount(body.cost, 'Betrag'),
    url: optUrl(body.url),
    notes: text(body.notes, 5000),
    done: body.done ? 1 : 0,
  };
}

const nextSort = (tripId, day) => (db.prepare('SELECT MAX(sort) AS m FROM trip_items WHERE trip_id = ? AND day IS ?').get(tripId, day).m ?? -1) + 1;

travelRouter.post('/travel/trips/:id/items', (req, res) => {
  const trip = tripOf(req.params.id);
  const v = itemValues(req.body, trip);
  const { lastInsertRowid } = db.prepare(`INSERT INTO trip_items (trip_id, day, sort, time, kind, title, address, lat, lng, cost, url, notes, done)
    VALUES (@trip_id, @day, @sort, @time, @kind, @title, @address, @lat, @lng, @cost, @url, @notes, @done)`).run({ ...v, trip_id: trip.id, sort: nextSort(trip.id, v.day) });
  res.json(itemOf(lastInsertRowid));
});

travelRouter.put('/travel/items/:id', (req, res) => {
  const old = db.prepare('SELECT * FROM trip_items WHERE id = ?').get(Number(req.params.id));
  if (!old) throw new HttpError(404, 'Eintrag nicht gefunden');
  const v = itemValues({ ...old, ...req.body }, tripOf(old.trip_id)); // what is not sent stays as it is
  const sort = v.day === old.day ? old.sort : nextSort(old.trip_id, v.day);
  withFinance(old.trip_id, () => db.prepare(`UPDATE trip_items SET day = @day, sort = @sort, time = @time, kind = @kind, title = @title, address = @address,
    lat = @lat, lng = @lng, cost = @cost, url = @url, notes = @notes, done = @done WHERE id = @id`).run({ ...v, sort, id: old.id }));
  res.json(itemOf(old.id));
});

travelRouter.delete('/travel/items/:id', (req, res) => {
  // like bookings: attached documents stay in Dateien
  deleteCost(req, 'item');
  res.json({ ok: true });
});

// new order after drag & drop: [{ id, day }] in display order; sort is the position within the day
travelRouter.post('/travel/trips/:id/items/order', (req, res) => {
  const trip = tripOf(req.params.id);
  const list = Array.isArray(req.body?.items) ? req.body.items : [];
  const upd = db.prepare('UPDATE trip_items SET day = ?, sort = ? WHERE id = ? AND trip_id = ?');
  const pos = new Map();
  withFinance(trip.id, () => {
    for (const it of list) {
      const day = it.day && isDate(it.day) && it.day >= trip.start_date && it.day <= trip.end_date ? it.day : null;
      const key = day || '';
      const sort = pos.get(key) ?? 0;
      pos.set(key, sort + 1);
      upd.run(day, sort, Number(it.id), trip.id);
    }
  });
  res.json({ ok: true });
});

// ---------- Bookings (stays and transport) ----------

function bookingValues(body) {
  const kind = BOOKING_KINDS.includes(body?.kind) ? body.kind : 'stay';
  const from = text(body.from_place, 120);
  const to = text(body.to_place, 120);
  const title = text(body.title, 160) || (kind !== 'stay' && (from || to) ? [from, to].filter(Boolean).join(' → ') : null);
  if (!title) throw new HttpError(400, kind === 'stay' ? 'Bitte den Namen der Unterkunft angeben' : 'Bitte einen Titel oder Start und Ziel angeben');
  const v = {
    kind,
    title,
    start_date: optDate(body.start_date, kind === 'stay' ? 'Check-in' : 'Abfahrt'),
    start_time: optTime(body.start_time),
    end_date: optDate(body.end_date, kind === 'stay' ? 'Check-out' : 'Ankunft'),
    end_time: optTime(body.end_time),
    from_place: kind === 'stay' ? null : from,
    to_place: kind === 'stay' ? null : to,
    address: text(body.address, 300),
    lat: coord(body.lat, 90),
    lng: coord(body.lng, 180),
    booking_ref: text(body.booking_ref, 120),
    cost: optAmount(body.cost, 'Betrag'),
    paid: body.paid ? 1 : 0,
    url: optUrl(body.url),
    notes: text(body.notes, 5000),
  };
  if (v.start_date && v.end_date && v.end_date < v.start_date) throw new HttpError(400, kind === 'stay' ? 'Check-out liegt vor dem Check-in' : 'Ankunft liegt vor der Abfahrt');
  return v;
}

travelRouter.post('/travel/trips/:id/bookings', (req, res) => {
  const trip = tripOf(req.params.id);
  const v = bookingValues(req.body);
  const { lastInsertRowid } = db.prepare(`INSERT INTO trip_bookings (trip_id, kind, title, start_date, start_time, end_date, end_time, from_place, to_place,
    address, lat, lng, booking_ref, cost, paid, url, notes)
    VALUES (@trip_id, @kind, @title, @start_date, @start_time, @end_date, @end_time, @from_place, @to_place, @address, @lat, @lng, @booking_ref, @cost, @paid, @url, @notes)`)
    .run({ ...v, trip_id: trip.id });
  res.json(db.prepare('SELECT * FROM trip_bookings WHERE id = ?').get(lastInsertRowid));
});

travelRouter.put('/travel/bookings/:id', (req, res) => {
  const old = db.prepare('SELECT id, trip_id FROM trip_bookings WHERE id = ?').get(Number(req.params.id));
  if (!old) throw new HttpError(404, 'Buchung nicht gefunden');
  const v = bookingValues(req.body);
  withFinance(old.trip_id, () => db.prepare(`UPDATE trip_bookings SET kind = @kind, title = @title, start_date = @start_date, start_time = @start_time, end_date = @end_date,
    end_time = @end_time, from_place = @from_place, to_place = @to_place, address = @address, lat = @lat, lng = @lng, booking_ref = @booking_ref,
    cost = @cost, paid = @paid, url = @url, notes = @notes WHERE id = @id`).run({ ...v, id: old.id }));
  res.json(db.prepare('SELECT * FROM trip_bookings WHERE id = ?').get(old.id));
});

travelRouter.delete('/travel/bookings/:id', (req, res) => {
  // the attached document stays in Dateien; it may be needed later (invoices)
  deleteCost(req, 'booking');
  res.json({ ok: true });
});

// tickets and confirmations go to Dateien/Reisen/<Reise>/ so they show up in the file manager as well
const safeName = (s) => String(s || '').replace(/[/\\\0:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Reise';
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 40 * 1024 * 1024 } });

// writes an uploaded file into the trip's folder (never overwrites) and returns its path below Dateien
function storeTripFile(trip, file) {
  const folder = path.join('Reisen', `${safeName(trip.title)} (${trip.start_date.slice(0, 4)})`);
  const dir = path.join(filesRoot(), folder);
  fs.mkdirSync(dir, { recursive: true });
  const original = safeName(path.basename(Buffer.from(file.originalname, 'latin1').toString('utf8')));
  const ext = path.extname(original);
  const stem = original.slice(0, original.length - ext.length);
  let name = original;
  for (let i = 1; fs.existsSync(path.join(dir, name)); i++) name = `${stem} (${i})${ext}`;
  fs.writeFileSync(path.join(dir, name), file.buffer);
  return path.join(folder, name).split(path.sep).join('/');
}

travelRouter.post('/travel/bookings/:id/file', keepUser(upload.single('file')), (req, res) => {
  const b = db.prepare('SELECT * FROM trip_bookings WHERE id = ?').get(Number(req.params.id));
  if (!b) throw new HttpError(404, 'Buchung nicht gefunden');
  if (!req.file) throw new HttpError(400, 'Keine Datei empfangen');
  const rel = storeTripFile(tripOf(b.trip_id), req.file);
  db.prepare('UPDATE trip_bookings SET file = ? WHERE id = ?').run(rel, b.id);
  res.json(db.prepare('SELECT * FROM trip_bookings WHERE id = ?').get(b.id));
});

travelRouter.delete('/travel/bookings/:id/file', (req, res) => {
  db.prepare('UPDATE trip_bookings SET file = NULL WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// several files per plan item, e.g. the confirmation and a QR code per person
travelRouter.post('/travel/items/:id/files', uploadLimit(200), keepUser(upload.array('files', 20)), (req, res) => {
  const it = db.prepare('SELECT * FROM trip_items WHERE id = ?').get(Number(req.params.id));
  if (!it) throw new HttpError(404, 'Eintrag nicht gefunden');
  if (!req.files?.length) throw new HttpError(400, 'Keine Datei empfangen');
  const trip = tripOf(it.trip_id);
  const ins = db.prepare('INSERT INTO trip_item_files (item_id, file, created_at) VALUES (?, ?, ?)');
  for (const f of req.files) ins.run(it.id, storeTripFile(trip, f), Date.now());
  res.json(itemOf(it.id));
});

// only removes the link; the file stays in Dateien
travelRouter.delete('/travel/item-files/:id', (req, res) => {
  db.prepare('DELETE FROM trip_item_files WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- Packing list ----------

const DEFAULT_PACKING = {
  Dokumente: ['Personalausweis / Reisepass', 'Führerschein', 'Krankenversicherungskarte', 'Bankkarte / Kreditkarte', 'Bargeld', 'Buchungsbestätigungen', 'Tickets'],
  Kleidung: ['Unterwäsche', 'Socken', 'T-Shirts', 'Hosen', 'Pullover', 'Jacke', 'Schlafsachen', 'Badesachen', 'Bequeme Schuhe'],
  Hygiene: ['Zahnbürste & Zahnpasta', 'Duschgel & Shampoo', 'Deo', 'Sonnencreme', 'Medikamente', 'Pflaster'],
  Technik: ['Handy & Ladekabel', 'Powerbank', 'Kopfhörer', 'Reiseadapter'],
  Sonstiges: ['Sonnenbrille', 'Wasserflasche', 'Snacks', 'Schlüssel'],
};

const nextPackSort = (tripId) => (db.prepare('SELECT MAX(sort) AS m FROM trip_packing WHERE trip_id = ?').get(tripId).m ?? -1) + 1;

function addPacking(tripId, rows) {
  const have = new Set(db.prepare('SELECT LOWER(title) AS t FROM trip_packing WHERE trip_id = ?').all(tripId).map((r) => r.t));
  const ins = db.prepare('INSERT INTO trip_packing (trip_id, category, title, checked, sort) VALUES (?, ?, ?, 0, ?)');
  let sort = nextPackSort(tripId);
  let added = 0;
  db.transaction(() => {
    for (const r of rows) {
      const title = text(r.title, 120);
      if (!title || have.has(title.toLowerCase())) continue;
      have.add(title.toLowerCase());
      ins.run(tripId, text(r.category, 60), title, sort++);
      added++;
    }
  })();
  return added;
}

travelRouter.post('/travel/trips/:id/packing', (req, res) => {
  const trip = tripOf(req.params.id);
  const title = text(req.body?.title, 120);
  if (!title) throw new HttpError(400, 'Bitte einen Gegenstand angeben');
  const { lastInsertRowid } = db.prepare('INSERT INTO trip_packing (trip_id, category, title, checked, sort) VALUES (?, ?, ?, 0, ?)')
    .run(trip.id, text(req.body.category, 60), title, nextPackSort(trip.id));
  res.json(db.prepare('SELECT * FROM trip_packing WHERE id = ?').get(lastInsertRowid));
});

// fill the list from the standard list or from another trip (unchecked, duplicates skipped)
travelRouter.post('/travel/trips/:id/packing/import', (req, res) => {
  const trip = tripOf(req.params.id);
  let rows;
  if (Array.isArray(req.body?.items)) {
    rows = req.body.items.slice(0, 50).map((r) => ({ title: r?.title, category: r?.category })); // suggestions from the country tips
  } else if (req.body?.from === 'default') {
    rows = Object.entries(DEFAULT_PACKING).flatMap(([category, list]) => list.map((title) => ({ category, title })));
  } else {
    const source = tripOf(req.body?.from);
    rows = db.prepare('SELECT category, title FROM trip_packing WHERE trip_id = ? ORDER BY sort, id').all(source.id);
  }
  res.json({ added: addPacking(trip.id, rows) });
});

travelRouter.put('/travel/packing/:id', (req, res) => {
  const id = Number(req.params.id);
  const old = db.prepare('SELECT * FROM trip_packing WHERE id = ?').get(id);
  if (!old) throw new HttpError(404, 'Eintrag nicht gefunden');
  const title = req.body?.title !== undefined ? text(req.body.title, 120) : old.title;
  if (!title) throw new HttpError(400, 'Bitte einen Gegenstand angeben');
  const checked = req.body?.checked !== undefined ? (req.body.checked ? 1 : 0) : old.checked;
  let buy = [0, 1, 2].includes(Number(req.body?.buy)) && req.body.buy !== null ? Number(req.body.buy) : old.buy || 0;
  if (checked && !old.checked && buy === 1) buy = 2; // packed means it is there now
  const category = req.body?.category !== undefined ? text(req.body.category, 60) : old.category;
  const price = req.body?.price !== undefined ? optAmount(req.body.price, 'Preis') : old.price;
  withFinance(old.trip_id, () => db.prepare('UPDATE trip_packing SET title = ?, category = ?, checked = ?, buy = ?, price = ? WHERE id = ?')
    .run(title, category, checked, buy, price, id));
  res.json(db.prepare('SELECT * FROM trip_packing WHERE id = ?').get(id));
});

travelRouter.delete('/travel/packing/:id', (req, res) => {
  deleteCost(req, 'packing');
  res.json({ ok: true });
});

travelRouter.post('/travel/trips/:id/packing/reset', (req, res) => {
  const trip = tripOf(req.params.id);
  if (req.body?.clear) {
    db.transaction(() => {
      if (req.query.finance === 'delete') deleteExpenses('packing', 'trip_id', trip.id);
      db.prepare('DELETE FROM trip_packing WHERE trip_id = ?').run(trip.id);
    })();
  } else db.prepare('UPDATE trip_packing SET checked = 0 WHERE trip_id = ?').run(trip.id);
  res.json({ ok: true });
});

// ---------- Place search ----------

// OpenStreetMap Nominatim allows about one request per second; the UI only searches on demand, results are cached
const geoCache = new Map();
let lastGeo = 0;

// one request at a time, at most one per second, for every Nominatim call of the portal; whoever would have to wait longer than
// about 25 seconds is told so, instead of the queue growing without end
let geoQueue = Promise.resolve();
let geoWaiting = 0;
async function nominatim(pathAndQuery) {
  if (geoWaiting >= 20) throw new HttpError(429, 'Gerade laufen zu viele Ortssuchen. Bitte gleich noch einmal versuchen.');
  geoWaiting++;
  const run = geoQueue.then(async () => {
    geoWaiting--;
    const wait = lastGeo + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastGeo = Date.now();
    const r = await fetch(`https://nominatim.openstreetmap.org${pathAndQuery}`, { headers: { 'User-Agent': 'Nexus-Homelab-Portal/1.0 (self-hosted travel planner)' }, signal: AbortSignal.timeout(10000) })
      .catch((e) => { throw new HttpError(502, `Ortssuche nicht erreichbar (${e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.cause?.code || e.message})`); });
    if (!r.ok) throw new HttpError(502, `Ortssuche antwortet mit ${r.status}`);
    return r.json();
  });
  geoQueue = run.catch(() => {});
  return run;
}

travelRouter.get('/travel/geocode', ah(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 200);
  if (q.length < 2) return res.json([]);
  // results near the trip's destination come first (viewbox is a preference, not a filter)
  const lat = coord(req.query.lat, 90);
  const lng = coord(req.query.lng, 180);
  const near = lat !== null && lng !== null ? `&viewbox=${lng - 1.5},${lat + 1.5},${lng + 1.5},${lat - 1.5}` : '';
  const lang = req.query.lang === 'en' ? 'en' : 'de'; // English place names make better image searches
  const key = `${q.toLowerCase()}|${near}|${lang}`;
  if (geoCache.has(key)) return res.json(geoCache.get(key));
  const found = await nominatim(`/search?format=jsonv2&addressdetails=1&limit=6&accept-language=${lang}&q=${encodeURIComponent(q)}${near}`);
  const list = found.map((p) => {
    const a = p.address || {};
    const city = a.city || a.town || a.village || a.municipality || a.county;
    return {
      name: p.name || String(p.display_name).split(',')[0],
      address: p.display_name,
      short: [p.name, [a.road, a.house_number].filter(Boolean).join(' '), city, a.country].filter(Boolean).filter((x, i, arr) => arr.indexOf(x) === i).join(', '),
      lat: Number(p.lat),
      lng: Number(p.lon),
      type: p.type,
    };
  });
  if (geoCache.size > 500) geoCache.clear();
  geoCache.set(key, list);
  res.json(list);
}));

// ---------- Suggestions near the map view ("In der Nähe") ----------

travelRouter.get('/travel/nearby', ah(async (req, res) => {
  const box = parseBox(req.query);
  const cat = String(req.query.cat || '');
  const trip = req.query.trip ? db.prepare('SELECT destination FROM trips WHERE id = ?').get(Number(req.query.trip)) : null;
  res.json({ box, items: await nearby(cat, box, { nominatim, destination: trip?.destination?.split(',')[0] }) });
}));

travelRouter.get('/travel/nearby/info', ah(async (req, res) => {
  res.json(await wikiInfo({ qid: String(req.query.qid || ''), wiki: String(req.query.wiki || '').slice(0, 320) }));
}));

// ---------- Country tips for the packing list ----------

async function countryOf(trip) {
  const key = trip.lat != null && trip.lng != null ? `${trip.lat.toFixed(3)},${trip.lng.toFixed(3)}` : String(trip.destination || '').trim().toLowerCase().slice(0, 160);
  if (!key) return null;
  if (trip.country_key === key && trip.country_code) return { code: trip.country_code, lat: trip.country_lat, lng: trip.country_lng };
  let code = null;
  let lat = trip.lat;
  let lng = trip.lng;
  if (lat != null && lng != null) {
    const r = await nominatim(`/reverse?format=jsonv2&zoom=3&accept-language=de&lat=${lat}&lon=${lng}`);
    code = r?.address?.country_code || null;
  } else {
    const [hit] = await nominatim(`/search?format=jsonv2&addressdetails=1&limit=1&accept-language=de&q=${encodeURIComponent(trip.destination)}`);
    code = hit?.address?.country_code || null;
    lat = hit ? Number(hit.lat) : null;
    lng = hit ? Number(hit.lon) : null;
  }
  code = /^[a-z]{2}$/i.test(code || '') ? code.toUpperCase() : null;
  db.prepare('UPDATE trips SET country_code = ?, country_key = ?, country_lat = ?, country_lng = ? WHERE id = ?').run(code, key, lat, lng, trip.id);
  return code ? { code, lat, lng } : null;
}

travelRouter.get('/travel/trips/:id/tips', ah(async (req, res) => {
  const trip = tripOf(req.params.id);
  if (!trip.destination && trip.lat == null) return res.json({ country: null, reason: 'no_destination' });
  let loc;
  try { loc = await countryOf(trip); } catch (e) { return res.json({ country: null, error: e.message }); }
  if (!loc) return res.json({ country: null, reason: 'unknown' });
  const hasCar = Boolean(db.prepare("SELECT 1 FROM trip_bookings WHERE trip_id = ? AND kind = 'car'").get(trip.id));
  res.json(await tipsFor({ ...trip, lat: loc.lat, lng: loc.lng }, loc.code, { hasCar, today: isoDay(new Date()) }));
}));

// ---------- Review: what the trip was like ----------

const kmBetween = (a, b) => {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
};
const excerpt = (html, n = 240) => {
  const t = decodeEntities(stripTags(String(html || '').replace(/<br\s*\/?>|<\/p>|<\/li>|<\/h\d>/gi, ' '))).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, t.lastIndexOf(' ', n) > n * 0.6 ? t.lastIndexOf(' ', n) : n)} …` : t;
};

// diary of those days, photo highlights from Immich and flights from AirTrail; the rest the page computes from the trip itself
travelRouter.get('/travel/trips/:id/review', ah(async (req, res) => {
  const trip = tripOf(req.params.id);
  let journal = [];
  if (can('journal')) {
    journal = db.prepare('SELECT date, title, mood, content FROM journal_entries WHERE date >= ? AND date <= ? ORDER BY date').all(trip.start_date, trip.end_date)
      .map((e) => ({ date: e.date, title: e.title || '', mood: e.mood || null, text: excerpt(e.content) }))
      .filter((e) => e.title || e.text || e.mood);
  }

  const photosJob = (async () => {
    if (!can('photos') || !immich.isConfigured()) return { configured: false };
    const all = [];
    let page = 1;
    for (; page && all.length < 1000; ) {
      const r = await immich.library({ page, order: 'asc', type: 'IMAGE', after: trip.start_date, before: addDaysIso(trip.end_date, 1) });
      all.push(...r.items);
      page = r.nextPage;
    }
    // favourites first, then spread evenly over the trip so every part of it shows up
    const favs = all.filter((p) => p.fav);
    const rest = all.filter((p) => !p.fav);
    const want = Math.max(0, 12 - favs.length);
    const spread = rest.length <= want ? rest : Array.from({ length: want }, (_, i) => rest[Math.floor((i * rest.length) / want)]);
    const highlights = [...favs.slice(0, 12), ...spread].sort((a, b) => String(a.taken).localeCompare(String(b.taken)));
    const cities = [...all.reduce((m, p) => (p.city ? m.set(p.city, (m.get(p.city) || 0) + 1) : m), new Map())].sort((a, b) => b[1] - a[1]).map(([c]) => c);
    return { configured: true, count: all.length, more: Boolean(page), highlights, cities: cities.slice(0, 12), webUrl: immich.webUrl() };
  })().catch((e) => ({ configured: true, error: e.message }));

  const flightsJob = (async () => {
    if (!airtrail.isConfigured()) return { configured: false };
    const linked = new Set(db.prepare('SELECT airtrail_id FROM trip_bookings WHERE trip_id = ? AND airtrail_id IS NOT NULL').all(trip.id).map((b) => b.airtrail_id));
    const list = (await airtrail.flightsBetween(addDaysIso(trip.start_date, -1), addDaysIso(trip.end_date, 1)))
      .filter((f) => linked.has(f.id) || (f.date >= trip.start_date && f.date <= trip.end_date));
    let km = 0;
    let minutes = 0;
    for (const f of list) {
      if (f.from?.lat != null && f.to?.lat != null) km += kmBetween(f.from, f.to);
      const m = (Date.parse(f.arrival) - Date.parse(f.departure)) / 60000;
      if (m > 0) minutes += m;
    }
    return { configured: true, list, km: Math.round(km), minutes: Math.round(minutes) };
  })().catch((e) => ({ configured: true, error: e.message }));

  const [photos, flights] = await Promise.all([photosJob, flightsJob]);
  res.json({ journal, photos, flights });
}));

// ---------- Today: the running trip (or one starting within two days) ----------

// what happens when: departures, check-in/out, car pick-up/return, as local wall-clock "YYYY-MM-DDTHH:MM" (time may be missing)
function bookingEvents(b) {
  const at = (d, t) => (d ? `${d}T${t || ''}` : null);
  const route = [b.from_place, b.to_place].filter(Boolean).join(' → ');
  const base = { booking_id: b.id, kind: b.kind, ref: b.booking_ref, file: b.file, address: b.address, lat: b.lat, lng: b.lng, title: b.title };
  if (b.kind === 'stay') {
    return [
      at(b.start_date, b.start_time) && { ...base, at: at(b.start_date, b.start_time), what: 'checkin', text: `Check-in ${b.title}` },
      at(b.end_date, b.end_time) && { ...base, at: at(b.end_date, b.end_time), what: 'checkout', text: `Check-out ${b.title}` },
    ].filter(Boolean);
  }
  if (b.kind === 'car') {
    return [
      at(b.start_date, b.start_time) && { ...base, at: at(b.start_date, b.start_time), what: 'pickup', text: `Mietwagen abholen${b.title ? `: ${b.title}` : ''}`, place: b.from_place },
      at(b.end_date, b.end_time) && { ...base, at: at(b.end_date, b.end_time), what: 'return', text: `Mietwagen zurückgeben${b.title ? `: ${b.title}` : ''}`, place: b.to_place || b.from_place },
    ].filter(Boolean);
  }
  return [at(b.start_date, b.start_time) && {
    ...base, at: at(b.start_date, b.start_time), what: 'depart', text: route || b.title, sub: route && b.title && !b.title.includes('→') ? b.title : null,
    arrive: b.end_time ? `${b.end_date && b.end_date !== b.start_date ? `${b.end_date} ` : ''}${b.end_time}` : null,
  }].filter(Boolean);
}

travelRouter.get('/travel/today', ah(async (req, res) => {
  const home = isoDay(new Date());
  // a trip that runs now, else the next one starting within two days (one day of slack for time zones)
  const trip = db.prepare('SELECT * FROM trips WHERE start_date <= ? AND end_date >= ? ORDER BY start_date DESC LIMIT 1').get(addDaysIso(home, 1), addDaysIso(home, -1))
    || db.prepare('SELECT * FROM trips WHERE start_date > ? AND start_date <= ? ORDER BY start_date LIMIT 1').get(home, addDaysIso(home, 2));
  if (!trip) return res.json({ trip: null });
  let lat = trip.lat;
  let lng = trip.lng;
  let cc = trip.country_code;
  try {
    const loc = await countryOf(trip); // looked up once per destination, then stored
    cc = loc?.code || cc;
    if (lat == null) { lat = loc?.lat; lng = loc?.lng; }
  } catch { /* no place, no weather */ }
  const weather = await localWeather(lat, lng).catch(() => null);
  // "today" and "now" as on the clocks at the destination
  const localNow = new Date(Date.now() + (weather ? weather.offset * 1000 : -new Date().getTimezoneOffset() * 60000)).toISOString();
  const today = localNow.slice(0, 10);
  const nowAt = localNow.slice(0, 16);
  const running = today >= trip.start_date && today <= trip.end_date;
  if (!running && !(trip.start_date > today && trip.start_date <= addDaysIso(today, 2))) return res.json({ trip: null });

  const bookings = db.prepare('SELECT * FROM trip_bookings WHERE trip_id = ?').all(trip.id);
  const until = `${addDaysIso(today, running ? 1 : 2)}T23:59`;
  const events = bookings.flatMap(bookingEvents)
    .filter((e) => (e.at.length > 11 ? e.at >= nowAt : e.at.slice(0, 10) >= today) && e.at <= until)
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, 6);
  const items = running ? withFiles(db.prepare('SELECT * FROM trip_items WHERE trip_id = ? AND day = ? ORDER BY sort, id').all(trip.id, today)) : [];
  const spent = db.prepare('SELECT COALESCE(SUM(eur), 0) AS s, COUNT(*) AS n FROM trip_expenses WHERE trip_id = ? AND date = ?').get(trip.id, today);
  const packOpen = db.prepare('SELECT COUNT(*) AS n FROM trip_packing WHERE trip_id = ? AND checked = 0').get(trip.id).n;
  res.json({
    trip: { id: trip.id, title: trip.title, destination: trip.destination, start_date: trip.start_date, end_date: trip.end_date, color: trip.color, cover: trip.cover, cover_file: trip.cover_file },
    mode: running ? 'running' : 'soon',
    today,
    now: nowAt,
    day: running ? Math.round((Date.parse(today) - Date.parse(trip.start_date)) / 86400000) + 1 : null,
    days: Math.round((Date.parse(trip.end_date) - Date.parse(trip.start_date)) / 86400000) + 1,
    startsIn: running ? null : Math.round((Date.parse(trip.start_date) - Date.parse(today)) / 86400000),
    weather,
    events,
    items,
    spent: { eur: round(spent.s), count: spent.n },
    packOpen,
    currency: currencyOf(cc),
  });
}));

// ---------- Cover photo & photos from Immich ----------

const ASSET_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

travelRouter.put('/travel/trips/:id/cover', (req, res) => {
  const trip = tripOf(req.params.id);
  const asset = req.body?.asset ? String(req.body.asset) : null;
  if (asset && !ASSET_RE.test(asset)) throw new HttpError(400, 'Ungültiges Foto');
  db.prepare('UPDATE trips SET cover = ?, cover_file = NULL, cover_credit = NULL WHERE id = ?').run(asset, trip.id);
  removeCoverFile(trip.cover_file);
  res.json({ ok: true, cover: asset });
});

// ---------- Cover photo from the internet (Openverse) ----------

travelRouter.get('/travel/webimages/search', ah(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q.length < 2) return res.json({ items: [], nextPage: null });
  res.json(await openverse.search(q, req.query.page));
}));

travelRouter.post('/travel/trips/:id/cover/web', ah(async (req, res) => {
  const trip = tripOf(req.params.id);
  const img = await openverse.download(req.body?.id);
  const name = `trip-${trip.id}-${img.key}.${img.ext}`;
  fs.writeFileSync(path.join(coversDir(), name), img.buffer);
  db.prepare('UPDATE trips SET cover = NULL, cover_file = ?, cover_credit = ? WHERE id = ?').run(name, JSON.stringify(img.credit), trip.id);
  if (trip.cover_file !== name) removeCoverFile(trip.cover_file);
  res.json({ ok: true, cover_file: name });
}));

travelRouter.get('/travel/trips/:id/cover-image', (req, res) => {
  const trip = tripOf(req.params.id);
  if (!trip.cover_file || !COVER_FILE.test(trip.cover_file)) throw new HttpError(404, 'Kein Titelbild');
  // the file name changes with every new photo, so the browser may keep it for long
  res.sendFile(path.join(coversDir(), trip.cover_file), { headers: { 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' } });
});

// photos taken during the trip (Immich localDateTime, so the day boundaries are local wall-clock time)
travelRouter.get('/travel/trips/:id/photos', ah(async (req, res) => {
  const trip = tripOf(req.params.id);
  if (!can('photos') || !immich.isConfigured()) return res.json({ configured: false, items: [], nextPage: null });
  const r = await immich.library({ page: req.query.page, order: 'asc', after: trip.start_date, before: addDaysIso(trip.end_date, 1) });
  res.json({ configured: true, ...r, webUrl: immich.webUrl() });
}));

// ---------- Flights from AirTrail ----------

// flights logged in AirTrail during the trip; when AirTrail is down the rest of the trip still loads
travelRouter.get('/travel/trips/:id/flights', ah(async (req, res) => {
  const trip = tripOf(req.params.id);
  if (!airtrail.isConfigured()) return res.json({ configured: false, flights: [] });
  const linked = new Map(db.prepare('SELECT id, airtrail_id FROM trip_bookings WHERE trip_id = ? AND airtrail_id IS NOT NULL').all(trip.id).map((b) => [b.airtrail_id, b.id]));
  try {
    // one day of slack on both ends: a night flight out, or the flight home the morning after
    const flights = await airtrail.flightsBetween(addDaysIso(trip.start_date, -1), addDaysIso(trip.end_date, 1));
    const inTrip = flights.filter((f) => linked.has(f.id) || (f.date >= trip.start_date && f.date <= trip.end_date));
    res.json({ configured: true, webUrl: airtrail.webUrl(), flights: inTrip.map((f) => ({ ...f, booking_id: linked.get(f.id) ?? null })) });
  } catch (e) {
    res.json({ configured: true, webUrl: airtrail.webUrl(), flights: [], error: e.message });
  }
}));

travelRouter.get('/travel/airtrail/airports', ah(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q.length < 2) return res.json([]);
  res.json(await airtrail.searchAirports(q));
}));

travelRouter.get('/travel/airtrail/stats', ah(async (req, res) => {
  if (!airtrail.isConfigured()) return res.json({ configured: false });
  try {
    res.json({ configured: true, webUrl: airtrail.webUrl(), stats: await airtrail.stats() });
  } catch (e) {
    res.json({ configured: true, webUrl: airtrail.webUrl(), error: e.message });
  }
}));

// logs a flight booking in AirTrail and remembers the link
travelRouter.post('/travel/bookings/:id/airtrail', ah(async (req, res) => {
  const b = db.prepare('SELECT * FROM trip_bookings WHERE id = ?').get(Number(req.params.id));
  if (!b) throw new HttpError(404, 'Buchung nicht gefunden');
  if (b.kind !== 'flight') throw new HttpError(400, 'Nur Flüge können in AirTrail eingetragen werden');
  if (b.airtrail_id) throw new HttpError(409, 'Dieser Flug ist schon in AirTrail eingetragen');
  const r = await airtrail.createFromBooking(b, tripOf(b.trip_id), req.body || {});
  db.prepare('UPDATE trip_bookings SET airtrail_id = ? WHERE id = ?').run(r.id, b.id);
  res.json({ ...db.prepare('SELECT * FROM trip_bookings WHERE id = ?').get(b.id), from: r.from, to: r.to });
}));

// the other way round: a flight that is only in AirTrail (e.g. imported from Flighty) becomes a booking of this trip
travelRouter.post('/travel/trips/:id/airtrail-import', ah(async (req, res) => {
  const trip = tripOf(req.params.id);
  const flightId = Number(req.body?.flight_id);
  if (!(flightId > 0)) throw new HttpError(400, 'Ungültiger Flug');
  const have = db.prepare('SELECT b.id, t.title FROM trip_bookings b JOIN trips t ON t.id = b.trip_id WHERE b.airtrail_id = ?').get(flightId);
  if (have) throw new HttpError(409, `Dieser Flug ist schon als Buchung bei „${have.title}“ eingetragen`);
  const f = await airtrail.getFlight(flightId);
  const place = (a) => (a ? `${a.city || a.name}${a.code ? ` (${a.code})` : ''}`.slice(0, 120) : null);
  const v = bookingValues({
    kind: 'flight',
    title: f.flightNumber || [f.from?.code, f.to?.code].filter(Boolean).join(' → ') || 'Flug',
    from_place: place(f.from),
    to_place: place(f.to),
    start_date: f.dep?.date || f.date,
    start_time: f.dep?.time,
    end_date: f.arr?.date || null,
    end_time: f.arr?.time,
    notes: [f.airline?.name, f.aircraft, f.seat && `Sitz ${f.seat}`].filter(Boolean).join(' · ') || null,
  });
  const { lastInsertRowid } = db.prepare(`INSERT INTO trip_bookings (trip_id, kind, title, start_date, start_time, end_date, end_time, from_place, to_place,
    address, lat, lng, booking_ref, cost, paid, url, notes, airtrail_id)
    VALUES (@trip_id, @kind, @title, @start_date, @start_time, @end_date, @end_time, @from_place, @to_place, @address, @lat, @lng, @booking_ref, @cost, @paid, @url, @notes, @airtrail_id)`)
    .run({ ...v, trip_id: trip.id, airtrail_id: flightId });
  res.json(db.prepare('SELECT * FROM trip_bookings WHERE id = ?').get(lastInsertRowid));
}));

// only forgets the link; the flight stays in AirTrail (it is the flight history)
travelRouter.delete('/travel/bookings/:id/airtrail', (req, res) => {
  db.prepare('UPDATE trip_bookings SET airtrail_id = NULL WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- Expenses during the trip (any currency) ----------

const fmtAmount = (n) => Number(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const EXPENSE_CATS = ['food', 'transport', 'sight', 'shopping', 'stay', 'other'];
const rateCache = new Map();

// euros for one unit of `cur` on `date`: ECB reference rate (Frankfurter), else open.er-api.com for currencies the ECB has no rate for
async function eurRate(cur, date) {
  if (cur === 'EUR') return { rate: 1, date, source: null };
  const today = isoDay(new Date());
  const day = !date || date > today ? today : date;
  const key = `${cur}|${day}`;
  const hit = rateCache.get(key);
  if (hit && hit.at > Date.now() - 6 * 3600000) return hit.value;
  const get = async (url) => {
    const r = await fetch(url, { headers: { 'User-Agent': 'Nexus-Homelab-Portal/1.0 (self-hosted travel planner)' }, signal: AbortSignal.timeout(10000) });
    return r.ok ? r.json() : null;
  };
  let value = null;
  try {
    const j = await get(`https://api.frankfurter.dev/v1/${day === today ? 'latest' : day}?base=${cur}&symbols=EUR`);
    if (j?.rates?.EUR) value = { rate: j.rates.EUR, date: j.date, source: 'EZB' };
  } catch { /* try the fallback */ }
  if (!value) {
    try {
      const j = await get(`https://open.er-api.com/v6/latest/${cur}`);
      if (j?.result === 'success' && j.rates?.EUR) value = { rate: j.rates.EUR, date: new Date(j.time_last_update_unix * 1000).toISOString().slice(0, 10), source: 'ExchangeRate-API' };
    } catch { /* no rate */ }
  }
  if (!value) throw new HttpError(502, `Kein Wechselkurs für ${cur} gefunden. Bitte den Kurs von Hand eintragen.`);
  if (rateCache.size > 500) rateCache.clear();
  rateCache.set(key, { at: Date.now(), value });
  return value;
}

travelRouter.get('/travel/rates', ah(async (req, res) => {
  const cur = String(req.query.cur || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(cur)) throw new HttpError(400, 'Ungültige Währung');
  res.json({ cur, ...(await eurRate(cur, isDate(req.query.date) ? req.query.date : null)) });
}));

async function expenseValues(body, trip) {
  const title = text(body?.title, 120);
  if (!title) throw new HttpError(400, 'Wofür war die Ausgabe?');
  const date = optDate(body.date, 'Datum') || isoDay(new Date());
  const amount = optAmount(body.amount, 'Betrag', 1e10); // some currencies need many digits
  if (!amount) throw new HttpError(400, 'Bitte einen Betrag angeben');
  const currency = /^[A-Z]{3}$/.test(String(body.currency || '').toUpperCase()) ? String(body.currency).toUpperCase() : 'EUR';
  let rate = 1;
  if (currency !== 'EUR') {
    const given = typeof body.rate === 'string' ? Number(body.rate.replace(',', '.')) : Number(body.rate);
    rate = Number.isFinite(given) && given > 0 ? given : (await eurRate(currency, date)).rate;
  }
  return {
    trip_id: trip.id,
    date,
    title,
    category: EXPENSE_CATS.includes(body.category) ? body.category : 'other',
    amount,
    currency,
    rate: Number(rate.toPrecision(8)), // not a number of decimals: one dong is 0,0000365 €
    eur: optAmount(amount * rate, 'Betrag in Euro'),
  };
}

travelRouter.post('/travel/trips/:id/expenses', ah(async (req, res) => {
  const trip = tripOf(req.params.id);
  const v = await expenseValues(req.body, trip);
  const { lastInsertRowid } = db.prepare(`INSERT INTO trip_expenses (trip_id, date, title, category, amount, currency, rate, eur, created_at)
    VALUES (@trip_id, @date, @title, @category, @amount, @currency, @rate, @eur, @created_at)`).run({ ...v, created_at: Date.now() });
  res.json(db.prepare('SELECT * FROM trip_expenses WHERE id = ?').get(lastInsertRowid));
}));

travelRouter.put('/travel/expenses/:id', ah(async (req, res) => {
  const old = db.prepare('SELECT * FROM trip_expenses WHERE id = ?').get(Number(req.params.id));
  if (!old) throw new HttpError(404, 'Ausgabe nicht gefunden');
  const v = await expenseValues(req.body, tripOf(old.trip_id));
  withFinance(old.trip_id, () => db.prepare('UPDATE trip_expenses SET date = @date, title = @title, category = @category, amount = @amount, currency = @currency, rate = @rate, eur = @eur WHERE id = @id')
    .run({ ...v, id: old.id }));
  res.json(db.prepare('SELECT * FROM trip_expenses WHERE id = ?').get(old.id));
}));

// deleting an expense also deletes its Finanzen entry: it was only there because of this expense
travelRouter.delete('/travel/expenses/:id', (req, res) => {
  const id = Number(req.params.id);
  db.transaction(() => {
    deleteExpenses('expense', 'id', id);
    db.prepare('DELETE FROM trip_expenses WHERE id = ?').run(id);
  })();
  res.json({ ok: true });
});

// ---------- Costs → Finanzen ----------

function addDaysIso(iso, n) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

// the four kinds of costs of a trip: table and the column holding the euro amount
const COST_TABLES = {
  booking: ['trip_bookings', 'cost'],
  item: ['trip_items', 'cost'],
  expense: ['trip_expenses', 'eur'],
  packing: ['trip_packing', 'price'],
};

// the expense a cost becomes in Finanzen, or null while it does not belong there
function expenseOf(type, row, trip) {
  const amount = row[COST_TABLES[type][1]];
  if (!amount || (type === 'packing' && row.buy !== 2)) return null;
  const label = type === 'booking' && row.kind !== 'stay' && (row.from_place || row.to_place)
    ? `${[row.from_place, row.to_place].filter(Boolean).join(' → ')}${row.title && !row.title.includes('→') ? ` (${row.title})` : ''}`
    : row.title;
  return {
    date: { booking: row.start_date, item: row.day, expense: row.date }[type] || trip.start_date,
    amount,
    payee: label.slice(0, 120),
    note: type === 'expense' && row.currency !== 'EUR'
      ? `Reise: ${trip.title} · ${fmtAmount(row.amount)} ${row.currency} zu ${row.rate}`
      : `Reise: ${trip.title}`,
  };
}

// Runs a change to a trip and passes it on to the costs that are in Finanzen already: a new price always,
// date, payee and note unless they were corrected there by hand. A cost that is gone leaves Finanzen as well.
function withFinance(tripId, change) {
  const linked = () => Object.entries(COST_TABLES).flatMap(([type, [table]]) => (
    db.prepare(`SELECT * FROM ${table} WHERE trip_id = ? AND fin_tx_id IS NOT NULL`).all(tripId).map((row) => ({ type, table, row }))));
  return db.transaction(() => {
    const before = linked();
    const oldTrip = before.length && tripOf(tripId);
    const result = change();
    const trip = before.length && tripOf(tripId);
    for (const { type, table, row } of before) {
      const was = expenseOf(type, row, oldTrip);
      const now = expenseOf(type, db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(row.id), trip);
      const tx = db.prepare('SELECT * FROM fin_transactions WHERE id = ?').get(row.fin_tx_id);
      if (!tx) continue;
      if (!now) {
        if (was) db.prepare('DELETE FROM fin_transactions WHERE id = ?').run(tx.id);
        continue;
      }
      const follow = (key) => (tx[key] === was?.[key] ? now[key] : tx[key]);
      db.prepare('UPDATE fin_transactions SET date = ?, amount = ?, payee = ?, note = ? WHERE id = ?').run(
        type === 'packing' ? tx.date : follow('date'), // bought on that day, whenever the trip is
        now.amount === was?.amount ? tx.amount : now.amount,
        follow('payee'),
        follow('note'),
        tx.id,
      );
    }
    return result;
  })();
}

// takes what was transferred out of Finanzen again; `col` is the id of the row or of its trip
function deleteExpenses(type, col, id) {
  db.prepare(`DELETE FROM fin_transactions WHERE id IN (SELECT fin_tx_id FROM ${COST_TABLES[type][0]} WHERE ${col} = ?)`).run(id);
}

// deletes a cost; its expense stays in Finanzen (the money was spent) unless the request has ?finance=delete
function deleteCost(req, type) {
  const id = Number(req.params.id);
  db.transaction(() => {
    if (req.query.finance === 'delete') deleteExpenses(type, 'id', id);
    db.prepare(`DELETE FROM ${COST_TABLES[type][0]} WHERE id = ?`).run(id);
  })();
}

// entries: [{ type: 'booking' | 'item' | 'expense' | 'packing', id }]; each becomes an expense in category "Urlaub"
travelRouter.post('/travel/trips/:id/finance', (req, res) => {
  const trip = tripOf(req.params.id);
  const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
  const category = text(req.body?.category, 60) || 'Urlaub';
  let added = 0;
  db.transaction(() => {
    for (const e of entries) {
      const [table] = (ownKey(COST_TABLES, e.type) && COST_TABLES[e.type]) || [];
      if (!table) continue;
      const row = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND trip_id = ?`).get(Number(e.id), trip.id);
      const expense = row && !row.fin_tx_id && expenseOf(e.type, row, trip);
      if (!expense) continue;
      const today = isoDay();
      if (e.type === 'packing' && expense.date > today) expense.date = today; // bought before the trip
      const txId = bookExpense({ ...expense, category });
      db.prepare(`UPDATE ${table} SET fin_tx_id = ? WHERE id = ?`).run(txId, row.id);
      if (e.type === 'booking') db.prepare('UPDATE trip_bookings SET paid = 1 WHERE id = ?').run(row.id);
      added++;
    }
  })();
  res.json({ added });
});

// takes a transferred cost back out of Finanzen
travelRouter.delete('/travel/finance/:type/:id', (req, res) => {
  const [table] = (ownKey(COST_TABLES, req.params.type) && COST_TABLES[req.params.type]) || [];
  if (!table) throw new HttpError(400, 'Ungültiger Typ');
  const row = db.prepare(`SELECT id, fin_tx_id FROM ${table} WHERE id = ?`).get(Number(req.params.id));
  if (!row) throw new HttpError(404, 'Eintrag nicht gefunden');
  db.transaction(() => {
    db.prepare(`UPDATE ${table} SET fin_tx_id = NULL WHERE id = ?`).run(row.id);
    if (row.fin_tx_id) db.prepare('DELETE FROM fin_transactions WHERE id = ?').run(row.fin_tx_id);
  })();
  res.json({ ok: true });
});

// ---------- Reminders ----------

const BOOKING_LABEL = { flight: 'Flug', train: 'Zug', bus: 'Bus', car: 'Mietwagen', ferry: 'Fähre', other: 'Termin' };

// what is due tomorrow for one trip, as lines of a push message
export function tripReminder(trip, tomorrow) {
  const lines = [];
  const daysLeft = Math.round((Date.parse(trip.start_date) - Date.parse(tomorrow)) / 86400000);
  if (trip.start_date === tomorrow) lines.push(`Morgen geht's los${trip.destination ? ` nach ${trip.destination}` : ''}!`);
  const bookings = db.prepare('SELECT * FROM trip_bookings WHERE trip_id = ? AND (start_date = ? OR end_date = ?) ORDER BY COALESCE(start_time, \'\')').all(trip.id, tomorrow, tomorrow);
  for (const b of bookings) {
    if (b.kind === 'stay') {
      if (b.start_date === tomorrow) lines.push(`Check-in ${b.title}${b.start_time ? ` ab ${b.start_time}` : ''}`);
      else if (b.end_date === tomorrow) lines.push(`Check-out ${b.title}${b.end_time ? ` bis ${b.end_time}` : ''}`);
    } else if (b.start_date === tomorrow) {
      const route = [b.from_place, b.to_place].filter(Boolean).join(' → ');
      lines.push(`${BOOKING_LABEL[b.kind] || 'Termin'}${b.start_time ? ` um ${b.start_time}` : ''}: ${route || b.title}${route && b.title !== route ? ` (${b.title})` : ''}${b.booking_ref ? ` · Buchung ${b.booking_ref}` : ''}`);
    } else if (b.kind === 'car' && b.end_date === tomorrow) {
      lines.push(`Mietwagen-Rückgabe${b.end_time ? ` bis ${b.end_time}` : ''}: ${b.title}`);
    }
  }
  if (daysLeft >= 0 && daysLeft <= 2) {
    const open = db.prepare('SELECT COUNT(*) AS n FROM trip_packing WHERE trip_id = ? AND checked = 0').get(trip.id).n;
    if (open) lines.push(`Packliste: noch ${open} ${open === 1 ? 'Sache' : 'Sachen'} offen`);
  }
  if (trip.start_date <= tomorrow && tomorrow <= trip.end_date) {
    const plan = db.prepare('SELECT title, time FROM trip_items WHERE trip_id = ? AND day = ? ORDER BY sort, id').all(trip.id, tomorrow);
    if (plan.length && lines.length) lines.push(`Geplant: ${plan.slice(0, 4).map((p) => (p.time ? `${p.time} ${p.title}` : p.title)).join(', ')}${plan.length > 4 ? ' …' : ''}`);
  }
  return lines;
}

async function sendTripReminder(trip, lines, failed = []) {
  const settings = getSetting('alerts', ALERT_DEFAULTS);
  const message = lines.join('\n');
  personalAlert('Reisen', `${trip.title}: ${lines[0]}`);
  const jobs = [];
  if (settings.ntfy) jobs.push(sendNtfy('ok', trip.title, message, undefined, { tags: ['airplane'], click: `homelab://open/travel/${trip.id}` }).catch((e) => { failed.push(e); console.error('ntfy fehlgeschlagen:', e.message); }));
  if (settings.email) jobs.push(sendMail(`[Nexus] Reise: ${trip.title}`, `${message}\n\nNexus → Reisen`).catch((e) => { failed.push(e); console.error('E-Mail fehlgeschlagen:', e.message); }));
  await Promise.all(jobs);
}

// once per trip and evening, from the chosen hour on
function checkReminders(now = new Date()) {
  const s = getSetting('alerts', ALERT_DEFAULTS);
  if (!(s.travelReminders ?? true) || now.getHours() < Number(s.travelReminderHour ?? 18)) return;
  const tomorrow = isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const state = getSetting('travel_reminders', { sent: [] });
  const sent = new Set(state.sent);
  const trips = db.prepare('SELECT * FROM trips WHERE end_date >= ? AND start_date <= ?').all(tomorrow, addDaysIso(tomorrow, 2));
  for (const trip of trips) {
    const key = `${trip.id}:${tomorrow}`;
    if (sent.has(key)) continue;
    sent.add(key);
    const lines = tripReminder(trip, tomorrow);
    if (lines.length) sendTripReminder(trip, lines).catch((e) => console.error('Reisen: Erinnerung fehlgeschlagen', e));
  }
  setSetting('travel_reminders', { sent: [...sent].slice(-200) });
}

// preview: the next trip as if it started tomorrow
travelRouter.post('/travel/reminder/test', ah(async (req, res) => {
  const trip = db.prepare('SELECT * FROM trips WHERE end_date >= ? ORDER BY start_date LIMIT 1').get(isoDay(new Date()));
  if (!trip) throw new HttpError(400, 'Keine anstehende Reise für einen Test');
  const lines = tripReminder(trip, trip.start_date);
  await testMessage((failed) => sendTripReminder(trip, lines.length ? lines : ['Test: Erinnerungen für Reisen kommen an.'], failed));
  res.json({ ok: true });
}));

export function startTravel() {
  const run = moduleJob('travel', () => { try { checkReminders(); } catch (e) { console.error('Reisen: Erinnerung fehlgeschlagen', e); } }, { perUser: true });
  setTimeout(run, 40 * 1000);
  setInterval(run, 5 * 60 * 1000);
}
