import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { SERVER_DIR, setupAdmin, startServer, tempDir } from './helpers.js';

let server;
let admin;
before(async () => { server = await startServer(); admin = await setupAdmin(server); });
after(() => server?.stop());

test('very long input is answered quickly', async () => {
  const quick = async (what, call) => {
    const start = Date.now();
    const r = await call();
    assert.ok(Date.now() - start < 1000, `${what} took ${Date.now() - start} ms`);
    return r;
  };
  for (const ingredients of ['#'.repeat(400000), `${' '.repeat(400000)}x`, '\n'.repeat(400000), ['#'.repeat(400000)]]) {
    const r = await quick('ingredients', () => admin.post('/api/food/recipes', { title: 'Lang', ingredients }));
    assert.equal(r.status, 200);
  }
  for (const [dhcp_range, status] of [[' '.repeat(400000), 200], [`10.0.0.1${' '.repeat(400000)}x`, 400]]) {
    const r = await quick('DHCP range', () => admin.post('/api/subnets', { name: 'Lang', cidr: '10.0.0.0/24', dhcp_range }));
    assert.equal(r.status, status);
  }
});

test('ingredients as text: groups and lines as before', async () => {
  const r = await admin.post('/api/food/recipes', { title: 'Nudeln', ingredients: '500 g Nudeln\n\n## Für die Soße:\n1 Dose Tomaten\nFür oben:\n50 g Käse, gerieben' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.ingredients.map((i) => [i.grp, i.amount, i.unit, i.name]), [
    [null, 500, 'g', 'Nudeln'], ['Für die Soße', 1, 'Dose', 'Tomaten'], ['Für oben', 50, 'g', 'Käse'],
  ]);
});

test('DHCP ranges in every spelling', async () => {
  for (const dhcp_range of ['10.0.0.100 – 10.0.0.200', '10.0.0.100-200', '10.0.0.100 bis 10.0.0.200', '10.0.0.100to10.0.0.200']) {
    const r = await admin.post('/api/subnets', { name: dhcp_range, cidr: '10.0.0.0/24', dhcp_range });
    assert.equal(r.status, dhcp_range.includes('0to1') ? 400 : 200, dhcp_range);
  }
});

test('a request without a body is no server error', async () => {
  const trip = (await admin.post('/api/travel/trips', { title: 'Rom', start_date: '2027-05-01', end_date: '2027-05-05' })).data;
  for (const [method, url] of [['POST', `/api/travel/trips/${trip.id}/bookings`], ['PUT', `/api/travel/trips/${trip.id}`], ['POST', '/api/auth/login'], ['POST', '/api/docs']]) {
    const { status } = await fetch(server.url + url, { method, headers: { cookie: admin.cookie, 'x-hl': '1' } });
    assert.ok(status < 500, `${method} ${url}: ${status}`);
  }
});

test('a number in the address has to be one', async () => {
  for (const url of ['/api/media/abc', '/api/media/1x', '/api/games/abc', '/api/inventory/1.5', '/api/spotify/album/a-b']) {
    const r = await admin.get(url);
    assert.deepEqual([r.status, r.data], [404, { error: 'Nicht gefunden' }], url);
  }
  assert.equal((await admin.del('/api/users/abc')).status, 404);
  assert.equal((await admin.get('/api/media/stats')).status, 200);
  assert.equal((await admin.del('/api/files/trash/other/1')).status, 404);
});

test('a port that is taken ends the server with an error', () => {
  const second = spawnSync(process.execPath, ['src/index.js'], { cwd: SERVER_DIR, env: { PATH: process.env.PATH, DATA_DIR: tempDir(), PORT: new URL(server.url).port }, timeout: 20000, encoding: 'utf8' });
  assert.notEqual(second.status, 0);
  assert.match(second.stderr, /EADDRINUSE/);
  assert.doesNotMatch(second.stdout, /Nexus läuft/);
});
