// /api/health and stopping: SIGTERM lets running requests finish, refuses new ones and closes the databases cleanly.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server;
let admin;

before(async () => {
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
});
after(async () => { await server?.stop(); });

test('/api/health answers without a login and tells nothing else', async () => {
  const r = await fetch(`${server.url}/api/health`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { status: 'ok' });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('set-cookie'), null);
});

test('/api/health can be called in a loop', async () => {
  const answers = await Promise.all(Array.from({ length: 50 }, () => fetch(`${server.url}/api/health`).then((r) => r.status)));
  assert.ok(answers.every((s) => s === 200));
});

test('private databases are open before the shutdown', async () => {
  // a second account, so a personal database is open too
  const r = await admin.post('/api/users', { username: 'lea', password: PASSWORD, perms: { finance: 'edit' } });
  assert.equal(r.status, 200);
  const lea = server.client();
  await lea.login('lea', PASSWORD);
  assert.equal((await lea.post('/api/finance/transactions', { date: '2026-12-01', amount: 5, payee: 'Kiosk' })).status, 200);
  assert.equal((await admin.post('/api/finance/transactions', { date: '2026-12-02', amount: 7, payee: 'Markt' })).status, 200);
});

test('a new account starts with some staples, all of them can be removed', async () => {
  assert.deepEqual((await admin.get('/api/food/meta')).data.staples, ['Pfeffer', 'Salz', 'Wasser', 'Zucker', 'Öl']);
  assert.deepEqual((await admin.put('/api/food/staples', { names: [] })).data, []);
});

test('SIGTERM lets a running request finish, refuses new ones and exits with 0', async () => {
  const body = JSON.stringify({ title: 'Kurz vor dem Herunterfahren' });
  const answer = new Promise((resolve, reject) => {
    const req = http.request(`${server.url}/api/planner/tasks`, {
      method: 'POST',
      headers: { cookie: admin.cookie, 'x-hl': '1', 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(text) }));
    });
    req.on('error', reject);
    // half the body now: the request is running when the signal comes
    req.write(body.slice(0, 10));
    setTimeout(async () => {
      server.child.kill('SIGTERM');
      await sleep(500);
      try {
        await fetch(`${server.url}/api/health`);
        reject(new Error('a new connection was still accepted'));
      } catch {
        req.end(body.slice(10));
      }
    }, 300);
  });
  const started = Date.now();
  const r = await answer;
  assert.equal(r.status, 200);
  assert.equal(r.data.title, 'Kurz vor dem Herunterfahren');
  assert.equal(await server.exited, 0);
  assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`);
  assert.match(server.output.join(''), /Nexus beendet/);
});

test('the databases were written back and closed', () => {
  const left = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.db-(wal|shm)$/.test(e.name)) left.push(path.relative(server.dataDir, full));
    }
  };
  walk(server.dataDir);
  assert.deepEqual(left, []);
});

test('after the restart the task written during the shutdown is there', async () => {
  const dataDir = server.dataDir;
  server = await startServer({ dataDir });
  const c = server.client();
  await c.login('admin', PASSWORD);
  const tasks = await c.get('/api/planner/tasks');
  assert.ok(tasks.data.some((t) => t.title === 'Kurz vor dem Herunterfahren'));
  const lea = server.client();
  await lea.login('lea', PASSWORD);
  assert.deepEqual((await lea.get('/api/finance/transactions')).data.map((t) => t.payee), ['Kiosk']);
});

test('after the restart the emptied list of staples is still empty', async () => {
  const c = server.client();
  await c.login('admin', PASSWORD);
  assert.deepEqual((await c.get('/api/food/meta')).data.staples, []);
});

test('a second signal ends at once', async () => {
  server.child.kill('SIGTERM');
  server.child.kill('SIGTERM');
  const code = await server.exited;
  assert.ok(code === 0 || code === 1, String(code));
});
