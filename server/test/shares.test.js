import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let anna; // owns everything, is the admin
let ben;
let cleo;
const ids = {};
const ok = async (call) => { const r = await call; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const status = async (call) => (await call).status;
const upload = async (client, url, name, bytes) => {
  const form = new FormData();
  form.append(url.includes('/items/') ? 'files' : 'file', new Blob([bytes]), name);
  const r = await fetch(server.url + url, { method: 'POST', headers: { cookie: client.cookie, 'x-hl': '1' }, body: form });
  return { status: r.status, data: await r.json() };
};
let trip;
let other;
let list;

before(async () => {
  server = await startServer();
  anna = await setupAdmin(server, 'anna', PASSWORD);
  ids.anna = 1;
  for (const [name, perms] of [['ben', { travel: 'edit', food: 'edit', finance: 'edit', planner: 'view' }], ['cleo', { travel: 'view', food: 'view' }], ['dora', { files: 'edit' }]]) {
    ids[name] = (await ok(anna.post('/api/users', { username: name, password: PASSWORD, perms }))).users.find((u) => u.username === name).id;
  }
  ben = server.client();
  await ben.login('ben', PASSWORD);
  cleo = server.client();
  await cleo.login('cleo', PASSWORD);
  trip = await ok(anna.post('/api/travel/trips', { title: 'Rom', start_date: '2027-05-01', end_date: '2027-05-05' }));
  other = await ok(anna.post('/api/travel/trips', { title: 'Überraschung', start_date: '2027-06-01', end_date: '2027-06-05' }));
  // the same number exists in both accounts
  const own = await ok(ben.post('/api/travel/trips', { title: 'Bens Reise', start_date: '2027-05-01', end_date: '2027-05-05' }));
  assert.equal(own.id, trip.id);
  list = (await ok(anna.get('/api/food/meta'))).lists[0];
});
after(() => server?.stop());

const of = (url) => `/api/of/${ids.anna}${url}`;

test('private until shared', async () => {
  assert.deepEqual((await ok(ben.get('/api/travel/trips'))).map((t) => t.title), ['Bens Reise']);
  assert.equal(await status(ben.get(of(`/travel/trips/${trip.id}`))), 404);
  assert.equal(await status(ben.get(of(`/food/lists/${list.id}/items`))), 404);
});

test('only people with the module are offered, and they are told', async () => {
  const share = await ok(anna.get(`/api/travel/trips/${trip.id}/share`));
  assert.deepEqual(share.people.map((p) => [p.name, p.mayEdit]), [['ben', true], ['cleo', false]]);
  assert.deepEqual([share.shared, share.edit], [[], true]);
  assert.deepEqual((await ok(anna.put(`/api/travel/trips/${trip.id}/share`, { people: [ids.ben, ids.cleo, ids.dora, ids.anna, 99] }))).shared, [ids.ben, ids.cleo]);
  assert.ok((await ok(ben.get('/api/alerts'))).some((a) => a.message === 'anna teilt die Reise „Rom“ mit dir'));
  assert.equal((await ok(anna.get('/api/travel/trips'))).find((t) => t.id === trip.id).shared, 2);
  const seen = (await ok(ben.get('/api/travel/trips'))).find((t) => t.owner);
  assert.deepEqual([seen.title, seen.owner, seen.edit], ['Rom', { id: ids.anna, name: 'anna' }, true]);
  assert.equal((await ok(cleo.get('/api/travel/trips')))[0].edit, false);
});

test('a shared trip can be worked on together', async () => {
  const item = await ok(ben.post(of(`/travel/trips/${trip.id}/items`), { title: 'Kolosseum', day: '2027-05-02' }));
  const booking = await ok(ben.post(of(`/travel/trips/${trip.id}/bookings`), { kind: 'stay', title: 'Hotel', start_date: '2027-05-01' }));
  assert.equal((await upload(ben, of(`/travel/bookings/${booking.id}/file`), 'Buchung.pdf', '%PDF')).status, 200);
  const file = (await upload(ben, of(`/travel/items/${item.id}/files`), 'Ticket.txt', 'Eintritt')).data.files[0];
  const full = await ok(anna.get(`/api/travel/trips/${trip.id}`));
  assert.deepEqual([full.items[0].title, full.bookings[0].title, full.owner], ['Kolosseum', 'Hotel', null]);
  assert.equal((await ok(ben.get(of(`/travel/trips/${trip.id}`)))).owner.name, 'anna');
  assert.equal((await cleo.get(of(`/travel/item-files/${file.id}`))).data.toString(), 'Eintritt');
  assert.equal((await cleo.get(of(`/travel/bookings/${booking.id}/file`))).headers.get('content-type'), 'application/pdf');
  assert.deepEqual((await ok(ben.get(`/api/travel/trips/${trip.id}`))).items, [], 'the own trip with the same number is untouched');
  assert.ok((await ok(ben.get('/api/planner/agenda?from=2027-05-01&to=2027-05-03'))).items?.length !== 0);
});

test('looking only', async () => {
  assert.equal(await status(cleo.get(of(`/travel/trips/${trip.id}`))), 200);
  assert.equal(await status(cleo.post(of(`/travel/trips/${trip.id}/items`), { title: 'x' })), 403, 'the account may only look');
  await ok(anna.put(`/api/travel/trips/${trip.id}/share`, { people: [ids.ben, ids.cleo], edit: false }));
  assert.equal(await status(ben.post(of(`/travel/trips/${trip.id}/items`), { title: 'x' })), 403, 'the share is only for looking');
  await ok(anna.put(`/api/travel/trips/${trip.id}/share`, { people: [ids.ben, ids.cleo], edit: true }));
});

test('nothing but the shared trip is open', async () => {
  const hidden = await ok(anna.post(`/api/travel/trips/${other.id}/items`, { title: 'Geheim' }));
  const pack = await ok(anna.post(`/api/travel/trips/${other.id}/packing`, { title: 'Geschenk' }));
  await ok(anna.post('/api/finance/transactions', { date: '2026-12-01', amount: 5, payee: 'Geheim' }));
  const tries = [
    ['get', `/travel/trips/${other.id}`], ['put', `/travel/items/${hidden.id}`], ['del', `/travel/items/${hidden.id}`], ['put', `/travel/packing/${pack.id}`],
    ['get', '/travel/trips'], ['get', `/travel/trips/${trip.id}/review`], ['get', `/travel/trips/${trip.id}/share`], ['put', `/travel/trips/${trip.id}/share`],
    ['del', `/travel/trips/${trip.id}`], ['post', `/travel/trips/${trip.id}/finance`], ['get', `/travel/trips/${trip.id}/photos`], ['get', `/travel/trips/${trip.id}/flights`],
    ['get', '/finance/transactions'], ['get', '/food/meta'], ['get', '/files'], ['get', '/journal'], ['get', '/users'], ['get', '/backup'], ['get', '/settings'],
    ['get', `/food/lists/${list.id}/items`], ['get', '/of/1/travel/trips/1'],
  ];
  for (const [method, url] of tries) {
    const code = await status(ben[method](of(url), method === 'get' ? undefined : {}));
    assert.ok([403, 404].includes(code), `${method} ${url}: ${code}`);
  }
  assert.equal(await status(ben.post(of(`/travel/trips/${trip.id}/packing/import`), { from: other.id })), 403);
  assert.equal((await ok(anna.get(`/api/travel/trips/${other.id}`))).items.length, 1);
});

test('a guest cannot delete from the finances of the owner', async () => {
  const booking = await ok(anna.post(`/api/travel/trips/${trip.id}/bookings`, { kind: 'stay', title: 'Pension', start_date: '2027-05-01', cost: 80 }));
  await ok(anna.post(`/api/travel/trips/${trip.id}/finance`, { entries: [{ type: 'booking', id: booking.id }] }));
  const booked = async () => (await ok(anna.get('/api/finance/transactions'))).filter((t) => t.amount === 80);
  const [tx] = await booked();
  assert.ok(tx);
  await ok(ben.del(of(`/travel/bookings/${booking.id}?finance=delete`)));
  assert.equal((await ok(anna.get(`/api/travel/trips/${trip.id}`))).bookings.some((b) => b.id === booking.id), false);
  assert.deepEqual(await booked(), [tx]);
  await ok(anna.del(`/api/finance/transactions/${tx.id}`));
});

test('a shared shopping list, and whoever shops pays', async () => {
  await ok(anna.put(`/api/food/lists/${list.id}/share`, { people: [ids.ben] }));
  const shared = (await ok(ben.get('/api/food/meta'))).lists.find((l) => l.owner);
  assert.deepEqual([shared.name, shared.owner.name, shared.edit], [list.name, 'anna', true]);
  const { items } = await ok(ben.post(of(`/food/lists/${list.id}/items`), { items: [{ name: 'Milch', recipe_id: 7 }] }));
  assert.equal(items[0].recipe_id, null, 'a recipe of the other account is not linked');
  assert.equal((await ok(anna.get(`/api/food/lists/${list.id}/items`))).items[0].name, 'Milch');
  await ok(ben.put(of(`/food/items/${items[0].id}`), { checked: true }));
  const done = await ok(ben.post(of(`/food/lists/${list.id}/checkout`), { amount: '2,49', store: 'Markt' }));
  assert.equal(done.booked, true);
  assert.deepEqual((await ok(ben.get('/api/finance/transactions'))).map((t) => [t.payee, t.amount]), [['Markt', 2.49]]);
  assert.deepEqual((await ok(anna.get('/api/finance/transactions'))).map((t) => t.payee), ['Geheim']);
  assert.equal((await ok(anna.get('/api/food/trips')))[0].fin_tx_id, null);
  assert.equal(await status(cleo.get(of(`/food/lists/${list.id}/items`))), 404);
});

test('leaving, taking back and deleting', async () => {
  assert.equal(await status(cleo.del(`/api/travel/shared/${ids.anna}/${trip.id}`)), 200);
  assert.equal(await status(cleo.get(of(`/travel/trips/${trip.id}`))), 404);
  assert.deepEqual((await ok(anna.get(`/api/travel/trips/${trip.id}/share`))).shared, [ids.ben]);
  await ok(anna.put(`/api/travel/trips/${trip.id}/share`, { people: [] }));
  assert.equal(await status(ben.get(of(`/travel/trips/${trip.id}`))), 404);
  await ok(anna.put(`/api/travel/trips/${trip.id}/share`, { people: [ids.ben] }));
  await ok(anna.del(`/api/travel/trips/${trip.id}`));
  assert.deepEqual((await ok(ben.get('/api/travel/trips'))).map((t) => t.title), ['Bens Reise']);
});
