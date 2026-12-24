// Reads calendars in the iCalendar format (RFC 5545) as Google, Apple, Outlook and Nextcloud write them. Repetitions are
// worked out in the time zone of the event and then turned into the time zone of the server.

const DAY = 86400000;
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const MAX_EVENTS = 20000;
// for one calendar and one look at it
const MAX_STEPS = 400000;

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
    try { f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch {}
    if (formats.size > 200) formats.clear();
    formats.set(zone, f);
  }
  return formats.get(zone);
}
/** the wall clock in a zone, as if it were UTC */
function wall(ms, zone) {
  if (typeof zone === 'number') return ms + zone;
  const p = Object.fromEntries(formatOf(zone).formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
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

function unfold(text) {
  const out = [];
  for (const line of String(text).split(/\r\n|\n|\r/)) {
    if ((line[0] === ' ' || line[0] === '\t') && out.length) out[out.length - 1].push(line.slice(1)); else out.push([line]);
  }
  return out.map((parts) => parts.join(''));
}

function property(line) {
  const parts = [];
  let quoted = false;
  let start = 0;
  let end = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === ';' || ch === ':')) {
      parts.push(line.slice(start, i));
      start = i + 1;
      if (ch === ':') { end = i; break; }
    }
  }
  if (end < 0) return null;
  const params = new Map(parts.slice(1).map((p) => { const at = p.indexOf('='); return [p.slice(0, at).toUpperCase(), p.slice(at + 1).replaceAll('"', '')]; }));
  return { name: parts[0].toUpperCase().split('.').at(-1), params, value: line.slice(end + 1) };
}

const unescape = (s) => s.replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));

function when(value, params, zones) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const clock = Date.UTC(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  if (!Number.isFinite(clock)) return null;
  if (m[4] === undefined) return { clock, day: true };
  const name = params.get('TZID');
  const zone = m[7] ? 'UTC' : zoneOf(name, zones);
  return { clock, zone };
}
function zoneOf(name, zones) {
  if (!name) return HERE;
  if (Object.hasOwn(WINDOWS, name)) return WINDOWS[name];
  if (formatOf(name)) return name;
  // Mozilla and others put a path in front: /mozilla.org/20050126_1/Europe/Berlin
  const tail = name.split('/').slice(-2).join('/');
  if (tail !== name && formatOf(tail)) return tail;
  return zones.get(name) ?? HERE;
}

function duration(v) {
  const m = /^([+-])?P(?:(\d{1,4})W)?(?:(\d{1,5})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,7})S)?)?$/.exec(String(v).trim());
  if (!m) return null;
  return ((+(m[2] || 0) * 7 + +(m[3] || 0)) * DAY + +(m[4] || 0) * 3600000 + +(m[5] || 0) * 60000 + +(m[6] || 0) * 1000) * (m[1] === '-' ? -1 : 1);
}

function rule(value, zones) {
  const p = Object.fromEntries(value.split(';').map((x) => x.split('=')).filter((x) => x.length === 2).map(([k, v]) => [k.toUpperCase(), v.toUpperCase()]));
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(p.FREQ) || p.BYWEEKNO || p.BYYEARDAY) return null;
  const numbers = (v, max) => (v ? v.split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0 && Math.abs(n) <= max) : null);
  const until = p.UNTIL ? when(p.UNTIL, new Map(), zones) : null;
  return {
    freq: p.FREQ, every: Math.min(Math.max(Math.trunc(Number(p.INTERVAL)) || 1, 1), 1000), count: Math.trunc(Number(p.COUNT)) || null,
    until: until ? (until.day ? until.clock + DAY - 1 : until.clock) : null, untilUtc: until?.zone === 'UTC',
    days: p.BYDAY ? p.BYDAY.split(',').map((d) => /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d)).filter(Boolean).map((m) => [Number(m[1]) || 0, DAYS.indexOf(m[2])]) : null,
    monthDays: numbers(p.BYMONTHDAY, 31), months: numbers(p.BYMONTH, 12), pos: numbers(p.BYSETPOS, 366), weekStart: Math.max(DAYS.indexOf(p.WKST || 'MO'), 0),
  };
}

/** what is needed to show a calendar, as plain data that can be stored */
export function parseCalendar(text, { since = 0 } = {}) {
  const lines = unfold(text);
  if (!lines.some((l) => /^BEGIN:VCALENDAR\s*$/i.test(l))) return null;
  const zones = new Map();
  let name = '';
  let zone = null;
  const raw = [];
  let cur = null;
  const path = [];
  for (const line of lines) {
    const p = property(line);
    if (!p) continue;
    if (p.name === 'BEGIN') {
      path.push(p.value.trim().toUpperCase());
      if (path.at(-1) === 'VEVENT') cur = [];
      continue;
    }
    if (p.name === 'END') {
      const what = path.pop();
      if (what === 'VEVENT' && cur) { raw.push(cur); cur = null; if (raw.length > MAX_EVENTS) break; }
      if (what === 'VTIMEZONE') zone = null;
      continue;
    }
    const at = path.at(-1);
    if (at === 'VEVENT') cur?.push(p);
    else if (at === 'VCALENDAR' && p.name === 'X-WR-CALNAME') name = unescape(p.value).trim().slice(0, 100);
    else if (at === 'VTIMEZONE' && p.name === 'TZID') zone = p.value.trim();
    else if (at === 'STANDARD' && p.name === 'TZOFFSETTO' && zone) {
      const m = /^([+-])(\d{2})(\d{2})/.exec(p.value.trim());
      if (m) zones.set(zone, (+m[2] * 60 + +m[3]) * 60000 * (m[1] === '-' ? -1 : 1));
    }
  }
  const events = raw.map((list) => {
    const get = (n) => list.find((p) => p.name === n);
    const word = (n, max) => unescape(get(n)?.value || '').trim().slice(0, max) || null;
    const start = get('DTSTART') && when(get('DTSTART').value, get('DTSTART').params, zones);
    if (!start) return null;
    const end = get('DTEND') && when(get('DTEND').value, get('DTEND').params, zones);
    const long = end ? (start.day ? end.clock - start.clock : toInstant(end.clock, end.zone ?? HERE) - toInstant(start.clock, start.zone)) : duration(get('DURATION')?.value) ?? (start.day ? DAY : 0);
    const moments = (n) => list.filter((p) => p.name === n).flatMap((p) => p.value.split(',').map((v) => when(v, p.params, zones)).filter(Boolean)).map((w) => (w.day ? w.clock : toInstant(w.clock, w.zone)));
    const repeat = get('RRULE') ? rule(get('RRULE').value, zones) : null;
    return {
      uid: (get('UID')?.value || '').trim().slice(0, 300), start: start.clock, day: Boolean(start.day), zone: start.zone ?? null, long: Math.max(long, start.day ? DAY : 0),
      title: word('SUMMARY', 200) || 'Ohne Titel', place: word('LOCATION', 200), notes: word('DESCRIPTION', 500), repeat, more: moments('RDATE'), without: moments('EXDATE'),
      // the original date that this entry replaces
      instead: moments('RECURRENCE-ID')[0] ?? null, off: get('STATUS')?.value.trim().toUpperCase() === 'CANCELLED',
    };
  }).filter((e) => e && (e.repeat || e.more.length || e.instead !== null || e.start + e.long >= since));
  return { name, events };
}

const daysIn = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
function inMonth(r, y, m, fallback) {
  const last = daysIn(y, m);
  const weekday = (d) => new Date(Date.UTC(y, m, d)).getUTCDay();
  let days = null;
  if (r.monthDays) days = r.monthDays.map((d) => (d < 0 ? last + d + 1 : d)).filter((d) => d >= 1 && d <= last);
  if (r.days) {
    const hit = [];
    for (let d = 1; d <= last; d++) {
      const w = weekday(d);
      if (r.days.some(([n, day]) => day === w && (!n || (n > 0 ? Math.ceil(d / 7) === n : Math.ceil((last - d + 1) / 7) === -n)))) hit.push(d);
    }
    days = days ? days.filter((d) => hit.includes(d)) : hit;
  }
  days ||= fallback <= last ? [fallback] : [];
  return [...new Set(days)].map((d) => Date.UTC(y, m, d));
}

/** the days of one step (day, week, month or year) of a rule */
function step(r, first, n) {
  const d = new Date(first);
  const [y, m, day] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
  let out;
  if (r.freq === 'DAILY') {
    const at = new Date(first + n * r.every * DAY);
    const last = daysIn(at.getUTCFullYear(), at.getUTCMonth());
    const ok = (!r.months || r.months.includes(at.getUTCMonth() + 1)) && (!r.days || r.days.some(([, w]) => w === at.getUTCDay()))
      && (!r.monthDays || r.monthDays.some((x) => (x < 0 ? last + x + 1 : x) === at.getUTCDate()));
    return ok ? [at.getTime()] : [];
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
    if (r.days && !r.months && !r.monthDays) {
      const all = [];
      for (let x = Date.UTC(year, 0, 1); new Date(x).getUTCFullYear() === year; x += DAY) all.push(x);
      out = r.days.flatMap(([nth, w]) => {
        const hits = all.filter((x) => new Date(x).getUTCDay() === w);
        return nth ? [hits.at(nth > 0 ? nth - 1 : nth)].filter((x) => x !== undefined) : hits;
      });
    } else {
      const months = r.months || (r.monthDays ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [m + 1]);
      out = months.flatMap((x) => inMonth(r, year, x - 1, day));
    }
  }
  out = [...new Set(out)].sort((a, b) => a - b);
  return r.pos ? [...new Set(r.pos.map((p) => out.at(p > 0 ? p - 1 : p)))].filter((x) => x !== undefined).sort((a, b) => a - b) : out;
}

const LONGEST = { DAILY: DAY, WEEKLY: 7 * DAY, MONTHLY: 31 * DAY, YEARLY: 366 * DAY };
const SHORTEST = { DAILY: DAY, WEEKLY: 7 * DAY, MONTHLY: 28 * DAY, YEARLY: 365 * DAY };

/** the beginnings (wall clock of the event) between two moments */
function starts(e, from, to, budget) {
  if (!e.repeat) return e.start <= to && e.start >= from ? [e.start] : [];
  const r = e.repeat;
  const first = dayOf(e.start);
  const time = e.start - first;
  const out = [];
  let n = 0;
  let found = 0;
  // without a number of repetitions the past can be skipped
  if (!r.count && from > e.start) n = Math.max(0, Math.floor((from - e.start) / (LONGEST[r.freq] * r.every)) - 1);
  const add = (clock) => {
    found++;
    if (r.count && found > r.count) return false;
    if (r.until !== null && (r.untilUtc && !e.day ? toInstant(clock, e.zone) : clock) > r.until) return false;
    if (clock > to) return false;
    if (clock >= from) out.push(clock);
    return true;
  };
  // the first date counts, whether the rule covers it or not
  if (!n && !step(r, first, 0).includes(first) && !add(e.start)) return out;
  for (; budget.steps > 0 && out.length < 1000 && first + (n * r.every - 1) * SHORTEST[r.freq] <= to; budget.steps--, n++) {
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
  const budget = { steps: MAX_STEPS };
  for (const e of calendar.events) {
    if (e.off) continue;
    // two days more on both sides, because the zones differ
    const [a, b] = [lo - e.long - 2 * DAY, hi + 2 * DAY];
    const list = [...starts(e, a, b, budget), ...e.more.map((m) => (e.day ? m : wall(m, e.zone))).filter((m) => m >= a && m <= b)];
    const skip = new Set([...e.without, ...(e.instead === null ? replaced.get(e.uid) || [] : [])]);
    for (const clock of new Set(list)) {
      const moment = e.day ? clock : toInstant(clock, e.zone);
      // some programs name only the day of an exception, also for events with a time
      if (skip.has(moment) || (!e.day && e.without.includes(dayOf(clock)))) continue;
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
  return out.sort((x, y) => x.date.localeCompare(y.date) || (x.time || '').localeCompare(y.time || '')).slice(0, 5000);
}
