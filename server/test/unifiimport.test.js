// Devices from UniFi into Netzwerk → Geräte (Geräte → „Aus UniFi“): a stand-in controller and a real SNMP agent
// on 127.0.0.1. Addresses elsewhere on the loopback net get no SNMP answer.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import snmp from 'net-snmp';
import { freePort, setupAdmin, startServer } from './helpers.js';

let server;
let admin;
let controller;
let agent;
let snmpPort;

const DEVICES = [
  { mac: 'aa:bb:cc:00:00:01', ip: '127.0.0.1', name: 'Switch Büro', model: 'USW-Lite-8-PoE', type: 'usw', state: 1 },
  { mac: 'aa:bb:cc:00:00:02', ip: '127.0.0.2', name: 'AP Flur', model: 'U6-Lite', type: 'uap', state: 1 },
  { mac: 'aa:bb:cc:00:00:03', ip: '127.0.0.3', name: 'AP Garten', model: 'U6-Mesh', type: 'uap', state: 0 },
  { mac: 'aa:bb:cc:00:00:04', ip: '127.0.0.4', name: 'Switch Keller', model: 'USW-24', type: 'usw', state: 1 },
];
const CLIENTS = [{ mac: 'bc:24:11:00:00:05', ip: '127.0.0.5', hostname: 'vm-test', is_wired: true, sw_mac: 'aa:bb:cc:00:00:01', sw_port: 3 }];

before(async () => {
  controller = http.createServer((req, res) => {
    const send = (data) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data })); };
    if (req.headers['x-api-key'] !== 'test-key') { res.statusCode = 401; return res.end('{}'); }
    if (req.url === '/proxy/network/api/s/default/stat/device') return send(DEVICES);
    if (req.url === '/proxy/network/api/s/default/stat/sta') return send(CLIENTS);
    res.statusCode = 404;
    res.end('{}');
  });
  const httpPort = await freePort();
  await new Promise((r) => controller.listen(httpPort, '127.0.0.1', r));

  snmpPort = await freePort();
  agent = snmp.createAgent({ port: snmpPort, address: '127.0.0.1', accessControlModelType: snmp.AccessControlModelType.Simple }, () => {});
  agent.getAuthorizer().addCommunity('richtig');
  agent.getMib().registerProvider({
    name: 'sysName', type: snmp.MibProviderType.Scalar, oid: '1.3.6.1.2.1.1.5', scalarType: snmp.ObjectType.OctetString, maxAccess: snmp.MaxAccess['read-only'],
  });
  agent.getMib().setScalarValue('sysName', 'switch-buero');

  server = await startServer();
  admin = await setupAdmin(server);
  const r = await admin.post('/api/settings/unifi', { name: 'Zuhause-UniFi', url: `http://127.0.0.1:${httpPort}`, apiKey: 'test-key', site: 'default' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

after(async () => {
  await server?.stop();
  agent?.close();
  await new Promise((r) => (controller ? controller.close(r) : r()));
});

const profile = async (name, community) => {
  const r = await admin.post('/api/snmp-profiles', { name, version: '2c', community, port: snmpPort });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.id;
};
const devices = async () => (await admin.get('/api/net-devices')).data;
const finished = async () => {
  for (let i = 0; i < 200; i++) {
    const j = (await admin.get('/api/net-devices/unifi/import')).data;
    if (j?.done) return j;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Übernahme wird nicht fertig');
};

test('the list knows which MACs are documented already, in any spelling', async () => {
  assert.deepEqual((await admin.get('/api/net-devices/unifi/ready')).data, { configured: true });
  const r = await admin.post('/api/net-devices', { hostname: 'Mein Kellerswitch', mac: 'AA-BB-CC-00-00-04', ip: '10.0.0.4', location: 'Keller', monitor: 'none' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const list = (await admin.get('/api/net-devices/unifi')).data;
  assert.equal(list.items.length, 5);
  const keller = list.items.find((x) => x.mac === 'aa:bb:cc:00:00:04');
  assert.equal(keller.existing.length, 1);
  assert.equal(keller.existing[0].hostname, 'Mein Kellerswitch');
  assert.equal(list.items.find((x) => x.mac === 'aa:bb:cc:00:00:01').existing.length, 0);
  assert.equal(list.items.find((x) => x.mac === 'aa:bb:cc:00:00:03').online, false);
  const vm = list.items.find((x) => x.client);
  assert.equal(vm.kind, 'VM');
});

test('SNMP when an access answers, ping when none does, SNMP for offline devices', async () => {
  // asked in order of their names: the wrong one first
  const wrong = await profile('A falsch', 'falsch');
  const right = await profile('B richtig', 'richtig');
  const keller = (await devices()).find((d) => d.hostname === 'Mein Kellerswitch');

  const r = await admin.post('/api/net-devices/unifi/import', {
    profile: 'all',
    items: [
      { mac: 'aa:bb:cc:00:00:01', action: 'create' },
      { mac: 'aa:bb:cc:00:00:02', action: 'create' },
      { mac: 'AA:BB:CC:00:00:03', action: 'create' },
      { mac: 'aa:bb:cc:00:00:04', action: 'update', target: keller.id },
    ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.total, 4);
  // one import at a time
  assert.equal((await admin.post('/api/net-devices/unifi/import', { items: [{ mac: 'bc:24:11:00:00:05', action: 'create' }] })).status, 409);

  const job = await finished();
  const by = Object.fromEntries(job.results.map((x) => [x.mac, x]));
  assert.equal(by['aa:bb:cc:00:00:01'].how, 'snmp', JSON.stringify(by['aa:bb:cc:00:00:01']));
  assert.equal(by['aa:bb:cc:00:00:02'].how, 'ping');
  assert.match(by['aa:bb:cc:00:00:02'].text, /3\. Versuch/);
  assert.equal(by['aa:bb:cc:00:00:03'].how, 'offline');
  assert.equal(by['aa:bb:cc:00:00:04'].how, 'ping');

  const list = await devices();
  const sw = list.find((d) => d.mac === 'aa:bb:cc:00:00:01');
  assert.equal(sw.hostname, 'Switch Büro');
  assert.equal(sw.kind, 'Switch');
  assert.equal(sw.monitor, 'snmp');
  assert.equal(sw.snmp_profile, right);
  assert.equal(sw.notes, 'UniFi USW-Lite-8-PoE');
  const ap = list.find((d) => d.mac === 'aa:bb:cc:00:00:02');
  assert.equal(ap.monitor, 'ping');
  assert.equal(ap.snmp_profile, null);
  const garden = list.find((d) => d.mac === 'aa:bb:cc:00:00:03');
  // offline: the access the switch answered to, not simply the first one
  assert.equal(garden.monitor, 'snmp');
  assert.equal(garden.snmp_profile, right);
  assert.notEqual(garden.snmp_profile, wrong);
  // updated: address and monitoring from UniFi, the rest stays
  const k = list.find((d) => d.id === keller.id);
  assert.equal(k.hostname, 'Mein Kellerswitch');
  assert.equal(k.location, 'Keller');
  assert.equal(k.ip, '127.0.0.4');
  assert.equal(k.monitor, 'ping');
  assert.equal(k.kind, 'Switch');
  assert.equal(list.filter((d) => d.mac?.toLowerCase().replace(/-/g, ':') === 'aa:bb:cc:00:00:04').length, 1);
});

test('a MAC that is documented meanwhile is not created twice, unless asked to', async () => {
  const before = (await devices()).length;
  let r = await admin.post('/api/net-devices/unifi/import', { profile: 'all', items: [{ mac: 'aa:bb:cc:00:00:01', action: 'create' }] });
  assert.equal(r.status, 200);
  let job = await finished();
  assert.equal(job.results[0].how, 'error');
  assert.match(job.results[0].text, /Switch Büro/);
  assert.equal((await devices()).length, before);

  r = await admin.post('/api/net-devices/unifi/import', { items: [{ mac: 'aa:bb:cc:00:00:01', action: 'duplicate' }] });
  assert.equal(r.status, 200);
  job = await finished();
  assert.equal(job.results[0].how, 'snmp', JSON.stringify(job.results[0]));
  assert.equal((await devices()).filter((d) => d.mac === 'aa:bb:cc:00:00:01').length, 2);
});

test('bad requests', async () => {
  assert.equal((await admin.post('/api/net-devices/unifi/import', { items: [] })).status, 400);
  assert.equal((await admin.post('/api/net-devices/unifi/import', { items: [{ mac: 'kaputt', action: 'create' }] })).status, 400);
  assert.equal((await admin.post('/api/net-devices/unifi/import', { items: [{ mac: 'aa:bb:cc:00:00:02', action: 'update' }] })).status, 400);
  assert.equal((await admin.post('/api/net-devices/unifi/import', { profile: 9999, items: [{ mac: 'aa:bb:cc:00:00:02', action: 'create' }] })).status, 400);
  // the client has no SNMP: with a single access it is a quick "ping"
  const r = await admin.post('/api/net-devices/unifi/import', { profile: (await admin.get('/api/snmp-profiles')).data[1].id, items: [{ mac: 'bc:24:11:00:00:05', action: 'create' }] });
  assert.equal(r.status, 200);
  const job = await finished();
  assert.equal(job.results[0].how, 'ping');
  assert.equal((await devices()).find((d) => d.mac === 'bc:24:11:00:00:05').kind, 'VM');
});
