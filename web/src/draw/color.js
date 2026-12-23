// Colours for the colour wheel: h 0–360 (0 is red), s and v 0–1.

/** '#1e4f8b', '1E4F8B' or '#abc' as '#rrggbb', null when it is no colour */
export function parseHex(text) {
  const t = String(text ?? '').trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(t)) return `#${t}`;
  return /^[0-9a-f]{3}$/.test(t) ? `#${[...t].map((c) => c + c).join('')}` : null;
}

export function hexToHsv(hex) {
  const n = parseInt((parseHex(hex) || '#000000').slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => x / 255);
  const v = Math.max(r, g, b);
  const d = v - Math.min(r, g, b);
  if (!d) return { h: 0, s: 0, v };
  const h = v === r ? (g - b) / d : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: d / v, v };
}

export function hsvToHex({ h, s, v }) {
  const channel = (n) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}

/** where a colour lies on the wheel, from -1 to 1: red at the top, then clockwise, grey in the middle */
export function wheelPoint({ h, s }) {
  const a = (h * Math.PI) / 180;
  return { x: Math.sin(a) * s, y: -Math.cos(a) * s };
}

/** the colour at a point of the wheel; beyond the edge the one on the edge */
export function wheelColor(x, y) {
  const s = Math.min(1, Math.hypot(x, y));
  // the middle is hard to hit exactly, but white and grey live there
  return s < 0.04 ? { s: 0 } : { h: ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360, s };
}
