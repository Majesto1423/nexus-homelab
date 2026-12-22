import { useEffect, useRef, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Check, ChevronDown, ChevronRight, EyeOff, Plus, Search, Sparkles, X } from 'lucide-react';
import { api } from '../api.js';
import { useAutosave } from '../autosave.js';
import { Modal, SaveState, TabRow, toast } from './ui.jsx';
import RatingPicker from './RatingPicker.jsx';
import { Unfold } from '../motion.jsx';

// Building blocks shared by the collection pages Spiele (Games.jsx) and Filme & Serien (Media.jsx).
// Both use the `mv-` classes; the pages only bring their own data, wording and cover component.

export const n1 = (v) => (v == null ? '–' : Number(v).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
export const sign = (v) => `${v > 0 ? '+' : ''}${n1(v)}`;
export const day = (d) => (d ? new Date(d).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

// "A", "A und B", "A, B und 3 weiteren"
export function names(list) {
  if (list.length <= 1) return list[0] || '';
  if (list.length === 2) return `${list[0]} und ${list[1]}`;
  return `${list.slice(0, 2).join(', ')} und ${list.length - 2} weiteren`;
}

// per-page settings in localStorage (`games.tab`, `media.sort` …)
export const makePref = (ns) => ({
  get: (k, d) => { try { return localStorage.getItem(`${ns}.${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`${ns}.${k}`, v); } catch {} },
});

// a preference-backed useState
export function usePref(pref, key, fallback) {
  const [v, setV] = useState(() => pref.get(key, fallback));
  return [v, (next) => { setV(next); pref.set(key, next); }];
}

/* ---------- cards ---------- */

// poster card: cover area (children) plus title and a small line below
export function PosterCard({ title, tip, sub, coverClass, onOpen, children }) {
  return (
    <div className="mv-card" role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => e.key === 'Enter' && onOpen()} title={tip || title}>
      <div className={coverClass ? `mv-poster ${coverClass}` : 'mv-poster'}>{children}</div>
      <div className="mv-meta">
        <strong>{title}</strong>
        <small>{sub}</small>
      </div>
    </div>
  );
}

export function KeepButton({ busy, onClick }) {
  return (
    <button className="mv-next add" disabled={busy} title="Als „Geplant“ merken" onClick={(e) => { e.stopPropagation(); onClick(); }}>
      <Plus size={14} /> Merken
    </button>
  );
}

// search hit: "Merken" or, if already in the list, its status
export function ResultCard({ r, statusMap, cover, badges, sub, coverClass, busy, onOpen, onAdd }) {
  const st = r.own && statusMap[r.own.status];
  return (
    <PosterCard title={r.title} sub={sub} coverClass={coverClass} onOpen={onOpen}>
      {cover}
      <div className="mv-badges">{badges}</div>
      {r.own
        ? <span className={`mv-flag own ${st?.tone || ''}`}><Check size={12} /> {st?.label}</span>
        : <KeepButton busy={busy} onClick={() => onAdd(r)} />}
    </PosterCard>
  );
}

/* ---------- search ---------- */

// debounced search; `url` null means no search (term too short or source not set up)
export function useSearch(url) {
  const [results, setResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState('');
  useEffect(() => {
    if (!url) { setResults(null); setSearchErr(''); setSearching(false); return undefined; }
    let alive = true;
    setSearching(true);
    const t = setTimeout(() => {
      api.get(url)
        .then((r) => { if (alive) { setResults(r); setSearchErr(''); } })
        .catch((e) => { if (alive) { setResults([]); setSearchErr(e.message); } })
        .finally(() => alive && setSearching(false));
    }, 350);
    return () => { alive = false; clearTimeout(t); };
  }, [url]);
  return { results, setResults, searching, searchErr };
}

// search field plus sort select; children (extra filters) sit between the two
export function SearchBar({ q, setQ, searching, placeholder, sorts, sort, setSort, showSort, children }) {
  return (
    <div className="mv-searchbar">
      <div className="search mv-search">
        <Search size={17} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder}
          onKeyDown={(e) => e.key === 'Escape' && setQ('')} aria-label="Suchen" />
        {searching ? <div className="spinner sm mv-search-end" /> : q && <button className="btn sm icon ghost mv-search-end" onClick={() => setQ('')} aria-label="Leeren"><X size={15} /></button>}
      </div>
      {children}
      {showSort && (
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sortierung" className="mv-sort">
          {sorts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      )}
    </div>
  );
}

export function StatusTabs({ tabs, counts, active, onChange }) {
  return (
    <TabRow className="mv-tabs" role="tablist" open={active}>
      {tabs.filter(([v]) => v === 'all' || counts[v] || v === active).map(([v, l]) => (
        <button key={v} role="tab" aria-selected={active === v} className={active === v ? 'on' : ''} onClick={() => onChange(v)}>
          {l} <span>{v === 'all' ? counts.all : counts[v] || 0}</span>
        </button>
      ))}
    </TabRow>
  );
}

// hits from the online source below the own list
export function SearchResults({ source, term, results, searchErr, children }) {
  return (
    <>
      <h2 className="mv-section">Bei {source} gefunden</h2>
      {searchErr && <div className="error-box">{searchErr}</div>}
      {results && !results.length && !searchErr && <p className="faint mv-none">Keine Treffer für „{term}“.</p>}
      {results?.length > 0 && <div className="mv-grid">{children}</div>}
      {!results && term.length >= 2 && <div className="mv-eps-loading"><div className="spinner" /></div>}
    </>
  );
}

/* ---------- suggestions ---------- */

// "Vorschläge für dich": a collapsible row of cards with "Merken" and "Nicht interessiert".
// The page brings the query (it carries every filter), the API calls and how a card looks.
export function Suggestions({
  pref, query, version, idOf, coverClass, hint, emptyText, tools, renderCover,
  onAdd, onHide, onUnhide, onAdded, onOpen,
}) {
  const [open, setOpenState] = useState(() => pref.get('sugOpen', '1') === '1');
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const setOpen = (v) => { setOpenState(v); pref.set('sugOpen', v ? '1' : '0'); };
  const lastQuery = useRef(query);

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setErr('');
    // another filter: show the placeholders instead of the old row
    if (lastQuery.current !== query) { lastQuery.current = query; setData(null); }
    api.get(query).then((d) => alive && setData(d)).catch((e) => { if (alive) { setErr(e.message); setData(null); } });
    return () => { alive = false; };
  }, [open, version, query]);

  const drop = (r) => setData((d) => d && { ...d, items: d.items.filter((x) => idOf(x) !== idOf(r)) });
  const run = async (fn) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  const add = (r) => run(async () => {
    await onAdd(r);
    drop(r);
    toast(`„${r.title}“ gemerkt`);
    onAdded();
  });
  const hide = (r) => run(async () => {
    await onHide(r);
    drop(r);
    toast(`„${r.title}“ wird nicht mehr vorgeschlagen`);
  });
  const unhide = () => run(async () => {
    await onUnhide();
    setData(null);
    setData(await api.get(query));
  });

  const hintText = data && hint(data);
  return (
    <section className="mv-sug">
      <div className="mv-sug-head">
        <button className="mv-sug-title" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <Sparkles size={16} /> Vorschläge für dich
        </button>
        <div className="spacer" />
        {open && tools?.(data)}
      </div>
      {open && (
        <Unfold>
          {hintText && <p className="mv-sug-hint">{hintText}</p>}
          {err && <div className="error-box">{err}</div>}
          {!data && !err && <div className="mv-sug-row">{Array.from({ length: 7 }, (_, i) => <div key={i} className="mv-card mv-skel"><div className={coverClass ? `mv-poster ${coverClass}` : 'mv-poster'} /></div>)}</div>}
          {data && !data.items.length && <p className="faint mv-none">{emptyText(data)}</p>}
          {data?.items.length > 0 && (
            <div className="mv-sug-row">
              {data.items.map((r) => (
                <PosterCard key={idOf(r)} title={r.title} tip={r.summary || r.overview || r.title} coverClass={coverClass} onOpen={() => onOpen(r)}
                  sub={r.because?.length ? `wie ${r.because[0]}${r.because.length > 1 ? ` +${r.because.length - 1}` : ''}` : r.year || ''}>
                  {renderCover(r)}
                  <button className="mv-hide" disabled={busy} title="Nicht interessiert" aria-label="Nicht interessiert"
                    onClick={(e) => { e.stopPropagation(); hide(r); }}>
                    <EyeOff size={13} />
                  </button>
                  <KeepButton busy={busy} onClick={() => add(r)} />
                </PosterCard>
              ))}
            </div>
          )}
          {data?.hidden > 0 && (
            <button className="btn sm ghost mv-unhide" onClick={unhide} disabled={busy}>{data.hidden} ausgeblendete wieder vorschlagen</button>
          )}
        </Unfold>
      )}
    </section>
  );
}

/* ---------- detail ---------- */

// One entry: an own one, whose `texts` save themselves while you type, or an online preview. `fill` gets the loaded entry
// for the form fields.
export function useItem(url, own, fill, onChanged) {
  const [item, setItem] = useState(null);
  const [err, setErr] = useState('');
  const texts = useAutosave(own ? url : null, { name: `„${item?.title}“`, onSaved: (x) => { setItem(x); onChanged?.(); } });
  useEffect(() => {
    let alive = true;
    setItem(null);
    setErr('');
    (own ? texts.load() : api.get(url)).then((x) => { if (alive) { setItem(x); fill(x); } }).catch((e) => alive && setErr(e.message));
    return () => { alive = false; };
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps
  return { item, setItem, err, texts };
}

// runs an API call with busy flag and toast; an answer with an id replaces the item
export function useAct(setItem, onChanged) {
  const [busy, setBusy] = useState(false);
  const act = async (fn, msg) => {
    setBusy(true);
    try {
      const x = await fn();
      if (x && x.id) setItem(x);
      onChanged?.();
      if (msg) toast(msg);
      return x;
    } catch (e) {
      toast(e.message, true);
      return null;
    } finally { setBusy(false); }
  };
  return [busy, act];
}

export function DetailPending({ err, errTitle, onClose }) {
  if (err) return <Modal title={errTitle} onClose={onClose}><div className="error-box">{err}</div></Modal>;
  return <Modal title="Lädt…" onClose={onClose} wide><div className="mv-eps-loading"><div className="spinner" /></div></Modal>;
}

export function StatusField({ statuses, statusMap, item, busy, save, children }) {
  return (
    <div className="mv-field">
      <span className="mv-label">Status</span>
      <div className="seg mv-seg">
        {statuses.map((st) => (
          <button key={st} className={item.status === st ? 'on' : ''} disabled={busy} onClick={() => item.status !== st && save({ status: st })}>{statusMap[st].label}</button>
        ))}
      </div>
      {children}
    </div>
  );
}

// rating and notes, the last two fields of every own entry
export function RatingNotes({ item, save, notes, onNotes, texts, placeholder }) {
  return (
    <>
      <div className="mv-field">
        <span className="mv-label">Deine Bewertung</span>
        <RatingPicker value={item.my_rating} onChange={(v) => save({ my_rating: v })} />
      </div>
      <label className="mv-field">
        <span className="mv-label">Notizen <SaveState state={texts.state} /></span>
        <textarea value={notes} placeholder={placeholder} onChange={(e) => onNotes(e.target.value)} onBlur={texts.flush} rows={2} />
      </label>
    </>
  );
}

/* ---------- statistics ---------- */

// modal with the year switch; children(d) renders the loaded stats
export function StatsModal({ url, onClose, children }) {
  const [year, setYear] = useState('');
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let alive = true;
    api.get(`${url}${year ? `?year=${year}` : ''}`).then((x) => alive && setD(x)).catch((e) => alive && setErr(e.message));
    return () => { alive = false; };
  }, [url, year]);
  return (
    <Modal title="Statistik" onClose={onClose} wide className="mv-stats">
      {err && <div className="error-box">{err}</div>}
      {!d && !err && <div className="mv-eps-loading"><div className="spinner" /></div>}
      {d && (
        <div className="stack">
          <div className="mv-years">
            <div className="seg">
              {d.years.slice(0, 5).map((y) => <button key={y} className={d.year === y ? 'on' : ''} onClick={() => setYear(String(y))}>{y}</button>)}
              <button className={!d.year ? 'on' : ''} onClick={() => setYear('all')}>Gesamt</button>
            </div>
          </div>
          {children(d)}
        </div>
      )}
    </Modal>
  );
}

// hours per month/year; `tip` is the tooltip element
export function TimelineChart({ data, tip }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: -12 }}>
        <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" stroke="var(--text-3)" fontSize={11} tickLine={false} axisLine={false} interval={0} />
        <YAxis stroke="var(--text-3)" fontSize={11} tickLine={false} axisLine={false} allowDecimals={false} width={40} />
        <Tooltip content={tip} cursor={{ fill: 'var(--surface-2)' }} />
        <Bar dataKey="hours" fill="var(--accent)" radius={[4, 4, 0, 0]} maxBarSize={30} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}

function DistTip({ active, payload, noun }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return <div className="chart-tip"><div className="t">{Number(d.label) - 0.5 > 0 ? `${n1(Number(d.label) - 0.5)}–${d.label}` : d.label} Sterne</div><strong>{d.n} {d.n === 1 ? noun[0] : noun[1]}</strong></div>;
}

// "Deine Bewertungen": how often each star value was given; noun = [one, many]
export function RatingsCard({ ratings, noun }) {
  return (
    <section className="card">
      <div className="card-head"><h2>Deine Bewertungen</h2><div className="spacer" /><span className="faint mv-small">{ratings.count} {noun[1]}</span></div>
      <div className="card-body mv-chart sm">
        {!ratings.count ? <div className="faint mv-small">Noch nichts bewertet.</div> : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={ratings.dist} margin={{ top: 8, right: 4, bottom: 0, left: -18 }}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" stroke="var(--text-3)" fontSize={11} tickLine={false} axisLine={false} interval={0} />
              <YAxis stroke="var(--text-3)" fontSize={11} tickLine={false} axisLine={false} allowDecimals={false} width={34} />
              <Tooltip content={<DistTip noun={noun} />} cursor={{ fill: 'var(--surface-2)' }} />
              <Bar dataKey="n" fill="var(--accent)" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}

// horizontal bars (genres, most played); rows: { key, label, value, text?, tip? }
export function BarList({ title, rows, empty, className }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <section className="card">
      <div className="card-head"><h2>{title}</h2></div>
      <div className="card-body">
        {!rows.length ? <div className="faint mv-small">{empty}</div> : (
          <div className="mv-genres">
            {rows.map((r) => (
              <div key={r.key} className={className ? `mv-genre ${className}` : 'mv-genre'} title={r.tip}>
                <span>{r.label}</span>
                <div className="mv-genre-bar"><div style={{ width: `${(r.value / max) * 100}%` }} /></div>
                <b>{r.text ?? r.value}</b>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

// "Du und IMDb/IGDB": titles where the own rating differs most; other(x) is the comparison value
export function VsRows({ list, source, other }) {
  return list.map((x) => (
    <div key={x.title} className="mv-vs">
      <span className="mv-vs-title">{x.title}</span>
      <span className="faint mv-small">du {n1(x.mine)} · {source} {n1(other(x))}</span>
      <b className={x.diff > 0 ? 'up' : 'down'}>{sign(x.diff)}</b>
    </div>
  ));
}

export const VS_GROUPS = [['higher', 'Gefällt dir mehr als dem Rest'], ['lower', 'Gefällt dir weniger']];
