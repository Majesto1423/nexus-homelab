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

test('numbers that are no time', () => {
  assert.deepEqual(parse('Kapitel 3-5 lernen'), { title: 'Kapitel 3-5 lernen' });
  assert.deepEqual(parse('Seite 10-12 lesen'), { title: 'Seite 10-12 lesen' });
  assert.deepEqual(parse('Kapitel 3-5 lernen 18-19 Uhr'), { title: 'Kapitel 3-5 lernen', date: TODAY, time: '18:00', endTime: '19:00' });
  for (const range of ['9-10 Uhr', '9-10h', 'von 9 bis 10', '9:00-10', '9-10:00', 'um 9-10', '09:00 – 10:00', '9 bis 10 Uhr']) {
    assert.deepEqual(parse(`Treffen ${range}`), { title: 'Treffen', date: TODAY, time: '09:00', endTime: '10:00' }, range);
  }
});

test('words that are no weekday', () => {
  assert.deepEqual(parse('To Do Liste'), { title: 'To Do Liste' });
  assert.deepEqual(parse('To Do Liste am Do'), { title: 'To Do Liste', date: '2026-12-24' });
  assert.deepEqual(parse('Zahnarzt Do 18 Uhr'), { title: 'Zahnarzt', date: '2026-12-24', time: '18:00' });
  assert.deepEqual(parse('so ein Test'), { title: 'so ein Test' });
  assert.deepEqual(parse('Kochen so.'), { title: 'Kochen', date: '2026-12-27' });
  assert.deepEqual(parse('Sport nächsten Dienstag'), { title: 'Sport', date: '2026-12-29' });
});

test('in some months: never beyond the end of the month', () => {
  assert.equal(parse('Prüfen in 1 Monat', '2027-01-31').date, '2027-02-28');
  assert.equal(parse('Prüfen in einem Monat', '2027-01-15').date, '2027-02-15');
  assert.equal(parse('Prüfen in 13 Monaten', '2026-12-31').date, '2028-01-31');
  assert.equal(parse('Prüfen in 2 Wochen').date, '2027-01-05');
  assert.equal(parse('Prüfen in drei Tagen').date, '2026-12-25');
  assert.deepEqual(parse('Prüfen in 999999999 Tagen'), { title: 'Prüfen in 999999999 Tagen' });
  assert.deepEqual(parse('Prüfen in 999999999 Monaten'), { title: 'Prüfen in 999999999 Monaten' });
});

test('repetition: only a distance that works', () => {
  assert.deepEqual(parse('Gießen alle 0 Tage'), { title: 'Gießen alle 0 Tage' });
  assert.deepEqual(parse('Gießen alle 1000 Tage'), { title: 'Gießen alle 1000 Tage' });
  assert.deepEqual(parse('Gießen alle 3 Tage'), { title: 'Gießen', date: TODAY, repeat: { every: 3, unit: 'day' } });
  assert.deepEqual(parse('Putzen alle 2 Wochen am Fr'), { title: 'Putzen', date: '2026-12-25', repeat: { every: 2, unit: 'week', days: [5] } });
});

test('a list: the first # that names one', () => {
  assert.deepEqual(parse('Ordnen #--- #1 #haus'), { title: 'Ordnen #--- #1', listId: 2 });
});
