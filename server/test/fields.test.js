// What the forms of the homelab accept, and that older entries stay editable.
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, test } from 'node:test';
import Database from 'better-sqlite3';
import { setupAdmin, startServer } from './helpers.js';

let server;
let admin;
let board;
let rack;
before(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  board = (await admin.post('/api/inventory-boards', { name: 'Geräte' })).data;
  rack = (await admin.post('/api/racks', { name: 'Schrank', units: 24 })).data;
});
after(() => server?.stop());

const refused = async (url, base, cases) => {
  for (const [field, value, reason] of cases) {
    const r = await admin.post(url, { ...base, [field]: value });
    assert.equal(r.status, 400, `${field} = ${JSON.stringify(value)?.slice(0, 60)}`);
    assert.match(r.data.error, reason, `${field} = ${JSON.stringify(value)?.slice(0, 60)}`);
  }
};
const LONG = 'x'.repeat(201);

test('network devices', async () => {
  const base = { hostname: 'nas', ip: '192.168.1.10', mac: 'AA-BB-CC-DD-EE-FF', vlan: '20', monitor: 'none' };
  await refused('/api/net-devices', base, [
    ['ip', '999.1.1.1', /IP-Adresse: „999\.1\.1\.1“ ist keine gültige IP-Adresse/], ['ip', 'nas.local', /keine gültige IP/], ['ip', ['10.0.0.1'], /falsche Format/],
    ['mac', 'keine-mac', /keine gültige MAC-Adresse/], ['vlan', 5000, /zwischen 0 und 4094/], ['vlan', 'abc', /VLAN-ID/],
    ['hostname', '   ', /Bitte einen Hostnamen/], ['hostname', '', /Bitte einen Hostnamen/], ['hostname', { a: 1 }, /falsche Format/], ['hostname', LONG, /höchstens 200 Zeichen/],
    ['inventory_id', 999, /Inventar-Eintrag gibt es nicht mehr/],
  ]);
  const d = (await admin.post('/api/net-devices', base)).data;
  assert.deepEqual([d.ip, d.mac, d.vlan], ['192.168.1.10', 'AA-BB-CC-DD-EE-FF', 20]);
  const v6 = await admin.post('/api/net-devices', { hostname: ' drucker ', ip: ' fd00::12 ' });
  assert.deepEqual([v6.data.hostname, v6.data.ip], ['drucker', 'fd00::12']);
  assert.equal((await admin.put(`/api/net-devices/${d.id}`, { ip: '' })).data.ip, null, 'may be emptied');
});

test('subnets', async () => {
  const base = { name: 'Heimnetz', cidr: '192.168.1.0/24', gateway: '192.168.1.1', dns: '192.168.1.1, 9.9.9.9', dhcp_range: '192.168.1.100 – 192.168.1.200' };
  await refused('/api/subnets', base, [
    ['gateway', '10.0.0.1', /10\.0\.0\.1 liegt nicht im Netz 192\.168\.1\.0\/24/], ['gateway', '192.168.1.300', /keine gültige IP/], ['dns', 'router', /keine gültige IP/],
    ['dhcp_range', '10.0.0.5 – 10.0.0.9', /liegt nicht im Netz/], ['dhcp_range', 'ab 100', /DHCP-Bereich bitte so/], ['cidr', 5, /Format 192/], ['cidr', '', /Format 192/], ['name', ' ', /Namen angeben/], ['name', ['x'], /falsche Format/],
  ]);
  const s = (await admin.post('/api/subnets', base)).data;
  assert.equal(s.cidr, '192.168.1.0/24');
  // the whole form is sent, the net moves and the gateway does not
  assert.match((await admin.put(`/api/subnets/${s.id}`, { ...base, cidr: '10.1.0.0/24' })).data.error, /liegt nicht im Netz 10\.1\.0\.0\/24/);
  assert.equal((await admin.put(`/api/subnets/${s.id}`, { ...base, cidr: '10.1.0.7/24', gateway: '10.1.0.1', dhcp_range: '' })).data.cidr, '10.1.0.0/24');
  assert.equal((await admin.post('/api/subnets', { name: 'Punkt zu Punkt', cidr: '203.0.113.9/32', gateway: '172.31.1.1' })).status, 200);
});

test('services', async () => {
  const base = { name: 'Portal', url: 'http://192.168.1.20:8123', check_type: 'none' };
  await refused('/api/services', base, [
    ['name', '   ', /Bitte einen Namen/], ['name', { x: 1 }, /falsche Format/], ['url', 'javascript:alert(1)', /http:\/\/ oder https:\/\//], ['url', '192.168.1.20:8123', /http:\/\/ oder https:\/\//],
    ['check_type', 'quatsch', /Verfügbarkeits-Check ist ungültig/], ['expect_status', 'ok', /200, 2xx oder 200-299/], ['maintenance', [{ days: [] }], /Wochentag/],
  ]);
  for (const expect_status of ['200', '2xx', '200-299, 401', '200 204', '']) assert.equal((await admin.post('/api/services', { ...base, expect_status })).status, 200, expect_status);
});

test('inventory, rack and documents', async () => {
  await refused('/api/inventory', { name: 'Laptop', board_id: board.id }, [
    ['name', '  ', /Bezeichnung/], ['name', { a: 1 }, /falsche Format/], ['price', 'abc', /Preis/], ['price', -5, /Preis/], ['purchase_date', '2026-02-31', /Kaufdatum/],
    ['warranty_until', 'bald', /Garantie bis/], ['board_id', 999, /Unbekanntes Board/], ['board_id', null, /Board wählen/], ['extra', '{', /Zusatzfelder/],
  ]);
  const item = (await admin.post('/api/inventory', { name: 'Laptop', board_id: String(board.id), price: '1.299,50', extra: { c_1: 'x' } })).data;
  assert.deepEqual([item.board_id, item.price, item.extra], [board.id, 1299.5, '{"c_1":"x"}']);
  await refused('/api/racks', { name: 'R' }, [['units', 0, /zwischen 1 und 60/], ['units', 1e9, /zwischen 1 und 60/], ['name', ' ', /Namen angeben/], ['name', { a: 1 }, /falsche Format/]]);
  assert.equal((await admin.post('/api/racks', { name: 'R' })).data.units, 24);
  await refused(`/api/racks/${rack.id}/devices`, { name: 'Switch', position: 3 }, [
    ['side', 'quatsch', /Montageseite/], ['height', 0, /zwischen 1 und 60/], ['ip', '10.0.0.300', /keine gültige IP/], ['name', '', /Namen angeben/],
  ]);
  assert.equal((await admin.post(`/api/racks/${rack.id}/devices`, { name: 'Switch', position: 3, ip: 'switch.lan' })).status, 200);
  await refused('/api/docs', {}, [['title', { a: 1 }, /Titel/], ['title', 'x'.repeat(200000), /höchstens 300 Zeichen/], ['content', { a: 1 }, /Text/], ['folder', ['x'], /Ordner/]]);
  const doc = (await admin.post('/api/docs', {})).data;
  assert.deepEqual([doc.title, doc.folder, doc.content], ['Neues Dokument', '', '']);
  const saved = (await admin.put(`/api/docs/${doc.id}`, { title: '', folder: 'Netz', content: '<p>x</p>' })).data;
  assert.deepEqual([saved.title, saved.folder, saved.content], ['Ohne Titel', 'Netz', '<p>x</p>']);
  assert.equal((await admin.put(`/api/docs/${doc.id}`, { content: '' })).data.content, '');
  assert.equal((await admin.get('/api/finance/summary?month[]=2026-01')).status, 200);
});

test('an entry from before these checks can still be edited', async () => {
  const db = new Database(path.join(server.dataDir, 'homelab.db'));
  const device = db.prepare("INSERT INTO net_devices (hostname, ip, mac) VALUES ('alt', 'nas.local', 'unbekannt')").run().lastInsertRowid;
  const service = db.prepare("INSERT INTO services (name, url, check_type) VALUES ('Alt', '192.168.1.5', 'none')").run().lastInsertRowid;
  const subnet = db.prepare("INSERT INTO subnets (name, cidr, gateway) VALUES ('Alt', 'irgendwas', '10.0.0.1')").run().lastInsertRowid;
  db.close();
  const d = await admin.put(`/api/net-devices/${device}`, { hostname: 'neu', ip: 'nas.local', mac: 'unbekannt' });
  assert.deepEqual([d.status, d.data.hostname, d.data.ip], [200, 'neu', 'nas.local']);
  assert.equal((await admin.put(`/api/net-devices/${device}`, { ip: 'nas2.local' })).status, 400);
  assert.equal((await admin.put(`/api/services/${service}`, { name: 'Neu', url: '192.168.1.5' })).data.name, 'Neu');
  assert.equal((await admin.put(`/api/subnets/${subnet}`, { name: 'Neu', cidr: 'irgendwas', gateway: '10.0.0.1' })).data.name, 'Neu');
});
