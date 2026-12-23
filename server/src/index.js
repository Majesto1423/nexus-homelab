import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { authRouter, requireAuth } from './auth.js';
import { dataRouter } from './routes/data.js';
import { networkRouter } from './routes/network.js';
import { notifyRouter } from './routes/notify.js';
import { widgetsRouter } from './routes/widgets.js';
import { filesRouter } from './routes/files.js';
import { systemRouter } from './routes/system.js';
import { mediaRouter } from './routes/media.js';
import { gamesRouter } from './routes/games.js';
import { financeRouter, startFinance } from './routes/finance.js';
import { travelRouter, startTravel } from './routes/travel.js';
import { spotifyRouter } from './routes/spotify.js';
import { journalRouter } from './routes/journal.js';
import { plannerRouter, icsRouter, startPlanner } from './routes/planner.js';
import { foodRouter } from './routes/food.js';
import { wishlistRouter, startWishlist } from './routes/wishlist.js';
import { lettersRouter, startLetters } from './routes/letters.js';
import { todayRouter } from './routes/today.js';
import { drawingsRouter } from './routes/drawings.js';
import { closeImdb, startMedia } from './media.js';
import { startJellyfin } from './jellyfin.js';
import { startGames } from './games.js';
import { startMonitors } from './monitor.js';
import { startWan } from './wan.js';
import { startUnifi } from './unifi.js';
import { DATA_DIR, closeDatabases, runAs } from './db.js';
import { closeAllLive, guard } from './access.js';
import { usersRouter } from './routes/users.js';
import { attachConsole } from './console.js';
import { modulesRouter, stopJobs } from './modules.js';
import { health, markStopping } from './health.js';
import { updatesRouter, startUpdates } from './updates.js';
import { onError } from './errors.js';
import { proxyList } from './util.js';

// a background job that forgets a .catch() should be logged, not take the whole portal down
process.on('unhandledRejection', (e) => console.error('Unbehandelter Fehler:', e));

const app = express();
app.disable('x-powered-by');
// Behind Caddy (docker-compose) the client address and https come from X-Forwarded-For/-Proto; only the proxy network
// named in TRUST_PROXY may set them, so a browser can't fake its address (login lockout). TRUSTED_PROXIES names the own
// reverse proxy in front of Caddy: without it every request through that proxy would seem to come from one device.
app.set('trust proxy', ['loopback', ...proxyList(process.env.TRUST_PROXY), ...proxyList(process.env.TRUSTED_PROXIES)]);
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN',
    // Nexus needs none of these, so nothing that slipped in can ask for them either
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  });
  // somebody who has used https here for half a year is not sent back to http by a typed address
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15768000');
  next();
});

// login and setup only need small bodies; everything else is parsed after the session check,
// so nobody without a login can make the server read 25 MB of JSON
// for Docker's HEALTHCHECK and monitoring tools; no login, no details (health.js)
app.get('/api/health', health);
app.use('/api/auth', express.json({ limit: '100kb' }), authRouter);
// calendar subscription for phones; the secret token in the address replaces the login
app.use(icsRouter);
// from here on everything runs as the person who is signed in (db.js), and only if they have the right to it (access.js)
app.use('/api', requireAuth, express.json({ limit: '25mb' }), (req, res, next) => runAs(req.user, next), guard);
// long lists shrink to a quarter or less, which counts on the phone and over VPN; short answers are not worth the work
app.use('/api', (req, res, next) => {
  if (!/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return next();
  const { send } = res;
  res.vary('Accept-Encoding');
  res.send = (body) => {
    if (typeof body !== 'string' || body.length < 20_000 || !/json/.test(res.get('Content-Type'))) return send.call(res, body);
    zlib.gzip(body, { level: 5 }, (err, packed) => {
      if (res.headersSent) return; // the error handler was faster
      if (!err) res.set('Content-Encoding', 'gzip');
      send.call(res, err ? body : packed);
    });
    return res;
  };
  next();
});
app.use('/api', modulesRouter, usersRouter, updatesRouter, dataRouter, networkRouter, notifyRouter, widgetsRouter, filesRouter, systemRouter, mediaRouter, gamesRouter, financeRouter, travelRouter, spotifyRouter, journalRouter, plannerRouter, foodRouter, wishlistRouter, lettersRouter, todayRouter, drawingsRouter);
app.use('/api', (req, res) => res.status(404).json({ error: 'Nicht gefunden' }));

// the build writes .br and .gz copies of the text assets; hand those out when the browser accepts them
const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8' };
const ENCODINGS = [['br', '.br'], ['gzip', '.gz']];
function precompressed(root) {
  // the list of files is read once: remembering every address somebody asks for would let anybody fill the memory
  const files = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full); else if (/\.(br|gz)$/.test(e.name)) files.add(full);
    }
  };
  walk(root);
  return (req, res, next) => {
    const type = TYPES[path.extname(req.path)];
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !type) return next();
    res.vary('Accept-Encoding');
    const accepted = String(req.headers['accept-encoding'] || '').split(',').map((e) => e.split(';')[0].trim());
    for (const [encoding, ext] of ENCODINGS) {
      if (!accepted.includes(encoding) || !files.has(path.join(root, req.path + ext))) continue;
      res.set({ 'Content-Encoding': encoding, 'Content-Type': type });
      req.url = req.path + ext;
      break;
    }
    next();
  };
}

// Content Security Policy of the app page: scripts only from the portal itself (plus the small inline theme
// script, allowed by its hash), so injected markup can't run code. Images, embedded services and map tiles
// may come from anywhere; the WebSocket for the Proxmox console goes back to the same host.
function cspFor(html) {
  const hashes = [...html.matchAll(/<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
  return (host) => {
    const self = /^[a-z0-9.:[\]-]{1,255}$/i.test(host || '') ? ` ws://${host} wss://${host}` : '';
    return [
      "default-src 'self'",
      // sdk.scdn.co: Spotify's Web Playback SDK (music plays in the browser; the player itself runs in Spotify's iframe)
      `script-src 'self' https://sdk.scdn.co ${hashes.join(' ')}`.trim(),
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: http: https:",
      "media-src 'self' blob:",
      "font-src 'self' data:",
      // blob:/data: for the download helper of the Android app (PDF and CSV exports)
      `connect-src 'self' blob: data:${self}`,
      "frame-src 'self' blob: http: https:",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'self'",
    ].join('; ');
  };
}

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const indexFile = path.join(publicDir, 'index.html');
if (fs.existsSync(indexFile)) {
  // read once: the page only changes with a new version of Nexus
  const page = fs.readFileSync(indexFile, 'utf8');
  const csp = cspFor(page);
  app.use(precompressed(publicDir));
  app.use(express.static(publicDir, {
    index: false,
    setHeaders: (res, file) => {
      // file names under assets/ carry a content hash, so they never change
      res.set('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      if (/\.html(\.br|\.gz)?$/.test(file)) res.set('Content-Security-Policy', csp(res.req.headers.host));
    },
  }));
  // a chunk from an older build must fail as such, not come back as the HTML page
  app.use('/assets', (req, res) => res.status(404).end());
  // use() and not get('*'): that one would refuse an address with a broken % sequence before the app can show its page
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    // no page has a dot in the first part of its address: /.env, /robots.txt and /wp-login.php are none
    if (/^\/[^/]*\./.test(req.path)) return res.status(404).type('text').send('Nicht gefunden');
    res.set({ 'Cache-Control': 'no-cache', 'Content-Security-Policy': csp(req.headers.host) }).type('html').send(page);
  });
}

app.use(onError);

const port = Number(process.env.PORT) || 3000;
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`Nexus läuft auf Port ${port} (Daten: ${DATA_DIR})`);
  startMonitors();
  startWan();
  startUnifi();
  startMedia();
  startGames();
  startJellyfin();
  startFinance();
  startTravel();
  startPlanner();
  startLetters();
  startWishlist();
  startUpdates();
});
attachConsole(server);

// ---------- Stopping ----------
// `docker stop` sends SIGTERM and kills the process after the grace period (docker-compose.yml: 15 s). Nexus takes no
// new connections, lets running requests and background rounds finish for up to 10 s, ends the open console and live
// connections, writes the databases back and exits with 0. Without this, Node as the first process in the container
// would ignore SIGTERM and be killed in the middle of whatever it was doing.
const GRACE = 10000;
let stopping = false;
async function shutdown(signal) {
  if (stopping) {
    console.log(`${signal}: beende sofort`);
    process.exit(1);
  }
  stopping = true;
  console.log(`${signal}: Nexus fährt herunter …`);
  setTimeout(() => {
    console.error('Herunterfahren dauert zu lange, beende');
    process.exit(1);
  }, GRACE + 3000).unref();
  markStopping();
  const closed = new Promise((resolve) => server.close(resolve));
  closeAllLive();
  // connections that keep alive between requests are closed as soon as they are idle
  const idle = setInterval(() => server.closeIdleConnections(), 200);
  server.closeIdleConnections();
  const done = await Promise.race([
    Promise.all([closed, stopJobs()]).then(() => true),
    new Promise((resolve) => setTimeout(resolve, GRACE, false)),
  ]);
  clearInterval(idle);
  if (!done) console.error('Nach 10 s liefen noch Anfragen oder Hintergrundprüfungen, sie werden abgebrochen');
  server.closeAllConnections();
  try {
    closeImdb();
    closeDatabases();
  } catch (e) {
    console.error('Datenbanken schließen:', e.message);
    process.exit(1);
  }
  console.log('Nexus beendet');
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
