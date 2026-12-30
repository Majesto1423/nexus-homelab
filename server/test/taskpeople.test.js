import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mailServer, setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let mail;
let admin;
const people = {};

const ok = async (call) => { const r = await call; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
async function account(name, perms) {
  const r = await admin.post('/api/users', { username: name, password: PASSWORD, perms, email: `${name}@example.org` });
  const c = server.client();
  await c.login(name, PASSWORD);
  people[name] = { id: r.data.users.find((u) => u.username === name).id, client: c };
}
const tasksOf = (c) => ok(c.get('/api/planner/tasks?done=all'));
const sees = async (c, id) => (await tasksOf(c)).some((t) => t.id === id);
const tagNames = async (c) => (await ok(c.get('/api/planner/tags'))).map((g) => g.name);

before(async () => {
  mail = await mailServer();
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
  await admin.put('/api/settings/smtp', { ...mail.settings, to: 'admin@example.org' });
  await account('lea', { planner: 'edit' });
  await account('tom', { planner: 'edit' });
  await account('mia', { planner: 'view' });
  await account('udo', { docs: 'edit' });
});
after(async () => { await server?.stop(); await mail?.close(); });

test('a task is assigned to people with the planner, others are left out', async () => {
  const { lea, mia, udo } = people;
  const t = await ok(admin.post('/api/planner/tasks', { title: 'Regal aufbauen', people: [lea.id, udo.id, 999, 'x', lea.id] }));
  assert.deepEqual(t.people, [{ id: lea.id, name: 'lea' }]);
  const next = await ok(admin.put(`/api/planner/tasks/${t.id}`, { people: [{ id: lea.id, name: 'lea' }, { id: mia.id }] }));
  assert.deepEqual(next.people.map((p) => p.name), ['lea', 'mia']);
  assert.deepEqual((await ok(admin.put(`/api/planner/tasks/${t.id}`, { title: 'Regal' }))).people.map((p) => p.name), ['lea', 'mia'], 'other changes keep them');
  assert.deepEqual((await tasksOf(people.tom.client)).find((x) => x.id === t.id).people.length, 2);
  assert.equal((await mia.client.put(`/api/planner/tasks/${t.id}`, { people: [] })).status, 403, 'who may only look changes nothing');
});

test('whoever a private task is assigned to works with it, but only its owner decides about it', async () => {
  const { lea, tom } = people;
  const t = await ok(lea.client.post('/api/planner/tasks', { title: 'Geschenk', private: true, people: [tom.id] }));
  const part = await ok(lea.client.post('/api/planner/tasks', { title: 'Papier', parent_id: t.id }));
  assert.equal(await sees(admin, t.id), false);
  assert.equal(await sees(admin, part.id), false);
  assert.equal(await sees(tom.client, part.id), true, 'its parts come along');
  assert.deepEqual((await ok(admin.get('/api/search?q=geschenk'))), []);

  const seen = await ok(tom.client.get(`/api/planner/tasks/${t.id}`));
  assert.equal(seen.owner, 'lea');
  assert.equal(seen.private, true);
  assert.equal((await ok(lea.client.get(`/api/planner/tasks/${t.id}`))).owner, null);

  await ok(tom.client.put(`/api/planner/tasks/${t.id}`, { notes: 'Rotes Band' }));
  const own = await ok(tom.client.post('/api/planner/tasks', { title: 'Karte', parent_id: t.id }));
  assert.equal(await sees(lea.client, own.id), true);
  assert.equal(await sees(admin, own.id), false, 'a part added by tom is as private as the task');
  for (const b of [{ private: false }, { private: true }, { people: [people.mia.id] }, { link_type: 'trip', link_id: '1' }, { parent_id: null }]) {
    const r = await tom.client.put(`/api/planner/tasks/${t.id}`, b);
    assert.equal(r.status, 403, JSON.stringify(b));
    assert.match(r.data.error, /nur lea/);
  }
  assert.equal((await tom.client.del(`/api/planner/tasks/${t.id}`)).status, 403);
  await ok(tom.client.post(`/api/planner/tasks/${t.id}/done`, { done: true }));
  await ok(tom.client.post('/api/planner/tasks/clear-done', {}));
  await ok(tom.client.post('/api/planner/tasks/clear-done', { ids: [t.id] }));
  assert.equal(await sees(lea.client, t.id), true, 'tom does not clear away what belongs to lea');

  await ok(lea.client.put(`/api/planner/tasks/${t.id}`, { people: [] }));
  assert.equal(await sees(tom.client, t.id), false);
  await ok(lea.client.del(`/api/planner/tasks/${t.id}`));
  assert.equal(await sees(lea.client, own.id), false);
});

test('tasks linked to private data are not assigned', async () => {
  const { tom } = people;
  const t = await ok(admin.post('/api/planner/tasks', { title: 'Koffer', link_type: 'trip', link_id: '1', people: [tom.id] }));
  assert.deepEqual(t.people, []);
  const late = await ok(admin.post('/api/planner/tasks', { title: 'Pass', people: [tom.id] }));
  assert.deepEqual((await ok(admin.put(`/api/planner/tasks/${late.id}`, { link_type: 'trip', link_id: '1' }))).people, []);
  assert.equal(await sees(tom.client, late.id), false);
});

test('a newly assigned person is told once, unless it is their own doing', async () => {
  const { lea, tom } = people;
  for (const p of [lea, tom]) await p.client.put('/api/settings/alerts', { email: true });
  mail.mails.length = 0;
  const t = await ok(lea.client.post('/api/planner/tasks', { title: 'Toner tauschen', due_date: '2027-03-04', due_time: '09:30', people: [lea.id, tom.id] }));
  assert.equal((await mail.wait(1)).length, 1);
  assert.equal(mail.mails[0].to, 'tom@example.org');
  assert.match(mail.mails[0].subject, /Neue Aufgabe „Toner tauschen“/);
  assert.match(mail.mails[0].text, /4\. März 2027, 09:30 Uhr/);
  await ok(lea.client.put(`/api/planner/tasks/${t.id}`, { title: 'Toner wechseln', people: [lea.id, tom.id] }));
  await tom.client.put('/api/settings/alerts', { tasks: false });
  await ok(lea.client.post('/api/planner/tasks', { title: 'Leise', people: [tom.id] }));
  assert.equal((await mail.wait(2)).length, 1, 'neither for a change nor when switched off');
  assert.ok((await ok(tom.client.get('/api/alerts'))).some((a) => /Toner tauschen/.test(a.message)));
});

test('tags are shared, found by name and shown on the tasks', async () => {
  const { lea } = people;
  const tag = await ok(admin.post('/api/planner/tags', { name: ' #Umzug ' }));
  assert.equal(tag.name, 'Umzug');
  assert.match(tag.color, /^#[0-9a-f]{6}$/);
  assert.equal((await ok(lea.client.post('/api/planner/tags', { name: 'umzug' }))).id, tag.id, 'the same name is the same tag');
  const other = await ok(lea.client.post('/api/planner/tags', { name: 'Büro', color: '#16a34a' }));
  assert.equal((await admin.post('/api/planner/tags', { name: '  ' })).status, 400);

  const t = await ok(admin.post('/api/planner/tasks', { title: 'Kartons', tags: [tag.id, 999] }));
  assert.deepEqual(t.tags, [tag]);
  assert.deepEqual((await ok(lea.client.put(`/api/planner/tasks/${t.id}`, { tags: [tag, other] }))).tags.map((g) => g.name), ['Büro', 'Umzug']);
  assert.ok((await ok(admin.get('/api/search?q=büro'))).length > 0, 'the search finds a task by its tag');

  assert.equal((await admin.put(`/api/planner/tags/${other.id}`, { name: 'UMZUG' })).status, 409);
  assert.deepEqual(await ok(admin.put(`/api/planner/tags/${tag.id}`, { name: 'Neue Wohnung' })), { ...tag, name: 'Neue Wohnung', tasks: 1 });
  await ok(admin.del(`/api/planner/tags/${other.id}`));
  assert.deepEqual((await ok(admin.get(`/api/planner/tasks/${t.id}`))).tags.map((g) => g.name), ['Neue Wohnung']);
  assert.equal((await people.mia.client.post('/api/planner/tags', { name: 'Nein' })).status, 403);
});

test('a tag that is only on private tasks stays with those who see them', async () => {
  const { lea, tom } = people;
  const tag = await ok(lea.client.post('/api/planner/tags', { name: 'Überraschung' }));
  const t = await ok(lea.client.post('/api/planner/tasks', { title: 'Feier', private: true, tags: [tag.id] }));
  assert.ok((await tagNames(lea.client)).includes('Überraschung'));
  assert.ok(!(await tagNames(tom.client)).includes('Überraschung'));
  assert.equal((await tom.client.put(`/api/planner/tags/${tag.id}`, { name: 'x' })).status, 404);
  await ok(tom.client.del(`/api/planner/tags/${tag.id}`));
  assert.ok((await tagNames(lea.client)).includes('Überraschung'));
  await ok(lea.client.put(`/api/planner/tasks/${t.id}`, { people: [tom.id] }));
  assert.ok((await tagNames(tom.client)).includes('Überraschung'));
});

test('deleting an account takes its assignments along', async () => {
  const { tom } = people;
  const t = await ok(admin.post('/api/planner/tasks', { title: 'Für Tom', people: [tom.id] }));
  await ok(admin.del(`/api/users/${tom.id}`, { username: 'tom' }));
  assert.deepEqual((await ok(admin.get(`/api/planner/tasks/${t.id}`))).people, []);
});

test('only the assigned people are reminded and have it in their summary', async () => {
  const { lea } = people;
  const day = '2027-05-05';
  await ok(admin.post('/api/planner/tasks', { title: 'Nur Lea', due_date: day, due_time: '10:00', remind: 0, people: [lea.id] }));
  await ok(admin.post('/api/planner/tasks', { title: 'Jeder', due_date: day, due_time: '10:00', remind: 0 }));
  const items = (await ok(admin.get(`/api/planner/agenda?from=${day}&to=${day}`))).filter((i) => i.kind === 'task');
  assert.deepEqual(items.map((i) => [i.title, i.people, i.others]), [['Jeder', [], false], ['Nur Lea', ['lea'], true]]);
  await server.stop({ keepData: true });
  process.env.DATA_DIR = server.dataDir;
  const { runAs } = await import('../src/db.js');
  const { dueReminders, summaryText } = await import('../src/routes/planner.js');
  const now = new Date('2027-05-05T10:01:00');
  const titles = (id) => runAs(id, () => dueReminders(now).map((r) => r.title).sort());
  assert.deepEqual(titles(lea.id), ['Jeder', 'Nur Lea']);
  assert.deepEqual(titles(1), ['Jeder']);
  const summary = (id, when) => runAs(id, () => summaryText(when));
  assert.match(summary(lea.id, now), /Nur Lea/);
  assert.doesNotMatch(summary(1, now), /Nur Lea/);
  const overdue = (id) => Number(/(\d+) Aufgaben? (?:ist|sind) überfällig/.exec(summary(id, new Date('2027-05-06T08:00:00')))?.[1] || 0);
  assert.deepEqual([overdue(lea.id), overdue(1)], [3, 1], 'the toner and one more are for lea alone');
});
