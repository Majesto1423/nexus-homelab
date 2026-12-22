// Behind an own reverse proxy (browser → proxy → Caddy → Nexus) every device keeps its own address, otherwise five wrong
// passwords from one device would lock the login for everybody. The test itself plays Caddy (127.0.0.1).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
const PROXY = '192.168.1.5';
let server;
let admin;
const from = (forwarded) => ({ headers: { 'x-forwarded-for': forwarded } });
const login = (password, forwarded) => server.client().post('/api/auth/login', { username: 'admin', password }, from(forwarded));

before(async () => {
  server = await startServer({ env: { TRUST_PROXY: '172.29.71.0/24', TRUSTED_PROXIES: `${PROXY}/32 10.0.0.7 tippfehler` } });
  admin = server.client();
  assert.equal((await admin.post('/api/auth/setup', { username: 'admin', password: PASSWORD }, from(`203.0.113.7, ${PROXY}`))).status, 200);
});
after(() => server?.stop());

test('the device behind the reverse proxy counts, not the proxy', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login('falsch', `203.0.113.8, ${PROXY}`)).status, 401);
  assert.equal((await login(PASSWORD, `203.0.113.8, ${PROXY}`)).status, 429, 'this device is locked');
  assert.equal((await login(PASSWORD, `203.0.113.7, ${PROXY}`)).status, 200, 'another device behind the same proxy is not');
  const failed = (await admin.get('/api/auth/security')).data.logins.filter((l) => !l.ok);
  assert.deepEqual([...new Set(failed.map((l) => l.ip))], ['203.0.113.8']);
});

test('a device can not choose its address itself', async () => {
  // the proxy appends the real address, whatever the browser sent before it stays unread
  assert.equal((await login(PASSWORD, `203.0.113.99, 203.0.113.8, ${PROXY}`)).status, 429);
  // an unknown proxy is a device like any other
  await login('falsch', '203.0.113.7, 198.51.100.4');
  const [last] = (await admin.get('/api/auth/security')).data.logins.filter((l) => !l.ok);
  assert.equal(last.ip, '198.51.100.4');
});
