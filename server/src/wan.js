import dns from 'node:dns';
import { db, getSetting, setSetting } from './db.js';
import { alert, alertSettings, pingHost, publicIp } from './monitor.js';
import { moduleJob } from './modules.js';
import { HttpError } from './util.js';

// When nothing answers, the router is pinged too, so an outage says whether the line or the home network was down.

const MINUTE = 60000;
const DAY = 86400000;
const KEEP_CHECKS = 90 * DAY;
const KEEP_SPEED = 365 * DAY;
// a single lost minute is listed, but reported only from the second one on
const ALERT_AFTER = 2;
const SPEED_URL = (process.env.SPEEDTEST_URL || 'https://speed.cloudflare.com').replace(/\/+$/, '');

export const WAN_DEFAULTS = { targets: ['1.1.1.1', '9.9.9.9', '8.8.8.8'], speedtest: false, speedEvery: 6 };
const SPEED_EVERY = [1, 3, 6, 12, 24];
const HOST_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function wanSettings() {
  const s = { ...WAN_DEFAULTS, ...getSetting('wan', {}) };
  if (!Array.isArray(s.targets) || !s.targets.length) s.targets = WAN_DEFAULTS.targets;
  return s;
}

export function saveWanSettings(body = {}) {
  const cur = wanSettings();
  const next = { ...cur };
  if (body.targets !== undefined) {
    const list = (Array.isArray(body.targets) ? body.targets : String(body.targets).split(/[\s,;]+/))
      .map((t) => String(t).trim().toLowerCase()).filter(Boolean);
    const bad = list.find((t) => !HOST_RE.test(t));
    if (bad) throw new HttpError(400, `„${bad}“ ist keine gültige IP-Adresse und kein Hostname`);
    const unique = [...new Set(list)];
    if (!unique.length) throw new HttpError(400, 'Mindestens ein Ziel angeben');
    if (unique.length > 5) throw new HttpError(400, 'Höchstens fünf Ziele');
    next.targets = unique;
  }
  if (body.speedtest !== undefined) next.speedtest = !!body.speedtest;
  if (body.speedEvery !== undefined) {
    const h = Number(body.speedEvery);
    if (!SPEED_EVERY.includes(h)) throw new HttpError(400, 'Ungültiger Abstand');
    next.speedEvery = h;
  }
  setSetting('wan', { targets: next.targets, speedtest: next.speedtest, speedEvery: next.speedEvery });
  return next;
}

function routerIp() {
  const r = db.prepare("SELECT ip FROM net_devices WHERE kind IN ('Router', 'Firewall') AND ip IS NOT NULL AND ip != '' ORDER BY kind = 'Firewall', id LIMIT 1").get();
  if (r) return r.ip.trim();
  const s = db.prepare("SELECT gateway FROM subnets WHERE gateway IS NOT NULL AND gateway != '' ORDER BY vlan, id LIMIT 1").get();
  return s ? s.gateway.split(/[\s,;]+/)[0] : null;
}

async function dnsTime() {
  const t0 = Date.now();
  try {
    await Promise.race([
      dns.promises.resolve4('example.com'),
      new Promise((_, reject) => { setTimeout(() => reject(new Error('timeout')), 4000); }),
    ]);
    return Date.now() - t0;
  } catch {
    return null;
  }
}

const median = (list) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

let speedRunning = false;
let lastCheck = null;

const openOutage = () => db.prepare('SELECT * FROM wan_outages WHERE end IS NULL ORDER BY start DESC LIMIT 1').get();
const REASONS = { router: 'Router antwortet nicht', line: 'Router erreichbar, Internet nicht', unknown: 'Keine Antwort' };

function timeText(ts) {
  return new Date(ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: process.env.TZ || undefined });
}
export function durationText(ms) {
  const m = Math.max(1, Math.round(ms / MINUTE));
  if (m < 60) return `${m} Min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} Std${m % 60 ? ` ${m % 60} Min` : ''}`;
  return `${Math.floor(h / 24)} Tage ${h % 24} Std`;
}

let queue = Promise.resolve();
export function checkWan() {
  const run = queue.then(() => checkOnce(Date.now()));
  queue = run.catch(() => {});
  return run;
}

async function checkOnce(now) {
  const { targets } = wanSettings();
  const pings = await Promise.all(targets.map((h) => pingHost(h, 3).catch(() => null)));
  const answered = pings.filter((p) => p && p.received > 0);
  const up = answered.length > 0;
  // public resolvers drop some pings on purpose; a lossy line loses packets to every target, so the best one counts
  const loss = up ? Math.min(...answered.map((p) => p.loss)) : 100;
  const latency = up && !speedRunning ? round(median(answered.map((p) => p.avg)), 2) : null;
  const dnsMs = up ? await dnsTime() : null;
  let reason = null;
  if (!up) {
    const router = routerIp();
    if (!router) reason = 'unknown';
    else reason = (await pingHost(router, 2).catch(() => null))?.received ? 'line' : 'router';
  }
  db.prepare('INSERT OR REPLACE INTO wan_checks (ts, ok, latency, loss, dns) VALUES (?, ?, ?, ?, ?)').run(now, up ? 1 : 0, latency, loss, dnsMs);
  trackOutage(now, up, reason);
  lastCheck = {
    ts: now, up, latency, loss, dns: dnsMs, reason,
    targets: targets.map((host, i) => ({ host, up: !!pings[i]?.received, latency: pings[i]?.avg ?? null, loss: pings[i]?.loss ?? 100 })),
  };
  return lastCheck;
}

function trackOutage(now, up, reason) {
  const open = openOutage();
  if (up) {
    if (!open) return;
    db.prepare('UPDATE wan_outages SET end = ? WHERE id = ?').run(now, open.id);
    if (open.alerted) {
      alert('ok', 'Internet', `Internet wieder da nach ${durationText(now - open.start)} (weg seit ${timeText(open.start)} Uhr)`, 'wan');
    }
    return;
  }
  if (!open) {
    db.prepare('INSERT INTO wan_outages (start, checks, reason) VALUES (?, 1, ?)').run(now, reason);
    return;
  }
  const checks = open.checks + 1;
  // once the router answered nobody can say the home network was the cause
  const why = open.reason === 'line' || reason === 'line' ? 'line' : reason;
  db.prepare('UPDATE wan_outages SET checks = ?, reason = ? WHERE id = ?').run(checks, why, open.id);
  if (checks >= ALERT_AFTER && !open.alerted && alertSettings().wanDown !== false) {
    db.prepare('UPDATE wan_outages SET alerted = 1 WHERE id = ?').run(open.id);
    alert('error', 'Internet', `Internet weg seit ${timeText(open.start)} Uhr: ${REASONS[why]}`, 'wan');
  }
}

// after a restart nobody knows how long an open outage went on: it ends with the last check that saw it
function closeStaleOutage() {
  const open = openOutage();
  if (!open) return;
  const last = db.prepare('SELECT MAX(ts) AS t FROM wan_checks WHERE ts >= ? AND ok = 0').get(open.start).t || open.start;
  if (Date.now() - last > 5 * MINUTE) db.prepare('UPDATE wan_outages SET end = ? WHERE id = ?').run(last + MINUTE, open.id);
}

const UA = { 'user-agent': 'Nexus-Homelab/1.0 (speed test)' };

async function timed(url, init) {
  const t0 = performance.now();
  const r = await fetch(url, { ...init, headers: { ...UA, ...init?.headers }, signal: AbortSignal.timeout(40000) });
  const head = performance.now();
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  let n = 0;
  for await (const chunk of r.body) n += chunk.length;
  // "cfSpeedEdge;dur=5, cfSpeedWorker;dur=20": how long Cloudflare worked on it, which is no line time
  const server = [...String(r.headers.get('server-timing') || '').matchAll(/dur=([\d.]+)/g)].reduce((sum, m) => sum + Number(m[1]), 0);
  return { bytes: n, total: performance.now() - t0, ttfb: head - t0, server };
}

async function latencyOf() {
  const list = [];
  for (let i = 0; i < 6; i++) {
    const r = await timed(`${SPEED_URL}/__down?bytes=0`);
    if (i) list.push(Math.max(0, r.ttfb - r.server)); // the first one also opens the connection
  }
  const jitter = list.slice(1).reduce((sum, v, i) => sum + Math.abs(v - list[i]), 0) / Math.max(1, list.length - 1);
  return { ping: median(list), jitter };
}

async function throughput(sizes, run, ping) {
  let best = null;
  for (const size of sizes) {
    let r;
    try {
      r = await run(size);
    } catch (e) {
      if (best === null) throw e;
      break;
    }
    const secs = Math.max(0.001, (r.total - ping) / 1000);
    if (size >= 1e6) best = Math.max(best ?? 0, (r.bytes * 8) / secs / 1e6);
    if (r.total > 2500) break;
  }
  return best;
}

export async function runSpeedTest() {
  if (speedRunning) throw new HttpError(409, 'Es läuft schon eine Messung');
  speedRunning = true;
  const ts = Date.now();
  try {
    const lat = await latencyOf();
    const down = await throughput([1e5, 1e6, 1e7, 2.5e7, 1e8], (n) => timed(`${SPEED_URL}/__down?bytes=${n}`), lat.ping);
    const up = await throughput([1e5, 1e6, 5e6, 1e7, 2.5e7], async (n) => ({
      ...(await timed(`${SPEED_URL}/__up`, { method: 'POST', body: Buffer.alloc(n), headers: { 'content-type': 'application/octet-stream' } })),
      bytes: n,
    }), lat.ping);
    const colo = process.env.SPEEDTEST_URL ? null : (await publicIp().catch(() => null))?.colo || null;
    const row = { ts, down: round(down, 1), up: round(up, 1), ping: round(lat.ping, 1), jitter: round(lat.jitter, 1), server: colo, error: null };
    db.prepare('INSERT INTO wan_speed (ts, down, up, ping, jitter, server, error) VALUES (@ts, @down, @up, @ping, @jitter, @server, @error)').run(row);
    return row;
  } catch (e) {
    const row = { ts, down: null, up: null, ping: null, jitter: null, server: null, error: e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.message };
    db.prepare('INSERT INTO wan_speed (ts, down, up, ping, jitter, server, error) VALUES (@ts, @down, @up, @ping, @jitter, @server, @error)').run(row);
    return row;
  } finally {
    speedRunning = false;
  }
}

async function scheduledSpeedTest() {
  const s = wanSettings();
  if (!s.speedtest || speedRunning) return;
  const last = db.prepare('SELECT MAX(ts) AS t FROM wan_speed').get().t || 0;
  // a few minutes of slack so the test does not drift by one round
  if (Date.now() - last < s.speedEvery * 3600000 - 5 * MINUTE || openOutage()) return;
  await runSpeedTest();
}

const RANGES = { day: [DAY, 10 * MINUTE], week: [7 * DAY, 3600000], month: [30 * DAY, 4 * 3600000], quarter: [90 * DAY, 12 * 3600000] };
export const WAN_RANGES = Object.keys(RANGES);

export function wanSeries(range) {
  const [span, step] = RANGES[range] || RANGES.day;
  const from = Math.floor((Date.now() - span) / step) * step;
  // the step is written into the statement: bound numbers arrive as REAL and would turn the division into a fraction
  return db.prepare(`SELECT CAST((ts - ?) / ${step} AS INTEGER) AS b, COUNT(*) AS n, SUM(ok) AS ok, AVG(latency) AS latency, AVG(loss) AS loss, AVG(dns) AS dns
    FROM wan_checks WHERE ts >= ? GROUP BY b ORDER BY b`).all(from, from)
    .map((r) => ({
      time: Math.round((from + (r.b + 0.5) * step) / 1000),
      uptime: round((r.ok * 100) / r.n, 2), latency: round(r.latency, 2), loss: round(r.loss, 1), dns: round(r.dns, 0),
      down: (r.n - r.ok),
    }));
}

function uptimeSince(ms) {
  const r = db.prepare('SELECT COUNT(*) AS n, SUM(ok) AS ok FROM wan_checks WHERE ts >= ?').get(Date.now() - ms);
  return r.n ? round((r.ok * 100) / r.n, 2) : null;
}

function outageStats(ms) {
  const from = Date.now() - ms;
  const rows = db.prepare('SELECT start, end FROM wan_outages WHERE COALESCE(end, ?) >= ?').all(Date.now(), from);
  return { count: rows.length, minutes: Math.round(rows.reduce((sum, o) => sum + ((o.end ?? Date.now()) - Math.max(o.start, from)), 0) / MINUTE) };
}

// warn: answers, but loses packets or has no DNS
export function wanSummary() {
  const last = lastCheck || (() => {
    const r = db.prepare('SELECT * FROM wan_checks ORDER BY ts DESC LIMIT 1').get();
    return r ? { ts: r.ts, up: !!r.ok, latency: r.latency, loss: r.loss, dns: r.dns } : null;
  })();
  if (!last || Date.now() - last.ts > 10 * MINUTE) return { status: 'none' };
  const open = openOutage();
  const recent = db.prepare('SELECT AVG(loss) AS loss FROM wan_checks WHERE ts > ? AND ok = 1').get(Date.now() - 5.5 * MINUTE).loss ?? 0;
  const status = !last.up ? 'down' : recent >= 10 || last.dns === null ? 'warn' : 'up';
  const since = open ? open.start : db.prepare('SELECT MAX(end) AS t FROM wan_outages').get().t;
  return { status, latency: last.latency, loss: last.up ? round(recent, 0) : 100, dns: last.dns, since, checked: last.ts, reason: open ? REASONS[open.reason] || null : null };
}

export function wanOverview() {
  const s = wanSettings();
  const ip = getSetting('public_ip', { ip: null, since: null, previous: null });
  return {
    summary: wanSummary(),
    last: lastCheck,
    settings: { targets: s.targets, speedtest: s.speedtest, speedEvery: s.speedEvery, speedEveryOptions: SPEED_EVERY },
    uptime: { d1: uptimeSince(DAY), d7: uptimeSince(7 * DAY), d30: uptimeSince(30 * DAY), d90: uptimeSince(90 * DAY) },
    outages30: outageStats(30 * DAY),
    outages: db.prepare('SELECT id, start, end, checks, reason FROM wan_outages ORDER BY start DESC LIMIT 100').all()
      .map((o) => ({ ...o, reasonText: REASONS[o.reason] || null })),
    ip: { current: ip.ip, since: ip.since, history: db.prepare('SELECT ip, first_seen, last_seen FROM wan_ips ORDER BY first_seen DESC LIMIT 50').all() },
    speed: {
      running: speedRunning,
      list: db.prepare('SELECT ts, down, up, ping, jitter, server, error FROM wan_speed ORDER BY ts DESC LIMIT 200').all(),
    },
    since: db.prepare('SELECT MIN(ts) AS t FROM wan_checks').get().t,
  };
}

function wanHousekeeping() {
  const now = Date.now();
  db.prepare('DELETE FROM wan_checks WHERE ts < ?').run(now - KEEP_CHECKS);
  db.prepare('DELETE FROM wan_speed WHERE ts < ?').run(now - KEEP_SPEED);
  db.prepare('DELETE FROM wan_outages WHERE end IS NOT NULL AND end < ?').run(now - 2 * 365 * DAY);
}

export function startWan() {
  const job = moduleJob('network', () => checkWan());
  const speed = moduleJob('network', scheduledSpeedTest);
  const safe = (fn) => () => Promise.resolve().then(fn).catch((e) => console.error('Internet-Prüfung:', e.message));
  setTimeout(() => {
    try { closeStaleOutage(); } catch (e) { console.error(e); }
    safe(job)();
  }, 5000);
  setInterval(safe(job), MINUTE);
  setInterval(safe(speed), 5 * MINUTE);
  setInterval(safe(wanHousekeeping), 3600000);
}

