import { downloadBlob } from './api.js';
import { todayIso } from './planner.js';

// The network plan as a picture for the documentation: the SVG on screen with its colours written into every
// element (the page's CSS variables mean nothing outside of it), the font built in, and as PNG drawn from that.

const PROPS = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing'];

function firstFamily(stack) {
  return String(stack || '').split(',')[0].replace(/["']/g, '').trim();
}

const asDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(blob);
});

// @font-face rules of the families in use, Latin only, with the files inlined
async function fontCss(families) {
  const rules = [];
  for (const sheet of document.styleSheets) {
    let list;
    try { list = sheet.cssRules; } catch { continue; }
    for (const r of list) if (r instanceof CSSFontFaceRule) rules.push(r);
  }
  const wanted = rules.filter((r) => {
    const fam = firstFamily(r.style.getPropertyValue('font-family'));
    const range = r.style.getPropertyValue('unicode-range') || 'U+0000-00FF';
    return families.has(fam) && (r.style.getPropertyValue('font-style') || 'normal') === 'normal' && /U\+0+-0*FF\b/i.test(range);
  });
  const out = [];
  for (const r of wanted.slice(0, 8)) {
    const url = /url\(["']?([^"')]+)["']?\)/.exec(r.style.getPropertyValue('src'))?.[1];
    if (!url) continue;
    try {
      const data = await asDataUrl(await (await fetch(url)).blob());
      out.push(`@font-face{font-family:'${firstFamily(r.style.getPropertyValue('font-family'))}';font-weight:${r.style.getPropertyValue('font-weight') || 400};font-style:normal;src:url(${data})}`);
    } catch { /* without the font the viewer uses its own */ }
  }
  return out.join('');
}

// SVG text of the plan within `box` ({ x, y, w, h } in plan units)
export async function planSvg(svg, box, background) {
  const clone = svg.cloneNode(true);
  const src = [svg, ...svg.querySelectorAll('*')];
  const dst = [clone, ...clone.querySelectorAll('*')];
  const families = new Set();
  src.forEach((el, i) => {
    const t = dst[i];
    if (el.closest?.('[data-export="skip"]')) return;
    const cs = getComputedStyle(el);
    const style = PROPS.map((p) => [p, cs.getPropertyValue(p)]).filter(([, v]) => v && v !== 'normal' && v !== 'none')
      .map(([p, v]) => `${p}:${v}`).join(';');
    // fill and stroke "none" matter: without them a line would be filled black
    const none = ['fill', 'stroke'].filter((p) => cs.getPropertyValue(p) === 'none').map((p) => `${p}:none`).join(';');
    t.setAttribute('style', [style, none].filter(Boolean).join(';'));
    if (el.tagName === 'rect') {
      const rx = parseFloat(cs.getPropertyValue('rx'));
      if (rx) t.setAttribute('rx', rx);
    }
    if (el.tagName === 'text' || el.tagName === 'tspan') families.add(firstFamily(cs.getPropertyValue('font-family')));
    t.removeAttribute('class');
  });
  clone.querySelectorAll('[data-export="skip"]').forEach((el) => el.remove());
  const view = clone.querySelector('[data-view]');
  view?.setAttribute('transform', `translate(${-box.x} ${-box.y})`);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', Math.ceil(box.w));
  clone.setAttribute('height', Math.ceil(box.h));
  clone.setAttribute('viewBox', `0 0 ${Math.ceil(box.w)} ${Math.ceil(box.h)}`);
  clone.removeAttribute('style');
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', background);
  clone.insertBefore(bg, clone.firstChild);
  const css = await fontCss(families);
  if (css) {
    const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = css;
    clone.insertBefore(style, clone.firstChild);
  }
  return new XMLSerializer().serializeToString(clone);
}

export async function downloadPlan(svg, box, format, background) {
  const text = await planSvg(svg, box, background);
  const name = `netzplan-${todayIso()}`;
  if (format === 'svg') {
    downloadBlob(new Blob([text], { type: 'image/svg+xml' }), `${name}.svg`);
    return;
  }
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
  await img.decode();
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(box.w * scale);
  canvas.height = Math.ceil(box.h * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, box.w, box.h);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Das Bild konnte nicht erstellt werden');
  downloadBlob(blob, `${name}.png`);
}
