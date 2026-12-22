import { useMemo, useState } from 'react';
import { EyeOff, Plus, RefreshCw, Undo2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { PageSkeleton, toast } from './ui.jsx';
import { ipToNumber, relative } from '../format.js';

const DAY = 86400000;
// Proxmox gives its guests addresses from this range
const kindOf = (n) => (n.mac.startsWith('bc:24:11') ? 'VM' : '');
const nameOf = (n) => n.name?.split('.')[0] || '';

// devices the router knows but the documentation doesn't
export default function NetNeighbors({ data, error, onRetry, onData, onAdd, onImported }) {
  const [ignored, setIgnored] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [monitor, setMonitor] = useState('none');
  const [busy, setBusy] = useState(false);

  const items = data?.items || [];
  const list = useMemo(() => items.filter((n) => !!n.ignored === ignored)
    .sort((a, b) => Number(b.first_seen > Date.now() - DAY) - Number(a.first_seen > Date.now() - DAY) || (ipToNumber(a.ip) ?? 0) - (ipToNumber(b.ip) ?? 0)), [items, ignored]);
  const ignoredCount = items.filter((n) => n.ignored).length;
  const chosen = list.filter((n) => selected.has(n.mac));
  const allOn = list.length > 0 && chosen.length === list.length;
  const toggle = (mac) => setSelected((s) => { const n = new Set(s); if (n.has(mac)) n.delete(mac); else n.add(mac); return n; });

  const act = async (fn) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  const reload = async () => onData(await api.get('/api/net-neighbors'));
  const scan = () => act(async () => onData(await api.post('/api/net-neighbors/scan')));
  const ignore = (macs, on) => act(async () => {
    await api.post('/api/net-neighbors/ignore', { macs, ignored: on });
    setSelected(new Set());
    await reload();
  });
  const add = () => act(async () => {
    let n = 0;
    try {
      for (const x of chosen) {
        await api.post('/api/net-devices', { hostname: nameOf(x) || x.ip, ip: x.ip, mac: x.mac, kind: kindOf(x), monitor, notify: monitor !== 'none' });
        n += 1;
      }
    } finally {
      setSelected(new Set());
      if (n) toast(`${n} ${n === 1 ? 'Gerät' : 'Geräte'} übernommen`);
      await reload();
      onImported();
    }
  });

  if (!data) return <PageSkeleton compact error={error} onRetry={onRetry} />;
  if (!data.available) {
    return <div className="card empty">Dafür braucht Nexus ein Gerät mit SNMP, am besten deinen Router: Er kennt alle Geräte im Netz. Lege ihn unter „Geräte“ mit der Überwachung „Ping und SNMP“ an.</div>;
  }
  const { status } = data;

  return (
    <div className="card">
      <div className="card-head net-new-head">
        <div className="net-new-title">
          <h2>{ignored ? 'Ignorierte Geräte' : 'Neu im Netz'}</h2>
          <span className="faint">
            {status.ts ? `Quelle: ${status.sources.join(', ')} · gelesen ${relative(status.ts)}, alle 5 Minuten` : 'Die erste Abfrage läuft gleich.'}
          </span>
        </div>
        <div className="spacer" />
        {(ignoredCount > 0 || ignored) && (
          <button className="btn ghost" onClick={() => { setIgnored(!ignored); setSelected(new Set()); }}>{ignored ? 'Zurück zu den neuen' : `Ignorierte (${ignoredCount})`}</button>
        )}
        <button className="btn" onClick={scan} disabled={busy}><RefreshCw size={15} /> Jetzt lesen</button>
      </div>
      {status.error && <div className="card-body"><div className="error-box">{status.error}</div></div>}
      {chosen.length > 0 && (
        <div className="net-new-bar">
          <strong>{chosen.length} ausgewählt</strong>
          {ignored ? (
            <button className="btn" disabled={busy} onClick={() => ignore(chosen.map((n) => n.mac), false)}><Undo2 size={15} /> Nicht mehr ignorieren</button>
          ) : (
            <>
              <button className="btn primary" disabled={busy} onClick={add}><Plus size={15} /> Übernehmen</button>
              <select value={monitor} onChange={(e) => setMonitor(e.target.value)} aria-label="Überwachung der übernommenen Geräte">
                <option value="none">ohne Überwachung</option>
                <option value="ping">mit Ping-Überwachung</option>
              </select>
              <button className="btn" disabled={busy} onClick={() => ignore(chosen.map((n) => n.mac), true)}><EyeOff size={15} /> Ignorieren</button>
            </>
          )}
        </div>
      )}
      {!list.length ? (
        <div className="empty">
          {ignored ? 'Keine ignorierten Geräte.'
            : status.error || !status.ts ? 'Neue Geräte erscheinen hier, sobald der Router gelesen werden konnte.'
              : 'Alle Geräte, die der Router kennt, sind erfasst.'}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table net-new">
            <thead>
              <tr>
                <th style={{ width: 30 }}><input type="checkbox" aria-label="Alle auswählen" checked={allOn} onChange={() => setSelected(allOn ? new Set() : new Set(list.map((n) => n.mac)))} /></th>
                <th>Gerät</th><th>MAC-Adresse</th><th>Zuerst gesehen</th><th>Zuletzt</th><th aria-label="Aktionen" />
              </tr>
            </thead>
            <tbody>
              {list.map((n) => (
                <tr key={n.mac} className="clickable" onClick={() => toggle(n.mac)}>
                  <td><input type="checkbox" aria-label={`${n.ip} auswählen`} checked={selected.has(n.mac)} onChange={() => toggle(n.mac)} onClick={(e) => e.stopPropagation()} /></td>
                  <td>
                    <div className="net-new-name">
                      <strong className={nameOf(n) ? '' : 'mono'}>{nameOf(n) || n.ip}</strong>
                      {nameOf(n) && <span className="mono faint">{n.ip}</span>}
                      {n.conflict && <span className="warn-text">Adresse gehört laut Doku zu <Link to={`/network/${n.conflict.id}`} onClick={(e) => e.stopPropagation()}>{n.conflict.hostname}</Link></span>}
                    </div>
                  </td>
                  <td>
                    <span className="mono">{n.mac}</span>
                    {n.random && <div className="faint" title="Handys und Laptops erfinden solche Adressen und wechseln sie zum Schutz der Privatsphäre">selbst vergeben, kann wechseln</div>}
                    {kindOf(n) && <div className="faint">Proxmox-Gast</div>}
                  </td>
                  <td className="nowrap">{relative(n.first_seen)}</td>
                  <td className="nowrap">{relative(n.last_seen)}</td>
                  <td className="net-new-actions" onClick={(e) => e.stopPropagation()}>
                    {ignored
                      ? <button className="btn sm" disabled={busy} onClick={() => ignore([n.mac], false)}>Zurückholen</button>
                      : (
                        <>
                          <button className="btn sm" onClick={() => onAdd({ hostname: nameOf(n), ip: n.ip, mac: n.mac, kind: kindOf(n), monitor: 'none' })}><Plus size={14} /> Erfassen</button>
                          <button className="btn sm icon ghost" title="Ignorieren" aria-label={`${n.ip} ignorieren`} disabled={busy} onClick={() => ignore([n.mac], true)}><EyeOff size={14} /></button>
                        </>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
