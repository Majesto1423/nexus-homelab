// Geräte sorted by topology (Geräte → „Sortiert nach Topologie“): the tree the device list builds from the network
// plan, here with a stand-in UniFi controller whose uplinks say who hangs on whom.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { topology } from '../../web/src/components/netTree.js';
import { freePort, setupAdmin, startServer } from './helpers.js';

let server;
let admin;
let controller;

const mac = (n) => `aa:bb:cc:00:00:${String(n).padStart(2, '0')}`;
const up = (n, port = 1) => ({ uplink_mac: mac(n), uplink_remote_port: port, port_idx: 1, type: 'wire' });
// gateway → aggregation → office switch → AP → mesh AP; the office switch also feeds a second AP
const DEVICES = [
  { mac: mac(1), ip: '10.9.0.1', name: 'Gateway', model: 'UDMPROMAX', type: 'udm', state: 1 },
  { mac: mac(2), ip: '10.9.0.2', name: 'Aggregation', model: 'USL16LP', type: 'usw', state: 1, uplink: up(1) },
  { mac: mac(3), ip: '10.9.0.3', name: 'Büro', model: 'USMINI', type: 'usw', state: 1, uplink: up(2) },
  { mac: mac(4), ip: '10.9.0.4', name: 'Büro AP', model: 'U6LR', type: 'uap', state: 1, uplink: up(3) },
  { mac: mac(5), ip: '10.9.0.5', name: 'Halle AP', model: 'U6M', type: 'uap', state: 1, uplink: { ...up(4), type: 'wireless' } },
  { mac: mac(6), ip: '10.9.0.6', name: 'Anderer AP', model: 'U6LR', type: 'uap', state: 0, uplink: up(3, 2) },
  // in UniFi only, not taken over: devices behind it hang on the device in front of it
  { mac: mac(7), ip: '10.9.0.7', name: 'Nicht übernommen', model: 'USMINI', type: 'usw', state: 1, uplink: up(2, 3) },
  { mac: mac(8), ip: '10.9.0.8', name: 'Hinter Unbekanntem', model: 'USMINI', type: 'usw', state: 1, uplink: up(7) },
];

before(async () => {
  controller = http.createServer((req, res) => {
    const send = (data) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data })); };
    if (req.url === '/proxy/network/api/s/default/stat/device') return send(DEVICES);
    if (req.url === '/proxy/network/api/s/default/stat/sta') return send([]);
    res.statusCode = 404;
    res.end('{}');
  });
  const httpPort = await freePort();
  await new Promise((r) => controller.listen(httpPort, '127.0.0.1', r));
  server = await startServer();
  admin = await setupAdmin(server);
  const r = await admin.post('/api/settings/unifi', { name: 'Zuhause-UniFi', url: `http://127.0.0.1:${httpPort}`, apiKey: 'test-key', site: 'default' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

after(async () => {
  await server?.stop();
  await new Promise((r) => (controller ? controller.close(r) : r()));
});

const ids = {};
const add = async (name, body) => {
  const r = await admin.post('/api/net-devices', { hostname: name, monitor: 'none', ...body });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  ids[name] = r.data.id;
};

const tree = async () => {
  const plan = (await admin.get('/api/net-plan')).data;
  const devices = (await admin.get('/api/net-devices')).data;
  const byId = new Map(devices.map((d) => [d.id, d]));
  const t = topology(plan, devices, (a, b) => byId.get(a).hostname.localeCompare(byId.get(b).hostname, 'de'));
  return t.order.map((id) => `${'  '.repeat(t.depth.get(id))}${byId.get(id).hostname}${t.loose.has(id) ? ' (lose)' : ''}`);
};

test('devices hang on their UniFi uplink, one level per step', async () => {
  for (const n of [1, 2, 3, 4, 5, 6, 8]) {
    const d = DEVICES[n - 1];
    await add(d.name, { mac: d.mac.toUpperCase(), ip: d.ip, kind: n === 1 ? 'Router' : n >= 4 && n <= 6 ? 'Access Point' : 'Switch' });
  }
  await add('Drucker ohne Verbindung', { ip: '10.9.0.50', kind: 'Drucker' });
  assert.deepEqual(await tree(), [
    'Gateway',
    '  Aggregation',
    '    Büro',
    '      Büro AP',
    '        Halle AP',
    '      Anderer AP',
    '    Hinter Unbekanntem',
    'Drucker ohne Verbindung (lose)',
  ]);
});

test('a shorter line drawn by hand does not move a device away from its UniFi uplink', async () => {
  // Gateway – Halle AP drawn the other way round: Halle AP stays behind Büro AP
  const r = await admin.post('/api/net-links', { a: `dev:${ids['Halle AP']}`, b: `dev:${ids.Gateway}`, kind: 'cable' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // the same pair as UniFi, drawn the other way round: the link keeps knowing which end is the uplink
  const r2 = await admin.post('/api/net-links', { a: `dev:${ids.Büro}`, b: `dev:${ids.Aggregation}`, kind: 'fiber' });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  const plan = (await admin.get('/api/net-plan')).data;
  const pair = plan.links.find((l) => [l.a, l.b].sort().join() === [`dev:${ids.Büro}`, `dev:${ids.Aggregation}`].sort().join());
  assert.equal(pair.up, `dev:${ids.Aggregation}`);
  assert.deepEqual((await tree()).slice(0, 5), ['Gateway', '  Aggregation', '    Büro', '      Büro AP', '        Halle AP']);
});

test('a line drawn by hand puts a device without UniFi into the tree', async () => {
  const r = await admin.post('/api/net-links', { a: `dev:${ids['Büro']}`, b: `dev:${ids['Drucker ohne Verbindung']}`, kind: 'cable' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const t = await tree();
  assert.ok(t.includes('      Drucker ohne Verbindung'), t.join('\n'));
  assert.ok(!t.some((x) => x.includes('(lose)')));
});
