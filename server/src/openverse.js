import { HttpError } from './util.js';
import { fetchFile } from './webfetch.js';

// Anonymous use allows about 20 requests per minute and 200 per day. OPENVERSE_API_URL is only for tests.

const API = (process.env.OPENVERSE_API_URL || 'https://api.openverse.org/v1').replace(/\/+$/, '');
const UA = 'Nexus-Homelab-Portal/1.0 (self-hosted travel planner)';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 20;

async function call(path) {
  let res;
  try {
    res = await fetch(`${API}${path}`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw new HttpError(502, `Bildersuche nicht erreichbar (${e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.cause?.code || e.message})`);
  }
  if (res.status === 429) throw new HttpError(429, 'Zu viele Suchen in kurzer Zeit. Bitte in einer Minute noch einmal versuchen.');
  if (res.status === 404) throw new HttpError(404, 'Foto nicht gefunden');
  if (!res.ok) throw new HttpError(502, `Bildersuche antwortet mit ${res.status}`);
  return res.json();
}

const licenseLabel = (x) => {
  const l = String(x.license || '').toLowerCase();
  if (l === 'cc0') return 'CC0';
  if (l === 'pdm') return 'Gemeinfrei';
  return `CC ${l.toUpperCase()}${x.license_version ? ` ${x.license_version}` : ''}`;
};
const SOURCES = { flickr: 'Flickr', wikimedia: 'Wikimedia Commons' };
// credit links come from third parties: web addresses only
const webUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null);

const item = (x) => ({
  id: x.id,
  thumb: x.thumbnail,
  title: x.title || '',
  creator: x.creator || '',
  license: licenseLabel(x),
  source: SOURCES[x.source] || x.source || '',
  width: x.width || null,
  height: x.height || null,
});

const cache = new Map();

export async function search(q, page = 1) {
  const n = Math.max(1, Math.min(10, Number(page) || 1));
  const key = `${q.toLowerCase()}|${n}`;
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - 60 * 60000) return hit.data;
  const r = await call(`/images/?q=${encodeURIComponent(q)}&page=${n}&page_size=${PAGE_SIZE}&category=photograph&aspect_ratio=wide&mature=false`);
  const data = {
    items: (r.results || []).filter((x) => x.thumbnail && UUID.test(x.id)).map(item),
    nextPage: n < 10 && n * PAGE_SIZE < (r.result_count || 0) ? n + 1 : null,
  };
  if (cache.size > 200) cache.clear();
  cache.set(key, { at: Date.now(), data });
  return data;
}

// Wikimedia originals can be 10 000 px wide; Commons serves scaled copies under /thumb/
function sizedUrl(x) {
  const m = /^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/([0-9a-f])\/([0-9a-f]{2})\/([^/?#]+\.(?:jpe?g|png))$/i.exec(x.url || '');
  if (m && x.width > 2000) return `https://upload.wikimedia.org/wikipedia/commons/thumb/${m[1]}/${m[2]}/${m[3]}/1920px-${m[3]}`;
  return x.url;
}

function imageType(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

// by id: the browser never hands over a URL
export async function download(id) {
  if (!UUID.test(String(id || ''))) throw new HttpError(400, 'Ungültiges Foto');
  const x = await call(`/images/${id}/`);
  if (!x.url) throw new HttpError(502, 'Für dieses Foto gibt es keine Bildadresse');
  const { buffer } = await fetchFile(sizedUrl(x), { headers: { 'User-Agent': UA }, maxBytes: 20 * 1024 * 1024, timeout: 30000, tooBig: 'Das Foto ist zu groß' });
  const ext = imageType(buffer);
  if (!ext) throw new HttpError(502, 'Die Quelle hat kein Bild geliefert');
  return {
    buffer,
    ext,
    key: String(id).replace(/-/g, '').toLowerCase(),
    credit: {
      source: SOURCES[x.source] || x.source || 'Openverse',
      title: x.title || '',
      creator: x.creator || '',
      creatorUrl: webUrl(x.creator_url),
      license: licenseLabel(x),
      licenseUrl: webUrl(x.license_url),
      url: webUrl(x.foreign_landing_url),
    },
  };
}
