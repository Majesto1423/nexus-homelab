import fs from 'node:fs';
import { Agent, request } from 'undici';
import { decodeEntities } from './html.js';
import { HttpError, networkError, trimSlashes } from './util.js';

const insecure = new Agent({ connect: { rejectUnauthorized: false } });
const LONG = 60 * 60000;

const WHY = {
  401: 'Benutzername oder Passwort stimmt nicht', 403: 'Der Zugriff ist nicht erlaubt', 404: 'Den Ordner gibt es dort nicht', 405: 'Unter dieser Adresse antwortet kein WebDAV',
  409: 'Der übergeordnete Ordner fehlt', 411: 'Der Server nimmt die Übertragung so nicht an', 413: 'Die Datei ist dem Server zu groß', 423: 'Die Datei ist gesperrt', 507: 'Auf dem Ziel ist kein Platz mehr frei',
};

export function webdav({ url, user, pass, verifyTls }) {
  const base = trimSlashes(url);
  const at = (name = '') => `${base}/${name ? encodeURIComponent(name) : ''}`;
  async function call(method, address, { headers = {}, body, ok = [200, 201, 204, 207], raw = false } = {}) {
    let res;
    try {
      res = await request(address, {
        method, body, dispatcher: verifyTls ? undefined : insecure, headersTimeout: body ? LONG : 30000, bodyTimeout: LONG,
        headers: { ...(user ? { authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` } : {}), 'user-agent': 'Nexus', ...headers },
      });
    } catch (e) { throw new HttpError(502, `WebDAV: ${networkError(e)}`); }
    if (!ok.includes(res.statusCode)) {
      await res.body.dump().catch(() => {});
      const moved = res.statusCode >= 300 && res.statusCode < 400 ? `Die Adresse leitet weiter nach ${String(res.headers.location || '').slice(0, 200)}. Trage diese ein.` : null;
      throw Object.assign(new HttpError(502, `WebDAV: ${moved || WHY[res.statusCode] || `Der Server antwortet mit ${res.statusCode}`}`), { answer: res.statusCode });
    }
    if (raw) return res.body;
    return res.body.text();
  }

  return {
    async list() {
      const xml = await call('PROPFIND', at(), { headers: { depth: '1', 'content-type': 'application/xml' }, body: '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><getcontentlength/><getlastmodified/></prop></propfind>' });
      return xml.split(/<(?:[\w-]+:)?response[\s>]/i).slice(1).map((part) => {
        const field = (name) => new RegExp(`<(?:[\\w-]+:)?${name}[^>]{0,200}>([^<]{0,2000})<`, 'i').exec(part)?.[1] ?? '';
        let name = '';
        try { name = decodeURIComponent(trimSlashes(decodeEntities(field('href')).trim()).split('/').at(-1)); } catch {}
        return { name, size: Number(field('getcontentlength')) || 0, at: Date.parse(field('getlastmodified')) || null };
      });
    },
    async makeFolder() {
      try { await call('PROPFIND', at(), { headers: { depth: '0' } }); } catch (e) {
        if (e.answer !== 404) throw e;
        await call('MKCOL', at());
      }
    },
    putText: (name, text) => call('PUT', at(name), { body: text }),
    // with the length up front: some servers store an empty file otherwise
    putFile: (name, file) => call('PUT', at(name), { body: fs.createReadStream(file), headers: { 'content-length': String(fs.statSync(file).size), 'content-type': 'application/octet-stream' } }),
    move: (from, to) => call('MOVE', at(from), { headers: { destination: at(to), overwrite: 'T' } }),
    read: (name) => call('GET', at(name), { ok: [200], raw: true }),
    remove: (name) => call('DELETE', at(name), { ok: [200, 202, 204, 404] }),
  };
}
