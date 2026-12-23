// The dashboard layout (version 5): several boards, each a grid of boxes { id, x, y, w, h, own } in 24 columns.
// The server keeps what the client sends within bounds and leaves the older layout (version 4) readable.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

let server;
let admin;

before(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
});
after(() => server?.stop());

test('a fresh account has no saved layout', async () => {
  const r = await admin.get('/api/dashboard/layout');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.widgets, []);
  assert.equal(r.data.version, undefined);
});

test('boards are saved with their boxes and kept within the grid', async () => {
  const r = await admin.put('/api/dashboard/layout', {
    boards: [
      { id: 'main', label: '  Übersicht ', items: [{ id: 'kpi-cpu', x: 0, y: 0, w: 4, h: 4 }, { id: 'today', x: 22, y: 4, w: 9, h: 99 }, { id: 'kpi-cpu', x: 4, y: 0, w: 4, h: 4 }] },
      { id: 'main', label: 'doppelt', items: [] },
      { id: 'Bad Id!', label: 'x', items: [] },
      { id: 'd-abc', label: '', items: [{ id: 'notes', x: -3, y: -1, w: 0, h: 0 }, { id: '../x', x: 0, y: 0, w: 1, h: 1 }] },
    ],
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.version, 5);
  assert.deepEqual(r.data.boards, [
    // a box keeps inside the 24 columns, at most 40 rows high, each module once per board
    { id: 'main', label: 'Übersicht', items: [{ id: 'kpi-cpu', x: 0, y: 0, w: 4, h: 4 }, { id: 'today', x: 15, y: 4, w: 9, h: 40 }] },
    { id: 'd-abc', label: 'Dashboard', items: [{ id: 'notes', x: 0, y: 0, w: 1, h: 1 }] },
  ]);
  const back = await admin.get('/api/dashboard/layout');
  assert.equal(back.data.version, 5);
  assert.deepEqual(back.data.boards, r.data.boards);
});

test('a module pulled narrower than its row keeps that width', async () => {
  const r = await admin.put('/api/dashboard/layout', {
    boards: [{ id: 'main', label: 'Übersicht', items: [{ id: 'netplan', x: 0, y: 0, w: 15, h: 9, own: true }, { id: 'uptime', x: 0, y: 9, w: 24, h: 7, own: 'ja' }, { id: 'notes', x: 0, y: 16, w: 24, h: 6, own: false }] }],
  });
  assert.deepEqual(r.data.boards[0].items, [
    { id: 'netplan', x: 0, y: 0, w: 15, h: 9, own: true }, { id: 'uptime', x: 0, y: 9, w: 24, h: 7 }, { id: 'notes', x: 0, y: 16, w: 24, h: 6 },
  ]);
  const back = await admin.get('/api/dashboard/layout');
  assert.deepEqual(back.data.boards, r.data.boards);
});

test('an empty list of boards leaves one empty overview', async () => {
  const r = await admin.put('/api/dashboard/layout', { boards: [] });
  assert.deepEqual(r.data.boards, [{ id: 'main', label: 'Übersicht', items: [] }]);
});

test('the older format with groups is still accepted', async () => {
  const r = await admin.put('/api/dashboard/layout', { sections: [{ id: 'alltag', label: 'Alltag' }], widgets: [{ id: 'today', section: 'alltag' }] });
  assert.equal(r.data.version, 4);
  assert.deepEqual(r.data.widgets, [{ id: 'today', size: 's', section: 'alltag' }]);
});
