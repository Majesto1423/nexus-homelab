import express from 'express';
import { db } from '../db.js';
import { agenda, addDays } from './planner.js';
import { isoDay, yearBefore } from '../util.js';
import { modulesOff, urlFilter } from '../modules.js';
import { fromOthers } from '../shares.js';

// Every part is optional: a missing table or a failing module only drops that part.
export const todayRouter = express.Router();

const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const MEAL_ORDER = { breakfast: 0, lunch: 1, snack: 2, dinner: 3 };

function journalInfo(today) {
  const dates = new Set(db.prepare("SELECT date FROM journal_entries WHERE date >= ? AND (COALESCE(title, '') != '' OR COALESCE(content, '') NOT IN ('', '<p></p>') OR mood IS NOT NULL)").all(addDays(today, -400)).map((r) => r.date));
  const entry = db.prepare('SELECT title, mood FROM journal_entries WHERE date = ?').get(today);
  let day = dates.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (dates.has(day)) { streak++; day = addDays(day, -1); }
  const week = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(today, -i);
    week.push({ date: d, written: dates.has(d), mood: null });
  }
  const moods = new Map(db.prepare('SELECT date, mood FROM journal_entries WHERE date >= ?').all(addDays(today, -6)).map((r) => [r.date, r.mood]));
  for (const w of week) w.mood = moods.get(w.date) ?? null;
  const yearAgo = db.prepare('SELECT date, title FROM journal_entries WHERE date = ?').get(yearBefore(today)) || null;
  return { written: dates.has(today), title: entry?.title || null, mood: entry?.mood ?? null, streak, week, yearAgo };
}

todayRouter.get('/dashboard/today', (req, res) => {
  const today = isoDay();
  const tomorrow = addDays(today, 1);
  const off = new Set(modulesOff());
  const items = off.has('planner') ? [] : safe(() => agenda(today, tomorrow, { projected: false }), []);
  const on = (d) => items.filter((i) => i.date === d);

  const tasksToday = on(today).filter((i) => i.kind === 'task');
  const overdue = off.has('planner') ? 0 : safe(() => db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE done_at IS NULL AND parent_id IS NULL AND due_date < ?').get(today).n, 0);
  const events = on(today).filter((i) => i.kind === 'event' || i.source === 'calendar').map((e) => ({ title: e.title, time: e.time || null, url: e.url || '/planner' }));
  const waste = items.filter((i) => i.source === 'waste').map((w) => ({ title: w.title, color: w.color, date: w.date, done: !!w.done }));
  const holiday = on(today).find((i) => i.source === 'holidays')?.title || null;

  const meals = safe(() => db.prepare(`SELECT p.meal, p.cooked_at, COALESCE(r.title, p.title) AS label FROM meal_plan p
    LEFT JOIN recipes r ON r.id = p.recipe_id WHERE p.date = ?`).all(today), [])
    .sort((a, b) => (MEAL_ORDER[a.meal] ?? 9) - (MEAL_ORDER[b.meal] ?? 9))
    .map((m) => ({ meal: m.meal, label: m.label, cooked: !!m.cooked_at }));
  const shopping = safe(() => {
    const open = 'SELECT COUNT(*) AS n FROM shopping_items WHERE checked_at IS NULL';
    return db.prepare(open).get().n + fromOthers('list', (l) => db.prepare(`${open} AND list_id = ?`).get(l.id).n).reduce((a, b) => a + b, 0);
  }, null);


  const deadlines = [];
  safe(() => {
    for (const l of db.prepare("SELECT id, title, sender, due_date FROM letters WHERE status != 'done' AND due_date IS NOT NULL AND due_date <= ? ORDER BY due_date LIMIT 5").all(addDays(today, 14))) {
      deadlines.push({ kind: 'letter', title: l.sender ? `${l.sender}: ${l.title}` : l.title, date: l.due_date, days: daysBetween(today, l.due_date), url: `/docs/briefe/${l.id}` });
    }
  });
  safe(() => {
    for (const w of db.prepare("SELECT id, name, warranty_until FROM inventory WHERE warranty_until IS NOT NULL AND warranty_until != '' AND warranty_until >= ? AND warranty_until <= ? ORDER BY warranty_until LIMIT 3").all(today, addDays(today, 14))) {
      deadlines.push({ kind: 'warranty', title: `Garantie: ${w.name}`, date: w.warranty_until, days: daysBetween(today, w.warranty_until), url: '/inventory' });
    }
  });
  deadlines.splice(0, Infinity, ...deadlines.filter(urlFilter()));
  deadlines.sort((a, b) => a.days - b.days);

  const trip = safe(() => {
    const [t] = [db.prepare('SELECT * FROM trips WHERE end_date >= ? ORDER BY start_date LIMIT 1').get(today), ...fromOthers('trip', (x, { owner }) => ({ ...x, of: owner.id }))]
      .filter((x) => x && x.end_date >= today).sort((a, b) => a.start_date.localeCompare(b.start_date));
    if (!t) return null;
    const active = t.start_date <= today;
    return { id: t.id, of: t.of || null, title: t.title, destination: t.destination, start: t.start_date, end: t.end_date, active, days: active ? daysBetween(today, t.end_date) : daysBetween(today, t.start_date), day: active ? daysBetween(t.start_date, today) + 1 : null };
  }, null);

  const wishes = safe(() => db.prepare("SELECT COUNT(*) AS n FROM wishes WHERE status = 'open' AND target_price IS NOT NULL AND price IS NOT NULL AND price <= target_price").get().n, 0);

  const overdueList = (off.has('planner') ? [] : safe(() => db.prepare('SELECT id, title, due_date FROM tasks WHERE done_at IS NULL AND parent_id IS NULL AND due_date < ? ORDER BY due_date LIMIT 5').all(today), []))
    .map((t) => ({ title: t.title, days: daysBetween(t.due_date, today), url: `/planner/tasks?task=${t.id}` }));
  const line = (i) => ({
    id: i.kind === 'task' ? i.id : null, repeat: !!i.repeat, logged: !!i.logged, date: i.date, kind: i.kind, source: i.source || null, title: i.title, sub: i.sub || null, time: i.time || null,
    end: i.end_time || null, done: !!i.done, color: i.color || null, url: i.url || (i.kind === 'task' ? '/planner/tasks' : '/planner'),
  });
  const agendaList = items.filter((i) => i.source !== 'holidays').slice(0, 40).map(line);

  res.json({
    today,
    tomorrow,
    agenda: agendaList,
    overdueList,
    holiday,
    tasks: { open: tasksToday.filter((t) => !t.done).length, done: tasksToday.filter((t) => t.done).length, overdue, next: tasksToday.find((t) => !t.done)?.title || null },
    events,
    waste,
    meals: off.has('food') ? [] : meals,
    shopping: off.has('food') ? null : shopping,
    deadlines: deadlines.slice(0, 5),
    journal: off.has('journal') ? null : safe(() => journalInfo(today), null),
    trip: off.has('travel') ? null : trip,
    wishes: off.has('wishlist') ? 0 : wishes,
  });
});
