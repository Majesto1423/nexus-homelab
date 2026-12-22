// The days of a repeated event (planner).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, test } from 'node:test';
import { tempDir } from './helpers.js';

process.env.DATA_DIR = tempDir(); // db.js opens its database on import
after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));
const { nextOccurrence, occurrences } = await import('../src/routes/planner.js');

test('a weekly series that began long ago is still found', () => {
  assert.deepEqual(occurrences('1920-01-05', { every: 1, unit: 'week' }, '2026-12-21', '2027-01-04'), ['2026-12-21', '2026-12-28', '2027-01-04']);
  assert.deepEqual(occurrences('1920-01-05', { every: 1, unit: 'day' }, '2026-12-21', '2026-12-22'), ['2026-12-21', '2026-12-22']);
});

test('jumping ahead finds the same days as walking through the whole series', () => {
  const walk = (start, rule, from, to) => {
    const out = [];
    let d = start;
    if (rule.days && !rule.days.includes(new Date(`${d}T00:00:00Z`).getUTCDay())) d = nextOccurrence(rule, d, start);
    for (; d <= to; d = nextOccurrence(rule, d, start)) if (d >= from) out.push(d);
    return out;
  };
  for (const start of ['2024-01-01', '2024-02-29', '2024-03-03']) {
    for (const every of [1, 2, 3, 5]) {
      for (const days of [undefined, [0], [1], [0, 6], [1, 4], [0, 1, 2, 3, 4, 5, 6]]) {
        for (const from of ['2024-01-01', '2024-03-06', '2025-06-15', '2026-12-20', '2026-12-21', '2026-12-26']) {
          const rule = { every, unit: 'week', days };
          const to = `${from.slice(0, 4)}-12-31`;
          assert.deepEqual(occurrences(start, rule, from, to), walk(start, rule, from, to), JSON.stringify({ start, rule, from }));
        }
      }
    }
  }
});
