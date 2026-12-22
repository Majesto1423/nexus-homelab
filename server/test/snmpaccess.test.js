// The stored SNMP community of a device: whoever may edit the network, but is no admin, never sees it and must not be
// able to have it sent to a computer of their own.
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { after, before, beforeEach, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
const SECRET = 'streng-geheime-community';
const HERE = '127.0.0.1'; // where the listener below waits: the "computer of their own"
const THERE = '192.0.2.10';
let server;
let admin;
let editor;
let id;
let listener;
const heard = [];

before(async () => {
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
  assert.equal((await admin.post('/api/users', { username: 'netz', password: PASSWORD, perms: { network: 'edit' } })).status, 200);
  editor = server.client();
  await editor.login('netz', PASSWORD);
  // SNMP always asks port 161, which not every system lets a test listen on; then only the answers are checked
  const s = dgram.createSocket('udp4');
  s.on('message', (m) => heard.push(m.toString('latin1')));
  listener = await new Promise((resolve) => { s.once('error', () => resolve(null)); s.bind(161, HERE, () => resolve(s)); });
});
after(async () => { listener?.close(); await server?.stop(); });

beforeEach(async () => {
  const r = await admin.post('/api/net-devices', { hostname: 'switch-buero', ip: THERE, monitor: 'snmp', snmp_community: SECRET, snmp_version: '2c' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  id = r.data.id;
  heard.length = 0;
});

const device = async () => (await admin.get(`/api/net-devices/${id}`)).data;
const leaked = () => heard.some((m) => m.includes(SECRET));

test('testing another address needs the community again', async () => {
  const r = await editor.post('/api/snmp-test', { id, ip: HERE });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Community noch einmal/);
  // neither does an access that doesn't exist fall back to the stored one
  assert.equal((await editor.post('/api/snmp-test', { id, ip: HERE, snmp_profile: 999 })).status, 200);
  assert.equal((await editor.post('/api/snmp-test', { id, ip: HERE, snmp_community: 'eigene' })).status, 200);
  if (listener) assert.ok(heard.length > 0, 'the listener hears the tests');
  assert.equal(leaked(), false);
});

test('the stored address can be tested without typing it in', async () => {
  const r = await editor.post('/api/snmp-test', { id, ip: THERE });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, false);
});

test('a new address needs the community again as well', async () => {
  const r = await editor.put(`/api/net-devices/${id}`, { ip: HERE });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Community noch einmal/);
  assert.equal((await device()).ip, THERE);
  // without an address the name counts
  assert.equal((await editor.put(`/api/net-devices/${id}`, { ip: '', hostname: 'localhost' })).status, 400);
  assert.equal((await editor.put(`/api/net-devices/${id}`, { ip: HERE, snmp_community: 'neue' })).status, 200);
  assert.equal((await device()).has_community, true);
  assert.equal(leaked(), false);
});

test('no detour over another kind of monitoring', async () => {
  assert.equal((await editor.put(`/api/net-devices/${id}`, { ip: HERE, monitor: 'ping' })).status, 200);
  assert.equal((await device()).has_community, false);
  assert.equal((await editor.put(`/api/net-devices/${id}`, { monitor: 'snmp' })).status, 200);
  assert.equal((await editor.post('/api/snmp-test', { id, ip: HERE })).status, 200);
  assert.equal(leaked(), false);
});

test('everything else can be changed as before', async () => {
  const r = await editor.put(`/api/net-devices/${id}`, { hostname: 'switch-keller', ip: THERE, location: 'Keller', snmp_community: '' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.has_community, true);
  assert.equal(r.data.location, 'Keller');
});

test('an admin may move a device and test other addresses', async () => {
  assert.equal((await admin.post('/api/snmp-test', { id, ip: HERE })).status, 200);
  if (listener) assert.equal(leaked(), true);
  assert.equal((await admin.put(`/api/net-devices/${id}`, { ip: '192.0.2.11' })).status, 200);
  assert.equal((await device()).has_community, true);
});
