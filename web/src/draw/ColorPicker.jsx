import { useRef, useState } from 'react';
import { useFocusInside, useLayer } from '../leave.js';
import { hexToHsv, hsvToHex, parseHex, wheelColor, wheelPoint } from './color.js';
import Slider from './Slider.jsx';

// The colour wheel: hue around it, saturation from the middle to the edge, brightness on a slider below.
// onChange gets every colour on the way, onPick the one the pointer or key was released on.
export function ColorPicker({ value, onChange, onPick }) {
  const [hsv, setHsv] = useState(() => hexToHsv(value));
  const [seen, setSeen] = useState(value);
  const last = useRef(null); // changed, but not picked yet
  const dragging = useRef(false);

  // the colour came from elsewhere (swatch, pipette). Grey has no hue of its own and black no saturation: keep the point
  if (value !== seen) {
    setSeen(value);
    if (hsvToHex(hsv) !== value) {
      const next = hexToHsv(value);
      setHsv(next.v === 0 ? { ...hsv, v: 0 } : next.s === 0 ? { ...next, h: hsv.h } : next);
    }
  }

  const change = (patch) => {
    const next = { ...hsv, ...patch };
    setHsv(next);
    last.current = hsvToHex(next);
    onChange(last.current);
  };
  const pick = () => {
    if (last.current) onPick(last.current);
    last.current = null;
  };
  // on black every point of the wheel would be black again: start bright
  const bright = () => (hsv.v < 0.05 ? { v: 1 } : null);

  const toPointer = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    change({ ...bright(), ...wheelColor(((e.clientX - r.left) / r.width) * 2 - 1, ((e.clientY - r.top) / r.height) * 2 - 1) });
  };
  const onDown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragging.current = true;
    toPointer(e);
  };
  const onUp = (e) => {
    if (!e.isPrimary) return;
    dragging.current = false;
    pick();
  };
  const onKey = (e) => {
    const step = e.shiftKey ? 5 : 1;
    const patch = {
      ArrowRight: { h: (hsv.h + 2 * step) % 360 },
      ArrowLeft: { h: (hsv.h + 360 - 2 * step) % 360 },
      ArrowUp: { s: Math.min(1, hsv.s + 0.02 * step) },
      ArrowDown: { s: Math.max(0, hsv.s - 0.02 * step) },
    }[e.key];
    if (!patch) return;
    e.preventDefault();
    change({ ...bright(), ...patch });
  };

  const at = wheelPoint(hsv);
  const hue = Math.round(hsv.h) % 360;
  return (
    <div className="dr-picker">
      <div className="dr-wheel" role="slider" tabIndex={0} aria-label="Farbkreis"
        aria-valuemin={0} aria-valuemax={359} aria-valuenow={hue} aria-valuetext={`Farbton ${hue} Grad, Sättigung ${Math.round(hsv.s * 100)} Prozent`}
        onPointerDown={onDown} onPointerMove={(e) => { if (dragging.current && e.isPrimary) toPointer(e); }} onPointerUp={onUp} onPointerCancel={onUp}
        onKeyDown={onKey} onKeyUp={pick} onBlur={pick}>
        {/* darker with the brightness, but never so dark that the colours cannot be told apart */}
        <i className="dr-wheel-dim" style={{ opacity: (1 - hsv.v) * 0.6 }} />
        <i className="dr-wheel-dot" style={{ left: `${50 + at.x * 50}%`, top: `${50 + at.y * 50}%`, background: value }} />
      </div>
      <div className="dr-picker-now">
        <i style={{ background: value }} />
        <HexField value={value} onPick={onPick} />
      </div>
      <Slider label="Helligkeit" min={0} max={100} value={Math.round(hsv.v * 100)} onChange={(v) => change({ v: v / 100 })} onEnd={pick} format={(v) => `${v} %`} />
    </div>
  );
}

function HexField({ value, onPick }) {
  const [text, setText] = useState(null); // only while someone types
  const done = () => {
    const c = parseHex(text);
    if (c && c !== value) onPick(c);
    setText(null);
  };
  return (
    <input value={text ?? value} aria-label="Farbcode" title="Farbcode, z. B. #1e4f8b" spellCheck={false} autoComplete="off" autoCapitalize="off" maxLength={9}
      onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} onBlur={() => { if (text != null) done(); }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
  );
}

/** the wheel above the canvas, opened with the colour button of the tool rail. A tap beside it only closes it. */
export function ColorPopover({ onClose, children }) {
  const box = useRef();
  useLayer(onClose);
  useFocusInside(box);
  return (
    <>
      <div className="dr-color-back" onPointerDown={onClose} />
      <div className="dr-color-pop" ref={box} tabIndex={-1} role="dialog" aria-label="Farbe">{children}</div>
    </>
  );
}
