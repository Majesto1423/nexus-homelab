// Several network devices at once (Netzwerk → Geräte, chosen with the checkboxes): delete, change, check.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

let server;
let admin;

before(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
});
after(async () => { await server?.stop(); });

const add = async (hostname, extra = {}) => {
  const r = await admin.post('/api/net-devices', { hostname, monitor: 'none', ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.id;
};
const device = async (id) => (await admin.get('/api/net-devices')).data.find((d) => d.id === id);

test('the same values for all chosen devices', async () => {
  const a = await add('bulk-a', { location: 'Keller', notify: true });
  const b = await add('bulk-b', { kind: 'NAS' });
  const other = await add('bulk-other', { kind: 'Router' });
  const r = await admin.post('/api/net-devices/bulk', { ids: [a, b], action: 'set', values: { kind: 'Server', location: 'Büro', notify: false, may_be_off: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.count, 2);
  for (const id of [a, b]) {
    const d = await device(id);
    assert.equal(d.kind, 'Server');
    assert.equal(d.location, 'Büro');
    assert.equal(d.notify, 0);
    assert.equal(d.may_be_off, 1);
  }
  assert.equal((await device(other)).kind, 'Router');
});

test('only the fields meant for several devices can be set', async () => {
  const a = await add('bulk-ip', { ip: '10.9.9.1' });
  const r = await admin.post('/api/net-devices/bulk', { ids: [a], action: 'set', values: { ip: '10.9.9.2', hostname: 'x' } });
  assert.equal(r.status, 400);
  assert.equal((await device(a)).ip, '10.9.9.1');
});

test('a SNMP access needs SNMP monitoring, and must exist', async () => {
  const a = await add('bulk-snmp');
  assert.equal((await admin.post('/api/net-devices/bulk', { ids: [a], action: 'set', values: { monitor: 'ping', snmp_profile: 1 } })).status, 400);
  assert.equal((await admin.post('/api/net-devices/bulk', { ids: [a], action: 'set', values: { monitor: 'snmp', snmp_profile: 999 } })).status, 400);
  assert.equal((await device(a)).monitor, 'none');
});

test('a wrong value changes none of the devices', async () => {
  const a = await add('bulk-x1');
  const b = await add('bulk-x2');
  const r = await admin.post('/api/net-devices/bulk', { ids: [a, b], action: 'set', values: { monitor: 'telnet' } });
  assert.equal(r.status, 400);
  assert.equal((await device(a)).monitor, 'none');
  assert.equal((await device(b)).monitor, 'none');
});

test('deleting several devices, unknown ids are skipped', async () => {
  const a = await add('bulk-del-a');
  const b = await add('bulk-del-b');
  const keep = await add('bulk-keep');
  const r = await admin.post('/api/net-devices/bulk', { ids: [a, b, 99999, 'quatsch'], action: 'delete' });
  assert.equal(r.status, 200);
  assert.equal(r.data.count, 2);
  assert.equal(await device(a), undefined);
  assert.equal(await device(b), undefined);
  assert.ok(await device(keep));
});

test('checking now counts only monitored devices', async () => {
  const a = await add('bulk-check');
  const r = await admin.post('/api/net-devices/bulk', { ids: [a], action: 'check' });
  assert.equal(r.status, 200);
  assert.equal(r.data.count, 0);
});

test('nothing chosen or an unknown action is refused', async () => {
  assert.equal((await admin.post('/api/net-devices/bulk', { ids: [], action: 'delete' })).status, 400);
  const a = await add('bulk-unknown');
  assert.equal((await admin.post('/api/net-devices/bulk', { ids: [a], action: 'explode' })).status, 400);
});

test('somebody who may only look at the network cannot change it', async () => {
  const a = await add('bulk-view');
  assert.equal((await admin.post('/api/users', { username: 'gast', password: 'geheim-12345', perms: { network: 'view' } })).status, 200);
  const gast = server.client();
  await gast.login('gast', 'geheim-12345');
  assert.equal((await gast.post('/api/net-devices/bulk', { ids: [a], action: 'delete' })).status, 403);
  assert.ok(await device(a));
});
