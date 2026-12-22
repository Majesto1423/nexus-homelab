// The global search (Strg K): what it finds, how much of it, and that rights apply to every hit.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let admin;
before(async () => { server = await startServer(); admin = await setupAdmin(server, 'admin', PASSWORD); });
after(() => server?.stop());

const ok = async (call) => { const r = await call; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const find = (q, who = admin) => ok(who.get(`/api/search?q=${encodeURIComponent(q)}`));

test('finds drawings, meals and expenses', async () => {
  const drawing = await ok(admin.post('/api/drawings', { title: 'Skizze Zebrafink', width: 200, height: 100 }));
  await ok(admin.post('/api/food/plan', { date: '2027-02-10', meal: 'lunch', title: 'Zebrakuchen' }));
  await ok(admin.post('/api/journal/2027-02-11/meals', { meal: 'dinner', title: 'Zebranudeln', place: 'Bei Nina', source: 'out' }));
  const tx = await ok(admin.post('/api/finance/transactions', { date: '2027-02-12', amount: 23.4, payee: 'Zebra Baumarkt', category: 'Haushalt', note: 'Dübel' }));

  const hits = await find('zebra');
  const of = (type) => hits.find((h) => h.type === type);
  assert.deepEqual(hits.map((h) => h.type).sort(), ['drawing', 'eaten', 'expense', 'meal']);
  assert.equal(of('drawing').url, `/draw/${drawing.id}`);
  assert.equal(of('meal').url, '/food?date=2027-02-10');
  assert.match(of('meal').sub, /Mittagessen.*10\.02\.2027/);
  assert.equal(of('eaten').url, '/journal/2027-02-11');
  assert.equal(of('expense').url, `/finance/transactions?month=2027-02&tx=${tx.id}`);
  assert.match(of('expense').sub, /^23,40\s€ · Haushalt · .*12\.02\.2027$/);

  assert.deepEqual((await find('23,40')).map((h) => h.type), ['expense'], 'by amount');
  assert.deepEqual((await find('dübel')).map((h) => h.type), ['expense'], 'by note');
  assert.deepEqual((await find('bei nina')).map((h) => h.type), ['eaten'], 'by place');
});

test('shows only the newest of what comes back all the time', async () => {
  for (let i = 1; i <= 9; i++) await ok(admin.post('/api/finance/transactions', { date: `2027-03-0${i}`, amount: i, payee: 'Quellmarkt' }));
  await ok(admin.post('/api/docs', { title: 'Quellmarkt Öffnungszeiten' }));
  const hits = await find('quellmarkt');
  assert.equal(hits[0].type, 'doc', 'the entry that exists once comes first');
  assert.deepEqual(hits.filter((h) => h.type === 'expense').map((h) => /(\d\d)\.03/.exec(h.sub)[1]), ['09', '08', '07', '06', '05']);
});

test('expenses are no cross-references of a document', async () => {
  const doc = await ok(admin.post('/api/docs', { title: 'Notiz' }));
  await ok(admin.put(`/api/docs/${doc.id}`, { content: '<p>Quellmarkt und Zebranudeln</p>' }));
  assert.deepEqual(await ok(admin.get(`/api/links?type=doc&id=${doc.id}`)), []);
});

test('without a right there are no hits either', async () => {
  await ok(admin.post('/api/users', { username: 'lea', password: PASSWORD, perms: { finance: 'edit' } }));
  const lea = server.client();
  await lea.login('lea', PASSWORD);
  assert.deepEqual(await find('zebra', lea), [], 'the expenses of others stay private');
  await ok(lea.post('/api/finance/transactions', { date: '2027-02-12', amount: 5, payee: 'Zebra' }));
  assert.deepEqual((await find('zebra', lea)).map((h) => h.type), ['expense']);

  const { users } = await ok(admin.get('/api/users'));
  await ok(admin.put(`/api/users/${users.find((u) => u.username === 'lea').id}`, { perms: { planner: 'view' } }));
  assert.deepEqual(await find('zebra', lea), []);
});

test('the search in the documents looks at the text', async () => {
  const doc = await ok(admin.post('/api/docs', { title: 'Übersicht Netz', folder: 'Keller', content: '<p><strong>Äpfel</strong> und Bir<em>nen</em> im Regal</p>' }));
  const docs = async (q) => (await ok(admin.get(`/api/docs?q=${encodeURIComponent(q)}`))).map((d) => d.id);
  for (const q of ['übersicht', 'ÜBERSICHT', 'äpfel', 'birnen', 'keller', 'regal übersicht', '  Netz ']) assert.deepEqual(await docs(q), [doc.id], q);
  for (const q of ['strong', '<p>', 'regal dachboden']) assert.deepEqual(await docs(q), [], q);
  const [hit] = await ok(admin.get('/api/docs?q=%C3%A4pfel'));
  assert.deepEqual([hit.excerpt, hit.words, hit.images, 'content' in hit], ['Äpfel und Birnen im Regal', 5, 0, false]);
  const all = await ok(admin.get('/api/docs?full=1'));
  assert.match(all.find((d) => d.id === doc.id).content, /<strong>/, 'the export gets the whole documents');
});
