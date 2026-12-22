import fs from 'node:fs';
import path from 'node:path';
import { db, getSetting, personalAlert, personalSchema, perUser, DATA_DIR, ALERT_DEFAULTS } from './db.js';
import { HttpError, isDate, isoDay, trimSlashes } from './util.js';
import { decodeEntities, stripTags } from './html.js';
import { sendMail } from './mailer.js';
import { sendNtfy } from './ntfy.js';
import { moduleJob } from './modules.js';

// Spiele: details, covers, time to beat and similar games come from IGDB (Twitch), the library and
// the play time from Steam. The own list lives in the personal database, like the films.
// IGDB renamed a few fields in 2025 (category → game_type, external_games.category → external_game_source),
// so queries ask for "*" and the code reads whichever of the old and new names is there.

// the addresses can be pointed elsewhere for tests
const TWITCH_TOKEN = process.env.TWITCH_TOKEN_URL || 'https://id.twitch.tv/oauth2/token';
const IGDB_API = (process.env.IGDB_URL || 'https://api.igdb.com/v4').replace(/\/+$/, '');
const IGDB_IMG = (process.env.IGDB_IMG_URL || 'https://images.igdb.com/igdb/image/upload').replace(/\/+$/, '');
const STEAM_API = (process.env.STEAM_API_URL || 'https://api.steampowered.com').replace(/\/+$/, '');
const STEAM_STORE = (process.env.STEAM_STORE_URL || 'https://store.steampowered.com').replace(/\/+$/, '');
const STEAM_CDN = process.env.STEAM_CDN_URL
  ? [process.env.STEAM_CDN_URL.replace(/\/+$/, '')]
  : ['https://shared.akamai.steamstatic.com/store_item_assets/steam/apps', 'https://cdn.akamai.steamstatic.com/steam/apps'];

export const IGDB_DEFAULTS = { clientId: '', clientSecret: '' };
export const STEAM_DEFAULTS = { apiKey: '', steamId: '', autoAdd: true };
export const STATUSES = ['playing', 'planned', 'paused', 'done', 'dropped'];
export const PLATFORMS = ['PC (Steam)', 'PC', 'Steam Deck', 'PlayStation 5', 'PlayStation 4', 'Nintendo Switch 2', 'Nintendo Switch', 'Xbox Series', 'Xbox One', 'Handy', 'Sonstige'];

personalSchema(() => {
  db.exec(`
  CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY,
    igdb_id INTEGER UNIQUE,
    steam_appid INTEGER UNIQUE,
    title TEXT NOT NULL,
    slug TEXT,
    year INTEGER,
    release_date TEXT,
    cover TEXT,
    artwork TEXT,
    summary TEXT,
    summary_de TEXT,
    summary_at INTEGER,
    genres TEXT,
    platforms TEXT,
    companies TEXT,
    franchise TEXT,
    kind TEXT,
    parent TEXT,
    total_rating REAL,
    total_votes INTEGER,
    igdb_rating REAL,
    igdb_votes INTEGER,
    critic_rating REAL,
    critic_votes INTEGER,
    ttb TEXT,
    similar TEXT,
    multiplayer_only INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'planned',
    platform TEXT,
    my_rating REAL,
    completed INTEGER DEFAULT 0,
    endless INTEGER DEFAULT 0,
    playtime INTEGER,
    started_on TEXT,
    finished_on TEXT,
    notes TEXT,
    added_at INTEGER,
    updated_at INTEGER,
    refreshed_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS game_steam (
    appid INTEGER PRIMARY KEY,
    name TEXT,
    playtime INTEGER DEFAULT 0,
    playtime_2w INTEGER DEFAULT 0,
    last_played INTEGER,
    igdb_id INTEGER,
    matched_at INTEGER,
    ach_done INTEGER,
    ach_total INTEGER,
    ach_at INTEGER,
    ignored INTEGER DEFAULT 0,
    first_seen INTEGER,
    seen_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS game_playlog (
    appid INTEGER NOT NULL,
    day TEXT NOT NULL,
    minutes INTEGER NOT NULL,
    PRIMARY KEY (appid, day)
  );
  CREATE TABLE IF NOT EXISTS game_hidden (
    igdb_id INTEGER PRIMARY KEY,
    hidden_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS game_meta (key TEXT PRIMARY KEY, value TEXT);
  `);
});

const metaGet = (k) => db.prepare('SELECT value FROM game_meta WHERE key = ?').get(k)?.value ?? null;
const metaSet = (k, v) => db.prepare('INSERT INTO game_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v == null ? null : String(v));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const parse = (json, fallback) => { try { return JSON.parse(json) ?? fallback; } catch { return fallback; } };
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

// ---------- IGDB ----------

const igdbConfig = () => getSetting('igdb', IGDB_DEFAULTS);
const steamConfig = () => getSetting('steam', STEAM_DEFAULTS);
export const igdbConfigured = () => Boolean(igdbConfig().clientId && igdbConfig().clientSecret);
export const steamConfigured = () => Boolean(steamConfig().apiKey && steamConfig().steamId);

let token = null; // { value, until, key }
async function igdbToken(c, force) {
  const key = `${c.clientId}:${c.clientSecret}`;
  if (!force && token && token.key === key && token.until > Date.now() + 120000) return token.value;
  const url = new URL(TWITCH_TOKEN);
  url.search = new URLSearchParams({ client_id: c.clientId.trim(), client_secret: c.clientSecret.trim(), grant_type: 'client_credentials' });
  let res;
  try {
    res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(12000) });
  } catch (e) {
    throw new HttpError(502, `Twitch nicht erreichbar (${e.cause?.code || e.name})`);
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new HttpError(400, 'Twitch lehnt Client-ID oder Client-Secret ab. Bitte beides aus der Twitch-Developer-Konsole neu kopieren.');
  }
  if (!res.ok) throw new HttpError(502, `Twitch-Fehler ${res.status}`);
  const j = await res.json();
  token = { value: j.access_token, until: Date.now() + (Number(j.expires_in) || 3600) * 1000, key };
  return token.value;
}

// IGDB allows 4 requests per second; every call waits for its slot
let queue = Promise.resolve();
let lastCall = 0;
function slot() {
  const p = queue.then(async () => {
    const wait = lastCall + 280 - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
  });
  queue = p.catch(() => {});
  return p;
}

async function igdb(endpoint, body, override, attempt = 0, fresh = false) {
  const c = override || igdbConfig();
  if (!c.clientId || !c.clientSecret) {
    const err = new HttpError(400, 'IGDB ist noch nicht eingerichtet. Bitte unter Einstellungen → Spiele Client-ID und Client-Secret von Twitch eintragen.');
    err.code = 'not_configured';
    throw err;
  }
  const t = await igdbToken(c, fresh);
  await slot();
  let res;
  try {
    res = await fetch(`${IGDB_API}/${endpoint}`, {
      method: 'POST',
      headers: { 'Client-ID': c.clientId.trim(), Authorization: `Bearer ${t}`, Accept: 'application/json', 'Content-Type': 'text/plain' },
      body,
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new HttpError(502, `IGDB nicht erreichbar (${e.cause?.code || e.name})`);
  }
  if ((res.status === 401 || res.status === 403) && !fresh) return igdb(endpoint, body, override, attempt, true);
  if (res.status === 429 && attempt < 3) { await sleep(1000 * (attempt + 1)); return igdb(endpoint, body, override, attempt + 1, fresh); }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 300); } catch {}
    const err = new HttpError(502, `IGDB-Fehler ${res.status}`);
    err.igdbStatus = res.status;
    err.detail = detail;
    throw err;
  }
  return res.json();
}

// a query with expanded fields; when IGDB rejects one of them (400), again with the basics only.
// The variant that worked is remembered for a day, so the rejected one isn't sent every time.
const variant = new Map();
async function igdbTry(endpoint, bodies, key = endpoint) {
  const known = variant.get(key);
  const start = known && Date.now() - known.ts < 86400000 ? known.i : 0;
  let last;
  for (let i = start; i < bodies.length; i++) {
    try {
      const r = await igdb(endpoint, bodies[i]);
      if (i !== start || !known) variant.set(key, { i, ts: Date.now() });
      return r;
    } catch (e) {
      last = e;
      if (e.igdbStatus !== 400) throw e;
      console.error(`IGDB ${endpoint} 400:`, e.detail);
    }
  }
  throw last;
}

export async function testIgdb(override) {
  const r = await igdb('games', 'fields name; where id = 1942;', override);
  return { ok: Array.isArray(r), sample: r[0]?.name || null };
}

const clean = (q) => String(q || '').replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
const yearOf = (unix) => (unix ? new Date(unix * 1000).getUTCFullYear() : null);
const dateOf = (unix) => (unix ? new Date(unix * 1000).toISOString().slice(0, 10) : null);
const ten = (v) => (v == null ? null : Math.round(v) / 10); // 0–100 → 0–10 with one decimal

// game types: the old "category" enum, or the newer game_type id (looked up once)
const CATEGORY = ['Main Game', 'DLC', 'Expansion', 'Bundle', 'Standalone Expansion', 'Mod', 'Episode', 'Season', 'Remake', 'Remaster', 'Expanded Game', 'Port', 'Fork', 'Pack', 'Update'];
const KIND_DE = {
  'main game': null, dlc: 'DLC', 'dlc addon': 'DLC', 'dlc_addon': 'DLC', expansion: 'Erweiterung', bundle: 'Bundle', 'standalone expansion': 'Eigenständige Erweiterung',
  mod: 'Mod', episode: 'Episode', season: 'Season', remake: 'Remake', remaster: 'Remaster', 'expanded game': 'Erweiterte Fassung', port: 'Portierung',
  fork: 'Abwandlung', pack: 'Paket', update: 'Update',
};
let gameTypes = null;
async function typeNames() {
  if (gameTypes && Date.now() - gameTypes.ts < 7 * 86400000) return gameTypes.map;
  try {
    const r = await igdb('game_types', 'fields *; limit 100;');
    gameTypes = { ts: Date.now(), map: new Map(r.map((t) => [t.id, t.type || t.name])) };
  } catch {
    gameTypes = { ts: Date.now() - 6 * 86400000, map: new Map() };
  }
  return gameTypes.map;
}
function kindOf(g, types) {
  let name = null;
  if (g.game_type != null) name = typeof g.game_type === 'object' ? g.game_type.type : types.get(g.game_type);
  else if (g.category != null) name = CATEGORY[g.category];
  if (!name) return null;
  const k = String(name).toLowerCase().replace(/_/g, ' ');
  return k in KIND_DE ? KIND_DE[k] : name;
}

const GENRE_DE = {
  'Role-playing (RPG)': 'Rollenspiel', Shooter: 'Shooter', Adventure: 'Adventure', Indie: 'Indie', Platform: 'Jump ’n’ Run', Puzzle: 'Puzzle',
  Strategy: 'Strategie', Simulator: 'Simulation', Racing: 'Rennspiel', Sport: 'Sport', Fighting: 'Prügelspiel', "Hack and slash/Beat 'em up": 'Hack and Slay',
  'Real Time Strategy (RTS)': 'Echtzeitstrategie', 'Turn-based strategy (TBS)': 'Rundenstrategie', Tactical: 'Taktik', 'Point-and-click': 'Point & Click',
  Arcade: 'Arcade', 'Visual Novel': 'Visual Novel', 'Card & Board Game': 'Karten & Brett', MOBA: 'MOBA', Music: 'Musik', 'Quiz/Trivia': 'Quiz', Pinball: 'Flipper',
};
const THEME_DE = {
  Action: 'Action', Fantasy: 'Fantasy', 'Science fiction': 'Science-Fiction', Horror: 'Horror', Thriller: 'Thriller', Survival: 'Survival', Historical: 'Historisch',
  Stealth: 'Stealth', Comedy: 'Komödie', Business: 'Wirtschaft', Drama: 'Drama', Sandbox: 'Sandbox', 'Open world': 'Open World', Warfare: 'Krieg',
  Party: 'Party', '4X (explore, expand, exploit, and exterminate)': '4X', Mystery: 'Mystery', Romance: 'Romanze', Kids: 'Kinder',
};

const STEAM_URL = /store\.steampowered\.com\/app\/(\d+)/;
function steamAppOf(g) {
  for (const x of g.external_games || []) {
    if (typeof x !== 'object') continue;
    const steam = x.external_game_source === 1 || x.category === 1 || STEAM_URL.test(x.url || '');
    if (steam && /^\d+$/.test(String(x.uid || ''))) return Number(x.uid);
  }
  for (const w of g.websites || []) {
    const m = typeof w === 'object' && STEAM_URL.exec(w.url || '');
    if (m) return Number(m[1]);
  }
  return null;
}

const DETAIL_FIELDS = [
  'fields *, cover.image_id, artworks.image_id, screenshots.image_id, genres.name, themes.name, platforms.name, platforms.abbreviation, game_modes.name,'
  + ' involved_companies.developer, involved_companies.publisher, involved_companies.company.name, franchises.name, parent_game.name, external_games.*, websites.*;',
  'fields *, cover.image_id, artworks.image_id, genres.name, themes.name, platforms.abbreviation, platforms.name, parent_game.name;',
];

function shortPlatform(p) {
  if (!p || typeof p !== 'object') return null;
  const a = p.abbreviation || p.name;
  return { 'PC (Microsoft Windows)': 'PC', 'Series X|S': 'Xbox Series', XONE: 'Xbox One', PS5: 'PS5', PS4: 'PS4', Switch: 'Switch' }[a] || a;
}

function fromIgdb(g, types) {
  const names = (list) => (list || []).map((x) => (typeof x === 'object' ? x.name : null)).filter(Boolean);
  const genres = [...names(g.genres).map((n) => GENRE_DE[n] || n), ...names(g.themes).filter((n) => n !== 'Erotic' && n !== 'Non-fiction' && n !== 'Educational').map((n) => THEME_DE[n] || n)];
  const companies = { dev: [], pub: [] };
  for (const c of g.involved_companies || []) {
    const n = typeof c === 'object' && c.company?.name;
    if (!n) continue;
    if (c.developer && !companies.dev.includes(n)) companies.dev.push(n);
    if (c.publisher && !companies.pub.includes(n)) companies.pub.push(n);
  }
  const modes = names(g.game_modes);
  const art = (g.artworks || []).find((a) => a?.image_id) || (g.screenshots || []).find((a) => a?.image_id);
  return {
    igdb_id: g.id,
    title: g.name,
    slug: g.slug || null,
    year: yearOf(g.first_release_date),
    release_date: dateOf(g.first_release_date),
    cover: g.cover?.image_id || null,
    artwork: art?.image_id || null,
    summary: g.summary || g.storyline || '',
    genres: JSON.stringify([...new Set(genres)].slice(0, 8)),
    platforms: JSON.stringify([...new Set((g.platforms || []).map(shortPlatform).filter(Boolean))]),
    companies: JSON.stringify(companies),
    franchise: names(g.franchises)[0] || null,
    kind: kindOf(g, types),
    parent: g.parent_game?.name || null,
    total_rating: g.total_rating_count ? Math.round(g.total_rating) : null,
    total_votes: g.total_rating_count || null,
    igdb_rating: g.rating_count ? ten(g.rating) : null,
    igdb_votes: g.rating_count || null,
    critic_rating: g.aggregated_rating_count ? ten(g.aggregated_rating) : null,
    critic_votes: g.aggregated_rating_count || null,
    similar: JSON.stringify((g.similar_games || []).map((x) => (typeof x === 'object' ? x.id : x)).filter(Boolean)),
    multiplayer_only: modes.length && !modes.includes('Single player') ? 1 : 0,
    steam: steamAppOf(g),
  };
}

// full details of several games in one request
async function fetchGames(ids) {
  const out = new Map();
  const types = await typeNames();
  for (const part of chunks([...new Set(ids)].filter((x) => Number(x) > 0), 50)) {
    const r = await igdbTry('games', DETAIL_FIELDS.map((f) => `${f} where id = (${part.join(',')}); limit 50;`), 'details');
    for (const g of r) out.set(g.id, fromIgdb(g, types));
  }
  return out;
}

// how long it takes: hastily = main story, normally = with side content, completely = 100 %; IGDB gives seconds
async function fetchTtb(ids) {
  const out = new Map();
  for (const part of chunks([...new Set(ids)].filter((x) => Number(x) > 0), 100)) {
    try {
      const r = await igdb('game_time_to_beats', `fields *; where game_id = (${part.join(',')}); limit 100;`);
      const h = (s) => (s > 0 ? Math.max(0.5, Math.round((s / 3600) * 2) / 2) : null);
      for (const t of r) {
        const v = { main: h(t.hastily), extra: h(t.normally), full: h(t.completely), count: t.count || 0 };
        if (v.main || v.extra || v.full) out.set(t.game_id, v);
      }
    } catch (e) {
      if (e.code === 'not_configured') throw e;
    }
  }
  return out;
}

// ---------- Steam ----------

async function steamApi(p, params, override) {
  const c = override || steamConfig();
  if (!c.apiKey) throw new HttpError(400, 'Steam ist noch nicht eingerichtet. Bitte unter Einstellungen → Spiele den Web-API-Schlüssel eintragen.');
  const url = new URL(`${STEAM_API}/${p}`);
  url.search = new URLSearchParams({ key: c.apiKey.trim(), format: 'json', ...params });
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw new HttpError(502, `Steam nicht erreichbar (${e.cause?.code || e.name})`);
  }
  if (res.status === 401 || res.status === 403) throw new HttpError(400, 'Steam lehnt den API-Schlüssel ab (403). Bitte den Schlüssel auf steamcommunity.com/dev/apikey prüfen.');
  if (!res.ok) {
    const err = new HttpError(502, `Steam-Fehler ${res.status}`);
    err.steamStatus = res.status;
    throw err;
  }
  return res.json();
}

// SteamID64, profile link (…/profiles/7656… or …/id/name) or the custom name
async function resolveSteamId(input, override) {
  const v = trimSlashes(String(input || '').trim());
  if (!v) throw new HttpError(400, 'Bitte deine Steam-ID oder den Link zu deinem Profil eintragen');
  const id64 = /(?:^|\/profiles\/)(7656\d{13})$/.exec(v);
  if (id64) return id64[1];
  const name = (/\/id\/([^/?#]+)$/.exec(v) || [null, v])[1];
  if (!/^[\w.-]{2,64}$/.test(name)) throw new HttpError(400, 'Das sieht nicht nach einer Steam-ID oder einem Profil-Link aus');
  const r = await steamApi('ISteamUser/ResolveVanityURL/v1/', { vanityurl: name }, override);
  if (r.response?.success !== 1 || !r.response.steamid) throw new HttpError(400, `Kein Steam-Profil „${name}“ gefunden`);
  return r.response.steamid;
}

export async function normalizeSteamId(input, override) {
  return resolveSteamId(input, override);
}

async function ownedGames(override) {
  const c = override || steamConfig();
  const r = await steamApi('IPlayerService/GetOwnedGames/v1/', { steamid: c.steamId, include_appinfo: '1', include_played_free_games: '1' }, override);
  return r.response?.games || null;
}

export async function testSteam(override) {
  const c = override;
  const [p, games] = await Promise.all([
    steamApi('ISteamUser/GetPlayerSummaries/v2/', { steamids: c.steamId }, c),
    ownedGames(c),
  ]);
  const player = p.response?.players?.[0];
  if (!player) throw new HttpError(400, 'Zu dieser Steam-ID gibt es kein Profil');
  return { name: player.personaname, games: games ? games.length : 0, private: !games };
}

// German description from the Steam store (no key needed)
const decode = (s) => decodeEntities(stripTags(s)).trim();
async function steamStore(appid) {
  const res = await fetch(`${STEAM_STORE}/api/appdetails?appids=${appid}&l=german&cc=de`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Steam-Store ${res.status}`);
  const j = await res.json();
  const d = j?.[appid]?.success ? j[appid].data : null;
  if (!d) return null;
  return {
    name: d.name,
    summary: decode(d.short_description),
    genres: (d.genres || []).map((g) => g.description).filter(Boolean),
    developers: d.developers || [],
    publishers: d.publishers || [],
    release: d.release_date?.date || null,
    comingSoon: Boolean(d.release_date?.coming_soon),
  };
}

// ---------- own list ----------

const steamRow = db.prepare('SELECT * FROM game_steam WHERE appid = ?');
const imgUrl = (size, id) => (id ? `/api/games/img/${size}/${id}.jpg` : null);
const steamImg = (appid, file) => (appid ? `/api/games/steamimg/${appid}/${file}` : null);

function shape(row, steam) {
  const s = steam === undefined ? (row.steam_appid ? steamRow.get(row.steam_appid) : null) : steam;
  const minutes = s ? s.playtime : row.playtime;
  const ttb = parse(row.ttb, null);
  const out = {
    ...row,
    genres: parse(row.genres, []),
    platforms: parse(row.platforms, []),
    companies: parse(row.companies, { dev: [], pub: [] }),
    ttb,
    similar: undefined,
    completed: Boolean(row.completed),
    endless: Boolean(row.endless),
    multiplayer_only: Boolean(row.multiplayer_only),
    minutes: minutes || 0,
    owned: Boolean(s),
    steam: s ? { playtime: s.playtime, recent: s.playtime_2w, last_played: s.last_played ? s.last_played * 1000 : null, ach_done: s.ach_done, ach_total: s.ach_total } : null,
    cover_url: imgUrl('t_cover_big', row.cover) || steamImg(row.steam_appid, 'library_600x900.jpg'),
    cover_fallback: row.cover ? null : steamImg(row.steam_appid, 'header.jpg'),
    art_url: imgUrl('t_screenshot_big', row.artwork) || steamImg(row.steam_appid, 'header.jpg'),
  };
  delete out.similar;
  // where the own time stands against the usual length (main story with side content)
  const goal = ttb && (ttb.extra || ttb.main);
  if (goal && !row.endless && minutes) out.progress = Math.min(100, Math.round((minutes / 60 / goal) * 100));
  return out;
}

export function list() {
  const rows = db.prepare('SELECT * FROM games').all();
  const steam = new Map(db.prepare('SELECT * FROM game_steam').all().map((s) => [s.appid, s]));
  return rows.map((r) => {
    const x = shape(r, r.steam_appid ? steam.get(r.steam_appid) || null : null);
    delete x.summary;
    delete x.summary_de;
    delete x.companies;
    return x;
  });
}

export function get(id) {
  const row = db.prepare('SELECT * FROM games WHERE id = ?').get(Number(id));
  if (!row) throw new HttpError(404, 'Spiel nicht in deiner Liste');
  return shape(row);
}

// the German store text for Steam games, fetched once when the game is opened
export async function getFull(id) {
  const row = db.prepare('SELECT id, steam_appid, summary_de, summary_at FROM games WHERE id = ?').get(Number(id));
  if (!row) throw new HttpError(404, 'Spiel nicht in deiner Liste');
  if (row.steam_appid && row.summary_de == null && (!row.summary_at || Date.now() - row.summary_at > 86400000)) {
    try {
      const s = await steamStore(row.steam_appid);
      db.prepare('UPDATE games SET summary_de = ?, summary_at = ? WHERE id = ?').run(s?.summary || '', Date.now(), row.id);
    } catch {
      db.prepare('UPDATE games SET summary_at = ? WHERE id = ?').run(Date.now(), row.id);
    }
  }
  return get(row.id);
}

const inList = db.prepare('SELECT id, status FROM games WHERE igdb_id = ?');
const inListSteam = db.prepare('SELECT id, status FROM games WHERE steam_appid = ?');
const ownedByIgdb = db.prepare('SELECT appid, playtime FROM game_steam WHERE igdb_id = ?');

export async function search(query) {
  const q = clean(query);
  if (q.length < 2) return [];
  const types = await typeNames();
  const r = await igdbTry('games', [
    `search "${q}"; fields *, cover.image_id, platforms.abbreviation, platforms.name; where version_parent = null; limit 40;`,
    `search "${q}"; fields *, cover.image_id; limit 40;`,
  ], 'search');
  const needle = q.toLowerCase();
  const match = (n) => { const t = String(n || '').toLowerCase(); return t === needle ? 0 : t.startsWith(needle) ? 1 : t.includes(needle) ? 2 : 3; };
  return r
    .map((g) => ({ g, m: match(g.name), pop: g.total_rating_count || 0, main: kindOf(g, types) ? 1 : 0 }))
    .sort((a, b) => a.m - b.m || a.main - b.main || b.pop - a.pop)
    .slice(0, 24)
    .map(({ g }) => {
      const own = inList.get(g.id);
      const owned = ownedByIgdb.get(g.id);
      return {
        igdb_id: g.id,
        title: g.name,
        year: yearOf(g.first_release_date),
        release_date: dateOf(g.first_release_date),
        kind: kindOf(g, types),
        platforms: [...new Set((g.platforms || []).map(shortPlatform).filter(Boolean))].slice(0, 5),
        total_rating: g.total_rating_count ? Math.round(g.total_rating) : null,
        cover_url: imgUrl('t_cover_big', g.cover?.image_id),
        own: own ? { id: own.id, status: own.status } : null,
        owned: Boolean(owned),
      };
    });
}

export async function preview(igdbId) {
  const id = Number(igdbId);
  if (!(id > 0)) throw new HttpError(400, 'Ungültiges Spiel');
  const d = (await fetchGames([id])).get(id);
  if (!d) throw new HttpError(404, 'Spiel bei IGDB nicht gefunden');
  const ttb = (await fetchTtb([id])).get(id) || null;
  const own = inList.get(id);
  const owned = (d.steam && steamRow.get(d.steam)) || null;
  let summaryDe = null;
  if (d.steam) summaryDe = (await steamStore(d.steam).catch(() => null))?.summary || null;
  const { steam, ...cols } = d;
  return {
    ...shape({ ...cols, id: null, steam_appid: steam, ttb: JSON.stringify(ttb), summary_de: summaryDe, status: null, completed: 0, endless: cols.multiplayer_only }, owned),
    own: own ? { id: own.id, status: own.status } : null,
  };
}

function insertRow(cols) {
  const keys = Object.keys(cols);
  const info = db.prepare(`INSERT INTO games (${keys.join(', ')}) VALUES (${keys.map((k) => `@${k}`).join(', ')})`).run(cols);
  return Number(info.lastInsertRowid);
}

function initialCols(status, now) {
  const st = STATUSES.includes(status) ? status : 'planned';
  return {
    status: st,
    platform: 'PC (Steam)',
    started_on: st === 'playing' ? isoDay() : null,
    finished_on: st === 'done' ? isoDay() : null,
    added_at: now,
    updated_at: now,
    refreshed_at: now,
  };
}

// columns for a game from its IGDB data; the Steam app id only when no other row has it
function igdbCols(d, ttb) {
  const { steam, ...cols } = d;
  const taken = steam ? inListSteam.get(steam) : null;
  return { ...cols, ttb: ttb ? JSON.stringify(ttb) : null, steam_appid: steam && !taken ? steam : null };
}

export async function add({ igdb_id: igdbId, steam_appid: appidIn, status }) {
  const now = Date.now();
  const igdbIdNum = Number(igdbId) || null;
  const appid = Number(appidIn) || null;
  if (!igdbIdNum && !appid) throw new HttpError(400, 'Ungültiges Spiel');

  if (igdbIdNum) {
    const own = inList.get(igdbIdNum);
    if (own) return get(own.id);
    const d = (await fetchGames([igdbIdNum])).get(igdbIdNum);
    if (!d) throw new HttpError(404, 'Spiel bei IGDB nicht gefunden');
    if (d.steam) {
      const own2 = inListSteam.get(d.steam);
      if (own2) return get(own2.id);
    }
    const ttb = (await fetchTtb([igdbIdNum])).get(igdbIdNum);
    const id = insertRow({ ...igdbCols(d, ttb), ...initialCols(status, now), endless: d.multiplayer_only });
    if (d.steam) db.prepare('UPDATE game_steam SET ignored = 0 WHERE appid = ?').run(d.steam);
    return get(id);
  }
  return get(await addFromSteam(appid, status, now));
}

// a game from the Steam library: with IGDB data when it can be matched, otherwise with what Steam knows
async function addFromSteam(appid, status, now = Date.now(), prefetched) {
  const own = inListSteam.get(appid);
  if (own) return own.id;
  const s = steamRow.get(appid);
  let igdbId = s?.igdb_id || null;
  if (!s?.matched_at && igdbConfigured()) igdbId = (await matchSteam([appid])).get(appid) || null;
  if (igdbId) {
    const ownIgdb = inList.get(igdbId);
    if (ownIgdb) {
      db.prepare('UPDATE games SET steam_appid = COALESCE(steam_appid, ?) WHERE id = ?').run(appid, ownIgdb.id);
      return ownIgdb.id;
    }
    const d = prefetched?.games.get(igdbId) || (igdbConfigured() ? (await fetchGames([igdbId])).get(igdbId) : null);
    if (d) {
      const ttb = prefetched ? prefetched.ttb.get(igdbId) : (await fetchTtb([igdbId])).get(igdbId);
      const id = insertRow({ ...igdbCols({ ...d, steam: appid }, ttb), ...initialCols(status, now), endless: d.multiplayer_only });
      db.prepare('UPDATE game_steam SET ignored = 0 WHERE appid = ?').run(appid);
      return id;
    }
  }
  const store = await steamStore(appid).catch(() => null);
  const title = store?.name || s?.name;
  if (!title) throw new HttpError(404, 'Spiel bei Steam nicht gefunden');
  const id = insertRow({
    title,
    steam_appid: appid,
    summary: '',
    summary_de: store?.summary || null,
    summary_at: store ? now : null,
    genres: JSON.stringify(store?.genres || []),
    platforms: JSON.stringify(['PC']),
    companies: JSON.stringify({ dev: store?.developers || [], pub: store?.publishers || [] }),
    ...initialCols(status, now),
  });
  db.prepare('UPDATE game_steam SET ignored = 0 WHERE appid = ?').run(appid);
  return id;
}

const validDay = (v) => {
  if (v === null || v === '') return null;
  if (!isDate(v)) throw new HttpError(400, 'Ungültiges Datum');
  return v;
};

export function update(id, body) {
  const row = db.prepare('SELECT * FROM games WHERE id = ?').get(Number(id));
  if (!row) throw new HttpError(404, 'Spiel nicht in deiner Liste');
  const set = {};
  if ('status' in body) {
    if (!STATUSES.includes(body.status)) throw new HttpError(400, 'Ungültiger Status');
    set.status = body.status;
    if (body.status === 'playing' && !row.started_on) set.started_on = isoDay();
    if (body.status === 'done' && !row.finished_on) set.finished_on = isoDay();
    if (body.status !== 'done' && row.status === 'done' && !('finished_on' in body)) set.finished_on = null;
  }
  if ('my_rating' in body) {
    // half stars: 0.5 to 10 in steps of 0.5, like the films
    const r = body.my_rating === null || body.my_rating === '' ? null : Math.round(Number(body.my_rating) * 2) / 2;
    if (r !== null && !(r >= 0.5 && r <= 10)) throw new HttpError(400, 'Bewertung zwischen 0,5 und 10');
    set.my_rating = r;
  }
  if ('platform' in body) set.platform = body.platform ? String(body.platform).slice(0, 40) : null;
  if ('completed' in body) set.completed = body.completed ? 1 : 0;
  if ('endless' in body) set.endless = body.endless ? 1 : 0;
  if ('playtime' in body) {
    const m = body.playtime === null || body.playtime === '' ? null : Math.round(Number(body.playtime));
    if (m !== null && !(m >= 0 && m <= 1000000)) throw new HttpError(400, 'Ungültige Spielzeit');
    set.playtime = m;
  }
  if ('started_on' in body) set.started_on = validDay(body.started_on);
  if ('finished_on' in body) set.finished_on = validDay(body.finished_on);
  if ('notes' in body) set.notes = String(body.notes || '').slice(0, 5000) || null;
  if (Object.keys(set).length) {
    set.updated_at = Date.now();
    db.prepare(`UPDATE games SET ${Object.keys(set).map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...set, id: row.id });
  }
  return get(row.id);
}

export function remove(id) {
  const row = db.prepare('SELECT steam_appid FROM games WHERE id = ?').get(Number(id));
  db.prepare('DELETE FROM games WHERE id = ?').run(Number(id));
  // removed on purpose: playing it again on Steam must not bring it back by itself
  if (row?.steam_appid) db.prepare('UPDATE game_steam SET ignored = 1 WHERE appid = ?').run(row.steam_appid);
}

function applyIgdb(rowId, d, ttb) {
  const { steam, igdb_id: _i, ...cols } = d;
  cols.ttb = ttb ? JSON.stringify(ttb) : null;
  cols.refreshed_at = Date.now();
  const row = db.prepare('SELECT steam_appid FROM games WHERE id = ?').get(rowId);
  if (!row.steam_appid && steam && !inListSteam.get(steam)) cols.steam_appid = steam;
  db.prepare(`UPDATE games SET ${Object.keys(cols).map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...cols, id: rowId });
}

export async function refresh(id) {
  const row = db.prepare('SELECT id, igdb_id, steam_appid FROM games WHERE id = ?').get(Number(id));
  if (!row) throw new HttpError(404, 'Spiel nicht in deiner Liste');
  if (row.igdb_id) {
    const d = (await fetchGames([row.igdb_id])).get(row.igdb_id);
    if (d) applyIgdb(row.id, d, (await fetchTtb([row.igdb_id])).get(row.igdb_id));
  } else if (row.steam_appid && igdbConfigured()) {
    // a Steam game without IGDB data: maybe IGDB knows it by now
    db.prepare('UPDATE game_steam SET matched_at = NULL WHERE appid = ?').run(row.steam_appid);
    const igdbId = (await matchSteam([row.steam_appid])).get(row.steam_appid);
    if (igdbId && !inList.get(igdbId)) {
      const d = (await fetchGames([igdbId])).get(igdbId);
      if (d) {
        db.prepare('UPDATE games SET igdb_id = ? WHERE id = ?').run(igdbId, row.id);
        applyIgdb(row.id, d, (await fetchTtb([igdbId])).get(igdbId));
      }
    }
  }
  db.prepare('UPDATE games SET summary_de = NULL, summary_at = NULL, refreshed_at = ? WHERE id = ?').run(Date.now(), row.id);
  return getFull(row.id);
}

// ---------- Steam library ----------

// Steam app ids → IGDB ids, remembered in game_steam
async function matchSteam(appids) {
  const out = new Map();
  const todo = appids.filter(Boolean);
  for (const part of chunks(todo, 50)) {
    let r = [];
    try {
      r = await igdb('external_games', `fields *; where uid = (${part.map((a) => `"${a}"`).join(',')}); limit 500;`);
    } catch (e) {
      if (e.code === 'not_configured') throw e;
      console.error('IGDB-Abgleich Steam:', e.message);
      continue;
    }
    for (const x of r) {
      const steam = x.external_game_source === 1 || x.category === 1 || STEAM_URL.test(x.url || '');
      const appid = Number(x.uid);
      const game = typeof x.game === 'object' ? x.game?.id : x.game;
      if (steam && part.includes(appid) && game && !out.has(appid)) out.set(appid, game);
    }
    const now = Date.now();
    const upd = db.prepare('UPDATE game_steam SET igdb_id = ?, matched_at = ? WHERE appid = ?');
    db.transaction(() => { for (const a of part) upd.run(out.get(a) || null, now, a); })();
  }
  return out;
}

// what runs or is remembered for each account on its own
const mem = perUser(() => ({ syncJob: null, importJob: null, sug: { key: '', ts: 0, value: null } }));
export function syncStatus() {
  return {
    configured: steamConfigured(),
    running: Boolean(mem().syncJob),
    syncedAt: Number(metaGet('steam_synced_at')) || null,
    error: metaGet('steam_error'),
    private: metaGet('steam_private') === '1',
    count: db.prepare('SELECT COUNT(*) AS n FROM game_steam').get().n,
    autoAdd: steamConfig().autoAdd !== false,
  };
}

async function doSync() {
  const games = await ownedGames();
  if (!games) {
    metaSet('steam_private', '1');
    throw new Error('Steam liefert keine Spiele. Ist „Spieldetails“ in den Privatsphäre-Einstellungen auf „Öffentlich“?');
  }
  metaSet('steam_private', '0');
  const now = Date.now();
  const today = isoDay();
  const first = !Number(metaGet('steam_synced_at'));
  const played = [];
  const get1 = db.prepare('SELECT playtime FROM game_steam WHERE appid = ?');
  const ins = db.prepare(`INSERT INTO game_steam (appid, name, playtime, playtime_2w, last_played, first_seen, seen_at) VALUES (@appid, @name, @playtime, @p2w, @last, @now, @now)
    ON CONFLICT(appid) DO UPDATE SET name = excluded.name, playtime = excluded.playtime, playtime_2w = excluded.playtime_2w, last_played = excluded.last_played, seen_at = excluded.seen_at`);
  const log = db.prepare('INSERT INTO game_playlog (appid, day, minutes) VALUES (?, ?, ?) ON CONFLICT(appid, day) DO UPDATE SET minutes = minutes + excluded.minutes');
  db.transaction(() => {
    for (const g of games) {
      const old = get1.get(g.appid);
      const minutes = g.playtime_forever || 0;
      ins.run({ appid: g.appid, name: g.name || `App ${g.appid}`, playtime: minutes, p2w: g.playtime_2weeks || 0, last: g.rtime_last_played || null, now });
      // the play time since the last sync counts for today (from the second sync on)
      if (!first && old && minutes > old.playtime) {
        log.run(g.appid, today, minutes - old.playtime);
        played.push(g.appid);
      }
      if (!first && !old && minutes > 0) {
        log.run(g.appid, today, minutes);
        played.push(g.appid);
      }
    }
  })();
  metaSet('steam_synced_at', now);

  if (igdbConfigured()) {
    const unmatched = db.prepare('SELECT appid FROM game_steam WHERE matched_at IS NULL OR (igdb_id IS NULL AND matched_at < ?) ORDER BY playtime DESC LIMIT 1000').all(now - 30 * 86400000).map((r) => r.appid);
    if (unmatched.length) await matchSteam(unmatched);
  }

  // what was played: planned or paused becomes "Spiele ich"; new games join the list when that is on
  const auto = steamConfig().autoAdd !== false;
  for (const appid of played) {
    const own = db.prepare('SELECT id, status, started_on FROM games WHERE steam_appid = ?').get(appid);
    if (own) {
      if (['planned', 'paused'].includes(own.status)) {
        db.prepare('UPDATE games SET status = ?, started_on = COALESCE(started_on, ?), updated_at = ? WHERE id = ?').run('playing', today, now, own.id);
      } else {
        db.prepare('UPDATE games SET updated_at = ? WHERE id = ?').run(now, own.id);
      }
    } else if (auto && !steamRow.get(appid)?.ignored) {
      try { await addFromSteam(appid, 'playing', now); } catch (e) { console.error('Steam-Spiel aufnehmen:', e.message); }
    }
  }
  await syncAchievements(played);
}

// achievements of the listed Steam games: right after playing, otherwise once a week
async function syncAchievements(played) {
  const c = steamConfig();
  const rows = db.prepare(`SELECT g.steam_appid AS appid, s.ach_at FROM games g JOIN game_steam s ON s.appid = g.steam_appid
    WHERE s.playtime > 0 AND (s.ach_at IS NULL OR s.ach_at < ? OR g.steam_appid IN (${played.map(Number).join(',') || 0}))
    ORDER BY s.ach_at IS NOT NULL, s.last_played DESC LIMIT 20`).all(Date.now() - 7 * 86400000);
  const upd = db.prepare('UPDATE game_steam SET ach_done = ?, ach_total = ?, ach_at = ? WHERE appid = ?');
  for (const r of rows) {
    try {
      const j = await steamApi('ISteamUserStats/GetPlayerAchievements/v1/', { appid: String(r.appid), steamid: c.steamId });
      const list = j.playerstats?.achievements || [];
      upd.run(list.filter((a) => a.achieved).length, list.length, Date.now(), r.appid);
    } catch (e) {
      // games without achievements answer with an error
      upd.run(null, 0, Date.now(), r.appid);
    }
  }
}

export function syncSteam() {
  if (!steamConfigured()) return Promise.reject(new HttpError(400, 'Steam ist noch nicht eingerichtet'));
  const m = mem();
  if (!m.syncJob) {
    m.syncJob = doSync()
      .then(() => metaSet('steam_error', null))
      .catch((e) => { metaSet('steam_error', e.message); console.error('Steam-Abgleich:', e.message); })
      .finally(() => { m.syncJob = null; });
  }
  return m.syncJob;
}

// the Steam library for the import dialog: everything not on the list yet
export function library() {
  const rows = db.prepare(`SELECT s.appid, s.name, s.playtime, s.playtime_2w, s.last_played, s.igdb_id, s.ignored FROM game_steam s
    WHERE NOT EXISTS (SELECT 1 FROM games g WHERE g.steam_appid = s.appid OR (s.igdb_id IS NOT NULL AND g.igdb_id = s.igdb_id))
    ORDER BY s.playtime DESC, s.name`).all();
  return {
    ...syncStatus(),
    items: rows.map((r) => ({ ...r, last_played: r.last_played ? r.last_played * 1000 : null, cover_url: steamImg(r.appid, 'library_600x900.jpg'), ignored: Boolean(r.ignored) })),
  };
}

export function importStatus() {
  const { importJob } = mem();
  return importJob ? { running: !importJob.finished, done: importJob.done, total: importJob.total, failed: importJob.failed } : { running: false, done: 0, total: 0, failed: [] };
}

export function startImport(items) {
  const m = mem();
  if (m.importJob && !m.importJob.finished) throw new HttpError(409, 'Es läuft schon ein Import');
  const list = (Array.isArray(items) ? items : [])
    .map((x) => ({ appid: Number(x?.appid), status: STATUSES.includes(x?.status) ? x.status : 'planned' }))
    .filter((x) => x.appid > 0)
    .slice(0, 2000);
  if (!list.length) throw new HttpError(400, 'Keine Spiele ausgewählt');
  const job = { total: list.length, done: 0, failed: [], finished: false };
  m.importJob = job;
  (async () => {
    // IGDB data for all matched games in a few requests
    let prefetched = null;
    if (igdbConfigured()) {
      try {
        const unmatched = list.filter((x) => !steamRow.get(x.appid)?.matched_at).map((x) => x.appid);
        if (unmatched.length) await matchSteam(unmatched);
        const ids = list.map((x) => steamRow.get(x.appid)?.igdb_id).filter(Boolean);
        prefetched = { games: await fetchGames(ids), ttb: await fetchTtb(ids) };
      } catch (e) { console.error('Import (IGDB):', e.message); }
    }
    for (const x of list) {
      try {
        const now = Date.now();
        await addFromSteam(x.appid, x.status, now, prefetched);
        // imported games keep no invented dates
        const own = inListSteam.get(x.appid);
        if (own) db.prepare('UPDATE games SET started_on = NULL, finished_on = NULL WHERE id = ? AND added_at = ?').run(own.id, now);
      } catch (e) {
        job.failed.push({ appid: x.appid, error: e.message });
      }
      job.done++;
    }
    job.finished = true;
  })().catch((e) => { job.finished = true; console.error('Import:', e); });
  return importStatus();
}

// ---------- suggestions ----------

const WEIGHTS = [[7, 1], [8, 1.5], [9, 2.2], [10, 3]];
function seedWeight(r) {
  if (r == null) return 0.8;
  if (r < 7) return 0;
  const i = Math.min(WEIGHTS.length - 2, Math.floor(r) - 7);
  const [[a, wa], [b, wb]] = [WEIGHTS[i], WEIGHTS[i + 1]];
  return wa + ((Math.min(r, 10) - a) / (b - a)) * (wb - wa);
}

const CARD_FIELDS = 'fields *, cover.image_id;';
async function cards(ids) {
  const out = new Map();
  const types = await typeNames();
  for (const part of chunks([...new Set(ids)], 200)) {
    const r = await igdb('games', `${CARD_FIELDS} where id = (${part.join(',')}); limit 200;`);
    for (const g of r) {
      out.set(g.id, {
        igdb_id: g.id, title: g.name, year: yearOf(g.first_release_date), release_date: dateOf(g.first_release_date), kind: kindOf(g, types),
        cover_url: imgUrl('t_cover_big', g.cover?.image_id), total_rating: g.total_rating_count ? Math.round(g.total_rating) : null,
        votes: g.total_rating_count || 0, summary: g.summary || '', released: g.first_release_date ? g.first_release_date * 1000 < Date.now() : false,
        dlc: Boolean(g.parent_game) || Boolean(g.version_parent),
      });
    }
  }
  return out;
}

export async function suggestions({ onlyOwned = false } = {}) {
  const own = db.prepare('SELECT id, igdb_id, title, status, my_rating, similar, updated_at FROM games').all();
  const known = new Set(own.map((m) => m.igdb_id).filter(Boolean));
  for (const h of db.prepare('SELECT igdb_id FROM game_hidden').all()) known.add(h.igdb_id);
  const owned = new Map(db.prepare('SELECT igdb_id, appid, playtime FROM game_steam WHERE igdb_id IS NOT NULL AND ignored = 0').all().map((s) => [s.igdb_id, s]));

  let mode = 'rated';
  let seeds = own.filter((m) => m.igdb_id && m.my_rating >= 7);
  if (!seeds.length) {
    mode = 'played';
    seeds = own.filter((m) => m.igdb_id && m.my_rating == null && ['done', 'playing'].includes(m.status));
  }
  seeds = seeds.sort((a, b) => (b.my_rating || 0) - (a.my_rating || 0) || b.updated_at - a.updated_at).slice(0, 15);

  const key = JSON.stringify([seeds.map((s) => [s.igdb_id, s.my_rating]), [...known].length, onlyOwned]);
  const sugCache = mem().sug;
  if (sugCache.key === key && Date.now() - sugCache.ts < 6 * 3600000) return sugCache.value;

  let items = [];
  if (seeds.length) {
    // similar games are stored with the game; older rows get them now
    const missing = seeds.filter((s) => s.similar == null);
    if (missing.length) {
      const r = await igdb('games', `fields similar_games; where id = (${missing.map((s) => s.igdb_id).join(',')}); limit 50;`);
      const upd = db.prepare('UPDATE games SET similar = ? WHERE igdb_id = ?');
      for (const g of r) {
        const sim = JSON.stringify(g.similar_games || []);
        upd.run(sim, g.id);
        const s = seeds.find((x) => x.igdb_id === g.id);
        if (s) s.similar = sim;
      }
    }
    const pool = new Map();
    for (const seed of seeds) {
      parse(seed.similar, []).forEach((gid, rank) => {
        if (known.has(gid)) return;
        let c = pool.get(gid);
        if (!c) pool.set(gid, c = { id: gid, score: 0, because: [] });
        c.score += seedWeight(seed.my_rating) * (1 - rank / 15);
        c.because.push({ title: seed.title, weight: seedWeight(seed.my_rating) });
      });
    }
    const ids = [...pool.values()].sort((a, b) => b.score - a.score).slice(0, 150).map((c) => c.id);
    const info = ids.length ? await cards(ids) : new Map();
    items = ids
      .map((id) => ({ ...pool.get(id), ...info.get(id) }))
      .filter((c) => c.title && !c.dlc && c.released && (c.votes >= 5 ? c.total_rating >= 68 : true))
      .map((c) => ({ ...c, score: c.score * (((c.total_rating ?? 70) / 100) ** 4) * (c.votes >= 5 ? 1 : 0.6) }))
      .sort((a, b) => b.score - a.score)
      .map((c) => ({ ...c, because: c.because.sort((a, b) => b.weight - a.weight).map((b) => b.title) }));
    // variety: one favourite may fill only part of the row
    const cap = Math.max(4, Math.ceil(20 / seeds.length) + 2);
    const per = new Map();
    const picked = [];
    const rest = [];
    for (const c of items) {
      const n = per.get(c.because[0]) || 0;
      if (n < cap) { picked.push(c); per.set(c.because[0], n + 1); } else rest.push(c);
    }
    items = [...picked, ...rest];
  }
  if (!items.length && !onlyOwned) {
    // without favourites: what was rated best in the last twelve months
    mode = 'top';
    const now = Math.floor(Date.now() / 1000);
    const r = await igdb('games', `${CARD_FIELDS} where first_release_date > ${now - 365 * 86400} & first_release_date < ${now} & total_rating_count >= 10 & parent_game = null & version_parent = null; sort total_rating desc; limit 60;`);
    const types = await typeNames();
    items = r.filter((g) => !known.has(g.id) && !kindOf(g, types)).map((g) => ({
      igdb_id: g.id, title: g.name, year: yearOf(g.first_release_date), cover_url: imgUrl('t_cover_big', g.cover?.image_id),
      total_rating: Math.round(g.total_rating), summary: g.summary || '', because: [],
    }));
  }
  for (const c of items) c.owned = owned.has(c.igdb_id);
  if (onlyOwned) items = items.filter((c) => c.owned);
  const value = {
    mode,
    seeds: seeds.map((s) => s.title),
    items: items.slice(0, 20).map(({ score, votes, released, dlc, id, ...c }) => c),
    owned: owned.size,
    onlyOwned,
    hidden: db.prepare('SELECT COUNT(*) AS n FROM game_hidden').get().n,
  };
  Object.assign(sugCache, { key, ts: Date.now(), value });
  return value;
}

export function hide(igdbId) {
  const id = Number(igdbId);
  if (!(id > 0)) throw new HttpError(400, 'Ungültiges Spiel');
  db.prepare('INSERT OR REPLACE INTO game_hidden (igdb_id, hidden_at) VALUES (?, ?)').run(id, Date.now());
  mem().sug.key = '';
}

export function unhideAll() {
  db.prepare('DELETE FROM game_hidden').run();
  mem().sug.key = '';
}

export function playing() {
  return list()
    .filter((g) => g.status === 'playing')
    .sort((a, b) => (b.steam?.last_played || b.updated_at || 0) - (a.steam?.last_played || a.updated_at || 0));
}

// ---------- statistics ----------

export function stats(yearParam) {
  const games = db.prepare('SELECT g.*, s.playtime AS steam_time FROM games g LEFT JOIN game_steam s ON s.appid = g.steam_appid').all();
  const logs = db.prepare('SELECT appid, day, minutes FROM game_playlog').all();
  const yearsSet = new Set();
  for (const g of games) if (g.status === 'done' && g.finished_on) yearsSet.add(Number(g.finished_on.slice(0, 4)));
  for (const l of logs) yearsSet.add(Number(l.day.slice(0, 4)));
  const years = [...yearsSet].sort((a, b) => b - a);
  const year = yearParam === 'all' ? null : Number(yearParam) || years[0] || new Date().getFullYear();
  const inYear = (day) => !year || Number(String(day).slice(0, 4)) === year;

  const buckets = year
    ? Array.from({ length: 12 }, (_, i) => ({ key: i, label: new Date(2000, i, 1).toLocaleDateString('de-DE', { month: 'short' }), minutes: 0, finished: 0 }))
    : [...years].reverse().map((y) => ({ key: y, label: String(y), minutes: 0, finished: 0 }));
  const bucket = (day) => buckets.find((b) => b.key === (year ? Number(day.slice(5, 7)) - 1 : Number(day.slice(0, 4))));

  const byApp = new Map(games.filter((g) => g.steam_appid).map((g) => [g.steam_appid, g]));
  const steamNames = new Map(db.prepare('SELECT appid, name FROM game_steam').all().map((s) => [s.appid, s.name]));
  const timeBy = new Map();
  let logged = 0;
  for (const l of logs) {
    if (!inYear(l.day)) continue;
    logged += l.minutes;
    const b = bucket(l.day); if (b) b.minutes += l.minutes;
    timeBy.set(l.appid, (timeBy.get(l.appid) || 0) + l.minutes);
  }
  const finished = games.filter((g) => g.status === 'done' && g.finished_on && inYear(g.finished_on))
    .sort((a, b) => a.finished_on.localeCompare(b.finished_on));
  for (const g of finished) { const b = bucket(g.finished_on); if (b) b.finished++; }

  // most played: in a year from the daily Steam log, over everything from the total play time
  let top;
  if (year) {
    top = [...timeBy.entries()].map(([appid, minutes]) => {
      const g = byApp.get(appid);
      return { title: g?.title || steamNames.get(appid) || `App ${appid}`, id: g?.id || null, minutes, cover_url: g ? shape(g, null).cover_url : steamImg(appid, 'library_600x900.jpg') };
    });
  } else {
    top = games.map((g) => ({ title: g.title, id: g.id, minutes: g.steam_appid ? g.steam_time || 0 : g.playtime || 0, cover_url: shape(g, null).cover_url }));
  }
  top = top.filter((t) => t.minutes > 0).sort((a, b) => b.minutes - a.minutes).slice(0, 6);
  const totalMinutes = year ? logged : games.reduce((a, g) => a + (g.steam_appid ? g.steam_time || 0 : g.playtime || 0), 0);

  const played = games.filter((g) => ['done', 'playing', 'paused'].includes(g.status));
  const genres = new Map();
  for (const g of played) for (const n of parse(g.genres, [])) genres.set(n, (genres.get(n) || 0) + 1);
  const rated = played.filter((g) => g.my_rating != null).map((g) => ({ title: g.title, mine: g.my_rating, critics: g.total_rating != null ? g.total_rating / 10 : null }));
  const both = rated.filter((r) => r.critics != null);
  const avg = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : null);
  const dist = Array.from({ length: 10 }, (_, i) => ({ label: String(i + 1), n: 0 }));
  for (const r of rated) dist[Math.min(9, Math.max(0, Math.ceil(r.mine) - 1))].n++;
  const diff = both.map((t) => ({ ...t, diff: Math.round((t.mine - t.critics) * 10) / 10 })).sort((a, b) => b.diff - a.diff);
  const backlogOwned = db.prepare('SELECT COUNT(*) AS n FROM game_steam s WHERE s.playtime = 0 AND s.ignored = 0 AND NOT EXISTS (SELECT 1 FROM games g WHERE g.steam_appid = s.appid)').get().n;

  return {
    year,
    years,
    since: logs.length ? logs.reduce((a, l) => (l.day < a ? l.day : a), logs[0].day) : null,
    totals: {
      finished: finished.length,
      completed: finished.filter((g) => g.completed).length,
      hours: Math.round(totalMinutes / 60),
      playing: games.filter((g) => g.status === 'playing').length,
      planned: games.filter((g) => g.status === 'planned').length,
      unplayed: backlogOwned,
    },
    timeline: buckets.map((b) => ({ label: b.label, hours: Math.round(b.minutes / 6) / 10, finished: b.finished })),
    finishedList: finished.map((g) => ({ id: g.id, title: g.title, finished_on: g.finished_on, my_rating: g.my_rating, completed: Boolean(g.completed), cover_url: shape(g, null).cover_url })),
    top,
    genres: [...genres.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n).slice(0, 8),
    ratings: {
      count: rated.length,
      mine: avg(rated.map((r) => r.mine)),
      mineOnBoth: avg(both.map((r) => r.mine)),
      criticsOnBoth: avg(both.map((r) => r.critics)),
      dist,
      higher: diff.filter((d) => d.diff >= 0.5).slice(0, 4),
      lower: diff.filter((d) => d.diff <= -0.5).reverse().slice(0, 4),
    },
  };
}

// ---------- image cache ----------
// Covers come through the server like the film posters: faster on repeat, and IGDB/Steam never see the browser.

const IMG_DIR = path.join(DATA_DIR, 'games-cache');
const IGDB_SIZES = new Set(['t_cover_small', 't_cover_big', 't_cover_big_2x', 't_screenshot_med', 't_screenshot_big', 't_720p', 't_thumb']);
const STEAM_FILES = new Set(['library_600x900.jpg', 'header.jpg', 'capsule_231x87.jpg']);
const inflight = new Map();

async function download(urls, target) {
  let last = 404;
  for (const u of urls) {
    let res;
    try {
      res = await fetch(u, { signal: AbortSignal.timeout(15000) });
    } catch (e) {
      last = 502;
      continue;
    }
    if (res.ok && /^image\//.test(res.headers.get('content-type') || 'image/')) {
      const buf = Buffer.from(await res.arrayBuffer());
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, target);
      return target;
    }
    last = res.status === 404 ? 404 : 502;
  }
  // a missing picture is remembered for a day, so the browser doesn't ask Steam again and again
  if (last === 404) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(`${target}.missing`, '');
  }
  throw new HttpError(last, 'Bild nicht verfügbar');
}

function cached(key, target, urls) {
  if (fs.existsSync(target)) return Promise.resolve(target);
  const miss = `${target}.missing`;
  if (fs.existsSync(miss) && Date.now() - fs.statSync(miss).mtimeMs < 86400000) return Promise.reject(new HttpError(404, 'Bild nicht verfügbar'));
  if (!inflight.has(key)) inflight.set(key, download(urls, target).finally(() => inflight.delete(key)));
  return inflight.get(key);
}

export function igdbImage(size, file) {
  if (!IGDB_SIZES.has(size) || !/^[a-z0-9]{4,40}\.jpg$/.test(file)) throw new HttpError(400, 'Ungültiges Bild');
  return cached(`${size}/${file}`, path.join(IMG_DIR, size, file), [`${IGDB_IMG}/${size}/${file}`]);
}

export function steamImage(appid, file) {
  if (!/^\d{1,9}$/.test(String(appid)) || !STEAM_FILES.has(file)) throw new HttpError(400, 'Ungültiges Bild');
  return cached(`steam/${appid}/${file}`, path.join(IMG_DIR, 'steam', `${appid}_${file}`), STEAM_CDN.map((base) => `${base}/${appid}/${file}`));
}

function pruneImages(limit = 300 * 1024 * 1024) {
  const files = [];
  let total = 0;
  for (const dir of fs.existsSync(IMG_DIR) ? fs.readdirSync(IMG_DIR) : []) {
    const d = path.join(IMG_DIR, dir);
    for (const f of fs.readdirSync(d)) {
      const st = fs.statSync(path.join(d, f));
      files.push({ p: path.join(d, f), t: st.mtimeMs, s: st.size });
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

// ---------- background ----------

// IGDB data monthly; games that are not out yet every three days (dates move)
async function refreshStale() {
  if (!igdbConfigured()) return;
  const now = Date.now();
  const today = isoDay();
  const rows = db.prepare(`SELECT id, igdb_id FROM games WHERE igdb_id IS NOT NULL AND (refreshed_at IS NULL OR refreshed_at < ?
    OR ((release_date IS NULL OR release_date >= ?) AND refreshed_at < ?)) ORDER BY refreshed_at LIMIT 50`).all(now - 30 * 86400000, today, now - 3 * 86400000);
  if (!rows.length) return;
  const ids = rows.map((r) => r.igdb_id);
  const [details, ttb] = [await fetchGames(ids), await fetchTtb(ids)];
  for (const r of rows) {
    const d = details.get(r.igdb_id);
    if (d) applyIgdb(r.id, d, ttb.get(r.igdb_id));
    else db.prepare('UPDATE games SET refreshed_at = ? WHERE id = ?').run(now, r.id);
  }
}

// a game on the list comes out today: dashboard message, and push/e-mail when those channels are on
function releasesToday() {
  const today = isoDay();
  if (metaGet('release_check') === today) return;
  metaSet('release_check', today);
  const settings = getSetting('alerts', ALERT_DEFAULTS);
  if (settings.gameReleases === false) return;
  for (const g of db.prepare("SELECT title FROM games WHERE release_date = ? AND status IN ('planned', 'playing', 'paused')").all(today)) {
    const message = `${g.title} erscheint heute`;
    personalAlert('Spiele', message);
    if (settings.ntfy) sendNtfy('ok', 'Neues Spiel', message, undefined, { tags: ['video_game'] }).catch((e) => console.error('ntfy fehlgeschlagen:', e.message));
    if (settings.email) sendMail(`[Nexus] ${message}`, `${new Date().toLocaleString('de-DE')}\n${message}`).catch((e) => console.error('E-Mail fehlgeschlagen:', e.message));
  }
}

export function startGames() {
  const run = (fn) => Promise.resolve().then(fn).catch((e) => console.error('Spiele:', e.message));
  setInterval(() => { try { pruneImages(); } catch (e) { console.error('Spiele-Bild-Cache:', e.message); } }, 6 * 3600000);
  // Steam every two hours: the play time since the last time counts for that day
  const steam = moduleJob('games', () => run(() => steamConfigured() && syncSteam()), { perUser: true });
  setTimeout(steam, 90000);
  setInterval(steam, 2 * 3600000);
  const stale = moduleJob('games', () => run(refreshStale), { perUser: true });
  setTimeout(stale, 120000);
  setInterval(stale, 3 * 3600000);
  const release = moduleJob('games', () => run(() => new Date().getHours() >= 9 && releasesToday()), { perUser: true });
  setTimeout(release, 150000);
  setInterval(release, 30 * 60000);
}
