import dns from 'node:dns/promises';
import express from 'express';
import { Agent, request } from 'undici';
import { db, getSetting, setSetting, ALERT_DEFAULTS } from '../db.js';
import { HttpError, ah, trimSlashes } from '../util.js';
import { hourlyBuckets, pingHost, publicIp, recordPublicIp } from '../monitor.js';
import { inMaintenance } from '../maintenance.js';
import { serviceNodeWindow } from '../pvemaint.js';
import { pve, resolveNode } from '../proxmox.js';
import * as immich from '../immich.js';
import { whileAllowed } from '../access.js';
import { HA_DEFAULTS, TOGGLE_DOMAINS, haState, haSubscribe, haEntitiesChanged } from '../halive.js';
import { checkBase, savedBy } from '../versions.js';

export { HA_DEFAULTS };

// Data for the optional dashboard cards: uptime, traffic, notes, weather, Home Assistant, updates, internet,
// certificates, recent docs, bookmarks and Immich.
export const widgetsRouter = express.Router();

// tiny in-memory cache so several open dashboards don't hammer external services
const cache = new Map();
async function cached(key, ms, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < ms) return hit.value;
  const value = await fn();
  cache.set(key, { ts: Date.now(), value });
  return value;
}

async function getJson(url, { timeout = 10000, headers } = {}) {
  let r;
  try {
    r = await fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeout) });
  } catch (e) {
    throw new HttpError(502, `${new URL(url).host} nicht erreichbar (${e.cause?.code || e.name})`);
  }
  if (!r.ok) throw new HttpError(502, `${new URL(url).host} antwortet mit HTTP ${r.status}`);
  return r.json();
}

// ---------- Service uptime, 24 hourly buckets ----------

widgetsRouter.get('/widgets/uptime', (req, res) => {
  const services = db.prepare("SELECT id, name, url, icon, status, latency, paused, maintenance, check_target FROM services WHERE check_type != 'none' ORDER BY sort, name COLLATE NOCASE").all();
  const bucketsOf = hourlyBuckets();
  res.json(services.map(({ maintenance, check_target, ...s }) => {
    const buckets = bucketsOf(s.id);
    const total = buckets.reduce((a, b) => a + b.n, 0);
    const ok = buckets.reduce((a, b) => a + b.ok, 0);
    return { ...s, in_maintenance: inMaintenance({ maintenance }) || !!serviceNodeWindow({ url: s.url, check_target }), buckets, uptime: total ? (ok / total) * 100 : null };
  }));
});

// ---------- Port traffic ----------

const VIRTUAL_PORT = /^(ifb|br|switch|vlan|bond|veth|docker|virbr|tun|tap|wg|lo)|\./i;

widgetsRouter.get('/widgets/traffic', (req, res) => {
  const hours = Math.max(1, Math.min(72, Number(req.query.hours) || 6));
  const since = Date.now() - hours * 3600000;
  const devices = db.prepare("SELECT id, hostname, snmp_ports FROM net_devices WHERE monitor = 'snmp' ORDER BY hostname COLLATE NOCASE").all()
    .map((d) => {
      let ports = [];
      try { ports = JSON.parse(d.snmp_ports || '{}').ports || []; } catch {}
      const recorded = new Set(db.prepare('SELECT DISTINCT port FROM net_traffic WHERE device_id = ?').all(d.id).map((r) => r.port));
      return {
        id: d.id,
        hostname: d.hostname,
        ports: ports.filter((p) => recorded.has(p.index)).map((p) => ({ index: p.index, name: p.name, alias: p.alias, speed: p.speed })),
      };
    });
  const device = devices.find((d) => d.id === Number(req.query.device)) || devices[0];
  if (!device) return res.json({ devices, device: null, port: null, series: [] });

  // "auto" picks the busiest real port of the period, which is usually the uplink;
  // bridges, VLANs and shaping interfaces (ifb) only mirror traffic of real ports
  let port = req.query.port && req.query.port !== 'auto' ? Number(req.query.port) : null;
  if (port === null || !device.ports.some((p) => p.index === port)) {
    const real = new Set(device.ports.filter((p) => !VIRTUAL_PORT.test(p.name)).map((p) => p.index));
    const busiest = db.prepare('SELECT port, AVG(in_rate + out_rate) AS avg FROM net_traffic WHERE device_id = ? AND ts > ? GROUP BY port ORDER BY avg DESC')
      .all(device.id, since);
    port = (busiest.find((r) => real.has(r.port)) || busiest[0])?.port ?? device.ports[0]?.index ?? null;
  }
  const series = port === null ? [] : db.prepare('SELECT ts, in_rate AS "in", out_rate AS "out" FROM net_traffic WHERE device_id = ? AND port = ? AND ts > ? ORDER BY ts')
    .all(device.id, port, since);
  res.json({ devices, device: device.id, port, auto: !req.query.port || req.query.port === 'auto', series });
});

// ---------- Notes ----------

const dashboardNotes = () => getSetting('dashboard_notes', { text: '', updated: null });
widgetsRouter.get('/widgets/notes', (req, res) => res.json(dashboardNotes()));

widgetsRouter.put('/widgets/notes', (req, res) => {
  const key = `notes:${req.user.id}`;
  checkBase(key, dashboardNotes().updated, req.body);
  const text = String(req.body?.text ?? '').slice(0, 20000);
  const value = { text, updated: Date.now() };
  setSetting('dashboard_notes', value);
  savedBy(key, value.updated, req.body);
  res.json(value);
});

// ---------- Certificates ----------

widgetsRouter.get('/widgets/certs', (req, res) => {
  const services = db.prepare(`SELECT id, name, url, cert_expires, cert_checked, paused FROM services
    WHERE check_type = 'http' AND cert_expires IS NOT NULL ORDER BY cert_expires`).all();
  res.json({ warnDays: Number(getSetting('alerts', ALERT_DEFAULTS).certDays) || 0, services });
});

// ---------- Recently edited docs ----------

widgetsRouter.get('/widgets/recent-docs', (req, res) => {
  res.json(db.prepare('SELECT id, title, folder, updated_at FROM docs ORDER BY updated_at DESC LIMIT 6').all());
});

// ---------- Bookmarks ----------

widgetsRouter.get('/widgets/bookmarks', (req, res) => res.json(getSetting('dashboard_bookmarks', { links: [] })));

widgetsRouter.put('/widgets/bookmarks', (req, res) => {
  const list = Array.isArray(req.body?.links) ? req.body.links.slice(0, 50) : [];
  const links = list.map((l) => {
    const title = String(l?.title || '').trim().slice(0, 80);
    let url;
    try { url = new URL(String(l?.url || '').trim()); } catch { throw new HttpError(400, `Ungültige Adresse${title ? ` bei "${title}"` : ''}`); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new HttpError(400, 'Nur http- und https-Adressen sind erlaubt');
    return { title: title || url.host, url: url.href };
  });
  const value = { links };
  setSetting('dashboard_bookmarks', value);
  res.json(value);
});

// ---------- Immich ----------

widgetsRouter.get('/widgets/immich', ah(async (req, res) => {
  res.json({ ...(await cached('immich-stats', 10 * 60000, immich.stats)), webUrl: immich.webUrl() });
}));

// ---------- Weather (Open-Meteo, no key needed) ----------

const WEATHER_DEFAULTS = { name: '', lat: null, lon: null };

widgetsRouter.get('/widgets/weather/search', ah(async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  const r = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=de&format=json`);
  res.json((r.results || []).map((p) => ({
    name: p.name, region: [p.admin1, p.country].filter(Boolean).join(', '), lat: p.latitude, lon: p.longitude,
  })));
}));

widgetsRouter.put('/widgets/weather/location', (req, res) => {
  const { name, lat, lon } = req.body || {};
  if (!name || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) throw new HttpError(400, 'Ungültiger Ort');
  const value = { name: String(name).slice(0, 120), lat: Number(lat), lon: Number(lon) };
  setSetting('weather', value);
  res.json(value);
});

widgetsRouter.get('/widgets/weather', ah(async (req, res) => {
  const loc = getSetting('weather', WEATHER_DEFAULTS);
  if (loc.lat === null) return res.json({ location: null });
  const data = await cached(`weather:${loc.lat}:${loc.lon}`, 10 * 60000, () => getJson('https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
    latitude: loc.lat,
    longitude: loc.lon,
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
    hourly: 'temperature_2m,weather_code,precipitation_probability',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: 'auto',
    forecast_days: 5,
  })));
  res.json({ location: loc, ...data });
}));

// ---------- Home Assistant ----------

const haAgents = {
  strict: new Agent({ connect: { rejectUnauthorized: true } }),
  insecure: new Agent({ connect: { rejectUnauthorized: false } }),
};

export async function ha(path, override, { method = 'GET', body } = {}) {
  const c = override || getSetting('homeassistant', HA_DEFAULTS);
  if (!c.url || !c.token) {
    const err = new HttpError(400, 'Home Assistant ist noch nicht eingerichtet. Bitte unter Einstellungen eintragen.');
    err.code = 'not_configured';
    throw err;
  }
  const base = trimSlashes(c.url.trim()).replace(/\/api$/, '');
  let r;
  try {
    r = await request(`${base}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${c.token.trim()}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      dispatcher: c.verifyTls ? haAgents.strict : haAgents.insecure,
      headersTimeout: 10000,
      bodyTimeout: 20000,
    });
  } catch (e) {
    throw new HttpError(502, `Home Assistant nicht erreichbar: ${e.code || e.message}`);
  }
  if (r.statusCode === 401) throw new HttpError(502, 'Home Assistant lehnt den Token ab (401).');
  if (r.statusCode >= 400) throw new HttpError(502, `Home Assistant-Fehler ${r.statusCode}: ${(await r.body.text()).slice(0, 200)}`);
  return r.body.json();
}

widgetsRouter.get('/widgets/ha', ah(async (req, res) => {
  const c = getSetting('homeassistant', HA_DEFAULTS);
  if (!c.url || !c.token) return res.json({ configured: false, entities: [] });
  const states = await ha('/states');
  const byId = new Map(states.map((s) => [s.entity_id, s]));
  res.json({
    configured: true,
    entities: c.entities.map((id) => (byId.has(id) ? haState(byId.get(id)) : { entity_id: id, name: id, state: 'nicht gefunden', missing: true })),
  });
}));

// live updates as server-sent events, fed by the WebSocket connection to Home Assistant
widgetsRouter.get('/widgets/ha/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const off = haSubscribe((data) => res.write(`data: ${JSON.stringify(data)}\n\n`));
  const keepAlive = setInterval(() => res.write(': ping\n\n'), 25000);
  const release = whileAllowed(req.user, () => res.end());
  res.on('close', () => { clearInterval(keepAlive); off(); release(); });
});

widgetsRouter.get('/widgets/ha/entities', ah(async (req, res) => {
  const states = await ha('/states');
  res.json(states.map(haState).sort((a, b) => a.name.localeCompare(b.name, 'de')));
}));

widgetsRouter.put('/widgets/ha/entities', (req, res) => {
  const list = Array.isArray(req.body?.entities) ? req.body.entities : [];
  const entities = [...new Set(list.map(String).filter((e) => /^[a-z_]+\.[\w-]+$/.test(e)))].slice(0, 40);
  setSetting('homeassistant', { ...getSetting('homeassistant', HA_DEFAULTS), entities });
  haEntitiesChanged();
  res.json({ entities });
});

widgetsRouter.post('/widgets/ha/toggle', ah(async (req, res) => {
  const id = String(req.body?.entity_id || '');
  const c = getSetting('homeassistant', HA_DEFAULTS);
  if (!c.entities.includes(id)) throw new HttpError(400, 'Diese Entität ist nicht auf dem Dashboard');
  if (!TOGGLE_DOMAINS.has(id.split('.')[0])) throw new HttpError(400, 'Diese Entität kann nicht geschaltet werden');
  // the new state arrives through the live stream as soon as the device reports it
  await ha('/services/homeassistant/toggle', null, { method: 'POST', body: { entity_id: id } });
  res.json({ ok: true });
}));

// ---------- Updates (Proxmox) ----------

const KEY_PACKAGES = ['pve-manager', 'proxmox-ve', 'proxmox-kernel', 'qemu-server', 'pve-container', 'proxmox-backup-client', 'zfsutils-linux'];

widgetsRouter.get('/widgets/updates', ah(async (req, res) => {
  const node = await resolveNode(req.query.node ? String(req.query.node) : '');
  const result = await cached(`updates:${node}`, 30 * 60000, async () => {
    const versions = await pve('GET', `/nodes/${node}/apt/versions`);
    const installed = versions
      .filter((v) => KEY_PACKAGES.some((k) => v.Package === k || v.Package.startsWith(`${k}-`)) && v.CurrentState === 'Installed')
      .slice(0, 8)
      .map((v) => ({ name: v.Package, version: v.OldVersion || v.Version }));
    const kernel = versions.find((v) => v.RunningKernel)?.RunningKernel || null;
    let updates = null;
    let error = null;
    try {
      updates = (await pve('GET', `/nodes/${node}/apt/update`)).map((u) => ({
        name: u.Package, from: u.OldVersion, to: u.Version, priority: u.Priority, origin: u.Origin,
      }));
    } catch (e) {
      error = /403/.test(e.message)
        ? 'Für die Update-Liste braucht die Proxmox-Rolle „HomelabDash“ zusätzlich das Recht Sys.Modify.'
        : e.message;
    }
    return { node, kernel, installed, updates, error, checked: Date.now() };
  });
  res.json(result);
}));

// ---------- Internet & public IP ----------

widgetsRouter.get('/widgets/internet', ah(async (req, res) => {
  const force = req.query.refresh === '1';
  if (force) cache.delete('internet');
  const result = await cached('internet', 60000, async () => {
    const t0 = Date.now();
    const [ip, dnsMs, ...pings] = await Promise.all([
      publicIp().catch(() => null),
      dns.resolve4('example.com').then(() => Date.now() - t0, () => null),
      ...['1.1.1.1', '8.8.8.8', '9.9.9.9'].map((h) => pingHost(h, 3).catch(() => ({ host: h, received: 0, avg: null, loss: 100 }))),
    ]);
    // remember when the public address last changed
    const stored = recordPublicIp(ip?.ip);
    const online = pings.some((p) => p.received > 0);
    return {
      online,
      ip: ip?.ip || null,
      since: stored.since,
      previous: stored.previous,
      colo: ip?.colo || null,
      dns: dnsMs,
      pings: pings.map((p) => ({ host: p.host, avg: p.avg, loss: p.loss })),
      checked: Date.now(),
    };
  });
  res.json(result);
}));
