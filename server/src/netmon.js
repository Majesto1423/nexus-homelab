import { db } from './db.js';
import { HttpError } from './util.js';
import { pingOnce } from './monitor.js';
import { inMaintenance } from './maintenance.js';
import { moduleJob, moduleOn } from './modules.js';
import { accessOf, pollSnmp, probeSnmp, snmpError } from './snmp.js';
import { recordMetric } from './nethistory.js';
import { evaluate, parseJson, reportOutages } from './netalerts.js';
import { reverse, startNeighbors } from './netneigh.js';
import { buildPlan } from './netplan.js';
import { unifiCounters, unifiPlan, unifiSeen } from './unifi.js';
import { rememberSurroundings } from './devicemail.js';
import { wanSummary } from './wan.js';
import { pveOverview } from './graph.js';
import { isConfigured as pveConfigured } from './proxmox.js';

// ---------- Device checks ----------

const CHECK_INTERVAL = 60 * 1000;

// how a device can be monitored: ping, ping and SNMP, or its status in UniFi (when a firewall drops ping and SNMP)
export const WATCHED = ['ping', 'snmp', 'unifi'];
export const isWatched = (d) => WATCHED.includes(d?.monitor);

// ethernetCsmacd, fastEther, gigabitEthernet, ieee80211 – the ports people actually plug things into
const PHYSICAL = new Set([6, 62, 117, 71]);

function recordTraffic(deviceId, { ts, ports }) {
  const insert = db.prepare('INSERT INTO net_traffic (device_id, ts, port, in_rate, out_rate) VALUES (?, ?, ?, ?, ?)');
  db.transaction(() => {
    for (const p of ports) {
      if (PHYSICAL.has(p.type) && p.oper === 'up' && p.inRate !== null && p.outRate !== null) insert.run(deviceId, ts, p.index, p.inRate, p.outRate);
    }
  })();
}

// Without SNMP the byte counters of UniFi tell how much goes through a device, if it is one of UniFi's or hangs on one.
// They are taken from the last answer of the controller, so this costs no request.
const counted = new Map(); // device id -> the counters of the check before
function recordUnifiTraffic(d) {
  const next = unifiCounters(d.mac);
  const before = counted.get(d.id);
  if (!next || next.at === before?.at) return;
  counted.set(d.id, next);
  if (!before) return;
  const seconds = (next.at - before.at) / 1000;
  const old = new Map(before.ports.map((p) => [p.port, p]));
  const ports = next.ports.map((p) => {
    const b = old.get(p.port);
    // a counter that went backwards started over
    const rate = (k) => (b && p[k] >= b[k] ? Math.round(((p[k] - b[k]) * 8) / seconds) : null);
    return { index: p.port, type: 6, oper: 'up', inRate: rate('in'), outRate: rate('out') };
  });
  recordTraffic(d.id, { ts: next.at, ports });
}

const failures = new Map();
const running = new Map();
const seenAt = new Map(); // device id -> time of the UniFi answer its last check used

// one check at a time per device; a second request waits and then checks with the current settings.
// `fresh`: asked for by someone, so UniFi is asked again instead of using its answer from a moment ago
export function checkNetDevice({ id }, { fresh = false } = {}) {
  const next = (running.get(id) || Promise.resolve()).catch(() => {}).then(() => check(id, fresh));
  running.set(id, next);
  return next.finally(() => { if (running.get(id) === next) running.delete(id); });
}

const load = db.prepare('SELECT * FROM net_devices WHERE id = ?');
const setupOf = (d) => [d.monitor, d.ip, d.hostname, d.mac, d.snmp_profile, d.snmp_community, d.snmp_version].join('\n');

async function check(id, fresh) {
  const d = load.get(id);
  if (!isWatched(d)) return;
  if (d.monitor === 'unifi') return checkUnifi(d, fresh);
  const host = (d.ip || d.hostname || '').trim();
  if (!host) return;
  const isSnmp = d.monitor === 'snmp';
  const access = isSnmp ? accessOf(d) : null;
  const [ping, poll] = await Promise.all([
    pingOnce(host).then((ms) => ({ ms }), (e) => ({ error: e.message })),
    isSnmp ? pollSnmp(host, access, { info: parseJson(d.snmp_info, null), ports: parseJson(d.snmp_ports, null) })
      .catch((e) => ({ error: snmpError(e, access) })) : null,
  ]);

  // deleted or set up differently while the check was running: the next one counts
  const current = load.get(id);
  if (!current || setupOf(current) !== setupOf(d)) return;

  const snmpOk = !!poll && !poll.error;
  // a device that answers SNMP but not ping is up as well
  const ok = ping.ms !== undefined || snmpOk;
  const latency = ping.ms ?? (snmpOk ? poll.latency : null);
  const error = isSnmp && poll.error ? `SNMP: ${poll.error}` : ok ? null : ping.error;
  save(d, current, { ok, latency, error, status: isSnmp && !snmpOk ? 'warn' : 'up', poll: snmpOk ? poll : null, snmpFailed: isSnmp && !snmpOk ? poll.error : null });
}

// Asks the UniFi controllers instead of the device. Their answer may be up to 20 s old; one that a check has used
// already does not count as a second failure.
async function checkUnifi(d, fresh) {
  const r = await unifiSeen(d, fresh ? { maxAge: 0 } : undefined);
  const current = load.get(d.id);
  if (!current || setupOf(current) !== setupOf(d)) return;
  if (r.unknown) {
    // nobody to ask: the status from before stays (netalerts.js treats it as unknown once it is old)
    db.prepare('UPDATE net_devices SET last_error = ? WHERE id = ?').run(r.unknown, d.id);
    return;
  }
  const again = !r.online && seenAt.get(d.id) === r.at;
  seenAt.set(d.id, r.at);
  save(d, current, { ok: r.online, latency: null, error: r.text, status: 'up', again });
}

// the result of a check: status, history, alerts. `r`: { ok, latency, error, status (when ok), poll, snmpFailed, again }
function save(d, current, r) {
  const { id } = d;
  const { ok, latency, error, poll } = r;
  const snmpOk = !!poll;
  let status = r.status;
  if (!ok) {
    const n = (failures.get(id) || 0) + (r.again ? 0 : 1);
    failures.set(id, n);
    status = n >= 2 || (d.status !== 'up' && d.status !== 'warn') ? 'down' : d.status;
  } else {
    failures.set(id, 0);
  }

  const now = Date.now();
  const sys = snmpOk ? poll.system : {};
  const sample = {
    cpu: sys.cpu ?? null,
    mem: sys.memTotal ? (sys.memUsed / sys.memTotal) * 100 : null,
    temp: sys.temps?.length ? Math.max(...sys.temps.map((t) => t.value)) : null,
  };
  recordMetric(id, { ts: now, ok, latency: ok ? latency : null, ...sample });

  const patch = { status, latency: latency === null ? null : Math.round(latency * 10) / 10, last_check: now, last_error: error };
  if (status !== d.status) patch.last_change = now;
  if (snmpOk) {
    patch.snmp_info = JSON.stringify(poll.system);
    patch.snmp_ports = JSON.stringify(poll.ports);
    recordTraffic(id, poll.ports);
  }
  if (current.monitor !== 'snmp') recordUnifiTraffic(current);
  // `current` carries edits to notifications, thresholds and watched ports made during the check
  patch.alert_state = JSON.stringify(evaluate(current, {
    status, sample, ports: snmpOk ? poll.ports.ports : null, rebooted: snmpOk && poll.rebooted, printer: snmpOk ? poll.printer : null,
    uptime: sys.uptime, snmpFailed: r.snmpFailed || null,
  }, now));
  db.prepare(`UPDATE net_devices SET ${Object.keys(patch).map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...patch, id });
}

async function pool(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item).catch((e) => console.error('Netzwerk:', e.message));
    }
  });
  await Promise.all(workers);
}

let checking = false;
export async function checkAllNetDevices() {
  if (checking) return;
  checking = true;
  try {
    // inside a maintenance window nothing is checked, so the status from before stays and an outage that
    // outlasts the window is reported as usual
    const now = Date.now();
    const list = db.prepare(`SELECT id, maintenance FROM net_devices WHERE monitor IN (${WATCHED.map((m) => `'${m}'`).join(', ')})`).all().filter((d) => !inMaintenance(d, now));
    await pool(list, 16, checkNetDevice);
    await reportRound();
    await rememberSurroundings((id) => failures.get(id) > 0).catch((e) => console.error('Netzwerk: Netzplan merken:', e.message));
  } finally {
    checking = false;
  }
}

// ---------- Outages behind outages ----------

// The plan as it was when every source answered. When the router goes down, the UniFi controller on it may go with
// it, and its links are needed most just then.
let known = { links: [], pve: [] };

/** the network plan with what UniFi and Proxmox know; `complete`: all of them answered */
export async function loadPlan() {
  const { unifi, ...extra } = await unifiPlan();
  const plan = await buildPlan({ wan: wanSummary(), ...extra });
  const pveLost = pveConfigured() && moduleOn('proxmox') && !(await pveOverview());
  return { plan, pveLost, complete: !unifi?.error && !pveLost };
}

async function outagePlan() {
  const { plan, pveLost, complete } = await loadPlan();
  const links = plan.links.map(({ a, b }) => ({ a, b }));
  if (complete) {
    known = { links, pve: plan.nodes.filter((n) => n.pve && n.type !== 'device').map(({ key, label }) => ({ key, label })) };
    return { nodes: plan.nodes, links };
  }
  // a Proxmox node that no longer answers counts as down, together with its guests
  const here = new Set(plan.nodes.map((n) => n.key));
  const lost = pveLost ? known.pve.filter((n) => !here.has(n.key)).map((n) => ({ ...n, type: 'node', pve: { online: false } })) : [];
  return { nodes: [...plan.nodes, ...lost], links: [...links, ...known.links] };
}

// after a round: decide about the devices that went down (netalerts.js reportOutages)
async function reportRound() {
  const states = db.prepare('SELECT status, alert_state FROM net_devices WHERE alert_state IS NOT NULL').all().map((d) => ({ status: d.status, ...parseJson(d.alert_state, {}) }));
  const undecided = states.some(({ status, outage: o }) => status === 'down' && o && !o.sent && !o.quiet);
  if (!undecided && !states.some((s) => s.back)) return;
  let plan = null;
  try {
    if (undecided) plan = await outagePlan();
  } catch (e) {
    console.error('Netzwerk: Netzplan für Ausfälle:', e.message);
  }
  // synchronous from here on, so no check writes in between
  const changed = reportOutages(db.prepare('SELECT * FROM net_devices').all(), plan, { missed: (id) => (failures.get(id) || 0) > 0 });
  const update = db.prepare('UPDATE net_devices SET alert_state = ? WHERE id = ?');
  for (const [id, state] of changed) update.run(JSON.stringify(state), id);
}

export function startNetMonitor() {
  const run = moduleJob('network', () => checkAllNetDevices().catch(console.error));
  setTimeout(run, 5000);
  setInterval(run, CHECK_INTERVAL);
  startNeighbors();
}

// ---------- Network scan ----------

function ipToInt(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}
const intToIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export function hostsOf(cidr) {
  const m = /^(\d+\.\d+\.\d+\.\d+)(?:\/(\d+))?$/.exec(String(cidr || '').trim());
  if (!m) throw new HttpError(400, 'Bitte ein Netz im Format 192.168.1.0/24 angeben');
  const bits = m[2] === undefined ? 32 : Number(m[2]);
  const base = ipToInt(m[1]);
  if (base === null || bits > 32) throw new HttpError(400, 'Ungültiges Netz');
  if (bits < 22) throw new HttpError(400, 'Das Netz ist zu groß. Maximal /22 (1024 Adressen) auf einmal.');
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  const net = (base & mask) >>> 0;
  const size = 2 ** (32 - bits);
  if (size <= 2) return Array.from({ length: size }, (_, i) => intToIp(net + i));
  return Array.from({ length: size - 2 }, (_, i) => intToIp(net + 1 + i));
}

// rough device type from what SNMP tells us
function guessKind(sys) {
  if (sys?.printer) return 'Drucker';
  const t = `${sys?.descr || ''} ${sys?.name || ''}`;
  if (/pfsense|opnsense|fortigate|sophos|firewall/i.test(t)) return 'Firewall';
  if (/\bUSW|switch|catalyst|procurve|aruba.*(?:switch|cx)|\bGS\d{3}|TL-SG|CRS\d|\bSG\d{3}/i.test(t)) return 'Switch';
  if (/\bUAP|\bU6|\bU7|access ?point|\bAP\b/i.test(t)) return 'Access Point';
  if (/routeros|mikrotik|edgeos|edgerouter|\bUDM|\bUXG|\bUSG|fritz|router|gateway/i.test(t)) return 'Router';
  if (/laserjet|printer|brother|epson|canon|kyocera|lexmark/i.test(t)) return 'Drucker';
  if (/synology|diskstation|qnap|truenas|freenas|unraid|\bnas\b/i.test(t)) return 'NAS';
  if (/proxmox|pve/i.test(t)) return 'Server';
  if (/linux/i.test(t)) return 'Server';
  if (/windows/i.test(t)) return 'Client';
  return null;
}

let scan = null;

export function scanStatus() {
  if (!scan) return null;
  const { id, cidr, total, scanned, done, started, results, error } = scan;
  return { id, cidr, total, scanned, done, started, error, results: [...results].sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip)) };
}

export function startScan({ cidr, access, useSnmp = true }) {
  if (scan && !scan.done) throw new HttpError(409, 'Es läuft bereits ein Scan');
  const hosts = hostsOf(cidr);
  const known = new Map(db.prepare('SELECT id, hostname, ip FROM net_devices WHERE ip IS NOT NULL').all().map((d) => [d.ip.trim(), d]));
  const current = {
    id: Date.now(), cidr, total: hosts.length, scanned: 0, done: false, started: Date.now(), results: [], error: null,
  };
  scan = current;

  pool(hosts, 48, async (ip) => {
    const [ping, sys] = await Promise.all([
      pingOnce(ip, 1).catch(() => null),
      useSnmp ? probeSnmp(ip, access) : Promise.resolve(null),
    ]);
    if (ping !== null || sys) {
      const existing = known.get(ip);
      current.results.push({
        ip,
        ping,
        snmp: sys,
        dns: await reverse(ip),
        kind: guessKind(sys),
        existing: existing ? { id: existing.id, hostname: existing.hostname } : null,
      });
    }
    current.scanned += 1;
  }).catch((e) => { current.error = e.message; })
    .finally(() => { current.done = true; });

  return scanStatus();
}
