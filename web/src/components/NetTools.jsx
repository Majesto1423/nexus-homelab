import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Globe, Plug, Power, Route } from 'lucide-react';
import { api } from '../api.js';
import { canEdit } from '../access.js';
import { NetworkScan } from './NetMonitor.jsx';
import { PingTool, ms } from './NetDevices.jsx';
import { toast } from './ui.jsx';

export async function wakeDevice(d, onProgress) {
  const r = await api.post(`/api/net-devices/${d.id}/wake`);
  toast(`Weckpaket an ${d.hostname || d.label} gesendet`);
  const ip = d.ip?.trim();
  if (!ip) return { ...r, awake: null };
  const t0 = Date.now();
  for (let i = 0; i < 18; i++) {
    await new Promise((res) => { setTimeout(res, 5000); });
    onProgress?.(Math.round((Date.now() - t0) / 1000));
    try {
      const p = await api.post('/api/ping', { host: ip, count: 1 });
      if (p.received) {
        const secs = Math.round((Date.now() - t0) / 1000);
        toast(`${d.hostname || d.label} ist wach (nach ${secs} s)`);
        return { ...r, awake: secs };
      }
    } catch {}
  }
  toast(`${d.hostname || d.label} antwortet nach 90 s noch nicht`, true);
  return { ...r, awake: false };
}

function Card({ icon: Icon, title, sub, children }) {
  return (
    <div className="card">
      <div className="card-head">
        <Icon size={17} className="faint" />
        <h2>{title}</h2>
        {sub && <span className="faint nt-sub">{sub}</span>}
      </div>
      <div className="card-body stack">{children}</div>
    </div>
  );
}

function useRun(fn) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const run = async (e, ...args) => {
    e?.preventDefault();
    setBusy(true);
    try {
      setResult(await fn(...args));
    } catch (err) {
      toast(err.message, true);
    } finally {
      setBusy(false);
    }
  };
  return [run, busy, result];
}

function known(devices, ip) {
  return ip ? devices.find((d) => d.ip?.trim() === ip) : null;
}

function Traceroute({ devices }) {
  const [host, setHost] = useState('1.1.1.1');
  const [run, busy, r] = useRun(() => api.post('/api/tools/traceroute', { host: host.trim() }));
  return (
    <Card icon={Route} title="Traceroute" sub="Welchen Weg die Pakete nehmen">
      <form className="nt-form" onSubmit={run}>
        <input className="mono" value={host} onChange={(e) => setHost(e.target.value)} placeholder="1.1.1.1 oder example.com" spellCheck={false} aria-label="Ziel" />
        <button className="btn primary" disabled={busy || !host.trim()}>{busy ? 'Läuft …' : 'Starten'}</button>
      </form>
      {busy && <p className="faint nt-note">Dauert je nach Ziel bis zu 40 Sekunden.</p>}
      {r && !busy && (
        <>
          <ol className="nt-hops">
            {r.hops.map((h) => {
              const dev = known(devices, h.ip);
              return (
                <li key={h.hop} className={h.ip ? '' : 'silent'}>
                  <span className="nt-hop mono">{h.hop}</span>
                  {h.ip ? (
                    <span className="nt-hop-main">
                      <span className="mono">{h.ip}</span>
                      {dev ? <Link to={`/network/${dev.id}`}>{dev.hostname}</Link> : h.name && <span className="faint">{h.name}</span>}
                    </span>
                  ) : <span className="faint">keine Antwort</span>}
                  <span className="mono nt-ms">{h.ms != null ? ms(h.ms) : ''}{h.note ? ` ${h.note}` : ''}</span>
                </li>
              );
            })}
          </ol>
          <p className={`nt-note ${r.reached ? '' : 'warn-text'}`}>{r.reached ? `Ziel ${r.ip} nach ${r.hops.length} ${r.hops.length === 1 ? 'Station' : 'Stationen'} erreicht.` : `Ziel ${r.ip} nicht erreicht. Manche Router antworten nicht auf Traceroute; das ist nicht immer ein Fehler.`}</p>
        </>
      )}
    </Card>
  );
}

const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SOA', 'PTR'];

function DnsLookup({ subnets }) {
  const [name, setName] = useState('');
  const [type, setType] = useState('A');
  const [choice, setChoice] = useState('');
  const [custom, setCustom] = useState('');
  const server = choice === 'custom' ? custom.trim() : choice;
  const [run, busy, r] = useRun(() => api.post('/api/tools/dns', { name: name.trim(), type, server }));
  const local = [...new Set(subnets.flatMap((s) => String(s.dns || s.gateway || '').split(/[\s,;]+/)).filter((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x)))];
  return (
    <Card icon={Globe} title="DNS-Abfrage" sub="Was ein Name auflöst, auch je Server">
      <form className="nt-form" onSubmit={run}>
        <input className="mono" value={name} onChange={(e) => setName(e.target.value)} placeholder="nas.local oder 192.168.1.10" spellCheck={false} aria-label="Name oder IP-Adresse" />
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Typ">{DNS_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
        <button className="btn primary" disabled={busy || !name.trim()}>Abfragen</button>
      </form>
      <label className="nt-server">
        <span>Server</span>
        <select value={choice} onChange={(e) => setChoice(e.target.value)}>
          <option value="">Wie der Server (Standard)</option>
          {local.map((ip) => <option key={ip} value={ip}>{ip} (aus den Subnetzen)</option>)}
          <option value="1.1.1.1">1.1.1.1 Cloudflare</option>
          <option value="9.9.9.9">9.9.9.9 Quad9</option>
          <option value="8.8.8.8">8.8.8.8 Google</option>
          <option value="custom">Andere …</option>
        </select>
        {choice === 'custom' && (
          <input className="mono" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="IP des DNS-Servers" aria-label="DNS-Server" />
        )}
      </label>
      {r && !busy && (
        r.error ? <p className="nt-note warn-text">{r.error}{r.server ? ` (Server ${r.server})` : ''}</p> : (
          <>
            <ul className="nt-records">
              {r.records.map((x, i) => <li key={i}><span className="mono">{x.value}</span>{x.extra && <span className="faint"> {x.extra}</span>}</li>)}
            </ul>
            <p className="nt-note faint">{r.type} · {r.records.length} {r.records.length === 1 ? 'Eintrag' : 'Einträge'} · {r.ms} ms{r.server ? ` · Server ${r.server}` : ''}</p>
          </>
        )
      )}
    </Card>
  );
}

const STATE = { open: ['Offen', 'ok-text'], closed: ['Geschlossen (abgelehnt)', 'err-text'], timeout: ['Keine Antwort (gefiltert oder Gerät aus)', 'warn-text'], error: ['Fehler', 'err-text'] };
const COMMON_PORTS = [[22, 'SSH'], [80, 'HTTP'], [443, 'HTTPS'], [445, 'SMB'], [3389, 'RDP'], [8006, 'Proxmox'], [8123, 'Home Assistant'], [161, 'SNMP (TCP)']];

function PortTest() {
  const [host, setHost] = useState('');
  const [port, setPort] = useState('443');
  const [run, busy, r] = useRun(() => api.post('/api/tools/tcp', { host: host.trim(), port: Number(port) }));
  const [text, tone] = r ? STATE[r.state] : [];
  return (
    <Card icon={Plug} title="Port testen" sub="Ob ein Dienst auf einem TCP-Port antwortet">
      <form className="nt-form" onSubmit={run}>
        <input className="mono" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.10" spellCheck={false} aria-label="Host" />
        <input className="mono nt-port" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} inputMode="numeric" aria-label="Port" list="nt-ports" />
        <datalist id="nt-ports">{COMMON_PORTS.map(([p, l]) => <option key={p} value={p}>{l}</option>)}</datalist>
        <button className="btn primary" disabled={busy || !host.trim() || !port}>{busy ? 'Teste …' : 'Testen'}</button>
      </form>
      {r && !busy && (
        <div className="nt-note">
          <strong className={tone}>{text}</strong>
          {r.state === 'open' && r.ms != null && <span className="faint"> · Verbindung in {r.ms} ms</span>}
          {r.error && <span className="faint"> · {r.error}</span>}
          {r.banner && <div className="mono nt-banner">{r.banner}</div>}
        </div>
      )}
    </Card>
  );
}

function Wake({ devices }) {
  const list = devices.filter((d) => d.mac).sort((a, b) => a.hostname.localeCompare(b.hostname, 'de'));
  const [id, setId] = useState('');
  const [state, setState] = useState(null);
  const d = list.find((x) => String(x.id) === id) || null;
  const go = async (e) => {
    e.preventDefault();
    if (!d) return;
    setState({ wait: 0 });
    try {
      const r = await wakeDevice(d, (s) => setState({ wait: s }));
      setState(r);
    } catch (err) {
      toast(err.message, true);
      setState(null);
    }
  };
  return (
    <Card icon={Power} title="Wake-on-LAN" sub="Ein Gerät über das Netz einschalten">
      {list.length ? (
        <form className="nt-form" onSubmit={go}>
          <select value={id} onChange={(e) => { setId(e.target.value); setState(null); }} aria-label="Gerät">
            <option value="">– Gerät mit MAC-Adresse wählen –</option>
            {list.map((x) => <option key={x.id} value={x.id}>{x.hostname}{x.ip ? ` (${x.ip})` : ''}</option>)}
          </select>
          <button className="btn primary" disabled={!d || (state && state.wait !== undefined)}><Power size={15} /> Aufwecken</button>
        </form>
      ) : <p className="faint nt-note">Kein Gerät hat eine MAC-Adresse. Trag sie unter „Geräte“ ein, dann lässt es sich hier aufwecken.</p>}
      {state?.wait !== undefined && <p className="nt-note faint">Gesendet. Warte auf Antwort … {state.wait ? `${state.wait} s` : ''}</p>}
      {state?.sent && (
        <p className={`nt-note ${state.awake === false ? 'warn-text' : ''}`}>
          {state.awake ? `Wach nach ${state.awake} s.` : state.awake === false ? 'Keine Antwort nach 90 s.' : 'Gesendet.'} Paket an {state.sent.join(', ')}.
        </p>
      )}
      <p className="hint">
        Das Gerät muss Wake-on-LAN im BIOS bzw. in der Netzwerkkarte erlaubt haben. Läuft Nexus in Docker, leitet der Host Broadcasts nur weiter,
        wenn dort <span className="mono">net.ipv4.conf.all.bc_forwarding=1</span> gesetzt ist. In ein anderes VLAN kommt das Paket nur, wenn der Router es durchlässt.
      </p>
    </Card>
  );
}

export default function NetTools({ devices, subnets, onAdd, onImported }) {
  const edit = canEdit('network');
  const fromPing = (r) => {
    const isIp = /^[\d.]+$|:/.test(r.host);
    onAdd({ ip: r.ip, hostname: isIp ? '' : r.host, monitor: 'ping' });
  };
  return (
    <div className="stack nt" style={{ gap: 16 }}>
      <div className="grid grid-2">
        <PingTool devices={devices} onAdd={edit ? fromPing : undefined} />
        {edit && <Wake devices={devices} />}
        {edit && <Traceroute devices={devices} />}
        {edit && <DnsLookup subnets={subnets} />}
        {edit && <PortTest />}
      </div>
      {edit ? <NetworkScan subnets={subnets} onImported={onImported} /> : (
        <div className="card card-pad faint">Traceroute, DNS-Abfrage, Port-Test, Wake-on-LAN und Netzwerkscan kann nutzen, wer das Netzwerk bearbeiten darf.</div>
      )}
    </div>
  );
}
