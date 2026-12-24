import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer, totp, totpStepNow } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let admin;
let lea;
const ids = {};
const ok = async (call) => { const r = await call; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const status = async (call) => (await call).status;

before(async () => {
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
  for (const [username, perms] of [['lea', { docs: 'edit', planner: 'view' }], ['tim', {}]]) {
    ids[username] = (await ok(admin.post('/api/users', { username, password: PASSWORD, perms }))).users.find((u) => u.username === username).id;
  }
  lea = server.client();
  await lea.login('lea', PASSWORD);
});
after(() => server?.stop());

let group;
test('the higher right counts: the own one or that of a group', async () => {
  assert.equal(await status(lea.get('/api/inventory')), 403);
  const r = await ok(admin.post('/api/users/groups', { name: 'Werkstatt', perms: { inventory: 'edit', docs: 'view', planner: 'edit', unknown: 'edit' }, users: [ids.lea, 99] }));
  group = r.id;
  assert.deepEqual(r.groups, [{ id: group, name: 'Werkstatt', perms: { planner: 'edit', inventory: 'edit', docs: 'view' }, users: [ids.lea] }]);
  const me = r.users.find((u) => u.id === ids.lea);
  assert.deepEqual([me.perms, me.effective], [{ planner: 'view', docs: 'edit' }, { planner: 'edit', docs: 'edit', inventory: 'edit' }]);
  assert.equal(await status(lea.get('/api/inventory')), 200);
  assert.equal(await status(lea.post('/api/planner/tasks', { title: 'x' })), 200);
  assert.equal(await status(lea.post('/api/docs', { title: 'x' })), 200);
  assert.equal((await ok(lea.get('/api/auth/status'))).user.perms.inventory, 'edit');
  assert.equal(await status(lea.get('/api/users')), 403, 'a group never makes an admin');
});

test('changing an account keeps group rights out of its own rights', async () => {
  await ok(admin.put(`/api/users/${ids.lea}`, { username: 'lea-marie' }));
  const me = (await ok(admin.get('/api/users'))).users.find((u) => u.id === ids.lea);
  assert.deepEqual([me.username, me.perms, me.groups], ['lea-marie', { planner: 'view', docs: 'edit' }, [group]]);
  await ok(admin.put(`/api/users/${ids.lea}`, { username: 'lea' }));
});

test('groups can be changed from both sides', async () => {
  assert.equal(await status(admin.post('/api/users/groups', { name: 'werkstatt' })), 409);
  assert.equal(await status(admin.post('/api/users/groups', { name: ' ' })), 400);
  await ok(admin.put(`/api/users/${ids.tim}`, { groups: [group] }));
  assert.deepEqual((await ok(admin.get('/api/users'))).groups[0].users.sort(), [ids.lea, ids.tim]);
  await ok(admin.put(`/api/users/groups/${group}`, { users: [ids.tim] }));
  assert.equal(await status(lea.get('/api/inventory')), 403, 'right away');
  await ok(admin.put(`/api/users/groups/${group}`, { users: [ids.lea], perms: { inventory: 'view' } }));
  assert.equal(await status(lea.get('/api/inventory')), 200);
  assert.equal(await status(lea.post('/api/inventory', { name: 'x', board_id: 1 })), 403);
  await ok(admin.del(`/api/users/groups/${group}`));
  assert.equal(await status(lea.get('/api/inventory')), 403);
  const actions = (await ok(admin.get('/api/audit?area=users'))).items.map((i) => i.action);
  for (const a of ['Gruppe angelegt', 'Gruppe geändert', 'Gruppe gelöscht']) assert.ok(actions.includes(a), a);
});

test('a required second factor closes everything until it is set up', async () => {
  const require = (who) => admin.put('/api/users/twofactor', { who });
  assert.equal(await status(require('immer')), 400);
  assert.match((await require('all')).data.error, /deine eigene/);
  const setup = await ok(admin.post('/api/auth/2fa/setup', { password: PASSWORD }));
  await ok(admin.post('/api/auth/2fa/enable', { code: totp(setup.secret) }));
  await ok(require('admins'));
  assert.equal(await status(lea.get('/api/docs')), 200);
  await ok(require('all'));
  const closed = await lea.get('/api/docs');
  assert.deepEqual([closed.status, closed.data.code], [403, 'twofactor']);
  assert.equal(await status(lea.get('/api/modules')), 403);
  assert.equal((await ok(lea.get('/api/auth/status'))).user.needsTwofactor, true);
  const mine = await ok(lea.post('/api/auth/2fa/setup', { password: PASSWORD }));
  await ok(lea.post('/api/auth/2fa/enable', { code: totp(mine.secret) }));
  assert.equal(await status(lea.get('/api/docs')), 200);
  assert.match((await lea.post('/api/auth/2fa/disable', { password: PASSWORD, code: totp(mine.secret, totpStepNow() + 1) })).data.error, /Pflicht/);
  assert.equal((await ok(lea.get('/api/auth/security'))).twofactorRequired, true);
});
