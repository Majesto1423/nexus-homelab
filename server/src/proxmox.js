import { Agent, request } from 'undici';
import { getSetting } from './db.js';
import { HttpError, trimSlashes } from './util.js';
import { nodeMaintenance, rememberHosts } from './pvemaint.js';

const agents = {
  strict: new Agent({ connect: { rejectUnauthorized: true } }),
  insecure: new Agent({ connect: { rejectUnauthorized: false } }),
};

function config() {
  return getSetting('proxmox', { url: '', tokenId: '', secret: '', node: '', verifyTls: false });
}

export function isConfigured() {
  const c = config();
  return Boolean(c.url && c.tokenId && c.secret);
}

export async function pve(method, path, params, override) {
  const c = override || config();
  if (!c.url || !c.tokenId || !c.secret) {
    const err = new HttpError(400, 'Proxmox ist noch nicht eingerichtet. Bitte unter Einstellungen eintragen.');
    err.code = 'not_configured';
    throw err;
  }
  const base = trimSlashes(c.url.trim()).replace(/\/api2\/json$/, '');
  let url = `${base}/api2/json${path}`;
  const opts = {
    method,
    headers: { Authorization: `PVEAPIToken=${c.tokenId.trim()}=${c.secret.trim()}` },
    dispatcher: c.verifyTls ? agents.strict : agents.insecure,
    headersTimeout: 10000,
    bodyTimeout: 20000,
  };
  if (params && method === 'GET') {
    url += `?${new URLSearchParams(params)}`;
  } else if (params) {
    opts.headers['content-type'] = 'application/x-www-form-urlencoded';
    opts.body = new URLSearchParams(params).toString();
  }
  let res;
  try {
    res = await request(url, opts);
  } catch (e) {
    throw new HttpError(502, `Proxmox nicht erreichbar: ${e.code || e.message}`);
  }
  const text = await res.body.text();
  if (res.statusCode === 401) throw new HttpError(502, 'Proxmox lehnt den API-Token ab (401). Token-ID und Secret prüfen.');
  if (res.statusCode === 403) throw new HttpError(502, 'Dem API-Token fehlen Rechte (403). Rolle und "Privilege Separation" prüfen.');
  if (res.statusCode >= 400) throw new HttpError(502, `Proxmox-Fehler ${res.statusCode}: ${text.slice(0, 200)}`);
  return JSON.parse(text).data;
}

const byName = (a, b) => a.localeCompare(b, 'en', { numeric: true });

// In a cluster one host answers for every node; `node` in the settings only picks the default.
export async function nodeName(override) {
  const c = override || config();
  if (c.node) return c.node;
  const nodes = await pve('GET', '/nodes', null, override);
  if (!nodes?.length) throw new HttpError(502, 'Kein Proxmox-Node gefunden');
  return nodes.map((n) => n.node).sort(byName)[0];
}

export async function resolveNode(node) {
  if (!node) return nodeName();
  const nodes = await pve('GET', '/nodes');
  if (!nodes.some((n) => n.node === node)) throw new HttpError(404, `Node ${node} gibt es nicht`);
  return node;
}

export async function guestNode(type, vmid) {
  checkGuest(type, vmid);
  const list = await pve('GET', '/cluster/resources', { type: 'vm' });
  const g = list.find((r) => r.type === type && r.vmid === Number(vmid));
  if (!g) throw new HttpError(404, `Gast ${vmid} nicht gefunden`);
  return g.node;
}

export async function clusterNodes() {
  const [nodes, status] = await Promise.all([pve('GET', '/nodes'), pve('GET', '/cluster/status').catch(() => [])]);
  const info = new Map(status.filter((s) => s.type === 'node').map((s) => [s.name, s]));
  return {
    cluster: status.find((s) => s.type === 'cluster')?.name || null,
    nodes: nodes.map((n) => ({ node: n.node, online: n.status === 'online', ip: info.get(n.node)?.ip || null, local: !!info.get(n.node)?.local }))
      .sort((a, b) => byName(a.node, b.node)),
  };
}

export async function testConnection(override) {
  const version = await pve('GET', '/version', null, override);
  const node = await nodeName(override);
  return { version: version.version, node };
}

const nodeStatus = (s) => (s ? {
  cpu: s.cpu, cpuinfo: s.cpuinfo, memory: s.memory, swap: s.swap, rootfs: s.rootfs,
  uptime: s.uptime, loadavg: s.loadavg, pveversion: s.pveversion, kversion: s.kversion,
} : null);

export async function overview() {
  const c = config();
  const [{ cluster, nodes }, resources] = await Promise.all([clusterNodes(), pve('GET', '/cluster/resources')]);
  if (!nodes.length) throw new HttpError(502, 'Kein Proxmox-Node gefunden');
  const statuses = await Promise.all(nodes.map((n) => (n.online ? pve('GET', `/nodes/${n.node}/status`).catch(() => null) : null)));
  const guests = resources
    .filter((r) => r.type === 'qemu' || r.type === 'lxc')
    .map((r) => ({
      vmid: r.vmid, name: r.name, type: r.type, node: r.node, status: r.status, template: !!r.template, tags: r.tags || '',
      cpu: r.cpu || 0, maxcpu: r.maxcpu || 0, mem: r.mem || 0, maxmem: r.maxmem || 0,
      disk: r.disk || 0, maxdisk: r.maxdisk || 0, netin: r.netin || 0, netout: r.netout || 0, uptime: r.uptime || 0,
    }))
    .sort((a, b) => a.vmid - b.vmid);
  // shared storage (NFS, Ceph …) is listed once per node but is the same space
  const seenShared = new Set();
  const storage = resources
    .filter((r) => r.type === 'storage')
    .filter((r) => !r.shared || (!seenShared.has(r.storage) && seenShared.add(r.storage)))
    .map((r) => ({ storage: r.storage, node: r.node, shared: !!r.shared, status: r.status, plugintype: r.plugintype, content: r.content, disk: r.disk || 0, maxdisk: r.maxdisk || 0 }))
    .sort((a, b) => byName(a.node, b.node) || a.storage.localeCompare(b.storage));
  const now = Date.now();
  const list = nodes.map((n, i) => {
    const own = guests.filter((g) => g.node === n.node && !g.template);
    return {
      ...n, status: nodeStatus(statuses[i]), guests: own.length, running: own.filter((g) => g.status === 'running').length,
      ...nodeMaintenance(n.node, now),
    };
  });
  const primary = list.find((n) => n.node === c.node) || list[0];
  const ips = guestIps(guests);
  rememberHosts(list, guests, ips, c.url);
  return {
    cluster,
    node: primary.node,
    status: primary.status,
    nodes: list,
    guests,
    storage,
    ips,
  };
}

const TIMEFRAMES = ['hour', 'day', 'week', 'month', 'year'];

function checkGuest(type, vmid) {
  if (type !== 'qemu' && type !== 'lxc') throw new HttpError(400, 'Ungültiger Typ');
  if (!/^\d+$/.test(String(vmid))) throw new HttpError(400, 'Ungültige VMID');
}

export async function rrd(type, vmid, timeframe, nodeParam) {
  if (!TIMEFRAMES.includes(timeframe)) throw new HttpError(400, 'Ungültiger Zeitraum');
  let path;
  if (type === 'node') {
    path = `/nodes/${await resolveNode(nodeParam)}/rrddata`;
  } else {
    path = `/nodes/${await guestNode(type, vmid)}/${type}/${vmid}/rrddata`;
  }
  const data = await pve('GET', path, { timeframe, cf: 'AVERAGE' });
  return data.filter((p) => p.time && Object.keys(p).length > 1);
}

export async function guestConfig(type, vmid) {
  const node = await guestNode(type, vmid);
  return pve('GET', `/nodes/${node}/${type}/${vmid}/config`);
}

const ACTIONS = ['start', 'shutdown', 'reboot', 'stop'];

export async function guestAction(type, vmid, action) {
  checkGuest(type, vmid);
  if (!ACTIONS.includes(action)) throw new HttpError(400, 'Ungültige Aktion');
  const node = await guestNode(type, vmid);
  return pve('POST', `/nodes/${node}/${type}/${vmid}/status/${action}`, {});
}

function parseInterfaces(list) {
  return (list || [])
    .filter((i) => i.name !== 'lo' && !/^(lo|Loopback)/i.test(i.name))
    .map((i) => ({
      name: i.name,
      mac: (i['hardware-address'] || i.hwaddr || '').toLowerCase() || null,
      ips: (i['ip-addresses'] || [])
        .filter((a) => !/^(127\.|::1$|fe80:)/i.test(a['ip-address']))
        .map((a) => ({ ip: a['ip-address'], prefix: Number(a.prefix), v6: a['ip-address-type'] === 'ipv6' || a['ip-address-type'] === 'inet6' })),
    }))
    .filter((i) => i.ips.length);
}

const AGENT_HINT = 'Für die IP-Adressen von VMs braucht der Token das Recht VM.GuestAgent.Audit und in der VM muss der qemu-guest-agent laufen.';

export async function guestInterfaces(type, vmid, knownNode) {
  checkGuest(type, vmid);
  const node = knownNode || await guestNode(type, vmid);
  try {
    if (type === 'lxc') return { interfaces: parseInterfaces(await pve('GET', `/nodes/${node}/lxc/${vmid}/interfaces`)) };
    const r = await pve('GET', `/nodes/${node}/qemu/${vmid}/agent/network-get-interfaces`);
    return { interfaces: parseInterfaces(r?.result) };
  } catch (e) {
    if (/\(403\)/.test(e.message)) return { interfaces: [], error: AGENT_HINT };
    if (/agent/i.test(e.message) || /500/.test(e.message)) return { interfaces: [], error: 'Der qemu-guest-agent antwortet nicht. Ist er in der VM installiert und in den VM-Optionen aktiviert?' };
    return { interfaces: [], error: e.message };
  }
}

// refreshed in the background: a slow guest agent must not hold up the page
let ipCache = { ts: 0, value: {}, running: false };
export function guestIps(guests) {
  if (Date.now() - ipCache.ts > 60000 && !ipCache.running) {
    ipCache.running = true;
    (async () => {
      const out = {};
      await Promise.all(guests.filter((g) => g.status === 'running' && !g.template).map(async (g) => {
        const r = await guestInterfaces(g.type, g.vmid, g.node).catch(() => null);
        const ips = (r?.interfaces || []).flatMap((i) => i.ips.filter((a) => !a.v6).map((a) => a.ip));
        if (ips.length) out[g.vmid] = ips;
      }));
      ipCache = { ts: Date.now(), value: out, running: false };
    })().catch(() => { ipCache.running = false; });
  }
  return ipCache.value;
}

const PCI_CLASSES = { '01': 'Speicher-Controller', '02': 'Netzwerk', '03': 'Grafik', '0c': 'USB / Bus' };

export async function nodeHardware(nodeParam) {
  const node = await resolveNode(nodeParam);
  const [status, disks, zfs, pci] = await Promise.all([
    pve('GET', `/nodes/${node}/status`),
    pve('GET', `/nodes/${node}/disks/list`).catch(() => []),
    pve('GET', `/nodes/${node}/disks/zfs`).catch(() => []),
    pve('GET', `/nodes/${node}/hardware/pci`).catch(() => []),
  ]);
  return {
    node,
    cpu: status.cpuinfo,
    memory: status.memory?.total,
    boot: status['boot-info'] || null,
    kernel: status.kversion,
    disks: disks.map((d) => ({
      devpath: d.devpath, by_id_link: d.by_id_link || null, model: d.model, serial: d.serial, size: d.size, type: d.type, health: d.health,
      wearout: Number.isFinite(Number(d.wearout)) ? Number(d.wearout) : null, used: d.used || null, rpm: d.rpm,
    })),
    zfs: zfs.map((z) => ({ name: z.name, size: z.size, alloc: z.alloc, free: z.free, frag: z.frag, health: z.health, dedup: z.dedup })),
    pci: pci
      .filter((p) => PCI_CLASSES[p.class?.slice(2, 4)])
      .map((p) => ({ id: p.id, kind: PCI_CLASSES[p.class.slice(2, 4)], vendor: p.vendor_name, name: p.device_name })),
  };
}

export async function diskSmart(devpath, nodeParam) {
  if (!/^\/dev\/[\w-]+$/.test(String(devpath))) throw new HttpError(400, 'Ungültige Disk');
  const node = await resolveNode(nodeParam);
  return pve('GET', `/nodes/${node}/disks/smart`, { disk: devpath });
}

export async function nodeNetwork(nodeParam) {
  const node = await resolveNode(nodeParam);
  const [ifaces, resources] = await Promise.all([pve('GET', `/nodes/${node}/network`), pve('GET', '/cluster/resources')]);
  const guests = resources.filter((r) => (r.type === 'qemu' || r.type === 'lxc') && r.node === node);
  const configs = await Promise.all(guests.map((g) => pve('GET', `/nodes/${node}/${g.type}/${g.vmid}/config`).then((c) => [g, c]).catch(() => [g, {}])));
  const attached = {};
  for (const [g, c] of configs) {
    for (const [k, v] of Object.entries(c)) {
      if (!/^net\d+$/.test(k)) continue;
      const opts = Object.fromEntries(String(v).split(',').map((p) => p.split('=')));
      if (!opts.bridge) continue;
      (attached[opts.bridge] ||= []).push({ vmid: g.vmid, name: g.name, type: g.type, status: g.status, nic: k, vlan: opts.tag ? Number(opts.tag) : null });
    }
  }
  // since PVE 8 bridges are only listed with SDN.Audit; still show the ones guests use
  const known = new Set(ifaces.map((i) => i.iface));
  const hidden = Object.keys(attached).filter((b) => !known.has(b));
  for (const b of hidden) ifaces.push({ iface: b, type: 'bridge', active: 1, hidden: true });
  return {
    node,
    hint: hidden.length ? `Details zu ${hidden.join(', ')} zeigt Proxmox nur mit dem Recht SDN.Audit (Pfad /sdn/zones/localnetwork).` : null,
    interfaces: ifaces.map((i) => ({
      hidden: !!i.hidden,
      iface: i.iface, type: i.type, active: !!i.active, autostart: !!i.autostart, method: i.method,
      cidr: i.cidr || null, gateway: i.gateway || null, cidr6: i.cidr6 || null,
      ports: i.bridge_ports ? i.bridge_ports.split(/\s+/).filter(Boolean) : [],
      slaves: i.slaves ? i.slaves.split(/\s+/).filter(Boolean) : [],
      bondMode: i.bond_mode || null, vlanAware: !!i.bridge_vlan_aware, vlanId: i['vlan-id'] ? Number(i['vlan-id']) : null,
      vlanDev: i['vlan-raw-device'] || null, comment: i.comments?.trim() || null, altnames: i.altnames || [],
      guests: attached[i.iface] || [],
    })).sort((a, b) => a.iface.localeCompare(b.iface, 'en', { numeric: true })),
  };
}

export async function consoleTicket(type, vmid) {
  const node = await guestNode(type, vmid);
  try {
    const r = await pve('POST', `/nodes/${node}/${type}/${vmid}/vncproxy`, { websocket: 1 });
    return { node, port: r.port, ticket: r.ticket };
  } catch (e) {
    if (/\(403\)/.test(e.message)) throw new HttpError(403, 'Für die Konsole braucht der Proxmox-Token das Recht VM.Console.');
    throw e;
  }
}

export function consoleUpstream({ node, port, ticket }, type, vmid) {
  const c = config();
  const base = trimSlashes(c.url.trim()).replace(/\/api2\/json$/, '').replace(/^http/i, 'ws');
  return {
    url: `${base}/api2/json/nodes/${node}/${type}/${vmid}/vncwebsocket?port=${port}&vncticket=${encodeURIComponent(ticket)}`,
    headers: { Authorization: `PVEAPIToken=${c.tokenId.trim()}=${c.secret.trim()}` },
    verifyTls: !!c.verifyTls,
  };
}
