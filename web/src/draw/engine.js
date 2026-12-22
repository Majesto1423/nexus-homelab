// Zeichen-Engine: a document of layers drawn onto one view canvas.
//  - image layers hold a picture plus a transform (centre x/y, scale sx/sy, rotation, flips)
//  - paint layers are a base bitmap plus a list of operations on top: every brush or eraser stroke (kept as
//    points, so it can be redrawn after a reload) and every fill (kept as a small bitmap). `canvas` is the
//    rendered result. Keeping the strokes apart is what lets the stroke eraser remove one whole stroke.
// Base bitmaps and operations are never changed in place, a change swaps in a new one, so undo/redo only has
// to swap {base, ops} and redraw. Strokes go into a stroke buffer first and are committed on pointer-up, so
// a stroke with 50 % opacity does not get darker where it overlaps itself.

export const BLENDS = [
  ['normal', 'Normal'], ['multiply', 'Multiplizieren'], ['screen', 'Negativ multiplizieren'],
  ['overlay', 'Ineinanderkopieren'], ['darken', 'Abdunkeln'], ['lighten', 'Aufhellen'],
];
const COMPOSITE = { normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten' };
const HISTORY_MAX = 50;

export const uid = () => Math.random().toString(36).slice(2, 10);
const canvasOf = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r1 = (v) => Math.round(v * 10) / 10;

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Bild konnte nicht geladen werden'));
    img.src = src;
  });
}

// A file of a layer, null when there is none. Only a 404 means that: a file that did not arrive must not pass for an
// empty layer, because the next save would then write the empty layer over it.
async function layerFile(url, read) {
  let r;
  try {
    r = await fetch(url, { credentials: 'same-origin' });
    if (r.ok) return await read(r);
  } catch { /* no connection, or broken off */ }
  if (r?.status === 404) return null;
  throw new Error('Eine Ebene ist nicht angekommen');
}
const readJson = (r) => r.json();
async function readImage(r) {
  const src = URL.createObjectURL(await r.blob());
  try { return await loadImage(src); } finally { URL.revokeObjectURL(src); }
}

function hexToRgb(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const rgbToHex = (r, g, b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

// ---------------- image layer geometry ----------------

export function imageCorners(l) {
  const hw = (l.w * l.sx) / 2;
  const hh = (l.h * l.sy) / 2;
  const c = Math.cos(l.rot);
  const s = Math.sin(l.rot);
  const pt = (lx, ly) => ({ x: l.x + lx * c - ly * s, y: l.y + lx * s + ly * c });
  return { pt, hw, hh, c, s };
}

function drawImageLayer(ctx, l) {
  ctx.save();
  ctx.translate(l.x, l.y);
  ctx.rotate(l.rot);
  ctx.scale(l.sx * (l.flipX ? -1 : 1), l.sy * (l.flipY ? -1 : 1));
  const warped = warpedImage(l);
  if (warped) ctx.drawImage(warped.canvas, -l.w / 2 - warped.padX, -l.h / 2 - warped.pad, l.w + 2 * warped.padX, l.h + 2 * warped.pad);
  else ctx.drawImage(l.img, -l.w / 2, -l.h / 2, l.w, l.h);
  ctx.restore();
}

// ---------------- wrapping a picture around an arm ----------------
// The picture is laid onto a cylinder whose axis runs along the picture's height (turn the layer to follow
// the arm). In the layer's own pixels, before scale and rotation:
//   wrap   0…1   how far around the cylinder it reaches (1 = up to the visible edge of the arm)
//   tilt  -1…1   looking at the arm a bit from above/below: horizontal lines become arcs
//   taper -0.6…0.6 one end narrower than the other (forearm towards the wrist)
//   shade  0…1   fades towards the sides, where the skin turns away
// Drawn as a grid of triangles, each mapped with its own affine transform, into a cached bitmap.

export const WARP_KEYS = ['wrap', 'tilt', 'taper', 'shade', 'ink'];
export const hasMesh = (l) => !!l.mesh && l.mesh.d.some((v) => v);
export const hasWarp = (l) => WARP_KEYS.some((k) => l[k]) || hasMesh(l);

// free mesh: (n+1)² control points over the picture, each with an offset in the picture's pixels;
// between them the offset follows a smooth Catmull-Rom surface that passes through every point
export const emptyMesh = (n) => ({ n, d: new Array((n + 1) * (n + 1) * 2).fill(0) });
const cr = (p0, p1, p2, p3, t) => 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
function meshOffset(mesh, u, v) {
  const { n, d } = mesh;
  const gx = clamp(((u + 1) / 2) * n, 0, n);
  const gy = clamp(((v + 1) / 2) * n, 0, n);
  const i = Math.min(n - 1, Math.floor(gx));
  const j = Math.min(n - 1, Math.floor(gy));
  const tx = gx - i;
  const ty = gy - j;
  const at = (ii, jj, k) => d[(clamp(jj, 0, n) * (n + 1) + clamp(ii, 0, n)) * 2 + k];
  const out = [0, 0];
  for (let k = 0; k < 2; k++) {
    const row = (jj) => cr(at(i - 1, jj, k), at(i, jj, k), at(i + 1, jj, k), at(i + 2, jj, k), tx);
    out[k] = cr(row(j - 1), row(j), row(j + 1), row(j + 2), ty);
  }
  return { x: out[0], y: out[1] };
}

export function warpPoint(l, u, v) {
  // u, v in -1…1 across / along the picture; returns local pixels relative to the picture's top-left
  const th = (l.wrap || 0) * Math.PI * 0.49;
  const x = th > 1e-3 ? Math.sin(u * th) / Math.sin(th) : u;
  const thc = Math.max(th, 0.35);
  const curve = (1 - Math.cos(u * thc)) / (1 - Math.cos(thc));
  const k = 1 + (l.taper || 0) * v;
  const p = { x: (x * k + 1) * (l.w / 2), y: (v + 1) * (l.h / 2) + (l.tilt || 0) * l.h * 0.25 * curve };
  if (l.mesh) {
    const o = meshOffset(l.mesh, u, v);
    p.x += o.x;
    p.y += o.y;
  }
  return p;
}

function growTriangle(p0, p1, p2, dist) {
  const pts = [p0, p1, p2];
  // counter-clockwise or clockwise decides which side is outside
  const area = (p1.x - p0.x) * (p2.y - p0.y) - (p2.x - p0.x) * (p1.y - p0.y);
  const sgn = area > 0 ? 1 : -1;
  const lines = pts.map((a, i) => {
    const b = pts[(i + 1) % 3];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = (sgn * (b.y - a.y)) / len;
    const ny = (-sgn * (b.x - a.x)) / len;
    return { x: a.x + nx * dist, y: a.y + ny * dist, dx: b.x - a.x, dy: b.y - a.y };
  });
  // vertex i lies on edge i-1 and edge i
  return pts.map((p, i) => {
    const l1 = lines[(i + 2) % 3];
    const l2 = lines[i];
    const den = l1.dx * l2.dy - l1.dy * l2.dx;
    if (Math.abs(den) < 1e-9) return p;
    const t = ((l2.x - l1.x) * l2.dy - (l2.y - l1.y) * l2.dx) / den;
    const q = { x: l1.x + l1.dx * t, y: l1.y + l1.dy * t };
    // very sharp corners: keep the spike short
    const m = Math.hypot(q.x - p.x, q.y - p.y);
    if (m > dist * 4) { const f = (dist * 4) / m; return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f }; }
    return q;
  });
}

function triangle(ctx, img, s0, s1, s2, d0, d1, d2) {
  // affine map from source triangle to destination triangle
  const den = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y);
  if (!den) return;
  const a = ((d1.x - d0.x) * (s2.y - s0.y) - (d2.x - d0.x) * (s1.y - s0.y)) / den;
  const b = ((d1.y - d0.y) * (s2.y - s0.y) - (d2.y - d0.y) * (s1.y - s0.y)) / den;
  const c = ((d2.x - d0.x) * (s1.x - s0.x) - (d1.x - d0.x) * (s2.x - s0.x)) / den;
  const d = ((d2.y - d0.y) * (s1.x - s0.x) - (d1.y - d0.y) * (s2.x - s0.x)) / den;
  const e = d0.x - a * s0.x - c * s0.y;
  const f = d0.y - b * s0.x - d * s0.y;
  // push every edge of the clip triangle 0.75 px outwards, so neighbouring triangles overlap instead of
  // leaving half-covered (lighter) pixels along their shared edge. Along each edge's own normal: the grid
  // triangles are long and thin, growing them from their centre would hardly widen them.
  const [g0, g1, g2] = growTriangle(d0, d1, d2, 0.75);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(g0.x, g0.y); ctx.lineTo(g1.x, g1.y); ctx.lineTo(g2.x, g2.y);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  const x0 = Math.max(0, Math.floor(Math.min(s0.x, s1.x, s2.x)) - 1);
  const y0 = Math.max(0, Math.floor(Math.min(s0.y, s1.y, s2.y)) - 1);
  const x1 = Math.min(img.width, Math.ceil(Math.max(s0.x, s1.x, s2.x)) + 1);
  const y1 = Math.min(img.height, Math.ceil(Math.max(s0.y, s1.y, s2.y)) + 1);
  if (x1 > x0 && y1 > y0) ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
  ctx.restore();
}

// healed tattoo: black ink drifts towards a dark blue-green, colours lose some saturation, all of it a
// little lighter (the skin on top of the ink)
function healedInk(ctx, W, H, amount) {
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const t = clamp(amount, 0, 1);
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    let r = d[i]; let g = d[i + 1]; let b = d[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const dark = 1 - lum / 255;
    // desaturate
    r += (lum - r) * 0.3 * t; g += (lum - g) * 0.3 * t; b += (lum - b) * 0.3 * t;
    // dark ink towards #2a3a40
    const k = dark * dark * 0.55 * t;
    r += (42 - r) * k; g += (58 - g) * k; b += (64 - b) * k;
    d[i] = r; d[i + 1] = g; d[i + 2] = b;
    d[i + 3] *= 1 - 0.18 * t;
  }
  ctx.putImageData(img, 0, 0);
}

function warpedImage(l) {
  if (!hasWarp(l)) return null;
  // while a mesh point is dragged: coarser grid and smaller bitmap, so it keeps up with the pointer
  const draft = !!l.warpDraft;
  // healed-ink blur is meant in document pixels, so it depends on the layer's scale
  // (rounded to half-octave steps, so scaling the layer does not redo the bitmap on every move)
  const rawBlur = l.ink ? (l.ink * 1.6) / Math.max(0.02, Math.min(l.sx, l.sy)) : 0;
  const blur = rawBlur > 0.2 ? Math.min(20, Math.round(2 ** (Math.round(Math.log2(rawBlur) * 2) / 2) * 10) / 10) : 0;
  const key = `${l.wrap}|${l.tilt}|${l.taper}|${l.shade}|${l.ink}|${blur}|${l.w}|${l.h}|${l.src}|${l.mesh ? `${l.mesh.n}:${l.mesh.d.join(',')}` : ''}|${draft}`;
  if (l.warpCache?.key === key) return l.warpCache;
  const W = Math.round(l.w);
  const H = Math.round(l.h);
  // the source at its own size (an SVG has no pixels of its own), with the side shading baked in
  const src = canvasOf(W, H);
  const sctx = src.getContext('2d');
  if (blur && !draft) sctx.filter = `blur(${blur}px)`;
  sctx.drawImage(l.img, 0, 0, W, H);
  sctx.filter = 'none';
  if (l.ink && !draft) healedInk(sctx, W, H, l.ink);
  if (l.shade) {
    const th = Math.max((l.wrap || 0) * Math.PI * 0.49, 0.6);
    const g = sctx.createLinearGradient(0, 0, W, 0);
    for (let i = 0; i <= 20; i++) {
      const u = i / 10 - 1;
      g.addColorStop(i / 20, `rgba(0,0,0,${1 - l.shade * (1 - Math.cos(u * th)) / (1 - Math.cos(th))})`);
    }
    sctx.globalCompositeOperation = 'destination-in';
    sctx.fillStyle = g;
    sctx.fillRect(0, 0, W, H);
  }
  const mesh = hasMesh(l);
  const cols = mesh ? (draft ? 20 : 40) : l.wrap || l.tilt || l.shade ? 48 : 1;
  const rows = mesh ? (draft ? 20 : 40) : l.taper ? 12 : 1;
  const pts = [];
  let minX = 0; let minY = 0; let maxX = W; let maxY = H;
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const u = (i / cols) * 2 - 1;
      const v = (j / rows) * 2 - 1;
      const d = warpPoint(l, u, v);
      minX = Math.min(minX, d.x); maxX = Math.max(maxX, d.x); minY = Math.min(minY, d.y); maxY = Math.max(maxY, d.y);
      pts.push({ s: { x: (i / cols) * W, y: (j / rows) * H }, d });
    }
  }
  // room around the picture for whatever the warp pushes outside of it (kept symmetric, so the centre stays)
  const padX = Math.ceil(Math.max(-minX, maxX - W, 0)) + 1;
  const pad = Math.ceil(Math.max(-minY, maxY - H, 0)) + 1;
  const k = Math.min(1, Math.sqrt((draft ? 4e6 : 16e6) / ((W + 2 * padX) * (H + 2 * pad))));
  const out = canvasOf(Math.round((W + 2 * padX) * k), Math.round((H + 2 * pad) * k));
  const ctx = out.getContext('2d');
  ctx.scale(k, k);
  ctx.translate(padX, pad);
  const at = (i, j) => pts[j * (cols + 1) + i];
  const drawGrid = (target, image) => {
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const p00 = at(i, j); const p10 = at(i + 1, j); const p01 = at(i, j + 1); const p11 = at(i + 1, j + 1);
        triangle(target, image, p00.s, p10.s, p11.s, p00.d, p10.d, p11.d);
        triangle(target, image, p00.s, p11.s, p01.s, p00.d, p11.d, p01.d);
      }
    }
  };
  if (draft || cols * rows <= 1) drawGrid(ctx, src);
  else {
    // Neighbouring triangles overlap by a fraction of a pixel (or there would be gaps). Where the picture is
    // semi-transparent that overlap gets painted twice and shows as hairlines. So colour and transparency
    // are warped separately as opaque pictures (where an overlap cannot be seen) and joined afterwards.
    const sd = sctx.getImageData(0, 0, W, H);
    const colour = new ImageData(W, H);
    const alpha = new ImageData(W, H);
    for (let i = 0; i < sd.data.length; i += 4) {
      const a = sd.data[i + 3];
      colour.data[i] = sd.data[i]; colour.data[i + 1] = sd.data[i + 1]; colour.data[i + 2] = sd.data[i + 2]; colour.data[i + 3] = 255;
      alpha.data[i] = a; alpha.data[i + 1] = a; alpha.data[i + 2] = a; alpha.data[i + 3] = 255;
    }
    const part = (data) => {
      const c = canvasOf(W, H);
      c.getContext('2d').putImageData(data, 0, 0);
      const o = canvasOf(out.width, out.height);
      const octx = o.getContext('2d', { willReadFrequently: true });
      octx.fillStyle = '#000000';
      octx.fillRect(0, 0, o.width, o.height);
      octx.scale(k, k);
      octx.translate(padX, pad);
      drawGrid(octx, c);
      return octx.getImageData(0, 0, o.width, o.height).data;
    };
    const cd = part(colour);
    const ad = part(alpha);
    const res = new ImageData(out.width, out.height);
    for (let i = 0; i < res.data.length; i += 4) {
      res.data[i] = cd[i]; res.data[i + 1] = cd[i + 1]; res.data[i + 2] = cd[i + 2]; res.data[i + 3] = ad[i];
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.putImageData(res, 0, 0);
  }
  l.warpCache = { key, canvas: out, pad, padX };
  return l.warpCache;
}

// ---------------- strokes ----------------

// one piece of a stroke, from point `from` to `to` (both {x, y, w}); `first` draws the starting dot
function drawSeg(ctx, from, to, brush, first) {
  const color = brush.erase ? '#000000' : brush.color;
  if (brush.kind === 'soft') {
    const [r, g, b] = hexToRgb(color);
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const spacing = Math.max(1, Math.min(from.w, to.w) * 0.12);
    const n = first ? 0 : Math.max(1, Math.floor(dist / spacing));
    const hard = clamp(brush.hardness ?? 0.2, 0, 0.95);
    for (let i = first ? 0 : 1; i <= n; i++) {
      const t = n ? i / n : 1;
      const x = from.x + (to.x - from.x) * t;
      const y = from.y + (to.y - from.y) * t;
      const rad = Math.max(0.5, (from.w + (to.w - from.w) * t) / 2);
      const grad = ctx.createRadialGradient(x, y, 0, x, y, rad);
      grad.addColorStop(0, `rgba(${r},${g},${b},0.18)`);
      grad.addColorStop(hard, `rgba(${r},${g},${b},0.18)`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (first) {
    ctx.beginPath();
    ctx.arc(to.x, to.y, to.w / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  // split into steps so the width follows the pressure smoothly
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(1, Math.ceil(dist / Math.max(1, Math.min(from.w, to.w) / 2)));
  let px = from.x; let py = from.y;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = from.x + (to.x - from.x) * t;
    const y = from.y + (to.y - from.y) * t;
    ctx.lineWidth = from.w + (to.w - from.w) * t;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(x, y);
    ctx.stroke();
    px = x; py = y;
  }
}

// bitmap of a stroke operation, redrawn from its points (after loading)
function renderStroke(op) {
  const p = op.pts;
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const r = p[i + 2] / 2 + 2;
    x0 = Math.min(x0, p[i] - r); y0 = Math.min(y0, p[i + 1] - r);
    x1 = Math.max(x1, p[i] + r); y1 = Math.max(y1, p[i + 1] + r);
  }
  x0 = Math.floor(x0); y0 = Math.floor(y0);
  const c = canvasOf(Math.ceil(x1 - x0), Math.ceil(y1 - y0));
  const ctx = c.getContext('2d');
  ctx.translate(-x0, -y0);
  let prev = null;
  for (let i = 0; i < p.length; i += 3) {
    const pt = { x: p[i], y: p[i + 1], w: p[i + 2] };
    drawSeg(ctx, prev || pt, pt, op, !prev);
    prev = pt;
  }
  op.cache = c;
  op.x = x0;
  op.y = y0;
}

function drawOp(ctx, op) {
  if (!op.cache) renderStroke(op);
  ctx.save();
  ctx.globalAlpha = op.opacity ?? 1;
  ctx.globalCompositeOperation = op.erase ? 'destination-out' : 'source-over';
  ctx.drawImage(op.cache, op.x + op.ox, op.y + op.oy);
  ctx.restore();
}

const distToSeg = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? clamp(((px - ax) * dx + (py - ay) * dy) / len, 0, 1) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};

// does the circle (x, y, r) touch what this operation painted?
function hitOp(op, x, y, r) {
  if (op.erase || !op.cache) return false;
  const lx = x - op.ox;
  const ly = y - op.oy;
  if (lx < op.x - r || ly < op.y - r || lx > op.x + op.cache.width + r || ly > op.y + op.cache.height + r) return false;
  if (op.t === 's') {
    const p = op.pts;
    if (p.length === 3) return Math.hypot(lx - p[0], ly - p[1]) <= p[2] / 2 + r;
    for (let i = 3; i < p.length; i += 3) {
      const w = Math.max(p[i - 1], p[i + 2]) / 2;
      if (distToSeg(lx, ly, p[i - 3], p[i - 2], p[i], p[i + 1]) <= w + r) return true;
    }
    return false;
  }
  // fill: look at its pixels around the point
  if (!op.alpha) {
    const c = canvasOf(op.cache.width, op.cache.height);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(op.cache, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    op.alpha = new Uint8Array(c.width * c.height);
    for (let i = 0; i < op.alpha.length; i++) op.alpha[i] = d[i * 4 + 3];
  }
  const W = op.cache.width;
  const H = op.cache.height;
  const cx = Math.round(lx - op.x);
  const cy = Math.round(ly - op.y);
  const rr = Math.max(0, Math.round(r));
  const step = Math.max(1, Math.round(rr / 3));
  for (let dy = -rr; dy <= rr; dy += step) {
    for (let dx = -rr; dx <= rr; dx += step) {
      if (dx * dx + dy * dy > rr * rr) continue;
      const xx = cx + dx;
      const yy = cy + dy;
      if (xx >= 0 && yy >= 0 && xx < W && yy < H && op.alpha[yy * W + xx] > 20) return true;
    }
  }
  return false;
}

// ---------------- the document ----------------

export class DrawEngine {
  constructor({ width, height, background, onChange }) {
    this.width = width;
    this.height = height;
    this.background = background;
    this.layers = []; // bottom first
    this.activeId = null;
    this.onChange = onChange || (() => {});
    this.undoStack = [];
    this.redoStack = [];
    this.strokeCanvas = canvasOf(width, height);
    this.snapCanvas = canvasOf(width, height);
    this.scratch = canvasOf(width, height);
    this.stroke = null; // running brush / eraser stroke
    this.cut = null; // running stroke-eraser drag
    this.preview = null; // { layerId, dx, dy } while moving a paint layer
    this.savedIds = new Set();
  }

  get active() { return this.layers.find((l) => l.id === this.activeId) || null; }

  changed(structural = true) { this.onChange(structural); }

  // ---------- paint layer state ----------

  paintLayer(fields) {
    const l = {
      id: uid(), name: 'Ebene', type: 'paint', visible: true, locked: false, opacity: 1, blend: 'normal', rev: 1, baseRev: 1,
      base: canvasOf(this.width, this.height), ops: [], canvas: canvasOf(this.width, this.height), ...fields,
    };
    this.rebuild(l);
    return l;
  }

  rebuild(l) {
    const ctx = l.canvas.getContext('2d');
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.drawImage(l.base, 0, 0);
    for (const op of l.ops) drawOp(ctx, op);
  }

  // swap in a new {base, ops}; returns the old one
  applyPaint(l, { base, ops }) {
    const old = { base: l.base, ops: l.ops };
    if (base !== l.base) l.baseRev = (l.baseRev || 0) + 1;
    l.base = base;
    l.ops = ops;
    this.rebuild(l);
    this.touch(l);
    return old;
  }

  // a change of a paint layer as one undo step
  paintChange(l, next) {
    const before = this.applyPaint(l, next);
    this.push({ undo: () => this.applyPaint(l, before), redo: () => this.applyPaint(l, next) });
  }

  // ---------- loading / saving ----------

  async load(doc, fileUrl) {
    this.background = doc.background;
    const layers = await Promise.all(doc.layers.map(async (m) => {
      const l = { ...m, savedRev: m.rev };
      if (m.type === 'image') {
        l.img = await layerFile(m.src, readImage) || canvasOf(m.w, m.h); // deleted picture: keep the layer, draw nothing
        return l;
      }
      l.base = canvasOf(this.width, this.height);
      l.canvas = canvasOf(this.width, this.height);
      l.baseRev = 0;
      l.savedBaseRev = m.rev ? 0 : -1; // no file on the server yet: send the base with the first save
      // rev 0: never painted, so there is no file yet
      const [img, ops] = await Promise.all([
        m.rev ? layerFile(fileUrl(m, 'png'), readImage) : null,
        m.ops ? layerFile(fileUrl(m, 'json'), readJson) : [],
      ]);
      if (img) l.base.getContext('2d').drawImage(img, 0, 0);
      l.ops = await this.readOps(ops);
      this.rebuild(l);
      return l;
    }));
    this.layers = layers;
    this.savedIds = new Set(layers.filter((l) => l.type === 'paint').map((l) => l.id));
    this.activeId = doc.active && layers.some((l) => l.id === doc.active) ? doc.active : layers[layers.length - 1]?.id;
    if (!this.layers.length) this.addPaintLayer(false);
    this.onChange(true);
  }

  async readOps(list) {
    if (!Array.isArray(list)) return [];
    const ops = await Promise.all(list.map(async (o) => {
      const base = { id: uid(), opacity: clamp(Number(o.o) || 1, 0, 1), ox: Number(o.ox) || 0, oy: Number(o.oy) || 0 };
      if (o.t === 's' && Array.isArray(o.p) && o.p.length >= 3) {
        return { ...base, t: 's', pts: o.p.map(Number), color: /^#[0-9a-f]{6}$/i.test(o.c) ? o.c : '#000000', kind: o.k === 'soft' ? 'soft' : 'hard', hardness: Number(o.h) || 0.2, erase: !!o.e };
      }
      if (o.t === 'f' && typeof o.d === 'string' && o.d.startsWith('data:image/png;base64,')) {
        const img = await loadImage(o.d).catch(() => null);
        return img && { ...base, t: 'f', x: Number(o.x) || 0, y: Number(o.y) || 0, cache: img, data: o.d, erase: !!o.e };
      }
      return null;
    }));
    return ops.filter(Boolean);
  }

  static writeOps(ops) {
    return ops.map((op) => {
      const base = { t: op.t, o: op.opacity, ox: r1(op.ox), oy: r1(op.oy) };
      if (op.t === 's') return { ...base, p: op.pts, c: op.color, k: op.kind, h: op.hardness, e: op.erase ? 1 : 0 };
      if (!op.data) op.data = op.cache.toDataURL('image/png');
      return { ...base, x: op.x, y: op.y, d: op.data, e: op.erase ? 1 : 0 };
    });
  }

  toDoc() {
    return {
      version: 1,
      width: this.width,
      height: this.height,
      background: this.background,
      active: this.activeId,
      layers: this.layers.map((l) => {
        const base = { id: l.id, name: l.name, type: l.type, visible: l.visible, locked: l.locked, opacity: l.opacity, blend: l.blend, rev: l.rev || 0 };
        if (l.type !== 'image') return { ...base, ops: l.ops.length };
        return { ...base, src: l.src, w: l.w, h: l.h, x: l.x, y: l.y, sx: l.sx, sy: l.sy, rot: l.rot, flipX: l.flipX, flipY: l.flipY, wrap: l.wrap || 0, tilt: l.tilt || 0, taper: l.taper || 0, shade: l.shade || 0, ink: l.ink || 0, mesh: hasMesh(l) ? { n: l.mesh.n, d: l.mesh.d.map(r1) } : null };
      }),
    };
  }

  // what a save has to send: the layer list, and for every paint layer the server does not have in this
  // state (also ones brought back by undo after a save deleted their files) its operations and, when
  // that changed, its base bitmap
  async savePayload() {
    const doc = this.toDoc();
    const files = [];
    const sent = [];
    for (const l of this.layers) {
      if (l.type !== 'paint') continue;
      const known = this.savedIds.has(l.id);
      if (known && l.rev === l.savedRev) continue;
      const item = { layer: l, rev: l.rev, baseRev: l.baseRev };
      if (!known || l.baseRev !== l.savedBaseRev) {
        files.push([`layer_${l.id}`, await new Promise((resolve) => l.base.toBlob(resolve, 'image/png')), `${l.id}.png`]);
      }
      files.push([`ops_${l.id}`, new Blob([JSON.stringify(DrawEngine.writeOps(l.ops))], { type: 'application/json' }), `${l.id}.json`]);
      sent.push(item);
    }
    return { doc, files, sent };
  }

  markSaved(sent, doc) {
    for (const { layer, rev, baseRev } of sent) { layer.savedRev = rev; layer.savedBaseRev = baseRev; }
    this.savedIds = new Set(doc.layers.filter((l) => l.type === 'paint').map((l) => l.id));
  }

  touch(l) { l.rev = (l.rev || 0) + 1; }

  // ---------- history ----------

  push(entry) {
    this.undoStack.push(entry);
    if (this.undoStack.length > HISTORY_MAX) this.undoStack.shift();
    this.redoStack = [];
    this.changed();
  }

  undo() {
    const e = this.undoStack.pop();
    if (!e) return;
    e.undo();
    this.redoStack.push(e);
    this.changed();
  }

  redo() {
    const e = this.redoStack.pop();
    if (!e) return;
    e.redo();
    this.undoStack.push(e);
    this.changed();
  }

  // record a change of layer fields (opacity, name, transform …) as one step
  setLayer(id, patch, { record = true } = {}) {
    const l = this.layers.find((x) => x.id === id);
    if (!l) return;
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, l[k]]));
    Object.assign(l, patch);
    if (!record) { this.changed(); return; }
    this.push({ undo: () => Object.assign(l, before), redo: () => Object.assign(l, patch) });
  }

  // same, for a change that already happened (drag of a transform handle)
  recordLayer(l, before) {
    const after = Object.fromEntries(Object.keys(before).map((k) => [k, l[k]]));
    if (Object.keys(before).every((k) => before[k] === after[k])) return;
    this.push({ undo: () => Object.assign(l, before), redo: () => Object.assign(l, after) });
  }

  // a structural change: swap the whole layer list (and active layer) in and out
  structural(mutate) {
    const before = { layers: [...this.layers], active: this.activeId };
    mutate();
    const after = { layers: [...this.layers], active: this.activeId };
    this.push({
      undo: () => { this.layers = [...before.layers]; this.activeId = before.active; },
      redo: () => { this.layers = [...after.layers]; this.activeId = after.active; },
    });
  }

  // ---------- layers ----------

  nextName(prefix) {
    let n = this.layers.length + 1;
    while (this.layers.some((l) => l.name === `${prefix} ${n}`)) n++;
    return `${prefix} ${n}`;
  }

  addPaintLayer(record = true) {
    const l = this.paintLayer({ name: this.nextName('Ebene') });
    const add = () => {
      const i = this.layers.findIndex((x) => x.id === this.activeId);
      this.layers.splice(i < 0 ? this.layers.length : i + 1, 0, l);
      this.activeId = l.id;
    };
    if (record) this.structural(add); else add();
    return l;
  }

  // place: { x, y, scale } to put it somewhere exact; background: bottom layer, fills the canvas, locked
  addImageLayer(img, src, name, { place, background, hide } = {}) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    // fit into 80 % of the document, centred
    let scale = Math.min(1, (this.width * 0.8) / iw, (this.height * 0.8) / ih);
    if (background) scale = Math.max(this.width / iw, this.height / ih);
    if (place) scale = place.scale;
    const l = {
      id: uid(), name: name || this.nextName(background ? 'Foto' : 'Bild'), type: 'image', visible: true, locked: !!background, opacity: 1, blend: 'normal', rev: 1,
      img, src, w: iw, h: ih, x: place ? place.x : this.width / 2, y: place ? place.y : this.height / 2, sx: scale, sy: scale, rot: 0, flipX: false, flipY: false,
      wrap: 0, tilt: 0, taper: 0, shade: 0,
    };
    const before = { layers: [...this.layers], active: this.activeId };
    if (background) this.layers.unshift(l);
    else {
      const i = this.layers.findIndex((x) => x.id === this.activeId);
      this.layers.splice(i < 0 ? this.layers.length : i + 1, 0, l);
    }
    // a background photo leaves the layer you were working on selected
    if (!background) this.activeId = l.id;
    if (hide) hide.visible = false;
    const after = { layers: [...this.layers], active: this.activeId };
    this.push({
      undo: () => { this.layers = [...before.layers]; this.activeId = before.active; if (hide) hide.visible = true; },
      redo: () => { this.layers = [...after.layers]; this.activeId = after.active; if (hide) hide.visible = false; },
    });
    return l;
  }

  // box around the painted pixels of a paint layer, or null when it is empty
  contentBox(l) {
    const d = l.canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, this.width, this.height).data;
    let x0 = this.width; let y0 = this.height; let x1 = -1; let y1 = -1;
    for (let y = 0; y < this.height; y++) {
      const row = y * this.width * 4;
      for (let x = 0; x < this.width; x++) {
        if (d[row + x * 4 + 3] > 4) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; y1 = y;
        }
      }
    }
    if (x1 < 0) return null;
    const pad = 2;
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
    x1 = Math.min(this.width - 1, x1 + pad); y1 = Math.min(this.height - 1, y1 + pad);
    const c = canvasOf(x1 - x0 + 1, y1 - y0 + 1);
    c.getContext('2d').drawImage(l.canvas, -x0, -y0);
    return { canvas: c, x: x0, y: y0, w: c.width, h: c.height };
  }

  removeLayer(id) {
    if (this.layers.length <= 1) return false;
    this.structural(() => {
      const i = this.layers.findIndex((l) => l.id === id);
      this.layers.splice(i, 1);
      if (this.activeId === id) this.activeId = this.layers[Math.max(0, i - 1)].id;
    });
    return true;
  }

  moveLayer(id, dir) {
    const i = this.layers.findIndex((l) => l.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= this.layers.length) return;
    this.structural(() => {
      const [l] = this.layers.splice(i, 1);
      this.layers.splice(j, 0, l);
    });
  }

  duplicateLayer(id) {
    const src = this.layers.find((l) => l.id === id);
    if (!src) return;
    const fields = { name: `${src.name} Kopie`.slice(0, 60), visible: src.visible, locked: src.locked, opacity: src.opacity, blend: src.blend };
    // base bitmaps and operations are never changed in place, so the copy may share them
    const copy = src.type === 'paint'
      ? this.paintLayer({ ...fields, base: src.base, ops: src.ops })
      : { ...src, ...fields, id: uid(), rev: 1, savedRev: undefined };
    this.structural(() => {
      const i = this.layers.indexOf(src);
      this.layers.splice(i + 1, 0, copy);
      this.activeId = copy.id;
    });
  }

  // turn an image layer into pixels, so it can be erased, painted on and cut
  rasterize(id) {
    const l = this.layers.find((x) => x.id === id);
    if (!l || l.type !== 'image') return;
    const flat = this.flatCopy(l);
    this.structural(() => {
      this.layers[this.layers.indexOf(l)] = flat;
      this.activeId = flat.id;
    });
  }

  flatCopy(l) {
    const base = canvasOf(this.width, this.height);
    if (l.type === 'image') drawImageLayer(base.getContext('2d'), l);
    else base.getContext('2d').drawImage(l.canvas, 0, 0);
    return this.paintLayer({ name: l.name, visible: l.visible, locked: l.locked, opacity: l.opacity, blend: l.blend, base });
  }

  // merge a layer into the one below it; the result is a paint layer
  mergeDown(id) {
    const i = this.layers.findIndex((l) => l.id === id);
    if (i <= 0) return false;
    const upper = this.layers[i];
    const lower = this.layers[i - 1];
    const base = canvasOf(this.width, this.height);
    const ctx = base.getContext('2d');
    if (lower.type === 'image') drawImageLayer(ctx, lower); else ctx.drawImage(lower.canvas, 0, 0);
    // the lower layer's own opacity stays a layer setting; the upper one is baked in
    ctx.save();
    ctx.globalAlpha = upper.visible ? upper.opacity : 0;
    ctx.globalCompositeOperation = COMPOSITE[upper.blend] || 'source-over';
    if (upper.type === 'image') drawImageLayer(ctx, upper); else ctx.drawImage(upper.canvas, 0, 0);
    ctx.restore();
    const merged = this.paintLayer({ name: lower.name, visible: lower.visible, locked: lower.locked, opacity: lower.opacity, blend: lower.blend, base });
    this.structural(() => {
      this.layers.splice(i - 1, 2, merged);
      this.activeId = merged.id;
    });
    return true;
  }

  // ---------- rendering ----------

  drawLayer(ctx, l) {
    if (l.type === 'image') { drawImageLayer(ctx, l); return; }
    const st = this.stroke;
    if (st && st.layer === l) {
      if (st.erase) {
        // preview of the eraser: snapshot minus the stroke so far
        const s = this.scratch.getContext('2d');
        s.globalCompositeOperation = 'copy';
        s.drawImage(this.snapCanvas, 0, 0);
        s.globalCompositeOperation = 'destination-out';
        s.globalAlpha = st.opacity;
        s.drawImage(this.strokeCanvas, 0, 0);
        s.globalAlpha = 1;
        s.globalCompositeOperation = 'source-over';
        ctx.drawImage(this.scratch, 0, 0);
        return;
      }
      ctx.drawImage(l.canvas, 0, 0);
      const a = ctx.globalAlpha;
      ctx.globalAlpha = a * st.opacity;
      ctx.drawImage(this.strokeCanvas, 0, 0);
      ctx.globalAlpha = a;
      return;
    }
    if (this.preview && this.preview.layerId === l.id) {
      ctx.drawImage(l.canvas, this.preview.dx, this.preview.dy);
      return;
    }
    ctx.drawImage(l.canvas, 0, 0);
  }

  // all visible layers into ctx (already transformed to document space)
  composite(ctx, { background = true } = {}) {
    if (background && this.background) {
      ctx.fillStyle = this.background;
      ctx.fillRect(0, 0, this.width, this.height);
    }
    // before/after in the preview: only the bottom layer (the photo)
    const layers = this.compare ? this.layers.slice(0, 1) : this.layers;
    for (const l of layers) {
      if (!l.visible || l.opacity <= 0) continue;
      ctx.save();
      ctx.globalAlpha = l.opacity;
      ctx.globalCompositeOperation = COMPOSITE[l.blend] || 'source-over';
      this.drawLayer(ctx, l);
      ctx.restore();
    }
  }

  renderTo(maxSide, { background = true, type = 'image/png' } = {}) {
    const k = Math.min(1, maxSide / Math.max(this.width, this.height));
    const c = canvasOf(Math.round(this.width * k), Math.round(this.height * k));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(k, k);
    this.composite(ctx, { background });
    return new Promise((resolve) => c.toBlob(resolve, type));
  }

  // colour under a point, of everything that is visible
  pick(x, y) {
    const c = canvasOf(1, 1);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.translate(-Math.floor(x), -Math.floor(y));
    this.composite(ctx);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return a ? rgbToHex(r, g, b) : null;
  }

  // ---------- strokes ----------

  canPaint(l) {
    if (!l) return 'Keine Ebene ausgewählt.';
    if (l.locked) return 'Diese Ebene ist gesperrt.';
    if (!l.visible) return 'Diese Ebene ist ausgeblendet.';
    if (l.type !== 'paint') return 'Das ist eine Bildebene. Wähle eine Malebene, oder wandle das Bild im Ebenen-Menü in Pixel um.';
    return null;
  }

  beginStroke(p, brush, erase) {
    const l = this.active;
    const why = this.canPaint(l);
    if (why) return why;
    if (erase) {
      const snap = this.snapCanvas.getContext('2d');
      snap.globalCompositeOperation = 'copy';
      snap.drawImage(l.canvas, 0, 0);
      snap.globalCompositeOperation = 'source-over';
    }
    this.strokeCanvas.getContext('2d').clearRect(0, 0, this.width, this.height);
    this.stroke = {
      layer: l, erase, brush: { ...brush, erase }, opacity: brush.opacity, last: null, sm: null, pts: [],
      box: { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity },
    };
    this.strokeTo(p);
    return null;
  }

  strokeTo(p) {
    const st = this.stroke;
    if (!st) return;
    const { brush } = st;
    // stabiliser: follow the pointer with some lag
    const k = brush.smoothing ? 1 - clamp(brush.smoothing, 0, 0.95) : 1;
    const sm = st.sm ? { x: st.sm.x + (p.x - st.sm.x) * k, y: st.sm.y + (p.y - st.sm.y) * k } : { x: p.x, y: p.y };
    st.sm = sm;
    st.raw = p;
    const pressure = brush.pressure ? clamp(p.pressure, 0.05, 1) : 1;
    const w = r1(Math.max(0.5, brush.size * (brush.pressure ? 0.15 + 0.85 * pressure : 1)));
    const pt = { x: r1(sm.x), y: r1(sm.y), w };
    if (st.last && pt.x === st.last.x && pt.y === st.last.y) return;
    const from = st.last || pt;
    drawSeg(this.strokeCanvas.getContext('2d'), from, pt, brush, !st.last);
    st.pts.push(pt.x, pt.y, pt.w);
    const r = pt.w / 2 + 2;
    const b = st.box;
    b.x0 = Math.min(b.x0, pt.x - r); b.y0 = Math.min(b.y0, pt.y - r);
    b.x1 = Math.max(b.x1, pt.x + r); b.y1 = Math.max(b.y1, pt.y + r);
    st.last = pt;
  }

  endStroke() {
    const st = this.stroke;
    if (!st) return;
    // the stabiliser lags behind: finish the line where the pen was lifted
    if (st.raw && st.brush.smoothing && st.last && Math.hypot(st.raw.x - st.last.x, st.raw.y - st.last.y) > 0.5) {
      st.brush = { ...st.brush, smoothing: 0 };
      this.strokeTo(st.raw);
    }
    this.stroke = null;
    const l = st.layer;
    const x0 = clamp(Math.floor(st.box.x0), 0, this.width);
    const y0 = clamp(Math.floor(st.box.y0), 0, this.height);
    const x1 = clamp(Math.ceil(st.box.x1), 0, this.width);
    const y1 = clamp(Math.ceil(st.box.y1), 0, this.height);
    if (x1 <= x0 || y1 <= y0) { this.changed(false); return; }
    // the stroke's own bitmap, cut out of the stroke buffer
    const cache = canvasOf(x1 - x0, y1 - y0);
    cache.getContext('2d').drawImage(this.strokeCanvas, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
    const { brush } = st;
    const op = {
      id: uid(), t: 's', pts: st.pts, color: brush.color, kind: brush.kind, hardness: brush.hardness ?? 0.2,
      opacity: st.opacity, erase: st.erase, x: x0, y: y0, ox: 0, oy: 0, cache,
    };
    const before = { base: l.base, ops: l.ops };
    const next = { base: l.base, ops: [...l.ops, op] };
    // the new stroke goes on top: draw just that instead of redrawing the layer
    l.ops = next.ops;
    drawOp(l.canvas.getContext('2d'), op);
    this.touch(l);
    this.push({ undo: () => this.applyPaint(l, before), redo: () => this.applyPaint(l, next) });
  }

  cancelStroke() { this.stroke = null; this.onChange(false); }

  // ---------- stroke eraser: removes whole strokes and fills ----------

  beginCut(p, radius) {
    const l = this.active;
    const why = this.canPaint(l);
    if (why) return why;
    this.cut = { layer: l, before: l.ops, r: radius, last: p, removed: 0 };
    this.cutTo(p);
    if (!this.cut.removed && !l.ops.some((o) => !o.erase)) {
      this.cut = null;
      return 'Auf dieser Ebene gibt es keine einzelnen Striche (nur eingefügte oder zusammengefügte Pixel). Nimm dafür den normalen Radierer.';
    }
    return null;
  }

  cutTo(p) {
    const c = this.cut;
    if (!c) return;
    const l = c.layer;
    // check along the way from the last position, so fast moves do not skip thin strokes
    const dist = Math.hypot(p.x - c.last.x, p.y - c.last.y);
    const n = Math.max(1, Math.ceil(dist / Math.max(1, c.r / 2)));
    let ops = l.ops;
    for (let i = 1; i <= n; i++) {
      const x = c.last.x + ((p.x - c.last.x) * i) / n;
      const y = c.last.y + ((p.y - c.last.y) * i) / n;
      ops = ops.filter((op) => !hitOp(op, x, y, c.r));
    }
    if (n === 1 && dist === 0) ops = ops.filter((op) => !hitOp(op, p.x, p.y, c.r));
    c.last = p;
    if (ops.length === l.ops.length) return;
    c.removed += l.ops.length - ops.length;
    l.ops = ops;
    this.rebuild(l);
    this.onChange(false);
  }

  endCut() {
    const c = this.cut;
    if (!c) return;
    this.cut = null;
    if (!c.removed) return;
    const l = c.layer;
    const before = { base: l.base, ops: c.before };
    const after = { base: l.base, ops: l.ops };
    this.touch(l);
    this.push({ undo: () => this.applyPaint(l, before), redo: () => this.applyPaint(l, after) });
  }

  // ---------- fill ----------

  // flood fill on the active layer; the area is found on all visible layers (lineart above or below)
  fill(px, py, color, { tolerance = 32, allLayers = true } = {}) {
    const l = this.active;
    const why = this.canPaint(l);
    if (why) return why;
    const x = Math.floor(px);
    const y = Math.floor(py);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return null;
    const W = this.width;
    const H = this.height;
    const src = canvasOf(W, H);
    const sctx = src.getContext('2d', { willReadFrequently: true });
    if (allLayers) this.composite(sctx, { background: false }); else sctx.drawImage(l.canvas, 0, 0);
    const d = sctx.getImageData(0, 0, W, H).data;
    const i0 = (y * W + x) * 4;
    const t = [d[i0], d[i0 + 1], d[i0 + 2], d[i0 + 3]];
    const tol = tolerance * 4;
    const same = (i) => Math.abs(d[i] - t[0]) + Math.abs(d[i + 1] - t[1]) + Math.abs(d[i + 2] - t[2]) + Math.abs(d[i + 3] - t[3]) <= tol;
    const mask = new Uint8Array(W * H);
    const stack = [x, y];
    let bx0 = x; let bx1 = x; let by0 = y; let by1 = y;
    while (stack.length) {
      const sy = stack.pop();
      const sx = stack.pop();
      let lx = sx;
      while (lx >= 0 && !mask[sy * W + lx] && same((sy * W + lx) * 4)) lx--;
      lx++;
      let up = false; let down = false;
      for (let cx = lx; cx < W; cx++) {
        const k = sy * W + cx;
        if (mask[k] || !same(k * 4)) break;
        mask[k] = 1;
        if (cx < bx0) bx0 = cx; if (cx > bx1) bx1 = cx;
        if (sy > 0) {
          const u = k - W;
          if (!mask[u] && same(u * 4)) { if (!up) { stack.push(cx, sy - 1); up = true; } } else up = false;
        }
        if (sy < H - 1) {
          const dn = k + W;
          if (!mask[dn] && same(dn * 4)) { if (!down) { stack.push(cx, sy + 1); down = true; } } else down = false;
        }
      }
      if (sy < by0) by0 = sy; if (sy > by1) by1 = sy;
    }
    // grow by one pixel, so no light seam stays along anti-aliased lines
    bx0 = Math.max(0, bx0 - 1); by0 = Math.max(0, by0 - 1); bx1 = Math.min(W - 1, bx1 + 1); by1 = Math.min(H - 1, by1 + 1);
    const bw = bx1 - bx0 + 1;
    const bh = by1 - by0 + 1;
    const out = new ImageData(bw, bh);
    const [r, g, b] = hexToRgb(color);
    for (let yy = by0; yy <= by1; yy++) {
      for (let xx = bx0; xx <= bx1; xx++) {
        const k = yy * W + xx;
        const hit = mask[k] || (xx > 0 && mask[k - 1]) || (xx < W - 1 && mask[k + 1]) || (yy > 0 && mask[k - W]) || (yy < H - 1 && mask[k + W]);
        if (!hit) continue;
        const o = ((yy - by0) * bw + (xx - bx0)) * 4;
        out.data[o] = r; out.data[o + 1] = g; out.data[o + 2] = b; out.data[o + 3] = 255;
      }
    }
    const cache = canvasOf(bw, bh);
    cache.getContext('2d').putImageData(out, 0, 0);
    const op = { id: uid(), t: 'f', x: bx0, y: by0, ox: 0, oy: 0, opacity: 1, cache };
    this.paintChange(l, { base: l.base, ops: [...l.ops, op] });
    return null;
  }

  // ---------- moving a paint layer ----------

  commitMove(l, dx, dy) {
    this.preview = null;
    dx = Math.round(dx); dy = Math.round(dy);
    if (!dx && !dy) { this.changed(false); return; }
    const base = canvasOf(this.width, this.height);
    base.getContext('2d').drawImage(l.base, dx, dy);
    this.paintChange(l, { base, ops: l.ops.map((op) => ({ ...op, ox: op.ox + dx, oy: op.oy + dy })) });
  }

  // ---------- lasso selection ----------

  // bounding box of a polygon (document pixels), clipped to the canvas
  polyBox(pts) {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    x0 = clamp(Math.floor(x0) - 1, 0, this.width); y0 = clamp(Math.floor(y0) - 1, 0, this.height);
    x1 = clamp(Math.ceil(x1) + 1, 0, this.width); y1 = clamp(Math.ceil(y1) + 1, 0, this.height);
    return x1 > x0 && y1 > y0 ? { x0, y0, w: x1 - x0, h: y1 - y0 } : null;
  }

  // the pixels of a layer inside the polygon, cut to their box; null when nothing is there
  extractPiece(l, pts) {
    const b = this.polyBox(pts);
    if (!b) return null;
    const c = canvasOf(b.w, b.h);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.translate(-b.x0, -b.y0);
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.clip();
    if (l.type === 'image') drawImageLayer(ctx, l); else ctx.drawImage(l.canvas, 0, 0);
    const d = ctx.getImageData(0, 0, b.w, b.h).data;
    let any = false;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 4) { any = true; break; }
    return any ? { canvas: c, x: b.x0, y: b.y0, w: b.w, h: b.h } : null;
  }

  // erase the polygon from a paint layer (as an operation, so the strokes outside stay strokes)
  eraseSelection(l, pts) {
    const b = this.polyBox(pts);
    if (!b || l.type !== 'paint') return;
    const cache = canvasOf(b.w, b.h);
    const ctx = cache.getContext('2d');
    ctx.translate(-b.x0, -b.y0);
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fill();
    const op = { id: uid(), t: 'f', x: b.x0, y: b.y0, ox: 0, oy: 0, opacity: 1, erase: true, cache };
    this.paintChange(l, { base: l.base, ops: [...l.ops, op] });
  }

  // fold the last n history steps into one (cut = erase + new layer)
  combineSteps(n) {
    if (n < 2 || this.undoStack.length < n) return;
    const steps = this.undoStack.splice(this.undoStack.length - n, n);
    this.undoStack.push({
      undo: () => { for (let i = steps.length - 1; i >= 0; i--) steps[i].undo(); },
      redo: () => { for (const st of steps) st.redo(); },
    });
    this.changed();
  }

  clearLayer(id) {
    const l = this.layers.find((x) => x.id === id);
    if (this.canPaint(l)) return;
    this.paintChange(l, { base: canvasOf(this.width, this.height), ops: [] });
  }
}
