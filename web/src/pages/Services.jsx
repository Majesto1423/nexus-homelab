import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Plus, Pencil, Trash2, Globe, RefreshCw, Search, LayoutGrid, List, CheckCircle2, Timer, Gauge, AlertTriangle, ExternalLink,
  ArrowUpDown, GripVertical, ArrowUp, ArrowDown, ShieldCheck, Wrench, X,
} from 'lucide-react';
import { api } from '../api.js';
import { Field, Modal, PageSkeleton, toast, useBusy, usePolled } from '../components/ui.jsx';
import { relative, daysUntil } from '../format.js';
import { Count } from '../motion.jsx';

const pref = {
  get: (k, d) => { try { return localStorage.getItem(`svc.${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`svc.${k}`, v); } catch {} },
};

const FIELDS = [
  { key: 'name', label: 'Name', required: true, placeholder: 'Home Assistant' },
  { key: 'category', label: 'Kategorie', placeholder: 'Smart Home' },
  { key: 'url', label: 'URL', placeholder: 'http://192.168.1.20:8123', full: true },
  { key: 'icon', label: 'Icon-URL (optional)', placeholder: 'leer = Favicon der Seite', full: true },
  {
    key: 'check_type', label: 'Verfügbarkeits-Check', type: 'select',
    options: [['http', 'HTTP(S)-Abruf'], ['tcp', 'TCP-Port'], ['ping', 'Ping'], ['none', 'Kein Check']],
  },
  { key: 'check_target', label: 'Check-Ziel (optional)', placeholder: 'leer = aus URL', hint: 'HTTP: URL · TCP: host:port · Ping: host' },
  {
    key: 'expect_status', label: 'Erwarteter Statuscode', placeholder: 'z. B. 200 oder 2xx', http: true,
    hint: 'Mehrere mit Komma, Bereiche wie 200-299. Leer = alles unter 400 sowie 401/403',
  },
  { key: 'keyword', label: 'Stichwort im Seiteninhalt', placeholder: 'optional', http: true, hint: 'Fehlt das Wort, gilt der Dienst als offline' },
  { key: 'embed', label: 'In der Website eingebettet öffnen', type: 'checkbox' },
  { key: 'notify', label: 'Bei Ausfall benachrichtigen', type: 'checkbox' },
];

export function ServiceIcon({ service, size }) {
  const [failed, setFailed] = useState(false);
  let src = service.icon;
  if (!src && service.url) {
    try { src = `${new URL(service.url).origin}/favicon.ico`; } catch {}
  }
  return (
    <div className={`tile-icon ${size || ''}`}>
      {src && !failed ? <img src={src} alt="" onError={() => setFailed(true)} /> : (service.name[0] || '?').toUpperCase()}
    </div>
  );
}

// ---------- maintenance windows ----------

// Monday first, values as in Date.getDay()
export const WEEKDAYS = [[1, 'Mo'], [2, 'Di'], [3, 'Mi'], [4, 'Do'], [5, 'Fr'], [6, 'Sa'], [0, 'So']];
const DAY_NAME = Object.fromEntries(WEEKDAYS);

// manual maintenance mode or a running maintenance window: no checks, no alerts
export const isPaused = (s) => !!s.paused || !!s.in_maintenance;

const clock = (ts) => new Date(ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
// "04:30" today, otherwise with the weekday, e.g. "Di 04:30"
export function whenText(ts) {
  const d = new Date(ts);
  return d.toDateString() === new Date().toDateString() ? clock(ts) : `${DAY_NAME[d.getDay()]} ${clock(ts)}`;
}

function daysText(days) {
  if (days.length === 7) return 'täglich';
  const key = [...days].sort().join();
  if (key === '1,2,3,4,5') return 'Mo–Fr';
  if (key === '0,6') return 'Sa, So';
  return WEEKDAYS.filter(([d]) => days.includes(d)).map(([, l]) => l).join(', ');
}

export function windowText(w) {
  return `${daysText(w.days)} · ${w.start}–${w.end}${w.end <= w.start ? ' (bis Folgetag)' : ''}`;
}

export function MaintenanceEditor({ value, onChange, description = 'Regelmäßige Zeiten ohne Checks und ohne Meldungen, z. B. für Backups oder Updates' }) {
  const list = value || [];
  const set = (i, patch) => onChange(list.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  const toggleDay = (i, d) => {
    const days = list[i].days.includes(d) ? list[i].days.filter((x) => x !== d) : [...list[i].days, d];
    set(i, { days });
  };
  return (
    <div className="maint-editor">
      <div className="maint-head">
        <Wrench size={15} className="faint" />
        <strong>Wartungsfenster</strong>
        <span className="faint">{description}</span>
      </div>
      {list.map((w, i) => (
        <div key={i} className="maint-row">
          <div className="seg seg-xs maint-days" role="group" aria-label="Wochentage">
            {WEEKDAYS.map(([d, l]) => (
              <button type="button" key={d} className={w.days.includes(d) ? 'on' : ''} onClick={() => toggleDay(i, d)}>{l}</button>
            ))}
          </div>
          <div className="maint-times">
            <input type="time" value={w.start} onChange={(e) => set(i, { start: e.target.value })} aria-label="Beginn" />
            <span className="faint">bis</span>
            <input type="time" value={w.end} onChange={(e) => set(i, { end: e.target.value })} aria-label="Ende" />
            <button type="button" className="btn sm icon ghost" title="Fenster entfernen" onClick={() => onChange(list.filter((_, j) => j !== i))}><X size={14} /></button>
          </div>
          {w.end && w.start && w.end <= w.start && w.end !== w.start && <span className="hint maint-hint">läuft über Mitternacht bis zum Folgetag</span>}
        </div>
      ))}
      <div>
        <button type="button" className="btn sm" onClick={() => onChange([...list, { days: [0, 1, 2, 3, 4, 5, 6], start: '03:00', end: '04:00' }])}>
          <Plus size={14} /> Wartungsfenster
        </button>
      </div>
    </div>
  );
}

// one status for badges, filters and card colours
export function serviceState(s) {
  if (s.paused) return { key: 'paused', cls: 'warn', label: 'Wartung' };
  if (s.in_maintenance) return { key: 'paused', cls: 'warn', label: 'Wartungsfenster' };
  if (s.check_type === 'none') return { key: 'none', cls: '', label: 'kein Check' };
  if (s.status === 'up') return { key: 'up', cls: 'ok', label: 'online' };
  if (s.status === 'down') return { key: 'down', cls: 'err', label: 'offline' };
  return { key: 'unknown', cls: '', label: 'wird geprüft…' };
}

export function ServiceBadge({ service }) {
  const st = serviceState(service);
  return <span className={`badge ${st.cls}`}><span className={`dot ${st.key}`} style={{ boxShadow: 'none' }} />{st.label}</span>;
}

export function openService(s, navigate) {
  if (s.embed) navigate(`/services/${s.id}/view`);
  else if (s.url) window.open(s.url, '_blank', 'noopener');
}

export const hostOf = (url) => url?.replace(/^https?:\/\//, '').replace(/\/$/, '') || '';
export const ms = (v) => (v === null || v === undefined ? '–' : `${Math.round(v).toLocaleString('de-DE')} ms`);
export const uptimeText = (v) => (v === null || v === undefined ? '–' : `${v.toLocaleString('de-DE', { maximumFractionDigits: v === 100 ? 0 : 2 })} %`);
export const uptimeTone = (v) => (v === null || v === undefined || v >= 99 ? '' : v >= 90 ? 'warn-text' : 'err-text');

export function certState(s) {
  if (!s.cert_expires) return null;
  const days = daysUntil(new Date(s.cert_expires).toISOString().slice(0, 10));
  return { days, tone: days < 0 ? 'err' : days < 14 ? 'warn' : 'ok', text: days < 0 ? 'abgelaufen' : `${days} Tage` };
}

export function UptimeStrip({ buckets }) {
  return (
    <div className="uptime-strip" title="Letzte 24 Stunden, eine Spalte pro Stunde">
      {(buckets || []).map((b, i) => (
        <span key={i} className={!b.n ? '' : b.ok === b.n ? 'ok' : b.ok === 0 ? 'bad' : 'mixed'}
          title={`vor ${23 - i} h: ${b.n ? `${b.ok}/${b.n} Checks ok` : 'keine Daten'}`} />
      ))}
    </div>
  );
}

export function ServiceEditor({ service, categories, onClose, onSaved, onDeleted }) {
  const [v, setV] = useState(() => ({ ...service, embed: !!service.embed, notify: !!service.notify, maintenance: service.maintenance || [] }));
  const [error, setError] = useState('');
  const [busy, once] = useBusy();
  const save = once(async () => {
    setError('');
    try {
      const row = v.id ? await api.put(`/api/services/${v.id}`, v) : await api.post('/api/services', v);
      onSaved(row);
    } catch (err) {
      setError(err.message);
    }
  });
  const remove = async () => {
    if (!window.confirm(`Dienst "${v.name}" löschen?`)) return;
    try { await api.del(`/api/services/${v.id}`); } catch (err) { setError(err.message); return; }
    onDeleted?.();
  };
  const fields = FIELDS.filter((f) => !f.http || v.check_type === 'http');
  return (
    <Modal
      wide
      title={v.id ? 'Dienst bearbeiten' : 'Dienst hinzufügen'}
      onClose={onClose}
      footer={(
        <>
          {v.id && <button className="btn danger" onClick={remove}><Trash2 size={15} /> Löschen</button>}
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Abbrechen</button>
          <button className="btn primary" onClick={save} disabled={busy}>Speichern</button>
        </>
      )}
    >
      <form className="form-grid" onSubmit={save}>
        {fields.map((f) => (
          <Field key={f.key} field={f.key === 'category' ? { ...f, datalist: categories } : f} value={v[f.key]}
            onChange={(k, val) => setV((s) => ({ ...s, [k]: val }))} />
        ))}
        <button type="submit" hidden />
      </form>
      {v.check_type !== 'none' && <MaintenanceEditor value={v.maintenance} onChange={(m) => setV((s) => ({ ...s, maintenance: m }))} />}
      {v.embed && (
        <div className="info-box hint" style={{ marginTop: 14, color: 'var(--text-2)' }}>
          Manche Seiten verbieten das Einbetten. Bei Home Assistant hilft in der <code>configuration.yaml</code>:{' '}
          <code>http: use_x_frame_options: false</code>. Wenn es nicht klappt, kannst du die Seite immer im neuen Tab öffnen.
        </div>
      )}
      {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
    </Modal>
  );
}

function CardActions({ s, onCheck, onEdit, onOpen, compact }) {
  return (
    <div className="btn-group" onClick={(e) => e.stopPropagation()}>
      {s.url && (
        <button className={`btn sm ${compact ? 'icon' : ''}`} onClick={onOpen} title={s.embed ? 'Eingebettet öffnen' : 'Im neuen Tab öffnen'}>
          <ExternalLink size={14} />{!compact && ' Öffnen'}
        </button>
      )}
      {s.check_type !== 'none' && !s.paused && (
        <button className="btn sm icon" title={`Jetzt prüfen (zuletzt ${relative(s.last_check)})`} onClick={onCheck}><RefreshCw size={14} /></button>
      )}
      <button className="btn sm icon" title="Bearbeiten" onClick={onEdit}><Pencil size={14} /></button>
    </div>
  );
}

function ServiceCard({ s, onOpen, onDetail, onCheck, onEdit }) {
  const st = serviceState(s);
  const cert = certState(s);
  const checked = s.check_type !== 'none';
  return (
    <div className={`card pve-card svc-card ${st.key}`} role="button" tabIndex={0} onClick={onDetail} onKeyDown={(e) => e.key === 'Enter' && onDetail()}>
      <div className="pve-card-top">
        <ServiceIcon service={s} />
        <div className="pve-title">
          <strong>{s.name}</strong>
          <span className="mono">{hostOf(s.url) || 'keine URL'}</span>
        </div>
        <ServiceBadge service={s} />
      </div>

      {checked && <UptimeStrip buckets={s.buckets} />}

      {checked ? (
        <div className="svc-stats">
          <div><span>Antwortzeit</span><strong className="mono">{s.status === 'up' && !isPaused(s) ? ms(s.latency) : '–'}</strong></div>
          <div><span>24 h</span><strong className={`mono ${uptimeTone(s.uptime24)}`}>{uptimeText(s.uptime24)}</strong></div>
          <div>
            <span>Zertifikat</span>
            <strong className={`mono ${cert && cert.tone !== 'ok' ? `${cert.tone}-text` : ''}`}>{cert ? cert.text : '–'}</strong>
          </div>
        </div>
      ) : <div className="pve-off">Ohne Verfügbarkeits-Check, nur als Verknüpfung.</div>}

      {st.key === 'down' && s.last_error && <div className="svc-error"><AlertTriangle size={14} /> {s.last_error}</div>}

      <div className="pve-card-foot">
        <span className="faint">
          {s.paused ? 'Checks pausiert' : s.in_maintenance ? `Wartung${s.maintenance_node ? ` (${s.maintenance_node})` : ''} bis ${whenText(s.in_maintenance.end)}` : !checked ? (s.category || 'Verknüpfung') : s.last_check ? `geprüft ${relative(s.last_check)}` : 'noch nicht geprüft'}
        </span>
        <div className="spacer" />
        <CardActions s={s} onOpen={onOpen} onCheck={onCheck} onEdit={onEdit} />
      </div>
    </div>
  );
}

function ServiceTable({ list, onOpen, onDetail, onCheck, onEdit }) {
  return (
    <div className="card table-wrap svc-table">
      <table className="table">
        <thead>
          <tr><th>Status</th><th>Name</th><th>Kategorie</th><th style={{ minWidth: 150 }}>Letzte 24 h</th><th className="num">Verfügb.</th><th className="num">Antwortzeit</th><th>Zertifikat</th><th>Geprüft</th><th /></tr>
        </thead>
        <tbody>
          {list.map((s) => {
            const cert = certState(s);
            const checked = s.check_type !== 'none';
            return (
              <tr key={s.id} className="clickable" onClick={() => onDetail(s)}>
                <td><ServiceBadge service={s} /></td>
                <td>
                  <div className="row" style={{ gap: 10 }}>
                    <ServiceIcon service={s} size="sm" />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{s.name}</div>
                      <div className="faint mono" style={{ fontSize: 12 }}>{hostOf(s.url)}</div>
                    </div>
                  </div>
                </td>
                <td className="faint">{s.category || '–'}</td>
                <td>{checked ? <UptimeStrip buckets={s.buckets} /> : <span className="faint">–</span>}</td>
                <td className={`num mono ${uptimeTone(s.uptime24)}`}>{uptimeText(s.uptime24)}</td>
                <td className="num mono">{s.status === 'up' && !isPaused(s) ? ms(s.latency) : '–'}</td>
                <td>{cert ? <span className={`badge ${cert.tone}`}>{cert.text}</span> : <span className="faint">–</span>}</td>
                <td className="nowrap faint">{checked && !isPaused(s) ? relative(s.last_check) : '–'}</td>
                <td onClick={(e) => e.stopPropagation()}><CardActions compact s={s} onOpen={() => onOpen(s)} onCheck={(e) => onCheck(s, e)} onEdit={() => onEdit(s)} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SortList({ services, onCancel, onSaved }) {
  const [list, setList] = useState(services);
  const [saving, setSaving] = useState(false);
  const dragId = useRef(null);
  const [dragging, setDragging] = useState(null);

  const move = (from, dir) => setList((l) => {
    const to = from + dir;
    if (to < 0 || to >= l.length) return l;
    const c = [...l];
    [c[from], c[to]] = [c[to], c[from]];
    return c;
  });
  const dragOver = (e, id) => {
    if (!dragId.current) return;
    e.preventDefault();
    if (id === dragId.current) return;
    setList((l) => {
      const from = l.findIndex((s) => s.id === dragId.current);
      const to = l.findIndex((s) => s.id === id);
      const c = [...l];
      c.splice(to, 0, c.splice(from, 1)[0]);
      return c;
    });
  };
  const save = async () => {
    setSaving(true);
    try {
      await api.put('/api/services/order', { ids: list.map((s) => s.id) });
      toast('Reihenfolge gespeichert');
      onSaved();
    } catch (e) {
      toast(e.message, true);
      setSaving(false);
    }
  };

  return (
    <>
      <div className="dash-bar editing">
        <ArrowUpDown size={15} />
        <span className="dash-bar-text">Dienste ziehen oder mit den Pfeilen verschieben. Kategorien erscheinen in der Reihenfolge ihres ersten Dienstes.</span>
        <div className="spacer" />
        <button className="btn sm" onClick={onCancel}>Abbrechen</button>
        <button className="btn sm primary" onClick={save} disabled={saving}>{saving ? 'Speichere…' : 'Speichern'}</button>
      </div>
      <div className="card svc-order">
        {list.map((s, i) => (
          <div key={s.id} className={`svc-order-row ${dragging === s.id ? 'dragging' : ''}`} draggable
            onDragStart={(e) => { dragId.current = s.id; setDragging(s.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(s.id)); }}
            onDragOver={(e) => dragOver(e, s.id)}
            onDrop={(e) => e.preventDefault()}
            onDragEnd={() => { dragId.current = null; setDragging(null); }}>
            <GripVertical size={16} className="dash-grip" />
            <ServiceIcon service={s} size="sm" />
            <strong className="svc-order-name">{s.name}</strong>
            <span className="faint">{s.category || 'Allgemein'}</span>
            <div className="spacer" />
            <button className="btn sm icon" onClick={() => move(i, -1)} disabled={i === 0} title="Nach oben"><ArrowUp size={14} /></button>
            <button className="btn sm icon" onClick={() => move(i, 1)} disabled={i === list.length - 1} title="Nach unten"><ArrowDown size={14} /></button>
          </div>
        ))}
      </div>
    </>
  );
}

export default function Services() {
  const { data: services, error, reload: load } = usePolled((signal) => api.get('/api/services', signal), 20000);
  const [editing, setEditing] = useState(null);
  const [sorting, setSorting] = useState(false);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [category, setCategory] = useState('');
  const [view, setViewState] = useState(() => pref.get('view', 'grid'));
  const setView = (v) => { setViewState(v); pref.set('view', v); };
  const navigate = useNavigate();

  const checkNow = async (s, e) => {
    e?.stopPropagation();
    try {
      await api.post(`/api/services/${s.id}/check`);
      load();
    } catch (err) {
      toast(err.message, true);
    }
  };

  const all = services || [];
  const categories = useMemo(() => [...new Set(all.map((s) => s.category).filter(Boolean))], [all]);
  const states = all.map(serviceState);
  const counts = {
    all: all.length,
    up: states.filter((s) => s.key === 'up').length,
    down: states.filter((s) => s.key === 'down').length,
    paused: states.filter((s) => s.key === 'paused').length,
  };
  const watched = all.filter((s) => s.check_type !== 'none' && !isPaused(s));
  const withUptime = watched.filter((s) => s.uptime24 !== null);
  const avgUptime = withUptime.length ? withUptime.reduce((a, s) => a + s.uptime24, 0) / withUptime.length : null;
  const latencies = watched.filter((s) => s.status === 'up' && s.latency !== null);
  const avgLatency = latencies.length ? latencies.reduce((a, s) => a + s.latency, 0) / latencies.length : null;
  const slowest = latencies.reduce((a, s) => (!a || s.latency > a.latency ? s : a), null);
  const lastFail = all.reduce((a, s) => (s.last_fail && (!a || s.last_fail > a.last_fail) ? s : a), null);
  const certSoon = all.filter((s) => { const c = certState(s); return c && c.tone !== 'ok'; });

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((s) => (status === 'all' || serviceState(s).key === status)
      && (!category || (s.category || '') === category)
      && (!q || [s.name, s.url, s.category, s.check_target].some((v) => v && v.toLowerCase().includes(q))));
  }, [all, query, status, category]);

  const groups = [];
  for (const s of shown) {
    const name = s.category || 'Allgemein';
    let g = groups.find((x) => x.name === name);
    if (!g) groups.push(g = { name, list: [] });
    g.list.push(s);
  }

  const handlers = {
    onOpen: (s) => openService(s, navigate),
    onDetail: (s) => navigate(`/services/${s.id}`),
    onCheck: checkNow,
    onEdit: (s) => setEditing(s),
  };
  const card = (s) => (
    <ServiceCard key={s.id} s={s} onOpen={() => handlers.onOpen(s)} onDetail={() => handlers.onDetail(s)}
      onCheck={(e) => checkNow(s, e)} onEdit={() => setEditing(s)} />
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dienste</h1>
          <div className="sub">Websites und Dienste, mit Verfügbarkeits-Check jede Minute</div>
        </div>
        <div className="spacer" />
        {!sorting && all.length > 1 && <button className="btn edit-only" onClick={() => setSorting(true)}><ArrowUpDown size={15} /> Reihenfolge</button>}
        <button className="btn primary" onClick={() => setEditing({ check_type: 'http', embed: true, notify: true, sort: all.length })}>
          <Plus size={16} /> Dienst
        </button>
      </div>

      {!services && <PageSkeleton compact error={error} onRetry={load} />}
      {services && all.length === 0 && (
        <div className="card empty">
          <Globe size={36} />
          <div>Noch keine Dienste. Füge z.B. Home Assistant, Proxmox oder deinen NAS hinzu.</div>
        </div>
      )}

      {all.length > 0 && sorting && (
        <SortList services={all} onCancel={() => setSorting(false)} onSaved={() => { setSorting(false); load(); }} />
      )}

      {all.length > 0 && !sorting && (
        <>
          <div className="kpis" style={{ marginBottom: 16 }}>
            <div className="card kpi">
              <div className="kpi-head"><span className={`chip-icon ${counts.down ? 'red' : 'green'}`}><CheckCircle2 size={16} /></span><span className="kpi-label">Online</span></div>
              <div className="kpi-value">{counts.up} / {watched.length}</div>
              <div className="kpi-sub">{counts.down ? `${counts.down} offline` : 'alle erreichbar'}{counts.paused ? ` · ${counts.paused} in Wartung` : ''}</div>
              <div className="dot-strip">{all.map((s, i) => <i key={s.id} className={{ up: 'running', down: 'stopped', paused: 'paused' }[states[i].key] || ''} title={s.name} />)}</div>
            </div>
            <div className="card kpi">
              <div className="kpi-head"><span className="chip-icon teal"><Timer size={16} /></span><span className="kpi-label">Verfügbarkeit · 24 h</span></div>
              <div className={`kpi-value ${uptimeTone(avgUptime)}`}><Count>{uptimeText(avgUptime)}</Count></div>
              <div className="kpi-sub">Durchschnitt über {withUptime.length} {withUptime.length === 1 ? 'Dienst' : 'Dienste'}</div>
            </div>
            <div className="card kpi">
              <div className="kpi-head"><span className="chip-icon blue"><Gauge size={16} /></span><span className="kpi-label">Antwortzeit</span></div>
              <div className="kpi-value"><Count>{ms(avgLatency)}</Count></div>
              <div className="kpi-sub">{slowest ? `langsamster: ${slowest.name} (${ms(slowest.latency)})` : 'keine Messwerte'}</div>
            </div>
            <div className="card kpi">
              <div className="kpi-head">
                <span className={`chip-icon ${certSoon.length ? 'amber' : 'violet'}`}>{certSoon.length ? <ShieldCheck size={16} /> : <AlertTriangle size={16} />}</span>
                <span className="kpi-label">{certSoon.length ? 'Zertifikate' : 'Letzte Störung'}</span>
              </div>
              {certSoon.length ? (
                <>
                  <div className="kpi-value warn-text">{certSoon.length} laufen ab</div>
                  <div className="kpi-sub">{certSoon.map((s) => s.name).join(', ')}</div>
                </>
              ) : (
                <>
                  <div className="kpi-value">{lastFail ? relative(lastFail.last_fail) : 'keine'}</div>
                  <div className="kpi-sub">{lastFail ? `${lastFail.name}, fehlgeschlagener Check` : 'in den letzten 30 Tagen'}</div>
                </>
              )}
            </div>
          </div>

          <div className="stack" style={{ gap: 14 }}>
            <div className="pve-toolbar">
              <div className="seg">
                {[['all', 'Alle'], ['up', 'Online'], ['down', 'Offline'], ...(counts.paused ? [['paused', 'Wartung']] : [])].map(([k, l]) => (
                  <button key={k} className={status === k ? 'on' : ''} onClick={() => setStatus(k)}>{l} <span className="seg-count">{counts[k]}</span></button>
                ))}
              </div>
              <div className="search">
                <Search size={15} />
                <input aria-label="Dienste durchsuchen" placeholder="Name, URL, Kategorie…" value={query} onChange={(e) => setQuery(e.target.value)} />
              </div>
              <div className="seg" role="group" aria-label="Ansicht">
                <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')} aria-label="Karten"><LayoutGrid size={15} /></button>
                <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} aria-label="Tabelle"><List size={15} /></button>
              </div>
            </div>

            {categories.length > 1 && (
              <div className="cat-chips" style={{ marginBottom: 0 }}>
                <button className={!category ? 'on' : ''} onClick={() => setCategory('')}>Alle Kategorien</button>
                {categories.map((c) => (
                  <button key={c} className={category === c ? 'on' : ''} onClick={() => setCategory(category === c ? '' : c)}>
                    {c} <span>{all.filter((s) => s.category === c).length}</span>
                  </button>
                ))}
              </div>
            )}

            {!shown.length ? (
              <div className="card empty">Keine Dienste für diesen Filter.</div>
            ) : view === 'list' ? (
              <ServiceTable list={shown} {...handlers} />
            ) : groups.length > 1 ? (
              groups.map((g) => (
                <section key={g.name}>
                  <h2 className="svc-group">{g.name} <span>{g.list.length}</span></h2>
                  <div className="pve-grid">{g.list.map(card)}</div>
                </section>
              ))
            ) : (
              <div className="pve-grid">{shown.map(card)}</div>
            )}
          </div>
        </>
      )}

      {editing && (
        <ServiceEditor service={editing} categories={categories} onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }} onDeleted={() => { setEditing(null); load(); }} />
      )}
    </>
  );
}

