import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { authRouter, requireAuth, secondFactorFirst } from './auth.js';
import { dataRouter } from './routes/data.js';
import { inventoryRouter, startInventory } from './routes/inventory.js';
import { networkRouter } from './routes/network.js';
import { notifyRouter } from './routes/notify.js';
import { channelsRouter } from './channels.js';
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
import { dashboardRouter } from './routes/dashboard.js';
import { drawingsRouter } from './routes/drawings.js';
import { closeImdb, startMedia } from './media.js';
import { startJellyfin } from './jellyfin.js';
import { startGames } from './games.js';
import { startMonitors } from './monitor.js';
import { startWan } from './wan.js';
import { startUnifi } from './unifi.js';
import { DATA_DIR, closeDatabases, runAs } from './db.js';
import { closeAllLive, guard } from './access.js';
import { audit, auditRouter } from './audit.js';
import { backupRouter, startBackup } from './backup.js';
import { asOwner, readOwner, shareRouter } from './shares.js';
import { calendarsRouter, startCalendars } from './calendars.js';
import { brandRouter } from './brand.js';
import { ssoSettings } from './sso.js';
import { usersRouter } from './routes/users.js';
import { attachConsole } from './console.js';
import { modulesRouter, stopJobs } from './modules.js';
import { health, markStopping } from './health.js';
import { updatesRouter, startUpdates } from './updates.js';
import { onError } from './errors.js';
import { proxyList } from './util.js';

// a forgotten .catch() is logged instead of ending the process
process.on('unhandledRejection', (e) => console.error('Unbehandelter Fehler:', e));

const app = express();
app.disable('x-powered-by');
// Only the proxy network in TRUST_PROXY may set X-Forwarded-*, so a browser can't fake its address (login lockout).
// TRUSTED_PROXIES names the own reverse proxy in front of Caddy.
app.set('trust proxy', ['loopback', ...proxyList(process.env.TRUST_PROXY), ...proxyList(process.env.TRUSTED_PROXIES)]);
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15768000');
  next();
});
// Node cuts off every request that takes longer than five minutes to arrive, a large backup too. So it is done here, and
// only for those who are not signed in.
const ARRIVAL = 5 * 60000;
app.use((req, res, next) => {
  req.arrival = setTimeout(() => req.destroy(), ARRIVAL);
  req.once('close', () => clearTimeout(req.arrival));
  next();
});

// So that nobody takes the whole server. Far above what a page asks for, even one full of pictures. Without a login the
// address counts, and a whole office may share one.
const perMinute = { windowMs: 60000, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Zu viele Anfragen in kurzer Zeit. Bitte eine Minute warten.' } };
const strangers = rateLimit({ ...perMinute, limit: 3000 });
const accounts = rateLimit({ ...perMinute, limit: 30000, keyGenerator: (req) => String(req.user.id) });

// without a body Express leaves req.body undefined
const jsonBody = (limit) => [express.json({ limit }), (req, res, next) => { req.body ??= {}; next(); }];

app.get('/api/health', health);
// only small bodies before the session check: nobody without a login can make the server read 25 MB of JSON
app.use('/api/auth', strangers, jsonBody('100kb'), authRouter);
// the secret token in the address replaces the login
app.use('/ics', strangers);
app.use(icsRouter);
app.use('/api', requireAuth, accounts);
app.use('/api', (req, res, next) => { clearTimeout(req.arrival); next(); }, secondFactorFirst, jsonBody('25mb'), readOwner, (req, res, next) => runAs(req.user, next), guard, audit, asOwner);
app.use('/api', (req, res, next) => {
  if (!/\bgzip\b/.test(req.headers['accept-encoding'] || '')) return next();
  const { send } = res;
  res.vary('Accept-Encoding');
  res.send = (body) => {
    if (typeof body !== 'string' || body.length < 20_000 || !/json/.test(res.get('Content-Type'))) return send.call(res, body);
    zlib.gzip(body, { level: 5 }, (err, packed) => {
      if (res.headersSent) return;
      if (!err) res.set('Content-Encoding', 'gzip');
      send.call(res, err ? body : packed);
    });
    return res;
  };
  next();
});
app.use('/api', modulesRouter, usersRouter, ssoSettings, brandRouter, auditRouter, backupRouter, updatesRouter, inventoryRouter, dataRouter, networkRouter, notifyRouter, channelsRouter, widgetsRouter, filesRouter, systemRouter, dashboardRouter, mediaRouter, gamesRouter, financeRouter, shareRouter('trip', { items: '/travel/trips', others: '/travel/shared' }), shareRouter('list', { items: '/food/lists', others: '/food/shared' }), travelRouter, spotifyRouter, journalRouter, calendarsRouter, plannerRouter, foodRouter, wishlistRouter, lettersRouter, todayRouter, drawingsRouter);
app.use('/api', (req, res) => res.status(404).json({ error: 'Nicht gefunden' }));

const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8' };
const ENCODINGS = [['br', '.br'], ['gzip', '.gz']];
function precompressed(root) {
  // read once: remembering every address somebody asks for would let anybody fill the memory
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

function cspFor(html) {
  const hashes = [...html.matchAll(/<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
  return (host) => {
    const self = /^[a-z0-9.:[\]-]{1,255}$/i.test(host || '') ? ` ws://${host} wss://${host}` : '';
    return [
      "default-src 'self'",
      `script-src 'self' https://sdk.scdn.co ${hashes.join(' ')}`.trim(),
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: http: https:",
      "media-src 'self' blob:",
      "font-src 'self' data:",
      // blob:/data: for downloads in the Android app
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
  const page = fs.readFileSync(indexFile, 'utf8');
  const csp = cspFor(page);
  app.use(precompressed(publicDir));
  app.use(express.static(publicDir, {
    index: false,
    setHeaders: (res, file) => {
      res.set('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      if (/\.html(\.br|\.gz)?$/.test(file)) res.set('Content-Security-Policy', csp(res.req.headers.host));
    },
  }));
  // a chunk from an older build must fail as such, not come back as the HTML page
  app.use('/assets', (req, res) => res.status(404).end());
  // not get('*'): that one refuses an address with a broken % sequence
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    // no page has a dot in the first part of its address (/.env, /wp-login.php)
    if (/^\/[^/]*\./.test(req.path)) return res.status(404).type('text').send('Nicht gefunden');
    res.set({ 'Cache-Control': 'no-cache', 'Content-Security-Policy': csp(req.headers.host) }).type('html').send(page);
  });
}

app.use(onError);

const port = Number(process.env.PORT) || 3000;
const server = app.listen(port, '0.0.0.0', (err) => {
  if (err) throw err;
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
  startCalendars();
  startLetters();
  startInventory();
  startWishlist();
  startUpdates();
  startBackup();
});
server.requestTimeout = 0;
attachConsole(server);

// `docker stop` sends SIGTERM and kills the process after 15 s (docker-compose.yml).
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
