import { Agent, request } from 'undici';
import { getSetting } from './db.js';
import { HttpError, trimSlashes } from './util.js';

export const IMMICH_DEFAULTS = { url: '', publicUrl: '', apiKey: '', verifyTls: false, slideSeconds: 8 };

const agents = {
  strict: new Agent({ connect: { rejectUnauthorized: true } }),
  insecure: new Agent({ connect: { rejectUnauthorized: false } }),
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function config() {
  return getSetting('immich', IMMICH_DEFAULTS);
}

async function immich(path, override, { raw = false, method = 'GET', body, headers } = {}) {
  const c = override || config();
  if (!c.url || !c.apiKey) {
    const err = new HttpError(400, 'Immich ist noch nicht eingerichtet. Bitte unter Einstellungen eintragen.');
    err.code = 'not_configured';
    throw err;
  }
  const base = trimSlashes(c.url.trim()).replace(/\/api$/, '');
  let res;
  try {
    res = await request(`${base}/api${path}`, {
      method,
      headers: {
        'x-api-key': c.apiKey.trim(),
        accept: raw ? '*/*' : 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      dispatcher: c.verifyTls ? agents.strict : agents.insecure,
      headersTimeout: 15000,
      bodyTimeout: 60000,
    });
  } catch (e) {
    throw new HttpError(502, `Immich nicht erreichbar: ${e.code || e.message}`);
  }
  if (res.statusCode >= 400) {
    const text = await res.body.text().catch(() => '');
    if (res.statusCode === 401) throw new HttpError(502, 'Immich lehnt den API-Schlüssel ab (401).');
    if (res.statusCode === 403) throw new HttpError(502, 'Dem API-Schlüssel fehlen Rechte (403). Benötigt: asset.read, asset.view.');
    throw new HttpError(502, `Immich-Fehler ${res.statusCode}: ${text.slice(0, 200)}`);
  }
  if (raw) return res;
  return res.body.json();
}

export function isConfigured() {
  const c = config();
  return Boolean(c.url && c.apiKey);
}

export async function randomPhotos(count = 30) {
  const size = Math.max(1, Math.min(100, Number(count) || 30));
  let list;
  try {
    list = await immich('/search/random', null, { method: 'POST', body: { size, type: 'IMAGE', withExif: true } });
  } catch (e) {
    if (!/Immich-Fehler 404/.test(e.message)) throw e;
    list = await immich(`/assets/random?count=${size}`);
  }
  return (Array.isArray(list) ? list : [])
    .filter((a) => a.type === 'IMAGE' && !a.isTrashed)
    .map((a) => ({
      id: a.id,
      taken: a.exifInfo?.dateTimeOriginal || a.fileCreatedAt || null,
      city: a.exifInfo?.city || null,
      country: a.exifInfo?.country || null,
    }));
}

function mapAsset(x) {
  const exif = x.exifInfo || {};
  return {
    id: x.id,
    type: x.type,
    taken: x.localDateTime || exif.dateTimeOriginal || x.fileCreatedAt || null,
    city: exif.city || null,
    country: exif.country || null,
    duration: x.type === 'VIDEO' ? x.duration || null : null,
    fav: Boolean(x.isFavorite),
    w: x.width || exif.exifImageWidth || null,
    h: x.height || exif.exifImageHeight || null,
  };
}

const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? `${String(v).slice(0, 10)}T00:00:00.000Z` : undefined);

// localDateTime is the wall-clock time the photo was taken, encoded as if it were UTC
export async function library({ page = 1, order = 'desc', type, favorite, person, after, before, query } = {}) {
  const body = { page: Math.max(1, Number(page) || 1), size: 250, withExif: true };
  if (type === 'IMAGE' || type === 'VIDEO') body.type = type;
  if (favorite) body.isFavorite = true;
  if (person && UUID.test(person)) body.personIds = [person];
  if (isoDate(after)) body.takenAfter = isoDate(after);
  if (isoDate(before)) body.takenBefore = isoDate(before);
  const q = String(query || '').trim().slice(0, 200);
  let r;
  if (q) {
    r = await immich('/search/smart', null, { method: 'POST', body: { ...body, size: 100, query: q } });
  } else {
    r = await immich('/search/metadata', null, { method: 'POST', body: { ...body, order: order === 'asc' ? 'asc' : 'desc' } });
  }
  const a = r?.assets || {};
  return { items: (a.items || []).map(mapAsset), nextPage: a.nextPage ? Number(a.nextPage) : null };
}

export async function overview() {
  const [stats, favs, buckets, people, memories] = await Promise.allSettled([
    immich('/assets/statistics'),
    immich('/assets/statistics?isFavorite=true'),
    immich('/timeline/buckets'),
    immich('/people'),
    immich('/memories'),
  ]);
  const ok = (r) => (r.status === 'fulfilled' ? r.value : null);
  if (stats.status === 'rejected' && buckets.status === 'rejected' && stats.reason?.code === 'not_configured') throw stats.reason;

  const months = (ok(buckets) || []).map((b) => ({ month: String(b.timeBucket).slice(0, 7), count: b.count }));
  const years = [];
  for (const m of months) {
    const year = Number(m.month.slice(0, 4));
    const y = years.find((x) => x.year === year);
    if (y) y.count += m.count;
    else years.push({ year, count: m.count });
  }
  years.sort((a, b) => b.year - a.year);

  const list = ok(people)?.people || [];
  const named = list.filter((p) => p.name && !p.isHidden)
    .sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite) || a.name.localeCompare(b.name, 'de'))
    .slice(0, 24)
    .map((p) => ({ id: p.id, name: p.name }));

  const now = Date.now();
  const today = [];
  for (const m of ok(memories) || []) {
    if (m.type !== 'on_this_day' || !m.assets?.length) continue;
    if (Date.parse(m.showAt) > now || Date.parse(m.hideAt) < now) continue;
    const year = m.data?.year;
    let e = today.find((x) => x.year === year);
    if (!e) today.push(e = { year, items: [] });
    e.items.push(...m.assets.filter((x) => !x.isTrashed).map(mapAsset));
  }
  today.sort((a, b) => b.year - a.year);

  const s = ok(stats);
  return {
    stats: s ? { images: s.images, videos: s.videos, total: s.total, favorites: ok(favs)?.total ?? null } : null,
    years,
    months,
    people: named,
    memories: today.filter((m) => m.items.length),
    slideSeconds: config().slideSeconds || 8,
  };
}

// the storage call needs the server.storage permission
export async function stats() {
  const [all, favs, storage] = await Promise.allSettled([
    immich('/assets/statistics'),
    immich('/assets/statistics?isFavorite=true'),
    immich('/server/storage'),
  ]);
  if (all.status === 'rejected') throw all.reason;
  const s = all.value;
  const d = storage.status === 'fulfilled' ? storage.value : null;
  return {
    images: s.images,
    videos: s.videos,
    total: s.total,
    favorites: favs.status === 'fulfilled' ? favs.value.total : null,
    disk: d ? { used: d.diskUseRaw, size: d.diskSizeRaw, pct: d.diskUsagePercentage } : null,
  };
}

export async function asset(id) {
  if (!UUID.test(id)) throw new HttpError(400, 'Ungültige ID');
  const x = await immich(`/assets/${id}`);
  const e = x.exifInfo || {};
  return {
    ...mapAsset(x),
    fileName: x.originalFileName || null,
    size: e.fileSizeInByte || null,
    make: e.make || null,
    model: e.model || null,
    lens: e.lensModel || null,
    fNumber: e.fNumber || null,
    exposure: e.exposureTime || null,
    iso: e.iso || null,
    focal: e.focalLength || null,
    state: e.state || null,
    lat: e.latitude ?? null,
    lon: e.longitude ?? null,
    description: e.description || null,
    people: (x.people || []).filter((p) => p.name).map((p) => ({ id: p.id, name: p.name })),
  };
}

export async function personThumbnail(id) {
  if (!UUID.test(id)) throw new HttpError(400, 'Ungültige ID');
  return immich(`/people/${id}/thumbnail`, null, { raw: true });
}

export async function video(id, range) {
  if (!UUID.test(id)) throw new HttpError(400, 'Ungültige ID');
  return immich(`/assets/${id}/video/playback`, null, { raw: true, headers: range ? { range } : {} });
}

export async function thumbnail(id, size) {
  if (!UUID.test(id)) throw new HttpError(400, 'Ungültige ID');
  return immich(`/assets/${id}/thumbnail?size=${size === 'preview' ? 'preview' : 'thumbnail'}`, null, { raw: true });
}

export async function testConnection(override) {
  let list;
  try {
    list = await immich('/search/random', override, { method: 'POST', body: { size: 1, type: 'IMAGE' } });
  } catch (e) {
    if (!/Immich-Fehler 404/.test(e.message)) throw e;
    list = await immich('/assets/random?count=1', override);
  }
  return { count: Array.isArray(list) ? list.length : 0 };
}

export function slideSeconds() {
  return config().slideSeconds;
}

export function webUrl() {
  const c = config();
  return trimSlashes((c.publicUrl || c.url || '').trim());
}
