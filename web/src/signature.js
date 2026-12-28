import { api } from './api.js';
import { loadSource } from './scan.js';

export const MAX_WIDTH = 600;
const MAX_BYTES = 200 * 1024; // as in server/src/brand.js

const toBlob = (canvas, type) => new Promise((resolve) => { canvas.toBlob(resolve, type, 0.92); });

// Firefox draws nothing without a size of its own, and many logos only have a viewBox
async function withSize(file) {
  const doc = new DOMParser().parseFromString(await file.text(), 'image/svg+xml');
  const svg = doc.documentElement;
  const [, , w, h] = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/);
  if (!(w > 0 && h > 0)) return file;
  svg.setAttribute('width', w);
  svg.setAttribute('height', h);
  return new Blob([new XMLSerializer().serializeToString(doc)], { type: file.type });
}

// what was made for e-mails keeps its size, a big logo or photo becomes a small one
const widthFor = ({ width: w, height: h }) => (w <= MAX_WIDTH && h <= 200 ? w : Math.max(1, Math.round(Math.min(300, (150 * w) / h))));

/**
 * Drawn anew and on white: Outlook shows neither SVG nor WebP, dark type without a ground vanishes in dark mail programs,
 * and where a photo was taken must not go out with every e-mail.
 */
async function drawn(file) {
  const svg = file.type === 'image/svg+xml';
  const source = svg ? await withSize(file) : file;
  let width;
  for (const side of [2 * MAX_WIDTH, 900, MAX_WIDTH, 400]) {
    const canvas = await loadSource(source, side, svg);
    const ctx = canvas.getContext('2d');
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    width ??= widthFor(canvas);
    // JPG blurs small type, so it is only for photos and what is too big as PNG
    for (const type of file.type === 'image/jpeg' ? ['image/jpeg'] : ['image/png', 'image/jpeg']) {
      const blob = await toBlob(canvas, type);
      if (blob?.size <= MAX_BYTES) return { blob, width };
    }
  }
  throw new Error('leer oder zu groß');
}

export async function uploadSignature(file) {
  const { blob, width } = await drawn(file).catch(() => { throw new Error('Das Bild lässt sich nicht umwandeln. Versuch es mit einer PNG- oder JPG-Datei.'); });
  const fd = new FormData();
  fd.append('file', blob, 'signatur');
  const { url } = await api.post('/api/images', fd);
  return { signature: url, signatureWidth: width };
}
