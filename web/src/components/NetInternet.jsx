import { useState } from 'react';
import { Gauge, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { canEdit } from '../access.js';
import { dateTime, relative } from '../format.js';
import MetricChart, { SERIES_COLORS as C } from './MetricChart.jsx';
import { availability, ms, percent } from './NetDevices.jsx';
import { toast, usePoll } from './ui.jsx';

// The internet line: is it up, how fast does it answer, when was it gone, which public address it had, and
// (if switched on) how fast it is.

const RANGES = [['day', '24 Stunden'], ['week', '7 Tage'], ['month', '30 Tage'], ['quarter', '90 Tage']];
const mbit = (v) => (v === null || v === undefined ? '–' : `${v < 10 ? v.toLocaleString('de-DE', { maximumFractionDigits: 1 }) : Math.round(v).toLocaleString('de-DE')} Mbit/s`);
const STATUS = {
  up: ['Online', ''], warn: ['Gestört', 'warn-text'], down: ['Offline', 'err-text'], none: ['Noch keine Messung', 'faint'],
};

function minutesText(m) {
  if (m < 1) return 'unter 1 Min';
  if (m < 60) return `${Math.round(m)} Min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} Std${Math.round(m % 60) ? ` ${Math.round(m % 60)} Min` : ''}`;
  return `${Math.floor(h / 24)} Tage ${h % 24} Std`;
}
const span = (a, b) => minutesText(((b ?? Date.now()) - a) / 60000);
const dayTime = (ts) => new Date(ts).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function Figure({ label, value, sub, tone }) {
  return (
    <div className="nd-fig">
      <span className="nd-label">{label}</span>
      <strong className={tone || ''}>{value}</strong>
      {sub && <small>{sub}</small>}
    </div>
  );
}

function Settings({ data, onSaved }) {
  const [targets, setTargets] = useState(data.settings.targets.join(', '));
  const [busy, setBusy] = useState(false);
  const save = async (patch) => {
    setBusy(true);
    try {
      await api.put('/api/wan/settings', patch);
      toast('Gespeichert');
      onSaved();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="wan-targets" onSubmit={(e) => { e.preventDefault(); save({ targets }); }}>
      <label className="field">
        <span>Ziele für die Prüfung</span>
        <div className="wan-targets-row">
          <input className="mono" value={targets} onChange={(e) => setTargets(e.target.value)} spellCheck={false} />
          <button className="btn" disabled={busy || targets === data.settings.targets.join(', ')}>Speichern</button>
        </div>
        <span className="hint">Bis zu fünf öffentliche Adressen, durch Komma getrennt. Das Internet gilt als weg, wenn keine davon antwortet.</span>
      </label>
    </form>
  );
}

function Speed({ data, onChanged }) {
  const [running, setRunning] = useState(false);
  const edit = canEdit('network');
  const list = data.speed.list;
  const last = list.find((r) => !r.error);
  const lastTry = list[0];
  const ok = list.filter((r) => !r.error).slice().reverse().map((r) => ({ time: Math.round(r.ts / 1000), down: r.down, up: r.up }));
  const s = data.settings;

  const run = async () => {
    setRunning(true);
    try {
      const r = await api.post('/api/wan/speedtest');
      if (r.error) toast(`Messung fehlgeschlagen: ${r.error}`, true);
      onChanged();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setRunning(false);
    }
  };
  const set = async (patch) => {
    try { await api.put('/api/wan/settings', patch); onChanged(); } catch (e) { toast(e.message, true); }
  };
  const clear = async () => {
    if (!window.confirm('Alle Messungen löschen?')) return;
    try { await api.del('/api/wan/speedtest'); onChanged(); } catch (e) { toast(e.message, true); }
  };
  const busy = running || data.speed.running;

  return (
    <div className="card">
      <div className="card-head">
        <Gauge size={17} className="faint" />
        <h2>Geschwindigkeit</h2>
        <div className="spacer" />
        {edit && <button className="btn sm" onClick={run} disabled={busy}><RefreshCw size={14} className={busy ? 'spin' : ''} /> {busy ? 'Misst … (etwa 20 s)' : 'Jetzt messen'}</button>}
      </div>
      {last ? (
        <div className="nd-figs wan-speed-figs">
          <Figure label="Download" value={mbit(last.down)} sub={`${dateTime(last.ts)}${last.server ? ` · Cloudflare ${last.server}` : ''}`} />
          <Figure label="Upload" value={mbit(last.up)} />
          <Figure label="Ping" value={ms(last.ping)} sub={last.jitter != null ? `Schwankung ${ms(last.jitter)}` : ''} />
        </div>
      ) : (
        <div className="card-body faint">{busy ? 'Die erste Messung läuft …' : 'Noch nicht gemessen.'}</div>
      )}
      {lastTry?.error && <div className="card-body"><div className="error-box">Letzte Messung {relative(lastTry.ts)} fehlgeschlagen: {lastTry.error}</div></div>}
      {ok.length > 1 && (
        <div className="wan-speed-chart">
          <MetricChart title="Verlauf" timeframe="month" data={ok} format={mbit}
            series={[{ key: 'down', name: 'Download', color: C[0] }, { key: 'up', name: 'Upload', color: C[1] }]} />
        </div>
      )}
      <div className="card-body stack wan-speed-foot">
        {edit && (
          <div className="row wrap">
            <label className="check">
              <input type="checkbox" checked={s.speedtest} onChange={(e) => set({ speedtest: e.target.checked })} /> Regelmäßig messen
            </label>
            <select value={s.speedEvery} onChange={(e) => set({ speedEvery: Number(e.target.value) })} disabled={!s.speedtest} aria-label="Abstand">
              {s.speedEveryOptions.map((h) => <option key={h} value={h}>{h === 1 ? 'jede Stunde' : h === 24 ? 'einmal am Tag' : `alle ${h} Stunden`}</option>)}
            </select>
            {list.length > 0 && <button className="btn ghost sm" onClick={clear}><Trash2 size={14} /> Messungen löschen</button>}
          </div>
        )}
        <span className="hint">
          Misst gegen speed.cloudflare.com vom Server aus. Eine Messung überträgt je nach Leitung bis zu etwa 150 MB herunter und 40 MB hoch.
          {!s.speedtest && ' Ohne „Regelmäßig messen“ nur auf Knopfdruck.'}
        </span>
      </div>
    </div>
  );
}

export default function NetInternet() {
  const [data, setData] = useState(null);
  const [series, setSeries] = useState([]);
  const [range, setRange] = useState('day');
  const [checking, setChecking] = useState(false);
  const load = () => api.get('/api/wan').then(setData).catch((e) => toast(e.message, true));
  const loadSeries = (signal) => api.get(`/api/wan/series?range=${range}`, signal).then(setSeries).catch(() => {});
  usePoll(load, 60000, []);
  usePoll(loadSeries, 60000, [range]);

  const checkNow = async () => {
    setChecking(true);
    try { setData(await api.post('/api/wan/check')); loadSeries(); } catch (e) { toast(e.message, true); } finally { setChecking(false); }
  };

  if (!data) return <div className="card card-pad"><div className="spinner" /></div>;
  const sum = data.summary;
  const [stText, stTone] = STATUS[sum.status] || STATUS.none;
  const open = data.outages.find((o) => !o.end);
  const statusSub = sum.status === 'down'
    ? `seit ${relative(open?.start || sum.since).replace(/^vor /, '')}${sum.reason ? ` · ${sum.reason}` : ''}`
    : sum.status === 'warn' ? (sum.dns === null ? 'DNS antwortet nicht' : `${sum.loss} % Paketverlust in 5 Min`)
      : sum.status === 'up' ? (sum.since ? `seit ${dayTime(sum.since)}` : data.since ? `kein Ausfall seit ${dayTime(data.since)}` : '') : 'Die erste Prüfung läuft gleich';
  const u = data.uptime;
  const out30 = data.outages30;

  return (
    <div className="stack wan" style={{ gap: 16 }}>
      <div className="card nd-figs">
        <Figure label="Internet" value={stText} tone={stTone} sub={statusSub} />
        <Figure label="Antwortzeit" value={sum.status === 'up' || sum.status === 'warn' ? ms(sum.latency) : '–'}
          sub={sum.loss > 0 && sum.status !== 'down' ? `${sum.loss} % Paketverlust in 5 Min` : sum.checked ? `geprüft ${relative(sum.checked)}` : ''} />
        <Figure label="DNS" value={sum.status === 'down' ? '–' : sum.dns === null || sum.dns === undefined ? (sum.status === 'none' ? '–' : 'keine Antwort') : sum.dns < 1 ? 'unter 1 ms' : ms(sum.dns)}
          tone={sum.status === 'warn' && sum.dns === null ? 'warn-text' : ''} sub="Namensauflösung" />
        <Figure label="Verfügbarkeit, 30 Tage" value={availability(u.d30)} tone={u.d30 !== null && u.d30 < 99.5 ? (u.d30 < 98 ? 'err-text' : 'warn-text') : ''}
          sub={out30.count ? `${out30.count} ${out30.count === 1 ? 'Ausfall' : 'Ausfälle'}, zusammen ${minutesText(out30.minutes)}` : 'keine Ausfälle'} />
        <Figure label="Öffentliche IP" value={<span className="mono wan-ip">{data.ip.current || '–'}</span>} sub={data.ip.since ? `seit ${dateTime(data.ip.since)}` : ''} />
      </div>

      {data.last?.targets && (
        <div className="row wrap wan-targets-live">
          {data.last.targets.map((t) => (
            <span key={t.host} className="wan-target"><span className={`dot ${t.up ? 'up' : 'down'}`} /><span className="mono">{t.host}</span> {t.up ? ms(t.latency) : 'keine Antwort'}</span>
          ))}
          <div className="spacer" />
          <button className="btn sm" onClick={checkNow} disabled={checking}><RefreshCw size={14} className={checking ? 'spin' : ''} /> Jetzt prüfen</button>
        </div>
      )}

      <div className="row wrap" style={{ justifyContent: 'flex-end' }}>
        <div className="seg" role="group" aria-label="Zeitraum">
          {RANGES.map(([k, l]) => <button key={k} className={range === k ? 'on' : ''} onClick={() => setRange(k)}>{l}</button>)}
        </div>
      </div>
      <div className="grid grid-2">
        <MetricChart title="Antwortzeit" timeframe={range} data={series} format={ms}
          series={[{ key: 'latency', name: 'Ping', color: C[0] }, { key: 'dns', name: 'DNS', color: C[3] }]} />
        <MetricChart title="Verfügbarkeit" timeframe={range} data={series} domain={[0, 100]} format={percent}
          series={[{ key: 'uptime', name: 'Erreichbar', color: C[1] }]} />
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <h2>Ausfälle</h2>
            {data.outages.length > 0 && <span className="badge">{data.outages.length}</span>}
          </div>
          {data.outages.length ? (
            <div className="table-wrap">
              <table className="table wan-table">
                <thead><tr><th>Beginn</th><th>Dauer</th><th>Ursache</th></tr></thead>
                <tbody>
                  {data.outages.map((o) => (
                    <tr key={o.id} className={o.end ? '' : 'wan-open'}>
                      <td>{dayTime(o.start)}</td>
                      <td>{o.end ? span(o.start, o.end) : <span className="err-text">läuft seit {span(o.start)}</span>}</td>
                      <td className="faint">{o.reasonText || '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="card-body faint">{data.since ? `Kein Ausfall seit Beginn der Messung am ${dateTime(data.since)}.` : 'Noch keine Messung.'}</div>
          )}
        </div>

        <div className="card">
          <div className="card-head"><h2>Öffentliche IP-Adressen</h2></div>
          {data.ip.history.length ? (
            <div className="table-wrap">
              <table className="table wan-table">
                <thead><tr><th>Adresse</th><th>Von</th><th>Zuletzt gesehen</th></tr></thead>
                <tbody>
                  {data.ip.history.map((h, i) => (
                    <tr key={`${h.ip}${h.first_seen}`}>
                      <td className="mono">{h.ip}</td>
                      <td>{dateTime(h.first_seen)}</td>
                      <td>{i === 0 ? 'aktuell' : dateTime(h.last_seen)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <div className="card-body faint">Noch keine Adresse bekannt.</div>}
          <div className="card-body"><span className="hint">Eine Änderung meldet Nexus, wenn unter Einstellungen → Meldungen „Öffentliche IP“ an ist.</span></div>
        </div>
      </div>

      <Speed data={data} onChanged={load} />

      {canEdit('network') && (
        <div className="card">
          <div className="card-head"><h2>Prüfung</h2></div>
          <div className="card-body stack">
            <Settings key={data.settings.targets.join()} data={data} onSaved={load} />
            <span className="hint">Jede Minute werden die Ziele angepingt. Antwortet keins, pingt Nexus den Router, um zu unterscheiden, ob die Leitung oder das Heimnetz gestört ist. Ab zwei Minuten ohne Internet kommt eine Meldung, wenn „Internet“ unter Einstellungen → Meldungen an ist.</span>
          </div>
        </div>
      )}
    </div>
  );
}
