// Monitoring "Status aus UniFi": Nexus asks the controller whether a device is connected instead of pinging it,
// for devices behind a firewall that drops ping and SNMP. A stand-in controller whose answers the tests change.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { freePort, setupAdmin, startServer } from './helpers.js';

let server;
let admin;
let controller;
let silent = false; // the controller drops every connection, as if it were switched off

const DEVICES = [
  { mac: 'aa:bb:cc:00:01:01', ip: '127.0.0.1', name: 'Switch Büro', model: 'USW-Lite-8-PoE', type: 'usw', state: 1, version: '7.1.26',
    port_table: [{ port_idx: 3, name: 'Port 3', up: true, speed: 1000 }] },
  { mac: 'aa:bb:cc:00:01:02', ip: '192.0.2.12', name: 'AP Flur', model: 'U6-Lite', type: 'uap', state: 1, version: '6.6.77',
    uplink: { uplink_mac: 'aa:bb:cc:00:01:01', uplink_remote_port: 3, port_idx: 1, type: 'wire' } },
  { mac: 'aa:bb:cc:00:01:03', ip: '192.0.2.13', name: 'AP Garten', model: 'U6-Mesh', type: 'uap', state: 0 },
];
const CLIENTS = [
  { mac: 'bc:24:11:00:01:05', ip: '192.0.2.15', hostname: 'nas', is_wired: true, sw_mac: 'aa:bb:cc:00:01:01', sw_port: 3 },
  { mac: 'de:ad:be:ef:01:06', ip: '192.0.2.16', hostname: 'handy', is_wired: false, ap_mac: 'aa:bb:cc:00:01:02', essid: 'Zuhause', signal: -58 },
];

// ping in this environment: the "neither SNMP nor ping" case needs a ping that can fail
const hasPing = spawnSync('ping', ['-c', '1', '-W', '1', '127.0.0.1']).status === 0;

before(async () => {
  controller = http.createServer((req, res) => {
    if (silent) return req.socket.destroy();
    const send = (data) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data })); };
    if (req.headers['x-api-key'] !== 'test-key') { res.statusCode = 401; return res.end('{}'); }
    if (req.url === '/proxy/network/api/s/default/stat/device') return send(DEVICES);
    if (req.url === '/proxy/network/api/s/default/stat/sta') return send(CLIENTS);
    res.statusCode = 404;
    res.end('{}');
  });
  const httpPort = await freePort();
  await new Promise((r) => controller.listen(httpPort, '127.0.0.1', r));
  server = await startServer();
  admin = await setupAdmin(server);
  // before UniFi is set up, the option is refused
  const early = await admin.post('/api/net-devices', { hostname: 'zu früh', mac: 'aa:bb:cc:00:01:02', monitor: 'unifi' });
  assert.equal(early.status, 400);
  assert.match(early.data.error, /UniFi ist noch nicht eingerichtet/);
  const r = await admin.post('/api/settings/unifi', { name: 'Haus-UniFi', url: `http://127.0.0.1:${httpPort}`, apiKey: 'test-key', site: 'default' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

after(async () => {
  await server?.stop();
  await new Promise((r) => (controller ? controller.close(r) : r()));
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const create = async (values) => {
  const r = await admin.post('/api/net-devices', { monitor: 'unifi', ...values });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
const check = async (id) => {
  // the controller's answers carry the time they came in; two checks must not share one
  await sleep(5);
  const r = await admin.post(`/api/net-devices/${id}/check`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};

test('a UniFi device is up or down as UniFi has it', async () => {
  const ap = await create({ hostname: 'AP Flur', mac: 'AA-BB-CC-00-01-02', ip: '192.0.2.12' });
  let d = await check(ap.id);
  assert.equal(d.status, 'up');
  assert.equal(d.latency, null);
  assert.equal(d.last_error, null);
  assert.equal(d.unifi.model, 'U6-Lite');
  assert.equal(d.unifi.version, '6.6.77');
  assert.equal(d.unifi.via, 'Switch Büro, Port 3');

  const garden = await create({ hostname: 'AP Garten', mac: 'aa:bb:cc:00:01:03' });
  d = await check(garden.id);
  assert.equal(d.status, 'down');
  assert.equal(d.last_error, 'Laut UniFi getrennt');

  // like ping: a single miss of a device that was up is not an outage yet
  DEVICES[1].state = 0;
  d = await check(ap.id);
  assert.equal(d.status, 'up');
  d = await check(ap.id);
  assert.equal(d.status, 'down');
  DEVICES[1].state = 4;
  d = await check(ap.id);
  assert.equal(d.last_error, 'Laut UniFi wird aktualisiert');
  DEVICES[1].state = 1;
  d = await check(ap.id);
  assert.equal(d.status, 'up');

  // the history counts it: availability for the list
  const list = (await admin.get('/api/net-devices')).data;
  assert.ok(list.find((x) => x.id === ap.id).buckets, 'no availability for a device monitored via UniFi');
});

test('any other device is up while it is in the list of connected clients', async () => {
  const phone = await create({ hostname: 'Handy', mac: 'de:ad:be:ef:01:06' });
  let d = await check(phone.id);
  assert.equal(d.status, 'up');
  assert.equal(d.unifi.via, 'AP Flur');
  assert.equal(d.unifi.essid, 'Zuhause');
  assert.equal(d.unifi.signal, -58);

  const gone = await create({ hostname: 'Fernseher', mac: '11:22:33:44:55:66' });
  d = await check(gone.id);
  assert.equal(d.status, 'down');
  assert.match(d.last_error, /nicht verbunden/);
});

test('a controller that does not answer leaves the status as it was, except for the controller itself', async () => {
  const nas = await create({ hostname: 'NAS', mac: 'bc:24:11:00:01:05' });
  const udm = await create({ hostname: 'UDM', mac: 'aa:bb:cc:00:01:01', ip: '127.0.0.1' });
  assert.equal((await check(nas.id)).status, 'up');
  assert.equal((await check(udm.id)).status, 'up');
  silent = true;
  try {
    let d = await check(nas.id);
    assert.equal(d.status, 'up');
    assert.match(d.last_error, /UniFi nicht erreichbar/);
    // the UDM is the controller: no answer from it is an outage of the UDM
    d = await check(udm.id);
    d = await check(udm.id);
    assert.equal(d.status, 'down');
    assert.match(d.last_error, /UniFi nicht erreichbar/);
  } finally {
    silent = false;
  }
  assert.equal((await check(nas.id)).last_error, null);
  assert.equal((await check(udm.id)).status, 'up');
});

test('without a MAC address there is nothing to look up', async () => {
  const r = await admin.post('/api/net-devices', { hostname: 'ohne MAC', ip: '192.0.2.30', monitor: 'unifi' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /MAC-Adresse/);

  const plain = await admin.post('/api/net-devices', { hostname: 'Drucker', ip: '192.0.2.31', monitor: 'none' });
  const withMac = await admin.post('/api/net-devices', { hostname: 'Kamera', ip: '192.0.2.32', mac: '22:33:44:55:66:77', monitor: 'none' });
  const bulk = await admin.post('/api/net-devices/bulk', { ids: [plain.data.id, withMac.data.id], action: 'set', values: { monitor: 'unifi' } });
  assert.equal(bulk.status, 400);
  assert.match(bulk.data.error, /„Drucker“/);
  // nothing was changed: one transaction
  assert.equal((await admin.get(`/api/net-devices/${withMac.data.id}`)).data.monitor, 'none');

  const ok = await admin.post('/api/net-devices/bulk', { ids: [withMac.data.id], action: 'set', values: { monitor: 'unifi' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  // and the MAC cannot be taken away while UniFi needs it
  const clear = await admin.put(`/api/net-devices/${withMac.data.id}`, { mac: '' });
  assert.equal(clear.status, 400);
});

const finished = async () => {
  for (let i = 0; i < 200; i++) {
    const j = (await admin.get('/api/net-devices/unifi/import')).data;
    if (j?.done) return j;
    await sleep(200);
  }
  throw new Error('Übernahme wird nicht fertig');
};

test('the import sets the status from UniFi for all, when asked to', async () => {
  const devices = (await admin.get('/api/net-devices')).data;
  for (const d of devices) await admin.del(`/api/net-devices/${d.id}`);
  const r = await admin.post('/api/net-devices/unifi/import', {
    monitor: 'unifi', items: DEVICES.map((x) => ({ mac: x.mac, action: 'create' })),
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const job = await finished();
  assert.deepEqual(job.results.map((x) => x.how), ['unifi', 'unifi', 'unifi'], JSON.stringify(job.results));
  const saved = (await admin.get('/api/net-devices')).data;
  assert.deepEqual(saved.map((d) => d.monitor), ['unifi', 'unifi', 'unifi']);
  assert.ok(saved.every((d) => d.notify === 1));
});

test('automatically: ping when it answers, UniFi when nothing does', { skip: !hasPing && 'kein ping hier' }, async () => {
  const devices = (await admin.get('/api/net-devices')).data;
  for (const d of devices) await admin.del(`/api/net-devices/${d.id}`);
  // 127.0.0.1 answers ping, 192.0.2.12 (TEST-NET) does not; no SNMP access is stored
  const r = await admin.post('/api/net-devices/unifi/import', { items: [DEVICES[0], DEVICES[1]].map((x) => ({ mac: x.mac, action: 'create' })) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const job = await finished();
  const by = Object.fromEntries(job.results.map((x) => [x.mac, x]));
  assert.equal(by['aa:bb:cc:00:01:01'].how, 'ping', JSON.stringify(by));
  assert.equal(by['aa:bb:cc:00:01:02'].how, 'unifi', JSON.stringify(by));
  assert.match(by['aa:bb:cc:00:01:02'].text, /auch kein Ping/);
});
