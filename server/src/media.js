import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { db, getSetting, personalAlert, personalSchema, DATA_DIR, ALERT_DEFAULTS } from './db.js';
import { HttpError, networkError } from './util.js';
import { sendMail } from './mailer.js';
import { sendNtfy } from './ntfy.js';
import { moduleJob } from './modules.js';

// Films and series: search and details come from TMDB, ratings from the daily IMDb dataset.
// The list of titles, the own rating and the watched episodes live in the personal database of each account; the IMDb ratings
// (about 1.6 million rows) go to their own file so the backup of homelab.db stays small.

export const TMDB_DEFAULTS = { token: '', language: 'de-DE', services: [] };
const TMDB = 'https://api.themoviedb.org/3';
const IMDB_URL = 'https://datasets.imdbws.com/title.ratings.tsv.gz';

export const STATUSES = ['watching', 'planned', 'paused', 'done', 'dropped'];

personalSchema(() => {
  db.exec(`
  CREATE TABLE IF NOT EXISTS media (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    tmdb_id INTEGER NOT NULL,
    imdb_id TEXT,
    title TEXT NOT NULL,
    original_title TEXT,
    year INTEGER,
    poster TEXT,
    backdrop TEXT,
    overview TEXT,
    genres TEXT,
    runtime INTEGER,
    tmdb_rating REAL,
    show_status TEXT,
    seasons TEXT,
    aired INTEGER DEFAULT 0,
    next_air TEXT,
    status TEXT NOT NULL DEFAULT 'planned',
    my_rating INTEGER,
    notes TEXT,
    added_at INTEGER,
    updated_at INTEGER,
    watched_at INTEGER,
    refreshed_at INTEGER,
    UNIQUE(kind, tmdb_id)
  );
  CREATE TABLE IF NOT EXISTS media_hidden (
    kind TEXT NOT NULL,
    tmdb_id INTEGER NOT NULL,
    hidden_at INTEGER,
    PRIMARY KEY (kind, tmdb_id)
  );
  CREATE TABLE IF NOT EXISTS media_episodes (
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    season INTEGER NOT NULL,
    episode INTEGER NOT NULL,
    watched_at INTEGER NOT NULL,
    PRIMARY KEY (media_id, season, episode)
  );
  `);

  // columns added after the first version
  for (const [col, type] of [['providers', 'TEXT'], ['providers_at', 'INTEGER'], ['last_air', 'TEXT']]) {
    if (!db.prepare('PRAGMA table_info(media)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE media ADD COLUMN ${col} ${type}`);
  }
});

const idb = new Database(path.join(DATA_DIR, 'imdb.db'));
export const closeImdb = () => idb.close();
idb.pragma('journal_mode = WAL');
idb.exec(`
CREATE TABLE IF NOT EXISTS ratings (id INTEGER PRIMARY KEY, rating REAL, votes INTEGER) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS tmdb_imdb (key TEXT PRIMARY KEY, imdb TEXT, ts INTEGER);
`);

const metaGet = (k) => idb.prepare('SELECT value FROM meta WHERE key = ?').get(k)?.value ?? null;
const metaSet = (k, v) => idb.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v == null ? null : String(v));

// ---------- IMDb ratings ----------

const ratingStmt = idb.prepare('SELECT rating, votes FROM ratings WHERE id = ?');
export function imdbRating(imdbId) {
  const m = /^tt(\d+)$/.exec(imdbId || '');
  if (!m) return null;
  const r = ratingStmt.get(Number(m[1]));
  return r ? { rating: r.rating, votes: r.votes } : null;
}

let imdbJob = null;
export function imdbStatus() {
  return {
    count: Number(metaGet('count')) || 0,
    updatedAt: Number(metaGet('updated_at')) || null,
    checkedAt: Number(metaGet('checked_at')) || null,
    error: metaGet('error'),
    running: Boolean(imdbJob),
  };
}

async function downloadRatings(force) {
  const etag = metaGet('etag');
  const headers = !force && etag && Number(metaGet('count')) ? { 'If-None-Match': etag } : {};
  const res = await fetch(IMDB_URL, { headers, signal: AbortSignal.timeout(10 * 60000) });
  metaSet('checked_at', Date.now());
  if (res.status === 304) return;
  if (!res.ok) throw new Error(`IMDb antwortet mit HTTP ${res.status}`);

  idb.exec('DROP TABLE IF EXISTS ratings_new; CREATE TABLE ratings_new (id INTEGER PRIMARY KEY, rating REAL, votes INTEGER) WITHOUT ROWID;');
  const ins = idb.prepare('INSERT OR REPLACE INTO ratings_new (id, rating, votes) VALUES (?, ?, ?)');
  const flush = idb.transaction((rows) => { for (const r of rows) ins.run(r[0], r[1], r[2]); });
  const lines = readline.createInterface({ input: Readable.fromWeb(res.body).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  let batch = [];
  let count = 0;
  for await (const line of lines) {
    // tconst  averageRating  numVotes
    const [t, r, v] = line.split('\t');
    if (!t?.startsWith('tt')) continue;
    batch.push([Number(t.slice(2)), Number(r), Number(v)]);
    if (batch.length >= 20000) { flush(batch); count += batch.length; batch = []; }
  }
  flush(batch);
  count += batch.length;
  if (count < 100000) throw new Error(`IMDb-Datei unvollständig (${count} Einträge)`);
  idb.transaction(() => {
    idb.exec('DROP TABLE ratings; ALTER TABLE ratings_new RENAME TO ratings;');
  })();
  metaSet('etag', res.headers.get('etag'));
  metaSet('count', count);
  metaSet('updated_at', Date.now());
}

export function refreshImdb(force = false) {
  if (!imdbJob) {
    imdbJob = downloadRatings(force)
      .then(() => metaSet('error', null))
      .catch((e) => {
        metaSet('error', networkError(e));
        console.error('IMDb-Bewertungen:', e.message);
      })
      .finally(() => {
        imdbJob = null;
        try { idb.exec('DROP TABLE IF EXISTS ratings_new'); } catch {}
      });
  }
  return imdbJob;
}

// ---------- TMDB ----------

function config() {
  return getSetting('tmdb', TMDB_DEFAULTS);
}

export function isConfigured() {
  return Boolean(config().token);
}

async function tmdb(p, params = {}, override) {
  const c = override || config();
  if (!c.token) {
    const err = new HttpError(400, 'TMDB ist noch nicht eingerichtet. Bitte unter Einstellungen → Filme & Serien den Token eintragen.');
    err.code = 'not_configured';
    throw err;
  }
  const url = new URL(TMDB + p);
  for (const [k, v] of Object.entries({ language: c.language || 'de-DE', ...params })) if (v != null && v !== '') url.searchParams.set(k, v);
  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${c.token.trim()}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    throw new HttpError(502, `TMDB nicht erreichbar (${e.cause?.code || e.name})`);
  }
  if (res.status === 401) throw new HttpError(502, 'TMDB lehnt den Token ab (401). Bitte den „Lesezugriffs-Token“ (API Read Access Token) verwenden.');
  if (res.status === 404) throw new HttpError(404, 'Titel bei TMDB nicht gefunden');
  if (!res.ok) throw new HttpError(502, `TMDB-Fehler ${res.status}`);
  return res.json();
}

export async function testConnection(override) {
  const r = await tmdb('/configuration', {}, override);
  return { ok: Boolean(r.images) };
}

const year = (d) => (d && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : null);
const kindOk = (k) => (k === 'movie' || k === 'tv' ? k : null);

// TMDB search results carry no IMDb ID; look it up once per title and keep it
const mapStmt = idb.prepare('SELECT imdb, ts FROM tmdb_imdb WHERE key = ?');
const mapSet = idb.prepare('INSERT OR REPLACE INTO tmdb_imdb (key, imdb, ts) VALUES (?, ?, ?)');
async function imdbIdOf(kind, id) {
  const key = `${kind}:${id}`;
  const hit = mapStmt.get(key);
  // titles without an IMDb ID yet get another try after a week
  if (hit && (hit.imdb || Date.now() - hit.ts < 7 * 86400000)) return hit.imdb;
  try {
    const r = await tmdb(`/${kind}/${id}/external_ids`, { language: null });
    mapSet.run(key, r.imdb_id || null, Date.now());
    return r.imdb_id || null;
  } catch {
    return hit?.imdb ?? null;
  }
}

const inList = db.prepare('SELECT id, status FROM media WHERE kind = ? AND tmdb_id = ?');

export async function search(query, kind) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return [];
  const k = kindOk(kind);
  const r = await tmdb(k ? `/search/${k}` : '/search/multi', { query: q, include_adult: 'false' });
  const items = (r.results || [])
    .map((x) => ({ ...x, media_type: k || x.media_type }))
    .filter((x) => x.media_type === 'movie' || x.media_type === 'tv')
    .slice(0, 20);
  return Promise.all(items.map(async (x) => {
    const imdbId = await imdbIdOf(x.media_type, x.id);
    const own = inList.get(x.media_type, x.id);
    return {
      kind: x.media_type,
      tmdb_id: x.id,
      title: x.title || x.name,
      original_title: x.original_title || x.original_name,
      year: year(x.release_date || x.first_air_date),
      poster: x.poster_path || null,
      overview: x.overview || '',
      tmdb_rating: x.vote_count ? x.vote_average : null,
      imdb_id: imdbId,
      imdb: imdbRating(imdbId),
      popularity: x.popularity,
      own: own ? { id: own.id, status: own.status } : null,
    };
  }));
}

// full details for storing; seasons without "Specials" (season 0)
async function details(kind, tmdbId) {
  const d = await tmdb(`/${kind}/${tmdbId}`, { append_to_response: 'external_ids' });
  let overview = d.overview;
  if (!overview && !String(config().language).startsWith('en')) {
    overview = (await tmdb(`/${kind}/${tmdbId}`, { language: 'en-US' }).catch(() => ({}))).overview;
  }
  const out = {
    kind,
    tmdb_id: d.id,
    imdb_id: d.imdb_id || d.external_ids?.imdb_id || null,
    title: d.title || d.name,
    original_title: d.original_title || d.original_name,
    year: year(d.release_date || d.first_air_date),
    poster: d.poster_path || null,
    backdrop: d.backdrop_path || null,
    overview: overview || '',
    genres: JSON.stringify((d.genres || []).map((g) => g.name)),
    runtime: d.runtime || d.episode_run_time?.[0] || null,
    tmdb_rating: d.vote_count ? d.vote_average : null,
    show_status: d.status || null,
    seasons: null,
    aired: 0,
    next_air: null,
    last_air: null,
  };
  if (kind === 'tv') {
    const last = d.last_episode_to_air;
    const seasons = (d.seasons || []).filter((s) => s.season_number > 0 && s.episode_count > 0).map((s) => {
      let aired = 0;
      if (last) aired = s.season_number < last.season_number ? s.episode_count : s.season_number === last.season_number ? Math.min(last.episode_number, s.episode_count) : 0;
      return { n: s.season_number, name: s.name, count: s.episode_count, aired, air_date: s.air_date || null, poster: s.poster_path || null };
    });
    out.seasons = JSON.stringify(seasons);
    out.aired = seasons.reduce((a, s) => a + s.aired, 0);
    const n = d.next_episode_to_air;
    out.next_air = n ? JSON.stringify({ season: n.season_number, episode: n.episode_number, name: n.name, date: n.air_date }) : null;
    out.last_air = last ? JSON.stringify({ season: last.season_number, episode: last.episode_number, name: last.name, date: last.air_date }) : null;
  }
  return out;
}

export async function preview(kind, tmdbId) {
  const k = kindOk(kind);
  if (!k || !(Number(tmdbId) > 0)) throw new HttpError(400, 'Ungültiger Titel');
  const d = await details(k, Number(tmdbId));
  const own = inList.get(k, d.tmdb_id);
  d.providers = JSON.stringify(await providersOf(k, d.tmdb_id).catch(() => null));
  return { ...shape(d), own: own ? { id: own.id, status: own.status } : null };
}

// ---------- where to watch (TMDB data from JustWatch) ----------

const region = () => (String(config().language || 'de-DE').split('-')[1] || 'DE').toUpperCase();
const myServices = () => new Set((config().services || []).map(Number));
export const serviceCount = () => myServices().size;

const provCache = new Map();
export async function providersOf(kind, tmdbId) {
  const key = `${kind}:${tmdbId}:${region()}`;
  const hit = provCache.get(key);
  if (hit && Date.now() - hit.ts < 12 * 3600000) return hit.value;
  const r = await tmdb(`/${kind}/${tmdbId}/watch/providers`, { language: null });
  const x = r.results?.[region()] || {};
  const map = (list) => (list || []).sort((a, b) => a.display_priority - b.display_priority)
    .map((p) => ({ id: p.provider_id, name: p.provider_name, logo: p.logo_path || null }));
  const flat = [];
  for (const p of [...map(x.flatrate), ...map(x.free), ...map(x.ads)]) if (!flat.some((q) => q.id === p.id)) flat.push(p);
  const value = { link: x.link || null, flat, rent: map(x.rent), buy: map(x.buy) };
  provCache.set(key, { ts: Date.now(), value });
  if (provCache.size > 500) provCache.delete(provCache.keys().next().value);
  return value;
}

// the streaming services of the user that have the title in their subscription
function onMine(providers) {
  const mine = myServices();
  return (providers?.flat || []).filter((p) => mine.has(p.id));
}

export const mineOf = (providers) => onMine(providers).map((p) => p.id);

// all services TMDB knows for the region, for the settings
export async function availableServices() {
  const [m, t] = await Promise.all([
    tmdb('/watch/providers/movie', { watch_region: region() }),
    tmdb('/watch/providers/tv', { watch_region: region() }),
  ]);
  const out = new Map();
  for (const p of [...(m.results || []), ...(t.results || [])]) {
    const prio = p.display_priorities?.[region()] ?? p.display_priority ?? 999;
    const prev = out.get(p.provider_id);
    if (!prev || prio < prev.prio) out.set(p.provider_id, { id: p.provider_id, name: p.provider_name, logo: p.logo_path, prio });
  }
  return { region: region(), services: [...out.values()].sort((a, b) => a.prio - b.prio).slice(0, 80) };
}

async function storeProviders(id, kind, tmdbId) {
  const p = await providersOf(kind, tmdbId);
  db.prepare('UPDATE media SET providers = ?, providers_at = ? WHERE id = ?').run(JSON.stringify(p), Date.now(), id);
  return p;
}

// ---------- own list ----------

const watchedOf = db.prepare('SELECT season, episode, watched_at FROM media_episodes WHERE media_id = ? AND season > 0');

function parse(json, fallback) {
  try { return JSON.parse(json) ?? fallback; } catch { return fallback; }
}

// progress over the aired episodes and the first one not yet seen
function progress(row, watched) {
  const seasons = parse(row.seasons, []);
  const seen = new Set(watched.map((w) => `${w.season}:${w.episode}`));
  let watchedAired = 0;
  let next = null;
  for (const s of seasons) {
    for (let e = 1; e <= s.aired; e++) {
      if (seen.has(`${s.n}:${e}`)) watchedAired++;
      else if (!next) next = { season: s.n, episode: e };
    }
  }
  const last = watched.reduce((a, w) => (w.watched_at > (a?.watched_at || 0) ? w : a), null);
  return {
    watched: watchedAired,
    aired: row.aired || 0,
    total: seasons.reduce((a, s) => a + s.count, 0),
    next,
    last: last ? { season: last.season, episode: last.episode, at: last.watched_at } : null,
  };
}

function shape(row, watched) {
  const out = {
    ...row,
    genres: parse(row.genres, []),
    seasons: parse(row.seasons, null),
    next_air: parse(row.next_air, null),
    last_air: parse(row.last_air, null),
    providers: parse(row.providers, null),
    imdb: imdbRating(row.imdb_id),
  };
  out.mine = onMine(out.providers);
  if (row.kind === 'tv' && watched) out.progress = progress(row, watched);
  return out;
}

export function list() {
  const rows = db.prepare('SELECT id, kind, tmdb_id, imdb_id, title, original_title, year, poster, genres, runtime, tmdb_rating, show_status, seasons, aired, next_air, providers, status, my_rating, added_at, updated_at, watched_at FROM media').all();
  const all = db.prepare('SELECT media_id, season, episode, watched_at FROM media_episodes WHERE season > 0').all();
  const by = new Map();
  for (const w of all) {
    if (!by.has(w.media_id)) by.set(w.media_id, []);
    by.get(w.media_id).push(w);
  }
  return rows.map((r) => {
    const x = shape(r, by.get(r.id) || []);
    delete x.seasons;
    delete x.providers;
    return x;
  });
}

export function get(id) {
  const row = db.prepare('SELECT * FROM media WHERE id = ?').get(Number(id));
  if (!row) throw new HttpError(404, 'Titel nicht in deiner Liste');
  const watched = watchedOf.all(row.id);
  return { ...shape(row, watched), watched: watched.map((w) => [w.season, w.episode]) };
}

export async function add({ kind, tmdb_id: tmdbId, status }) {
  const k = kindOk(kind);
  if (!k || !(Number(tmdbId) > 0)) throw new HttpError(400, 'Ungültiger Titel');
  const own = inList.get(k, Number(tmdbId));
  if (own) return get(own.id);
  const d = await details(k, Number(tmdbId));
  const st = STATUSES.includes(status) ? status : 'planned';
  const now = Date.now();
  const cols = { ...d, status: st, added_at: now, updated_at: now, refreshed_at: now, watched_at: k === 'movie' && st === 'done' ? now : null };
  const keys = Object.keys(cols);
  const info = db.prepare(`INSERT INTO media (${keys.join(', ')}) VALUES (${keys.map((x) => `@${x}`).join(', ')})`).run(cols);
  await storeProviders(info.lastInsertRowid, k, d.tmdb_id).catch(() => {});
  return get(info.lastInsertRowid);
}

export function update(id, body) {
  const row = db.prepare('SELECT * FROM media WHERE id = ?').get(Number(id));
  if (!row) throw new HttpError(404, 'Titel nicht in deiner Liste');
  const set = {};
  if ('status' in body) {
    if (!STATUSES.includes(body.status)) throw new HttpError(400, 'Ungültiger Status');
    set.status = body.status;
    if (row.kind === 'movie') set.watched_at = body.status === 'done' ? (row.watched_at || Date.now()) : null;
  }
  if ('my_rating' in body) {
    // half stars: 0.5 to 10 in steps of 0.5
    const r = body.my_rating === null || body.my_rating === '' ? null : Math.round(Number(body.my_rating) * 2) / 2;
    if (r !== null && !(r >= 0.5 && r <= 10)) throw new HttpError(400, 'Bewertung zwischen 0,5 und 10');
    set.my_rating = r;
  }
  if ('notes' in body) set.notes = String(body.notes || '').slice(0, 5000) || null;
  if (Object.keys(set).length) {
    set.updated_at = Date.now();
    db.prepare(`UPDATE media SET ${Object.keys(set).map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...set, id: row.id });
  }
  return get(row.id);
}

export function remove(id) {
  db.prepare('DELETE FROM media WHERE id = ?').run(Number(id));
}

export async function refresh(id) {
  const row = db.prepare('SELECT id, kind, tmdb_id, title, status, aired FROM media WHERE id = ?').get(Number(id));
  if (!row) throw new HttpError(404, 'Titel nicht in deiner Liste');
  const d = await details(row.kind, row.tmdb_id);
  delete d.kind;
  delete d.tmdb_id;
  d.refreshed_at = Date.now();
  db.prepare(`UPDATE media SET ${Object.keys(d).map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...d, id: row.id });
  await storeProviders(row.id, row.kind, row.tmdb_id).catch(() => {});
  if (row.kind === 'tv' && row.aired > 0 && d.aired > row.aired && ['watching', 'done', 'paused'].includes(row.status)) {
    notifyEpisodes(d.title || row.title, d.aired - row.aired, parse(d.last_air, null));
  }
  return get(row.id);
}

// a show on the list got new episodes: dashboard message, and push/e-mail when those channels are on
function notifyEpisodes(title, count, last) {
  const settings = getSetting('alerts', ALERT_DEFAULTS);
  if (settings.newEpisodes === false) return;
  const ep = last ? `S${String(last.season).padStart(2, '0')}E${String(last.episode).padStart(2, '0')}` : '';
  const message = count === 1
    ? `${title}: neue Folge ${ep}${last?.name && !/^(Folge|Episode) \d+$/.test(last.name) ? ` „${last.name}“` : ''}`
    : `${title}: ${count} neue Folgen${ep ? ` (bis ${ep})` : ''}`;
  personalAlert('Filme & Serien', message);
  console.log(`[media] ${message}`);
  if (settings.ntfy) sendNtfy('ok', count === 1 ? 'Neue Folge' : 'Neue Folgen', message, undefined, { tags: ['tv'] }).catch((e) => console.error('ntfy fehlgeschlagen:', e.message));
  if (settings.email) sendMail(`[Nexus] ${message}`, `${new Date().toLocaleString('de-DE')}\n${message}`).catch((e) => console.error('E-Mail fehlgeschlagen:', e.message));
}

// episodes of one season with names and dates; TMDB data is cached a few hours
const seasonCache = new Map();
export async function season(id, n) {
  const row = db.prepare('SELECT id, kind, tmdb_id FROM media WHERE id = ?').get(Number(id));
  if (!row || row.kind !== 'tv') throw new HttpError(404, 'Serie nicht in deiner Liste');
  const key = `${row.tmdb_id}:${n}:${config().language}`;
  let hit = seasonCache.get(key);
  if (!hit || Date.now() - hit.ts > 6 * 3600000) {
    const s = await tmdb(`/tv/${row.tmdb_id}/season/${Number(n)}`);
    hit = {
      ts: Date.now(),
      value: (s.episodes || []).map((e) => ({
        episode: e.episode_number, name: e.name, date: e.air_date || null, runtime: e.runtime || null,
        overview: e.overview || '', still: e.still_path || null, rating: e.vote_count ? e.vote_average : null,
      })),
    };
    seasonCache.set(key, hit);
    if (seasonCache.size > 200) seasonCache.delete(seasonCache.keys().next().value);
  }
  const seen = new Map(db.prepare('SELECT episode, watched_at FROM media_episodes WHERE media_id = ? AND season = ?').all(row.id, Number(n)).map((w) => [w.episode, w.watched_at]));
  return hit.value.map((e) => ({ ...e, watched_at: seen.get(e.episode) || null }));
}

// mark one episode, a whole season, or everything up to an episode (inclusive) as watched or not
export function markEpisodes(id, { season: s, episode, upTo, watched }) {
  const row = db.prepare('SELECT * FROM media WHERE id = ?').get(Number(id));
  if (!row || row.kind !== 'tv') throw new HttpError(404, 'Serie nicht in deiner Liste');
  const seasons = parse(row.seasons, []);
  const targets = [];
  const sn = Number(s);
  // "up to episode 10^9" would build a list of a billion entries and stall the server
  if (!(Number.isInteger(sn) && sn > 0 && sn <= 1000)) throw new HttpError(400, 'Ungültige Staffel');
  if (episode != null && !(Number.isInteger(Number(episode)) && Number(episode) > 0 && Number(episode) <= 5000)) throw new HttpError(400, 'Ungültige Folge');
  if (upTo) {
    for (const x of seasons) {
      if (x.n > sn) break;
      const last = x.n === sn ? Number(episode) : Math.max(x.aired, x.count);
      for (let e = 1; e <= last; e++) targets.push([x.n, e]);
    }
  } else if (episode) {
    targets.push([sn, Number(episode)]);
  } else {
    const x = seasons.find((y) => y.n === sn);
    if (!x) throw new HttpError(400, 'Staffel nicht gefunden');
    // a running season: only the episodes that are already out
    for (let e = 1; e <= (watched ? (x.aired || x.count) : x.count); e++) targets.push([sn, e]);
  }
  if (targets.some(([a, b]) => !(a > 0 && b > 0))) throw new HttpError(400, 'Ungültige Folge');
  const now = Date.now();
  const ins = db.prepare('INSERT OR IGNORE INTO media_episodes (media_id, season, episode, watched_at) VALUES (?, ?, ?, ?)');
  const del = db.prepare('DELETE FROM media_episodes WHERE media_id = ? AND season = ? AND episode = ?');
  db.transaction(() => {
    for (const [a, b] of targets) (watched ? ins.run(row.id, a, b, now) : del.run(row.id, a, b));
  })();

  // planned/paused becomes "watching" with the first episode; a finished show becomes "done" with the last one
  const p = progress(row, watchedOf.all(row.id));
  let status = row.status;
  if (watched && ['planned', 'paused'].includes(status)) status = 'watching';
  if (watched && p.aired && p.watched >= p.aired && ['Ended', 'Canceled'].includes(row.show_status)) status = 'done';
  db.prepare('UPDATE media SET status = ?, updated_at = ? WHERE id = ?').run(status, now, row.id);
  return get(row.id);
}

// plays imported from Jellyfin: episodes as [season, episode, watchedAt]; same status rules as marking by hand
export function importEpisodes(id, episodes) {
  const row = db.prepare('SELECT * FROM media WHERE id = ?').get(Number(id));
  if (!row || row.kind !== 'tv') return 0;
  const ins = db.prepare('INSERT OR IGNORE INTO media_episodes (media_id, season, episode, watched_at) VALUES (?, ?, ?, ?)');
  let added = 0;
  db.transaction(() => {
    for (const [s, e, at] of episodes) if (s > 0 && e > 0) added += ins.run(row.id, s, e, at).changes;
  })();
  if (!added) return 0;
  const p = progress(row, watchedOf.all(row.id));
  let status = row.status;
  if (['planned', 'paused', 'dropped'].includes(status)) status = 'watching';
  if (p.aired && p.watched >= p.aired && ['Ended', 'Canceled'].includes(row.show_status)) status = 'done';
  db.prepare('UPDATE media SET status = ?, updated_at = ? WHERE id = ?').run(status, Date.now(), row.id);
  return added;
}

// a film played in Jellyfin counts as seen on the day it was played
export function importMovie(id, at) {
  const row = db.prepare('SELECT id, kind, status, watched_at FROM media WHERE id = ?').get(Number(id));
  if (!row || row.kind !== 'movie' || row.status === 'done') return false;
  db.prepare("UPDATE media SET status = 'done', watched_at = ?, updated_at = ? WHERE id = ?").run(at, Date.now(), row.id);
  return true;
}

// TMDB ID of a title Jellyfin only knows by its IMDb or TVDB ID
export async function findTmdb(kind, { imdb, tvdb }) {
  for (const [id, source] of [[imdb, 'imdb_id'], [tvdb, 'tvdb_id']]) {
    if (!id) continue;
    const r = await tmdb(`/find/${encodeURIComponent(id)}`, { external_source: source, language: null }).catch(() => null);
    const hit = (kind === 'movie' ? r?.movie_results : r?.tv_results)?.[0];
    if (hit) return hit.id;
  }
  return null;
}

// ---------- suggestions ----------

// TMDB recommendations per title, kept for a day
const recCache = new Map();
async function recsOf(kind, tmdbId) {
  const key = `${kind}:${tmdbId}:${config().language}`;
  const hit = recCache.get(key);
  if (hit && Date.now() - hit.ts < 24 * 3600000) return hit.value;
  const r = await tmdb(`/${kind}/${tmdbId}/recommendations`);
  const value = (r.results || []).map((x) => ({
    kind, tmdb_id: x.id, title: x.title || x.name, original_title: x.original_title || x.original_name,
    year: year(x.release_date || x.first_air_date), poster: x.poster_path || null, overview: x.overview || '',
    tmdb_rating: x.vote_count ? x.vote_average : null, votes: x.vote_count || 0, popularity: x.popularity || 0,
  }));
  recCache.set(key, { ts: Date.now(), value });
  if (recCache.size > 300) recCache.delete(recCache.keys().next().value);
  return value;
}

// how much a title of the own list counts: 10/10 three times as much as 7/10
// 7 → 1, 8 → 1.5, 9 → 2.2, 10 → 3, half stars in between
const WEIGHTS = [[7, 1], [8, 1.5], [9, 2.2], [10, 3]];
function seedWeight(r) {
  if (r == null) return 0.8;
  if (r < 7) return 0;
  const i = Math.min(WEIGHTS.length - 2, Math.floor(r) - 7);
  const [[a, wa], [b, wb]] = [WEIGHTS[i], WEIGHTS[i + 1]];
  return wa + ((Math.min(r, 10) - a) / (b - a)) * (wb - wa);
}

// suggestions from the titles rated 7/10 or better; without ratings from what was watched, without anything from what is popular this week
export async function suggestions(kind, { onlyMine = false } = {}) {
  const k = kindOk(kind) || 'movie';
  const own = db.prepare('SELECT id, kind, tmdb_id, title, status, my_rating, updated_at FROM media').all();
  const known = new Set(own.map((m) => `${m.kind}:${m.tmdb_id}`));
  for (const h of db.prepare('SELECT kind, tmdb_id FROM media_hidden').all()) known.add(`${h.kind}:${h.tmdb_id}`);

  const mine = own.filter((m) => m.kind === k);
  let mode = 'rated';
  let seeds = mine.filter((m) => m.my_rating >= 7);
  if (!seeds.length) {
    mode = 'watched';
    seeds = mine.filter((m) => m.my_rating == null && ['done', 'watching'].includes(m.status));
  }
  seeds = seeds.sort((a, b) => (b.my_rating || 0) - (a.my_rating || 0) || b.updated_at - a.updated_at).slice(0, 12);

  let items = [];
  if (seeds.length) {
    const lists = await Promise.all(seeds.map((m) => recsOf(k, m.tmdb_id).catch(() => [])));
    const pool = new Map();
    lists.forEach((list, i) => {
      const seed = seeds[i];
      list.forEach((x, rank) => {
        const key = `${k}:${x.tmdb_id}`;
        // skip what is known already and what few people have rated or liked
        if (known.has(key) || x.votes < 150 || (x.tmdb_rating ?? 0) < 6.3) return;
        let c = pool.get(key);
        if (!c) pool.set(key, c = { ...x, score: 0, because: [] });
        c.score += seedWeight(seed.my_rating) * (1 - rank / 25);
        c.because.push({ title: seed.title, rating: seed.my_rating, weight: seedWeight(seed.my_rating) });
      });
    });
    // rank by fit first, then look up the IMDb rating of the best candidates and rank again by fit × quality
    const ranked = [...pool.values()]
      .map((c) => ({ ...c, score: c.score * ((c.tmdb_rating || 6) / 10) ** 2 }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 60);
    await Promise.all(ranked.map(async (c) => { c.imdb_id = await imdbIdOf(k, c.tmdb_id); c.imdb = imdbRating(c.imdb_id); }));
    const scored = ranked
      .filter((c) => !c.imdb || (c.imdb.rating >= 6.5 && c.imdb.votes >= 5000))
      .map((c) => {
        const q = c.imdb ? c.imdb.rating : c.tmdb_rating || 6;
        return { ...c, score: c.score * (q / 10) ** 4, because: c.because.sort((a, b) => b.weight - a.weight).map((b) => b.title) };
      })
      .sort((a, b) => b.score - a.score);
    // variety: one favourite may fill only part of the row
    const cap = Math.max(4, Math.ceil(20 / seeds.length) + 2);
    const per = new Map();
    const picked = [];
    const rest = [];
    for (const c of scored) {
      const n = per.get(c.because[0]) || 0;
      if (n < cap) { picked.push(c); per.set(c.because[0], n + 1); } else rest.push(c);
    }
    items = [...picked, ...rest];
  }
  if (!items.length) {
    mode = 'trending';
    const r = await tmdb(`/trending/${k}/week`);
    items = (r.results || []).filter((x) => !known.has(`${k}:${x.id}`) && x.vote_count >= 50).map((x) => ({
      kind: k, tmdb_id: x.id, title: x.title || x.name, year: year(x.release_date || x.first_air_date),
      poster: x.poster_path || null, overview: x.overview || '', tmdb_rating: x.vote_average, because: [],
    }));
  }
  // streaming offers; with "only my services" look further down the list until the row is full
  const filter = onlyMine && myServices().size > 0;
  let top = [];
  for (let i = 0; i < items.length && top.length < 20 && i < (filter ? 80 : 20); i += 10) {
    const chunk = items.slice(i, i + 10);
    await Promise.all(chunk.map(async (x) => { x.mine = onMine(await providersOf(k, x.tmdb_id).catch(() => null)); }));
    top.push(...chunk.filter((x) => !filter || x.mine.length));
  }
  top = top.slice(0, 20);
  await Promise.all(top.map(async (x) => {
    if (!('imdb_id' in x)) x.imdb_id = await imdbIdOf(k, x.tmdb_id);
    x.imdb = imdbRating(x.imdb_id);
    delete x.score;
    delete x.votes;
    delete x.popularity;
  }));
  return { kind: k, mode, seeds: seeds.map((m) => m.title), items: top, services: myServices().size, onlyMine: filter, hidden: db.prepare('SELECT COUNT(*) AS n FROM media_hidden WHERE kind = ?').get(k).n };
}

export function hide(kind, tmdbId) {
  const k = kindOk(kind);
  if (!k || !(Number(tmdbId) > 0)) throw new HttpError(400, 'Ungültiger Titel');
  db.prepare('INSERT OR REPLACE INTO media_hidden (kind, tmdb_id, hidden_at) VALUES (?, ?, ?)').run(k, Number(tmdbId), Date.now());
}

export function unhideAll(kind) {
  const k = kindOk(kind);
  if (k) db.prepare('DELETE FROM media_hidden WHERE kind = ?').run(k);
  else db.prepare('DELETE FROM media_hidden').run();
}

// running shows on the list are checked every 6 hours for new episodes, and right after a new one is due;
// everything else monthly for ratings and posters; streaming offers of the watch list daily
async function refreshStale() {
  if (!isConfigured()) return;
  const now = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  const rows = db.prepare(`SELECT id FROM media WHERE
    (kind = 'tv' AND status IN ('watching', 'planned', 'paused', 'done') AND COALESCE(show_status, '') NOT IN ('Ended', 'Canceled')
      AND (refreshed_at IS NULL OR refreshed_at < ? OR (json_extract(next_air, '$.date') <= ? AND refreshed_at < ?)))
    OR refreshed_at IS NULL OR refreshed_at < ?
    ORDER BY refreshed_at LIMIT 25`).all(now - 6 * 3600000, today, now - 3600000 * 2, now - 30 * 86400000);
  for (const r of rows) {
    try { await refresh(r.id); } catch (e) { if (e.status !== 404) console.error('TMDB-Aktualisierung:', e.message); }
  }
  const offers = db.prepare(`SELECT id, kind, tmdb_id FROM media WHERE status IN ('watching', 'planned', 'paused')
    AND (providers_at IS NULL OR providers_at < ?) ORDER BY providers_at LIMIT 40`).all(now - 24 * 3600000);
  for (const r of offers) await storeProviders(r.id, r.kind, r.tmdb_id).catch(() => {});
}

// counts per status for the page and the widget
export function watching() {
  return list()
    .filter((m) => m.status === 'watching')
    .sort((a, b) => (b.progress?.last?.at || b.updated_at || 0) - (a.progress?.last?.at || a.updated_at || 0));
}

// ---------- statistics ----------

const MOVIE_MIN = 110;
const EPISODE_MIN = 45;

export function stats(yearParam) {
  const movies = db.prepare("SELECT id, title, runtime, watched_at FROM media WHERE kind = 'movie' AND status = 'done' AND watched_at IS NOT NULL").all();
  const eps = db.prepare('SELECT e.watched_at, m.runtime FROM media_episodes e JOIN media m ON m.id = e.media_id WHERE e.season > 0').all();
  const yearOf = (t) => new Date(t).getFullYear();
  const years = [...new Set([...movies.map((m) => yearOf(m.watched_at)), ...eps.map((e) => yearOf(e.watched_at))])].sort((a, b) => b - a);
  const year = yearParam === 'all' ? null : Number(yearParam) || years[0] || new Date().getFullYear();

  const inYear = (t) => !year || yearOf(t) === year;
  const buckets = year
    ? Array.from({ length: 12 }, (_, i) => ({ key: i, label: new Date(2000, i, 1).toLocaleDateString('de-DE', { month: 'short' }), movies: 0, episodes: 0, minutes: 0 }))
    : [...years].reverse().map((y) => ({ key: y, label: String(y), movies: 0, episodes: 0, minutes: 0 }));
  const bucket = (t) => buckets.find((b) => b.key === (year ? new Date(t).getMonth() : yearOf(t)));
  let movieCount = 0; let movieMin = 0; let epCount = 0; let epMin = 0;
  for (const m of movies) {
    if (!inYear(m.watched_at)) continue;
    const min = m.runtime || MOVIE_MIN;
    movieCount++; movieMin += min;
    const b = bucket(m.watched_at); if (b) { b.movies++; b.minutes += min; }
  }
  for (const e of eps) {
    if (!inYear(e.watched_at)) continue;
    const min = e.runtime || EPISODE_MIN;
    epCount++; epMin += min;
    const b = bucket(e.watched_at); if (b) { b.episodes++; b.minutes += min; }
  }

  // genres and ratings over everything seen or being watched
  const titles = db.prepare("SELECT kind, title, poster, imdb_id, genres, my_rating FROM media WHERE status IN ('done', 'watching', 'paused')").all();
  const genres = new Map();
  for (const t of titles) for (const g of parse(t.genres, [])) genres.set(g, (genres.get(g) || 0) + 1);
  const rated = titles.filter((t) => t.my_rating != null).map((t) => ({ kind: t.kind, title: t.title, mine: t.my_rating, imdb: imdbRating(t.imdb_id)?.rating ?? null }));
  const both = rated.filter((t) => t.imdb != null);
  const avg = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
  const dist = Array.from({ length: 10 }, (_, i) => ({ label: String(i + 1), n: 0 }));
  for (const r of rated) dist[Math.min(9, Math.max(0, Math.ceil(r.mine) - 1))].n++;
  const diff = both.map((t) => ({ ...t, diff: Math.round((t.mine - t.imdb) * 10) / 10 })).sort((a, b) => b.diff - a.diff);

  return {
    year,
    years,
    totals: {
      movies: movieCount,
      episodes: epCount,
      hours: Math.round((movieMin + epMin) / 60),
      movieHours: Math.round(movieMin / 60),
      episodeHours: Math.round(epMin / 60),
      series: db.prepare("SELECT COUNT(*) AS n FROM media WHERE kind = 'tv' AND status = 'done'").get().n,
    },
    timeline: buckets.map((b) => ({ label: b.label, movies: b.movies, episodes: b.episodes, hours: Math.round(b.minutes / 6) / 10 })),
    genres: [...genres.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n).slice(0, 8),
    ratings: {
      count: rated.length,
      mine: avg(rated.map((r) => r.mine)),
      mineOnBoth: avg(both.map((r) => r.mine)),
      imdbOnBoth: avg(both.map((r) => r.imdb)),
      dist,
      higher: diff.filter((d) => d.diff >= 0.5).slice(0, 4),
      lower: diff.filter((d) => d.diff <= -0.5).reverse().slice(0, 4),
    },
  };
}

// ---------- poster cache ----------
// Posters and logos come through the server: faster on repeat, and TMDB never sees the browser.

const IMG_DIR = path.join(DATA_DIR, 'media-cache');
const IMG_SIZES = new Set(['w45', 'w92', 'w154', 'w185', 'w300', 'w342', 'w500', 'w780', 'w1280']);
const inflight = new Map();

export async function cachedImage(size, file) {
  if (!IMG_SIZES.has(size) || !/^[A-Za-z0-9_-]{4,80}\.(jpg|jpeg|png|webp)$/.test(file)) throw new HttpError(400, 'Ungültiges Bild');
  const target = path.join(IMG_DIR, size, file);
  if (fs.existsSync(target)) return target;
  const key = `${size}/${file}`;
  if (!inflight.has(key)) {
    inflight.set(key, (async () => {
      let res;
      try {
        res = await fetch(`https://image.tmdb.org/t/p/${size}/${file}`, { signal: AbortSignal.timeout(15000) });
      } catch (e) {
        throw new HttpError(502, `TMDB-Bilder nicht erreichbar (${e.cause?.code || e.name})`);
      }
      if (!res.ok) throw new HttpError(res.status === 404 ? 404 : 502, `Bild nicht verfügbar (${res.status})`);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, target);
      return target;
    })().finally(() => inflight.delete(key)));
  }
  return inflight.get(key);
}

// keep the cache below 400 MB, oldest files go first
function pruneImages(limit = 400 * 1024 * 1024) {
  const files = [];
  let total = 0;
  for (const size of fs.existsSync(IMG_DIR) ? fs.readdirSync(IMG_DIR) : []) {
    const dir = path.join(IMG_DIR, size);
    for (const f of fs.readdirSync(dir)) {
      const st = fs.statSync(path.join(dir, f));
      files.push({ p: path.join(dir, f), t: st.mtimeMs, s: st.size });
      total += st.size;
    }
  }
  if (total <= limit) return;
  files.sort((a, b) => a.t - b.t);
  for (const f of files) {
    if (total <= limit * 0.8) break;
    fs.rmSync(f.p, { force: true });
    total -= f.s;
  }
}

export function startMedia() {
  setInterval(() => { try { pruneImages(); } catch (e) { console.error('Bild-Cache:', e.message); } }, 6 * 3600000);
  const run = (fn) => Promise.resolve().then(fn).catch((e) => console.error(e));
  // the dataset is renewed once a day; the ETag avoids downloading it again when nothing changed
  setTimeout(moduleJob('media', () => {
    const s = imdbStatus();
    if (!s.count || !s.checkedAt || Date.now() - s.checkedAt > 20 * 3600000) run(() => refreshImdb());
  }), 30000);
  setInterval(moduleJob('media', () => run(() => refreshImdb()), { onEnable: false }), 6 * 3600000);
  const stale = moduleJob('media', () => run(refreshStale), { perUser: true });
  setTimeout(stale, 60000);
  setInterval(stale, 3600000);
}
