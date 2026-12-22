// A connection that stays open (live values, VM console) ends together with the session it was opened in.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let admin;
before(async () => { server = await startServer(); admin = await setupAdmin(server); });
after(() => server?.stop());

const signedIn = async (password = PASSWORD) => { const c = server.client(); await c.login('admin', password); return c; };
/** opens the live stream of a session; `closed` turns true when the server ends it */
async function open(client) {
  const abort = new AbortController();
  const res = await fetch(`${server.url}/api/widgets/ha/stream`, { headers: { cookie: client.cookie }, signal: abort.signal });
  assert.equal(res.status, 200);
  const stream = { closed: false, abort: () => abort.abort() };
  (async () => { for await (const _ of res.body); })().then(() => { stream.closed = true; }, () => {});
  return stream;
}
const soon = () => new Promise((r) => setTimeout(r, 300));

test('signing out closes the connections of this session only', async () => {
  const [a, b] = [await signedIn(), await signedIn()];
  const [streamA, streamB] = [await open(a), await open(b)];
  await soon();
  assert.deepEqual([streamA.closed, streamB.closed], [false, false]);
  assert.equal((await a.post('/api/auth/logout')).status, 200);
  await soon();
  assert.deepEqual([streamA.closed, streamB.closed], [true, false]);
  streamB.abort();
});

test('ending one session, or all others, in the security settings', async () => {
  const [lost, other] = [await signedIn(), await signedIn()];
  const own = await open(admin);
  const [streamLost, streamOther] = [await open(lost), await open(other)];
  // the newest sign-in is `other`, the one before it is `lost`
  const newest = (await admin.get('/api/auth/security')).data.sessions.filter((s) => !s.current).sort((x, y) => y.id - x.id);
  assert.equal((await admin.del(`/api/auth/sessions/${newest[1].id}`)).status, 200);
  await soon();
  assert.deepEqual([streamLost.closed, streamOther.closed, own.closed], [true, false, false]);
  assert.ok((await admin.del('/api/auth/sessions')).data.removed >= 1);
  await soon();
  assert.deepEqual([streamOther.closed, own.closed], [true, false]);
  own.abort();
});

test('a new password ends what the other devices have open', async () => {
  const other = await signedIn();
  const [stream, own] = [await open(other), await open(admin)];
  assert.equal((await admin.post('/api/auth/password', { current: PASSWORD, next: 'neu-geheim-123' })).status, 200);
  await soon();
  assert.deepEqual([stream.closed, own.closed], [true, false]);
  own.abort();
});
