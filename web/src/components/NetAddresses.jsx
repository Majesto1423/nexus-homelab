import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, Plus, X } from 'lucide-react';
import { api } from '../api.js';
import { canEdit } from '../access.js';
import { relative } from '../format.js';
import { toast } from './ui.jsx';

// Which addresses of a subnet are taken, as a grid: one cell per address, sixteen to a row.

const STATE_TEXT = {
  used: 'Dokumentiert', seen: 'Nur im Netz gesehen', conflict: 'Konflikt', reserved: 'Reserviert', free: 'Frei', dhcp: 'Frei im DHCP-Bereich',
};
const TYPE_TEXT = { device: 'Gerät', rack: 'Serverschrank', node: 'Proxmox-Node', guest: 'VM/Container', service: 'Dienst' };
const lastOctet = (ip) => Number(ip.split('.')[3]);
const toInt = (ip) => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0);
const toIp = (n) => [Math.floor(n / 16777216) % 256, Math.floor(n / 65536) % 256, Math.floor(n / 256) % 256, n % 256].join('.');

function Detail({ cell, onClose, onAdd, subnet }) {
  const [ping, setPing] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPing(null); }, [cell.ip]);
  const e = cell.entry;
  const state = e ? e.state : cell.dhcp ? 'dhcp' : 'free';
  const doPing = async () => {
    setBusy(true);
    try { setPing(await api.post('/api/ping', { host: cell.ip, count: 2 })); } catch (err) { toast(err.message, true); } finally { setBusy(false); }
  };
  const hasDevice = e?.items.some((i) => i.type === 'device');
  const guess = e?.items.find((i) => i.type !== 'service');
  return (
    <div className="ipg-detail">
      <div className="ipg-detail-head">
        <div>
          <strong className="mono">{cell.ip}</strong>
          <small>{[STATE_TEXT[state], e?.role, cell.edge].filter(Boolean).join(' · ')}{e?.dhcp && state !== 'dhcp' ? ' · im DHCP-Bereich' : ''}</small>
        </div>
        <button className="btn icon ghost sm" onClick={onClose} aria-label="Schließen"><X size={16} /></button>
      </div>
      {e?.conflict && <div className="error-box ipg-conflict"><AlertTriangle size={15} /> {e.conflict}</div>}
      {e?.items.length > 0 && (
        <dl className="kv">
          {e.items.map((i) => (
            <Fragment key={`${i.type}${i.id}`}>
              <dt>{TYPE_TEXT[i.type]}</dt>
              <dd><Link to={i.href}>{i.label}</Link>{i.mac ? <span className="mono faint"> {i.mac}</span> : null}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {e?.seen && (
        <dl className="kv">
          <dt>Gesehen</dt>
          <dd><span className="mono">{e.seen.mac}</span>{e.seen.name ? ` · ${e.seen.name}` : ''}</dd>
          <dt>Zuletzt</dt>
          <dd>{relative(e.seen.last)}</dd>
        </dl>
      )}
      {!e && <p className="faint ipg-note">{cell.edge ? 'Diese Adresse kann kein Gerät bekommen.' : cell.dhcp ? 'Vergibt der Router bei Bedarf automatisch. Für eine feste Adresse besser eine außerhalb des DHCP-Bereichs nehmen.' : 'Nichts bekannt: weder erfasst noch vom Router gesehen.'}</p>}
      {ping && (
        <p className={`ipg-note ${ping.received ? '' : 'faint'}`}>
          <span className={`dot ${ping.received ? 'up' : 'down'}`} /> {ping.received ? `Antwortet in ${ping.avg?.toLocaleString('de-DE')} ms` : 'Keine Antwort auf Ping'}
        </p>
      )}
      {!cell.edge && (
        <div className="btn-group">
          <button className="btn sm" onClick={doPing} disabled={busy}><Activity size={14} /> {busy ? 'Pinge…' : 'Ping'}</button>
          {!hasDevice && onAdd && canEdit('network') && (
            <button className="btn sm" onClick={() => onAdd({
              ip: cell.ip, hostname: e?.seen?.name?.split('.')[0] || guess?.label || '', mac: e?.seen?.mac || '', kind: guess?.kind || '',
              vlan: subnet.vlan ?? '', monitor: 'ping',
            })}><Plus size={14} /> Als Gerät erfassen</button>
          )}
        </div>
      )}
    </div>
  );
}

export default function SubnetAddresses({ subnets, onAdd, version }) {
  const valid = subnets.filter((s) => /\/(2[2-9]|3[0-2])$/.test(String(s.cidr || '').trim()));
  const [id, setId] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState(null);
  const current = valid.find((s) => s.id === id) || valid[0];

  useEffect(() => {
    if (!current) return undefined;
    const stop = new AbortController();
    setError('');
    api.get(`/api/subnets/${current.id}/addresses`, stop.signal).then(setData).catch((e) => { setData(null); setError(e.message); });
    return () => stop.abort();
  }, [current?.id, current?.cidr, current?.dhcp_range, current?.gateway, current?.dns, version]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setPicked(null); }, [current?.id]);

  const cells = useMemo(() => {
    if (!data || data.id !== current?.id) return null;
    const byOffset = new Map(data.entries.map((e) => [e.offset, e]));
    const base = toInt(data.network);
    const from = data.dhcp ? toInt(data.dhcp.from) : null;
    const to = data.dhcp ? toInt(data.dhcp.to) : null;
    const out = [];
    for (let o = 0; o < data.size; o++) {
      const n = base + o;
      const ip = toIp(n);
      const edge = data.size > 2 && (o === 0 ? 'Netzadresse' : o === data.size - 1 ? 'Broadcast' : null);
      out.push({ ip, entry: byOffset.get(o) || null, dhcp: from !== null && n >= from && n <= to, edge });
    }
    return out;
  }, [data, current?.id]);

  if (!subnets.length) return null;
  if (!valid.length) {
    return <div className="card empty">Für die Adressübersicht braucht es ein Subnetz zwischen /22 und /32, z. B. 192.168.1.0/24.</div>;
  }
  const blocks = [];
  if (cells) for (let i = 0; i < cells.length; i += 256) blocks.push(cells.slice(i, i + 256));
  const pickedCell = picked && cells?.find((c) => c.ip === picked);
  const conflicts = data?.entries.filter((e) => e.state === 'conflict') || [];

  return (
    <div className="card ipg">
      <div className="card-head ipg-head">
        <h2>Adressen</h2>
        {valid.length > 1 && (
          <div className="seg" role="group" aria-label="Subnetz">
            {valid.map((s) => <button key={s.id} className={s.id === current.id ? 'on' : ''} onClick={() => setId(s.id)}>{s.name}</button>)}
          </div>
        )}
        <span className="faint mono">{current.cidr}{current.vlan != null && current.vlan !== '' ? ` · VLAN ${current.vlan}` : ''}</span>
      </div>
      {error && <div className="card-body"><div className="error-box">{error}</div></div>}
      {data && cells && (
        <>
          <div className="ipg-figs">
            <div><span>Dokumentiert</span><strong>{data.counts.used + data.counts.conflict}</strong></div>
            <div><span>Nur gesehen</span><strong className={data.counts.seen ? 'warn-text' : ''}>{data.counts.seen}</strong></div>
            <div><span>Konflikte</span><strong className={data.counts.conflict ? 'err-text' : ''}>{data.counts.conflict}</strong></div>
            <div><span>Frei</span><strong>{data.counts.free}</strong>{data.dhcp && <small>dazu {data.counts.dhcpFree} im DHCP-Bereich</small>}</div>
            <div>
              <span>Nächste freie</span>
              <strong className="mono">{data.nextFree || '–'}</strong>
              {data.nextFree && <button className="ipg-link" onClick={() => setPicked(data.nextFree)}>zeigen</button>}
            </div>
          </div>
          {conflicts.length > 0 && (
            <div className="card-body ipg-conflicts">
              {conflicts.map((c) => (
                <button key={c.ip} className="ipg-conflict-row" onClick={() => setPicked(c.ip)}>
                  <AlertTriangle size={14} className="err-text" /><span className="mono">{c.ip}</span><span>{c.conflict}</span>
                </button>
              ))}
            </div>
          )}
          <div className={`ipg-body ${pickedCell ? 'with-detail' : ''}`}>
            <div className="ipg-grids">
              {blocks.map((b) => (
                <div key={b[0].ip} className="ipg-block">
                  {blocks.length > 1 && <h3 className="mono">{b[0].ip.split('.').slice(0, 3).join('.')}.x</h3>}
                  <div className="ipg-grid" role="grid" aria-label={`Adressen ${current.cidr}`}>
                    {b.map((c) => {
                      const st = c.entry ? c.entry.state : c.edge ? 'edge' : 'free';
                      const title = [c.ip, c.entry?.items.map((i) => i.label).join(', ') || c.entry?.seen?.name || c.entry?.seen?.mac, c.entry?.role, c.edge, c.dhcp && 'DHCP'].filter(Boolean).join(' · ');
                      return (
                        <button key={c.ip} className={`ipg-cell s-${st} ${c.dhcp ? 'dhcp' : ''} ${picked === c.ip ? 'sel' : ''}`}
                          onClick={() => setPicked(picked === c.ip ? null : c.ip)} title={title} aria-label={title}>
                          {lastOctet(c.ip)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              <div className="ipg-legend" aria-hidden="true">
                <span><i className="ipg-cell s-used" />Dokumentiert</span>
                <span><i className="ipg-cell s-seen" />Nur gesehen</span>
                <span><i className="ipg-cell s-conflict" />Konflikt</span>
                <span><i className="ipg-cell s-reserved" />Gateway / DNS</span>
                {data.dhcp && <span><i className="ipg-cell s-free dhcp" />DHCP-Bereich {data.dhcp.from.split('.').pop()}–{data.dhcp.to.split('.').pop()}</span>}
                <span><i className="ipg-cell s-free" />Frei</span>
              </div>
            </div>
            {pickedCell && <Detail cell={pickedCell} subnet={current} onClose={() => setPicked(null)} onAdd={onAdd} />}
          </div>
        </>
      )}
      {!data && !error && <div className="card-body"><div className="spinner" /></div>}
    </div>
  );
}

// ---------- Address field of the device form ----------

export function IpInput({ value, onChange, deviceId, mac, onPick }) {
  const [check, setCheck] = useState(null);
  const [free, setFree] = useState(null);
  const box = useRef(null);
  useEffect(() => {
    const ip = String(value || '').trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) { setCheck(null); return undefined; }
    const stop = new AbortController();
    const t = setTimeout(() => {
      const q = new URLSearchParams({ ip, ...(deviceId ? { id: deviceId } : {}), ...(mac ? { mac } : {}) });
      api.get(`/api/subnets/check-ip?${q}`, stop.signal).then(setCheck).catch(() => setCheck(null));
    }, 350);
    return () => { clearTimeout(t); stop.abort(); };
  }, [value, deviceId, mac]);
  useEffect(() => {
    if (!free) return undefined;
    const close = (e) => { if (!box.current?.contains(e.target)) setFree(null); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [free]);

  const openFree = async () => {
    try {
      const list = await api.get('/api/subnets/free');
      if (!list.length) { toast('Lege zuerst unter „Subnetze & VLANs“ ein Subnetz an', true); return; }
      if (list.length === 1 && list[0].ip) { onPick(list[0].ip, list[0].vlan); return; }
      setFree(list);
    } catch (e) { toast(e.message, true); }
  };

  const notes = [];
  if (check?.valid) {
    if (check.edge) notes.push(['err', `Das ist die ${check.edge === 'network' ? 'Netzadresse' : 'Broadcast-Adresse'} von ${check.subnet.name}`]);
    if (check.taken.length) notes.push(['warn', `Schon vergeben an ${check.taken.map((t) => t.label).join(', ')}`]);
    if (check.seen) notes.push(['warn', `Im Netz meldet sich darunter gerade ein anderes Gerät (${check.seen.mac}${check.seen.name ? `, ${check.seen.name}` : ''})`]);
    if (check.gateway) notes.push(['warn', `Das ist das Gateway von ${check.subnet.name}`]);
    if (check.dhcp) notes.push(['info', `Liegt im DHCP-Bereich von ${check.subnet.name}. Als feste Adresse besser eine außerhalb nehmen oder im Router reservieren.`]);
    if (!check.subnet && check.anySubnet) notes.push(['info', 'Liegt in keinem erfassten Subnetz']);
    if (check.subnet && !notes.length) notes.push(['info', `${check.subnet.name}${check.subnet.vlan != null ? ` · VLAN ${check.subnet.vlan}` : ''}${check.known.length ? ` · auch bekannt als ${check.known.map((k) => k.label).join(', ')}` : ''}`]);
  }
  return (
    <div className="ip-input" ref={box}>
      <div className="ip-input-row">
        <input className="mono" value={value ?? ''} placeholder="192.168.1.10" onChange={(e) => onChange(e.target.value)} spellCheck={false} />
        <button type="button" className="btn" onClick={openFree} title="Nächste freie Adresse außerhalb des DHCP-Bereichs">Freie IP</button>
      </div>
      {free && (
        <div className="ip-free" role="menu">
          {free.map((s) => (
            <button key={s.id} type="button" role="menuitem" disabled={!s.ip} onClick={() => { onPick(s.ip, s.vlan); setFree(null); }}>
              <span>{s.name}<small className="faint"> {s.cidr}</small></span>
              <span className="mono">{s.ip || 'voll'}</span>
            </button>
          ))}
        </div>
      )}
      {notes.map(([tone, t]) => <span key={t} className={`hint ${tone === 'warn' ? 'warn-text' : tone === 'err' ? 'err-text' : ''}`}>{t}</span>)}
    </div>
  );
}
