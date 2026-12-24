import { Agent, request } from 'undici';
import { db, getSetting, personalSchema, perUser, setSetting } from './db.js';
import { HttpError, trimSlashes } from './util.js';
import * as media from './media.js';
import { moduleJob } from './modules.js';

export const JELLYFIN_DEFAULTS = { url: '', publicUrl: '', apiKey: '', userId: '', verifyTls: false, importWatched: true, autoAdd: true, pushWatched: true };
const SYNC_EVERY = 10 * 60000;
const ADD_PER_RUN = 40;

personalSchema(() => {
  db.exec(`
  CREATE TABLE IF NOT EXISTS jellyfin_items (
    item_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    tmdb_id INTEGER,
    imdb_id TEXT,
    tvdb_id TEXT,
    title TEXT,
    year INTEGER,
    played INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS jellyfin_items_tmdb ON jellyfin_items (kind, tmdb_id);
  CREATE TABLE IF NOT EXISTS jellyfin_seen (
    item_id TEXT PRIMARY KEY,
    played_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS jellyfin_known (item_id TEXT PRIMARY KEY);
  `);
});

const agents = {
  strict: new Agent({ connect: { rejectUnauthorized: true } }),
  insecure: new Agent({ connect: { rejectUnauthorized: false } }),
};

function config() {
  return { ...JELLYFIN_DEFAULTS, ...getSetting('jellyfin', JELLYFIN_DEFAULTS) };
}

export function isConfigured(c = config()) {
  return Boolean(c.url && c.apiKey && c.userId);
}

const base = (u) => trimSlashes(String(u || '').trim()).replace(/\/web$/, '');

async function call(path, { method = 'GET', query = {}, override, noUser } = {}) {
  const c = override || config();
  if (!c.url || !c.apiKey) {
    const err = new HttpError(400, 'Jellyfin ist noch nicht eingerichtet. Bitte unter Einstellungen → Filme & Serien eintragen.');
    err.code = 'not_configured';
    throw err;
  }
  const url = new URL(base(c.url) + path);
  for (const [k, v] of Object.entries({ ...(noUser || !c.userId ? {} : { userId: c.userId }), ...query })) {
    if (v != null && v !== '') url.searchParams.set(k, String(v));
  }
  let res;
  try {
    res = await request(url, {
      method,
      headers: {
        authorization: `MediaBrowser Client="Nexus", Device="Nexus-Portal", DeviceId="nexus-portal", Version="1.0", Token="${c.apiKey.trim()}"`,
        accept: 'application/json',
      },
      dispatcher: c.verifyTls ? agents.strict : agents.insecure,
      headersTimeout: 15000,
      bodyTimeout: 60000,
    });
  } catch (e) {
    throw new HttpError(502, `Jellyfin nicht erreichbar: ${e.code || e.message}`);
  }
  const raw = await res.body.text().catch(() => '');
  if (res.statusCode === 401) throw new HttpError(502, 'Jellyfin lehnt den API-Schlüssel ab (401).');
  if (res.statusCode === 404) throw new HttpError(404, 'Bei Jellyfin nicht gefunden');
  if (res.statusCode >= 400) throw new HttpError(502, `Jellyfin-Fehler ${res.statusCode}${raw ? `: ${raw.slice(0, 160)}` : ''}`);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { throw new HttpError(502, 'Jellyfin hat keine gültige Antwort geschickt'); }
}

export async function testConnection(override) {
  const info = await call('/System/Info', { override, noUser: true });
  const users = ((await call('/Users', { override, noUser: true })) || [])
    .filter((u) => !u.Policy?.IsDisabled)
    .map((u) => ({ id: u.Id, name: u.Name }));
  let counts = null;
  const userId = override.userId || (users.length === 1 ? users[0].id : '');
  if (userId) counts = await call('/Items/Counts', { override: { ...override, userId } }).catch(() => null);
  return { server: info?.ServerName, version: info?.Version, users, userId, movies: counts?.MovieCount ?? null, series: counts?.SeriesCount ?? null };
}

// The password proves which Jellyfin user is theirs, otherwise anybody could read what the others watch. It is not
// stored.
export async function login(username, password) {
  const c = config();
  if (!c.url || !c.apiKey) throw new HttpError(400, 'Jellyfin ist noch nicht eingerichtet');
  const res = await request(`${base(c.url)}/Users/AuthenticateByName`, {
    method: 'POST',
    headers: {
      authorization: 'MediaBrowser Client="Nexus", Device="Nexus-Portal", DeviceId="nexus-portal-login", Version="1.0"',
      'content-type': 'application/json', accept: 'application/json',
    },
    body: JSON.stringify({ Username: String(username || ''), Pw: String(password || '') }),
    dispatcher: c.verifyTls ? agents.strict : agents.insecure,
    headersTimeout: 15000,
    bodyTimeout: 15000,
  }).catch((e) => { throw new HttpError(502, `Jellyfin nicht erreichbar: ${e.code || e.message}`); });
  const data = await res.body.json().catch(() => null);
  if (res.statusCode === 401 || res.statusCode === 403) throw new HttpError(400, 'Jellyfin kennt diesen Benutzernamen oder dieses Passwort nicht');
  if (res.statusCode >= 400 || !data?.User?.Id) throw new HttpError(502, `Jellyfin-Fehler ${res.statusCode}`);
  return { id: data.User.Id, name: data.User.Name };
}

async function items(type, extra = {}) {
  const out = [];
  for (let start = 0; start < 200000; start += 1000) {
    const r = await call('/Items', {
      query: {
        recursive: 'true', includeItemTypes: type, fields: 'ProviderIds', enableUserData: 'true', enableImages: 'false',
        startIndex: start, limit: 1000, ...extra,
      },
    });
    const list = r?.Items || [];
    out.push(...list);
    if (list.length < 1000) break;
  }
  return out;
}

const pid = (x, key) => {
  const p = x.ProviderIds || {};
  const k = Object.keys(p).find((n) => n.toLowerCase() === key);
  return k && p[k] ? String(p[k]).trim() : null;
};
const playedAt = (x) => Date.parse(x.UserData?.LastPlayedDate || '') || Date.now();

let serverId = null;
const mem = perUser(() => ({
  state: { syncedAt: null, error: null, imported: { movies: 0, episodes: 0, added: 0 }, ...getSetting('jellyfin_state', {}), running: false, pushing: false },
  job: null,
  pushJob: null,
}));
const keep = () => {
  const { state } = mem();
  setSetting('jellyfin_state', { syncedAt: state.syncedAt, error: state.error, imported: state.imported, pushed: state.pushed || null, autoPushed: state.autoPushed || null });
};

export function status() {
  const c = config();
  const n = db.prepare("SELECT SUM(kind = 'movie') movies, SUM(kind = 'tv') series, SUM(tmdb_id IS NOT NULL AND EXISTS (SELECT 1 FROM media m WHERE m.kind = jellyfin_items.kind AND m.tmdb_id = jellyfin_items.tmdb_id)) listed FROM jellyfin_items").get();
  return { configured: isConfigured(c), ...mem().state, movies: n.movies || 0, series: n.series || 0, listed: n.listed || 0 };
}

async function readLibrary() {
  const [movies, series] = await Promise.all([items('Movie'), items('Series')]);
  const rows = [];
  const byImdb = db.prepare('SELECT tmdb_id FROM media WHERE kind = ? AND imdb_id = ?');
  const old = new Map(db.prepare('SELECT item_id, tmdb_id FROM jellyfin_items').all().map((r) => [r.item_id, r.tmdb_id]));
  for (const [kind, list] of [['movie', movies], ['tv', series]]) {
    for (const x of list) {
      if (!serverId && x.ServerId) serverId = x.ServerId;
      const imdb = pid(x, 'imdb');
      const tvdb = pid(x, 'tvdb');
      let tmdb = Number(pid(x, 'tmdb')) || old.get(x.Id) || byImdb.get(kind, imdb)?.tmdb_id || null;
      if (!tmdb && (imdb || tvdb) && media.isConfigured()) tmdb = await media.findTmdb(kind, { imdb, tvdb }).catch(() => null);
      rows.push({ item_id: x.Id, kind, tmdb_id: tmdb, imdb_id: imdb, tvdb_id: tvdb, title: x.Name, year: x.ProductionYear || null, played: x.UserData?.Played ? 1 : 0, at: playedAt(x) });
    }
  }
  const ins = db.prepare('INSERT INTO jellyfin_items (item_id, kind, tmdb_id, imdb_id, tvdb_id, title, year, played) VALUES (@item_id, @kind, @tmdb_id, @imdb_id, @tvdb_id, @title, @year, @played)');
  db.transaction(() => {
    db.exec('DELETE FROM jellyfin_items');
    for (const r of rows) ins.run(r);
  })();
  return rows;
}

const seenGet = db.prepare('SELECT played_at FROM jellyfin_seen WHERE item_id = ?');
const seenSet = db.prepare('INSERT INTO jellyfin_seen (item_id, played_at) VALUES (?, ?) ON CONFLICT(item_id) DO UPDATE SET played_at = excluded.played_at');
// a play counts once; one the portal itself sent to Jellyfin comes back with (about) the same date
const isNew = (itemId, at) => {
  const s = seenGet.get(itemId)?.played_at;
  return !s || at > s + 5000;
};
const ownOf = db.prepare('SELECT id, status FROM media WHERE kind = ? AND tmdb_id = ?');

async function syncNow() {
  const c = config();
  if (!isConfigured(c)) return;
  const lib = await readLibrary();
  const imported = { movies: 0, episodes: 0, added: 0 };
  if (c.importWatched) {
    let budget = ADD_PER_RUN;
    const ensure = async (kind, tmdbId, status) => {
      const own = ownOf.get(kind, tmdbId);
      if (own) return { id: own.id };
      if (!c.autoAdd || budget <= 0 || !media.isConfigured()) return {};
      budget--;
      const x = await media.add({ kind, tmdb_id: tmdbId, status }).catch((e) => { console.error('Jellyfin → Liste:', e.message); return null; });
      if (x) imported.added++;
      return { id: x?.id, added: Boolean(x) };
    };

    for (const m of lib.filter((r) => r.kind === 'movie' && r.played && r.tmdb_id)) {
      if (!isNew(m.item_id, m.at)) continue;
      const { id, added } = await ensure('movie', m.tmdb_id, 'done');
      if (!id) continue;
      if (added) db.prepare('UPDATE media SET watched_at = ? WHERE id = ?').run(m.at, id);
      if (media.importMovie(id, m.at) || added) imported.movies++;
      seenSet.run(m.item_id, m.at);
    }

    const series = new Map(lib.filter((r) => r.kind === 'tv' && r.tmdb_id).map((r) => [r.item_id, r]));
    const eps = await items('Episode', { isPlayed: 'true' });
    const bySeries = new Map();
    for (const e of eps) {
      const at = playedAt(e);
      if (!series.has(e.SeriesId) || !(e.ParentIndexNumber > 0) || !(e.IndexNumber > 0) || !isNew(e.Id, at)) continue;
      if (!bySeries.has(e.SeriesId)) bySeries.set(e.SeriesId, []);
      // a double episode (E01-E02) counts both
      for (let n = e.IndexNumber; n <= (e.IndexNumberEnd || e.IndexNumber); n++) bySeries.get(e.SeriesId).push({ id: e.Id, s: e.ParentIndexNumber, e: n, at });
    }
    for (const [sid, list] of bySeries) {
      const { id } = await ensure('tv', series.get(sid).tmdb_id, 'watching');
      if (!id) continue;
      imported.episodes += media.importEpisodes(id, list.map((x) => [x.s, x.e, x.at]));
      db.transaction(() => { for (const x of list) seenSet.run(x.id, x.at); })();
    }
  }
  Object.assign(mem().state, { syncedAt: Date.now(), error: null, imported });
  keep();
  if (imported.movies || imported.episodes || imported.added) {
    console.log(`[jellyfin] übernommen: ${imported.movies} Filme, ${imported.episodes} Folgen, ${imported.added} neu in der Liste`);
  }
}

export function sync() {
  const m = mem();
  const { state } = m;
  if (!m.job) {
    state.running = true;
    m.job = syncNow()
      .catch((e) => {
        state.error = e.message;
        keep();
        console.error('Jellyfin-Abgleich:', e.message);
      })
      .finally(() => {
        state.running = false;
        m.job = null;
      });
  }
  return m.job;
}

function webBase() {
  const c = config();
  return base(c.publicUrl || c.url);
}

const linkOf = (itemId) => `${webBase()}/web/#/details?id=${itemId}${serverId ? `&serverId=${serverId}` : ''}`;

export function index() {
  if (!isConfigured()) return null;
  const m = new Map();
  for (const r of db.prepare('SELECT item_id, kind, tmdb_id FROM jellyfin_items WHERE tmdb_id IS NOT NULL').all()) m.set(`${r.kind}:${r.tmdb_id}`, r.item_id);
  return m;
}

export function decorate(item, idx = index()) {
  if (!idx || !item || !item.kind) return item;
  const itemId = idx.get(`${item.kind}:${item.tmdb_id}`);
  return { ...item, jellyfin: itemId ? { id: itemId, url: linkOf(itemId) } : null };
}

async function setPlayed(itemId, played, at = Date.now()) {
  await call(`/UserPlayedItems/${encodeURIComponent(itemId)}`, {
    method: played ? 'POST' : 'DELETE',
    query: played ? { datePlayed: new Date(at).toISOString() } : {},
  });
  if (played) seenSet.run(itemId, at);
}

async function seriesEpisodes(seriesId) {
  const r = await call(`/Shows/${encodeURIComponent(seriesId)}/Episodes`, { query: { enableUserData: 'true', enableImages: 'false' } });
  return (r?.Items || []).filter((e) => e.ParentIndexNumber > 0 && e.IndexNumber > 0);
}

const libItem = db.prepare('SELECT item_id FROM jellyfin_items WHERE kind = ? AND tmdb_id = ?');

// never throws: Jellyfin being down must not break marking
export function pushChange(before, after) {
  const c = config();
  if (!isConfigured(c) || !c.pushWatched || !after) return;
  const itemId = libItem.get(after.kind, after.tmdb_id)?.item_id;
  if (!itemId) return;
  (async () => {
    if (after.kind === 'movie') {
      const was = before?.status === 'done';
      const is = after.status === 'done';
      if (was !== is) await setPlayed(itemId, is, after.watched_at || Date.now());
      return;
    }
    const key = ([s, e]) => `${s}:${e}`;
    const old = new Set((before?.watched || []).map(key));
    const now = new Set((after.watched || []).map(key));
    const on = [...now].filter((k) => !old.has(k));
    const off = [...old].filter((k) => !now.has(k));
    if (!on.length && !off.length) return;
    const eps = await seriesEpisodes(itemId);
    for (const e of eps) {
      const k = `${e.ParentIndexNumber}:${e.IndexNumber}`;
      if (on.includes(k) && !e.UserData?.Played) await setPlayed(e.Id, true);
      else if (off.includes(k) && e.UserData?.Played) await setPlayed(e.Id, false);
    }
  })().catch((e) => console.error('Jellyfin markieren:', e.message));
}

// Compared items are remembered, so something reset in Jellyfin on purpose is not marked again the next day.
const knownHas = db.prepare('SELECT 1 FROM jellyfin_known WHERE item_id = ?');
const knownAdd = db.prepare('INSERT OR IGNORE INTO jellyfin_known (item_id) VALUES (?)');
const remember = (ids) => db.transaction(() => { for (const id of ids) knownAdd.run(id); })();

async function pushHistory({ onlyNew }) {
  const baseline = onlyNew && !db.prepare('SELECT 1 FROM jellyfin_known LIMIT 1').get();
  const fresh = (id) => !onlyNew || (!baseline && !knownHas.get(id));
  const result = { movies: 0, episodes: 0 };
  const lib = db.prepare(`SELECT j.item_id, j.kind, j.played, m.id, m.status, m.watched_at FROM jellyfin_items j
    JOIN media m ON m.kind = j.kind AND m.tmdb_id = j.tmdb_id`).all();
  for (const r of lib.filter((x) => x.kind === 'movie')) {
    if (r.status === 'done' && !r.played && fresh(r.item_id)) {
      await setPlayed(r.item_id, true, r.watched_at || Date.now());
      result.movies++;
    }
  }
  remember(db.prepare("SELECT item_id FROM jellyfin_items WHERE kind = 'movie'").all().map((r) => r.item_id));
  const seenStmt = db.prepare('SELECT season, episode, watched_at FROM media_episodes WHERE media_id = ? AND season > 0');
  for (const r of lib.filter((x) => x.kind === 'tv')) {
    const mine = new Map(seenStmt.all(r.id).map((w) => [`${w.season}:${w.episode}`, w.watched_at]));
    if (!mine.size) continue;
    const eps = await seriesEpisodes(r.item_id);
    for (const e of eps) {
      const at = mine.get(`${e.ParentIndexNumber}:${e.IndexNumber}`);
      if (at && !e.UserData?.Played && fresh(e.Id)) {
        await setPlayed(e.Id, true, at);
        result.episodes++;
      }
    }
    remember(eps.map((e) => e.Id));
  }
  return { ...result, baseline };
}

export function pushAll() {
  const m = mem();
  const { state } = m;
  if (m.pushJob) return { running: true };
  const c = config();
  if (!isConfigured(c)) throw new HttpError(400, 'Jellyfin ist noch nicht eingerichtet');
  m.pushJob = pushHistory({ onlyNew: false })
    .then(async (result) => {
      console.log(`[jellyfin] nach Jellyfin übertragen: ${result.movies} Filme, ${result.episodes} Folgen`);
      state.pushed = { movies: result.movies, episodes: result.episodes, at: Date.now() };
      keep();
      await readLibrary();
    })
    .catch((e) => { state.error = e.message; console.error('Jellyfin übertragen:', e.message); })
    .finally(() => { m.pushJob = null; state.pushing = false; });
  state.pushing = true;
  return { running: true };
}

const DAY = 24 * 3600000;
async function dailyPush() {
  const c = config();
  const m = mem();
  const { state } = m;
  if (!isConfigured(c) || !c.pushWatched || m.pushJob || Date.now() - (state.autoPushed?.at || 0) < DAY) return;
  m.pushJob = pushHistory({ onlyNew: true });
  state.pushing = true;
  try {
    const r = await m.pushJob;
    state.autoPushed = { movies: r.movies, episodes: r.episodes, at: Date.now() };
    keep();
    if (r.movies || r.episodes) console.log(`[jellyfin] neu auf dem Server, nachgetragen: ${r.movies} Filme, ${r.episodes} Folgen`);
    if (r.movies || r.episodes) await readLibrary();
  } catch (e) {
    console.error('Jellyfin nachtragen:', e.message);
  } finally {
    m.pushJob = null;
    state.pushing = false;
  }
}

export function startJellyfin() {
  const run = moduleJob('media', () => (isConfigured() ? sync().then(dailyPush).catch((e) => console.error(e)) : undefined), { perUser: true });
  setTimeout(run, 90000);
  setInterval(run, SYNC_EVERY);
}
