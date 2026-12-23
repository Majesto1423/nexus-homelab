export function bytes(n, digits = 1) {
  if (n === null || n === undefined || Number.isNaN(n)) return '–';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let v = Number(n);
  while (Math.abs(v) >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString('de-DE', { maximumFractionDigits: i === 0 ? 0 : digits })} ${units[i]}`;
}

export function rate(n) {
  return `${bytes(n)}/s`;
}

export function pct(value, total) {
  if (!total) return 0;
  return Math.min(100, (value / total) * 100);
}

export function pctText(p) {
  return `${(p ?? 0).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %`;
}

export function duration(seconds) {
  if (!seconds) return '–';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d} T ${h} Std`;
  if (h) return `${h} Std ${m} Min`;
  return `${m} Min`;
}

export function dateTime(ts) {
  if (!ts) return '–';
  return new Date(ts).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
}

export function date(value) {
  if (!value) return '–';
  return new Date(value).toLocaleDateString('de-DE');
}

export function relative(ts) {
  if (!ts) return '–';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'gerade eben';
  if (s < 3600) return `vor ${Math.floor(s / 60)} Min`;
  if (s < 86400) return `vor ${Math.floor(s / 3600)} Std`;
  return `vor ${Math.floor(s / 86400)} T`;
}

// a number with its word, one is the form for exactly 1: "1 Song", "12 Songs"
export const counted = (n, one, many) => `${(n ?? 0).toLocaleString('de-DE')} ${Number(n) === 1 ? one : many}`;

export function money(v) {
  if (v === null || v === undefined || v === '') return '–';
  return Number(v).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
}

// An amount of money as people type it: "1.299,50", "1.299", "1299,5", also "1299.50" from a number pad and "1,299.50".
// null when empty, NaN when it is none. The same function is in server/src/util.js, a test keeps them alike.
const GERMAN = /^(\d+|[1-9]\d{0,2}(\.\d{3})+)?(,\d*)?$/;
const ENGLISH = /^(\d+|[1-9]\d{0,2}(,\d{3})+)?\.\d*$/;
export function parseAmount(v) {
  if (typeof v === 'number' || v == null) return v ?? null;
  if (typeof v !== 'string') return NaN;
  const s = v.slice(0, 60).replace(/[\s€]/g, '');
  if (!s) return null;
  if (!/\d/.test(s)) return NaN;
  if (GERMAN.test(s)) return Number(s.replace(/\./g, '').replace(',', '.'));
  return ENGLISH.test(s) ? Number(s.replace(/,/g, '')) : NaN;
}
// a stored amount as the text of its input field: 1299.5 → "1299,5"; text that is being typed stays as it is
export const amountInput = (v) => (typeof v === 'number' ? String(v).replace('.', ',') : v ?? '');

// whole days from today (local calendar day, not the UTC one, which lags behind until 1 or 2 a.m.)
export function daysUntil(isoDate) {
  if (!isoDate) return null;
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((Date.parse(String(isoDate).slice(0, 10)) - today) / 86400000);
}

export function ipToNumber(ip) {
  const parts = String(ip || '').split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export function ipInCidr(ip, cidr) {
  const [base, bits] = String(cidr || '').split('/');
  const ipN = ipToNumber(ip);
  const baseN = ipToNumber(base);
  const b = Number(bits);
  if (ipN === null || baseN === null || Number.isNaN(b)) return false;
  const mask = b === 0 ? 0 : (~0 << (32 - b)) >>> 0;
  return (ipN & mask) >>> 0 === (baseN & mask) >>> 0;
}

export function cidrSize(cidr) {
  const b = Number(String(cidr || '').split('/')[1]);
  if (Number.isNaN(b) || b > 32) return null;
  return b >= 31 ? 2 ** (32 - b) : 2 ** (32 - b) - 2;
}
