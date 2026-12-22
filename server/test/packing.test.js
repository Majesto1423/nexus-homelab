// Long answers of the API are sent packed (index.js).
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import zlib from 'node:zlib';
import { setupAdmin, startServer } from './helpers.js';

let server;
let admin;
before(async () => { server = await startServer(); admin = await setupAdmin(server); });
after(() => server?.stop());

// fetch unpacks on its own; this shows what really goes over the line
const raw = (path, headers = {}) => new Promise((resolve, reject) => {
  http.get(server.url + path, { headers: { cookie: admin.cookie, ...headers } }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
  }).on('error', reject);
});

test('long lists are packed, short answers are not', async () => {
  for (let i = 0; i < 90; i++) {
    const r = await admin.post('/api/docs', { title: `Anleitung ${i}`, content: `<p>${`Schritt ${i} öffnen. `.repeat(40)}</p>` });
    assert.equal(r.status, 200);
  }
  const plain = await raw('/api/docs');
  assert.equal(plain.headers['content-encoding'], undefined, 'only for those who can unpack it');

  const packed = await raw('/api/docs', { 'accept-encoding': 'gzip, deflate, br' });
  assert.equal(packed.status, 200);
  assert.equal(packed.headers['content-encoding'], 'gzip');
  assert.match(packed.headers['content-type'], /^application\/json; charset=utf-8/);
  assert.match(packed.headers.vary, /accept-encoding/i);
  assert.ok(packed.body.length < plain.body.length / 4, `${packed.body.length} of ${plain.body.length} bytes`);
  assert.deepEqual(JSON.parse(zlib.gunzipSync(packed.body)), JSON.parse(plain.body));

  const short = await raw('/api/docs?q=gibt-es-nicht', { 'accept-encoding': 'gzip' });
  assert.equal(short.headers['content-encoding'], undefined);
  assert.equal(String(short.body), '[]');
});
