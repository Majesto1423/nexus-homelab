// The dashboard grid (web/src/dashLayout.js): what a module and its neighbours do when it is pulled wider or narrower.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COLS, forMode, place, resize, tidy } from '../../web/src/dashLayout.js';

const at = (id, x, y, w, h) => ({ id, x, y, w, h });
const get = (items, id) => items.find((o) => o.id === id);
const spot = (items, id) => { const { x, y, w, h } = get(items, id); return [x, y, w, h]; };
const width = (items, id, w, min) => resize(items, id, w, get(items, id).h, min);
const sorted = (items) => [...items].sort((a, b) => (a.id < b.id ? -1 : 1));
// what the server keeps and the next visit reads
const reload = (items) => tidy(JSON.parse(JSON.stringify(items)));

// a cluster and the weather one above the other, beside them the taller alerts; below two modules with a row of their own
const board = () => tidy([
  at('today', 0, 0, 9, 10), at('cluster', 9, 0, 9, 6), at('weather', 9, 6, 9, 4), at('alerts', 18, 0, 6, 10),
  at('plan', 0, 10, 24, 13), at('uptime', 0, 23, 24, 8),
]);

test('a module alone in its row can be pulled narrower, the room beside it stays free', () => {
  const next = width(board(), 'plan', 15);
  assert.deepEqual(spot(next, 'plan'), [0, 10, 15, 13]);
  assert.deepEqual(spot(next, 'uptime'), [0, 23, 24, 8]);
  assert.deepEqual(sorted(reload(next)), sorted(next));
  // pulled out again it takes the row, and nothing remembers the narrower width
  const back = width(next, 'plan', COLS);
  assert.deepEqual(sorted(back), sorted(board()));
});

test('every module can get as narrow as its smallest size, its left edge stays', () => {
  for (const it of board()) {
    for (let w = it.w - 1; w >= 2; w--) {
      const got = get(width(board(), it.id, w), it.id);
      assert.deepEqual([got.x, got.w], [it.x, w], `${it.id} auf ${w}`);
    }
  }
});

test('the neighbour on the right takes the columns, a whole line of modules moves together', () => {
  const start = board();
  const next = width(start, 'cluster', 6);
  assert.deepEqual(['cluster', 'weather', 'alerts'].map((id) => spot(next, id)), [[9, 0, 6, 6], [9, 6, 6, 4], [15, 0, 9, 10]]);
  assert.deepEqual(sorted(width(next, 'cluster', 9)), sorted(start));
  // where the module below cannot get any narrower, this one goes on alone
  const min = (id) => (id === 'weather' ? 8 : 2);
  const alone = width(start, 'cluster', 5, min);
  assert.deepEqual(['cluster', 'weather', 'alerts'].map((id) => spot(alone, id)), [[9, 0, 5, 6], [9, 6, 8, 4], [17, 0, 7, 10]]);
});

test('in a row with free room at its end the others keep their width and slide along', () => {
  const row = tidy(['a', 'b', 'c', 'd'].map((id, i) => at(id, i * 6, 0, 6, 8)));
  const room = width(row, 'd', 4);
  assert.deepEqual(spot(room, 'd'), [18, 0, 4, 8]);
  const more = width(room, 'b', 4);
  assert.deepEqual(['a', 'b', 'c', 'd'].map((id) => spot(more, id).slice(0, 3)), [[0, 0, 6], [6, 0, 4], [10, 0, 6], [16, 0, 4]]);
  const wider = width(more, 'a', 9);
  assert.deepEqual(['a', 'b', 'c', 'd'].map((id) => spot(wider, id).slice(0, 3)), [[0, 0, 9], [9, 0, 4], [13, 0, 6], [19, 0, 4]]);
});

test('a module put into the free room makes the row a full one again', () => {
  const next = width(width(board(), 'plan', 16), 'uptime', 8);
  const beside = place(next, { ...get(next, 'uptime'), x: 16, y: 12 });
  assert.deepEqual([spot(beside, 'plan'), spot(beside, 'uptime')], [[0, 10, 16, 13], [16, 10, 8, 8]]);
  assert.ok(beside.every((o) => !o.own));
  // from now on the neighbours share the row: one narrower, the other wider, and alone it fills the row
  assert.deepEqual(spot(width(beside, 'plan', 12), 'uptime'), [12, 10, 12, 8]);
  assert.deepEqual(spot(tidy(beside.filter((o) => o.id !== 'uptime')), 'plan'), [0, 10, 24, 13]);
});

test('without a width of their own modules fill their rows, on tablets and phones always', () => {
  assert.deepEqual(spot(tidy([at('a', 0, 0, 6, 8), at('b', 6, 0, 6, 8)]), 'b'), [12, 0, 12, 8]);
  assert.deepEqual(spot(tidy([at('a', 0, 0, 6, 8)]), 'a'), [0, 0, 24, 8]);
  const next = width(board(), 'plan', 15);
  for (const mode of ['mid', 'phone']) assert.equal(get(forMode(next, mode), 'plan').w, COLS);
});

test('whatever is pulled where, modules never overlap and stay where they were dropped', () => {
  let seed = 4;
  const int = (lo, hi) => { seed = (seed * 1664525 + 1013904223) >>> 0; return lo + Math.floor((seed / 2 ** 32) * (hi - lo + 1)); };
  for (let round = 0; round < 60; round++) {
    let items = tidy(Array.from({ length: int(2, 10) }, (_, i) => at(`m${i}`, int(0, 20), int(0, 16), int(2, 14), int(2, 9))));
    for (let i = 0; i < 25; i++) {
      const it = items[int(0, items.length - 1)];
      const before = items;
      const w = int(2, COLS - it.x);
      items = int(0, 3) ? resize(items, it.id, w, int(0, 2) ? it.h : int(2, 12)) : place(items, { ...it, x: int(0, 22), y: int(0, 24) });
      const info = JSON.stringify({ before, id: it.id, w, items });
      assert.equal(items.length, before.length, info);
      for (const a of items) {
        assert.ok(a.x >= 0 && a.y >= 0 && a.w >= 2 && a.x + a.w <= COLS, info);
        for (const b of items) assert.ok(a === b || a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h, info);
      }
      assert.deepEqual(sorted(reload(items)), sorted(items), info);
    }
  }
});
