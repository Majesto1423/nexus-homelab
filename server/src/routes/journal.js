import express from 'express';
import { db, personalSchema } from '../db.js';
import { HttpError, ah, isDate, optAmount, ownKey } from '../util.js';
import { decodeEntities, stripTags } from '../html.js';
import { checkBase, savedBy } from '../versions.js';
import { bookExpense } from './finance.js';

// Diary: one entry per day (date = YYYY-MM-DD). An entry can carry an optional work section
// (switched on per day) with times and its own text, which can be exported on its own.
// Switching work off only hides the section; its text stays so switching it back on restores it.

personalSchema(() => {
  db.exec(`
  CREATE TABLE IF NOT EXISTS journal_entries (
    date TEXT PRIMARY KEY,
    title TEXT,
    mood INTEGER,
    content TEXT,
    work INTEGER DEFAULT 0,
    work_content TEXT,
    work_start TEXT,
    work_end TEXT,
    work_break INTEGER,
    created_at INTEGER,
    updated_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS journal_meals (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    sort INTEGER DEFAULT 0,
    meal TEXT NOT NULL DEFAULT 'lunch',
    title TEXT,
    place TEXT,
    source TEXT DEFAULT 'home',
    cost REAL,
    fin_tx_id INTEGER REFERENCES fin_transactions(id) ON DELETE SET NULL,
    created_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_journal_meals ON journal_meals(date, sort);
  `);
});

// ---------- meals, coupled with Finanzen ----------
// A meal with a cost can become an expense in fin_transactions (fin_tx_id). The booking is the
// source of truth for the amount, so an edit in Finanzen shows up here; deleting it there unlinks the meal.

const MEALS = { breakfast: 'Frühstück', lunch: 'Mittagessen', dinner: 'Abendessen', snack: 'Snack', drink: 'Getränk' };
const SOURCES = { home: 'Zuhause', out: 'Restaurant', takeaway: 'Unterwegs', delivery: 'Lieferdienst', canteen: 'Kantine' };
const categoryFor = (source) => (source === 'home' ? 'Lebensmittel' : 'Restaurant & Café');
const round2 = (n) => Math.round(n * 100) / 100;
const optCost = (v) => optAmount(v, 'Betrag', 100000) || null;

export function mealsOf(date) {
  const rows = db.prepare(`SELECT m.*, t.amount AS tx_amount FROM journal_meals m
    LEFT JOIN fin_transactions t ON t.id = m.fin_tx_id
    WHERE m.date = ? ORDER BY m.sort, m.id`).all(date);
  return rows.map((m) => ({
    id: m.id, date: m.date, meal: m.meal, title: m.title || '', place: m.place || '', source: m.source || 'home',
    cost: m.fin_tx_id && m.tx_amount != null ? m.tx_amount : m.cost,
    booked: !!(m.fin_tx_id && m.tx_amount != null), fin_tx_id: m.fin_tx_id || null,
  }));
}

function syncBooking(meal, book) {
  // book: undefined = keep as it is, false = take the booking back out, true = book it
  const tx = meal.fin_tx_id ? db.prepare('SELECT * FROM fin_transactions WHERE id = ?').get(meal.fin_tx_id) : null;
  const want = book === undefined ? !!tx : book;
  const label = MEALS[meal.meal] || 'Essen';
  const payee = (meal.place || meal.title || label).slice(0, 120);
  const note = `Tagebuch · ${label}${meal.title ? `: ${meal.title}` : ''}`.slice(0, 200);
  if (!meal.cost || !want) {
    if (tx) db.prepare('DELETE FROM fin_transactions WHERE id = ?').run(tx.id);
    db.prepare('UPDATE journal_meals SET fin_tx_id = NULL WHERE id = ?').run(meal.id);
    return;
  }
  if (tx) {
    db.prepare('UPDATE fin_transactions SET date = ?, amount = ?, payee = ?, note = ?, category = COALESCE(?, category) WHERE id = ?')
      .run(meal.date, meal.cost, payee, note, meal.sourceChanged ? categoryFor(meal.source) : null, tx.id);
  } else {
    const id = bookExpense({ date: meal.date, amount: meal.cost, category: categoryFor(meal.source), payee, note });
    db.prepare('UPDATE journal_meals SET fin_tx_id = ? WHERE id = ?').run(id, meal.id);
  }
}

function mealValues(b, prev = {}) {
  const v = { ...prev };
  if ('meal' in b || !prev.meal) v.meal = ownKey(MEALS, b.meal) ? b.meal : prev.meal || 'lunch';
  if ('title' in b) v.title = String(b.title ?? '').trim().slice(0, 160) || null;
  if ('place' in b) v.place = String(b.place ?? '').trim().slice(0, 120) || null;
  if ('source' in b || !prev.source) v.source = ownKey(SOURCES, b.source) ? b.source : prev.source || 'home';
  if ('cost' in b) v.cost = optCost(b.cost);
  return v;
}
const bookArg = (b) => (!('book' in b) ? undefined : !!b.book);

export const journalRouter = express.Router();

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const dateOf = (v) => {
  if (!isDate(v)) throw new HttpError(400, 'Ungültiges Datum');
  return v;
};

const plain = (html) => decodeEntities(stripTags(String(html || '').replace(/<(?=(?:br|\/p|\/li|\/h\d|\/blockquote)\b)/gi, ' <')))
  .replace(/\s+/g, ' ').trim();
const words = (html) => { const t = plain(html); return t ? t.split(' ').length : 0; };
// the editor leaves "<p></p>" behind when everything was deleted
const emptyHtml = (html) => !plain(html) && !/<img\b/i.test(String(html || ''));

export function workMinutes(e) {
  if (!e.work || !TIME_RE.test(e.work_start || '') || !TIME_RE.test(e.work_end || '')) return null;
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  let span = toMin(e.work_end) - toMin(e.work_start);
  if (span < 0) span += 24 * 60; // night shift past midnight
  return Math.max(0, span - (Number(e.work_break) || 0));
}

const blank = (date) => ({
  date, title: '', mood: null, content: '', work: 0, work_content: '', work_start: null, work_end: null, work_break: null, created_at: null, updated_at: null,
});

function full(row) {
  return { ...row, work: !!row.work, work_minutes: workMinutes(row), meals: mealsOf(row.date) };
}

function summary(row) {
  return {
    date: row.date, title: row.title || '', mood: row.mood, work: !!row.work,
    words: words(row.content), work_words: row.work ? words(row.work_content) : 0,
    work_minutes: workMinutes(row), preview: plain(row.content).slice(0, 160), updated_at: row.updated_at,
  };
}

journalRouter.get('/journal', ah(async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  let rows = db.prepare('SELECT * FROM journal_entries ORDER BY date DESC').all();
  if (q) {
    const terms = q.split(/\s+/);
    rows = rows.filter((r) => {
      const meals = db.prepare('SELECT title, place FROM journal_meals WHERE date = ?').all(r.date).map((m) => `${m.title || ''} ${m.place || ''}`).join(' ');
      const hay = `${r.title || ''} ${plain(r.content)} ${r.work ? plain(r.work_content) : ''} ${meals}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  // days that only have meals still show up in the calendar
  const food = new Map(db.prepare(`SELECT m.date, COUNT(*) AS n, GROUP_CONCAT(COALESCE(m.title, ''), ' ') AS titles,
      SUM(COALESCE((SELECT amount FROM fin_transactions t WHERE t.id = m.fin_tx_id), m.cost, 0)) AS cost
    FROM journal_meals m GROUP BY m.date`).all().map((r) => [r.date, r]));
  if (q) {
    const terms = q.split(/\s+/);
    const have = new Set(rows.map((r) => r.date));
    for (const [d, f] of food) {
      if (!have.has(d) && terms.every((t) => String(f.titles).toLowerCase().includes(t))) rows.push(blank(d));
    }
  } else {
    const have = new Set(rows.map((r) => r.date));
    for (const d of food.keys()) if (!have.has(d)) rows.push(blank(d));
  }
  rows.sort((a, b) => (a.date < b.date ? 1 : -1));
  res.json(rows.map((r) => ({ ...summary(r), meals: food.get(r.date)?.n || 0, food_cost: round2(food.get(r.date)?.cost || 0) })));
}));

// full work sections of a period, for the work export (only days with work switched on)
journalRouter.get('/journal/work', ah(async (req, res) => {
  const from = dateOf(req.query.from);
  const to = dateOf(req.query.to);
  if (to < from) throw new HttpError(400, 'Das Enddatum liegt vor dem Startdatum');
  const rows = db.prepare('SELECT date, work_content, work_start, work_end, work_break, work FROM journal_entries WHERE work = 1 AND date BETWEEN ? AND ? ORDER BY date').all(from, to);
  res.json(rows.map((r) => ({
    date: r.date, content: r.work_content || '', start: r.work_start, end: r.work_end, break: r.work_break, minutes: workMinutes(r),
  })));
}));

journalRouter.get('/journal/:date', ah(async (req, res) => {
  const date = dateOf(req.params.date);
  const row = db.prepare('SELECT * FROM journal_entries WHERE date = ?').get(date);
  res.json(full(row || blank(date)));
}));

// partial update; creates the entry on first write and removes it again when everything is empty
journalRouter.put('/journal/:date', ah(async (req, res) => {
  const date = dateOf(req.params.date);
  const b = req.body || {};
  const row = { ...blank(date), ...(db.prepare('SELECT * FROM journal_entries WHERE date = ?').get(date) || {}) };
  const key = `journal:${req.user.id}:${date}`;
  checkBase(key, row.updated_at, b);
  if ('title' in b) row.title = String(b.title ?? '').slice(0, 200);
  if ('mood' in b) row.mood = [1, 2, 3, 4, 5].includes(Number(b.mood)) ? Number(b.mood) : null;
  if ('content' in b) row.content = String(b.content ?? '');
  if ('work' in b) row.work = b.work ? 1 : 0;
  if ('work_content' in b) row.work_content = String(b.work_content ?? '');
  if ('work_start' in b) row.work_start = TIME_RE.test(b.work_start || '') ? b.work_start : null;
  if ('work_end' in b) row.work_end = TIME_RE.test(b.work_end || '') ? b.work_end : null;
  if ('work_break' in b) {
    const n = Math.round(Number(b.work_break));
    row.work_break = b.work_break === '' || b.work_break == null || !Number.isFinite(n) ? null : Math.max(0, Math.min(24 * 60, n));
  }

  const empty = !row.title.trim() && !row.mood && emptyHtml(row.content) && !row.work && emptyHtml(row.work_content)
    && !row.work_start && !row.work_end && row.work_break == null;
  if (empty) {
    db.prepare('DELETE FROM journal_entries WHERE date = ?').run(date);
    savedBy(key, null, b);
    return res.json(full(blank(date)));
  }

  const now = Date.now();
  row.created_at = row.created_at || now;
  row.updated_at = now;
  db.prepare(`INSERT INTO journal_entries (date, title, mood, content, work, work_content, work_start, work_end, work_break, created_at, updated_at)
    VALUES (@date, @title, @mood, @content, @work, @work_content, @work_start, @work_end, @work_break, @created_at, @updated_at)
    ON CONFLICT(date) DO UPDATE SET title = @title, mood = @mood, content = @content, work = @work, work_content = @work_content,
      work_start = @work_start, work_end = @work_end, work_break = @work_break, updated_at = @updated_at`).run(row);
  savedBy(key, now, b);
  res.json(full(row));
}));

journalRouter.delete('/journal/:date', ah(async (req, res) => {
  const date = dateOf(req.params.date);
  db.transaction(() => {
    for (const m of db.prepare('SELECT fin_tx_id FROM journal_meals WHERE date = ? AND fin_tx_id IS NOT NULL').all(date)) {
      db.prepare('DELETE FROM fin_transactions WHERE id = ?').run(m.fin_tx_id);
    }
    db.prepare('DELETE FROM journal_meals WHERE date = ?').run(date);
    db.prepare('DELETE FROM journal_entries WHERE date = ?').run(date);
  })();
  res.json({ ok: true });
}));

journalRouter.post('/journal/:date/meals', ah(async (req, res) => {
  const date = dateOf(req.params.date);
  const b = req.body || {};
  const v = mealValues(b);
  if (!v.title && !v.cost) throw new HttpError(400, 'Bitte angeben, was es gab, oder einen Betrag');
  db.transaction(() => {
    const sort = (db.prepare('SELECT MAX(sort) AS m FROM journal_meals WHERE date = ?').get(date).m ?? -1) + 1;
    const { lastInsertRowid } = db.prepare('INSERT INTO journal_meals (date, sort, meal, title, place, source, cost, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(date, sort, v.meal, v.title, v.place, v.source, v.cost, Date.now());
    syncBooking({ ...v, id: lastInsertRowid, date, fin_tx_id: null, sourceChanged: true }, bookArg(b) ?? false);
  })();
  res.json(mealsOf(date));
}));

journalRouter.put('/journal/meals/:id', ah(async (req, res) => {
  const prev = db.prepare('SELECT * FROM journal_meals WHERE id = ?').get(Number(req.params.id));
  if (!prev) throw new HttpError(404, 'Mahlzeit nicht gefunden');
  const b = req.body || {};
  const v = mealValues(b, prev);
  if (!v.title && !v.cost) throw new HttpError(400, 'Bitte angeben, was es gab, oder einen Betrag');
  db.transaction(() => {
    db.prepare('UPDATE journal_meals SET meal = ?, title = ?, place = ?, source = ?, cost = ? WHERE id = ?').run(v.meal, v.title, v.place, v.source, v.cost, prev.id);
    syncBooking({ ...v, id: prev.id, sourceChanged: v.source !== prev.source }, bookArg(b));
  })();
  res.json(mealsOf(prev.date));
}));

journalRouter.delete('/journal/meals/:id', ah(async (req, res) => {
  const prev = db.prepare('SELECT * FROM journal_meals WHERE id = ?').get(Number(req.params.id));
  if (!prev) throw new HttpError(404, 'Mahlzeit nicht gefunden');
  db.transaction(() => {
    if (prev.fin_tx_id) db.prepare('DELETE FROM fin_transactions WHERE id = ?').run(prev.fin_tx_id);
    db.prepare('DELETE FROM journal_meals WHERE id = ?').run(prev.id);
  })();
  res.json(mealsOf(prev.date));
}));
