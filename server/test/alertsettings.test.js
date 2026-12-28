import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mailServer, setupAdmin, startServer } from './helpers.js';

const PASS = 'geheim-12345';
let mail;
let server;
let admin;
let anna;

const account = async (name, perms) => {
  const r = await admin.post('/api/users', { username: name, password: PASS, email: `${name}@example.org`, perms });
  assert.equal(r.status, 200, JSON.stringify(r.data));
};
const login = async (name) => { const c = server.client(); await c.login(name, PASS); return c; };
const save = async (who, body) => { const r = await who.put('/api/settings/alerts', body); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.alerts; };

before(async () => {
  mail = await mailServer();
  server = await startServer();
  admin = await setupAdmin(server);
  await admin.put('/api/settings/smtp', { ...mail.settings, to: 'admin@example.org' });
  await account('anna', { planner: 'edit', services: 'view' });
});
after(async () => { await server?.stop(); await mail?.close(); });

test('a login is told to whoever wants to know, one\'s own also without being an admin', async () => {
  await save(admin, { email: true });
  anna = await login('anna');
  await mail.wait(1);
  assert.deepEqual(mail.mails.map((m) => [m.to, m.subject]), [['admin@example.org', '[Nexus] OK: Neue Anmeldung als "anna" von 127.0.0.1']]);
  mail.mails.length = 0;

  await save(admin, { loginAlerts: false });
  await save(anna, { email: true, loginAlerts: true });
  await account('ben', {});
  await login('ben');
  for (let i = 0; i < 10; i++) await server.client().post('/api/auth/login', { username: 'anna', password: `falsch-${i}` });
  await mail.wait(1);
  assert.deepEqual(mail.mails.map((m) => m.to), ['anna@example.org'], 'not about the login of ben');
  assert.match(mail.mails[0].subject, /^\[Nexus\] Warnung: Anmeldung für "anna" nach mehreren Fehlversuchen von 127\.0\.0\.1/);
  const seen = async (who) => (await who.get('/api/alerts')).data.filter((a) => a.source === 'Anmeldung').map((a) => a.message);
  assert.deepEqual(await seen(admin), [], 'switched off, so not in the list either');
  assert.ok((await seen(anna)).every((m) => m.includes('"anna"')));
  mail.mails.length = 0;
});

test('only what is sent changes, and only for the person', async () => {
  const before = (await admin.get('/api/settings')).data.alerts;
  const after = await save(admin, { certs: false, summary: false });
  assert.deepEqual(after, { ...before, certs: false, summary: false });
  assert.equal((await admin.get('/api/planner/settings')).data.summary, false);
  assert.equal((await admin.get('/api/planner/settings')).data.wasteReminder, true);
  const hers = (await anna.get('/api/settings')).data.alerts;
  assert.deepEqual([hers.certs, hers.summary, hers.email, hers.devices, hers.dashboard], [false, true, true, 'groups', 'all']);
  assert.deepEqual((await save(anna, { summary: false, wasteReminder: false })).summary, false);
  assert.equal((await anna.get('/api/planner/settings')).data.wasteReminder, false);
  for (const body of [{}, [], { groups: null }, { groups: [1] }, { devices: 'x', dashboard: { a: 1 } }]) await save(anna, body);
  assert.deepEqual((await anna.get('/api/settings')).data.alerts, { ...hers, summary: false, wasteReminder: false });
});

test('the thresholds are for everybody: only an admin changes them, and it is logged', async () => {
  const log = async () => (await admin.get('/api/audit?area=settings')).data.items.filter((e) => e.target === 'Meldungen');
  assert.deepEqual(await log(), [], 'what somebody chose for themselves is nobody\'s business');
  assert.equal((await save(anna, { netCpu: 1, certDays: 0 })).netCpu, 90);
  const a = await save(admin, { netCpu: 500, certDays: 21, warrantyDays: '', diskThreshold: 'x', netMem: null, netToner: 10 });
  assert.deepEqual([a.netCpu, a.certDays, a.warrantyDays, a.diskThreshold, a.netMem], [100, 21, 30, 90, 90]);
  assert.deepEqual((await log()).map((e) => e.detail), [[{ f: 'Netzwerkgeräte: CPU', a: '90', b: '100' }, { f: 'Zertifikats-Warnung', a: '14', b: '21' }]]);
  assert.equal((await anna.get('/api/settings')).data.alerts.certDays, 21);
});
