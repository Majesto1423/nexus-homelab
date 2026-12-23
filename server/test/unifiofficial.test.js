// The official UniFi API steps in when the classic controller API does not take the key. The list of devices names
// their features in an array, the answer for a single device has an object instead.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { freePort, setupAdmin, startServer } from './helpers.js';

let server;
let admin;
let controller;
let config;
let failing = null; // the device whose own answer fails

const SITE = { id: 'site-1', internalReference: 'default', name: 'Default' };
const device = (n, name, model, features, uplink) => ({
  id: `dev-${n}`, macAddress: `aa:bb:cc:00:09:0${n}`, ipAddress: `10.9.0.${n}`, name, model, state: 'ONLINE', firmwareVersion: '7.1.26', features, uplink,
});
const DEVICES = [
  device(1, 'Gateway', 'UDMPRO', ['switching']),
  device(2, 'Switch Keller', 'USL16LP', ['switching'], 'dev-1'),
  device(3, 'AP Flur', 'U6LR', ['accessPoint'], 'dev-2'),
];
const inList = ({ uplink, ...d }) => ({ ...d, interfaces: ['ports'] });
const alone = ({ uplink, ...d }) => ({
  ...d,
  features: Object.fromEntries(d.features.map((f) => [f, {}])),
  uplink: uplink ? { deviceId: uplink } : undefined,
  interfaces: { ports: [{ idx: 1, state: 'UP', connector: 'RJ45', maxSpeedMbps: 1000, speedMbps: 1000 }], radios: [] },
});
const CLIENTS = [
  { type: 'WIRED', id: 'c1', name: 'nas', ipAddress: '10.9.0.50', macAddress: 'bc:24:11:00:09:50', uplinkDeviceId: 'dev-2' },
  { type: 'WIRELESS', id: 'c2', name: 'handy', ipAddress: '10.9.0.51', macAddress: 'de:ad:be:ef:09:51', uplinkDeviceId: 'dev-3' },
  { type: 'VPN', id: 'c3', name: 'unterwegs', ipAddress: '10.9.9.2' },
];

before(async () => {
  controller = http.createServer((req, res) => {
    const send = (body) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
    const list = (data) => send({ offset: 0, limit: 200, count: data.length, totalCount: data.length, data });
    const path = req.url.split('?')[0].replace('/proxy/network/integration/v1', '');
    if (path === '/sites') return list([SITE]);
    if (path === '/sites/site-1/devices') return list(DEVICES.map(inList));
    if (path === '/sites/site-1/clients') return list(CLIENTS);
    const one = DEVICES.find((d) => path === `/sites/site-1/devices/${d.id}`);
    if (one && one.id !== failing) return send(alone(one));
    res.statusCode = one ? 500 : 401; // 401: the classic API does not know the key
    res.end('{}');
  });
  const port = await freePort();
  await new Promise((r) => controller.listen(port, '127.0.0.1', r));
  config = { name: 'Haus', url: `http://127.0.0.1:${port}`, apiKey: 'test-key', site: 'default' };
  server = await startServer();
  admin = await setupAdmin(server);
});

after(async () => {
  await server?.stop();
  await new Promise((r) => (controller ? controller.close(r) : r()));
});

const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const kinds = (view) => Object.fromEntries(view.nodes.filter((n) => n.type === 'unifi').map((n) => [n.label, n.kind]));

test('the connection test works over the official API', async () => {
  const r = ok(await admin.post('/api/settings/unifi/test', config));
  assert.equal(r.mode, 'integration');
  assert.equal(r.devices, 3);
  assert.equal(r.clients, 2);
});

test('the plan knows what each device is and what hangs on it', async () => {
  ok(await admin.post('/api/settings/unifi', config));
  const plan = ok(await admin.get('/api/net-plans')).find((p) => p.name === 'Haus');
  const view = ok(await admin.get(`/api/net-plan?plan=${plan.id}`));
  assert.equal(view.unifi.error, null);
  assert.deepEqual(kinds(view), { Gateway: 'Router', 'Switch Keller': 'Switch', 'AP Flur': 'Access Point' });
  const links = view.links.filter((l) => l.source === 'unifi').map((l) => `${l.a} ${l.b} ${l.kind}`).sort();
  assert.deepEqual(links, [
    'uni:aa:bb:cc:00:09:01 uni:aa:bb:cc:00:09:02 cable',
    'uni:aa:bb:cc:00:09:02 cl:bc:24:11:00:09:50 cable',
    'uni:aa:bb:cc:00:09:02 uni:aa:bb:cc:00:09:03 cable',
    'uni:aa:bb:cc:00:09:03 cl:de:ad:be:ef:09:51 wifi',
  ]);
});

test('a device that does not answer for itself is taken from the list', async () => {
  failing = 'dev-3';
  const r = ok(await admin.post('/api/settings/unifi/test', config));
  assert.equal(r.devices, 3);
  assert.deepEqual(r.names, ['Gateway', 'Switch Keller', 'AP Flur']);
});
