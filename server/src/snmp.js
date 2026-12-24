import snmp from 'net-snmp';
import { db } from './db.js';
import { PRT, printerInfo } from './printer.js';

const SYS = {
  descr: '1.3.6.1.2.1.1.1.0',
  objectId: '1.3.6.1.2.1.1.2.0',
  uptime: '1.3.6.1.2.1.1.3.0',
  contact: '1.3.6.1.2.1.1.4.0',
  name: '1.3.6.1.2.1.1.5.0',
  location: '1.3.6.1.2.1.1.6.0',
};
const IF_TABLE = '1.3.6.1.2.1.2.2';
const IFX_TABLE = '1.3.6.1.2.1.31.1.1';
// time since the last boot; sysUpTime only says how long the SNMP service has been running
const HR_UPTIME = '1.3.6.1.2.1.25.1.1.0';
const HR_PROCESSOR_LOAD = '1.3.6.1.2.1.25.3.3.1.2';
const HR_STORAGE = '1.3.6.1.2.1.25.2.3';
const HR_STORAGE_RAM = '1.3.6.1.2.1.25.2.1.2';
// UCD-SNMP-MIB, which net-snmp on Linux answers (UniFi, OpenWrt, NAS); memory in kB, CPU as raw tick counters
const UCD_MEM = {
  total: '1.3.6.1.4.1.2021.4.5.0',
  free: '1.3.6.1.4.1.2021.4.6.0',
  buffer: '1.3.6.1.4.1.2021.4.14.0',
  cached: '1.3.6.1.4.1.2021.4.15.0',
  available: '1.3.6.1.4.1.2021.4.27.0',
};
const UCD_CPU = {
  user: '1.3.6.1.4.1.2021.11.50.0',
  nice: '1.3.6.1.4.1.2021.11.51.0',
  system: '1.3.6.1.4.1.2021.11.52.0',
  idle: '1.3.6.1.4.1.2021.11.53.0',
  wait: '1.3.6.1.4.1.2021.11.54.0',
};
const LM_TEMP = '1.3.6.1.4.1.2021.13.16.2.1';
const LM_FAN = '1.3.6.1.4.1.2021.13.16.3.1';
const ENTITY_SENSOR = '1.3.6.1.2.1.99.1.1.1';
const ENTITY_NAME = '1.3.6.1.2.1.47.1.1.1.1.7';
const ENTITY_DESCR = '1.3.6.1.2.1.47.1.1.1.1.2';
const ARP_MAC = '1.3.6.1.2.1.4.22.1.2';
const ARP_TYPE = '1.3.6.1.2.1.4.22.1.4';
const NEIGH_MAC = '1.3.6.1.2.1.4.35.1.4';

export const AUTH_PROTOCOLS = ['sha', 'sha224', 'sha256', 'sha384', 'sha512', 'md5'];
// no DES: the OpenSSL of current Node versions refuses it
export const PRIV_PROTOCOLS = ['aes', 'aes256b', 'aes256r'];

export function accessOf(d) {
  const p = d.snmp_profile ? db.prepare('SELECT * FROM snmp_profiles WHERE id = ?').get(d.snmp_profile) : null;
  return p || { version: d.snmp_version === '1' ? '1' : '2c', community: d.snmp_community || 'public', port: 161 };
}

function v3User(a) {
  const auth = a.auth_protocol && a.auth_key;
  const priv = auth && a.priv_protocol && a.priv_key;
  return {
    name: a.username || '',
    level: priv ? snmp.SecurityLevel.authPriv : auth ? snmp.SecurityLevel.authNoPriv : snmp.SecurityLevel.noAuthNoPriv,
    ...(auth ? { authProtocol: snmp.AuthProtocols[a.auth_protocol], authKey: a.auth_key } : {}),
    ...(priv ? { privProtocol: snmp.PrivProtocols[a.priv_protocol], privKey: a.priv_key } : {}),
  };
}

export function openSession(host, access, { timeout = 2000, retries = 1 } = {}) {
  const options = { port: access.port || 161, timeout, retries };
  const s = access.version === '3'
    ? snmp.createV3Session(host, v3User(access), { ...options, version: snmp.Version3 })
    : snmp.createSession(host, access.community || 'public', { ...options, version: access.version === '1' ? snmp.Version1 : snmp.Version2c });
  // Without a listener an "error" for a reply net-snmp can't parse would end the whole process; the request simply
  // times out.
  s.on('error', () => {});
  return s;
}

export function snmpError(e, access = {}) {
  const t = String(e?.message || e || '');
  if (/unknown user/i.test(t)) return 'Der Benutzername ist am Gerät nicht bekannt';
  if (/wrong digest/i.test(t)) return 'Das Anmelde-Passwort oder sein Verfahren stimmt nicht, oder das Gerät verlangt Verschlüsselung';
  if (/decrypt/i.test(t)) return 'Das Passwort oder das Verfahren der Verschlüsselung stimmt nicht';
  if (/unsupported security/i.test(t)) return 'Das Gerät verlangt eine andere Sicherheitsstufe, z. B. mit Verschlüsselung';
  if (/time window/i.test(t)) return 'Das Gerät lehnt den Zeitstempel ab. Meist hilft es, den SNMP-Dienst am Gerät neu zu starten';
  if (/ENOTFOUND|EAI_AGAIN/.test(t)) return 'Der Hostname konnte nicht aufgelöst werden';
  if (/ECONNREFUSED/.test(t)) return 'Das Gerät nimmt auf diesem Port kein SNMP an';
  if (/timed? ?out/i.test(t)) {
    return access.version === '3'
      ? 'Keine Antwort. Ist SNMPv3 am Gerät eingeschaltet und stimmen beide Passwörter und Verfahren?'
      : 'Keine Antwort. Ist SNMP am Gerät eingeschaltet und stimmt die Community?';
  }
  return t || 'Unbekannter Fehler';
}

const str = (v) => (Buffer.isBuffer(v) ? v.toString('utf8').replace(/\0+$/, '').trim() : v === undefined || v === null ? null : String(v));
// Counter64 arrives as a big-endian Buffer
const num = (v) => {
  if (Buffer.isBuffer(v)) {
    let n = 0n;
    for (const b of v) n = (n << 8n) | BigInt(b);
    return Number(n);
  }
  return typeof v === 'number' ? v : v === undefined || v === null ? null : Number(v);
};
const mac = (v) => (Buffer.isBuffer(v) && v.length === 6 ? [...v].map((b) => b.toString(16).padStart(2, '0')).join(':') : null);

function get(s, oids) {
  return new Promise((resolve, reject) => {
    s.get(oids, (err, vbs) => {
      if (err) return reject(err);
      const out = {};
      vbs.forEach((vb, i) => { out[oids[i]] = snmp.isVarbindError(vb) ? null : vb.value; });
      resolve(out);
    });
  });
}

// SNMPv1 fails the whole request for one unknown value, so ask one by one then
async function getSome(s, names) {
  const oids = Object.values(names);
  let r = await get(s, oids).catch((e) => (e instanceof snmp.RequestFailedError ? null : {}));
  if (!r) {
    r = {};
    for (const o of oids) Object.assign(r, await get(s, [o]).catch(() => ({})));
  }
  return Object.fromEntries(Object.entries(names).map(([k, o]) => [k, num(r[o])]));
}

function after(a, b) {
  const x = a.split('.');
  const y = b.split('.');
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return Number(x[i]) > Number(y[i]);
  return x.length > y.length;
}

// Some devices answer "what comes next" with the same or an earlier entry, so the walk ends when it makes no progress.
const MAX_VALUES = 20000;
function walk(s, oid, onValue) {
  return new Promise((resolve) => {
    let last = oid;
    let n = 0;
    s.subtree(oid, 20, (vbs) => {
      for (const vb of vbs) {
        if (!after(vb.oid, last) || ++n > MAX_VALUES) return true;
        last = vb.oid;
        if (!snmp.isVarbindError(vb)) onValue(vb.oid.slice(oid.length + 1), vb.value);
      }
      return false;
    }, resolve);
  });
}

// { index: { column: value } }, empty when the device stopped answering halfway
async function table(s, oid) {
  const rows = {};
  const err = await walk(s, `${oid}.1`, (rest, value) => {
    const dot = rest.indexOf('.');
    if (dot > 0) (rows[rest.slice(dot + 1)] ||= {})[rest.slice(0, dot)] = value;
  });
  return err ? {} : rows;
}

async function column(s, oid) {
  const out = new Map();
  await walk(s, oid, (index, value) => out.set(index, value));
  return out;
}

export async function systemInfo(s) {
  const r = await get(s, Object.values(SYS));
  return {
    name: str(r[SYS.name]),
    descr: str(r[SYS.descr]),
    objectId: r[SYS.objectId] ? String(r[SYS.objectId]) : null,
    uptime: num(r[SYS.uptime]),
    contact: str(r[SYS.contact]),
    location: str(r[SYS.location]),
  };
}

const STATUS = { 1: 'up', 2: 'down', 3: 'testing', 5: 'dormant', 6: 'notPresent', 7: 'lowerLayerDown' };

async function interfaces(s, previous, now) {
  const [base, ext] = await Promise.all([table(s, IF_TABLE), table(s, IFX_TABLE)]);
  const prev = new Map((previous?.ports || []).map((p) => [p.index, p]));
  const dt = previous?.ts ? (now - previous.ts) / 1000 : 0;
  // a counter that went backwards was reset or ran over
  const rate = (cur, old) => (dt > 0 && cur !== null && old !== null && old !== undefined && cur >= old ? Math.round(((cur - old) * 8) / dt) : null);

  return Object.entries(base).map(([idx, row]) => {
    const x = ext[idx] || {};
    const index = Number(idx);
    const inOctets = num(x[6]) ?? num(row[10]);
    const outOctets = num(x[10]) ?? num(row[16]);
    const highSpeed = num(x[15]);
    const p = prev.get(index);
    return {
      index,
      name: str(x[1]) || str(row[2]) || `if${index}`,
      descr: str(row[2]),
      alias: str(x[18]) || null,
      type: num(row[3]),
      mac: mac(row[6]),
      speed: highSpeed ? highSpeed * 1e6 : num(row[5]),
      admin: STATUS[num(row[7])] || 'unknown',
      oper: STATUS[num(row[8])] || 'unknown',
      lastChange: num(row[9]),
      inOctets,
      outOctets,
      inErrors: num(row[14]),
      outErrors: num(row[20]),
      inRate: rate(inOctets, p?.inOctets),
      outRate: rate(outOctets, p?.outOctets),
    };
  }).sort((a, b) => a.index - b.index);
}

// 32 bit counters, they run over after some months
function cpuFromTicks(now, before) {
  if (!before) return null;
  const d = (k) => ((now[k] ?? 0) - (before[k] ?? 0) + 2 ** 32) % 2 ** 32;
  const idle = d('idle') + d('wait');
  const total = idle + d('user') + d('nice') + d('system');
  return total > 0 ? Math.round((1 - idle / total) * 100) : null;
}

// both counters below the last reading: they started over, so the device was rebooted
const ticksRestarted = (now, before) => !!before && now.idle !== null && now.idle < before.idle && now.user < before.user;

async function resources(s, previous) {
  const [loads, storage, ucdMem, ticks] = await Promise.all([
    column(s, HR_PROCESSOR_LOAD), table(s, HR_STORAGE), getSome(s, UCD_MEM), getSome(s, UCD_CPU),
  ]);
  const before = previous?.ticks;
  const rebooted = ticksRestarted(ticks, before);
  const values = [...loads.values()].map(num).filter((v) => v !== null);
  const hasTicks = ticks.idle !== null;
  const out = {
    cpu: values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length)
      : hasTicks && !rebooted ? cpuFromTicks(ticks, before) : null,
    memTotal: null,
    memUsed: null,
    ticks: hasTicks ? ticks : undefined,
    ticksRestarted: hasTicks && before ? rebooted : null,
  };
  // UCD first: the RAM row of HOST-RESOURCES counts the file cache as used on Linux
  const m = ucdMem;
  if (m.total > 0 && m.free !== null) {
    const free = m.available > 0 ? m.available : m.free + (m.buffer || 0) + (m.cached || 0);
    out.memTotal = m.total * 1024;
    out.memUsed = Math.max(0, m.total - free) * 1024;
  } else {
    const ram = Object.values(storage).find((r) => String(r[2]) === HR_STORAGE_RAM);
    const unit = ram ? num(ram[4]) : 0;
    if (ram && unit) {
      out.memTotal = num(ram[5]) * unit;
      out.memUsed = num(ram[6]) * unit;
    }
  }
  return out;
}

// unused sensors report 0
async function sensors(s) {
  const [tNames, tValues, fNames, fValues, entity] = await Promise.all([
    column(s, `${LM_TEMP}.2`), column(s, `${LM_TEMP}.3`), column(s, `${LM_FAN}.2`), column(s, `${LM_FAN}.3`), table(s, ENTITY_SENSOR.replace(/\.1$/, '')),
  ]);
  const temps = [...tValues].map(([i, v]) => ({ name: str(tNames.get(i)) || `Sensor ${i}`, value: num(v) / 1000 }));
  const fans = [...fValues].map(([i, v]) => ({ name: str(fNames.get(i)) || `Lüfter ${i}`, value: num(v) }));
  const rows = Object.entries(entity);
  if (rows.length) {
    const [names, descr] = await Promise.all([column(s, ENTITY_NAME), column(s, ENTITY_DESCR)]);
    for (const [i, r] of rows) {
      const type = num(r[1]);
      if ((type !== 8 && type !== 10) || (num(r[5]) ?? 1) !== 1) continue;
      const value = (num(r[4]) * 10 ** (((num(r[2]) ?? 9) - 9) * 3)) / 10 ** (num(r[3]) ?? 0);
      (type === 8 ? temps : fans).push({ name: str(names.get(i)) || str(descr.get(i)) || `Sensor ${i}`, value });
    }
  }
  return {
    temps: temps.filter((t) => t.value > 0 && t.value < 150).map((t) => ({ ...t, value: Math.round(t.value * 10) / 10 })),
    fans: fans.filter((f) => f.value > 0).map((f) => ({ ...f, value: Math.round(f.value) })),
  };
}

async function readPrinter(s) {
  const [pages, supplies] = await Promise.all([column(s, PRT.pages), table(s, PRT.supplies)]);
  if (!pages.size && !Object.keys(supplies).length) return null;
  const [colorant, input, serial, status, errors] = await Promise.all([
    column(s, PRT.colorant), table(s, PRT.input), column(s, PRT.serial), column(s, PRT.status), column(s, PRT.errors),
  ]);
  return printerInfo({ supplies, colorant, input, pages, serial, status, errors });
}

export async function pollSnmp(host, access, previous = {}) {
  const s = openSession(host, access);
  const t0 = Date.now();
  try {
    const system = await systemInfo(s);
    const latency = Date.now() - t0;
    const now = Date.now();
    const [ports, res, sens, hr, printer] = await Promise.all([
      interfaces(s, previous.ports, now),
      resources(s, previous.info),
      sensors(s),
      getSome(s, { uptime: HR_UPTIME }),
      readPrinter(s).catch(() => null),
    ]);
    const { ticksRestarted: byTicks, ...values } = res;
    const info = { ...system, ...values, ...sens, sysUptime: system.uptime, hrUptime: hr.uptime };
    if (hr.uptime !== null) info.uptime = hr.uptime;
    info.printer = printer || previous.info?.printer || undefined;
    // Prefer proof of a real boot: the SNMP service alone restarts often, e.g. when UniFi applies settings.
    // Uptimes run over after 497 days, so a drop from near the top is none.
    const dropped = (cur, old) => cur !== null && old !== null && old !== undefined && cur < old && old < 4.2e9;
    const old = previous.info || {};
    const rebooted = hr.uptime !== null && old.hrUptime != null ? dropped(hr.uptime, old.hrUptime)
      : byTicks !== null ? byTicks
        : dropped(system.uptime, old.sysUptime ?? old.uptime);
    return { latency, system: info, ports: { ts: now, ports }, rebooted, printer };
  } finally {
    s.close();
  }
}

export async function probeSnmp(ip, access) {
  const s = openSession(ip, access, { timeout: 1200, retries: 0 });
  try {
    const info = await systemInfo(s);
    return { ...info, printer: (await column(s, PRT.pages)).size > 0 };
  } catch {
    return null;
  } finally {
    s.close();
  }
}

export async function readNeighbors(host, access) {
  const s = openSession(host, access);
  try {
    const [macs, types] = await Promise.all([column(s, ARP_MAC), column(s, ARP_TYPE)]);
    const out = [];
    for (const [i, v] of macs) {
      if (num(types.get(i)) === 2) continue; // 2 = invalid
      out.push({ ip: i.split('.').slice(-4).join('.'), mac: mac(v) });
    }
    if (!macs.size) {
      // newer table; the index is interface.type.length.address, type 1 = IPv4
      for (const [i, v] of await column(s, NEIGH_MAC)) {
        const p = i.split('.');
        if (p[1] === '1' && p[2] === '4') out.push({ ip: p.slice(3).join('.'), mac: mac(v) });
      }
    }
    return out.filter((n) => n.mac);
  } finally {
    s.close();
  }
}
