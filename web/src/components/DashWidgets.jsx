import { Children, Suspense, createContext, lazy, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { Area, AreaChart, Bar as RBar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  ChevronRight, Activity, ArrowDownToLine, ArrowUpFromLine, Check, Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudMoon,
  CloudRain, CloudSnow, CloudSun, Copy, Droplets, Globe, House, MapPin, Moon, PackageCheck, RefreshCw, Search, Settings2,
  StickyNote, Sun, Wind, Wifi, WifiOff, Timer, ShieldCheck, ShieldAlert, Gauge, FileText, FileClock, LockKeyhole, Coins, Images,
  Bookmark, Pencil, Plus, Trash2, ExternalLink, Package, Heart, Video, MonitorSmartphone, XCircle, Clapperboard, Tv,
  Wallet, Eye, EyeOff, Gamepad2, Network, Maximize2, Minimize2,
} from 'lucide-react';
import { api } from '../api.js';
import { useAutosave } from '../autosave.js';
import { canEdit } from '../access.js';
import { Conflict, copyText, LoadError, Modal, Skeleton, toast, usePolled } from './ui.jsx';
import { PingTool } from './NetDevices.jsx';
import { bits } from './NetMonitor.jsx';
import { bytes, date, money, pct, pctText, relative } from '../format.js';
import { Bar } from './ui.jsx';
import { Count } from '../motion.jsx';
import { img, epLabel } from '../media.js';
import { ago, hours } from '../games.js';

const pref = {
  get: (k, d) => { try { return localStorage.getItem(`dash.${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`dash.${k}`, v); } catch {} },
};

// A list that shows only as many rows as fit its box (e.g. one dashboard cell) and ends with more(n) for the rest.
// Without a height limit every row fits, so it behaves like a plain list elsewhere. Rows marked data-head
// (a sub-heading) are not left alone at the end.
export function FitList({ children, more, className = '' }) {
  const items = Children.toArray(children).filter(Boolean);
  const ref = useRef(null);
  const [limit, setLimit] = useState(null);
  const sig = items.map((c) => c.key).join('|');
  const lastH = useRef(0);
  useLayoutEffect(() => { setLimit(null); }, [sig]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || limit !== null) return;
    const h = el.clientHeight;
    const kids = [...el.children];
    if (!kids.some((k) => k.offsetTop + k.offsetHeight > h + 1)) return;
    // keep room for the "+ n weitere" line (about one line of text)
    const room = h - 1.9 * parseFloat(getComputedStyle(el).fontSize || 14);
    const first = kids.findIndex((k) => k.offsetTop + k.offsetHeight > room);
    setLimit(Math.max(0, first));
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    lastH.current = el.clientHeight;
    const ro = new ResizeObserver(() => {
      if (Math.abs(el.clientHeight - lastH.current) > 1) { lastH.current = el.clientHeight; setLimit(null); }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  let shown = limit === null ? items : items.slice(0, limit);
  while (limit !== null && shown.length && shown[shown.length - 1].props?.['data-head']) shown = shown.slice(0, -1);
  const hidden = items.filter((c) => !c.props?.['data-head']).length - shown.filter((c) => !c.props?.['data-head']).length;
  return (
    <div ref={ref} className={`fit ${className}`}>
      {shown}
      {limit !== null && hidden > 0 && more?.(hidden)}
    </div>
  );
}

// A dashboard module can be enlarged over the dashboard. The cell (and the enlarged view) provide
// { open, toggle }; CardHead puts the button at the end of the head, modules without one get it in the corner.
export const DashZoom = createContext(null);
export const useDashZoom = () => useContext(DashZoom);

export function ZoomButton({ className = '' }) {
  const zoom = useDashZoom();
  if (!zoom) return null;
  const label = zoom.open ? 'Verkleinern' : 'Vergrößern';
  return (
    <button type="button" className={`dash-zoom-btn ${className}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); zoom.toggle(); }}
      title={zoom.open ? 'Verkleinern (Esc)' : 'Vergrößern'} aria-label={label} aria-expanded={zoom.open}>
      {zoom.open ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
    </button>
  );
}

export function CardHead({ icon: Icon, title, to, linkLabel, children }) {
  return (
    <div className="card-head">
      {Icon && <Icon size={16} className="faint" />}
      <h2>{title}</h2>
      <div className="spacer" />
      {children}
      {to && <Link to={to} className="card-link">{linkLabel} <ChevronRight size={14} /></Link>}
      <ZoomButton />
    </div>
  );
}

// what a module shows as long as it has nothing: placeholders, or why there is nothing
const Loading = (props) => <Skeleton className="pad" {...props} />;

// in place of what Proxmox delivers, until it is there
export const PveWait = ({ error, onRetry }) => (error?.code === 'not_configured'
  ? <div className="empty">Proxmox ist noch nicht verbunden. <Link to="/settings/proxmox">Jetzt einrichten</Link></div>
  : <Loading error={error} onRetry={onRetry} />);

// ---------- 1. Service uptime ----------

export function UptimeWidget() {
  const { data: list, error, reload } = usePolled((signal) => api.get('/api/widgets/uptime', signal), 120000);
  return (
    <div className="card">
      <CardHead icon={Timer} title="Verfügbarkeit · 24 h" to="/services" linkLabel="Dienste" />
      {!list ? <Loading error={error} onRetry={reload} /> : !list.length ? (
        <div className="empty">Noch keine Dienste mit Verfügbarkeits-Check. <Link to="/services">Dienst anlegen</Link></div>
      ) : (
        <div className="dash-list">
          {list.map((s) => (
            <div key={s.id} className="uptime-row">
              <span className={`dot ${s.paused || s.in_maintenance ? 'paused' : s.status}`} />
              <span className="uptime-name" title={s.url}>{s.name}</span>
              <div className="uptime-strip" title="Letzte 24 Stunden, eine Spalte pro Stunde">
                {s.buckets.map((b, i) => (
                  <span key={i} className={!b.n ? '' : b.ok === b.n ? 'ok' : b.ok === 0 ? 'bad' : 'mixed'}
                    title={`vor ${23 - i} h: ${b.n ? `${b.ok}/${b.n} Checks ok` : 'keine Daten'}`} />
                ))}
              </div>
              <span className={`uptime-pct mono ${s.uptime !== null && s.uptime < 99 ? (s.uptime < 90 ? 'err-text' : 'warn-text') : ''}`}>
                {s.uptime === null ? '–' : `${s.uptime.toLocaleString('de-DE', { maximumFractionDigits: s.uptime === 100 ? 0 : 1 })} %`}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Netzplan ----------

// the plan brings its own layout code; the dashboard loads it only when the module is placed
const NetPlan = lazy(() => import('./NetPlan.jsx'));

export function NetPlanWidget() {
  // enlarged, the plan can be moved and zoomed and a click shows a device; in the cell a click opens the page
  const big = useDashZoom()?.open;
  return (
    <div className="card dash-plan">
      <CardHead icon={Network} title="Netzplan" to="/network?tab=plan" linkLabel="Öffnen" />
      {big ? (
        <div className="dash-plan-body">
          <Suspense fallback={<Loading />}><NetPlan mini explore /></Suspense>
        </div>
      ) : (
        <Link to="/network?tab=plan" className="dash-plan-body" aria-label="Netzplan öffnen">
          <Suspense fallback={<Loading />}><NetPlan mini /></Suspense>
        </Link>
      )}
    </div>
  );
}

// ---------- 5. Ping ----------

export function PingWidget({ devices }) {
  return <PingTool devices={devices || []} compact />;
}

// ---------- 7. Port traffic ----------

function TrafficTip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="chart-tip">
      <div className="t">{new Date(p.ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</div>
      <div className="r"><i style={{ background: '#3b82f6' }} /> Eingang <strong>{bits(p.in)}</strong></div>
      <div className="r"><i style={{ background: '#14b8a6' }} /> Ausgang <strong>{bits(p.out)}</strong></div>
    </div>
  );
}

export function TrafficWidget() {
  const [device, setDevice] = useState(() => pref.get('traffic.device', ''));
  const [port, setPort] = useState(() => pref.get('traffic.port', 'auto'));
  const [hours, setHours] = useState(() => Number(pref.get('traffic.hours', 6)));
  const { data, error, reload } = usePolled((signal) => api.get(`/api/widgets/traffic?${new URLSearchParams({ device, port, hours })}`, signal), 60000, [device, port, hours]);

  const choose = (k, v) => {
    if (k === 'device') { setDevice(v); setPort('auto'); pref.set('traffic.device', v); pref.set('traffic.port', 'auto'); }
    if (k === 'port') { setPort(v); pref.set('traffic.port', v); }
    if (k === 'hours') { setHours(v); pref.set('traffic.hours', v); }
  };

  const dev = data?.devices.find((d) => d.id === data.device);
  const p = dev?.ports.find((x) => x.index === data.port);
  const last = data?.series.at(-1);
  const peak = useMemo(() => Math.max(0, ...(data?.series || []).map((s) => Math.max(s.in, s.out))), [data]);

  return (
    <div className="card">
      <CardHead icon={Activity} title="Durchsatz">
        <div className="seg seg-xs">
          {[1, 6, 24].map((h) => <button key={h} className={hours === h ? 'on' : ''} onClick={() => choose('hours', h)}>{h} h</button>)}
        </div>
      </CardHead>
      {!data ? <Loading error={error} onRetry={reload} /> : !data.devices.length ? (
        <div className="empty">Kein Gerät mit SNMP-Überwachung. <Link to="/network">Im Netzwerk einrichten</Link></div>
      ) : (
        <div className="card-body stack">
          <div className="traffic-pick">
            <select value={data.device ?? ''} onChange={(e) => choose('device', e.target.value)} aria-label="Gerät">
              {data.devices.map((d) => <option key={d.id} value={d.id}>{d.hostname}</option>)}
            </select>
            <select value={data.auto ? 'auto' : String(data.port)} onChange={(e) => choose('port', e.target.value)} aria-label="Port">
              <option value="auto">Automatisch (meister Verkehr){data.auto && p ? ` · ${p.name}` : ''}</option>
              {dev?.ports.map((x) => <option key={x.index} value={x.index}>{x.name}{x.alias ? ` – ${x.alias}` : ''}</option>)}
            </select>
          </div>
          {!data.series.length ? (
            <div className="empty" style={{ padding: 24 }}>Noch keine Messwerte. Sie werden jede Minute gesammelt – in ein paar Minuten erscheint hier der Verlauf.</div>
          ) : (
            <>
              <div className="traffic-now">
                <span><ArrowDownToLine size={14} style={{ color: '#3b82f6' }} /> <strong>{bits(last?.in)}</strong> Eingang</span>
                <span><ArrowUpFromLine size={14} style={{ color: '#14b8a6' }} /> <strong>{bits(last?.out)}</strong> Ausgang</span>
                <span className="faint">Spitze {bits(peak)}</span>
              </div>
              <div className="traffic-chart">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data.series} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                    <defs>
                      <linearGradient id="tr-in" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#3b82f6" stopOpacity={0.28} /><stop offset="100%" stopColor="#3b82f6" stopOpacity={0} /></linearGradient>
                      <linearGradient id="tr-out" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#14b8a6" stopOpacity={0.22} /><stop offset="100%" stopColor="#14b8a6" stopOpacity={0} /></linearGradient>
                    </defs>
                    <XAxis dataKey="ts" type="number" domain={['dataMin', 'dataMax']} scale="time" tickLine={false} axisLine={false} minTickGap={50}
                      tick={{ fontSize: 11, fill: 'var(--text-3)' }} tickFormatter={(t) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} />
                    <YAxis width={70} tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: 'var(--text-3)' }} tickFormatter={bits} />
                    <Tooltip content={<TrafficTip />} cursor={{ stroke: 'var(--text-3)', strokeWidth: 1 }} />
                    <Area type="monotone" dataKey="in" stroke="#3b82f6" strokeWidth={1.75} fill="url(#tr-in)" isAnimationActive={false} dot={false} />
                    <Area type="monotone" dataKey="out" stroke="#14b8a6" strokeWidth={1.75} fill="url(#tr-out)" isAnimationActive={false} dot={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- 10. Notes ----------

export function NotesWidget() {
  const [note, setNote] = useState(null);
  const [error, setError] = useState(null);
  const saving = useAutosave('/api/widgets/notes', {
    name: 'Die Notiz auf dem Dashboard', delay: 800, onSaved: (n, typed) => setNote({ ...n, ...typed }), version: 'updated', onOther: setNote,
  });
  const { state, change, load } = saving;
  // without the saved text there is no field: whatever is typed replaces everything that was in it
  const start = () => { setError(null); load().then(setNote, setError); };
  useEffect(start, []);

  return (
    <div className="card notes-card">
      <CardHead icon={StickyNote} title="Notizen">
        <span className={`faint notes-state ${state === 'error' ? 'err-text' : ''}`}>
          {['error', 'conflict'].includes(state) ? 'nicht gespeichert' : state !== 'saved' ? 'Speichere…' : note?.updated ? <><Check size={13} /> gespeichert</> : null}
        </span>
      </CardHead>
      {error ? <LoadError error={error} onRetry={start} /> : !note ? <Loading /> : (
        <textarea aria-label="Notizen" className="notes-area" value={note.text} onChange={(e) => { setNote({ ...note, text: e.target.value }); change({ text: e.target.value }); }}
          placeholder={'Schnelle Notizen, To-dos, IP-Adressen …\n\nWird automatisch gespeichert.'} spellCheck />
      )}
      <Conflict saving={saving} what="Die Notiz">{(other) => <p className="notes-other">{other.text}</p>}</Conflict>
    </div>
  );
}

// ---------- 11. Weather ----------

export function weatherInfo(code, day = true) {
  if (code === 0) return [day ? Sun : Moon, 'Klar'];
  if (code <= 2) return [day ? CloudSun : CloudMoon, code === 1 ? 'Überwiegend klar' : 'Teilweise bewölkt'];
  if (code === 3) return [Cloud, 'Bedeckt'];
  if (code === 45 || code === 48) return [CloudFog, 'Nebel'];
  if (code >= 51 && code <= 57) return [CloudDrizzle, 'Nieselregen'];
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return [CloudRain, code >= 80 ? 'Regenschauer' : 'Regen'];
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return [CloudSnow, 'Schnee'];
  if (code >= 95) return [CloudLightning, 'Gewitter'];
  return [Cloud, '–'];
}
const deg = (v) => (v === null || v === undefined ? '–' : `${Math.round(v)}°`);

function LocationSearch({ onPick, onCancel }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return undefined; }
    const t = setTimeout(() => {
      setBusy(true);
      api.get(`/api/widgets/weather/search?q=${encodeURIComponent(q)}`).then(setResults).catch((e) => toast(e.message, true)).finally(() => setBusy(false));
    }, 350);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="card-body stack">
      <div className="search">
        <Search size={15} />
        <input aria-label="Ort" autoFocus placeholder="Ort suchen, z. B. Berlin" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="loc-results">
        {busy && <span className="faint">Suche…</span>}
        {results.map((r, i) => (
          <button key={i} className="loc-result" onClick={() => onPick(r)}>
            <MapPin size={14} /> <strong>{r.name}</strong> <span className="faint">{r.region}</span>
          </button>
        ))}
        {!busy && q.trim().length >= 2 && !results.length && <span className="faint">Kein Ort gefunden.</span>}
      </div>
      {onCancel && <div><button className="btn sm" onClick={onCancel}>Abbrechen</button></div>}
    </div>
  );
}

export function WeatherWidget({ size }) {
  const { data: w, setData: setW, error, reload } = usePolled((signal) => api.get('/api/widgets/weather', signal), 10 * 60000);
  const [picking, setPicking] = useState(false);

  const pick = async (r) => {
    try {
      await api.put('/api/widgets/weather/location', { name: r.name, lat: r.lat, lon: r.lon });
      setPicking(false);
      setW(null);
      reload();
    } catch (e) {
      toast(e.message, true);
    }
  };

  const c = w?.current;
  const [Icon, text] = c ? weatherInfo(c.weather_code, c.is_day) : [Cloud, ''];
  const days = w?.daily ? w.daily.time.map((t, i) => ({
    t, code: w.daily.weather_code[i], max: w.daily.temperature_2m_max[i], min: w.daily.temperature_2m_min[i], rain: w.daily.precipitation_probability_max[i],
  })) : [];
  // next hours, starting with the current one
  const hours = useMemo(() => {
    if (!w?.hourly || !c) return [];
    const start = w.hourly.time.findIndex((t) => t >= c.time.slice(0, 13));
    if (start < 0) return [];
    return w.hourly.time.slice(start, start + 12).map((t, i) => ({
      t, temp: w.hourly.temperature_2m[start + i], code: w.hourly.weather_code[start + i], rain: w.hourly.precipitation_probability[start + i],
    }));
  }, [w, c]);

  return (
    <div className="card">
      <CardHead icon={Sun} title={w?.location ? w.location.name : 'Wetter'}>
        {w?.location && !picking && <button className="btn sm icon ghost" onClick={() => setPicking(true)} aria-label="Ort ändern" title="Ort ändern"><Settings2 size={15} /></button>}
      </CardHead>
      {!w ? <Loading error={error} onRetry={reload} /> : picking || !w.location ? (
        <>
          {!w.location && !picking && <div className="card-body muted" style={{ paddingBottom: 0 }}>Wähle den Ort für die Wettervorhersage.</div>}
          <LocationSearch onPick={pick} onCancel={w.location ? () => setPicking(false) : null} />
        </>
      ) : (
        <div className="weather">
          <div className="weather-now">
            <Icon size={48} strokeWidth={1.5} className="weather-icon" />
            <div>
              <div className="weather-temp">{deg(c.temperature_2m)}</div>
              <div className="weather-text">{text}</div>
            </div>
            <div className="weather-facts">
              <span>gefühlt {deg(c.apparent_temperature)}</span>
              <span><Droplets size={13} /> {c.relative_humidity_2m} %</span>
              <span><Wind size={13} /> {Math.round(c.wind_speed_10m)} km/h</span>
            </div>
          </div>
          {size !== 's' && hours.length > 0 && (
            <div className="weather-hours">
              {hours.map((h) => {
                const [HIcon] = weatherInfo(h.code, Number(h.t.slice(11, 13)) >= 7 && Number(h.t.slice(11, 13)) < 20);
                return (
                  <div key={h.t}>
                    <small>{h.t.slice(11, 13)} Uhr</small>
                    <HIcon size={18} />
                    <strong>{deg(h.temp)}</strong>
                    {h.rain > 20 && <small className="rain">{h.rain} %</small>}
                  </div>
                );
              })}
            </div>
          )}
          <div className="weather-days">
            {days.map((d, i) => {
              const [DIcon] = weatherInfo(d.code);
              return (
                <div key={d.t}>
                  <small>{i === 0 ? 'Heute' : new Date(d.t).toLocaleDateString('de-DE', { weekday: 'short' })}</small>
                  <DIcon size={20} />
                  <span><strong>{deg(d.max)}</strong> <span className="faint">{deg(d.min)}</span></span>
                  {d.rain > 20 ? <small className="rain"><Droplets size={11} /> {d.rain} %</small> : <small>&nbsp;</small>}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- 12. Home Assistant ----------

const HA_STATES = { on: 'An', off: 'Aus', unavailable: 'nicht verfügbar', unknown: 'unbekannt', home: 'Zuhause', not_home: 'Abwesend', open: 'Offen', closed: 'Geschlossen', locked: 'Verriegelt', unlocked: 'Entriegelt', playing: 'Spielt', paused: 'Pausiert', idle: 'Inaktiv', heat: 'Heizen', cool: 'Kühlen' };

function haValue(e) {
  const n = Number(e.state);
  if (e.state !== '' && Number.isFinite(n)) return n.toLocaleString('de-DE', { maximumFractionDigits: Math.abs(n) < 10 ? 1 : 0 });
  if (e.device_class === 'timestamp') return relative(Date.parse(e.state));
  return HA_STATES[e.state] || e.state;
}

function HaPicker({ selected, onClose, onSaved }) {
  const [all, setAll] = useState(null);
  const [chosen, setChosen] = useState(selected);
  const [q, setQ] = useState('');
  const [domain, setDomain] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { api.get('/api/widgets/ha/entities').then(setAll).catch((e) => { toast(e.message, true); onClose(); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const domains = useMemo(() => [...new Set((all || []).map((e) => e.entity_id.split('.')[0]))].sort(), [all]);
  const shown = (all || []).filter((e) => (!domain || e.entity_id.startsWith(`${domain}.`))
    && (!q || `${e.name} ${e.entity_id}`.toLowerCase().includes(q.toLowerCase()))).slice(0, 200);
  const toggle = (id) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  const save = async () => {
    setSaving(true);
    try {
      await api.put('/api/widgets/ha/entities', { entities: chosen });
      onSaved();
    } catch (e) {
      toast(e.message, true);
      setSaving(false);
    }
  };

  return (
    <Modal wide title="Home Assistant: Entitäten wählen" onClose={onClose} asks={false}
      footer={(
        <>
          <span className="faint" style={{ fontSize: 13 }}>{chosen.length} ausgewählt</span>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Abbrechen</button>
          <button className="btn primary" onClick={save} disabled={saving}>Speichern</button>
        </>
      )}>
      {!all ? <Loading /> : (
        <div className="stack">
          <div className="row wrap">
            <div className="search" style={{ flex: '1 1 220px' }}>
              <Search size={15} />
              <input aria-label="Suchen" autoFocus placeholder="Name oder Entität suchen…" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <select aria-label="Art" value={domain} onChange={(e) => setDomain(e.target.value)} style={{ width: 'auto' }}>
              <option value="">Alle Bereiche</option>
              {domains.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>
          <div className="ha-pick-list">
            {shown.map((e) => (
              <label key={e.entity_id} className="ha-pick">
                <input type="checkbox" checked={chosen.includes(e.entity_id)} onChange={() => toggle(e.entity_id)} />
                <span className="ha-pick-name"><strong>{e.name}</strong><small className="mono">{e.entity_id}</small></span>
                <span className="faint">{haValue(e)}{e.unit ? ` ${e.unit}` : ''}</span>
              </label>
            ))}
            {!shown.length && <div className="empty">Keine Treffer.</div>}
          </div>
        </div>
      )}
    </Modal>
  );
}

// The browser reconnects by itself when the line drops, but gives up when it gets an error for an answer, as while
// Nexus restarts: then another try every ten seconds. `lost` as long as nothing arrives.
function useStream(url, onData) {
  const [lost, setLost] = useState(false);
  const now = useRef({}).current;
  now.onData = onData;
  const connect = useCallback(() => {
    clearTimeout(now.again);
    now.es?.close();
    const es = new EventSource(url);
    now.es = es;
    es.onmessage = (ev) => { setLost(false); now.onData(JSON.parse(ev.data)); };
    es.onerror = () => {
      setLost(true);
      if (es.readyState === EventSource.CLOSED) now.again = setTimeout(connect, 10000);
    };
  }, [url, now]);
  useEffect(() => {
    connect();
    return () => { clearTimeout(now.again); now.es.close(); };
  }, [connect, now]);
  return [lost, connect];
}

export function HaWidget() {
  const [data, setData] = useState(null);
  const [picking, setPicking] = useState(false);
  // entities switched here but not yet confirmed by Home Assistant
  const [pending, setPending] = useState({});

  // live state from the server
  const [lost, connect] = useStream('/api/widgets/ha/stream', (next) => {
    setData(next);
    setPending((p) => {
      const left = { ...p };
      for (const e of next.entities || []) if (left[e.entity_id] && left[e.entity_id] !== e.state) delete left[e.entity_id];
      return left;
    });
  });

  const toggle = async (e) => {
    setPending((p) => ({ ...p, [e.entity_id]: e.state }));
    try {
      await api.post('/api/widgets/ha/toggle', { entity_id: e.entity_id });
      // devices that never report back shouldn't keep the switch locked
      setTimeout(() => setPending((p) => { const { [e.entity_id]: _, ...rest } = p; return rest; }), 8000);
    } catch (err) {
      setPending((p) => { const { [e.entity_id]: _, ...rest } = p; return rest; });
      toast(err.message, true);
    }
  };
  const shownState = (e) => (pending[e.entity_id] ? (pending[e.entity_id] === 'on' ? 'off' : 'on') : e.state);

  return (
    <div className="card">
      <CardHead icon={House} title="Home Assistant">
        {data && lost && <span className="faint dash-meta">Verbindung unterbrochen</span>}
        {data?.connected && canEdit('homeassistant') && (
          <button className="btn sm icon ghost" onClick={() => setPicking(true)} aria-label="Entitäten wählen" title="Entitäten wählen"><Settings2 size={15} /></button>
        )}
      </CardHead>
      {!data ? <Loading error={lost && new Error('Keine Verbindung zu Nexus')} onRetry={connect} /> : !data.configured ? (
        <div className="empty">Home Assistant ist noch nicht verbunden. <Link to="/settings/homeassistant">In den Einstellungen einrichten</Link></div>
      ) : !data.connected ? (
        <div className="empty">{data.error || 'Verbinde mit Home Assistant…'}</div>
      ) : !data.entities.length ? (
        <div className="empty">
          Noch keine Entitäten ausgewählt.
          {canEdit('homeassistant') && <div style={{ marginTop: 10 }}><button className="btn primary" onClick={() => setPicking(true)}><Settings2 size={15} /> Entitäten wählen</button></div>}
        </div>
      ) : (
        <div className="ha-grid">
          {data.entities.map((raw) => {
            const e = { ...raw, state: shownState(raw) };
            return (
              <div key={e.entity_id} className={`ha-tile ${e.state === 'on' ? 'on' : ''} ${e.missing || e.state === 'unavailable' ? 'off' : ''}`} title={e.entity_id}>
                <span className="ha-name">{e.name}</span>
                <span className="ha-value">{haValue(e)}{e.unit && <small> {e.unit}</small>}</span>
                {e.toggle && !e.missing && (
                  <button className={`switch ${e.state === 'on' ? 'on' : ''} ${pending[e.entity_id] ? 'pending' : ''}`} role="switch"
                    aria-checked={e.state === 'on'} aria-label={`${e.name} schalten`}
                    disabled={!canEdit('homeassistant') || !!pending[e.entity_id] || e.state === 'unavailable'} onClick={() => toggle(raw)}><i /></button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {/* not inside the module: its cell is moved with a transform, so a dialog in it would only cover the cell */}
      {picking && createPortal(<HaPicker selected={data.entities.map((e) => e.entity_id)} onClose={() => setPicking(false)} onSaved={() => setPicking(false)} />, document.body)}
    </div>
  );
}

// ---------- 13. Updates ----------

export function UpdatesWidget({ node, compact }) {
  const big = useDashZoom()?.open; // enlarged: the whole list
  const { data: u, error, reload } = usePolled((signal) => api.get(`/api/widgets/updates${node ? `?node=${encodeURIComponent(node)}` : ''}`, signal), 30 * 60000, [node]);
  const count = u?.updates?.length ?? null;
  return (
    <div className="card">
      <CardHead icon={PackageCheck} title={node ? `Updates · ${node}` : 'Updates'} />
      {!u && error?.code === 'not_configured' ? (
        <div className="empty">Proxmox ist nicht verbunden. <Link to="/settings/proxmox">Einrichten</Link></div>
      ) : !u ? <Loading error={error} onRetry={reload} /> : (
        <div className="card-body stack">
          <div className={`upd-summary ${count ? 'has' : count === 0 ? 'none' : ''}`}>
            <PackageCheck size={20} />
            <div>
              <strong>{count === null ? `Proxmox ${u.node}` : count ? `${count} ${count === 1 ? 'Update' : 'Updates'} verfügbar` : `${u.node || 'Proxmox'} ist aktuell`}</strong>
              <small>Kernel {u.kernel || '–'} · geprüft {relative(u.checked)}</small>
            </div>
          </div>
          {u.error && <div className="info-box" style={{ fontSize: 13 }}>{u.error}</div>}
          {count > 0 && (
            <div className="upd-list">
              {u.updates.slice(0, big ? u.updates.length : compact ? 5 : 8).map((x) => (
                <div key={x.name}><span className="mono">{x.name}</span><span className="faint mono">{x.from} → {x.to}</span></div>
              ))}
              {count > (compact ? 5 : 8) && <span className="faint">+ {count - (compact ? 5 : 8)} weitere</span>}
            </div>
          )}
          {!compact && u.installed.length > 0 && (
            <div className="upd-list">
              <span className="upd-label">Installiert</span>
              {u.installed.map((x) => <div key={x.name}><span className="mono">{x.name}</span><span className="faint mono">{x.version}</span></div>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- 14. Internet ----------

export function InternetWidget() {
  const { data: n, setData: setN, error, reload } = usePolled((signal) => api.get('/api/widgets/internet', signal), 60000);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try { setN(await api.get('/api/widgets/internet?refresh=1')); } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };

  return (
    <div className="card">
      <CardHead icon={Globe} title="Internet">
        <button className="btn sm icon ghost" onClick={check} disabled={busy} aria-label="Neu prüfen" title="Neu prüfen">
          <RefreshCw size={14} className={busy ? 'spin' : ''} />
        </button>
      </CardHead>
      {!n ? <Loading error={error} onRetry={reload} /> : (
        <div className="card-body stack">
          <div className={`net-state ${n.online ? 'up' : 'down'}`}>
            {n.online ? <Wifi size={20} /> : <WifiOff size={20} />}
            <div>
              <strong>{n.online ? 'Online' : 'Keine Verbindung'}</strong>
              <small>{n.colo ? `über Cloudflare ${n.colo} · ` : ''}geprüft {relative(n.checked)}</small>
            </div>
          </div>
          <div className="pub-ip">
            <span className="upd-label">Öffentliche IP</span>
            <div className="row" style={{ gap: 6 }}>
              <strong className="mono">{n.ip || '–'}</strong>
              {n.ip && <button className="btn sm icon ghost" onClick={() => copyText(n.ip, 'IP-Adresse kopiert')} aria-label="IP-Adresse kopieren"><Copy size={13} /></button>}
            </div>
            {n.since && <small className="faint">seit {relative(n.since).replace(/^vor /, '')}{n.previous ? ` · vorher ${n.previous}` : ''}</small>}
          </div>
          <div className="inet-checks">
            {n.pings.map((p) => (
              <div key={p.host}>
                <span className={`dot ${p.avg !== null ? (p.loss ? 'warn' : 'up') : 'down'}`} />
                <span className="mono">{p.host}</span>
                <span className="mono">{p.avg !== null ? `${Math.round(p.avg)} ms` : 'keine Antwort'}</span>
              </div>
            ))}
            <div>
              <span className={`dot ${n.dns !== null ? 'up' : 'down'}`} />
              <span>DNS-Auflösung</span>
              <span className="mono">{n.dns !== null ? `${n.dns} ms` : 'fehlgeschlagen'}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- 15. Certificates ----------

export function CertsWidget() {
  const { data: c, error, reload } = usePolled((signal) => api.get('/api/widgets/certs', signal), 10 * 60000);
  const now = Date.now();
  return (
    <div className="card">
      <CardHead icon={ShieldCheck} title="Zertifikate" to="/services" linkLabel="Dienste" />
      {!c ? <Loading error={error} onRetry={reload} /> : !c.services.length ? (
        <div className="empty">Noch keine HTTPS-Dienste mit geprüftem Zertifikat. Der Check läuft alle 6 Stunden.</div>
      ) : (
        <div className="dash-list">
          {c.services.map((s) => {
            const days = Math.floor((s.cert_expires - now) / 86400000);
            const tone = days < 0 || (c.warnDays && days < c.warnDays) ? 'err' : days < 30 ? 'warn' : 'ok';
            return (
              <Link key={s.id} to={`/services/${s.id}`} className="dash-row">
                {tone === 'ok' ? <ShieldCheck size={15} style={{ color: 'var(--ok)' }} /> : <ShieldAlert size={15} style={{ color: `var(--${tone})` }} />}
                <span className="dash-row-main">
                  <strong>{s.name}</strong>
                  <small>{days < 0 ? 'abgelaufen am' : 'gültig bis'} {date(s.cert_expires)}</small>
                </span>
                <span className={`badge ${tone === 'ok' ? '' : tone}`}>{days < 0 ? 'abgelaufen' : days === 0 ? 'heute' : `${days} ${days === 1 ? 'Tag' : 'Tage'}`}</span>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- 16. Top guests by CPU or RAM ----------

export function TopGuestsWidget({ pve, error, onRetry }) {
  const big = useDashZoom()?.open; // enlarged: the whole list
  const [by, setBy] = useState(() => pref.get('top.by', 'cpu'));
  const choose = (v) => { setBy(v); pref.set('top.by', v); };
  const value = (g) => (by === 'cpu' ? g.cpu * 100 : pct(g.mem, g.maxmem));
  const list = (pve?.guests || []).filter((g) => g.status === 'running' && !g.template)
    .sort((a, b) => value(b) - value(a)).slice(0, big ? 12 : 5);
  return (
    <div className="card">
      <CardHead icon={Gauge} title="Top-Verbraucher">
        <div className="seg seg-xs" role="group" aria-label="Sortieren nach">
          <button className={by === 'cpu' ? 'on' : ''} onClick={() => choose('cpu')}>CPU</button>
          <button className={by === 'mem' ? 'on' : ''} onClick={() => choose('mem')}>RAM</button>
        </div>
      </CardHead>
      {!pve ? <PveWait error={error} onRetry={onRetry} /> : !list.length ? <div className="empty">Keine laufenden VMs oder Container.</div> : (
        <div className="dash-list">
          {list.map((g) => (
            <Link key={g.vmid} to={`/proxmox/${g.type}/${g.vmid}`} className="dash-row top-row">
              <span className="dash-row-main">
                <strong>{g.name}</strong>
                <small>{g.type === 'lxc' ? 'Container' : 'VM'} {g.vmid} · {by === 'cpu' ? `${g.maxcpu} ${g.maxcpu === 1 ? 'Kern' : 'Kerne'}` : `${bytes(g.mem)} von ${bytes(g.maxmem)}`}</small>
              </span>
              <span className="top-meter">
                <span className="mono">{pctText(value(g))}</span>
                <Bar value={value(g)} />
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- 17. Recently edited docs ----------

export function RecentDocsWidget() {
  const { data: docs, error, reload } = usePolled((signal) => api.get('/api/widgets/recent-docs', signal), 5 * 60000);
  return (
    <div className="card">
      <CardHead icon={FileClock} title="Zuletzt bearbeitet" to="/docs" linkLabel="Dokumente" />
      {!docs ? <Loading error={error} onRetry={reload} /> : !docs.length ? (
        <div className="empty">Noch keine Dokumente. <Link to="/docs">Dokument anlegen</Link></div>
      ) : (
        <div className="dash-list">
          {docs.map((d) => (
            <Link key={d.id} to={`/docs/${d.id}`} className="dash-row">
              <FileText size={15} className="faint" />
              <span className="dash-row-main">
                <strong>{d.title}</strong>
                <small>{d.folder || 'Ohne Ordner'}</small>
              </span>
              <span className="dash-row-side faint">{relative(d.updated_at)}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Series in progress ----------

export function WatchingWidget() {
  const big = useDashZoom()?.open; // enlarged: the whole list
  const { data: list, error, reload } = usePolled((signal) => api.get('/api/media/watching', signal), 10 * 60000);
  const [busy, setBusy] = useState(0);
  const next = async (m) => {
    setBusy(m.id);
    try {
      await api.post(`/api/media/${m.id}/episodes`, { season: m.progress.next.season, episode: m.progress.next.episode, watched: true });
      toast(`${m.title}: ${epLabel(m.progress.next.season, m.progress.next.episode)} gesehen`);
      await reload();
    } catch (e) { toast(e.message, true); } finally { setBusy(0); }
  };
  const shown = (list || []).slice(0, big ? 20 : 5);
  return (
    <div className="card">
      <CardHead icon={Clapperboard} title="Schaue ich gerade" to="/media" linkLabel="Alle" />
      {!list ? <Loading error={error} onRetry={reload} /> : !shown.length ? (
        <div className="empty">Gerade keine Serie. <Link to="/media">Etwas suchen</Link></div>
      ) : (
        <div className="dash-list">
          {shown.map((m) => {
            const p = m.progress || {};
            return (
              <div key={m.id} className="mv-wrow">
                <Link to={`/media/${m.id}`}>
                  <span className="mv-wposter">{m.poster ? <img src={img(m.poster, 'w92')} alt="" loading="lazy" /> : <span className="mv-noposter"><Tv size={16} /></span>}</span>
                  <span className="dash-row-main">
                    <strong>{m.title}</strong>
                    <small>
                      {p.next ? `Nächste: ${epLabel(p.next.season, p.next.episode)}` : m.next_air ? `Neue Folge am ${date(m.next_air.date)}` : 'Alles gesehen'}
                      {p.aired ? ` · ${p.watched}/${p.aired}` : ''}
                    </small>
                    {p.aired > 0 && <span className="mv-wbar"><span style={{ display: 'block', width: `${(p.watched / p.aired) * 100}%` }} /></span>}
                  </span>
                </Link>
                {p.next && (
                  <button className="btn sm icon ghost" disabled={busy === m.id} onClick={() => next(m)} title={`${epLabel(p.next.season, p.next.episode)} als gesehen markieren`}>
                    <Check size={16} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- Games in progress ----------

export function PlayingWidget() {
  const big = useDashZoom()?.open; // enlarged: the whole list
  const { data: list, error, reload } = usePolled((signal) => api.get('/api/games/playing', signal), 10 * 60000);
  const shown = (list || []).slice(0, big ? 20 : 5);
  return (
    <div className="card">
      <CardHead icon={Gamepad2} title="Spiele ich gerade" to="/games" linkLabel="Alle" />
      {!list ? <Loading error={error} onRetry={reload} /> : !shown.length ? (
        <div className="empty">Gerade kein Spiel. <Link to="/games">Etwas suchen</Link></div>
      ) : (
        <div className="dash-list">
          {shown.map((g) => (
            <div key={g.id} className="mv-wrow">
              <Link to={`/games/${g.id}`}>
                <span className="mv-wposter gm-wcover">{g.cover_url ? <img src={g.cover_url} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : <span className="mv-noposter"><Gamepad2 size={16} /></span>}</span>
                <span className="dash-row-main">
                  <strong>{g.title}</strong>
                  <small>
                    {[g.minutes ? hours(g.minutes) : null, g.steam?.last_played ? `zuletzt ${ago(g.steam.last_played)}` : null].filter(Boolean).join(' · ') || 'Noch keine Spielzeit'}
                  </small>
                  {g.progress != null && <span className="mv-wbar" title={`${g.progress} % der üblichen Spieldauer`}><span style={{ display: 'block', width: `${g.progress}%` }} /></span>}
                </span>
              </Link>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- 18. Login security ----------

export function SecurityWidget() {
  const { data: s, error, reload } = usePolled((signal) => api.get('/api/auth/security', signal), 5 * 60000);
  const lastFail = s?.logins.find((l) => !l.ok);
  return (
    <div className="card">
      <CardHead icon={LockKeyhole} title="Sicherheit" to="/settings/security" linkLabel="Einstellungen" />
      {!s ? <Loading error={error} onRetry={reload} /> : (
        <div className="dash-list">
          <div className="dash-row">
            {s.twofactor ? <ShieldCheck size={15} style={{ color: 'var(--ok)' }} /> : <ShieldAlert size={15} style={{ color: 'var(--warn)' }} />}
            <span className="dash-row-main">
              <strong>Zwei-Faktor-Anmeldung</strong>
              <small>{s.twofactor ? `${s.recoveryLeft} Wiederherstellungscodes übrig` : 'Schützt das Konto, falls das Passwort bekannt wird'}</small>
            </span>
            <span className={`badge ${s.twofactor ? 'ok' : 'warn'}`}>{s.twofactor ? 'an' : 'aus'}</span>
          </div>
          <div className="dash-row">
            <XCircle size={15} style={{ color: s.failed30 ? 'var(--err)' : 'var(--text-3)' }} />
            <span className="dash-row-main">
              <strong>Fehlgeschlagene Anmeldungen</strong>
              <small>{lastFail ? `zuletzt ${relative(lastFail.ts)} von ${lastFail.ip}` : 'in den letzten 30 Tagen'}</small>
            </span>
            <span className={`badge ${s.failed30 ? 'warn' : ''}`}>{s.failed30}</span>
          </div>
          <div className="dash-row">
            <MonitorSmartphone size={15} className="faint" />
            <span className="dash-row-main">
              <strong>Angemeldete Geräte</strong>
              <small>{s.sessions.length === 1 ? 'nur dieses Gerät' : `zuletzt aktiv ${relative(s.sessions.find((x) => !x.current)?.last_seen)}`}</small>
            </span>
            <span className="badge">{s.sessions.length}</span>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- 19. Inventory value ----------

export function InventoryValueWidget() {
  const { data: boards, error, reload } = usePolled((signal) => api.get('/api/inventory-boards', signal), 10 * 60000);
  const total = boards?.reduce((a, b) => a + (b.value || 0), 0) || 0;
  const count = boards?.reduce((a, b) => a + b.count, 0) || 0;
  return (
    <div className="card">
      <CardHead icon={Coins} title="Inventarwert" to="/inventory" linkLabel="Inventar" />
      {!boards ? <Loading error={error} onRetry={reload} /> : !count ? (
        <div className="empty">Noch keine Einträge im Inventar. <Link to="/inventory">Eintrag anlegen</Link></div>
      ) : (
        <div className="card-body stack">
          <div className="invv-total">
            <strong><Count>{money(total)}</Count></strong>
            <small>{count} {count === 1 ? 'Eintrag' : 'Einträge'} · nach Kaufpreis</small>
          </div>
          <div className="stack" style={{ gap: 10 }}>
            {boards.filter((b) => b.count).map((b) => (
              <Link key={b.id} to={`/inventory?board=${b.id}`} className="invv-board">
                <div className="invv-board-head">
                  <span><Package size={14} className="faint" /> {b.name} <span className="faint">· {b.count}</span></span>
                  <span className="mono">{money(b.value)}</span>
                </div>
                <Bar value={total ? (b.value / total) * 100 : 0} />
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- 20. Immich statistics ----------

export function ImmichStatsWidget() {
  const { data: s, error, reload } = usePolled((signal) => api.get('/api/widgets/immich', signal), 10 * 60000);
  const num = (v) => (v === null || v === undefined ? '–' : v.toLocaleString('de-DE'));
  return (
    <div className="card">
      <CardHead icon={Images} title="Immich" to="/photos" linkLabel="Fotos" />
      {!s && error?.code === 'not_configured' ? (
        <div className="empty">Immich ist nicht verbunden. <Link to="/settings/immich">Einrichten</Link></div>
      ) : !s ? <Loading error={error} onRetry={reload} /> : (
        <div className="card-body stack">
          <div className="mini-stats">
            <div><Images size={15} /><strong>{num(s.images)}</strong><small>Fotos</small></div>
            <div><Video size={15} /><strong>{num(s.videos)}</strong><small>Videos</small></div>
            <div><Heart size={15} /><strong>{num(s.favorites)}</strong><small>Favoriten</small></div>
          </div>
          {s.disk && (
            <div className="dash-storage" style={{ padding: 0 }}>
              <div className="dash-storage-head">
                <strong>Speicher</strong>
                <span className="mono faint">{bytes(s.disk.used)} / {bytes(s.disk.size)}</span>
              </div>
              <Bar value={s.disk.pct} />
            </div>
          )}
          {s.webUrl && <a href={s.webUrl} target="_blank" rel="noreferrer" className="card-link" style={{ alignSelf: 'flex-start' }}>Immich öffnen <ExternalLink size={13} /></a>}
        </div>
      )}
    </div>
  );
}

// ---------- 21. Bookmarks ----------

const bookmarkViews = new Set(); // the module in its cell and the enlarged one show the same list

export function BookmarksWidget() {
  const [links, setLinks] = useState(null);
  const [error, setError] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const load = () => { setError(null); api.get('/api/widgets/bookmarks').then((r) => setLinks(r.links), setError); };
  useEffect(() => {
    load();
    bookmarkViews.add(setLinks);
    return () => { bookmarkViews.delete(setLinks); };
  }, []);

  const set = (i, patch) => setDraft((d) => d.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const save = async () => {
    setSaving(true);
    try {
      // a bare host like "router.lan" is meant as a web address
      const clean = draft.filter((l) => l.url.trim()).map((l) => ({ ...l, url: /^[a-z]+:\/\//i.test(l.url.trim()) ? l.url.trim() : `http://${l.url.trim()}` }));
      const r = await api.put('/api/widgets/bookmarks', { links: clean });
      bookmarkViews.forEach((show) => show(r.links));
      setDraft(null);
    } catch (e) {
      toast(e.message, true);
    } finally {
      setSaving(false);
    }
  };
  const host = (url) => { try { return new URL(url).host; } catch { return url; } };

  return (
    <div className="card">
      <CardHead icon={Bookmark} title="Lesezeichen">
        {!draft && links && (
          <button className="btn sm icon ghost" onClick={() => setDraft(links.length ? links : [{ title: '', url: '' }])} title="Bearbeiten" aria-label="Lesezeichen bearbeiten">
            <Pencil size={14} />
          </button>
        )}
      </CardHead>
      {error ? <LoadError error={error} onRetry={load} /> : !links ? <Loading /> : draft ? (
        <div className="card-body stack">
          {draft.map((l, i) => (
            <div key={i} className="bm-edit">
              <input placeholder="Name" value={l.title} onChange={(e) => set(i, { title: e.target.value })} aria-label="Name" />
              <input placeholder="https://…" value={l.url} onChange={(e) => set(i, { url: e.target.value })} aria-label="Adresse" />
              <button className="btn sm icon danger" onClick={() => setDraft((d) => d.filter((_, j) => j !== i))} aria-label="Lesezeichen entfernen"><Trash2 size={14} /></button>
            </div>
          ))}
          <div className="row wrap">
            <button className="btn sm" onClick={() => setDraft((d) => [...d, { title: '', url: '' }])}><Plus size={14} /> Lesezeichen</button>
            <span className="spacer" style={{ flex: 1 }} />
            <button className="btn sm" onClick={() => setDraft(null)}>Abbrechen</button>
            <button className="btn sm primary" onClick={save} disabled={saving}>{saving ? 'Speichere…' : 'Speichern'}</button>
          </div>
        </div>
      ) : !links.length ? (
        <div className="empty">
          Noch keine Lesezeichen, zum Beispiel für die Router-Oberfläche.
          <div style={{ marginTop: 10 }}><button className="btn sm" onClick={() => setDraft([{ title: '', url: '' }])}><Plus size={14} /> Lesezeichen anlegen</button></div>
        </div>
      ) : (
        <div className="dash-list">
          {links.map((l, i) => (
            <a key={i} href={l.url} target="_blank" rel="noreferrer" className="dash-row">
              <span className="bm-letter">{(l.title || host(l.url)).slice(0, 1).toUpperCase()}</span>
              <span className="dash-row-main">
                <strong>{l.title}</strong>
                <small className="mono">{host(l.url)}</small>
              </span>
              <ExternalLink size={14} className="faint" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- 22. Finances ----------

export function FinanceWidget({ size }) {
  const { data: f, error, reload } = usePolled((signal) => api.get('/api/finance/dashboard', signal), 5 * 60000);
  // amounts can be hidden, e.g. on a wall-mounted dashboard; remembered per browser
  const [hidden, setHidden] = useState(() => pref.get('fin-hidden', '0') === '1');
  const navigate = useNavigate();
  const toggle = () => setHidden((h) => { pref.set('fin-hidden', h ? '0' : '1'); return !h; });
  const eur = (v) => (hidden ? '•••• €' : money(v));
  const wide = size === 'm' || size === 'l';
  const monthName = f?.today ? new Date(`${f.today}T00:00:00`).toLocaleDateString('de-DE', { month: 'long' }) : '';
  const prev = f?.months?.at(-2);

  return (
    <div className="card">
      <CardHead icon={Wallet} title="Finanzen" to="/finance" linkLabel="Öffnen">
        <button className="btn sm icon ghost" onClick={toggle} title={hidden ? 'Beträge zeigen' : 'Beträge verbergen'} aria-label={hidden ? 'Beträge zeigen' : 'Beträge verbergen'}>
          {hidden ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
        {canEdit('finance') && <button className="btn sm icon ghost" onClick={() => navigate('/finance/transactions?add=1')} title="Ausgabe erfassen" aria-label="Ausgabe erfassen"><Plus size={16} /></button>}
      </CardHead>
      {!f ? <Loading error={error} onRetry={reload} /> : !f.total ? (
        <div className="empty">Noch keine Ausgaben erfasst. <Link to="/finance/transactions?add=1">Erste Ausgabe eintragen</Link></div>
      ) : (
        <div className={`card-body fin-w ${wide ? 'wide' : ''}`}>
          <div className="stack">
            <div className="invv-total">
              <strong><Count>{eur(f.month.expense)}</Count></strong>
              <small>Ausgaben im {monthName} · {f.month.count} {f.month.count === 1 ? 'Eintrag' : 'Einträge'}{prev && !hidden ? ` · Vormonat ${money(prev.expense)}` : ''}</small>
            </div>
            {f.categories.length > 0 && (
              <div className="stack" style={{ gap: 9 }}>
                {f.categories.slice(0, wide ? 4 : 3).map((c) => {
                  const p = f.month.expense ? (c.total / f.month.expense) * 100 : 0;
                  return (
                    <Link key={c.category} to={`/finance/transactions?month=${f.today.slice(0, 7)}&category=${encodeURIComponent(c.category)}`} className="invv-board">
                      <div className="invv-board-head">
                        <span>{c.category}</span>
                        <span className="mono faint">{hidden ? `${Math.round(p)} %` : money(c.total)}</span>
                      </div>
                      <Bar value={p} />
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
          {wide && (
            <div className="stack">
              <div className="fin-w-chart">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={f.months} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
                    <XAxis dataKey="month" tickFormatter={(m) => new Date(`${m}-01T00:00:00`).toLocaleDateString('de-DE', { month: 'short' })} stroke="var(--text-3)" fontSize={11} tickLine={false} axisLine={false} />
                    {!hidden && <Tooltip cursor={{ fill: 'var(--surface-2)' }} content={({ active, payload }) => (active && payload?.length ? (
                      <div className="chart-tip">
                        <div className="r">Ausgaben: <strong>{money(payload[0].payload.expense)}</strong></div>
                      </div>
                    ) : null)} />}
                    <RBar dataKey="expense" fill="var(--accent)" radius={[3, 3, 0, 0]} maxBarSize={22} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
