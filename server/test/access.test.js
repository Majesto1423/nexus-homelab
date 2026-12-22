// Several accounts: rights per module, admin-only areas, private data per person, deleting an account.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let admin;
let lea;
let leaId;

before(async () => {
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
});
after(async () => { await server?.stop(); });

test('an admin creates an account with rights per module', async () => {
  const r = await admin.post('/api/users', { username: 'lea', password: PASSWORD, perms: { planner: 'view', finance: 'edit', nonsense: 'edit', journal: 'admin' } });
  assert.equal(r.status, 200);
  const user = r.data.users.find((u) => u.username === 'lea');
  leaId = user.id;
  assert.equal(user.admin, false);
  assert.deepEqual(user.perms, { planner: 'view', finance: 'edit' }, 'unknown areas and levels are dropped');
  assert.equal((await admin.post('/api/users', { username: 'LEA', password: PASSWORD })).status, 409, 'names are unique regardless of case');
  lea = server.client();
  await lea.login('lea', PASSWORD);
  const status = await lea.get('/api/auth/status');
  assert.equal(status.data.user.admin, false);
});

test('only admins manage accounts, backups and modules', async () => {
  assert.equal((await lea.get('/api/users')).status, 403);
  assert.equal((await lea.post('/api/users', { username: 'boss', password: PASSWORD, admin: true })).status, 403);
  assert.equal((await lea.get('/api/backup')).status, 403);
  assert.equal((await lea.put('/api/modules', { off: [] })).status, 403);
});

test('other spellings of an address are checked the same way', async () => {
  for (const url of ['/api/USERS', '/api//users', '/api/%75sers', '/api/users/', '/api/Backup']) {
    const r = await lea.get(url);
    assert.equal(r.status, 403, url);
  }
  assert.equal((await lea.get('/api/%E0%A4%A')).status, 400);
});

test('without a right the module is closed', async () => {
  assert.equal((await lea.get('/api/journal')).status, 403);
  assert.equal((await lea.get('/api/proxmox/overview')).status, 403);
  assert.equal((await admin.get('/api/journal')).status, 200);
});

test('"view" allows looking but not changing', async () => {
  assert.equal((await lea.get('/api/planner/tasks')).status, 200);
  const r = await lea.post('/api/planner/tasks', { title: 'Darf nicht' });
  assert.equal(r.status, 403);
  assert.equal(r.data.code, 'forbidden');
});

test('the planner is shared', async () => {
  const r = await admin.post('/api/planner/tasks', { title: 'Müll rausbringen' });
  assert.equal(r.status, 200);
  const tasks = await lea.get('/api/planner/tasks');
  assert.ok(tasks.data.some((t) => t.title === 'Müll rausbringen'));
});

test('finances are private to each person', async () => {
  const mine = await lea.post('/api/finance/transactions', { date: '2026-12-01', amount: '12,50', payee: 'Bäcker' });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.amount, 12.5);
  assert.equal((await admin.post('/api/finance/transactions', { date: '2026-12-02', amount: 99, payee: 'Baumarkt' })).status, 200);
  assert.equal((await admin.post('/api/finance/transactions', { date: '2026-12-03', amount: 40, payee: 'Tankstelle' })).status, 200);
  const leas = await lea.get('/api/finance/transactions');
  const admins = await admin.get('/api/finance/transactions');
  assert.deepEqual(leas.data.map((t) => t.payee), ['Bäcker']);
  assert.deepEqual(admins.data.map((t) => t.payee), ['Tankstelle', 'Baumarkt']);
  // the id of another person's row reaches nothing: it is looked up in the own database
  const other = admins.data.find((t) => !leas.data.some((l) => l.id === t.id)).id;
  assert.equal((await lea.del(`/api/finance/transactions/${other}`)).status, 200);
  assert.equal((await admin.get('/api/finance/transactions')).data.length, 2);
  assert.equal((await lea.get('/api/finance/transactions')).data.length, 1);
});

test('finance input is checked', async () => {
  assert.equal((await lea.post('/api/finance/transactions', { date: '2026-13-45', amount: 1 })).status, 400);
  assert.equal((await lea.post('/api/finance/transactions', { date: '2026-12-01', amount: -5 })).status, 400);
  assert.equal((await lea.post('/api/finance/transactions', { date: '2026-12-01', amount: 'abc' })).status, 400);
});

test('a page of somebody else in the same browser changes nothing in this account', async () => {
  const adminId = (await admin.get('/api/auth/status')).data.user.id;
  const tx = { date: '2026-05-05', amount: 5, category: 'Test' };
  const r = await lea.post('/api/finance/transactions', tx, { headers: { 'x-hl-user': String(adminId) } });
  assert.equal(r.status, 401);
  assert.match(r.data.error, /anderes Konto/);
  assert.equal((await lea.get('/api/finance/transactions?from=2026-05-05&to=2026-05-05')).data.length, 0);
  assert.equal((await lea.post('/api/finance/transactions', tx, { headers: { 'x-hl-user': String(leaId) } })).status, 200);
});

test('a changed right counts right away', async () => {
  const r = await admin.put(`/api/users/${leaId}`, { perms: { planner: 'edit', finance: 'edit' } });
  assert.equal(r.status, 200);
  assert.equal((await lea.post('/api/planner/tasks', { title: 'Jetzt darf ich' })).status, 200);
});

test('the last admin stays an admin', async () => {
  const me = (await admin.get('/api/users')).data.users.find((u) => u.me);
  const r = await admin.put(`/api/users/${me.id}`, { admin: false });
  assert.equal(r.status, 400);
  assert.equal((await admin.del(`/api/users/${me.id}`, { username: 'admin' })).status, 400);
});

test('deleting an account needs its name and signs it out', async () => {
  assert.equal((await admin.del(`/api/users/${leaId}`, { username: 'falsch' })).status, 400);
  assert.equal((await admin.del(`/api/users/${leaId}`)).status, 400);
  const r = await admin.del(`/api/users/${leaId}`, { username: 'lea' });
  assert.equal(r.status, 200);
  assert.equal((await lea.get('/api/planner/tasks')).status, 401);
  const failed = await server.client().post('/api/auth/login', { username: 'lea', password: PASSWORD });
  assert.equal(failed.status, 401);
});
