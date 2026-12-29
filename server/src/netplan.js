import { db, getSetting } from './db.js';
import { hostOf, isIp, pveOverview, shortName } from './graph.js';
import { ipToInt, parseCidr } from './ipam.js';
import { moduleOn } from './modules.js';
import { parseJson } from './netalerts.js';
import { normalizeMac } from './netneigh.js';
import { planList, planPositions, storePositions } from './netplans.js';
import { HttpError, text } from './util.js';

// Nodes and links are derived on every request; only links drawn by hand (net_links) and moved boxes (net_plans.pos)
// are stored. One thing that appears in several places becomes one node, the others point to it (alias). Plan of a
// node: the one set at the device, else that of its UniFi controller, its subnet, the nearest thing it is connected to
// (not over a VPN), else the main plan.

export const LINK_KINDS = ['cable', 'fiber', 'wifi', 'virtual', 'wan', 'vpn'];
const KEY_RE = /^(inet:\d+|dev:\d+|rack:\d+|vm:\d+|pve:[\w.-]{1,64}|uni:[0-9a-f]{2}(?::[0-9a-f]{2}){5})$/;
export const validKey = (k) => typeof k === 'string' && KEY_RE.test(k);

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const pairOf = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

const RACK_KIND = { switch: 'Switch', router: 'Router', firewall: 'Firewall', server: 'Server', nas: 'NAS', ups: 'USV', minipc: 'Server', modem: 'Router', patchpanel: 'Patchfeld' };
const UPLINKS = new Set(['Router', 'Firewall']);
// ethernetCsmacd, fastEther, gigabitEthernet, ieee80211
const PHYSICAL = new Set([6, 62, 117, 71]);

export function stateOf(d) {
  if (d.monitor !== 'ping' && d.monitor !== 'snmp' && d.monitor !== 'unifi') return 'none';
  if (d.status === 'up') return 'up';
  if (d.status === 'warn') return 'warn';
  if (d.status === 'down') return d.may_be_off ? 'off' : 'down';
  return 'unknown';
}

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
  const add = (n) => { nodes.set(n.key, { services: [], plan: null, ...n }); return nodes.get(n.key); };

  const plans = planList();
  const main = plans.find((p) => p.main) || plans[0];
  const planIds = new Set(plans.map((p) => p.id));
  const publicIp = getSetting('public_ip', {}).ip || null;
  for (const p of plans) {
    const own = p.id === main.id;
    add({
      key: `inet:${p.id}`, type: 'inet', label: 'Internet', kind: 'Internet', plan: p.id, planBy: 'fixed',
      ip: own ? publicIp : null, status: own ? extra.wan?.status || 'none' : 'none', wan: own ? extra.wan || null : null, href: own ? '/network?tab=internet' : null,
    });
  }
  const planNets = db.prepare('SELECT cidr, plan_id FROM subnets WHERE plan_id IS NOT NULL').all()
    .map((x) => ({ c: parseCidr(x.cidr), plan: x.plan_id })).filter((x) => x.c && planIds.has(x.plan));
  const subnetPlan = (ip) => {
    const v = planNets.length && ip ? ipToInt(ip) : null;
    if (v === null) return null;
    const hit = new Set(planNets.filter((x) => v >= x.c.net && v < x.c.net + x.c.size).map((x) => x.plan));
    return hit.size === 1 ? [...hit][0] : null;
  };
  const placed = (ip, own = null) => {
    if (own && planIds.has(own)) return { plan: own, planBy: 'fixed' };
    const p = subnetPlan(ip);
    return p ? { plan: p, planBy: 'subnet' } : {};
  };

  const rows = db.prepare('SELECT * FROM net_devices').all();
  const byIp = new Map();
  const byName = new Map();
  const byInv = new Map();
  const byMac = new Map();
  for (const d of rows) {
    const key = `dev:${d.id}`;
    const ip = d.ip?.trim() || null;
    add({
      key, type: 'device', id: d.id, label: d.hostname, kind: d.kind || null, ip, mac: d.mac || null, vlan: d.vlan ?? null, ...placed(ip, d.plan_id),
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
      add({ key: `rack:${id}`, type: 'rack', id, label: r.name, kind: RACK_KIND[r.kind] || 'Sonstiges', ip: r.ip?.trim() || null, status: 'none', href: `/rack?device=${id}`, rack: { id, rack: r.rack_id, model: r.model }, ...placed(r.ip?.trim()) });
    }
    return `rack:${id}`;
  };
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
    let next = l.source === 'unifi' ? { ...l, a, b, up: a } : { ...l, a, b };
    const prev = links.get(pair);
    if (!prev) { links.set(pair, { ...next, id: pair, sources: [l.source] }); return; }
    if (next.a !== prev.a) {
      next = { ...next, a: prev.a, b: prev.b, a_port: l.b_port, b_port: l.a_port, a_rack: l.b_rack, b_rack: l.a_rack, a_rate: l.b_rate, b_rate: l.a_rate };
    }
    const [own, other] = next.source === 'manual' ? [next, prev] : [prev, next];
    links.set(pair, {
      ...other, ...own, id: pair, a: prev.a, b: prev.b,
      ...Object.fromEntries(FILL.map((k) => [k, own[k] ?? other[k] ?? null])),
      sources: [...new Set([...prev.sources, next.source])],
    });
  };

  // A patch panel stays a box of its own: which wall socket leads to which switch port is not known.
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

  const pve = moduleOn('proxmox') ? await pveOverview() : null;
  if (pve) {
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
        add({ key: `pve:${n.node}`, type: 'node', label: n.node, kind: 'Server', ip: n.ip || null, status: n.online ? 'up' : 'down', href: `/proxmox?node=${encodeURIComponent(n.node)}`, pve: info, ...placed(n.ip) });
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
          ip: ips[0] || null, status: g.status === 'running' ? 'up' : 'off', href: `/proxmox/${g.type}/${g.vmid}`, guest, layer: 'vm', ...placed(ips[0]),
        });
      }
      put({ a: `pve:${g.node}`, b: `vm:${g.vmid}`, kind: 'virtual', source: 'proxmox' });
    }
  }

  // Two places may use the same addresses: an address only counts within the same plan.
  const nodeByIp = new Map();
  const rackByName = new Map();
  for (const x of nodes.values()) {
    if (x.ip) nodeByIp.set(x.ip, [...(nodeByIp.get(x.ip) || []), x.key]);
    if (x.type === 'rack') rackByName.set(norm(x.label), rackByName.has(norm(x.label)) ? null : x.key);
  }
  for (const n of extra.nodes || []) {
    const fits = (k) => { const p = k && nodes.get(k)?.plan; return !p || !n.plan || p === n.plan ? k : null; };
    const twin = (n.mac && byMac.get(n.mac)) || (n.ip && (nodeByIp.get(n.ip) || []).find(fits))
      || (n.type === 'unifi' && fits(rackByName.get(norm(n.label)))) || null;
    if (twin) {
      alias.set(n.key, twin);
      const t = nodes.get(twin);
      if (n.plan && t.planBy !== 'fixed' && t.planBy !== 'unifi') Object.assign(t, { plan: n.plan, planBy: 'unifi' });
      t.unifi = n.unifi || null;
      t.mac ||= n.mac || null;
      t.ip ||= n.ip || null;
      if (t.status === 'none' && n.status) t.status = n.status;
    } else add({ ...n, planBy: n.plan ? 'unifi' : null });
  }
  for (const l of extra.links || []) put(l);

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

  const near = new Map();
  for (const l of links.values()) {
    if (l.kind === 'vpn') continue;
    for (const [x, y] of [[l.a, l.b], [l.b, l.a]]) near.set(x, [...(near.get(x) || []), y]);
  }
  const queue = [...nodes.values()].filter((n) => n.plan).map((n) => n.key);
  for (let i = 0; i < queue.length; i++) {
    const from = nodes.get(queue[i]);
    for (const k of near.get(from.key) || []) {
      const n = nodes.get(k);
      if (n.plan) continue;
      Object.assign(n, { plan: from.plan, planBy: 'link' });
      queue.push(k);
    }
  }
  for (const n of nodes.values()) if (!n.plan) Object.assign(n, { plan: main.id, planBy: 'main' });

  for (const p of plans) {
    const inet = `inet:${p.id}`;
    if ([...links.values()].some((l) => l.a === inet || l.b === inet)) continue;
    const gates = [...nodes.values()].filter((n) => n.plan === p.id && UPLINKS.has(n.kind));
    const linked = (n) => [...links.values()].some((l) => (l.a === n.key || l.b === n.key) && gates.some((g) => g !== n && (l.a === g.key || l.b === g.key)));
    for (const g of gates.length > 1 ? gates.filter((x) => !linked(x) || x.kind === 'Firewall') : gates) {
      if (!hidden.has(pairOf(inet, g.key))) put({ a: inet, b: g.key, kind: 'wan', source: 'auto' });
    }
  }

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
    alias: Object.fromEntries([...alias].map(([k]) => [k, canon(k)])),
    plans,
  };
}

export function planOf(value, plans = planList()) {
  if (value === 'all') return 'all';
  return plans.find((p) => String(p.id) === String(value))?.id ?? (plans.find((p) => p.main) || plans[0]).id;
}

/** A line to another plan keeps its far end, marked `foreign`. */
export function planView(full, which) {
  const plan = planOf(which, full.plans);
  const names = new Map(full.plans.map((p) => [p.id, p.name]));
  if (plan === 'all') {
    const several = full.plans.length > 1;
    const linked = new Set(full.links.flatMap((l) => [l.a, l.b]));
    return {
      ...full,
      plan,
      nodes: full.nodes.filter((n) => n.type !== 'inet' || !several || linked.has(n.key)).map((n) => (n.type === 'inet' && several
        ? { ...n, label: `Internet · ${names.get(n.plan)}`, order: full.plans.findIndex((p) => p.id === n.plan) } : n)),
      pos: planPositions('all'),
    };
  }
  const mine = new Set(full.nodes.filter((n) => n.plan === plan).map((n) => n.key));
  const links = full.links.filter((l) => mine.has(l.a) || mine.has(l.b));
  const shown = new Set([...mine, ...links.flatMap((l) => [l.a, l.b])]);
  return {
    ...full,
    plan,
    nodes: full.nodes.filter((n) => shown.has(n.key)).map((n) => (mine.has(n.key) ? n
      : { ...n, foreign: true, label: n.type === 'inet' ? `Internet · ${names.get(n.plan)}` : n.label })),
    links,
    hidden: full.hidden.filter((h) => shown.has(h.a) && shown.has(h.b)),
    pos: planPositions(plan),
  };
}

const MAX_POS = 3000;
export function savePositions(body) {
  const plan = planOf(body?.plan);
  const next = body?.reset ? {} : { ...planPositions(plan) };
  for (const [k, v] of Object.entries(body?.pos || {})) {
    // grid: boxes per column and spread at which the others were moved (NetPlan.jsx)
    if (!validKey(k) && k !== 'grid' && !/^cl:[0-9a-f:]{17}$/.test(k)) continue;
    if (v === null) { delete next[k]; continue; }
    if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => Number.isFinite(x) && Math.abs(x) < 1e6)) throw new HttpError(400, 'Ungültige Position');
    next[k] = [Math.round(v[0]), Math.round(v[1])];
  }
  if (Object.keys(next).length > MAX_POS) throw new HttpError(400, 'Zu viele Einträge im Netzplan');
  storePositions(plan, next);
  return next;
}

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

export function dropLinksOf(key) {
  db.prepare('DELETE FROM net_links WHERE a = ? OR b = ?').run(key, key);
}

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
      // a stopped monitor (module off) leaves its last state behind
      device: d.id, name: d.hostname, fresh: d.status === 'up' && Date.now() - (d.last_check || 0) < 10 * 60000,
      ports: ports.map((p) => ({ name: p.name, alias: p.alias || null, up: p.oper === 'up', speed: p.oper === 'up' ? p.speed : null })),
    };
  }
  return out;
}
