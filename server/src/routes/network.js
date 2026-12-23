import express from 'express';
import { db } from '../db.js';
import { HttpError, ah, ownKey, text } from '../util.js';
import { check, flag, int, inventoryId, ip, mac, notes, string } from '../fields.js';
import { pick, insert, update, validateSwitchPort } from './data.js';
import { pingHost } from '../monitor.js';
import { checkNetDevice, isWatched, startScan, scanStatus } from '../netmon.js';
import { accessOf, pollSnmp, snmpError, AUTH_PROTOCOLS, PRIV_PROTOCOLS } from '../snmp.js';
import { RANGES, dayOverview, metricSeries, trafficSeries, uptimeOf } from '../nethistory.js';
import { limitOf, parseJson } from '../netalerts.js';
import { ignoreNeighbors, listNeighbors, neighborSources, neighborStatus, normalizeMac, scanNeighbors } from '../netneigh.js';
import { maintenanceInfo, normalizeWindows } from '../maintenance.js';
import { buildPlan, dropLinksOf, linkValues, planView, rackLive, savePositions } from '../netplan.js';
import { createPlan, deletePlan, planById, planList, updatePlan } from '../netplans.js';
import { isAdmin } from '../access.js';
import { DNS_TYPES, dnsLookup, tcpTest, traceroute, wake } from '../nettools.js';
import { forgetController, unifiAbout, unifiPlan, unifiReady } from '../unifi.js';
import { startUnifiImport, unifiImportList, unifiImportReady, unifiImportStatus } from '../unifiimport.js';
import { checkAddress, freeAddresses, subnetAddresses } from '../ipam.js';
import { checkGroups, groupNames, groupsByDevice, groupsOf, moveDevices, setDeviceGroups } from '../notify.js';
import { WAN_RANGES, checkWan, runSpeedTest, saveWanSettings, wanOverview, wanSeries, wanSummary } from '../wan.js';

export const networkRouter = express.Router();

// ---------- Devices ----------

const RULES = {
  hostname: string('Hostname', 200, 'Bitte einen Hostnamen angeben'), ip: ip('IP-Adresse'), mac: mac('MAC-Adresse'), vlan: int('Die VLAN-ID', 0, 4094),
  kind: string('Typ'), ports: string('Offene Ports', 2000), location: string('Standort'), notes, inventory_id: inventoryId,
  snmp_community: string('Community'), notify: flag, may_be_off: flag,
};
// the others are checked in validate
const FIELDS = [...Object.keys(RULES), 'switch_device', 'switch_port', 'plan_id', 'monitor', 'snmp_profile', 'snmp_version', 'limits', 'maintenance'];
const MONITORS = ['none', 'ping', 'snmp', 'unifi'];
const LIMITS = { cpu: 100, mem: 100, temp: 120, toner: 100 };
// what a check has found out; gone when the device is monitored differently from now on
const FRESH = { status: 'unknown', latency: null, last_error: null, last_change: null, alert_state: null };
const PHYSICAL = new Set([6, 62, 117, 71]);

// Where SNMP asks a device. Its own community goes to this address only, unless an admin wants it: whoever may edit the
// network must not be able to have a stored password sent to a computer of their own.
const addressOf = (d) => String(d.ip || d.hostname || '').trim().toLowerCase();
const ASK_COMMUNITY = 'Für die neue Adresse bitte die Community noch einmal eingeben';

// the network plan set by hand; empty = found out by the plan
function checkPlan(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!planById(value)) throw new HttpError(400, 'Diesen Netzplan gibt es nicht mehr');
  return Number(value);
}

function validate(v, id) {
  validateSwitchPort(v, id);
  const current = id ? db.prepare('SELECT * FROM net_devices WHERE id = ?').get(id) : null;
  if (id && !current) throw new HttpError(404, 'Gerät nicht gefunden');
  check(v, RULES, current);
  if ('monitor' in v && v.monitor !== null && !MONITORS.includes(v.monitor)) throw new HttpError(400, 'Ungültige Überwachungsart');
  // UniFi finds a device by its MAC address
  const monitor = 'monitor' in v ? v.monitor : current?.monitor;
  if (monitor === 'unifi') {
    const own = current ? `„${v.hostname || current.hostname}“: ` : '';
    if (!normalizeMac('mac' in v ? v.mac : current?.mac)) throw new HttpError(400, `${own}Für den Status aus UniFi fehlt eine gültige MAC-Adresse`);
    if (current?.monitor !== 'unifi' && !unifiReady()) throw new HttpError(400, 'UniFi ist noch nicht eingerichtet (Einstellungen → UniFi)');
  }
  if (v.snmp_version && !['1', '2c'].includes(String(v.snmp_version))) throw new HttpError(400, 'Ungültige SNMP-Version');
  if ('plan_id' in v) v.plan_id = checkPlan(v.plan_id);
  if (v.snmp_profile) {
    v.snmp_profile = Number(v.snmp_profile);
    if (!db.prepare('SELECT 1 FROM snmp_profiles WHERE id = ?').get(v.snmp_profile)) throw new HttpError(400, 'Diesen SNMP-Zugang gibt es nicht mehr');
  }
  // the stored community is never sent to the browser, so an empty field means "keep it"
  if (current && 'snmp_community' in v && !v.snmp_community) delete v.snmp_community;
  if (current?.snmp_community && !v.snmp_community && !isAdmin()) {
    const next = { ...current, ...v };
    if (addressOf(next) !== addressOf(current)) {
      if (next.monitor === 'snmp' && !next.snmp_profile) throw new HttpError(400, ASK_COMMUNITY);
      v.snmp_community = null;
    }
  }
  if ('maintenance' in v) v.maintenance = normalizeWindows(v.maintenance);
  if ('limits' in v) {
    const own = typeof v.limits === 'string' ? parseJson(v.limits, {}) : v.limits || {};
    const out = {};
    for (const [k, max] of Object.entries(LIMITS)) {
      if (own[k] === null || own[k] === undefined || own[k] === '') continue;
      const n = Number(own[k]);
      if (!Number.isFinite(n) || n < 0 || n > max) throw new HttpError(400, `Grenzwerte müssen zwischen 0 und ${max} liegen`);
      out[k] = Math.round(n);
    }
    v.limits = Object.keys(out).length ? JSON.stringify(out) : null;
  }
  const changed = (k) => k in v && String(v[k] ?? '') !== String(current?.[k] ?? '');
  const target = changed('ip') || changed('monitor') || (!(v.ip ?? current?.ip) && changed('hostname')) || (monitor === 'unifi' && changed('mac'));
  if (!current || target) Object.assign(v, FRESH, { snmp_info: null, snmp_ports: null });
  else if (['snmp_profile', 'snmp_community', 'snmp_version'].some(changed)) Object.assign(v, FRESH);
}

function summary(d, groups = groupsOf(d.id)) {
  const { snmp_community: community, snmp_ports: portsJson, snmp_info: infoJson, alert_state: state, ...rest } = d;
  const info = parseJson(infoJson, null);
  const ports = parseJson(portsJson, {}).ports || [];
  const physical = ports.filter((p) => PHYSICAL.has(p.type));
  return {
    ...rest,
    ...maintenanceInfo(d),
    groups,
    limits: parseJson(d.limits, {}),
    port_watch: parseJson(d.port_watch, []),
    has_community: !!community,
    // down because something in front of it is down: that one was reported, this one stayed quiet
    behind: d.status === 'down' ? parseJson(state, {}).outage?.behind || null : null,
    // ink and paper change slowly, so the last values are worth showing while the printer is off
    printer: d.monitor === 'snmp' && info?.printer ? { ...info.printer, ts: parseJson(portsJson, {}).ts ?? null } : null,
    // values of a device that stopped answering SNMP would be out of date
    live: info && d.monitor === 'snmp' && d.status === 'up' ? {
      cpu: info.cpu ?? null,
      mem: info.memTotal ? (info.memUsed / info.memTotal) * 100 : null,
      temp: info.temps?.length ? Math.max(...info.temps.map((t) => t.value)) : null,
      uptime: info.uptime ?? null,
      portsUp: physical.filter((p) => p.oper === 'up').length,
      ports: physical.length,
    } : null,
  };
}

networkRouter.get('/net-devices', (req, res) => {
  const day = dayOverview();
  const groups = groupsByDevice();
  res.json(db.prepare('SELECT * FROM net_devices ORDER BY hostname COLLATE NOCASE').all()
    .map((d) => ({ ...summary(d, groups.get(d.id) || []), ...(isWatched(d) ? day(d.id) : { buckets: null, uptime: null }) })));
});

function detail(id) {
  const d = db.prepare('SELECT * FROM net_devices WHERE id = ?').get(Number(id));
  if (!d) throw new HttpError(404, 'Gerät nicht gefunden');
  const info = parseJson(d.snmp_info, null);
  if (info) { delete info.ticks; delete info.sysUptime; delete info.hrUptime; delete info.printer; }
  const profile = d.snmp_profile ? db.prepare('SELECT name, version FROM snmp_profiles WHERE id = ?').get(d.snmp_profile) : null;
  const own = `"${d.hostname}"`;
  return {
    ...summary(d),
    group_names: groupNames(d.id),
    info,
    ports_list: (parseJson(d.snmp_ports, {}).ports || []).map((p) => ({ ...p, physical: PHYSICAL.has(p.type) })),
    access: d.monitor === 'snmp' ? { name: profile?.name || null, version: profile?.version || d.snmp_version || '2c' } : null,
    // what UniFi last told about it (model, where it is connected); from the cache, so it costs no request
    unifi: d.monitor === 'unifi' ? unifiAbout(d.mac) : null,
    effective_limits: Object.fromEntries(Object.keys(LIMITS).map((k) => [k, limitOf(d, k)])),
    // older alerts don't name their device yet, but start with it in quotes
    alerts: db.prepare(`SELECT id, ts, level, message FROM alerts WHERE ref = @ref
      OR (ref IS NULL AND source = 'Netzwerk' AND SUBSTR(message, 1, LENGTH(@own)) = @own) ORDER BY ts DESC LIMIT 20`)
      .all({ ref: `netdevice:${d.id}`, own }),
  };
}

const checkSoon = (row, opts) => { if (isWatched(row)) checkNetDevice(row, opts).catch((e) => console.error('Netzwerk:', e.message)); };

// ---------- Devices from UniFi ----------
// before /net-devices/:id, which would take "unifi" for an id

networkRouter.get('/net-devices/unifi/ready', (req, res) => res.json({ configured: unifiImportReady() }));
networkRouter.get('/net-devices/unifi', ah(async (req, res) => res.json(await unifiImportList())));
networkRouter.get('/net-devices/unifi/import', (req, res) => res.json(unifiImportStatus()));

// one device of an import, validated like one saved in the form
function saveImported(action, id, values) {
  const v = pick(values, FIELDS);
  validate(v, id);
  const row = action === 'update' ? update('net_devices', id, v) : insert('net_devices', v);
  checkSoon(row);
  return row;
}

networkRouter.post('/net-devices/unifi/import', (req, res) => res.json(startUnifiImport(req.body || {}, saveImported)));

networkRouter.get('/net-devices/:id', (req, res) => res.json(detail(req.params.id)));

networkRouter.post('/net-devices', (req, res) => {
  const v = pick(req.body, FIELDS);
  validate(v, null);
  const groups = checkGroups(req.body?.groups);
  const row = insert('net_devices', v);
  if (groups.length) setDeviceGroups(row.id, groups);
  checkSoon(row);
  res.json(summary(row));
});

networkRouter.put('/net-devices/:id', (req, res) => {
  const id = Number(req.params.id);
  const v = pick(req.body, FIELDS);
  validate(v, id);
  const groups = req.body?.groups === undefined ? null : checkGroups(req.body.groups);
  const row = update('net_devices', id, v);
  if (groups) setDeviceGroups(id, groups);
  checkSoon(row);
  res.json(summary(row));
});

networkRouter.delete('/net-devices/:id', (req, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM net_devices WHERE id = ?').run(id);
  dropLinksOf(`dev:${id}`);
  res.json({ ok: true });
});

// several devices at once: delete them, check them now, put them into a notification group, or give them all the same values
const BULK_FIELDS = ['kind', 'location', 'monitor', 'snmp_profile', 'notify', 'may_be_off', 'plan_id'];

networkRouter.post('/net-devices/bulk', (req, res) => {
  const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) throw new HttpError(400, 'Keine Geräte ausgewählt');
  if (ids.length > 2000) throw new HttpError(400, 'Zu viele Geräte auf einmal');
  const one = db.prepare('SELECT * FROM net_devices WHERE id = ?');
  const rows = ids.map((id) => one.get(id)).filter(Boolean);
  const action = req.body?.action;
  if (action === 'delete') {
    const del = db.prepare('DELETE FROM net_devices WHERE id = ?');
    db.transaction(() => { for (const r of rows) { del.run(r.id); dropLinksOf(`dev:${r.id}`); } })();
    return res.json({ count: rows.length });
  }
  if (action === 'check') {
    const list = rows.filter(isWatched);
    list.forEach((r) => checkSoon(r, { fresh: true }));
    return res.json({ count: list.length });
  }
  if (action === 'group') return res.json({ count: moveDevices(req.body.group, rows.map((r) => r.id), req.body.on !== false) });
  if (action !== 'set') throw new HttpError(400, 'Unbekannte Aktion');
  const values = pick(req.body?.values, BULK_FIELDS);
  if (!Object.keys(values).length) throw new HttpError(400, 'Nichts zu ändern');
  // a SNMP access only goes with SNMP monitoring; "own community" keeps what each device has
  if ('snmp_profile' in values && values.monitor !== 'snmp') throw new HttpError(400, 'Ein SNMP-Zugang gehört zur Überwachung „Ping und SNMP“');
  if (values.snmp_profile === '' || values.snmp_profile === null) delete values.snmp_profile;
  const saved = db.transaction(() => rows.map((r) => {
    const v = { ...values };
    validate(v, r.id);
    return update('net_devices', r.id, v);
  }))();
  if ('monitor' in values || 'snmp_profile' in values) saved.forEach((r) => checkSoon(r));
  res.json({ count: saved.length });
});

networkRouter.post('/net-devices/:id/check', ah(async (req, res) => {
  const d = detail(req.params.id);
  if (!d.monitor || d.monitor === 'none') throw new HttpError(400, 'Für dieses Gerät ist keine Überwachung eingerichtet');
  await checkNetDevice(d, { fresh: true });
  res.json(detail(d.id));
}));

networkRouter.put('/net-devices/:id/port-watch', (req, res) => {
  const d = detail(req.params.id);
  const name = String(req.body?.port ?? '');
  const on = !!req.body?.on;
  if (on && !d.ports_list.some((p) => p.name === name)) throw new HttpError(400, 'Diesen Port gibt es am Gerät nicht');
  const list = d.port_watch.filter((p) => p !== name);
  if (on) list.push(name);
  db.prepare('UPDATE net_devices SET port_watch = ? WHERE id = ?').run(list.length ? JSON.stringify(list) : null, d.id);
  res.json({ port_watch: list });
});

networkRouter.get('/net-devices/:id/stats', (req, res) => {
  const d = detail(req.params.id);
  const range = ownKey(RANGES, req.query.range) ? req.query.range : 'day';
  res.json({ series: metricSeries(d.id, range), uptime: uptimeOf(d.id) });
});

networkRouter.get('/net-devices/:id/ports/:port/traffic', (req, res) => {
  const range = ownKey(RANGES, req.query.range) ? req.query.range : 'day';
  res.json(trafficSeries(Number(req.params.id), Number(req.params.port), range));
});

// tries SNMP with the values of the form before they are saved
networkRouter.post('/snmp-test', ah(async (req, res) => {
  const b = req.body || {};
  const host = String(b.ip || b.hostname || '').trim();
  if (!/^[\w.\-:]+$/.test(host)) throw new HttpError(400, 'Bitte zuerst eine IP-Adresse oder einen Hostnamen eintragen');
  const stored = b.id ? db.prepare('SELECT ip, hostname, snmp_community FROM net_devices WHERE id = ?').get(Number(b.id)) : null;
  const elsewhere = stored?.snmp_community && !isAdmin() && host.toLowerCase() !== addressOf(stored);
  if (elsewhere && !b.profile && !b.snmp_profile && !b.snmp_community) throw new HttpError(400, ASK_COMMUNITY);
  const access = b.profile ? mergeProfile(b.profile) : accessOf({
    snmp_profile: Number(b.snmp_profile) || null, snmp_version: b.snmp_version, snmp_community: b.snmp_community || (elsewhere ? null : stored?.snmp_community),
  });
  try {
    const r = await pollSnmp(host, access);
    const ports = r.ports.ports.filter((p) => PHYSICAL.has(p.type));
    res.json({
      ok: true, name: r.system.name, descr: r.system.descr, latency: r.latency, ports: ports.length,
      values: [
        (r.system.cpu !== null || r.system.ticks) && 'CPU', r.system.memTotal && 'RAM',
        r.system.temps.length && 'Temperatur', r.system.fans.length && 'Lüfter',
        r.printer?.supplies.length && 'Toner oder Tinte', r.printer?.trays.length && 'Papierfächer', r.printer?.pages != null && 'Seitenzähler',
      ].filter(Boolean),
    });
  } catch (e) {
    res.json({ ok: false, error: snmpError(e, access) });
  }
}));

// ---------- SNMP access profiles ----------

const PROFILE_FIELDS = ['name', 'version', 'port', 'community', 'username', 'auth_protocol', 'auth_key', 'priv_protocol', 'priv_key'];
const SECRETS = ['community', 'auth_key', 'priv_key'];

const profileRow = (p) => {
  const { community, auth_key: authKey, priv_key: privKey, ...rest } = p;
  return {
    ...rest,
    has_community: !!community,
    has_auth_key: !!authKey,
    has_priv_key: !!privKey,
    devices: db.prepare('SELECT COUNT(*) AS n FROM net_devices WHERE snmp_profile = ?').get(p.id).n,
  };
};

// form values on top of what is stored; secrets left empty keep their value
function mergeProfile(body) {
  const old = body.id ? db.prepare('SELECT * FROM snmp_profiles WHERE id = ?').get(Number(body.id)) : null;
  if (body.id && !old) throw new HttpError(404, 'Diesen SNMP-Zugang gibt es nicht mehr');
  const v = { ...Object.fromEntries(PROFILE_FIELDS.map((k) => [k, old?.[k] ?? null])), ...pick(body, PROFILE_FIELDS) };
  for (const k of SECRETS) v[k] = v[k] ? String(v[k]) : old?.[k] ?? null;
  v.name = text(v.name, 60);
  v.version = ['1', '2c', '3'].includes(String(v.version)) ? String(v.version) : '2c';
  v.port = Number(v.port) || 161;
  if (!Number.isInteger(v.port) || v.port < 1 || v.port > 65535) throw new HttpError(400, 'Ungültiger Port');
  if (v.version !== '3') {
    Object.assign(v, { username: null, auth_protocol: null, auth_key: null, priv_protocol: null, priv_key: null });
    if (!v.community) throw new HttpError(400, 'Bitte die Community angeben');
    return v;
  }
  v.community = null;
  v.username = text(v.username, 64);
  if (!v.username) throw new HttpError(400, 'Bitte den Benutzernamen angeben');
  if (!AUTH_PROTOCOLS.includes(v.auth_protocol)) v.auth_protocol = null;
  if (!v.auth_protocol || !PRIV_PROTOCOLS.includes(v.priv_protocol)) v.priv_protocol = null;
  if (!v.auth_protocol) v.auth_key = null;
  if (!v.priv_protocol) v.priv_key = null;
  // SNMPv3 itself requires 8 characters (RFC 3414)
  if (v.auth_protocol && (v.auth_key || '').length < 8) throw new HttpError(400, 'Das Anmelde-Passwort braucht mindestens 8 Zeichen');
  if (v.priv_protocol && (v.priv_key || '').length < 8) throw new HttpError(400, 'Das Verschlüsselungs-Passwort braucht mindestens 8 Zeichen');
  return v;
}

networkRouter.get('/snmp-profiles', (req, res) => res.json(db.prepare('SELECT * FROM snmp_profiles ORDER BY name COLLATE NOCASE').all().map(profileRow)));

networkRouter.post('/snmp-profiles', (req, res) => {
  const v = mergeProfile({ ...req.body, id: undefined });
  if (!v.name) throw new HttpError(400, 'Bitte einen Namen angeben');
  res.json(profileRow(insert('snmp_profiles', v)));
});

networkRouter.put('/snmp-profiles/:id', (req, res) => {
  const id = Number(req.params.id);
  const v = mergeProfile({ ...req.body, id });
  if (!v.name) throw new HttpError(400, 'Bitte einen Namen angeben');
  const row = update('snmp_profiles', id, v);
  for (const d of db.prepare("SELECT id, monitor FROM net_devices WHERE snmp_profile = ? AND monitor = 'snmp'").all(id)) checkSoon(d);
  res.json(profileRow(row));
});

networkRouter.delete('/snmp-profiles/:id', (req, res) => {
  const id = Number(req.params.id);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM net_devices WHERE snmp_profile = ?').get(id);
  if (n) throw new HttpError(409, `Der Zugang wird noch von ${n} ${n === 1 ? 'Gerät' : 'Geräten'} benutzt`);
  db.prepare('DELETE FROM snmp_profiles WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ---------- New devices on the network ----------

networkRouter.get('/net-neighbors', (req, res) => {
  res.json({ status: neighborStatus(), available: neighborSources().length > 0, items: listNeighbors() });
});

networkRouter.post('/net-neighbors/scan', ah(async (req, res) => {
  await scanNeighbors();
  res.json({ status: neighborStatus(), available: neighborSources().length > 0, items: listNeighbors() });
}));

networkRouter.post('/net-neighbors/ignore', (req, res) => {
  ignoreNeighbors(req.body?.macs, req.body?.ignored !== false);
  res.json({ ok: true });
});

// ---------- Tools ----------

networkRouter.post('/tools/traceroute', ah(async (req, res) => res.json(await traceroute(req.body?.host, req.body?.hops))));
networkRouter.post('/tools/dns', ah(async (req, res) => res.json(await dnsLookup(req.body?.name, req.body?.type, req.body?.server))));
networkRouter.get('/tools/dns-types', (req, res) => res.json(DNS_TYPES));
networkRouter.post('/tools/tcp', ah(async (req, res) => res.json(await tcpTest(req.body?.host, req.body?.port))));
networkRouter.post('/net-devices/:id/wake', ah(async (req, res) => {
  const d = db.prepare('SELECT id, hostname, ip, mac FROM net_devices WHERE id = ?').get(Number(req.params.id));
  if (!d) throw new HttpError(404, 'Gerät nicht gefunden');
  res.json(await wake(d));
}));
networkRouter.get('/rack-live', (req, res) => res.json(rackLive()));

// ---------- Internet line ----------

networkRouter.get('/wan', (req, res) => res.json(wanOverview()));
networkRouter.get('/wan/series', (req, res) => res.json(wanSeries(WAN_RANGES.includes(req.query.range) ? req.query.range : 'day')));
networkRouter.put('/wan/settings', (req, res) => res.json(saveWanSettings(req.body)));
networkRouter.post('/wan/check', ah(async (req, res) => { await checkWan(); res.json(wanOverview()); }));
networkRouter.post('/wan/speedtest', ah(async (req, res) => res.json(await runSpeedTest())));
networkRouter.delete('/wan/speedtest', (req, res) => {
  db.prepare('DELETE FROM wan_speed').run();
  res.json({ ok: true });
});

// ---------- IP addresses ----------

networkRouter.get('/subnets/free', ah(async (req, res) => res.json(await freeAddresses())));

networkRouter.get('/subnets/check-ip', ah(async (req, res) => {
  res.json(await checkAddress(String(req.query.ip || ''), Number(req.query.id) || null, req.query.mac ? String(req.query.mac) : null));
}));

networkRouter.get('/subnets/:id/addresses', ah(async (req, res) => {
  const s = db.prepare('SELECT * FROM subnets WHERE id = ?').get(Number(req.params.id));
  if (!s) throw new HttpError(404, 'Subnetz nicht gefunden');
  res.json(await subnetAddresses(s));
}));

// ---------- Network plan ----------

// ?plan=<id> one plan, ?plan=all (or nothing) all of them
networkRouter.get('/net-plan', ah(async (req, res) => {
  const { unifi, ...extra } = await unifiPlan();
  res.json({ ...planView(await buildPlan({ wan: wanSummary(), ...extra }), req.query.plan ?? 'all'), unifi: unifi || null });
}));

networkRouter.get('/net-plans', (req, res) => res.json(planList()));
// what the browser may know of a plan (not the controller's key)
const shown = ({ id, name, main, unifi }) => ({ id, name, main, unifi: !!unifi });
networkRouter.post('/net-plans', (req, res) => res.json(shown(createPlan(req.body || {}))));
networkRouter.put('/net-plans/:id', (req, res) => res.json(shown(updatePlan(req.params.id, req.body || {}))));
networkRouter.delete('/net-plans/:id', (req, res) => {
  const p = planById(req.params.id);
  // the plan of a controller takes its connection with it, which is an admin's business
  if (p?.unifi && !isAdmin()) throw new HttpError(403, 'Der Netzplan einer UniFi-Anbindung kann nur von einem Admin gelöscht werden');
  deletePlan(req.params.id);
  forgetController(req.params.id);
  res.json(planList());
});

networkRouter.put('/net-plan/positions', (req, res) => res.json({ pos: savePositions(req.body) }));

const linkRow = (id) => {
  const row = db.prepare('SELECT * FROM net_links WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, 'Verbindung nicht gefunden');
  return row;
};

networkRouter.post('/net-links', (req, res) => {
  const v = linkValues(req.body || {});
  // one entry per pair: drawing a connection again changes the one that is there
  const same = db.prepare('SELECT id FROM net_links WHERE (a = @a AND b = @b) OR (a = @b AND b = @a)').all(v);
  if (same.length) {
    db.prepare('DELETE FROM net_links WHERE id IN (' + same.map((x) => Number(x.id)).join(',') + ')').run();
  }
  if (db.prepare('SELECT COUNT(*) AS n FROM net_links').get().n >= 5000) throw new HttpError(400, 'Zu viele Verbindungen');
  res.json(insert('net_links', v));
});

networkRouter.put('/net-links/:id', (req, res) => {
  const id = Number(req.params.id);
  res.json(update('net_links', id, linkValues(req.body || {}, linkRow(id))));
});

networkRouter.delete('/net-links/:id', (req, res) => {
  db.prepare('DELETE FROM net_links WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- Ping tool and network scan ----------

networkRouter.post('/ping', ah(async (req, res) => res.json(await pingHost(req.body?.host, req.body?.count))));

networkRouter.post('/scan', (req, res) => {
  const b = req.body || {};
  const access = accessOf({ snmp_profile: Number(b.profile) || null, snmp_version: b.version, snmp_community: b.community });
  res.json(startScan({ cidr: b.cidr, access, useSnmp: b.snmp !== false }));
});

networkRouter.get('/scan', (req, res) => res.json(scanStatus()));
