import dns from 'node:dns';
import net from 'node:net';
import { Agent, fetch } from 'undici';
import { HttpError } from './util.js';

// Only the internet, every redirect checked again: a link must not make the server talk to devices at home.
// WEBFETCH_ALLOW_PRIVATE=1 is only for tests with a mock shop.

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const allowPrivate = () => process.env.WEBFETCH_ALLOW_PRIVATE === '1';
const PRIVATE = 'Adressen im Heimnetz ruft Nexus nicht ab';

function privateV4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
}

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return privateV4(ip);
  const v = String(ip).toLowerCase();
  if (v === '::' || v === '::1') return true;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateV4(mapped[1]);
  // ::ffff:7f00:1 and other v4-in-v6 forms, unique-local, link-local, multicast, NAT64, documentation, 6to4 and Teredo
  return v.startsWith('::') || /^(fc|fd|fe[89a-f]|ff)/.test(v) || v.startsWith('64:ff9b:') || v.startsWith('2001:db8:')
    || v.startsWith('2002:') || /^2001:0{0,4}:/.test(v);
}

// Checked where the connection is made: looking the name up beforehand is not enough, the next lookup could return
// another address.
const publicOnly = new Agent({
  connect: {
    lookup(host, options, done) {
      dns.lookup(host, { ...options, all: true }, (err, list) => {
        if (err) return done(err);
        if (!list.length || (!allowPrivate() && list.some((a) => isPrivateIp(a.address)))) return done(Object.assign(new Error(PRIVATE), { code: 'EPRIVATE' }));
        return options.all ? done(null, list) : done(null, list[0].address, list[0].family);
      });
    },
  },
});

function parse(raw, base, lan) {
  let url;
  try { url = new URL(String(raw || '').trim(), base); } catch { throw new HttpError(400, 'Ungültige Adresse'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new HttpError(400, 'Nur http- und https-Adressen');
  if (url.username || url.password) throw new HttpError(400, 'Adressen mit Zugangsdaten werden nicht abgerufen');
  // an address without a name is never looked up
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !lan && !allowPrivate() && isPrivateIp(host)) throw privateError();
  return url;
}

const privateError = () => Object.assign(new HttpError(400, PRIVATE), { privateAddress: true });
function failed(e, url) {
  if (e instanceof HttpError) return e;
  const code = e.cause?.code || e.code;
  if (code === 'EPRIVATE') return privateError();
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new HttpError(502, `${url.hostname} wurde nicht gefunden`);
  return new HttpError(502, e.name === 'TimeoutError' ? `${url.hostname} hat nicht rechtzeitig geantwortet` : `${url.hostname} ist nicht erreichbar (${typeof code === 'string' ? code : e.name})`);
}

/** `lan`: devices at home as well */
export async function publicFetch(raw, { lan = false, ...init } = {}) {
  const url = parse(raw, undefined, lan);
  try { return await fetch(url, { ...init, redirect: 'manual', dispatcher: lan ? undefined : publicOnly }); } catch (e) { throw failed(e, url); }
}

/** `lan`: the address may be at home, only for what an admin typed */
async function get(raw, headers, timeout, read, lan = false) {
  let url = parse(raw, undefined, lan);
  const signal = AbortSignal.timeout(timeout);
  const load = (home) => publicFetch(url.href, { headers: { 'User-Agent': UA, ...headers }, signal, lan: home });
  // a device at home may lead to another one, a server on the internet may not
  let mayBeHome = lan;
  for (let hop = 0; hop < 6; hop++) {
    let home = false;
    const res = await load(false).catch((e) => {
      if (!mayBeHome || !e.privateAddress) throw e;
      home = true;
      return load(true);
    });
    mayBeHome = home;
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      res.body?.cancel().catch(() => {});
      url = parse(location, url, home);
      continue;
    }
    try {
      return await read(res, url);
    } catch (e) {
      res.body?.cancel().catch(() => {});
      throw failed(e, url);
    }
  }
  throw new HttpError(502, 'Zu viele Weiterleitungen');
}

async function readCapped(res, maxBytes) {
  const chunks = [];
  let size = 0;
  if (res.body) {
    for await (const c of res.body) {
      size += c.length;
      chunks.push(c);
      if (size > maxBytes) break;
    }
  }
  return { buffer: Buffer.concat(chunks), tooBig: size > maxBytes };
}

export function fetchPage(raw, { maxBytes = 3 * 1024 * 1024, timeout = 15000, blocked = 'trag es von Hand ein' } = {}) {
  return get(raw, { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.6' }, timeout, async (res, url) => {
    if (!res.ok) throw new HttpError(502, res.status === 403 || res.status === 503 ? `Die Seite lässt keine automatischen Abrufe zu (${res.status}) – ${blocked}` : `Die Seite antwortet mit ${res.status}`);
    const buf = (await readCapped(res, maxBytes)).buffer.subarray(0, maxBytes);
    const charset = (res.headers.get('content-type') || '').match(/charset=["']?([\w-]+)/i)?.[1]?.toLowerCase();
    let html;
    try { html = new TextDecoder(charset && charset !== 'utf8' ? charset : 'utf-8').decode(buf); } catch { html = buf.toString('utf8'); }
    return { html, url: url.href, status: res.status };
  });
}

export function fetchFile(raw, { types, maxBytes, timeout = 15000, headers = {}, wrongType, tooBig }) {
  return get(raw, { Accept: 'image/*', ...headers }, timeout, async (res) => {
    if (!res.ok) throw new HttpError(502, `Die Adresse antwortet mit ${res.status}`);
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (types && !types.includes(type)) throw new HttpError(400, wrongType);
    if (Number(res.headers.get('content-length')) > maxBytes) throw new HttpError(400, tooBig);
    const r = await readCapped(res, maxBytes);
    if (r.tooBig) throw new HttpError(400, tooBig);
    return { buffer: r.buffer, type };
  });
}

export const fetchCalendar = (raw, { maxBytes, lan }) => get(raw, { Accept: 'text/calendar, */*;q=0.5' }, 30000, async (res) => {
  if (!res.ok) throw new HttpError(502, res.status === 401 || res.status === 403 || res.status === 404 ? `Der Kalender ist unter dieser Adresse nicht freigegeben (${res.status})` : `Die Adresse antwortet mit ${res.status}`);
  const r = await readCapped(res, maxBytes);
  if (r.tooBig) throw new HttpError(400, 'Der Kalender ist zu groß');
  return r.buffer.toString('utf8');
}, lan);
