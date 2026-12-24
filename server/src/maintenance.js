import { HttpError } from './util.js';

// [{ days: [1, 3], start: '03:00', end: '04:30' }]: days are 0 = Sunday … 6 = Saturday and name the day the window
// starts; an end at or before the start runs past midnight.

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const minutes = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

export function parseWindows(json) {
  if (!json) return [];
  try {
    const list = typeof json === 'string' ? JSON.parse(json) : json;
    return Array.isArray(list) ? list.filter((w) => w && Array.isArray(w.days) && TIME.test(w.start) && TIME.test(w.end)) : [];
  } catch {
    return [];
  }
}

export function normalizeWindows(input) {
  if (input === null || input === undefined || input === '') return null;
  let list = input;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { throw new HttpError(400, 'Ungültige Wartungsfenster'); }
  }
  if (!Array.isArray(list)) throw new HttpError(400, 'Ungültige Wartungsfenster');
  const out = list.map((w, i) => {
    const days = [...new Set((Array.isArray(w?.days) ? w.days : []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    if (!days.length) throw new HttpError(400, `Wartungsfenster ${i + 1}: Bitte mindestens einen Wochentag wählen`);
    const start = String(w.start || '').trim();
    const end = String(w.end || '').trim();
    if (!TIME.test(start) || !TIME.test(end)) throw new HttpError(400, `Wartungsfenster ${i + 1}: Bitte Beginn und Ende als HH:MM angeben`);
    if (start === end) throw new HttpError(400, `Wartungsfenster ${i + 1}: Beginn und Ende sind gleich`);
    const pad = (t) => t.padStart(5, '0');
    return { days, start: pad(start), end: pad(end) };
  });
  if (out.length > 20) throw new HttpError(400, 'Höchstens 20 Wartungsfenster pro Dienst');
  return out.length ? JSON.stringify(out) : null;
}

function occurrences(windows, now, daysBack, daysAhead) {
  const list = [];
  const base = new Date(now);
  for (let offset = -daysBack; offset <= daysAhead; offset++) {
    const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
    for (const w of windows) {
      if (!w.days.includes(day.getDay())) continue;
      const s = minutes(w.start);
      let e = minutes(w.end);
      if (e <= s) e += 24 * 60;
      const at = (m) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(m / 60), m % 60).getTime();
      list.push({ start: at(s), end: at(e) });
    }
  }
  return list.sort((a, b) => a.start - b.start);
}

export function activeWindow(windows, now = Date.now()) {
  if (!windows.length) return null;
  const occ = occurrences(windows, now, 1, 2);
  let current = null;
  for (const o of occ) {
    if (current && o.start <= current.end) current.end = Math.max(current.end, o.end);
    else if (o.start <= now && o.end > now) current = { ...o };
    else if (current) break;
  }
  return current && current.end > now ? current : null;
}

export function nextWindow(windows, now = Date.now()) {
  if (!windows.length) return null;
  return occurrences(windows, now, 0, 8).find((o) => o.start > now) || null;
}

export function inMaintenance(service, now = Date.now()) {
  return !!activeWindow(parseWindows(service.maintenance), now);
}

export function maintenanceInfo(service, now = Date.now()) {
  const windows = parseWindows(service.maintenance);
  return {
    maintenance: windows,
    in_maintenance: activeWindow(windows, now),
    next_maintenance: nextWindow(windows, now),
  };
}
