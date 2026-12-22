import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  Laptop, Monitor, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Smartphone, Speaker, Star, Tv, Volume1, Volume2, VolumeX,
} from 'lucide-react';
import { currentUser, onUser } from './access.js';
import { api } from './api.js';
import { toast } from './components/ui.jsx';

// Shared Spotify state for the music page and the player bar: connection status, the current
// playback (polled while someone shows it) and ratings changed in this session.

const NOTHING = { status: null, player: null, error: null, ratings: {}, queue: null };
let state = { ...NOTHING, heroVisible: false };
const listeners = new Set();
const emit = (patch) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const subscribe = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const useMusic = () => useSyncExternalStore(subscribe, () => state);

let statusPromise = null;
export function loadStatus(force = false) {
  if (!force && statusPromise) return statusPromise;
  statusPromise = api.get('/api/spotify/status')
    .then((s) => { emit({ status: s }); return s; })
    .catch((e) => { statusPromise = null; throw e; });
  return statusPromise;
}

let fetching = false;
let limitedAt = 0; // last time Spotify answered "too many requests": poll much slower for a while
export async function refreshPlayer() {
  if (fetching || !state.status?.connected) return;
  fetching = true;
  try {
    const p = await api.get('/api/spotify/player');
    // Spotify's Web API reports the browser player's pause state and position late, the player itself knows
    const local = isHere(p.device?.id) ? hereState(await here.player.getCurrentState().catch(() => null)) : null;
    emit({ player: { ...p, at: Date.now(), ...local }, error: null });
    if (!reconnectTried && wantHere()) { reconnectTried = true; reconnectHere(p); }
  } catch (e) {
    emit({ error: e.message });
    if (e.status === 429) limitedAt = Date.now();
    if (e.status === 409 && /verbinden/.test(e.message)) loadStatus(true).catch(() => {});
  } finally {
    fetching = false;
  }
}

// poll while at least one component wants the player: fast while playing, slower otherwise
let users = 0;
let timer = null;
function loop() {
  clearTimeout(timer);
  if (!users) return;
  const playing = state.player?.playing;
  timer = setTimeout(async () => {
    if (document.visibilityState !== 'hidden') await refreshPlayer();
    loop();
  }, Date.now() - limitedAt < 10 * 60_000 ? 60000 : playing ? 5000 : state.player?.active ? 15000 : 30000);
}
export function usePlayerPolling(enabled) {
  useEffect(() => {
    if (!enabled) return undefined;
    users += 1;
    refreshPlayer().then(loop);
    const onVis = () => document.visibilityState === 'visible' && refreshPlayer();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      users -= 1;
      document.removeEventListener('visibilitychange', onVis);
      if (!users) clearTimeout(timer);
    };
  }, [enabled]);
}

const later = (ms) => new Promise((r) => setTimeout(r, ms));
// run a player command, then pick up the new state (Spotify needs a moment)
export async function command(fn, optimistic) {
  if (optimistic && state.player) emit({ player: { ...state.player, ...optimistic, at: Date.now() } });
  try {
    await fn();
  } catch (e) {
    toast(e.message, true);
  }
  await later(450);
  await refreshPlayer();
  later(1500).then(refreshPlayer);
}

// while this tab is the player, pause/resume/seek/skip go straight to it (instant, and it reports back itself)
const LOCAL = { pause: (p) => p.pause(), resume: (p) => p.resume(), seek: (p, v) => p.seek(v), next: (p) => p.nextTrack(), previous: (p) => p.previousTrack() };
export function control(action, value, optimistic) {
  if (LOCAL[action] && isHere(state.player?.device?.id)) {
    if (optimistic && state.player) emit({ player: { ...state.player, ...optimistic, at: Date.now() } });
    here.player.activateElement?.();
    return LOCAL[action](here.player, value).catch((e) => toast(e.message || 'Der Browser-Player reagiert nicht', true));
  }
  // after a reload the old browser player is gone; play here again instead of on some other device
  if (action === 'resume' && goesHere()) return command(async () => api.post('/api/spotify/play', { device: await ensureHere() }), optimistic);
  return command(() => api.post(`/api/spotify/player/${action}`, { value }), optimistic);
}
const startPlay = (body, optimistic) => command(async () => api.post('/api/spotify/play', goesHere() ? { ...body, device: await ensureHere() } : body), optimistic);

// play tracks from a list, starting at index; inside an album or playlist use its context
export function playTracks(tracks, index = 0, context = null) {
  const t = tracks[index];
  if (!t) return;
  if (context) return startPlay({ context, offset: t.uri }, { playing: true, track: t, progress_ms: 0 });
  const uris = tracks.slice(index, index + 100).filter((x) => x.playable !== false).map((x) => x.uri);
  return startPlay({ uris }, { playing: true, track: t, progress_ms: 0 });
}
export const playContext = (uri) => startPlay({ context: uri }, { playing: true });
// what plays next (Spotify only lets us read and append, not reorder or remove)
let queueBusy = null;
export function loadQueue() {
  if (!state.status?.connected) return Promise.resolve(null);
  queueBusy ||= api.get('/api/spotify/queue')
    .then((q) => { emit({ queue: { ...q, at: Date.now() } }); return q; })
    .catch(() => null)
    .finally(() => { queueBusy = null; });
  return queueBusy;
}
export const queueTrack = (t) => api.post('/api/spotify/player/queue', { value: t.uri })
  .then(() => { toast(`„${t.name}“ kommt als Nächstes`); setTimeout(loadQueue, 600); })
  .catch((e) => toast(e.message, true));

/* ---------- ratings ---------- */

export const ratingOf = (t, s = state) => (t && s.ratings[t.id] ? s.ratings[t.id] : { rating: t?.rating ?? null, note: t?.note ?? null });

export async function saveRating(t, patch) {
  const prev = ratingOf(t);
  const next = { ...prev, ...patch };
  emit({ ratings: { ...state.ratings, [t.id]: next } });
  try {
    const track = { id: t.id, name: t.name, artists: t.artists, album: t.album, duration_ms: t.duration_ms, year: t.year };
    const r = await api.put(`/api/spotify/ratings/${t.id}`, { ...patch, track });
    emit({ ratings: { ...state.ratings, [t.id]: { rating: r.rating, note: r.note } } });
    if (r.liked) {
      toast('Bewertet und in Spotify als Lieblingssong gespeichert');
      if (state.player?.track?.id === t.id) emit({ player: { ...state.player, liked: true } });
    }
    return r;
  } catch (e) {
    emit({ ratings: { ...state.ratings, [t.id]: prev } });
    toast(e.message, true);
    return null;
  }
}

export const starText = (v) => (v == null ? '' : Number(v).toLocaleString('de-DE'));

// 10 stars with half steps (0.5–10); click the current value again to clear it
export function Stars({ value, onChange, size = 16, readOnly, label = 'Bewertung', showValue }) {
  const [hover, setHover] = useState(0);
  const shown = hover || value || 0;
  const at = (e, n) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientX - r.left < r.width / 2 ? n - 0.5 : n;
  };
  const key = (e) => {
    const step = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 }[e.key];
    if (!step || readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    const next = Math.min(10, Math.max(0.5, (value || 0) + step));
    if (next !== value) onChange(next);
  };
  return (
    <span className={`mu-stars ${readOnly ? 'ro' : ''} ${value ? 'set' : ''}`} onMouseLeave={() => setHover(0)} onClick={(e) => e.stopPropagation()}
      role={readOnly ? 'img' : 'slider'} tabIndex={readOnly ? undefined : 0} onKeyDown={key}
      aria-label={label} aria-valuemin={0.5} aria-valuemax={10} aria-valuenow={value || 0} aria-valuetext={value ? `${starText(value)} von 10 Sternen` : 'Nicht bewertet'}>
      {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => {
        const fill = shown >= n ? 100 : shown >= n - 0.5 ? 50 : 0;
        const inner = (
          <span className="mv-star">
            <Star size={size} className="mv-star-bg" />
            {fill > 0 && <span className="mv-star-fill" style={{ width: `${fill}%` }}><Star size={size} fill="currentColor" /></span>}
          </span>
        );
        if (readOnly) return <span key={n} className="mu-star-btn">{inner}</span>;
        return (
          <button key={n} type="button" tabIndex={-1} className={`mu-star-btn ${hover ? 'hovering' : ''}`}
            onMouseMove={(e) => setHover(at(e, n))}
            onClick={(e) => { const v = at(e, n); setHover(0); onChange(v === value ? null : v); }}
            title={`${starText(n - 0.5)} oder ${starText(n)} von 10 Sternen`}>
            {inner}
          </button>
        );
      })}
      {showValue && <span className="mu-stars-val">{shown ? `${starText(shown)}/10` : ''}</span>}
    </span>
  );
}

export const artistsText = (artists) => (artists || []).map((a) => a.name).join(', ');
export function mmss(ms) {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// the music page tells the mini player whether its big "now playing" area is on screen
// several heroes can be on screen (e.g. the dashboard module and its enlarged view): each reports for itself
const heroes = new Set();
export const setHeroVisible = (v, who = 'page') => {
  if (v) heroes.add(who); else heroes.delete(who);
  const on = heroes.size > 0;
  if (state.heroVisible !== on) emit({ heroVisible: on });
};

/* ---------- progress, color, devices, controls ---------- */

export function useProgress(player) {
  const playing = Boolean(player?.playing);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!playing) return undefined;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [playing]);
  const duration = player?.track?.duration_ms || 0;
  const progress = player ? Math.min(duration || Infinity, (player.progress_ms || 0) + (playing ? now - player.at : 0)) : 0;
  const ended = playing && duration && progress >= duration;
  useEffect(() => { if (ended) setTimeout(refreshPlayer, 800); }, [ended]);
  return { progress, duration, pct: duration ? (progress / duration) * 100 : 0 };
}

// average, slightly saturated color of a cover; tries the image directly, then through the portal
const colorCache = new Map();
function averageColor(img) {
  const c = document.createElement('canvas');
  c.width = 24; c.height = 24;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, 24, 24);
  const d = ctx.getImageData(0, 0, 24, 24).data;
  let r = 0, g = 0, b = 0, w = 0;
  for (let i = 0; i < d.length; i += 4) {
    const max = Math.max(d[i], d[i + 1], d[i + 2]);
    const min = Math.min(d[i], d[i + 1], d[i + 2]);
    const weight = 1 + ((max - min) / 255) * 4; // colorful pixels count more than grey ones
    r += d[i] * weight; g += d[i + 1] * weight; b += d[i + 2] * weight; w += weight;
  }
  let [R, G, B] = [r / w, g / w, b / w];
  // keep it readable on dark: lift very dark colors, tame very light ones
  const l = (Math.max(R, G, B) + Math.min(R, G, B)) / 2;
  const k = l < 90 ? 90 / Math.max(l, 1) : l > 190 ? 190 / l : 1;
  [R, G, B] = [R, G, B].map((v) => Math.round(Math.min(255, v * k)));
  return `${R}, ${G}, ${B}`;
}
function loadColor(url) {
  if (colorCache.has(url)) return colorCache.get(url);
  const attempt = (src) => new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { try { resolve(averageColor(img)); } catch (e) { reject(e); } };
    img.onerror = reject;
    img.src = src;
  });
  const p = attempt(url).catch(() => attempt(`/api/spotify/img?u=${encodeURIComponent(url)}`)).catch(() => null);
  colorCache.set(url, p);
  return p;
}
export function useCoverColor(url) {
  const [color, setColor] = useState(null);
  useEffect(() => {
    if (!url) { setColor(null); return undefined; }
    let alive = true;
    loadColor(url).then((c) => alive && setColor(c));
    return () => { alive = false; };
  }, [url]);
  return color;
}

/* ---------- playing in this browser (Spotify Web Playback SDK) ---------- */
// Spotify supports it only in desktop browsers and only over HTTPS; the Android app and phones stay remote controls.
// The player lives for the whole tab, so music keeps playing while moving around the portal.

export const canPlayHere = () => typeof window !== 'undefined' && window.isSecureContext && !window.HomelabApp
  && !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) && !IS_IPAD;
const PLAYER_ERRORS = {
  initialization_error: 'Dieser Browser kann Spotify nicht abspielen (der Kopierschutz fehlt). Chrome, Edge oder Firefox gehen.',
  authentication_error: 'Spotify lehnt die Anmeldung für den Browser-Player ab. Verbinde das Konto unter Einstellungen → Spotify neu.',
  account_error: 'Abspielen im Browser braucht Spotify Premium.',
  playback_error: 'Spotify konnte den Song hier nicht abspielen.',
};
let sdkLoad = null;
let here = null; // { player, id, ready }
const HERE_NAME = 'Nexus (Browser)';

// remembered per browser: "I last chose to play in this browser". A reload kills the player; with this flag
// the tab signs in again and takes the playback back instead of Spotify falling over to another device.
const HERE_KEY = 'mu-play-here';
const wantHere = () => { try { return canPlayHere() && localStorage.getItem(HERE_KEY) === '1'; } catch { return false; } };
const setWantHere = (on) => { try { if (on) localStorage.setItem(HERE_KEY, '1'); else localStorage.removeItem(HERE_KEY); } catch {} };
// a "Nexus (Browser)" device that isn't this tab's player is the one from before the reload
const staleHere = (d) => Boolean(d && d.name === HERE_NAME && !isHere(d.id));
const goesHere = () => {
  if (!wantHere()) return false;
  const p = state.player;
  return !p?.active || !p.device || staleHere(p.device) || isHere(p.device.id);
};
let unloading = false;
let reconnectTried = false;
if (typeof window !== 'undefined') {
  // sign the player off right away, so Spotify doesn't keep a dead device as the active one
  window.addEventListener('pagehide', () => { unloading = true; here?.player?.disconnect(); });
}

function loadSdk() {
  sdkLoad ||= new Promise((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = () => resolve(window.Spotify);
    const s = document.createElement('script');
    s.src = 'https://sdk.scdn.co/spotify-player.js';
    s.async = true;
    s.onerror = () => { sdkLoad = null; reject(new Error('Der Spotify-Player konnte nicht geladen werden')); };
    document.head.appendChild(s);
  });
  return sdkLoad;
}

function startHere(Spotify) {
  const h = { id: null };
  h.ready = new Promise((resolve, reject) => {
    const player = new Spotify.Player({
      name: HERE_NAME,
      volume: 0.7,
      getOAuthToken: (cb) => api.get('/api/spotify/token').then((t) => cb(t.token)).catch((e) => toast(e.message, true)),
    });
    h.player = player;
    player.addListener('ready', ({ device_id: id }) => { h.id = id; resolve(id); });
    player.addListener('not_ready', () => { h.id = null; });
    player.addListener('player_state_changed', (st) => onHereState(h, st));
    for (const [event, text] of Object.entries(PLAYER_ERRORS)) {
      player.addListener(event, ({ message }) => {
        console.warn('Spotify-Player:', event, message);
        if (!h.id && event !== 'playback_error') reject(new Error(text));
        else toast(text, true);
      });
    }
    player.connect().then((ok) => { if (!ok) reject(new Error('Der Spotify-Player konnte nicht starten')); });
  });
  h.ready.catch(() => { if (here === h) here = null; });
  return h;
}

export const isHere = (id) => Boolean(id && here?.id === id);

// Somebody else signs in without reloading the page: nothing of the previous Spotify account stays, its player stops.
let listener = currentUser()?.id;
onUser(() => {
  const id = currentUser()?.id;
  if (id == null || id === listener) return;
  listener = id;
  here?.player.disconnect();
  here = null;
  reconnectTried = false;
  statusPromise = null;
  queueBusy = null;
  emit(NOTHING);
});

// the browser player's own state, in the shape of the store's player
function hereState(s) {
  if (!s) return null;
  return {
    playing: !s.paused,
    progress_ms: s.position || 0,
    at: Date.now(),
    shuffle: Boolean(s.shuffle),
    repeat: ['off', 'context', 'track'][s.repeat_mode] || 'off',
  };
}
function onHereState(h, s) {
  if (!s) { if (!unloading && h.id) setWantHere(false); return; } // null: the playback moved to another device
  if (!h.id) return;
  const cur = s.track_window?.current_track;
  const known = state.player?.track;
  const sameTrack = cur && known && (cur.id === known.id || cur.linked_from?.id === known.id || cur.uri === known.uri);
  if (state.player && isHere(state.player.device?.id) && sameTrack) emit({ player: { ...state.player, ...hereState(s) } });
  else setTimeout(refreshPlayer, 400); // new song or device: fetch the full details (rating, liked, cover)
}

// start the player once (if needed) and wait for its device id; call it inside a click so sound is allowed
async function ensureHere() {
  here?.player.activateElement?.();
  if (!here) {
    const Spotify = await loadSdk();
    here ||= startHere(Spotify);
    here.player.activateElement?.();
  }
  return Promise.race([here.ready, later(20000).then(() => { throw new Error('Der Spotify-Player meldet sich nicht. Bitte noch einmal versuchen.'); })]);
}

// "Hier im Browser": start the player once, then move the playback to it
export async function playHere() {
  try {
    const id = await ensureHere();
    setWantHere(true);
    await command(() => api.post('/api/spotify/player/transfer', { value: id }), { playing: true });
  } catch (e) {
    toast(e.message, true);
  }
}

// after a reload: sign in again and, if the playback still points at the old browser player (or nowhere),
// take it over paused; when it already runs on another device, leave it there
async function reconnectHere(p) {
  try {
    const id = await ensureHere();
    if (p.active && p.device && !staleHere(p.device)) return;
    await api.post('/api/spotify/player/transfer', { value: { id, play: false } });
    await later(600);
    await refreshPlayer();
  } catch (e) {
    console.warn('Spotify-Player: Wiederverbinden', e.message);
  }
}

/* ---------- playing on this phone or tablet (through the Spotify app) ---------- */
// Spotify can't play inside a mobile browser or the Android app, but its own app can. Nexus finds that app
// in the device list (or opens it so it signs in as a device) and moves the playback there.

const UA = typeof navigator !== 'undefined' ? navigator.userAgent : '';
// iPads ask for desktop pages and then look like a Mac, except for the touch screen
const IS_IPAD = /iPad/.test(UA) || (/Macintosh/.test(UA) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
export function thisDeviceKind() {
  if (typeof window === 'undefined' || canPlayHere()) return null;
  if (IS_IPAD) return 'tablet';
  return window.HomelabApp || /Android|iPhone|iPod|Mobile/i.test(UA) ? 'phone' : null;
}
const KIND = { phone: { types: ['Smartphone'], label: 'diesem Handy' }, tablet: { types: ['Tablet'], label: 'diesem iPad' } };
export const thisDeviceLabel = () => KIND[thisDeviceKind()]?.label || 'diesem Gerät';

const THIS_KEY = 'mu-this-device';
const savedThis = () => { try { return localStorage.getItem(THIS_KEY); } catch { return null; } };
const rememberThis = (id) => { try { localStorage.setItem(THIS_KEY, id); } catch {} };

// the entry of this phone/tablet in Spotify's device list: the one picked here before, or the only one of its kind
export function thisDevice(list) {
  const kind = thisDeviceKind();
  if (!kind || !list) return null;
  const saved = list.find((d) => d.id === savedThis());
  if (saved) return saved;
  const fits = list.filter((d) => KIND[kind].types.includes(d.type) && !d.restricted);
  return fits.length === 1 ? fits[0] : null;
}

const transferTo = (d) => {
  rememberThis(d.id);
  return command(() => api.post('/api/spotify/player/transfer', { value: d.id }), { playing: true });
};

let stopSearch = null;
// Spotify isn't running here: open the app, then look for its device until it shows up (about 2 minutes).
// Checking on a timer as well as on return, because not every browser reports the return to the page.
function openSpotifyApp(before) {
  stopSearch?.();
  const kind = thisDeviceKind();
  let done = false;
  let busy = false;
  let timer = null;
  let tries = 0;
  const stop = () => {
    done = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
    if (stopSearch === stop) stopSearch = null;
  };
  const check = async () => {
    if (done || busy) return;
    busy = true;
    try {
      const list = await api.get('/api/spotify/devices').catch(() => null);
      const fresh = (list || []).filter((d) => !before.has(d.id) && !d.restricted);
      const d = list && (thisDevice(list) || (fresh.length === 1 ? fresh[0] : fresh.find((x) => KIND[kind]?.types.includes(x.type))));
      // right after start Spotify may be listed but not ready yet; then simply try again
      if (d && !done && await api.post('/api/spotify/player/transfer', { value: d.id }).then(() => true, () => false)) {
        stop();
        rememberThis(d.id);
        await later(450);
        await refreshPlayer();
        later(1500).then(refreshPlayer);
        return;
      }
    } finally {
      busy = false;
    }
    if (done) return;
    if (++tries >= 48) {
      stop();
      toast('Spotify hat sich auf diesem Gerät nicht gemeldet. Ist die Spotify-App installiert? Öffne sie einmal und versuche es dann noch einmal.', true);
      return;
    }
    timer = setTimeout(check, 2500);
  };
  const onVisible = () => {
    if (document.visibilityState !== 'visible' || done) return;
    clearTimeout(timer);
    toast('Suche Spotify auf diesem Gerät …');
    check();
  };
  document.addEventListener('visibilitychange', onVisible);
  stopSearch = stop;
  timer = setTimeout(check, 2500);
  window.location.href = 'spotify:';
}

export async function playOnThis(list) {
  setWantHere(false);
  const d = thisDevice(list || []);
  if (d) {
    // Spotify is known here; if it was closed in the meantime the switch fails and the app gets opened
    const ok = await api.post('/api/spotify/player/transfer', { value: d.id }).then(() => true, () => false);
    if (ok) {
      rememberThis(d.id);
      await later(450);
      await refreshPlayer();
      later(1500).then(refreshPlayer);
      return;
    }
  }
  openSpotifyApp(new Set((list || []).filter((x) => x.id !== d?.id).map((x) => x.id)));
}

const DEVICE_ICON = { Computer: Laptop, Smartphone, Speaker, TV: Tv, CastVideo: Tv, CastAudio: Speaker, AVR: Speaker, Tablet: Smartphone };
export const deviceIcon = (type) => DEVICE_ICON[type] || Monitor;

// where the device menu goes: below or above the button, whichever has room. It hangs on <body>,
// because the boxes it sits in (hero, dashboard card) cut off everything outside their rounded edge.
function menuPlace(anchor, prefer) {
  const r = anchor.getBoundingClientRect();
  const width = Math.min(270, window.innerWidth - 16);
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
  const below = window.innerHeight - r.bottom - 18;
  const above = r.top - 18;
  const down = prefer === 'down' ? below >= 220 || below >= above : !(above >= 220 || above >= below);
  return down
    ? { position: 'fixed', zIndex: 150, left, right: 'auto', width, top: r.bottom + 10, bottom: 'auto', maxHeight: below, overflowY: 'auto' }
    : { position: 'fixed', zIndex: 150, left, right: 'auto', width, bottom: window.innerHeight - r.top + 10, top: 'auto', maxHeight: above, overflowY: 'auto' };
}

export function Devices({ current, onClose, up = true, anchor }) {
  const [list, setList] = useState(null);
  const [place, setPlace] = useState(null);
  const ref = useRef(null);
  useLayoutEffect(() => {
    if (!anchor?.current) return undefined;
    const update = () => setPlace(menuPlace(anchor.current, up ? 'up' : 'down'));
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => { window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true); };
  }, [anchor, up, list]);
  useEffect(() => {
    api.get('/api/spotify/devices').then(setList).catch((e) => { toast(e.message, true); onClose(); });
    const onDown = (e) => ref.current && !ref.current.contains(e.target) && !e.target.closest('.mu-dev-btn') && onClose();
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pick = (d) => {
    onClose();
    if (d.id === current) return;
    // this tab's own player goes through playHere, which also unlocks sound in the browser
    if (isHere(d.id)) return playHere();
    setWantHere(false);
    if (thisDevice(list)?.id === d.id) transferTo(d);
    else command(() => api.post('/api/spotify/player/transfer', { value: d.id }));
  };
  const hereListed = list?.some((d) => isHere(d.id));
  const mine = thisDevice(list);
  const menu = (
    <div className={`mu-devices ${up ? 'up' : 'down'}`} ref={ref} role="menu" style={place || undefined}>
      <strong>Wiedergabe auf</strong>
      {canPlayHere() && list && !hereListed && (
        <button role="menuitem" onClick={() => { onClose(); playHere(); }}>
          <Laptop size={17} /> <span>Hier im Browser</span>
        </button>
      )}
      {thisDeviceKind() && list && !mine?.active && (
        <button role="menuitem" onClick={() => { onClose(); playOnThis(list); }}>
          <Smartphone size={17} /> <span>Auf {thisDeviceLabel()} abspielen</span>
        </button>
      )}
      {!list && <div className="spinner sm" />}
      {list && !list.length && !canPlayHere() && !thisDeviceKind() && <p>Kein Gerät gefunden. Öffne Spotify auf Handy, PC oder Lautsprecher, dann erscheint es hier.</p>}
      {list?.map((d) => {
        const Icon = deviceIcon(d.type);
        return (
          <button key={d.id} role="menuitem" className={d.active ? 'on' : ''} disabled={d.restricted} onClick={() => pick(d)}>
            <Icon size={17} /> <span>{isHere(d.id) ? 'Hier im Browser' : d.name}{mine?.id === d.id && <em className="mu-dev-this"> · dieses Gerät</em>}</span> {d.active && <small>aktiv</small>}
          </button>
        );
      })}
    </div>
  );
  return anchor ? createPortal(menu, document.body) : menu;
}

export function DeviceButton({ device, up, label = true }) {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  const Icon = deviceIcon(device?.type);
  return (
    <span className="mu-dev-wrap">
      <button ref={button} className={`mu-dev-btn ${device ? 'on' : ''}`} onClick={() => setOpen((o) => !o)} title={device ? `Läuft auf ${device.name}` : 'Gerät wählen'}>
        <Icon size={16} /> {label && <span>{device?.name || 'Gerät wählen'}</span>}
      </button>
      {open && <Devices current={device?.id} up={up} anchor={button} onClose={() => setOpen(false)} />}
    </span>
  );
}

export function VolumeSlider({ device }) {
  const [vol, setVol] = useState(null);
  const timer = useRef(null);
  if (!device?.canVolume || device.volume == null) return null;
  const volume = vol ?? device.volume;
  const change = (v) => {
    setVol(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { control('volume', v).finally(() => setVol(null)); }, 250);
  };
  const Icon = volume === 0 ? VolumeX : volume < 50 ? Volume1 : Volume2;
  return (
    <label className="mu-vol" title={`Lautstärke ${volume} %`}>
      <Icon size={17} />
      <input type="range" min={0} max={100} value={volume} onChange={(e) => change(Number(e.target.value))} aria-label="Lautstärke"
        style={{ '--v': `${volume}%` }} />
    </label>
  );
}

export function Controls({ player, progress, size = 'lg' }) {
  const active = Boolean(player?.active);
  const playing = Boolean(player?.playing);
  const RepeatIcon = player?.repeat === 'track' ? Repeat1 : Repeat;
  const nextRepeat = { off: 'context', context: 'track', track: 'off' }[player?.repeat || 'off'];
  const big = size === 'lg';
  return (
    <div className={`mu-controls ${size}`}>
      {big && (
        <button className={`mu-ctl ${player?.shuffle ? 'on' : ''}`} disabled={!active} aria-pressed={!!player?.shuffle}
          onClick={() => control('shuffle', !player.shuffle, { shuffle: !player.shuffle })} title="Zufällige Wiedergabe"><Shuffle size={18} /></button>
      )}
      {big && <button className="mu-ctl" disabled={!active} onClick={() => control('previous')} title="Zurück"><SkipBack size={20} fill="currentColor" /></button>}
      <button className="mu-ctl mu-ctl-play" disabled={!active && !player?.track}
        onClick={() => control(playing ? 'pause' : 'resume', undefined, { playing: !playing, progress_ms: progress })}
        title={playing ? 'Pause' : 'Abspielen'} aria-label={playing ? 'Pause' : 'Abspielen'}>
        {playing ? <Pause size={big ? 24 : 16} fill="currentColor" /> : <Play size={big ? 24 : 16} fill="currentColor" />}
      </button>
      <button className="mu-ctl" disabled={!active} onClick={() => control('next')} title="Weiter"><SkipForward size={big ? 20 : 16} fill="currentColor" /></button>
      {big && (
        <button className={`mu-ctl ${player?.repeat && player.repeat !== 'off' ? 'on' : ''}`} disabled={!active}
          onClick={() => control('repeat', nextRepeat, { repeat: nextRepeat })}
          title={{ off: 'Wiederholen: aus', context: 'Wiederholen: alle', track: 'Wiederholen: dieser Song' }[player?.repeat || 'off']}>
          <RepeatIcon size={18} />
        </button>
      )}
    </div>
  );
}

export function Seek({ progress, duration }) {
  const seek = (to) => {
    if (!duration) return;
    const ms = Math.round(Math.max(0, Math.min(duration, to)));
    control('seek', ms, { progress_ms: ms });
  };
  const onClick = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * duration);
  };
  const onKeyDown = (e) => {
    const step = { ArrowLeft: -10000, ArrowRight: 10000 }[e.key];
    if (!step || e.repeat) return;
    e.preventDefault();
    seek(progress + step);
  };
  return (
    <div className="mu-seek-row">
      <span>{mmss(progress)}</span>
      <div className="mu-seek" onClick={onClick} onKeyDown={onKeyDown} tabIndex={0} role="slider" aria-label="Position" aria-valuemin={0} aria-valuemax={duration} aria-valuenow={Math.round(progress)} aria-valuetext={mmss(progress)}>
        <i style={{ width: duration ? `${(progress / duration) * 100}%` : 0 }} />
      </div>
      <span>{mmss(duration)}</span>
    </div>
  );
}
