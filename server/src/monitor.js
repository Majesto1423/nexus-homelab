import net from 'node:net';
import tls from 'node:tls';
import { spawn } from 'node:child_process';
import { Agent, request } from 'undici';
import { choice, forAccounts, gets, KINDS, prefixOf, wanted } from './alertchoice.js';
import { tellChannels } from './channels.js';
import { db, getSetting, optimize, setSetting, ALERT_DEFAULTS } from './db.js';
import { sendMail } from './mailer.js';
import { sendNtfy } from './ntfy.js';
import { notifyDevice } from './notify.js';
import { isConfigured, overview } from './proxmox.js';
import { startNetMonitor } from './netmon.js';
import { startHealthMonitor } from './pvehealth.js';
import { netHousekeeping } from './nethistory.js';
import { HttpError, isoDay, logLine, networkError } from './util.js';
import { sessionsEnded } from './access.js';
import { trimAudit } from './audit.js';
import { purgeTrash } from './trash.js';
import { inMaintenance } from './maintenance.js';
import { nodeInMaintenance, serviceNodeWindow } from './pvemaint.js';
import { moduleJob } from './modules.js';

const CHECK_INTERVAL = 60 * 1000;
const insecure = new Agent({ connect: { rejectUnauthorized: false } });

/** the thresholds, they are the same for everybody; who hears about it: alertchoice.js */
export function alertSettings() {
  return getSetting('alerts', ALERT_DEFAULTS);
}

/** `kind`: see KINDS in alertchoice.js. False if nobody wants to hear about it, then it does not count as told. */
export function alert(kind, level, message, ref = null) {
  if (!wanted(kind)) return false;
  const { source, device } = KINDS[kind];
  db.prepare('INSERT INTO shared.alerts (ts, level, source, message, ref, kind) VALUES (?, ?, ?, ?, ?, ?)').run(Date.now(), level, source, message, ref, kind);
  console.log(logLine(`[alert:${level}] ${source}: ${message}`));
  if (device) {
    notifyDevice(kind, level, message, Number(ref.slice('netdevice:'.length)));
    return true;
  }
  tellChannels(kind, level, message);
  const prefix = prefixOf(level);
  forAccounts(() => {
    const c = choice();
    if (!gets(kind, ref, c)) return;
    if (c.email) {
      sendMail(`[Nexus] ${prefix}: ${message}`, `${new Date().toLocaleString('de-DE')}\n${source}: ${message}`)
        .catch((e) => console.error('E-Mail fehlgeschlagen:', e.message));
    }
    if (c.ntfy) {
      sendNtfy(level, `Nexus ${prefix}: ${source}`, message)
        .catch((e) => console.error('ntfy fehlgeschlagen:', e.message));
    }
  });
  return true;
}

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

// only the first 2 MB, so a service that streams something huge can't fill the memory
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
    proc.on('error', (e) => { clearTimeout(timer); reject(new HttpError(500, `ping nicht verfügbar: ${e.message}`)); });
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
    error = networkError(e);
  }
  const now = Date.now();
  db.prepare('INSERT INTO service_checks (service_id, ts, ok, latency) VALUES (?, ?, ?, ?)').run(s.id, now, ok ? 1 : 0, latency);

  // two failures in a row, to avoid flapping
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

  const quiet = s.paused || inMaintenance(s, now) || !!serviceNodeWindow(s, now);
  if (changed && s.status !== 'unknown' && s.notify && !quiet) {
    if (status === 'down') alert('serviceDown', 'error', `"${s.name}" ist nicht erreichbar (${error})`);
    else alert('serviceDown', 'ok', `"${s.name}" ist wieder erreichbar`);
  }
  await checkCert(s);
}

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
    const told = alert('certs', 'warning', left < 0
      ? `Zertifikat von "${s.name}" ist am ${when} abgelaufen`
      : `Zertifikat von "${s.name}" läuft am ${when} ab (noch ${left === 1 ? '1 Tag' : `${left} Tage`})`);
    if (told) alerted = 1;
  } else if (!soon) {
    alerted = 0;
  }
  db.prepare('UPDATE services SET cert_expires = ?, cert_checked = ?, cert_alerted = ? WHERE id = ?').run(expires, Date.now(), alerted, s.id);
}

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
    // Nothing is checked inside a maintenance window, so an outage that outlasts it is reported as usual.
    const now = Date.now();
    const services = db.prepare("SELECT * FROM services WHERE check_type IS NOT NULL AND check_type != 'none' AND NOT COALESCE(paused, 0)").all()
      .filter((s) => !inMaintenance(s, now) && !serviceNodeWindow(s, now));
    await Promise.allSettled(services.map(checkService));
  } finally {
    checking = false;
  }
}

const intentional = new Map();
export function markIntentional(vmid) {
  const now = Date.now();
  for (const [id, at] of intentional) if (now - at >= 10 * 60 * 1000) intentional.delete(id);
  intentional.set(Number(vmid), now);
}

let lastGuests = null;
let proxmoxDown = false;
let apiNode = null;
const nodeDown = new Set();
const diskAlerted = new Set();

function checkUsage(key, label, used, total, threshold) {
  if (!total) return;
  const pct = (used / total) * 100;
  if (pct >= threshold && !diskAlerted.has(key)) {
    if (alert('storageFull', 'warning', `${label} ist zu ${pct.toFixed(0)} % voll`)) diskAlerted.add(key);
  } else if (pct < threshold - 2 && diskAlerted.has(key)) {
    diskAlerted.delete(key);
    alert('storageFull', 'ok', `${label} ist wieder unter ${threshold} % (${pct.toFixed(0)} %)`);
  }
}

// The guest states from before a maintenance window are kept: a VM that is still down afterwards is reported then.
async function watchProxmox() {
  if (!isConfigured()) return;
  const now = Date.now();
  let ov;
  try {
    ov = await overview();
  } catch (e) {
    if (!proxmoxDown && !(apiNode && nodeInMaintenance(apiNode, now))) {
      alert('proxmoxDown', 'error', e.message);
      proxmoxDown = true;
    }
    return;
  }
  if (proxmoxDown) alert('proxmoxDown', 'ok', `Proxmox (${ov.nodes.find((n) => n.local)?.node || ov.node}) ist wieder erreichbar`);
  proxmoxDown = false;
  apiNode = ov.nodes.find((n) => n.local)?.node || apiNode;

  const nodes = new Map(ov.nodes.map((n) => [n.node, n]));
  for (const n of ov.nodes) {
    const up = n.online && n.status;
    if (!up && !nodeDown.has(n.node) && !n.in_maintenance) {
      nodeDown.add(n.node);
      alert('proxmoxDown', 'error', `Node ${n.node} ist nicht erreichbar`);
    } else if (up && nodeDown.has(n.node)) {
      nodeDown.delete(n.node);
      alert('proxmoxDown', 'ok', `Node ${n.node} ist wieder erreichbar`);
    }
  }
  const quiet = (name) => { const n = nodes.get(name); return !n || !!n.in_maintenance || !n.online || !n.status; };

  const next = new Map();
  for (const g of ov.guests) {
    const prev = lastGuests?.get(g.vmid);
    const recentAction = now - (intentional.get(g.vmid) || 0) < 10 * 60 * 1000;
    if (prev && !recentAction && (quiet(g.node) || quiet(prev.node))) {
      next.set(g.vmid, prev);
      continue;
    }
    next.set(g.vmid, { status: g.status, node: g.node });
    if (prev?.status === 'running' && g.status !== 'running' && !recentAction) {
      alert('guestDown', 'error', `${g.type === 'qemu' ? 'VM' : 'LXC'} ${g.vmid} (${g.name}) auf ${g.node} läuft nicht mehr (Status: ${g.status})`);
    }
  }
  lastGuests = next;

  const threshold = Number(alertSettings().diskThreshold) || 90;
  for (const s of ov.storage) {
    if (s.status && s.status !== 'available') continue;
    checkUsage(`storage:${s.shared ? '' : s.node}:${s.storage}`, `Speicher "${s.storage}"${s.shared ? '' : ` auf ${s.node}`}`, s.disk, s.maxdisk, threshold);
  }
  for (const n of ov.nodes) {
    if (n.status?.rootfs) checkUsage(`rootfs:${n.node}`, `Root-Dateisystem von ${n.node}`, n.status.rootfs.used, n.status.rootfs.total, threshold);
  }
}

export async function publicIp() {
  const r = await fetch('https://1.1.1.1/cdn-cgi/trace', { signal: AbortSignal.timeout(6000) });
  const text = await r.text();
  const field = (k) => text.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1] || null;
  return { ip: field('ip'), colo: field('colo') };
}

export function recordPublicIp(ip) {
  const known = getSetting('public_ip', { ip: null, since: null, previous: null });
  if (ip) rememberIp(ip, known);
  if (!ip || ip === known.ip) return known;
  const next = { ip, since: Date.now(), previous: known.ip };
  setSetting('public_ip', next);
  if (known.ip) alert('ipChange', 'warning', `Öffentliche IP-Adresse hat sich geändert: ${known.ip} → ${ip}`);
  return next;
}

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
    return;
  }
  recordPublicIp(ip);
}

function checkWarranty() {
  const days = Number(alertSettings().warrantyDays) || 30;
  const limit = isoDay(new Date(Date.now() + days * 86400000));
  const items = db.prepare(
    "SELECT * FROM inventory WHERE warranty_until IS NOT NULL AND warranty_until != '' AND warranty_until <= ? AND warranty_notified = 0"
  ).all(limit);
  for (const item of items) {
    const expired = item.warranty_until < isoDay();
    const date = new Date(item.warranty_until).toLocaleDateString('de-DE');
    const told = alert('warranty', 'warning', expired
      ? `Garantie von "${item.name}" ist am ${date} abgelaufen`
      : `Garantie von "${item.name}" läuft am ${date} ab`);
    if (told) db.prepare('UPDATE inventory SET warranty_notified = 1 WHERE id = ?').run(item.id);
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
  trimAudit();
  purgeTrash();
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
