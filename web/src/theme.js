// Appearance: a design (colors + shape) and a light/dark mode, both stored per device.
// index.html applies them before the first paint; this module changes them at runtime.
import { api } from './api.js';

export const DESIGNS = [
  { id: 'standard', name: 'Typenschild', text: 'Lichtgrau wie der Serverschrank, Signal-Orange, DIN-Schrift',
    light: ['#e6e7e3', '#f8f8f6', '#f1f1ee', '#b8460a'], dark: ['#1a1b1c', '#222325', '#151617', '#f07a2a'], round: 0.35 },
  { id: 'blau', name: 'Nexus Blau', text: 'Das bisherige Aussehen: blau, abgerundet',
    light: ['#f4f6fa', '#ffffff', '#ffffff', '#2563eb'], dark: ['#0d1117', '#151b24', '#0a0e14', '#4f8bf9'], round: 1 },
  { id: 'graphit', name: 'Graphit', text: 'Neutrales Grau, kantig, Petrol-Akzent',
    light: ['#f4f4f5', '#ffffff', '#fafafa', '#0f766e'], dark: ['#0c0c0d', '#161618', '#111113', '#14b8a6'], round: 0.25 },
  { id: 'sand', name: 'Sand', text: 'Warme Papiertöne, Terrakotta',
    light: ['#f5f0e8', '#fffdf9', '#fbf7f1', '#c2410c'], dark: ['#16120f', '#1f1a16', '#110e0b', '#e8743f'], round: 0.5 },
  { id: 'wald', name: 'Wald', text: 'Ruhige Grüntöne, weich',
    light: ['#f1f4ef', '#ffffff', '#f8faf6', '#2f7d4f'], dark: ['#0d130f', '#141c17', '#09100c', '#4cae74'], round: 0.6 },
  { id: 'terminal', name: 'Terminal', text: 'Eckig, Monospace-Schrift, Bernstein',
    light: ['#f7f7f2', '#ffffff', '#f7f7f2', '#b45309'], dark: ['#0a0a0a', '#101010', '#0a0a0a', '#f59e0b'], round: 0, mono: true },
  { id: 'cockpit', name: 'Cockpit', text: 'Flugdeck-Blaugrau, Cyan für Aktionen, Airbus-Schrift B612',
    light: ['#d5dce0', '#f3f5f6', '#e4e9ec', '#00708a'], dark: ['#1a2328', '#222d33', '#141b1f', '#3fcfe6'], round: 0.2, wide: true },
];

const root = () => document.documentElement;
const store = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
const changed = () => window.dispatchEvent(new Event('hl:theme'));

export function getDesign() {
  return root().dataset.design || 'standard';
}

export function setDesign(id) {
  if (id === 'standard') delete root().dataset.design; else root().dataset.design = id;
  store('hl-design', id === 'standard' ? null : id);
  changed();
}

// 'light' | 'dark' | 'system'
export function getMode() {
  return root().dataset.theme || 'system';
}

export function setMode(mode) {
  if (mode === 'system') delete root().dataset.theme; else root().dataset.theme = mode;
  store('hl-theme', mode === 'system' ? null : mode);
  changed();
}

export function effectiveTheme() {
  const t = root().dataset.theme;
  if (t) return t;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/* ---------- Eigene Anpassungen (custom colors, shape, type, sidebar, motion) ----------
   Stored as JSON under `hl-custom`; the generated stylesheet is cached under `hl-custom-css`
   so index.html can put it in place before the first paint. The style uses !important on
   custom properties so it beats every design block, and a doubled :root for the few rules. */

export const CUSTOM_DEFAULTS = {
  primary: '', primaryDark: '', secondary: '', secondaryDark: '',
  tint: 'design', round: null, pill: 'design', cards: 'border',
  font: 'design', display: 'design', size: 'normal', density: 'normal',
  sidebar: 'design', motion: 'on',
};

export const SWATCHES = ['#b8460a', '#c2410c', '#b45309', '#a16207', '#2f7d4f', '#0f766e', '#0e7490', '#2563eb', '#4f46e5', '#7c3aed', '#be185d', '#b91c1c', '#3f3f46'];

// ----- colour helpers -----
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export function validHex(s) { return /^#[0-9a-f]{6}$/i.test(s || ''); }
function rgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function toHex([r, g, b]) { return '#' + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join(''); }
function toHsl(hex) {
  let [r, g, b] = rgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s * 100, l * 100];
}
export function hsl(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return toHex([f(0) * 255, f(8) * 255, f(4) * 255]);
}
function lum(hex) {
  const c = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
export function contrast(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
export function mix(a, b, t) { const x = rgb(a), y = rgb(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); }
// readable text on a coloured fill: whichever of near-black / white contrasts more
export function onColor(hex) { return contrast(hex, '#ffffff') >= contrast(hex, '#141414') ? '#ffffff' : '#141414'; }
// shift lightness (darker on light grounds, lighter on dark ones) until the colour reads as text on `ground`
export function fitContrast(hex, ground, target = 4.5) {
  const [h, s, l0] = toHsl(hex);
  const dark = lum(ground) < 0.2;
  let l = l0, out = hex;
  for (let i = 0; i < 100 && contrast(out, ground) < target; i++) {
    l = dark ? l + 1 : l - 1;
    if (l < 0 || l > 100) break;
    out = hsl(h, s, l);
  }
  return out;
}
// the dark-mode version of a light colour. More than 4.5 on a card, because it also has to read on the lighter bars and lists in it
export function autoDark(hex, surface) { return fitContrast(hex, surface, 5.1); }
// tint of a colour as the ground for text in that colour: weaker until the text reads, but always visible on the card
function softOf(hex, surface, share) {
  const soft = mix(surface, hex, share), fit = contrast(hex, surface) < 4.5 ? soft : fitContrast(soft, hex, 4.5);
  return contrast(fit, surface) >= 1.08 ? fit : mix(surface, hex, share / 2);
}

// ----- storage -----
export function getCustom() {
  try { return { ...CUSTOM_DEFAULTS, ...JSON.parse(localStorage.getItem('hl-custom') || '{}') }; } catch { return { ...CUSTOM_DEFAULTS }; }
}
export function isCustomized(c = getCustom()) {
  return Object.keys(CUSTOM_DEFAULTS).some((k) => c[k] !== CUSTOM_DEFAULTS[k] && c[k] !== '' && c[k] != null);
}
function cleanCustom(c) {
  const out = {};
  for (const k of Object.keys(CUSTOM_DEFAULTS)) if (c?.[k] !== undefined && c[k] !== CUSTOM_DEFAULTS[k]) out[k] = c[k];
  return out;
}

// ----- palette -----
const designOf = (id) => DESIGNS.find((d) => d.id === id) || DESIGNS[0];
const TINTS = { neutral: [0, 0], warm: [36, 20], cool: [214, 16] };
function tintHS(c, design) {
  if (c.tint === 'primary') { const [h, s] = toHsl(validHex(c.primary) ? c.primary : design.light[3]); return [h, Math.min(s, 22)]; }
  return TINTS[c.tint];
}
function grounds(h, s, dark) {
  return dark
    ? { bg: hsl(h, s * 0.6, 10.5), surface: hsl(h, s * 0.55, 13.5), 'surface-2': hsl(h, s * 0.55, 16.5), 'surface-3': hsl(h, s * 0.5, 21), border: hsl(h, s * 0.45, 24.5) }
    : { bg: hsl(h, s, 90.5), surface: hsl(h, s * 0.5, 97.6), 'surface-2': hsl(h, s * 0.8, 94), 'surface-3': hsl(h, s, 88), border: hsl(h, s * 0.7, 79) };
}
function sidebarVars(kind, h, s, v) {
  if (kind === 'light') return { sidebar: hsl(h, s, 95.5), 'sidebar-text': '#3d3f42', 'sidebar-active': hsl(h, s, 88.5), 'sidebar-strong': '#161616', 'sidebar-dim': '#6b6e72', 'sidebar-line': hsl(h, s * 0.8, 85), 'sidebar-field': hsl(h, s * 0.7, 79), 'sidebar-edge': 'inset -1px 0 0 var(--sidebar-line)' };
  if (kind === 'dark') return { sidebar: hsl(h, s * 0.5, 8), 'sidebar-text': '#c4c5c1', 'sidebar-active': hsl(h, s * 0.5, 15), 'sidebar-strong': '#ffffff', 'sidebar-dim': '#808280', 'sidebar-line': hsl(h, s * 0.5, 16.5), 'sidebar-field': hsl(h, s * 0.5, 21), 'sidebar-edge': 'none' };
  if (kind === 'primary') {
    const bg = v.accent, ink = onColor(bg);
    // headings stay fainter than the entries and the current entry stands out, both only as far as the text still reads
    let dim = 0.62, on = 0.16;
    while (dim < 1 && contrast(mix(bg, ink, dim), bg) < 4.5) dim += 0.02;
    while (on > 0.06 && contrast(ink, mix(bg, ink, on)) < 4.5) on -= 0.02;
    return { sidebar: bg, 'sidebar-text': mix(bg, ink, Math.max(0.86, dim)), 'sidebar-active': mix(bg, ink, on), 'sidebar-strong': ink, 'sidebar-dim': mix(bg, ink, Math.min(1, dim)), 'sidebar-line': mix(bg, ink, 0.2), 'sidebar-field': mix(bg, ink, 0.32), 'sidebar-edge': 'none' };
  }
  if (kind === 'bg') return { sidebar: 'var(--bg)', 'sidebar-active': 'var(--surface-3)', 'sidebar-line': 'var(--border)', 'sidebar-field': 'var(--border)', 'sidebar-edge': 'inset -1px 0 0 var(--border)' };
  return {};
}

// the variables one mode needs; `dark` picks the mode, `c` the custom settings
function modeVars(c, design, dark) {
  const v = {};
  const base = design[dark ? 'dark' : 'light'];
  let surface = base[1];
  let hs = [toHsl(base[0])[0], Math.min(toHsl(base[0])[1], 14)];
  if (TINTS[c.tint] || c.tint === 'primary') {
    hs = tintHS(c, design);
    Object.assign(v, grounds(hs[0], hs[1], dark));
    surface = v.surface;
  }
  if (validHex(c.primary)) {
    const p = dark ? (validHex(c.primaryDark) ? c.primaryDark : autoDark(c.primary, surface)) : c.primary;
    Object.assign(v, { accent: p, 'accent-text': onColor(p), 'accent-soft': softOf(p, surface, dark ? 0.2 : 0.14) });
  }
  if (validHex(c.secondary)) {
    const q = dark ? (validHex(c.secondaryDark) ? c.secondaryDark : autoDark(c.secondary, surface)) : c.secondary;
    const soft = mix(surface, q, dark ? 0.22 : 0.15);
    Object.assign(v, { 'accent-2': q, 'accent-2-text': onColor(q), 'accent-2-soft': soft, 'accent-2-ink': fitContrast(q, soft, 4.5) });
  }
  const sb = c.sidebar !== 'design' ? c.sidebar : c.tint !== 'design' ? (dark ? 'dark' : 'light') : null;
  if (sb) {
    if (sb === 'primary' && !v.accent) { const p = base[3]; v.accent = p; v['accent-text'] = onColor(p); }
    Object.assign(v, sidebarVars(sb, hs[0], hs[1], v));
    if (sb === 'primary' && !validHex(c.primary)) { delete v.accent; delete v['accent-text']; }
  }
  return v;
}

const FONTS = { barlow: "'Barlow', system-ui, sans-serif", system: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif", mono: 'var(--mono)' };
const SIZES = { small: 0.93, normal: 1, large: 1.1, xlarge: 1.2 };
const ROUND_PILL = { square: 'calc(4px * var(--round))', pill: '99px' };
const CARD_SEL = '.card, .dg .dash-item, .set-panel, .wl-card, .fd-tile, .fd-mday, .fd-items, .tl, .bp, .jr-paper, .tr-tile, .tr-cost-list, .tr-pack-sec, .tt';

function block(sel, vars) {
  const body = Object.entries(vars).map(([k, v]) => `--${k}:${v} !important;`).join('');
  return body ? `${sel}{${body}}` : '';
}

// stylesheet text for a design + custom settings ('' when nothing is customised)
export function buildCustomCss(c, designId = getDesign()) {
  if (!isCustomized(c)) return '';
  const design = designOf(designId);
  const L = modeVars(c, design, false), D = modeVars(c, design, true);
  for (const k of Object.keys(L)) if (!(k in D)) D[k] = L[k];
  const shared = {};
  if (c.round != null) { shared.round = c.round; shared.radius = 'calc(10px * var(--round))'; }
  if (ROUND_PILL[c.pill]) shared.pill = ROUND_PILL[c.pill];
  if (FONTS[c.font]) shared.font = FONTS[c.font];
  if (c.display === 'condensed') { shared['font-display'] = "'Barlow Semi Condensed', 'Barlow', system-ui, sans-serif"; shared['figure-fit'] = '20cqi'; }
  if (c.display === 'same') { shared['font-display'] = 'var(--font)'; shared['figure-fit'] = '15cqi'; }
  if (SIZES[c.size] && c.size !== 'normal') shared.fs = SIZES[c.size];
  const R = ':root:root';
  const css = [
    block(':root', { ...shared, ...L }),
    `@media (prefers-color-scheme: dark){${block(":root:not([data-theme='light'])", D)}}`,
    block(":root[data-theme='dark']", D),
  ];
  if (c.font === 'mono' || (c.font === 'design' && design.mono)) css.push(`${R} body{letter-spacing:0}`);
  if (c.font !== 'design' && c.font !== 'mono' && (design.mono || design.wide)) css.push(`${R} body{font-size:calc(14px * var(--fs, 1))}`);
  // secondary colour: selection, active navigation, tabs, chips, progress, "today"
  if (validHex(c.secondary)) {
    css.push(
      `${R} .nav a.active{box-shadow:inset 3px 0 0 var(--accent-2)}`,
      `${R} .seg button.on, ${R} .tr-tabs button[role='tab'].on{background:var(--accent-2-soft);color:var(--accent-2-ink)}`,
      `${R} .seg button.on :is(.seg-count, .faint), ${R} .tr-tabs button[role='tab'].on small{color:inherit}`,
      `${R} .set-ix-item.active .set-ix-warn{color:color-mix(in srgb, var(--warn) 75%, var(--text))}`,
      `${R} .cat-chips button.on, ${R} .set-chips button.on, ${R} .rk-lib-cats button.on, ${R} .jr-chip.on{background:var(--accent-2);border-color:var(--accent-2);color:var(--accent-2-text)}`,
      `${R} .lt-chip.on, ${R} .toolbar button.on, ${R} .rk-racks button.on, ${R} .icon-pick button.on, ${R} .mv-toggle.on, ${R} .board-tab.on, ${R} .cmdk-item.on, ${R} .set-ix-item.active, ${R} .dr-rail button.on{background:var(--accent-2-soft);color:var(--accent-2-ink);border-color:var(--accent-2)}`,
      `${R} .cmdk-item.on{border-color:transparent}`,
      `${R} .pve-tabs button.on, ${R} .mv-tabs button.on{color:var(--accent-2-ink);border-bottom-color:var(--accent-2)}`,
      `${R} .dash-tabs > button.on{border-bottom-color:var(--accent-2)}`,
      `${R} .bar > div{background:var(--accent-2)}`,
      `${R} .pl-day.today, ${R} .fd-mday.today{border-color:var(--accent-2);box-shadow:0 0 0 1px var(--accent-2)}`,
      `${R} .pl-day.today .pl-day-head b, ${R} .pl-day.today .pl-day-head span, ${R} .jr-wd.today b, ${R} .jr-wd.today small, ${R} .fd-grid > .fd-dhead.today, ${R} .fd-grid > .fd-dhead.today b, ${R} .fd-mday.today h3 small, ${R} .jw-day.today small{color:var(--accent-2-ink)}`,
      `${R} .pl-mday.today .pl-mday-head b{background:var(--accent-2);color:var(--accent-2-text)}`,
      `${R} .jr-cd.today{color:var(--accent-2-ink);box-shadow:inset 0 0 0 1.5px var(--accent-2)}`,
      `${R} .fd-cell.today{box-shadow:inset 0 0 0 1.5px var(--accent-2)}`,
      `${R} .jw-day.today span{box-shadow:0 0 0 2px var(--accent-2)}`,
    );
  }
  if (c.sidebar === 'primary') css.push(`${R} .sidebar .brand-logo{background:var(--sidebar-strong);color:var(--sidebar)}`, `${R} .nav a.active{box-shadow:inset 3px 0 0 var(--sidebar-strong)}`);
  if (c.cards === 'flat') css.push(`${R} :is(${CARD_SEL}){border-color:transparent}`);
  if (c.cards === 'lines') css.push(`${R} :is(${CARD_SEL}){background:transparent;border-width:1px 0 0;border-radius:0;box-shadow:none}`, `${R} .set-panel-foot{background:transparent}`);
  if (c.density !== 'normal') {
    const k = c.density === 'compact' ? 0.7 : 1.3, px = (n) => `${Math.round(n * k)}px`;
    css.push(
      `${R} .content{padding:${px(24)} ${px(28)} ${px(48)}}`,
      `${R} .grid{gap:${px(16)}}`, `${R} .card-pad{padding:${px(18)}}`,
      `${R} .card-head{padding:${px(14)} ${px(18)}}`, `${R} .card-body{padding:${px(16)} ${px(18)}}`,
      `${R} .page-head{margin-bottom:${px(20)}}`,
      `${R} .table th, ${R} .table td{padding:${px(10)} ${px(14)}}`,
      `${R} .set-sec{padding:${px(26)} 0}`, `${R} .set-panel-body{padding:${px(18)};gap:${px(14)}}`,
      `${R} .nav a{padding:${px(8)} 10px}`,
    );
  }
  if (c.motion === 'reduced') css.push(`${R} *:not(.spinner), ${R} *::before, ${R} *::after{animation-duration:.001s !important;animation-iteration-count:1 !important;transition-duration:.06s !important;scroll-behavior:auto !important}`);
  if (c.motion === 'off') css.push(`${R} *:not(.spinner), ${R} *::before, ${R} *::after{animation:none !important;transition:none !important;scroll-behavior:auto !important}`);
  return css.filter(Boolean).join('\n');
}

export function applyCustomCss(css) {
  let el = document.getElementById('hl-custom');
  if (!css) { el?.remove(); store('hl-custom-css', null); return; }
  if (!el) { el = document.createElement('style'); el.id = 'hl-custom'; document.head.appendChild(el); }
  // keep it last in <head> so it also follows the app stylesheet
  if (el !== document.head.lastElementChild) document.head.appendChild(el);
  el.textContent = css;
  store('hl-custom-css', css);
}

function renderCustom() { applyCustomCss(buildCustomCss(getCustom())); }

export function setCustom(patch, { sync = true } = {}) {
  const next = patch === null ? { ...CUSTOM_DEFAULTS } : { ...getCustom(), ...patch };
  const clean = cleanCustom(next);
  store('hl-custom', Object.keys(clean).length ? JSON.stringify(clean) : null);
  renderCustom();
  changed();
  if (sync) pushSoon();
}

// the design also feeds the custom stylesheet (its grounds and accent), so re-render it
const setDesignPlain = setDesign;
export function chooseDesign(id) {
  setDesignPlain(id);
  renderCustom();
  pushSoon();
}

/* ---------- sync across devices (server keeps design + custom; light/dark stays per device) ---------- */
export function isLocalOnly() { try { return localStorage.getItem('hl-appearance-local') === '1'; } catch { return false; } }

let pushTimer = null;
function pushSoon() {
  if (isLocalOnly()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    api.put('/api/appearance', { design: getDesign(), custom: cleanCustom(getCustom()) })
      .catch((e) => { e.message = `Das Aussehen ist nur in diesem Browser gespeichert: ${e.message}`; throw e; }); // shown by main.jsx
  }, 600);
}

function applyRemote(r) {
  if (getDesign() !== r.design) setDesignPlain(DESIGNS.some((d) => d.id === r.design) ? r.design : 'standard');
  const clean = cleanCustom({ ...CUSTOM_DEFAULTS, ...(r.custom || {}) });
  store('hl-custom', Object.keys(clean).length ? JSON.stringify(clean) : null);
  renderCustom();
  changed();
}

// after login: take the shared look, or publish this device's look if the server has none yet
export async function syncAppearance() {
  if (isLocalOnly()) return;
  try {
    const r = await api.get('/api/appearance');
    if (!r?.design) pushSoon(); else applyRemote(r);
  } catch {}
}

export async function setLocalOnly(on) {
  store('hl-appearance-local', on ? '1' : null);
  changed();
  if (!on) await syncAppearance();
}

// regenerate once per load, so a newer app version rewrites the cached stylesheet
renderCustom();
