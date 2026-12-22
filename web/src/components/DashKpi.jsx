import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { bytes, pct, pctText } from '../format.js';
import { Count } from '../motion.jsx';
import { isPaused } from '../pages/Services.jsx';

// Key figures for the dashboard (2026-12-21): one number per module, as a tile with a trend line or, in a
// tall enough cell, as a gauge. Which form shows is decided by the cell's size (container queries in styles.css).

const r1 = (v) => (v ?? 0).toLocaleString('de-DE', { maximumFractionDigits: 1 });

// 270° gauge; the value sits in the middle
export function Gauge({ value, text, tone = '' }) {
  const R = 46;
  const C = 2 * Math.PI * R;
  const sweep = 0.75;
  const v = Math.max(0, Math.min(100, value ?? 0));
  return (
    <svg className={`dk-gauge-svg ${tone}`} viewBox="0 0 120 108" role="img" aria-label={text}>
      <circle cx="60" cy="58" r={R} className="dk-gauge-track" strokeDasharray={`${C * sweep} ${C}`} transform="rotate(135 60 58)" />
      <circle cx="60" cy="58" r={R} className="dk-gauge-val" strokeDasharray={`${(C * sweep * v) / 100} ${C}`} transform="rotate(135 60 58)" />
      <text x="60" y="66" textAnchor="middle" className="dk-gauge-text">{value === null || value === undefined ? '–' : text}</text>
      <text x="21" y="104" textAnchor="middle" className="dk-gauge-end">0</text>
      <text x="99" y="104" textAnchor="middle" className="dk-gauge-end">100</text>
    </svg>
  );
}

// a trend line with a soft area below; pointing at it shows the value at that time
export function Spark({ points, format = r1, max, label }) {
  const id = useId().replace(/:/g, '');
  const ref = useRef(null);
  const [at, setAt] = useState(null);
  if (!points || points.length < 2) return <div className="dk-spark is-empty" />;
  const t0 = points[0].t;
  const t1 = points.at(-1).t;
  const hi = max ?? Math.max(...points.map((p) => p.v), 1) * 1.15;
  const X = (t) => ((t - t0) / (t1 - t0 || 1)) * 100;
  const Y = (v) => 40 - (Math.min(v, hi) / hi) * 38;
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(2)},${Y(p.v).toFixed(2)}`).join('');
  const area = `${line}L100,40L0,40Z`;
  const move = (e) => {
    const r = ref.current.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const t = t0 + f * (t1 - t0);
    let best = 0;
    points.forEach((p, i) => { if (Math.abs(p.t - t) < Math.abs(points[best].t - t)) best = i; });
    setAt(best);
  };
  const p = at === null ? null : points[at];
  return (
    <div ref={ref} className="dk-spark" onPointerMove={move} onPointerLeave={() => setAt(null)} role="img"
      aria-label={`${label}: zuletzt ${format(points.at(-1).v)}`}>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id={`kg${id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity=".28" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill={`url(#kg${id})`} />
        <path d={line} className="dk-spark-line" vectorEffect="non-scaling-stroke" />
      </svg>
      <i className="dk-spark-end" style={{ left: '100%', top: `${(Y(points.at(-1).v) / 40) * 100}%` }} />
      {p && (
        <>
          <i className="dk-spark-cross" style={{ left: `${X(p.t)}%` }} />
          <i className="dk-spark-dot" style={{ left: `${X(p.t)}%`, top: `${(Y(p.v) / 40) * 100}%` }} />
          <span className={`dk-spark-tip ${X(p.t) > 60 ? 'left' : ''}`} style={{ left: `${X(p.t)}%` }}>
            <strong>{format(p.v)}</strong> {new Date(p.t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}
          </span>
        </>
      )}
    </div>
  );
}

// one small square per thing (service, guest, device); the title names it
function Squares({ list }) {
  if (!list?.length) return null;
  return (
    <div className="dk-squares" aria-hidden="true">
      {list.map((s) => <i key={s.key} className={s.tone} title={s.title} />)}
    </div>
  );
}

function Tile({ to, label, value, sub, tone = '', gauge, gaugeText, spark, squares, children }) {
  return (
    <Link to={to} className={`dk ${gauge !== undefined ? 'has-gauge' : ''} ${spark ? 'has-spark' : ''} ${tone}`}>
      <span className="dk-label">{label}</span>
      {gauge !== undefined && <div className="dk-gauge"><Gauge value={gauge} text={gaugeText} tone={tone} /></div>}
      <strong className="dk-value"><Count>{value}</Count></strong>
      {sub && <span className="dk-sub">{sub}</span>}
      {spark}
      <Squares list={squares} />
      {children}
    </Link>
  );
}

const toneOf = (p) => (p >= 90 ? 'is-err' : p >= 80 ? 'is-warn' : '');

// ---- node history (CPU and memory of the last hour), shared by the CPU and the memory module ----
const hist = { key: '', at: 0, data: null, wait: null };
async function loadHistory(nodes) {
  const lists = await Promise.all(nodes.map((n) => api.get(`/api/proxmox/rrd/node?node=${encodeURIComponent(n)}&timeframe=hour`).catch(() => [])));
  const by = new Map();
  for (const list of lists) {
    for (const p of list) {
      if (p.cpu === undefined || !p.memtotal) continue;
      const o = by.get(p.time) || { t: p.time * 1000, cpu: 0, mem: 0, n: 0 };
      o.cpu += p.cpu * 100;
      o.mem += pct(p.memused, p.memtotal);
      o.n += 1;
      by.set(p.time, o);
    }
  }
  return [...by.values()].sort((a, b) => a.t - b.t).map((o) => ({ t: o.t, cpu: o.cpu / o.n, mem: o.mem / o.n }));
}
function useNodeHistory(pve) {
  const nodes = (pve?.nodes || []).filter((n) => n.online).map((n) => n.node);
  const key = nodes.join(',');
  const [data, setData] = useState(() => (hist.key === key ? hist.data : null));
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    const get = () => {
      if (hist.key === key && Date.now() - hist.at < 55000 && hist.data) { setData(hist.data); return; }
      if (!(hist.key === key && hist.wait)) {
        hist.key = key;
        hist.wait = loadHistory(key.split(',')).then((d) => { hist.data = d; hist.at = Date.now(); return d; }).finally(() => { hist.wait = null; });
      }
      hist.wait.then((d) => { if (live) setData(d); }).catch(() => {});
    };
    get();
    const t = setInterval(get, 60000);
    return () => { live = false; clearInterval(t); };
  }, [key]);
  return data;
}

function nodeAverage(pve, f) {
  const on = (pve?.nodes || []).filter((n) => n.online && n.status);
  return on.length ? on.reduce((t, n) => t + f(n.status), 0) / on.length : null;
}

function NoData({ to, label, children }) {
  return (
    <Link to={to} className="dk">
      <span className="dk-label">{label}</span>
      <strong className="dk-value">–</strong>
      <span className="dk-sub">{children || 'lädt…'}</span>
    </Link>
  );
}
const NoPve = ({ label, error }) => (
  <NoData to="/proxmox" label={label}>{error?.code === 'not_configured' ? 'Proxmox nicht verbunden' : error?.status ? 'Proxmox nicht erreichbar' : error?.message}</NoData>
);

export function CpuKpi({ pve, error }) {
  const h = useNodeHistory(pve);
  if (!pve) return <NoPve label="CPU-Last" error={error} />;
  const v = nodeAverage(pve, (s) => s.cpu * 100);
  const multi = pve.nodes.length > 1;
  const cores = pve.nodes.reduce((t, n) => t + (n.status?.cpuinfo?.cpus || 0), 0);
  return (
    <Tile to="/proxmox" label={multi ? 'CPU-Last · Cluster' : 'CPU-Last'} value={v === null ? '–' : pctText(v)} gauge={v} gaugeText={v === null ? '–' : `${Math.round(v)} %`}
      tone={toneOf(v)} sub={[cores ? `${cores} Kerne` : null, multi ? 'Mittel aller Nodes' : null].filter(Boolean).join(' · ') || null}
      spark={h && <Spark points={h.map((p) => ({ t: p.t, v: p.cpu }))} max={100} format={pctText} label="CPU-Last der letzten Stunde" />} />
  );
}

export function RamKpi({ pve, error }) {
  const h = useNodeHistory(pve);
  if (!pve) return <NoPve label="Arbeitsspeicher" error={error} />;
  const on = pve.nodes.filter((n) => n.online && n.status?.memory);
  const used = on.reduce((t, n) => t + n.status.memory.used, 0);
  const total = on.reduce((t, n) => t + n.status.memory.total, 0);
  const v = total ? pct(used, total) : null;
  return (
    <Tile to="/proxmox" label="Arbeitsspeicher" value={v === null ? '–' : pctText(v)} gauge={v} gaugeText={v === null ? '–' : `${Math.round(v)} %`}
      tone={toneOf(v)} sub={total ? `${bytes(used)} von ${bytes(total)}` : null}
      spark={h && <Spark points={h.map((p) => ({ t: p.t, v: p.mem }))} max={100} format={pctText} label="Arbeitsspeicher der letzten Stunde" />} />
  );
}

export function StorageKpi({ pve, error }) {
  if (!pve) return <NoPve label="Speicher" error={error} />;
  const list = (pve.storage || []).filter((s) => s.maxdisk).sort((a, b) => pct(b.disk, b.maxdisk) - pct(a.disk, a.maxdisk));
  const top = list[0];
  const v = top ? pct(top.disk, top.maxdisk) : null;
  return (
    <Tile to="/proxmox" label="Speicherbelegung" value={v === null ? '–' : pctText(v)} gauge={v} gaugeText={v === null ? '–' : `${Math.round(v)} %`}
      tone={toneOf(v)} sub={top ? `${top.storage} · ${bytes(top.disk)} von ${bytes(top.maxdisk)}` : 'keine Speicher'}>
      {list.length > 1 && (
        <div className="dk-bars">
          {list.slice(0, 6).map((s) => {
            const p = pct(s.disk, s.maxdisk);
            return (
              <div key={`${s.node}-${s.storage}`} className={`dk-bar ${toneOf(p)}`}>
                <span>{s.storage}</span><em>{Math.round(p)} %</em>
                <i><b style={{ width: `${p}%` }} /></i>
              </div>
            );
          })}
        </div>
      )}
    </Tile>
  );
}

export function ServicesKpi({ services, error }) {
  if (!services) return <NoData to="/services" label="Dienste">{error?.message}</NoData>;
  const checked = services.filter((s) => s.status !== 'unknown' && !isPaused(s));
  const up = checked.filter((s) => s.status === 'up').length;
  const down = checked.length - up;
  return (
    <Tile to="/services" label="Dienste" value={services.length ? `${up}/${checked.length}` : '–'} tone={down ? 'is-err' : ''}
      sub={!services.length ? 'noch keine Dienste' : down ? `${down} offline` : 'alle erreichbar'}
      squares={services.map((s) => ({ key: s.id, title: `${s.name}: ${isPaused(s) ? 'pausiert' : s.status === 'up' ? 'erreichbar' : s.status === 'down' ? 'offline' : 'unbekannt'}`, tone: isPaused(s) || s.status === 'unknown' ? 'off' : s.status === 'down' ? 'err' : 'on' }))} />
  );
}

export function GuestsKpi({ pve, error }) {
  if (!pve) return <NoPve label="VMs & Container" error={error} />;
  const guests = (pve.guests || []).filter((g) => !g.template).sort((a, b) => a.vmid - b.vmid);
  const running = guests.filter((g) => g.status === 'running').length;
  return (
    <Tile to="/proxmox" label="VMs & Container" value={`${running}/${guests.length}`}
      sub={guests.length - running ? `${guests.length - running} gestoppt` : 'alle laufen'}
      squares={guests.map((g) => ({ key: g.vmid, title: `${g.vmid} ${g.name}: ${g.status === 'running' ? 'läuft' : 'gestoppt'}`, tone: g.status === 'running' ? 'on' : 'off' }))} />
  );
}

export function NetworkKpi({ devices, error }) {
  if (!devices) return <NoData to="/network" label="Netzwerkgeräte">{error?.message}</NoData>;
  const watched = devices.filter((d) => !(d.status === 'down' && d.may_be_off));
  const down = watched.filter((d) => d.status === 'down').length;
  const ms = devices.filter((d) => d.status === 'up' && d.latency !== null && d.latency !== undefined);
  const avg = ms.length ? ms.reduce((t, d) => t + d.latency, 0) / ms.length : null;
  return (
    <Tile to="/network" label="Netzwerkgeräte" value={devices.length ? `${watched.length - down}/${watched.length}` : '–'} tone={down ? 'is-err' : ''}
      sub={!devices.length ? 'nicht überwacht' : down ? `${down} nicht erreichbar` : avg !== null ? `Ø ${r1(avg)} ms Antwortzeit` : 'alle erreichbar'}
      squares={devices.map((d) => ({ key: d.id, title: `${d.hostname}: ${d.status === 'down' ? (d.may_be_off ? 'aus' : 'nicht erreichbar') : d.status === 'up' ? `${r1(d.latency)} ms` : d.status}`, tone: d.status === 'down' ? (d.may_be_off ? 'off' : 'err') : d.status === 'warn' ? 'warn' : d.status === 'up' ? 'on' : 'off' }))} />
  );
}
