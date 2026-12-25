import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { parseCsv } from '../src/csv.js';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let admin;
let lea;
let leaId;
let item;
const upload = async (client, id, files) => {
  const form = new FormData();
  for (const [name, bytes] of files) form.append('files', new Blob([bytes]), name);
  const r = await fetch(`${server.url}/api/inventory/${id}/files`, { method: 'POST', headers: { cookie: client.cookie, 'x-hl': '1' }, body: form });
  return { status: r.status, data: await r.json() };
};
const stored = () => fs.readdirSync(path.join(server.dataDir, 'inventory-files'));

before(async () => {
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
  const { data } = await admin.post('/api/users', { username: 'lea', password: PASSWORD, perms: { inventory: 'view' } });
  leaId = data.users.find((u) => u.username === 'lea').id;
  lea = server.client();
  await lea.login('lea', PASSWORD);
  item = (await admin.post('/api/inventory', { name: 'Laptop 7', board_id: 1, serial: 'SN-7', price: '1299,50' })).data;
});
after(() => server?.stop());

test('attachments: upload, open, delete, and gone with the entry', async () => {
  assert.equal((await upload(lea, item.id, [['a.pdf', 'x']])).status, 403);
  assert.equal((await upload(admin, 999, [['a.pdf', 'x']])).status, 404);
  const { data } = await upload(admin, item.id, [['Rechnung März.pdf', '%PDF-1.4'], ['../böse.html', '<script>alert(1)</script>']]);
  assert.deepEqual(data.attachments.map((f) => f.name), ['Rechnung März.pdf', 'böse.html']);
  assert.equal((await admin.get('/api/inventory')).data.find((i) => i.id === item.id).files, 2);
  assert.equal(stored().length, 2);
  const pdf = await lea.get(`/api/inventory/files/${data.attachments[0].id}`);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(pdf.headers.get('content-disposition'), /^inline; filename\*=UTF-8''Rechnung%20M%C3%A4rz\.pdf$/);
  const html = await lea.get(`/api/inventory/files/${data.attachments[1].id}`);
  assert.equal(html.headers.get('content-type'), 'application/octet-stream');
  assert.match(html.headers.get('content-disposition'), /^attachment/);
  assert.match(html.headers.get('content-security-policy'), /sandbox/);
  assert.equal((await lea.del(`/api/inventory/files/${data.attachments[1].id}`)).status, 403);
  assert.equal((await admin.del(`/api/inventory/files/${data.attachments[1].id}`)).data.attachments.length, 1);
  assert.equal(stored().length, 1);
  const other = (await admin.post('/api/inventory', { name: 'Weg damit', board_id: 1 })).data;
  await upload(admin, other.id, [['x.txt', 'x']]);
  assert.equal(stored().length, 2);
  await admin.del(`/api/inventory/${other.id}`);
  assert.equal(stored().length, 1);
});

test('labels carry the address of the entry', async () => {
  const get = (q) => lea.get(`/api/inventory/labels?${q}`);
  const { data } = await get(`ids=${item.id},${item.id},4711&base=http://nexus.test:8080`);
  assert.equal(data.length, 1);
  assert.match(data[0].svg, /^<svg/);
  assert.equal((await get('ids=&base=http://nexus.test')).status, 400);
  assert.equal((await get(`ids=${item.id}&base=javascript:alert(1)`)).status, 400);
});

test('handing out and taking back', async () => {
  const url = `/api/inventory/${item.id}`;
  assert.equal((await lea.post(`${url}/loan`, { person: 'Lea' })).status, 403);
  assert.equal((await lea.get('/api/inventory/people')).status, 403);
  assert.equal((await admin.post(`${url}/loan`, {})).status, 400);
  assert.equal((await admin.post(`${url}/loan`, { person: 'Kim', out_date: '2026-12-10', due_date: '2026-12-01' })).status, 400);
  const out = await admin.post(`${url}/loan`, { user_id: leaId, out_date: '2026-12-01', due_date: '2026-12-10', note: 'mit Netzteil' });
  assert.equal(out.data.loan.person, 'lea');
  assert.match((await admin.post(`${url}/loan`, { person: 'Kim' })).data.error, /schon an lea/);
  assert.ok((await lea.get('/api/alerts')).data.some((a) => /admin hat dir „Laptop 7“ ausgegeben, Rückgabe bis 10\.12\.2026/.test(a.message)));
  assert.equal((await admin.put(`${url}/loan`, { due_date: '2027-01-31' })).data.loan.due_date, '2027-01-31');
  assert.equal((await admin.post(`${url}/return`, { back_date: '2026-11-30' })).status, 400);
  const back = await admin.post(`${url}/return`, { back_date: '2026-12-20', note: 'Kratzer' });
  assert.equal(back.data.loan, null);
  assert.deepEqual(back.data.loans.map((l) => [l.person, l.out_date, l.back_date, l.back_note, l.given_by, l.taken_by]), [['lea', '2026-12-01', '2026-12-20', 'Kratzer', 'admin', 'admin']]);
  assert.equal((await admin.post(`${url}/return`)).status, 409);
  await admin.post(`${url}/loan`, { person: 'Kim Beispiel' });
  assert.deepEqual((await admin.get('/api/inventory/people')).data.recent, ['Kim Beispiel']);
  const actions = (await admin.get('/api/audit?area=inventory')).data.items.map((i) => i.action);
  for (const a of ['Ausgegeben', 'Zurückgenommen', 'Datei angehängt', 'Rückgabe geändert']) assert.ok(actions.includes(a), a);
});

test('the history survives the account', async () => {
  assert.equal((await admin.del(`/api/users/${leaId}`, { username: 'lea' })).status, 200);
  const { loans } = (await admin.get(`/api/inventory/${item.id}`)).data;
  assert.deepEqual(loans.map((l) => l.person), ['Kim Beispiel', 'lea']);
  assert.equal(loans[1].user_id, null);
});

test('export and import with German numbers and dates', async () => {
  await admin.put('/api/inventory-boards/1', { name: 'Hardware', fields: ['category', 'serial'], categories: [], custom: [{ key: 'c_ram1', label: 'RAM', type: 'number' }, { key: 'c_gepr', label: 'Geprüft', type: 'checkbox' }] });
  const text = ['Gerät;Marke;S/N;Gekauft am;Preis (€);RAM;Geprüft;Farbe', 'Monitor;Dell;M-1;24.12.2026;1.234,56;1,5;ja;schwarz', 'Laptop 7;;sn-7;;;;;', 'Maus;;;2026-02-31;;;;', 'Kabel;;;;;;;', 'Kabel;;;;;;;', ';X;;;;;;'].join('\n');
  const look = (await admin.post('/api/inventory/import', { board_id: 1, text })).data;
  assert.deepEqual(look.mapping, ['name', 'manufacturer', 'serial', 'purchase_date', 'price', 'c_ram1', 'c_gepr', '']);
  assert.deepEqual([look.total, look.ready, look.skipped, look.failed], [6, 3, 1, 2]);
  assert.deepEqual(look.errors.map((e) => e.line), [4, 7]);
  assert.equal((await admin.get('/api/inventory')).data.length, 1, 'only looked at');
  assert.match((await admin.post('/api/inventory/import', { board_id: 1, text, mapping: ['name', 'name'] })).data.error, /zwei Spalten/);
  const odd = ['name', '__proto__', 'constructor', 'id', ['price'], null, { key: 'serial' }];
  assert.deepEqual((await admin.post('/api/inventory/import', { board_id: 1, text, mapping: odd })).data.mapping, ['name', '', '', '', '', '', '', ''], 'only the columns it knows');
  assert.equal((await admin.post('/api/inventory/import', { board_id: 1, text, mapping: look.mapping, run: true })).data.done, 3);
  const monitor = (await admin.get('/api/inventory')).data.find((i) => i.name === 'Monitor');
  assert.deepEqual([monitor.price, monitor.purchase_date, monitor.manufacturer, JSON.parse(monitor.extra)], [1234.56, '2026-12-24', 'Dell', { c_ram1: 1.5, c_gepr: true }]);
  assert.ok((await admin.get('/api/inventory-boards')).data[0].fields.includes('price'), 'imported columns become visible');
  assert.equal((await admin.post('/api/inventory/import', { board_id: 1, text, run: true })).status, 400, 'nothing twice');

  const refused = async (body) => (await admin.post('/api/inventory/import', { board_id: 1, text: body })).data.error;
  assert.match(await refused(`Name\n${'a\n'.repeat(2000000)}`), /5\.000 Zeilen/);
  assert.match(await refused(';'.repeat(5000000)), /4 MB/);
  assert.match(await refused(`Name${';'.repeat(300)}\na\n`), /200 Spalten/);
  assert.match(await refused(['Name\na']), /keine Zeilen/);
  const csv = parseCsv((await admin.get('/api/inventory.csv')).data.toString('utf8'));
  const row = Object.fromEntries(csv[0].map((h, i) => [h, csv.find((r) => r[2] === 'Monitor')[i]]));
  assert.deepEqual([row.Preis, row.Kaufdatum, row.RAM, row.Geprüft, row.Board], ['1234,56', '24.12.2026', '1,5', 'Ja', 'Hardware']);
  assert.equal(csv.find((r) => r[2] === 'Laptop 7')[csv[0].indexOf('Ausgegeben an')], 'Kim Beispiel');
});
