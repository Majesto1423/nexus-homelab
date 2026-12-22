import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BatteryCharging, Boxes, Cable, CircleHelp, Download, Eye, EyeOff, ExternalLink, Globe, Maximize2, Minus, Pencil, Plus, Power, RotateCcw, Router, Search, Trash2, X,
} from 'lucide-react';
import { api } from '../api.js';
import { canEdit } from '../access.js';
import { ipInCidr } from '../format.js';
import { portList } from '../rackModels.js';
import { H, MARGIN, W, labelAt, layoutPlan, pathOf, route } from '../netplanLayout.js';
import { downloadPlan } from '../netplanExport.js';
import { Field, LoadError, Modal, PageSkeleton, toast, usePoll } from './ui.jsx';
import { KIND_ICONS } from './NetDevices.jsx';
import { bits, speed } from './NetMonitor.jsx';
import { wakeDevice } from './NetTools.jsx';

export const LINK_KINDS = [['cable', 'Kabel'], ['fiber', 'Glasfaser'], ['wifi', 'WLAN'], ['virtual', 'Virtuell'], ['wan', 'Internet'], ['vpn', 'VPN']];
const KIND_TEXT = Object.fromEntries(LINK_KINDS);
const SOURCE_TEXT = { manual: 'selbst gezogen', rack: 'aus dem Serverschrank', proxmox: 'aus Proxmox', unifi: 'aus UniFi', auto: 'automatisch' };
const STATE_TEXT = { up: 'online', down: 'offline', warn: 'gestört', off: 'ausgeschaltet', unknown: 'wird geprüft', none: 'nicht überwacht' };
// marks for VLANs and subnets; mid tones that read on light and dark ground
const COLORS = ['#3a78c2', '#2e9468', '#c27a2c', '#9257b0', '#c4483f', '#5f7f99', '#a88f12', '#1f9aa0', '#b0507e', '#6d8f3a'];
const STORE = 'hl-netplan';
// the plan last looked at: an id, 'all', or 'main' (the server answers with the main plan)
const PLAN_STORE = 'hl-netplan-plan';
const readPlan = () => localStorage.getItem(PLAN_STORE) || 'main';
// how a node came into its plan
const PLAN_BY = { fixed: 'am Gerät festgelegt', unifi: 'laut UniFi', subnet: 'über das Subnetz', link: 'über seine Verbindungen', main: 'Hauptnetz' };
// the kind a new connection starts with
const kindFor = (a, b) => (a?.type === 'guest' || b?.type === 'guest' ? 'virtual' : a && b && a.plan !== b.plan ? 'vpn' : 'cable');
const ICONS = { ...KIND_ICONS, Internet: Globe, Patchfeld: Cable, USV: BatteryCharging };
const iconOf = (n) => ICONS[n.kind] || CircleHelp;
const SNAP = 4;

const readOpts = () => {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const snap = (v) => Math.round(v / SNAP) * SNAP;

let measure;
function fitText(text, max, font) {
  const t = String(text ?? '');
  if (!t) return '';
  measure ||= document.createElement('canvas').getContext('2d');
  measure.font = font;
  if (measure.measureText(t).width <= max) return t;
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measure.measureText(`${t.slice(0, mid)}…`).width <= max) lo = mid; else hi = mid - 1;
  }
  return `${t.slice(0, lo).trimEnd()}…`;
}

function rackPort(racks, ref) {
  if (!ref) return null;
  const dev = racks.find((r) => r.id === ref.device);
  const label = dev ? portList(dev)[ref.port]?.label : null;
  if (!label) return `Port ${ref.port + 1}`;
  return /^\d+$/.test(label) ? `Port ${label}` : label;
}

// the port of a link at one of its ends, as text
export const portAt = (l, key, racks) => (l.a === key ? l.a_port || rackPort(racks, l.a_rack) : l.b_port || rackPort(racks, l.b_rack));

// traffic from `from` towards the other end, from whichever end measures it (bit/s)
function flow(l, from) {
  const mine = l.a === from ? l.a_live : l.b_live;
  const theirs = l.a === from ? l.b_live : l.a_live;
  const rateMine = l.a === from ? l.a_rate : l.b_rate;
  const rateTheirs = l.a === from ? l.b_rate : l.a_rate;
  const down = mine?.out ?? theirs?.in ?? rateMine?.out ?? rateTheirs?.in ?? null;
  const up = mine?.in ?? theirs?.out ?? rateMine?.in ?? rateTheirs?.out ?? null;
  const sp = l.speed ?? mine?.speed ?? theirs?.speed ?? null;
  return { down, up, speed: sp };
}

function NodeBox({ n, p, sub, mark, dot, services, selected, dim, handle, fonts }) {
  const Icon = iconOf(n);
  const textW = W - 42 - (dot ? 24 : 12);
  return (
    <g className={`np-node s-${n.status || 'none'} ${selected ? 'sel' : ''} ${dim ? 'dim' : ''} t-${n.type} ${n.foreign ? 'foreign' : ''}`} transform={`translate(${p.x} ${p.y})`} data-node={n.key}>
      <rect className="np-box" width={W} height={H} />
      <Icon x={12} y={16} width={20} height={20} strokeWidth={1.75} className="np-icon" />
      <text x={42} y={22} className="np-name">{fitText(n.label, textW, fonts.name)}</text>
      <text x={42} y={39} className="np-sub">
        {mark && <tspan className="np-mark" style={{ fill: mark }}>■ </tspan>}
        {fitText(sub, textW - (mark ? 12 : 0), fonts.sub)}
      </text>
      {dot && <circle className={`np-dot ${dot}`} cx={W - 14} cy={14} r={4} />}
      {services > 0 && (
        <g className="np-svc" transform={`translate(${W - 30} ${H - 19})`}>
          <Boxes x={0} y={0} width={12} height={12} strokeWidth={2} />
          <text x={15} y={10}>{services}</text>
        </g>
      )}
      {handle && <circle className="np-handle" data-handle={n.key} data-export="skip" cx={W / 2} cy={H} r={6} />}
      <title>{[n.label, n.kind, n.ip, STATE_TEXT[n.status]].filter(Boolean).join(' · ')}</title>
    </g>
  );
}

function LinkForm({ form, nodes, racks, onClose, onSaved }) {
  const [v, setV] = useState({ kind: 'cable', a_port: '', b_port: '', label: '', ...form });
  const [busy, setBusy] = useState(false);
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const a = byKey.get(v.a);
  const options = nodes.filter((n) => n.key !== v.a).sort((x, y) => x.label.localeCompare(y.label, 'de', { numeric: true }));
  const set = (k, x) => setV((s) => ({ ...s, [k]: x }));
  const save = async (e) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const body = { a: v.a, b: v.b, kind: v.kind, a_port: v.a_port, b_port: v.b_port, label: v.label };
      if (v.manual) await api.put(`/api/net-links/${v.manual}`, body); else await api.post('/api/net-links', body);
      onSaved();
    } catch (err) {
      toast(err.message, true);
      setBusy(false);
    }
  };
  const remove = async () => {
    try {
      await api.del(`/api/net-links/${v.manual}`);
      onSaved();
    } catch (err) {
      toast(err.message, true);
    }
  };
  const portsOf = (key) => byKey.get(key)?.ports || [];
  return (
    <Modal title={v.manual ? 'Verbindung bearbeiten' : 'Verbindung anlegen'} onClose={onClose}
      footer={(
        <>
          {v.manual && <button className="btn danger" onClick={remove}><Trash2 size={15} /> Löschen</button>}
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Abbrechen</button>
          <button className="btn primary" onClick={save} disabled={busy || !v.b}>Speichern</button>
        </>
      )}>
      <form className="form-grid" onSubmit={save} autoComplete="off">
        <label className="field"><span>Von</span><input value={a?.label || ''} disabled /></label>
        <Field field={{ key: 'b', label: 'Nach', type: 'select', options: [['', '– Gerät wählen –'], ...options.map((n) => [n.key, `${n.label}${n.ip ? ` · ${n.ip}` : ''}`])] }}
          value={v.b} onChange={(k, x) => set(k, x)} />
        <Field field={{ key: 'kind', label: 'Art', type: 'select', options: LINK_KINDS }} value={v.kind} onChange={set} />
        <Field field={{ key: 'label', label: 'Bezeichnung', placeholder: 'z. B. Kabel 12, Wanddose Büro' }} value={v.label} onChange={set} />
        <label className="field">
          <span>Port bei {a?.label || 'A'}</span>
          <input value={v.a_port || ''} onChange={(e) => set('a_port', e.target.value)} list="np-ports-a" placeholder={rackPort(racks, form.a_rack) || 'z. B. Port 5'} />
          <datalist id="np-ports-a">{portsOf(v.a).map((p) => <option key={p} value={p} />)}</datalist>
        </label>
        <label className="field">
          <span>Port bei {byKey.get(v.b)?.label || 'B'}</span>
          <input value={v.b_port || ''} onChange={(e) => set('b_port', e.target.value)} list="np-ports-b" placeholder={rackPort(racks, form.b_rack) || 'z. B. eth0'} />
          <datalist id="np-ports-b">{portsOf(v.b).map((p) => <option key={p} value={p} />)}</datalist>
        </label>
        <p className="full faint np-form-hint">Heißt ein Port so wie am Gerät (SNMP), zeigt der Plan dort den aktuellen Durchsatz.</p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// a plan made by hand, or the name of a controller's plan; `plan` null = a new one
function PlanForm({ plan, count, onClose, onSaved }) {
  const [v, setV] = useState({ name: plan?.name || '', main: !!plan?.main });
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const r = plan
        ? await api.put(`/api/net-plans/${plan.id}`, { name: v.name, ...(v.main && !plan.main ? { main: true } : {}) })
        : await api.post('/api/net-plans', v);
      onSaved(r.id);
    } catch (err) {
      toast(err.message, true);
      setBusy(false);
    }
  };
  const remove = async () => {
    const what = plan.unifi ? ' Die UniFi-Anbindung wird mit entfernt.' : '';
    if (!window.confirm(`Netzplan „${plan.name}“ löschen?${what} Die Geräte bleiben erhalten und landen in einem anderen Netzplan.`)) return;
    try {
      await api.del(`/api/net-plans/${plan.id}`);
      onSaved(null);
    } catch (err) { toast(err.message, true); }
  };
  return (
    <Modal title={plan ? 'Netzplan bearbeiten' : 'Neuer Netzplan'} onClose={onClose}
      footer={(
        <>
          {plan && count > 1 && <button className="btn danger" onClick={remove}><Trash2 size={15} /> Löschen</button>}
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Abbrechen</button>
          <button className="btn primary" onClick={save} disabled={busy || !v.name.trim()}>Speichern</button>
        </>
      )}>
      <form className="form-grid" onSubmit={save} autoComplete="off">
        <Field field={{ key: 'name', label: 'Name', placeholder: 'z. B. Eltern, Büro, Gartenhaus', full: true }} value={v.name} onChange={(k, x) => setV((s) => ({ ...s, [k]: x }))} />
        <label className="check full">
          <input type="checkbox" checked={v.main} disabled={plan?.main} onChange={(e) => setV((s) => ({ ...s, main: e.target.checked }))} /> Hier läuft Nexus (Hauptnetz)
        </label>
        <p className="full faint np-form-hint">
          {plan?.unifi ? 'Der Name gilt auch für die UniFi-Anbindung (Einstellungen → UniFi). ' : ''}
          Geräte kommen über UniFi, ihr Subnetz (unter „Subnetze & VLANs“), eine Verbindung zu etwas aus dem Plan oder das Feld „Netzplan“ am Gerät in einen Plan.
          Was nirgends hingehört, landet im Hauptnetz; dort zeigt das Internet auch die Prüfung von Nexus.
        </p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

function Panel({ sel, data, byKey, links, onClose, onSelect, onLinkForm, onChanged, onAddDevice, editable, posMoved, onResetPos, vlanText, onPlan }) {
  const n = sel.type === 'node' ? byKey.get(sel.key) : null;
  const link = sel.type === 'link' ? links.find((l) => l.id === sel.key) : null;
  const [waking, setWaking] = useState(null);
  const hide = async (l) => {
    try {
      await api.post('/api/net-links', { a: l.a, b: l.b, hidden: true });
      toast('Verbindung ausgeblendet');
      onChanged();
    } catch (e) { toast(e.message, true); }
  };
  const unhide = async (h) => {
    try {
      await api.del(`/api/net-links/${h.id}`);
      onChanged();
    } catch (e) { toast(e.message, true); }
  };
  const remove = async (l) => {
    if (!window.confirm('Diese Verbindung löschen?')) return;
    try {
      await api.del(`/api/net-links/${l.manual}`);
      onChanged();
    } catch (e) { toast(e.message, true); }
  };
  const LinkActions = ({ l }) => (editable ? (
    <span className="np-actions">
      <button className="btn sm icon ghost" title="Bearbeiten" aria-label="Verbindung bearbeiten"
        onClick={() => onLinkForm({ a: l.a, b: l.b, kind: l.kind, a_port: l.a_port || '', b_port: l.b_port || '', label: l.label || '', manual: l.manual || null, a_rack: l.a_rack, b_rack: l.b_rack })}><Pencil size={14} /></button>
      {l.manual
        ? <button className="btn sm icon ghost" title="Löschen" aria-label="Verbindung löschen" onClick={() => remove(l)}><Trash2 size={14} /></button>
        : <button className="btn sm icon ghost" title="Ausblenden" aria-label="Verbindung ausblenden" onClick={() => hide(l)}><EyeOff size={14} /></button>}
    </span>
  ) : null);
  const linkFacts = (l, from) => {
    const f = flow(l, from);
    const here = portAt(l, from, data.racks);
    const there = portAt(l, l.a === from ? l.b : l.a, data.racks);
    return [
      KIND_TEXT[l.kind],
      here && `hier ${here}`,
      there && `dort ${there}`,
      f.speed && speed(f.speed),
      (f.down != null || f.up != null) && `↓ ${bits(f.down)} ↑ ${bits(f.up)}`,
      l.label,
    ].filter(Boolean).join(' · ');
  };

  if (link) {
    const a = byKey.get(link.a);
    const b = byKey.get(link.b);
    return (
      <aside className="np-panel">
        <div className="np-panel-head">
          <div><strong>Verbindung</strong><small>{KIND_TEXT[link.kind]} · {(link.sources || [link.source]).map((s) => SOURCE_TEXT[s]).join(', ')}</small></div>
          <button className="btn icon ghost" onClick={onClose} aria-label="Schließen"><X size={17} /></button>
        </div>
        <dl className="kv np-kv">
          <dt>Von</dt><dd><button className="np-ref" onClick={() => onSelect({ type: 'node', key: a.key })}>{a.label}</button>{portAt(link, a.key, data.racks) && <span className="mono faint"> {portAt(link, a.key, data.racks)}</span>}</dd>
          <dt>Nach</dt><dd><button className="np-ref" onClick={() => onSelect({ type: 'node', key: b.key })}>{b.label}</button>{portAt(link, b.key, data.racks) && <span className="mono faint"> {portAt(link, b.key, data.racks)}</span>}</dd>
          {flow(link, a.key).speed && <><dt>Geschwindigkeit</dt><dd>{speed(flow(link, a.key).speed)}</dd></>}
          {(flow(link, a.key).down != null || flow(link, a.key).up != null) && (
            <><dt>Durchsatz</dt><dd>{a.label} → {bits(flow(link, a.key).down)}<br />{b.label} → {bits(flow(link, a.key).up)}</dd></>
          )}
          {link.label && <><dt>Bezeichnung</dt><dd>{link.label}</dd></>}
          {link.detail && <><dt>Hinweis</dt><dd>{link.detail}</dd></>}
        </dl>
        <div className="np-panel-foot"><LinkActions l={link} /></div>
      </aside>
    );
  }
  if (!n) return null;

  const mine = links.filter((l) => l.a === n.key || l.b === n.key);
  const hidden = data.hidden.filter((h) => h.a === n.key || h.b === n.key);
  const Icon = iconOf(n);
  const facts = [
    ['IP-Adresse', n.ip && <span className="mono">{n.ip}</span>],
    ['MAC-Adresse', n.mac && <span className="mono">{n.mac}</span>],
    ['VLAN', vlanText(n)],
    ['Standort', n.location],
    ['Antwortzeit', (n.latency ?? n.wan?.latency) != null && `${(n.latency ?? n.wan.latency).toLocaleString('de-DE')} ms`],
    ['Paketverlust', n.wan?.loss > 0 && `${n.wan.loss} %`],
    ['Ursache', n.wan?.reason],
    ['Proxmox', n.pve ? `Node ${n.pve.node}${n.pve.online ? '' : ' (offline)'}` : n.guest ? `${n.guest.type === 'qemu' ? 'VM' : 'Container'} ${n.guest.vmid} auf ${n.guest.node}` : null],
    ['UniFi', n.unifi && [n.unifi.model, n.unifi.essid, n.unifi.signal != null && `${n.unifi.signal} dBm`].filter(Boolean).join(' · ')],
    // in the view of all plans, and for the far end of a line into another plan
    ['Netzplan', (data.plan === 'all' || n.foreign) && data.plans.length > 1 && (
      <>
        <button className="np-ref" onClick={() => onPlan?.(n.plan)}>{data.plans.find((p) => p.id === n.plan)?.name}</button>
        {n.type !== 'inet' && PLAN_BY[n.planBy] && <span className="faint"> · {PLAN_BY[n.planBy]}</span>}
      </>
    )],
    ['Öffentliche IP', n.type === 'inet' && n.ip && <span className="mono">{n.ip}</span>],
  ].filter(([, x]) => x !== null && x !== undefined && x !== false && x !== '');
  if (n.type === 'inet') facts.splice(0, 1);
  const canAdd = ['rack', 'node', 'guest', 'unifi', 'client'].includes(n.type) && onAddDevice && editable;

  return (
    <aside className="np-panel">
      <div className="np-panel-head">
        <Icon size={22} className="np-panel-icon" />
        <div>
          <strong>{n.label}</strong>
          <small>{[n.kind, n.status && n.status !== 'none' && STATE_TEXT[n.status]].filter(Boolean).join(' · ') || ' '}</small>
        </div>
        <button className="btn icon ghost" onClick={onClose} aria-label="Schließen"><X size={17} /></button>
      </div>
      {facts.length > 0 && <dl className="kv np-kv">{facts.map(([k, x]) => <Fragment key={k}><dt>{k}</dt><dd>{x}</dd></Fragment>)}</dl>}
      {n.services?.length > 0 && (
        <div className="np-sec">
          <h3>Dienste</h3>
          {n.services.map((s) => (
            <Link key={s.id} to={`/services/${s.id}`} className="np-svc-line"><span className={`dot ${s.status === 'up' ? 'up' : s.status === 'down' ? 'down' : s.status === 'paused' ? 'paused' : ''}`} />{s.name}</Link>
          ))}
        </div>
      )}
      <div className="np-sec">
        <h3>Verbindungen <span className="faint">{mine.length}</span></h3>
        {!mine.length && <p className="faint np-empty">Noch mit nichts verbunden.{editable ? ' Zieh vom Punkt unter dem Gerät eine Linie zu einem anderen, oder leg sie hier an.' : ''}</p>}
        {mine.map((l) => {
          const other = byKey.get(l.a === n.key ? l.b : l.a);
          return (
            <div key={l.id} className="np-link-row">
              <div>
                <button className="np-ref" onClick={() => onSelect({ type: 'node', key: other.key })}>{other.label}</button>
                <small>{linkFacts(l, n.key)}</small>
                {l.source !== 'manual' && <small className="faint">{(l.sources || [l.source]).map((s) => SOURCE_TEXT[s]).join(', ')}</small>}
              </div>
              <LinkActions l={l} />
            </div>
          );
        })}
        {editable && <button className="btn sm" onClick={() => onLinkForm({ a: n.key, b: '', kind: kindFor(n, null) })}><Plus size={14} /> Verbindung</button>}
      </div>
      {editable && hidden.length > 0 && (
        <div className="np-sec">
          <h3>Ausgeblendet</h3>
          {hidden.map((h) => {
            const other = byKey.get(h.a === n.key ? h.b : h.a);
            return (
              <div key={h.id} className="np-link-row">
                <div><span>{other?.label}</span></div>
                <span className="np-actions"><button className="btn sm icon ghost" title="Wieder zeigen" aria-label="Wieder zeigen" onClick={() => unhide(h)}><Eye size={14} /></button></span>
              </div>
            );
          })}
        </div>
      )}
      <div className="np-panel-foot">
        {n.href && <Link className="btn sm" to={n.href}><ExternalLink size={14} /> Öffnen</Link>}
        {n.type === 'device' && n.mac && n.status !== 'up' && editable && (
          <button className="btn sm" disabled={waking !== null} onClick={async () => {
            setWaking(0);
            try { await wakeDevice({ id: n.id, hostname: n.label, ip: n.ip }, setWaking); } catch (e) { toast(e.message, true); } finally { setWaking(null); }
          }}><Power size={14} /> {waking !== null ? `Wecke … ${waking ? `${waking} s` : ''}` : 'Aufwecken'}</button>
        )}
        {canAdd && <button className="btn sm" onClick={() => onAddDevice({ hostname: n.label, ip: n.ip || '', mac: n.mac || '', kind: n.kind || '', monitor: n.ip ? 'ping' : n.mac && (n.type === 'unifi' || n.type === 'client') ? 'unifi' : 'none' })}><Plus size={14} /> Als Gerät erfassen</button>}
        {editable && posMoved && <button className="btn sm ghost" onClick={onResetPos} title="Wieder automatisch anordnen"><RotateCcw size={14} /> Platz zurücksetzen</button>}
      </div>
    </aside>
  );
}

// `mini`: the whole plan, fitted to its box, without tools (dashboard). `explore` (with mini, the enlarged
// dashboard module): still read-only, but it can be moved and zoomed and a click shows the device.
export default function NetPlan({ mini = false, explore = false, subnets = [], version = 0, onAddDevice, onPlans }) {
  const [data, setData] = useState(null);
  const [want, setWant] = useState(readPlan);
  const wantRef = useRef(want);
  wantRef.current = want;
  const [planForm, setPlanForm] = useState(null);
  const [error, setError] = useState(null);
  const [opts, setOpts] = useState(() => ({ color: 'status', vms: true, services: true, clients: false, ...readOpts() }));
  const [sel, setSel] = useState(null);
  const [query, setQuery] = useState('');
  const [view, setView] = useState(null);
  const [moving, setMoving] = useState(null);
  const [draft, setDraft] = useState(null);
  const [linkForm, setLinkForm] = useState(null);
  const [fontsReady, setFontsReady] = useState(0);
  const editable = !mini && canEdit('network');
  const interactive = !mini || explore;
  const svgRef = useRef(null);
  const stageRef = useRef(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const gesture = useRef(null);
  const pointers = useRef(new Map());

  const load = () => {
    const asked = want;
    return api.get(`/api/net-plan?plan=${encodeURIComponent(asked)}`).then((d) => {
      // switched to another plan meanwhile
      if (wantRef.current !== asked) return;
      setData(d);
      setError(null);
    }).catch((e) => { if (wantRef.current === asked) setError(e); });
  };
  usePoll(load, 30000, [version, want]);
  const choosePlan = (id) => {
    const v = String(id);
    localStorage.setItem(PLAN_STORE, v);
    setSel(null);
    setQuery('');
    setWant(v);
  };
  const plansJson = JSON.stringify(data?.plans || null);
  useEffect(() => { if (data?.plans) onPlans?.(data.plans); }, [plansJson]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!mini) localStorage.setItem(STORE, JSON.stringify(opts)); }, [opts, mini]);
  useEffect(() => { document.fonts?.ready.then(() => setFontsReady((x) => x + 1)); }, []);

  const fonts = useMemo(() => {
    const family = getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'sans-serif';
    return { name: `600 13px ${family}`, sub: `400 11.5px ${family}` };
  }, [fontsReady]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- what is shown and where
  // clients the controller knows but nobody documented: many phones and plugs, so only on request
  const nodes = useMemo(() => (data ? data.nodes.filter((n) => (opts.vms || n.layer !== 'vm') && (opts.clients || n.layer !== 'client')) : []), [data, opts.vms, opts.clients]);
  const hasClients = !!data?.nodes.some((n) => n.layer === 'client');
  const byKey = useMemo(() => new Map(nodes.map((n) => [n.key, n])), [nodes]);
  const links = useMemo(() => (data ? data.links.filter((l) => byKey.has(l.a) && byKey.has(l.b)) : []), [data, byKey]);
  const linkById = useMemo(() => new Map(links.map((l) => [l.id, l])), [links]);
  const shape = useMemo(() => `${nodes.map((n) => n.key).join(',')}|${links.map((l) => l.id).join(',')}`, [nodes, links]);
  const auto = useMemo(() => layoutPlan(nodes, links), [shape]); // eslint-disable-line react-hooks/exhaustive-deps
  const saved = data?.pos || {};
  const posOf = (k) => {
    if (moving?.key === k) return moving;
    const s = saved[k];
    return s ? { x: s[0], y: s[1] } : auto.pos.get(k) || { x: MARGIN, y: MARGIN };
  };
  const isAuto = (k) => !saved[k] && moving?.key !== k;

  const subnetOf = (ip) => (ip ? subnets.find((s) => ipInCidr(ip, s.cidr)) : null);
  const vlanOf = (n) => n.vlan ?? subnetOf(n.ip)?.vlan ?? null;
  const vlanText = (n) => {
    const v = vlanOf(n);
    const s = subnetOf(n.ip);
    return v == null && !s ? null : [v != null && v !== '' ? `VLAN ${v}` : null, s?.name].filter(Boolean).join(' · ');
  };
  // marking by plan only makes sense where several plans are shown
  const all = data?.plan === 'all';
  const planName = (id) => data?.plans?.find((p) => p.id === id)?.name || '';
  const color = opts.color === 'plan' && !all ? 'status' : opts.color;
  const groupOf = (n) => (color === 'vlan' ? vlanOf(n) : color === 'plan' ? n.plan : subnetOf(n.ip)?.id);
  const groups = useMemo(() => {
    if (color === 'status') return [];
    if (color === 'plan') return (data?.plans || []).map((p, i) => ({ key: p.id, label: p.name, color: COLORS[i % COLORS.length] }));
    const keys = new Map();
    for (const n of nodes) {
      const k = groupOf(n);
      if (k === null || k === undefined || k === '' || keys.has(k)) continue;
      const s = color === 'subnet' ? subnets.find((x) => x.id === k) : null;
      keys.set(k, { key: k, label: color === 'vlan' ? `VLAN ${k}` : `${s.name} · ${s.cidr}` });
    }
    return [...keys.values()].sort((a, b) => String(a.key).localeCompare(String(b.key), 'de', { numeric: true }))
      .map((g, i) => ({ ...g, color: COLORS[i % COLORS.length] }));
  }, [nodes, subnets, color, plansJson]); // eslint-disable-line react-hooks/exhaustive-deps
  const markOf = (n) => {
    if (color === 'status') return null;
    return groups.find((g) => g.key === groupOf(n))?.color || null;
  };

  // the port a device hangs on, shown under its address
  const uplinkPort = (k) => {
    const p = auto.parent.get(k);
    const l = p && linkById.get(p.link.id);
    return l ? portAt(l, p.key, data.racks) : null;
  };

  const q = query.trim().toLowerCase();
  const matches = (n) => !q || [n.label, n.ip, n.mac, n.kind].some((x) => x && String(x).toLowerCase().includes(q));

  // ---- view: pan and zoom
  const box = () => {
    let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
    for (const n of nodes) {
      const p = posOf(n.key);
      x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x + W); y2 = Math.max(y2, p.y + H);
    }
    if (auto.looseLabel) { y1 = Math.min(y1, auto.looseLabel.y - 14); }
    if (!Number.isFinite(x1)) return { x: 0, y: 0, w: 400, h: 300 };
    return { x: x1 - 24, y: y1 - 24, w: x2 - x1 + 48, h: y2 - y1 + 48 };
  };
  // `readable`: a big plan is not shrunk until nothing can be read; it starts at the top, around the internet
  const fit = (readable = false) => {
    const el = stageRef.current;
    if (!el || !nodes.length) return;
    // the box's own size: while the enlarged dashboard module grows, it is still scaled
    const r = { width: el.clientWidth, height: el.clientHeight };
    const b = box();
    // the miniature always shows everything, however small
    let k = clamp(Math.min(r.width / b.w, r.height / b.h), mini ? 0.02 : 0.2, mini ? 1 : 1.1);
    // explored on a small screen the whole plan would be dots: start readable there too
    if (readable && (!mini || (explore && k < 0.4)) && k < 0.75) {
      k = 0.75;
      const root = auto.roots[0] ? posOf(auto.roots[0]) : null;
      const cx = root ? root.x + W / 2 : b.x + b.w / 2;
      setView({ k, x: clamp(r.width / 2 - cx * k, r.width - (b.x + b.w) * k, -b.x * k), y: (explore ? 52 : 12) - b.y * k }); // below the zoom buttons
      return;
    }
    setView({ k, x: (r.width - b.w * k) / 2 - b.x * k, y: (r.height - b.h * k) / 2 - b.y * k });
  };
  // a plan of its own: shown anew from the top
  const fittedPlan = useRef(null);
  useLayoutEffect(() => {
    if (!data) return;
    if (view === null || (mini && !explore) || fittedPlan.current !== data.plan) {
      fittedPlan.current = data.plan;
      fit(true);
    }
  }, [data, shape]); // eslint-disable-line react-hooks/exhaustive-deps
  // the miniature follows its box; explored, only a new size fits again (not every reload)
  const fitted = useRef('');
  useEffect(() => {
    if (!mini || !stageRef.current) return undefined;
    const el = stageRef.current;
    if (explore) fitted.current = `${el.clientWidth}x${el.clientHeight}`; // the first fit (readable) is done
    const ro = new ResizeObserver(() => {
      const size = `${el.clientWidth}x${el.clientHeight}`;
      if (explore && size === fitted.current) return;
      fitted.current = size;
      fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [mini, explore, explore ? data !== null : data]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoomAt = (base, factor, cx, cy) => {
    const r = svgRef.current.getBoundingClientRect();
    const px = cx - r.left;
    const py = cy - r.top;
    const k = clamp(base.k * factor, mini ? 0.02 : 0.2, 2.5);
    return { k, x: px - ((px - base.x) * k) / base.k, y: py - ((py - base.y) * k) / base.k };
  };
  const zoomBy = (factor) => {
    const r = svgRef.current.getBoundingClientRect();
    setView((v) => zoomAt(v, factor, r.left + r.width / 2, r.top + r.height / 2));
  };
  useEffect(() => {
    const el = svgRef.current;
    if (!el || !interactive) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      setView((v) => v && zoomAt(v, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [interactive, data !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const centerOn = (k) => {
    const r = stageRef.current.getBoundingClientRect();
    const p = posOf(k);
    const z = Math.max(viewRef.current?.k || 1, 0.8);
    setView({ k: z, x: r.width / 2 - (p.x + W / 2) * z, y: r.height / 2 - (p.y + H / 2) * z });
  };

  // a box the side panel would cover moves to the left
  const reveal = (k) => {
    const el = stageRef.current;
    const v0 = viewRef.current;
    if (!el || !v0) return;
    const r = el.getBoundingClientRect();
    const p = posOf(k);
    const right = (p.x + W) * v0.k + v0.x;
    const free = r.width > 700 ? r.width - 360 : r.width;
    const bottom = (p.y + H) * v0.k + v0.y;
    const freeH = r.width > 700 ? r.height : r.height * 0.42;
    if (right > free || bottom > freeH) {
      setView({ ...v0, x: right > free ? v0.x - (right - free) - 24 : v0.x, y: bottom > freeH ? v0.y - (bottom - freeH) - 24 : v0.y });
    }
  };

  // ---- pointer: pan, move a box, draw a connection
  const toWorld = (e) => {
    const r = svgRef.current.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (e.clientX - r.left - v.x) / v.k, y: (e.clientY - r.top - v.y) / v.k };
  };
  const savePos = async (key, x, y) => {
    setData((d) => ({ ...d, pos: { ...d.pos, [key]: [x, y] } }));
    setMoving(null);
    try {
      await api.put('/api/net-plan/positions', { plan: data.plan, pos: { [key]: [x, y] } });
    } catch (e) {
      toast(e.message, true);
      load();
    }
  };
  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    svgRef.current.setPointerCapture?.(e.pointerId);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      setMoving(null);
      setDraft(null);
      gesture.current = { mode: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, view: viewRef.current, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      return;
    }
    const start = { x: e.clientX, y: e.clientY };
    const handle = e.target.closest?.('[data-handle]');
    const nodeEl = e.target.closest?.('[data-node]');
    const linkEl = e.target.closest?.('[data-link]');
    if (handle && editable) {
      gesture.current = { mode: 'link', from: handle.dataset.handle, start };
    } else if (nodeEl) {
      const key = nodeEl.dataset.node;
      gesture.current = { mode: editable ? 'node' : 'pan', key, start, view: viewRef.current, origin: posOf(key), select: { type: 'node', key } };
    } else {
      gesture.current = { mode: 'pan', start, view: viewRef.current, select: linkEl ? { type: 'link', key: linkEl.dataset.link } : null };
    }
  };
  const onPointerMove = (e) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    if (g.mode === 'pinch') {
      const [a, b] = [...pointers.current.values()];
      if (!b) return;
      setView(zoomAt(g.view, Math.hypot(a.x - b.x, a.y - b.y) / g.dist, g.mid.x, g.mid.y));
      return;
    }
    const dx = e.clientX - g.start.x;
    const dy = e.clientY - g.start.y;
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    g.moved = true;
    if (g.mode === 'pan') setView({ ...g.view, x: g.view.x + dx, y: g.view.y + dy });
    else if (g.mode === 'node') {
      const k = viewRef.current.k;
      g.last = { key: g.key, x: snap(g.origin.x + dx / k), y: snap(g.origin.y + dy / k) };
      setMoving(g.last);
    } else if (g.mode === 'link') setDraft({ from: g.from, ...toWorld(e) });
  };
  const onPointerUp = (e) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (!g) return;
    if (g.mode === 'pinch') {
      if (!pointers.current.size) gesture.current = null;
      return;
    }
    gesture.current = null;
    if (e.type === 'pointercancel') { setMoving(null); setDraft(null); return; }
    if (g.mode === 'link') {
      setDraft(null);
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-node]')?.dataset.node;
      if (target && target !== g.from) setLinkForm({ a: g.from, b: target, kind: kindFor(byKey.get(g.from), byKey.get(target)) });
      else if (!g.moved) setSel({ type: 'node', key: g.from });
      return;
    }
    if (g.mode === 'node' && g.moved && g.last) { savePos(g.last.key, g.last.x, g.last.y); return; }
    if (!g.moved) {
      setSel(g.select);
      if (g.select?.type === 'node') reveal(g.select.key);
    }
  };

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !linkForm) setSel(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [linkForm]);
  // the selection disappears with its node, e.g. after hiding the VMs
  useEffect(() => {
    if (sel?.type === 'node' && !byKey.has(sel.key)) setSel(null);
    if (sel?.type === 'link' && !links.some((l) => l.id === sel.key)) setSel(null);
  }, [byKey, links]); // eslint-disable-line react-hooks/exhaustive-deps

  const rearrange = async () => {
    if (!window.confirm(`Alle Geräte${data.plans.length > 1 ? (all ? ' in der Ansicht „Alle“' : ` in „${planName(data.plan)}“`) : ''} wieder automatisch anordnen? Selbst verschobene Plätze gehen dabei verloren.`)) return;
    try {
      const r = await api.put('/api/net-plan/positions', { plan: data.plan, reset: true });
      setData((d) => ({ ...d, pos: r.pos }));
      setView(null);
    } catch (e) { toast(e.message, true); }
  };
  const resetOne = async (key) => {
    try {
      const r = await api.put('/api/net-plan/positions', { plan: data.plan, pos: { [key]: null } });
      setData((d) => ({ ...d, pos: r.pos }));
    } catch (e) { toast(e.message, true); }
  };
  const exportAs = async (format) => {
    try {
      const background = getComputedStyle(stageRef.current).getPropertyValue('--surface').trim() || '#ffffff';
      const keep = sel;
      setSel(null);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await downloadPlan(svgRef.current, box(), format, background);
      setSel(keep);
    } catch (e) { toast(e.message || 'Export fehlgeschlagen', true); }
  };
  const search = (e) => {
    e.preventDefault();
    const hit = nodes.find(matches);
    if (!hit) { toast('Nichts gefunden', true); return; }
    setSel({ type: 'node', key: hit.key });
    centerOn(hit.key);
  };

  if (error && !data) return <LoadError error={error} onRetry={() => { setError(null); load(); }} />;
  if (!data) return mini ? <div className="np-mini-empty" /> : <PageSkeleton />;

  const selLinks = new Set(sel?.type === 'node' ? links.filter((l) => l.a === sel.key || l.b === sel.key).map((l) => l.id) : sel?.type === 'link' ? [sel.key] : []);
  const tree = new Set([...auto.parent.values()].map((p) => p.link.id));
  const v = view || { x: 0, y: 0, k: 1 };

  const linkEls = links.map((l) => {
    // tree links run from the parent down; the others from a to b
    const childKey = auto.parent.get(l.b)?.link.id === l.id ? l.b : auto.parent.get(l.a)?.link.id === l.id ? l.a : l.b;
    const parentKey = childKey === l.a ? l.b : l.a;
    const p = posOf(parentKey);
    const c = posOf(childKey);
    const trunk = tree.has(l.id) && isAuto(parentKey) && isAuto(childKey) ? auto.comb.get(childKey)?.trunk ?? null : null;
    const pts = route(p, c, trunk);
    const child = byKey.get(childKey);
    const f = flow(l, parentKey);
    const at = !mini && trunk === null ? labelAt(pts) : null;
    const rate = f.down != null || f.up != null ? `↓ ${bits(f.down)}  ↑ ${bits(f.up)}` : null;
    const dim = q && !(matches(byKey.get(l.a)) || matches(byKey.get(l.b)));
    return (
      <g key={l.id} data-link={l.id} className={`np-link k-${l.kind} ${child?.status === 'down' ? 'down' : ''} ${selLinks.has(l.id) ? 'hl' : ''} ${dim ? 'dim' : ''}`}>
        <path className="np-hit" d={pathOf(pts)} data-export="skip" />
        <path className="np-line" d={pathOf(pts)} />
        {/* a slow trickle from the parent down to a device that answers; skipped in exports */}
        {child?.status === 'up' && byKey.get(parentKey)?.status !== 'down' && <path className="np-flow" d={pathOf(pts)} data-export="skip" />}
        {at && rate && v.k >= 0.6 && <text className="np-rate" x={at.x} y={at.y} textAnchor={at.anchor}>{rate}</text>}
        <title>{[`${byKey.get(l.a)?.label} ↔ ${byKey.get(l.b)?.label}`, KIND_TEXT[l.kind], rate].filter(Boolean).join(' · ')}</title>
      </g>
    );
  });

  const nodeEls = nodes.map((n) => {
    const port = uplinkPort(n.key);
    const sub = n.foreign ? `in „${planName(n.plan)}“`
      : n.type === 'inet' ? n.ip || (n.wan || !n.href ? '' : 'Öffentliche IP unbekannt')
        : [n.ip || n.kind || (n.type === 'rack' ? 'im Serverschrank' : ''), port].filter(Boolean).join(' · ');
    const dot = { up: 'up', down: 'down', warn: 'warn', off: 'off', unknown: 'unknown' }[n.status] || null;
    return (
      <NodeBox key={n.key} n={n} p={posOf(n.key)} sub={sub} mark={markOf(n)} dot={dot} fonts={fonts}
        services={opts.services ? n.services?.length : 0} selected={sel?.type === 'node' && sel.key === n.key}
        dim={q && !matches(n)} handle={editable && n.type !== 'client'} />
    );
  });

  const svg = (
    <svg ref={svgRef} className="np-svg" onPointerDown={interactive ? onPointerDown : undefined} onPointerMove={interactive ? onPointerMove : undefined}
      onPointerUp={interactive ? onPointerUp : undefined} onPointerCancel={interactive ? onPointerUp : undefined} role="img" aria-label="Netzplan">
      <g data-view transform={`translate(${v.x} ${v.y}) scale(${v.k})`}>
        <g className="np-links">{linkEls}</g>
        {auto.looseLabel && <text className="np-group-label" x={auto.looseLabel.x} y={auto.looseLabel.y}>Ohne Verbindung</text>}
        <g className="np-nodes">{nodeEls}</g>
        {draft && (() => {
          const p = posOf(draft.from);
          return <path className="np-draft" data-export="skip" d={`M${p.x + W / 2} ${p.y + H} L${draft.x} ${draft.y}`} />;
        })()}
      </g>
    </svg>
  );

  // several plans: which one the dashboard module shows
  const planPick = data.plans.length > 1 && (
    <select className="np-plan-pick" value={String(data.plan)} onChange={(e) => choosePlan(e.target.value)} aria-label="Netzplan">
      {data.plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      <option value="all">Alle</option>
    </select>
  );
  const unifiErrors = (data.unifi?.errors || []).filter((e) => all || e.plan === data.plan);
  const current = all ? null : data.plans.find((p) => p.id === data.plan);

  if (mini && explore && nodes.length) {
    return (
      <div className={`np-mini np-explore ${sel ? 'with-panel' : ''}`} ref={stageRef}>
        {svg}
        <div className="btn-group np-zoom np-explore-zoom">
          <button className="btn sm icon" onClick={() => zoomBy(1 / 1.25)} aria-label="Verkleinern" title="Verkleinern"><Minus size={15} /></button>
          <button className="btn sm icon" onClick={() => zoomBy(1.25)} aria-label="Vergrößern" title="Vergrößern"><Plus size={15} /></button>
          <button className="btn sm" onClick={() => fit()} title="Ganzen Plan zeigen"><Maximize2 size={14} /> Einpassen</button>
        </div>
        <div className="np-legend" aria-hidden="true">
          {LINK_KINDS.filter(([k]) => links.some((l) => l.kind === k)).map(([k, label]) => (
            <span key={k}><svg width="26" height="8"><path className={`np-line k-${k}`} d="M1 4 H25" /></svg>{label}</span>
          ))}
          {groups.map((g) => <span key={g.key}><i style={{ background: g.color }} />{g.label}</span>)}
        </div>
        {planPick}
        {sel && (
          <Panel sel={sel} data={data} byKey={byKey} links={links} editable={false} vlanText={vlanText}
            onClose={() => setSel(null)} onSelect={(s) => { setSel(s); if (s.type === 'node') centerOn(s.key); }}
            onLinkForm={() => {}} onChanged={load} onPlan={choosePlan} />
        )}
      </div>
    );
  }
  if (mini) {
    return <div className="np-mini" ref={stageRef}>{nodes.length ? svg : <div className="empty">Noch keine Geräte im Netzplan.</div>}</div>;
  }

  const movedSel = sel?.type === 'node' && !!saved[sel.key];
  return (
    <div className="np">
      <div className="np-plans">
        <div className="seg np-plan-tabs" role="tablist" aria-label="Netzpläne">
          {data.plans.map((p) => (
            <button key={p.id} role="tab" aria-selected={data.plan === p.id} className={data.plan === p.id ? 'on' : ''} onClick={() => choosePlan(p.id)}
              title={[p.unifi && 'Aus UniFi', p.main && 'Hauptnetz: hier läuft Nexus'].filter(Boolean).join(' · ') || undefined}>
              {p.unifi && <Router size={13} aria-hidden="true" />}{p.name}
            </button>
          ))}
          {data.plans.length > 1 && <button role="tab" aria-selected={all} className={all ? 'on' : ''} onClick={() => choosePlan('all')}>Alle</button>}
        </div>
        {editable && current && <button className="btn sm icon ghost" onClick={() => setPlanForm(current)} title="Netzplan umbenennen oder löschen" aria-label="Netzplan bearbeiten"><Pencil size={14} /></button>}
        {editable && <button className="btn sm ghost" onClick={() => setPlanForm({})}><Plus size={14} /> Netzplan</button>}
      </div>
      <div className="net-toolbar np-toolbar">
        <form className="search" onSubmit={search}>
          <Search size={15} />
          <input placeholder="Gerät, IP oder MAC suchen" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Im Netzplan suchen" />
        </form>
        <select value={color} onChange={(e) => setOpts((o) => ({ ...o, color: e.target.value }))} aria-label="Markierung">
          <option value="status">Nur Status</option>
          <option value="vlan">VLANs markieren</option>
          <option value="subnet">Subnetze markieren</option>
          {all && <option value="plan">Netzpläne markieren</option>}
        </select>
        <label className="check"><input type="checkbox" checked={opts.vms} onChange={(e) => setOpts((o) => ({ ...o, vms: e.target.checked }))} /> VMs & Container</label>
        {hasClients && <label className="check" title="Geräte, die UniFi kennt, die aber nicht unter „Geräte“ erfasst sind"><input type="checkbox" checked={opts.clients} onChange={(e) => setOpts((o) => ({ ...o, clients: e.target.checked }))} /> UniFi-Clients</label>}
        <label className="check"><input type="checkbox" checked={opts.services} onChange={(e) => setOpts((o) => ({ ...o, services: e.target.checked }))} /> Dienste</label>
        <div className="spacer" />
        <div className="btn-group np-zoom">
          <button className="btn icon" onClick={() => zoomBy(1 / 1.25)} aria-label="Verkleinern" title="Verkleinern"><Minus size={15} /></button>
          <button className="btn icon" onClick={() => zoomBy(1.25)} aria-label="Vergrößern" title="Vergrößern"><Plus size={15} /></button>
          <button className="btn" onClick={() => fit()} title="Ganzen Plan zeigen"><Maximize2 size={15} /> Einpassen</button>
        </div>
        {editable && <button className="btn" onClick={rearrange} title="Alle Plätze wieder automatisch"><RotateCcw size={15} /> Neu anordnen</button>}
        <div className="btn-group" role="group" aria-label="Exportieren">
          <button className="btn" onClick={() => exportAs('svg')} title="Als SVG herunterladen"><Download size={15} /> SVG</button>
          <button className="btn" onClick={() => exportAs('png')} title="Als PNG herunterladen">PNG</button>
        </div>
      </div>
      <div className={`np-stage ${sel ? 'with-panel' : ''}`} ref={stageRef}>
        {nodes.length <= 1 ? (
          <div className="empty np-empty-plan">
            {data.plans.length > 1 && current
              ? `In „${current.name}“ ist noch nichts. Geräte kommen über UniFi, ihr Subnetz, eine Verbindung zu etwas aus diesem Plan oder das Feld „Netzplan“ am Gerät hierher.`
              : 'Noch keine Geräte erfasst. Sobald unter „Geräte“ etwas steht, Kabel im Serverschrank gezogen sind oder Proxmox angebunden ist, entsteht hier der Plan.'}
          </div>
        ) : svg}
        <div className="np-legend" aria-hidden="true">
          {LINK_KINDS.filter(([k]) => links.some((l) => l.kind === k)).map(([k, label]) => (
            <span key={k}><svg width="26" height="8"><path className={`np-line k-${k}`} d="M1 4 H25" /></svg>{label}</span>
          ))}
          {groups.map((g) => <span key={g.key}><i style={{ background: g.color }} />{g.label}</span>)}
          {editable && <span className="np-tip">Ziehen verschiebt · Punkt unter einem Gerät zieht eine Verbindung{all ? ', zwischen zwei Plänen als VPN' : ''}</span>}
          {unifiErrors.map((e) => <span key={e.plan} className="err-text">UniFi{data.plans.length > 1 ? ` (${e.name})` : ''}: {e.error}</span>)}
        </div>
        {sel && (
          <Panel sel={sel} data={data} byKey={byKey} links={links} editable={editable} vlanText={vlanText}
            onClose={() => setSel(null)} onSelect={(s) => { setSel(s); if (s.type === 'node') centerOn(s.key); }}
            onLinkForm={setLinkForm} onChanged={load} onAddDevice={onAddDevice} onPlan={choosePlan}
            posMoved={movedSel} onResetPos={() => resetOne(sel.key)} />
        )}
      </div>
      {planForm && (
        <PlanForm plan={planForm.id ? planForm : null} count={data.plans.length} onClose={() => setPlanForm(null)}
          onSaved={(id) => { setPlanForm(null); toast(id ? 'Gespeichert' : 'Gelöscht'); choosePlan(id ?? 'main'); load(); }} />
      )}
      {linkForm && (
        <LinkForm form={linkForm} nodes={data.nodes} racks={data.racks} onClose={() => setLinkForm(null)}
          onSaved={() => { setLinkForm(null); toast('Gespeichert'); load(); }} />
      )}
    </div>
  );
}
