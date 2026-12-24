// The tests run in this order and share one server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { SERVER_DIR, startServer, totp, totpStepNow } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let admin;

before(async () => { server = await startServer(); });
after(async () => { await server?.stop(); });

test('a new installation asks for the first account', async () => {
  const r = await server.client().get('/api/auth/status');
  assert.equal(r.status, 200);
  assert.equal(r.data.setupRequired, true);
  assert.equal(r.data.user, null);
});

test('the first account needs a proper name and password', async () => {
  const c = server.client();
  assert.equal((await c.post('/api/auth/setup', { username: 'ad', password: PASSWORD })).status, 400);
  assert.equal((await c.post('/api/auth/setup', { username: 'admin', password: 'kurz' })).status, 400);
  assert.equal((await c.post('/api/auth/setup', { username: 'admin', password: 12345678 })).status, 400);
});

test('setup creates an admin and signs in', async () => {
  admin = server.client();
  const r = await admin.post('/api/auth/setup', { username: 'admin', password: PASSWORD });
  assert.equal(r.status, 200);
  assert.match(admin.cookie, /^hl_session=[0-9a-f]{64}$/);
  const status = await admin.get('/api/auth/status');
  assert.equal(status.data.setupRequired, false);
  assert.equal(status.data.user.username, 'admin');
  assert.equal(status.data.user.admin, true);
  assert.equal(status.data.chooseModules, true);
});

test('setup works only once', async () => {
  const r = await server.client().post('/api/auth/setup', { username: 'zweiter', password: PASSWORD });
  assert.equal(r.status, 403);
});

test('the API needs a session', async () => {
  const r = await server.client().get('/api/system');
  assert.equal(r.status, 401);
});

test('changes need the X-HL header, so a plain form on another site cannot post', async () => {
  const r = await admin.post('/api/planner/tasks', { title: 'Test' }, { csrf: false });
  assert.equal(r.status, 403);
  const ok = await admin.post('/api/planner/tasks', { title: 'Test' });
  assert.equal(ok.status, 200);
});

test('a broken cookie of another app does not break the portal', async () => {
  const r = await admin.get('/api/system', { headers: { cookie: `other=%E0%A4%A; ${admin.cookie}` } });
  assert.equal(r.status, 200);
});

test('unknown API addresses answer 404 as JSON, with the security headers', async () => {
  const r = await admin.get('/api/gibt-es-nicht');
  assert.equal(r.status, 404);
  assert.equal(r.data.error, 'Nicht gefunden');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(r.headers.get('x-powered-by'), null);
});

test('/api/system reports the version from package.json', async () => {
  const { version } = JSON.parse(fs.readFileSync(path.join(SERVER_DIR, 'package.json'), 'utf8'));
  const r = await admin.get('/api/system');
  assert.equal(r.status, 200);
  assert.equal(r.data.version, version);
  assert.ok(r.data.disk.total > 0);
});

test('wrong password is refused, the right one signs in', async () => {
  const c = server.client();
  const wrong = await c.post('/api/auth/login', { username: 'admin', password: 'falsch-falsch' });
  assert.equal(wrong.status, 401);
  assert.equal(c.cookie, '');
  const unknown = await c.post('/api/auth/login', { username: 'niemand', password: PASSWORD });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.data.error, wrong.data.error, 'unknown names must look like wrong passwords');
  await c.login('admin', PASSWORD);
  assert.equal((await c.get('/api/system')).status, 200);
});

test('logout ends the session on the server', async () => {
  const c = server.client();
  await c.login('admin', PASSWORD);
  const token = c.cookie;
  assert.equal((await c.post('/api/auth/logout')).status, 200);
  c.cookie = token;
  assert.equal((await c.get('/api/system')).status, 401);
});

test('a new password signs out the other devices', async () => {
  const other = server.client();
  await other.login('admin', PASSWORD);
  assert.equal((await admin.post('/api/auth/password', { current: 'falsch-falsch', next: 'neu-geheim-123' })).status, 400);
  assert.equal((await admin.post('/api/auth/password', { current: PASSWORD, next: 'kurz' })).status, 400);
  const r = await admin.post('/api/auth/password', { current: PASSWORD, next: 'neu-geheim-123' });
  assert.equal(r.status, 200);
  assert.equal((await other.get('/api/system')).status, 401);
  assert.equal((await admin.get('/api/system')).status, 200);
  assert.equal((await admin.post('/api/auth/password', { current: 'neu-geheim-123', next: PASSWORD })).status, 200);
});

let recovery;
let secret;
let enabledAt;

test('two-factor login can be switched on with a code from the app', async () => {
  assert.equal((await admin.post('/api/auth/2fa/setup', { password: 'falsch-falsch' })).status, 400);
  const setup = await admin.post('/api/auth/2fa/setup', { password: PASSWORD });
  assert.equal(setup.status, 200);
  secret = setup.data.secret;
  assert.match(setup.data.uri, /^otpauth:\/\/totp\/Nexus%3Aadmin\?secret=[A-Z2-7]+&issuer=Nexus&/);
  assert.equal((await admin.post('/api/auth/2fa/enable', { code: '000000' })).status, 400);
  enabledAt = totpStepNow();
  const r = await admin.post('/api/auth/2fa/enable', { code: totp(secret, enabledAt) });
  assert.equal(r.status, 200);
  recovery = r.data.recovery;
  assert.equal(recovery.length, 10);
  const sec = await admin.get('/api/auth/security');
  assert.equal(sec.data.twofactor, true);
  assert.equal(sec.data.recoveryLeft, 10);
});

test('with two-factor login the password alone gives no session', async () => {
  const c = server.client();
  const r = await c.post('/api/auth/login', { username: 'admin', password: PASSWORD });
  assert.equal(r.status, 200);
  assert.equal(r.data.twofactor, true);
  assert.equal(c.cookie, '');
  assert.equal((await c.get('/api/system')).status, 401);
});

async function ticket() {
  const r = await server.client().post('/api/auth/login', { username: 'admin', password: PASSWORD });
  assert.equal(r.data.twofactor, true);
  return r.data.ticket;
}

test('a code that was already used is refused', async () => {
  const c = server.client();
  const r = await c.post('/api/auth/login/2fa', { ticket: await ticket(), code: totp(secret, enabledAt) });
  assert.equal(r.status, 401);
  assert.equal(c.cookie, '');
});

test('a fresh code signs in', async () => {
  const c = server.client();
  const r = await c.post('/api/auth/login/2fa', { ticket: await ticket(), code: totp(secret, totpStepNow() + 1) });
  assert.equal(r.status, 200);
  assert.equal(r.data.recoveryUsed, false);
  assert.equal((await c.get('/api/system')).status, 200);
});

test('a recovery code works exactly once', async () => {
  const c = server.client();
  const first = await c.post('/api/auth/login/2fa', { ticket: await ticket(), code: recovery[0].toUpperCase() });
  assert.equal(first.status, 200);
  assert.equal(first.data.recoveryUsed, true);
  assert.equal(first.data.recoveryLeft, 9);
  const again = await server.client().post('/api/auth/login/2fa', { ticket: await ticket(), code: recovery[0] });
  assert.equal(again.status, 401);
  // a success resets the failure count for the lockout test below
  const ok = await server.client().post('/api/auth/login/2fa', { ticket: await ticket(), code: recovery[1] });
  assert.equal(ok.status, 200);
});

test('a ticket sent as a list is the same ticket', async () => {
  const t = await ticket();
  const r = await server.client().post('/api/auth/login/2fa', { ticket: [t], code: recovery[2] });
  assert.equal(r.status, 200);
  const reuse = await server.client().post('/api/auth/login/2fa', { ticket: t, code: recovery[3] });
  assert.equal(reuse.status, 401, 'a used ticket must be gone');
});

// keep this last: afterwards this address is locked for 15 minutes
test('five wrong codes end the login and lock the address', async () => {
  const t = await ticket();
  for (let i = 0; i < 5; i++) {
    const r = await server.client().post('/api/auth/login/2fa', { ticket: t, code: '000000' });
    assert.equal(r.status, 401);
  }
  const dead = await server.client().post('/api/auth/login/2fa', { ticket: t, code: totp(secret, totpStepNow() + 1) });
  assert.equal(dead.status, 401);
  const locked = await server.client().post('/api/auth/login', { username: 'admin', password: PASSWORD });
  assert.equal(locked.status, 429);
  assert.equal(locked.data.code, 'locked');
  assert.equal((await admin.get('/api/system')).status, 200);
});
