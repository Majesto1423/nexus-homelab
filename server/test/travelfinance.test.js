// Costs of a trip that were taken over into Finanzen stay in step with the trip.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

let server;
let admin;
before(async () => { server = await startServer(); admin = await setupAdmin(server); });
after(() => server?.stop());

const ok = async (call) => { const r = await call; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const finance = () => ok(admin.get('/api/finance/transactions'));
const txOf = async (row) => (await finance()).find((t) => t.id === row.fin_tx_id);

// a trip with one cost of each kind, all of them in Finanzen
async function bookedTrip(title = 'Rom') {
  const trip = await ok(admin.post('/api/travel/trips', { title, start_date: '2027-05-01', end_date: '2027-05-05' }));
  const booking = await ok(admin.post(`/api/travel/trips/${trip.id}/bookings`, { kind: 'stay', title: 'Hotel Roma', start_date: '2027-05-01', end_date: '2027-05-05', cost: 100 }));
  const item = await ok(admin.post(`/api/travel/trips/${trip.id}/items`, { title: 'Kolosseum', day: '2027-05-02', cost: 30 }));
  const expense = await ok(admin.post(`/api/travel/trips/${trip.id}/expenses`, { title: 'Pizza', date: '2027-05-03', amount: 12 }));
  const packing = await ok(admin.post(`/api/travel/trips/${trip.id}/packing`, { title: 'Sonnencreme' }));
  await ok(admin.put(`/api/travel/packing/${packing.id}`, { buy: 2, price: 8 }));
  const entries = [['booking', booking], ['item', item], ['expense', expense], ['packing', packing]].map(([type, r]) => ({ type, id: r.id }));
  assert.deepEqual(await ok(admin.post(`/api/travel/trips/${trip.id}/finance`, { entries })), { added: 4 });
  assert.deepEqual(await ok(admin.post(`/api/travel/trips/${trip.id}/finance`, { entries })), { added: 0 }, 'nothing twice');
  const full = await ok(admin.get(`/api/travel/trips/${trip.id}`));
  return { trip: full, booking: full.bookings[0], item: full.items[0], expense: full.expenses[0], packing: full.packing[0] };
}

test('a later change of a cost arrives in Finanzen', async () => {
  const { booking, item, expense, packing } = await bookedTrip();
  assert.deepEqual((({ date, amount, payee, note, category }) => ({ date, amount, payee, note, category }))(await txOf(booking)),
    { date: '2027-05-01', amount: 100, payee: 'Hotel Roma', note: 'Reise: Rom', category: 'Urlaub' });

  await ok(admin.put(`/api/travel/bookings/${booking.id}`, { ...booking, cost: '250', title: 'Hotel Napoli', start_date: '2027-05-02' }));
  let tx = await txOf(booking);
  assert.deepEqual([tx.amount, tx.payee, tx.date], [250, 'Hotel Napoli', '2027-05-02']);

  await ok(admin.put(`/api/travel/items/${item.id}`, { ...item, cost: '35,50', day: '2027-05-04' }));
  tx = await txOf(item);
  assert.deepEqual([tx.amount, tx.payee, tx.date], [35.5, 'Kolosseum', '2027-05-04']);

  await ok(admin.put(`/api/travel/expenses/${expense.id}`, { ...expense, amount: 14, currency: 'GBP', rate: '1,1' }));
  tx = await txOf(expense);
  assert.deepEqual([tx.amount, tx.note], [15.4, 'Reise: Rom · 14,00 GBP zu 1.1']);

  await ok(admin.put(`/api/travel/packing/${packing.id}`, { price: '9,90' }));
  assert.equal((await txOf(packing)).amount, 9.9);
});

test('a correction made in Finanzen survives changes elsewhere', async () => {
  const { booking } = await bookedTrip('Oslo');
  const tx = await txOf(booking);
  // paid in January, and three euros more than planned
  await ok(admin.put(`/api/finance/transactions/${tx.id}`, { ...tx, date: '2027-01-10', amount: 103, note: 'Anzahlung' }));
  await ok(admin.put(`/api/travel/bookings/${booking.id}`, { ...booking, notes: 'Schlüssel an der Bar', start_date: '2027-05-02' }));
  let now = await txOf(booking);
  assert.deepEqual([now.date, now.amount, now.note, now.category], ['2027-01-10', 103, 'Anzahlung', 'Urlaub']);
  await ok(admin.put(`/api/travel/bookings/${booking.id}`, { ...booking, cost: 120 }));
  now = await txOf(booking);
  assert.deepEqual([now.date, now.amount, now.note], ['2027-01-10', 120, 'Anzahlung'], 'a new price counts');
});

test('a cost that no longer exists leaves Finanzen', async () => {
  const { booking, item, packing } = await bookedTrip('Bern');
  assert.equal((await ok(admin.put(`/api/travel/bookings/${booking.id}`, { ...booking, cost: '' }))).fin_tx_id, null);
  assert.equal((await ok(admin.put(`/api/travel/items/${item.id}`, { ...item, cost: 0 }))).fin_tx_id, null);
  assert.equal((await ok(admin.put(`/api/travel/packing/${packing.id}`, { buy: 0 }))).fin_tx_id, null);
  for (const row of [booking, item, packing]) assert.equal(await txOf(row), undefined);
});

test('moving the trip or its plan moves the expenses of the plan', async () => {
  const { trip, booking, item, packing } = await bookedTrip('Wien');
  const bought = (await txOf(packing)).date;
  await ok(admin.post(`/api/travel/trips/${trip.id}/items/order`, { items: [{ id: item.id, day: '2027-05-05' }] }));
  assert.equal((await txOf(item)).date, '2027-05-05');
  await ok(admin.put(`/api/travel/trips/${trip.id}`, { ...trip, title: 'Wien im Juni', start_date: '2027-06-01', end_date: '2027-06-05' }));
  assert.equal((await txOf(item)).date, '2027-06-05');
  assert.equal((await txOf(item)).note, 'Reise: Wien im Juni');
  assert.equal((await txOf(booking)).date, '2027-05-01', 'a booking has its own date');
  assert.equal((await txOf(packing)).date, bought, 'bought on that day');
});

test('deleting: the expenses stay in Finanzen unless they are to go as well', async () => {
  const kept = await bookedTrip('Paris');
  await ok(admin.del(`/api/travel/bookings/${kept.booking.id}`));
  await ok(admin.del(`/api/travel/items/${kept.item.id}`));
  await ok(admin.del(`/api/travel/trips/${kept.trip.id}`));
  for (const row of [kept.booking, kept.item, kept.expense, kept.packing]) assert.ok(await txOf(row));

  const gone = await bookedTrip('Lyon');
  await ok(admin.del(`/api/travel/bookings/${gone.booking.id}?finance=delete`));
  assert.equal(await txOf(gone.booking), undefined);
  assert.ok(await txOf(gone.item), 'only its own expense');
  await ok(admin.del(`/api/travel/packing/${gone.packing.id}?finance=delete`));
  assert.equal(await txOf(gone.packing), undefined);
  await ok(admin.del(`/api/travel/expenses/${gone.expense.id}`));
  assert.equal(await txOf(gone.expense), undefined);
  await ok(admin.del(`/api/travel/trips/${gone.trip.id}?finance=delete`));
  assert.equal(await txOf(gone.item), undefined);
  assert.ok(await txOf(kept.booking), 'other trips keep theirs');

  const list = await bookedTrip('Nizza');
  await ok(admin.post(`/api/travel/trips/${list.trip.id}/packing/reset`, { clear: true }));
  assert.ok(await txOf(list.packing));
  const list2 = await bookedTrip('Cannes');
  await ok(admin.post(`/api/travel/trips/${list2.trip.id}/packing/reset?finance=delete`, { clear: true }));
  assert.equal(await txOf(list2.packing), undefined);
  assert.ok(await txOf(list2.booking));
});

test('ticking off an entry keeps what was changed on another device', async () => {
  const { item } = await bookedTrip('Porto');
  await ok(admin.put(`/api/travel/items/${item.id}`, { ...item, title: 'Livraria Lello', cost: 8, notes: 'Karten vorher kaufen', time: '10:30' }));
  const ticked = await ok(admin.put(`/api/travel/items/${item.id}`, { done: true }));
  assert.deepEqual([ticked.done, ticked.title, ticked.cost, ticked.notes, ticked.time, ticked.day], [1, 'Livraria Lello', 8, 'Karten vorher kaufen', '10:30', item.day]);
  assert.equal((await txOf(item)).amount, 8);
  const cleared = await ok(admin.put(`/api/travel/items/${item.id}`, { notes: '', time: null }));
  assert.deepEqual([cleared.done, cleared.notes, cleared.time], [1, null, null], 'an empty field is a change too');
  assert.equal((await admin.put(`/api/travel/items/${item.id}`, { title: '' })).status, 400);
});
