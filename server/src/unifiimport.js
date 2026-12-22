import { db } from './db.js';
import { HttpError } from './util.js';
import { probeSnmp } from './snmp.js';
import { pingOnce } from './monitor.js';
import { normalizeMac } from './netneigh.js';
import { unifiData, unifiReady } from './unifi.js';

// Devices from UniFi become devices under Netzwerk → Geräte. How each one is monitored is decided by asking it:
// SNMP when one of the stored SNMP accesses answers within three tries, ping when only ping answers, and the status
// in UniFi when neither does (a firewall in between) or UniFi knows no address. A device that UniFi reports offline
// cannot be asked; it gets SNMP for now, so its first check after it is back shows whether the access is right.
// Chosen in the dialog instead: the status in UniFi for all of them, without asking.

const TRIES = 3;
const PAUSE = 1000;
const PARALLEL = 8;
// Proxmox gives its guests addresses from this range
const PROXMOX = 'bc:24:11';
const ACTIONS = ['create', 'duplicate', 'update'];
const WAYS = ['auto', 'unifi'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const unifiImportReady = () => unifiReady();

// documented devices by MAC; written by hand, so in any spelling
function documented() {
  const map = new Map();
  for (const d of db.prepare("SELECT id, hostname, ip, mac FROM net_devices WHERE mac IS NOT NULL AND mac != ''").all()) {
    const mac = normalizeMac(d.mac);
    if (!mac) continue;
    if (!map.has(mac)) map.set(mac, []);
    map.get(mac).push({ id: d.id, hostname: d.hostname, ip: d.ip });
  }
  return map;
}

function candidates(data) {
  return [
    ...data.devices.map((d) => ({
      mac: d.mac, ip: d.ip || null, name: d.name || null, kind: d.kind === 'Netzwerk' ? '' : d.kind, model: d.model || null, online: !!d.online, client: false, plan: d.plan, planName: d.planName,
    })),
    ...data.clients.map((x) => ({
      mac: x.mac, ip: x.ip || null, name: x.name || null, kind: x.mac.startsWith(PROXMOX) ? 'VM' : '', model: null, online: true, client: true, wired: x.wired, plan: x.plan, planName: x.planName,
    })),
  ];
}

/** what UniFi knows, with the documented devices that have the same MAC */
export async function unifiImportList() {
  if (!unifiReady()) throw new HttpError(400, 'UniFi ist noch nicht eingerichtet (Einstellungen → UniFi)');
  const data = await unifiData({ fresh: true });
  const known = documented();
  const seen = new Set();
  const items = candidates(data).filter((c) => !seen.has(c.mac) && seen.add(c.mac)).map((c) => ({ ...c, existing: known.get(c.mac) || [] }));
  const profiles = db.prepare('SELECT id, name, version FROM snmp_profiles ORDER BY name COLLATE NOCASE').all();
  // several controllers: the list says which one knows a device, and which did not answer
  return { mode: data.mode, items, profiles, several: data.count > 1, errors: data.errors };
}

// a few pings; null when there is no ping to try with (then ping is kept, as before there was this question)
async function answersPing(ip) {
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    try {
      await pingOnce(ip, 1);
      return true;
    } catch (e) {
      if (/nicht verfügbar/.test(e.message)) return null;
    }
  }
  return false;
}

// three tries; each try asks every access in turn, the first that answers wins
async function askSnmp(ip, accesses) {
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    for (const access of accesses) {
      const sys = await probeSnmp(ip, access);
      if (sys) return { access, sys, attempt };
    }
    if (attempt < TRIES) await sleep(PAUSE);
  }
  return null;
}

let job = null;

export function unifiImportStatus() {
  if (!job) return null;
  const { id, total, finished, done, started, results, error } = job;
  return { id, total, finished, done, started, error, results };
}

/**
 * body: { items: [{ mac, action: create | duplicate | update, target }], profile: 'all' | id, monitor: 'auto' | 'unifi' }
 * save(action, target, values) writes one device and returns its row; it is given by the route, which validates
 */
export function startUnifiImport(body, save) {
  if (job && !job.done) throw new HttpError(409, 'Es läuft bereits eine Übernahme aus UniFi');
  if (!unifiReady()) throw new HttpError(400, 'UniFi ist noch nicht eingerichtet (Einstellungen → UniFi)');
  const seen = new Set();
  const items = (Array.isArray(body.items) ? body.items : []).map((x) => ({
    mac: normalizeMac(x?.mac), action: x?.action, target: Number(x?.target) || null,
  })).filter((x) => x.mac && ACTIONS.includes(x.action) && !seen.has(x.mac) && seen.add(x.mac));
  if (!items.length) throw new HttpError(400, 'Keine Geräte ausgewählt');
  if (items.length > 1000) throw new HttpError(400, 'Zu viele Geräte auf einmal');
  if (items.some((x) => x.action === 'update' && !x.target)) throw new HttpError(400, 'Welches vorhandene Gerät soll aktualisiert werden?');

  const all = db.prepare('SELECT * FROM snmp_profiles ORDER BY name COLLATE NOCASE').all();
  const wanted = body.profile === undefined || body.profile === null || body.profile === '' || body.profile === 'all' ? null : Number(body.profile);
  const accesses = wanted === null ? all : all.filter((p) => p.id === wanted);
  if (wanted !== null && !accesses.length) throw new HttpError(400, 'Diesen SNMP-Zugang gibt es nicht mehr');
  const way = body.monitor || 'auto';
  if (!WAYS.includes(way)) throw new HttpError(400, 'Ungültige Überwachungsart');

  const current = { id: Date.now(), total: items.length, finished: 0, done: false, started: Date.now(), results: [], error: null };
  job = current;
  run(current, items, accesses, save, way)
    .catch((e) => { current.error = e.message; })
    .finally(() => { current.done = true; });
  return unifiImportStatus();
}

async function run(current, items, accesses, save, way) {
  const data = await unifiData();
  const byMac = new Map(candidates(data).map((c) => [c.mac, c]));
  const wins = new Map(); // access id -> devices that answered to it
  const one = async (item) => {
    const c = byMac.get(item.mac);
    const result = { mac: item.mac, name: c?.name || c?.ip || item.mac, ip: c?.ip || null, action: item.action };
    try {
      if (!c) throw new Error('UniFi kennt dieses Gerät nicht mehr');
      // decided in the browser without knowing about it: ask again instead of making a second one
      const twins = documented().get(item.mac) || [];
      if (item.action === 'create' && twins.length) throw new Error(`Gibt es inzwischen schon als „${twins[0].hostname}“`);
      if (item.action === 'update' && !twins.some((t) => t.id === item.target)) throw new Error('Das vorhandene Gerät hat nicht mehr diese MAC-Adresse');

      let monitor = 'ping';
      let profile = null;
      let found = null;
      // only ping and SNMP were not good enough: is there a ping answer at least, or only UniFi to ask
      const pingOrUnifi = async (why) => {
        const pong = await answersPing(c.ip);
        if (pong === false) {
          monitor = 'unifi';
          result.how = 'unifi';
          result.text = `${why}, auch kein Ping: Status aus UniFi`;
        } else {
          result.how = 'ping';
          result.text = `${why}, daher nur Ping`;
        }
      };
      if (way === 'unifi') {
        monitor = 'unifi';
        result.how = 'unifi';
        result.text = 'Status aus UniFi';
      } else if (!c.ip) {
        monitor = 'unifi';
        result.how = 'unifi';
        result.text = 'UniFi kennt keine IP-Adresse, daher Status aus UniFi';
      } else if (!accesses.length) {
        if (c.online) await pingOrUnifi('Kein SNMP-Zugang hinterlegt');
        else {
          result.how = 'ping';
          result.text = 'Kein SNMP-Zugang hinterlegt, daher nur Ping';
        }
      } else if (!c.online) {
        monitor = 'snmp';
        profile = likely(accesses, wins);
        result.how = 'offline';
        result.text = `Gerade offline: SNMP über „${profile.name}“ eingestellt, geprüft wird, sobald es wieder da ist`;
      } else {
        found = await askSnmp(c.ip, accesses);
        if (found) {
          wins.set(found.access.id, (wins.get(found.access.id) || 0) + 1);
          monitor = 'snmp';
          profile = found.access;
          result.how = 'snmp';
          result.text = `SNMP über „${profile.name}“${found.attempt > 1 ? ` (im ${found.attempt}. Versuch)` : ''}`;
        } else {
          await pingOrUnifi(`SNMP antwortet auch im ${TRIES}. Versuch nicht`);
        }
      }

      const watch = { monitor, snmp_profile: profile ? profile.id : null };
      let row;
      if (item.action === 'update') {
        const old = db.prepare('SELECT kind FROM net_devices WHERE id = ?').get(item.target);
        row = save('update', item.target, {
          ...(c.ip ? { ip: c.ip } : {}), ...watch, ...(!old?.kind && c.kind ? { kind: c.kind } : {}),
        });
      } else {
        const printer = !!found?.sys?.printer;
        row = save('create', null, {
          hostname: (c.name || found?.sys?.name || c.ip || c.mac).slice(0, 120),
          ip: c.ip,
          mac: c.mac,
          kind: c.kind || (printer ? 'Drucker' : '') || null,
          notes: c.model ? `UniFi ${c.model}` : null,
          notify: 1,
          // printers are switched off now and then
          may_be_off: printer ? 1 : 0,
          ...watch,
        });
      }
      result.id = row.id;
      result.hostname = row.hostname;
    } catch (e) {
      result.how = 'error';
      result.text = e.message;
    }
    current.results.push(result);
    current.finished += 1;
  };
  const pool = async (list) => {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(PARALLEL, list.length) }, async () => {
      while (i < list.length) await one(list[i++]);
    }));
  };
  // offline devices last: they get the access the others answered to
  const offline = (item) => byMac.get(item.mac) && !byMac.get(item.mac).online;
  await pool(items.filter((x) => !offline(x)));
  await pool(items.filter(offline));
}

// UniFi sets SNMP for the whole site, so what works for the other devices most likely works for one that is offline
function likely(accesses, wins) {
  const best = [...wins].sort((a, b) => b[1] - a[1])[0];
  if (best) return accesses.find((p) => p.id === best[0]);
  const used = new Map(db.prepare("SELECT snmp_profile AS id, COUNT(*) AS n FROM net_devices WHERE monitor = 'snmp' AND snmp_profile IS NOT NULL GROUP BY snmp_profile").all().map((r) => [r.id, r.n]));
  return [...accesses].sort((a, b) => (used.get(b.id) || 0) - (used.get(a.id) || 0))[0];
}
