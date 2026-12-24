import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { parseCsv, toCsv } from '../src/csv.js';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let admin;
let lea;
let leaId;

before(async () => {
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
  leaId = (await admin.post('/api/users', { username: 'lea', password: PASSWORD, perms: { docs: 'edit', planner: 'edit', inventory: 'edit' } })).data.users.find((u) => u.username === 'lea').id;
  lea = server.client();
  await lea.login('lea', PASSWORD);
});
after(async () => { await server?.stop(); });

const log = async (query = '') => (await admin.get(`/api/audit?${query}`)).data.items;
const line = (e) => [e.username, e.action, e.target].join(' | ');

test('who created, changed and deleted something is kept', async () => {
  const { data: item } = await lea.post('/api/inventory', { name: 'Switch', board_id: 1, location: 'Büro' });
  await lea.put(`/api/inventory/${item.id}`, { location: 'Lager' });
  await lea.del(`/api/inventory/${item.id}`);
  const [gone, moved, made] = await log('area=inventory');
  assert.deepEqual([made, moved, gone].map(line), ['lea | Eintrag angelegt | Switch', 'lea | Eintrag geändert | Switch', 'lea | Eintrag gelöscht | Switch']);
  assert.deepEqual(moved.detail, [{ f: 'Ort', a: 'Büro', b: 'Lager' }]);
  assert.ok(moved.ip);
});

test('typing in a document is one entry, and its text is not in the log', async () => {
  const { data: doc } = await lea.post('/api/docs', { title: 'WLAN' });
  for (const n of [1, 2, 3]) await lea.put(`/api/docs/${doc.id}`, { content: `<p>Kennwort ${n} geheimnis</p>` });
  await lea.put(`/api/docs/${doc.id}`, { content: '<p>Kennwort 3 geheimnis</p>' });
  const [entry] = await log('area=docs');
  assert.equal(line(entry), 'lea | Dokument geändert | WLAN');
  assert.equal(entry.n, 3, 'saving the same again is no change');
  assert.deepEqual(entry.detail, [{ f: 'Text' }]);
  assert.doesNotMatch(JSON.stringify(await log()), /geheimnis/);
});

test('refused and private things are not in the log', async () => {
  const before = (await log()).length;
  assert.equal((await lea.post('/api/services', { name: 'x' })).status, 403);
  await lea.post('/api/planner/tasks', { title: 'Privat 1', private: true });
  const { data: e } = await lea.post('/api/planner/events', { title: 'Privat 2', start_date: '2027-01-01', private: true });
  await lea.put(`/api/planner/events/${e.id}`, { ...e, title: 'Privat 3' });
  await lea.del(`/api/planner/events/${e.id}`);
  assert.equal((await log()).length, before);
  const { data: shared } = await lea.post('/api/planner/events', { title: 'Sommerfest', start_date: '2027-01-01' });
  await lea.put(`/api/planner/events/${shared.id}`, { ...shared, title: 'Privat 4', private: true });
  assert.equal(line((await log('area=planner'))[0]), 'lea | Termin auf privat gestellt | Sommerfest');
  assert.doesNotMatch(JSON.stringify(await log()), /Privat \d/);
});

test('changed rights are spelled out', async () => {
  await admin.put(`/api/users/${leaId}`, { perms: { docs: 'view', planner: 'edit', inventory: 'edit' } });
  const [e] = await log('area=users');
  assert.equal(line(e), 'admin | Konto geändert | lea');
  assert.deepEqual(e.detail, [{ f: 'Dokumente', a: 'bearbeiten', b: 'ansehen' }]);
  await admin.post('/api/users', { username: 'tim', password: PASSWORD, perms: { docs: 'view' } });
  const [made] = await log('area=users');
  assert.equal(made.target, 'tim');
  assert.deepEqual(made.detail.filter((d) => d.f === 'Dokumente'), [{ f: 'Dokumente', a: '', b: 'ansehen' }], 'a new account had no rights before');
});

test('dates are written the way people read them', async () => {
  const { data: item } = await lea.post('/api/inventory', { name: 'Drucker', board_id: 1, purchase_date: '2026-01-31' });
  await lea.put(`/api/inventory/${item.id}`, { purchase_date: '2026-12-24' });
  const [e] = await log('area=inventory&q=drucker');
  assert.deepEqual(e.detail, [{ f: 'Kaufdatum', a: '31.01.2026', b: '24.12.2026' }]);
});

test('secrets in settings stay out', async () => {
  await admin.put('/api/settings/smtp', { host: 'mail.example.org', user: 'nexus', pass: 'sehr-geheim', from: 'a@example.org', to: 'b@example.org' });
  await lea.put('/api/settings/alerts', { email: true });
  const entries = await log('area=settings');
  assert.deepEqual(entries.map(line), ['admin | Einstellungen geändert | E-Mail']);
  assert.doesNotMatch(JSON.stringify(entries), /sehr-geheim/);
});

test('another spelling of the address does not get past the log', async () => {
  const forms = { gross: (id) => `DOCS/${id}`, komma: (id) => `docs/${id}.0`, hoch: (id) => `docs/${id}e0`, hex: (id) => `docs/0x${id.toString(16)}`, plus: (id) => `docs/+${id}`, leer: (id) => `docs/%20${id}`, strich: (id) => `docs/${id}/` };
  for (const [name, form] of Object.entries(forms)) {
    const { data: doc } = await admin.post('/api/docs', { title: `Schreibweise ${name}` });
    assert.equal((await admin.del(`/api/${form(doc.id)}`)).status, 200, name);
    assert.deepEqual((await log(`area=docs&q=gelöscht schreibweise ${name}`)).map(line), [`admin | Dokument gelöscht | Schreibweise ${name}`]);
  }
  await admin.put('/api/Settings/TMDB', { token: 'abc' });
  assert.equal(line((await log('area=settings'))[0]), 'admin | Einstellungen geändert | TMDB');
});

test('sign-ins are kept, a wrong name only as unknown', async () => {
  await server.client().post('/api/auth/login', { username: 'mein-passwort-123', password: 'x' });
  await server.client().post('/api/auth/login', { username: 'lea', password: 'falsch' });
  const text = JSON.stringify(await log('area=login'));
  assert.match(text, /unbekannter Benutzername/);
  assert.match(text, /Anmeldung fehlgeschlagen","target":"lea"/);
  assert.doesNotMatch(text, /mein-passwort-123/);
});

test('it can be searched, filtered and read page by page', async () => {
  assert.deepEqual((await log('q=lager')).map((e) => e.action), ['Eintrag geändert']);
  assert.ok((await log('user=admin')).every((e) => e.username === 'admin'));
  const all = await log('limit=500');
  const pages = [];
  for (let before = ''; ;) {
    const { data } = await admin.get(`/api/audit?limit=3&before=${before}`);
    pages.push(...data.items);
    if (!data.more) break;
    before = `${data.items.at(-1).ts}-${data.items.at(-1).id}`;
  }
  assert.deepEqual(pages.map((e) => e.id), all.map((e) => e.id));
});

test('only admins read it, and nobody can empty it', async () => {
  for (const url of ['/api/audit', '/api/audit.csv', '/api/AUDIT']) assert.equal((await lea.get(url)).status, 403, url);
  assert.equal((await lea.put('/api/audit/settings', { days: 30 })).status, 403);
  assert.equal((await admin.del('/api/audit')).status, 404);
  assert.equal((await admin.put('/api/audit/settings', { days: 1 })).status, 400);
  assert.equal((await admin.put('/api/audit/settings', { days: 90 })).data.days, 90);
});

test('the export opens in a spreadsheet and runs no formulas', async () => {
  await admin.post('/api/docs', { title: '=HYPERLINK("http://x";"y")' });
  const r = await admin.get('/api/audit.csv?area=docs');
  const text = r.data.toString('utf8');
  assert.ok(text.startsWith('\uFEFFZeit;Benutzer;'));
  assert.match(text, /"'=HYPERLINK/);
  assert.ok(parseCsv(text).some((row) => row[5] === '=HYPERLINK("http://x";"y")'));
  const users = parseCsv((await admin.get('/api/audit.csv?area=users')).data.toString('utf8'));
  assert.ok(users.some((row) => row[5] === 'tim' && row[6] === 'Dokumente: ansehen'));
  assert.ok(users.some((row) => row[5] === 'lea' && row[6].includes('Dokumente: bearbeiten → ansehen')));
});

test('CSV: quotes, line breaks, other separators, numbers', () => {
  const rows = [['a;b', 'say "hi"', 'two\nlines', '-5', '+49 123', '']];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
  assert.match(toCsv([['-5', '-5,20']]), /-5;-5,20/);
  assert.deepEqual(parseCsv('Name,Ort\r\n"Meier, Tom",Köln\n\n'), [['Name', 'Ort'], ['Meier, Tom', 'Köln']]);
  assert.deepEqual(parseCsv('a\tb\nc\td'), [['a', 'b'], ['c', 'd']]);
});
