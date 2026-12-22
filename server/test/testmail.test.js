// The „Test“ buttons: they must not turn an account without rights into a mail sender, and must not say "sent" when it failed.
import assert from 'node:assert/strict';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const sent = []; // recipients the stand-in for a mail server has seen
let smtp;
let server;
let admin;
let guest;
const PASS = 'geheim-12345';

before(async () => {
  smtp = net.createServer((c) => {
    c.on('error', () => {});
    c.write('220 mail.test ESMTP\r\n');
    let body = false;
    c.on('data', (d) => {
      for (const line of String(d).split('\r\n').filter(Boolean)) {
        if (body) { if (line === '.') { body = false; c.write('250 ok\r\n'); } continue; }
        const to = /^RCPT TO:<(.*)>/i.exec(line);
        if (to) sent.push(to[1]);
        body = /^DATA/i.test(line);
        c.write(body ? '354 go\r\n' : '250 ok\r\n');
      }
    });
  });
  await new Promise((resolve) => { smtp.listen(0, '127.0.0.1', resolve); });
  server = await startServer();
  admin = await setupAdmin(server);
  const mail = { host: '127.0.0.1', port: smtp.address().port, from: 'nexus@example.org', to: 'admin@example.org', user: '', pass: '', secure: false };
  assert.equal((await admin.put('/api/settings/smtp', mail)).status, 200);
  assert.equal((await admin.post('/api/users', { username: 'gast', password: PASS, admin: false, perms: { planner: 'view' } })).status, 200);
  guest = server.client();
  await guest.login('gast', PASS);
});
after(() => { smtp?.close(); return server?.stop(); });

test('an account without admin rights: only to its saved address, once a minute', async () => {
  const mailTest = (to) => guest.post('/api/settings/smtp/test', { to });
  for (const to of ['kein-at', 'a@example.net, b@example.net', 'a@example.net;b@example.net', 'a@example.net\r\nBcc: b@example.net']) {
    assert.equal((await guest.put('/api/settings/smtp', { to })).status, 400, to);
  }
  assert.equal((await mailTest('fremd@example.net')).status, 400, 'not saved yet');
  assert.deepEqual(sent, []);
  assert.equal((await guest.put('/api/settings/smtp', { to: 'gast@example.org' })).status, 200);
  assert.equal((await mailTest('gast@example.org')).status, 200);
  assert.deepEqual(sent, ['gast@example.org']);
  for (let i = 0; i < 3; i++) {
    const again = await mailTest('gast@example.org');
    assert.equal(again.status, 429);
    assert.match(again.data.error, /Nur eine Testnachricht pro Minute/);
  }
  // another button is the same mail server
  await guest.put('/api/settings/alerts', { email: true });
  assert.equal((await guest.post('/api/planner/summary/test')).status, 429);
  assert.deepEqual(sent, ['gast@example.org']);
});

test('an admin may test as often as it takes', async () => {
  sent.length = 0;
  for (const to of ['admin@example.org', 'neu@example.org']) {
    assert.equal((await admin.post('/api/settings/smtp/test', { host: '127.0.0.1', port: smtp.address().port, from: 'nexus@example.org', to })).status, 200);
  }
  assert.deepEqual(sent, ['admin@example.org', 'neu@example.org']);
});

test('a test that could not be sent says so', async () => {
  await admin.put('/api/settings/alerts', { email: true });
  assert.equal((await admin.post('/api/planner/summary/test')).status, 200);
  assert.equal((await admin.post('/api/finance/reminder/test')).status, 200);
  await admin.put('/api/settings/smtp', { host: '127.0.0.1', port: 1, from: 'nexus@example.org', to: 'admin@example.org' });
  for (const url of ['/api/planner/summary/test', '/api/finance/reminder/test']) {
    const r = await admin.post(url);
    assert.equal(r.status, 502, url);
    assert.match(r.data.error, /Mailserver ist nicht erreichbar/);
  }
});
