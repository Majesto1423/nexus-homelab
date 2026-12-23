import net from 'node:net';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Express 4 does not forward rejected promises to the error handler on its own.
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// For uploads that are read in memory instead of going to the disk: multer limits each file, this limits all of them together, so
// that one upload cannot fill the memory of the server. Browsers send the size of an upload along.
export const uploadLimit = (mb) => (req, res, next) => next(
  Number(req.headers['content-length']) > mb * 1024 * 1024 ? new HttpError(413, `Zusammen sind die Dateien zu groß, höchstens ${mb} MB auf einmal`) : undefined,
);

export function toDb(value) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === '' || value === undefined) return null;
  return value;
}

// shared input helpers for the route modules
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Date.parse turns February 31st into March 3rd
const dayExists = (v) => {
  const day = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(v);
};
// a day that exists. Only a string: ?from=a&from=b arrives as an array, and String(['2026-01-01']) would pass the check.
// (One expression that starts with typeof: CodeQL does not see the check behind an early return and reports every use)
export const isDate = (v) => typeof v === 'string' && DATE_RE.test(v) && dayExists(v);
// "https://host///" → "https://host"; a loop, because /\/+$/ takes quadratic time on a long run of slashes
export const trimSlashes = (v) => {
  const s = String(v ?? '');
  let end = s.length;
  while (end > 0 && s[end - 1] === '/') end--;
  return s.slice(0, end);
};
// why another machine could not be reached, in words
const NETWORK_ERRORS = {
  ECONNREFUSED: 'Verbindung abgelehnt',
  ECONNRESET: 'Verbindung zurückgesetzt',
  ETIMEDOUT: 'Zeitüberschreitung',
  UND_ERR_CONNECT_TIMEOUT: 'Zeitüberschreitung beim Verbinden',
  UND_ERR_HEADERS_TIMEOUT: 'Keine Antwort (Zeitüberschreitung)',
  UND_ERR_BODY_TIMEOUT: 'Antwort unvollständig (Zeitüberschreitung)',
  UND_ERR_SOCKET: 'Verbindung unterbrochen',
  ENOTFOUND: 'Hostname nicht gefunden',
  EAI_AGAIN: 'DNS-Auflösung fehlgeschlagen',
  EHOSTUNREACH: 'Host nicht erreichbar',
  ENETUNREACH: 'Netz nicht erreichbar',
  EPROTO: 'TLS-Fehler',
  ERR_INVALID_URL: 'Ungültige URL',
};
export const networkError = (e) => {
  const code = e.cause?.code || e.code;
  return NETWORK_ERRORS[code] || e.message || code || String(e);
};
// one line in the container log: a value with line breaks could fake further entries, and other control characters (a user
// name from a failed login may hold escape sequences) could clear or recolour the terminal that shows the log.
// (No \n is left for the second step, but CodeQL only counts a value as clean where \n is removed)
export const logLine = (v) => String(v).replace(/[\r\n\t]+/g, ' ').replace(/[\n\x00-\x1f\x7f-\x9f]/g, '');
// addresses of reverse proxies from the environment (TRUST_PROXY, TRUSTED_PROXIES) for Express: separated by spaces like in
// Caddy or by commas, Caddy's shortcut private_ranges included. A typo is reported and left out, it must not stop the start.
export const proxyList = (value) => String(value || '').split(/[\s,]+/).filter(Boolean).flatMap((entry) => {
  if (entry === 'private_ranges') return ['loopback', 'uniquelocal'];
  const [ip, bits = '32', ...rest] = entry.split('/');
  if (net.isIP(ip) && !rest.length && /^\d{1,3}$/.test(bits) && bits >= 1 && bits <= (net.isIP(ip) === 6 ? 128 : 32)) return [entry];
  console.error(`„${logLine(entry)}“ ist keine gültige Adresse für einen Reverse-Proxy und wird nicht beachtet`);
  return [];
});
// a request value as a key of a fixed lookup table: only the table's own keys count, so "constructor" or
// "__proto__" don't reach Object.prototype
export const ownKey = (table, key) => typeof key === 'string' && Object.hasOwn(table, key);
// local calendar day (YYYY-MM-DD), not the UTC one
export const isoDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// the same day one year earlier; 365 days back is another day when a February 29th lies in between
export const yearBefore = (iso) => `${Number(iso.slice(0, 4)) - 1}${iso.slice(4)}`;
// trimmed, capped string or null; lists and objects are no text
export const text = (v, max = 200) => {
  const s = String(typeof v === 'object' ? '' : v ?? '').trim().slice(0, max);
  return s || null;
};
// optional date field: null when empty, 400 when malformed
export const optDate = (v, label) => {
  if (v === '' || v == null) return null;
  if (!isDate(v)) throw new HttpError(400, `${label} ist ungültig`);
  return v;
};

// a number with its word, one is the form for exactly 1; and a size like bytes() shows it (both as in web/src/format.js)
export const counted = (n, one, many) => `${n.toLocaleString('de-DE')} ${n === 1 ? one : many}`;
export function dataSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toLocaleString('de-DE', { maximumFractionDigits: i === 0 ? 0 : 1 })} ${units[i]}`;
}

// An amount of money as people type it: "1.299,50", "1.299", "1299,5", also "1299.50" from a number pad and "1,299.50".
// null when empty, NaN when it is none. The same function is in web/src/format.js, a test keeps them alike.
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
// amount from a request in whole cents: null when empty, 400 when it is none
export function optAmount(v, label = 'Betrag', max = 1e7) {
  const n = parseAmount(v);
  if (n === null) return null;
  if (!(n >= 0)) throw new HttpError(400, `${label} ist ungültig`);
  if (n > max) throw new HttpError(400, `${label} ist zu hoch (höchstens ${max.toLocaleString('de-DE')})`);
  return Math.round(n * 100) / 100;
}

// GET ?u=<image url> fetched through the portal, so the browser may read the pixels (accent color);
// only hosts matching `hosts` are allowed
export const imageProxy = (hosts) => ah(async (req, res) => {
  const u = String(req.query.u || '');
  if (!hosts.test(u)) return res.status(400).json({ error: 'Ungültige Bildadresse' });
  const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(10000) }).catch(() => null);
  const type = r?.headers.get('content-type') || '';
  if (!r?.ok || !type.startsWith('image/')) return res.status(502).json({ error: 'Bild nicht erreichbar' });
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 5 * 1024 * 1024) return res.status(502).json({ error: 'Bild zu groß' });
  res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=604800' }).send(buf);
});
