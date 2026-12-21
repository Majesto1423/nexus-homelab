import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { bytes, duration, relative } from '../format.js';
import { Skeleton, toast } from './ui.jsx';

const STATE = {
  ok: ['up', 'aktuell'], old: ['warn', 'zu alt'], none: ['warn', 'kein Backup'], failed: ['down', 'fehlgeschlagen'], ignored: ['', 'nicht nötig'],
};
const when = (ts) => new Date(ts).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const kind = (g) => (g.type === 'lxc' ? 'Container' : 'VM');

function jobGuests(j, guests) {
  const name = (id) => guests.find((g) => g.vmid === id)?.name || id;
  if (j.pool) return `Pool ${j.pool}`;
  if (j.all) return j.exclude.length ? `alle außer ${j.exclude.map(name).join(', ')}` : 'alle';
  return j.vmids.map(name).join(', ') || '–';
}

export default function PveBackups() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.get('/api/proxmox/backups').then(setData).catch((e) => setData((d) => d || { failed: e.message })), []);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  if (!data) return <div className="card card-pad"><Skeleton /></div>;
  if (data.failed) return <div className="card card-pad"><div className="error-box">{data.failed}</div></div>;

  const check = async () => {
    setBusy(true);
    try { setData(await api.post('/api/proxmox/health/check')); } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  const ignore = async (g) => {
    try { setData(await api.put(`/api/proxmox/backups/${g.vmid}`, { ignored: !g.ignored })); } catch (e) { toast(e.message, true); }
  };
  const { guests, jobs, runs } = data;
  const wanted = guests.filter((g) => !g.ignored);
  const fine = wanted.filter((g) => g.state === 'ok').length;
  const nameOf = (id) => guests.find((g) => g.vmid === Number(id))?.name || id;

  return (
    <div className="stack" style={{ gap: 16 }}>
      {data.error && <div className="error-box">Letzte Prüfung fehlgeschlagen: {data.error}</div>}
      {data.checked && !jobs.length && (
        <div className="info-box">
          In Proxmox ist kein Backup-Auftrag eingerichtet. Du legst ihn dort unter <em>Datacenter → Backup → Add</em> an.
          Das Ziel sollte auf einer anderen Platte oder einem anderen Gerät liegen, sonst ist das Backup beim Ausfall der Platte mit weg.
        </div>
      )}

      <div className="card">
        <div className="card-head bk-head">
          <h2>VMs und Container</h2>
          {data.checked && <span className={fine < wanted.length ? 'warn-text' : 'faint'}>{fine} von {wanted.length} mit aktuellem Backup</span>}
          <div className="spacer" />
          <span className="faint bk-checked">{data.checked ? `geprüft ${relative(data.checked)}` : 'noch nicht geprüft'}</span>
          <button className="btn sm" onClick={check} disabled={busy}><RefreshCw size={14} className={busy ? 'spin' : ''} /> Prüfen</button>
        </div>
        {!guests.length ? <div className="empty">{data.checked ? 'Keine VMs oder Container.' : 'Die erste Prüfung läuft gleich.'}</div> : (
          <div className="bk-list">
            {guests.map((g) => {
              const [dot, label] = STATE[g.state];
              return (
                <div key={g.vmid} className={`bk-row ${g.ignored ? 'off' : ''}`}>
                  <Link to={`/proxmox/${g.type}/${g.vmid}`} className="bk-name"><strong>{g.name || g.vmid}</strong><small>{kind(g)} {g.vmid} · {g.node}</small></Link>
                  <span className="bk-state"><span className={`dot ${dot}`} /> {label}</span>
                  <span className="bk-last">
                    {g.last_ok ? <>{relative(g.last_ok)}<small title={when(g.last_ok)}>{when(g.last_ok)}{g.size ? ` · ${bytes(g.size)}` : ''}</small></> : <span className="faint">keins bekannt</span>}
                  </span>
                  <span className={`bk-job ${g.in_job ? '' : 'faint'}`}>{g.in_job === null ? '' : g.in_job ? 'im Auftrag' : 'in keinem Auftrag'}</span>
                  <button className="btn sm ghost" onClick={() => ignore(g)}>{g.ignored ? 'Wieder prüfen' : 'Nicht nötig'}</button>
                  {g.state === 'failed' && <div className="bk-error err-text">{g.error}</div>}
                </div>
              );
            })}
          </div>
        )}
        <div className="bk-note faint">
          Nexus liest die Backup-Protokolle von Proxmox aus den letzten 90 Tagen. Ältere Sicherungen und solche, die in einer VM selbst laufen, sieht es nicht.
          {data.days > 0 && ` Als zu alt gilt ein Backup nach ${data.days} Tagen, änderbar unter `}{data.days > 0 && <Link to="/settings/alerts">Meldungen</Link>}{data.days > 0 && '.'}
        </div>
      </div>

      {(jobs.length > 0 || runs.length > 0) && (
        <div className="grid grid-2">
          <div className="card">
            <div className="card-head"><h2>Aufträge</h2></div>
            {!jobs.length ? <div className="empty">Kein Auftrag eingerichtet.</div> : (
              <div className="dash-list">
                {jobs.map((j) => (
                  <div key={j.id} className="dash-row">
                    <span className={`dot ${j.enabled ? 'up' : ''}`} />
                    <span className="dash-row-main"><strong>{j.comment || jobGuests(j, guests)}</strong><small>{[j.comment && jobGuests(j, guests), j.storage && `nach ${j.storage}`, j.node && `nur ${j.node}`].filter(Boolean).join(' · ')}</small></span>
                    <span className="dash-row-side">{!j.enabled ? 'aus' : j.next ? when(j.next) : j.schedule}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="card">
            <div className="card-head"><h2>Letzte Läufe</h2></div>
            {!runs.length ? <div className="empty">Noch kein Lauf in den letzten 90 Tagen.</div> : (
              <div className="dash-list">
                {runs.slice(0, 10).map((r) => {
                  const bad = Object.keys(r.failed);
                  const good = r.status === 'OK' || r.status.startsWith('WARNINGS');
                  return (
                    <div key={r.upid} className="dash-row">
                      <span className={`dot ${good ? 'up' : 'down'}`} />
                      <span className="dash-row-main">
                        <strong>{when(r.start)}</strong>
                        <small>{[r.node, r.ok.length > 0 && `${r.ok.length} gesichert`, bad.length > 0 && `fehlgeschlagen: ${bad.map(nameOf).join(', ')}`, !good && !bad.length && r.status].filter(Boolean).join(' · ')}</small>
                      </span>
                      <span className="dash-row-side">{duration(Math.max(1, Math.round((r.end - r.start) / 1000)))}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
