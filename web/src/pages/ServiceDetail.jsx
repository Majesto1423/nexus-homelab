import { Fragment, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, ExternalLink, RefreshCw, Pencil, Wrench, Play, Activity, Timer, Gauge, ShieldCheck, AlertTriangle, CheckCircle2, Settings2,
} from 'lucide-react';
import { api } from '../api.js';
import { PageSkeleton, Skeleton, toast, usePoll } from '../components/ui.jsx';
import MetricChart, { SERIES_COLORS as C } from '../components/MetricChart.jsx';
import {
  ServiceIcon, ServiceBadge, ServiceEditor, serviceState, openService, certState, hostOf, ms, uptimeText, uptimeTone, windowText, whenText,
} from './Services.jsx';
import { relative, dateTime, date } from '../format.js';
import Related from '../components/Related.jsx';
import { Count } from '../motion.jsx';

const TIMEFRAMES = [['hour', 'Stunde'], ['day', 'Tag'], ['week', 'Woche'], ['month', 'Monat']];
const CHECK_LABEL = { http: 'HTTP(S)-Abruf', tcp: 'TCP-Port', ping: 'Ping', none: 'Kein Check' };

function span(from, to) {
  const s = Math.max(0, Math.round(((to || Date.now()) - from) / 1000));
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} Min`;
  if (s < 86400) return `${Math.floor(s / 3600)} Std ${Math.round((s % 3600) / 60)} Min`;
  return `${Math.floor(s / 86400)} T ${Math.floor((s % 86400) / 3600)} Std`;
}

export default function ServiceDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [service, setService] = useState(null);
  const [categories, setCategories] = useState([]);
  const [error, setError] = useState(null);
  const [tf, setTf] = useState('day');
  const [stats, setStats] = useState(null);
  const [noStats, setNoStats] = useState(null); // why they are missing
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = (signal) => api.get('/api/services', signal).then((list) => {
    const s = list.find((x) => String(x.id) === id);
    setCategories([...new Set(list.map((x) => x.category).filter(Boolean))]);
    setService(s || null);
    setError(s ? null : { status: 404, message: 'Dienst nicht gefunden' });
  }).catch(setError);
  const loadStats = (signal) => api.get(`/api/services/${id}/stats?range=${tf}`, signal).then((x) => { setStats(x); setNoStats(null); }).catch(setNoStats);

  usePoll(load, 20000, [id]);
  usePoll(loadStats, 60000, [id, tf]);
  useEffect(() => setStats(null), [id]);

  if (!service) return <PageSkeleton error={error} onRetry={() => { setError(null); load(); }}><Link className="btn sm" to="/services">Zurück zu den Diensten</Link></PageSkeleton>;

  const s = service;
  const st = serviceState(s);
  const cert = certState(s);
  const checked = s.check_type !== 'none';

  const checkNow = async () => {
    setBusy(true);
    try {
      await api.post(`/api/services/${s.id}/check`);
      await Promise.all([load(), loadStats()]);
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };
  const togglePause = async () => {
    try {
      await api.put(`/api/services/${s.id}`, { paused: !s.paused });
      toast(s.paused ? 'Wartung beendet, Checks laufen wieder' : 'Wartungsmodus an: keine Checks und keine Meldungen');
      load();
    } catch (e) {
      toast(e.message, true);
    }
  };

  const config = [
    ['URL', s.url ? <a href={s.url} target="_blank" rel="noopener noreferrer" className="mono">{s.url}</a> : '–'],
    ['Kategorie', s.category || 'Allgemein'],
    ['Check', CHECK_LABEL[s.check_type] || s.check_type],
    checked && ['Check-Ziel', <span className="mono">{s.check_target || 'aus der URL'}</span>],
    s.check_type === 'http' && ['Statuscode', <span className="mono">{s.expect_status || 'unter 400, 401, 403'}</span>],
    s.check_type === 'http' && s.keyword && ['Stichwort', <span className="mono">„{s.keyword}“</span>],
    ['Öffnen', s.embed ? 'eingebettet im Portal' : 'im neuen Tab'],
    ['Meldungen', s.notify ? 'bei Ausfall' : 'aus'],
    checked && ['Wartungsfenster', s.maintenance?.length ? (
      <div className="maint-list">
        {s.maintenance.map((w, i) => <span key={i}>{windowText(w)}</span>)}
        {s.next_maintenance && !s.in_maintenance && <span className="faint">nächstes: {whenText(s.next_maintenance.start)}</span>}
      </div>
    ) : 'keine'],
    cert && ['Zertifikat bis', date(s.cert_expires)],
    checked && ['Letzter Check', s.last_check ? dateTime(s.last_check) : '–'],
  ].filter(Boolean);

  return (
    <>
      <div className="page-head">
        <Link to="/services" className="btn icon ghost" aria-label="Zurück"><ArrowLeft size={18} /></Link>
        <ServiceIcon service={s} size="lg" />
        <div style={{ minWidth: 0 }}>
          <h1>{s.name}</h1>
          <div className="sub row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <ServiceBadge service={s} />
            <span>{s.category || 'Allgemein'}</span>
            {s.url && <span className="mono faint">{hostOf(s.url)}</span>}
          </div>
        </div>
        <div className="spacer" />
        <div className="btn-group">
          {s.url && <button className="btn primary" data-view onClick={() => openService(s, navigate)}><ExternalLink size={15} /> Öffnen</button>}
          {checked && !s.paused && <button className="btn" onClick={checkNow} disabled={busy}><RefreshCw size={15} className={busy ? 'spin' : ''} /> Prüfen</button>}
          {checked && (
            <button className="btn" onClick={togglePause} title="Während der Wartung laufen keine Checks und es gibt keine Meldungen">
              {s.paused ? <><Play size={15} /> Wartung beenden</> : <><Wrench size={15} /> Wartung</>}
            </button>
          )}
          <button className="btn" onClick={() => setEditing(true)}><Pencil size={15} /> Bearbeiten</button>
        </div>
      </div>

      {!!s.paused && (
        <div className="info-box svc-banner warn"><Wrench size={16} /> Wartungsmodus: Der Dienst wird nicht geprüft und löst keine Meldungen aus.</div>
      )}
      {!s.paused && s.in_maintenance && (
        <div className="info-box svc-banner warn">
          <Wrench size={16} /> Wartungsfenster bis {whenText(s.in_maintenance.end)}: Der Dienst wird nicht automatisch geprüft und löst keine Meldungen aus.
        </div>
      )}
      {!s.paused && !s.in_maintenance && st.key === 'down' && (
        <div className="error-box svc-banner"><AlertTriangle size={16} /> Nicht erreichbar{s.last_change ? ` seit ${relative(s.last_change).replace('vor ', '')}` : ''}: {s.last_error || 'unbekannter Fehler'}</div>
      )}

      {!checked ? (
        <div className="card card-pad stack">
          <span className="muted">Für diesen Dienst ist kein Verfügbarkeits-Check eingerichtet. Er erscheint nur als Verknüpfung.</span>
          <div><button className="btn" onClick={() => setEditing(true)}><Settings2 size={15} /> Check einrichten</button></div>
        </div>
      ) : (
        <>
          <div className="kpis" style={{ marginBottom: 16 }}>
            <div className="card kpi">
              <div className="kpi-head"><span className={`chip-icon ${st.key === 'down' ? 'red' : st.key === 'paused' ? 'amber' : 'green'}`}><Activity size={16} /></span><span className="kpi-label">Status</span></div>
              <div className={`kpi-value ${st.key === 'down' ? 'err-text' : ''}`}>{st.label}</div>
              <div className="kpi-sub">{s.paused || s.in_maintenance ? 'Checks pausiert' : s.last_change ? `seit ${dateTime(s.last_change)}` : 'noch keine Änderung'}</div>
            </div>
            <div className="card kpi">
              <div className="kpi-head"><span className="chip-icon teal"><Timer size={16} /></span><span className="kpi-label">Verfügbarkeit · 24&nbsp;h</span></div>
              <div className={`kpi-value ${uptimeTone(stats?.uptime.d1)}`}><Count>{uptimeText(stats?.uptime.d1)}</Count></div>
              <div className="kpi-sub">7 Tage {uptimeText(stats?.uptime.d7)} · 30 Tage {uptimeText(stats?.uptime.d30)}</div>
            </div>
            <div className="card kpi">
              <div className="kpi-head"><span className="chip-icon blue"><Gauge size={16} /></span><span className="kpi-label">Antwortzeit · 24&nbsp;h</span></div>
              <div className="kpi-value"><Count>{ms(stats?.latency?.avg)}</Count></div>
              <div className="kpi-sub">{stats?.latency ? `95 % unter ${ms(stats.latency.p95)} · max ${ms(stats.latency.max)}` : 'keine Messwerte'}</div>
            </div>
            <div className="card kpi">
              <div className="kpi-head"><span className={`chip-icon ${cert && cert.tone !== 'ok' ? 'amber' : 'violet'}`}><ShieldCheck size={16} /></span><span className="kpi-label">Zertifikat</span></div>
              <div className={`kpi-value ${cert && cert.tone !== 'ok' ? `${cert.tone}-text` : ''}`}>{cert ? cert.text : '–'}</div>
              <div className="kpi-sub">{cert ? `gültig bis ${date(s.cert_expires)}` : s.check_type === 'http' ? 'kein HTTPS oder noch nicht gelesen' : 'nur bei HTTPS-Checks'}</div>
            </div>
          </div>

          <div className="row wrap" style={{ marginBottom: 12, justifyContent: 'flex-end' }}>
            <div className="seg">
              {TIMEFRAMES.map(([k, l]) => <button key={k} className={tf === k ? 'on' : ''} onClick={() => setTf(k)}>{l}</button>)}
            </div>
          </div>
          <div className="grid grid-2" style={{ marginBottom: 16 }}>
            <MetricChart title="Antwortzeit" timeframe={tf} data={stats?.series || []} format={(v) => ms(v)}
              series={[{ key: 'latency', name: 'Antwortzeit', color: C[0] }]} />
            <MetricChart title="Verfügbarkeit" timeframe={tf} data={stats?.series || []} domain={[0, 100]} format={(v) => `${Math.round(v)} %`}
              series={[{ key: 'uptime', name: 'Erfolgreiche Checks', color: C[1] }]} />
          </div>
        </>
      )}

      <div className="grid grid-2">
        {checked && (
          <div className="card">
            <div className="card-head">
              <AlertTriangle size={16} className="faint" /><h2>Ausfälle · 30 Tage</h2>
              {stats && <span className="badge">{stats.incidentCount}</span>}
            </div>
            {!stats ? <Skeleton className="pad" error={noStats} onRetry={() => { setNoStats(null); loadStats(); }} /> : !stats.incidents.length ? (
              <div className="empty dash-calm"><CheckCircle2 size={26} /><div>Keine Ausfälle in den letzten 30 Tagen.</div></div>
            ) : (
              <div className="dash-list">
                {stats.incidents.map((i) => (
                  <div key={i.start} className="dash-row">
                    <span className="dot down" style={i.end ? { boxShadow: 'none', opacity: 0.6 } : undefined} />
                    <span className="dash-row-main">
                      <strong>{dateTime(i.start)}</strong>
                      <small>{i.end ? `bis ${dateTime(i.end)}` : 'dauert noch an'}</small>
                    </span>
                    <span className={`badge ${i.end ? '' : 'err'}`}>{span(i.start, i.end)}</span>
                  </div>
                ))}
                {stats.incidentCount > stats.incidents.length && <div className="dash-more">+ {stats.incidentCount - stats.incidents.length} ältere</div>}
              </div>
            )}
          </div>
        )}
        <div className="card">
          <div className="card-head"><Settings2 size={16} className="faint" /><h2>Konfiguration</h2></div>
          <div className="card-body">
            <dl className="kv">{config.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>
          </div>
        </div>
        <Related type="service" id={s.id} />
      </div>

      {editing && (
        <ServiceEditor service={s} categories={categories} onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); load(); loadStats(); }} onDeleted={() => navigate('/services')} />
      )}
    </>
  );
}
