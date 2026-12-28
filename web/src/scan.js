const MAX_SOURCE = 2600; // long edge kept from the camera photo
const MAX_OUT = 2000; // long edge of a finished page (≈ 240 dpi on A4, plenty for reading and OCR)

const canvasOf = (w, h) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
};

// <img> applies the EXIF orientation of camera photos, createImageBitmap does not everywhere
function decode(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Das Bild lässt sich nicht öffnen (Format nicht unterstützt?)')); };
    img.src = url;
  });
}

export async function loadSource(blob, max = MAX_SOURCE, enlarge = false) {
  const img = await decode(blob);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const s = Math.min(enlarge ? Infinity : 1, max / Math.max(w, h));
  const c = canvasOf(w * s, h * s);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

export function rotateCanvas(src, dir) {
  const c = canvasOf(src.height, src.width);
  const ctx = c.getContext('2d');
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((dir > 0 ? 90 : -90) * Math.PI / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

// corners are fractions of the image (tl, tr, br, bl)
export function rotateCorners(corners, dir) {
  const turned = corners.map(([x, y]) => (dir > 0 ? [1 - y, x] : [y, 1 - x]));
  return dir > 0 ? [turned[3], turned[0], turned[1], turned[2]] : [turned[1], turned[2], turned[3], turned[0]];
}

export const FULL = [[0, 0], [1, 0], [1, 1], [0, 1]];

// The paper is usually the largest bright area: its extreme points are the corners. Falls back to the whole picture.
export function detectCorners(src) {
  const s = Math.min(1, 320 / Math.max(src.width, src.height));
  const w = Math.max(8, Math.round(src.width * s));
  const h = Math.max(8, Math.round(src.height * s));
  const c = canvasOf(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const n = w * h;
  const g = new Uint8Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const r = px[i * 4], gr = px[i * 4 + 1], b = px[i * 4 + 2];
    const lum = 0.299 * r + 0.587 * gr + 0.114 * b;
    const sat = Math.max(r, gr, b) - Math.min(r, gr, b);
    const v = Math.max(0, Math.min(255, Math.round(lum - sat * 0.6)));
    g[i] = v;
    hist[v]++;
  }
  // Otsu threshold
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; thr = t; }
  }
  // largest bright component (4-neighbour flood fill)
  const label = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  let bestSize = 0, bestLabel = -1, next = 0;
  for (let i = 0; i < n; i++) {
    if (label[i] !== -1 || g[i] <= thr) continue;
    let top = 0, size = 0;
    stack[top++] = i;
    label[i] = next;
    while (top) {
      const p = stack[--top];
      size++;
      const x = p % w, y = (p - x) / w;
      if (x > 0 && label[p - 1] === -1 && g[p - 1] > thr) { label[p - 1] = next; stack[top++] = p - 1; }
      if (x < w - 1 && label[p + 1] === -1 && g[p + 1] > thr) { label[p + 1] = next; stack[top++] = p + 1; }
      if (y > 0 && label[p - w] === -1 && g[p - w] > thr) { label[p - w] = next; stack[top++] = p - w; }
      if (y < h - 1 && label[p + w] === -1 && g[p + w] > thr) { label[p + w] = next; stack[top++] = p + w; }
    }
    if (size > bestSize) { bestSize = size; bestLabel = next; }
    next++;
  }
  if (bestLabel < 0 || bestSize < n * 0.15 || bestSize > n * 0.97) return FULL;
  // extreme points: top-left has the smallest x+y, bottom-right the largest, and so on
  let tl = [0, 0, Infinity], br = [0, 0, -Infinity], tr = [0, 0, -Infinity], bl = [0, 0, Infinity];
  for (let i = 0; i < n; i++) {
    if (label[i] !== bestLabel) continue;
    const x = i % w, y = (i - x) / w;
    if (x + y < tl[2]) tl = [x, y, x + y];
    if (x + y > br[2]) br = [x, y, x + y];
    if (x - y > tr[2]) tr = [x, y, x - y];
    if (x - y < bl[2]) bl = [x, y, x - y];
  }
  const pts = [tl, tr, br, bl].map(([x, y]) => [Math.min(1, Math.max(0, (x + 0.5) / w)), Math.min(1, Math.max(0, (y + 0.5) / h))]);
  const area = Math.abs(pts.reduce((a, p, i) => { const q = pts[(i + 1) % 4]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
  if (area < 0.12) return FULL;
  return pts;
}

// maps the unit square onto the quad p0..p3 (tl, tr, br, bl)
function squareToQuad([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  let g = 0, h = 0;
  const den = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(den) > 1e-9 && (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9)) {
    g = (dx3 * dy2 - dx2 * dy3) / den;
    h = (dx1 * dy3 - dx3 * dy1) / den;
  }
  return { a: x1 - x0 + g * x1, b: x3 - x0 + h * x3, c: x0, d: y1 - y0 + g * y1, e: y3 - y0 + h * y3, f: y0, g, h };
}

const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

export function warp(src, corners, maxOut = MAX_OUT) {
  const quad = corners.map(([x, y]) => [x * src.width, y * src.height]);
  let W = Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]));
  let H = Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]));
  const s = Math.min(1, maxOut / Math.max(W, H));
  W = Math.max(8, Math.round(W * s));
  H = Math.max(8, Math.round(H * s));
  const sw = src.width, sh = src.height;
  const sp = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
  const out = canvasOf(W, H);
  const octx = out.getContext('2d');
  const img = octx.createImageData(W, H);
  const op = img.data;
  const { a, b, c, d, e, f, g, h } = squareToQuad(quad);
  for (let j = 0; j < H; j++) {
    const v = (j + 0.5) / H;
    for (let i = 0; i < W; i++) {
      const u = (i + 0.5) / W;
      const z = g * u + h * v + 1;
      let x = (a * u + b * v + c) / z - 0.5;
      let y = (d * u + e * v + f) / z - 0.5;
      if (x < 0) x = 0; else if (x > sw - 1.001) x = sw - 1.001;
      if (y < 0) y = 0; else if (y > sh - 1.001) y = sh - 1.001;
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
      const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
      const o = (j * W + i) * 4;
      for (let k = 0; k < 3; k++) {
        const top = sp[i00 + k] + (sp[i10 + k] - sp[i00 + k]) * fx;
        const bot = sp[i01 + k] + (sp[i11 + k] - sp[i01 + k]) * fx;
        op[o + k] = top + (bot - top) * fy;
      }
      op[o + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

// shrink, keep the brightest neighbour (removes the text), blur
function backgroundOf(lum, W, H) {
  const step = Math.max(4, Math.round(Math.max(W, H) / 120));
  const w = Math.ceil(W / step), h = Math.ceil(H / step);
  let small = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let yy = y * step; yy < Math.min(H, (y + 1) * step); yy += 2) {
        for (let xx = x * step; xx < Math.min(W, (x + 1) * step); xx += 2) if (lum[yy * W + xx] > m) m = lum[yy * W + xx];
      }
      small[y * w + x] = m;
    }
  }
  const pass = (srcArr, fn, r) => {
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0, cnt = 0;
        for (let dy = -r; dy <= r; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -r; dx <= r; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const val = srcArr[yy * w + xx];
            if (fn === 'max') { if (val > acc) acc = val; } else { acc += val; cnt++; }
          }
        }
        out[y * w + x] = fn === 'max' ? acc : acc / cnt;
      }
    }
    return out;
  };
  small = pass(small, 'max', 2);
  small = pass(small, 'avg', 3);
  small = pass(small, 'avg', 3);
  return { small, w, h, step };
}

function sampleBg({ small, w, h, step }, x, y) {
  const fx = Math.min(w - 1, Math.max(0, x / step - 0.5));
  const fy = Math.min(h - 1, Math.max(0, y / step - 0.5));
  const x0 = fx | 0, y0 = fy | 0;
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const ax = fx - x0, ay = fy - y0;
  const top = small[y0 * w + x0] + (small[y0 * w + x1] - small[y0 * w + x0]) * ax;
  const bot = small[y1 * w + x0] + (small[y1 * w + x1] - small[y1 * w + x0]) * ax;
  return top + (bot - top) * ay;
}

export const FILTERS = [
  ['scan', 'Scan'],
  ['color', 'Farbe'],
  ['original', 'Original'],
];

export function applyFilter(canvas, filter) {
  if (filter === 'original') return canvas;
  const W = canvas.width, H = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, W, H);
  const p = img.data;
  const lum = new Float32Array(W * H);
  for (let i = 0, n = W * H; i < n; i++) lum[i] = 0.299 * p[i * 4] + 0.587 * p[i * 4 + 1] + 0.114 * p[i * 4 + 2];
  const bg = backgroundOf(lum, W, H);
  const lo = filter === 'scan' ? 0.3 : 0.12;
  const hi = filter === 'scan' ? 0.86 : 0.93;
  const curve = (r) => {
    let t = (r - lo) / (hi - lo);
    if (t <= 0) return 0;
    if (t >= 1) return 255;
    if (filter === 'scan') t = t ** 1.6;
    return t * 255;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const b = Math.max(24, sampleBg(bg, x, y));
      if (filter === 'scan') {
        const v = curve(lum[i] / b);
        p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = v;
      } else {
        for (let k = 0; k < 3; k++) p[i * 4 + k] = curve(p[i * 4 + k] / b);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export const toJpeg = (canvas, quality = 0.82) => new Promise((resolve, reject) => {
  canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Bild konnte nicht erzeugt werden'))), 'image/jpeg', quality);
});

export async function renderPage(src, corners, filter) {
  const flat = warp(src, corners);
  applyFilter(flat, filter);
  const blob = await toJpeg(flat, filter === 'scan' ? 0.78 : 0.82);
  const thumb = canvasOf(flat.width * (360 / Math.max(flat.width, flat.height)), flat.height * (360 / Math.max(flat.width, flat.height)));
  thumb.getContext('2d').drawImage(flat, 0, 0, thumb.width, thumb.height);
  return { blob, thumb: thumb.toDataURL('image/jpeg', 0.7), width: flat.width, height: flat.height };
}
