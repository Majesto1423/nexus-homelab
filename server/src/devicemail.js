import { db, runAsSystem } from './db.js';
import { dayTraffic, VIRTUAL_PORT } from './nethistory.js';
import { parseJson } from './netalerts.js';
import { loadPlan } from './netmon.js';
import { mailReady } from './mailer.js';
import { unifiAbout, unifiCounters } from './unifi.js';
import { counted, dataSize } from './util.js';

/**
 * Same result as web/src/components/netTree.js (a test keeps the two alike): the shortest way from the internet, but
 * what UniFi names as the uplink wins.
 */
export function treeOf(plan) {
  const nodes = new Map(plan.nodes.map((n) => [n.key, n]));
  const near = new Map();
  const uplink = new Map();
  const join = (a, b, link) => { if (!near.has(a)) near.set(a, []); near.get(a).push({ to: b, link }); };
  for (const l of plan.links) {
    if (!nodes.has(l.a) || !nodes.has(l.b) || l.kind === 'vpn') continue;
    join(l.a, l.b, l);
    join(l.b, l.a, l);
    if (l.up !== l.a && l.up !== l.b) continue;
    const down = l.up === l.a ? l.b : l.a;
    if (!uplink.has(down)) uplink.set(down, l.up);
  }
  const from = new Map();
  const spread = (starts, strict) => {
    const queue = [...starts];
    for (let i = 0; i < queue.length; i++) {
      for (const { to, link } of near.get(queue[i]) || []) {
        if (from.has(to) || (strict && uplink.has(to) && uplink.get(to) !== queue[i])) continue;
        from.set(to, { parent: queue[i], link });
        queue.push(to);
      }
    }
  };
  const begin = (start) => {
    from.set(start, { parent: null, link: null });
    spread([start], true);
    spread([...from.keys()], false);
  };
  for (const n of plan.nodes) if (n.type === 'inet' && near.has(n.key) && !from.has(n.key)) begin(n.key);
  const score = (k) => (['Router', 'Firewall'].includes(nodes.get(k)?.kind) ? 2 : 0) + (uplink.has(k) ? 0 : 1);
  for (;;) {
    const left = [...near.keys()].filter((k) => !from.has(k));
    if (!left.length) return from;
    left.sort((a, b) => score(b) - score(a) || near.get(b).length - near.get(a).length || a.localeCompare(b));
    begin(left[0]);
  }
}

const deviceId = (key) => Number(/^dev:(\d+)$/.exec(key || '')?.[1]) || null;
const portAt = (link, key) => (link.a === key ? link.a_port : link.b_port) || null;

function surroundings(plan, tree, children, key) {
  const nodes = new Map(plan.nodes.map((n) => [n.key, n]));
  const entry = (k, on, link) => {
    const n = nodes.get(k);
    return {
      id: deviceId(k), label: n.label, kind: n.kind || null, ip: n.ip || null, on: deviceId(on), port: portAt(link, on), ownPort: portAt(link, k),
      wifi: link.kind === 'wifi' ? n.unifi?.essid || link.label || true : null,
    };
  };
  const up = tree.get(key);
  const below = [];
  const walk = (k, depth) => {
    for (const c of children.get(k) || []) {
      below.push({ depth, ...entry(c, k, tree.get(c).link) });
      walk(c, depth + 1);
    }
  };
  walk(key, 0);
  return { known: tree.has(key), up: up?.parent ? { ...entry(up.parent, key, up.link), type: nodes.get(up.parent).type } : null, below };
}

// When a switch goes down, UniFi soon forgets who was connected to it, so the surroundings are noted while it answers.

const EVERY = 5 * 60000;
const kept = new Map();
let last = 0;

function keep(plan, ids, at) {
  const tree = treeOf(plan);
  const nodes = new Map(plan.nodes.map((n) => [n.key, n]));
  const children = new Map();
  for (const [k, { parent }] of tree) if (parent) children.set(parent, [...(children.get(parent) || []), k]);
  for (const list of children.values()) list.sort((a, b) => !!children.get(b) - !!children.get(a) || nodes.get(a).label.localeCompare(nodes.get(b).label, 'de', { numeric: true }));
  for (const id of ids) kept.set(id, { at, ...surroundings(plan, tree, children, plan.alias?.[`dev:${id}`] || `dev:${id}`) });
}

export async function rememberSurroundings(missed) {
  const now = Date.now();
  if (now - last < EVERY || !mailReady()) return;
  last = now;
  const { plan, complete } = await loadPlan();
  if (!complete) return;
  const rows = db.prepare('SELECT id, status FROM net_devices').all();
  const there = new Set(rows.map((d) => d.id));
  for (const id of kept.keys()) if (!there.has(id)) kept.delete(id);
  keep(plan, rows.filter((d) => d.status !== 'down' && !missed(d.id)).map((d) => d.id), now);
}

async function surroundingsOf(id) {
  if (!kept.has(id)) {
    const { plan } = await loadPlan();
    if (!kept.has(id)) keep(plan, [id], Date.now());
  }
  return kept.get(id);
}

const PASSES_ON = new Set(['Router', 'Switch', 'Firewall', 'Access Point']);

function trafficReader() {
  const cache = new Map();
  return (d) => {
    if (cache.has(d.id)) return cache.get(d.id);
    const snmp = d.monitor === 'snmp';
    const named = new Map((snmp ? parseJson(d.snmp_ports, {}).ports || [] : (unifiCounters(d.mac)?.ports || []).map((p) => ({ index: p.port, name: p.name })))
      .map((p) => [p.index, p]));
    // access points list ports for a while that only mirror others
    let list = [...dayTraffic(d.id)].filter(([index]) => !snmp || named.has(index))
      .map(([index, v]) => ({ ...v, index, name: named.get(index)?.name || (index ? `Port ${index}` : null), alias: named.get(index)?.alias || null }));
    if (list.some((p) => !VIRTUAL_PORT.test(p.name))) list = list.filter((p) => !VIRTUAL_PORT.test(p.name));
    const result = { hours: Math.max(0, ...list.map((p) => p.hours)), ports: list.sort((a, b) => b.in + b.out - a.in - a.out) };
    cache.set(d.id, result);
    return result;
  };
}
const atPort = (t, label) => (label ? t.ports.find((p) => [p.name, p.alias].some((x) => x?.toLowerCase() === label.toLowerCase())) : null);

const measured = (hours) => (hours >= 23 ? '' : ` (gemessen über ${hours < 1 ? 'weniger als eine Stunde' : counted(Math.round(hours), 'Stunde', 'Stunden')})`);

function trafficLines(d, around, read) {
  const own = read(d);
  const used = own.ports.filter((p) => p.in + p.out > 0);
  if (own.ports.length) {
    const sum = (k) => own.ports.reduce((n, p) => n + p[k], 0);
    const both = `${dataSize(sum('in'))} empfangen, ${dataSize(sum('out'))} gesendet`;
    // broadcasts leave on many ports, and what is for the device itself on none: the smaller sum is what went through
    const lines = [PASSES_ON.has(d.kind) && used.length > 1
      ? `${dataSize(Math.min(sum('in'), sum('out')))} durchgeleitet${measured(own.hours)}`
      : `${dataSize(sum('in') + sum('out'))} insgesamt: ${both}${measured(own.hours)}`];
    if (used.length > 1) {
      for (const p of used.slice(0, 8)) lines.push(`- ${p.name}${p.alias && p.alias !== p.name ? ` (${p.alias})` : ''}: ${dataSize(p.in)} empfangen, ${dataSize(p.out)} gesendet`);
      if (used.length > 8) lines.push(`- und ${counted(used.length - 8, 'weiterer Port', 'weitere Ports')}`);
    }
    return lines;
  }
  const { up } = around || {};
  const front = up?.id ? db.prepare('SELECT * FROM net_devices WHERE id = ?').get(up.id) : null;
  const p = front ? atPort(read(front), up.ownPort) : null;
  if (p) return [`${dataSize(p.in + p.out)} insgesamt: ${dataSize(p.out)} empfangen, ${dataSize(p.in)} gesendet${measured(read(front).hours)}, gemessen an ${up.label}, ${p.name}`];
  const silent = d.monitor === 'snmp' ? 'das Gerät' : unifiAbout(d.mac) ? 'UniFi' : null;
  return [silent ? `Nicht bekannt, ${silent} hat dazu keine Werte geliefert.`
    : 'Nicht bekannt. Nexus misst den Datenverkehr nur bei Geräten, die es per SNMP überwacht oder die an UniFi hängen.'];
}

const MAX_LINES = 40;

function belowLines(around, read) {
  const { below } = around;
  const one = db.prepare('SELECT * FROM net_devices WHERE id = ?');
  const volume = (x) => {
    const on = x.on ? one.get(x.on) : null;
    const p = on ? atPort(read(on), x.port) : null;
    if (p) return p.in + p.out;
    const own = x.id && one.get(x.id);
    const ports = own && !PASSES_ON.has(own.kind) ? read(own).ports : [];
    return ports.length ? ports.reduce((n, y) => n + y.in + y.out, 0) : null;
  };
  const lines = below.slice(0, MAX_LINES).map((x) => {
    const v = volume(x);
    const about = [x.kind !== x.label && x.kind, x.ip !== x.label && x.ip].filter(Boolean).join(', ');
    const where = x.wifi ? (x.wifi === true ? 'WLAN' : `WLAN „${x.wifi}“`) : x.port;
    return `${'    '.repeat(x.depth)}- ${x.label}${about ? ` (${about})` : ''}${where ? `, ${where}` : ''}${v === null ? '' : `: ${dataSize(v)} in 24 Stunden`}`;
  });
  if (below.length > MAX_LINES) lines.push(`und ${below.length - MAX_LINES} weitere`);
  return lines;
}

function modelOf(d) {
  const inventory = d.inventory_id ? db.prepare('SELECT manufacturer, model FROM inventory WHERE id = ?').get(d.inventory_id) : null;
  const own = [inventory?.manufacturer, inventory?.model].filter(Boolean).join(' ');
  return own || unifiAbout(d.mac)?.model || null;
}

export async function describeDevice(id) {
  const d = db.prepare('SELECT * FROM net_devices WHERE id = ?').get(id);
  if (!d) return null;
  let timer;
  const around = await Promise.race([
    runAsSystem(() => surroundingsOf(id)),
    new Promise((resolve) => { timer = setTimeout(resolve, 15000, null); }),
  ]).catch((e) => { console.error('Netzplan für die E-Mail:', e.message); return null; }).finally(() => clearTimeout(timer));
  const read = trafficReader();
  const info = parseJson(d.snmp_info, {});
  const { known, up, below = [] } = around || {};
  const time = around && new Date(around.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const facts = [
    ['Typ', d.kind], ['Modell', modelOf(d)], ['System', info.descr?.replace(/\s+/g, ' ').slice(0, 160)],
    ['IP-Adresse', d.ip], ['MAC-Adresse', d.mac], ['VLAN', d.vlan], ['Standort', d.location],
    ['Hängt an', up && [up.label, up.wifi ? 'WLAN' : up.ownPort].filter(Boolean).join(', ')],
  ].filter(([, v]) => v !== null && v !== undefined && v !== '');
  const behind = !around ? ['Nicht bekannt, der Netzplan ließ sich gerade nicht laden.']
    : below.length ? belowLines(around, read)
      : [known ? 'Nichts, soweit Nexus es aus dem Netzplan kennt.' : 'Nicht bekannt, das Gerät hat im Netzplan keine Verbindung.'];
  const traffic = trafficLines(d, around, read);
  return (groups) => [
    `Gerät: ${d.hostname}`,
    ...(groups.length ? [`${groups.length > 1 ? 'Gruppen' : 'Gruppe'}: ${groups.join(', ')}`] : []),
    ...facts.map(([k, v]) => `${k}: ${v}`),
    '',
    `Dahinter angeschlossen${below.length ? `: ${counted(below.length, 'Gerät', 'Geräte')} (Stand ${time} Uhr)` : ''}`,
    ...behind,
    '',
    'Datenverkehr in den letzten 24 Stunden',
    ...traffic,
  ].join('\n');
}
