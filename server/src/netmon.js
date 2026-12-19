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
import { unifiPlan } from './unifi.js';
import { wanSummary } from './wan.js';
import { pveOverview } from './graph.js';
import { isConfigured as pveConfigured } from './proxmox.js';

// ---------- Device checks ----------

const CHECK_INTERVAL = 60 * 1000;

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

const failures = new Map();
const running = new Map();

// one check at a time per device; a second request waits and then checks with the current settings
export function checkNetDevice({ id }) {
  const next = (running.get(id) || Promise.resolve()).catch(() => {}).then(() => check(id));
  running.set(id, next);
  return next.finally(() => { if (running.get(id) === next) running.delete(id); });
}

const load = db.prepare('SELECT * FROM net_devices WHERE id = ?');
const setupOf = (d) => [d.monitor, d.ip, d.hostname, d.snmp_profile, d.snmp_community, d.snmp_version].join('\n');

async function check(id) {
  const d = load.get(id);
  const host = (d?.ip || d?.hostname || '').trim();
  if (!host || !d.monitor || d.monitor === 'none') return;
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

  let status = isSnmp && !snmpOk ? 'warn' : 'up';
  if (!ok) {
    const n = (failures.get(id) || 0) + 1;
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
  // `current` carries edits to notifications, thresholds and watched ports made during the check
  patch.alert_state = JSON.stringify(evaluate(current, {
    status, sample, ports: snmpOk ? poll.ports.ports : null, rebooted: snmpOk && poll.rebooted, printer: snmpOk ? poll.printer : null,
    uptime: sys.uptime, snmpFailed: isSnmp && !snmpOk ? poll.error : null,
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
    const list = db.prepare("SELECT id, maintenance FROM net_devices WHERE monitor IN ('ping', 'snmp')").all().filter((d) => !inMaintenance(d, now));
    await pool(list, 16, checkNetDevice);
    await reportRound();
  } finally {
    checking = false;
  }
}

// ---------- Outages behind outages ----------

// The plan as it was when every source answered. When the router goes down, the UniFi controller on it may go with
// it, and its links are needed most just then.
let known = { links: [], pve: [] };

async function outagePlan() {
  const { unifi, ...extra } = await unifiPlan();
  const plan = await buildPlan({ wan: wanSummary(), ...extra });
  const links = plan.links.map(({ a, b }) => ({ a, b }));
  const pveLost = pveConfigured() && moduleOn('proxmox') && !(await pveOverview());
  if (!unifi?.error && !pveLost) {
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
  const undecided = db.prepare("SELECT alert_state FROM net_devices WHERE status = 'down'").all()
    .some((d) => { const o = parseJson(d.alert_state, {}).outage; return o && !o.sent && !o.quiet; });
  if (!undecided) return;
  let plan = null;
  try {
    plan = await outagePlan();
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
