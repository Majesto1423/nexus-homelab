import { alert, alertSettings } from './monitor.js';
import { inMaintenance } from './maintenance.js';
import { nodeInMaintenance } from './pvemaint.js';
import { notifyBehind } from './notify.js';
import { FAULTS } from './printer.js';

// Decides what is reported about a network device after a check: thresholds, watched ports, restarts and SNMP
// that stopped answering. What has to be remembered until the next check is kept in net_devices.alert_state, so
// a restart of the portal neither repeats nor forgets an alert.

const HOLD = 5 * 60000; // a threshold has to be exceeded this long
const GAP = 3 * 60000; // after a longer pause between two checks the time starts over
const ERROR_WINDOW = 15 * 60000;
const ERROR_MIN = 10;

const METRICS = {
  cpu: { label: 'CPU-Auslastung', unit: ' %', setting: 'netCpu', back: 3 },
  mem: { label: 'RAM-Auslastung', unit: ' %', setting: 'netMem', back: 3 },
  temp: { label: 'Temperatur', unit: ' °C', setting: 'netTemp', back: 3 },
};

const SETTING = { ...Object.fromEntries(Object.entries(METRICS).map(([k, m]) => [k, m.setting])), toner: 'netToner' };

export function parseJson(json, fallback) {
  try { return (json && JSON.parse(json)) || fallback; } catch { return fallback; }
}

// threshold of a device: its own value, otherwise the global one; 0 = off
export function limitOf(d, key, settings = alertSettings()) {
  const own = parseJson(d.limits, {})[key];
  return Number(own ?? settings[SETTING[key]]) || 0;
}

const text = (v) => v.toLocaleString('de-DE', { maximumFractionDigits: 1 });
export const speedText = (s) => (s >= 1e9 ? `${text(s / 1e9)} Gbit/s` : `${text(s / 1e6)} Mbit/s`);

function checkLimits(d, state, sample, now, send, settings) {
  state.over ||= {};
  state.limit ||= {};
  if (!d.last_check || now - d.last_check > GAP) state.over = {};
  for (const [key, m] of Object.entries(METRICS)) {
    const limit = settings.deviceLimits === false ? 0 : limitOf(d, key, settings);
    const value = sample[key];
    if (!limit) {
      delete state.over[key];
      delete state.limit[key];
    } else if (value === null || value === undefined) {
      delete state.over[key];
    } else if (value >= limit) {
      state.over[key] ||= now;
      if (!state.limit[key] && now - state.over[key] >= HOLD && send('warning', `${m.label} seit 5 Minuten bei ${text(value)}${m.unit} (Grenze ${limit}${m.unit})`)) {
        state.limit[key] = 1;
      }
    } else {
      delete state.over[key];
      if (state.limit[key] && value < limit - m.back) {
        delete state.limit[key];
        send('ok', `${m.label} wieder bei ${text(value)}${m.unit}`);
      }
    }
  }
}

function checkPorts(d, state, ports, now, send) {
  const watched = parseJson(d.port_watch, []);
  const before = state.ports || {};
  state.ports = {};
  if (!ports?.length) { state.ports = before; return; }
  for (const name of watched) {
    const p = ports.find((x) => x.name === name);
    const up = p?.oper === 'up';
    const errors = p ? (p.inErrors || 0) + (p.outErrors || 0) : null;
    const label = `Port ${name}${p?.alias && p.alias !== name ? ` (${p.alias})` : ''}`;
    const s = before[name] || { up: false, speed: null, down: 0 };
    state.ports[name] = s;

    if (up) {
      if (s.lost) { send('ok', `${label} hat wieder eine Verbindung`); delete s.lost; }
      s.up = true;
      s.down = 0;
      if (p.speed) {
        if (s.speed && p.speed < s.speed && !s.slow) {
          if (send('warning', `${label} läuft nur noch mit ${speedText(p.speed)} statt ${speedText(s.speed)}`)) s.slow = 1;
        } else if (s.slow && p.speed >= s.speed) {
          delete s.slow;
          send('ok', `${label} läuft wieder mit ${speedText(p.speed)}`);
        }
        if (!s.speed || p.speed > s.speed) s.speed = p.speed;
      }
    } else if (s.up) {
      // twice in a row, so a port that renegotiates for a moment stays quiet
      s.down += 1;
      if (s.down >= 2 && !s.lost && send('error', `${label} hat keine Verbindung mehr`)) s.lost = 1;
    }

    if (errors !== null) {
      if (s.errors === undefined || errors < s.errors || now - s.errorsAt > ERROR_WINDOW) {
        s.errors = errors;
        s.errorsAt = now;
      } else if (errors - s.errors >= ERROR_MIN && !(now - s.errorAlert < 86400000)
        && send('warning', `${label}: ${(errors - s.errors).toLocaleString('de-DE')} neue Übertragungsfehler in ${Math.max(1, Math.round((now - s.errorsAt) / 60000))} Min. Kabel oder Stecker prüfen`)) {
        s.errorAlert = now;
        s.errors = errors;
        s.errorsAt = now;
      }
    }
  }
}

// low ink or toner once per cartridge, faults when they last (nobody needs a message while refilling paper)
function checkPrinter(d, state, p, now, send, settings) {
  if (!p) return;
  const limit = settings.printerAlerts === false ? 0 : limitOf(d, 'toner', settings);
  const low = state.low || {};
  state.low = {};
  for (const s of p.supplies) {
    if (!limit) break;
    const was = low[s.id];
    if (s.percent === null) {
      if (was) state.low[s.id] = was;
    } else if (s.percent <= limit) {
      const message = s.waste ? `${s.name} fast voll, noch ${s.percent} % frei` : s.percent === 0 ? `${s.name} leer` : `${s.name} fast leer, noch ${s.percent} %`;
      if (was || send('warning', message)) state.low[s.id] = 1;
    } else if (was && s.percent <= limit + 5) {
      state.low[s.id] = was;
    } else if (was) {
      send('ok', `${s.name} wieder bei ${s.percent} %${s.waste ? ' freiem Platz' : ''}`);
    }
  }

  const before = !d.last_check || now - d.last_check > GAP ? {} : state.fault || {};
  const told = state.told || {};
  state.fault = {};
  state.told = {};
  if (settings.printerAlerts === false) return;
  // without percentages the printer's own warning is all there is
  const blind = !p.supplies.some((s) => s.ink && s.percent !== null);
  for (const [key, label, worth] of FAULTS) {
    if (!worth && !(key === 'lowToner' && blind)) continue;
    if (p.faults.includes(key)) {
      state.fault[key] = before[key] || now;
      if (told[key] || (now - state.fault[key] >= HOLD && send('warning', label))) state.told[key] = 1;
    } else if (told[key]) {
      send('ok', `${label} (behoben)`);
    }
  }
}

const watchesDown = (d, settings) => d.notify !== 0 && !d.may_be_off && settings.deviceDown !== false;

// `r`: { status, sample, ports, printer, rebooted, uptime, snmpFailed }; returns the new state for the database
export function evaluate(d, r, now = Date.now()) {
  const state = parseJson(d.alert_state, {});
  if (inMaintenance(d, now)) return state;
  const settings = alertSettings();
  const name = d.hostname || d.ip;
  const ref = `netdevice:${d.id}`;
  const on = d.notify !== 0;
  const push = (level, message) => { alert(level, 'Netzwerk', `"${name}"${message}`, ref); return true; };
  // the colon form is for details, "ist nicht erreichbar" reads as a sentence
  const sendLimit = (level, message) => on && push(level, `: ${message}`);
  const sendEvent = (level, message) => on && settings.deviceEvents !== false && push(level, `: ${message}`);

  // a restart inside a maintenance window was on purpose
  const bootedAt = r.uptime != null ? now - r.uptime * 10 : now;
  const rebooted = r.rebooted && !inMaintenance(d, bootedAt);

  // a device that may be switched off comes and goes without a word
  const calm = !!d.may_be_off;
  const known = d.status && d.status !== 'unknown';
  // "ist nicht erreichbar" is decided after the round by reportOutages: a device behind another one that is down
  // stays quiet. The first check of a device reports nothing.
  if (r.status === 'down' && d.status !== 'down') {
    state.outage = known && watchesDown(d, settings) ? { since: now } : { since: now, quiet: 1 };
    // back and gone again before anybody was told
    if (state.back) { state.outage.told = state.back; delete state.back; }
  }
  const back = d.status === 'down' && r.status !== 'down';
  // outages from before reportOutages existed were reported right away
  if (back && (state.outage ? state.outage.sent : true) && watchesDown(d, settings)) {
    push('ok', ` ist wieder erreichbar${rebooted ? ' (wurde neu gestartet)' : ''}`);
  }
  // its groups heard that it was cut off (reportOutages), they hear after the round that it is back
  if (back && state.outage?.told && !state.outage.sent) state.back = state.outage.told;
  if (back) delete state.outage;
  if (rebooted && !back && on && !calm && settings.deviceEvents !== false) push('warning', ' wurde neu gestartet');

  if (r.status === 'down') delete state.snmpSince;
  if (d.monitor !== 'snmp' || r.status === 'down') return state;

  if (r.snmpFailed) {
    state.snmpSince ||= now;
    // only worth a message when it has worked before
    if (d.snmp_info && !calm && !state.snmpLost && now - state.snmpSince >= HOLD && sendEvent('warning', `SNMP antwortet nicht mehr. ${r.snmpFailed}`)) state.snmpLost = 1;
    return state;
  }
  delete state.snmpSince;
  if (state.snmpLost) { delete state.snmpLost; sendEvent('ok', 'SNMP antwortet wieder'); }
  checkLimits(d, state, r.sample, now, sendLimit, settings);
  checkPorts(d, state, r.ports, now, sendEvent);
  checkPrinter(d, state, r.printer, now, sendLimit, settings);
  return state;
}

// ---------- Outages behind outages ----------

// When a switch dies, everything plugged into it stops answering as well; only the switch is worth a message.
// How things are connected comes from the network plan. A device that is down borders on something the portal
// still reaches: then it is the cause and is reported. Everything cut off behind it stays quiet.
//
// `links`: [{ a, b }] of the plan. `states`: key -> 'up' (the portal reaches it), 'down', 'suspect' (answered before,
// missed its last check: may be about to go down) or 'open' (not watched: passes on what reaches it; so is any key
// that is not listed). `ask`: the keys to decide. Returns key -> { cause: true } | { behind: [keys] } | { wait: true }.
const isInternet = (k) => /^inet(:|$)/.test(k);

export function outageCauses(links, states, ask) {
  const near = new Map();
  const join = (a, b) => { if (!near.has(a)) near.set(a, new Set()); near.get(a).add(b); };
  for (const { a, b } of links) if (a && b && a !== b) { join(a, b); join(b, a); }
  const neighbours = (k) => near.get(k) || new Set();
  const state = (k) => states.get(k) || 'open';
  const spread = (start, pass) => {
    const hops = new Map(start.map((k) => [k, 0]));
    const queue = [...start];
    for (let i = 0; i < queue.length; i++) {
      for (const n of neighbours(queue[i])) {
        if (!hops.has(n) && pass(n)) { hops.set(n, hops.get(queue[i]) + 1); queue.push(n); }
      }
    }
    return hops;
  };

  // what the portal reaches: everything that answers, and what is not watched but hangs on it
  const reached = spread([...states].filter(([, s]) => s === 'up').map(([k]) => k), (k) => state(k) === 'open');
  const touches = (k) => [...neighbours(k)].some((n) => reached.has(n));
  let fromInternet = null;

  const out = new Map();
  for (const key of ask) {
    if (!neighbours(key).size || touches(key)) { out.set(key, { cause: true }); continue; }
    // the part around it that is cut off, and where that part borders on what still answers
    const region = [...spread([key], (k) => !reached.has(k)).keys()];
    let gates = region.filter(touches);
    if (!gates.length) {
      // nothing around it answers (the portal itself may be cut off): what is nearest to the internet goes first
      // (one internet for each network plan: "inet:1", "inet:2" …)
      fromInternet ||= spread([...near.keys()].filter(isInternet), () => true);
      const watched = region.filter((k) => !isInternet(k) && state(k) !== 'open' && fromInternet.has(k));
      const nearest = Math.min(...watched.map((k) => fromInternet.get(k)));
      gates = watched.filter((k) => fromInternet.get(k) === nearest);
      if (!gates.length || gates.includes(key)) { out.set(key, { cause: true }); continue; }
    }
    out.set(key, gates.some((g) => state(g) === 'suspect') ? { wait: true } : { behind: gates });
  }
  return out;
}

const MAX_WAIT = 5 * 60000; // longest wait for a device in front of it that might be about to go down

// a status from UniFi that is this old says nothing any more: the controller has not answered since
const STALE = 3 * 60000;

function deviceState(d, now, missed) {
  if (d.monitor !== 'ping' && d.monitor !== 'snmp' && d.monitor !== 'unifi') return 'open';
  // inside its maintenance window it is not checked: what is behind it may be gone with it
  if (inMaintenance(d, now)) return 'down';
  if (d.monitor === 'unifi' && !(now - (d.last_check || 0) < STALE)) return 'open';
  if (d.status === 'down') return 'down';
  if (d.status === 'up' || d.status === 'warn') return missed(d.id) ? 'suspect' : 'up';
  return 'open';
}

// After every round of checks: report the outages that are their own cause. `rows`: all of net_devices. `plan`:
// { nodes, links } of the network plan, or null if it could not be built (then every outage is reported).
// `missed(id)`: the device answered before but not at its last check. Returns the changed alert states by id.
export function reportOutages(rows, plan, { now = Date.now(), missed = () => false } = {}) {
  const settings = alertSettings();
  const devices = new Map(rows.map((d) => [`dev:${d.id}`, d]));
  const labels = new Map((plan?.nodes || []).map((n) => [n.key, n.label]));
  const nameOf = (key) => { const d = devices.get(key); return d ? d.hostname || d.ip : labels.get(key) || key; };
  const changed = new Map();
  const open = new Map();
  const returned = [];
  for (const [key, d] of devices) {
    const state = parseJson(d.alert_state, {});
    if (state.back && d.status !== 'down') {
      if (watchesDown(d, settings)) returned.push({ id: d.id, name: nameOf(key), gates: state.back });
      delete state.back;
      changed.set(d.id, state);
    }
    if (d.status !== 'down' || inMaintenance(d, now)) continue;
    const o = state.outage;
    if (!o || o.sent || o.quiet) continue;
    // notifications switched off in the meantime
    if (!watchesDown(d, settings)) { o.quiet = 1; changed.set(d.id, state); continue; }
    open.set(key, { d, state, o });
  }
  if (returned.length) notifyBehind('ok', returned);
  if (!open.size) return changed;

  const states = new Map();
  const hosts = new Map(); // key of an offline Proxmox node → its name
  for (const n of plan?.nodes || []) {
    if (n.type === 'inet' || isInternet(n.key)) states.set(n.key, n.status === 'up' || n.status === 'warn' ? 'up' : 'open');
    // a Proxmox node that is offline takes its guests with it; the Proxmox check reports the node
    else if (n.type !== 'device' && n.pve && !n.pve.online) { states.set(n.key, 'down'); hosts.set(n.key, n.pve.node || n.label); }
  }
  for (const [key, d] of devices) states.set(key, deviceState(d, now, missed));
  const decided = plan ? outageCauses(plan.links, states, [...open.keys()]) : new Map();
  const behind = (key) => [...open.keys()].filter((k) => decided.get(k)?.behind?.includes(key)).map(nameOf);

  for (const [key, { d, state, o }] of open) {
    changed.set(d.id, state);
    let r = decided.get(key) || { cause: true };
    if (r.wait) {
      o.waitSince ||= now;
      if (now - o.waitSince < MAX_WAIT) continue;
      r = { cause: true };
    }
    delete o.waitSince;
    if (r.behind) {
      o.behind = r.behind.map((k) => ({ key: k, name: nameOf(k) }));
      delete o.released;
    } else if (o.behind) {
      // what it was behind answers again: its last check may have been just before that, so the next one decides
      delete o.behind;
      o.released = now;
    } else if (!o.released || d.last_check > o.released) {
      const also = behind(key);
      const list = also.length > 4 ? `${also.slice(0, 3).join(', ')} und ${also.length - 3} weitere` : also.join(', ');
      alert('error', 'Netzwerk', `"${nameOf(key)}" ist nicht erreichbar${list ? ` (dahinter ebenfalls: ${list})` : ''}`, `netdevice:${d.id}`);
      o.sent = 1;
      delete o.released;
    }
  }

  // The message about the cause goes to the groups of the cause. Whoever is only in a group with a device behind it
  // would hear nothing about that device, so these groups get a message of their own, one for all their devices.
  // A cause that is quiet on purpose (maintenance, may be off) stays quiet for them too.
  const reported = ({ key }) => {
    if (hosts.has(key)) return !nodeInMaintenance(hosts.get(key), now);
    const cause = devices.get(key);
    return Boolean(cause && (open.get(key)?.o || parseJson(cause.alert_state, {}).outage)?.sent);
  };
  const cut = [...open].filter(([, { o }]) => o.behind && !o.told)
    .map(([key, { d, o }]) => ({ id: d.id, name: nameOf(key), gates: o.behind.filter(reported), o })).filter((x) => x.gates.length);
  if (cut.length) {
    const told = notifyBehind('error', cut);
    for (const { id, gates, o } of cut) if (told.has(id)) o.told = gates;
  }
  return changed;
}
