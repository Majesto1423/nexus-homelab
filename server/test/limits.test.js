import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
const [HERE, THERE] = ['203.0.113.7', '203.0.113.8'];
const agent = new http.Agent({ keepAlive: true, maxSockets: 40 });
let server;
let admin;
let lea;
let idp;
// how often the company's sign-in service was asked
let asked = 0;

/** the tests come from the loopback, and that one may name another address */
const ask = (path, { from = HERE, cookie = '' } = {}) => new Promise((resolve, reject) => {
  http.get(`${server.url}${path}`, { agent, headers: { 'x-forwarded-for': from, cookie } }, (res) => {
    let body = '';
    res.setEncoding('utf8').on('data', (d) => { body += d; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject);
});
async function many(n, job) {
  const count = {};
  let left = n;
  await Promise.all(Array.from({ length: 40 }, async () => { while (left-- > 0) { const s = await job(); count[s] = (count[s] || 0) + 1; } }));
  return count;
}

before(async () => {
  idp = http.createServer((req, res) => {
    const at = `http://${req.headers.host}`;
    const token = req.url === '/token';
    if (token) asked += 1;
    res.writeHead(token ? 400 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(token ? { error: 'invalid_grant' } : { issuer: at, authorization_endpoint: `${at}/auth`, token_endpoint: `${at}/token`, jwks_uri: `${at}/keys` }));
  });
  await new Promise((r) => { idp.listen(0, '127.0.0.1', r); });
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
  await admin.post('/api/users', { username: 'lea', password: PASSWORD, perms: { docs: 'view' } });
  lea = server.client();
  await lea.login('lea', PASSWORD);
  const r = await admin.put('/api/settings/oidc', { enabled: true, issuer: `http://127.0.0.1:${idp.address().port}`, clientId: 'nexus', address: server.url });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});
after(async () => { agent.destroy(); await server?.stop(); idp.closeAllConnections(); idp.close(); });

async function comeBack(from) {
  const start = await ask('/api/auth/sso/start?here=1', { from });
  const state = new URL(start.headers.location).searchParams.get('state');
  return (await ask(`/api/auth/sso/callback?code=x&state=${state}`, { from, cookie: start.headers['set-cookie'][0].split(';')[0] })).headers.location;
}

test('a stranger cannot have the company account asked without end', async () => {
  const came = await many(500, () => comeBack(HERE));
  assert.deepEqual([asked, came], [300, { '/?sso=failed': 300, '/?sso=busy': 200 }]);
  assert.equal(await comeBack(THERE), '/?sso=failed', 'the others are not affected');
});

test('a stranger does not get the whole server, whoever is signed in at the same address does not notice', async () => {
  await many(3000, async () => (await ask('/api/auth/status')).status);
  const refused = await ask('/api/auth/status');
  assert.equal(refused.status, 429);
  assert.match(JSON.parse(refused.body).error, /^Zu viele Anfragen/);
  assert.ok(Number(refused.headers['retry-after']) > 0);
  assert.equal((await ask('/ics/x.ics')).status, 429, 'without a login as well');
  assert.equal((await ask('/api/auth/status', { from: THERE })).status, 200);
  assert.equal((await ask('/api/docs', { cookie: admin.cookie })).status, 200);
});

test('an account counts for itself, wherever it comes from', async () => {
  const left = async (who, from) => Number(/remaining=(\d+)/.exec((await ask('/api/docs', { from, cookie: who.cookie })).headers.ratelimit)[1]);
  const before = await left(admin, HERE);
  assert.equal(await left(admin, THERE), before - 1);
  assert.equal(await left(lea, HERE), 29999);
});
