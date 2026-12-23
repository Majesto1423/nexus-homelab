import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity, Box, ChevronDown, ChevronRight, Download, CheckSquare, CircleHelp, Container, Cpu, HardDrive, KeyRound, Monitor, Network as NetworkIcon, Pencil, Plus, Printer,
  RefreshCw, Router, Search, Server, ShieldCheck, Trash2, Wifi, Wrench, X,
} from 'lucide-react';
import { api } from '../api.js';
import { isAdmin } from '../access.js';
import { counted, ipInCidr, ipToNumber, relative } from '../format.js';
import { toast, usePoll } from './ui.jsx';
import { InkBars } from './PrinterPanel.jsx';
import { KINDS } from './NetDeviceEditor.jsx';
import { loadProfiles, versionText } from './SnmpProfiles.jsx';
import { topology } from './netTree.js';

export const KIND_ICONS = {
  Server, VM: Box, LXC: Container, Router, Switch: NetworkIcon, 'Access Point': Wifi, Firewall: ShieldCheck,
  NAS: HardDrive, Drucker: Printer, IoT: Cpu, Client: Monitor,
};

export const monitored = (d) => d.monitor === 'ping' || d.monitor === 'snmp' || d.monitor === 'unifi';
// online, offline, switched off (allowed for this device), checking or not monitored – what the list and filters group by
export const stateOf = (d) => (!monitored(d) ? 'none' : d.status === 'up' || d.status === 'warn' ? 'up' : d.status === 'down' ? (d.may_be_off ? 'off' : 'down') : 'unknown');
export const ms = (v) => (v === null || v === undefined ? '–' : `${v < 10 ? v.toLocaleString('de-DE', { maximumFractionDigits: 1 }) : Math.round(v)} ms`);

// ---------- Ping tool ----------

function PingBars({ result }) {
  const bySeq = new Map(result.replies.map((r) => [r.seq, r]));
  const peak = Math.max(1, ...result.replies.map((r) => r.time));
  return (
    <div className="ping-bars" aria-hidden="true">
      {Array.from({ length: result.sent }, (_, i) => {
        const r = bySeq.get(i + 1);
        return r
          ? <span key={i} style={{ height: `${Math.max(18, (r.time / peak) * 100)}%` }} title={`#${i + 1}: ${ms(r.time)} · TTL ${r.ttl}`} />
          : <span key={i} className="lost" title={`#${i + 1}: keine Antwort`} />;
      })}
    </div>
  );
}

export function PingTool({ devices, onAdd, compact }) {
  const [host, setHost] = useState('');
  const [count, setCount] = useState(4);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState([]);

  const run = async (e) => {
    e?.preventDefault();
    const target = host.trim();
    if (!target) return;
    setBusy(true);
    try {
      const r = await api.post('/api/ping', { host: target, count });
      setHistory((h) => [{ ...r, key: r.ts }, ...h].slice(0, 6));
    } catch (err) {
      toast(err.message, true);
    } finally {
      setBusy(false);
    }
  };

  const known = (r) => devices.find((d) => (d.ip && d.ip.trim() === r.ip) || d.hostname === r.host || d.ip === r.host);

  return (
    <div className="card">
      <div className="card-head">
        <Activity size={17} className="faint" />
        <h2>Ping</h2>
        {!compact && <span className="faint" style={{ fontSize: 13 }}>Beliebige IP-Adresse oder Hostnamen prüfen, ohne ein Gerät anzulegen</span>}
      </div>
      <div className="card-body stack">
        <form className="ping-form" onSubmit={run}>
          <input aria-label="Adresse oder Name" className="mono" placeholder="192.168.1.1 oder nas.local" value={host} list="ping-hosts"
            onChange={(e) => setHost(e.target.value)} autoComplete="off" spellCheck={false} />
          <datalist id="ping-hosts">
            {devices.flatMap((d) => [d.ip, d.hostname]).filter(Boolean).map((v, i) => <option key={i} value={v} />)}
          </datalist>
          <div className="seg" role="group" aria-label="Anzahl Pings">
            {[1, 4, 10].map((n) => (
              <button type="button" key={n} className={count === n ? 'on' : ''} onClick={() => setCount(n)}>{n}×</button>
            ))}
          </div>
          <button className="btn primary" disabled={busy || !host.trim()}>
            <Activity size={15} /> {busy ? 'Pinge…' : compact ? 'Ping' : 'Ping senden'}
          </button>
        </form>

        {history.length > 0 && (
          <div className="ping-history">
            {history.map((r) => {
              const ok = r.received > 0;
              const device = known(r);
              return (
                <div key={r.key} className="ping-row">
                  <span className={`dot ${ok ? (r.loss ? 'warn' : 'up') : 'down'}`} />
                  <div className="ping-target">
                    <strong className="mono">{r.host}</strong>
                    <span className="faint">
                      {r.ip !== r.host && <span className="mono">{r.ip} · </span>}
                      {device ? device.hostname : 'unbekanntes Gerät'} · {relative(r.ts)}
                    </span>
                  </div>
                  <PingBars result={r} />
                  <div className="ping-stats">
                    {ok ? <strong>{ms(r.avg)}</strong> : <strong className="err-text">keine Antwort</strong>}
                    <span className="faint">
                      {r.received}/{r.sent} · {r.loss} % Verlust{ok && r.sent > 1 ? ` · ${ms(r.min)}–${ms(r.max)}` : ''}
                    </span>
                  </div>
                  <div className="ping-actions">
                    {!device && ok && onAdd && (
                      <button className="btn sm" onClick={() => onAdd(r)} title="Als Gerät anlegen"><Plus size={14} /> Gerät</button>
                    )}
                    <button className="btn sm icon ghost" aria-label="Entfernen"
                      onClick={() => setHistory((h) => h.filter((x) => x.key !== r.key))}><X size={14} /></button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- Device list ----------

export const percent = (v) => (v === null || v === undefined ? '–' : `${Math.round(v)} %`);
export const availability = (v) => (v === null || v === undefined ? '–' : `${v.toLocaleString('de-DE', { maximumFractionDigits: v === 100 ? 0 : v > 99 ? 2 : 1 })} %`);

export function UptimeBars({ buckets, calm }) {
  return (
    <span className={`uptime-strip ${calm ? 'calm' : ''}`} aria-hidden="true">
      {(buckets || Array.from({ length: 24 }, () => ({ n: 0, ok: 0 }))).map((b, i) => (
        <span key={i} className={!b.n ? '' : b.ok === b.n ? 'ok' : b.ok === 0 ? 'bad' : 'mixed'}
          title={`vor ${23 - i} Std: ${b.n ? `${b.ok} von ${b.n} Prüfungen erreichbar` : 'keine Daten'}`} />
      ))}
    </span>
  );
}

export function statusText(d) {
  const state = stateOf(d);
  if (state === 'none') return 'nicht überwacht';
  if (d.in_maintenance) return 'Wartung';
  if (state === 'down') return 'offline';
  if (state === 'off') return 'ausgeschaltet';
  if (state === 'unknown') return 'wird geprüft';
  return d.status === 'warn' ? 'SNMP gestört' : 'online';
}
export const dotOf = (d) => (d.in_maintenance ? 'paused' : d.status === 'warn' ? 'warn' : { up: 'up', down: 'down' }[stateOf(d)] || '');

const over = (value, limit) => (limit && value !== null && value !== undefined && value >= limit ? 'warn-text' : '');

function DeviceRow({ d, switchLabel, limits, onEdit, picked, onPick, tree }) {
  const Icon = KIND_ICONS[d.kind] || CircleHelp;
  const state = stateOf(d);
  const down = state === 'down' && !d.in_maintenance;
  const live = d.live;
  const limit = (k, key) => Number(d.limits?.[k] ?? limits[key]) || 0;
  const name = (
    <Link to={`/network/${d.id}`} className="nl-name">
      <Icon size={18} className="nl-icon" />
      <span>
        <strong>{d.hostname}</strong>
        <small>{[d.kind || 'Gerät', d.vlan != null && `VLAN ${d.vlan}`, switchLabel || d.location].filter(Boolean).join(' · ')}</small>
      </span>
    </Link>
  );
  return (
    <div className={`nl-row ${state}${picked ? ' picked' : ''}`}>
      <span className="nl-pick">
        <input type="checkbox" checked={picked} onChange={() => {}} onClick={(e) => onPick(e.shiftKey)}
          aria-label={`${d.hostname} auswählen`} title="Auswählen (mit Umschalt: Bereich)" />
      </span>
      {tree ? (
        <span className="nl-tree" style={{ '--depth': tree.depth }}>
          {tree.kids > 0 ? (
            <button type="button" className="nl-fold" onClick={tree.onFold} aria-expanded={!tree.folded}
              aria-label={`${tree.folded ? 'Aufklappen' : 'Zuklappen'}: ${tree.kids} ${tree.kids === 1 ? 'Gerät' : 'Geräte'} dahinter`}
              title={`${tree.kids} ${tree.kids === 1 ? 'Gerät' : 'Geräte'} dahinter${tree.folded ? ' – aufklappen' : ''} (mit Alt: alle darunter)`}>
              {tree.folded ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
            </button>
          ) : <span className="nl-fold" />}
          {name}
          {tree.folded && <span className="nl-hidden faint">+{tree.kids}</span>}
        </span>
      ) : name}
      <span className="nl-ip mono">{d.ip || 'DHCP'}</span>
      <span className="nl-status" title={d.last_error || undefined}>
        {d.in_maintenance ? <Wrench size={13} /> : <span className={`dot ${dotOf(d)}`} />}
        <span className={`nl-state ${down ? 'err-text' : state === 'none' || state === 'off' ? 'faint' : ''}`}>
          {statusText(d)}{down && d.last_change ? ` ${relative(d.last_change).replace('vor', 'seit')}` : ''}
        </span>
        {state === 'up' && <span className="faint nl-ms">{d.monitor === 'unifi' ? 'UniFi' : ms(d.latency)}</span>}
      </span>
      <span className="nl-up">{monitored(d) && <><UptimeBars buckets={d.buckets} calm={!!d.may_be_off} /><span className="nl-num">{availability(d.uptime)}</span></>}</span>
      {d.printer ? <span className="nl-ink"><InkBars printer={d.printer} limit={limit('toner', 'netToner')} /></span> : <>
      <span className={`nl-num nl-v ${over(live?.cpu, limit('cpu', 'netCpu'))}`} data-l="CPU">{live ? percent(live.cpu) : ''}</span>
      <span className={`nl-num nl-v ${over(live?.mem, limit('mem', 'netMem'))}`} data-l="RAM">{live ? percent(live.mem) : ''}</span>
      <span className={`nl-num nl-v ${over(live?.temp, limit('temp', 'netTemp'))}`} data-l="Temp.">{live ? (live.temp === null ? '–' : `${Math.round(live.temp)} °C`) : ''}</span>
      </>}
      <button className="btn sm icon ghost nl-edit" onClick={onEdit} title="Bearbeiten" aria-label={`${d.hostname} bearbeiten`}><Pencil size={14} /></button>
    </div>
  );
}

// a checkbox for several rows: on, off or partly on
function PickAll({ ids, selected, onChange, label }) {
  const ref = useRef(null);
  const on = ids.filter((id) => selected.has(id)).length;
  useEffect(() => { if (ref.current) ref.current.indeterminate = on > 0 && on < ids.length; }, [on, ids.length]);
  return (
    <span className="nl-pick">
      <input ref={ref} type="checkbox" aria-label={label} title={label} checked={ids.length > 0 && on === ids.length}
        onChange={() => onChange(ids, on < ids.length)} />
    </span>
  );
}

// what can be done with all chosen devices at once; a choice in a menu runs at once
function BulkBar({ chosen, kinds, locations, groups, plans = [], unifi, onDone, onClear }) {
  const [busy, setBusy] = useState(false);
  const [profiles, setProfiles] = useState([]);
  useEffect(() => { loadProfiles().then(setProfiles); }, []);
  const ids = chosen.map((d) => d.id);
  const n = chosen.length;
  const devices = n === 1 ? `„${chosen[0].hostname}“` : `${n} Geräte`;

  const run = async (body, message) => {
    setBusy(true);
    try {
      const r = await api.post('/api/net-devices/bulk', { ids, ...body });
      toast(message(r.count));
      onDone(body.action === 'delete');
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };
  const set = (values) => run({ action: 'set', values }, (c) => `${c} ${c === 1 ? 'Gerät' : 'Geräte'} geändert`);
  const remove = () => {
    const names = chosen.slice(0, 8).map((d) => `• ${d.hostname}`).join('\n') + (n > 8 ? `\n… und ${n - 8} weitere` : '');
    if (!window.confirm(`${devices} mit allen Messwerten löschen?\n\n${names}`)) return;
    run({ action: 'delete' }, (c) => `${c} ${c === 1 ? 'Gerät' : 'Geräte'} gelöscht`);
  };
  const check = () => run({ action: 'check' }, (c) => (c ? `${c} ${c === 1 ? 'Gerät wird' : 'Geräte werden'} geprüft` : 'Keines davon wird überwacht'));

  // notification groups: who gets the messages about these devices
  const group = async (v) => {
    if (v !== 'new') {
      const g = groups.find((x) => x.id === Number(v.slice(1)));
      const into = v[0] === '+';
      return run({ action: 'group', group: g.id, on: into }, (c) => (c ? `${counted(c, 'Gerät', 'Geräte')} ${into ? `zu „${g.name}“ hinzugefügt` : `aus „${g.name}“ entfernt`}` : `Schon in „${g.name}“`));
    }
    const name = window.prompt(`Name der neuen Benachrichtigungsgruppe für ${devices}`)?.trim();
    if (!name) return undefined;
    setBusy(true);
    try {
      await api.post('/api/notify-groups', { name, devices: ids });
      toast(`Gruppe „${name}“ angelegt. Benutzer fügst du unter Einstellungen → Meldungen hinzu.`);
      onDone(false);
    } catch (e) { toast(e.message, true); } finally { setBusy(false); }
    return undefined;
  };
  const groupOptions = [
    ...groups.map((g) => [`+${g.id}`, `Zu „${g.name}“ hinzufügen`]),
    ...groups.filter((g) => chosen.some((d) => d.groups.includes(g.id))).map((g) => [`-${g.id}`, `Aus „${g.name}“ entfernen`]),
    ...(isAdmin() ? [['new', 'Neue Gruppe …']] : []),
  ];

  // menus: the first entry is the label, choosing anything else acts and shows the label again
  const menu = (label, options, act) => (
    <select value="" disabled={busy} aria-label={label} onChange={(e) => { const v = e.target.value; if (v) act(v); }}>
      <option value="">{label}</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
  const monitorOptions = [['none', 'Keine'], ['ping', 'Ping'], ['snmp', 'Ping und SNMP (eigene Community)'],
    ...profiles.map((p) => [`snmp:${p.id}`, `Ping und SNMP · ${p.name} (${versionText(p.version)})`]),
    ...(unifi ? [['unifi', 'Status aus UniFi']] : [])];
  const allKinds = [...new Set([...KINDS, ...kinds])];

  return (
    <div className="bulk-bar nl-bulk">
      <CheckSquare size={16} />
      <strong>{n} ausgewählt</strong>
      <div className="spacer" />
      <button className="btn sm" disabled={busy} onClick={check}><RefreshCw size={14} /> Jetzt prüfen</button>
      {menu('Überwachung …', monitorOptions, (v) => set(v.startsWith('snmp:') ? { monitor: 'snmp', snmp_profile: Number(v.slice(5)) } : { monitor: v }))}
      {menu('Meldungen …', [['notify:1', 'Meldungen an'], ['notify:0', 'Meldungen aus'], ['off:1', 'Darf ausgeschaltet sein'], ['off:0', 'Muss erreichbar sein']],
        (v) => set(v.startsWith('notify:') ? { notify: v.endsWith('1') } : { may_be_off: v.endsWith('1') }))}
      {groupOptions.length > 0 && menu('Gruppe …', groupOptions, group)}
      {menu('Typ …', allKinds.map((k) => [k, k]), (v) => set({ kind: v }))}
      {menu('Standort …', [...locations.map((l) => [`=${l}`, l]), ['new', 'Neuer Standort …'], ...(locations.length ? [['clear', 'Standort entfernen']] : [])], (v) => {
        if (v === 'clear') return set({ location: null });
        const name = v === 'new' ? window.prompt(`Standort für ${devices}`)?.trim() : v.slice(1);
        if (name) set({ location: name });
      })}
      {plans.length > 1 && menu('Netzplan …', [['auto', 'Automatisch'], ...plans.map((p) => [`=${p.id}`, p.name])],
        (v) => set({ plan_id: v === 'auto' ? null : Number(v.slice(1)) }))}
      <button className="btn sm danger" disabled={busy} onClick={remove}><Trash2 size={14} /> Löschen</button>
      <button className="btn sm ghost" onClick={onClear}><X size={14} /> Aufheben</button>
    </div>
  );
}

const FILTERS = [['all', 'Alle'], ['up', 'Online'], ['down', 'Offline'], ['none', 'Nicht überwacht']];
const SORTS = { ip: 'IP-Adresse', name: 'Name', status: 'Status', topo: 'Topologie' };
const SORT_STORE = 'net-devices-sort';

export default function NetDevices({ devices, subnets, switchLabel, limits, onEdit, onProfiles, onUnifi, onChanged, initialQuery, plans }) {
  const [query, setQuery] = useState(initialQuery || '');
  const [filter, setFilter] = useState('all');
  const [kind, setKind] = useState('');
  const [group, setGroup] = useState(''); // id of a notification group, 'none' for devices without one
  const [notifyGroups, setNotifyGroups] = useState([]);
  useEffect(() => { api.get('/api/notify-groups').then(setNotifyGroups).catch(() => {}); }, [devices]);
  const [sort, setSortState] = useState(() => (localStorage.getItem(SORT_STORE) in SORTS ? localStorage.getItem(SORT_STORE) : 'ip'));
  const setSort = (v) => { setSortState(v); localStorage.setItem(SORT_STORE, v); };
  // topology: how devices hang on each other comes from the network plan
  const [plan, setPlan] = useState(null);
  const [planError, setPlanError] = useState('');
  const [folded, setFolded] = useState(() => new Set());
  const topo = sort === 'topo';
  usePoll(() => {
    if (!topo) return;
    api.get('/api/net-plan').then((p) => { setPlan(p); setPlanError(''); }).catch((e) => setPlanError(e.message));
  }, 120000, [topo, devices.length]);
  const [selected, setSelected] = useState(() => new Set());
  const anchor = useRef(null); // the last clicked row, start of a range picked with shift

  const subnetOf = (ip) => subnets.find((s) => ipInCidr(ip, s.cidr));
  const counts = useMemo(() => {
    const c = { all: devices.length, up: 0, down: 0, off: 0, none: 0 };
    for (const d of devices) { const s = stateOf(d); if (s in c) c[s] += 1; }
    return c;
  }, [devices]);
  const kinds = useMemo(() => [...new Set(devices.map((d) => d.kind).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de')), [devices]);

  // filtered devices, grouped by subnet in subnet order; everything else lands in "Sonstige"
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = devices.filter((d) => (filter === 'all' || stateOf(d) === filter || (filter === 'down' && stateOf(d) === 'off'))
      && (!kind || d.kind === kind)
      && (!group || (group === 'none' ? !d.groups.length : d.groups.includes(Number(group))))
      && (!q || [d.hostname, d.ip, d.mac, d.kind, d.location, d.ports, d.notes].some((v) => v && String(v).toLowerCase().includes(q))));
    const rank = { down: 0, unknown: 1, up: 2, off: 3, none: 4 };
    const cmp = {
      ip: (a, b) => (ipToNumber(a.ip) ?? Infinity) - (ipToNumber(b.ip) ?? Infinity) || a.hostname.localeCompare(b.hostname, 'de'),
      name: (a, b) => a.hostname.localeCompare(b.hostname, 'de', { numeric: true }),
      status: (a, b) => rank[stateOf(a)] - rank[stateOf(b)] || a.hostname.localeCompare(b.hostname, 'de'),
    }[sort];
    if (topo) {
      if (!plan) return [];
      const shownIds = new Set(list.map((d) => d.id));
      const byId = new Map(devices.map((d) => [d.id, d]));
      const t = topology(plan, devices, (a, b) => byId.get(a).hostname.localeCompare(byId.get(b).hostname, 'de', { numeric: true }));
      // a folded device hides everything behind it; a filter hides single rows, the others keep their place
      const items = [];
      const loose = [];
      const info = new Map();
      for (const id of t.order) {
        let up = t.parent.get(id);
        let hidden = false;
        while (up != null && !hidden) { hidden = folded.has(up); up = t.parent.get(up); }
        if (hidden || !shownIds.has(id)) continue;
        info.set(id, { depth: t.depth.get(id), kids: t.kids.get(id) || 0, folded: folded.has(id) });
        (t.loose.has(id) ? loose : items).push(byId.get(id));
      }
      return [
        items.length && { key: 'tree', title: 'Verbunden', note: 'nach Netzplan', items, info },
        loose.length && { key: 'loose', title: 'Ohne Verbindung im Netzplan', items: loose },
      ].filter(Boolean);
    }
    const bySubnet = new Map();
    for (const d of list) {
      const s = subnetOf(d.ip);
      const key = s ? s.id : 'other';
      if (!bySubnet.has(key)) bySubnet.set(key, { subnet: s, items: [] });
      bySubnet.get(key).items.push(d);
    }
    const ordered = [...subnets.filter((s) => bySubnet.has(s.id)).map((s) => bySubnet.get(s.id))];
    if (bySubnet.has('other')) ordered.push(bySubnet.get('other'));
    for (const g of ordered) g.items.sort(cmp);
    return ordered;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devices, subnets, query, filter, kind, group, sort, plan, folded]);
  const shown = groups.reduce((n, g) => n + g.items.length, 0);
  // only what is shown counts as chosen, so a filter never hides a device that would be deleted
  const visible = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const chosen = visible.filter((d) => selected.has(d.id));
  const locations = useMemo(() => [...new Set(devices.map((d) => d.location?.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de')), [devices]);

  const setMany = (ids, on) => setSelected((s) => {
    const next = new Set(s);
    for (const id of ids) { if (on) next.add(id); else next.delete(id); }
    return next;
  });
  const pick = (id, range) => {
    const at = visible.findIndex((d) => d.id === id);
    const from = range && anchor.current !== null ? visible.findIndex((d) => d.id === anchor.current) : -1;
    const on = !selected.has(id);
    if (from >= 0 && at >= 0) setMany(visible.slice(Math.min(from, at), Math.max(from, at) + 1).map((d) => d.id), on);
    else setMany([id], on);
    anchor.current = id;
  };
  const clear = () => { setSelected(new Set()); anchor.current = null; };
  // fold or unfold a device; with Alt also every device behind it
  const fold = (id, deep) => setFolded((f) => {
    const next = new Set(f);
    const close = !f.has(id);
    const ids = [id];
    if (deep && plan) {
      const t = topology(plan, devices, () => 0);
      for (let i = 0; i < ids.length; i++) for (const [c, p] of t.parent) if (p === ids[i]) ids.push(c);
    }
    for (const x of ids) { if (close) next.add(x); else next.delete(x); }
    return next;
  });
  useEffect(() => {
    if (!selected.size) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.modal-bg:not(.is-leaving)')) clear(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected.size]);

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="net-toolbar">
        <div className="seg" role="group" aria-label="Status">
          {FILTERS.map(([key, label]) => (
            <button key={key} className={filter === key ? 'on' : ''} onClick={() => setFilter(key)}>
              {label} <span className={`seg-count ${key === 'down' && counts.down ? 'err-text' : ''}`}>{key === 'down' ? counts.down + counts.off : counts[key]}</span>
            </button>
          ))}
        </div>
        <div className="search">
          <Search size={15} />
          <input aria-label="Geräte suchen" placeholder="Hostname, IP, MAC, Dienst…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Typ">
          <option value="">Alle Typen</option>
          {kinds.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
        {(notifyGroups.length > 0 || group) && (
          <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Benachrichtigungsgruppe">
            <option value="">Alle Gruppen</option>
            {notifyGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            <option value="none">Ohne Gruppe</option>
          </select>
        )}
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sortierung">
          {Object.entries(SORTS).map(([k, l]) => <option key={k} value={k}>Sortiert nach {l}</option>)}
        </select>
        <div className="net-actions">
          <button className="btn edit-only" onClick={onProfiles}><KeyRound size={15} /> SNMP-Zugänge</button>
          {onUnifi && <button className="btn edit-only" onClick={onUnifi} title="Geräte, die UniFi kennt, hier anlegen"><Download size={15} /> Aus UniFi</button>}
          <button className="btn primary" onClick={() => onEdit({})}><Plus size={16} /> Gerät</button>
        </div>
      </div>

      {chosen.length > 0 && (
        <BulkBar chosen={chosen} kinds={kinds} locations={locations} groups={notifyGroups} plans={plans} unifi={!!onUnifi} onClear={clear}
          onDone={(deleted) => { if (deleted) clear(); onChanged?.(); }} />
      )}

      {topo && !plan ? (
        <div className="card empty">{planError ? `Netzplan konnte nicht geladen werden: ${planError}` : 'Lade Netzplan…'}</div>
      ) : shown === 0 ? (
        <div className="card empty">
          {devices.length ? 'Keine Geräte für diesen Filter.' : `Noch keine Geräte erfasst. Lege eines an${onUnifi ? ', übernimm sie aus UniFi' : ''} oder nutze den Netzwerkscan unter „Werkzeuge“.`}
        </div>
      ) : (
        <div className={`card nl${topo ? ' topo' : ''}`}>
          <div className="nl-row nl-head">
            <PickAll ids={visible.map((d) => d.id)} selected={selected} onChange={setMany} label="Alle angezeigten auswählen" />
            <span>Gerät</span><span>IP-Adresse</span><span>Status</span><span>24 Stunden</span>
            <span className="nl-num">CPU</span><span className="nl-num">RAM</span><span className="nl-num">Temp.</span><span />
          </div>
          {groups.map((g) => (
            <section key={g.key ?? g.subnet?.id ?? 'other'}>
              {(groups.length > 1 || g.subnet) && (
                <h2 className="nl-group">
                  <PickAll ids={g.items.map((d) => d.id)} selected={selected} onChange={setMany} label={`Alle in „${g.title ?? (g.subnet ? g.subnet.name : 'Sonstige')}“ auswählen`} />
                  {g.title ?? (g.subnet ? g.subnet.name : 'Sonstige')}
                  {g.note && <span className="faint">{g.note}</span>}
                  {g.subnet && <span className="mono faint">{g.subnet.cidr}</span>}
                  {g.subnet?.vlan != null && g.subnet.vlan !== '' && <span className="faint">VLAN {g.subnet.vlan}</span>}
                  <span className="faint">{g.items.length} {g.items.length === 1 ? 'Gerät' : 'Geräte'}</span>
                </h2>
              )}
              {g.items.map((d) => <DeviceRow key={d.id} d={d} switchLabel={switchLabel(d)} limits={limits} onEdit={() => onEdit(d)}
                picked={selected.has(d.id)} onPick={(range) => pick(d.id, range)}
                tree={g.info && { ...g.info.get(d.id), onFold: (e) => fold(d.id, e.altKey) }} />)}
            </section>
          ))}
        </div>
      )}

    </div>
  );
}
