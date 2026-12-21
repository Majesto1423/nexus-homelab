import { db, getSetting, setSetting } from './db.js';
import { hostOf, isIp, pveOverview, shortName } from './graph.js';
import { moduleOn } from './modules.js';
import { parseJson } from './netalerts.js';
import { normalizeMac } from './netneigh.js';
import { HttpError, text } from './util.js';

// The network plan: everything the portal knows about how things are connected, as nodes and links.
// Nothing of it is stored except the connections people draw themselves (net_links) and where they moved the
// boxes (setting net_plan). The rest is found anew on every request:
// - a network device plugged into a port of a rack device, and the rack's cables
// - VMs and containers on their Proxmox node
// - the internet in front of the router
// One thing that appears in several places (the switch in the rack and the same switch under Netzwerk, a VM and
// the network device with its address) becomes one node; the others point to it (alias).

export const LINK_KINDS = ['cable', 'fiber', 'wifi', 'virtual', 'wan'];
const KEY_RE = /^(inet|dev:\d+|rack:\d+|vm:\d+|pve:[\w.-]{1,64}|uni:[0-9a-f]{2}(?::[0-9a-f]{2}){5})$/;
export const validKey = (k) => typeof k === 'string' && KEY_RE.test(k);

// same thing, other spelling: "Dream Machine Pro" and "Dream-Machine-Pro"
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const pairOf = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// how the rack and the network page name the type of a device
const RACK_KIND = { switch: 'Switch', router: 'Router', firewall: 'Firewall', server: 'Server', nas: 'NAS', ups: 'USV', minipc: 'Server', modem: 'Router', patchpanel: 'Patchfeld' };
const UPLINKS = new Set(['Router', 'Firewall']);
// ethernetCsmacd, fastEther, gigabitEthernet, ieee80211 – ports something can be plugged into
const PHYSICAL = new Set([6, 62, 117, 71]);

export function stateOf(d) {
  if (d.monitor !== 'ping' && d.monitor !== 'snmp') return 'none';
  if (d.status === 'up') return 'up';
  if (d.status === 'warn') return 'warn';
  if (d.status === 'down') return d.may_be_off ? 'off' : 'down';
  return 'unknown';
}

// live values of a port, found by its name, its description or its number
function portOf(device, label) {
  if (!device || !label) return null;
  const ports = parseJson(device.snmp_ports, {}).ports || [];
  const l = String(label).trim().toLowerCase();
  const p = ports.find((x) => x.name?.toLowerCase() === l) || ports.find((x) => x.alias?.toLowerCase() === l)
    || ports.find((x) => x.descr?.toLowerCase() === l);
  if (!p) return null;
  const fresh = device.status === 'up' && device.monitor === 'snmp';
  return { name: p.name, up: p.oper === 'up', speed: p.oper === 'up' ? p.speed : null, in: fresh ? p.inRate : null, out: fresh ? p.outRate : null };
}

export async function buildPlan(extra = {}) {
  const nodes = new Map();
  const alias = new Map();
  const canon = (k) => {
    for (let i = 0; i < 6 && alias.has(k); i++) k = alias.get(k);
    return k;
  };
  const add = (n) => { nodes.set(n.key, { services: [], ...n }); return nodes.get(n.key); };

  const publicIp = getSetting('public_ip', {}).ip || null;
  add({ key: 'inet', type: 'inet', label: 'Internet', kind: 'Internet', ip: publicIp, status: extra.wan?.status || 'none', wan: extra.wan || null, href: '/network?tab=internet' });

  // ---- documented network devices
  const rows = db.prepare('SELECT * FROM net_devices').all();
  const byIp = new Map();
  const byName = new Map();
  const byInv = new Map();
  const byMac = new Map();
  for (const d of rows) {
    const key = `dev:${d.id}`;
    const ip = d.ip?.trim() || null;
    add({
      key, type: 'device', id: d.id, label: d.hostname, kind: d.kind || null, ip, mac: d.mac || null, vlan: d.vlan ?? null,
      location: d.location || null, status: stateOf(d), latency: d.status === 'up' ? d.latency : null, href: `/network/${d.id}`,
      ports: d.monitor === 'snmp' ? (parseJson(d.snmp_ports, {}).ports || []).filter((p) => PHYSICAL.has(p.type)).map((p) => p.name).slice(0, 96) : [],
    });
    if (ip && !byIp.has(ip)) byIp.set(ip, key);
    const n = norm(d.hostname);
    if (n) byName.set(n, byName.has(n) ? null : key);
    if (d.inventory_id) byInv.set(d.inventory_id, key);
    if (d.mac) byMac.set(normalizeMac(d.mac) || d.mac.toLowerCase(), key);
  }
  const devRow = new Map(rows.map((d) => [`dev:${d.id}`, d]));
  const named = (name) => byName.get(norm(name)) || null;

  // ---- rack: devices, their cables and what is plugged into their ports
  const rackDevices = new Map(db.prepare('SELECT id, rack_id, name, kind, model, port_count, ip, inventory_id FROM rack_devices').all().map((r) => [r.id, r]));
  const rackKey = (id) => {
    const r = rackDevices.get(id);
    if (!r) return null;
    const twin = (r.inventory_id && byInv.get(r.inventory_id)) || (r.ip && byIp.get(r.ip.trim())) || named(r.name);
    if (twin) {
      alias.set(`rack:${id}`, twin);
      const n = nodes.get(twin);
      n.rack ||= { id, rack: r.rack_id, model: r.model };
      return twin;
    }
    if (!nodes.has(`rack:${id}`)) {
      add({ key: `rack:${id}`, type: 'rack', id, label: r.name, kind: RACK_KIND[r.kind] || 'Sonstiges', ip: r.ip?.trim() || null, status: 'none', href: `/rack?device=${id}`, rack: { id, rack: r.rack_id, model: r.model } });
    }
    return `rack:${id}`;
  };
  // every rack device that sits in a device list gets its twin now, so links drawn to it find the same node
  for (const id of rackDevices.keys()) {
    const r = rackDevices.get(id);
    if ((r.inventory_id && byInv.get(r.inventory_id)) || (r.ip && byIp.get(r.ip.trim())) || named(r.name)) rackKey(id);
  }

  const links = new Map();
  const FILL = ['a_port', 'b_port', 'a_rack', 'b_rack', 'label', 'speed', 'a_rate', 'b_rate', 'detail'];
  const put = (l) => {
    const a = canon(l.a);
    const b = canon(l.b);
    if (!a || !b || a === b || !nodes.has(a) || !nodes.has(b)) return;
    const pair = pairOf(a, b);
    // UniFi knows which end is the uplink; kept as "up", since a and b may be turned below
    let next = l.source === 'unifi' ? { ...l, a, b, up: a } : { ...l, a, b };
    const prev = links.get(pair);
    if (!prev) { links.set(pair, { ...next, id: pair, sources: [l.source] }); return; }
    // the same connection from a second source: turn it like the first one (port fields follow their end)
    if (next.a !== prev.a) {
      next = { ...next, a: prev.a, b: prev.b, a_port: l.b_port, b_port: l.a_port, a_rack: l.b_rack, b_rack: l.a_rack, a_rate: l.b_rate, b_rate: l.a_rate };
    }
    // what was drawn by hand wins; what the automatic sources know fills the gaps
    const [own, other] = next.source === 'manual' ? [next, prev] : [prev, next];
    links.set(pair, {
      ...other, ...own, id: pair, a: prev.a, b: prev.b,
      ...Object.fromEntries(FILL.map((k) => [k, own[k] ?? other[k] ?? null])),
      sources: [...new Set([...prev.sources, next.source])],
    });
  };

  // A patch panel stays in the plan as a box of its own: in the rack a port holds either a cable or a device,
  // so which wall socket leads to which switch port is not known
  for (const d of rows) {
    if (!d.switch_device || !rackDevices.has(d.switch_device)) continue;
    put({ a: rackKey(d.switch_device), b: `dev:${d.id}`, kind: 'cable', source: 'rack', a_rack: { device: d.switch_device, port: d.switch_port } });
  }
  for (const c of db.prepare('SELECT * FROM rack_cables ORDER BY id').all()) {
    put({
      a: rackKey(c.a_device), b: rackKey(c.b_device), kind: 'cable', source: 'rack', label: c.label || null,
      a_rack: { device: c.a_device, port: c.a_port }, b_rack: { device: c.b_device, port: c.b_port },
    });
  }

  // ---- Proxmox: nodes and their guests, for people who may see them
  const pve = moduleOn('proxmox') ? await pveOverview() : null;
  if (pve) {
    // a host that is only in the rack (no address there) is found by its name
    const rackNamed = (name) => [...nodes.values()].filter((x) => x.type === 'rack' && norm(x.label) === norm(name)).map((x) => x.key);
    for (const n of pve.nodes) {
      const inRack = rackNamed(n.node);
      const twin = (n.ip && byIp.get(n.ip)) || named(n.node) || (inRack.length === 1 ? inRack[0] : null);
      const info = { node: n.node, online: !!n.online, cluster: pve.cluster || null };
      if (twin) {
        alias.set(`pve:${n.node}`, twin);
        const t = nodes.get(twin);
        t.pve = info;
        if (t.type === 'rack') Object.assign(t, { ip: t.ip || n.ip || null, status: n.online ? 'up' : 'down' });
      } else {
        add({ key: `pve:${n.node}`, type: 'node', label: n.node, kind: 'Server', ip: n.ip || null, status: n.online ? 'up' : 'down', href: `/proxmox?node=${encodeURIComponent(n.node)}`, pve: info });
      }
    }
    for (const g of pve.guests) {
      if (g.template) continue;
      const ips = pve.ips?.[g.vmid] || [];
      const twin = ips.map((ip) => byIp.get(ip)).find(Boolean)
        || (() => { const k = named(g.name); return k && ['VM', 'LXC', null].includes(nodes.get(k)?.kind ?? null) ? k : null; })();
      const guest = { vmid: g.vmid, type: g.type, status: g.status, node: g.node };
      if (twin) {
        alias.set(`vm:${g.vmid}`, twin);
        nodes.get(twin).guest = guest;
      } else {
        add({
          key: `vm:${g.vmid}`, type: 'guest', label: g.name || `${g.type === 'qemu' ? 'VM' : 'CT'} ${g.vmid}`, kind: g.type === 'qemu' ? 'VM' : 'LXC',
          ip: ips[0] || null, status: g.status === 'running' ? 'up' : 'off', href: `/proxmox/${g.type}/${g.vmid}`, guest, layer: 'vm',
        });
      }
      put({ a: `pve:${g.node}`, b: `vm:${g.vmid}`, kind: 'virtual', source: 'proxmox' });
    }
  }

  // ---- other sources (UniFi), already as nodes and links
  // a UniFi device may also sit in the rack or be a Proxmox node: same address, or a rack device of the same name
  const nodeByIp = new Map();
  const rackByName = new Map();
  for (const x of nodes.values()) {
    if (x.ip && !nodeByIp.has(x.ip)) nodeByIp.set(x.ip, x.key);
    if (x.type === 'rack') rackByName.set(norm(x.label), rackByName.has(norm(x.label)) ? null : x.key);
  }
  for (const n of extra.nodes || []) {
    const twin = (n.mac && byMac.get(n.mac)) || (n.ip && (byIp.get(n.ip) || nodeByIp.get(n.ip)))
      || (n.type === 'unifi' && rackByName.get(norm(n.label))) || null;
    if (twin) {
      alias.set(n.key, twin);
      const t = nodes.get(twin);
      t.unifi = n.unifi || null;
      // what the controller knows fills gaps of the documentation, it does not overwrite it
      t.mac ||= n.mac || null;
      t.ip ||= n.ip || null;
      if (t.status === 'none' && n.status) t.status = n.status;
    } else add(n);
  }
  for (const l of extra.links || []) put(l);

  // ---- drawn by hand, and automatic ones that were switched off
  const hidden = new Set();
  const hiddenList = [];
  for (const l of db.prepare('SELECT * FROM net_links ORDER BY id').all()) {
    if (l.hidden) {
      hidden.add(pairOf(canon(l.a), canon(l.b)));
      hiddenList.push({ id: l.id, a: canon(l.a), b: canon(l.b) });
      continue;
    }
    put({ a: l.a, b: l.b, kind: l.kind, source: 'manual', manual: l.id, a_port: l.a_port, b_port: l.b_port, label: l.label });
  }
  for (const [pair, l] of links) if (hidden.has(pair) && l.source !== 'manual') links.delete(pair);

  // ---- the internet in front of the router, unless somebody drew that line already
  if (![...links.values()].some((l) => l.a === 'inet' || l.b === 'inet')) {
    const gates = [...nodes.values()].filter((n) => UPLINKS.has(n.kind));
    const linked = (n) => [...links.values()].some((l) => (l.a === n.key || l.b === n.key) && gates.some((g) => g !== n && (l.a === g.key || l.b === g.key)));
    for (const g of gates.length > 1 ? gates.filter((x) => !linked(x) || x.kind === 'Firewall') : gates) {
      if (!hidden.has(pairOf('inet', g.key))) put({ a: 'inet', b: g.key, kind: 'wan', source: 'auto' });
    }
  }

  // ---- services, as a list on the machine they run on
  if (moduleOn('services')) {
    const ipIndex = new Map();
    const nameIndex = new Map();
    for (const n of nodes.values()) {
      if (n.ip) ipIndex.set(n.ip, n);
      if (n.label && n.type !== 'inet') nameIndex.set(shortName(n.label), n);
    }
    for (const s of db.prepare('SELECT id, name, url, check_target, status, paused FROM services').all()) {
      const hosts = [hostOf(s.url), hostOf(s.check_target?.includes('://') ? s.check_target : `http://${s.check_target || ''}`)].filter(Boolean);
      const n = hosts.map((h) => (isIp(h) ? ipIndex.get(h) : nameIndex.get(shortName(h)))).find(Boolean);
      if (n) n.services.push({ id: s.id, name: s.name, status: s.paused ? 'paused' : s.status });
    }
  }

  // ---- live port values at both ends
  const out = [...links.values()].map((l) => {
    const end = (key, port) => portOf(devRow.get(key), port);
    return { ...l, a_live: end(l.a, l.a_port) || l.a_live || null, b_live: end(l.b, l.b_port) || l.b_live || null };
  });

  const usedRack = new Set(out.flatMap((l) => [l.a_rack?.device, l.b_rack?.device]).filter(Boolean));
  for (const n of nodes.values()) if (n.rack) usedRack.add(n.rack.id);
  return {
    nodes: [...nodes.values()],
    links: out,
    hidden: hiddenList.filter((h) => nodes.has(h.a) && nodes.has(h.b)),
    racks: [...usedRack].map((id) => rackDevices.get(id)).filter(Boolean).map(({ id, name, kind, model, port_count: portCount }) => ({ id, name, kind, model, port_count: portCount })),
    pos: planPositions(),
    alias: Object.fromEntries([...alias].map(([k]) => [k, canon(k)])),
  };
}

// ---------- Positions ----------

export function planPositions() {
  const pos = getSetting('net_plan', {}).pos;
  return pos && typeof pos === 'object' ? pos : {};
}

const MAX_POS = 3000;
export function savePositions(body) {
  const next = body?.reset ? {} : { ...planPositions() };
  for (const [k, v] of Object.entries(body?.pos || {})) {
    if (!validKey(k) && !/^cl:[0-9a-f:]{17}$/.test(k)) continue;
    if (v === null) { delete next[k]; continue; }
    if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => Number.isFinite(x) && Math.abs(x) < 1e6)) throw new HttpError(400, 'Ungültige Position');
    next[k] = [Math.round(v[0]), Math.round(v[1])];
  }
  if (Object.keys(next).length > MAX_POS) throw new HttpError(400, 'Zu viele Einträge im Netzplan');
  setSetting('net_plan', { pos: next });
  return next;
}

// ---------- Connections drawn by hand ----------

export function linkValues(body, current = null) {
  const v = {
    a: body.a ?? current?.a, b: body.b ?? current?.b,
    kind: body.kind ?? current?.kind ?? 'cable',
    a_port: 'a_port' in body ? text(body.a_port, 40) || null : current?.a_port ?? null,
    b_port: 'b_port' in body ? text(body.b_port, 40) || null : current?.b_port ?? null,
    label: 'label' in body ? text(body.label, 60) || null : current?.label ?? null,
    hidden: 'hidden' in body ? (body.hidden ? 1 : 0) : current?.hidden ?? 0,
  };
  if (!validKey(v.a) || !validKey(v.b)) throw new HttpError(400, 'Unbekanntes Gerät im Netzplan');
  if (v.a === v.b) throw new HttpError(400, 'Ein Gerät kann nicht mit sich selbst verbunden werden');
  if (!LINK_KINDS.includes(v.kind)) throw new HttpError(400, 'Unbekannte Art der Verbindung');
  return v;
}

// links to something that is gone are removed with it
export function dropLinksOf(key) {
  db.prepare('DELETE FROM net_links WHERE a = ? OR b = ?').run(key, key);
}

// ---------- Live ports in the rack ----------

// for every rack device whose twin in the device list is watched by SNMP: its physical ports in the order of their
// interface number, so the rack can light the port LEDs; the rack page matches them by name or by position
export function rackLive() {
  const rows = db.prepare("SELECT id, hostname, ip, inventory_id, status, last_check, snmp_ports FROM net_devices WHERE monitor = 'snmp'").all();
  const byIp = new Map();
  const byName = new Map();
  const byInv = new Map();
  for (const d of rows) {
    if (d.ip?.trim()) byIp.set(d.ip.trim(), d);
    const n = norm(d.hostname);
    if (n) byName.set(n, byName.has(n) ? null : d);
    if (d.inventory_id) byInv.set(d.inventory_id, d);
  }
  const out = {};
  for (const r of db.prepare('SELECT id, name, ip, inventory_id FROM rack_devices').all()) {
    const d = (r.inventory_id && byInv.get(r.inventory_id)) || (r.ip && byIp.get(r.ip.trim())) || byName.get(norm(r.name));
    if (!d) continue;
    const ports = (parseJson(d.snmp_ports, {}).ports || []).filter((p) => PHYSICAL.has(p.type));
    if (!ports.length) continue;
    out[r.id] = {
      // a stopped monitor (module off) leaves the last state behind; that is no live value
      device: d.id, name: d.hostname, fresh: d.status === 'up' && Date.now() - (d.last_check || 0) < 10 * 60000,
      ports: ports.map((p) => ({ name: p.name, alias: p.alias || null, up: p.oper === 'up', speed: p.oper === 'up' ? p.speed : null })),
    };
  }
  return out;
}
