import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ChevronLeft, ChevronRight, ExternalLink, Images, Play, Pause, X, Search, Heart, Film, Image as ImageIcon,
  CalendarRange, Info, Camera, MapPin, Users, FileImage, Sparkles, RotateCcw,
} from 'lucide-react';
import { api } from '../api.js';
import { useFocusInside, useLayer } from '../leave.js';
import { bytes, counted } from '../format.js';
import { Count } from '../motion.jsx';
import { LoadError, useLoad } from '../components/ui.jsx';

const pref = {
  get: (k, d) => { try { return localStorage.getItem(`photos.${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`photos.${k}`, v); } catch {} },
};

const thumb = (id, size) => `/api/immich/thumb/${id}${size === 'preview' ? '?size=preview' : ''}`;
const num = (v) => (v ?? 0).toLocaleString('de-DE');

// `taken` is Immich's localDateTime: wall-clock time stored as UTC, so format it in UTC
const monthKey = (t) => (t ? t.slice(0, 7) : 'unknown');
const monthLabel = (t) => (t ? new Date(t).toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : 'Ohne Datum');
const fullDate = (t) => (t ? new Date(t).toLocaleString('de-DE', { dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC' }) : '');

// row heights of the photo grid per size, a bit smaller on phones
const SIZES = [['s', 'S', 'Klein', 120], ['m', 'M', 'Mittel', 180], ['l', 'L', 'Groß', 260]];
const GAP = 4;

// Immich sends "0:01:05.123" or, in newer versions, milliseconds -> "1:05"
function videoLength(d) {
  if (!d) return '';
  let h; let m; let s;
  if (typeof d === 'number') {
    const sec = Math.round(d / 1000);
    [h, m, s] = [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60];
  } else {
    [h, m, s] = String(d).split(':').map((x) => Math.floor(Number(x)) || 0);
  }
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

const ratio = (p) => (p.w && p.h ? Math.min(3, Math.max(0.4, p.w / p.h)) : 1);

// justified rows: fill each row until it would get lower than the target height, then scale it to the full width
function justify(entries, width, target) {
  const rows = [];
  let row = [];
  let sum = 0;
  for (const e of entries) {
    const ar = ratio(e.p);
    row.push({ ...e, ar });
    sum += ar;
    const h = (width - GAP * (row.length - 1)) / sum;
    if (h <= target) {
      rows.push({ items: row, h });
      row = [];
      sum = 0;
    }
  }
  if (row.length) rows.push({ items: row, h: target, last: true });
  return rows;
}

function Tile({ p, ar, h, last, onClick }) {
  return (
    <button className="ph-tile" style={last ? { width: ar * h, height: h } : { flex: `${ar} 1 0`, height: h }} onClick={onClick} title={fullDate(p.taken)}>
      <img src={thumb(p.id)} loading="lazy" alt="" />
      {p.type === 'VIDEO' && <span className="ph-video"><Play size={11} fill="currentColor" /> {videoLength(p.duration)}</span>}
      {p.fav && <Heart size={15} className="ph-fav" fill="currentColor" />}
    </button>
  );
}

function PhotoRows({ entries, width, target, onOpen }) {
  const rows = useMemo(() => (width ? justify(entries, width, target) : []), [entries, width, target]);
  return (
    <div className="ph-rows">
      {rows.map((r) => (
        <div key={r.items[0].p.id} className="ph-row" style={{ height: r.h }}>
          {r.items.map(({ p, i, ar }) => <Tile key={p.id} p={p} ar={ar} h={r.h} last={r.last} onClick={() => onOpen(i)} />)}
        </div>
      ))}
    </div>
  );
}

// ---------- Viewer ----------

function exposureText(d) {
  return [
    d.fNumber && `f/${d.fNumber}`,
    d.exposure && `${d.exposure} s`,
    d.iso && `ISO ${d.iso}`,
    d.focal && `${Math.round(d.focal)} mm`,
  ].filter(Boolean).join(' · ');
}

function InfoPanel({ id }) {
  const [d, setD] = useState(null);
  useEffect(() => {
    let alive = true;
    setD(null);
    api.get(`/api/immich/asset/${id}`).then((x) => alive && setD(x)).catch((e) => alive && setD({ error: e.message }));
    return () => { alive = false; };
  }, [id]);

  if (!d) return <div className="lb-panel"><div className="spinner" /></div>;
  if (d.error) return <div className="lb-panel"><div className="lb-panel-err">{d.error}</div></div>;
  const where = [d.city, d.state, d.country].filter(Boolean).join(', ');
  const camera = [d.make, d.model].filter(Boolean).join(' ');
  const rows = [
    [CalendarRange, fullDate(d.taken)],
    where && [MapPin, d.lat !== null ? <a href={`https://www.openstreetmap.org/?mlat=${d.lat}&mlon=${d.lon}#map=14/${d.lat}/${d.lon}`} target="_blank" rel="noopener noreferrer">{where}</a> : where],
    camera && [Camera, <>{camera}{d.lens && <small>{d.lens}</small>}{exposureText(d) && <small>{exposureText(d)}</small>}</>],
    [FileImage, <>{d.fileName || 'Datei'}<small>{[d.w && d.h && `${d.w} × ${d.h}`, d.size && bytes(d.size), d.type === 'VIDEO' && videoLength(d.duration)].filter(Boolean).join(' · ')}</small></>],
    d.people.length > 0 && [Users, d.people.map((p) => p.name).join(', ')],
  ].filter(Boolean);
  return (
    <div className="lb-panel">
      <h3>Details</h3>
      {d.description && <p className="lb-desc">{d.description}</p>}
      <dl>
        {rows.map(([Icon, v], i) => <div key={i}><dt><Icon size={16} /></dt><dd>{v}</dd></div>)}
      </dl>
    </div>
  );
}

export function Viewer({ items, index, webUrl, onClose, onIndex, autoplay, slideMs, title }) {
  const p = items[index];
  const [playing, setPlaying] = useState(!!autoplay);
  const [info, setInfoState] = useState(() => pref.get('info', '0') === '1');
  const setInfo = (v) => { setInfoState(v); pref.set('info', v ? '1' : '0'); };
  const touch = useRef(null);
  const box = useRef(null);
  useLayer(onClose);
  useFocusInside(box);

  const prev = useCallback(() => index > 0 && onIndex(index - 1), [index, onIndex]);
  const next = useCallback((loop) => {
    if (index < items.length - 1) onIndex(index + 1);
    else if (loop) onIndex(0);
    else setPlaying(false);
  }, [index, items.length, onIndex]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'ArrowLeft') { setPlaying(false); prev(); }
      else if (e.key === 'ArrowRight') next();
      else if (e.key === ' ' && !e.target.closest('button, a')) { e.preventDefault(); setPlaying((v) => !v); }
      else if (e.key === 'i') setInfo(!info);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prev, next, info]);

  // slideshow: photos advance on a timer, videos when they end
  useEffect(() => {
    if (!playing || !p || p.type === 'VIDEO') return undefined;
    const id = setTimeout(() => next(true), slideMs);
    return () => clearTimeout(id);
  }, [playing, p, slideMs, next]);

  // warm the cache for the neighbours so paging feels instant
  useEffect(() => {
    [items[index - 1], items[index + 1]].forEach((n) => { if (n) new Image().src = thumb(n.id, 'preview'); });
  }, [items, index]);

  if (!p) return null;
  const where = [p.city, p.country].filter(Boolean).join(', ');
  const onTouchEnd = (e) => {
    const start = touch.current;
    touch.current = null;
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { setPlaying(false); if (dx > 0) prev(); else next(); }
  };

  return (
    <div ref={box} className={`lightbox ${info ? 'with-info' : ''}`} role="dialog" aria-modal="true" aria-label="Foto" tabIndex={-1} onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onTouchStart={(e) => { touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }} onTouchEnd={onTouchEnd}>
      <div className="lb-top">
        <div className="lb-info">
          <strong>{title || fullDate(p.taken)}</strong>
          <span>{[title && fullDate(p.taken), where].filter(Boolean).join(' · ') || ' '}</span>
        </div>
        <div className="spacer" />
        <span className="lb-count">{index + 1} / {items.length}</span>
        <button className={`lb-btn ${playing ? 'on' : ''}`} onClick={() => setPlaying(!playing)} title={playing ? 'Diashow anhalten (Leertaste)' : 'Diashow starten (Leertaste)'}>
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <button className={`lb-btn ${info ? 'on' : ''}`} onClick={() => setInfo(!info)} title="Details (i)"><Info size={18} /></button>
        {webUrl && <a className="lb-btn" href={`${webUrl}/photos/${p.id}`} target="_blank" rel="noopener" title="In Immich öffnen"><ExternalLink size={18} /></a>}
        <button className="lb-btn" onClick={onClose} aria-label="Schließen"><X size={20} /></button>
      </div>

      {p.type === 'VIDEO' ? (
        <video key={p.id} className="lb-img" src={`/api/immich/video/${p.id}`} poster={thumb(p.id, 'preview')} controls autoPlay playsInline
          onEnded={() => playing && next(true)} />
      ) : (
        <img key={p.id} className="lb-img" src={thumb(p.id, 'preview')} alt={where || fullDate(p.taken)} />
      )}

      <button className="lb-nav prev" onClick={() => { setPlaying(false); prev(); }} disabled={index === 0} aria-label="Vorheriges"><ChevronLeft size={26} /></button>
      <button className="lb-nav next" onClick={() => next()} disabled={index === items.length - 1} aria-label="Nächstes"><ChevronRight size={26} /></button>
      {playing && p.type !== 'VIDEO' && <div key={p.id} className="lb-progress" style={{ animationDuration: `${slideMs}ms` }} />}
      {info && <InfoPanel id={p.id} />}
    </div>
  );
}

// ---------- Page ----------

export default function Photos() {
  const { data: ov, error: overviewError, reload: reloadOverview } = useLoad('overview', (signal) => api.get('/api/immich/overview', signal));
  const [kind, setKind] = useState('');
  const [order, setOrder] = useState('desc');
  const [person, setPerson] = useState('');
  const [year, setYear] = useState(null);
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [size, setSizeState] = useState(() => pref.get('size', 'm'));
  const setSize = (v) => { setSizeState(v); pref.set('size', v); };

  const [items, setItems] = useState([]);
  const [nextPage, setNextPage] = useState(1);
  const [webUrl, setWebUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(null);
  const [width, setWidth] = useState(0);
  const gen = useRef(0);
  const requested = useRef(null);
  const sentinel = useRef();
  const wrap = useRef();

  useLayoutEffect(() => {
    if (!wrap.current) return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);

  // search as you type, a moment after the last key
  useEffect(() => {
    const id = setTimeout(() => setQuery(input.trim()), 600);
    return () => clearTimeout(id);
  }, [input]);

  const params = useMemo(() => {
    const p = new URLSearchParams({ order });
    if (kind === 'IMAGE' || kind === 'VIDEO') p.set('type', kind);
    if (kind === 'fav') p.set('favorite', '1');
    if (person) p.set('person', person);
    if (year) { p.set('after', `${year}-01-01`); p.set('before', `${year + 1}-01-01`); }
    if (query) p.set('q', query);
    return p.toString();
  }, [kind, order, person, year, query]);

  const load = useCallback((page, reset) => {
    const q = gen.current;
    // the scroll observer and the viewer can both ask for the same page
    if (requested.current === `${q}:${page}`) return;
    requested.current = `${q}:${page}`;
    setLoading(true);
    api.get(`/api/immich/library?page=${page}&${params}`)
      .then((d) => {
        if (q !== gen.current) return;
        setItems((prev) => (reset ? d.items : [...prev, ...d.items]));
        setNextPage(d.nextPage);
        setWebUrl(d.webUrl);
        setError(null);
      })
      .catch((e) => {
        if (q !== gen.current) return;
        requested.current = null;
        setError(e);
      })
      .finally(() => q === gen.current && setLoading(false));
  }, [params]);

  useEffect(() => {
    gen.current += 1;
    setItems([]);
    setOpen(null);
    load(1, true);
  }, [load]);

  // infinite scroll: fetch the next page when the sentinel gets close to the viewport
  useEffect(() => {
    if (!sentinel.current || !nextPage || loading || error) return undefined;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && load(nextPage, false), { rootMargin: '1200px' });
    io.observe(sentinel.current);
    return () => io.disconnect();
  }, [nextPage, loading, error, load]);

  // paging through the viewer near the end loads more
  useEffect(() => {
    if (open && open.mem === undefined && open.index >= items.length - 3 && nextPage && !loading && !error) load(nextPage, false);
  }, [open, items.length, nextPage, loading, error, load]);

  const monthCount = useMemo(() => new Map((ov?.months || []).map((m) => [m.month, m.count])), [ov]);
  const unfiltered = !kind && !person && !query;
  const groups = useMemo(() => {
    if (query) return [{ key: 'search', label: null, entries: items.map((p, i) => ({ p, i })) }];
    const out = [];
    items.forEach((p, i) => {
      const k = monthKey(p.taken);
      if (!out.length || out[out.length - 1].key !== k) out.push({ key: k, label: monthLabel(p.taken), entries: [] });
      out[out.length - 1].entries.push({ p, i });
    });
    return out;
  }, [items, query]);

  const target = (SIZES.find((s) => s[0] === size) || SIZES[1])[3] * (width && width < 600 ? 0.6 : 1);
  const stats = ov?.stats;
  const years = ov?.years || [];
  const people = ov?.people || [];
  const memories = ov?.memories || [];
  const slideMs = (ov?.slideSeconds || 8) * 1000;
  const personName = people.find((p) => p.id === person)?.name;
  const filters = [
    query && `„${query}“`, kind === 'fav' && 'Favoriten', kind === 'IMAGE' && 'nur Fotos', kind === 'VIDEO' && 'nur Videos', personName, year,
  ].filter(Boolean);
  const reset = () => { setKind(''); setPerson(''); setYear(null); setInput(''); setQuery(''); };
  const notConfigured = error?.code === 'not_configured';
  const retry = () => { setError(null); load(1, true); if (!ov) reloadOverview(); };

  const viewer = open && (open.mem !== undefined
    ? { items: memories[open.mem]?.items || [], title: `Vor ${new Date().getFullYear() - memories[open.mem]?.year} ${new Date().getFullYear() - memories[open.mem]?.year === 1 ? 'Jahr' : 'Jahren'}` }
    : { items });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Fotos</h1>
          <div className="sub">{stats ? `${counted(stats.total, 'Aufnahme', 'Fotos und Videos')} aus Immich` : 'Fotos und Videos aus Immich'}</div>
        </div>
        <div className="spacer" />
        {items.length > 0 && <button className="btn" onClick={() => setOpen({ index: 0, play: true })}><Play size={15} /> Diashow</button>}
        {webUrl && <a className="btn" href={webUrl} target="_blank" rel="noopener"><ExternalLink size={15} /> Immich</a>}
      </div>

      {stats && (
        <div className="kpis" style={{ marginBottom: 16 }}>
          <div className="card kpi">
            <div className="kpi-head"><span className="chip-icon blue"><ImageIcon size={16} /></span><span className="kpi-label">Fotos</span></div>
            <div className="kpi-value"><Count>{num(stats.images)}</Count></div>
            <div className="kpi-sub">{stats.total ? `${Math.round((stats.images / stats.total) * 100)} % der Bibliothek` : '–'}</div>
          </div>
          <div className="card kpi">
            <div className="kpi-head"><span className="chip-icon violet"><Film size={16} /></span><span className="kpi-label">Videos</span></div>
            <div className="kpi-value"><Count>{num(stats.videos)}</Count></div>
            <div className="kpi-sub">im Portal abspielbar</div>
          </div>
          <div className="card kpi">
            <div className="kpi-head"><span className="chip-icon red"><Heart size={16} /></span><span className="kpi-label">Favoriten</span></div>
            <div className="kpi-value"><Count>{stats.favorites === null ? '–' : num(stats.favorites)}</Count></div>
            <div className="kpi-sub">in Immich markiert</div>
          </div>
          <div className="card kpi">
            <div className="kpi-head"><span className="chip-icon teal"><CalendarRange size={16} /></span><span className="kpi-label">Zeitraum</span></div>
            <div className="kpi-value">{years.length ? (years.length > 1 ? `${years[years.length - 1].year} – ${years[0].year}` : years[0].year) : '–'}</div>
            <div className="kpi-sub">{ov.months?.length ? `${counted(ov.months.length, 'Monat', 'Monate')} mit Aufnahmen` : 'keine Zeitleiste'}</div>
          </div>
        </div>
      )}

      {overviewError && !error && (
        <div className="empty">Zahlen, Personen und Jahre fehlen gerade: {overviewError.message} <button className="btn sm" onClick={reloadOverview}>Erneut versuchen</button></div>
      )}

      {memories.length > 0 && (
        <section className="ph-memories-wrap">
          <h2 className="ph-section"><Sparkles size={15} /> An diesem Tag</h2>
          <div className="ph-memories">
            {memories.map((m, i) => {
              const ago = new Date().getFullYear() - m.year;
              return (
                <button key={m.year} className="ph-memory" onClick={() => setOpen({ mem: i, index: 0, play: true })}>
                  <img src={thumb(m.items[0].id, 'preview')} alt="" loading="lazy" />
                  <span className="ph-memory-label">
                    <strong>Vor {ago} {ago === 1 ? 'Jahr' : 'Jahren'}</strong>
                    <small>{m.year} · {m.items.length} {m.items.length === 1 ? 'Aufnahme' : 'Aufnahmen'}</small>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {!notConfigured && (
        <div className="stack ph-filters">
          <div className="pve-toolbar">
            <div className="search ph-search">
              <Search size={15} />
              <input placeholder="Suchen, z. B. Strand, Hund, Sonnenuntergang…" value={input} onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && setQuery(input.trim())} aria-label="Fotos durchsuchen" />
              {input && <button className="ph-search-clear" onClick={() => { setInput(''); setQuery(''); }} aria-label="Suche löschen"><X size={14} /></button>}
            </div>
            <div className="seg">
              {[['', 'Alle', stats?.total], ['IMAGE', 'Fotos', stats?.images], ['VIDEO', 'Videos', stats?.videos], ['fav', 'Favoriten', stats?.favorites]].map(([k, l, n]) => (
                <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
                  {l}{n !== undefined && n !== null && <span className="seg-count">{num(n)}</span>}
                </button>
              ))}
            </div>
            {!query && (
              <div className="seg">
                <button className={order === 'desc' ? 'on' : ''} onClick={() => setOrder('desc')}>Neueste</button>
                <button className={order === 'asc' ? 'on' : ''} onClick={() => setOrder('asc')}>Älteste</button>
              </div>
            )}
            <div className="seg" role="group" aria-label="Vorschaugröße">
              {SIZES.map(([k, l, t]) => <button key={k} className={size === k ? 'on' : ''} onClick={() => setSize(k)} title={t}>{l}</button>)}
            </div>
          </div>

          {people.length > 0 && (
            <div className="cat-chips ph-chips">
              {people.map((p) => (
                <button key={p.id} className={`ph-person ${person === p.id ? 'on' : ''}`} onClick={() => setPerson(person === p.id ? '' : p.id)}>
                  <img src={`/api/immich/person/${p.id}/thumb`} alt="" loading="lazy" /> {p.name}
                </button>
              ))}
            </div>
          )}

          {years.length > 1 && (
            <div className="cat-chips ph-chips">
              <button className={!year ? 'on' : ''} onClick={() => setYear(null)}>Alle Jahre</button>
              {years.map((y) => (
                <button key={y.year} className={year === y.year ? 'on' : ''} onClick={() => setYear(year === y.year ? null : y.year)}>
                  {y.year} <span>{num(y.count)}</span>
                </button>
              ))}
            </div>
          )}

          {filters.length > 0 && (
            <div className="ph-active">
              <span>{query ? 'Suche nach Bildinhalt, nach Relevanz sortiert' : 'Gefiltert'}: <strong>{filters.join(' · ')}</strong></span>
              {!loading && <span className="faint">{num(items.length)}{nextPage ? '+' : ''} Treffer</span>}
              <button className="btn sm ghost" onClick={reset}><RotateCcw size={13} /> Zurücksetzen</button>
            </div>
          )}
        </div>
      )}

      <div ref={wrap} className="ph-wrap">
        {error && !items.length && notConfigured ? (
          <div className="card empty">
            <Images size={34} />
            <div>Verbinde Immich, um hier deine Fotos zu sehen.</div>
            <Link className="btn sm" to="/settings/immich" style={{ marginTop: 12 }}>Zu den Einstellungen</Link>
          </div>
        ) : error && !items.length ? (
          <div className="card">
            <LoadError error={error} onRetry={retry}><Link className="btn sm" to="/settings/immich">Zu den Einstellungen</Link></LoadError>
          </div>
        ) : !items.length && !loading ? (
          <div className="card empty">
            <Images size={34} />
            <div>{filters.length ? 'Keine Treffer für diese Auswahl.' : 'Keine Einträge gefunden.'}</div>
            {filters.length > 0 && <button className="btn sm" onClick={reset} style={{ marginTop: 12 }}>Filter zurücksetzen</button>}
          </div>
        ) : (
          groups.map((g) => (
            <section key={g.key} className="ph-group">
              {g.label && (
                <h2 className="ph-month">
                  {g.label}
                  {unfiltered && monthCount.get(g.key) && <span>{num(monthCount.get(g.key))}</span>}
                </h2>
              )}
              <PhotoRows entries={g.entries} width={width} target={target} onOpen={(i) => setOpen({ index: i })} />
            </section>
          ))
        )}
      </div>

      {error && items.length > 0 && (
        <div className="empty">{error.message} <button className="btn sm" onClick={() => load(nextPage, false)}>Erneut versuchen</button></div>
      )}
      <div ref={sentinel} className="ph-more">{loading && <div className="spinner" />}</div>

      {viewer && viewer.items[open.index] && (
        <Viewer key={open.mem ?? 'main'} items={viewer.items} index={open.index} webUrl={webUrl} title={viewer.title} autoplay={open.play} slideMs={slideMs}
          onClose={() => setOpen(null)} onIndex={(index) => setOpen((o) => ({ ...o, index }))} />
      )}
    </>
  );
}
