// What the planner's quick-add line understands (web/src/planner.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDay, parseQuick } from '../../web/src/planner.js';

const TODAY = '2026-12-22'; // a Tuesday
const LISTS = [{ id: 1, name: 'Eingang' }, { id: 2, name: 'Haushalt' }];
// only the recognised parts, the empty ones left out
const parse = (input, today = TODAY) => {
  const { chips, kind, ...rest } = parseQuick(input, { lists: LISTS, today });
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null && v !== 0));
};

test('days that exist', () => {
  for (const d of ['2026-12-22', '2028-02-29']) assert.equal(isDay(d), true, d);
  for (const d of ['2027-02-29', '2026-04-31', '2026-13-01', '2026-1-1', '', null, undefined]) assert.equal(isDay(d), false, String(d));
});

test('the usual lines', () => {
  assert.deepEqual(parse('Müll rausbringen jeden Do 18 Uhr #haushalt !!'),
    { title: 'Müll rausbringen', date: '2026-12-24', time: '18:00', repeat: { every: 1, unit: 'week', days: [4] }, priority: 2, listId: 2 });
  assert.deepEqual(parse('Zahnarzt 12.1. 9:30-10:15 @Praxis'), { title: 'Zahnarzt', date: '2027-01-12', time: '09:30', endTime: '10:15', location: 'Praxis' });
  assert.deepEqual(parse('Anrufen morgen um 9 erinnere 1h'), { title: 'Anrufen', date: '2026-12-23', time: '09:00', remind: 60 });
  assert.deepEqual(parse('Bezahlen 24.12.2026 #gibtsnicht'), { title: 'Bezahlen #gibtsnicht', date: '2026-12-24' });
});

test('a day that does not exist stays in the title', () => {
  assert.deepEqual(parse('Müll 31.4.2027'), { title: 'Müll 31.4.2027' });
  assert.deepEqual(parse('Müll 31.2.'), { title: 'Müll 31.2.' });
  assert.deepEqual(parse('Müll 30.4.27'), { title: 'Müll', date: '2027-04-30' });
  assert.deepEqual(parse('Schalttag 29.2.'), { title: 'Schalttag', date: '2028-02-29' });
});
