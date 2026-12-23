// An e-mail address for every account, and invitations to it: a link that sets the password once.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { mailServer, setupAdmin, startServer } from './helpers.js';

const PASS = 'geheim-12345';
const URL_ = 'https://nexus.example.org';
let mail;
let server;
let admin;

before(async () => {
  mail = await mailServer();
  server = await startServer();
  admin = await setupAdmin(server);
});
after(async () => { await server?.stop(); await mail?.close(); });
beforeEach(() => { mail.mails.length = 0; });

const user = (r, name) => r.data.users.find((u) => u.username === name);
const tokenIn = (text) => /https:\/\/nexus\.example\.org\/invite#([\w-]{43})/.exec(text)?.[1]; // the address in URL_

test('without a mail server the admin gets the link to pass on', async () => {
  const r = await admin.post('/api/users', { username: 'ohne', email: 'ohne@example.org', invite: true, url: URL_, perms: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.mail, false);
  assert.match(r.data.invitation.error, /kein Mailserver/);
  assert.ok(tokenIn(r.data.invitation.link));
  assert.equal((await admin.put('/api/settings/smtp', { ...mail.settings, to: 'admin@example.org' })).status, 200);
});

test('each account has one address, the same as under Einstellungen → E-Mail', async () => {
  let r = await admin.post('/api/users', { username: 'lea', password: PASS, email: ' lea@example.org ', perms: { planner: 'view' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(user(r, 'lea').email, 'lea@example.org');
  assert.equal(user(r, 'admin').email, 'admin@example.org');
  const lea = server.client();
  await lea.login('lea', PASS);
  assert.equal((await lea.get('/api/settings')).data.smtp.to, 'lea@example.org');
  // changed by herself, seen by the admin; changing the rights leaves it alone
  assert.equal((await lea.put('/api/settings/smtp', { to: 'neu@example.org' })).status, 200);
  r = await admin.put(`/api/users/${user(r, 'lea').id}`, { perms: { planner: 'edit' } });
  assert.equal(user(r, 'lea').email, 'neu@example.org');
  for (const email of ['kein-at', 'a@example.net, b@example.net', 'a@example.net\r\nBcc: b@example.net']) {
    assert.equal((await admin.put(`/api/users/${user(r, 'lea').id}`, { email })).status, 400, email);
    assert.equal((await admin.post('/api/users', { username: 'falsch', password: PASS, email })).status, 400, email);
  }
  r = await admin.put(`/api/users/${user(r, 'lea').id}`, { email: '' });
  assert.equal(user(r, 'lea').email, '');
  assert.equal(user(r, 'falsch'), undefined, 'a wrong address creates no account');
  // several addresses an admin entered for themselves do not block the dialog
  await admin.put('/api/settings/smtp', { ...mail.settings, to: 'a@example.org, b@example.org' });
  r = await admin.put(`/api/users/${user(r, 'admin').id}`, { email: 'a@example.org, b@example.org', username: 'admin' });
  assert.equal(r.status, 200);
  await admin.put('/api/settings/smtp', { ...mail.settings, to: 'admin@example.org' });
});

test('an invitation sets the password once and signs in', async () => {
  const r = await admin.post('/api/users', { username: 'Jörg', email: 'joerg@example.org', invite: true, url: `${URL_}/`, perms: { planner: 'edit' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.invitation.error, null);
  let j = user(r, 'Jörg');
  assert.equal(j.joined, false);
  assert.ok(j.invited > Date.now());
  const [m] = await mail.wait(1);
  assert.equal(mail.mails.length, 1);
  assert.equal(m.to, 'joerg@example.org');
  assert.equal(m.subject, 'Einladung zu Nexus');
  assert.match(m.text, /Hallo Jörg/);
  const token = tokenIn(m.text);
  assert.ok(token, m.text);

  const guest = server.client();
  assert.equal((await guest.post('/api/auth/login', { username: 'Jörg', password: '' })).status, 401);
  assert.deepEqual((await guest.post('/api/auth/invite', { token })).data, { username: 'Jörg' });
  for (const wrong of ['x', '', null, [token], { token }]) assert.equal((await guest.post('/api/auth/invite', { token: wrong })).status, 410);
  assert.equal((await guest.post('/api/auth/invite/accept', { token, password: 'kurz' })).status, 400);
  assert.equal((await guest.post('/api/auth/invite/accept', { token, password: PASS })).status, 200);
  assert.equal((await guest.get('/api/auth/status')).data.user.username, 'Jörg');
  assert.equal((await guest.get('/api/settings')).data.smtp.to, 'joerg@example.org');
  // used up
  assert.equal((await server.client().post('/api/auth/invite/accept', { token, password: 'anderes-123' })).status, 410);
  await server.client().login('Jörg', PASS);
  j = user(await admin.get('/api/users'), 'Jörg');
  assert.equal(j.joined, true);
  assert.equal(j.invited, null);
  assert.equal((await admin.post(`/api/users/${j.id}/invite`, { url: URL_ })).status, 400, 'nobody is invited to an account in use');
});

test('a link ends with a new one, another address, a password or the first sign-in', async () => {
  let r = await admin.post('/api/users', { username: 'mia', email: 'tippfeler@example.org', invite: true, url: URL_ });
  const { id } = user(r, 'mia');
  const links = [tokenIn(r.data.invitation.link)];
  const check = async (token) => (await server.client().post('/api/auth/invite', { token })).status;
  const again = async () => { r = await admin.post(`/api/users/${id}/invite`, { url: URL_ }); assert.equal(r.status, 200); links.push(tokenIn(r.data.invitation.link)); };

  r = await admin.put(`/api/users/${id}`, { email: 'mia@example.org' });
  assert.equal(user(r, 'mia').invited, null);
  assert.equal(await check(links[0]), 410, 'sent to the wrong address');
  await again();
  assert.equal(await check(links[1]), 200);
  r = await admin.put(`/api/users/${id}`, { email: 'mia@example.org', perms: { planner: 'view' } });
  assert.equal(await check(links[1]), 200, 'the same address changes nothing');
  await again();
  assert.equal(await check(links[1]), 410);
  assert.deepEqual((await mail.wait(3)).map((m) => m.to), ['tippfeler@example.org', 'mia@example.org', 'mia@example.org']);
  await admin.post(`/api/users/${id}/reset`, { password: PASS });
  assert.equal(await check(links[2]), 410, 'the admin set a password');
  await again();
  await server.client().login('mia', PASS);
  assert.equal(await check(links[3]), 410, 'signed in with the password');
});

test('what an invitation needs, and who may send one', async () => {
  assert.equal((await admin.post('/api/users', { username: 'leer', invite: true, url: URL_ })).status, 400);
  for (const url of [undefined, 'javascript:alert(1)', 'https://a.example/pfad', 'https://user@a.example']) {
    assert.equal((await admin.post('/api/users', { username: 'leer', email: 'x@example.org', invite: true, url })).status, 400, String(url));
  }
  assert.equal(user(await admin.get('/api/users'), 'leer'), undefined);
  const mia = server.client();
  await mia.login('mia', PASS);
  assert.equal((await mia.post('/api/users', { username: 'boss', email: 'x@example.org', invite: true, url: URL_ })).status, 403);
  assert.equal((await mia.get('/api/users')).status, 403);
  assert.equal(mail.mails.length, 0);
});
