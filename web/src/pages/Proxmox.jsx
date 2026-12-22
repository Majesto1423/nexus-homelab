import { Fragment, Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, Play, Power, RotateCcw, Square, Monitor, Box, RefreshCw, Search, LayoutGrid, List, Cpu, MemoryStick, HardDrive,
  ArrowDownUp, Network as NetworkIcon, Plus, CheckSquare, X, Gauge, Server, PackageCheck, Cable, Archive, ShieldCheck, Package, Tag, Wrench,
} from 'lucide-react';
import { api } from '../api.js';
import { Bar, Modal, PageSkeleton, Skeleton, StatusBadge, toast, usePoll } from '../components/ui.jsx';
import MetricChart, { SERIES_COLORS as C } from '../components/MetricChart.jsx';
import { UpdatesWidget } from '../components/DashWidgets.jsx';
import { bytes, rate, pct, pctText, duration, ipInCidr, relative } from '../format.js';
import Related from '../components/Related.jsx';
import PveBackups from '../components/PveBackups.jsx';
import { MaintenanceEditor, whenText, windowText } from './Services.jsx';
import { Count } from '../motion.jsx';

// noVNC is only needed once the console tab is opened
const ProxmoxConsole = lazy(() => import('../components/ProxmoxConsole.jsx'));

const pref = {
  get: (k, d) => { try { return localStorage.getItem(`pve.${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`pve.${k}`, v); } catch {} },
};

const TIMEFRAMES = [['hour', 'Stunde'], ['day', 'Tag'], ['week', 'Woche'], ['month', 'Monat'], ['year', 'Jahr']];
const ACTION_LABEL = { start: 'starten', shutdown: 'herunterfahren', reboot: 'neu starten', stop: 'hart stoppen' };
const typeLabel = (t) => (t === 'qemu' ? 'VM' : 'Container');
const tagsOf = (g) => String(g.tags || '').split(/[;,\s]+/).filter(Boolean);

function Timeframe({ value, onChange }) {
  return (
    <div className="seg">
      {TIMEFRAMES.map(([k, l]) => <button key={k} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{l}</button>)}
    </div>
  );
}

function Tabs({ tabs, value, onChange }) {
  return (
    <div className="pve-tabs" role="tablist">
      {tabs.map(([k, l, Icon]) => (
        <button key={k} role="tab" className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{Icon && <Icon size={15} />} {l}</button>
      ))}
    </div>
  );
}

// one search parameter, the others stay (?tab=hardware&node=pve2)
function useParam(name, def) {
  const [params, setParams] = useSearchParams();
  const value = params.get(name) || def;
  const set = (v) => setParams((p) => {
    const n = new URLSearchParams(p);
    if (!v || v === def) n.delete(name); else n.set(name, v);
    return n;
  }, { replace: true });
  return [value, set];
}
const useTab = (def) => useParam('tab', def);

// node switch for the tabs that show one node at a time
function NodePicker({ nodes, value, onChange }) {
  if (nodes.length < 2) return null;
  return (
    <div className="seg" role="group" aria-label="Node">
      {nodes.map((n) => (
        <button key={n.node} className={value === n.node ? 'on' : ''} onClick={() => onChange(n.node)}>
          <span className={`dot ${n.online ? 'up' : 'down'}`} /> {n.node}
        </button>
      ))}
    </div>
  );
}

function useRrd(type, vmid, timeframe, enabled = true, node = '') {
  const [data, setData] = useState([]);
  usePoll((signal) => {
    if (!enabled) return;
    api.get(`/api/proxmox/rrd/${type}${vmid ? `/${vmid}` : ''}?${new URLSearchParams({ timeframe, ...(node ? { node } : {}) })}`, signal)
      .then((rows) => setData(rows.map((r) => ({
        ...r,
        cpuPct: r.cpu !== undefined ? r.cpu * 100 : null,
        ioPct: r.iowait !== undefined ? r.iowait * 100 : null,
        memUsed: r.memused ?? r.mem ?? null,
        memTotal: r.memtotal ?? r.maxmem ?? null,
      }))))
      .catch(() => setData([]));
  }, 60000, [type, vmid, timeframe, enabled, node]);
  return data;
}

async function runAction(guest, action) {
  await api.post(`/api/proxmox/action/${guest.type}/${guest.vmid}/${action}`);
}

function GuestActions({ guest, onDone, size = 'sm', labels }) {
  const [busy, setBusy] = useState(false);
  const run = async (action, e) => {
    e?.stopPropagation();
    const label = `${typeLabel(guest.type)} ${guest.vmid} (${guest.name})`;
    if (!window.confirm(`${label} wirklich ${ACTION_LABEL[action]}?`)) return;
    setBusy(true);
    try {
      await runAction(guest, action);
      toast(`Befehl gesendet: ${label} ${ACTION_LABEL[action]}`);
      setTimeout(onDone, 2500);
    } catch (err) {
      toast(err.message, true);
    } finally {
      setBusy(false);
    }
  };
  const running = guest.status === 'running';
  const cls = `btn ${size} ${labels ? '' : 'icon'}`;
  return (
    <div className="btn-group" onClick={(e) => e.stopPropagation()}>
      {!running && <button className={cls} disabled={busy} title="Starten" onClick={(e) => run('start', e)}><Play size={14} />{labels && ' Starten'}</button>}
      {running && <button className={cls} disabled={busy} title="Herunterfahren" onClick={(e) => run('shutdown', e)}><Power size={14} />{labels && ' Herunterfahren'}</button>}
      {running && <button className={cls} disabled={busy} title="Neustarten" onClick={(e) => run('reboot', e)}><RotateCcw size={14} />{labels && ' Neustarten'}</button>}
      {running && <button className={`${cls} danger`} disabled={busy} title="Hart stoppen" onClick={(e) => run('stop', e)}><Square size={14} />{labels && ' Stoppen'}</button>}
    </div>
  );
}

function Meter({ label, value, sub }) {
  return (
    <div className="pve-meter">
      <div className="pve-meter-head"><span>{label}</span><strong><Count>{value}</Count></strong></div>
      {sub}
    </div>
  );
}

// ---------- Guests overview ----------

function GuestCard({ g, ips, selected, selecting, onSelect, onOpen, reload }) {
  const running = g.status === 'running';
  const Icon = g.type === 'qemu' ? Monitor : Box;
  return (
    <div className={`card pve-card ${running ? 'running' : 'stopped'} ${selected ? 'selected' : ''}`} role="button" tabIndex={0}
      onClick={() => (selecting ? onSelect() : onOpen())} onKeyDown={(e) => e.key === 'Enter' && onOpen()}>
      <div className="pve-card-top">
        <label className="pve-check" onClick={(e) => e.stopPropagation()} title="Auswählen">
          <input type="checkbox" checked={selected} onChange={onSelect} disabled={g.template} />
        </label>
        <div className="pve-icon"><Icon size={18} /></div>
        <div className="pve-title">
          <strong>{g.name}</strong>
          <span className="mono">{typeLabel(g.type)} {g.vmid}{ips?.length ? ` · ${ips[0]}` : ''}</span>
        </div>
        <StatusBadge status={g.template ? 'template' : g.status} />
      </div>

      {tagsOf(g).length > 0 && <div className="pve-tags">{tagsOf(g).map((t) => <span key={t}><Tag size={11} />{t}</span>)}</div>}

      {running ? (
        <div className="pve-meters">
          <Meter label="CPU" value={pctText(g.cpu * 100)} sub={<Bar value={g.cpu * 100} />} />
          <Meter label="RAM" value={bytes(g.mem, 0)} sub={<Bar value={pct(g.mem, g.maxmem)} />} />
          <Meter label="Disk" value={g.disk ? bytes(g.disk, 0) : bytes(g.maxdisk, 0)} sub={g.disk ? <Bar value={pct(g.disk, g.maxdisk)} /> : <div className="bar" />} />
        </div>
      ) : (
        <div className="pve-off">{g.maxcpu} vCPU · {bytes(g.maxmem, 0)} RAM · {bytes(g.maxdisk, 0)} Disk</div>
      )}

      <div className="pve-card-foot">
        <span className="faint">{running ? `läuft seit ${duration(g.uptime)}` : g.template ? 'Vorlage' : 'gestoppt'}</span>
        <div className="spacer" />
        {!g.template && <GuestActions guest={g} onDone={reload} />}
      </div>
    </div>
  );
}

function GuestBoard({ ov, reload }) {
  const navigate = useNavigate();
  const [node, setNode] = useParam('node', '');
  const multi = ov.nodes.length > 1;
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [type, setType] = useState('');
  const [tag, setTag] = useState('');
  const [view, setViewState] = useState(() => pref.get('view', 'grid'));
  const [selected, setSelected] = useState(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const setView = (v) => { setViewState(v); pref.set('view', v); };

  const tags = useMemo(() => [...new Set(ov.guests.flatMap(tagsOf))].sort(), [ov.guests]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ov.guests.filter((g) => (!node || g.node === node) && (status === 'all' || (status === 'running' ? g.status === 'running' : g.status !== 'running'))
      && (!type || g.type === type) && (!tag || tagsOf(g).includes(tag))
      && (!q || [g.name, String(g.vmid), g.tags, ...(ov.ips?.[g.vmid] || [])].some((v) => v && String(v).toLowerCase().includes(q))));
  }, [ov, query, status, type, tag, node]);
  const inNode = ov.guests.filter((g) => !node || g.node === node);
  const counts = { all: inNode.length, running: inNode.filter((g) => g.status === 'running').length };
  counts.stopped = counts.all - counts.running;

  const toggle = (vmid) => setSelected((s) => { const n = new Set(s); if (n.has(vmid)) n.delete(vmid); else n.add(vmid); return n; });
  const chosen = ov.guests.filter((g) => selected.has(g.vmid));

  const bulk = async (action) => {
    // only guests the action makes sense for
    const targets = chosen.filter((g) => (action === 'start' ? g.status !== 'running' : g.status === 'running'));
    if (!targets.length) return toast(`Keiner der ausgewählten Gäste kann ${ACTION_LABEL[action]} werden`, true);
    if (!window.confirm(`${targets.length} ${targets.length === 1 ? 'Gast' : 'Gäste'} ${ACTION_LABEL[action]}?\n\n${targets.map((g) => `${g.vmid} ${g.name}`).join('\n')}`)) return;
    setBulkBusy(true);
    const failed = [];
    for (const g of targets) {
      try { await runAction(g, action); } catch (e) { failed.push(`${g.name}: ${e.message}`); }
    }
    setBulkBusy(false);
    if (failed.length) toast(failed.join(' · '), true);
    else toast(`Befehl an ${targets.length} ${targets.length === 1 ? 'Gast' : 'Gäste'} gesendet`);
    setSelected(new Set());
    setTimeout(reload, 2500);
  };

  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="pve-toolbar">
        <div className="seg">
          {[['all', 'Alle'], ['running', 'Läuft'], ['stopped', 'Gestoppt']].map(([k, l]) => (
            <button key={k} className={status === k ? 'on' : ''} onClick={() => setStatus(k)}>{l} <span className="seg-count">{counts[k]}</span></button>
          ))}
        </div>
        <div className="search">
          <Search size={15} />
          <input placeholder="Name, ID, IP, Tag…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {multi && (
          <select value={node} onChange={(e) => setNode(e.target.value)} aria-label="Node">
            <option value="">Alle Nodes</option>
            {ov.nodes.map((n) => <option key={n.node} value={n.node}>{n.node}</option>)}
          </select>
        )}
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Typ">
          <option value="">VMs & Container</option>
          <option value="qemu">Nur VMs</option>
          <option value="lxc">Nur Container</option>
        </select>
        <div className="seg" role="group" aria-label="Ansicht">
          <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')} aria-label="Karten"><LayoutGrid size={15} /></button>
          <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} aria-label="Tabelle"><List size={15} /></button>
        </div>
      </div>

      {tags.length > 0 && (
        <div className="cat-chips" style={{ marginBottom: 0 }}>
          <button className={!tag ? 'on' : ''} onClick={() => setTag('')}>Alle Tags</button>
          {tags.map((t) => <button key={t} className={tag === t ? 'on' : ''} onClick={() => setTag(tag === t ? '' : t)}><Tag size={12} /> {t}</button>)}
        </div>
      )}

      {selected.size > 0 && (
        <div className="bulk-bar">
          <CheckSquare size={16} />
          <strong>{selected.size} ausgewählt</strong>
          <div className="spacer" />
          <button className="btn sm" disabled={bulkBusy} onClick={() => bulk('start')}><Play size={14} /> Starten</button>
          <button className="btn sm" disabled={bulkBusy} onClick={() => bulk('shutdown')}><Power size={14} /> Herunterfahren</button>
          <button className="btn sm" disabled={bulkBusy} onClick={() => bulk('reboot')}><RotateCcw size={14} /> Neustarten</button>
          <button className="btn sm ghost" onClick={() => setSelected(new Set())}><X size={14} /> Aufheben</button>
        </div>
      )}

      {!shown.length ? (
        <div className="card empty">Keine Gäste für diesen Filter.</div>
      ) : view === 'grid' ? (
        // all nodes: one group per node, so both are visible at once
        (multi && !node ? ov.nodes.map((n) => [n, shown.filter((g) => g.node === n.node)]).filter(([, list]) => list.length) : [[null, shown]]).map(([n, list]) => (
          <div key={n?.node || 'all'} className="stack" style={{ gap: 8 }}>
            {n && (
              <div className="pve-group-head">
                <span className={`dot ${n.online ? 'up' : 'down'}`} />
                <strong>{n.node}</strong>
                <span className="faint">{list.length} {list.length === 1 ? 'Gast' : 'Gäste'}</span>
                {n.in_maintenance && <span className="badge warn"><Wrench size={11} /> Wartung bis {whenText(n.in_maintenance.end)}</span>}
              </div>
            )}
            <div className="pve-grid">
              {list.map((g) => (
                <GuestCard key={g.vmid} g={g} ips={ov.ips?.[g.vmid]} selected={selected.has(g.vmid)} selecting={selected.size > 0}
                  onSelect={() => !g.template && toggle(g.vmid)} onOpen={() => navigate(`/proxmox/${g.type}/${g.vmid}`)} reload={reload} />
              ))}
            </div>
          </div>
        ))
      ) : (
        <div className="card table-wrap">
          <table className="table">
            <thead>
              <tr><th style={{ width: 30 }} /><th>Status</th><th>ID</th><th>Name</th>{multi && <th>Node</th>}<th>Typ</th><th>IP</th><th>CPU</th><th>RAM</th><th>Laufzeit</th><th /></tr>
            </thead>
            <tbody>
              {shown.map((g) => (
                <tr key={g.vmid} className="clickable" onClick={() => navigate(`/proxmox/${g.type}/${g.vmid}`)}>
                  <td onClick={(e) => e.stopPropagation()}>
                    {!g.template && <input type="checkbox" checked={selected.has(g.vmid)} onChange={() => toggle(g.vmid)} aria-label="Auswählen" />}
                  </td>
                  <td><StatusBadge status={g.template ? 'template' : g.status} /></td>
                  <td className="mono">{g.vmid}</td>
                  <td style={{ fontWeight: 600 }}>{g.name}</td>
                  {multi && <td className="mono">{g.node}</td>}
                  <td>{typeLabel(g.type)}</td>
                  <td className="mono">{ov.ips?.[g.vmid]?.[0] || <span className="faint">–</span>}</td>
                  <td style={{ minWidth: 100 }}>{g.status === 'running' ? <><div className="mono">{pctText(g.cpu * 100)}</div><Bar value={g.cpu * 100} /></> : <span className="faint">–</span>}</td>
                  <td style={{ minWidth: 120 }}>{g.status === 'running' ? <><div className="mono">{bytes(g.mem)} <span className="faint">/ {bytes(g.maxmem)}</span></div><Bar value={pct(g.mem, g.maxmem)} /></> : <span className="faint mono">{bytes(g.maxmem)}</span>}</td>
                  <td className="nowrap">{g.status === 'running' ? duration(g.uptime) : '–'}</td>
                  <td>{!g.template && <GuestActions guest={g} onDone={reload} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------- Node: hardware ----------

function SmartModal({ disk, node, onClose }) {
  const [data, setData] = useState(null);
  useEffect(() => { api.get(`/api/proxmox/smart?${new URLSearchParams({ disk: disk.devpath, node })}`).then(setData).catch((e) => setData({ error: e.message })); }, [disk, node]);
  return (
    <Modal wide title={`SMART · ${disk.devpath} (${disk.model || 'Disk'})`} onClose={onClose}>
      {!data ? <Skeleton className="pad" /> : data.error ? <div className="error-box">{data.error}</div> : (
        <div className="stack">
          <div className={data.health === 'PASSED' || data.health === 'OK' ? 'ok-box' : 'error-box'}>Gesamtzustand: {data.health}</div>
          {data.attributes?.length > 0 ? (
            <div className="table-wrap mon-ports">
              <table className="table">
                <thead><tr><th>ID</th><th>Attribut</th><th className="num">Wert</th><th className="num">Schwelle</th><th>Rohwert</th></tr></thead>
                <tbody>
                  {data.attributes.map((a) => (
                    <tr key={`${a.id}-${a.name}`} className={a.fail && a.fail !== '-' ? 'port-off' : ''}>
                      <td className="mono">{String(a.id).trim()}</td><td>{a.name}</td>
                      <td className="num mono">{a.value}</td><td className="num mono">{a.threshold}</td><td className="mono">{a.raw}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : data.text ? <pre className="smart-text">{data.text}</pre> : null}
        </div>
      )}
    </Modal>
  );
}

function HardwareTab({ ov, node }) {
  const [hw, setHw] = useState(null);
  const [smartOf, setSmartOf] = useState(null);
  const [inventory, setInventory] = useState([]);
  const [meta, setMeta] = useState({ inventory_id: null });
  const q = `node=${encodeURIComponent(node)}`;
  useEffect(() => { api.get('/api/inventory').then(setInventory).catch(() => {}); }, []);
  useEffect(() => {
    const stop = new AbortController();
    setHw(null);
    api.get(`/api/proxmox/hardware?${q}`, stop.signal).then(setHw).catch((e) => setHw({ error: e.message }));
    api.get(`/api/proxmox/meta?${q}`, stop.signal).then(setMeta).catch(() => {});
    return () => stop.abort();
  }, [q]);
  const linkInventory = async (id) => {
    try { setMeta(await api.put('/api/proxmox/meta', { node, inventory_id: id || null })); toast('Gespeichert'); } catch (e) { toast(e.message, true); }
  };
  const forget = async (x) => {
    try {
      await api.del(`/api/proxmox/disks?id=${encodeURIComponent(x.id)}`);
      setHw((h) => ({ ...h, missing: h.missing.filter((y) => y.id !== x.id) }));
    } catch (e) { toast(e.message, true); }
  };
  const storage = ov.storage.filter((s) => s.node === node || s.shared);
  const item = inventory.find((i) => i.id === meta.inventory_id);

  if (!hw) return <div className="card card-pad"><Skeleton /></div>;
  if (hw.error) return <div className="card card-pad"><div className="error-box">{hw.error}</div></div>;

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="grid grid-2">
        <div className="card">
          <div className="card-head"><Cpu size={16} className="faint" /><h2>System</h2></div>
          <div className="card-body">
            <dl className="kv">
              <dt>Prozessor</dt><dd>{hw.cpu?.model}</dd>
              <dt>Kerne / Threads</dt><dd>{hw.cpu?.sockets > 1 ? `${hw.cpu.sockets} × ` : ''}{hw.cpu?.cores} Kerne · {hw.cpu?.cpus} Threads</dd>
              <dt>Takt</dt><dd>{hw.cpu?.mhz ? `${(Number(hw.cpu.mhz) / 1000).toLocaleString('de-DE', { maximumFractionDigits: 2 })} GHz` : '–'}</dd>
              <dt>Arbeitsspeicher</dt><dd>{bytes(hw.memory)}</dd>
              <dt>Boot-Modus</dt><dd>{hw.boot ? `${hw.boot.mode === 'efi' ? 'UEFI' : 'BIOS'}${hw.boot.secureboot ? ' · Secure Boot' : ''}` : '–'}</dd>
              <dt>Kernel</dt><dd className="mono">{hw.kernel?.split(' ')[1] || hw.kernel}</dd>
            </dl>
          </div>
        </div>
        <div className="card">
          <div className="card-head"><Package size={16} className="faint" /><h2>Inventar</h2></div>
          <div className="card-body stack">
            <span className="muted">Welcher Inventar-Eintrag ist {node}?</span>
            <select value={meta.inventory_id || ''} onChange={(e) => linkInventory(Number(e.target.value) || null)}>
              <option value="">– nicht verknüpft –</option>
              {inventory.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
            {item && (
              <Link to="/inventory" className="pve-inv">
                <div className="inv-thumb">{item.image ? <img src={item.image} alt="" /> : <Package size={16} />}</div>
                <div><strong>{item.name}</strong><small>{[item.manufacturer, item.model].filter(Boolean).join(' ') || item.category || ''}</small></div>
              </Link>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><HardDrive size={16} className="faint" /><h2>Physische Disks</h2><span className="badge">{hw.disks.length}</span><div className="spacer" />{hw.disks_checked && <span className="faint" style={{ fontSize: 13 }}>SMART geprüft {relative(hw.disks_checked)}</span>}</div>
        {hw.missing?.map((x) => (
          <div key={x.id} className="disk-missing">
            <span><strong>{x.kind === 'zfs' ? `ZFS-Pool ${x.name}` : x.name}</strong> wird nicht mehr erkannt, zuletzt gesehen {relative(x.seen)}</span>
            <button className="btn sm" onClick={() => forget(x)}>Wurde entfernt</button>
          </div>
        ))}
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Gerät</th><th>Modell</th><th>Typ</th><th className="num">Größe</th><th>Verwendung</th><th>SMART</th><th className="num">Temp.</th><th className="num">Betriebszeit</th><th>Verschleiß</th></tr></thead>
            <tbody>
              {hw.disks.map((d) => (
                <tr key={d.devpath} className="clickable" onClick={() => setSmartOf(d)} title="SMART-Werte anzeigen">
                  <td className="mono">{d.devpath}</td>
                  <td>{d.model}<div className="faint mono" style={{ fontSize: 11.5 }}>{d.serial}</div></td>
                  <td>{d.type === 'ssd' ? 'SSD' : d.type === 'nvme' ? 'NVMe' : d.type === 'hdd' ? `HDD${d.rpm > 0 ? ` · ${d.rpm} U/min` : ''}` : d.type}</td>
                  <td className="num mono">{bytes(d.size)}</td>
                  <td className="faint">{d.used || '–'}</td>
                  <td><span className={`badge ${d.health === 'PASSED' || d.health === 'OK' ? 'ok' : d.health && d.health !== 'UNKNOWN' ? 'err' : ''}`}>{!d.health || d.health === 'UNKNOWN' ? 'unbekannt' : d.health}</span>
                    {d.problems?.filter((p) => p.key !== 'health').map((p) => <div key={p.key} className={`disk-problem ${p.level === 'error' ? 'err-text' : 'warn-text'}`}>{p.text}</div>)}</td>
                  <td className="num">{d.temp != null ? `${d.temp} °C` : '–'}</td>
                  <td className="num">{d.hours != null ? (d.hours < 48 ? `${d.hours} Std` : `${Math.round(d.hours / 24).toLocaleString('de-DE')} Tage`) : '–'}</td>
                  <td style={{ minWidth: 120 }}>
                    {d.wearout !== null ? <><div className="mono">{d.wearout} % übrig</div><Bar value={100 - d.wearout} /></> : <span className="faint">–</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head"><Server size={16} className="faint" /><h2>Speicher</h2></div>
          <div className="dash-list">
            {storage.map((s) => (
              <div key={s.storage} className="dash-storage">
                <div className="dash-storage-head">
                  <span><strong>{s.storage}</strong> <span className="faint">· {s.plugintype}{s.shared ? ' · gemeinsam' : ''} · {s.content?.split(',').join(', ')}</span></span>
                  <span className="mono faint">{bytes(s.disk)} / {bytes(s.maxdisk)}</span>
                </div>
                <Bar value={pct(s.disk, s.maxdisk)} />
              </div>
            ))}
          </div>
        </div>
        <div className="card">
          <div className="card-head"><ShieldCheck size={16} className="faint" /><h2>ZFS-Pools</h2></div>
          {!hw.zfs.length ? <div className="empty">Keine ZFS-Pools vorhanden.</div> : (
            <div className="dash-list">
              {hw.zfs.map((z) => (
                <div key={z.name} className="dash-storage">
                  <div className="dash-storage-head">
                    <span><strong>{z.name}</strong> <span className={`badge ${z.health === 'ONLINE' ? 'ok' : 'err'}`}>{z.health}</span></span>
                    <span className="mono faint">{bytes(z.alloc)} / {bytes(z.size)} · Frag. {z.frag} %</span>
                  </div>
                  <Bar value={pct(z.alloc, z.size)} />
                  {z.problems?.filter((p) => p.key !== 'health').map((p) => <div key={p.key} className={`disk-problem ${p.level === 'error' ? 'err-text' : 'warn-text'}`}>{p.text}</div>)}
                  {z.scan && <small className="faint">{z.scan}</small>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {hw.pci.length > 0 && (
        <div className="card">
          <div className="card-head"><Cable size={16} className="faint" /><h2>PCI-Geräte</h2></div>
          <div className="dash-list">
            {hw.pci.map((p) => (
              <div key={p.id} className="dash-row">
                <span className="badge">{p.kind}</span>
                <span className="dash-row-main"><strong>{p.name}</strong><small>{p.vendor}</small></span>
                <span className="mono faint" style={{ fontSize: 12 }}>{p.id}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="hint">Temperaturen von CPU und Mainboard stellt die Proxmox-API nicht bereit. Die Platten prüft Nexus alle sechs Stunden.</div>
      {smartOf && <SmartModal disk={smartOf} node={node} onClose={() => setSmartOf(null)} />}
    </div>
  );
}

// ---------- Node: network ----------

const IFACE_TYPES = { bridge: 'Bridge', OVSBridge: 'OVS-Bridge', bond: 'Bond', eth: 'Netzwerkkarte', vlan: 'VLAN', alias: 'Alias' };

function NetworkTab({ node }) {
  const [net, setNet] = useState(null);
  const [subnets, setSubnets] = useState([]);
  useEffect(() => { api.get('/api/subnets').then(setSubnets).catch(() => {}); }, []);
  useEffect(() => {
    const stop = new AbortController();
    setNet(null);
    api.get(`/api/proxmox/network?node=${encodeURIComponent(node)}`, stop.signal).then(setNet).catch((e) => setNet({ error: e.message }));
    return () => stop.abort();
  }, [node]);
  if (!net) return <div className="card card-pad"><Skeleton /></div>;
  if (net.error) return <div className="card card-pad"><div className="error-box">{net.error}</div></div>;

  const subnetOf = (cidr) => (cidr ? subnets.find((s) => ipInCidr(cidr.split('/')[0], s.cidr)) : null);
  const order = { bridge: 0, OVSBridge: 0, bond: 1, vlan: 2, eth: 3 };
  const list = [...net.interfaces].sort((a, b) => (order[a.type] ?? 4) - (order[b.type] ?? 4) || a.iface.localeCompare(b.iface, 'en', { numeric: true }));

  return (
    <div className="stack" style={{ gap: 12 }}>
    {net.hint && <div className="info-box" style={{ fontSize: 13.5 }}>{net.hint}</div>}
    <div className="iface-grid">
      {list.map((i) => {
        const sn = subnetOf(i.cidr);
        return (
          <div key={i.iface} className={`card iface ${i.active ? '' : 'inactive'}`}>
            <div className="iface-head">
              <span className={`dot ${i.active ? 'up' : ''}`} />
              <strong className="mono">{i.iface}</strong>
              <span className="badge">{IFACE_TYPES[i.type] || i.type}</span>
              {i.vlanAware && <span className="badge accent">VLAN-fähig</span>}
              <div className="spacer" />
              {!i.active && <span className="faint" style={{ fontSize: 12 }}>inaktiv</span>}
            </div>
            {i.comment && <div className="iface-comment">{i.comment}</div>}
            {i.hidden && <div className="iface-comment faint">Von Gästen genutzt, Details ohne SDN.Audit nicht abrufbar.</div>}
            <dl className="kv iface-kv">
              {i.cidr && <><dt>Adresse</dt><dd className="mono">{i.cidr}</dd></>}
              {i.gateway && <><dt>Gateway</dt><dd className="mono">{i.gateway}</dd></>}
              {i.cidr6 && <><dt>IPv6</dt><dd className="mono">{i.cidr6}</dd></>}
              {i.ports.length > 0 && <><dt>Ports</dt><dd className="mono">{i.ports.join(', ')}</dd></>}
              {i.slaves.length > 0 && <><dt>Mitglieder</dt><dd className="mono">{i.slaves.join(', ')}{i.bondMode ? ` · ${i.bondMode}` : ''}</dd></>}
              {i.vlanId && <><dt>VLAN</dt><dd className="mono">{i.vlanId}{i.vlanDev ? ` auf ${i.vlanDev}` : ''}</dd></>}
              {i.altnames.length > 0 && <><dt>Auch</dt><dd className="mono faint">{i.altnames.join(', ')}</dd></>}
              {sn && <><dt>Netz</dt><dd><Link to="/network?tab=subnets">{sn.name}</Link>{sn.vlan != null && sn.vlan !== '' ? ` · VLAN ${sn.vlan}` : ''}</dd></>}
            </dl>
            {i.guests.length > 0 && (
              <div className="iface-guests">
                <span className="upd-label">Angeschlossen</span>
                {i.guests.map((g) => (
                  <Link key={`${g.vmid}-${g.nic}`} to={`/proxmox/${g.type}/${g.vmid}`} className="iface-guest">
                    <span className={`dot ${g.status}`} />
                    <span>{g.name}</span>
                    <span className="faint mono">{g.nic}{g.vlan ? ` · VLAN ${g.vlan}` : ''}</span>
                  </Link>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
    </div>
  );
}

// ---------- Node view ----------

function MaintenanceModal({ node, onClose, onSaved }) {
  const [list, setList] = useState(node.maintenance || []);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.put(`/api/proxmox/maintenance/${encodeURIComponent(node.node)}`, { maintenance: list.length ? list : null });
      toast(`Wartungsfenster für ${node.node} gespeichert`);
      onSaved();
    } catch (e) {
      toast(e.message, true);
      setBusy(false);
    }
  };
  return (
    <Modal title={`Wartung · ${node.node}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Abbrechen</button><button className="btn primary" disabled={busy} onClick={save}>Speichern</button></>}>
      <div className="stack">
        <span className="muted" style={{ fontSize: 13.5 }}>
          Während eines Wartungsfensters meldet das Portal nichts zu {node.node}: kein „Node nicht erreichbar“, keine gestoppten VMs und Container
          und keine Ausfälle der Dienste, die darauf laufen. Was nach dem Fenster noch ausgefallen ist, wird ganz normal gemeldet.
        </span>
        <MaintenanceEditor value={list} onChange={setList} description="Regelmäßige Zeiten, z. B. für Updates und Neustarts" />
      </div>
    </Modal>
  );
}

function NodeCard({ n, onMaintenance }) {
  const st = n.status;
  const memPct = st ? pct(st.memory.used, st.memory.total) : 0;
  const rootPct = st ? pct(st.rootfs?.used, st.rootfs?.total) : 0;
  return (
    <div className={`card pve-node ${st ? 'running' : 'stopped'} ${n.in_maintenance ? 'maint' : ''}`}>
      <div className="pve-node-head">
        <div className="pve-icon"><Server size={18} /></div>
        <div className="pve-title">
          <strong>{n.node}</strong>
          <span className="mono">{[n.ip, st?.pveversion?.replace(/^pve-manager\/([^/]+).*/, 'PVE $1')].filter(Boolean).join(' · ') || '–'}</span>
        </div>
        <StatusBadge status={st ? 'running' : n.online ? 'unknown' : 'stopped'} />
      </div>

      {st ? (
        <div className="pve-meters">
          <Meter label="CPU" value={pctText(st.cpu * 100)} sub={<Bar value={st.cpu * 100} />} />
          <Meter label="RAM" value={pctText(memPct)} sub={<Bar value={memPct} />} />
          <Meter label="Systemplatte" value={pctText(rootPct)} sub={<Bar value={rootPct} />} />
        </div>
      ) : (
        <div className="pve-off">{n.online ? 'Status nicht abrufbar' : 'Node ist nicht erreichbar'}</div>
      )}
      {st && (
        <div className="pve-node-facts faint">
          <span>{st.cpuinfo?.cpus} Threads · Load {st.loadavg?.[0] ?? '–'}</span>
          <span>{bytes(st.memory.used, 0)} / {bytes(st.memory.total, 0)} RAM</span>
          <span>läuft seit {duration(st.uptime)}</span>
        </div>
      )}

      <div className="pve-card-foot">
        <span className="faint"><Box size={13} style={{ verticalAlign: -2 }} /> {n.running} / {n.guests} Gäste laufen</span>
        <div className="spacer" />
        <button className={`btn sm ${n.in_maintenance ? 'warn' : ''}`} onClick={onMaintenance}
          title={n.maintenance?.length ? n.maintenance.map(windowText).join('\n') : 'Wartungsfenster eintragen'}>
          <Wrench size={14} />
          {n.in_maintenance ? ` Wartung bis ${whenText(n.in_maintenance.end)}`
            : n.next_maintenance ? ` Wartung ${whenText(n.next_maintenance.start)}`
              : ' Wartung'}
        </button>
      </div>
    </div>
  );
}

function NodeView({ ov, reload }) {
  const [tab, setTab] = useTab('guests');
  const [param, setNode] = useParam('node', '');
  const node = ov.nodes.some((n) => n.node === param) ? param : ov.node;
  const [tf, setTf] = useState('hour');
  const [editing, setEditing] = useState(null);
  const rrd = useRrd('node', null, tf, tab === 'performance', node);
  const real = ov.guests.filter((g) => !g.template);
  const running = real.filter((g) => g.status === 'running').length;
  const versions = [...new Set(ov.nodes.map((n) => n.status?.pveversion?.split('/')[1]).filter(Boolean))];
  const picker = <NodePicker nodes={ov.nodes} value={node} onChange={setNode} />;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Proxmox · {ov.cluster && ov.nodes.length > 1 ? `Cluster ${ov.cluster}` : ov.node}</h1>
          <div className="sub">
            {ov.nodes.length > 1 && `${ov.nodes.filter((n) => n.online).length} / ${ov.nodes.length} Nodes online · `}
            {running} / {real.length} Gäste laufen{versions.length ? ` · PVE ${versions.join(', ')}` : ''}
          </div>
        </div>
        <div className="spacer" />
        <button className="btn" onClick={reload}><RefreshCw size={15} /> Aktualisieren</button>
      </div>

      <div className="pve-nodes" style={{ marginBottom: 16 }}>
        {ov.nodes.map((n) => <NodeCard key={n.node} n={n} onMaintenance={() => setEditing(n)} />)}
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[
        ['guests', 'VMs & Container', Box], ['performance', 'Leistung', Gauge], ['backups', 'Backups', Archive], ['hardware', 'Hardware & Speicher', HardDrive],
        ['network', 'Netzwerk', NetworkIcon], ['updates', 'Updates', PackageCheck],
      ]} />

      {tab === 'guests' && <GuestBoard ov={ov} reload={reload} />}
      {tab === 'performance' && (
        <>
          <div className="row wrap" style={{ marginBottom: 12, gap: 10 }}>{picker}<div className="spacer" /><Timeframe value={tf} onChange={setTf} /></div>
          <div className="grid grid-2">
            <MetricChart title="CPU-Auslastung" timeframe={tf} data={rrd} domain={[0, 100]} format={(v) => `${Math.round(v)} %`}
              series={[{ key: 'cpuPct', name: 'CPU', color: C[0] }, { key: 'ioPct', name: 'IO-Wait', color: C[2] }]} />
            <MetricChart title="Arbeitsspeicher" timeframe={tf} data={rrd} format={(v) => bytes(v, 0)}
              series={[{ key: 'memUsed', name: 'Belegt', color: C[1] }, { key: 'memTotal', name: 'Gesamt', color: C[3] }]} />
            <MetricChart title="Netzwerk" timeframe={tf} data={rrd} format={(v) => rate(v)}
              series={[{ key: 'netin', name: 'Eingehend', color: C[0] }, { key: 'netout', name: 'Ausgehend', color: C[2] }]} />
            <MetricChart title="Load Average" timeframe={tf} data={rrd} format={(v) => v?.toFixed(2)}
              series={[{ key: 'loadavg', name: 'Load', color: C[3] }]} />
          </div>
        </>
      )}
      {tab === 'backups' && <PveBackups />}
      {tab === 'hardware' && <>{ov.nodes.length > 1 && <div className="row" style={{ marginBottom: 12 }}>{picker}</div>}<HardwareTab key={node} ov={ov} node={node} /></>}
      {tab === 'network' && <>{ov.nodes.length > 1 && <div className="row" style={{ marginBottom: 12 }}>{picker}</div>}<NetworkTab node={node} /></>}
      {tab === 'updates' && (
        <div className="stack" style={{ gap: 16 }}>
          <div className={ov.nodes.length > 1 ? 'grid grid-2' : ''}>
            {ov.nodes.map((n) => <UpdatesWidget key={n.node} node={n.node} />)}
          </div>
          <div className="card card-pad stack muted" style={{ fontSize: 13.5 }}>
            <strong style={{ color: 'var(--text)' }}>Hinweis</strong>
            <span>Proxmox prüft einmal täglich auf neue Pakete. Die Liste zeigt den Stand dieser Prüfung.</span>
            <span>Damit die Liste erscheint, braucht die Rolle <span className="mono">HomelabDash</span> das Recht <span className="mono">Sys.Modify</span>: in Proxmox unter <em>Datacenter → Permissions → Roles → HomelabDash → Edit</em> ergänzen.</span>
            <span>Installiert werden Updates weiterhin in Proxmox selbst (<em>Node → Updates → Upgrade</em>).</span>
          </div>
        </div>
      )}
      {editing && <MaintenanceModal node={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </>
  );
}

// ---------- Guest view ----------

const OS_TYPES = {
  l26: 'Linux (Kernel 2.6+)', l24: 'Linux 2.4', win11: 'Windows 11 / 2022 / 2025', win10: 'Windows 10 / 2016 / 2019', win8: 'Windows 8 / 2012',
  win7: 'Windows 7 / 2008 R2', other: 'Andere', solaris: 'Solaris', debian: 'Debian', ubuntu: 'Ubuntu', alpine: 'Alpine', centos: 'CentOS',
  fedora: 'Fedora', archlinux: 'Arch Linux', nixos: 'NixOS', opensuse: 'openSUSE', unmanaged: 'nicht verwaltet',
};
const NIC_MODELS = ['virtio', 'e1000', 'e1000e', 'rtl8139', 'vmxnet3'];

function splitOpts(str) {
  const out = { _: null };
  String(str).split(',').forEach((p, i) => {
    const j = p.indexOf('=');
    if (j < 0) { if (i === 0) out._ = p; else out[p] = true; } else out[p.slice(0, j)] = p.slice(j + 1);
  });
  return out;
}
const decode = (v) => { try { return /%[0-9a-f]{2}/i.test(v) ? decodeURIComponent(v) : v; } catch { return v; } };

function parseConfig(type, c) {
  const nics = [];
  const disks = [];
  for (const [k, v] of Object.entries(c)) {
    if (/^net\d+$/.test(k)) {
      const o = splitOpts(v);
      const model = NIC_MODELS.find((m) => o[m]);
      nics.push({
        key: k, name: o.name || k, model: model || o.type || null, mac: (model ? o[model] : o.hwaddr || '').toLowerCase(),
        bridge: o.bridge, vlan: o.tag || null, firewall: o.firewall === '1', ip: o.ip || null, gw: o.gw || null, rate: o.rate || null, down: o.link_down === '1',
      });
    } else if (/^(scsi|virtio|sata|ide|efidisk|tpmstate|rootfs|mp|unused)\d*$/.test(k)) {
      const o = splitOpts(v);
      const cd = o.media === 'cdrom';
      disks.push({
        key: k, cd, volume: o._, size: o.size || null, mount: o.mp || (k === 'rootfs' ? '/' : null),
        flags: [...['ssd', 'discard', 'iothread'].filter((f) => o[f] && o[f] !== '0'), ...(o.cache ? [`cache=${o.cache}`] : [])],
        noBackup: o.backup === '0',
      });
    }
  }
  const general = type === 'qemu' ? [
    ['Betriebssystem', OS_TYPES[c.ostype] || c.ostype],
    ['CPU', `${(Number(c.sockets) || 1) * (Number(c.cores) || 1)} vCPU${Number(c.sockets) > 1 ? ` (${c.sockets} × ${c.cores})` : ''}${c.cpu ? ` · ${splitOpts(c.cpu)._}` : ''}`],
    ['Arbeitsspeicher', `${bytes(Number(c.memory || 512) * 1048576, 0)}${c.balloon !== undefined && c.balloon !== '0' && Number(c.balloon) !== Number(c.memory) ? ` · Ballooning ab ${bytes(Number(c.balloon) * 1048576, 0)}` : ''}`],
    ['Firmware', c.bios === 'ovmf' ? 'UEFI (OVMF)' : 'BIOS (SeaBIOS)'],
    ['Maschine', c.machine || 'i440fx'],
    ['Guest-Agent', c.agent && splitOpts(c.agent)._ !== '0' && splitOpts(c.agent).enabled !== '0' ? 'aktiviert' : 'aus'],
    ['Autostart', c.onboot === 1 || c.onboot === '1' ? `ja${c.startup ? ` · ${c.startup}` : ''}` : 'nein'],
  ] : [
    ['Hostname', c.hostname],
    ['Betriebssystem', `${OS_TYPES[c.ostype] || c.ostype || '–'}${c.arch ? ` · ${c.arch}` : ''}`],
    ['CPU', `${c.cores || 'alle'} Kerne${c.cpulimit ? ` · Limit ${c.cpulimit}` : ''}`],
    ['Arbeitsspeicher', `${bytes(Number(c.memory || 512) * 1048576, 0)} · Swap ${bytes(Number(c.swap ?? 512) * 1048576, 0)}`],
    ['Typ', c.unprivileged === 1 || c.unprivileged === '1' ? 'unprivilegiert' : 'privilegiert'],
    ['Features', c.features || '–'],
    ['Autostart', c.onboot === 1 || c.onboot === '1' ? `ja${c.startup ? ` · ${c.startup}` : ''}` : 'nein'],
  ];
  return { general: general.filter(([, v]) => v), nics, disks, description: c.description ? decode(c.description) : null };
}

function GuestOverview({ guest, config, ifaces, devices }) {
  const [raw, setRaw] = useState(false);
  const parsed = useMemo(() => (config ? parseConfig(guest.type, config) : null), [guest.type, config]);
  if (!config) return <div className="card card-pad"><Skeleton /></div>;

  const byMac = new Map((ifaces?.interfaces || []).map((i) => [i.mac, i]));
  const deviceFor = (ip) => devices.find((d) => d.ip && d.ip.trim() === ip);
  const allIps = (ifaces?.interfaces || []).flatMap((i) => i.ips.filter((a) => !a.v6).map((a) => a.ip));

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="card">
        <div className="card-head"><NetworkIcon size={16} className="faint" /><h2>Netzwerk</h2></div>
        {ifaces?.error && <div className="card-body" style={{ paddingBottom: 0 }}><div className="info-box" style={{ fontSize: 13 }}>{ifaces.error}</div></div>}
        <div className="nic-list">
          {parsed.nics.map((n) => {
            const live = byMac.get(n.mac);
            const ips = live?.ips || [];
            return (
              <div key={n.key} className="nic">
                <div className="nic-head">
                  <strong className="mono">{n.key}</strong>
                  {live && <span className="faint mono">{live.name}</span>}
                  <span className="badge">{n.bridge || 'keine Bridge'}</span>
                  {n.vlan && <span className="badge accent">VLAN {n.vlan}</span>}
                  {n.firewall && <span className="badge">Firewall</span>}
                  {n.down && <span className="badge err">getrennt</span>}
                </div>
                <div className="nic-meta mono faint">{n.mac}{n.model ? ` · ${n.model}` : ''}{n.ip ? ` · IP-Konfig ${n.ip}` : ''}{n.rate ? ` · max ${n.rate} MB/s` : ''}</div>
                {ips.length > 0 ? (
                  <div className="nic-ips">
                    {ips.map((a) => {
                      const dev = !a.v6 && deviceFor(a.ip);
                      return (
                        <div key={a.ip} className="nic-ip">
                          <span className="mono">{a.ip}/{a.prefix}</span>
                          {a.v6 ? <span className="faint">IPv6</span> : dev ? (
                            <Link to={`/network/${dev.id}`} className="nic-dev"><span className={`dot ${dev.status === 'down' ? 'down' : dev.status === 'up' || dev.status === 'warn' ? 'up' : ''}`} /> {dev.hostname} im Netzwerk</Link>
                          ) : (
                            <Link to={`/network?${new URLSearchParams({ new: '1', ip: a.ip, hostname: guest.name, kind: guest.type === 'qemu' ? 'VM' : 'LXC', mac: n.mac })}`} className="nic-dev add">
                              <Plus size={13} /> in Netzwerk-Doku anlegen
                            </Link>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : guest.status === 'running' && !ifaces?.error ? <div className="faint" style={{ fontSize: 13 }}>Keine IP-Adresse gemeldet.</div> : null}
              </div>
            );
          })}
          {!parsed.nics.length && <div className="empty">Keine Netzwerkkarte konfiguriert.</div>}
        </div>
        {allIps.length === 0 && guest.status !== 'running' && <div className="card-body faint" style={{ paddingTop: 0, fontSize: 13 }}>IP-Adressen werden angezeigt, wenn {guest.type === 'qemu' ? 'die VM' : 'der Container'} läuft.</div>}
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head"><Cpu size={16} className="faint" /><h2>Hardware</h2></div>
          <div className="card-body"><dl className="kv">{parsed.general.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl></div>
        </div>
        <div className="card">
          <div className="card-head"><HardDrive size={16} className="faint" /><h2>Laufwerke</h2></div>
          <div className="dash-list">
            {parsed.disks.map((d) => (
              <div key={d.key} className="dash-row">
                <span className="mono" style={{ width: 70, flexShrink: 0 }}>{d.key}</span>
                <span className="dash-row-main">
                  <strong>{d.cd ? `CD/DVD: ${d.volume === 'none' ? 'leer' : d.volume?.split('/').pop()}` : d.volume}</strong>
                  <small>{[d.mount && `→ ${d.mount}`, ...d.flags].filter(Boolean).join(' · ') || ' '}</small>
                </span>
                {d.size && <span className="dash-row-side mono">{d.size}</span>}
                {d.noBackup && <span className="badge warn">kein Backup</span>}
              </div>
            ))}
            {!parsed.disks.length && <div className="empty">Keine Laufwerke.</div>}
          </div>
        </div>
      </div>

      <Related type="guest" id={`${guest.type}/${guest.vmid}`} />

      {parsed.description && (
        <div className="card">
          <div className="card-head"><h2>Notizen</h2></div>
          <div className="card-body pve-notes">{parsed.description}</div>
        </div>
      )}

      <div>
        <button className="btn sm ghost" onClick={() => setRaw(!raw)}>{raw ? 'Rohdaten ausblenden' : 'Rohdaten der Konfiguration anzeigen'}</button>
        {raw && (
          <div className="card" style={{ marginTop: 10 }}>
            <div className="card-body">
              <dl className="kv">{Object.entries(config).filter(([k]) => k !== 'digest').map(([k, v]) => <Fragment key={k}><dt className="mono">{k}</dt><dd className="mono">{decode(String(v))}</dd></Fragment>)}</dl>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function GuestView({ ov, type, vmid, reload }) {
  const [tab, setTab] = useTab('overview');
  const [tf, setTf] = useState('hour');
  const [config, setConfig] = useState(null);
  const [ifaces, setIfaces] = useState(null);
  const [devices, setDevices] = useState([]);
  const guest = ov.guests.find((g) => g.type === type && String(g.vmid) === vmid);
  const rrd = useRrd(type, vmid, tf, tab === 'performance');

  useEffect(() => {
    setConfig(null);
    api.get(`/api/proxmox/config/${type}/${vmid}`).then(setConfig).catch(() => setConfig({}));
    api.get('/api/net-devices').then(setDevices).catch(() => {});
  }, [type, vmid]);
  usePoll(() => {
    if (guest?.status === 'running') api.get(`/api/proxmox/interfaces/${type}/${vmid}`).then(setIfaces).catch(() => {});
    else setIfaces(null);
  }, 30000, [type, vmid, guest?.status]);

  if (!guest) return <div className="empty">Gast {vmid} nicht gefunden. <Link to="/proxmox">Zurück</Link></div>;
  const running = guest.status === 'running';
  const Icon = type === 'qemu' ? Monitor : Box;

  return (
    <>
      <div className="page-head">
        <Link to="/proxmox" className="btn icon ghost" aria-label="Zurück"><ArrowLeft size={18} /></Link>
        <div className="pve-icon lg"><Icon size={22} /></div>
        <div>
          <h1>{guest.name} <span className="faint mono" style={{ fontSize: 16 }}>#{guest.vmid}</span></h1>
          <div className="sub row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <StatusBadge status={guest.status} /> {type === 'qemu' ? 'Virtuelle Maschine' : 'LXC-Container'}
            {ov.nodes.length > 1 && <> · auf <Link to={`/proxmox?node=${encodeURIComponent(guest.node)}`}>{guest.node}</Link></>}
            {running && ` · läuft seit ${duration(guest.uptime)}`}
            {tagsOf(guest).map((t) => <span key={t} className="badge"><Tag size={11} /> {t}</span>)}
          </div>
        </div>
        <div className="spacer" />
        <GuestActions guest={guest} onDone={reload} size="" labels />
      </div>

      <div className="kpis" style={{ marginBottom: 16 }}>
        <div className="card kpi">
          <div className="kpi-head"><span className="chip-icon blue"><Cpu size={16} /></span><span className="kpi-label">CPU</span></div>
          <div className="kpi-value"><Count>{running ? pctText(guest.cpu * 100) : '–'}</Count></div>
          <Bar value={guest.cpu * 100} />
          <div className="kpi-sub">{guest.maxcpu} vCPU</div>
        </div>
        <div className="card kpi">
          <div className="kpi-head"><span className="chip-icon violet"><MemoryStick size={16} /></span><span className="kpi-label">Arbeitsspeicher</span></div>
          <div className="kpi-value"><Count>{running ? bytes(guest.mem) : '–'}</Count></div>
          <Bar value={pct(guest.mem, guest.maxmem)} />
          <div className="kpi-sub">von {bytes(guest.maxmem)}</div>
        </div>
        <div className="card kpi">
          <div className="kpi-head"><span className="chip-icon amber"><HardDrive size={16} /></span><span className="kpi-label">Disk</span></div>
          <div className="kpi-value"><Count>{guest.disk ? bytes(guest.disk) : bytes(guest.maxdisk)}</Count></div>
          {guest.disk > 0 ? <Bar value={pct(guest.disk, guest.maxdisk)} /> : <div className="bar" />}
          <div className="kpi-sub">{guest.disk ? `von ${bytes(guest.maxdisk)}` : 'zugewiesen'}</div>
        </div>
        <div className="card kpi">
          <div className="kpi-head"><span className="chip-icon teal"><ArrowDownUp size={16} /></span><span className="kpi-label">Netzwerk seit Start</span></div>
          <div className="kpi-value" style={{ fontSize: 18 }}>↓ {bytes(guest.netin)} · ↑ {bytes(guest.netout)}</div>
          <div className="kpi-sub">{ov.ips?.[guest.vmid]?.join(', ') || 'keine IP bekannt'}</div>
        </div>
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[['overview', 'Übersicht', Server], ['performance', 'Leistung', Gauge], ['console', 'Konsole', Monitor]]} />

      {tab === 'overview' && <GuestOverview guest={guest} config={config} ifaces={ifaces} devices={devices} />}
      {tab === 'performance' && (
        <>
          <div className="row wrap" style={{ marginBottom: 12, justifyContent: 'flex-end' }}><Timeframe value={tf} onChange={setTf} /></div>
          <div className="grid grid-2">
            <MetricChart title="CPU-Auslastung" timeframe={tf} data={rrd} domain={[0, 100]} format={(v) => `${Math.round(v)} %`}
              series={[{ key: 'cpuPct', name: 'CPU', color: C[0] }]} />
            <MetricChart title="Arbeitsspeicher" timeframe={tf} data={rrd} format={(v) => bytes(v, 0)}
              series={[{ key: 'memUsed', name: 'Belegt', color: C[1] }, { key: 'memTotal', name: 'Zugewiesen', color: C[3] }]} />
            <MetricChart title="Netzwerk" timeframe={tf} data={rrd} format={(v) => rate(v)}
              series={[{ key: 'netin', name: 'Eingehend', color: C[0] }, { key: 'netout', name: 'Ausgehend', color: C[2] }]} />
            <MetricChart title="Disk-IO" timeframe={tf} data={rrd} format={(v) => rate(v)}
              series={[{ key: 'diskread', name: 'Lesen', color: C[1] }, { key: 'diskwrite', name: 'Schreiben', color: C[3] }]} />
          </div>
        </>
      )}
      {tab === 'console' && <Suspense fallback={<PageSkeleton />}><ProxmoxConsole guest={guest} /></Suspense>}
    </>
  );
}

export default function Proxmox() {
  const { type, vmid } = useParams();
  const [ov, setOv] = useState(null);
  const [error, setError] = useState(null);

  const load = () => api.get('/api/proxmox/overview').then((d) => { setOv(d); setError(null); }).catch(setError);
  usePoll(load, 10000);

  if (error && !ov) {
    return (
      <>
        <div className="page-head"><h1>Proxmox</h1></div>
        <div className="card card-pad stack">
          <div className={error.code === 'not_configured' ? 'info-box' : 'error-box'}>{error.message}</div>
          <div><Link to="/settings/proxmox" className="btn primary">Zu den Einstellungen</Link></div>
        </div>
      </>
    );
  }
  if (!ov) return <PageSkeleton />;
  return type ? <GuestView key={`${type}-${vmid}`} ov={ov} type={type} vmid={vmid} reload={load} /> : <NodeView ov={ov} reload={load} />;
}
