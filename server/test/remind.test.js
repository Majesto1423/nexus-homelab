// Reminders of the planner: the longest choice in the form is four weeks.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const server = await startServer();
after(() => server.stop());
const admin = await setupAdmin(server); // account 1

test('up to four weeks can be saved', async () => {
  const task = await admin.post('/api/planner/tasks', { title: 'Reifen wechseln', due_date: '2027-02-26', due_time: '10:00', remind: 40320 });
  assert.equal(task.data.remind, 40320);
  const event = await admin.post('/api/planner/events', { title: 'Konzert', start_date: '2027-02-26', start_time: '20:00', remind: 40320 });
  assert.equal(event.status, 200);
  for (const [remind, reason] of [[40321, /höchstens 4 Wochen/], [-5, /Ungültige/], ['abc', /Ungültige/]]) {
    const r = await admin.post('/api/planner/tasks', { title: 'x', due_date: '2027-02-26', remind });
    assert.equal(r.status, 400, String(remind));
    assert.match(r.data.error, reason);
  }
});

test('and are due on that day, for tasks and events', async () => {
  // the function itself, on the data of the server above
  await server.stop({ keepData: true });
  process.env.DATA_DIR = server.dataDir;
  const { runAs } = await import('../src/db.js');
  const { dueReminders } = await import('../src/routes/planner.js');
  const titles = (now) => runAs(1, () => dueReminders(new Date(now)).map((r) => r.title));
  assert.deepEqual(titles('2027-01-29T09:59:00'), []);
  assert.deepEqual(titles('2027-01-29T10:01:00'), ['Reifen wechseln']);
  assert.deepEqual(titles('2027-01-29T20:01:00'), ['Konzert']);
});
