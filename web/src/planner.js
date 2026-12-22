// Shared helpers for the Planer: local ISO dates, labels and the German quick-add parser.

export const pad = (n) => String(n).padStart(2, '0');
export const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayIso = () => isoOf(new Date());
export const parseIso = (iso) => new Date(`${iso}T00:00:00`);
// a day that exists; February 31st would become March 3rd
export const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && isoOf(parseIso(v)) === v;
export const addDays = (iso, n) => { const d = parseIso(iso); d.setDate(d.getDate() + n); return isoOf(d); };
export const diffDays = (a, b) => Math.round((parseIso(b) - parseIso(a)) / 86400000);
export const weekdayOf = (iso) => parseIso(iso).getDay();
// Monday of the week
export const weekStart = (iso) => addDays(iso, -((weekdayOf(iso) + 6) % 7));
export const monthStart = (iso) => `${iso.slice(0, 7)}-01`;
export function addMonthsIso(iso, n) {
  const d = parseIso(monthStart(iso));
  d.setMonth(d.getMonth() + n);
  return isoOf(d);
}
export function isoWeek(iso) {
  const d = parseIso(iso);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const jan4 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d - jan4) / 86400000 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
}

export const WD_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
export const WD_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
export const fmtDay = (iso, opts = { weekday: 'short', day: 'numeric', month: 'numeric' }) => parseIso(iso).toLocaleDateString('de-DE', opts);

// "Heute", "Morgen", "Gestern", else "Fr, 6.11."
export function relDay(iso, today = todayIso()) {
  const d = diffDays(today, iso);
  if (d === 0) return 'Heute';
  if (d === 1) return 'Morgen';
  if (d === -1) return 'Gestern';
  if (d === 2) return 'Übermorgen';
  return fmtDay(iso, Math.abs(d) > 300 ? { weekday: 'short', day: 'numeric', month: 'numeric', year: '2-digit' } : undefined);
}

export function repeatLabel(r) {
  if (!r) return '';
  const n = r.every || 1;
  let s;
  if (r.unit === 'day') s = n === 1 ? 'täglich' : `alle ${n} Tage`;
  else if (r.unit === 'week') {
    const days = r.days?.length ? [...r.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => WD_SHORT[d]).join(', ') : '';
    const workdays = r.days?.length === 5 && [1, 2, 3, 4, 5].every((d) => r.days.includes(d));
    if (workdays && n === 1) s = 'werktags';
    else s = `${n === 1 ? (days ? 'jeden' : 'wöchentlich') : `alle ${n} Wochen`}${days ? ` ${days}` : ''}`;
  } else if (r.unit === 'month') s = n === 1 ? 'monatlich' : n === 3 ? 'vierteljährlich' : n === 6 ? 'halbjährlich' : `alle ${n} Monate`;
  else if (r.unit === 'year') s = n === 1 ? 'jährlich' : `alle ${n} Jahre`;
  if (r.from === 'done') s += ' ab Erledigung';
  if (r.until) s += ` bis ${fmtDay(r.until, { day: 'numeric', month: 'numeric', year: '2-digit' })}`;
  return s;
}

export const REMIND_OPTIONS = [
  ['', 'Keine'], [0, 'Zum Zeitpunkt'], [5, '5 Min vorher'], [15, '15 Min vorher'], [30, '30 Min vorher'], [60, '1 Std vorher'],
  [120, '2 Std vorher'], [180, '3 Std vorher'], [720, '12 Std vorher'], [1440, '1 Tag vorher'], [2880, '2 Tage vorher'], [10080, '1 Woche vorher'],
  [20160, '2 Wochen vorher'], [40320, '4 Wochen vorher'],
];
export const remindLabel = (m) => {
  if (m === null || m === undefined || m === '') return '';
  const hit = REMIND_OPTIONS.find(([v]) => v === m);
  if (hit) return hit[1];
  return m < 60 ? `${m} Min vorher` : m < 1440 ? `${Math.round(m / 60)} Std vorher` : `${Math.round(m / 1440)} Tage vorher`;
};

export const PRIORITIES = [[0, 'Keine', null], [1, 'Niedrig', 'var(--accent)'], [2, 'Mittel', 'var(--warn)'], [3, 'Hoch', 'var(--err)']];

// ---------- quick add ----------

const WD = { so: 0, sonntag: 0, mo: 1, montag: 1, di: 2, dienstag: 2, mi: 3, mittwoch: 3, do: 4, donnerstag: 4, fr: 5, freitag: 5, sa: 6, samstag: 6 };
const WD_RE = 'mo(?:ntags?)?|di(?:enstags?)?|mi(?:ttwochs?)?|do(?:nnerstags?)?|fr(?:eitags?)?|sa(?:mstags?)?|so(?:nntags?)?';
const wdOf = (w) => WD[w.toLowerCase().slice(0, 2)];
const UNIT = (u) => (/^t/.test(u) ? 'day' : /^w/.test(u) ? 'week' : /^m/.test(u) ? 'month' : 'year');
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

// next date with that weekday, today included
const nextWeekday = (wd, from) => addDays(from, (wd - weekdayOf(from) + 7) % 7);

/**
 * Turns "Müll rausbringen jeden Do 18 Uhr #haushalt !!" into its parts.
 * Recognised: heute/morgen/übermorgen, weekdays, 12.11.(2026), "in 3 Tagen/Wochen", "nächste Woche",
 * times (18 Uhr, 18:30, um 9, 9-10 Uhr), repetition (täglich, jeden Mo und Do, alle 2 Wochen, werktags, monatlich …),
 * !/!!/!!! priority, #list, @place, "erinnern 1h/30min/1 Tag".
 */
export function parseQuick(input, { lists = [], today = todayIso() } = {}) {
  let s = ` ${input} `;
  const out = { title: '', date: null, time: null, endTime: null, repeat: null, priority: 0, listId: null, remind: null, location: null, chips: [] };
  const take = (re, fn) => {
    for (const m of s.matchAll(new RegExp(re, `${re.flags}g`))) {
      if (fn(m) === false) continue; // not meant that way, the words stay in the title
      s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
      return true;
    }
    return false;
  };

  take(/\s(?:erinner(?:e|n|ung)?|remind)\s+(?:mich\s+)?(\d+)\s*(min(?:uten?)?|m|h|std|stunden?|t|tage?n?)\b(?:\s+vorher)?/i, (m) => {
    const n = Number(m[1]);
    const u = m[2].toLowerCase();
    out.remind = /^m/.test(u) ? n : /^(h|s)/.test(u) ? n * 60 : n * 1440;
  });
  // @place runs until a #list, a priority or the end
  take(/\s@([^#!]+?)(?=\s#|\s!|\s*$)/, (m) => { out.location = m[1].trim(); });
  take(/\s#(\S+)/, (m) => {
    const key = norm(m[1]);
    const hit = key && (lists.find((l) => norm(l.name) === key) || lists.find((l) => norm(l.name).startsWith(key)));
    if (!hit) return false;
    out.listId = hit.id;
  });
  take(/\s(!{1,3})(?=\s)/, (m) => { out.priority = m[1].length; });

  // repetition
  take(/\s(täglich|jeden\s+tag)(?=\s)/i, () => { out.repeat = { every: 1, unit: 'day' }; });
  take(/\swerktags(?=\s)/i, () => { out.repeat = { every: 1, unit: 'week', days: [1, 2, 3, 4, 5] }; });
  take(/\s(wöchentlich|jede\s+woche)(?=\s)/i, () => { out.repeat = { every: 1, unit: 'week' }; });
  take(/\s(monatlich|jeden\s+monat)(?=\s)/i, () => { out.repeat = { every: 1, unit: 'month' }; });
  take(/\s(vierteljährlich|quartalsweise)(?=\s)/i, () => { out.repeat = { every: 3, unit: 'month' }; });
  take(/\s(jährlich|jedes\s+jahr)(?=\s)/i, () => { out.repeat = { every: 1, unit: 'year' }; });
  const DAYLIST = `((?:${WD_RE})(?:\\s*(?:,|und|&|\\+)\\s*(?:${WD_RE}))*)`;
  const daysOf = (list) => [...new Set(list.split(/\s*(?:,|und|&|\+)\s*/).map((w) => wdOf(w)).filter((d) => d !== undefined))];
  take(new RegExp(`\\salle\\s+(\\d+)\\s+(tage?n?|wochen?|monate?n?|jahre?n?)(?:\\s+(?:am\\s+|an\\s+)?${DAYLIST})?(?=[\\s.])`, 'i'), (m) => {
    const every = Number(m[1]);
    if (every < 1 || every > 365) return false;
    out.repeat = { every, unit: UNIT(m[2].toLowerCase()) };
    if (m[3] && out.repeat.unit === 'week') out.repeat.days = daysOf(m[3]);
  });
  take(new RegExp(`\\s(?:jeden|jede|immer)\\s+${DAYLIST}(?=[\\s.])`, 'i'), (m) => {
    out.repeat = { every: out.repeat?.unit === 'week' ? out.repeat.every : 1, unit: 'week', days: daysOf(m[1]) };
  });
  // "montags" alone also means every Monday
  if (!out.repeat) take(new RegExp(`\\s(montags|dienstags|mittwochs|donnerstags|freitags|samstags|sonntags)(?=\\s)`, 'i'), (m) => { out.repeat = { every: 1, unit: 'week', days: [wdOf(m[1])] }; });

  // time: 9-10 Uhr, 9:30-10:15, von 9 bis 10, 18 Uhr, 18:30, um 18, 18h; "Kapitel 3-5" is none
  const hm = (h, m) => `${pad(Math.min(23, Number(h)))}:${pad(Number(m || 0))}`;
  take(/\s(von\s+|um\s+)?([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:-|–|bis)\s*([01]?\d|2[0-3])(?::([0-5]\d))?\s*(uhr|h)?(?=\s)/i, (m) => {
    if (!m[1] && !m[3] && !m[5] && !m[6]) return false;
    out.time = hm(m[2], m[3]); out.endTime = hm(m[4], m[5]);
  }) || take(/\s(?:um\s+)?([01]?\d|2[0-3]):([0-5]\d)\s*(?:uhr|h)?(?=\s)/i, (m) => { out.time = hm(m[1], m[2]); })
    || take(/\s(?:um\s+)?([01]?\d|2[0-3])\s*(?:uhr|h)(?=\s)/i, (m) => { out.time = hm(m[1]); })
    || take(/\sum\s+([01]?\d|2[0-3])(?=\s)/i, (m) => { out.time = hm(m[1]); });

  // date
  take(/\s(heute)(?=\s)/i, () => { out.date = today; })
    || take(/\s(übermorgen)(?=\s)/i, () => { out.date = addDays(today, 2); })
    || take(/\s(morgen)(?=\s)/i, () => { out.date = addDays(today, 1); })
    || take(/\s(?:am\s+)?(\d{1,2})\.(\d{1,2})\.(\d{2,4})?(?=\s)/, (m) => {
      const inYear = (y) => `${y < 100 ? y + 2000 : y}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
      const year = Number(today.slice(0, 4));
      // without a year the next one that has this day: "12.1." in November means January, "29.2." the next leap year
      const day = m[3] ? inYear(Number(m[3])) : [0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => inYear(year + n)).find((d) => d >= today && isDay(d));
      if (!isDay(day)) return false;
      out.date = day;
    })
    || take(/\sin\s+(\d+|einem|einer|zwei|drei)\s+(tage?n?|wochen?|monate?n?)(?=\s)/i, (m) => {
      const n = { einem: 1, einer: 1, zwei: 2, drei: 3 }[m[1].toLowerCase()] || Number(m[1]);
      const u = UNIT(m[2].toLowerCase());
      let day = addDays(today, u === 'week' ? 7 * n : n);
      if (u === 'month') { // on January 31st "in 1 Monat" is the last day of February
        const last = addDays(addMonthsIso(today, n + 1), -1);
        day = `${last.slice(0, 8)}${today.slice(8)}`;
        if (day > last) day = last;
      }
      if (!isDay(day)) return false;
      out.date = day;
    })
    || take(/\s(nächste|kommende)\s+woche(?=\s)/i, () => { out.date = addDays(weekStart(today), 7); })
    || take(/\s(?:am\s+)?wochenende(?=\s)/i, () => { out.date = nextWeekday(6, today); })
    || take(new RegExp(`\\s(am\\s+|nächsten\\s+|kommenden\\s+)?(${WD_RE})(\\.)?(?=\\s)`, 'i'), (m) => {
      // a bare "so" is mostly the word, not Sunday: only "am So", "So." or "Sonntag" count. "To Do" is no Thursday either
      if (!m[1] && !m[3] && (/^so$/i.test(m[2]) || (/^do$/i.test(m[2]) && /\sto$/i.test(s.slice(0, m.index))))) return false;
      const wd = wdOf(m[2]);
      out.date = m[1] && /nächsten|kommenden/i.test(m[1]) && wd === weekdayOf(today) ? addDays(today, 7) : nextWeekday(wd, today);
    });

  // a weekly series without a date starts on its next chosen day; any other series starts today
  if (out.repeat && !out.date) {
    out.date = out.repeat.days?.length
      ? out.repeat.days.map((d) => nextWeekday(d, today)).sort()[0]
      : today;
  }
  if (out.time && !out.date) out.date = today;

  out.title = s.replace(/\s+/g, ' ').trim();
  // events: a place or a time range; everything else is a task (the form can switch it)
  out.kind = out.location || out.endTime ? 'event' : 'task';

  if (out.date) out.chips.push(['date', `${relDay(out.date, today)}${out.time ? ` ${out.time}${out.endTime ? `–${out.endTime}` : ''}` : ''}`]);
  if (out.repeat) out.chips.push(['repeat', repeatLabel(out.repeat)]);
  if (out.listId) out.chips.push(['list', lists.find((l) => l.id === out.listId)?.name]);
  if (out.priority) out.chips.push(['prio', PRIORITIES[out.priority][1]]);
  if (out.remind !== null) out.chips.push(['remind', remindLabel(out.remind)]);
  if (out.location) out.chips.push(['place', out.location]);
  return out;
}

// Dark text on light bin colours (yellow Wertstoff), white on dark ones
export function textOn(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return 'inherit';
  const n = parseInt(m[1], 16);
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.6 ? '#1f2937' : '#ffffff';
}
