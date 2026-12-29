import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let anna;
let ben;
let cleo;
const ids = { anna: 1 };
const ok = async (call) => { const r = await call; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const status = async (call) => (await call).status;
const at = (id, x = 0) => ({ id, x, y: 0, w: 6, h: 6 });
const save = (who, boards) => ok(who.put('/api/dashboard/layout', { boards }));
const share = (who, id, people) => who.put(`/api/dashboard/boards/${id}/share`, { people });
const seen = async (who) => (await ok(who.get('/api/dashboard/shared'))).others.map((b) => [b.owner.name, b.id, b.label, b.items.map((i) => i.id)]);

before(async () => {
  server = await startServer();
  anna = await setupAdmin(server, 'anna', PASSWORD);
  assert.deepEqual(await ok(anna.get('/api/dashboard/shared')), { people: 0, shared: {}, others: [] });
  for (const [name, perms] of [['ben', { planner: 'edit' }], ['cleo', {}]]) {
    ids[name] = (await ok(anna.post('/api/users', { username: name, password: PASSWORD, perms }))).users.find((u) => u.username === name).id;
  }
  ben = server.client();
  await ben.login('ben', PASSWORD);
  cleo = server.client();
  await cleo.login('cleo', PASSWORD);
});
after(() => server?.stop());

test('only a saved dashboard can be shared', async () => {
  assert.deepEqual(await ok(anna.get('/api/dashboard/boards/main/share')), { people: [{ id: ids.ben, name: 'ben' }, { id: ids.cleo, name: 'cleo' }], shared: [] });
  assert.equal(await status(share(anna, 'main', [ids.ben])), 404);
  await save(anna, [{ id: 'main', label: 'Übersicht', items: [at('today')] }, { id: 'd-flur', label: 'Flur', items: [at('today'), at('finance', 6)] }, { id: 'd-geheim', label: 'Überraschung', items: [at('notes')] }]);
  await save(ben, [{ id: 'main', label: 'Bens Übersicht', items: [at('weather')] }]);
  assert.deepEqual(await seen(ben), []);
});

test('others get the arrangement, are told once and see later changes', async () => {
  assert.deepEqual((await ok(share(anna, 'd-flur', [ids.ben, ids.cleo, ids.anna, 99, 'x']))).shared, [ids.ben, ids.cleo]);
  await ok(share(anna, 'd-flur', [ids.ben, ids.cleo]));
  assert.deepEqual(await seen(ben), [['anna', 'd-flur', 'Flur', ['today', 'finance']]]);
  assert.deepEqual(await seen(cleo), await seen(ben), 'an account without any module as well');
  assert.equal((await ok(ben.get('/api/alerts'))).filter((a) => a.message === 'anna teilt das Dashboard „Flur“ mit dir').length, 1);
  assert.deepEqual(await ok(anna.get('/api/dashboard/shared')), { people: 2, shared: { 'd-flur': 2 }, others: [] });
  await save(anna, [{ id: 'd-flur', label: 'Flur unten', items: [at('weather')] }, { id: 'main', label: 'Übersicht', items: [at('today')] }, { id: 'd-geheim', label: 'Überraschung', items: [at('notes')] }]);
  assert.deepEqual(await seen(ben), [['anna', 'd-flur', 'Flur unten', ['weather']]]);
});

test('nobody but the owner changes it', async () => {
  assert.equal(await status(share(ben, 'd-flur', [ids.cleo])), 404);
  await save(ben, [{ id: 'main', label: 'Bens Übersicht', items: [at('weather')] }, { id: 'd-flur', label: 'Bens Flur', items: [] }]);
  assert.deepEqual(await seen(cleo), [['anna', 'd-flur', 'Flur unten', ['weather']]]);
  assert.deepEqual((await ok(anna.get('/api/dashboard/layout'))).boards.map((b) => b.label), ['Flur unten', 'Übersicht', 'Überraschung']);
  for (const url of [`/api/of/${ids.anna}/dashboard/layout`, `/api/of/${ids.anna}/dashboard/boards/d-flur/share`]) assert.equal(await status(ben.get(url)), 404);
});

test('sharing opens no module', async () => {
  await save(anna, [{ id: 'd-flur', label: 'Flur', items: [at('finance'), at('network', 6)] }]);
  await ok(share(anna, 'd-flur', [ids.ben]));
  for (const url of ['/api/finance/dashboard', '/api/net-devices', '/api/widgets/internet']) assert.equal(await status(ben.get(url)), 403, url);
});

test('leaving, taking back and deleting', async () => {
  await ok(share(anna, 'd-flur', [ids.ben, ids.cleo]));
  await ok(cleo.del(`/api/dashboard/shared/${ids.anna}/d-flur`));
  assert.deepEqual(await seen(cleo), []);
  assert.deepEqual((await ok(anna.get('/api/dashboard/boards/d-flur/share'))).shared, [ids.ben]);
  await ok(share(anna, 'd-flur', []));
  assert.deepEqual(await seen(ben), []);
  await ok(share(anna, 'd-flur', [ids.ben]));
  await save(anna, [{ id: 'main', label: 'Übersicht', items: [] }]);
  await save(anna, [{ id: 'main', label: 'Übersicht', items: [] }, { id: 'd-flur', label: 'Neu', items: [] }]);
  assert.deepEqual(await seen(ben), [], 'the same id again is a new dashboard');
});

test('a deleted account leaves nothing behind', async () => {
  await save(ben, [{ id: 'main', label: 'Bens Übersicht', items: [] }]);
  await ok(share(ben, 'main', [ids.anna]));
  await ok(share(anna, 'main', [ids.ben]));
  assert.equal((await seen(anna)).length, 1);
  await ok(anna.del(`/api/users/${ids.ben}`, { username: 'ben' }));
  assert.deepEqual(await ok(anna.get('/api/dashboard/shared')), { people: 1, shared: {}, others: [] });
});
