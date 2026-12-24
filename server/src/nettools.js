import dgram from 'node:dgram';
import dns from 'node:dns';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { db } from './db.js';
import { ipToInt, intToIp, parseCidr } from './ipam.js';
import { normalizeMac } from './netneigh.js';
import { HttpError } from './util.js';

// No leading dash: a program would take the host for an option.

const HOST_RE = /^[\w.\-:]{1,253}$/;
export function checkHost(host) {
  const h = String(host || '').trim();
  if (!h || h.startsWith('-') || !HOST_RE.test(h)) throw new HttpError(400, 'Bitte eine gültige IP-Adresse oder einen Hostnamen angeben');
  return h;
}

export function traceroute(host, maxHops = 20) {
  const h = checkHost(host);
  const hops = Math.max(1, Math.min(30, Number(maxHops) || 20));
  return new Promise((resolve, reject) => {
    // UDP probes need no special rights
    const proc = spawn('traceroute', ['-n', '-q', '1', '-w', '2', '-m', String(hops), h]);
    let out = '';
    let err = '';
    const timer = setTimeout(() => proc.kill(), (hops * 2 + 10) * 1000);
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => { clearTimeout(timer); reject(new HttpError(500, `traceroute nicht verfügbar: ${e.message}`)); });
    proc.on('close', async () => {
      clearTimeout(timer);
      if (/Name or service not known|Cannot handle|unknown host/i.test(err)) return reject(new HttpError(400, `„${h}“ konnte nicht aufgelöst werden`));
      const target = out.match(/^traceroute to \S+ \(([^)]+)\)/m)?.[1] || h;
      const list = [];
      for (const line of out.split('\n')) {
        const m = /^\s*(\d+)\s+(.*)$/.exec(line);
        if (!m) continue;
        const ip = /^(\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f:]+:[0-9a-f:]*)/i.exec(m[2])?.[1] || null;
        const time = /([\d.]+) ms/.exec(m[2])?.[1];
        list.push({ hop: Number(m[1]), ip, ms: time ? Number(time) : null, note: /!([HNPX])/.exec(m[2])?.[0] || null });
      }
      const names = await Promise.all(list.map((x) => (x.ip ? Promise.race([
        dns.promises.reverse(x.ip).then((n) => n[0] || null, () => null),
        new Promise((r) => { setTimeout(() => r(null), 2000); }),
      ]) : null)));
      resolve({ host: h, ip: target, hops: list.map((x, i) => ({ ...x, name: names[i] })), reached: list.some((x) => x.ip === target), ts: Date.now() });
    });
  });
}

export const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SOA', 'PTR'];
const DNS_ERRORS = {
  ENOTFOUND: 'Name nicht gefunden', ENODATA: 'Keine Einträge dieses Typs', ETIMEOUT: 'Keine Antwort vom DNS-Server',
  ECONNREFUSED: 'Der DNS-Server lehnt ab', ESERVFAIL: 'Der DNS-Server meldet einen Fehler', EREFUSED: 'Der DNS-Server verweigert die Antwort',
  EBADNAME: 'Ungültiger Name', NOTFOUND: 'Name nicht gefunden',
};

export async function dnsLookup(name, type = 'A', server = '') {
  const n = checkHost(name);
  const t = DNS_TYPES.includes(String(type).toUpperCase()) ? String(type).toUpperCase() : 'A';
  const r = new dns.promises.Resolver({ timeout: 3000, tries: 1 });
  const s = String(server || '').trim();
  if (s) {
    if (!net.isIP(s)) throw new HttpError(400, 'Als DNS-Server bitte eine IP-Adresse angeben');
    r.setServers([s]);
  }
  const reverse = t === 'PTR' || (t === 'A' && net.isIP(n));
  const t0 = Date.now();
  try {
    let records;
    if (reverse) records = (await r.reverse(n)).map((v) => ({ value: v }));
    else if (t === 'A' || t === 'AAAA') records = (await r.resolve(n, t)).map((v) => ({ value: v }));
    else if (t === 'MX') records = (await r.resolveMx(n)).sort((a, b) => a.priority - b.priority).map((v) => ({ value: v.exchange, extra: `Priorität ${v.priority}` }));
    else if (t === 'TXT') records = (await r.resolveTxt(n)).map((v) => ({ value: v.join('') }));
    else if (t === 'SOA') { const v = await r.resolveSoa(n); records = [{ value: v.nsname, extra: `${v.hostmaster} · Serial ${v.serial}` }]; }
    else records = (await r.resolve(n, t)).map((v) => ({ value: String(v) }));
    return { name: n, type: reverse ? 'PTR' : t, server: s || null, ms: Date.now() - t0, records, ts: Date.now() };
  } catch (e) {
    return { name: n, type: reverse ? 'PTR' : t, server: s || null, ms: Date.now() - t0, records: [], error: DNS_ERRORS[e.code] || e.message, ts: Date.now() };
  }
}

export function tcpTest(host, port) {
  const h = checkHost(host);
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new HttpError(400, 'Der Port liegt zwischen 1 und 65535');
  return new Promise((resolve) => {
    const t0 = Date.now();
    const sock = net.connect({ host: h, port: p });
    let done = false;
    let ms = null;
    let banner = '';
    const finish = (state, error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve({ host: h, port: p, state, ms, banner: banner.split(/\r?\n/)[0].replace(/[^\x20-\x7e\u00a0-\u024f]/g, '').slice(0, 160) || null, error: error || null, ts: Date.now() });
    };
    const timer = setTimeout(() => finish(ms === null ? 'timeout' : 'open'), 5000);
    sock.on('connect', () => {
      ms = Date.now() - t0;
      // services like SSH or SMTP greet first; give them a moment
      setTimeout(() => finish('open'), 700);
    });
    sock.on('data', (d) => { banner += d.toString('utf8', 0, 400); if (banner.includes('\n')) finish('open'); });
    sock.on('error', (e) => {
      if (ms !== null) return finish('open');
      if (e.code === 'ECONNREFUSED') return finish('closed');
      if (e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN') return finish('error', `„${h}“ konnte nicht aufgelöst werden`);
      if (e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH') return finish('error', 'Ziel nicht erreichbar');
      return finish('error', e.message);
    });
  });
}

function magicPacket(mac) {
  const hex = String(normalizeMac(mac) || '').replace(/:/g, '');
  if (hex.length !== 12) throw new HttpError(400, 'Für Wake-on-LAN braucht das Gerät eine MAC-Adresse');
  const m = Buffer.from(hex, 'hex');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => m)]);
}

// The Docker host has to forward the subnet broadcast; the device's own address works while the router still knows its
// MAC.
export function wakeTargets(device) {
  const ip = device.ip?.trim();
  const out = [];
  const n = ipToInt(ip);
  if (n !== null) {
    for (const s of db.prepare('SELECT cidr FROM subnets').all()) {
      const c = parseCidr(s.cidr);
      if (c && c.broadcast !== null && n >= c.net && n < c.net + c.size) { out.push(intToIp(c.broadcast)); break; }
    }
    // without a documented subnet a /24 is the best guess
    if (!out.length) out.push(`${ip.split('.').slice(0, 3).join('.')}.255`);
    out.push(ip);
  }
  out.push('255.255.255.255');
  return [...new Set(out)];
}

export async function wake(device) {
  const packet = magicPacket(device.mac);
  const targets = wakeTargets(device);
  const sock = dgram.createSocket('udp4');
  await new Promise((resolve, reject) => { sock.once('error', reject); sock.bind(0, () => { sock.setBroadcast(true); resolve(); }); });
  const sent = [];
  try {
    for (const addr of targets) {
      for (const port of [9, 7]) {
        try {
          await new Promise((resolve, reject) => sock.send(packet, port, addr, (e) => (e ? reject(e) : resolve())));
          if (port === 9) sent.push(addr);
        } catch {}
      }
    }
  } finally {
    sock.close();
  }
  if (!sent.length) throw new HttpError(502, 'Das Paket konnte nicht gesendet werden');
  return { mac: normalizeMac(device.mac), sent, ts: Date.now() };
}
