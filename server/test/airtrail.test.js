// AirTrail figures on the travel page: an AirTrail update that drops a field must not break the page.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

let airtrail;
let server;
let admin;
let answer;

before(async () => {
  airtrail = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer)); });
  await new Promise((resolve) => { airtrail.listen(0, '127.0.0.1', resolve); });
  server = await startServer();
  admin = await setupAdmin(server);
  const url = `http://127.0.0.1:${airtrail.address().port}`;
  assert.equal((await admin.put('/api/settings/airtrail', { url, apiKey: 'test' })).status, 200);
});
after(() => { airtrail?.close(); return server?.stop(); });

const stats = async (data) => { answer = { data }; return (await admin.get('/api/travel/airtrail/stats')).data; };

test('figures AirTrail does not send are null, never missing', async () => {
  const all = { flights: 34, distanceKm: 61234, durationSeconds: 345600, airports: 18 };
  assert.deepEqual((await stats({ ...all, extra: 'x' })).stats, all);
  assert.deepEqual((await stats({ flights: 34, distanceKm: '61234', airports: null })).stats, { flights: 34, distanceKm: null, durationSeconds: null, airports: null });
});

test('an answer without any figure is reported', async () => {
  for (const data of [{}, undefined, null, [], 'x']) {
    const r = await stats(data);
    assert.equal(r.stats, undefined);
    assert.equal(r.error, 'AirTrail hat keine Zahlen geschickt');
  }
});
