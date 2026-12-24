import { getSetting, setSetting } from './db.js';
import { parseWindows, normalizeWindows, activeWindow, nextWindow } from './maintenance.js';

// Setting proxmox_maintenance = { pve1: [windows], … }, window format as in maintenance.js.

const KEY = 'proxmox_maintenance';

export function nodeWindows(node) {
  return parseWindows(getSetting(KEY, {})[node]);
}

export function setNodeWindows(node, input) {
  const all = { ...getSetting(KEY, {}) };
  const json = normalizeWindows(input);
  if (json) all[node] = JSON.parse(json);
  else delete all[node];
  setSetting(KEY, all);
  return nodeWindows(node);
}

export function nodeInMaintenance(node, now = Date.now()) {
  return activeWindow(nodeWindows(node), now);
}

export function nodeMaintenance(node, now = Date.now()) {
  const windows = nodeWindows(node);
  return { maintenance: windows, in_maintenance: activeWindow(windows, now), next_maintenance: nextWindow(windows, now) };
}

export function allNodeWindows() {
  return Object.entries(getSetting(KEY, {})).map(([node, list]) => ({ node, windows: parseWindows(list) })).filter((n) => n.windows.length);
}

let hosts = new Map();

const shortName = (h) => String(h || '').toLowerCase().replace(/^\[|\]$/g, '').split('.')[0];
const isIp = (h) => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(h);
const key = (h) => (isIp(h) ? h : shortName(h));

function hostOf(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  try {
    return new URL(v.includes('://') ? v : `http://${v}`).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return '';
  }
}

export function rememberHosts(nodes, guests, ips, url) {
  const next = new Map();
  for (const g of guests) {
    if (g.template) continue;
    next.set(key(g.name), g.node);
    for (const ip of ips?.[g.vmid] || []) next.set(ip, g.node);
  }
  for (const n of nodes) {
    next.set(key(n.node), n.node);
    if (n.ip) next.set(n.ip, n.node);
  }
  const api = hostOf(url);
  const local = nodes.find((n) => n.local);
  if (api && local) next.set(key(api), local.node);
  hosts = next;
}

export function serviceNodeWindow(s, now = Date.now()) {
  if (!hosts.size) return null;
  const seen = new Set();
  for (const h of [hostOf(s.url), hostOf(s.check_target)]) {
    if (!h) continue;
    const node = hosts.get(key(h));
    if (!node || seen.has(node)) continue;
    seen.add(node);
    const w = nodeInMaintenance(node, now);
    if (w) return { ...w, node };
  }
  return null;
}
