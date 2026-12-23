import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ChevronLeft, ChevronRight, ChevronDown, CalendarDays, Briefcase, FileDown, Trash2, Search, Frown, Annoyed, Meh, Smile, Laugh,
  Flame, Clock, X, Plus, EyeOff, BookOpen, History, Coffee, Sandwich, UtensilsCrossed, Cookie, CupSoda, Utensils, Wallet, ArrowUpRight,
} from 'lucide-react';
import { api, downloadBlob } from '../api.js';
import { canEdit } from '../access.js';
import { useAutosave } from '../autosave.js';
import { useFocusInside, useLayer } from '../leave.js';
import Editor from '../components/Editor.jsx';
import { Conflict, LoadError, Modal, toast, useLoad } from '../components/ui.jsx';
import { money, parseAmount, relative } from '../format.js';
import { moduleOn } from '../modules.js';
import { addDays, isDay, isoOf, monthStart, pad, parseIso, todayIso, weekStart } from '../planner.js';

// ---------- dates (local, as YYYY-MM-DD) ----------

const parse = parseIso;
const longDay = (iso) => parse(iso).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shortDay = (iso) => parse(iso).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
const weekday = (iso) => parse(iso).toLocaleDateString('de-DE', { weekday: 'long' });
const monthLabel = (iso) => parse(iso).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
const monthEnd = (iso) => { const d = parse(monthStart(iso)); d.setMonth(d.getMonth() + 1, 0); return isoOf(d); };
const yearAgo = (iso) => `${Number(iso.slice(0, 4)) - 1}${iso.slice(4)}`;
const hoursText = (min) => (min == null ? '–' : `${Math.floor(min / 60)}:${pad(min % 60)} h`);
const countWords = (html) => { const t = String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').trim(); return t ? t.split(/\s+/).length : 0; };
const isEmptyHtml = (html) => !String(html || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, '').trim() && !/<img\b/i.test(html || '');

const MOODS = [
  [1, 'Schlecht', Frown], [2, 'Mäßig', Annoyed], [3, 'Okay', Meh], [4, 'Gut', Smile], [5, 'Super', Laugh],
];
const MOOD = Object.fromEntries(MOODS.map(([v, label, Icon]) => [v, { label, Icon }]));

const minutesOf = (e) => {
  const re = /^\d{2}:\d{2}$/;
  if (!re.test(e.work_start || '') || !re.test(e.work_end || '')) return null;
  const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  let span = m(e.work_end) - m(e.work_start);
  if (span < 0) span += 1440;
  return Math.max(0, span - (Number(e.work_break) || 0));
};

// HTML from the editor as plain text with line breaks, for the text and CSV export
function htmlToText(html) {
  const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html');
  doc.querySelectorAll('li').forEach((li) => {
    const checked = li.getAttribute('data-checked');
    li.prepend(checked === 'true' ? '[x] ' : checked === 'false' ? '[ ] ' : '• ');
  });
  doc.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  doc.querySelectorAll('p, li, h1, h2, h3, blockquote, pre, tr').forEach((el) => el.append('\n'));
  doc.querySelectorAll('img').forEach((img) => img.replaceWith(`[Bild${img.alt ? `: ${img.alt}` : ''}]`));
  return doc.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

function streakOf(entries) {
  const set = new Set(entries.map((e) => e.date));
  let day = todayIso();
  if (!set.has(day)) day = addDays(day, -1);
  let n = 0;
  while (set.has(day)) { n += 1; day = addDays(day, -1); }
  return n;
}

// closes a popover or drawer on Escape, on Back and on a click outside of it
function useDismiss(open, onClose, ref) {
  useLayer(onClose, '', open);
  useEffect(() => {
    if (!open) return undefined;
    const down = (e) => { if (ref.current && !ref.current.contains(e.target) && !e.target.closest?.('[data-jr-toggle]')) onClose(); };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [open, onClose, ref]);
}

// ---------- week strip and month calendar ----------

function WeekStrip({ selected, byDate, onPick }) {
  const start = weekStart(selected);
  const today = todayIso();
  return (
    <div className="jr-week">
      <button className="jr-week-nav" onClick={() => onPick(addDays(selected, -7))} aria-label="Vorige Woche"><ChevronLeft size={17} /></button>
      <div className="jr-week-days">
        {Array.from({ length: 7 }, (_, i) => addDays(start, i)).map((iso) => {
          const e = byDate.get(iso);
          const cls = ['jr-wd', iso === selected && 'on', iso === today && 'today', iso > today && 'future', e && 'has', e?.work && 'work'].filter(Boolean).join(' ');
          return (
            <button key={iso} className={cls} onClick={() => onPick(iso)} title={e?.title || longDay(iso)}>
              <small>{parse(iso).toLocaleDateString('de-DE', { weekday: 'short' }).replace('.', '')}</small>
              <b>{parse(iso).getDate()}</b>
              <span className="jr-wd-marks">{(e?.words || e?.title || e?.mood) ? <i className="m-entry" /> : null}{e?.meals > 0 && <i className="m-food" />}{e?.work && <i className="m-work" />}</span>
            </button>
          );
        })}
      </div>
      <button className="jr-week-nav" onClick={() => onPick(addDays(selected, 7))} aria-label="Nächste Woche"><ChevronRight size={17} /></button>
    </div>
  );
}

function MonthCalendar({ selected, byDate, onPick }) {
  const [view, setView] = useState(() => { const d = parse(selected); return [d.getFullYear(), d.getMonth()]; });
  const [y, m] = view;
  const today = todayIso();
  const lead = (new Date(y, m, 1).getDay() + 6) % 7;
  const days = new Date(y, m + 1, 0).getDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => isoOf(new Date(y, m, i + 1)))];
  while (cells.length % 7) cells.push(null);
  const shift = (n) => { const d = new Date(y, m + n, 1); setView([d.getFullYear(), d.getMonth()]); };
  const count = cells.filter((iso) => iso && byDate.has(iso)).length;

  return (
    <div className="jr-cal">
      <div className="jr-cal-head">
        <button className="btn icon ghost sm" onClick={() => shift(-1)} aria-label="Voriger Monat"><ChevronLeft size={16} /></button>
        <div><strong>{new Date(y, m, 1).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</strong><small>{count} {count === 1 ? 'Eintrag' : 'Einträge'}</small></div>
        <button className="btn icon ghost sm" onClick={() => shift(1)} aria-label="Nächster Monat"><ChevronRight size={16} /></button>
      </div>
      <div className="jr-cal-grid">
        {['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((d) => <span key={d} className="jr-cal-wd">{d}</span>)}
        {cells.map((iso, i) => {
          if (!iso) return <span key={`x${i}`} />;
          const e = byDate.get(iso);
          const cls = ['jr-cd', e && 'has', e?.work && 'work', iso === today && 'today', iso === selected && 'on', iso > today && 'future'].filter(Boolean).join(' ');
          return <button key={iso} className={cls} onClick={() => onPick(iso)} title={e?.title || shortDay(iso)}>{parse(iso).getDate()}</button>;
        })}
      </div>
      <div className="jr-cal-foot">
        <span><i className="m-entry" /> Eintrag</span><span><i className="m-work" /> mit Arbeit</span>
        <button className="btn sm ghost" onClick={() => onPick(todayIso())}>Heute</button>
      </div>
    </div>
  );
}

// ---------- drawer with all entries ----------

function EntriesDrawer({ entries, date, onClose }) {
  const ref = useRef();
  useDismiss(true, onClose, ref);
  useFocusInside(ref);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState(null);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setHits(null); return undefined; }
    let alive = true;
    const t = setTimeout(() => api.get(`/api/journal?q=${encodeURIComponent(term)}`).then((r) => alive && setHits(r)).catch(() => {}), 200);
    return () => { alive = false; clearTimeout(t); };
  }, [q]);

  const month = date.slice(0, 7);
  const inMonth = entries.filter((e) => e.date.startsWith(month));
  const monthMinutes = inMonth.reduce((a, e) => a + (e.work ? e.work_minutes || 0 : 0), 0);
  const monthFood = inMonth.reduce((a, e) => a + (e.food_cost || 0), 0);
  const streak = streakOf(entries);
  const list = hits ?? entries;
  const groups = [];
  for (const e of list) {
    const key = e.date.slice(0, 7);
    if (groups[groups.length - 1]?.key !== key) groups.push({ key, items: [] });
    groups[groups.length - 1].items.push(e);
  }

  return (
    <>
      <div className="jr-scrim" />
      <aside className="jr-drawer" ref={ref} role="dialog" aria-modal="true" aria-label="Alle Einträge" tabIndex={-1}>
        <div className="jr-drawer-head">
          <strong>Alle Einträge</strong>
          <button className="btn icon ghost sm" onClick={onClose} aria-label="Schließen"><X size={17} /></button>
        </div>
        <label className="jr-search">
          <Search size={15} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Im Tagebuch suchen…" />
          {q && <button className="btn icon ghost sm" onClick={() => setQ('')} aria-label="Suche leeren"><X size={14} /></button>}
        </label>
        {!hits && (
          <div className="jr-facts">
            <div><b>{inMonth.length}</b><span title={`Einträge im ${parse(date).toLocaleDateString('de-DE', { month: 'long' })}`}>Einträge</span></div>
            <div><b>{monthMinutes ? hoursText(monthMinutes).replace(' h', '') : inMonth.filter((e) => e.work).length}</b><span>{monthMinutes ? 'Arbeits\u00ADstunden' : 'Arbeits\u00ADtage'}</span></div>
            <div><b>{money(monthFood).replace(/\s?€/, '')}<small> €</small></b><span title="Ausgaben fürs Essen in diesem Monat">fürs Essen</span></div>
            <div><b><Flame size={15} /> {streak}</b><span>{streak === 1 ? 'Tag in Folge' : 'Tage in Folge'}</span></div>
          </div>
        )}
        <div className="jr-drawer-list">
          {list.length === 0 && <div className="jr-drawer-empty">{hits ? 'Nichts gefunden.' : 'Noch keine Einträge – schreib einfach los.'}</div>}
          {groups.map((g) => (
            <section key={g.key}>
              <h4>{monthLabel(`${g.key}-01`)}</h4>
              {g.items.map((e) => {
                const M = MOOD[e.mood];
                return (
                  <Link key={e.date} to={`/journal/${e.date}`} onClick={onClose} className={`jr-entry-row ${e.date === date ? 'on' : ''}`}>
                    <span className="jr-entry-date"><b>{parse(e.date).getDate()}</b><small>{parse(e.date).toLocaleDateString('de-DE', { weekday: 'short' }).replace('.', '')}</small></span>
                    <span className="jr-entry-main">
                      <strong>{e.title || weekday(e.date)}</strong>
                      <small>{e.preview || (e.meals ? `${e.meals} ${e.meals === 1 ? 'Mahlzeit' : 'Mahlzeiten'}${e.food_cost ? ` · ${money(e.food_cost)}` : ''}` : e.work ? 'Nur Arbeit eingetragen' : 'Ohne Text')}</small>
                    </span>
                    <span className="jr-entry-tags">
                      {M && <M.Icon size={15} className={`mood-${e.mood}`} />}
                      {e.meals > 0 && <Utensils size={14} className="food-ic" />}
                      {e.work && <Briefcase size={14} className="work-ic" />}
                    </span>
                  </Link>
                );
              })}
            </section>
          ))}
        </div>
      </aside>
    </>
  );
}

// ---------- export of the work sections ----------

function WorkExport({ date, onClose }) {
  const presets = useMemo(() => {
    const prev = addDays(monthStart(date), -1);
    return [
      ['day', 'Dieser Tag', date, date],
      ['week', 'Diese Woche', weekStart(date), addDays(weekStart(date), 6)],
      ['month', 'Dieser Monat', monthStart(date), monthEnd(date)],
      ['last', 'Voriger Monat', monthStart(prev), prev],
      ['custom', 'Zeitraum…'],
    ];
  }, [date]);
  const [preset, setPreset] = useState('day');
  const [from, setFrom] = useState(date);
  const [to, setTo] = useState(date);
  const [format, setFormat] = useState('pdf');
  const [title, setTitle] = useState('Arbeitsbericht');
  const valid = isDay(from) && isDay(to) && from <= to;
  const { data, stale, error, reload } = useLoad(`${from} ${to}`, (signal) => (valid ? api.get(`/api/journal/work?from=${from}&to=${to}`, signal) : null));
  const days = stale ? null : data;
  const [busy, setBusy] = useState(false);

  const pick = (key) => {
    setPreset(key);
    const p = presets.find((x) => x[0] === key);
    if (p[2]) { setFrom(p[2]); setTo(p[3]); }
  };

  const total = days?.reduce((a, d) => a + (d.minutes || 0), 0) || 0;
  const name = `${(title || 'Arbeitsbericht').trim()} ${from === to ? from : `${from} bis ${to}`}`.replace(/[^\wäöüÄÖÜß\- ]/g, '').trim();

  const run = async () => {
    if (!days?.length) return;
    setBusy(true);
    try {
      if (format === 'pdf') {
        await (await import('../pdf.js')).exportWorkPdf(days, { from, to, title: title.trim() || 'Arbeitsbericht' });
      } else if (format === 'csv') {
        const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
        const rows = [['Datum', 'Wochentag', 'Beginn', 'Ende', 'Pause (Min.)', 'Stunden', 'Tätigkeiten'].map(q).join(';')];
        for (const d of days) {
          rows.push([parse(d.date).toLocaleDateString('de-DE'), weekday(d.date), d.start || '', d.end || '', d.break ?? '',
            d.minutes == null ? '' : (d.minutes / 60).toFixed(2).replace('.', ','), htmlToText(d.content)].map(q).join(';'));
        }
        if (total) rows.push(['Summe', '', '', '', '', (total / 60).toFixed(2).replace('.', ','), ''].map(q).join(';'));
        downloadBlob(new Blob([`﻿${rows.join('\r\n')}`], { type: 'text/csv;charset=utf-8' }), `${name}.csv`);
      } else {
        const head = `${title.trim() || 'Arbeitsbericht'}\n${from === to ? longDay(from) : `${shortDay(from)} – ${shortDay(to)}`} · ${days.length} ${days.length === 1 ? 'Arbeitstag' : 'Arbeitstage'}${total ? ` · ${hoursText(total)}` : ''}\n`;
        const body = days.map((d) => {
          const times = [d.start && d.end ? `${d.start} – ${d.end} Uhr` : null, d.break ? `${d.break} Min. Pause` : null, d.minutes != null ? hoursText(d.minutes) : null].filter(Boolean).join(' · ');
          return `${'='.repeat(48)}\n${longDay(d.date)}${times ? `\n${times}` : ''}\n\n${htmlToText(d.content) || '(kein Text)'}`;
        }).join('\n\n');
        downloadBlob(new Blob([`${head}\n${body}\n`], { type: 'text/plain;charset=utf-8' }), `${name}.txt`);
      }
      onClose();
    } catch (e) {
      toast(`Export fehlgeschlagen: ${e.message}`, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Arbeit exportieren" onClose={onClose} asks={false} footer={(
      <>
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={run} disabled={busy || !days?.length}><FileDown size={15} /> {busy ? 'Exportiere…' : 'Exportieren'}</button>
      </>
    )}>
      <div className="stack" style={{ gap: 14 }}>
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>Exportiert werden nur die Arbeits-Abschnitte. Dein persönlicher Tagesbericht, Titel und Stimmung bleiben draußen.</p>
        <div className="field">
          <span>Zeitraum</span>
          <div className="jr-chips">
            {presets.map(([k, label]) => <button key={k} type="button" className={`jr-chip ${preset === k ? 'on' : ''}`} onClick={() => pick(k)}>{label}</button>)}
          </div>
        </div>
        {preset === 'custom' && (
          <div className="jr-row two">
            <label className="field"><span>Von</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="field"><span>Bis</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
        )}
        <div className="jr-row">
          <label className="field"><span>Titel</span><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Arbeitsbericht" /></label>
          <div className="field">
            <span>Format</span>
            <div className="seg">
              {[['pdf', 'PDF'], ['csv', 'CSV'], ['txt', 'Text']].map(([k, l]) => <button key={k} type="button" className={format === k ? 'on' : ''} onClick={() => setFormat(k)}>{l}</button>)}
            </div>
          </div>
        </div>
        <div className="jr-export-sum">
          {to < from ? <span className="err-text">Das Enddatum liegt vor dem Startdatum.</span>
            : !valid ? <span className="faint">Wähle Anfang und Ende.</span>
              : error ? <span className="err-text">{error.message} <button type="button" className="btn sm" onClick={reload}>Erneut versuchen</button></span>
                : days == null ? <span className="faint">Lade…</span>
                  : days.length === 0 ? <span className="faint">In diesem Zeitraum gibt es keinen Tag mit aktivierter Arbeit.</span>
                    : (
                      <>
                        <strong>{days.length} {days.length === 1 ? 'Arbeitstag' : 'Arbeitstage'}</strong>
                        {total > 0 && <span> · {hoursText(total)} gesamt</span>}
                        <span className="faint"> · {from === to ? shortDay(from) : `${shortDay(from)} – ${shortDay(to)}`}</span>
                      </>
                    )}
        </div>
      </div>
    </Modal>
  );
}

// ---------- food: meals with costs, booked in Finanzen ----------

const MEAL_TYPES = [
  ['breakfast', 'Frühstück', Coffee], ['lunch', 'Mittag', Sandwich], ['dinner', 'Abend', UtensilsCrossed], ['snack', 'Snack', Cookie], ['drink', 'Getränk', CupSoda],
];
const MEAL = Object.fromEntries(MEAL_TYPES.map(([k, label, Icon]) => [k, { label, Icon }]));
const MEAL_LONG = { breakfast: 'Frühstück', lunch: 'Mittagessen', dinner: 'Abendessen', snack: 'Snack', drink: 'Getränk' };
const SOURCES = [['home', 'Zuhause'], ['out', 'Restaurant'], ['takeaway', 'Unterwegs'], ['delivery', 'Lieferdienst'], ['canteen', 'Kantine']];
const SOURCE = Object.fromEntries(SOURCES);
const categoryFor = (source) => (source === 'home' ? 'Lebensmittel' : 'Restaurant & Café');
const costInput = (v) => (v == null ? '' : Number(v).toFixed(2).replace('.', ','));
const pref = {
  get: (k) => { try { return localStorage.getItem(`jr-${k}`); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(`jr-${k}`, v); } catch {} },
};

function guessMeal(date, meals) {
  if (date === todayIso()) {
    const h = new Date().getHours() + new Date().getMinutes() / 60;
    return h < 10.5 ? 'breakfast' : h < 14.5 ? 'lunch' : h < 17.5 ? 'snack' : 'dinner';
  }
  return ['breakfast', 'lunch', 'dinner'].find((k) => !meals.some((m) => m.meal === k)) || 'snack';
}

function MealForm({ date, meal, meals, onDone, onCancel }) {
  const [v, setV] = useState(() => (meal ? {
    meal: meal.meal, title: meal.title, place: meal.place, source: meal.source, cost: costInput(meal.cost),
    book: meal.booked || !meal.cost,
  } : {
    meal: guessMeal(date, meals), title: '', place: '', source: 'home', cost: '', book: pref.get('meal-book', '1') === '1',
  }));
  const [busy, setBusy] = useState(false);
  const set = (patch) => setV((x) => ({ ...x, ...patch }));
  const cost = parseAmount(v.cost) || null;
  const canBook = cost != null && moduleOn('finance');

  const save = async (e) => {
    e?.preventDefault();
    if (!v.title.trim() && !cost) { toast('Was gab es? Oder trag wenigstens einen Betrag ein.', true); return; }
    if (v.cost.trim() && cost == null) { toast('Der Betrag ist ungültig', true); return; }
    setBusy(true);
    const body = { meal: v.meal, title: v.title, place: v.place, source: v.source, cost, book: canBook && v.book };
    try {
      const list = meal ? await api.put(`/api/journal/meals/${meal.id}`, body) : await api.post(`/api/journal/${date}/meals`, body);
      if (canBook && !meal) pref.set('meal-book', v.book ? '1' : '0');
      onDone(list, body.book && !meal?.booked ? `${money(cost)} in Finanzen gebucht` : null);
    } catch (err) {
      toast(err.message, true);
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(meal.booked ? `„${meal.title || MEAL_LONG[meal.meal]}“ löschen? Die Buchung über ${money(meal.cost)} wird auch aus Finanzen entfernt.` : `„${meal.title || MEAL_LONG[meal.meal]}“ löschen?`)) return;
    setBusy(true);
    try { onDone(await api.del(`/api/journal/meals/${meal.id}`), meal.booked ? 'Mahlzeit und Buchung gelöscht' : 'Mahlzeit gelöscht'); } catch (err) { toast(err.message, true); setBusy(false); }
  };

  return (
    <form className="jr-meal-form" onSubmit={save} onKeyDown={(e) => e.key === 'Escape' && onCancel()}>
      <div className="jr-meal-types" role="radiogroup" aria-label="Mahlzeit">
        {MEAL_TYPES.map(([k, label, Icon]) => (
          <button key={k} type="button" role="radio" aria-checked={v.meal === k} className={v.meal === k ? 'on' : ''} onClick={() => set({ meal: k })}>
            <Icon size={15} /> {label}
          </button>
        ))}
      </div>
      <div className="jr-meal-main">
        <input autoFocus value={v.title} onChange={(e) => set({ title: e.target.value })} placeholder="Was gab’s? z. B. Pasta mit Pesto" aria-label="Was gab es" />
        <label className="jr-meal-cost">
          <input value={v.cost} onChange={(e) => set({ cost: e.target.value })} placeholder="0,00" inputMode="decimal" aria-label="Kosten in Euro" />
          <span>€</span>
        </label>
      </div>
      <div className="jr-meal-where">
        <div className="jr-meal-sources">
          {SOURCES.map(([k, label]) => <button key={k} type="button" className={v.source === k ? 'on' : ''} onClick={() => set({ source: k })}>{label}</button>)}
        </div>
        <input value={v.place} onChange={(e) => set({ place: e.target.value })} placeholder={v.source === 'home' ? 'Laden (optional)' : 'Wo? (optional)'} aria-label="Ort" />
      </div>
      {moduleOn('finance') && <div className={`jr-meal-fin ${canBook ? '' : 'off'}`}>
        <Wallet size={15} />
        <button type="button" role="switch" aria-label="In Finanzen buchen" aria-checked={canBook && v.book} disabled={!canBook} className={`jr-switch ${canBook && v.book ? 'on' : ''}`} onClick={() => set({ book: !v.book })}><i /></button>
        <span className="jr-meal-fin-text">
          {cost == null ? 'Mit Betrag wird die Ausgabe in Finanzen gebucht'
            : v.book ? <>In Finanzen als <b>{categoryFor(v.source)}</b> buchen</> : 'Nicht in Finanzen buchen'}
        </span>
      </div>}
      <div className="jr-meal-actions">
        {meal && <button type="button" className="jr-link danger" onClick={remove} disabled={busy}><Trash2 size={13} /> Löschen</button>}
        <span className="spacer" />
        <button type="button" className="btn sm ghost" onClick={onCancel}>Abbrechen</button>
        <button type="submit" className="btn sm primary" disabled={busy}>{busy ? 'Speichert…' : meal ? 'Speichern' : 'Eintragen'}</button>
      </div>
    </form>
  );
}

function MealsSlip({ date, meals, onChange, startOpen, onClosedEmpty }) {
  const [editing, setEditing] = useState(startOpen ? 'new' : null);
  const total = meals.reduce((a, m) => a + (m.cost || 0), 0);
  const booked = meals.filter((m) => m.booked).reduce((a, m) => a + (m.cost || 0), 0);
  const done = (list, msg) => { onChange(list); setEditing(null); if (msg) toast(msg); if (!list.length) onClosedEmpty(); };
  const cancel = () => { setEditing(null); if (!meals.length) onClosedEmpty(); };

  return (
    <section className="jr-slip jr-food" aria-label="Essen">
      <header className="jr-slip-head">
        <span className="jr-slip-tag"><Utensils size={13} /> Essen</span>
        {meals.length > 0 && <span className="jr-slip-meta">{meals.length} {meals.length === 1 ? 'Eintrag' : 'Einträge'}</span>}
        {total > 0 && <span className="jr-slip-total"><Wallet size={13} /> {money(total)}</span>}
        <span className="spacer" />
        {booked > 0 && moduleOn('finance') && <Link className="btn sm ghost" to="/finance/transactions" title="Buchungen in Finanzen ansehen"><span className="jr-hide-sm">In Finanzen</span> <ArrowUpRight size={14} /></Link>}
        {editing !== 'new' && <button className="btn sm ghost" onClick={() => setEditing('new')} aria-label="Mahlzeit eintragen" title="Mahlzeit eintragen"><Plus size={15} /> <span className="jr-hide-sm">Mahlzeit</span></button>}
      </header>
      <div className="jr-meals">
        {meals.map((m) => {
          const T = MEAL[m.meal] || MEAL.snack;
          return editing === m.id ? (
            <MealForm key={m.id} date={date} meal={m} meals={meals} onDone={done} onCancel={cancel} />
          ) : (
            <button key={m.id} className="jr-meal" onClick={() => setEditing(m.id)} title="Bearbeiten">
              <span className="jr-meal-ic"><T.Icon size={16} /></span>
              <span className="jr-meal-text">
                <strong>{m.title || MEAL_LONG[m.meal]}</strong>
                <small>{[MEAL_LONG[m.meal], SOURCE[m.source], m.place].filter(Boolean).join(' · ')}</small>
              </span>
              {m.cost != null && (
                <span className="jr-meal-side">
                  <span className="jr-meal-price">{money(m.cost)}</span>
                  {m.booked
                    ? <span className="jr-meal-booked" title="In Finanzen gebucht"><Wallet size={12} /> gebucht</span>
                    : moduleOn('finance') && <span className="jr-meal-open" title="Nicht in Finanzen gebucht">nicht gebucht</span>}
                </span>
              )}
            </button>
          );
        })}
        {editing === 'new' && <MealForm date={date} meals={meals} onDone={done} onCancel={cancel} />}
      </div>
    </section>
  );
}

// ---------- one day: the page and the work slip ----------

const emptyDay = (date) => ({ date, title: '', mood: null, content: '', work: false, work_content: '', work_start: null, work_end: null, work_break: null, created_at: null, updated_at: null, meals: [] });

function EntryEditor({ date, onSaved, onExport, lastYear }) {
  const [entry, setEntry] = useState(null);
  const [error, setError] = useState(null);
  const [foodOpen, setFoodOpen] = useState(false);
  const [start, setStart] = useState(0); // the editors start over: empty after deleting, or with the text from another device
  const navigate = useNavigate();
  const saving = useAutosave(`/api/journal/${date}`, {
    name: `Der Eintrag vom ${shortDay(date)}`, version: 'updated_at',
    onSaved: (saved) => {
      setEntry((e) => e && { ...e, updated_at: saved.updated_at, created_at: saved.created_at });
      onSaved();
    },
    onOther: (other) => { setEntry(other); setStart((n) => n + 1); onSaved(); },
  });
  const { state, change: save, flush, load: get, remove: del } = saving;

  const load = () => { setError(null); get().then(setEntry, setError); };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (patch, wait) => {
    setEntry((e) => ({ ...e, ...patch }));
    save(patch, wait);
  };

  const remove = async () => {
    const bookedMeals = entry.meals.filter((m) => m.booked).length;
    if (!window.confirm(`Eintrag vom ${shortDay(date)} löschen? Das betrifft auch Arbeit und Essen${bookedMeals ? ` – ${bookedMeals === 1 ? 'die gebuchte Ausgabe wird' : `${bookedMeals} gebuchte Ausgaben werden`} auch aus Finanzen entfernt` : ''}.`)) return;
    try {
      await del();
    } catch (e) { return toast(`Löschen fehlgeschlagen: ${e.message}`, true); }
    setEntry(emptyDay(date));
    setStart((n) => n + 1);
    setFoodOpen(false);
    onSaved();
    toast('Eintrag gelöscht');
  };

  const exportWork = async () => { await flush(); onExport(date); };

  if (!entry) return <div className="jr-paper jr-loading">{error ? <LoadError error={error} onRetry={load} /> : <div className="spinner" />}</div>;

  const today = todayIso();
  const minutes = minutesOf(entry);
  const exists = !!entry.created_at || entry.meals.length > 0;
  const showFood = foodOpen || entry.meals.length > 0;
  const setMeals = (meals) => { setEntry((e) => ({ ...e, meals })); onSaved(); };
  const words = countWords(entry.content);
  const hiddenWork = !entry.work && !isEmptyHtml(entry.work_content);
  const when = date === today ? 'Heute' : date === addDays(today, -1) ? 'Gestern' : date > today ? 'In der Zukunft' : `vor ${Math.round((parse(today) - parse(date)) / 86400000)} Tagen`;
  const status = state === 'saving' ? 'Speichert…' : ['dirty', 'conflict'].includes(state) ? 'Ungespeichert' : state === 'error' ? 'Fehler beim Speichern'
    : entry.updated_at ? `Gespeichert ${relative(entry.updated_at)}` : exists ? 'Gespeichert' : 'Noch nicht begonnen';
  const d = parse(date);

  return (
    <>
      <div className="jr-day">
      <article className="jr-paper">
        <header className="jr-date">
          <div className="jr-date-num">{d.getDate()}</div>
          <div className="jr-date-text">
            <span className="jr-date-wd">{weekday(date)} · {when}</span>
            <span className="jr-date-my">{d.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</span>
          </div>
          <div className="jr-mood" role="radiogroup" aria-label="Wie war der Tag?">
            {MOODS.map(([v, label, Icon]) => (
              <button key={v} type="button" role="radio" aria-checked={entry.mood === v} className={`mood-${v} ${entry.mood === v ? 'on' : ''}`}
                onClick={() => change({ mood: entry.mood === v ? null : v }, 300)} title={label} aria-label={label}>
                <Icon size={20} strokeWidth={1.75} />
              </button>
            ))}
          </div>
        </header>

        <input className="jr-title" value={entry.title || ''} onChange={(e) => change({ title: e.target.value })} placeholder="Ein Titel für diesen Tag …" aria-label="Titel" />

        <div className="jr-write">
          <Editor key={`day-${start}`} minimal readOnly={!canEdit('journal')} content={entry.content} onChange={(html) => change({ content: html })}
            placeholder="Was war heute? Erlebnisse, Gedanken, Begegnungen …" />
        </div>

        <footer className="jr-paper-foot">
          <span className={`jr-state ${state} ${exists ? '' : 'new'}`}><i />{status}</span>
          {words > 0 && <span>{words.toLocaleString('de-DE')} {words === 1 ? 'Wort' : 'Wörter'}</span>}
          <span className="spacer" />
          {exists && <button className="jr-link danger" onClick={remove}><Trash2 size={13} /> Eintrag löschen</button>}
        </footer>
      </article>

      <div className="jr-aside">
      {showFood && <MealsSlip date={date} meals={entry.meals} onChange={setMeals} startOpen={!entry.meals.length} onClosedEmpty={() => setFoodOpen(false)} />}

      {entry.work && (
        <section className="jr-slip" aria-label="Arbeit">
          <header className="jr-slip-head">
            <span className="jr-slip-tag"><Briefcase size={13} /> Arbeit</span>
            <div className="jr-slip-times">
              <input type="time" value={entry.work_start || ''} onChange={(e) => change({ work_start: e.target.value || null })} aria-label="Beginn" title="Beginn" />
              <span>–</span>
              <input type="time" value={entry.work_end || ''} onChange={(e) => change({ work_end: e.target.value || null })} aria-label="Ende" title="Ende" />
              <label className="jr-slip-break" title="Pause in Minuten">
                Pause
                <input type="number" min="0" step="5" inputMode="numeric" value={entry.work_break ?? ''} placeholder="0"
                  onChange={(e) => change({ work_break: e.target.value === '' ? null : Number(e.target.value) })} />
                Min.
              </label>
            </div>
            <span className="jr-slip-total"><Clock size={13} /> {minutes == null ? '–:–' : hoursText(minutes)}</span>
            <span className="spacer" />
            <button className="btn sm ghost" onClick={exportWork} title="Nur die Arbeit exportieren"><FileDown size={15} /> <span className="jr-hide-sm">Exportieren</span></button>
            <button className="btn sm ghost icon" onClick={() => change({ work: false }, 300)} title="Arbeit für diesen Tag ausblenden (Text bleibt erhalten)" aria-label="Arbeit ausblenden"><EyeOff size={15} /></button>
          </header>
          <div className="jr-write jr-write-work">
            <Editor key={`work-${start}`} minimal readOnly={!canEdit('journal')} content={entry.work_content} onChange={(html) => change({ work_content: html })}
              placeholder="Was lief bei der Arbeit? Aufgaben, Termine, Ergebnisse …" />
          </div>
        </section>
      )}

      {(!showFood || !entry.work) && canEdit('journal') && (
        <div className="jr-adds">
          {!showFood && (
            <button className="jr-add jr-add-food" onClick={() => setFoodOpen(true)}>
              <Utensils size={16} />
              <span><strong>Essen eintragen</strong><small>{moduleOn('finance') ? 'Mahlzeiten und Kosten, gekoppelt mit Finanzen' : 'Mahlzeiten und Kosten'}</small></span>
            </button>
          )}
          {!entry.work && (
            <button className="jr-add jr-add-work" onClick={() => change({ work: true }, 300)}>
              <Briefcase size={16} />
              <span><strong>Arbeit hinzufügen</strong><small>{hiddenWork ? 'Ausgeblendet – dein Text ist noch da' : 'Mit Zeiten, getrennt exportierbar'}</small></span>
            </button>
          )}
        </div>
      )}
      </div>
      </div>

      <Conflict saving={saving} what="Dieser Tag">
        {(other) => (
          <>
            {other.title && <h2>{other.title}</h2>}
            <Editor minimal readOnly content={other.content} />
            {other.work && <><h3>Arbeit</h3><Editor minimal readOnly content={other.work_content} /></>}
          </>
        )}
      </Conflict>

      <nav className="jr-pager">
        <button onClick={() => navigate(`/journal/${addDays(date, -1)}`)}><ChevronLeft size={16} /><span><small>Vorher</small>{weekday(addDays(date, -1))}</span></button>
        {lastYear && (
          <Link to={`/journal/${lastYear.date}`} className="jr-memory">
            <History size={15} />
            <span><small>Vor einem Jahr</small>{lastYear.title || lastYear.preview || weekday(lastYear.date)}</span>
          </Link>
        )}
        <button onClick={() => navigate(`/journal/${addDays(date, 1)}`)} className="next"><span><small>Danach</small>{weekday(addDays(date, 1))}</span><ChevronRight size={16} /></button>
      </nav>
    </>
  );
}

// ---------- page ----------

// the Android app injects this bridge; there the side sections always stay below the page
const IN_APP = typeof window !== 'undefined' && !!window.HomelabApp;

export default function Journal() {
  const params = useParams();
  const navigate = useNavigate();
  const date = isDay(params.date) ? params.date : todayIso();
  const [entries, setEntries] = useState([]);
  const [calOpen, setCalOpen] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [exporting, setExporting] = useState(null);
  const calRef = useRef();
  const closeCal = useCallback(() => setCalOpen(false), []);
  const closeDrawer = useCallback(() => setDrawer(false), []);
  useDismiss(calOpen, closeCal, calRef);

  useEffect(() => { if (params.date && !isDay(params.date)) navigate('/journal', { replace: true }); }, [params.date, navigate]);

  const reload = useCallback(() => api.get('/api/journal').then(setEntries).catch((e) => toast(e.message, true)), []);
  useEffect(() => { reload(); }, [reload]);

  const byDate = useMemo(() => new Map(entries.map((e) => [e.date, e])), [entries]);
  const pick = (iso) => { setCalOpen(false); navigate(`/journal/${iso}`); };

  return (
    <div className={`jr ${IN_APP ? 'jr-app' : ''}`}>
      <div className="jr-bar">
        <div className="jr-bar-left" ref={calRef}>
          <button className="jr-month" data-jr-toggle onClick={() => setCalOpen((o) => !o)} aria-expanded={calOpen}>
            <BookOpen size={16} />
            <span><small>Tagebuch</small>{monthLabel(date)}</span>
            <ChevronDown size={15} className={calOpen ? 'up' : ''} />
          </button>
          {calOpen && <div className="jr-pop"><MonthCalendar key={date} selected={date} byDate={byDate} onPick={pick} /></div>}
        </div>
        <WeekStrip selected={date} byDate={byDate} onPick={pick} />
        <div className="jr-bar-right">
          {date !== todayIso() && <button className="btn sm ghost" onClick={() => pick(todayIso())} title="Zu heute springen"><CalendarDays size={15} /> <span className="jr-hide-sm">Heute</span></button>}
          <button className="btn sm ghost icon" data-jr-toggle onClick={() => setDrawer(true)} title="Alle Einträge & Suche" aria-label="Alle Einträge"><Search size={16} /></button>
          <button className="btn sm ghost icon" onClick={() => setExporting(date)} title="Arbeit exportieren" aria-label="Arbeit exportieren"><FileDown size={16} /></button>
        </div>
      </div>

      <EntryEditor key={date} date={date} onSaved={reload} onExport={setExporting} lastYear={byDate.get(yearAgo(date))} />

      {drawer && <EntriesDrawer entries={entries} date={date} onClose={closeDrawer} />}
      {exporting && <WorkExport date={exporting} onClose={() => setExporting(null)} />}
    </div>
  );
}
