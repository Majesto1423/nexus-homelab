import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { mailServer, setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let server;
let admin;
let meteo;
let mail;
const asked = [];

before(async () => {
  meteo = http.createServer((req, res) => { asked.push(req.url); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ current: { temperature_2m: 3 } })); });
  await new Promise((r) => { meteo.listen(0, '127.0.0.1', r); });
  mail = await mailServer();
  server = await startServer({ env: { OPENMETEO_URL: `http://127.0.0.1:${meteo.address().port}/forecast` } });
  admin = await setupAdmin(server, 'admin', PASSWORD);
});
after(async () => { await server?.stop(); await mail.close(); meteo.closeAllConnections(); meteo.close(); });

const brand = async () => (await server.client().get('/api/auth/status')).data.brand;

test('own name and logo, also on the sign-in page and in messages', async () => {
  assert.deepEqual(await brand(), { name: null, logo: null, company: false, weather: true });
  assert.equal((await server.client().get('/api/auth/logo')).status, 404);
  const form = new FormData();
  form.append('file', new Blob([PNG], { type: 'image/png' }), 'logo.png');
  const { url } = await (await fetch(`${server.url}/api/images`, { method: 'POST', headers: { cookie: admin.cookie, 'x-hl': '1' }, body: form })).json();
  for (const logo of ['https://example.org/x.png', '/api/images/../homelab.db', 5]) assert.equal((await admin.put('/api/settings/branding', { logo })).status, 400);
  assert.equal((await admin.put('/api/settings/branding', { name: 'Muster $& GmbH', logo: url })).status, 200);
  const b = await brand();
  assert.equal(b.name, 'Muster $& GmbH');
  const logo = await server.client().get(b.logo);
  assert.deepEqual([logo.status, logo.headers.get('content-type'), logo.data.equals(PNG)], [200, 'image/png', true]);
  await admin.put('/api/settings/smtp', { ...mail.settings, to: 'admin@example.org' });
  await admin.post('/api/settings/smtp/test', { ...mail.settings, to: 'admin@example.org' });
  assert.equal((await mail.wait(1))[0].subject, '[Muster $& GmbH] Test-E-Mail');
  assert.match((await admin.post('/api/auth/2fa/setup', { password: PASSWORD })).data.uri, /^otpauth:\/\/totp\/Muster%20%24%26%20GmbH%3Aadmin\?.*issuer=Muster%20%24%26%20GmbH/);
  assert.equal((await admin.put('/api/settings/branding', { name: '', logo: null })).data.brand.logo, null);
});

test('a company needs its own key for the weather and gets no IMDb ratings', async () => {
  await admin.put('/api/widgets/weather/location', { name: 'Berlin', lat: 52.5, lon: 13.4 });
  assert.equal((await admin.get('/api/widgets/weather')).data.current.temperature_2m, 3);
  assert.match(asked[0], /latitude=52\.5/);
  await admin.put('/api/settings/branding', { company: true });
  await admin.put('/api/widgets/weather/location', { name: 'Hamburg', lat: 53.5, lon: 10 });
  const r = await admin.get('/api/widgets/weather');
  assert.deepEqual([r.status, r.data.code], [400, 'not_configured']);
  assert.equal(asked.length, 1);
  assert.equal((await admin.post('/api/settings/imdb/refresh')).status, 400);
  assert.deepEqual([(await brand()).company, (await brand()).weather], [true, false]);
  await admin.post('/api/users', { username: 'lea', password: PASSWORD });
  const lea = server.client();
  await lea.login('lea', PASSWORD);
  assert.equal((await lea.put('/api/settings/branding', { company: false })).status, 403);
});
