import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let admin;
let lea;
let web;
let base;
let answer = { status: 200, body: '' };
const ics = (title) => `BEGIN:VCALENDAR\r\nX-WR-CALNAME:Schule\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTART;VALUE=DATE:20270301\r\nSUMMARY:${title}\r\nLOCATION:Aula\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

before(async () => {
  web = http.createServer((req, res) => {
    if (req.url === '/moved.ics') { res.writeHead(302, { location: '/geheim.ics' }); return res.end(); }
    res.writeHead(answer.status, { 'content-type': 'text/calendar' });
    return res.end(answer.body);
  });
  await new Promise((r) => { web.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${web.address().port}`;
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
  await admin.post('/api/users', { username: 'lea', password: PASSWORD, perms: { planner: 'view' } });
  lea = server.client();
  await lea.login('lea', PASSWORD);
});
after(async () => { await server?.stop(); web.closeAllConnections(); web.close(); });

const agenda = async (client) => (await client.get('/api/planner/agenda?from=2027-03-01&to=2027-03-02')).data.filter((i) => i.source === 'calendar');

test('subscribing shows the events in the own planner only', async () => {
  answer = { status: 200, body: ics('Elternabend') };
  const r = await admin.post('/api/planner/calendars', { url: `${base}/moved.ics` });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const [c] = r.data;
  assert.deepEqual([c.name, c.host, c.events, c.shown], ['Schule', '127.0.0.1', 1, true]);
  assert.ok(!JSON.stringify(r.data).includes('moved'), 'the address is a secret');
  const [item] = await agenda(admin);
  assert.deepEqual([item.title, item.sub, item.calendar, item.kind], ['Elternabend', 'Aula', 'Schule', 'layer']);
  assert.deepEqual(await agenda(lea), []);
  assert.equal((await admin.post('/api/planner/calendars', { url: `${base}/moved.ics` })).status, 409);
  const { ics: feed } = (await admin.post('/api/planner/ics/token')).data;
  assert.ok(!(await admin.get(feed)).data.toString().includes('Elternabend'), 'not passed on with the own feed');
});

test('a wrong address says what is wrong', async () => {
  const add = async (url, client = admin) => (await client.post('/api/planner/calendars', { url })).data.error;
  assert.match(await add('ftp://x'), /https:/);
  answer = { status: 200, body: '<html>Bitte anmelden</html>' };
  assert.match(await add(`${base}/a`), /kein Kalender/);
  answer = { status: 404, body: '' };
  assert.match(await add(`${base}/b`), /nicht freigegeben/);
  assert.match(await add(`${base}/c`, lea), /Heimnetz/, 'only admins may name devices at home');
});

test('a failed refresh keeps the last state', async () => {
  const [{ id }] = (await admin.get('/api/planner/calendars')).data;
  answer = { status: 500, body: '' };
  assert.equal((await admin.post(`/api/planner/calendars/${id}/refresh`)).status, 502);
  const [c] = (await admin.get('/api/planner/calendars')).data;
  assert.match(c.error, /500/);
  assert.equal((await agenda(admin)).length, 1);
  answer = { status: 200, body: ics('Sommerfest') };
  assert.equal((await admin.post(`/api/planner/calendars/${id}/refresh`)).data[0].error, null);
  assert.equal((await agenda(admin))[0].title, 'Sommerfest');
  assert.equal((await admin.put(`/api/planner/calendars/${id}`, { shown: false })).data[0].name, 'Schule');
  assert.deepEqual(await agenda(admin), []);
  assert.deepEqual((await admin.del(`/api/planner/calendars/${id}`)).data, []);
});
