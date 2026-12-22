import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Plus, Pencil, Trash2, ImageDown, Server, Search, Cable, Eye, EyeOff, X, Laptop, Link2, Library as LibraryIcon, Info,
} from 'lucide-react';
import { api, downloadBlob } from '../api.js';
import { canEdit } from '../access.js';
import { useAutosave } from '../autosave.js';
import { Field, Modal, PageSkeleton, opens, toast, useBusy, useLoad, usePoll } from '../components/ui.jsx';
import { RelatedList, useRelated } from '../components/Related.jsx';
import { MODELS, MODEL_GROUPS, CABLE_COLORS, DEFAULT_PORTS, LEGACY_COLORS, portGroups, portList, isLight } from '../rackModels.js';

// Geometry: one rack unit is U px high and a device is W px wide (12 px ears + 380 px front), which keeps the
// real 19" proportion of roughly 10:1 for a 1U front panel.
const U = 38;
const W = 404;
// outer width of one cabinet (unit columns, side walls) and the canvas around the cabinets, for fit-to-width
const CAB_W = W + 2 * 22 + 12 + 2;
const CANVAS_PAD = 48;
const CAB_GAP = 36;

// accent = colour for lists and badges, finish = default front-panel colour of a custom device
export const KINDS = {
  server: { label: 'Server', accent: '#3b82f6', finish: '#2a2e35' },
  switch: { label: 'Switch', accent: '#06b6d4', finish: '#33373e' },
  patchpanel: { label: 'Patchpanel', accent: '#94a3b8', finish: '#1c1f24' },
  router: { label: 'Router', accent: '#8b5cf6', finish: '#2a2e35' },
  firewall: { label: 'Firewall', accent: '#ef4444', finish: '#2a2e35' },
  nas: { label: 'NAS / Storage', accent: '#10b981', finish: '#33373e' },
  ups: { label: 'USV', accent: '#f59e0b', finish: '#1c1f24' },
  pdu: { label: 'PDU / Steckdosenleiste', accent: '#f97316', finish: '#1c1f24' },
  shelf: { label: 'Fachboden', accent: '#a8a29e', finish: '#1c1f24' },
  blank: { label: 'Blindblende', accent: '#64748b', finish: '#1c1f24' },
  other: { label: 'Sonstiges', accent: '#a1a1aa', finish: '#2a2e35' },
};

const portKey = (device, port) => `${device}:${port}`;
const sidesOf = (d) => (d.full_depth ? ['front', 'rear'] : [d.side || 'front']);
const kindOf = (d) => KINDS[d.kind] || KINDS.other;
const deviceColor = (d) => {
  const c = String(d.color || '').toLowerCase();
  if (c && !LEGACY_COLORS.has(c)) return d.color;
  return MODELS[d.model]?.color || kindOf(d).finish;
};
const accentOf = (d) => kindOf(d).accent;
const range = (n) => Array.from({ length: n }, (_, i) => i);
const heLabel = (d) => (d.height > 1 ? `${d.position}–${d.position + d.height - 1}` : String(d.position));

// which front-panel drawing a device gets
const FACE_BY_KIND = { patchpanel: 'patch', switch: 'switch', router: 'router', firewall: 'firewall', server: 'server', nas: 'nas', ups: 'ups', pdu: 'pdu', shelf: 'shelf', blank: 'blank' };
const faceOf = (d) => MODELS[d.model]?.face || FACE_BY_KIND[d.kind] || 'generic';

// 1×1 transparent gif: hides the browser's drag ghost while a cable is dragged, the live line shows instead
const EMPTY_DRAG_IMAGE = typeof Image !== 'undefined' ? Object.assign(new Image(), { src: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' }) : null;

function fits(rack, device, pos, side) {
  const h = Number(device.height) || 1;
  if (pos < 1 || pos + h - 1 > rack.units) return false;
  const mySides = device.full_depth ? ['front', 'rear'] : [side];
  return !rack.devices.some((o) => o.id !== device.id
    && sidesOf(o).some((s) => mySides.includes(s))
    && pos <= o.position + o.height - 1 && o.position <= pos + h - 1);
}

function firstFree(rack, device, side) {
  for (let top = rack.units; top >= 1; top--) {
    const pos = top - (Number(device.height) || 1) + 1;
    if (fits(rack, device, pos, side)) return pos;
  }
  return null;
}

const speedText = (v) => (v >= 1e9 ? `${v / 1e9} Gbit/s` : `${Math.round(v / 1e6)} Mbit/s`);

/* ---------- front-panel parts ---------- */

function Port({ d, port, type, wiring }) {
  const n = String(port.index + 1);
  if (!wiring) return <i className={`rk-port ${type}`} data-n={n} />;
  const key = portKey(d.id, port.index);
  const link = wiring.links.get(key);
  // link state from SNMP, when the switch is watched on the network page
  const live = wiring.liveOf?.(d, port);
  const liveText = live ? (live.up ? ` · Link${live.speed ? ` ${speedText(live.speed)}` : ''}` : ' · kein Link') : '';
  const armed = wiring.wire && wiring.wire.device === d.id && wiring.wire.port === port.index;
  return (
    <button
      type="button"
      className={`rk-port ${type} ${link ? 'on' : ''} ${link?.endpoint ? 'endpoint' : ''} ${armed ? 'armed' : ''}`}
      style={link?.cable ? { '--c': link.cable.color || CABLE_COLORS[0][0] } : undefined}
      data-port={key}
      data-n={n}
      data-live={live ? (live.up ? (live.speed && live.speed < 1e9 ? 'slow' : 'up') : 'down') : undefined}
      title={(link?.endpoint
        ? `${port.label} → ${link.endpoint.hostname}${link.endpoint.ip ? ` (${link.endpoint.ip})` : ''}`
        : link ? `${port.label} → ${link.otherName} · ${link.otherLabel}${link.cable.label ? ` (${link.cable.label})` : ''}` : `${port.label} · frei`) + liveText}
      draggable={!link}
      onClick={(e) => { e.stopPropagation(); wiring.onPortClick(d, port); }}
      onMouseDown={(e) => e.stopPropagation()}
      onDragStart={(e) => {
        e.stopPropagation();
        e.dataTransfer.setData('text/plain', 'cable');
        e.dataTransfer.effectAllowed = 'link';
        if (EMPTY_DRAG_IMAGE) e.dataTransfer.setDragImage(EMPTY_DRAG_IMAGE, 0, 0);
        wiring.onPortDragStart(d, port);
      }}
      onDragEnd={() => wiring.onPortDragEnd()}
      onDragOver={(e) => { if (wiring.wire && !link) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'link'; } }}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); wiring.onPortDrop(d, port); }}
    />
  );
}

// port groups with their first port index, so groups can be placed anywhere on the face
function groupsOf(d) {
  let next = 0;
  return portGroups(d).map((g) => {
    const start = next;
    next += g.count;
    return { ...g, start };
  });
}

function PortGroup({ d, g, ports, wiring }) {
  return (
    <span className={`rk-pg ${g.type} r${g.rows}`} style={{ gridTemplateRows: `repeat(${g.rows}, auto)` }} title={g.label || undefined}>
      {range(g.count).map((k) => <Port key={k} d={d} port={ports[g.start + k]} type={g.type} wiring={wiring} />)}
    </span>
  );
}

const Tape = ({ text }) => (text ? <span className="rk-tape">{text}</span> : null);
const Leds = ({ list = ['ok', 'ok'] }) => <span className="rk-leds">{list.map((c, i) => <i key={i} className={c} />)}</span>;
const Vent = ({ grow = true }) => <span className={`rk-vent ${grow ? 'grow' : ''}`} />;

// 3.5" trays lie flat in a grid; 2.5" (sff) trays stand upright in one row
function Bays({ n, height, sff, grid }) {
  const rows = sff ? 1 : grid ? grid[1] : Math.min(n, height === 1 ? 1 : height === 2 ? 2 : 3);
  const cols = sff ? n : grid ? grid[0] : Math.ceil(n / rows);
  const w = sff ? 12 : cols >= 6 ? 40 : height >= 4 ? 54 : n <= 2 ? 34 : 40;
  return (
    <span className={`rk-bays ${sff ? 'sff' : ''}`} style={{ '--bay-w': `${w}px`, gridTemplateColumns: `repeat(${cols}, var(--bay-w))`, gridTemplateRows: `repeat(${rows}, 1fr)` }}>
      {range(n).map((i) => <i key={i}><b /></i>)}
    </span>
  );
}

function Lcd({ d, big }) {
  return (
    <span className={`rk-lcd ${big ? 'big' : ''}`}>
      {big && <i className="ring" />}
      <span>{d.ip || (big ? 'online' : '')}</span>
    </span>
  );
}

// front of a device: every library model maps to one of these drawings
function DeviceFront({ d, wiring, preview }) {
  const model = MODELS[d.model];
  const groups = groupsOf(d);
  const ports = portList(d);
  const tape = preview ? null : <Tape text={d.name} />;
  const pg = (list = groups) => list.map((g) => <PortGroup key={g.start} d={d} g={g} ports={ports} wiring={wiring} />);
  const bays = model?.bays || 0;
  const bayEl = bays > 0 && <Bays n={bays} height={d.height} sff={model?.sff} grid={model?.bayGrid} />;
  const fan = (size, i) => <i key={i} className="rk-fan" style={{ width: size, height: size }} />;

  switch (faceOf(d)) {
    case 'patch':
      return <>{tape}<span className="rk-fill" />{pg()}<span className="rk-fill" /></>;
    case 'switch':
      return (
        <>
          <Leds list={['ok', 'info']} />{tape}<span className="rk-fill" />
          {model?.display && <Lcd d={d} />}
          {pg()}
        </>
      );
    case 'router':
      return <>{model?.display && <Lcd d={d} big />}{tape}<span className="rk-fill" />{bayEl}{pg()}</>;
    case 'firewall':
      return <><Leds list={['ok', 'warn']} />{tape}<Vent />{pg()}</>;
    case 'server':
      return (
        <>
          <span className="rk-ctrl"><i className="rk-power" /><i className="rk-id" /></span>
          {tape}
          {bayEl}
          <Vent />
          {pg()}
        </>
      );
    case 'nas':
      return <><Leds list={['ok', 'info', 'ok']} />{tape}{bayEl}<span className="rk-fill" />{model?.display && <Lcd d={d} />}{pg()}</>;
    case 'ups':
      return (
        <>
          <span className="rk-lcd ups"><i /><i /><i /><i /></span>
          <span className="rk-keys"><i /><i /><i /></span>
          {tape}<Vent />{pg()}
        </>
      );
    case 'pdu':
      return (
        <>
          {tape}
          {model?.display && <Lcd d={d} />}
          <span className="rk-fill" />
          <span className={`rk-outlets ${model?.outletType || 'schuko'}`}>{range(model?.outlets || 6).map((i) => <i key={i}>{model?.switched && <b />}</i>)}</span>
          {pg()}
          <span className="rk-rocker" />
        </>
      );
    case 'brush':
      return <>{tape}<span className="rk-brush" /></>;
    case 'rings':
      return <>{tape}<span className="rk-rings">{range(model?.rings || 5).map((i) => <i key={i} />)}</span></>;
    case 'shelf':
      return <>{tape}<span className="rk-fill" /></>;
    case 'minipc':
      return (
        <>
          {groups.flatMap((g) => range(g.count).map((k) => (
            <span key={g.start + k} className="rk-box mini">
              <span className="rk-box-top"><i className="rk-led-dot" /><small>{ports[g.start + k].label}</small></span>
              <Port d={d} port={ports[g.start + k]} type={g.type} wiring={wiring} />
            </span>
          )))}
          <span className="rk-fill" />{tape}
        </>
      );
    case 'modem':
      return <><span className="rk-box modem"><Leds list={['ok', 'ok', 'info', 'off']} />{pg()}</span><span className="rk-fill" />{tape}</>;
    case 'pi':
      return (
        <>
          {tape}<span className="rk-fill" />
          {groups.flatMap((g) => range(g.count).map((k) => (
            <span key={g.start + k} className="rk-pi"><i className="rk-led-dot" /><Port d={d} port={ports[g.start + k]} type={g.type} wiring={wiring} /><b /></span>
          )))}
        </>
      );
    case 'blank':
      return <span className="rk-blank">{tape}</span>;
    case 'ventblank':
      return <>{tape}<Vent /></>;
    case 'case': {
      const size = Math.min(d.height * U - 16, 58);
      return (
        <>
          <span className="rk-ctrl"><i className="rk-power" /><i className="rk-id" /></span>
          <span className="rk-usb"><i /><i /></span>
          {tape}<Vent />
          <span className="rk-fans">{range(d.height >= 4 ? 3 : 2).map((i) => fan(size, i))}</span>
          {pg()}
        </>
      );
    }
    case 'fans':
      return <>{tape}<span className="rk-fill" /><span className="rk-fans">{range(model?.fans || 4).map((i) => fan(U - 10, i))}</span><span className="rk-fill" /></>;
    case 'drawer':
      return <>{tape}<span className="rk-fill" /><span className="rk-handle" /><span className="rk-fill" /><i className="rk-lock" /></>;
    case 'console':
      return <><Leds list={['ok', 'off']} />{tape}<span className="rk-fill" /><span className="rk-handle" /><span className="rk-fill" /><span className="rk-grip" /></>;
    case 'kvm':
      return (
        <>
          <Leds list={['ok']} />{tape}<span className="rk-fill" />
          {model?.display && <Lcd d={d} />}
          {!model?.display && <span className="rk-kvm-keys">{range(Math.min(8, ports.length)).map((i) => <i key={i} className={i === 0 ? 'on' : ''} />)}</span>}
          {pg()}
        </>
      );
    default:
      return <><Leds list={['ok']} />{tape}<Vent />{pg()}</>;
  }
}

// back of a full-depth device as seen from the other side: fans, two power supplies, not interactive
function DeviceBack({ d }) {
  return (
    <>
      <Tape text={`${d.name} · hinten`} />
      <Vent />
      <span className="rk-psus">
        {range(2).map((i) => <span key={i} className="rk-psu"><i className="fan" /><i className="inlet" /><i className="rk-led-dot" /></span>)}
      </span>
    </>
  );
}

const SHELF_FACES = new Set(['shelf', 'minipc', 'modem']);

function devClass(d, ...extra) {
  return ['rk-dev', `face-${faceOf(d)}`, SHELF_FACES.has(faceOf(d)) ? 'tray' : '', isLight(deviceColor(d)) ? 'fin-light' : '', ...extra].filter(Boolean).join(' ');
}

export function DeviceFace({ d, back, wiring, preview }) {
  return (
    <>
      <span className="rk-ear" />
      <span className="rk-face">{back ? <DeviceBack d={d} /> : <DeviceFront d={d} wiring={wiring} preview={preview} />}</span>
      <span className="rk-ear" />
    </>
  );
}

// scaled, non-interactive drawing for the library and the inspector
function FaceThumb({ d, scale }) {
  return (
    <div className="rk-thumb" style={{ width: W * scale, height: d.height * U * scale }}>
      <div className={devClass(d)} style={{ '--fin': deviceColor(d), width: W, height: d.height * U, transform: `scale(${scale})` }}>
        <DeviceFace d={d} preview />
      </div>
    </div>
  );
}

// where something in the shrunk cabinet is on the screen: Safari answers in the cabinet's own pixels, the others in screen pixels
function screenRect(el) {
  const r = el.getBoundingClientRect(), col = el.closest('.rk-col'), z = Number(col?.style.zoom) || 1;
  if (z === 1 || Math.abs(col.getBoundingClientRect().width - col.offsetWidth) >= 1) return r;
  return { left: (r.left + window.scrollX) * z - window.scrollX, top: (r.top + window.scrollY) * z - window.scrollY, width: r.width * z, height: r.height * z };
}

function RackColumn({ rack, side, selectedId, onSelect, onDrop, drag, setDrag, wiring, zoom }) {
  const [hover, setHover] = useState(null);
  const devices = rack.devices.filter((d) => sidesOf(d).includes(side));
  const units = Array.from({ length: rack.units }, (_, i) => rack.units - i);

  const dragOver = (e, u) => {
    if (!drag) return;
    e.preventDefault();
    const pos = u + drag.grab - drag.device.height + 1;
    const ok = fits(rack, drag.device, pos, side);
    e.dataTransfer.dropEffect = ok ? (drag.model ? 'copy' : 'move') : 'none';
    if (!hover || hover.pos !== pos || hover.ok !== ok) setHover({ pos, ok });
  };

  const drop = (e) => {
    e.preventDefault();
    if (drag && hover?.ok) onDrop(drag, hover.pos, side);
    setHover(null);
    setDrag(null);
  };

  const highlight = (u) => {
    if (!drag || !hover) return '';
    if (u >= hover.pos && u <= hover.pos + drag.device.height - 1) return hover.ok ? 'drop-ok' : 'drop-bad';
    return '';
  };

  return (
    <div className="rk-col" style={zoom !== 1 ? { zoom } : undefined}>
      <div className="rk-col-label">{side === 'front' ? 'Vorderseite' : 'Rückseite'}</div>
      <div className="rk-cab" style={{ '--u': `${U}px`, '--rk-w': `${W}px` }}>
        <div className="rk-cap" />
        <div className="rk-inner">
          <div className="rk-units">{units.map((u) => <div key={u}>{u}</div>)}</div>
          <div className="rk-body" onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setHover(null)}>
            {units.map((u) => (
              <div key={u} className={`rk-slot ${highlight(u)}`} onDragOver={(e) => dragOver(e, u)} onDrop={drop} />
            ))}
            {devices.map((d) => {
              const back = !!d.full_depth && d.side !== side;
              return (
                <div
                  key={d.id}
                  className={devClass(d, back ? 'back' : '', selectedId === d.id ? 'selected' : '')}
                  style={{
                    '--fin': deviceColor(d),
                    top: (rack.units - (d.position + d.height - 1)) * U,
                    height: d.height * U,
                    pointerEvents: drag ? 'none' : undefined,
                  }}
                  title={`${d.name} · HE ${heLabel(d)}${back ? ' · Rückseite' : ''}`}
                  draggable={!back}
                  onDragStart={(e) => {
                    const r = screenRect(e.currentTarget);
                    const grab = Math.min(d.height - 1, Math.floor(((e.clientY - r.top) / r.height) * d.height));
                    e.dataTransfer.setData('text/plain', String(d.id));
                    e.dataTransfer.effectAllowed = 'move';
                    // delay so the browser captures the drag image before pointer-events are disabled
                    setTimeout(() => setDrag({ device: d, grab }), 0);
                  }}
                  onDragEnd={() => { setDrag(null); setHover(null); }}
                  onClick={(e) => { e.stopPropagation(); onSelect(d.id); }}
                >
                  <DeviceFace d={d} back={back} wiring={back ? null : wiring} />
                </div>
              );
            })}
          </div>
          <div className="rk-units right">{units.map((u) => <div key={u}>{u}</div>)}</div>
        </div>
        <div className="rk-plinth"><i /><i /></div>
      </div>
    </div>
  );
}

function cablePath(a, b) {
  const sag = Math.min(80, 14 + Math.abs(b.x - a.x) * 0.1 + Math.abs(b.y - a.y) * 0.05);
  return `M ${a.x} ${a.y} C ${a.x} ${a.y + sag}, ${b.x} ${b.y + sag}, ${b.x} ${b.y}`;
}

// SVG overlay that draws cables between port elements; positions are measured from the DOM.
const CableLayer = forwardRef(function CableLayer({ containerRef, cables, wire, selectedId, onSelect, visible, layoutKey }, ref) {
  const [pos, setPos] = useState({});
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [pointer, setPointer] = useState(null);
  useImperativeHandle(ref, () => ({ setPointer }), []);

  const measure = useCallback(() => {
    const root = containerRef.current;
    if (!root) return;
    const base = root.getBoundingClientRect();
    const next = {};
    root.querySelectorAll('[data-port]').forEach((el) => {
      const r = screenRect(el);
      next[el.dataset.port] = { x: r.left - base.left + r.width / 2, y: r.top - base.top + r.height / 2 };
    });
    setPos(next);
    setSize({ w: root.scrollWidth, h: root.scrollHeight });
  }, [containerRef]);

  useLayoutEffect(measure, [measure, layoutKey, cables]);
  useEffect(() => {
    const ro = new ResizeObserver(measure);
    if (containerRef.current) ro.observe(containerRef.current);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, [measure, containerRef]);
  useEffect(() => { if (!wire) setPointer(null); }, [wire]);

  const start = wire && pos[portKey(wire.device, wire.port)];
  return (
    <svg className="rk-cables" width={size.w} height={size.h}>
      {visible && cables.map((c) => {
        const a = pos[portKey(c.a_device, c.a_port)];
        const b = pos[portKey(c.b_device, c.b_port)];
        if (!a || !b) return null;
        const d = cablePath(a, b);
        const color = c.color || CABLE_COLORS[0][0];
        return (
          <g key={c.id} className={`rk-cable ${c.id === selectedId ? 'sel' : ''} ${wire ? 'passive' : ''}`}
            onClick={(e) => { e.stopPropagation(); onSelect(c.id); }}>
            <path d={d} className="hit" />
            {/* widths and colours as attributes so the PNG export draws them the same; CSS only overrides on hover/selection */}
            <path d={d} className="casing" fill="none" stroke="rgba(0,0,0,.55)" strokeWidth="5" strokeLinecap="round" />
            <path d={d} className="core" fill="none" stroke={color} strokeWidth="3.2" strokeLinecap="round" />
            <path d={d} className="shine" fill="none" stroke="rgba(255,255,255,.32)" strokeWidth="0.9" strokeLinecap="round" transform="translate(-0.5 -0.7)" />
          </g>
        );
      })}
      {start && pointer && <path className="rk-wire-preview" d={cablePath(start, pointer)} fill="none" stroke={wire.color} strokeWidth="3" strokeDasharray="6 4" strokeLinecap="round" />}
    </svg>
  );
});

function LibraryItem({ model, onPick, onDragStart, onDragEnd }) {
  const preview = { id: `m-${model.key}`, name: model.name, kind: model.kind, model: model.key, height: model.height, color: model.color };
  const ports = portList(preview).length;
  return (
    <div className="rk-lib-item" draggable title="In den Schrank ziehen oder anklicken"
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', model.key); e.dataTransfer.effectAllowed = 'copy'; onDragStart(model); }}
      onDragEnd={onDragEnd}
      onClick={() => onPick(model)}>
      <FaceThumb d={preview} scale={0.6} />
      <div className="rk-lib-meta">
        <span className="rk-lib-name">{model.name}</span>
        <span className="rk-tags">
          <span>{model.height} HE</span>
          {ports > 0 && <span>{ports} {ports === 1 ? 'Port' : 'Ports'}</span>}
        </span>
      </div>
    </div>
  );
}

const LIB_ALL = 'Alle';

function Library({ onPick, onDragStart, onDragEnd }) {
  const [q, setQ] = useState('');
  const [cat, setCatState] = useState(() => { try { return localStorage.getItem('hl-rack-lib-cat') || LIB_ALL; } catch { return LIB_ALL; } });
  const setCat = (c) => { setCatState(c); try { localStorage.setItem('hl-rack-lib-cat', c); } catch {} };
  const needle = q.trim().toLowerCase();
  const activeCat = MODEL_GROUPS.some((g) => g.name === cat) ? cat : LIB_ALL;
  const groups = MODEL_GROUPS
    .filter((g) => needle || activeCat === LIB_ALL || g.name === activeCat)
    .map((g) => ({ ...g, models: g.models.filter((m) => !needle || `${g.name} ${m.name}`.toLowerCase().includes(needle)) }))
    .filter((g) => g.models.length);

  return (
    <div className="card rack-lib rk-lib" onClick={(e) => e.stopPropagation()}>
      <div className="rk-lib-head">
        <div className="row" style={{ gap: 8 }}><LibraryIcon size={16} /><h2>Bibliothek</h2></div>
        <div className="search">
          <Search size={15} />
          <input aria-label="Gerät suchen" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Gerät suchen…" />
        </div>
        {!needle && (
          <div className="rk-lib-cats">
            {[LIB_ALL, ...MODEL_GROUPS.map((g) => g.name)].map((c) => (
              <button key={c} className={activeCat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>
            ))}
          </div>
        )}
      </div>
      <div className="rk-lib-list">
        {groups.map((g) => (
          <div key={g.name}>
            {(needle || activeCat === LIB_ALL) && <div className="rk-lib-group"><span>{g.name}</span><span>{g.models.length}</span></div>}
            {g.models.map((m) => <LibraryItem key={m.key} model={m} onPick={onPick} onDragStart={onDragStart} onDragEnd={onDragEnd} />)}
          </div>
        ))}
        {!groups.length && <div className="faint" style={{ padding: '12px 8px' }}>Nichts gefunden.</div>}
      </div>
      <div className="rk-lib-foot">In den Schrank ziehen oder anklicken</div>
    </div>
  );
}

const MODEL_OPTIONS = [['', '– eigenes Gerät –'], ...MODEL_GROUPS.flatMap((g) => g.models.map((m) => [m.key, `${g.name} · ${m.name}`]))];

const DEVICE_FIELDS = (inventory, device) => [
  { key: 'name', label: 'Name', required: true, placeholder: 'pve01' },
  { key: 'model', label: 'Modell', type: 'select', options: MODEL_OPTIONS },
  { key: 'kind', label: 'Typ', type: 'select', options: Object.entries(KINDS).map(([k, v]) => [k, v.label]) },
  ...(device.model ? [] : [{ key: 'port_count', label: 'Anzahl Ports', type: 'number', step: 1, placeholder: String(DEFAULT_PORTS[device.kind] ?? 0) }]),
  { key: 'height', label: 'Höhe (HE)', type: 'number', step: 1 },
  { key: 'position', label: 'Unterste HE', type: 'number', step: 1, hint: 'HE 1 ist ganz unten' },
  { key: 'side', label: 'Montiert an', type: 'select', options: [['front', 'Vorderseite'], ['rear', 'Rückseite']] },
  { key: 'color', label: 'Farbe', type: 'color' },
  { key: 'full_depth', label: 'Volle Tiefe (belegt Vorder- und Rückseite)', type: 'checkbox', full: true },
  { key: 'ip', label: 'IP / Hostname', placeholder: '192.168.1.10' },
  {
    key: 'inventory_id', label: 'Inventar-Eintrag', type: 'select',
    options: [['', '– keiner –'], ...inventory.map((i) => [String(i.id), i.name])],
  },
  { key: 'ports', label: 'Notizen zur Verkabelung', type: 'textarea', full: true, placeholder: 'z. B. VLANs, Uplinks, Besonderheiten' },
  { key: 'notes', label: 'Notizen', type: 'textarea', full: true },
];

const RACK_FIELDS = [
  { key: 'name', label: 'Name', required: true, placeholder: 'Serverschrank Keller' },
  { key: 'units', label: 'Höhe (HE)', type: 'number', step: 1, hint: 'Übliche Größen: 9, 12, 15, 18, 22, 24, 42' },
  { key: 'location', label: 'Standort', placeholder: 'Keller' },
  { key: 'notes', label: 'Notizen', type: 'textarea', full: true },
];

// saves itself while typing
function CableLabel({ cable, onSaved }) {
  const [label, setLabel] = useState(cable.label || '');
  const { change, flush } = useAutosave(`/api/rack-cables/${cable.id}`, { name: label ? `Das Kabel „${label}“` : 'Das Kabel', onSaved });
  return (
    <input aria-label="Beschriftung des Kabels" value={label} placeholder="z. B. Uplink, VLAN 20, 2 m" onBlur={flush} onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
      onChange={(e) => { setLabel(e.target.value); change({ label: e.target.value }); }} />
  );
}

export default function Rack() {
  const { data: racks, error: noRacks, reload: load, setData: setRacks } = useLoad('racks', (signal) => api.get('/api/racks', signal));
  const [rackId, setRackId] = useState(() => { try { return Number(localStorage.getItem('hl-rack')) || null; } catch { return null; } });
  const [selectedId, setSelectedId] = useState(null);
  const [cableId, setCableId] = useState(null);
  const [drag, setDrag] = useState(null);
  const [wire, setWire] = useState(null);
  const [cableColor, setCableColor] = useState(() => { try { return localStorage.getItem('hl-cable-color') || CABLE_COLORS[0][0]; } catch { return CABLE_COLORS[0][0]; } });
  const [showCables, setShowCables] = useState(true);
  const [view, setViewState] = useState(() => { try { return localStorage.getItem('hl-rack-view') || 'both'; } catch { return 'both'; } });
  const setView = (v) => { setViewState(v); try { localStorage.setItem('hl-rack-view', v); } catch {} };
  // below this width library and details share one column with tabs
  const [narrow, setNarrow] = useState(false);
  const [zoom, setZoom] = useState(1);
  const stageRef = useRef();
  const [leftTab, setLeftTab] = useState(() => (canEdit('rack') ? 'lib' : 'info'));
  const wrapRef = useRef();
  const [params, setParams] = useSearchParams();
  const [editDevice, setEditDevice] = useState(null);
  const [editRack, setEditRack] = useState(null);
  const [inventory, setInventory] = useState([]);
  const [netDevices, setNetDevices] = useState([]);
  const [assign, setAssign] = useState(null);
  const [error, setError] = useState('');
  const [busy, once] = useBusy();
  const exportRef = useRef();
  const layerRef = useRef();

  const loadNetDevices = () => api.get('/api/net-devices').then(setNetDevices).catch(() => {});
  const [rackLive, setRackLive] = useState({});
  usePoll(() => api.get('/api/rack-live').then(setRackLive).catch(() => {}), 30000, []);
  useEffect(() => {
    loadNetDevices();
    api.get('/api/inventory').then(setInventory).catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && setWire(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const rack = useMemo(() => racks?.find((r) => r.id === rackId) || racks?.[0], [racks, rackId]);

  // links from the global search and cross-references: ?device=id or ?rack=id
  useEffect(() => {
    if (!racks || !params.toString()) return;
    const deviceId = Number(params.get('device'));
    const target = deviceId ? racks.find((r) => r.devices.some((d) => d.id === deviceId)) : racks.find((r) => r.id === Number(params.get('rack')));
    if (target) {
      selectRack(target.id);
      if (deviceId) selectDevice(deviceId);
    }
    setParams({}, { replace: true });
  }, [racks, params]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected = rack?.devices.find((d) => d.id === selectedId);
  const cables = rack?.cables || [];
  const selectedCable = cables.find((c) => c.id === cableId);
  const usedUnits = useMemo(() => {
    if (!rack) return 0;
    const used = new Set();
    for (const d of rack.devices) for (let u = d.position; u < d.position + d.height; u++) used.add(u);
    return used.size;
  }, [rack]);

  // largest run of free units on the front, for "where does the next device fit"
  const largestGap = useMemo(() => {
    if (!rack) return 0;
    let best = 0;
    let run = 0;
    for (let u = 1; u <= rack.units; u++) {
      const taken = rack.devices.some((d) => sidesOf(d).includes('front') && u >= d.position && u < d.position + d.height);
      run = taken ? 0 : run + 1;
      best = Math.max(best, run);
    }
    return best;
  }, [rack]);
  const portTotal = useMemo(() => (rack?.devices || []).reduce((a, d) => a + portList(d).length, 0), [rack]);
  const kindSummary = useMemo(() => {
    const m = new Map();
    for (const d of rack?.devices || []) m.set(d.kind, (m.get(d.kind) || 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${n} × ${KINDS[k]?.label || k}`).join(' · ');
  }, [rack]);

  // "both" needs room for two cabinets side by side, so library and details move into tabs earlier
  useEffect(() => {
    if (!wrapRef.current) return undefined;
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width < (view === 'both' ? 1640 : 1180)));
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, [racks, view]);

  // shrink the drawing until the cabinets fit next to each other (down to 55 %, below that the stage scrolls)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const cabs = view === 'both' ? 2 : 1;
    const fit = () => {
      const room = (el.clientWidth - CANVAS_PAD - (cabs - 1) * CAB_GAP) / (cabs * CAB_W);
      const z = Math.max(0.55, Math.min(1, Math.floor(room * 100) / 100));
      setZoom((old) => (old === z ? old : z));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [racks, view, narrow]);

  const devicesById = useMemo(() => new Map((rack?.devices || []).map((d) => [d.id, d])), [rack]);
  const portLabel = useCallback((deviceId, port) => {
    const d = devicesById.get(deviceId);
    return d ? portList(d)[port]?.label ?? `Port ${port + 1}` : `Port ${port + 1}`;
  }, [devicesById]);

  // port "device:index" -> cable plus the far end, used for port colors, tooltips and the detail panel
  const links = useMemo(() => {
    const m = new Map();
    for (const c of cables) {
      const ends = [[c.a_device, c.a_port], [c.b_device, c.b_port]];
      ends.forEach(([dev, port], i) => {
        const [oDev, oPort] = ends[1 - i];
        m.set(portKey(dev, port), {
          cable: c, otherDevice: oDev, otherPort: oPort,
          otherName: devicesById.get(oDev)?.name || '?', otherLabel: portLabel(oDev, oPort),
        });
      });
    }
    for (const e of rack?.endpoints || []) m.set(portKey(e.switch_device, e.switch_port), { endpoint: e });
    return m;
  }, [cables, rack, devicesById, portLabel]);

  const layoutKey = useMemo(() => JSON.stringify([view, narrow, leftTab, zoom, (rack?.devices || []).map((d) => [d.id, d.position, d.side, d.height, d.full_depth, d.model, d.port_count])]), [rack, view, narrow, leftTab, zoom]);

  const selectRack = (id) => {
    setRackId(id);
    setSelectedId(null);
    setCableId(null);
    setWire(null);
    try { localStorage.setItem('hl-rack', String(id)); } catch {}
  };

  const uniqueName = (base) => {
    const names = new Set(rack.devices.map((d) => d.name));
    if (!names.has(base)) return base;
    for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
  };

  const addFromModel = once(async (model, position, side) => {
    const body = {
      name: uniqueName(model.name), kind: model.kind, model: model.key, height: model.height,
      side, full_depth: !!model.full_depth, color: model.color, position,
    };
    try {
      const created = await api.post(`/api/racks/${rack.id}/devices`, body);
      setSelectedId(created.id);
      setCableId(null);
      load();
    } catch (e) {
      toast(e.message, true);
    }
  });

  const pickModel = (model) => {
    const dev = { height: model.height, full_depth: !!model.full_depth };
    const pos = firstFree(rack, dev, 'front');
    if (pos === null) return toast(`Kein freier Platz für ${model.height} HE`, true);
    addFromModel(model, pos, 'front');
  };

  const dropOnRack = (dragged, position, side) => {
    if (dragged.model) addFromModel(dragged.model, position, side);
    else moveDevice(dragged.device, position, side);
  };

  const moveDevice = async (device, position, side) => {
    const body = { position };
    if (!device.full_depth) body.side = side;
    // optimistic update so the drop feels instant
    setRacks((rs) => rs.map((r) => r.id !== rack.id ? r : {
      ...r, devices: r.devices.map((d) => (d.id === device.id ? { ...d, ...body } : d)),
    }));
    try {
      await api.put(`/api/rack-devices/${device.id}`, body);
    } catch (e) {
      toast(e.message, true);
    }
    load();
  };

  const connect = async (from, to) => {
    setWire(null);
    if (from.device === to.device && from.port === to.port) return;
    try {
      const created = await api.post(`/api/racks/${rack.id}/cables`, {
        a_device: from.device, a_port: from.port, b_device: to.device, b_port: to.port, color: from.color,
      });
      setRacks((rs) => rs.map((r) => (r.id === rack.id ? { ...r, cables: [...r.cables, created] } : r)));
    } catch (e) {
      toast(e.message, true);
    }
  };

  const showCable = (cable) => setRacks((rs) => rs.map((r) => ({ ...r, cables: r.cables.map((c) => (c.id === cable.id ? { ...c, ...cable } : c)) })));
  const updateCable = async (cable, patch) => {
    showCable({ id: cable.id, ...patch });
    try { await api.put(`/api/rack-cables/${cable.id}`, patch); } catch (e) { toast(e.message, true); load(); }
  };

  const deleteCable = async (cable) => {
    setCableId(null);
    setRacks((rs) => rs.map((r) => (r.id !== rack.id ? r : { ...r, cables: r.cables.filter((c) => c.id !== cable.id) })));
    try { await api.del(`/api/rack-cables/${cable.id}`); } catch (e) { toast(e.message, true); load(); }
  };

  const assignEndpoint = async (netId, deviceId, port) => {
    try {
      await api.put(`/api/net-devices/${netId}`, { switch_device: deviceId, switch_port: port });
      setAssign(null);
      load();
      loadNetDevices();
    } catch (e) {
      if (assign) setError(e.message); else toast(e.message, true);
    }
  };

  const selectCable = (id) => { setCableId(id); setSelectedId(null); setLeftTab('info'); };
  const selectDevice = (id) => { setSelectedId(id); setCableId(null); setLeftTab('info'); };

  const wiring = {
    links,
    wire,
    liveOf(d, port) {
      const x = rackLive[d.id];
      if (!x?.fresh) return null;
      const l = String(port.label || '').toLowerCase();
      const named = x.ports.find((p) => p.name.toLowerCase() === l || p.alias?.toLowerCase() === l);
      if (named) return named;
      // same number of ports on both sides: the order is the same
      return x.ports.length === portList(d).length ? x.ports[port.index] || null : null;
    },
    onPortClick(d, port) {
      const link = links.get(portKey(d.id, port.index));
      if (wire) {
        if (link) return toast(`${port.label} ist schon belegt`, true);
        if (wire.device === d.id && wire.port === port.index) return setWire(null);
        return connect(wire, { device: d.id, port: port.index });
      }
      if (link?.endpoint) return selectDevice(d.id);
      if (link) return selectCable(link.cable.id);
      setWire({ device: d.id, port: port.index, color: cableColor });
    },
    onPortDragStart(d, port) { setWire({ device: d.id, port: port.index, color: cableColor, viaDrag: true }); },
    onPortDrop(d, port) { if (wire) connect(wire, { device: d.id, port: port.index }); },
    // a cable drag that ends anywhere but a port cancels; click-armed wires stay until the second click
    onPortDragEnd() { setWire((w) => (w?.viaDrag ? null : w)); },
  };

  const trackPointer = (e) => {
    if (!wire || !exportRef.current) return;
    const base = exportRef.current.getBoundingClientRect();
    layerRef.current?.setPointer({ x: e.clientX - base.left, y: e.clientY - base.top });
  };

  const openNewDevice = () => {
    const base = { kind: 'server', model: '', height: 1, side: 'front', full_depth: false, color: KINDS.server.finish, inventory_id: '' };
    setError('');
    setEditDevice({ ...base, position: firstFree(rack, base, 'front') ?? 1 });
  };

  const saveDevice = once(async () => {
    setError('');
    const body = {
      ...editDevice,
      inventory_id: editDevice.inventory_id ? Number(editDevice.inventory_id) : null,
      port_count: editDevice.model ? null : editDevice.port_count,
    };
    body.port_total = portList(body).length;
    try {
      if (editDevice.id) await api.put(`/api/rack-devices/${editDevice.id}`, body);
      else {
        const created = await api.post(`/api/racks/${rack.id}/devices`, body);
        setSelectedId(created.id);
      }
      setEditDevice(null);
      load();
    } catch (err) {
      setError(err.message);
    }
  });

  const deleteDevice = async (d) => {
    if (!window.confirm(`"${d.name}" aus dem Rack entfernen?`)) return;
    try { await api.del(`/api/rack-devices/${d.id}`); } catch (err) { toast(err.message, true); return; }
    setSelectedId(null);
    setEditDevice(null);
    load();
  };

  const saveRack = once(async () => {
    setError('');
    try {
      const saved = editRack.id ? await api.put(`/api/racks/${editRack.id}`, editRack) : await api.post('/api/racks', editRack);
      setEditRack(null);
      selectRack(saved.id);
      load();
    } catch (err) {
      setError(err.message);
    }
  });

  const deleteRack = async () => {
    if (!window.confirm(`Rack "${editRack.name}" mit allen Geräten löschen?`)) return;
    try { await api.del(`/api/racks/${editRack.id}`); } catch (err) { setError(err.message); return; }
    setEditRack(null);
    setRackId(null);
    load();
  };

  const exportPng = async () => {
    setSelectedId(null);
    setCableId(null);
    setWire(null);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    try {
      const bg = getComputedStyle(document.body).backgroundColor;
      const { toPng } = await import('html-to-image');
      const url = await toPng(exportRef.current, { pixelRatio: 2, backgroundColor: bg, cacheBust: true });
      downloadBlob(url, `${rack.name.replace(/[^\w\-äöüÄÖÜß ]/g, '').trim() || 'rack'}.png`);
    } catch (e) {
      toast(`Export fehlgeschlagen: ${e.message}`, true);
    }
  };

  const onDeviceField = (k, v) => setEditDevice((s) => {
    const next = { ...s, [k]: v };
    if (k === 'kind' && (!s.color || s.color === (KINDS[s.kind] || KINDS.other).finish || LEGACY_COLORS.has(String(s.color).toLowerCase()))) next.color = KINDS[v].finish;
    if (k === 'model' && MODELS[v]) {
      const m = MODELS[v];
      Object.assign(next, { kind: m.kind, height: m.height, color: m.color, full_depth: !!m.full_depth });
    }
    return next;
  });

  const selectedRelated = useRelated(selected ? 'rackdevice' : null, selected?.id);

  if (!racks) return <PageSkeleton error={noRacks} onRetry={load} />;

  const selectedLinks = selected ? portList(selected).map((p) => ({ port: p, link: links.get(portKey(selected.id, p.index)) })) : [];
  const usedPorts = selectedLinks.filter((x) => x.link).length;

  const library = (
    <Library
      onPick={pickModel}
      onDragStart={(model) => setTimeout(() => setDrag({ device: { height: model.height, full_depth: !!model.full_depth }, grab: 0, model }), 0)}
      onDragEnd={() => setDrag(null)}
    />
  );

  const swatches = (current, onPick) => (
    <div className="rk-swatches">
      {CABLE_COLORS.map(([c, name]) => (
        <button key={c} className={current === c ? 'on' : ''} style={{ '--sw': c }} title={name} aria-label={name} onClick={() => onPick(c)} />
      ))}
    </div>
  );

  const sideCard = rack && (
    <div className="card rack-side rk-insp" onClick={(e) => e.stopPropagation()}>
      {selectedCable ? (
        <>
          <div className="rk-insp-head">
            <span className="rk-insp-kicker"><Cable size={13} /> Kabel</span>
            <button className="btn sm icon ghost" onClick={() => setCableId(null)} aria-label="Schließen"><X size={15} /></button>
          </div>
          <div className="rk-cable-hero">
            <span className="rk-cable-end"><strong>{devicesById.get(selectedCable.a_device)?.name}</strong><small>{portLabel(selectedCable.a_device, selectedCable.a_port)}</small></span>
            <span className="rk-cable-line" style={{ '--c': selectedCable.color || CABLE_COLORS[0][0] }} />
            <span className="rk-cable-end"><strong>{devicesById.get(selectedCable.b_device)?.name}</strong><small>{portLabel(selectedCable.b_device, selectedCable.b_port)}</small></span>
          </div>
          <div className="card-body stack">
            <div className="row" style={{ gap: 8, fontSize: 13 }}>
              <button className="link-btn" onClick={() => selectDevice(selectedCable.a_device)}>{devicesById.get(selectedCable.a_device)?.name} öffnen</button>
              <span className="faint">·</span>
              <button className="link-btn" onClick={() => selectDevice(selectedCable.b_device)}>{devicesById.get(selectedCable.b_device)?.name} öffnen</button>
            </div>
            <label className="field">
              <span>Beschriftung</span>
              <CableLabel key={selectedCable.id} cable={selectedCable} onSaved={showCable} />
            </label>
            <div className="field">
              <span className="hint">Farbe</span>
              {swatches(selectedCable.color || CABLE_COLORS[0][0], (c) => updateCable(selectedCable, { color: c }))}
            </div>
            <div><button className="btn danger" onClick={() => deleteCable(selectedCable)}><Trash2 size={14} /> Kabel entfernen</button></div>
          </div>
        </>
      ) : selected ? (
        <>
          <div className="rk-insp-head">
            <span className="rk-insp-kicker"><i style={{ background: accentOf(selected) }} />{KINDS[selected.kind]?.label || selected.kind}</span>
            <button className="btn sm icon ghost" onClick={() => setSelectedId(null)} aria-label="Schließen"><X size={15} /></button>
          </div>
          <div className="rk-insp-title">
            <h2>{selected.name}</h2>
            <div className="faint">{MODELS[selected.model] ? `${MODELS[selected.model].vendor} · ${MODELS[selected.model].name}` : 'Eigenes Gerät'}</div>
          </div>
          <div className="rk-insp-face"><FaceThumb d={selected} scale={0.6} /></div>
          <div className="card-body stack">
            <div className="rk-facts">
              <div><span>Position</span><strong>HE {heLabel(selected)}</strong></div>
              <div><span>Höhe</span><strong>{selected.height} HE</strong></div>
              <div><span>Seite</span><strong>{selected.full_depth ? 'volle Tiefe' : selected.side === 'rear' ? 'hinten' : 'vorne'}</strong></div>
            </div>
            {(selected.ip || selected.inventory_id) && (
              <dl className="kv">
                {selected.ip && <><dt>IP</dt><dd className="mono">{selected.ip}</dd></>}
                {selected.inventory_id && <><dt>Inventar</dt><dd>{inventory.find((i) => i.id === selected.inventory_id)?.name || '–'}</dd></>}
              </dl>
            )}
            {selectedLinks.length > 0 && (
              <div>
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                  <span className="hint">Verbindungen</span><span className="faint mono" style={{ fontSize: 12 }}>{usedPorts}/{selectedLinks.length}</span>
                </div>
                <div className="rk-portmap">
                  {selectedLinks.map(({ port, link }) => (
                    <i key={port.index} className={link?.endpoint ? 'ep' : link ? 'on' : ''} style={link?.cable ? { '--c': link.cable.color || CABLE_COLORS[0][0] } : undefined}
                      title={`${port.label}${link?.endpoint ? ` → ${link.endpoint.hostname}` : link ? ` → ${link.otherName} · ${link.otherLabel}` : ' · frei'}`} />
                  ))}
                </div>
                {selectedLinks.filter((x) => x.link).map(({ port, link }) => (link.endpoint ? (
                  <div key={port.index} className="conn-row">
                    <Laptop size={13} className="faint" style={{ flexShrink: 0 }} />
                    <span className="mono" style={{ minWidth: 54 }}>{port.label}</span>
                    <span className="faint">→</span>
                    <span style={{ flex: 1 }}>{link.endpoint.hostname}{link.endpoint.ip && <span className="faint mono"> · {link.endpoint.ip}</span>}</span>
                    <button className="btn sm icon ghost" title="Zuordnung lösen" onClick={() => assignEndpoint(link.endpoint.id, null, null)}><X size={13} /></button>
                  </div>
                ) : (
                  <div key={port.index} className="conn-row" role="button" {...opens(() => selectCable(link.cable.id))}>
                    <span className="rk-plug" style={{ '--c': link.cable.color || CABLE_COLORS[0][0] }} />
                    <span className="mono" style={{ minWidth: 54 }}>{port.label}</span>
                    <span className="faint">→</span>
                    <span style={{ flex: 1 }}>{link.otherName} <span className="faint">· {link.otherLabel}</span></span>
                  </div>
                )))}
                {usedPorts === 0 && <div className="faint" style={{ fontSize: 13 }}>Noch nichts verkabelt.</div>}
                {usedPorts < selectedLinks.length && (
                  <button className="btn sm" style={{ marginTop: 8 }} onClick={() => {
                    setError('');
                    setAssign({ netId: '', port: String(selectedLinks.find((x) => !x.link).port.index) });
                  }}>
                    <Link2 size={14} /> Gerät an Port anschließen
                  </button>
                )}
              </div>
            )}
            <div>
              <div className="hint" style={{ marginBottom: 4 }}>Verknüpft mit</div>
              <RelatedList {...selectedRelated} compact />
            </div>
            {selected.ports && <div><div className="hint" style={{ marginBottom: 4 }}>Notizen zur Verkabelung</div><pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{selected.ports}</pre></div>}
            {selected.notes && <div><div className="hint" style={{ marginBottom: 4 }}>Notizen</div><div style={{ whiteSpace: 'pre-wrap' }}>{selected.notes}</div></div>}
            <div className="row">
              <button className="btn" onClick={() => {
                setError('');
                setEditDevice({ ...selected, color: deviceColor(selected), model: selected.model || '', full_depth: !!selected.full_depth, inventory_id: selected.inventory_id ? String(selected.inventory_id) : '' });
              }}>
                <Pencil size={14} /> Bearbeiten
              </button>
              <button className="btn danger" onClick={() => deleteDevice(selected)}><Trash2 size={14} /> Entfernen</button>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="rk-insp-head">
            <span className="rk-insp-kicker"><Server size={13} /> Übersicht</span>
          </div>
          <div className="rk-insp-title">
            <h2>{rack.name}</h2>
            <div className="faint">{rack.units} HE{rack.location ? ` · ${rack.location}` : ''}</div>
          </div>
          <div className="card-body stack">
            <div>
              <div className="rk-umap" style={{ gridTemplateColumns: `repeat(${rack.units}, 1fr)` }}>
                {range(rack.units).map((i) => {
                  const u = i + 1;
                  const d = rack.devices.find((x) => u >= x.position && u < x.position + x.height);
                  return <i key={u} style={d ? { background: accentOf(d) } : undefined} title={d ? `HE ${u} · ${d.name}` : `HE ${u} · frei`} />;
                })}
              </div>
              <div className="row faint" style={{ justifyContent: 'space-between', fontSize: 12, marginTop: 5 }}>
                <span>HE 1</span><span>größte Lücke vorne: {largestGap} HE</span><span>HE {rack.units}</span>
              </div>
            </div>
            {rack.notes && <div style={{ whiteSpace: 'pre-wrap' }} className="muted">{rack.notes}</div>}
            <div>
              {[...rack.devices].sort((a, b) => b.position - a.position).map((d) => (
                <div key={d.id} className="rack-dev-row" role="button" {...opens(() => selectDevice(d.id))}>
                  <span className="rack-dev-he mono">{heLabel(d)}</span>
                  <span className="rack-dev-swatch" style={{ background: accentOf(d) }} />
                  <span className="rack-dev-main">
                    <strong>{d.name}</strong>
                    <small>{MODELS[d.model]?.name || KINDS[d.kind]?.label || d.kind}{d.full_depth ? ' · volle Tiefe' : d.side === 'rear' ? ' · hinten' : ''}</small>
                  </span>
                  {portList(d).length > 0 && (
                    <span className="faint mono" style={{ fontSize: 12 }}>{portList(d).filter((p) => links.has(portKey(d.id, p.index))).length}/{portList(d).length}</span>
                  )}
                </div>
              ))}
              {rack.devices.length === 0 && <div className="faint">Noch keine Geräte. Zieh eins aus der Bibliothek in den Schrank.</div>}
            </div>
          </div>
        </>
      )}
    </div>
  );

  const usedPct = rack ? (usedUnits / rack.units) * 100 : 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Serverschrank</h1>
          <div className="sub">{canEdit('rack') ? 'Geräte aus der Bibliothek in den Schrank ziehen, Ports per Klick oder Ziehen verkabeln' : 'Geräte und Verkabelung'}</div>
        </div>
        <div className="spacer" />
        {rack && <button className="btn" onClick={() => { setError(''); setEditRack({ ...rack }); }}><Pencil size={15} /> Rack bearbeiten</button>}
        {rack && <button className="btn" onClick={exportPng}><ImageDown size={15} /> Als Bild</button>}
        {rack && <button className="btn primary" onClick={openNewDevice}><Plus size={15} /> Eigenes Gerät</button>}
      </div>

      {rack && (
        <div className="card rk-bar">
          <div className="rk-racks">
            {racks.map((r) => (
              <button key={r.id} className={r.id === rack.id ? 'on' : ''} onClick={() => selectRack(r.id)}>
                <Server size={14} /> <span>{r.name}</span> <small>{r.units} HE</small>
              </button>
            ))}
            <button className="add" onClick={() => { setError(''); setEditRack({ name: '', units: 24 }); }} title="Neues Rack"><Plus size={14} /> Neu</button>
          </div>
          <div className="rk-stats">
            <div className="rk-stat wide">
              <span>Belegung</span>
              <strong>{usedUnits}<small> / {rack.units} HE</small></strong>
              <div className="rk-meter"><i style={{ width: `${usedPct}%` }} /></div>
            </div>
            <div className="rk-stat" title={kindSummary || undefined}><span>Geräte</span><strong>{rack.devices.length}</strong></div>
            <div className="rk-stat"><span>Ports belegt</span><strong>{links.size}<small> / {portTotal}</small></strong></div>
            <div className="rk-stat"><span>Kabel</span><strong>{cables.length}</strong></div>
            <div className="rk-stat" title="aus der Netzwerk-Doku an Switch-Ports"><span>Endgeräte</span><strong>{rack.endpoints?.length || 0}</strong></div>
          </div>
        </div>
      )}

      {!rack ? (
        <div className="card empty">
          <Server size={36} />
          <div style={{ marginBottom: 12 }}>Noch kein Serverschrank angelegt.</div>
          <button className="btn primary" onClick={() => setEditRack({ name: 'Serverschrank', units: 24 })}><Plus size={15} /> Ersten Schrank anlegen</button>
        </div>
      ) : (
        <div className="rack-wrap" ref={wrapRef}>
        <div className={`rack-area ${canEdit('rack') ? '' : 'looking'} ${wire ? 'wiring' : ''} ${narrow ? 'narrow' : ''}`} onClick={() => { setSelectedId(null); setCableId(null); setWire(null); }}>
          {narrow ? (
            <div className="rack-left" onClick={(e) => e.stopPropagation()}>
              <div className="seg rack-left-tabs edit-only">
                <button className={leftTab === 'lib' ? 'on' : ''} onClick={() => setLeftTab('lib')}><LibraryIcon size={14} /> Bibliothek</button>
                <button className={leftTab === 'info' ? 'on' : ''} onClick={() => setLeftTab('info')}>
                  <Info size={14} /> {selectedCable ? 'Kabel' : selected ? 'Gerät' : 'Übersicht'}
                </button>
              </div>
              {leftTab === 'lib' ? library : sideCard}
            </div>
          ) : canEdit('rack') && library}

          <div className="card rk-stage-card">
            <div className="rk-toolbar" onClick={(e) => e.stopPropagation()}>
              <div className="seg" role="group" aria-label="Ansicht">
                {[['front', 'Vorne'], ['rear', 'Hinten'], ['both', 'Beide']].map(([k, l]) => (
                  <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>
                ))}
              </div>
              {canEdit('rack') && (
                <>
                  <span className="rk-tb-sep" />
                  <span className="rk-tb-label"><Cable size={14} /> Neues Kabel</span>
                  {swatches(cableColor, (c) => { setCableColor(c); try { localStorage.setItem('hl-cable-color', c); } catch {} })}
                </>
              )}
              <div className="spacer" />
              <button className="btn sm" onClick={() => setShowCables(!showCables)} title={showCables ? 'Kabel ausblenden' : 'Kabel einblenden'}>
                {showCables ? <><EyeOff size={14} /> Ausblenden</> : <><Eye size={14} /> Einblenden</>}
              </button>
            </div>
            {wire && (
              <div className="rk-wiring" onClick={(e) => e.stopPropagation()}>
                <span className="rk-plug" style={{ '--c': wire.color }} /> Zielport anklicken oder hinziehen · Esc bricht ab
                <button className="link-btn" onClick={() => setWire(null)}>Abbrechen</button>
              </div>
            )}
            <div className="rack-stage rk-stage" ref={stageRef}>
              <div ref={exportRef} className="rack-export rk-canvas" onMouseMove={trackPointer} onDragOver={trackPointer}>
                <div className="rk-title">
                  <strong>{rack.name}</strong>
                  <span>{rack.units} HE{rack.location ? ` · ${rack.location}` : ''} · Stand {new Date().toLocaleDateString('de-DE')}</span>
                </div>
                <div className="rk-cabs">
                  {['front', 'rear'].filter((side) => view === 'both' || view === side).map((side) => (
                    <RackColumn key={side} rack={rack} side={side} selectedId={selectedId} onSelect={selectDevice}
                      onDrop={dropOnRack} drag={drag} setDrag={setDrag} wiring={wiring} zoom={zoom} />
                  ))}
                </div>
                <CableLayer ref={layerRef} containerRef={exportRef} cables={cables} wire={wire} selectedId={cableId}
                  onSelect={selectCable} visible={showCables} layoutKey={layoutKey} />
              </div>
            </div>
          </div>

          {!narrow && sideCard}
        </div>
        </div>
      )}

      {editDevice && (
        <Modal wide title={editDevice.id ? 'Gerät bearbeiten' : 'Gerät hinzufügen'} onClose={() => setEditDevice(null)}
          footer={(
            <>
              {editDevice.id && <button className="btn danger" onClick={() => deleteDevice(editDevice)}><Trash2 size={15} /> Entfernen</button>}
              <div className="spacer" />
              <button className="btn" onClick={() => setEditDevice(null)}>Abbrechen</button>
              <button className="btn primary" onClick={saveDevice} disabled={busy}>Speichern</button>
            </>
          )}>
          <form className="form-grid" onSubmit={saveDevice}>
            {DEVICE_FIELDS(inventory, editDevice).map((f) => <Field key={f.key} field={f} value={editDevice[f.key]} onChange={onDeviceField} />)}
            <button type="submit" hidden />
          </form>
          {editDevice.id && (
            <div className="hint" style={{ marginTop: 10 }}>Wenn das neue Modell weniger Ports hat, werden Kabel an den wegfallenden Ports entfernt.</div>
          )}
          {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
        </Modal>
      )}

      {assign && selected && (
        <Modal title={`Gerät an ${selected.name} anschließen`} onClose={() => setAssign(null)}
          footer={(
            <>
              <button className="btn" onClick={() => setAssign(null)}>Abbrechen</button>
              <button className="btn primary" disabled={!assign.netId || assign.port === ''}
                onClick={() => assignEndpoint(Number(assign.netId), selected.id, Number(assign.port))}>Zuordnen</button>
            </>
          )}>
          {netDevices.length === 0 ? (
            <div className="faint">Noch keine Geräte erfasst. Lege sie unter <strong>Netzwerk</strong> an, dann kannst du sie hier zuordnen.</div>
          ) : (
            <div className="form-grid">
              <Field field={{
                key: 'netId', label: 'Gerät', type: 'select',
                options: [['', '– Gerät wählen –'], ...netDevices.map((n) => {
                  const at = n.switch_device ? devicesById.get(n.switch_device) : null;
                  const where = n.switch_device ? ` – derzeit an ${at ? `${at.name} · ${portLabel(at.id, n.switch_port)}` : 'anderem Switch'}` : '';
                  return [String(n.id), `${n.hostname}${n.ip ? ` (${n.ip})` : ''}${where}`];
                })],
              }} value={assign.netId} onChange={(k, v) => setAssign((a) => ({ ...a, [k]: v }))} />
              <Field field={{
                key: 'port', label: 'Port', type: 'select',
                options: selectedLinks.filter((x) => !x.link).map((x) => [String(x.port.index), x.port.label]),
              }} value={assign.port} onChange={(k, v) => setAssign((a) => ({ ...a, [k]: v }))} />
            </div>
          )}
          <div className="hint" style={{ marginTop: 10 }}>Ist das Gerät schon an einem anderen Port angeschlossen, wird es umgesteckt.</div>
          {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
        </Modal>
      )}

      {editRack && (
        <Modal title={editRack.id ? 'Rack bearbeiten' : 'Neues Rack'} onClose={() => setEditRack(null)}
          footer={(
            <>
              {editRack.id && <button className="btn danger" onClick={deleteRack}><Trash2 size={15} /> Löschen</button>}
              <div className="spacer" />
              <button className="btn" onClick={() => setEditRack(null)}>Abbrechen</button>
              <button className="btn primary" onClick={saveRack} disabled={busy}>Speichern</button>
            </>
          )}>
          <form className="form-grid" onSubmit={saveRack}>
            {RACK_FIELDS.map((f) => <Field key={f.key} field={f} value={editRack[f.key]} onChange={(k, v) => setEditRack((s) => ({ ...s, [k]: v }))} />)}
            <button type="submit" hidden />
          </form>
          {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
        </Modal>
      )}
    </>
  );
}
