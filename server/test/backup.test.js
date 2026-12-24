import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import Database from 'better-sqlite3';
import { setupAdmin, startServer, tempDir } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let admin;
let leaId;
const unpacked = tempDir('nexus-backup-test-');
// the server's own temp folder, to see that the backup cleans up after itself
const serverTmp = tempDir('nexus-backup-tmp-');

before(async () => {
  server = await startServer({ env: { TMPDIR: serverTmp } });
  admin = await setupAdmin(server, 'admin', PASSWORD);
  const r = await admin.post('/api/users', { username: 'lea', password: PASSWORD, perms: { finance: 'edit' } });
  leaId = r.data.users.find((u) => u.username === 'lea').id;
  const lea = server.client();
  await lea.login('lea', PASSWORD);
  assert.equal((await lea.post('/api/finance/transactions', { date: '2026-12-01', amount: 3.2, payee: 'Bäcker' })).status, 200);
  assert.equal((await admin.post('/api/planner/tasks', { title: 'Backup prüfen' })).status, 200);
});
after(async () => {
  await server?.stop();
  fs.rmSync(unpacked, { recursive: true, force: true });
  fs.rmSync(serverTmp, { recursive: true, force: true });
});

test('the backup is an archive with every database', async () => {
  const r = await admin.get('/api/backup');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition') || '', /nexus-datenbanken-\d{4}-\d{2}-\d{2}\.tar\.gz/);
  const file = path.join(unpacked, 'backup.tar.gz');
  fs.writeFileSync(file, r.data);
  const names = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).split('\n').filter(Boolean).sort();
  assert.ok(names.includes('homelab.db'), names.join(', '));
  assert.ok(names.includes(`users/${leaId}/personal.db`), names.join(', '));
  execFileSync('tar', ['-xzf', file, '-C', unpacked]);

  const shared = new Database(path.join(unpacked, 'homelab.db'), { readonly: true });
  try {
    assert.equal(shared.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(shared.prepare('SELECT username FROM users ORDER BY id').all().map((u) => u.username), ['admin', 'lea']);
    assert.ok(shared.prepare('SELECT 1 FROM tasks WHERE title = ?').get('Backup prüfen'));
  } finally {
    shared.close();
  }
  const personal = new Database(path.join(unpacked, 'users', String(leaId), 'personal.db'), { readonly: true });
  try {
    assert.equal(personal.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(personal.prepare('SELECT payee, amount FROM fin_transactions').all(), [{ payee: 'Bäcker', amount: 3.2 }]);
  } finally {
    personal.close();
  }
});

test('the backup leaves no temporary files behind', async () => {
  // the cleanup runs after the response was sent
  let left = [];
  for (let i = 0; i < 20; i++) {
    left = fs.readdirSync(serverTmp);
    if (!left.length) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.deepEqual(left, []);
});

test('after a restart on the same data everything is still there', async () => {
  const dataDir = server.dataDir;
  await server.stop({ keepData: true });
  server = await startServer({ dataDir });
  const status = await server.client().get('/api/auth/status');
  assert.equal(status.data.setupRequired, false);
  const lea = server.client();
  await lea.login('lea', PASSWORD);
  assert.deepEqual((await lea.get('/api/finance/transactions')).data.map((t) => t.payee), ['Bäcker']);
  const again = server.client();
  await again.login('admin', PASSWORD);
  assert.ok((await again.get('/api/planner/tasks')).data.some((t) => t.title === 'Backup prüfen'));
});
