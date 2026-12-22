// The same request arriving twice (double click, second device, an answer that got lost on the way) counts once.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

let server;
let admin;
before(async () => { server = await startServer(); admin = await setupAdmin(server); });
after(() => server?.stop());

const ok = async (call) => { const r = await call; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };

test('a purchase is booked once', async () => {
  const list = (await ok(admin.get('/api/food/meta'))).lists[0];
  const { items } = await ok(admin.post(`/api/food/lists/${list.id}/items`, { text: 'Milch' }));
  await ok(admin.post(`/api/food/lists/${list.id}/items`, { text: 'Brot' }));
  await ok(admin.put(`/api/food/items/${items[0].id}`, { checked: true }));

  const body = { store: 'Rewe', amount: 12.5, book: true, date: '2027-01-02', count: 1 };
  const first = await ok(admin.post(`/api/food/lists/${list.id}/checkout`, body));
  assert.equal(first.booked, true);
  assert.deepEqual(first.items.map((i) => i.name), ['Brot'], 'what was not ticked stays on the list');

  const again = await admin.post(`/api/food/lists/${list.id}/checkout`, body);
  assert.equal(again.status, 409);
  assert.match(again.data.error, /schon abgeschlossen/);
  assert.equal((await ok(admin.get('/api/finance/transactions'))).length, 1);
  assert.equal((await ok(admin.get('/api/food/trips'))).length, 1);
});

test('a repeating task moves on by one date, and back by one', async () => {
  const task = await ok(admin.post('/api/planner/tasks', { title: 'Blumen gießen', due_date: '2027-03-01', repeat: { every: 1, unit: 'week' } }));
  const tick = async (done, due) => (await ok(admin.post(`/api/planner/tasks/${task.id}/done`, { done, due }))).due_date;

  assert.equal(await tick(true, '2027-03-01'), '2027-03-08');
  assert.equal(await tick(true, '2027-03-01'), '2027-03-08', 'the second click means the same day');
  assert.equal(await tick(true, '2027-03-08'), '2027-03-15', 'the next day is ticked off when it is shown');

  assert.equal(await tick(false, '2027-03-08'), '2027-03-08');
  assert.equal(await tick(false, '2027-03-08'), '2027-03-08', 'the second click does not take back the day before as well');

  // moved on another device meanwhile: what is shown is old, but nothing of it was done yet
  await ok(admin.put(`/api/planner/tasks/${task.id}`, { due_date: '2027-03-10' }));
  assert.equal(await tick(true, '2027-03-08'), '2027-03-17');
  // without `due`, as in an old browser tab
  assert.equal(await tick(true, undefined), '2027-03-24');
});
