import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BedDouble, Bus, Car, Check, Copy, Luggage, MapPin, Navigation, Paperclip, Plane, Plus, Ship, Ticket, TrainFront, Wallet,
} from 'lucide-react';
import { api } from '../api.js';
import { money } from '../format.js';
import { diffDays, todayIso } from '../planner.js';
import { PageSkeleton, Skeleton, toast, usePolled } from './ui.jsx';
import { CardHead, weatherInfo } from './DashWidgets.jsx';

// "Today" during a trip: plan of the day, what comes next (flight, check-in, car), weather at the destination, money spent.
// Used on the Reisen page, as dashboard card and as page /travel/today (app shortcut).

const pad = (n) => String(n).padStart(2, '0');
const utc = (iso) => new Date(`${iso}T00:00:00Z`);
const addDays = (iso, n) => new Date(utc(iso).getTime() + n * 86400000).toISOString().slice(0, 10);
const inDays = (n) => (n === 1 ? 'morgen' : `in ${n} Tagen`);
const weekday = (iso) => utc(iso).toLocaleDateString('de-DE', { timeZone: 'UTC', weekday: 'long' });
const MOVE_ICON = { flight: Plane, train: TrainFront, bus: Bus, ferry: Ship, other: Ticket };
const fileUrl = (rel) => `/api/files/raw?path=${encodeURIComponent(rel)}`;
const mapsTo = (p) => (p.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}` : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(p.address || p.title)}`);
export const coverOf = (t) => (t.cover_file ? `/api/travel/trips/${t.id}/cover-image?v=${encodeURIComponent(t.cover_file)}` : t.cover ? `/api/immich/thumb/${t.cover}?size=preview` : null);

function copy(value) {
  const done = () => toast('Kopiert');
  if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(value).then(done, () => {}); return; }
  const ta = document.createElement('textarea');
  ta.value = value;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); done(); } catch {}
  ta.remove();
}

function when(at, d) {
  const date = at.slice(0, 10);
  const time = at.slice(11, 16);
  const day = date === d.today ? 'Heute' : date === addDays(d.today, 1) ? 'Morgen' : weekday(date);
  let left = '';
  if (time) {
    const min = Math.round((Date.parse(`${at}:00Z`) - Date.parse(`${d.now}:00Z`)) / 60000);
    if (min >= 0 && min < 12 * 60) left = min < 60 ? `in ${min} min` : `in ${Math.floor(min / 60)} h ${pad(min % 60)} min`;
  }
  return { label: `${day}${time ? ` ${time}` : ''}`, left };
}

function eventIcon(e) {
  if (e.what === 'checkin' || e.what === 'checkout') return BedDouble;
  if (e.what === 'pickup' || e.what === 'return') return Car;
  return MOVE_ICON[e.kind] || Ticket;
}

function Weather({ w, compact }) {
  if (!w?.days?.length) return null;
  const [today, tomorrow] = w.days;
  const [Icon, label] = weatherInfo(w.now?.code ?? today.code, w.now?.day ?? true);
  const [TIcon] = tomorrow ? weatherInfo(tomorrow.code) : [];
  return (
    <div className="tt-weather">
      <Icon size={compact ? 26 : 32} strokeWidth={1.6} />
      <div>
        <strong>{w.now ? `${Math.round(w.now.temp)}°` : `${Math.round(today.max)}°`}</strong>
        <small>{label} · {Math.round(today.min)}–{Math.round(today.max)}°{today.rain != null ? ` · Regen ${today.rain} %` : ''}</small>
      </div>
      {tomorrow && !compact && <span className="tt-tomorrow"><TIcon size={16} /> morgen {Math.round(tomorrow.min)}–{Math.round(tomorrow.max)}°</span>}
    </div>
  );
}

function Events({ d, max }) {
  if (!d.events.length) return null;
  return (
    <div className="tt-events">
      {d.events.slice(0, max).map((e, i) => {
        const Icon = eventIcon(e);
        const w = when(e.at, d);
        return (
          <div key={i} className={`tt-event ${w.left ? 'soon' : ''}`}>
            <span className="tt-event-icon"><Icon size={16} /></span>
            <span className="tt-event-text">
              <small>{w.label}{w.left && <b> · {w.left}</b>}</small>
              <strong>{e.text}</strong>
              {(e.sub || e.arrive) && <small>{[e.sub, e.arrive && `Ankunft ${e.arrive}`].filter(Boolean).join(' · ')}</small>}
            </span>
            <span className="tt-event-acts">
              {e.ref && <button className="tr-chip" onClick={() => copy(e.ref)} title="Buchungsnummer kopieren"><Copy size={12} /> <span className="mono">{e.ref}</span></button>}
              {e.file && <a className="tr-chip" href={fileUrl(e.file)} target="_blank" rel="noreferrer" title="Ticket / Bestätigung"><Paperclip size={12} /> Ticket</a>}
              {(e.what === 'checkin' || e.what === 'pickup') && (e.address || e.lat != null) && <a className="tr-chip" href={mapsTo(e)} target="_blank" rel="noreferrer"><Navigation size={12} /> Route</a>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Items({ d, setD, max }) {
  const toggle = async (it) => {
    const show = (done) => setD((x) => ({ ...x, items: x.items.map((y) => (y.id === it.id ? { ...y, done } : y)) }));
    show(it.done ? 0 : 1);
    // only the tick: the entry may have been changed on another device since it was loaded
    try { await api.put(`/api/travel/items/${it.id}`, { done: !it.done }); } catch (e) { toast(e.message, true); show(it.done); }
  };
  if (!d.items.length) return <Link to={`/travel/${d.trip.id}`} className="tt-empty">Für heute ist nichts geplant – zum Tagesplan</Link>;
  const list = max ? d.items.slice(0, max) : d.items;
  return (
    <div className="tt-items">
      {list.map((it) => (
        <div key={it.id} className={`tt-item ${it.done ? 'done' : ''}`}>
          <button className={`pl-check sm ${it.done ? 'done' : ''}`} onClick={() => toggle(it)} aria-label={it.done ? 'Als offen markieren' : 'Erledigt'}><Check size={10} strokeWidth={3.2} /></button>
          <span className="tt-item-time">{it.time || ''}</span>
          <span className="tt-item-title"><span className="strike">{it.title}</span></span>
          {(it.files || []).map((f) => (
            <a key={f.id} className="btn sm icon ghost" href={`/api/files/raw?path=${encodeURIComponent(f.file)}`} target="_blank" rel="noreferrer" title={f.file.split('/').pop()} aria-label="Datei öffnen"><Paperclip size={14} /></a>
          ))}
          {(it.lat != null || it.address) && <a className="btn sm icon ghost" href={mapsTo(it)} target="_blank" rel="noreferrer" title="Route dorthin" aria-label="Route"><Navigation size={14} /></a>}
        </div>
      ))}
      {max > 0 && d.items.length > max && <Link to={`/travel/${d.trip.id}`} className="tt-empty">+ {d.items.length - max} weitere</Link>}
    </div>
  );
}

function headline(d) {
  if (d.mode === 'running') return `Tag ${d.day} von ${d.days}`;
  return d.startsIn === 1 ? "Morgen geht's los" : `In ${d.startsIn} Tagen geht's los`;
}

const useToday = () => usePolled((signal) => api.get('/api/travel/today', signal), 5 * 60000);

// the panel itself; d / setD come from useToday() of whoever shows it
function Panel({ d, setD, full = false }) {
  const cover = coverOf(d.trip);
  return (
    <section className={`tt ${full ? 'full' : ''}`} style={{ '--acc': d.trip.color || 'var(--accent)' }}>
      <Link to={`/travel/${d.trip.id}`} className={`tt-head ${cover ? 'photo' : ''}`}>
        {cover && <img src={cover} alt="" />}
        <span className="tt-head-shade" />
        <span className="tt-head-text">
          <small>{headline(d)}</small>
          <strong>{d.trip.title}</strong>
          {d.trip.destination && <span><MapPin size={12} /> {d.trip.destination}</span>}
        </span>
        <Weather w={d.weather} compact={!full} />
      </Link>
      <div className="tt-body">
        {d.events.length > 0 && <><h3>Als Nächstes</h3><Events d={d} max={full ? 6 : 3} /></>}
        {d.mode === 'running' && <><h3>Heute geplant</h3><Items d={d} setD={setD} max={full ? 0 : 4} /></>}
        {d.mode === 'soon' && d.packOpen > 0 && (
          <Link to={`/travel/${d.trip.id}/packing`} className="tt-empty"><Luggage size={14} /> Packliste: noch {d.packOpen} {d.packOpen === 1 ? 'Sache' : 'Sachen'} offen</Link>
        )}
        {d.mode === 'running' && (
          <div className="tt-money">
            <Wallet size={15} />
            <span>Heute ausgegeben: <b>{money(d.spent.eur)}</b>{d.spent.count ? ` (${d.spent.count})` : ''}</span>
            <Link className="btn sm primary" to={`/travel/${d.trip.id}/costs?expense=1`}><Plus size={14} /> Ausgabe</Link>
          </div>
        )}
      </div>
    </section>
  );
}

// on the Reisen page: only while a trip runs or is about to start; `fallback` shows while loading or when it fails
export function TodayPanel({ fallback = null }) {
  const { data: d, setData: setD } = useToday();
  if (!d?.trip) return fallback;
  return <Panel d={d} setD={setD} />;
}

export function TodayPage() {
  const { data: d, setData: setD, error, reload } = useToday();
  useEffect(() => { document.title = 'Reise heute · Nexus'; }, []);
  if (!d) return <PageSkeleton error={error} onRetry={reload}><Link className="btn sm" to="/travel">Zu den Reisen</Link></PageSkeleton>;
  if (!d.trip) {
    return (
      <div className="tr-page">
        <div className="tr-empty-state"><strong>Gerade keine Reise</strong><span>Hier erscheint während einer Reise der Tagesplan mit Wetter, nächsten Terminen und Ausgaben.</span><Link className="btn sm" to="/travel">Zu den Reisen</Link></div>
      </div>
    );
  }
  return <div className="tr-page"><Panel d={d} setD={setD} full /></div>;
}

// dashboard card
export default function TravelTodayWidget() {
  const { data: d, setData: setD, error, reload } = useToday();
  const [next, setNext] = useState(null);
  useEffect(() => {
    if (d && !d.trip) {
      api.get('/api/travel/trips').then((list) => {
        const t = new Date();
        const today = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
        setNext(list.filter((x) => x.start_date > today).sort((a, b) => a.start_date.localeCompare(b.start_date))[0] || false);
      }).catch(() => setNext(false));
    }
  }, [d]);
  return (
    <div className="card">
      <CardHead icon={Plane} title="Reise" to={d?.trip ? `/travel/${d.trip.id}` : '/travel'} linkLabel="Öffnen" />
      {!d ? <Skeleton className="pad" error={error} onRetry={reload} /> : d.trip ? (
        <div className="card-body"><Panel d={d} setD={setD} /></div>
      ) : (
        <div className="empty">
          {next ? <>Nächste Reise: <Link to={`/travel/${next.id}`}>{next.title}</Link> {inDays(diffDays(todayIso(), next.start_date))}</> : next === false ? <>Keine Reise geplant. <Link to="/travel">Reise planen</Link></> : null}
        </div>
      )}
    </div>
  );
}

