import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { GripVertical, Trash2 } from 'lucide-react';
import { clamp, COLS, forMode, MAX_H, place, resize, tidy } from '../dashLayout.js';

// The dashboard grid on screen: draws the boxes, moves and resizes them by pointer or keyboard. Where a box ends up
// and what its neighbours do is worked out in dashLayout.js.
const MIN = { w: 2, h: 2 };
const modeOf = (width) => (width >= 960 ? 'full' : width >= 600 ? 'mid' : 'phone');

const fsNow = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fs')) || 1;

// the element that scrolls the page (the window or a scrolling ancestor)
function scroller(el) {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement || document.documentElement;
}

export function useGridMetrics(ref) {
  const [m, setM] = useState({ width: 0, fs: 1 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const read = () => setM((o) => {
      const width = el.clientWidth;
      const fs = fsNow();
      return o.width === width && o.fs === fs ? o : { width, fs };
    });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    window.addEventListener('hl:theme', read);
    return () => { ro.disconnect(); window.removeEventListener('hl:theme', read); };
  }, [ref]);
  const mode = modeOf(m.width);
  const gap = mode === 'phone' ? 8 : 10;
  const rowH = Math.round(40 * m.fs);
  const colW = (m.width - gap * (COLS - 1)) / COLS;
  const box = (it) => ({
    left: it.x * (colW + gap), top: it.y * (rowH + gap),
    width: it.w * colW + (it.w - 1) * gap, height: it.h * rowH + (it.h - 1) * gap,
  });
  return { width: m.width, mode, gap, rowH, colW, box };
}

/**
 * items: the board's boxes; cells: { [id]: element } made by the dashboard (kept between renders, so moving one
 * box does not render every module again); label(id) for the edit frame; min(id) the smallest size of a module.
 */
export default function DashGrid({ items, cells, editing, onChange, onRemove, label, min = () => MIN, small, zoomed }) {
  const ref = useRef(null);
  const g = useGridMetrics(ref);
  const [drag, setDrag] = useState(null); // { id, item, kind, axis, startRel, fromY, gridH, start, raw, preview }
  const dragRef = useRef(null);
  dragRef.current = drag;
  const pointer = useRef(null);
  const refocus = useRef(null);
  const canArrange = editing && g.mode === 'full';
  const shown = drag?.preview || (g.mode === 'full' ? items : forMode(items, g.mode, small));

  const rel = (e) => {
    const r = ref.current.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  // from the pointer to the box it would snap to
  const track = useCallback((clientX, clientY) => {
    const d = dragRef.current;
    if (!d || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const p = { x: clientX - r.left, y: clientY - r.top };
    const dx = p.x - d.startRel.x;
    const dy = p.y - d.startRel.y;
    const it = d.item;
    const lim = min(it.id);
    let raw;
    let next;
    if (d.kind === 'move') {
      raw = { ...d.start, left: d.start.left + dx, top: d.start.top + dy };
      next = { ...it, x: Math.round(raw.left / (g.colW + g.gap)), y: Math.round(raw.top / (g.rowH + g.gap)) };
    } else {
      const width = d.axis === 'y' ? d.start.width : Math.max(g.colW, d.start.width + dx);
      const height = d.axis === 'x' ? d.start.height : Math.max(g.rowH, d.start.height + dy);
      raw = { ...d.start, width, height };
      next = {
        ...it,
        w: clamp(Math.round((width + g.gap) / (g.colW + g.gap)), lim.w, COLS - it.x),
        h: clamp(Math.round((height + g.gap) / (g.rowH + g.gap)), lim.h, MAX_H),
      };
    }
    const preview = d.kind === 'move' ? place(items, next) : resize(items, it.id, next.w, next.h, (id) => min(id).w);
    setDrag((o) => (o ? { ...o, raw, preview } : o));
  }, [items, g.colW, g.rowH, g.gap, min]);

  // Near the top or bottom edge the page scrolls along, but only when pulled that way: a corner held down there and
  // pulled sideways would otherwise make the module taller by itself.
  useEffect(() => {
    if (!drag || drag.axis === 'x') return undefined;
    const sc = scroller(ref.current);
    let raf;
    const tick = () => {
      const p = pointer.current;
      if (p) {
        const top = sc === document.scrollingElement || sc === document.documentElement ? 0 : sc.getBoundingClientRect().top;
        const bottom = sc === document.scrollingElement || sc === document.documentElement ? window.innerHeight : sc.getBoundingClientRect().bottom;
        const edge = 70;
        const from = dragRef.current?.fromY ?? p.y;
        const up = p.y < top + edge && from - p.y > Math.min(12, (from - top) / 2);
        const down = p.y > bottom - edge && p.y - from > Math.min(12, (bottom - from) / 2);
        const v = up ? -Math.ceil((top + edge - p.y) / 6) : down ? Math.ceil((p.y - bottom + edge) / 6) : 0;
        if (v) { sc.scrollTop += v; track(p.x, p.y); }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [!!drag]); // eslint-disable-line react-hooks/exhaustive-deps

  const end = useCallback(() => {
    const d = dragRef.current;
    pointer.current = null;
    setDrag(null);
    if (d?.preview && d.preview !== items) onChange(d.preview);
  }, [items, onChange]);

  // while a box is held, the window follows the pointer (the cell under it may change)
  useEffect(() => {
    if (!drag) return undefined;
    const move = (e) => { pointer.current = { x: e.clientX, y: e.clientY }; track(e.clientX, e.clientY); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [!!drag, track, end]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = (e, it, kind, axis = 'xy') => {
    if (!canArrange || e.button > 0) return;
    if (e.target.closest('button') && !e.target.closest('.dg-resize')) return;
    e.preventDefault();
    e.stopPropagation();
    pointer.current = { x: e.clientX, y: e.clientY };
    const b = g.box(it);
    setDrag({ id: it.id, item: it, kind, axis, startRel: rel(e), fromY: e.clientY, gridH: ref.current.offsetHeight, start: b, raw: b, preview: items });
  };

  // keyboard: arrows move, Shift + arrows change the size, Delete removes
  const onKey = (e, it) => {
    if (!editing) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); onRemove(it.id); return; }
    if (!canArrange) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!step) return;
    e.preventDefault();
    const lim = min(it.id);
    refocus.current = it.id;
    if (e.shiftKey) {
      onChange(resize(items, it.id, clamp(it.w + step[0], lim.w, COLS - it.x), clamp(it.h + step[1], lim.h, MAX_H), (id) => min(id).w));
      return;
    }
    // sideways in a full row: change places with the neighbour of the same height
    if (step[0]) {
      const nb = items.find((o) => o.id !== it.id && o.y === it.y && o.h === it.h && (step[0] < 0 ? o.x + o.w === it.x : o.x === it.x + it.w));
      if (nb) {
        const [a, b] = step[0] < 0 ? [{ ...it, x: nb.x }, { ...nb, x: nb.x + it.w }] : [{ ...nb, x: it.x }, { ...it, x: it.x + nb.w }];
        onChange(tidy(items.map((o) => (o.id === a.id ? a : o.id === b.id ? b : o))));
        return;
      }
    }
    onChange(place(items, { ...it, x: clamp(it.x + step[0], 0, COLS - it.w), y: Math.max(0, it.y + step[1]) }));
  };
  // the boxes are drawn in reading order, so a moved box may change its place in the page: keep the focus on it
  useLayoutEffect(() => {
    if (!refocus.current) return;
    ref.current?.querySelector(`#dash-${CSS.escape(refocus.current)} .dg-frame`)?.focus({ preventScroll: true });
    refocus.current = null;
  }, [items]);

  // drawing order stays the order of the saved boxes while one is held: moving a node in the page would drop the pointer
  const order = (g.mode === 'full' ? items : forMode(items, g.mode, small)).map((x) => x.id);
  const bottom = shown.reduce((m, it) => Math.max(m, it.y + it.h), 0);
  const rows = bottom + (editing ? 6 : 0);
  const height = g.width ? Math.max(0, rows * (g.rowH + g.gap) - g.gap) : 0;
  // while a box is held the grid gets no shorter: at the end of the page everything would slide away under the pointer
  const heldHeight = drag ? Math.max(drag.gridH, drag.raw.top + drag.raw.height) : 0;

  return (
    <>
    {editing && g.width > 0 && g.mode !== 'full' && <p className="dg-hint">Lage und Größe der Module lassen sich auf einem breiteren Bildschirm ändern.</p>}
    <div ref={ref} className={`dg ${editing ? 'is-editing' : ''} ${drag ? 'is-dragging' : ''} dg-${g.mode}`}
      style={{ height: Math.max(height, heldHeight), '--dg-col': `${g.colW + g.gap}px`, '--dg-row': `${g.rowH + g.gap}px` }}>
      {canArrange && <div className="dg-lines" aria-hidden="true" />}
      {g.width > 0 && order.map((id) => shown.find((x) => x.id === id)).filter(Boolean).map((it) => {
        const active = drag?.id === it.id;
        const b = active ? drag.raw : g.box(it);
        const lim = min(it.id);
        return (
          <div key={it.id} id={`dash-${it.id}`} data-w={it.w} data-h={it.h}
            className={`dg-item ${active ? 'is-active' : ''} ${zoomed === it.id ? 'zoom-src' : ''}`}
            style={{ transform: `translate(${b.left}px, ${b.top}px)`, width: b.width, height: b.height }}>
            {cells[it.id]}
            {editing && (
              <div className="dg-frame" tabIndex={0} role="group" aria-label={`${label(it.id)}, ${it.w} × ${it.h}`}
                onPointerDown={(e) => start(e, it, 'move')}
                onKeyDown={(e) => onKey(e, it)}>
                <div className="dg-bar">
                  {canArrange && <GripVertical size={15} className="dg-grip" />}
                  <span className="dg-name">{label(it.id)}</span>
                  {canArrange && <span className="dg-size">{it.w} × {it.h}</span>}
                  <button type="button" className="dg-del" onPointerDown={(e) => e.stopPropagation()} onClick={() => onRemove(it.id)}
                    title="Modul entfernen" aria-label={`${label(it.id)} entfernen`}><Trash2 size={14} /></button>
                </div>
                {canArrange && (
                  <>
                    <span className="dg-resize dg-r-x" aria-hidden="true" onPointerDown={(e) => start(e, it, 'resize', 'x')} />
                    <span className="dg-resize dg-r-y" aria-hidden="true" onPointerDown={(e) => start(e, it, 'resize', 'y')} />
                    <span className="dg-resize dg-r-xy" title={`Größe ändern (mindestens ${lim.w} × ${lim.h})`} aria-hidden="true"
                      onPointerDown={(e) => start(e, it, 'resize', 'xy')} />
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
      {drag && (() => {
        const p = drag.preview.find((x) => x.id === drag.id);
        const b = g.box(p);
        return <div className="dg-ghost" aria-hidden="true" style={{ transform: `translate(${b.left}px, ${b.top}px)`, width: b.width, height: b.height }}><span>{p.w} × {p.h}</span></div>;
      })()}
    </div>
    </>
  );
}
