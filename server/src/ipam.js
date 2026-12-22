import { db } from './db.js';
import { hostOf, isIp, pveOverview } from './graph.js';
import { moduleOn } from './modules.js';
import { normalizeMac } from './netneigh.js';
import { HttpError } from './util.js';

// Which addresses of a subnet are taken: documented (network devices, rack, Proxmox, services), only seen in the
// router's neighbour table, reserved for gateway and DNS, inside the DHCP range or free. Nothing is stored.

export function ipToInt(ip) {
  const p = String(ip || '').trim().split('.');
  if (p.length !== 4 || p.some((x) => !/^\d{1,3}$/.test(x) || Number(x) > 255)) return null;
  return ((Number(p[0]) << 24) >>> 0) + (Number(p[1]) << 16) + (Number(p[2]) << 8) + Number(p[3]);
}
export const intToIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export function parseCidr(cidr) {
  const m = /^\s*(\d+\.\d+\.\d+\.\d+)\s*\/\s*(\d{1,2})\s*$/.exec(String(cidr || ''));
  if (!m) return null;
  const base = ipToInt(m[1]);
  const bits = Number(m[2]);
  if (base === null || bits > 32) return null;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  const net = (base & mask) >>> 0;
  const size = 2 ** (32 - bits);
  // /31 and /32 have no network and broadcast address
  const small = bits >= 31;
  return { net, bits, size, first: small ? net : net + 1, last: small ? net + size - 1 : net + size - 2, broadcast: small ? null : net + size - 1 };
}

// "192.168.1.100 – 192.168.1.200", "192.168.1.100-200", "… bis …"
export function parseRange(text, c) {
  const parts = String(text || '').slice(0, 200).split(/–|—|-|\bbis\b|\bto\b/i).map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) return null;
  const from = ipToInt(parts[0]);
  let to = ipToInt(parts[1]);
  if (to === null && /^\d{1,3}$/.test(parts[1]) && from !== null && Number(parts[1]) <= 255) to = ((from >>> 8) << 8 >>> 0) + Number(parts[1]);
  if (from === null || to === null || to < from) return null;
  if (c && (to < c.net || from >= c.net + c.size)) return null;
  return { from, to };
}

const listIps = (text) => String(text || '').split(/[\s,;]+/).map(ipToInt).filter((n) => n !== null);

// everything the portal knows by address: Map int → [{ type, id, label, href, mac }]
async function documented() {
  const out = new Map();
  const add = (ip, item) => {
    const n = ipToInt(ip);
    if (n === null) return;
    if (!out.has(n)) out.set(n, []);
    out.get(n).push(item);
  };
  for (const d of db.prepare('SELECT id, hostname, ip, mac, kind FROM net_devices WHERE ip IS NOT NULL').all()) {
    add(d.ip, { type: 'device', id: d.id, label: d.hostname, kind: d.kind, mac: normalizeMac(d.mac), href: `/network/${d.id}` });
  }
  for (const r of db.prepare('SELECT id, name, ip FROM rack_devices WHERE ip IS NOT NULL').all()) {
    add(r.ip, { type: 'rack', id: r.id, label: r.name, href: `/rack?device=${r.id}` });
  }
  const pve = moduleOn('proxmox') ? await pveOverview() : null;
  if (pve) {
    for (const n of pve.nodes) if (n.ip) add(n.ip, { type: 'node', id: n.node, label: n.node, href: `/proxmox?node=${encodeURIComponent(n.node)}` });
    for (const g of pve.guests) {
      for (const ip of pve.ips?.[g.vmid] || []) add(ip, { type: 'guest', id: g.vmid, label: g.name, kind: g.type === 'qemu' ? 'VM' : 'LXC', href: `/proxmox/${g.type}/${g.vmid}` });
    }
  }
  if (moduleOn('services')) {
    for (const s of db.prepare('SELECT id, name, url, check_target FROM services').all()) {
      const hosts = new Set([hostOf(s.url), hostOf(s.check_target?.includes('://') ? s.check_target : `http://${s.check_target || ''}`)]);
      for (const h of hosts) if (h && isIp(h)) add(h, { type: 'service', id: s.id, label: s.name, href: `/services/${s.id}` });
    }
  }
  return out;
}

function seenByIp() {
  const out = new Map();
  for (const n of db.prepare('SELECT mac, ip, name, first_seen, last_seen, ignored FROM net_neighbors').all()) {
    const k = ipToInt(n.ip);
    if (k === null) continue;
    const prev = out.get(k);
    if (!prev || n.last_seen > prev.last_seen) out.set(k, n);
  }
  return out;
}

// problems at one address
function conflictOf(items, seen) {
  const devices = items.filter((i) => i.type === 'device');
  if (devices.length > 1) return `Mehrfach vergeben: ${devices.map((d) => d.label).join(', ')}`;
  const macs = [...new Set(devices.map((d) => d.mac).filter(Boolean))];
  if (seen && macs.length && !macs.includes(seen.mac)) return `Im Netz meldet sich unter dieser Adresse ein anderes Gerät (${seen.mac}${seen.name ? `, ${seen.name}` : ''})`;
  return null;
}

const MAX_GRID = 1024;

export async function subnetAddresses(subnet) {
  const c = parseCidr(subnet.cidr);
  if (!c) throw new HttpError(400, 'Das Netz hat kein gültiges Format, z. B. 192.168.1.0/24');
  if (c.size > MAX_GRID) throw new HttpError(400, 'Das Netz ist für die Übersicht zu groß (höchstens /22, 1024 Adressen)');
  const inNet = (n) => n >= c.net && n < c.net + c.size;
  const [docs, seen] = [await documented(), seenByIp()];
  const dhcp = parseRange(subnet.dhcp_range, c);
  const roles = new Map();
  for (const n of listIps(subnet.gateway)) roles.set(n, 'Gateway');
  for (const n of listIps(subnet.dns)) if (!roles.has(n)) roles.set(n, 'DNS-Server');

  const keys = new Set([...docs.keys(), ...seen.keys(), ...roles.keys()].filter(inNet));
  const entries = [...keys].sort((a, b) => a - b).map((n) => {
    const items = docs.get(n) || [];
    const s = seen.get(n) || null;
    const conflict = conflictOf(items, s);
    const state = conflict ? 'conflict' : items.length ? 'used' : roles.has(n) ? 'reserved' : 'seen';
    return {
      ip: intToIp(n), offset: n - c.net, state, conflict, role: roles.get(n) || null, items,
      seen: s ? { mac: s.mac, name: s.name, first: s.first_seen, last: s.last_seen, ignored: !!s.ignored } : null,
      dhcp: !!dhcp && n >= dhcp.from && n <= dhcp.to,
    };
  });
  const taken = new Set(keys);
  const inDhcp = (n) => !!dhcp && n >= dhcp.from && n <= dhcp.to;
  let nextFree = null;
  let free = 0;
  let dhcpFree = 0;
  for (let n = c.first; n <= c.last; n++) {
    if (taken.has(n)) continue;
    if (inDhcp(n)) { dhcpFree += 1; continue; }
    free += 1;
    nextFree ??= intToIp(n);
  }
  const count = (st) => entries.filter((e) => e.state === st).length;
  const dhcpSize = dhcp ? Math.min(dhcp.to, c.last) - Math.max(dhcp.from, c.first) + 1 : 0;
  return {
    id: subnet.id, name: subnet.name, cidr: subnet.cidr, vlan: subnet.vlan,
    network: intToIp(c.net), broadcast: c.broadcast === null ? null : intToIp(c.broadcast), first: intToIp(c.first), last: intToIp(c.last), size: c.size,
    dhcp: dhcp ? { from: intToIp(Math.max(dhcp.from, c.net)), to: intToIp(Math.min(dhcp.to, c.net + c.size - 1)), size: dhcpSize } : null,
    entries,
    counts: { used: count('used'), seen: count('seen'), conflict: count('conflict'), reserved: count('reserved'), free, dhcpFree },
    nextFree,
  };
}

// the first free address outside the DHCP range in every subnet
export async function freeAddresses() {
  const docs = await documented();
  const seen = seenByIp();
  const out = [];
  for (const s of db.prepare('SELECT * FROM subnets ORDER BY vlan, name').all()) {
    const c = parseCidr(s.cidr);
    if (!c) continue;
    const dhcp = parseRange(s.dhcp_range, c);
    const reserved = new Set([...listIps(s.gateway), ...listIps(s.dns)]);
    let ip = null;
    for (let n = c.first; n <= c.last && n < c.first + 65536 && ip === null; n++) {
      if (!docs.has(n) && !seen.has(n) && !reserved.has(n) && !(dhcp && n >= dhcp.from && n <= dhcp.to)) ip = intToIp(n);
    }
    out.push({ id: s.id, name: s.name, cidr: s.cidr, vlan: s.vlan, ip });
  }
  return out;
}

// what speaks against an address for a device (`self` = its id when it exists already)
export async function checkAddress(ip, self = null, mac = null) {
  const n = ipToInt(ip);
  if (n === null) return { valid: false };
  const subnets = db.prepare('SELECT * FROM subnets').all();
  const subnet = subnets.find((s) => { const c = parseCidr(s.cidr); return c && n >= c.net && n < c.net + c.size; }) || null;
  const c = subnet ? parseCidr(subnet.cidr) : null;
  const items = ((await documented()).get(n) || []).filter((i) => !(i.type === 'device' && i.id === self));
  const s = seenByIp().get(n);
  const own = normalizeMac(mac);
  const dhcp = subnet ? parseRange(subnet.dhcp_range, c) : null;
  return {
    valid: true,
    subnet: subnet ? { id: subnet.id, name: subnet.name, cidr: subnet.cidr, vlan: subnet.vlan } : null,
    anySubnet: subnets.length > 0,
    edge: c ? (n === c.net && c.bits < 31 ? 'network' : n === c.broadcast ? 'broadcast' : null) : null,
    taken: items.filter((i) => i.type === 'device').map(({ label, href }) => ({ label, href })),
    known: items.filter((i) => i.type !== 'device').map(({ type, label, href }) => ({ type, label, href })),
    seen: s && (!own || s.mac !== own) ? { mac: s.mac, name: s.name, last: s.last_seen } : null,
    dhcp: !!dhcp && n >= dhcp.from && n <= dhcp.to,
    gateway: listIps(subnet?.gateway).includes(n),
  };
}
