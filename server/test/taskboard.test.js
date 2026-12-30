import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { dueIn } from '../../web/src/planner.js';
import { setupAdmin, startServer } from './helpers.js';

let server;
let admin;
before(async () => { server = await startServer(); admin = await setupAdmin(server); });
after(() => server?.stop());

const ok = async (call) => { const r = await call; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const names = async () => (await ok(admin.get('/api/planner/lists'))).map((l) => l.name);
const titles = async (list) => (await ok(admin.get('/api/planner/tasks'))).filter((t) => t.list_id === list && !t.done_at).map((t) => t.title);

test('lists keep the order they are given, archived ones stay behind', async () => {
  const [inbox] = await ok(admin.get('/api/planner/lists'));
  const doing = await ok(admin.post('/api/planner/lists', { name: 'In Arbeit' }));
  const waiting = await ok(admin.post('/api/planner/lists', { name: 'Ausstehend' }));
  const old = await ok(admin.post('/api/planner/lists', { name: 'Alt', archived: true }));
  await ok(admin.put('/api/planner/lists-order', { ids: [waiting.id, inbox.id, doing.id] }));
  assert.deepEqual(await names(), ['Ausstehend', 'Eingang', 'In Arbeit', 'Alt']);
  await ok(admin.put('/api/planner/lists-order', { ids: [inbox.id, 'x', 9999, doing.id, waiting.id] }));
  assert.deepEqual(await names(), ['Eingang', 'In Arbeit', 'Ausstehend', 'Alt']);
  await ok(admin.put('/api/planner/lists-order', {}));
  await ok(admin.del(`/api/planner/lists/${old.id}`));
});

test('a new task goes to the top, on the board to the end', async () => {
  const [inbox] = await ok(admin.get('/api/planner/lists'));
  for (const [title, end] of [['A'], ['B'], ['C', true], ['D', true]]) await ok(admin.post('/api/planner/tasks', { title, list_id: inbox.id, end }));
  assert.deepEqual(await titles(inbox.id), ['B', 'A', 'C', 'D']);
});

test('a done task dragged back to another list is open again there', async () => {
  const [inbox, doing] = await ok(admin.get('/api/planner/lists'));
  const task = await ok(admin.post('/api/planner/tasks', { title: 'Zurück', list_id: inbox.id }));
  assert.ok((await ok(admin.post(`/api/planner/tasks/${task.id}/done`, { done: true }))).done_at);
  const back = await ok(admin.put(`/api/planner/tasks/${task.id}`, { list_id: doing.id, done: false }));
  assert.equal(back.done_at, null);
  assert.equal(back.list_id, doing.id);
  assert.equal(back.title, 'Zurück');
});

test('how far away a day is', () => {
  const at = (iso) => dueIn(iso, '2026-12-30');
  assert.equal(at('2026-12-30'), 'heute');
  assert.equal(at('2026-12-31'), 'morgen');
  assert.equal(at('2026-12-29'), 'gestern');
  assert.equal(at('2027-01-04'), 'in 5 Tagen');
  assert.equal(at('2027-01-13'), 'in 2 Wochen');
  assert.equal(at('2026-11-30'), 'vor 4 Wochen');
  assert.equal(at('2027-02-28'), 'in 2 Monaten');
  assert.equal(at('2027-06-30'), 'in 6 Monaten');
  assert.equal(at('2028-12-30'), 'in 2 Jahren');
});
