import { useEffect, useMemo, useState } from 'react';
import { Radar, Download } from 'lucide-react';
import { api } from '../api.js';
import { toast } from './ui.jsx';
import { loadProfiles, versionText } from './SnmpProfiles.jsx';

export function bits(bps) {
  if (bps === null || bps === undefined) return '–';
  const units = ['bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s', 'Tbit/s'];
  let v = bps;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${v.toLocaleString('de-DE', { maximumFractionDigits: v < 10 && i ? 1 : 0 })} ${units[i]}`;
}

export const speed = (s) => (!s ? '–' : s >= 1e9 ? `${s / 1e9} Gbit/s` : s >= 1e6 ? `${s / 1e6} Mbit/s` : `${Math.round(s / 1e3)} kbit/s`);

export function NetworkScan({ subnets, onImported }) {
  const [form, setForm] = useState({ cidr: subnets[0]?.cidr || '', profile: '', community: 'public', version: '2c', snmp: true });
  const [profiles, setProfiles] = useState([]);
  const [scan, setScan] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    loadProfiles().then((list) => { setProfiles(list); if (list.length) setForm((f) => ({ ...f, profile: list[0].id })); });
  }, []);
  useEffect(() => { api.get('/api/scan').then((s) => s && setScan(s)).catch(() => {}); }, []);
  useEffect(() => {
    if (!form.cidr && subnets[0]) setForm((f) => ({ ...f, cidr: subnets[0].cidr }));
  }, [subnets]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!scan || scan.done) return undefined;
    const t = setTimeout(() => api.get('/api/scan').then(setScan).catch(() => {}), 1000);
    return () => clearTimeout(t);
  }, [scan]);

  // preselect new devices once the scan finishes
  useEffect(() => {
    if (scan?.done) setSelected(new Set(scan.results.filter((r) => !r.existing && r.snmp).map((r) => r.ip)));
  }, [scan?.done, scan?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async (e) => {
    e?.preventDefault();
    try {
      setSelected(new Set());
      setScan(await api.post('/api/scan', form));
    } catch (err) {
      toast(err.message, true);
    }
  };

  const results = scan?.results || [];
  const running = scan && !scan.done;
  const toggle = (ip) => setSelected((s) => { const n = new Set(s); if (n.has(ip)) n.delete(ip); else n.add(ip); return n; });
  const allOn = results.length > 0 && results.every((r) => selected.has(r.ip));
  const stats = useMemo(() => ({ snmp: results.filter((r) => r.snmp).length, fresh: results.filter((r) => !r.existing).length }), [results]);

  const importSelected = async () => {
    setImporting(true);
    let n = 0;
    try {
      for (const r of results.filter((x) => selected.has(x.ip))) {
        const monitor = r.snmp ? 'snmp' : 'ping';
        const mon = { monitor };
        if (r.snmp && form.profile) mon.snmp_profile = form.profile;
        else if (r.snmp) Object.assign(mon, { snmp_profile: null, snmp_community: form.community, snmp_version: form.version });
        if (r.existing) {
          await api.put(`/api/net-devices/${r.existing.id}`, mon);
        } else {
          await api.post('/api/net-devices', {
            hostname: r.snmp?.name || r.dns?.split('.')[0] || r.ip,
            ip: r.ip,
            kind: r.kind || '',
            may_be_off: r.kind === 'Drucker',
            location: r.snmp?.location || '',
            notes: r.snmp?.descr || '',
            ...mon,
          });
        }
        n++;
      }
      toast(`${n} ${n === 1 ? 'Gerät' : 'Geräte'} übernommen`);
      onImported?.();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="stack" style={{ gap: 16 }}>
      <form className="card" onSubmit={start}>
        <div className="card-head"><Radar size={16} /><h2>Netzwerkscan</h2></div>
        <div className="card-body">
          <div className="scan-form">
            <label className="field">
              <span>Netz</span>
              <input list="scan-nets" value={form.cidr} placeholder="192.168.1.0/24" onChange={(e) => setForm({ ...form, cidr: e.target.value })} />
              <datalist id="scan-nets">{subnets.map((s) => <option key={s.id} value={s.cidr}>{s.name}</option>)}</datalist>
            </label>
            {profiles.length > 0 && (
              <label className="field">
                <span>SNMP-Zugang</span>
                <select value={form.profile} onChange={(e) => setForm({ ...form, profile: e.target.value })} disabled={!form.snmp}>
                  {profiles.map((p) => <option key={p.id} value={p.id}>{p.name} ({versionText(p.version)})</option>)}
                  <option value="">Community eingeben</option>
                </select>
              </label>
            )}
            {!form.profile && <label className="field">
              <span>SNMP-Community</span>
              <input value={form.community} onChange={(e) => setForm({ ...form, community: e.target.value })} disabled={!form.snmp} />
            </label>}
            {!form.profile && <label className="field">
              <span>SNMP-Version</span>
              <select value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} disabled={!form.snmp}>
                <option value="2c">v2c</option><option value="1">v1</option>
              </select>
            </label>}
            <label className="check" style={{ alignSelf: 'end', paddingBottom: 9 }}>
              <input type="checkbox" checked={form.snmp} onChange={(e) => setForm({ ...form, snmp: e.target.checked })} /> SNMP abfragen
            </label>
            <button className="btn primary" style={{ alignSelf: 'end' }} disabled={running || !form.cidr}><Radar size={15} /> {running ? 'Scan läuft…' : 'Scan starten'}</button>
          </div>
          <div className="hint" style={{ marginTop: 8 }}>Pingt alle Adressen im Netz an und fragt per SNMP Name und Typ ab. Ein /24-Netz dauert etwa 10–20 Sekunden.</div>
          {scan && (
            <div style={{ marginTop: 14 }}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
                <span>{running ? `Scanne ${scan.cidr} …` : `Scan von ${scan.cidr} abgeschlossen`}</span>
                <span className="faint mono">{scan.scanned} / {scan.total}</span>
              </div>
              <div className="bar"><div style={{ width: `${(scan.scanned / Math.max(1, scan.total)) * 100}%` }} /></div>
              {scan.error && <div className="error-box" style={{ marginTop: 10 }}>{scan.error}</div>}
            </div>
          )}
        </div>
      </form>

      {results.length > 0 && (
        <div className="card">
          <div className="card-head wrap">
            <h2>Gefunden</h2>
            <span className="badge">{results.length}</span>
            <span className="badge accent">{stats.snmp} mit SNMP</span>
            <span className="badge">{stats.fresh} neu</span>
            <div className="spacer" />
            <button className="btn primary" disabled={!selected.size || importing || running} onClick={importSelected}>
              <Download size={15} /> {importing ? 'Übernehme…' : `${selected.size} übernehmen`}
            </button>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 30 }}><input aria-label="Alle auswählen" type="checkbox" checked={allOn} onChange={() => setSelected(allOn ? new Set() : new Set(results.map((r) => r.ip)))} /></th>
                  <th>IP-Adresse</th><th>Name</th><th>Typ</th><th>Beschreibung</th><th className="num">Ping</th><th>SNMP</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.ip} className="clickable" onClick={() => toggle(r.ip)}>
                    <td><input aria-label={`${r.ip} auswählen`} type="checkbox" checked={selected.has(r.ip)} onChange={() => toggle(r.ip)} onClick={(e) => e.stopPropagation()} /></td>
                    <td className="mono nowrap">{r.ip}</td>
                    <td>
                      <strong>{r.snmp?.name || r.dns || <span className="faint">–</span>}</strong>
                      {r.existing && <span className="badge" style={{ marginLeft: 8 }}>erfasst als {r.existing.hostname}</span>}
                    </td>
                    <td>{r.kind ? <span className="badge">{r.kind}</span> : <span className="faint">–</span>}</td>
                    <td className="scan-descr" title={r.snmp?.descr || ''}>{r.snmp?.descr || <span className="faint">–</span>}</td>
                    <td className="num mono">{r.ping !== null ? `${r.ping.toLocaleString('de-DE', { maximumFractionDigits: 1 })} ms` : <span className="faint">–</span>}</td>
                    <td>{r.snmp ? <span className="badge ok">ja</span> : <span className="faint">nein</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="card-body hint" style={{ borderTop: '1px solid var(--border)' }}>
            Geräte mit SNMP werden per SNMP überwacht (inkl. Ports), alle anderen per Ping. Bereits erfasste Geräte bekommen nur die Überwachung dazu.
          </div>
        </div>
      )}
      {scan?.done && !results.length && <div className="card empty">Keine Geräte gefunden.</div>}
    </div>
  );
}
