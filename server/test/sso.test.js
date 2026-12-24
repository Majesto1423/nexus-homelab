import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const stranger = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
let server;
let admin;
let idp;
let issuer;
let settings;
let group;
const codes = new Map();
// what the next sign-in puts into its token
let person;
let forge = {};

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
function sign(claims, { alg = 'RS256', key = rsa.privateKey, kid = 'eins' } = {}) {
  const head = `${b64({ alg, kid })}.${b64(claims)}`;
  if (alg === 'none') return `${head}.`;
  if (alg === 'HS256') return `${head}.${crypto.createHmac('sha256', key).update(head).digest('base64url')}`;
  return `${head}.${crypto.sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

before(async () => {
  idp = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => {
      const url = new URL(req.url, issuer);
      const json = (data, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (url.pathname === '/realm/.well-known/openid-configuration') return json({ issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, userinfo_endpoint: `${issuer}/me` });
      if (url.pathname === '/realm/keys') return json({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'eins', use: 'sig' }, { ...ec.publicKey.export({ format: 'jwk' }), kid: 'zwei' }] });
      if (url.pathname === '/realm/me') return json({ sub: forge.me ?? person.sub, groups: person.groups });
      if (url.pathname === '/realm/token') {
        const p = new URLSearchParams(body);
        const asked = codes.get(p.get('code'));
        codes.delete(p.get('code'));
        if (!asked || req.headers.authorization !== `Basic ${Buffer.from('nexus:geheim%2F1').toString('base64')}` || p.get('redirect_uri') !== asked.redirect_uri
          || crypto.createHash('sha256').update(p.get('code_verifier')).digest('base64url') !== asked.code_challenge) return json({ error: 'invalid_grant' }, 400);
        const now = Math.floor(Date.now() / 1000);
        const { groups, ...known } = person;
        const claims = { iss: issuer, aud: 'nexus', exp: now + 300, iat: now, nonce: asked.nonce, ...known, ...forge.claims };
        return json({ access_token: 'x', token_type: 'Bearer', id_token: sign(claims, forge.sign) });
      }
      return json({}, 404);
    });
  });
  await new Promise((r) => { idp.listen(0, '127.0.0.1', r); });
  issuer = `http://127.0.0.1:${idp.address().port}/realm`;
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
  await admin.post('/api/users', { username: 'lea', password: PASSWORD, perms: {} });
  group = (await admin.post('/api/users/groups', { name: 'Büro', perms: { docs: 'edit' } })).data.id;
  settings = { enabled: true, name: 'Beispiel GmbH', issuer, clientId: 'nexus', clientSecret: 'geheim/1', address: server.url, map: [{ value: 'buero', group }], groupClaim: 'groups' };
});
after(async () => { await server?.stop(); idp.closeAllConnections(); idp.close(); });

/** what a browser does: start, sign in there, come back */
async function signIn({ from = null, next = '', change = (u) => u, other = false } = {}) {
  const jar = new Map(from ? [['hl_session', from.cookie.split('=')[1]]] : []);
  const visit = async (url) => {
    const r = await fetch(url, { redirect: 'manual', headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); if (v) jar.set(k, v); else jar.delete(k); }
    return r;
  };
  let to;
  if (from) {
    const r = await fetch(`${server.url}/api/auth/sso/link`, { method: 'POST', headers: { cookie: from.cookie, 'x-hl': '1' } });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar.set(k, v); }
    to = (await r.json()).url;
  } else to = (await visit(`${server.url}/api/auth/sso/start?next=${encodeURIComponent(next)}`)).headers.get('location');
  const asked = Object.fromEntries(new URL(to).searchParams);
  assert.equal(asked.redirect_uri, `${server.url}/api/auth/sso/callback`);
  const code = crypto.randomBytes(8).toString('hex');
  codes.set(code, asked);
  if (other) jar.clear();
  const r = await visit(change(`${asked.redirect_uri}?code=${code}&state=${asked.state}`));
  const c = server.client();
  c.cookie = jar.has('hl_session') ? `hl_session=${jar.get('hl_session')}` : '';
  return { to: r.headers.get('location'), client: c, asked };
}
const save = async (more) => { const r = await admin.put('/api/settings/oidc', { ...settings, ...more }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };

test('settings: checked, and the secret never comes back', async () => {
  assert.equal((await server.client().get('/api/auth/status')).data.sso, null);
  assert.equal((await fetch(`${server.url}/api/auth/sso/start`, { redirect: 'manual' })).headers.get('location'), '/?sso=off');
  assert.equal((await admin.put('/api/settings/oidc', { ...settings, issuer: `${issuer}/falsch` })).status, 502);
  assert.equal((await admin.put('/api/settings/oidc', { ...settings, clientId: '' })).status, 400);
  const c = await save();
  assert.deepEqual([c.hasSecret, c.clientSecret, c.redirect, c.scopes], [true, undefined, `${server.url}/api/auth/sso/callback`, 'openid profile email']);
  assert.deepEqual((await server.client().get('/api/auth/status')).data.sso, { name: 'Beispiel GmbH', only: false });
  const lea = server.client();
  await lea.login('lea', PASSWORD);
  assert.equal((await lea.get('/api/settings/oidc')).status, 403);
});

test('an unknown person gets in only after connecting the account', async () => {
  person = { sub: 'lea-1', preferred_username: 'lea', email: 'lea@example.org', groups: ['buero'] };
  assert.equal((await signIn()).to, '/?sso=unknown');
  const lea = server.client();
  await lea.login('lea', PASSWORD);
  assert.equal((await signIn({ from: lea })).to, '/settings/security?sso=linked');
  const r = await signIn({ next: '/docs/3?x=1' });
  assert.equal(r.to, '/docs/3?x=1');
  const { user } = (await r.client.get('/api/auth/status')).data;
  assert.deepEqual([user.username, user.perms, user.sso], ['lea', { docs: 'edit' }, true]);
  for (const evil of ['//evil.test', '/\\evil.test', 'https://evil.test', '/api/auth/logout']) assert.equal((await signIn({ next: evil })).to, '/', evil);
  person = { ...person, sub: 'fremd' };
  const admins = await signIn({ from: admin });
  assert.equal(admins.to, '/settings/security?sso=linked');
  assert.equal((await signIn({ from: lea })).to, '/settings/security?sso=taken');
});

test('groups follow the company account, those given by hand stay', async () => {
  const mine = async () => (await admin.get('/api/users')).data.users.find((u) => u.username === 'lea').groups;
  person = { sub: 'lea-1', preferred_username: 'lea', groups: [] };
  await signIn();
  assert.deepEqual(await mine(), []);
  const { id } = (await admin.get('/api/users')).data.users.find((u) => u.username === 'lea');
  await admin.put(`/api/users/${id}`, { groups: [group] });
  await signIn();
  assert.deepEqual(await mine(), [group]);
});

test('a forged, old or foreign token is refused', async () => {
  person = { sub: 'lea-1', preferred_username: 'lea', groups: [] };
  const now = Math.floor(Date.now() / 1000);
  const cases = {
    'other key': { sign: { key: stranger.privateKey } }, 'no signature': { sign: { alg: 'none' } }, 'public key as password': { sign: { alg: 'HS256', key: rsa.publicKey.export({ type: 'spki', format: 'pem' }) } },
    'unknown key': { sign: { kid: 'drei' } }, 'other service': { claims: { iss: 'https://evil.test' } }, 'other application': { claims: { aud: 'andere' } }, 'two applications': { claims: { aud: ['nexus', 'andere'] } },
    'expired': { claims: { exp: now - 600 } }, 'other sign-in': { claims: { nonce: 'x' } }, 'nobody': { claims: { sub: '' } },
  };
  for (const [what, f] of Object.entries(cases)) {
    forge = f;
    const r = await signIn();
    assert.equal(r.to, '/?sso=failed', what);
    assert.equal(r.client.cookie, '', what);
  }
  forge = { sign: { alg: 'ES256', key: ec.privateKey, kid: 'zwei' } };
  assert.equal((await signIn()).to, '/', 'ES256 is fine');
  forge = {};
});

test('the return belongs to the browser that began, and works once', async () => {
  assert.equal((await signIn({ other: true })).to, '/?sso=expired');
  assert.equal((await signIn({ change: (u) => u.replace(/state=.*/, 'state=x') })).to, '/?sso=expired');
  assert.equal((await signIn({ change: (u) => u.replace(/code=[^&]*/, 'error=access_denied') })).to, '/?sso=denied');
  assert.equal((await signIn({ change: (u) => u.replace(/code=[^&]*/, 'code=falsch') })).to, '/?sso=failed');
});

test('one device cannot use up the places of all others', async () => {
  person = { sub: 'lea-1', preferred_username: 'lea', groups: [] };
  const start = async (more = {}) => {
    const r = await fetch(`${server.url}/api/auth/sso/start?here=1`, { redirect: 'manual', headers: more });
    return { state: new URL(r.headers.get('location')).searchParams.get('state'), cookie: r.headers.getSetCookie()[0].split(';')[0] };
  };
  const back = async ({ state, cookie }) => (await fetch(`${server.url}/api/auth/sso/callback?error=access_denied&state=${state}`, { redirect: 'manual', headers: { cookie } })).headers.get('location');
  const [first, second, other] = [await start(), await start(), await start({ 'x-forwarded-for': '10.9.9.9' })];
  for (let i = 0; i < 299; i++) await start();
  assert.equal(await back(first), '/?sso=expired', 'the oldest one of this address makes room');
  assert.equal(await back(second), '/?sso=denied');
  assert.equal(await back(other), '/?sso=denied');
});

test('accounts can be created, but never taken over', async () => {
  await save({ create: true, onlyMapped: true });
  person = { sub: 'neu-1', preferred_username: 'kim@example.org', email: 'kim@example.org', groups: [] };
  assert.equal((await signIn()).to, '/?sso=nogroup');
  person.groups = ['/buero'];
  const kim = await signIn();
  assert.equal(kim.to, '/');
  const row = (await admin.get('/api/users')).data.users.find((u) => u.username === 'kim');
  assert.deepEqual([row.admin, row.perms, row.effective, row.email, row.password, row.sso], [false, {}, { docs: 'edit' }, 'kim@example.org', false, true]);
  assert.equal((await kim.client.del('/api/auth/sso/link')).status, 400, 'without a password this would lock the account');
  person = { sub: 'neu-2', preferred_username: 'Admin', groups: ['buero'] };
  assert.equal((await signIn()).to, '/?sso=exists');
});

test('with only the company account passwords are left to the admins', async () => {
  await save({ onlySso: true });
  const r = await server.client().post('/api/auth/login', { username: 'lea', password: PASSWORD });
  assert.deepEqual([r.status, /Beispiel GmbH/.test(r.data.error)], [403, true]);
  assert.equal((await server.client().post('/api/auth/login', { username: 'lea', password: 'falsch-falsch' })).status, 401);
  await server.client().login('admin', PASSWORD);
});
