import crypto from 'node:crypto';
import { currentUser, db, getSetting, personalSchema, perUser, setSetting } from './db.js';
import { HttpError, logLine } from './util.js';

// Development mode rules since February 2026: search max 10 per page, no batch fetches, playlist "items" instead of
// "tracks", library writes through /me/library with URIs. The redirect URI may point to 127.0.0.1 where nothing
// listens; the user pastes the address of the resulting error page.

export const SPOTIFY_DEFAULTS = {
  clientId: '',
  clientSecret: '',
  redirectUri: 'http://127.0.0.1:8888/callback',
  refreshToken: '',
  accessToken: '',
  expiresAt: 0,
  user: null,
  likeAt: null, // rating from which a track is also liked in Spotify, null = off
  playlist: { id: '', min: 9, auto: true },
};

const SCOPES = [
  'user-read-private', 'user-read-email', 'streaming',
  'user-read-playback-state', 'user-modify-playback-state', 'user-read-currently-playing',
  'user-read-recently-played', 'user-top-read',
  'user-library-read', 'user-library-modify', 'user-follow-read', 'user-follow-modify',
  'playlist-read-private', 'playlist-read-collaborative', 'playlist-modify-private', 'playlist-modify-public',
].join(' ');

const API = process.env.SPOTIFY_API_URL || 'https://api.spotify.com/v1';
const ACCOUNTS = process.env.SPOTIFY_ACCOUNTS_URL || 'https://accounts.spotify.com';

personalSchema(() => {
  db.exec(`
  CREATE TABLE IF NOT EXISTS music_ratings (
    track_id TEXT PRIMARY KEY,
    rating REAL,
    note TEXT,
    name TEXT NOT NULL,
    artists TEXT,
    album TEXT,
    album_id TEXT,
    image TEXT,
    duration_ms INTEGER,
    year INTEGER,
    rated_at INTEGER,
    updated_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_music_ratings ON music_ratings(rating);
  CREATE TABLE IF NOT EXISTS music_lyrics (
    track_id TEXT PRIMARY KEY,
    synced TEXT,
    plain TEXT,
    instrumental INTEGER DEFAULT 0,
    fetched_at INTEGER
  );
  `);
});

const cfg = () => getSetting('spotify', SPOTIFY_DEFAULTS);
const mem = perUser(() => ({
  states: new Map(), // state → created at
  refreshing: null,
  blocked: new Map(), // endpoint key → until (ms), after a 429
  player: null,
  cache: new Map(),
  liked: new Map(),
  syncTimer: null,
}));
const save = (patch) => setSetting('spotify', { ...cfg(), ...patch });

// ratings were 0.5–5 until 2026-11-07, now 0.5–10
const toTen = (v) => (v == null ? null : Math.min(10, Math.max(1, Math.round(Number(v) * 2))));
const validRating = (v) => Number.isInteger(v * 2) && v >= 0.5 && v <= 10;
const fmtStars = (n) => String(n).replace('.', ',');
personalSchema(() => {
  const c = cfg();
  if (c.scale === 10) return;
  db.transaction(() => {
    db.prepare('UPDATE music_ratings SET rating = MIN(10, MAX(1, ROUND(rating * 2))) WHERE rating IS NOT NULL').run();
    const patch = { scale: 10, likeAt: toTen(c.likeAt) };
    if (c.playlist) patch.playlist = { ...c.playlist, min: c.playlist.min != null ? toTen(c.playlist.min) : SPOTIFY_DEFAULTS.playlist.min };
    save(patch);
  })();
});

export function publicConfig() {
  const c = cfg();
  return {
    clientId: c.clientId,
    clientSecret: '',
    hasSecret: Boolean(c.clientSecret),
    redirectUri: c.redirectUri,
    likeAt: c.likeAt,
    connected: Boolean(c.refreshToken),
    user: c.refreshToken ? c.user : null,
  };
}

export function mergeConfig(body) {
  const old = cfg();
  if (!currentUser().admin) body = { likeAt: body.likeAt, redirectUri: old.redirectUri };
  const clientId = String(body.clientId ?? old.clientId).trim();
  if (clientId && !/^[0-9a-f]{32}$/i.test(clientId)) throw new HttpError(400, 'Die Client-ID besteht aus 32 Zeichen (0–9, a–f)');
  const redirectUri = String(body.redirectUri || '').trim() || SPOTIFY_DEFAULTS.redirectUri;
  if (!/^(https:\/\/|http:\/\/127\.0\.0\.1[:/]|http:\/\/\[::1\][:/])/.test(redirectUri)) {
    throw new HttpError(400, 'Spotify erlaubt als Redirect-URI nur https://… oder http://127.0.0.1…');
  }
  const like = body.likeAt === null || body.likeAt === '' ? null : Number(body.likeAt);
  const next = {
    ...old,
    clientId,
    clientSecret: body.clientSecret ? String(body.clientSecret).trim() : old.clientSecret,
    redirectUri,
    likeAt: validRating(like) ? like : null,
  };
  if (clientId !== old.clientId) Object.assign(next, { refreshToken: '', accessToken: '', expiresAt: 0, user: null });
  return next;
}

export const saveConfig = (body) => setSetting('spotify', mergeConfig(body));

export function authUrl() {
  const c = cfg();
  if (!c.clientId || !c.clientSecret) throw new HttpError(400, 'Bitte zuerst Client-ID und Client-Secret speichern');
  const { states } = mem();
  const now = Date.now();
  for (const [k, t] of states) if (now - t > 30 * 60000) states.delete(k);
  const state = crypto.randomBytes(12).toString('hex');
  states.set(state, now);
  const q = new URLSearchParams({ response_type: 'code', client_id: c.clientId, scope: SCOPES, redirect_uri: c.redirectUri, state, show_dialog: 'true' });
  return `${ACCOUNTS}/authorize?${q}`;
}

async function tokenRequest(params, c = cfg()) {
  const res = await fetch(`${ACCOUNTS}/api/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`,
    },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(12000),
  }).catch(() => { throw new HttpError(502, 'Spotify ist nicht erreichbar'); });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (data.error === 'invalid_client') throw new HttpError(400, 'Client-ID oder Client-Secret ist falsch');
    if (data.error === 'invalid_grant') {
      if (params.grant_type === 'refresh_token') {
        save({ refreshToken: '', accessToken: '', expiresAt: 0 });
        throw new HttpError(409, 'Die Spotify-Anmeldung ist abgelaufen. Bitte in den Einstellungen neu verbinden.');
      }
      throw new HttpError(400, 'Der Anmeldecode ist ungültig oder abgelaufen. Bitte die Anmeldung wiederholen und die Adresse gleich danach einfügen.');
    }
    throw new HttpError(502, `Spotify-Anmeldung fehlgeschlagen: ${data.error_description || data.error || res.status}`);
  }
  return data;
}

// requireState: a plain browser request without the portal's CSRF header must carry a state from authUrl(), otherwise
// any page could link the portal to another Spotify account.
export async function connect(input, { requireState = false } = {}) {
  const c = cfg();
  const text = String(input || '').trim();
  if (!text) throw new HttpError(400, 'Bitte die Adresse aus der Adresszeile einfügen');
  let code = text;
  let state = null;
  if (/[?&](code|error)=|^https?:/i.test(text)) {
    let u;
    try { u = new URL(text.includes('://') ? text : `http://x/${text.replace(/^[^?]*/, '')}`); } catch { throw new HttpError(400, 'Das ist keine gültige Adresse'); }
    if (u.searchParams.get('error')) throw new HttpError(400, u.searchParams.get('error') === 'access_denied' ? 'Die Anmeldung wurde bei Spotify abgebrochen' : `Spotify meldet: ${u.searchParams.get('error')}`);
    code = u.searchParams.get('code');
    state = u.searchParams.get('state');
    if (!code) throw new HttpError(400, 'In der Adresse steht kein Anmeldecode (…?code=…)');
  }
  if (requireState && !state) throw new HttpError(400, 'Diese Anmeldung gehört nicht zu diesem Portal oder ist zu alt. Bitte „Bei Spotify anmelden“ erneut klicken.');
  if (state) {
    const { states } = mem();
    if (!states.has(state)) throw new HttpError(400, 'Diese Anmeldung gehört nicht zu diesem Portal oder ist zu alt. Bitte „Bei Spotify anmelden“ erneut klicken.');
    states.delete(state);
  }
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: c.redirectUri }, c);
  save({ refreshToken: t.refresh_token, accessToken: t.access_token, expiresAt: Date.now() + (t.expires_in - 60) * 1000 });
  const me = await call('GET', '/me');
  save({ user: { id: me.id, name: me.display_name || me.id, image: me.images?.[0]?.url || null } });
  return publicConfig();
}

export async function playerToken() {
  const token = await accessToken();
  return { token, expires_at: cfg().expiresAt };
}

export function disconnect() {
  save({ refreshToken: '', accessToken: '', expiresAt: 0, user: null });
}

async function accessToken(force = false) {
  const c = cfg();
  if (!c.refreshToken) throw new HttpError(409, 'Spotify ist nicht verbunden');
  if (!force && c.accessToken && c.expiresAt > Date.now()) return c.accessToken;
  const m = mem();
  m.refreshing ||= tokenRequest({ grant_type: 'refresh_token', refresh_token: c.refreshToken }, c)
    .then((t) => {
      save({ accessToken: t.access_token, expiresAt: Date.now() + (t.expires_in - 60) * 1000, ...(t.refresh_token ? { refreshToken: t.refresh_token } : {}) });
      return t.access_token;
    })
    .finally(() => { m.refreshing = null; });
  return m.refreshing;
}

// Spotify keeps a quota per endpoint, so a used-up /me/top/tracks must not block the player as well.
const endpointKey = (method, path) => `${method} ${path.replace(/\/[A-Za-z0-9]{22}(?=\/|$)/g, '/:id')}`;
const waitText = (ms) => {
  const s = Math.ceil(ms / 1000);
  return s >= 90 ? `${Math.ceil(s / 60)} min` : `${s} s`;
};
const rateLimited = (ms) => new HttpError(429, `Spotify bremst gerade. Bitte in ${waitText(ms)} erneut versuchen.`);
export async function call(method, path, { query, body, retry = true } = {}) {
  const key = endpointKey(method, path);
  const { blocked } = mem();
  const until = blocked.get(key) || 0;
  if (Date.now() < until) throw rateLimited(until - Date.now());
  if (method !== 'GET') mem().player = null; // any command changes what /me/player reports
  const token = await accessToken();
  const qs = query ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== ''))}` : '';
  let res;
  try {
    res = await fetch(`${API}${path}${qs}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new HttpError(502, 'Spotify ist nicht erreichbar');
  }
  if (res.status === 401 && retry) {
    await accessToken(true);
    return call(method, path, { query, body, retry: false });
  }
  if (res.status === 429) {
    // honour the full Retry-After (the daily quota asks for minutes to hours); retrying earlier only extends it
    const wait = Math.min(24 * 3600, Number(res.headers.get('retry-after')) || 5);
    blocked.set(key, Date.now() + wait * 1000);
    console.warn(logLine(`Spotify 429 auf ${key}, warte ${wait} s`));
    throw rateLimited(wait * 1000);
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const msg = data?.error?.message || '';
    const reason = data?.error?.reason || '';
    if (res.status === 404 && (reason === 'NO_ACTIVE_DEVICE' || /active device/i.test(msg))) {
      throw new HttpError(409, 'Kein aktives Spotify-Gerät. Öffne Spotify auf Handy, PC oder Lautsprecher und starte kurz etwas.');
    }
    if (res.status === 403 && reason === 'PREMIUM_REQUIRED') throw new HttpError(403, 'Für die Steuerung braucht das Spotify-Konto Premium');
    if (res.status === 403 && /user may not be registered|not registered/i.test(msg)) {
      throw new HttpError(403, 'Dein Spotify-Konto ist in der App nicht freigeschaltet. Im Spotify-Dashboard unter „User Management“ eintragen.');
    }
    if (res.status === 403 && /restrict/i.test(msg)) throw new HttpError(409, 'Das geht auf diesem Gerät gerade nicht (von Spotify eingeschränkt)');
    throw new HttpError(res.status >= 500 ? 502 : res.status, `Spotify: ${msg || `Fehler ${res.status}`}`);
  }
  return data;
}

function ratingsFor(ids) {
  const out = {};
  if (!ids.length) return out;
  const rows = db.prepare(`SELECT track_id, rating, note FROM music_ratings WHERE track_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  for (const r of rows) out[r.track_id] = r;
  return out;
}

const pickImage = (images, min = 200) => {
  if (!images?.length) return null;
  const sorted = [...images].sort((a, b) => (a.width || 0) - (b.width || 0));
  return (sorted.find((i) => (i.width || 0) >= min) || sorted[sorted.length - 1]).url;
};
const yearOf = (d) => (d ? Number(String(d).slice(0, 4)) || null : null);

export function track(t, album) {
  if (!t || !t.id || (t.type && t.type !== 'track')) return null;
  const al = t.album || album || {};
  return {
    id: t.id,
    uri: t.uri,
    name: t.name,
    artists: (t.artists || []).map((a) => ({ id: a.id, name: a.name })),
    album: { id: al.id || null, name: al.name || '', image: pickImage(al.images) },
    duration_ms: t.duration_ms,
    explicit: Boolean(t.explicit),
    year: yearOf(al.release_date),
    playable: t.is_playable !== false,
  };
}

function rate(tracks) {
  const list = tracks.filter(Boolean);
  const r = ratingsFor([...new Set(list.map((t) => t.id))]);
  return list.map((t) => ({ ...t, rating: r[t.id]?.rating ?? null, note: r[t.id]?.note ?? null }));
}

const albumCard = (a) => ({
  id: a.id, uri: a.uri, name: a.name, image: pickImage(a.images), year: yearOf(a.release_date), type: a.album_type,
  artists: (a.artists || []).map((x) => ({ id: x.id, name: x.name })), total: a.total_tracks,
});
const artistCard = (a) => ({ id: a.id, uri: a.uri, name: a.name, image: pickImage(a.images), genres: a.genres || [] });
const playlistCard = (p) => ({
  id: p.id, uri: p.uri, name: p.name, image: pickImage(p.images), owner: p.owner?.display_name || p.owner?.id,
  mine: p.owner?.id === cfg().user?.id || p.collaborative,
  total: p.items?.total ?? p.tracks?.total ?? null,
});

// when Spotify refuses (429), the last good answer is served
async function cached(key, ttl, fn) {
  const { cache } = mem();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  try {
    const value = await fn();
    cache.set(key, { at: Date.now(), value });
    return value;
  } catch (e) {
    if (hit && e.status === 429) return hit.value;
    throw e;
  }
}

export async function home(range = 'short_term') {
  range = ['short_term', 'medium_term', 'long_term'].includes(range) ? range : 'short_term';
  const [recent, top] = await Promise.all([
    cached('recent', 2 * 60_000, () => call('GET', '/me/player/recently-played', { query: { limit: 50 } })),
    cached(`top:${range}`, 6 * 3600_000, () => call('GET', '/me/top/tracks', { query: { limit: 30, time_range: range } })),
  ]);
  const seen = new Set();
  const recentTracks = [];
  for (const it of recent?.items || []) {
    const t = track(it.track);
    if (!t || seen.has(t.id)) continue;
    seen.add(t.id);
    recentTracks.push({ ...t, played_at: it.played_at });
  }
  return { recent: rate(recentTracks), top: rate((top?.items || []).map((t) => track(t))) };
}

export async function search(q, type = 'track', offset = 0) {
  q = String(q || '').trim();
  if (q.length < 2) return { items: [], total: 0 };
  if (!['track', 'album', 'artist', 'playlist'].includes(type)) type = 'track';
  const data = await call('GET', '/search', { query: { q, type, limit: 10, offset: Math.max(0, Math.min(990, Number(offset) || 0)) } });
  const page = data?.[`${type}s`] || {};
  const items = (page.items || []).filter(Boolean);
  const map = { track: (x) => track(x), album: albumCard, artist: artistCard, playlist: playlistCard };
  const mapped = items.map(map[type]).filter(Boolean);
  return { items: type === 'track' ? rate(mapped) : mapped, total: page.total || 0, next: page.next ? (Number(offset) || 0) + 10 : null };
}

export async function album(id) {
  const a = await call('GET', `/albums/${encodeURIComponent(id)}`);
  const tracks = [...(a.tracks?.items || [])];
  let next = a.tracks?.next;
  while (next && tracks.length < 500) {
    const page = await call('GET', `/albums/${encodeURIComponent(id)}/tracks`, { query: { limit: 50, offset: tracks.length } });
    tracks.push(...(page.items || []));
    next = page.next;
  }
  return { ...albumCard(a), label: a.label || null, release_date: a.release_date, tracks: rate(tracks.map((t) => track(t, a))) };
}

export async function artist(id) {
  const [a, albums] = await Promise.all([
    call('GET', `/artists/${encodeURIComponent(id)}`),
    call('GET', `/artists/${encodeURIComponent(id)}/albums`, { query: { include_groups: 'album,single', limit: 50 } }),
  ]);
  // Spotify removed its top-tracks endpoint
  const mine = db.prepare("SELECT * FROM music_ratings WHERE artists LIKE ? ORDER BY rating DESC, updated_at DESC").all(`%"id":"${String(id).replace(/[%_"]/g, '')}"%`).map(rowOut);
  const seen = new Set();
  const list = (albums?.items || []).map(albumCard).filter((x) => {
    const k = `${x.name.toLowerCase()}|${x.type}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { ...artistCard(a), albums: list.filter((x) => x.type === 'album'), singles: list.filter((x) => x.type !== 'album'), rated: mine };
}

export async function playlists() {
  const out = [];
  let offset = 0;
  for (;;) {
    const page = await call('GET', '/me/playlists', { query: { limit: 50, offset } });
    out.push(...(page.items || []).filter(Boolean).map(playlistCard));
    if (!page.next || out.length >= 500) break;
    offset += 50;
  }
  return out;
}

export async function playlist(id) {
  const p = await call('GET', `/playlists/${encodeURIComponent(id)}`);
  const card = playlistCard(p);
  const page = p.items || p.tracks;
  if (!page) return { ...card, tracks: [], restricted: true };
  const entries = [...(page.items || [])];
  let next = page.next;
  while (next && entries.length < 1000) {
    const more = await call('GET', `/playlists/${encodeURIComponent(id)}/items`, { query: { limit: 100, offset: entries.length } });
    entries.push(...(more.items || []));
    next = more.next;
  }
  return { ...card, description: p.description || '', tracks: rate(entries.map((e) => track(e.item || e.track))) };
}

export async function saved(offset = 0) {
  const page = await call('GET', '/me/tracks', { query: { limit: 50, offset: Math.max(0, Number(offset) || 0) } });
  return {
    items: rate((page.items || []).map((x) => (x.track ? { ...track(x.track), added_at: x.added_at } : null)).filter((t) => t?.id)),
    total: page.total || 0,
    next: page.next ? (Number(offset) || 0) + 50 : null,
  };
}

// every open tab polls this: they share one request
function rawPlayer() {
  const m = mem();
  if (m.player && Date.now() - m.player.at < 2500) return m.player.promise;
  const entry = { at: Date.now(), promise: call('GET', '/me/player', { query: { additional_types: 'track' } }) };
  entry.promise.catch(() => { if (m.player === entry) m.player = null; });
  m.player = entry;
  return entry.promise;
}

export async function player() {
  const { liked: likedCache } = mem();
  const p = await rawPlayer();
  if (!p) return { active: false };
  const t = p.item?.type === 'track' ? rate([track(p.item)])[0] : null;
  let liked = null;
  if (t) {
    if (!likedCache.has(t.uri)) {
      if (likedCache.size > 500) likedCache.clear();
      const ask = call('GET', '/me/library/contains', { query: { uris: t.uri } })
        .then((r) => (Array.isArray(r) ? Boolean(r[0]) : null), () => null)
        .then((v) => { if (v == null && likedCache.get(t.uri) === ask) likedCache.delete(t.uri); return v; });
      likedCache.set(t.uri, ask);
    }
    liked = await likedCache.get(t.uri);
  }
  return {
    active: true,
    playing: Boolean(p.is_playing),
    progress_ms: p.progress_ms || 0,
    shuffle: Boolean(p.shuffle_state),
    repeat: p.repeat_state || 'off',
    device: p.device ? { id: p.device.id, name: p.device.name, type: p.device.type, volume: p.device.volume_percent, canVolume: p.device.supports_volume !== false } : null,
    context: p.context?.uri || null,
    track: t,
    liked,
    episode: p.item && p.item.type !== 'track' ? { name: p.item.name, show: p.item.show?.name } : null,
  };
}

export async function devices() {
  const d = await call('GET', '/me/player/devices');
  return (d?.devices || []).map((x) => ({ id: x.id, name: x.name, type: x.type, active: x.is_active, restricted: x.is_restricted, volume: x.volume_percent }));
}

export async function play({ uris, context, offset, device } = {}) {
  const body = {};
  if (context) {
    body.context_uri = context;
    if (offset) body.offset = { uri: offset };
  } else if (Array.isArray(uris) && uris.length) {
    body.uris = uris.slice(0, 100);
  }
  let target = device || null;
  // With shuffle on, Spotify starts a random song instead of the chosen one: shuffle off, start it, shuffle back on.
  let reshuffle = false;
  if (body.uris || body.offset) {
    const cur = await call('GET', '/me/player').catch(() => null);
    if (cur?.shuffle_state) {
      reshuffle = await call('PUT', '/me/player/shuffle', { query: { state: 'false' } }).then(() => true, () => false);
    }
  }
  const go = () => call('PUT', '/me/player/play', { query: { device_id: target }, body: Object.keys(body).length ? body : undefined });
  try {
    try {
      await go();
    } catch (e) {
      if (e.status !== 409 || target) throw e;
      const list = await devices();
      const pick = list.find((d) => !d.restricted);
      if (!pick) throw e;
      target = pick.id;
      await go();
    }
  } finally {
    if (reshuffle) {
      await new Promise((r) => setTimeout(r, 500));
      await call('PUT', '/me/player/shuffle', { query: { state: 'true', device_id: target } }).catch(() => {});
    }
  }
  return { ok: true };
}

export async function control(action, value) {
  switch (action) {
    case 'pause': return call('PUT', '/me/player/pause');
    case 'resume': return play({});
    case 'next': return call('POST', '/me/player/next');
    case 'previous': return call('POST', '/me/player/previous');
    case 'seek': return call('PUT', '/me/player/seek', { query: { position_ms: Math.max(0, Math.round(Number(value) || 0)) } });
    case 'volume': return call('PUT', '/me/player/volume', { query: { volume_percent: Math.max(0, Math.min(100, Math.round(Number(value) || 0))) } });
    case 'shuffle': return call('PUT', '/me/player/shuffle', { query: { state: value ? 'true' : 'false' } });
    case 'repeat': return call('PUT', '/me/player/repeat', { query: { state: ['off', 'track', 'context'].includes(value) ? value : 'off' } });
    case 'transfer': {
      // device id, or { id, play: false } to move without starting
      const t = value && typeof value === 'object' ? value : { id: value, play: true };
      return call('PUT', '/me/player', { body: { device_ids: [String(t.id)], play: t.play !== false } });
    }
    case 'queue': return call('POST', '/me/player/queue', { query: { uri: String(value) } });
    default: throw new HttpError(400, 'Unbekannte Aktion');
  }
}

export async function setLiked(uri, liked) {
  if (!/^spotify:track:[A-Za-z0-9]+$/.test(String(uri))) throw new HttpError(400, 'Ungültiger Song');
  await call(liked ? 'PUT' : 'DELETE', '/me/library', { query: { uris: uri } });
  mem().liked.set(uri, Boolean(liked));
  return { liked: Boolean(liked) };
}

function rowOut(r) {
  let artists = [];
  try { artists = JSON.parse(r.artists || '[]'); } catch {}
  return {
    id: r.track_id, uri: `spotify:track:${r.track_id}`, name: r.name, artists,
    album: { id: r.album_id, name: r.album, image: r.image }, duration_ms: r.duration_ms, year: r.year,
    rating: r.rating, note: r.note, rated_at: r.rated_at, updated_at: r.updated_at,
  };
}

export const ratings = () => db.prepare('SELECT * FROM music_ratings WHERE rating IS NOT NULL OR note IS NOT NULL ORDER BY updated_at DESC').all().map(rowOut);

export async function rateTrack(id, body) {
  if (!/^[A-Za-z0-9]{10,40}$/.test(id)) throw new HttpError(400, 'Ungültiger Song');
  const raw = body.rating === null || body.rating === '' || body.rating === undefined ? null : Number(body.rating);
  const rating = raw == null ? null : Math.round(raw * 2) / 2;
  if (rating != null && !validRating(rating)) throw new HttpError(400, 'Bewertung von 0,5 bis 10 Sternen');
  const note = body.note === undefined ? undefined : String(body.note || '').trim().slice(0, 2000) || null;
  const old = db.prepare('SELECT * FROM music_ratings WHERE track_id = ?').get(id);
  const finalNote = note === undefined ? old?.note ?? null : note;

  if (rating == null && !finalNote) {
    db.prepare('DELETE FROM music_ratings WHERE track_id = ?').run(id);
    scheduleSync();
    return { id, rating: null, note: null };
  }
  let t = body.track && body.track.id === id && body.track.name ? body.track : null;
  if (!t && !old) t = track(await call('GET', `/tracks/${encodeURIComponent(id)}`));
  const now = Date.now();
  const meta = t
    ? {
      name: String(t.name).slice(0, 300),
      artists: JSON.stringify((t.artists || []).slice(0, 10).map((a) => ({ id: String(a.id || ''), name: String(a.name || '') }))),
      album: t.album?.name ? String(t.album.name).slice(0, 300) : null,
      album_id: t.album?.id || null,
      image: /^https:\/\/[a-z0-9.-]+\.(scdn\.co|spotifycdn\.com)\//.test(t.album?.image || '') ? t.album.image : null,
      duration_ms: Number(t.duration_ms) || null,
      year: Number(t.year) || null,
    }
    : old;
  db.prepare(`INSERT INTO music_ratings (track_id, rating, note, name, artists, album, album_id, image, duration_ms, year, rated_at, updated_at)
    VALUES (@id, @rating, @note, @name, @artists, @album, @album_id, @image, @duration_ms, @year, @now, @now)
    ON CONFLICT(track_id) DO UPDATE SET rating = @rating, note = @note, name = @name, artists = @artists, album = @album, album_id = @album_id,
      image = @image, duration_ms = @duration_ms, year = @year, updated_at = @now`)
    .run({ id, rating, note: finalNote, now, name: meta.name, artists: meta.artists, album: meta.album, album_id: meta.album_id, image: meta.image, duration_ms: meta.duration_ms, year: meta.year });

  let liked = null;
  const { likeAt } = cfg();
  if (likeAt && rating != null && rating >= likeAt && (old?.rating == null || old.rating < likeAt)) {
    liked = await setLiked(`spotify:track:${id}`, true).then(() => true).catch(() => null);
  }
  if ((old?.rating ?? null) !== rating) scheduleSync();
  return { ...rowOut(db.prepare('SELECT * FROM music_ratings WHERE track_id = ?').get(id)), liked };
}

export function playlistInfo() {
  const p = { ...SPOTIFY_DEFAULTS.playlist, ...(cfg().playlist || {}) };
  const count = db.prepare('SELECT COUNT(*) n FROM music_ratings WHERE rating >= ?').get(p.min).n;
  return { ...p, count, url: p.id ? `https://open.spotify.com/playlist/${p.id}` : null, syncedAt: p.syncedAt || null, error: p.error || null };
}

export async function syncPlaylist({ min, auto } = {}) {
  const c = cfg();
  const p = { ...SPOTIFY_DEFAULTS.playlist, ...(c.playlist || {}) };
  if (min !== undefined) {
    const m = Math.round(Number(min) * 2) / 2;
    if (!validRating(m)) throw new HttpError(400, 'Mindestbewertung von 0,5 bis 10');
    p.min = m;
  }
  if (auto !== undefined) p.auto = Boolean(auto);
  const uris = db.prepare('SELECT track_id FROM music_ratings WHERE rating >= ? ORDER BY rating DESC, updated_at DESC').all(p.min).map((r) => `spotify:track:${r.track_id}`);
  const name = `Nexus ★ ab ${fmtStars(p.min)}`;
  const description = `Alle Songs, die ich in Nexus mit mindestens ${fmtStars(p.min)} von 10 Sternen bewertet habe. Wird automatisch aktualisiert.`;

  if (p.id) {
    const exists = await call('GET', `/playlists/${p.id}`, { query: { fields: 'id,name' } }).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (!exists) p.id = '';
    else if (exists.name !== name) await call('PUT', `/playlists/${p.id}`, { body: { name, description } });
  }
  if (!p.id) {
    const created = await call('POST', '/me/playlists', { body: { name, description, public: false } });
    p.id = created.id;
  }
  await call('PUT', `/playlists/${p.id}/items`, { body: { uris: uris.slice(0, 100) } });
  for (let i = 100; i < uris.length; i += 100) await call('POST', `/playlists/${p.id}/items`, { body: { uris: uris.slice(i, i + 100) } });
  save({ playlist: { ...p, syncedAt: Date.now(), error: null } });
  return playlistInfo();
}

export function setPlaylistOptions({ min, auto }) {
  const p = { ...SPOTIFY_DEFAULTS.playlist, ...(cfg().playlist || {}) };
  if (min !== undefined && validRating(Number(min))) p.min = Number(min);
  if (auto !== undefined) p.auto = Boolean(auto);
  save({ playlist: p });
  if (p.id && p.auto) scheduleSync(1000);
  return playlistInfo();
}

function scheduleSync(ms = 20000) {
  const p = cfg().playlist || {};
  if (!p.id || !p.auto || !cfg().refreshToken) return;
  const m = mem();
  clearTimeout(m.syncTimer);
  m.syncTimer = setTimeout(() => {
    syncPlaylist().catch((e) => save({ playlist: { ...(cfg().playlist || {}), error: e.message } }));
  }, ms);
  m.syncTimer.unref?.();
}

const LRCLIB = process.env.LRCLIB_URL || 'https://lrclib.net/api';
const MISS_TTL = 7 * 86400000;

// by hand and capped: one expression takes quadratic time on long runs of spaces or " - "
function cleanTitle(s) {
  let t = String(s || '').slice(0, 300);
  const dash = t.search(/\s-\s/);
  if (dash >= 0 && /remaster|version|edit|live|mono|stereo|mix/i.test(t.slice(dash))) t = t.slice(0, dash);
  return t.replace(/[([](?:feat\.|ft\.|with |remaster|live|bonus|deluxe)[^)\]]{0,300}[)\]]/gi, ' ').replace(/\s+/g, ' ').trim();
}

async function lrclib(path, query) {
  const res = await fetch(`${LRCLIB}${path}?${new URLSearchParams(query)}`, {
    headers: { 'User-Agent': 'Nexus-Homelab-Portal/1.0 (self-hosted)' },
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (!res) throw new HttpError(502, 'Songtext-Dienst nicht erreichbar');
  if (res.status === 404) return null;
  if (!res.ok) throw new HttpError(502, `Songtext-Dienst meldet Fehler ${res.status}`);
  return res.json();
}

export async function lyrics(id, { name, artist, album, duration } = {}) {
  if (!/^[A-Za-z0-9]{10,40}$/.test(id)) throw new HttpError(400, 'Ungültiger Song');
  const cached = db.prepare('SELECT * FROM music_lyrics WHERE track_id = ?').get(id);
  const found = (r) => Boolean(r && (r.synced || r.plain || r.instrumental));
  if (cached && (found(cached) || Date.now() - cached.fetched_at < MISS_TTL)) {
    return { synced: cached.synced, plain: cached.plain, instrumental: Boolean(cached.instrumental), found: found(cached) };
  }
  if (!name || !artist) {
    const t = track(await call('GET', `/tracks/${encodeURIComponent(id)}`));
    name = t.name; artist = t.artists[0]?.name; album = t.album?.name; duration = t.duration_ms;
  }
  const secs = Math.round(Number(duration) / 1000) || undefined;
  let hit = await lrclib('/get', { track_name: name, artist_name: artist, ...(album ? { album_name: album } : {}), ...(secs ? { duration: secs } : {}) });
  if (!found(hit && { synced: hit.syncedLyrics, plain: hit.plainLyrics, instrumental: hit.instrumental })) {
    const list = await lrclib('/search', { track_name: cleanTitle(name), artist_name: artist }) || [];
    const near = list.filter((x) => !secs || Math.abs((x.duration || 0) - secs) <= 6);
    hit = near.sort((a, b) => Number(Boolean(b.syncedLyrics)) - Number(Boolean(a.syncedLyrics))
      || Math.abs((a.duration || 0) - (secs || 0)) - Math.abs((b.duration || 0) - (secs || 0)))[0] || null;
  }
  const row = {
    synced: hit?.syncedLyrics || null,
    plain: hit?.plainLyrics || null,
    instrumental: hit?.instrumental ? 1 : 0,
  };
  db.prepare(`INSERT INTO music_lyrics (track_id, synced, plain, instrumental, fetched_at) VALUES (@id, @synced, @plain, @instrumental, @now)
    ON CONFLICT(track_id) DO UPDATE SET synced = @synced, plain = @plain, instrumental = @instrumental, fetched_at = @now`)
    .run({ id, ...row, now: Date.now() });
  return { synced: row.synced, plain: row.plain, instrumental: Boolean(row.instrumental), found: found(row) };
}

export async function queue() {
  const q = await call('GET', '/me/player/queue');
  const seen = new Map();
  const items = (q?.queue || []).map((x) => track(x)).filter(Boolean).slice(0, 30)
    // Spotify repeats the context to fill the list; number duplicates instead of dropping them
    .map((t) => { const n = (seen.get(t.id) || 0) + 1; seen.set(t.id, n); return { ...t, key: `${t.id}-${n}` }; });
  return { current: q?.currently_playing ? rate([track(q.currently_playing)].filter(Boolean))[0] || null : null, items: rate(items) };
}

export async function saveYearPlaylist(year, limit = 50) {
  year = Number(year);
  if (!(year >= 2000 && year <= 2100)) throw new HttpError(400, 'Ungültiges Jahr');
  const from = new Date(year, 0, 1).getTime();
  const to = new Date(year + 1, 0, 1).getTime();
  const uris = db.prepare('SELECT track_id FROM music_ratings WHERE rating IS NOT NULL AND rated_at >= ? AND rated_at < ? ORDER BY rating DESC, rated_at ASC LIMIT ?')
    .all(from, to, Math.max(5, Math.min(100, Number(limit) || 50))).map((r) => `spotify:track:${r.track_id}`);
  if (!uris.length) throw new HttpError(400, `In ${year} hast du noch keine Songs bewertet`);
  const c = cfg();
  const years = { ...(c.yearPlaylists || {}) };
  let id = years[year];
  const name = `Nexus Rückblick ${year}`;
  if (id) {
    const exists = await call('GET', `/playlists/${id}`, { query: { fields: 'id' } }).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (!exists) id = null;
  }
  if (!id) {
    const created = await call('POST', '/me/playlists', { body: { name, description: `Meine bestbewerteten Songs aus ${year}, aus Nexus.`, public: false } });
    id = created.id;
  }
  await call('PUT', `/playlists/${id}/items`, { body: { uris } });
  years[year] = id;
  save({ yearPlaylists: years });
  return { id, url: `https://open.spotify.com/playlist/${id}`, count: uris.length };
}

export const yearPlaylists = () => cfg().yearPlaylists || {};
