import express from 'express';
import { db, getSetting, setSetting, ALERT_DEFAULTS, personalAlert, personalSchema } from '../db.js';
import { mayWrite } from '../access.js';
import { sendNtfy } from '../ntfy.js';
import { sendMail, testMessage } from '../mailer.js';
import { HttpError, DATE_RE, isoDay, optAmount, text } from '../util.js';
import { moduleJob } from '../modules.js';

// Finanzen: a plain expense book. Every row is money spent, with a category; no accounts, no income.
// Amounts are stored positive in euros. Tagebuch, Essen, Reisen and Wunschliste book into this table too
// (their rows keep a fin_tx_id).

// 2026-12-15 the user cut Finanzen down to expenses with categories and asked for all old bookings to go:
// the old tables (accounts, fixed costs, contracts, budgets, savings goals) are dropped once.
personalSchema(() => {
  const oldTx = db.prepare("SELECT 1 FROM pragma_table_info('fin_transactions') WHERE name = 'account_id'").get();
  if (oldTx) {
    const fk = db.pragma('foreign_keys', { simple: true });
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      for (const t of ['journal_meals', 'trip_items', 'trip_bookings', 'trip_packing', 'trip_expenses', 'shopping_trips', 'wishes']) {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)
          && db.prepare(`SELECT 1 FROM pragma_table_info('${t}') WHERE name = 'fin_tx_id'`).get()) {
          db.prepare(`UPDATE ${t} SET fin_tx_id = NULL`).run();
        }
      }
      try { db.prepare("UPDATE shared.tasks SET link_type = NULL, link_id = NULL WHERE link_type IN ('finrecurring', 'fingoal', 'contract')").run(); } catch { /* planner not set up */ }
      for (const t of ['fin_price_log', 'fin_contracts', 'fin_goal_deposits', 'fin_goals', 'fin_budgets', 'fin_transactions', 'fin_recurring', 'fin_accounts']) {
        db.exec(`DROP TABLE IF EXISTS ${t}`);
      }
    })();
    db.pragma(`foreign_keys = ${fk ? 'ON' : 'OFF'}`);
    console.log('Finanzen: auf reines Ausgabenbuch umgestellt, alte Tabellen entfernt');
  }

  db.exec(`
  CREATE TABLE IF NOT EXISTS fin_transactions (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    amount REAL NOT NULL,
    category TEXT,
    payee TEXT,
    note TEXT,
    created_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_fin_tx_date ON fin_transactions(date);
  `);
});

export const financeRouter = express.Router();

export const round = (n) => Math.round(n * 100) / 100;

function amountOf(v) {
  const n = optAmount(v);
  if (!n) throw new HttpError(400, 'Bitte einen Betrag größer als 0 angeben');
  return n;
}

function dateOf(v) {
  if (!DATE_RE.test(String(v || '')) || Number.isNaN(Date.parse(v))) throw new HttpError(400, 'Datum fehlt oder ist ungültig');
  return v;
}

// one place for every module that books an expense; returns the new row id
export function bookExpense({ date, amount, category, payee, note }) {
  if (!mayWrite('finance')) throw new HttpError(403, 'Dir fehlt das Recht, in Finanzen zu buchen');
  return db.prepare('INSERT INTO fin_transactions (date, amount, category, payee, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(date, amount, category || null, payee || null, note || null, Date.now()).lastInsertRowid;
}

// ---------- Expenses ----------

function txValues(body) {
  return {
    date: dateOf(body?.date),
    amount: amountOf(body.amount),
    category: text(body.category, 60),
    payee: text(body.payee, 120),
    note: text(body.note, 2000),
  };
}

financeRouter.get('/finance/transactions', (req, res) => {
  const where = [];
  const args = {};
  if (DATE_RE.test(req.query.from || '')) { where.push('date >= @from'); args.from = req.query.from; }
  if (DATE_RE.test(req.query.to || '')) { where.push('date <= @to'); args.to = req.query.to; }
  res.json(db.prepare(`SELECT * FROM fin_transactions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY date DESC, id DESC`).all(args));
});

financeRouter.post('/finance/transactions', (req, res) => {
  const id = bookExpense(txValues(req.body));
  res.json(db.prepare('SELECT * FROM fin_transactions WHERE id = ?').get(id));
});

financeRouter.put('/finance/transactions/:id', (req, res) => {
  const id = Number(req.params.id);
  const info = db.prepare('UPDATE fin_transactions SET date = @date, amount = @amount, category = @category, payee = @payee, note = @note WHERE id = @id')
    .run({ ...txValues(req.body), id });
  if (!info.changes) throw new HttpError(404, 'Ausgabe nicht gefunden');
  res.json(db.prepare('SELECT * FROM fin_transactions WHERE id = ?').get(id));
});

financeRouter.delete('/finance/transactions/:id', (req, res) => {
  db.prepare('DELETE FROM fin_transactions WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- Overview ----------

// expenses per month for the `count` months up to `month` (YYYY-MM)
function monthTotals(month, count) {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - count, 1)).toISOString().slice(0, 7);
  const map = new Map(db.prepare(`SELECT substr(date, 1, 7) AS month, SUM(amount) AS expense, COUNT(*) AS n
    FROM fin_transactions WHERE substr(date, 1, 7) BETWEEN ? AND ? GROUP BY 1`).all(first, month).map((r) => [r.month, r]));
  const out = [];
  for (let i = count - 1; i >= 0; i--) {
    const key = new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7);
    out.push({ month: key, expense: round(map.get(key)?.expense || 0), count: map.get(key)?.n || 0 });
  }
  return out;
}

function categoriesOf(month) {
  return db.prepare(`SELECT COALESCE(category, 'Ohne Kategorie') AS category, SUM(amount) AS total, COUNT(*) AS count
    FROM fin_transactions WHERE substr(date, 1, 7) = ? GROUP BY 1 ORDER BY total DESC`).all(month)
    .map((r) => ({ ...r, total: round(r.total) }));
}

financeRouter.get('/finance/summary', (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : isoDay().slice(0, 7);
  res.json({ month, months: monthTotals(month, 12), categories: categoriesOf(month) });
});

// everything the dashboard card needs in one request
financeRouter.get('/finance/dashboard', (req, res) => {
  const now = isoDay();
  const months = monthTotals(now.slice(0, 7), 6);
  res.json({
    total: db.prepare('SELECT COUNT(*) AS n FROM fin_transactions').get().n,
    month: months.at(-1),
    months,
    categories: categoriesOf(now.slice(0, 7)).slice(0, 4),
    today: now,
  });
});

// distinct categories ever used, for suggestions
financeRouter.get('/finance/categories', (req, res) => {
  res.json(db.prepare(`SELECT category, COUNT(*) AS n FROM fin_transactions WHERE category IS NOT NULL
    GROUP BY 1 ORDER BY n DESC`).all());
});

// ---------- Weekly reminder ----------

export function reminderText(now = new Date()) {
  const weekAgo = new Date(now.getTime() - 7 * 86400000);
  const week = db.prepare('SELECT COUNT(*) AS n FROM fin_transactions WHERE created_at >= ?').get(weekAgo.getTime()).n;
  const lines = ['Zeit für den Wochen-Check: Trag deine Ausgaben der letzten Tage ein.'];
  lines.push(week ? `Diese Woche hast du ${week} ${week === 1 ? 'Ausgabe' : 'Ausgaben'} erfasst.` : 'Diese Woche hast du noch nichts erfasst.');
  return lines.join('\n');
}

export async function sendReminder(failed = []) {
  const settings = getSetting('alerts', ALERT_DEFAULTS);
  const message = reminderText();
  personalAlert('Finanzen', message.split('\n')[0]);
  const jobs = [];
  if (settings.ntfy) jobs.push(sendNtfy('ok', 'Ausgaben eintragen', message, undefined, { tags: ['moneybag'], click: 'homelab://open/finance/transactions?add=1' }).catch((e) => { failed.push(e); console.error('ntfy fehlgeschlagen:', e.message); }));
  if (settings.email) jobs.push(sendMail('[Nexus] Erinnerung: Ausgaben eintragen', `${message}\n\nNexus → Finanzen`).catch((e) => { failed.push(e); console.error('E-Mail fehlgeschlagen:', e.message); }));
  await Promise.all(jobs);
  console.log('Finanzen: Wochen-Erinnerung verschickt');
}

// once on the chosen weekday, from the chosen hour on (also catches up if the server was down at that hour)
function checkReminder(now = new Date()) {
  const s = getSetting('alerts', ALERT_DEFAULTS);
  if (!s.financeReminder || now.getDay() !== Number(s.financeReminderDay ?? 6) || now.getHours() < Number(s.financeReminderHour ?? 10)) return;
  const state = getSetting('finance_reminder', { last: '' });
  if (state.last === isoDay(now)) return;
  setSetting('finance_reminder', { last: isoDay(now) });
  sendReminder().catch((e) => console.error('Finanzen: Erinnerung fehlgeschlagen', e));
}

financeRouter.post('/finance/reminder/test', async (req, res, next) => {
  try { await testMessage(sendReminder); res.json({ ok: true }); } catch (e) { next(e); }
});

export function startFinance() {
  const remind = moduleJob('finance', () => { try { checkReminder(); } catch (e) { console.error('Finanzen: Erinnerung fehlgeschlagen', e); } }, { perUser: true });
  setTimeout(remind, 30 * 1000);
  setInterval(remind, 5 * 60 * 1000);
}
