import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mailServer, setupAdmin, startServer } from './helpers.js';

const PASS = 'geheim-12345';
let mail;
let server;
let admin;
let editor;
let viewer;
const ids = {};
let group;

before(async () => {
  mail = await mailServer();
  server = await startServer();
  admin = await setupAdmin(server);
  await admin.put('/api/settings/smtp', { ...mail.settings, to: 'admin@example.org' });
  for (const [name, level] of [['editor', 'edit'], ['viewer', 'view'], ['fremd', null]]) {
    const r = await admin.post('/api/users', { username: name, password: PASS, email: `${name}@example.org`, perms: level ? { network: level } : {} });
    ids[name] = r.data.users.find((u) => u.username === name).id;
  }
  editor = server.client();
  await editor.login('editor', PASS);
  viewer = server.client();
  await viewer.login('viewer', PASS);
  for (const hostname of ['a', 'b', 'c']) ids[hostname] = (await admin.post('/api/net-devices', { hostname, monitor: 'none' })).data.id;
});
after(async () => { await server?.stop(); await mail?.close(); });

const device = async (id) => (await admin.get('/api/net-devices')).data.find((d) => d.id === id);

test('only admins make and change groups, and see who is in them', async () => {
  const r = await admin.post('/api/notify-groups', { name: 'Büro', users: [ids.viewer], devices: [ids.a] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  group = r.data.id;
  assert.deepEqual(r.data.groups, [{ id: group, name: 'Büro', devices: [ids.a], users: [ids.viewer], muted: [] }]);
  assert.deepEqual((await editor.get('/api/notify-groups')).data, [{ id: group, name: 'Büro', devices: [ids.a] }]);
  assert.equal((await editor.post('/api/notify-groups', { name: 'Meine' })).status, 403);
  assert.equal((await editor.put(`/api/notify-groups/${group}`, { users: [ids.editor] })).status, 403);
  assert.equal((await editor.post(`/api/notify-groups/${group}/test`)).status, 403);
  assert.equal((await editor.del(`/api/notify-groups/${group}`)).status, 403);
  const fremd = server.client();
  await fremd.login('fremd', PASS);
  assert.equal((await fremd.get('/api/notify-groups')).status, 403);
});

test('several devices go into a group and out of it at once', async () => {
  const bulk = (who, on, list = [ids.a, ids.b, ids.c]) => who.post('/api/net-devices/bulk', { ids: list, action: 'group', group, on });
  assert.equal((await bulk(viewer, true)).status, 403);
  assert.deepEqual((await bulk(editor, true)).data, { count: 2 }, 'one was in it already');
  assert.deepEqual((await device(ids.c)).groups, [group]);
  assert.deepEqual((await bulk(editor, false, [ids.b])).data, { count: 1 });
  assert.deepEqual((await device(ids.b)).groups, []);
  assert.equal((await editor.post('/api/net-devices/bulk', { ids: [ids.a], action: 'group', group: 999 })).status, 404);
});

test('the groups of one device are part of its form; without them in the request they stay', async () => {
  let r = await editor.put(`/api/net-devices/${ids.b}`, { groups: [group] });
  assert.deepEqual(r.data.groups, [group]);
  r = await editor.put(`/api/net-devices/${ids.b}`, { location: 'Keller' });
  assert.deepEqual(r.data.groups, [group]);
  assert.equal((await editor.put(`/api/net-devices/${ids.b}`, { location: 'Dach', groups: [999] })).status, 404);
  assert.equal((await device(ids.b)).location, 'Keller', 'nothing is saved by halves');
  assert.deepEqual((await editor.get(`/api/net-devices/${ids.b}`)).data.group_names, ['Büro']);
  r = await editor.post('/api/net-devices', { hostname: 'neu', monitor: 'none', groups: [group] });
  assert.deepEqual(r.data.groups, [group]);
  await editor.del(`/api/net-devices/${r.data.id}`);
  assert.deepEqual((await admin.get('/api/notify-groups')).data[0].devices, [ids.a, ids.b, ids.c]);
});

test('people see their groups, those with the right to the network all of them, and a test reaches the members', async () => {
  const mine = async (who) => (await who.get('/api/settings')).data.notifyGroups;
  const inside = [{ id: group, name: 'Büro', devices: 3, on: true }];
  assert.deepEqual(await mine(viewer), inside);
  assert.deepEqual(await mine(admin), [{ ...inside[0], on: false }]);
  const fremd = server.client();
  await fremd.login('fremd', PASS);
  assert.deepEqual(await mine(fremd), []);
  assert.deepEqual((await fremd.put('/api/settings/alerts', { groups: { [group]: true } })).data.notifyGroups, []);
  assert.deepEqual((await admin.get('/api/notify-groups')).data[0].users, [ids.viewer]);

  assert.deepEqual((await admin.get('/api/notify-groups/people')).data.people.find((p) => p.name === 'viewer'), { id: ids.viewer, name: 'viewer', push: false, mail: 'viewer@example.org', all: false, off: false });
  assert.equal((await editor.get('/api/notify-groups/people')).status, 403);
  const r = await admin.post(`/api/notify-groups/${group}/test`);
  assert.deepEqual(r.data, { sent: ['viewer'], failed: [] });
  assert.equal(mail.mails[0].to, 'viewer@example.org');
  assert.match(mail.mails[0].subject, /^\[Nexus\] Gruppe Büro · Test: /);
});

test('a deleted account leaves its groups, a deleted group its devices', async () => {
  await admin.del(`/api/users/${ids.viewer}`, { username: 'viewer' });
  assert.deepEqual((await admin.get('/api/notify-groups')).data[0].users, []);
  assert.equal((await admin.post(`/api/notify-groups/${group}/test`)).status, 400);
  assert.deepEqual((await admin.del(`/api/notify-groups/${group}`)).data, { groups: [] });
  assert.deepEqual((await device(ids.a)).groups, []);
});
