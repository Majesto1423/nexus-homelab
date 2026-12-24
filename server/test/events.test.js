import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mailServer, setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
const DAY = '2027-03-04';
let server;
let mail;
let admin;
const people = {};

async function account(name, perms) {
  const r = await admin.post('/api/users', { username: name, password: PASSWORD, perms, email: `${name}@example.org` });
  const c = server.client();
  await c.login(name, PASSWORD);
  people[name] = { id: r.data.users.find((u) => u.username === name).id, client: c };
  return c;
}
const titles = async (c) => (await c.get(`/api/planner/agenda?from=${DAY}&to=${DAY}`)).data.filter((i) => i.kind === 'event').map((i) => i.title).sort();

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

test('a private event is seen by nobody else, wherever events are read', async () => {
  const { data: e } = await admin.post('/api/planner/events', { title: 'Arzttermin', start_date: DAY, start_time: '09:00', location: 'Praxis', private: true });
  assert.equal(e.private, true);
  await admin.post('/api/planner/events', { title: 'Sommerfest', start_date: DAY });
  assert.deepEqual(await titles(admin), ['Arzttermin', 'Sommerfest']);
  for (const name of ['lea', 'mia']) {
    const c = people[name].client;
    assert.deepEqual(await titles(c), ['Sommerfest'], name);
    assert.equal((await c.get(`/api/planner/events/${e.id}`)).status, 404);
    assert.deepEqual((await c.get('/api/search?q=arzttermin')).data, []);
  }
  const { lea } = people;
  assert.equal((await lea.client.put(`/api/planner/events/${e.id}`, { title: 'Meins', start_date: DAY })).status, 404);
  await lea.client.del(`/api/planner/events/${e.id}`);
  assert.deepEqual(await titles(admin), ['Arzttermin', 'Sommerfest'], 'deleting it by its id reaches nothing');
  const token = (await lea.client.post('/api/planner/ics/token')).data.ics;
  const feed = String((await lea.client.get(token)).data);
  assert.match(feed, /Sommerfest/);
  assert.doesNotMatch(feed, /Arzttermin|Praxis/);
});

test('people are offered by their right to the planner', async () => {
  const { data } = await people.mia.client.get('/api/planner/people');
  assert.deepEqual(data.map((p) => p.name), ['admin', 'lea', 'tom', 'mia']);
  assert.equal(data.find((p) => p.me).name, 'mia');
  assert.equal((await people.udo.client.get('/api/planner/people')).status, 403);
});

test('whoever a private event is assigned to sees it, but only its owner changes it', async () => {
  const { lea, tom, mia, udo } = people;
  const { data: e } = await lea.client.post('/api/planner/events', { title: 'Übergabe', start_date: DAY, start_time: '14:00', private: true, people: [mia.id, udo.id, 999, mia.id] });
  assert.deepEqual(e.people, [mia.id], 'accounts without the planner and unknown ones are left out');
  assert.ok((await titles(mia.client)).includes('Übergabe'));
  assert.ok(!(await titles(tom.client)).includes('Übergabe'));
  assert.ok(!(await titles(admin)).includes('Übergabe'));
  const seen = (await mia.client.get(`/api/planner/events/${e.id}`)).data;
  assert.equal(seen.mayEdit, false);
  assert.equal(seen.owner, 'lea');

  await lea.client.put(`/api/planner/events/${e.id}`, { ...e, people: [mia.id, tom.id] });
  const r = await tom.client.put(`/api/planner/events/${e.id}`, { ...e, title: 'Gekapert' });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /nur lea/);
  assert.equal((await tom.client.del(`/api/planner/events/${e.id}`)).status, 403);
  assert.ok((await titles(lea.client)).includes('Übergabe'));
});

test('an assigned event is told to the person, a moved and a cancelled one too', async () => {
  const { lea, tom } = people;
  await tom.client.put('/api/settings/alerts', { email: true });
  mail.mails.length = 0;
  const { data: e } = await lea.client.post('/api/planner/events', { title: 'Serverraum', start_date: DAY, start_time: '10:00', people: [lea.id, tom.id] });
  assert.equal((await mail.wait(1)).length, 1, 'not to lea, who made it');
  assert.equal(mail.mails[0].to, 'tom@example.org');
  assert.match(mail.mails[0].subject, /Neuer Termin „Serverraum“/);
  await lea.client.put(`/api/planner/events/${e.id}`, { ...e, notes: 'Schlüssel mitbringen' });
  assert.equal((await mail.wait(2)).length, 1, 'a new note is no news');
  await lea.client.put(`/api/planner/events/${e.id}`, { ...e, start_time: '11:30' });
  assert.match((await mail.wait(2)).at(-1).text, /11:30 Uhr/);
  await lea.client.del(`/api/planner/events/${e.id}`);
  assert.match((await mail.wait(3)).at(-1).subject, /abgesagt/);
  const told = (await tom.client.get('/api/alerts')).data;
  assert.ok(told.some((a) => /Serverraum/.test(a.message)));
  assert.ok(!(await admin.get('/api/alerts')).data.some((a) => /Serverraum/.test(a.message)));
});

test('a request without the new fields keeps them', async () => {
  const { lea, tom } = people;
  const { data: e } = await lea.client.post('/api/planner/events', { title: 'Altes Formular', start_date: DAY, private: true, people: [tom.id] });
  const r = await lea.client.put(`/api/planner/events/${e.id}`, { title: 'Neuer Titel', start_date: DAY });
  assert.equal(r.data.private, true);
  assert.deepEqual(r.data.people, [tom.id]);
});

test('deleting an account removes its private events and its assignments', async () => {
  const { lea, tom } = people;
  await lea.client.post('/api/planner/events', { title: 'Leas Termin', start_date: DAY, private: true, people: [tom.id] });
  const { data: common } = await admin.post('/api/planner/events', { title: 'Für Lea', start_date: DAY, people: [lea.id] });
  assert.equal((await admin.del(`/api/users/${lea.id}`, { username: 'lea' })).status, 200);
  assert.ok(!(await titles(tom.client)).includes('Leas Termin'));
  assert.deepEqual((await admin.get(`/api/planner/events/${common.id}`)).data.people, []);
});

test('only the assigned people are reminded', async () => {
  const { tom } = people;
  await admin.post('/api/planner/events', { title: 'Nur Tom', start_date: '2027-05-05', start_time: '10:00', remind: 0, people: [tom.id] });
  await admin.post('/api/planner/events', { title: 'Alle', start_date: '2027-05-05', start_time: '10:00', remind: 0 });
  await server.stop({ keepData: true });
  process.env.DATA_DIR = server.dataDir;
  const { runAs } = await import('../src/db.js');
  const { dueReminders, summaryText } = await import('../src/routes/planner.js');
  const now = new Date('2027-05-05T10:01:00');
  assert.deepEqual(runAs(1, () => dueReminders(now).map((r) => r.title)), ['Alle']);
  assert.deepEqual(runAs(tom.id, () => dueReminders(now).map((r) => r.title)), ['Nur Tom', 'Alle']);
  assert.doesNotMatch(runAs(1, () => summaryText(now)), /Nur Tom/);
});
