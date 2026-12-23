import { Fragment, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Bell, BellOff, CheckCircle2, CircleHelp, Pencil, Power, RefreshCw, Wrench } from 'lucide-react';
import { canEdit } from '../access.js';
import { wakeDevice } from '../components/NetTools.jsx';
import { api } from '../api.js';
import { PageSkeleton, toast, usePoll, usePolled } from '../components/ui.jsx';
import MetricChart, { SERIES_COLORS as C } from '../components/MetricChart.jsx';
import PrinterPanel from '../components/PrinterPanel.jsx';
import Related from '../components/Related.jsx';
import NetDeviceEditor, { useSwitches } from '../components/NetDeviceEditor.jsx';
import { KIND_ICONS, availability, dotOf, monitored, ms, percent, stateOf, statusText } from '../components/NetDevices.jsx';
import { bits, speed } from '../components/NetMonitor.jsx';
import { versionText } from '../components/SnmpProfiles.jsx';
import { bytes, dateTime, duration, relative } from '../format.js';
import { whenText, windowText } from './Services.jsx';

const RANGES = [['day', '24 Stunden'], ['week', '7 Tage'], ['month', '30 Tage'], ['quarter', '90 Tage']];
const degrees = (v) => `${Math.round(v)} °C`;

function Figure({ label, value, sub, tone }) {
  return (
    <div className="nd-fig">
      <span className="nd-label">{label}</span>
      <strong className={tone || ''}>{value}</strong>
      {sub && <small>{sub}</small>}
    </div>
  );
}

// bridges, VLANs and tunnels only mirror traffic of real ports
const VIRTUAL = /^(ifb|br|switch|vlan|bond|veth|docker|virbr|tun|tap|wg|lo|dummy)|\./i;

function Ports({ d, range, onWatched }) {
  const [all, setAll] = useState(false);
  const [onlyUp, setOnlyUp] = useState(false);
  const [picked, setPicked] = useState(null);
  const [traffic, setTraffic] = useState(null);
  const ports = d.ports_list;
  const watched = new Set(d.port_watch);
  const real = ports.filter((p) => p.physical && !VIRTUAL.test(p.name));
  const shown = (all || !real.length ? ports : real).filter((p) => !onlyUp || p.oper === 'up');
  // without a choice: the busiest port, usually the uplink
  const busiest = useMemo(() => [...(real.length ? real : ports)].sort((a, b) => ((b.inRate || 0) + (b.outRate || 0)) - ((a.inRate || 0) + (a.outRate || 0)))[0]?.index, [d.id, ports.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const index = picked ?? busiest;
  const port = ports.find((p) => p.index === index);

  usePoll((signal) => {
    if (index !== undefined) api.get(`/api/net-devices/${d.id}/ports/${index}/traffic?range=${range}`, signal).then(setTraffic).catch(() => {});
  }, 60000, [d.id, index, range]);

  const watch = async (p) => {
    const on = !watched.has(p.name);
    try {
      onWatched((await api.put(`/api/net-devices/${d.id}/port-watch`, { port: p.name, on })).port_watch);
      toast(on ? `${p.name} wird überwacht: Verbindung, Geschwindigkeit und Fehler` : `${p.name} wird nicht mehr überwacht`);
    } catch (e) {
      toast(e.message, true);
    }
  };

  if (!ports.length) return <div className="card empty">Noch keine Portdaten. Sie kommen mit der ersten erfolgreichen SNMP-Abfrage.</div>;
  return (
    <>
      {port && (
        <MetricChart title={`Durchsatz · ${port.name}${port.alias && port.alias !== port.name ? ` (${port.alias})` : ''}`} timeframe={range} data={traffic || []} format={(v) => bits(v)}
          series={[{ key: 'in', name: 'Eingang', color: C[0] }, { key: 'out', name: 'Ausgang', color: C[1] }]} />
      )}
      <div className="card">
        <div className="card-head nd-ports-head">
          <h2>Ports</h2>
          <span className="faint">{real.filter((p) => p.oper === 'up').length} von {real.length} verbunden</span>
          <div className="spacer" />
          <label className="check"><input type="checkbox" checked={onlyUp} onChange={(e) => setOnlyUp(e.target.checked)} /> nur verbundene</label>
          {real.length > 0 && real.length < ports.length && <label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> auch virtuelle</label>}
        </div>
        <div className="table-wrap">
          <table className="table nd-ports">
            <thead><tr><th>Port</th><th>Beschreibung</th><th className="num">Geschwindigkeit</th><th className="num">Eingang</th><th className="num">Ausgang</th><th className="num">Fehler</th><th>Meldung</th></tr></thead>
            <tbody>
              {shown.map((p) => {
                const errors = (p.inErrors || 0) + (p.outErrors || 0);
                const on = watched.has(p.name);
                return (
                  <tr key={p.index} className={`clickable ${p.oper !== 'up' ? 'port-off' : ''} ${p.index === index ? 'sel' : ''}`} onClick={() => setPicked(p.index)}>
                    <td className="nowrap">
                      <span className={`dot ${p.admin === 'down' ? '' : p.oper === 'up' ? 'up' : on ? 'down' : ''}`} style={{ marginRight: 8 }} />
                      <button className="nd-port mono" onClick={() => setPicked(p.index)} title="Verlauf anzeigen">{p.name}</button>
                    </td>
                    <td>{p.alias && p.alias !== p.name ? p.alias : p.descr !== p.name ? <span className="faint">{p.descr}</span> : ''}</td>
                    <td className="num">{p.oper === 'up' ? speed(p.speed) : p.admin === 'down' ? 'abgeschaltet' : 'kein Link'}</td>
                    <td className="num">{p.oper === 'up' ? bits(p.inRate) : ''}</td>
                    <td className="num">{p.oper === 'up' ? bits(p.outRate) : ''}</td>
                    <td className="num">{errors ? errors.toLocaleString('de-DE') : '0'}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <button className={`btn sm icon ${on ? '' : 'ghost'}`} aria-pressed={on} onClick={() => watch(p)}
                        title={on ? 'Wird gemeldet, wenn Verbindung, Geschwindigkeit oder Fehler auffallen' : 'Diesen Port überwachen'} aria-label={`${p.name} überwachen`}>
                        {on ? <Bell size={14} /> : <BellOff size={14} />}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!shown.length && <div className="empty">Keine Ports für diesen Filter.</div>}
        </div>
      </div>
    </>
  );
}

export default function NetworkDevice() {
  const { id } = useParams();
  return <Device key={id} id={id} />;
}

function Device({ id }) {
  const navigate = useNavigate();
  const switches = useSwitches();
  const { data: d, setData: setD, error, reload: load } = usePolled((signal) => api.get(`/api/net-devices/${id}`, signal), 30000);
  const [stats, setStats] = useState(null);
  const [range, setRange] = useState('day');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [waking, setWaking] = useState(null); // seconds since the wake-up packet, null when not waiting

  const loadStats = (signal) => api.get(`/api/net-devices/${id}/stats?range=${range}`, signal).then(setStats).catch(() => {});
  usePoll(loadStats, 60000, [range]);

  if (!d) return <PageSkeleton error={error} onRetry={load}><Link className="btn sm" to="/network">Zurück zum Netzwerk</Link></PageSkeleton>;

  const Icon = KIND_ICONS[d.kind] || CircleHelp;
  const state = stateOf(d);
  const on = monitored(d);
  const snmp = d.monitor === 'snmp';
  const viaUnifi = d.monitor === 'unifi';
  const uni = d.unifi;
  // the controller did not answer at the last check: the status shown is the one from before
  const stale = viaUnifi && d.last_error && d.status !== 'down';
  const { live, info, effective_limits: limits } = d;
  const series = stats?.series || [];
  const has = (k) => series.some((x) => x[k] !== null);
  const tone = (v, k) => (limits[k] && v !== null && v >= limits[k] ? 'warn-text' : '');
  const uptime = stats?.uptime;
  const limitText = [['cpu', 'CPU', '%', 'ab'], ['mem', 'RAM', '%', 'ab'], ['temp', 'Temperatur', '°C', 'ab'], ['toner', 'Toner und Tinte', '%', 'unter']]
    .filter(([k]) => limits[k] && (k === 'toner' ? d.printer : !d.printer || live?.[k] != null)).map(([k, l, u, w]) => `${l} ${w} ${limits[k]} ${u}`).join(', ');

  const check = async () => {
    setBusy(true);
    try {
      setD(await api.post(`/api/net-devices/${d.id}/check`));
      await loadStats();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  const wakeUp = async () => {
    setWaking(0);
    try {
      const r = await wakeDevice(d, setWaking);
      if (r.awake) load();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setWaking(null);
    }
  };

  const facts = [
    ['IP-Adresse', d.ip && <span className="mono">{d.ip}</span>],
    ['MAC-Adresse', d.mac && <span className="mono">{d.mac}</span>],
    ['VLAN', d.vlan],
    ['Standort', d.location || info?.location],
    ['Angeschlossen an', switches.label(d)],
    ['Dienste', d.ports && <span className="mono">{d.ports}</span>],
    ['Überwachung', !on ? 'keine' : snmp ? `Ping und ${versionText(d.access.version)}${d.access.name ? ` (${d.access.name})` : ''}`
      : viaUnifi ? `Status aus UniFi${uni?.controller ? ` (${uni.controller})` : ''}` : 'Ping'],
    ['Verbunden über', uni?.via && [uni.via, uni.essid && `WLAN „${uni.essid}“`, uni.signal != null && `${uni.signal} dBm`].filter(Boolean).join(' · ')],
    ['Modell', uni?.model],
    ['Firmware', uni?.version],
    ['Meldungen', on && (d.notify === 0 ? 'aus' : snmp && limitText ? `${d.may_be_off ? '' : 'bei Ausfall; '}${limitText}` : d.may_be_off ? 'nicht bei Ausfall' : 'bei Ausfall')],
    ['Benachrichtigt', on && d.notify !== 0 && d.group_names.length > 0 && `${d.group_names.length > 1 ? 'Gruppen' : 'Gruppe'} ${d.group_names.join(', ')}`],
    ['Wartungsfenster', on && d.maintenance.length > 0 && <div className="maint-list">{d.maintenance.map((w, i) => <span key={i}>{windowText(w)}</span>)}</div>],
    ['Seriennummer', d.printer?.serial && <span className="mono">{d.printer.serial}</span>],
    ['SNMP-Name', info?.name !== d.hostname && info?.name],
    ['System', info?.descr],
    ['Kontakt', info?.contact],
    ['Notizen', d.notes && <span style={{ whiteSpace: 'pre-wrap' }}>{d.notes}</span>],
    ['Letzte Prüfung', on && d.last_check && dateTime(d.last_check)],
  ].filter(([, x]) => x !== null && x !== undefined && x !== false && x !== '');

  return (
    <>
      <div className="page-head">
        <Link to="/network" className="btn icon ghost" aria-label="Zurück zum Netzwerk"><ArrowLeft size={18} /></Link>
        <Icon size={26} className="nd-icon" />
        <div style={{ minWidth: 0 }}>
          <h1>{d.hostname}</h1>
          <div className="sub row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="row nowrap" style={{ gap: 7 }}><span className={`dot ${dotOf(d)}`} />{statusText(d)}</span>
            <span>{d.kind || 'Gerät'}</span>
            {d.ip && <span className="mono faint">{d.ip}</span>}
          </div>
        </div>
        <div className="spacer" />
        <div className="btn-group">
          {d.mac && d.status !== 'up' && canEdit('network') && (
            <button className="btn" onClick={wakeUp} disabled={waking !== null}><Power size={15} /> {waking !== null ? `Wecke … ${waking ? `${waking} s` : ''}` : 'Aufwecken'}</button>
          )}
          {on && <button className="btn" onClick={check} disabled={busy}><RefreshCw size={15} className={busy ? 'spin' : ''} /> Prüfen</button>}
          <button className="btn" onClick={() => setEditing(true)}><Pencil size={15} /> Bearbeiten</button>
        </div>
      </div>

      {d.in_maintenance && <div className="info-box svc-banner warn"><Wrench size={16} /> Wartungsfenster bis {whenText(d.in_maintenance.end)}: keine automatische Prüfung, keine Meldungen.</div>}
      {!d.in_maintenance && state === 'down' && <div className="error-box svc-banner"><AlertTriangle size={16} /> Nicht erreichbar{d.last_change ? ` seit ${dateTime(d.last_change)}` : ''}. {d.last_error}</div>}
      {!d.in_maintenance && state === 'down' && d.behind?.length > 0 && (
        <div className="info-box svc-banner">
          <CircleHelp size={16} />
          <span>
            Liegt hinter{' '}
            {d.behind.map((b, i) => (
              <Fragment key={b.key}>
                {i > 0 && (i === d.behind.length - 1 ? ' und ' : ', ')}
                {/^dev:\d+$/.test(b.key) ? <Link to={`/network/${b.key.slice(4)}`}>{b.name}</Link> : b.name}
              </Fragment>
            ))}
            {d.behind.length > 1 ? ', die' : ', das'} ebenfalls nicht erreichbar {d.behind.length > 1 ? 'sind' : 'ist'}. Deshalb kam für dieses Gerät keine eigene Meldung.
          </span>
        </div>
      )}
      {!d.in_maintenance && stale && <div className="info-box svc-banner warn"><AlertTriangle size={16} /> {d.last_error}. Der Status ist von {d.last_check ? dateTime(d.last_check) : 'vorher'}.</div>}
      {!d.in_maintenance && d.status === 'warn' && <div className="info-box svc-banner warn"><AlertTriangle size={16} /> Das Gerät ist erreichbar, liefert aber keine Messwerte. {d.last_error}</div>}

      {!on ? (
        <div className="card card-pad stack" style={{ marginBottom: 16 }}>
          <span className="muted">Dieses Gerät wird nicht überwacht. Mit Ping siehst du Verfügbarkeit und Antwortzeit, mit SNMP auch Ports, CPU, RAM und Temperatur.</span>
          <div><button className="btn" onClick={() => setEditing(true)}>Überwachung einrichten</button></div>
        </div>
      ) : (
        <div className="stack" style={{ gap: 16, marginBottom: 16 }}>
          <div className="card nd-figs">
            {viaUnifi ? (
              <Figure label="Laut UniFi" value={state === 'unknown' ? '–' : state === 'up' ? 'verbunden' : 'getrennt'} sub={d.last_check ? `geprüft ${relative(d.last_check)}` : 'noch nicht geprüft'} />
            ) : <Figure label="Antwortzeit" value={state === 'up' ? ms(d.latency) : '–'} sub={d.last_check ? `geprüft ${relative(d.last_check)}` : 'noch nicht geprüft'} />}
            <Figure label="Verfügbarkeit, 24 Stunden" value={availability(uptime?.d1)} tone={!d.may_be_off && uptime?.d1 < 99 ? (uptime.d1 < 90 ? 'err-text' : 'warn-text') : ''}
              sub={uptime ? `30 Tage ${availability(uptime.d30)}` : ''} />
            {snmp && (!d.printer || live?.cpu != null) && <Figure label="CPU" value={percent(live?.cpu)} tone={tone(live?.cpu ?? null, 'cpu')} />}
            {snmp && (!d.printer || live?.mem != null) && <Figure label="RAM" value={percent(live?.mem)} tone={tone(live?.mem ?? null, 'mem')} sub={live && info?.memTotal ? `${bytes(info.memUsed)} von ${bytes(info.memTotal)}` : ''} />}
            {snmp && live?.temp != null && <Figure label="Temperatur" value={degrees(live.temp)} tone={tone(live.temp, 'temp')} sub={info.fans?.length ? `Lüfter ${info.fans[0].value.toLocaleString('de-DE')} U/min` : 'wärmster Sensor'} />}
            {snmp && live?.uptime != null && <Figure label="Läuft seit" value={duration(live.uptime / 100)} />}
          </div>

          {d.printer && <PrinterPanel printer={d.printer} limit={limits.toner} live={!!live} />}

          <div className="row wrap" style={{ justifyContent: 'flex-end' }}>
            <div className="seg" role="group" aria-label="Zeitraum">
              {RANGES.map(([k, l]) => <button key={k} className={range === k ? 'on' : ''} onClick={() => setRange(k)}>{l}</button>)}
            </div>
          </div>
          <div className="grid grid-2">
            {!viaUnifi && <MetricChart title="Antwortzeit" timeframe={range} data={series} format={ms} series={[{ key: 'latency', name: 'Ping', color: C[0] }]} />}
            <MetricChart title="Verfügbarkeit" timeframe={range} data={series} domain={[0, 100]} format={percent} series={[{ key: 'uptime', name: 'Erreichbar', color: C[1] }]} />
            {(has('cpu') || has('mem')) && (
              <MetricChart title="CPU und RAM" timeframe={range} data={series} domain={[0, 100]} format={percent}
                series={[has('cpu') && { key: 'cpu', name: 'CPU', color: C[0] }, has('mem') && { key: 'mem', name: 'RAM', color: C[2] }].filter(Boolean)} />
            )}
            {has('temp') && <MetricChart title="Temperatur" timeframe={range} data={series} format={degrees} series={[{ key: 'temp', name: 'Wärmster Sensor', color: C[2] }]} />}
          </div>
          {snmp && <Ports d={d} range={range} onWatched={(list) => setD((x) => ({ ...x, port_watch: list }))} />}
        </div>
      )}

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head"><h2>Angaben</h2></div>
          <div className="card-body"><dl className="kv nd-facts">{facts.map(([k, x]) => <Fragment key={k}><dt>{k}</dt><dd>{x}</dd></Fragment>)}</dl></div>
        </div>
        {on && (
          <div className="card">
            <div className="card-head"><h2>Letzte Meldungen</h2></div>
            {!d.alerts.length ? <div className="empty dash-calm"><CheckCircle2 size={26} /><div>Keine Meldungen zu diesem Gerät.</div></div> : (
              <div className="dash-list nd-alerts">
                {d.alerts.map((a) => (
                  <div key={a.id} className="dash-row">
                    <span className={`dot ${a.level === 'error' ? 'down' : a.level === 'ok' ? 'up' : 'warn'}`} />
                    <span className="nd-alert">{a.message.replace(`"${d.hostname}"`, '').replace(/^: /, '').trim()}</span>
                    <span className="dash-row-side faint">{dateTime(a.ts)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {snmp && live && (info.temps?.length > 1 || info.fans?.length > 1) && (
          <div className="card">
            <div className="card-head"><h2>Sensoren</h2></div>
            <div className="card-body"><dl className="kv nd-facts">
              {info.temps.map((t, i) => <Fragment key={`t${i}`}><dt>{t.name}</dt><dd>{t.value.toLocaleString('de-DE')} °C</dd></Fragment>)}
              {info.fans.map((f, i) => <Fragment key={`f${i}`}><dt>{f.name}</dt><dd>{f.value.toLocaleString('de-DE')} U/min</dd></Fragment>)}
            </dl></div>
          </div>
        )}
        <Related type="netdevice" id={d.id} />
      </div>

      {editing && (
        <NetDeviceEditor device={d} onClose={() => setEditing(false)} onDeleted={() => navigate('/network')}
          onSaved={() => { setEditing(false); load(); setTimeout(() => { load(); loadStats(); }, 2500); }} />
      )}
    </>
  );
}
