// Amounts of money are typed the German way: "1.299" is one thousand two hundred and ninety-nine, not 1,30.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { amountInput, parseAmount as inBrowser } from '../../web/src/format.js';
import { optAmount, parseAmount } from '../src/util.js';
import { setupAdmin, startServer } from './helpers.js';

test('reading an amount, in the browser and on the server alike', () => {
  const amounts = {
    '1.299': 1299, '1.299,50': 1299.5, '1.234.567,89': 1234567.89, '1299,5': 1299.5, '12,5': 12.5, ',5': 0.5, '12,': 12, 0: 0, '0,99': 0.99,
    '1299.50': 1299.5, '12.5': 12.5, '.5': 0.5, '1,299.50': 1299.5, '1,234,567.89': 1234567.89, '0.125': 0.125, '1.2345': 1.2345,
    ' 1 299,50 € ': 1299.5, '1.299 €': 1299,
  };
  for (const [typed, n] of Object.entries(amounts)) for (const parse of [parseAmount, inBrowser]) assert.equal(parse(typed), n, typed);
  for (const none of ['', '  ', '€', null, undefined]) for (const parse of [parseAmount, inBrowser]) assert.equal(parse(none), null, String(none));
  for (const wrong of ['abc', '-5', '1.29.9', '1.2999,5', '1,2,3', '1.299.', ',', '.', '1e5', '5 Euro', 'Infinity', true, {}, ['5']]) {
    for (const parse of [parseAmount, inBrowser]) assert.ok(Number.isNaN(parse(wrong)), String(wrong));
  }
  assert.equal(parseAmount(12.5), 12.5);
  assert.equal(parseAmount('9'.repeat(1e6)), parseAmount('9'.repeat(60)), 'long input is cut off');
});

test('stored amounts come back into their field unchanged', () => {
  for (const n of [0, 0.5, 12, 1299, 1299.5, 1234567.89]) assert.equal(inBrowser(amountInput(n)), n);
  assert.equal(amountInput(1299.5), '1299,5');
  assert.equal(amountInput(null), '');
  assert.equal(amountInput('1.299,'), '1.299,');
});

test('amounts in a request: whole cents, with a limit', () => {
  assert.equal(optAmount('1.299,505'), 1299.51);
  assert.equal(optAmount(''), null);
  assert.equal(optAmount(0), 0);
  for (const wrong of ['abc', -1, NaN, [1, 2], '1,2,3']) assert.throws(() => optAmount(wrong, 'Preis'), /Preis ist ungültig/, String(wrong));
  for (const huge of [1e300, 1e308, Infinity, '99.999.999']) assert.throws(() => optAmount(huge), /zu hoch \(höchstens 10\.000\.000\)/, String(huge));
});

let server;
let admin;
before(async () => { server = await startServer(); admin = await setupAdmin(server); });
after(() => server?.stop());

test('every module stores the amount that was typed', async () => {
  const ok = async (call) => { const r = await call; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  const tx = await ok(admin.post('/api/finance/transactions', { date: '2026-12-22', amount: '1.299' }));
  assert.equal(tx.amount, 1299);
  assert.equal((await ok(admin.put(`/api/finance/transactions/${tx.id}`, { ...tx, amount: '1.299,50' }))).amount, 1299.5);
  const [meal] = await ok(admin.post('/api/journal/2026-12-22/meals', { meal: 'dinner', title: 'Feier', source: 'out', cost: '1.234' }));
  assert.equal(meal.cost, 1234);
  const trip = await ok(admin.post('/api/travel/trips', { title: 'Rom', start_date: '2027-05-01', end_date: '2027-05-05', budget: '2.500' }));
  assert.equal(trip.budget, 2500);
  assert.equal((await ok(admin.post(`/api/travel/trips/${trip.id}/expenses`, { title: 'Hotel', date: '2027-05-01', currency: 'EUR', amount: '1.234,56' }))).eur, 1234.56);
  const foreign = await ok(admin.post(`/api/travel/trips/${trip.id}/expenses`, { title: 'Pho', date: '2027-05-01', currency: 'VND', amount: '25.000.000', rate: '0,0000365' }));
  assert.deepEqual([foreign.amount, foreign.eur], [25000000, 912.5]);
  assert.equal((await ok(admin.put(`/api/travel/expenses/${foreign.id}`, foreign))).eur, 912.5, 'saving again changes nothing');
  assert.equal((await ok(admin.post(`/api/travel/trips/${trip.id}/expenses`, { title: 'Bus', date: '2027-05-01', currency: 'GBP', amount: '10', rate: '1.085' }))).eur, 10.85, 'a rate is no amount');
  const [board] = await ok(admin.get('/api/inventory-boards'));
  assert.equal((await ok(admin.post('/api/inventory', { name: 'Kamera', board_id: board.id, price: '1.299,00' }))).price, 1299);
});

test('amounts that make no sense are refused', async () => {
  for (const amount of ['1e300', 1e300, 1e308, '-5', 'abc', 0, '']) {
    const r = await admin.post('/api/finance/transactions', { date: '2026-12-22', amount });
    assert.equal(r.status, 400, `${amount}: ${JSON.stringify(r.data)}`);
  }
  const [board] = (await admin.get('/api/inventory-boards')).data;
  for (const price of ['abc', '-5']) assert.equal((await admin.post('/api/inventory', { name: 'Kamera', board_id: board.id, price })).status, 400);
});
