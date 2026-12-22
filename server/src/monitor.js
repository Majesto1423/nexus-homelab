import net from 'node:net';
import tls from 'node:tls';
import { spawn } from 'node:child_process';
import { Agent, request } from 'undici';
import { allUsers, db, getSetting, optimize, runAs, setSetting, ALERT_DEFAULTS } from './db.js';
import { sendMail } from './mailer.js';
import { sendNtfy } from './ntfy.js';
import { isConfigured, overview } from './proxmox.js';
import { startNetMonitor } from './netmon.js';
import { startHealthMonitor } from './pvehealth.js';
import { netHousekeeping } from './nethistory.js';
import { HttpError, logLine } from './util.js';
import { sessionsEnded } from './access.js';
import { inMaintenance } from './maintenance.js';
import { nodeInMaintenance, serviceNodeWindow } from './pvemaint.js';
import { moduleJob } from './modules.js';

const CHECK_INTERVAL = 60 * 1000;
const insecure = new Agent({ connect: { rejectUnauthorized: false } });

export function alertSettings() {
  return getSetting('alerts', ALERT_DEFAULTS);
}

// `ref` names the entry the alert is about, e.g. "netdevice:3", so its page can list it
export function alert(level, source, message, ref = null) {
  db.prepare('INSERT INTO shared.alerts (ts, level, source, message, ref) VALUES (?, ?, ?, ?, ?)').run(Date.now(), level, source, message, ref);
  console.log(logLine(`[alert:${level}] ${source}: ${message}`));
  const prefix = level === 'ok' ? 'OK' : level === 'warning' ? 'Warnung' : 'Fehler';
  // alerts about the homelab go to every admin, through the channels each of them has switched on
  for (const admin of allUsers().filter((u) => u.admin)) {
    runAs(admin, () => {
      const settings = alertSettings();
      if (settings.email) {
        sendMail(`[Nexus] ${prefix}: ${message}`, `${new Date().toLocaleString('de-DE')}\n${source}: ${message}`)
          .catch((e) => console.error('E-Mail fehlgeschlagen:', e.message));
      }
      if (settings.ntfy) {
        sendNtfy(level, `Nexus ${prefix}: ${source}`, message)
          .catch((e) => console.error('ntfy fehlgeschlagen:', e.message));
      }
    });
  }
}

// ---------- Service checks ----------

function hostFromUrl(url) {
  try {
    const u = new URL(url);
    return { host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || (u.protocol === 'https:' ? '443' : '80') };
  } catch {
    return { host: '', port: '' };
  }
}

// "200", "2xx", "200-299" or a list of those; empty accepts everything below 400 plus 401/403 (login pages)
export function statusAccepted(code, spec) {
  const parts = String(spec || '').split(/[,;\s]+/).filter(Boolean);
  if (!parts.length) return code < 400 || code === 401 || code === 403;
  return parts.some((p) => {
    if (/^\dxx$/i.test(p)) return Math.floor(code / 100) === Number(p[0]);
    const [a, b] = p.split('-').map(Number);
    return b ? code >= a && code <= b : code === a;
  });
}

// the keyword is looked for in the first 2 MB, so a service that streams something huge can't fill the memory
async function firstBytes(body, max = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= max) break;
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function checkHttp(url, s = {}) {
  const t0 = Date.now();
  const res = await request(url, {
    method: 'GET',
    dispatcher: insecure,
    headersTimeout: 8000,
    bodyTimeout: 8000,
    headers: { 'user-agent': 'HomelabPortal/1.0' },
  });
  const keyword = (s.keyword || '').trim();
  const body = keyword ? await firstBytes(res.body) : await res.body.dump();
  const latency = Date.now() - t0;
  if (!statusAccepted(res.statusCode, s.expect_status)) throw new Error(`HTTP ${res.statusCode}`);
  if (keyword && !body.toLowerCase().includes(keyword.toLowerCase())) throw new Error(`Stichwort "${keyword}" nicht gefunden`);
  return latency;
}

// expiry of the TLS certificate, also for self-signed ones
function certExpiry(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const socket = tls.connect({ host, port: Number(u.port) || 443, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: false });
    socket.setTimeout(5000);
    socket.once('secureConnect', () => {
      const valid = socket.getPeerCertificate()?.valid_to;
      socket.end();
      if (valid) resolve(Date.parse(valid));
      else reject(new Error('Kein Zertifikat'));
    });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('Zeitüberschreitung')); });
    socket.once('error', (e) => { socket.destroy(); reject(e); });
  });
}

const ERROR_TEXT = {
  ECONNREFUSED: 'Verbindung abgelehnt',
  ECONNRESET: 'Verbindung zurückgesetzt',
  ETIMEDOUT: 'Zeitüberschreitung',
  UND_ERR_CONNECT_TIMEOUT: 'Zeitüberschreitung beim Verbinden',
  UND_ERR_HEADERS_TIMEOUT: 'Keine Antwort (Zeitüberschreitung)',
  UND_ERR_BODY_TIMEOUT: 'Antwort unvollständig (Zeitüberschreitung)',
  UND_ERR_SOCKET: 'Verbindung unterbrochen',
  ENOTFOUND: 'Hostname nicht gefunden',
  EAI_AGAIN: 'DNS-Auflösung fehlgeschlagen',
  EHOSTUNREACH: 'Host nicht erreichbar',
  ENETUNREACH: 'Netz nicht erreichbar',
  EPROTO: 'TLS-Fehler',
  ERR_INVALID_URL: 'Ungültige URL',
};

function checkTcp(host, port) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const socket = net.connect({ host, port: Number(port) });
    socket.setTimeout(5000);
    socket.once('connect', () => { socket.destroy(); resolve(Date.now() - t0); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('Zeitüberschreitung')); });
    socket.once('error', (e) => { socket.destroy(); reject(e); });
  });
}

export async function checkPing(host, wait = 2) {
  return Math.round(await pingOnce(host, wait));
}

// response time in ms with decimals; in a home network most devices answer in less than one
export function pingOnce(host, wait = 2) {
  return new Promise((resolve, reject) => {
    if (!/^[\w.\-:]+$/.test(host) || host.startsWith('-')) return reject(new Error('Ungültiger Host'));
    const proc = spawn('ping', ['-c', '1', '-W', String(wait), host]);
    let out = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.on('error', (e) => reject(new Error(`ping nicht verfügbar: ${e.message}`)));
    proc.on('close', (code) => {
      if (code !== 0) return reject(new Error('Keine Antwort auf Ping'));
      const m = out.match(/time[=<]([\d.]+)/);
      resolve(m ? Number(m[1]) : 0);
    });
  });
}

// several pings at once with every single reply, for the manual ping tool
export function pingHost(host, count = 4) {
  return new Promise((resolve, reject) => {
    host = String(host || '').trim();
    if (!host || host.startsWith('-') || !/^[\w.\-:]+$/.test(host)) return reject(new HttpError(400, 'Bitte eine gültige IP-Adresse oder einen Hostnamen angeben'));
    const n = Math.max(1, Math.min(10, Number(count) || 4));
    const proc = spawn('ping', ['-c', String(n), '-i', '0.5', '-W', '2', host]);
    let out = '';
    let err = '';
    const timer = setTimeout(() => proc.kill(), (n * 0.5 + 5) * 1000);
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => { clearTimeout(timer); reject(new Error(`ping nicht verfügbar: ${e.message}`)); });
    proc.on('close', () => {
      clearTimeout(timer);
      if (/unknown host|not known|failure in name resolution|bad address/i.test(err)) {
        return reject(new HttpError(400, `"${host}" konnte nicht aufgelöst werden`));
      }
      const ip = out.match(/^PING \S+ \(([^)]+)\)/m)?.[1] || host;
      const replies = [...out.matchAll(/icmp_seq=(\d+)\s+ttl=(\d+)\s+time=([\d.]+)/g)]
        .map((m) => ({ seq: Number(m[1]), ttl: Number(m[2]), time: Number(m[3]) }));
      const times = replies.map((r) => r.time);
      const round = (v) => Math.round(v * 100) / 100;
      resolve({
        host,
        ip,
        sent: n,
        received: replies.length,
        loss: Math.round(((n - replies.length) / n) * 100),
        replies,
        min: times.length ? round(Math.min(...times)) : null,
        avg: times.length ? round(times.reduce((a, b) => a + b, 0) / times.length) : null,
        max: times.length ? round(Math.max(...times)) : null,
        ts: Date.now(),
      });
    });
  });
}

function runCheck(s) {
  const target = (s.check_target || '').trim();
  if (s.check_type === 'http') return checkHttp(target || s.url, s);
  if (s.check_type === 'tcp') {
    if (target) {
      const i = target.lastIndexOf(':');
      return checkTcp(target.slice(0, i).replace(/^\[|\]$/g, ''), target.slice(i + 1));
    }
    const { host, port } = hostFromUrl(s.url);
    return checkTcp(host, port);
  }
  if (s.check_type === 'ping') return checkPing(target || hostFromUrl(s.url).host);
  return null;
}

const failures = new Map();

export async function checkService(s) {
  const pending = runCheck(s);
  if (!pending) return;
  let ok = true;
  let latency = null;
  let error = null;
  try {
    latency = await pending;
  } catch (e) {
    ok = false;
    const code = e.cause?.code || e.code;
    error = ERROR_TEXT[code] || e.message || code || String(e);
  }
  const now = Date.now();
  db.prepare('INSERT INTO service_checks (service_id, ts, ok, latency) VALUES (?, ?, ?, ?)').run(s.id, now, ok ? 1 : 0, latency);

  // Require two failures in a row before marking an online service as down, to avoid flapping.
  let status = 'up';
  if (!ok) {
    const n = (failures.get(s.id) || 0) + 1;
    failures.set(s.id, n);
    status = n >= 2 || s.status !== 'up' ? 'down' : 'up';
  } else {
    failures.set(s.id, 0);
  }
  const changed = status !== s.status;
  db.prepare(`UPDATE services SET status = ?, latency = ?, last_check = ?, last_error = ?,
    last_change = CASE WHEN ? THEN ? ELSE last_change END WHERE id = ?`)
    .run(status, latency, now, error, changed ? 1 : 0, now, s.id);

  // a manual check during a maintenance window updates the status but stays quiet
  const quiet = s.paused || inMaintenance(s, now) || !!serviceNodeWindow(s, now);
  if (changed && s.status !== 'unknown' && s.notify && !quiet && alertSettings().serviceDown) {
    if (status === 'down') alert('error', 'Dienst', `"${s.name}" ist nicht erreichbar (${error})`);
    else alert('ok', 'Dienst', `"${s.name}" ist wieder erreichbar`);
  }
  await checkCert(s);
}

// HTTPS services: read the certificate every 6 hours and warn before it expires
async function checkCert(s) {
  if (s.check_type !== 'http') return;
  const url = (s.check_target || '').trim() || s.url;
  if (!/^https:/i.test(url || '')) {
    if (s.cert_expires) db.prepare('UPDATE services SET cert_expires = NULL, cert_checked = NULL, cert_alerted = 0 WHERE id = ?').run(s.id);
    return;
  }
  if (Date.now() - (s.cert_checked || 0) < 6 * 3600000) return;
  let expires;
  try {
    expires = await certExpiry(url);
  } catch {
    return;
  }
  const days = Number(alertSettings().certDays) || 0;
  const soon = days > 0 && expires - Date.now() < days * 86400000;
  let alerted = s.cert_alerted ? 1 : 0;
  if (soon && !alerted && s.notify && !s.paused && !inMaintenance(s) && !serviceNodeWindow(s)) {
    const left = Math.floor((expires - Date.now()) / 86400000);
    const when = new Date(expires).toLocaleDateString('de-DE');
    alert('warning', 'Dienst', left < 0
      ? `Zertifikat von "${s.name}" ist am ${when} abgelaufen`
      : `Zertifikat von "${s.name}" läuft am ${when} ab (noch ${left} Tage)`);
    alerted = 1;
  } else if (!soon) {
    alerted = 0;
  }
  db.prepare('UPDATE services SET cert_expires = ?, cert_checked = ?, cert_alerted = ? WHERE id = ?').run(expires, Date.now(), alerted, s.id);
}

// 24 hourly buckets per service for the uptime strips
export function hourlyBuckets() {
  const now = Date.now();
  const rows = db.prepare(`SELECT service_id, CAST((? - ts) / 3600000 AS INTEGER) AS age, SUM(ok) AS ok, COUNT(*) AS n
    FROM service_checks WHERE ts > ? GROUP BY service_id, age`).all(now, now - 24 * 3600000);
  const byService = new Map();
  for (const r of rows) {
    if (!byService.has(r.service_id)) byService.set(r.service_id, Array.from({ length: 24 }, () => ({ ok: 0, n: 0 })));
    const b = byService.get(r.service_id)[23 - Math.min(23, r.age)];
    b.ok += r.ok;
    b.n += r.n;
  }
  return (id) => byService.get(id) || Array.from({ length: 24 }, () => ({ ok: 0, n: 0 }));
}

let checking = false;
async function checkAllServices() {
  if (checking) return;
  checking = true;
  try {
    // inside a maintenance window (of the service or of the Proxmox node it runs on) nothing is checked,
    // so the status from before the window stays and an outage that outlasts the window is reported as usual
    const now = Date.now();
    const services = db.prepare("SELECT * FROM services WHERE check_type IS NOT NULL AND check_type != 'none' AND NOT COALESCE(paused, 0)").all()
      .filter((s) => !inMaintenance(s, now) && !serviceNodeWindow(s, now));
    await Promise.allSettled(services.map(checkService));
  } finally {
    checking = false;
  }
}

// ---------- Proxmox watch ----------

const intentional = new Map();
export function markIntentional(vmid) {
  const now = Date.now();
  // only the last ten minutes count (recentAction below); older marks are dropped so the map can't keep growing
  for (const [id, at] of intentional) if (now - at >= 10 * 60 * 1000) intentional.delete(id);
  intentional.set(Number(vmid), now);
}

let lastGuests = null; // vmid -> { status, node }
let proxmoxDown = false; // the "not reachable" alert went out
let apiNode = null; // the node behind the configured address
const nodeDown = new Set();
const diskAlerted = new Set();

function checkUsage(key, label, used, total, threshold) {
  if (!total) return;
  const pct = (used / total) * 100;
  if (pct >= threshold && !diskAlerted.has(key)) {
    diskAlerted.add(key);
    alert('warning', 'Proxmox', `${label} ist zu ${pct.toFixed(0)} % voll`);
  } else if (pct < threshold - 2 && diskAlerted.has(key)) {
    diskAlerted.delete(key);
    alert('ok', 'Proxmox', `${label} ist wieder unter ${threshold} % (${pct.toFixed(0)} %)`);
  }
}

// Inside a node's maintenance window nothing about the node or its guests is reported, and the
// guest states from before the window are kept: a VM that is still down afterwards is reported then.
async function watchProxmox() {
  if (!isConfigured()) return;
  const settings = alertSettings();
  const now = Date.now();
  let ov;
  try {
    ov = await overview();
  } catch (e) {
    // the host the portal talks to is being maintained: expected, unless it outlasts the window
    if (!proxmoxDown && !(apiNode && nodeInMaintenance(apiNode, now))) {
      if (settings.proxmoxDown) alert('error', 'Proxmox', e.message);
      proxmoxDown = true;
    }
    return;
  }
  if (proxmoxDown && settings.proxmoxDown) alert('ok', 'Proxmox', `Proxmox (${ov.nodes.find((n) => n.local)?.node || ov.node}) ist wieder erreichbar`);
  proxmoxDown = false;
  apiNode = ov.nodes.find((n) => n.local)?.node || apiNode;

  const nodes = new Map(ov.nodes.map((n) => [n.node, n]));
  for (const n of ov.nodes) {
    const up = n.online && n.status;
    if (!up && !nodeDown.has(n.node) && !n.in_maintenance) {
      nodeDown.add(n.node);
      if (settings.proxmoxDown) alert('error', 'Proxmox', `Node ${n.node} ist nicht erreichbar`);
    } else if (up && nodeDown.has(n.node)) {
      nodeDown.delete(n.node);
      if (settings.proxmoxDown) alert('ok', 'Proxmox', `Node ${n.node} ist wieder erreichbar`);
    }
  }
  // maintained or offline node: its guests are not judged (an offline node is reported once above)
  const quiet = (name) => { const n = nodes.get(name); return !n || !!n.in_maintenance || !n.online || !n.status; };

  const next = new Map();
  for (const g of ov.guests) {
    const prev = lastGuests?.get(g.vmid);
    // shut down from the portal during the window: that is the new expected state
    const recentAction = now - (intentional.get(g.vmid) || 0) < 10 * 60 * 1000;
    if (prev && !recentAction && (quiet(g.node) || quiet(prev.node))) {
      next.set(g.vmid, prev);
      continue;
    }
    next.set(g.vmid, { status: g.status, node: g.node });
    if (settings.guestDown && prev?.status === 'running' && g.status !== 'running' && !recentAction) {
      alert('error', 'Proxmox', `${g.type === 'qemu' ? 'VM' : 'LXC'} ${g.vmid} (${g.name}) auf ${g.node} läuft nicht mehr (Status: ${g.status})`);
    }
  }
  lastGuests = next;

  const threshold = Number(settings.diskThreshold) || 90;
  for (const s of ov.storage) {
    if (s.status && s.status !== 'available') continue;
    checkUsage(`storage:${s.shared ? '' : s.node}:${s.storage}`, `Speicher "${s.storage}"${s.shared ? '' : ` auf ${s.node}`}`, s.disk, s.maxdisk, threshold);
  }
  for (const n of ov.nodes) {
    if (n.status?.rootfs) checkUsage(`rootfs:${n.node}`, `Root-Dateisystem von ${n.node}`, n.status.rootfs.used, n.status.rootfs.total, threshold);
  }
}

// ---------- Public IP ----------

export async function publicIp() {
  const r = await fetch('https://1.1.1.1/cdn-cgi/trace', { signal: AbortSignal.timeout(6000) });
  const text = await r.text();
  const field = (k) => text.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1] || null;
  return { ip: field('ip'), colo: field('colo') };
}

// remember the public address and report a change (the very first detection stays quiet)
export function recordPublicIp(ip) {
  const known = getSetting('public_ip', { ip: null, since: null, previous: null });
  if (ip) rememberIp(ip, known);
  if (!ip || ip === known.ip) return known;
  const next = { ip, since: Date.now(), previous: known.ip };
  setSetting('public_ip', next);
  if (known.ip && alertSettings().ipChange) {
    alert('warning', 'Internet', `Öffentliche IP-Adresse hat sich geändert: ${known.ip} → ${ip}`);
  }
  return next;
}

// every address the line had, with first and last time seen; the very first entry starts when the setting did
function rememberIp(ip, known) {
  const now = Date.now();
  const last = db.prepare('SELECT * FROM wan_ips ORDER BY first_seen DESC, id DESC LIMIT 1').get();
  if (last?.ip === ip) {
    db.prepare('UPDATE wan_ips SET last_seen = ? WHERE id = ?').run(now, last.id);
    return;
  }
  const first = !last && known.ip === ip && known.since ? known.since : now;
  db.prepare('INSERT INTO wan_ips (ip, first_seen, last_seen) VALUES (?, ?, ?)').run(ip, first, now);
}

async function watchPublicIp() {
  let ip;
  try {
    ip = (await publicIp()).ip;
  } catch {
    return; // offline: keep the last known address
  }
  recordPublicIp(ip);
}

// ---------- Warranty & housekeeping ----------

function checkWarranty() {
  const days = Number(alertSettings().warrantyDays) || 30;
  const limit = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  const items = db.prepare(
    "SELECT * FROM inventory WHERE warranty_until IS NOT NULL AND warranty_until != '' AND warranty_until <= ? AND warranty_notified = 0"
  ).all(limit);
  for (const item of items) {
    const expired = item.warranty_until < new Date().toISOString().slice(0, 10);
    const date = new Date(item.warranty_until).toLocaleDateString('de-DE');
    alert('warning', 'Inventar', expired
      ? `Garantie von "${item.name}" ist am ${date} abgelaufen`
      : `Garantie von "${item.name}" läuft am ${date} ab`);
    db.prepare('UPDATE inventory SET warranty_notified = 1 WHERE id = ?').run(item.id);
  }
}

let optimized = false;
function housekeeping() {
  const now = Date.now();
  db.prepare('DELETE FROM service_checks WHERE ts < ?').run(now - 30 * 86400000);
  netHousekeeping(now);
  db.prepare('DELETE FROM alerts WHERE ts < ?').run(now - 90 * 86400000);
  if (db.prepare('DELETE FROM sessions WHERE expires < ?').run(now).changes) sessionsEnded();
  db.prepare('DELETE FROM login_attempts WHERE ts < ?').run(now - 90 * 86400000);
  // keeps SQLite's table statistics current so it picks the right index (all tables once after start, then as needed)
  optimize(!optimized);
  optimized = true;
}

function every(ms, fn) {
  const run = () => Promise.resolve().then(fn).catch((e) => console.error(e));
  setTimeout(run, 3000);
  setInterval(run, ms);
}

export function startMonitors() {
  every(CHECK_INTERVAL, moduleJob('services', checkAllServices));
  every(CHECK_INTERVAL, moduleJob('proxmox', watchProxmox));
  startNetMonitor();
  startHealthMonitor();
  every(5 * 60 * 1000, watchPublicIp);
  every(6 * 3600 * 1000, moduleJob('inventory', checkWarranty));
  every(3600 * 1000, housekeeping);
}
