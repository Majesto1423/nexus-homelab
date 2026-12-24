// Reads calendars in the iCalendar format (RFC 5545) as Google, Apple, Outlook and Nextcloud write them. Repetitions are
// worked out in the time zone of the event and then turned into the time zone of the server. The file comes from a
// stranger, so memory and time stay limited whatever is in it.

const DAY = 86400000;
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const MAX_EVENTS = 20000;
// added and left out dates of all events together
const MAX_DATES = 50000;
const MAX_ZONES = 100;
const MAX_ITEMS = 5000;
// for one calendar and one look at it; a unit takes less than a microsecond
const MAX_WORK = 400000;
const PER_ITEM = 10;

// Outlook uses the names of Windows
const WINDOWS = {
  'W. Europe Standard Time': 'Europe/Berlin', 'Central Europe Standard Time': 'Europe/Budapest', 'Central European Standard Time': 'Europe/Warsaw', 'Romance Standard Time': 'Europe/Paris',
  'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik', 'E. Europe Standard Time': 'Europe/Chisinau', 'FLE Standard Time': 'Europe/Kyiv', 'GTB Standard Time': 'Europe/Bucharest',
  'Turkey Standard Time': 'Europe/Istanbul', 'Russian Standard Time': 'Europe/Moscow', 'Israel Standard Time': 'Asia/Jerusalem', 'South Africa Standard Time': 'Africa/Johannesburg', 'Arabian Standard Time': 'Asia/Dubai',
  'India Standard Time': 'Asia/Kolkata', 'China Standard Time': 'Asia/Shanghai', 'Singapore Standard Time': 'Asia/Singapore', 'Tokyo Standard Time': 'Asia/Tokyo', 'AUS Eastern Standard Time': 'Australia/Sydney',
  'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago', 'Mountain Standard Time': 'America/Denver', 'Pacific Standard Time': 'America/Los_Angeles', UTC: 'UTC',
};

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const formats = new Map();
function formatOf(zone) {
  if (!formats.has(zone)) {
    let f = null;
    try { f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch {}
    if (formats.size > 200) formats.clear();
    formats.set(zone, f);
  }
  return formats.get(zone);
}
/** the wall clock in a zone, as if it were UTC */
function wall(ms, zone) {
  if (typeof zone === 'number') return ms + zone;
  // 12/24/2026, 10:00:00 (three times as fast as formatToParts)
  const [m, d, y, h, min, s] = formatOf(zone).format(ms).match(/\d+/g);
  return Date.UTC(+y, m - 1, +d, +h, +min, +s);
}
function toInstant(clock, zone) {
  if (typeof zone === 'number') return clock - zone;
  // twice, because the first guess may lie on the other side of a change of the clock
  let ms = clock - (wall(clock, zone) - clock);
  ms = clock - (wall(ms, zone) - ms);
  return ms;
}
const iso = (clock) => new Date(clock).toISOString();
const dayOf = (clock) => Math.floor(clock / DAY) * DAY;

/** the lines that are not empty, folded ones put together */
const linesOf = (text) => String(text).replace(/^\uFEFF/, '').replace(/(?:\r\n|\n|\r)[ \t]/g, '').matchAll(/[^\r\n]+/g);

function property(line) {
  let name = null;
  let zone = null;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === ';' || ch === ':')) {
      if (name === null) name = line.slice(line.lastIndexOf('.', i) + 1, i).toUpperCase();
      else if (line.slice(start, start + 5).toUpperCase() === 'TZID=') zone = line.slice(start + 5, i).replaceAll('"', '');
      if (ch === ':') return { name, zone, value: line.slice(i + 1) };
      start = i + 1;
    }
  }
  return null;
}

const words = (p, max) => (p?.value || '').slice(0, 4 * max).replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c)).trim().slice(0, max);

function when(value, zone, zoneOf) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const clock = Date.UTC(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  return m[4] === undefined ? { clock, day: true } : { clock, zone: m[7] ? 'UTC' : zoneOf(zone) };
}
/** turns the names in one calendar into a zone or, for its own zones, into the distance to UTC */
function zoneFinder(own) {
  const known = new Map();
  const find = (name) => {
    // Mozilla and others put a path in front: /mozilla.org/20050126_1/Europe/Berlin
    const f = formatOf(Object.hasOwn(WINDOWS, name) ? WINDOWS[name] : name) || formatOf(name.split('/', 20).slice(-2).join('/'));
    return f ? f.resolvedOptions().timeZone : own.get(name) ?? HERE;
  };
  return (name) => {
    if (!name) return HERE;
    if (!known.has(name)) known.set(name, known.size < MAX_ZONES ? find(name) : HERE);
    return known.get(name);
  };
}

function duration(v) {
  const m = /^([+-])?P(?:(\d{1,4})W)?(?:(\d{1,5})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,7})S)?)?$/.exec(String(v).trim());
  if (!m) return null;
  return ((+(m[2] || 0) * 7 + +(m[3] || 0)) * DAY + +(m[4] || 0) * 3600000 + +(m[5] || 0) * 60000 + +(m[6] || 0) * 1000) * (m[1] === '-' ? -1 : 1);
}

function rule(value, zoneOf) {
  const p = Object.fromEntries(value.slice(0, 5000).split(';').map((x) => x.split('=')).filter((x) => x.length === 2).map(([k, v]) => [k.toUpperCase(), v.toUpperCase()]));
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(p.FREQ) || p.BYWEEKNO || p.BYYEARDAY) return null;
  const numbers = (v, max, min = -max) => (v ? [...new Set(v.split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0 && n >= min && n <= max))] : null);
  const until = p.UNTIL ? when(p.UNTIL, null, zoneOf) : null;
  // 2MO is the second Monday of a month or year
  const nth = p.FREQ === 'MONTHLY' || p.FREQ === 'YEARLY';
  const days = (p.BYDAY || '').split(',').map((d) => /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d)).filter(Boolean).map((m) => [nth && Number(m[1]) ? Number(m[1]) : 0, DAYS.indexOf(m[2])]);
  return {
    freq: p.FREQ, every: Math.min(Math.max(Math.trunc(Number(p.INTERVAL)) || 1, 1), 1000), count: Math.trunc(Number(p.COUNT)) || null,
    until: until ? (until.day ? until.clock + DAY - 1 : until.clock) : null, untilUtc: until?.zone === 'UTC',
    days: p.BYDAY ? [...new Map(days.map((d) => [d.join(), d])).values()] : null,
    monthDays: numbers(p.BYMONTHDAY, 31), months: numbers(p.BYMONTH, 12, 1), pos: numbers(p.BYSETPOS, 366), weekStart: Math.max(DAYS.indexOf(p.WKST || 'MO'), 0),
  };
}

const ONCE = new Set(['UID', 'DTSTART', 'DTEND', 'DURATION', 'RRULE', 'RECURRENCE-ID', 'STATUS', 'SUMMARY', 'LOCATION', 'DESCRIPTION']);

/** what is needed to show a calendar, as plain data that can be stored */
export function parseCalendar(text, { since = 0 } = {}) {
  const own = new Map();
  const raw = [];
  const path = [];
  let found = false;
  let name = '';
  let zone = null;
  let cur = null;
  let dates = MAX_DATES;
  for (const [line] of linesOf(text)) {
    const p = property(line);
    if (!p) continue;
    const at = path.at(-1);
    if (p.name === 'BEGIN') {
      const what = p.value.trim().toUpperCase();
      path.push(what);
      if (what === 'VCALENDAR') found = true;
      if (what === 'VEVENT') cur = { RDATE: [], EXDATE: [] };
    } else if (p.name === 'END') {
      path.pop();
      if (at === 'VEVENT' && cur) { raw.push(cur); cur = null; if (raw.length === MAX_EVENTS) break; }
      if (at === 'VTIMEZONE') zone = null;
    } else if (at === 'VEVENT' && cur) {
      if (ONCE.has(p.name)) cur[p.name] ??= p;
      else if (p.name === 'RDATE' || p.name === 'EXDATE') {
        const values = p.value.split(',', dates);
        dates -= values.length;
        for (const value of values) cur[p.name].push({ value, zone: p.zone });
      }
    } else if (at === 'VCALENDAR' && p.name === 'X-WR-CALNAME') name = words(p, 100);
    else if (at === 'VTIMEZONE' && p.name === 'TZID') zone = p.value.trim();
    else if (at === 'STANDARD' && p.name === 'TZOFFSETTO' && zone) {
      const m = /^([+-])(\d{2})(\d{2})/.exec(p.value.trim());
      if (m) own.set(zone, (+m[2] * 60 + +m[3]) * 60000 * (m[1] === '-' ? -1 : 1));
    }
  }
  if (!found) return null;
  const zoneOf = zoneFinder(own);
  const moment = (p) => (p ? when(p.value, p.zone, zoneOf) : null);
  const instants = (list) => list.map(moment).filter(Boolean).map((w) => (w.day ? w.clock : toInstant(w.clock, w.zone)));
  const events = raw.map((p) => {
    const start = moment(p.DTSTART);
    if (!start) return null;
    const end = moment(p.DTEND);
    const long = end ? (start.day ? end.clock - start.clock : toInstant(end.clock, end.zone ?? HERE) - toInstant(start.clock, start.zone)) : duration(p.DURATION?.value) ?? (start.day ? DAY : 0);
    return {
      uid: (p.UID?.value || '').trim().slice(0, 300), start: start.clock, day: Boolean(start.day), zone: start.zone ?? null, long: Math.max(long, start.day ? DAY : 0),
      title: words(p.SUMMARY, 200) || 'Ohne Titel', place: words(p.LOCATION, 200) || null, notes: words(p.DESCRIPTION, 500) || null,
      repeat: p.RRULE ? rule(p.RRULE.value, zoneOf) : null, more: instants(p.RDATE), without: instants(p.EXDATE),
      // the original date that this entry replaces
      instead: instants([p['RECURRENCE-ID']])[0] ?? null, off: p.STATUS?.value.trim().toUpperCase() === 'CANCELLED',
    };
  }).filter((e) => e && (e.repeat || e.more.length || e.instead !== null || e.start + e.long >= since));
  return { name, events };
}

// 1970 began on a Thursday
const weekday = (clock) => (((clock / DAY + 4) % 7) + 7) % 7;
/** the weekdays of a rule between two days, both included */
const onDays = (first, last, days) => days.flatMap(([nth, w]) => {
  const start = first + ((w - weekday(first) + 7) % 7) * DAY;
  const all = Math.floor((last - start) / (7 * DAY)) + 1;
  if (!nth) return Array.from({ length: all }, (_, i) => start + i * 7 * DAY);
  const i = nth > 0 ? nth - 1 : all + nth;
  return i >= 0 && i < all ? [start + i * 7 * DAY] : [];
});
function inMonth(r, y, m, day) {
  const [first, last] = [Date.UTC(y, m, 1), Date.UTC(y, m + 1, 0)];
  const within = (list) => list.filter((d) => d >= first && d <= last);
  if (!r.monthDays) return r.days ? onDays(first, last, r.days) : within([first + (day - 1) * DAY]);
  const dates = within(r.monthDays.map((d) => (d < 0 ? last + (d + 1) * DAY : first + (d - 1) * DAY)));
  const hit = r.days && new Set(onDays(first, last, r.days));
  return hit ? dates.filter((d) => hit.has(d)) : dates;
}

/** the days of one step (day, week, month or year) of a rule */
function step(r, first, n) {
  const d = new Date(first);
  const [y, m, day] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
  let out;
  if (r.freq === 'DAILY') {
    const at = first + n * r.every * DAY;
    const date = new Date(at);
    if ((r.months && !r.months.includes(date.getUTCMonth() + 1)) || (r.days && !r.days.some(([, w]) => w === date.getUTCDay()))) return [];
    return !r.monthDays || inMonth({ monthDays: r.monthDays }, date.getUTCFullYear(), date.getUTCMonth()).includes(at) ? [at] : [];
  }
  if (r.freq === 'WEEKLY') {
    const begin = first - ((d.getUTCDay() - r.weekStart + 7) % 7) * DAY + n * r.every * 7 * DAY;
    out = (r.days ? r.days.map(([, w]) => w) : [d.getUTCDay()]).map((w) => begin + ((w - r.weekStart + 7) % 7) * DAY);
    if (r.months) out = out.filter((x) => r.months.includes(new Date(x).getUTCMonth() + 1));
  } else if (r.freq === 'MONTHLY') {
    const at = new Date(Date.UTC(y, m + n * r.every, 1));
    out = r.months && !r.months.includes(at.getUTCMonth() + 1) ? [] : inMonth(r, at.getUTCFullYear(), at.getUTCMonth(), day);
  } else {
    const year = y + n * r.every;
    if (r.days && !r.months && !r.monthDays) out = onDays(Date.UTC(year, 0, 1), Date.UTC(year, 11, 31), r.days);
    else {
      const months = r.months || (r.monthDays ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [m + 1]);
      out = months.flatMap((x) => inMonth(r, year, x - 1, day));
    }
  }
  out = [...new Set(out)].sort((a, b) => a - b);
  return r.pos ? [...new Set(r.pos.map((p) => out.at(p > 0 ? p - 1 : p)))].filter((x) => x !== undefined).sort((a, b) => a - b) : out;
}

/** how much work a step is, see MAX_WORK */
function weight(r) {
  const often = r.freq === 'DAILY' || r.freq === 'WEEKLY';
  const parts = (r.days || []).reduce((sum, [nth]) => sum + (nth || often ? 1 : 5), 0) + (r.monthDays?.length || 0) + (r.pos?.length || 0);
  return 1 + parts * (r.freq === 'YEARLY' ? r.months?.length || 12 : 1);
}

const LONGEST = { DAILY: DAY, WEEKLY: 7 * DAY, MONTHLY: 31 * DAY, YEARLY: 366 * DAY };
const SHORTEST = { DAILY: DAY, WEEKLY: 7 * DAY, MONTHLY: 28 * DAY, YEARLY: 365 * DAY };

/** the beginnings (wall clock of the event) between two moments */
function starts(e, from, to, budget) {
  if (!e.repeat) return e.start <= to && e.start >= from ? [e.start] : [];
  const r = e.repeat;
  const each = weight(r);
  budget.work -= each;
  const first = dayOf(e.start);
  const time = e.start - first;
  const out = [];
  let n = 0;
  let found = 0;
  // without a number of repetitions the past can be skipped
  if (!r.count && from > e.start) n = Math.max(0, Math.floor((from - e.start) / (LONGEST[r.freq] * r.every)) - 1);
  // the zone matters only close to the end
  const over = (clock) => r.until !== null && (r.untilUtc && !e.day && Math.abs(clock - r.until) < DAY ? toInstant(clock, e.zone) : clock) > r.until;
  const add = (clock) => {
    found++;
    if ((r.count && found > r.count) || clock > to || over(clock)) return false;
    if (clock >= from) out.push(clock);
    return true;
  };
  // the first date counts, whether the rule covers it or not
  if (!n && !step(r, first, 0).includes(first) && !add(e.start)) return out;
  for (; budget.work > 0 && out.length < 1000 && first + (n * r.every - 1) * SHORTEST[r.freq] <= to; budget.work -= each, n++) {
    for (const day of step(r, first, n)) if (day >= first && !add(day + time)) return out;
  }
  return out;
}

const text = (clock) => { const s = iso(clock); return [s.slice(0, 10), s.slice(11, 16)]; };

/** the entries between two days (YYYY-MM-DD, both included) in the time zone of the server */
export function calendarItems(calendar, from, to) {
  const [lo, hi] = [Date.parse(`${from}T00:00:00Z`), Date.parse(`${to}T00:00:00Z`) + DAY];
  const replaced = new Map();
  for (const e of calendar.events) if (e.instead !== null) replaced.set(e.uid, (replaced.get(e.uid) || new Set()).add(e.instead));
  const out = [];
  const budget = { work: MAX_WORK };
  for (const e of calendar.events) {
    if (budget.work <= 0 || out.length === MAX_ITEMS) break;
    if (e.off) continue;
    // two days more on both sides, because the zones differ
    const [a, b] = [lo - e.long - 2 * DAY, hi + 2 * DAY];
    const list = new Set([...starts(e, a, b, budget), ...e.more.filter((m) => m >= a && m <= b).map((m) => (e.day ? m : wall(m, e.zone)))]);
    if (!list.size) continue;
    const without = new Set(e.without);
    const moved = e.instead === null ? replaced.get(e.uid) : null;
    for (const clock of list) {
      if (budget.work <= 0 || out.length === MAX_ITEMS) break;
      budget.work -= PER_ITEM;
      const moment = e.day ? clock : toInstant(clock, e.zone);
      // some programs name only the day of an exception, also for events with a time
      if (without.has(moment) || moved?.has(moment) || (!e.day && without.has(dayOf(clock)))) continue;
      const begin = e.day ? clock : wall(moment, HERE);
      const end = e.day ? clock + e.long - DAY : wall(moment + e.long, HERE);
      if (begin >= hi || (e.day ? end + DAY <= lo : end < lo || (end === lo && e.long))) continue;
      const [date, time] = text(begin);
      const [endDate, endTime] = text(end);
      // until midnight is still the same day
      const same = endDate === date || (!e.day && endTime === '00:00' && dayOf(end) === dayOf(begin) + DAY);
      out.push({ uid: e.uid, date, time: e.day ? null : time, end_date: same ? null : endDate, end_time: e.day || !e.long ? null : endTime, title: e.title, place: e.place, notes: e.notes, repeat: Boolean(e.repeat) });
    }
  }
  return out.sort((x, y) => x.date.localeCompare(y.date) || (x.time || '').localeCompare(y.time || ''));
}
