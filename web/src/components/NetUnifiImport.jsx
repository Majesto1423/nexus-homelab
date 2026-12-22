import { useEffect, useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { api } from '../api.js';
import { Modal, toast, useBusy } from './ui.jsx';
import { versionText } from './SnmpProfiles.jsx';

// Devices from UniFi into Netzwerk → Geräte: pick, decide about the ones that are there already, then the server
// asks every device by SNMP (three tries) and ping and sets up the monitoring by the answer, or takes the status in
// UniFi for all of them.

const HOW = {
  snmp: ['ok', 'SNMP'],
  offline: ['warn', 'SNMP, offline'],
  ping: ['', 'Ping'],
  unifi: ['', 'UniFi'],
  none: ['', 'ohne'],
  error: ['err', 'Fehler'],
};

const label = (x) => x.name || x.ip || x.mac;

export default function NetUnifiImport({ onClose, onDone }) {
  const [step, setStep] = useState('load'); // load, pick, ask, run
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [clients, setClients] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [profile, setProfile] = useState('all');
  const [monitor, setMonitor] = useState('auto'); // auto: SNMP, ping or UniFi by what answers; unifi: UniFi for all
  const [choice, setChoice] = useState({}); // mac -> 'skip' | 'duplicate' | 'update:<id>'
  const [job, setJob] = useState(null);
  const [busy, once] = useBusy();

  const load = () => {
    setStep('load');
    setError('');
    api.get('/api/net-devices/unifi').then((d) => {
      setData(d);
      // new UniFi devices are chosen from the start; clients and documented ones on request
      setSelected(new Set(d.items.filter((x) => !x.client && !x.existing.length).map((x) => x.mac)));
      setStep('pick');
    }).catch((e) => { setError(e.message); setStep('pick'); });
  };

  // an import that is still running when the dialog opens again
  useEffect(() => {
    api.get('/api/net-devices/unifi/import').then((j) => {
      if (j && !j.done) { setJob(j); setStep('run'); } else load();
    }).catch(load);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'run' || !job || job.done) return undefined;
    const t = setTimeout(() => api.get('/api/net-devices/unifi/import').then((j) => j && setJob(j)).catch(() => {}), 1000);
    return () => clearTimeout(t);
  }, [step, job]);
  useEffect(() => { if (job?.done) onDone?.(); }, [job?.done]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = data?.items || [];
  const list = useMemo(() => items.filter((x) => clients || !x.client), [items, clients]);
  const chosen = list.filter((x) => selected.has(x.mac));
  const twins = chosen.filter((x) => x.existing.length);
  const allOn = list.length > 0 && chosen.length === list.length;
  const toggle = (mac) => setSelected((s) => { const n = new Set(s); if (n.has(mac)) n.delete(mac); else n.add(mac); return n; });
  const choiceOf = (x) => choice[x.mac] || 'skip';
  const setAll = (kind) => setChoice((c) => ({ ...c, ...Object.fromEntries(twins.map((x) => [x.mac, kind === 'update' ? `update:${x.existing[0].id}` : kind])) }));

  const start = once(async () => {
    const payload = chosen.map((x) => {
      if (!x.existing.length) return { mac: x.mac, action: 'create' };
      const c = choiceOf(x);
      if (c === 'skip') return null;
      if (c === 'duplicate') return { mac: x.mac, action: 'duplicate' };
      return { mac: x.mac, action: 'update', target: Number(c.split(':')[1]) };
    }).filter(Boolean);
    if (!payload.length) { toast('Nichts zu tun: alle ausgewählten Geräte werden übersprungen'); return; }
    try {
      setJob(await api.post('/api/net-devices/unifi/import', { items: payload, profile, monitor }));
      setStep('run');
    } catch (e) {
      toast(e.message, true);
    }
  });
  const next = (e) => (twins.length ? setStep('ask') : start(e));

  const running = step === 'run' && job && !job.done;
  const profiles = data?.profiles || [];

  let body;
  let footer;
  if (step === 'load') {
    body = <div className="center-screen" style={{ minHeight: 160 }}><div className="spinner" /></div>;
  } else if (step === 'pick') {
    body = error ? <div className="error-box">{error}</div> : (
      <>
        <div className="ui-import-opts">
          <label className="field">
            <span>Überwachung</span>
            <select value={monitor} onChange={(e) => setMonitor(e.target.value)}>
              <option value="auto">Automatisch: SNMP, Ping oder UniFi</option>
              <option value="unifi">Für alle der Status aus UniFi</option>
            </select>
          </label>
          <label className="field">
            <span>SNMP-Zugang</span>
            <select value={profile} onChange={(e) => setProfile(e.target.value)} disabled={!profiles.length || monitor === 'unifi'}>
              {profiles.length > 1 && <option value="all">Alle Zugänge der Reihe nach</option>}
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name} ({versionText(p.version)})</option>)}
              {!profiles.length && <option value="all">Kein Zugang hinterlegt</option>}
            </select>
          </label>
          <label className="check"><input type="checkbox" checked={clients} onChange={(e) => setClients(e.target.checked)} /> Auch Clients zeigen</label>
        </div>
        <div className="hint">
          {monitor === 'unifi'
            ? 'Nexus fragt die Geräte nicht selbst, sondern UniFi, ob sie verbunden sind. Das geht auch hinter einer Firewall, die Ping und SNMP sperrt, zeigt aber keine Antwortzeit und keine Messwerte.'
            : profiles.length
              ? 'Jedes Gerät wird bis zu drei Mal per SNMP gefragt. Antwortet es, wird es per SNMP überwacht, sonst per Ping. Antwortet es auch auf Ping nicht, gilt der Status aus UniFi. Geräte, die UniFi als offline meldet, bekommen erst einmal SNMP.'
              : 'Unter „SNMP-Zugänge“ ist noch nichts hinterlegt. Die Geräte werden deshalb per Ping überwacht, und wer auf Ping nicht antwortet, über den Status aus UniFi.'}
        </div>
        {data.errors?.map((e) => <div key={e.plan} className="error-box">{e.name} ist gerade nicht erreichbar: {e.error}</div>)}
        {!list.length ? <div className="empty">UniFi meldet keine Geräte.</div> : (
          <div className="table-wrap ui-import-table">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 30 }}><input type="checkbox" aria-label="Alle auswählen" checked={allOn} onChange={() => setSelected(allOn ? new Set() : new Set(list.map((x) => x.mac)))} /></th>
                  <th>Gerät</th><th>IP-Adresse</th><th>MAC-Adresse</th><th>Status</th>
                </tr>
              </thead>
              <tbody>
                {list.map((x) => (
                  <tr key={x.mac} className="clickable" onClick={() => toggle(x.mac)}>
                    <td><input type="checkbox" aria-label={`${label(x)} auswählen`} checked={selected.has(x.mac)} onChange={() => toggle(x.mac)} onClick={(e) => e.stopPropagation()} /></td>
                    <td>
                      <strong>{label(x)}</strong>
                      <div className="faint">{[x.client ? (x.wired ? 'Client, Kabel' : 'Client, WLAN') : x.kind, x.model, data.several && x.planName].filter(Boolean).join(' · ')}</div>
                      {x.existing.length > 0 && <div className="warn-text">Schon erfasst als {x.existing.map((e) => `„${e.hostname}“`).join(', ')}</div>}
                    </td>
                    <td className="mono nowrap">{x.ip || <span className="faint">–</span>}</td>
                    <td className="mono nowrap">{x.mac}</td>
                    <td>{x.online ? <span className="badge ok">online</span> : <span className="badge warn">offline</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>
    );
    footer = (
      <>
        <button className="btn" onClick={onClose}>Abbrechen</button>
        {error ? <button className="btn primary" onClick={load}>Erneut laden</button> : (
          <button className="btn primary" disabled={busy || !chosen.length} onClick={next}>
            <Download size={15} /> {twins.length ? 'Weiter' : `${chosen.length} übernehmen`}
          </button>
        )}
      </>
    );
  } else if (step === 'ask') {
    body = (
      <>
        <p style={{ marginTop: 0 }}>
          {twins.length === 1 ? 'Ein Gerät mit dieser MAC-Adresse ist schon erfasst.' : `${twins.length} Geräte mit diesen MAC-Adressen sind schon erfasst.`} Was soll damit passieren?
        </p>
        <div className="ui-import-all">
          <span className="faint">Für alle:</span>
          <button className="btn sm" onClick={() => setAll('skip')}>Überspringen</button>
          <button className="btn sm" onClick={() => setAll('update')}>Vorhandenes aktualisieren</button>
          <button className="btn sm" onClick={() => setAll('duplicate')}>Zusätzlich anlegen</button>
        </div>
        <div className="table-wrap ui-import-table">
          <table className="table">
            <thead><tr><th>Aus UniFi</th><th>Schon erfasst</th><th>Was passiert</th></tr></thead>
            <tbody>
              {twins.map((x) => (
                <tr key={x.mac}>
                  <td><strong>{label(x)}</strong><div className="mono faint">{x.ip || '–'} · {x.mac}</div></td>
                  <td>{x.existing.map((e) => <div key={e.id}>{e.hostname} <span className="mono faint">{e.ip || ''}</span></div>)}</td>
                  <td>
                    <select value={choiceOf(x)} aria-label={`Was mit ${label(x)} passiert`} onChange={(e) => setChoice((c) => ({ ...c, [x.mac]: e.target.value }))}>
                      <option value="skip">Überspringen</option>
                      {x.existing.map((e) => <option key={e.id} value={`update:${e.id}`}>„{e.hostname}“ aktualisieren</option>)}
                      <option value="duplicate">Zusätzlich anlegen</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="hint">Beim Aktualisieren bekommt das vorhandene Gerät die IP-Adresse aus UniFi und die neue Überwachung. Name, Standort und Notizen bleiben.</div>
      </>
    );
    footer = (
      <>
        <button className="btn" onClick={() => setStep('pick')}>Zurück</button>
        <button className="btn primary" onClick={start} disabled={busy}><Download size={15} /> Übernehmen</button>
      </>
    );
  } else {
    const results = job?.results || [];
    const counts = results.reduce((c, r) => ({ ...c, [r.how]: (c[r.how] || 0) + 1 }), {});
    body = (
      <>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
          <span>{running ? 'Geräte werden gefragt und angelegt …' : 'Fertig'}</span>
          <span className="faint mono">{job?.finished || 0} / {job?.total || 0}</span>
        </div>
        <div className="bar"><div style={{ width: `${((job?.finished || 0) / Math.max(1, job?.total || 0)) * 100}%` }} /></div>
        {job?.error && <div className="error-box" style={{ marginTop: 10 }}>{job.error}</div>}
        {!running && results.length > 0 && (
          <p className="faint" style={{ marginBottom: 0 }}>
            {[counts.snmp && `${counts.snmp} per SNMP`, counts.offline && `${counts.offline} offline mit SNMP`, counts.ping && `${counts.ping} nur per Ping`,
              counts.unifi && `${counts.unifi} über UniFi`, counts.none && `${counts.none} ohne Überwachung`, counts.error && `${counts.error} nicht übernommen`].filter(Boolean).join(' · ')}
          </p>
        )}
        {results.length > 0 && (
          <div className="table-wrap ui-import-table" style={{ marginTop: 12 }}>
            <table className="table">
              <thead><tr><th>Gerät</th><th>Überwachung</th><th>Ergebnis</th></tr></thead>
              <tbody>
                {[...results].sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true })).map((r) => (
                  <tr key={r.mac}>
                    <td>
                      <strong>{r.hostname || r.name}</strong>
                      <div className="faint">{r.action === 'update' ? 'aktualisiert' : r.action === 'duplicate' ? 'zusätzlich angelegt' : 'neu'}{r.ip ? ` · ${r.ip}` : ''}</div>
                    </td>
                    <td><span className={`badge ${HOW[r.how]?.[0] || ''}`}>{HOW[r.how]?.[1] || r.how}</span></td>
                    <td className={r.how === 'error' ? 'err-text' : ''}>{r.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>
    );
    footer = <button className="btn primary" onClick={onClose}>{running ? 'Im Hintergrund weiterlaufen lassen' : 'Schließen'}</button>;
  }

  return <Modal title="Geräte aus UniFi übernehmen" wide onClose={onClose} asks={step === 'ask'} footer={footer}>{body}</Modal>;
}
