// Several network plans: one for each UniFi controller (named like it), more made by hand, and "all" of them
// together with VPN lines between them. Two stand-in controllers play home and the parents' house.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import Database from 'better-sqlite3';
import { after, before, test } from 'node:test';
import { freePort, setupAdmin, startServer } from './helpers.js';

let server;
let admin;
const controllers = [];
const ports = {};

const mac = (site, n) => `aa:bb:${site}:00:00:${String(n).padStart(2, '0')}`;
const SITES = {
  home: [
    { mac: mac('01', 1), ip: '10.9.0.1', name: 'Gateway Zuhause', model: 'UDMPRO', type: 'udm', state: 1 },
    { mac: mac('01', 2), ip: '10.9.0.2', name: 'Switch Zuhause', model: 'USL16LP', type: 'usw', state: 1, uplink: { uplink_mac: mac('01', 1), uplink_remote_port: 1, port_idx: 1 } },
  ],
  // the parents use 192.168.1.0/24, like the printer at home
  parents: [
    { mac: mac('02', 1), ip: '192.168.1.1', name: 'Gateway Eltern', model: 'UCGULTRA', type: 'ucg', state: 1 },
    { mac: mac('02', 2), ip: '192.168.1.2', name: 'AP Eltern', model: 'U6LR', type: 'uap', state: 1, uplink: { uplink_mac: mac('02', 1), uplink_remote_port: 2, port_idx: 1 } },
  ],
};
const CLIENTS = { home: [], parents: [{ mac: 'aa:bb:02:00:00:99', ip: '192.168.1.80', name: 'Tablet', is_wired: false, ap_mac: mac('02', 2), essid: 'Eltern' }] };

async function controller(site) {
  const s = http.createServer((req, res) => {
    const send = (data) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data })); };
    if (req.url === '/proxy/network/api/s/default/stat/device') return send(SITES[site]);
    if (req.url === '/proxy/network/api/s/default/stat/sta') return send(CLIENTS[site]);
    res.statusCode = 404;
    res.end('{}');
  });
  const port = await freePort();
  await new Promise((r) => s.listen(port, '127.0.0.1', r));
  controllers.push(s);
  ports[site] = port;
}

before(async () => {
  await controller('home');
  await controller('parents');
  server = await startServer();
  admin = await setupAdmin(server);
});

after(async () => {
  await server?.stop();
  await Promise.all(controllers.map((c) => new Promise((r) => c.close(r))));
});

const ok = (r) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const plans = async () => ok(await admin.get('/api/net-plans'));
const view = async (plan) => ok(await admin.get(`/api/net-plan?plan=${plan}`));
const keys = (v) => v.nodes.filter((n) => !n.foreign).map((n) => n.key).sort();
const ids = {};

test('a new installation has one plan; a controller can take it over and gives it its name', async () => {
  const [first, ...rest] = await plans();
  assert.equal(rest.length, 0);
  assert.equal(first.main, true);
  assert.equal(first.unifi, false);
  ids.home = first.id;

  let s = ok(await admin.post('/api/settings/unifi', { plan: first.id, name: 'Daheim', url: `http://127.0.0.1:${ports.home}`, apiKey: 'k1' }));
  assert.deepEqual(s.unifi.map((u) => [u.id, u.name, u.hasKey, u.apiKey]), [[first.id, 'Daheim', true, '']]);
  // a second one brings a plan of its own
  s = ok(await admin.post('/api/settings/unifi', { name: 'Eltern', url: `http://127.0.0.1:${ports.parents}`, apiKey: 'k2' }));
  assert.deepEqual(s.unifi.map((u) => u.name), ['Daheim', 'Eltern']);
  ids.parents = s.unifi[1].id;
  assert.deepEqual((await plans()).map((p) => [p.name, p.main, p.unifi]), [['Daheim', true, true], ['Eltern', false, true]]);

  // names are unique, a controller needs address and key
  assert.equal((await admin.post('/api/settings/unifi', { name: 'eltern', url: 'http://127.0.0.1:9', apiKey: 'x' })).status, 400);
  assert.equal((await admin.post('/api/settings/unifi', { name: 'Ohne Schlüssel', url: 'http://127.0.0.1:9' })).status, 400);
  assert.equal((await admin.post('/api/settings/unifi', { plan: ids.parents, name: 'Doppelt', url: 'http://127.0.0.1:9', apiKey: 'x' })).status, 400);

  // and plans made by hand
  ids.garden = ok(await admin.post('/api/net-plans', { name: 'Gartenhaus' })).id;
  assert.equal((await admin.post('/api/net-plans', { name: 'gartenhaus' })).status, 400);
  assert.equal((await admin.post('/api/net-plans', { name: '  ' })).status, 400);
});

test('every device lands in the plan it belongs to', async () => {
  const add = async (name, body) => { ids[name] = ok(await admin.post('/api/net-devices', { hostname: name, monitor: 'none', ...body })).id; };
  // the same address as the parents' gateway, but set to the home plan: no twin of it
  await add('Drucker', { ip: '192.168.1.1', plan_id: ids.home });
  // known to the controller by its MAC
  await add('AP der Eltern', { ip: '192.168.1.2', mac: mac('02', 2).toUpperCase(), kind: 'Access Point' });
  // by its subnet
  ok(await admin.post('/api/subnets', { name: 'Gartenhaus', cidr: '10.50.0.0/24', plan_id: ids.garden }));
  await add('Kamera', { ip: '10.50.0.9' });
  // by what it is connected to
  await add('NAS', { ip: '10.9.0.20' });
  ok(await admin.post('/api/net-links', { a: `dev:${ids.NAS}`, b: `uni:${mac('01', 2)}`, kind: 'cable' }));
  await add('Hinter der Kamera', {});
  ok(await admin.post('/api/net-links', { a: `dev:${ids['Hinter der Kamera']}`, b: `dev:${ids.Kamera}`, kind: 'cable' }));
  // nothing tells: the main plan
  await add('Irgendwas', { ip: '172.16.0.5' });
  // set by hand wins over everything
  await add('Fest', { ip: '10.50.0.10', plan_id: ids.parents });
  assert.equal((await admin.post('/api/net-devices', { hostname: 'Falsch', plan_id: 9999 })).status, 400);

  const home = await view(ids.home);
  assert.equal(home.plan, ids.home);
  assert.deepEqual(keys(home), [
    `dev:${ids.Drucker}`, `dev:${ids.Irgendwas}`, `dev:${ids.NAS}`, `inet:${ids.home}`, `uni:${mac('01', 1)}`, `uni:${mac('01', 2)}`,
  ].sort());
  const parents = await view(ids.parents);
  assert.deepEqual(keys(parents), [`cl:aa:bb:02:00:00:99`, `dev:${ids['AP der Eltern']}`, `dev:${ids.Fest}`, `inet:${ids.parents}`, `uni:${mac('02', 1)}`].sort());
  assert.equal(parents.nodes.find((n) => n.key === `dev:${ids['AP der Eltern']}`).planBy, 'unifi');
  const garden = await view(ids.garden);
  assert.deepEqual(keys(garden), [`dev:${ids.Kamera}`, `dev:${ids['Hinter der Kamera']}`, `inet:${ids.garden}`].sort());

  // each plan has its own internet in front of its router; only the main plan's is checked by Nexus
  const wan = (v, plan) => v.links.find((l) => l.kind === 'wan' && [l.a, l.b].includes(`inet:${plan}`));
  assert.ok([wan(home, ids.home).a, wan(home, ids.home).b].includes(`uni:${mac('01', 1)}`));
  assert.ok([wan(parents, ids.parents).a, wan(parents, ids.parents).b].includes(`uni:${mac('02', 1)}`));
  assert.equal(parents.nodes.find((n) => n.key === `inet:${ids.parents}`).href, null);

  // the device list keeps getting all of it
  const all = await view('all');
  assert.equal(all.plan, 'all');
  assert.equal(all.nodes.find((n) => n.key === `inet:${ids.parents}`).label, 'Internet · Eltern');
  assert.equal(all.nodes.filter((n) => n.foreign).length, 0);
  assert.equal(ok(await admin.get('/api/net-plan')).nodes.length, all.nodes.length);
});

test('a VPN joins two plans without moving anything from one to the other', async () => {
  const link = ok(await admin.post('/api/net-links', { a: `uni:${mac('01', 1)}`, b: `uni:${mac('02', 1)}`, kind: 'vpn', label: 'WireGuard' }));
  const home = await view(ids.home);
  const far = home.nodes.find((n) => n.key === `uni:${mac('02', 1)}`);
  assert.equal(far.foreign, true);
  assert.equal(far.plan, ids.parents);
  assert.ok(home.links.some((l) => l.kind === 'vpn'));
  // the far end's own lines stay in its plan
  assert.ok(!home.nodes.some((n) => n.key === `uni:${mac('02', 2)}`));
  assert.ok((await view(ids.parents)).nodes.find((n) => n.key === `uni:${mac('01', 1)}`).foreign);
  assert.deepEqual(keys(await view(ids.home)), keys(home));
  ok(await admin.del(`/api/net-links/${link.id}`));
});

test('positions are kept per plan', async () => {
  ok(await admin.put('/api/net-plan/positions', { plan: ids.parents, pos: { [`inet:${ids.parents}`]: [10, 20] } }));
  ok(await admin.put('/api/net-plan/positions', { plan: 'all', pos: { [`inet:${ids.home}`]: [30, 40] } }));
  assert.deepEqual((await view(ids.parents)).pos, { [`inet:${ids.parents}`]: [10, 20] });
  assert.deepEqual((await view(ids.home)).pos, {});
  assert.deepEqual((await view('all')).pos, { [`inet:${ids.home}`]: [30, 40] });
  assert.equal((await admin.put('/api/net-plan/positions', { plan: ids.home, pos: { inet: [1, 1] } })).data.pos.inet, undefined);
});

test('renaming, the main plan, removing a controller and deleting plans', async () => {
  ok(await admin.put(`/api/net-plans/${ids.garden}`, { name: 'Laube', main: true }));
  assert.deepEqual((await plans()).map((p) => [p.name, p.main]), [['Daheim', false], ['Eltern', false], ['Laube', true]]);
  // the plan of a controller is renamed with it
  ok(await admin.put(`/api/settings/unifi/${ids.parents}`, { name: 'Mama & Papa' }));
  assert.equal((await plans()).find((p) => p.id === ids.parents).name, 'Mama & Papa');
  // its key stays where it is when the field is empty
  const s = ok(await admin.get('/api/settings'));
  assert.equal(s.unifi.find((u) => u.id === ids.parents).hasKey, true);

  // without its controller the plan stays, as one made by hand
  ok(await admin.del(`/api/settings/unifi/${ids.parents}`));
  assert.equal((await plans()).find((p) => p.id === ids.parents).unifi, false);
  assert.ok(!(await view(ids.parents)).nodes.some((n) => n.type === 'unifi'));

  // deleting the main plan makes another one the main plan; what was set to it is found out again
  ok(await admin.del(`/api/net-plans/${ids.garden}`));
  const left = await plans();
  assert.deepEqual(left.map((p) => p.name), ['Daheim', 'Mama & Papa']);
  assert.equal(left.filter((p) => p.main).length, 1);
  ok(await admin.del(`/api/net-plans/${ids.parents}`));
  // the device that was set to it is free again: no error, it goes where the plan puts it
  assert.equal(ok(await admin.get(`/api/net-devices/${ids.Fest}`)).plan_id, null);
  assert.equal((await admin.del(`/api/net-plans/${ids.home}`)).status, 400);
  // a plan that is gone: the main plan is shown
  assert.equal((await view(ids.parents)).plan, ids.home);
});

test('an installation from before 1.9 keeps its plan, controller and lines', async () => {
  const old = await startServer();
  ok(await (await setupAdmin(old)).post('/api/net-devices', { hostname: 'Router', ip: '10.1.0.1', kind: 'Router', monitor: 'none' }));
  await old.stop({ keepData: true });
  const file = path.join(old.dataDir, 'homelab.db');
  const db = new Database(file);
  db.exec('DELETE FROM net_plans');
  const set = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  set.run('unifi', JSON.stringify({ url: `http://127.0.0.1:${ports.home}`, apiKey: 'alt', site: 'default', verifyTls: false, neighbors: true }));
  set.run('net_plan', JSON.stringify({ pos: { inet: [5, 6], 'dev:1': [7, 8] } }));
  set.run('unifi_synced', 'true');
  db.prepare("INSERT INTO net_links (a, b, kind) VALUES ('inet', 'dev:1', 'wan')").run();
  db.close();

  const again = await startServer({ dataDir: old.dataDir });
  try {
    const b = again.client();
    await b.login('admin', 'geheim-12345');
    const list = ok(await b.get('/api/net-plans'));
    assert.deepEqual(list.map((p) => [p.name, p.main, p.unifi]), [['Zuhause', true, true]]);
    const id = list[0].id;
    const v = ok(await b.get(`/api/net-plan?plan=${id}`));
    assert.deepEqual(v.pos, { [`inet:${id}`]: [5, 6], 'dev:1': [7, 8] });
    const wan = v.links.find((l) => l.kind === 'wan');
    assert.deepEqual([wan.a, wan.b].sort(), [`dev:1`, `inet:${id}`].sort());
    assert.equal(wan.source, 'manual');
    assert.ok(v.nodes.some((n) => n.type === 'unifi'));
    assert.equal(ok(await b.get('/api/settings')).unifi[0].hasKey, true);
  } finally {
    await again.stop();
  }
});
