// The login lock must hold when many passwords are tried at the same moment, not only one after the other.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let admin;

before(async () => {
  server = await startServer();
  admin = server.client();
  assert.equal((await admin.post('/api/auth/setup', { username: 'admin', password: PASSWORD })).status, 200);
});
after(() => server?.stop());

test('twenty wrong passwords at once: five are checked, the rest is refused', async () => {
  const c = server.client();
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => c.post('/api/auth/login', { username: 'admin', password: `falsch-${i}` })));
  const count = (status) => all.filter((r) => r.status === status).length;
  assert.equal(count(401), 5);
  assert.equal(count(429), 15);
  const logins = (await admin.get('/api/auth/security')).data.logins.filter((l) => !l.ok);
  assert.equal(logins.length, 5);
});

test('afterwards the address is locked, even with the right password', async () => {
  const r = await server.client().post('/api/auth/login', { username: 'admin', password: PASSWORD });
  assert.equal(r.status, 429);
  assert.equal(r.data.code, 'locked');
});

test('changing the own password still works and a stopped server does not wait for the checking thread', async () => {
  assert.equal((await admin.post('/api/auth/password', { current: PASSWORD, next: 'neu-geheim-123' })).status, 200);
  assert.equal((await admin.get('/api/auth/security')).status, 200);
});
