import assert from 'node:assert/strict';
import { test } from 'node:test';
import { H, PAD, ROWS, W, boxOf, fillWindow, layoutFor, layoutPlan, leastSpread, spreadX, unspreadX } from '../../web/src/netplanLayout.js';

const plan = (servers, guests) => {
  const nodes = [{ key: 'inet', label: 'Internet', kind: 'Internet' }, { key: 'sw', label: 'Switch', kind: 'Switch' }];
  const links = [{ a: 'inet', b: 'sw', kind: 'wan' }];
  for (let s = 0; s < servers; s++) {
    nodes.push({ key: `s${s}`, label: `Server ${s}`, kind: 'Server' });
    links.push({ a: 'sw', b: `s${s}`, kind: 'cable' });
    for (let g = 0; g < guests; g++) {
      nodes.push({ key: `s${s}g${g}`, label: `VM ${s}-${g}`, kind: 'VM' });
      links.push({ a: `s${s}`, b: `s${s}g${g}`, kind: 'virtual' });
    }
  }
  return [nodes, links];
};
const spreadOut = (places, by) => [...places].map((p) => ({ x: spreadX(p.x, by), y: p.y }));
const overlaps = (places) => {
  const list = [...places];
  return list.some((a, i) => list.slice(i + 1).some((b) => Math.abs(a.x - b.x) < W - 0.01 && Math.abs(a.y - b.y) < H));
};

test('the plan reaches from the left edge to the right in every window', () => {
  const [nodes, links] = plan(3, 9);
  for (const [w, h] of [[2270, 1040], [1630, 820], [1150, 500], [810, 550], [670, 690]]) {
    const layout = layoutFor(nodes, links, w, h);
    const { k, spread } = fillWindow(boxOf(layout), w, h);
    const places = spreadOut(layout.pos.values(), spread);
    const b = boxOf(layout, places);
    assert.ok(Math.abs(b.w * k - w) < 1, `${w}x${h}: ${b.w * k}`);
    assert.ok(b.h * k <= h + 1, `${w}x${h}: ${b.h * k} high`);
    assert.equal(overlaps(places), false);
  }
});

test('a flat window gets more columns, a narrow one fewer', () => {
  const [nodes, links] = plan(2, 12);
  assert.ok(layoutFor(nodes, links, 2200, 600).rows < ROWS);
  assert.ok(layoutFor(nodes, links, 700, 1000).rows > ROWS);
  const few = plan(2, 0);
  assert.equal(layoutFor(...few, 2200, 600).rows, ROWS, 'without columns nothing changes');
});

test('a few boxes are not torn apart without limit', () => {
  const [nodes, links] = plan(2, 0);
  const { spread } = fillWindow(boxOf(layoutPlan(nodes, links)), 6000, 900);
  assert.equal(spread, 4);
  assert.equal(fillWindow(boxOf(layoutPlan([nodes[0]], [])), 2000, 900).spread, 1, 'a single box has nothing to spread');
});

test('on a phone the plan stays readable until all of it is asked for', () => {
  const [nodes, links] = plan(3, 9);
  const b = boxOf(layoutFor(nodes, links, 340, 450));
  assert.equal(fillWindow(b, 340, 450).k, 0.75);
  assert.ok(b.w * fillWindow(b, 340, 450, { whole: true }).k <= 341);
});

test('a place is stored independent of the window', () => {
  for (const by of [1, 1.37, 4]) assert.ok(Math.abs(unspreadX(spreadX(512, by), by) - 512) < 1e-9);
});

test('a box moved into a gap of a wide window covers nothing in a narrow one', () => {
  const at = (x) => ({ x, y: 300 });
  const others = [at(40), at(340)];
  const mine = at(190); // 150 beside both: free from 196 / 150 on
  assert.equal(overlaps([mine, ...others]), true);
  const least = leastSpread([mine], [mine, ...others], 2);
  assert.ok(least > 1.3 && least < 1.4, String(least));
  assert.equal(overlaps(spreadOut([mine, ...others], least)), false);
  assert.ok(fillWindow({ x: 0, y: 0, w: 300 * least + W + 2 * PAD, h: 200 }, 500, 400, { least }).spread >= least);
  assert.equal(leastSpread([mine], [mine, ...others], 1.1), 1, 'covered on purpose');
  assert.equal(leastSpread([{ ...mine, y: 300 + H }], others, 2), 1, 'another row');
});
