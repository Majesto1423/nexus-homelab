import dns from 'node:dns/promises';
import { db } from './db.js';
import { wanted } from './alertchoice.js';
import { alert } from './monitor.js';
import { accessOf, readNeighbors } from './snmp.js';
import { moduleJob } from './modules.js';
import { HttpError } from './util.js';

const INTERVAL = 5 * 60000;
const KEEP = 30 * 86400000;

export const normalizeMac = (v) => {
  const hex = String(v || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  return hex.length === 12 ? hex.match(/../g).join(':') : null;
};
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const isDevice = (mac) => mac !== '00:00:00:00:00:00' && !(parseInt(mac.slice(0, 2), 16) & 1);

export async function reverse(ip) {
  try {
    const names = await Promise.race([dns.reverse(ip), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 1500))]);
    return names[0] || null;
  } catch {
    return null;
  }
}

export function neighborSources() {
  const all = db.prepare("SELECT * FROM net_devices WHERE monitor = 'snmp' AND COALESCE(ip, hostname) IS NOT NULL").all();
  const routers = all.filter((d) => /router|firewall|gateway/i.test(d.kind || ''));
  return routers.length ? routers : all;
}

function documented() {
  const macs = new Set();
  const ips = new Map();
  for (const d of db.prepare('SELECT id, hostname, ip, mac, snmp_ports FROM net_devices').all()) {
    const own = normalizeMac(d.mac);
    if (own) macs.add(own);
    if (d.ip) ips.set(d.ip.trim(), { id: d.id, hostname: d.hostname, mac: own });
    try { for (const p of JSON.parse(d.snmp_ports || '{}').ports || []) if (p.mac) macs.add(p.mac); } catch {}
  }
  return { macs, ips };
}

export function listNeighbors() {
  const { macs, ips } = documented();
  return db.prepare('SELECT * FROM net_neighbors ORDER BY first_seen DESC').all()
    .filter((n) => !macs.has(n.mac) && !(ips.has(n.ip) && !ips.get(n.ip).mac))
    .map((n) => ({
      ...n,
      // locally administered: phones make these up and change them
      random: !!(parseInt(n.mac.slice(0, 2), 16) & 2),
      conflict: ips.has(n.ip) ? { id: ips.get(n.ip).id, hostname: ips.get(n.ip).hostname } : null,
    }));
}

let last = { ts: null, error: null, sources: [] };
export const neighborStatus = () => last;

let running = null;
export function scanNeighbors() {
  running ||= run().finally(() => { running = null; });
  return running;
}

async function run() {
  const sources = neighborSources();
  const names = sources.map((d) => d.hostname);
  if (!sources.length) { last = { ts: null, error: null, sources: [] }; return; }
  const found = new Map();
  const errors = [];
  for (const d of sources) {
    try {
      for (const n of await readNeighbors((d.ip || d.hostname).trim(), accessOf(d))) {
        if (isPrivate(n.ip) && isDevice(n.mac) && !found.has(n.mac)) found.set(n.mac, { ...n, source: d.id });
      }
    } catch (e) {
      errors.push(`${d.hostname}: ${e.message}`);
    }
  }
  const now = Date.now();
  last = { ts: now, error: found.size ? null : errors[0] || `${names.join(', ')} liefert keine Nachbarn`, sources: names };
  if (!found.size) return;

  const fill = db.prepare("UPDATE net_devices SET mac = ? WHERE TRIM(ip) = ? AND (mac IS NULL OR mac = '')");
  const known = new Map(db.prepare('SELECT mac, ip FROM net_neighbors').all().map((n) => [n.mac, n.ip]));
  const first = known.size === 0;
  const fresh = [...found.values()].filter((n) => !known.has(n.mac));
  const named = await Promise.all([...found.values()].map(async (n) => ({ ...n, name: known.get(n.mac) === n.ip ? undefined : await reverse(n.ip) })));
  db.transaction(() => {
    for (const n of named) {
      fill.run(n.mac, n.ip);
      db.prepare(`INSERT INTO net_neighbors (mac, ip, name, source, first_seen, last_seen) VALUES (@mac, @ip, @name, @source, @now, @now)
        ON CONFLICT(mac) DO UPDATE SET ip = @ip, source = @source, last_seen = @now, name = COALESCE(@name, name)`)
        .run({ mac: n.mac, ip: n.ip, name: n.name ?? null, source: n.source, now });
    }
    db.prepare('DELETE FROM net_neighbors WHERE ignored = 0 AND last_seen < ?').run(now - KEEP);
  })();

  if (first || !fresh.length || !wanted('newDevices')) return;
  const unknown = new Map(listNeighbors().map((n) => [n.mac, n]));
  for (const { mac } of fresh) {
    const n = unknown.get(mac);
    if (n) alert('newDevices', 'warning', `Neues Gerät im Netz: ${n.name ? `${n.name} · ` : ''}${n.ip} (${mac})`);
  }
}

export function ignoreNeighbors(macs, ignored) {
  if (!Array.isArray(macs) || !macs.length) throw new HttpError(400, 'Keine Geräte ausgewählt');
  const set = db.prepare('UPDATE net_neighbors SET ignored = ? WHERE mac = ?');
  db.transaction(() => macs.forEach((m) => set.run(ignored ? 1 : 0, String(m))))();
}

export function startNeighbors() {
  const job = moduleJob('network', () => scanNeighbors().catch((e) => console.error('Nachbarn:', e.message)));
  setTimeout(job, 15000);
  setInterval(job, INTERVAL);
}
