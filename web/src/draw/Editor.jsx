import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDown, ArrowLeft, ArrowUp, Brush, Check, Copy, Download, Eraser, Eye, EyeOff, FlipHorizontal2, FlipVertical2, Hand,
  ImagePlus, Layers, Loader2, Shapes, Grid3x3, Lasso, Scissors, Lock, Maximize, Merge, Minus, Move, PaintBucket, Pipette, Plus, Redo2, RotateCcw, Trash2, Undo2, Unlock, Wand2, X,
} from 'lucide-react';
import { api } from '../api.js';
import { Modal, PageSkeleton, toast } from '../components/ui.jsx';
import ImagePicker from '../components/ImagePicker.jsx';
import { BLENDS, DrawEngine, emptyMesh, hasMesh, imageCorners, loadImage, warpPoint } from './engine.js';

// The drawing editor: tool rail left, canvas in the middle, brush settings and layers on the right.
// Pen pressure, two-finger zoom/pan on touch, Ctrl+V / drag & drop for pictures, autosave.

const TOOLS = [
  ['brush', 'Pinsel', Brush, 'B'],
  ['eraser', 'Radierer', Eraser, 'E'],
  ['move', 'Verschieben & Transformieren', Move, 'V'],
  ['warp', 'Verformen (Gitter)', Grid3x3, 'W'],
  ['lasso', 'Lasso: ausschneiden, kopieren, löschen', Lasso, 'L'],
  ['fill', 'Füllen', PaintBucket, 'G'],
  ['pick', 'Farbe aufnehmen', Pipette, 'I'],
  ['hand', 'Ansicht verschieben', Hand, 'H'],
];
const BRUSHES = {
  pen: { label: 'Fineliner', kind: 'hard', pressure: true },
  marker: { label: 'Marker', kind: 'hard', pressure: false },
  soft: { label: 'Airbrush', kind: 'soft', pressure: true },
};
const SWATCHES = ['#000000', '#3a3a3a', '#7a7a7a', '#ffffff', '#8b1e1e', '#c2410c', '#ca8a04', '#2f6b3a', '#1e4f8b', '#5b3a8b'];
const PREF_KEY = 'dr-prefs';
const DEFAULT_PREFS = { tool: 'brush', brush: 'pen', color: '#000000', size: 8, eraserSize: 30, eraserMode: 'pixel', meshN: 4, opacity: 1, smoothing: 0.4, tolerance: 32, recent: [] };
const loadPrefs = () => { try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') }; } catch { return DEFAULT_PREFS; } };
const HANDLE = 9; // px, half size of a handle hit area
const ZOOM_MIN = 0.05;
const ZOOM_MAX = 32;

const isTyping = (el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName) || el?.isContentEditable;

export default function Editor({ id }) {
  const wrapRef = useRef();
  const canvasRef = useRef();
  const engRef = useRef(null);
  const viewRef = useRef({ x: 0, y: 0, scale: 1 });
  const sizeRef = useRef({ w: 1, h: 1, dpr: 1 });
  const frameRef = useRef(0);
  const gestureRef = useRef(null);
  const pointersRef = useRef(new Map());
  const hoverRef = useRef(null);
  const spaceRef = useRef(false);
  const savingRef = useRef(null);
  const savedVersionRef = useRef(0);
  const titleRef = useRef('');

  const [meta, setMeta] = useState(null);
  const [title, setTitle] = useState('');
  const [prefs, setPrefsState] = useState(loadPrefs);
  const prefsRef = useRef(prefs);
  const [, setTick] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [saveState, setSaveState] = useState('saved'); // saved | pending | saving | error
  const [panel, setPanel] = useState(() => window.innerWidth > 900);
  const [picking, setPicking] = useState(false);
  const [lockRatio, setLockRatio] = useState(true);
  const [allLayers, setAllLayers] = useState(true);
  const [asBackground, setAsBackground] = useState(false);
  const selectionRef = useRef(null); // lasso polygon in document pixels
  const [selection, setSelection] = useState(false);
  const [cutting, setCutting] = useState(false);
  const rootRef = useRef();
  const previewRef = useRef(false);
  const [preview, setPreviewState] = useState(false);
  const [compare, setCompare] = useState(false);

  const setPrefs = useCallback((patch) => {
    setPrefsState((p) => {
      const next = { ...p, ...patch };
      prefsRef.current = next;
      try { localStorage.setItem(PREF_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);
  const setColor = useCallback((color) => {
    const recent = [color, ...prefsRef.current.recent.filter((c) => c !== color)].slice(0, 8);
    setPrefs({ color, recent });
  }, [setPrefs]);

  // ---------------- rendering ----------------

  const render = useCallback(() => {
    frameRef.current = 0;
    const eng = engRef.current;
    const canvas = canvasRef.current;
    if (!eng || !canvas) return;
    const { w, h, dpr } = sizeRef.current;
    const v = viewRef.current;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(v.x, v.y);
    ctx.scale(v.scale, v.scale);
    ctx.imageSmoothingEnabled = v.scale < 2;
    if (!eng.background) {
      // checkerboard for transparency, in screen-sized squares
      const sq = 10 / v.scale;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, eng.width, eng.height);
      ctx.fillStyle = '#e4e4e4';
      ctx.beginPath();
      for (let y = 0, r = 0; y < eng.height; y += sq, r++) {
        for (let x = (r % 2) * sq; x < eng.width; x += sq * 2) ctx.rect(x, y, Math.min(sq, eng.width - x), Math.min(sq, eng.height - y));
      }
      ctx.fill();
    }
    ctx.beginPath();
    ctx.rect(0, 0, eng.width, eng.height);
    ctx.clip();
    eng.composite(ctx);
    ctx.restore();

    // document edge
    ctx.strokeStyle = 'rgba(0,0,0,.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(v.x) - 0.5, Math.round(v.y) - 0.5, Math.round(eng.width * v.scale) + 1, Math.round(eng.height * v.scale) + 1);
    // the preview shows only the picture: no frames, grids or brush outline
    if (previewRef.current) return;

    const p = prefsRef.current;
    const l = eng.active;
    // transform frame of the active image layer
    if (p.tool === 'move' && l?.type === 'image' && l.visible) {
      const { pt, hw, hh } = imageCorners(l);
      const toS = (q) => ({ x: v.x + q.x * v.scale, y: v.y + q.y * v.scale });
      const corners = [pt(-hw, -hh), pt(hw, -hh), pt(hw, hh), pt(-hw, hh)].map(toS);
      ctx.strokeStyle = '#1f6feb';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      corners.forEach((c, i) => (i ? ctx.lineTo(c.x, c.y) : ctx.moveTo(c.x, c.y)));
      ctx.closePath();
      ctx.stroke();
      const top = toS(pt(0, -hh));
      const rot = rotHandle(l);
      ctx.beginPath();
      ctx.moveTo(top.x, top.y);
      ctx.lineTo(rot.x, rot.y);
      ctx.stroke();
      if (!l.locked) {
        for (const hp of handles(l)) {
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          if (hp.kind === 'rotate') ctx.arc(hp.x, hp.y, 6, 0, Math.PI * 2);
          else ctx.rect(hp.x - 5, hp.y - 5, 10, 10);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    // free-warp grid of the selected picture
    if (p.tool === 'warp' && l?.type === 'image' && l.visible) {
      const n = l.mesh?.n || p.meshN;
      const toS = (lx, ly) => toScreen(localToDoc(l, lx, ly));
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(31,111,235,.8)';
      const steps = n * 8;
      for (let j = 0; j <= n; j++) {
        for (const across of [true, false]) {
          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const a = (i / steps) * 2 - 1;
            const b = (j / n) * 2 - 1;
            const q = across ? warpPoint(l, a, b) : warpPoint(l, b, a);
            const sp = toS(q.x, q.y);
            if (i) ctx.lineTo(sp.x, sp.y); else ctx.moveTo(sp.x, sp.y);
          }
          ctx.stroke();
        }
      }
      if (!l.locked) {
        for (const mp of meshHandles(l, n)) {
          ctx.fillStyle = mp.idx === gestureRef.current?.idx ? '#1f6feb' : '#ffffff';
          ctx.strokeStyle = '#1f6feb';
          ctx.beginPath();
          ctx.arc(mp.x, mp.y, 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    // lasso: the line being drawn, or the finished selection
    const sel = gestureRef.current?.kind === 'lasso' ? gestureRef.current.pts : selectionRef.current;
    if (sel && sel.length > 1) {
      ctx.beginPath();
      sel.forEach((q, i) => { const sp = toScreen(q); if (i) ctx.lineTo(sp.x, sp.y); else ctx.moveTo(sp.x, sp.y); });
      if (sel === selectionRef.current) ctx.closePath();
      ctx.lineWidth = 1.5;
      ctx.setLineDash([]);
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = '#111111';
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // brush outline under the pointer
    const hv = hoverRef.current;
    if (hv && (p.tool === 'brush' || p.tool === 'eraser') && !gestureRef.current?.pinch) {
      const r = ((p.tool === 'eraser' ? p.eraserSize : p.size) * v.scale) / 2;
      if (r > 2) {
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(255,255,255,.9)';
        ctx.beginPath(); ctx.arc(hv.x, hv.y, r, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = 'rgba(0,0,0,.7)';
        ctx.beginPath(); ctx.arc(hv.x, hv.y, r + 1, 0, Math.PI * 2); ctx.stroke();
      }
    }
  }, []);

  const requestRender = useCallback(() => {
    if (!frameRef.current) frameRef.current = requestAnimationFrame(render);
  }, [render]);

  // screen position of the handles of an image layer
  function toScreen(q) { const v = viewRef.current; return { x: v.x + q.x * v.scale, y: v.y + q.y * v.scale }; }
  function rotHandle(l) {
    const { pt, hh, c, s } = imageCorners(l);
    const top = toScreen(pt(0, -hh));
    // 28 px further out, along the layer's "up"
    return { x: top.x + 28 * s, y: top.y - 28 * c };
  }
  function handles(l) {
    const { pt, hw, hh } = imageCorners(l);
    const out = [];
    for (const hx of [-1, 0, 1]) {
      for (const hy of [-1, 0, 1]) {
        if (!hx && !hy) continue;
        out.push({ kind: hx && hy ? 'corner' : 'edge', hx, hy, ...toScreen(pt(hx * hw, hy * hh)) });
      }
    }
    out.push({ kind: 'rotate', ...rotHandle(l) });
    return out;
  }
  // a point in the picture's own pixels (top-left 0/0, before scale and turn) to the document, and back
  function localToDoc(l, lx, ly) {
    const X = (lx - l.w / 2) * l.sx * (l.flipX ? -1 : 1);
    const Y = (ly - l.h / 2) * l.sy * (l.flipY ? -1 : 1);
    const c = Math.cos(l.rot);
    const s = Math.sin(l.rot);
    return { x: l.x + X * c - Y * s, y: l.y + X * s + Y * c };
  }
  function docDeltaToLocal(l, dx, dy) {
    const c = Math.cos(l.rot);
    const s = Math.sin(l.rot);
    return { x: (dx * c + dy * s) / (l.sx * (l.flipX ? -1 : 1)), y: (-dx * s + dy * c) / (l.sy * (l.flipY ? -1 : 1)) };
  }
  function meshHandles(l, n) {
    const out = [];
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const q = warpPoint(l, (i / n) * 2 - 1, (j / n) * 2 - 1);
        out.push({ idx: j * (n + 1) + i, ...toScreen(localToDoc(l, q.x, q.y)) });
      }
    }
    return out;
  }
  function insideImage(l, d) {
    const { hw, hh, c, s } = imageCorners(l);
    const dx = d.x - l.x;
    const dy = d.y - l.y;
    const lx = dx * c + dy * s;
    const ly = -dx * s + dy * c;
    return Math.abs(lx) <= Math.abs(hw) && Math.abs(ly) <= Math.abs(hh);
  }

  const fitView = useCallback(() => {
    const eng = engRef.current;
    if (!eng) return;
    const { w, h } = sizeRef.current;
    const scale = Math.min((w - 48) / eng.width, (h - 48) / eng.height, 4);
    viewRef.current = { scale, x: (w - eng.width * scale) / 2, y: (h - eng.height * scale) / 2 };
    setZoom(scale);
    requestRender();
  }, [requestRender]);

  const zoomAt = useCallback((factor, sx, sy) => {
    const v = viewRef.current;
    const scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.scale * factor));
    const k = scale / v.scale;
    viewRef.current = { scale, x: sx - (sx - v.x) * k, y: sy - (sy - v.y) * k };
    setZoom(scale);
    requestRender();
  }, [requestRender]);

  // ---------------- loading ----------------

  useEffect(() => {
    let alive = true;
    api.get(`/api/drawings/${id}`).then(async (d) => {
      const eng = new DrawEngine({
        width: d.width,
        height: d.height,
        background: d.doc.background,
        onChange: (structural) => {
          requestRender();
          if (structural) setTick((t) => t + 1);
          if (eng.version !== savedVersionRef.current) setSaveState((s) => (s === 'saving' ? s : 'pending'));
        },
      });
      await eng.load(d.doc, (m, ext) => `/api/drawings/${id}/layers/${m.id}.${ext}?v=${m.rev}`);
      if (!alive) return;
      eng.version = 0;
      savedVersionRef.current = 0;
      engRef.current = eng;
      titleRef.current = d.title;
      setTitle(d.title);
      setMeta(d);
      setSaveState('saved');
    }, (e) => { if (alive) setMeta({ error: e.message }); });
    return () => { alive = false; };
  }, [id, requestRender]);

  // canvas follows its box
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || !meta || meta.error) return undefined;
    let first = true;
    const ro = new ResizeObserver(() => {
      const r = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const canvas = canvasRef.current;
      canvas.width = Math.max(1, Math.round(r.width * dpr));
      canvas.height = Math.max(1, Math.round(r.height * dpr));
      canvas.style.width = `${r.width}px`;
      canvas.style.height = `${r.height}px`;
      sizeRef.current = { w: r.width, h: r.height, dpr };
      if (first) { first = false; fitView(); } else requestRender();
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [meta, fitView, requestRender]);

  // ---------------- saving ----------------

  const save = useCallback(async () => {
    const eng = engRef.current;
    if (!eng) return;
    if (savingRef.current) { await savingRef.current; if (eng.version === savedVersionRef.current) return; }
    const version = eng.version;
    const job = (async () => {
      setSaveState('saving');
      const { doc, files, sent } = await eng.savePayload();
      const fd = new FormData();
      fd.append('doc', JSON.stringify(doc));
      fd.append('title', titleRef.current);
      for (const [name, blob, filename] of files) fd.append(name, blob, filename);
      fd.append('thumb', await eng.renderTo(480), 'thumb.png');
      await api.put(`/api/drawings/${id}`, fd);
      eng.markSaved(sent, doc);
      savedVersionRef.current = version;
      setSaveState(eng.version === version ? 'saved' : 'pending');
    })().catch((e) => {
      setSaveState('error');
      toast(`Speichern fehlgeschlagen: ${e.message}`, true);
    }).finally(() => { savingRef.current = null; });
    savingRef.current = job;
    await job;
  }, [id]);

  // autosave 1.5 s after the last change, and when leaving
  useEffect(() => {
    if (saveState !== 'pending') return undefined;
    const t = setTimeout(save, 1500);
    return () => clearTimeout(t);
  }, [saveState, save]);
  useEffect(() => {
    const warn = (e) => {
      const eng = engRef.current;
      if (eng && eng.version !== savedVersionRef.current) { e.preventDefault(); e.returnValue = ''; }
    };
    // switching apps on the phone or hiding the tab: save right away
    const hide = () => {
      const eng = engRef.current;
      if (document.visibilityState === 'hidden' && eng && eng.version !== savedVersionRef.current) save();
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('visibilitychange', hide);
      const eng = engRef.current;
      if (eng && eng.version !== savedVersionRef.current) save();
    };
  }, [save]);

  // ---------------- pictures ----------------

  const addPicture = useCallback(async (url, name, opts = {}) => {
    const eng = engRef.current;
    try {
      const img = await loadImage(url);
      eng.addImageLayer(img, url, name, opts);
      if (!opts.background) setPrefs({ tool: 'move' });
      requestRender();
    } catch (e) {
      toast(e.message, true);
    }
  }, [requestRender, setPrefs]);

  const uploadPicture = useCallback(async (file) => {
    if (!file?.type.startsWith('image/')) return;
    toast('Bild wird hochgeladen …');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const { url } = await api.post('/api/images', fd);
      await addPicture(url, file.name.replace(/\.[^.]+$/, '').slice(0, 40) || undefined);
    } catch (e) {
      toast(e.message, true);
    }
  }, [addPicture]);

  useEffect(() => {
    const onPaste = (e) => {
      if (isTyping(document.activeElement) || picking) return;
      const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
      if (file) { e.preventDefault(); uploadPicture(file); }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [uploadPicture, picking]);

  // ---------------- pointer input ----------------

  const docPoint = (e) => {
    const r = canvasRef.current.getBoundingClientRect();
    const v = viewRef.current;
    const sx = e.clientX - r.left;
    const sy = e.clientY - r.top;
    return { sx, sy, x: (sx - v.x) / v.scale, y: (sy - v.y) / v.scale };
  };
  const pressureOf = (e) => (e.pointerType === 'pen' ? e.pressure || 0.5 : 1);

  const startPinch = () => {
    const eng = engRef.current;
    if (eng?.stroke) eng.cancelStroke();
    if (gestureRef.current?.kind === 'move-paint') eng.preview = null;
    const pts = [...pointersRef.current.values()];
    const [a, b] = pts;
    gestureRef.current = {
      pinch: true,
      dist: Math.hypot(a.sx - b.sx, a.sy - b.sy) || 1,
      mid: { x: (a.sx + b.sx) / 2, y: (a.sy + b.sy) / 2 },
      view: { ...viewRef.current },
    };
  };

  const onPointerDown = (e) => {
    const eng = engRef.current;
    if (!eng) return;
    canvasRef.current.setPointerCapture(e.pointerId);
    const p = docPoint(e);
    pointersRef.current.set(e.pointerId, p);
    if (e.pointerType === 'touch' && pointersRef.current.size === 2) { startPinch(); return; }
    if (pointersRef.current.size > 1) return;

    const pr = prefsRef.current;
    const tool = e.button === 1 || spaceRef.current || previewRef.current ? 'hand' : pr.tool;
    if (e.button === 2) return;

    if (tool === 'hand') {
      gestureRef.current = { kind: 'pan', start: p, view: { ...viewRef.current } };
      return;
    }
    if (tool === 'eraser' && pr.eraserMode === 'stroke') {
      const why = eng.beginCut({ x: p.x, y: p.y }, pr.eraserSize / 2);
      if (why) { toast(why, true); return; }
      gestureRef.current = { kind: 'cut' };
      requestRender();
      return;
    }
    if (tool === 'brush' || tool === 'eraser') {
      const brush = {
        ...BRUSHES[pr.brush],
        kind: tool === 'eraser' ? 'hard' : BRUSHES[pr.brush].kind,
        pressure: tool === 'eraser' ? e.pointerType === 'pen' : BRUSHES[pr.brush].pressure,
        color: pr.color,
        size: tool === 'eraser' ? pr.eraserSize : pr.size,
        opacity: tool === 'eraser' ? 1 : pr.opacity,
        smoothing: pr.smoothing,
      };
      const why = eng.beginStroke({ x: p.x, y: p.y, pressure: pressureOf(e) }, brush, tool === 'eraser');
      if (why) { toast(why, true); return; }
      gestureRef.current = { kind: 'stroke' };
      requestRender();
      return;
    }
    if (tool === 'fill') {
      const why = eng.fill(p.x, p.y, pr.color, { tolerance: pr.tolerance, allLayers });
      if (why) toast(why, true);
      return;
    }
    if (tool === 'pick') {
      const c = eng.pick(p.x, p.y);
      if (c) { setColor(c); setPrefs({ tool: 'brush' }); }
      return;
    }
    if (tool === 'warp') {
      const l = eng.active;
      if (l?.type !== 'image') { toast('Verformen geht mit Bildern. Kopiere eine Malebene über „Als Motiv-Bild kopieren“ rechts im Bereich „Um den Arm wickeln“.', true); return; }
      if (l.locked) { toast('Diese Ebene ist gesperrt.', true); return; }
      const n = l.mesh?.n || pr.meshN;
      let best = null;
      for (const mp of meshHandles(l, n)) {
        const dist = Math.hypot(mp.x - p.sx, mp.y - p.sy);
        if (dist <= 14 && (!best || dist < best.dist)) best = { ...mp, dist };
      }
      if (!best) return;
      const before = { mesh: l.mesh || null };
      if (!l.mesh) l.mesh = emptyMesh(n);
      l.warpDraft = true;
      gestureRef.current = { kind: 'mesh', layer: l, idx: best.idx, start: p, off: [l.mesh.d[best.idx * 2], l.mesh.d[best.idx * 2 + 1]], meshBefore: before };
      requestRender();
      return;
    }
    if (tool === 'lasso') {
      selectionRef.current = null;
      setSelection(false);
      gestureRef.current = { kind: 'lasso', pts: [{ x: p.x, y: p.y }], last: p };
      requestRender();
      return;
    }
    if (tool === 'move') {
      const l = eng.active;
      if (!l) return;
      if (l.type === 'image' && !l.locked) {
        const hit = handles(l).find((hp) => Math.abs(hp.x - p.sx) <= HANDLE && Math.abs(hp.y - p.sy) <= HANDLE);
        const before = { x: l.x, y: l.y, sx: l.sx, sy: l.sy, rot: l.rot };
        if (hit) {
          const { pt, hw, hh } = imageCorners(l);
          gestureRef.current = {
            kind: hit.kind, hx: hit.hx, hy: hit.hy, before, layer: l, start: p,
            anchor: hit.kind === 'rotate' ? null : pt(-hit.hx * hw, -hit.hy * hh),
          };
          return;
        }
        if (insideImage(l, p)) { gestureRef.current = { kind: 'move-image', before, layer: l, start: p }; return; }
      }
      // outside the selected picture (or a locked layer selected): take the topmost picture under the pointer
      const under = [...eng.layers].reverse().find((x) => x.type === 'image' && x.visible && !x.locked && insideImage(x, p));
      if (under && (l.type === 'image' || l.locked)) {
        eng.activeId = under.id;
        eng.changed(true);
        gestureRef.current = { kind: 'move-image', before: { x: under.x, y: under.y, sx: under.sx, sy: under.sy, rot: under.rot }, layer: under, start: p };
        return;
      }
      if (l.type === 'image') return;
      if (l.locked) { toast('Diese Ebene ist gesperrt.', true); return; }
      if (!l.visible) { toast('Diese Ebene ist ausgeblendet.', true); return; }
      eng.preview = { layerId: l.id, dx: 0, dy: 0 };
      gestureRef.current = { kind: 'move-paint', layer: l, start: p };
    }
  };

  const onPointerMove = (e) => {
    const eng = engRef.current;
    if (!eng) return;
    const p = docPoint(e);
    hoverRef.current = e.pointerType === 'touch' ? null : { x: p.sx, y: p.sy };
    if (pointersRef.current.has(e.pointerId)) pointersRef.current.set(e.pointerId, p);
    const g = gestureRef.current;
    if (!g) { if (hoverRef.current) requestRender(); return; }

    if (g.pinch) {
      const pts = [...pointersRef.current.values()];
      if (pts.length < 2) return;
      const [a, b] = pts;
      const dist = Math.hypot(a.sx - b.sx, a.sy - b.sy) || 1;
      const mid = { x: (a.sx + b.sx) / 2, y: (a.sy + b.sy) / 2 };
      const scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, g.view.scale * (dist / g.dist)));
      const k = scale / g.view.scale;
      viewRef.current = { scale, x: mid.x - (g.mid.x - g.view.x) * k, y: mid.y - (g.mid.y - g.view.y) * k };
      setZoom(scale);
      requestRender();
      return;
    }
    if (g.kind === 'pan') {
      viewRef.current = { ...g.view, x: g.view.x + (p.sx - g.start.sx), y: g.view.y + (p.sy - g.start.sy) };
      requestRender();
      return;
    }
    if (g.kind === 'stroke') {
      const events = e.getCoalescedEvents?.() || [e];
      for (const ev of events.length ? events : [e]) {
        const q = docPoint(ev);
        eng.strokeTo({ x: q.x, y: q.y, pressure: pressureOf(ev) });
      }
      requestRender();
      return;
    }
    if (g.kind === 'lasso') {
      if (Math.hypot(p.sx - g.last.sx, p.sy - g.last.sy) >= 3) { g.pts.push({ x: p.x, y: p.y }); g.last = p; requestRender(); }
      return;
    }
    if (g.kind === 'mesh') {
      const l = g.layer;
      const dl = docDeltaToLocal(l, p.x - g.start.x, p.y - g.start.y);
      const d = [...l.mesh.d];
      d[g.idx * 2] = g.off[0] + dl.x;
      d[g.idx * 2 + 1] = g.off[1] + dl.y;
      l.mesh = { n: l.mesh.n, d };
      requestRender();
      return;
    }
    if (g.kind === 'cut') {
      eng.cutTo({ x: p.x, y: p.y });
      requestRender();
      return;
    }
    if (g.kind === 'move-paint') {
      eng.preview = { layerId: g.layer.id, dx: p.x - g.start.x, dy: p.y - g.start.y };
      requestRender();
      return;
    }
    const l = g.layer;
    if (!l) return;
    const b = g.before;
    if (g.kind === 'move-image') {
      l.x = b.x + (p.x - g.start.x);
      l.y = b.y + (p.y - g.start.y);
    } else if (g.kind === 'rotate') {
      const a0 = Math.atan2(g.start.y - b.y, g.start.x - b.x);
      const a1 = Math.atan2(p.y - b.y, p.x - b.x);
      let rot = b.rot + a1 - a0;
      if (e.shiftKey) rot = Math.round(rot / (Math.PI / 12)) * (Math.PI / 12);
      l.rot = rot;
    } else {
      // corner / edge: the opposite corner or edge stays where it is
      const c = Math.cos(b.rot);
      const s = Math.sin(b.rot);
      const dx = p.x - g.anchor.x;
      const dy = p.y - g.anchor.y;
      const lx = dx * c + dy * s;
      const ly = -dx * s + dy * c;
      const w0 = l.w * b.sx;
      const h0 = l.h * b.sy;
      let nw = w0;
      let nh = h0;
      if (g.hx) nw = Math.max(4, lx * g.hx);
      if (g.hy) nh = Math.max(4, ly * g.hy);
      if (g.kind === 'corner' && lockRatio !== e.shiftKey) {
        const k = Math.max(nw / w0, nh / h0);
        nw = w0 * k;
        nh = h0 * k;
      }
      l.sx = nw / l.w;
      l.sy = nh / l.h;
      const ox = (g.hx * nw) / 2;
      const oy = (g.hy * nh) / 2;
      l.x = g.anchor.x + ox * c - oy * s;
      l.y = g.anchor.y + ox * s + oy * c;
    }
    requestRender();
  };

  const onPointerUp = (e) => {
    const eng = engRef.current;
    pointersRef.current.delete(e.pointerId);
    const g = gestureRef.current;
    if (!eng || !g) return;
    if (g.pinch) {
      if (pointersRef.current.size === 0) gestureRef.current = null;
      return;
    }
    gestureRef.current = null;
    if (g.kind === 'stroke') {
      if (e.type === 'pointercancel') eng.cancelStroke(); else eng.endStroke();
    } else if (g.kind === 'cut') {
      eng.endCut();
    } else if (g.kind === 'lasso') {
      const box = g.pts.length >= 3 ? eng.polyBox(g.pts) : null;
      const ok = box && box.w * box.h > 16;
      selectionRef.current = ok ? g.pts : null;
      setSelection(!!ok);
    } else if (g.kind === 'mesh') {
      g.layer.warpDraft = false;
      if (!hasMesh(g.layer)) g.layer.mesh = g.meshBefore.mesh;
      eng.recordLayer(g.layer, g.meshBefore);
      eng.changed(false);
    } else if (g.kind === 'move-paint') {
      const { dx, dy } = eng.preview || { dx: 0, dy: 0 };
      eng.commitMove(g.layer, dx, dy);
    } else if (g.layer && g.before) {
      eng.recordLayer(g.layer, g.before);
    }
    requestRender();
  };

  const onWheel = useCallback((e) => {
    e.preventDefault();
    const r = canvasRef.current.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaX) < 1) {
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
    } else {
      const v = viewRef.current;
      viewRef.current = { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY };
      requestRender();
    }
  }, [zoomAt, requestRender]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return undefined;
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, [onWheel, meta]);

  // ---------------- keyboard ----------------

  useEffect(() => {
    const onKey = (e) => {
      const eng = engRef.current;
      if (!eng || isTyping(e.target) || picking) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) eng.redo(); else eng.undo(); return; }
      if (mod && k === 'y') { e.preventDefault(); eng.redo(); return; }
      if (mod && k === 's') { e.preventDefault(); save(); return; }
      if (mod) return;
      if (e.key === 'Escape' && previewRef.current) { setPreview(false); return; }
      if (previewRef.current) return;
      if (e.key === 'Escape' && selectionRef.current) { selectionRef.current = null; setSelection(false); requestRender(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectionRef.current && prefsRef.current.tool === 'lasso') { e.preventDefault(); lassoAction('delete'); return; }
      if (e.key === ' ') { spaceRef.current = true; e.preventDefault(); return; }
      const tool = TOOLS.find((t) => t[3].toLowerCase() === k);
      if (tool) { setPrefs({ tool: tool[0] }); requestRender(); return; }
      const sizeKey = prefsRef.current.tool === 'eraser' ? 'eraserSize' : 'size';
      if (e.key === '[') setPrefs({ [sizeKey]: Math.max(1, Math.round(prefsRef.current[sizeKey] / 1.2)) });
      if (e.key === ']') setPrefs({ [sizeKey]: Math.min(500, Math.round(prefsRef.current[sizeKey] * 1.2) + 1) });
      if (e.key === '0') fitView();
      if (e.key === '+') { const { w, h } = sizeRef.current; zoomAt(1.25, w / 2, h / 2); }
      if (e.key === '-') { const { w, h } = sizeRef.current; zoomAt(0.8, w / 2, h / 2); }
    };
    const onUp = (e) => { if (e.key === ' ') spaceRef.current = false; };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onUp);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onUp); };
  }, [save, setPrefs, fitView, zoomAt, requestRender, picking]);

  useEffect(() => { requestRender(); }, [prefs.tool, requestRender]);

  // ---------------- preview (full screen, before/after) ----------------

  function setPreview(on) {
    const eng = engRef.current;
    previewRef.current = on;
    setPreviewState(on);
    if (eng) eng.compare = false;
    setCompare(false);
    const root = rootRef.current;
    if (on && root?.requestFullscreen && !document.fullscreenElement) root.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    // the stage changes size: fit once it has
    setTimeout(fitView, 120);
  }
  useEffect(() => {
    const onFs = () => { if (!document.fullscreenElement && previewRef.current) setPreview(false); };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  });

  // ---------------- lasso actions ----------------

  // cut: the pixels inside become their own picture (to move, stretch, wrap); copy keeps them in place too;
  // delete only removes them. Pictures turn into pixels first, as only paint layers can lose pixels.
  async function lassoAction(mode) {
    const eng = engRef.current;
    const pts = selectionRef.current;
    const l = eng?.active;
    if (!pts || !l || cutting) return;
    if (!l.visible) { toast('Diese Ebene ist ausgeblendet.', true); return; }
    if (mode !== 'copy' && l.locked) { toast('Diese Ebene ist gesperrt.', true); return; }
    setCutting(true);
    try {
      let img = null;
      let url = null;
      let piece = null;
      if (mode !== 'delete') {
        piece = eng.extractPiece(l, pts);
        if (!piece) { toast('In der Auswahl ist auf dieser Ebene nichts.', true); return; }
        const blob = await new Promise((resolve) => piece.canvas.toBlob(resolve, 'image/png'));
        const fd = new FormData();
        fd.append('file', blob, 'ausschnitt.png');
        ({ url } = await api.post('/api/images', fd));
        img = await loadImage(url);
      }
      let steps = 0;
      if (mode !== 'copy') {
        let target = l;
        if (l.type === 'image') { eng.rasterize(l.id); steps++; target = eng.active; }
        eng.eraseSelection(target, pts);
        steps++;
      }
      if (img) {
        eng.addImageLayer(img, url, `${l.name} Ausschnitt`.slice(0, 60), { place: { x: piece.x + piece.w / 2, y: piece.y + piece.h / 2, scale: 1 } });
        steps++;
      }
      eng.combineSteps(steps);
      selectionRef.current = null;
      setSelection(false);
      if (img) setPrefs({ tool: 'move' });
      requestRender();
    } catch (e) {
      toast(e.message, true);
    } finally {
      setCutting(false);
    }
  }

  // ---------------- export ----------------

  const exportPng = async (background) => {
    const eng = engRef.current;
    const blob = await eng.renderTo(Math.max(eng.width, eng.height), { background });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(titleRef.current || 'Zeichnung').replace(/[\\/:*?"<>|]+/g, '_')}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  };

  // ---------------- UI ----------------

  if (!meta) return <PageSkeleton />;
  if (meta.error) {
    return (
      <div className="card empty" style={{ margin: 24 }}>
        <div>{meta.error}</div>
        <Link className="btn" style={{ marginTop: 12 }} to="/draw"><ArrowLeft size={15} /> Zurück</Link>
      </div>
    );
  }

  const eng = engRef.current;
  const active = eng.active;
  const tool = prefs.tool;
  const sizeKey = tool === 'eraser' ? 'eraserSize' : 'size';
  const act = (fn) => () => { fn(); requestRender(); };

  return (
    <div className={`dr-editor ${preview ? 'preview' : ''}`} ref={rootRef}
      onDragOver={(e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); }}
      onDrop={(e) => {
        const file = [...(e.dataTransfer.files || [])].find((f) => f.type.startsWith('image/'));
        if (file) { e.preventDefault(); uploadPicture(file); }
      }}>
      <div className="dr-top">
        <Link to="/draw" className="btn icon ghost" title="Zur Übersicht" onClick={() => save()}><ArrowLeft size={18} /></Link>
        <input className="dr-title" value={title} aria-label="Titel"
          onChange={(e) => { setTitle(e.target.value); titleRef.current = e.target.value; }}
          onBlur={() => { if (titleRef.current.trim() && titleRef.current !== meta.title) { meta.title = titleRef.current; eng.changed(false); } }}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        <span className={`dr-save ${saveState}`}>
          {saveState === 'saving' ? <><Loader2 size={13} className="spin" /> Speichert</> : saveState === 'pending' ? 'Ungespeichert' : saveState === 'error' ? 'Nicht gespeichert' : <><Check size={13} /> Gespeichert</>}
        </span>
        <span className="spacer" />
        <button className="btn icon ghost" onClick={act(() => eng.undo())} disabled={!eng.undoStack.length} title="Rückgängig (Strg+Z)"><Undo2 size={18} /></button>
        <button className="btn icon ghost" onClick={act(() => eng.redo())} disabled={!eng.redoStack.length} title="Wiederholen (Strg+Y)"><Redo2 size={18} /></button>
        <div className="dr-zoom">
          <button className="btn sm icon ghost" onClick={() => { const { w, h } = sizeRef.current; zoomAt(0.8, w / 2, h / 2); }} title="Verkleinern (-)"><Minus size={15} /></button>
          <button className="dr-zoom-val" onClick={fitView} title="Einpassen (0)">{Math.round(zoom * 100)} %</button>
          <button className="btn sm icon ghost" onClick={() => { const { w, h } = sizeRef.current; zoomAt(1.25, w / 2, h / 2); }} title="Vergrößern (+)"><Plus size={15} /></button>
        </div>
        <button className="btn sm" onClick={() => setPicking(true)}><ImagePlus size={15} /> <span className="dr-hide-sm">Bild einfügen</span></button>
        <button className="btn sm" onClick={() => setPreview(true)} title="Vollbild ohne Werkzeuge, mit Vorher/Nachher"><Eye size={15} /> <span className="dr-hide-sm">Vorschau</span></button>
        <ExportButton onExport={exportPng} hasBackground={!!eng.background} />
        <button className={`btn icon ghost dr-panel-toggle ${panel ? 'on' : ''}`} onClick={() => setPanel((x) => !x)} title="Ebenen und Pinsel"><Layers size={18} /></button>
      </div>

      <div className="dr-body">
        <div className="dr-rail">
          {TOOLS.map(([k, label, Icon, key]) => (
            <button key={k} className={tool === k ? 'on' : ''} onClick={() => setPrefs({ tool: k })} title={`${label} (${key})`} aria-label={label}><Icon size={19} /></button>
          ))}
          <span className="dr-rail-gap" />
          <label className="dr-color" title="Farbe" style={{ background: prefs.color }}>
            <input type="color" value={prefs.color} onChange={(e) => setColor(e.target.value)} />
          </label>
        </div>

        <div className="dr-stage" ref={wrapRef}>
          <canvas ref={canvasRef}
            className={`dr-canvas tool-${tool}`}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
            onPointerLeave={() => { hoverRef.current = null; requestRender(); }}
            onContextMenu={(e) => e.preventDefault()} />
          {preview && (
            <div className="dr-preview-bar">
              {eng.layers.length > 1 && eng.layers[0].type === 'image' && (
                <button className="btn" onClick={() => { eng.compare = !compare; setCompare(!compare); requestRender(); }}>
                  {compare ? 'Vorher (ohne Tattoo)' : 'Nachher (mit Tattoo)'}
                </button>
              )}
              <button className="btn" onClick={() => setPreview(false)}><X size={15} /> Schließen</button>
            </div>
          )}
          {tool === 'lasso' && selection && (
            <div className="dr-float">
              <button className="btn sm ghost" onClick={() => lassoAction('cut')} disabled={cutting} title="Als eigenes Bild herauslösen"><Scissors size={15} /> Ausschneiden</button>
              <button className="btn sm ghost" onClick={() => lassoAction('copy')} disabled={cutting} title="Als eigenes Bild kopieren"><Copy size={15} /> Kopieren</button>
              <button className="btn sm ghost" onClick={() => lassoAction('delete')} disabled={cutting} title="Löschen (Entf)"><Trash2 size={15} /> Löschen</button>
              <button className="btn sm ghost" onClick={() => { selectionRef.current = null; setSelection(false); requestRender(); }} title="Auswahl aufheben (Esc)"><X size={15} /></button>
            </div>
          )}
          {tool === 'move' && active?.type === 'image' && !active.locked && (
            <div className="dr-float">
              <button className="btn sm ghost" onClick={act(() => eng.setLayer(active.id, { flipX: !active.flipX }))} title="Horizontal spiegeln"><FlipHorizontal2 size={15} /></button>
              <button className="btn sm ghost" onClick={act(() => eng.setLayer(active.id, { flipY: !active.flipY }))} title="Vertikal spiegeln"><FlipVertical2 size={15} /></button>
              <button className="btn sm ghost" onClick={act(() => eng.setLayer(active.id, { rot: 0 }))} title="Drehung zurücksetzen"><RotateCcw size={15} /></button>
              <button className="btn sm ghost" onClick={act(() => {
                const fit = Math.min((eng.width * 0.8) / active.w, (eng.height * 0.8) / active.h);
                eng.setLayer(active.id, { sx: fit, sy: fit, rot: 0, x: eng.width / 2, y: eng.height / 2 });
              })} title="Einpassen und zentrieren"><Maximize size={15} /></button>
              <label className="dr-check"><input type="checkbox" checked={lockRatio} onChange={(e) => setLockRatio(e.target.checked)} /> Seitenverhältnis</label>
              <button className="btn sm ghost" onClick={act(() => eng.rasterize(active.id))} title="In Pixel umwandeln, um darauf zu malen oder Teile wegzuradieren"><Wand2 size={15} /> In Pixel</button>
            </div>
          )}
        </div>

        {panel && (
          <aside className="dr-panel">
            <button className="btn sm icon ghost dr-panel-close" onClick={() => setPanel(false)} aria-label="Schließen"><X size={16} /></button>
            <ToolSettings tool={tool} prefs={prefs} setPrefs={setPrefs} setColor={setColor} sizeKey={sizeKey}
              allLayers={allLayers} setAllLayers={setAllLayers} lockRatio={lockRatio} setLockRatio={setLockRatio} />
            {active?.type === 'image' && <WrapPanel eng={eng} layer={active} act={act} prefs={prefs} setPrefs={setPrefs} />}
            {active?.type === 'paint' && <MotifPanel eng={eng} layer={active} onAdd={addPicture} />}
            <LayersPanel eng={eng} act={act} />
            <div className="dr-section">
              <div className="dr-section-head">Leinwand</div>
              <div className="dr-row">
                <span className="faint">{eng.width} × {eng.height} px</span>
                <span className="spacer" />
                <div className="seg dr-seg-sm">
                  <button className={eng.background ? 'on' : ''} onClick={act(() => { const b = eng.background; eng.background = '#ffffff'; eng.push({ undo: () => { eng.background = b; }, redo: () => { eng.background = '#ffffff'; } }); })}>Weiß</button>
                  <button className={!eng.background ? 'on' : ''} onClick={act(() => { const b = eng.background; eng.background = null; eng.push({ undo: () => { eng.background = b; }, redo: () => { eng.background = null; } }); })}>Transparent</button>
                </div>
              </div>
            </div>
          </aside>
        )}
      </div>

      {picking && (
        <Modal title="Bild einfügen" onClose={() => setPicking(false)}>
          <p className="hint" style={{ marginBottom: 10 }}>Hochladen, eine Bildadresse einfügen oder hierher ziehen. Strg+V und Ziehen auf die Leinwand gehen auch direkt.</p>
          <ImagePicker value={null} onChange={(url) => { if (url) { setPicking(false); addPicture(url, asBackground ? 'Foto' : undefined, { background: asBackground }); } }} />
          <label className="dr-check" style={{ marginTop: 12, padding: 0 }}>
            <input type="checkbox" checked={asBackground} onChange={(e) => setAsBackground(e.target.checked)} />
            Als Hintergrundfoto (z. B. dein Arm): unterste Ebene, füllt die Leinwand, gesperrt
          </label>
        </Modal>
      )}
    </div>
  );
}

const WRAP_KEYS_SET = (l) => ['wrap', 'tilt', 'taper', 'shade', 'ink'].some((k) => l[k]);
const WRAP_LOOK = { wrap: 0.75, tilt: 0.15, taper: 0, shade: 0.35, ink: 0.3 };

// "Um den Arm wickeln": cylinder warp of the selected picture, plus a tattoo look for it
function WrapPanel({ eng, layer, act, prefs, setPrefs }) {
  const start = useRef(null);
  const set = (k) => (v) => eng.setLayer(layer.id, { [k]: v }, { record: false });
  const onStart = () => { if (!start.current) start.current = { wrap: layer.wrap || 0, tilt: layer.tilt || 0, taper: layer.taper || 0, shade: layer.shade || 0, ink: layer.ink || 0 }; };
  const onEnd = () => { if (start.current) { eng.recordLayer(layer, start.current); start.current = null; } };
  const pct = (v) => `${Math.round(v * 100)} %`;
  const disabled = layer.locked;
  return (
    <div className="dr-section">
      <div className="dr-section-head">Um den Arm wickeln</div>
      {disabled ? <p className="hint">Diese Ebene ist gesperrt.</p> : (
        <>
          <Slider label="Wölbung" min={0} max={1} step={0.01} value={layer.wrap || 0} onChange={set('wrap')} onStart={onStart} onEnd={onEnd} format={pct} />
          <Slider label="Neigung" min={-1} max={1} step={0.01} value={layer.tilt || 0} onChange={set('tilt')} onStart={onStart} onEnd={onEnd} format={pct} />
          <Slider label="Verjüngung" min={-0.6} max={0.6} step={0.01} value={layer.taper || 0} onChange={set('taper')} onStart={onStart} onEnd={onEnd} format={pct} />
          <Slider label="Randschatten" min={0} max={1} step={0.01} value={layer.shade || 0} onChange={set('shade')} onStart={onStart} onEnd={onEnd} format={pct} />
          <Slider label="Verheilt" min={0} max={1} step={0.01} value={layer.ink || 0} onChange={set('ink')} onStart={onStart} onEnd={onEnd} format={pct} />
          <div className="dr-layer-actions">
            <button className="btn sm" onClick={act(() => eng.setLayer(layer.id, { ...WRAP_LOOK, blend: 'multiply', opacity: 0.9 }))} title="Wölbung, Randschatten, Multiplizieren und 90 % Deckkraft">
              <Shapes size={14} /> Tattoo-Look
            </button>
            <span className="spacer" />
            {WRAP_KEYS_SET(layer) && <button className="btn sm ghost" onClick={act(() => eng.setLayer(layer.id, { wrap: 0, tilt: 0, taper: 0, shade: 0, ink: 0 }))}>Zurücksetzen</button>}
          </div>
          <div className="dr-row">
            <span>Freies Gitter</span>
            <span className="spacer" />
            <div className="seg dr-seg-sm">
              {[3, 4, 6].map((n) => (
                <button key={n} className={(layer.mesh?.n || prefs.meshN) === n ? 'on' : ''} onClick={() => {
                  if ((layer.mesh?.n || prefs.meshN) === n) return;
                  if (hasMesh(layer) && !window.confirm('Die freie Verformung wird dabei zurückgesetzt. Weiter?')) return;
                  setPrefs({ meshN: n, tool: 'warp' });
                  if (layer.mesh) eng.setLayer(layer.id, { mesh: null });
                }}>{n}×{n}</button>
              ))}
            </div>
          </div>
          <div className="dr-layer-actions">
            <button className={`btn sm ${prefs.tool === 'warp' ? '' : 'ghost'}`} onClick={() => setPrefs({ tool: 'warp' })}><Grid3x3 size={14} /> Gitter bearbeiten</button>
            <span className="spacer" />
            {hasMesh(layer) && <button className="btn sm ghost" onClick={act(() => eng.setLayer(layer.id, { mesh: null }))}>Gitter zurücksetzen</button>}
          </div>
          <p className="hint">Dreh die Ebene so, dass ihre Höhe entlang des Arms läuft. Wölbung staucht das Motiv zu den Seiten hin, Neigung biegt es wie um einen Arm, den man leicht von oben oder unten sieht. Verjüngung macht ein Ende schmaler (Richtung Handgelenk). Verheilt zeigt, wie das Tattoo nach ein paar Wochen aussieht: etwas weicher, Schwarz leicht bläulich.</p>
        </>
      )}
    </div>
  );
}

// a drawing has to become a picture before it can be wrapped
function MotifPanel({ eng, layer, onAdd }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    const box = eng.contentBox(layer);
    if (!box) { toast('Auf dieser Ebene ist noch nichts gezeichnet.', true); return; }
    setBusy(true);
    try {
      const blob = await new Promise((resolve) => box.canvas.toBlob(resolve, 'image/png'));
      const fd = new FormData();
      fd.append('file', blob, 'motiv.png');
      const { url } = await api.post('/api/images', fd);
      await onAdd(url, `${layer.name} (Motiv)`.slice(0, 60), { place: { x: box.x + box.w / 2, y: box.y + box.h / 2, scale: 1 }, hide: layer });
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="dr-section">
      <div className="dr-section-head">Um den Arm wickeln</div>
      <p className="hint">Wickeln geht mit Bildern. Kopiere diese Ebene als Motiv: Das Bild liegt genau an derselben Stelle, das Original wird ausgeblendet und bleibt zum Weiterzeichnen.</p>
      <button className="btn sm" onClick={run} disabled={busy}>{busy ? <Loader2 size={14} className="spin" /> : <Shapes size={14} />} Als Motiv-Bild kopieren</button>
    </div>
  );
}

function ExportButton({ onExport, hasBackground }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [open]);
  return (
    <div className="dr-menu-wrap">
      <button className="btn sm" onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}><Download size={15} /> <span className="dr-hide-sm">Exportieren</span></button>
      {open && (
        <div className="dr-menu right">
          <button onClick={() => onExport(true)}>PNG{hasBackground ? ' mit Hintergrund' : ''}</button>
          {hasBackground && <button onClick={() => onExport(false)}>PNG ohne Hintergrund</button>}
        </div>
      )}
    </div>
  );
}

function Slider({ label, value, min, max, step = 1, onChange, onStart, onEnd, format = (v) => v }) {
  return (
    <label className="dr-slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))}
        onPointerDown={onStart} onKeyDown={onStart} onPointerUp={onEnd} onKeyUp={onEnd} onBlur={onEnd} />
      <b>{format(value)}</b>
    </label>
  );
}

function ToolSettings({ tool, prefs, setPrefs, setColor, sizeKey, allLayers, setAllLayers, lockRatio, setLockRatio }) {
  const colors = (
    <div className="dr-swatches">
      {[...new Set([...prefs.recent, ...SWATCHES])].slice(0, 16).map((c) => (
        <button key={c} className={c === prefs.color ? 'on' : ''} style={{ background: c }} onClick={() => setColor(c)} title={c} aria-label={c} />
      ))}
    </div>
  );
  if (tool === 'brush' || tool === 'eraser') {
    return (
      <div className="dr-section">
        <div className="dr-section-head">{tool === 'eraser' ? 'Radierer' : 'Pinsel'}</div>
        {tool === 'eraser' && (
          <div className="seg dr-seg-sm dr-full">
            <button className={prefs.eraserMode !== 'stroke' ? 'on' : ''} onClick={() => setPrefs({ eraserMode: 'pixel' })}>Pixel</button>
            <button className={prefs.eraserMode === 'stroke' ? 'on' : ''} onClick={() => setPrefs({ eraserMode: 'stroke' })}>Ganzer Strich</button>
          </div>
        )}
        {tool === 'brush' && (
          <div className="seg dr-seg-sm dr-full">
            {Object.entries(BRUSHES).map(([k, b]) => <button key={k} className={prefs.brush === k ? 'on' : ''} onClick={() => setPrefs({ brush: k })}>{b.label}</button>)}
          </div>
        )}
        <Slider label="Größe" min={1} max={500} value={prefs[sizeKey]} onChange={(v) => setPrefs({ [sizeKey]: v })} format={(v) => `${v} px`} />
        {tool === 'brush' && <Slider label="Deckkraft" min={0.05} max={1} step={0.05} value={prefs.opacity} onChange={(v) => setPrefs({ opacity: v })} format={(v) => `${Math.round(v * 100)} %`} />}
        {!(tool === 'eraser' && prefs.eraserMode === 'stroke') && <Slider label="Glättung" min={0} max={0.9} step={0.05} value={prefs.smoothing} onChange={(v) => setPrefs({ smoothing: v })} format={(v) => `${Math.round(v * 100)} %`} />}
        {tool === 'brush' && colors}
        <p className="hint">{tool === 'eraser' && prefs.eraserMode === 'stroke'
          ? 'Jeder Strich und jede Füllung, die du berührst, verschwindet komplett. Das geht nur auf Malebenen und nicht bei Pixeln aus Bildern oder zusammengefügten Ebenen.'
          : 'Stiftdruck wird beim Zeichnen mit Stift (Tablet, S-Pen, Apple Pencil) genutzt. [ und ] ändern die Größe.'}</p>
      </div>
    );
  }
  if (tool === 'fill') {
    return (
      <div className="dr-section">
        <div className="dr-section-head">Füllen</div>
        <Slider label="Toleranz" min={0} max={128} value={prefs.tolerance} onChange={(v) => setPrefs({ tolerance: v })} />
        <label className="dr-check"><input type="checkbox" checked={allLayers} onChange={(e) => setAllLayers(e.target.checked)} /> Umrisse aller Ebenen beachten</label>
        {colors}
        <p className="hint">Gefüllt wird immer auf der ausgewählten Ebene. So kann die Farbe unter den Linien auf einer eigenen Ebene liegen.</p>
      </div>
    );
  }
  if (tool === 'move') {
    return (
      <div className="dr-section">
        <div className="dr-section-head">Verschieben & Transformieren</div>
        <label className="dr-check"><input type="checkbox" checked={lockRatio} onChange={(e) => setLockRatio(e.target.checked)} /> Seitenverhältnis an Ecken halten</label>
        <p className="hint">Bilder: Ecken skalieren, Seitenpunkte dehnen nur in eine Richtung, der runde Punkt dreht (Umschalt rastet auf 15° ein). Malebenen werden als Ganzes verschoben.</p>
      </div>
    );
  }
  if (tool === 'warp') {
    return (
      <div className="dr-section">
        <div className="dr-section-head">Verformen</div>
        <p className="hint">Zieh die Punkte des Gitters, um ein Bild frei zu verformen, z. B. über einen Muskel oder um den Ellbogen. Das wirkt zusätzlich zur Wölbung. Gittergröße und Zurücksetzen findest du unter „Um den Arm wickeln“.</p>
      </div>
    );
  }
  if (tool === 'lasso') {
    return (
      <div className="dr-section">
        <div className="dr-section-head">Lasso</div>
        <p className="hint">Umfahre einen Bereich der ausgewählten Ebene. Danach: Ausschneiden (wird ein eigenes Bild, das du verschieben, dehnen und wickeln kannst), Kopieren oder Löschen. Esc hebt die Auswahl auf.</p>
      </div>
    );
  }
  if (tool === 'pick') {
    return (
      <div className="dr-section">
        <div className="dr-section-head">Farbe aufnehmen</div>
        <p className="hint">Tippe auf die Leinwand. Danach geht es mit dem Pinsel weiter.</p>
        {colors}
      </div>
    );
  }
  return (
    <div className="dr-section">
      <div className="dr-section-head">Ansicht</div>
      <p className="hint">Ziehen verschiebt die Ansicht. Mausrad oder zwei Finger zoomen, Leertaste hält die Hand bei jedem Werkzeug.</p>
    </div>
  );
}

function LayersPanel({ eng, act }) {
  const [renaming, setRenaming] = useState(null);
  const active = eng.active;
  const top = [...eng.layers].reverse();
  const idx = eng.layers.indexOf(active);
  return (
    <div className="dr-section dr-layers">
      <div className="dr-section-head">
        Ebenen
        <span className="spacer" />
        <button className="btn sm icon ghost" onClick={act(() => eng.addPaintLayer())} title="Neue Ebene"><Plus size={15} /></button>
      </div>
      <div className="dr-layer-list">
        {top.map((l) => (
          <div key={l.id} className={`dr-layer ${l.id === eng.activeId ? 'on' : ''} ${l.visible ? '' : 'hidden'}`}
            onClick={act(() => { eng.activeId = l.id; eng.changed(true); })}>
            <button className="dr-ico" onClick={(e) => { e.stopPropagation(); eng.setLayer(l.id, { visible: !l.visible }); }} title={l.visible ? 'Ausblenden' : 'Einblenden'}>
              {l.visible ? <Eye size={15} /> : <EyeOff size={15} />}
            </button>
            <LayerThumb layer={l} eng={eng} />
            {renaming === l.id ? (
              <input autoFocus defaultValue={l.name} className="dr-layer-name-input" onClick={(e) => e.stopPropagation()}
                onBlur={(e) => { const n = e.target.value.trim(); if (n && n !== l.name) eng.setLayer(l.id, { name: n.slice(0, 60) }); setRenaming(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setRenaming(null); }} />
            ) : (
              <span className="dr-layer-name" onDoubleClick={(e) => { e.stopPropagation(); setRenaming(l.id); }} title="Doppelklick zum Umbenennen">
                {l.name}
                <small>{l.type === 'image' ? 'Bild' : 'Malebene'}{l.blend !== 'normal' ? ` · ${BLENDS.find((b) => b[0] === l.blend)?.[1]}` : ''}{l.opacity < 1 ? ` · ${Math.round(l.opacity * 100)} %` : ''}</small>
              </span>
            )}
            <button className="dr-ico" onClick={(e) => { e.stopPropagation(); eng.setLayer(l.id, { locked: !l.locked }); }} title={l.locked ? 'Entsperren' : 'Sperren'}>
              {l.locked ? <Lock size={14} /> : <Unlock size={14} className="dr-faint" />}
            </button>
          </div>
        ))}
      </div>
      {active && (
        <div className="dr-layer-props">
          <Slider label="Deckkraft" min={0} max={1} step={0.01} value={active.opacity}
            onChange={(v) => eng.setLayer(active.id, { opacity: v }, { record: false })} format={(v) => `${Math.round(v * 100)} %`} />
          <label className="dr-slider">
            <span>Modus</span>
            <select value={active.blend} onChange={(e) => eng.setLayer(active.id, { blend: e.target.value })}>
              {BLENDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <div className="dr-layer-actions">
            <button className="btn sm icon ghost" onClick={act(() => eng.moveLayer(active.id, 1))} disabled={idx >= eng.layers.length - 1} title="Nach oben"><ArrowUp size={15} /></button>
            <button className="btn sm icon ghost" onClick={act(() => eng.moveLayer(active.id, -1))} disabled={idx <= 0} title="Nach unten"><ArrowDown size={15} /></button>
            <button className="btn sm icon ghost" onClick={act(() => eng.duplicateLayer(active.id))} title="Duplizieren"><Copy size={15} /></button>
            <button className="btn sm icon ghost" onClick={act(() => eng.mergeDown(active.id))} disabled={idx <= 0} title="Mit der Ebene darunter zusammenfügen"><Merge size={15} /></button>
            {active.type === 'image' && <button className="btn sm icon ghost" onClick={act(() => eng.rasterize(active.id))} title="In Pixel umwandeln"><Wand2 size={15} /></button>}
            {active.type === 'paint' && <button className="btn sm ghost" onClick={act(() => eng.clearLayer(active.id))} disabled={active.locked} title="Ebene leeren">Leeren</button>}
            <span className="spacer" />
            <button className="btn sm icon ghost danger" onClick={act(() => { if (!eng.removeLayer(active.id)) toast('Die letzte Ebene bleibt.', true); })} title="Ebene löschen"><Trash2 size={15} /></button>
          </div>
        </div>
      )}
    </div>
  );
}

// small preview of a layer, redrawn when the layer changes
function LayerThumb({ layer, eng }) {
  const ref = useRef();
  const stamp = `${layer.rev}-${layer.x}-${layer.y}-${layer.sx}-${layer.sy}-${layer.rot}-${layer.flipX}-${layer.flipY}-${eng.version}`;
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const k = Math.min(c.width / eng.width, c.height / eng.height);
    const ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.translate((c.width - eng.width * k) / 2, (c.height - eng.height * k) / 2);
    ctx.scale(k, k);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, eng.width, eng.height);
    ctx.clip();
    if (layer.type === 'paint') ctx.drawImage(layer.canvas, 0, 0);
    else eng.drawLayer(ctx, layer);
    ctx.restore();
  }, [stamp, layer, eng]);
  return <canvas ref={ref} width={64} height={48} className="dr-layer-thumb" />;
}
