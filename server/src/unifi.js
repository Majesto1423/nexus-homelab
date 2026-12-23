import { Agent, request } from 'undici';
import { db, getSetting, setSetting } from './db.js';
import { alert, alertSettings } from './monitor.js';
import { moduleJob } from './modules.js';
import { normalizeMac } from './netneigh.js';
import { plans } from './netplans.js';
import { HttpError, trimSlashes } from './util.js';

// UniFi Network (UDM, UCG, Cloud Key or a self-hosted controller) with an API key: which device hangs on which
// switch port or access point, for the network plan and "Neu im Netz". The classic controller API knows ports and
// radios; when the key is not accepted there, the official integration API (UniFi Network 9 and newer) still tells
// who is connected to which device, only without the port.
// There can be several controllers (home, the parents' house …); each belongs to a network plan of its own and is
// named like it (netplans.js).

export const UNIFI_DEFAULTS = { url: '', apiKey: '', site: 'default', verifyTls: false, neighbors: true };
const agents = {
  strict: new Agent({ connect: { timeout: 8000 } }),
  insecure: new Agent({ connect: { timeout: 8000, rejectUnauthorized: false } }),
};
const CACHE_MS = 60000;

/** every controller, as { plan, name, url, apiKey, … } */
export const unifiConfigs = () => plans().filter((p) => p.unifi).map((p) => ({ ...UNIFI_DEFAULTS, ...p.unifi, plan: p.id, name: p.name }));
const ready = (c) => Boolean(c?.url && c?.apiKey);
/** is this controller set up; without one: is any */
export const unifiReady = (c) => (c ? ready(c) : unifiConfigs().some(ready));

class NotHere extends Error {}

async function get(c, base, path) {
  let res;
  try {
    res = await request(`${base}${path}`, {
      headers: { 'X-API-KEY': c.apiKey.trim(), accept: 'application/json' },
      dispatcher: c.verifyTls ? agents.strict : agents.insecure,
      headersTimeout: 10000,
      bodyTimeout: 20000,
    });
  } catch (e) {
    const code = e.code || e.cause?.code || e.message;
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code)) throw new HttpError(502, 'Das Zertifikat des Controllers ist selbstsigniert. „TLS-Zertifikat prüfen“ ausschalten.');
    const err = new HttpError(502, `UniFi nicht erreichbar: ${code}`);
    // no answer at all, unlike a refused key: the controller may be down
    err.unreachable = true;
    throw err;
  }
  const text = await res.body.text();
  if (res.statusCode === 404) throw new NotHere(path);
  if (res.statusCode === 401 || res.statusCode === 403) {
    const err = new HttpError(502, `UniFi lehnt den API-Schlüssel ab (${res.statusCode}).`);
    err.denied = true;
    throw err;
  }
  if (res.statusCode >= 400) throw new HttpError(502, `UniFi-Fehler ${res.statusCode}: ${text.slice(0, 160)}`);
  try {
    return JSON.parse(text);
  } catch {
    // a login page instead of JSON: wrong address or an old controller without API keys
    throw new NotHere(path);
  }
}

const n = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const KIND = { usw: 'Switch', uap: 'Access Point', udm: 'Router', ugw: 'Router', uxg: 'Router', ucg: 'Router', udr: 'Router', uck: 'Server' };
// what UniFi shows instead of "Online"
const STATE_CLASSIC = {
  0: 'getrennt', 2: 'wartet auf Übernahme', 4: 'wird aktualisiert', 5: 'wird eingerichtet', 6: 'meldet sich nicht mehr', 7: 'wird übernommen',
  9: 'Übernahme fehlgeschlagen', 10: 'isoliert', 11: 'isoliert',
};
const STATE_V1 = {
  OFFLINE: 'getrennt', PENDING_ADOPTION: 'wartet auf Übernahme', UPDATING: 'wird aktualisiert', GETTING_READY: 'wird eingerichtet', ADOPTING: 'wird übernommen',
  DELETING: 'wird entfernt', CONNECTION_INTERRUPTED: 'Verbindung unterbrochen', ISOLATED: 'isoliert',
};
const kindOfModel = (model, features) => {
  if (/^(UDM|UDR|UXG|UCG|USG|UX)/i.test(model || '')) return 'Router';
  if (!Array.isArray(features)) return 'Netzwerk';
  if (features.includes('accessPoint')) return 'Access Point';
  if (features.includes('switching')) return 'Switch';
  return 'Netzwerk';
};

// ---------- classic API ----------

async function classic(c, base) {
  const site = encodeURIComponent(c.site || 'default');
  const [dev, sta] = await Promise.all([get(c, base, `/api/s/${site}/stat/device`), get(c, base, `/api/s/${site}/stat/sta`)]);
  const devices = (dev.data || []).map((d) => ({
    mac: normalizeMac(d.mac),
    ip: d.ip || null,
    name: d.name || d.model || d.mac,
    model: d.model || null,
    kind: KIND[d.type] || kindOfModel(d.model),
    online: d.state === 1,
    stateText: d.state === 1 ? null : STATE_CLASSIC[d.state] || `Status ${d.state}`,
    clients: n(d.num_sta),
    version: d.version || null,
    uplink: d.uplink?.uplink_mac ? {
      mac: normalizeMac(d.uplink.uplink_mac),
      port: n(d.uplink.uplink_remote_port),
      localPort: n(d.uplink.port_idx),
      wireless: d.uplink.type === 'wireless',
      speed: n(d.uplink.speed) ? n(d.uplink.speed) * 1e6 : null,
    } : null,
    ports: (d.port_table || []).map((p) => ({
      idx: n(p.port_idx), name: p.name || `Port ${p.port_idx}`, up: !!p.up, speed: p.up && n(p.speed) ? n(p.speed) * 1e6 : null,
      in: n(p['rx_bytes-r']) !== null ? n(p['rx_bytes-r']) * 8 : null, out: n(p['tx_bytes-r']) !== null ? n(p['tx_bytes-r']) * 8 : null,
      rx: n(p.rx_bytes), tx: n(p.tx_bytes),
    })),
  })).filter((d) => d.mac);
  const clients = (sta.data || []).map((x) => ({
    mac: normalizeMac(x.mac),
    ip: x.ip || x.last_ip || null,
    name: x.name || x.hostname || null,
    wired: !!x.is_wired,
    device: normalizeMac(x.is_wired ? x.sw_mac : x.ap_mac),
    port: x.is_wired ? n(x.sw_port) : null,
    essid: x.is_wired ? null : x.essid || null,
    signal: x.is_wired ? null : n(x.signal ?? x.rssi),
    vlan: n(x.vlan),
    // of the access point: what it sent went to the client. The numbers of a cable client come from its switch port
    rx: x.is_wired ? null : n(x.rx_bytes),
    tx: x.is_wired ? null : n(x.tx_bytes),
  })).filter((x) => x.mac);
  return { mode: 'classic', devices, clients };
}

// ---------- integration API ----------

async function pages(c, base, path) {
  const out = [];
  for (let offset = 0; offset < 2000; offset += 200) {
    const r = await get(c, base, `${path}${path.includes('?') ? '&' : '?'}offset=${offset}&limit=200`);
    out.push(...(r.data || []));
    if (!r.data?.length || out.length >= (r.totalCount ?? out.length)) break;
  }
  return out;
}

async function integration(c, base) {
  const sites = await pages(c, base, '/integration/v1/sites');
  const site = sites.find((s) => s.internalReference === (c.site || 'default')) || sites.find((s) => s.name === c.site) || sites[0];
  if (!site) throw new HttpError(502, 'UniFi meldet keine Site');
  const path = `/integration/v1/sites/${encodeURIComponent(site.id)}`;
  const list = await pages(c, base, `${path}/devices`);
  // the list leaves out uplink and ports; one request per device, a few at a time. The features are taken from the
  // list, where they are an array of names; the answer for one device has an object there
  const details = [];
  for (let i = 0; i < list.length; i += 6) {
    details.push(...await Promise.all(list.slice(i, i + 6).map((d) => get(c, base, `${path}/devices/${encodeURIComponent(d.id)}`).then((x) => ({ ...x, features: d.features }), () => d))));
  }
  const macOf = new Map(details.map((d) => [d.id, normalizeMac(d.macAddress)]));
  const devices = details.map((d) => ({
    mac: normalizeMac(d.macAddress),
    ip: d.ipAddress || null,
    name: d.name || d.model || d.macAddress,
    model: d.model || null,
    kind: kindOfModel(d.model, d.features),
    online: d.state === 'ONLINE',
    stateText: d.state === 'ONLINE' ? null : STATE_V1[d.state] || String(d.state || 'unbekannt').toLowerCase(),
    clients: null,
    version: d.firmwareVersion || null,
    uplink: d.uplink?.deviceId && macOf.get(d.uplink.deviceId) ? { mac: macOf.get(d.uplink.deviceId), port: null, localPort: null, wireless: false, speed: null } : null,
    ports: (d.interfaces?.ports || []).map((p) => ({
      idx: n(p.idx), name: `Port ${p.idx}`, up: p.state === 'UP', speed: p.state === 'UP' && n(p.speedMbps) ? n(p.speedMbps) * 1e6 : null, in: null, out: null,
    })),
  })).filter((d) => d.mac);
  const clients = (await pages(c, base, `${path}/clients`)).filter((x) => x.type === 'WIRED' || x.type === 'WIRELESS').map((x) => ({
    mac: normalizeMac(x.macAddress),
    ip: x.ipAddress || null,
    name: x.name || null,
    wired: x.type === 'WIRED',
    device: macOf.get(x.uplinkDeviceId) || null,
    port: null,
    essid: null,
    signal: null,
    vlan: null,
  })).filter((x) => x.mac);
  return { mode: 'integration', devices, clients, site: site.name };
}

// ---------- loading ----------

// UniFi OS (UDM, UCG, Cloud Key Gen2) puts the network app under /proxy/network, a self-hosted controller does not
async function load(c) {
  const root = trimSlashes(c.url.trim()).replace(/\/proxy\/network$/, '');
  let denied = null;
  for (const base of [`${root}/proxy/network`, root]) {
    for (const way of [classic, integration]) {
      try {
        return { ...await way(c, base), base };
      } catch (e) {
        if (e instanceof NotHere) continue;
        if (e.denied) { denied = e; continue; }
        throw e;
      }
    }
  }
  throw denied || new HttpError(502, 'Unter dieser Adresse antwortet keine UniFi-Network-API. Adresse prüfen (z. B. https://192.168.1.1).');
}

const cache = new Map(); // plan id -> { at, key, value, error }
const loading = new Map(); // plan id -> { key, promise }
const cacheKey = (c) => `${c.url}|${c.site}|${c.apiKey}|${c.verifyTls}`;

/** what one controller knows (cached for a minute, or `maxAge` ms) */
export function controllerData(c, { fresh = false, maxAge = CACHE_MS } = {}) {
  const key = cacheKey(c);
  const hit = cache.get(c.plan);
  if (!fresh && hit?.key === key && Date.now() - hit.at < maxAge) {
    return hit.error ? Promise.reject(hit.error) : Promise.resolve(hit.value);
  }
  // the devices checked at the same moment share one request
  const busy = loading.get(c.plan);
  if (busy?.key === key) return busy.promise;
  const promise = load(c).then((v) => {
    const value = { ...v, at: Date.now() };
    cache.set(c.plan, { at: value.at, key, value, error: null });
    return value;
  }, (e) => {
    e.at = Date.now();
    cache.set(c.plan, { at: e.at, key, value: null, error: e });
    throw e;
  });
  loading.set(c.plan, { key, promise });
  promise.finally(() => { if (loading.get(c.plan)?.promise === promise) loading.delete(c.plan); }).catch(() => {});
  return promise;
}

/** every controller that is set up: [{ c, data } | { c, error }] */
export async function unifiEach({ fresh = false } = {}) {
  return Promise.all(unifiConfigs().filter(ready).map((c) => controllerData(c, { fresh }).then((data) => ({ c, data }), (error) => ({ c, error }))));
}

/**
 * all controllers together, every device and client marked with its plan ({ plan, planName }); null when none is
 * set up. One that fails is left out (listed in errors); when all fail, the first error is thrown.
 */
export async function unifiData({ fresh = false } = {}) {
  const each = await unifiEach({ fresh });
  if (!each.length) return null;
  const ok = each.filter((x) => x.data);
  if (!ok.length) throw each[0].error;
  const tag = (c) => (x) => ({ ...x, plan: c.plan, planName: c.name });
  return {
    mode: ok.some((x) => x.data.mode === 'integration') ? 'integration' : 'classic',
    devices: ok.flatMap(({ c, data }) => data.devices.map(tag(c))),
    clients: ok.flatMap(({ c, data }) => data.clients.map(tag(c))),
    errors: each.filter((x) => x.error).map(({ c, error }) => ({ plan: c.plan, name: c.name, error: error.message })),
    count: each.length,
  };
}

export async function unifiTest(c) {
  if (!c.url || !c.apiKey) throw new HttpError(400, 'Adresse und API-Schlüssel eintragen');
  const r = await load(c);
  return {
    mode: r.mode, site: r.site || c.site, devices: r.devices.length, clients: r.clients.length,
    names: r.devices.slice(0, 6).map((d) => d.name),
  };
}

export function unifiStatus(c) {
  if (!ready(c)) return { configured: false };
  const hit = cache.get(c.plan);
  return { configured: true, at: hit?.at || null, error: hit?.error?.message || null, mode: hit?.value?.mode || null };
}

export const forgetController = (plan) => cache.delete(Number(plan));

// ---------- for the plan ----------

// nodes and links of all controllers, each node with the plan of its controller. `unifi.error` is set when one of
// them did not answer: then the plan is not complete.
export async function unifiPlan() {
  const each = await unifiEach();
  if (!each.length) return {};
  const nodes = [];
  const links = [];
  const seen = new Set();
  for (const { c, data } of each) {
    if (!data) continue;
    const part = controllerPlan(data, c.plan);
    // the same device under two controllers (added twice): the first one keeps it
    for (const n of part.nodes) if (!seen.has(n.key)) { seen.add(n.key); nodes.push(n); }
    links.push(...part.links);
  }
  const errors = each.filter((x) => x.error).map(({ c, error }) => ({ plan: c.plan, name: c.name, error: error.message }));
  return {
    nodes,
    links,
    unifi: {
      error: errors.length ? errors.map((e) => (each.length > 1 ? `${e.name}: ${e.error}` : e.error)).join(' · ') : null,
      errors,
      controllers: each.filter((x) => x.data).map(({ c, data }) => ({ plan: c.plan, mode: data.mode, at: data.at, devices: data.devices.length, clients: data.clients.length })),
    },
  };
}

function controllerPlan(data, plan) {
  const byMac = new Map(data.devices.map((d) => [d.mac, d]));
  const portName = (mac, idx) => {
    if (idx === null || idx === undefined) return null;
    return byMac.get(mac)?.ports.find((p) => p.idx === idx)?.name || `Port ${idx}`;
  };
  const portLive = (mac, idx) => {
    const p = byMac.get(mac)?.ports.find((x) => x.idx === idx);
    return p ? { name: p.name, up: p.up, speed: p.speed, in: p.in, out: p.out } : null;
  };
  const nodes = [];
  const links = [];
  for (const d of data.devices) {
    nodes.push({
      key: `uni:${d.mac}`, type: 'unifi', label: d.name, kind: d.kind, ip: d.ip, mac: d.mac, status: d.online ? 'up' : 'down', plan,
      unifi: { model: d.model, clients: d.clients, version: d.version },
    });
    if (d.uplink) {
      links.push({
        a: `uni:${d.uplink.mac}`, b: `uni:${d.mac}`, kind: d.uplink.wireless ? 'wifi' : 'cable', source: 'unifi',
        a_port: portName(d.uplink.mac, d.uplink.port), b_port: portName(d.mac, d.uplink.localPort), speed: d.uplink.speed,
        a_live: portLive(d.uplink.mac, d.uplink.port),
      });
    }
  }
  for (const x of data.clients) {
    nodes.push({
      key: `cl:${x.mac}`, type: 'client', label: x.name || x.ip || x.mac, kind: 'Client', ip: x.ip, mac: x.mac, status: 'up', layer: 'client', plan,
      unifi: { essid: x.essid, signal: x.signal, wired: x.wired },
    });
    if (x.device) {
      links.push({
        a: `uni:${x.device}`, b: `cl:${x.mac}`, kind: x.wired ? 'cable' : 'wifi', source: 'unifi',
        a_port: x.wired ? portName(x.device, x.port) : null, label: x.essid || null,
      });
    }
  }
  return { nodes, links };
}

// ---------- monitoring (Netzwerk → Geräte, Überwachung „Status aus UniFi“) ----------
// For devices that Nexus cannot reach itself, e.g. behind a firewall that drops ping and SNMP: the controllers are
// asked instead. A UniFi device is up when UniFi has it online, anything else when it is in the list of connected
// clients. By MAC address, in every controller.

const hostOf = (c) => { try { return new URL(c.url.trim()).hostname.toLowerCase(); } catch { return null; } };

/**
 * { online, text, at } (`at`: when the controller answered, so the same answer is not counted twice), or
 * { unknown: text } when the controllers that could know did not answer
 */
export async function unifiSeen(d, { maxAge = 20000 } = {}) {
  const mac = normalizeMac(d.mac);
  if (!mac) return { unknown: 'Für den Status aus UniFi fehlt die MAC-Adresse' };
  const list = unifiConfigs().filter(ready);
  if (!list.length) return { unknown: 'UniFi ist nicht eingerichtet (Einstellungen → UniFi)' };
  const each = await Promise.all(list.map((c) => controllerData(c, { maxAge }).then((data) => ({ c, data }), (error) => ({ c, error }))));
  const answered = each.filter((x) => x.data);
  for (const { data } of answered) {
    const dev = data.devices.find((x) => x.mac === mac);
    if (dev) return { online: dev.online, text: dev.online ? null : `Laut UniFi ${dev.stateText || 'getrennt'}`, at: data.at };
  }
  for (const { data } of answered) {
    if (data.clients.some((x) => x.mac === mac)) return { online: true, text: null, at: data.at };
  }
  const failed = each.filter((x) => x.error);
  // the controller itself (a UDM, say): when it does not answer at all, it is down
  const names = [d.ip, d.hostname].map((h) => String(h || '').trim().toLowerCase()).filter(Boolean);
  const self = failed.find((x) => x.error.unreachable && names.includes(hostOf(x.c)));
  if (self) return { online: false, text: self.error.message, at: self.error.at };
  // it may be one that only the silent controller knows
  if (failed.length) return { unknown: failed.map((x) => (list.length > 1 ? `${x.c.name}: ${x.error.message}` : x.error.message)).join(' · ') };
  return { online: false, text: 'UniFi sieht das Gerät gerade nicht (nicht verbunden)', at: Math.max(...answered.map((x) => x.data.at)) };
}

const portLabel = (dev, idx) => (idx === null || idx === undefined ? null : dev?.ports.find((p) => p.idx === idx)?.name || `Port ${idx}`);

/** what the controllers last told about a MAC address, for the device page; only from the cache, null when unknown */
export function unifiAbout(macAddress) {
  const mac = normalizeMac(macAddress);
  if (!mac) return null;
  const list = unifiConfigs().filter(ready);
  for (const c of list) {
    const hit = cache.get(c.plan);
    const data = hit?.key === cacheKey(c) ? hit.value : null;
    if (!data) continue;
    const controller = list.length > 1 ? c.name : null;
    const byMac = (m) => data.devices.find((x) => x.mac === m);
    const dev = byMac(mac);
    if (dev) {
      const up = dev.uplink ? byMac(dev.uplink.mac) : null;
      return {
        controller, at: data.at, device: true, model: dev.model, version: dev.version, clients: dev.clients,
        via: up ? [up.name, portLabel(up, dev.uplink.port)].filter(Boolean).join(', ') : null, wireless: !!dev.uplink?.wireless,
      };
    }
    const x = data.clients.find((y) => y.mac === mac);
    if (x) {
      const at = byMac(x.device);
      return {
        controller, at: data.at, device: false, wireless: !x.wired, essid: x.essid, signal: x.signal,
        via: at ? [at.name, x.wired ? portLabel(at, x.port) : null].filter(Boolean).join(', ') : null,
      };
    }
  }
  return null;
}

/**
 * Byte counters of a device, in and out as the device sees them, from the last answer (costs no request):
 * { at, ports: [{ port, name, in, out }] }. A UniFi device has one entry per port; anything else has a single one
 * (port 0, no name), taken from its switch port when it is alone there, or from its access point. null: not known,
 * the integration API for example has no counters.
 */
export function unifiCounters(macAddress) {
  const mac = normalizeMac(macAddress);
  if (!mac) return null;
  for (const c of unifiConfigs().filter(ready)) {
    const hit = cache.get(c.plan);
    const data = hit?.key === cacheKey(c) ? hit.value : null;
    if (!data) continue;
    const known = (list) => list.filter((p) => Number.isFinite(p.in) && Number.isFinite(p.out));
    const dev = data.devices.find((x) => x.mac === mac);
    if (dev) return { at: data.at, ports: known(dev.ports.filter((p) => p.up).map((p) => ({ port: p.idx, name: p.name, in: p.rx, out: p.tx }))) };
    const x = data.clients.find((y) => y.mac === mac);
    if (!x) continue;
    if (!x.wired) return { at: data.at, ports: known([{ port: 0, name: null, in: x.tx, out: x.rx }]) };
    const alone = data.clients.filter((y) => y.wired && y.device === x.device && y.port === x.port).length === 1;
    const p = alone && x.port !== null ? data.devices.find((y) => y.mac === x.device)?.ports.find((y) => y.idx === x.port) : null;
    return { at: data.at, ports: p ? known([{ port: 0, name: null, in: p.tx, out: p.rx }]) : [] };
  }
  return null;
}

// ---------- "Neu im Netz" ----------

const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip || '');

export async function syncUnifiNeighbors() {
  for (const c of unifiConfigs()) {
    if (!ready(c) || c.neighbors === false) continue;
    try {
      await syncController(c);
    } catch (e) {
      console.error(`UniFi (${c.name}):`, e.message);
    }
  }
}

async function syncController(c) {
  const data = await controllerData(c, { fresh: true });
  const now = Date.now();
  const known = new Set(db.prepare('SELECT mac FROM net_neighbors').all().map((r) => r.mac));
  // the first round of a controller is the inventory, not news
  const synced = getSetting('unifi_synced', {}).plans || [];
  const first = !synced.includes(c.plan);
  const fresh = [];
  db.transaction(() => {
    for (const x of data.clients) {
      if (!x.ip || !isPrivate(x.ip)) continue;
      if (!known.has(x.mac)) fresh.push(x);
      db.prepare(`INSERT INTO net_neighbors (mac, ip, name, source, first_seen, last_seen) VALUES (@mac, @ip, @name, NULL, @now, @now)
        ON CONFLICT(mac) DO UPDATE SET ip = @ip, last_seen = @now, name = COALESCE(@name, name)`).run({ mac: x.mac, ip: x.ip, name: x.name, now });
    }
  })();
  if (first) { setSetting('unifi_synced', { plans: [...synced, c.plan] }); return; }
  if (!fresh.length || !alertSettings().newDevices) return;
  const documented = new Set(db.prepare('SELECT LOWER(mac) AS mac FROM net_devices WHERE mac IS NOT NULL').all().map((r) => normalizeMac(r.mac)));
  for (const x of fresh) {
    const where = unifiConfigs().length > 1 ? ` in ${c.name}` : '';
    if (!documented.has(x.mac)) alert('warning', 'Netzwerk', `Neues Gerät im Netz${where}: ${x.name ? `${x.name} · ` : ''}${x.ip} (${x.mac})`);
  }
}

export function startUnifi() {
  const job = moduleJob('network', () => syncUnifiNeighbors().catch((e) => console.error('UniFi:', e.message)));
  setTimeout(job, 20000);
  setInterval(job, 5 * 60000);
}
