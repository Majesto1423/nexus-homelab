// „Today“ is the day on the clock at home, not the one in Greenwich: in the first hours after midnight they differ.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

// a time zone in which it is another day than in Greenwich right now, whenever the test runs
const TZ = new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Etc/GMT+12';
const day = (plus = 0) => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(new Date(Date.now() + plus * 86400000));

let server;
let admin;
before(async () => { server = await startServer({ env: { TZ } }); admin = await setupAdmin(server); });
after(() => server?.stop());

test('the test really runs on another day than Greenwich', () => {
  assert.notEqual(day(), new Date().toISOString().slice(0, 10));
});

test('warranties that end within 60 days', async () => {
  const [board] = (await admin.get('/api/inventory-boards')).data;
  for (const [name, plus] of [['letzter Tag', 60], ['einen Tag später', 61]]) {
    const r = await admin.post('/api/inventory', { board_id: board.id, name, warranty_until: day(plus) });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  const { data } = await admin.get('/api/dashboard');
  assert.deepEqual(data.warranty.map((w) => w.name), ['letzter Tag']);
});

test('the backup carries the date of the day', async () => {
  const r = await admin.get('/api/backup');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), new RegExp(`nexus-backup-${day()}\\.tar\\.gz`));
});
