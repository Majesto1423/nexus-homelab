import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { after, before, test } from 'node:test';
import zlib from 'node:zlib';
import { encrypt, unpackSteps } from '../src/backupfile.js';
import { finishRestore, writeMark } from '../src/restoreSwap.js';
import { SERVER_DIR, setupAdmin, startServer, tempDir } from './helpers.js';

const PASSWORD = 'geheim-12345';
const KEY = 'ein langes Backup-Passwort';
const target = tempDir('nexus-backup-target-');
const work = tempDir('nexus-backup-work-');
let server;
let admin;

const send = async (client, url, name, bytes) => {
  const form = new FormData();
  form.append('file', new Blob([bytes]), name);
  const r = await fetch(server.url + url, { method: 'POST', headers: { cookie: client.cookie, 'x-hl': '1' }, body: form });
  return { status: r.status, data: await r.json() };
};
const finished = async () => {
  for (let i = 0; i < 300; i++) {
    const { data } = await admin.get('/api/backup/state');
    if (!data.running) return data;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Das Backup wird nicht fertig');
};
const again = async () => {
  await server.exited;
  server = await startServer({ dataDir: server.dataDir });
  admin = server.client();
  await admin.login('admin', PASSWORD);
};
const names = (tar) => execFileSync('tar', ['-tf', '-'], { input: tar, encoding: 'utf8', maxBuffer: 1e8 }).split('\n').filter(Boolean);
async function open(file, password) {
  const parts = [];
  await pipeline([...unpackSteps(file, password), new Writable({ write(c, _, done) { parts.push(c); done(); } })]);
  return Buffer.concat(parts);
}

before(async () => {
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
  const { data } = await admin.post('/api/users', { username: 'lea', password: PASSWORD, perms: { finance: 'edit', files: 'edit' } });
  const id = data.users.find((u) => u.username === 'lea').id;
  await admin.post('/api/planner/tasks', { title: 'Vor dem Backup' });
  for (const [dir, file, content] of [
    ['files/letters', 'brief.txt', 'kein Zwischenspeicher'], [`users/${id}/files/letters`, 'lea.txt', 'auch nicht'], ['letters/7', 'seite.png', 'Zwischenspeicher'],
    [`users/${id}/letters/1`, 'seite.png', 'Zwischenspeicher'], ['shared', 'plan.txt', 'für alle'], ['caddy', 'state.json', '{}'], ['games-cache', 'x', 'x'],
  ]) {
    fs.mkdirSync(path.join(server.dataDir, dir), { recursive: true });
    fs.writeFileSync(path.join(server.dataDir, dir, file), content);
  }
});
after(async () => {
  await server?.stop();
  for (const dir of [target, work]) fs.rmSync(dir, { recursive: true, force: true });
});

test('encryption: right password, wrong password, cut off and changed', async () => {
  const file = path.join(work, 'x');
  for (const size of [0, 5, 1024 * 1024, 1024 * 1024 + 1, 2.5 * 1024 * 1024]) {
    const plain = Buffer.alloc(size, 'Nexus ');
    await pipeline([Readable.from([plain.subarray(0, 700000), plain.subarray(700000)]), zlib.createGzip({ level: 0 }), await encrypt(KEY), fs.createWriteStream(file)]);
    assert.ok((await open(file, KEY)).equals(plain), String(size));
  }
  const whole = fs.readFileSync(file);
  await assert.rejects(open(file, 'falsch'), /Passwort stimmt nicht/);
  await assert.rejects(open(file, ''), (e) => e.code === 'password');
  const variants = {
    'last frame missing': whole.subarray(0, 24 + 4 + 1024 * 1024 + 16),
    'last byte missing': whole.subarray(0, -1),
    'one byte changed': Buffer.concat([whole.subarray(0, 1500000), Buffer.from([whole[1500000] ^ 1]), whole.subarray(1500001)]),
    'something behind it': Buffer.concat([whole, Buffer.from('mehr als vier Bytes')]),
    'first frame twice': Buffer.concat([whole.subarray(0, 24 + 4 + 1024 * 1024 + 16), whole.subarray(24)]),
  };
  for (const [what, bytes] of Object.entries(variants)) {
    fs.writeFileSync(file, bytes);
    await assert.rejects(open(file, KEY), undefined, what);
  }
});

test('only admins reach the backups', async () => {
  const lea = server.client();
  await lea.login('lea', PASSWORD);
  for (const url of ['/api/backup/state', '/api/backup/files', '/api/backup/download']) assert.equal((await lea.get(url)).status, 403, url);
  assert.equal((await lea.post('/api/backup/run')).status, 403);
  assert.equal((await lea.post('/api/backup/restore/apply')).status, 403);
  assert.equal((await send(lea, '/api/backup/restore/upload', 'x', 'x')).status, 403);
  assert.equal((await server.client().get('/api/backup/state')).status, 401);
});

test('settings are checked and passwords never come back', async () => {
  const put = (more) => admin.put('/api/backup/settings', { enabled: true, target: 'folder', folder: target, every: 'day', hour: 3, keep: 2, ...more });
  assert.match((await put()).data.error, /Backup-Passwort/);
  assert.match((await put({ password: 'kurz' })).data.error, /mindestens 10/);
  assert.match((await put({ password: KEY, folder: '/gibt/es/nicht' })).data.error, /gibt es nicht/);
  assert.match((await put({ password: KEY, folder: path.join(server.dataDir, 'files') })).data.error, /Datenordner/);
  assert.match((await put({ password: KEY, target: 'webdav', url: 'ftp://x' })).data.error, /WebDAV/);
  const r = await put({ password: KEY });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.settings.hasPassword, true);
  assert.ok(!JSON.stringify(r.data).includes(KEY));
  assert.ok(r.data.next > Date.now());
  assert.equal((await put()).status, 200, 'the password stays when it is left out');
});

test('a backup holds everything but the caches, and only the newest stay', async () => {
  for (let i = 0; i < 3; i++) {
    assert.equal((await admin.post('/api/backup/run')).status, 200);
    const { state } = await finished();
    assert.equal(state.error, null);
    assert.ok(state.size > 0);
  }
  const files = (await admin.get('/api/backup/files')).data;
  assert.equal(files.length, 2);
  assert.deepEqual(fs.readdirSync(target).sort(), files.map((f) => f.name).sort());
  const list = names(await open(path.join(target, files[0].name), KEY));
  for (const n of ['./manifest.json', './databases/homelab.db', './databases/users/2/personal.db', './files/letters/brief.txt', './users/2/files/letters/lea.txt', './shared/plan.txt']) assert.ok(list.includes(n), `${n}\n${list.join('\n')}`);
  for (const n of list) assert.ok(!/^\.\/(letters|caddy|games-cache|backups|homelab\.db|users\/2\/letters|users\/2\/personal\.db)/.test(n), n);
  const copy = await admin.get(`/api/backup/files/${files[0].name}`);
  assert.ok(copy.data.equals(fs.readFileSync(path.join(target, files[0].name))));
  assert.equal((await admin.get('/api/backup/files/..%2Fhomelab.db')).status, 400);
  assert.equal((await admin.get('/api/backup/files/nexus-backup-2020-01-01-0000.nexusbackup')).status, 404);
});

test('a failing backup is reported once and again when it works', async () => {
  const mine = async () => (await admin.get('/api/alerts')).data.filter((a) => a.source === 'Nexus-Backup').map((a) => a.level);
  fs.renameSync(target, `${target}-weg`);
  for (let i = 0; i < 2; i++) { await admin.post('/api/backup/run'); assert.match((await finished()).state.error, /gibt es nicht/); }
  assert.deepEqual(await mine(), ['error']);
  fs.renameSync(`${target}-weg`, target);
  await admin.post('/api/backup/run');
  assert.equal((await finished()).state.error, null);
  assert.deepEqual((await mine()).sort(), ['error', 'ok']);
});

test('a disk that is not mounted is noticed, wherever its empty folder lies', async (t) => {
  let other;
  try { other = fs.mkdtempSync('/dev/shm/nexus-backup-'); } catch { return t.skip('no second disk here'); }
  if (fs.statSync(other).dev === fs.statSync(server.dataDir).dev) return t.skip('no second disk here');
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(path.join(server.dataDir, 'homelab.db'));
  const change = (key, value) => db.prepare("UPDATE settings SET value = json_set(value, ?, ?) WHERE key = 'backup'").run(`$.${key}`, value);
  const result = async () => { await admin.post('/api/backup/run'); return (await finished()).state.error; };
  try {
    const save = async (folder) => (await admin.put('/api/backup/settings', { enabled: true, target: 'folder', folder, every: 'day', hour: 3, keep: 2 })).data.settings.otherDisk;
    assert.equal(await save(other), true);
    assert.equal(await result(), null);
    const saved = db.prepare("SELECT json_extract(value, '$.disk') AS disk FROM settings WHERE key = 'backup'").get().disk;
    change('disk', saved + 1);
    assert.match(await result(), /nicht eingebunden/, 'another kind of disk');
    change('disk', saved);
    assert.equal(await result(), null);
    change('folder', target);
    assert.match(await result(), /nicht eingebunden/, 'the disk of the data');
    assert.equal(await save(target), false);
    assert.equal(await result(), null);
  } finally {
    db.close();
    fs.rmSync(other, { recursive: true, force: true });
  }
});

let kept;
test('restoring in the browser brings back the old state', async () => {
  const [{ name }] = (await admin.get('/api/backup/files')).data;
  kept = fs.readFileSync(path.join(target, name));
  await admin.post('/api/planner/tasks', { title: 'Nach dem Backup' });
  fs.writeFileSync(path.join(server.dataDir, 'shared', 'neu.txt'), 'neu');

  assert.equal((await admin.post('/api/backup/restore/apply')).status, 409);
  assert.equal((await send(admin, '/api/backup/restore/upload', 'x.zip', 'kein Backup')).status, 400);
  assert.deepEqual((await send(admin, '/api/backup/restore/upload', name, kept)).data, { encrypted: true, size: kept.length });
  assert.match((await admin.post('/api/backup/restore/check')).data.error, /verschlüsselt/);
  const wrong = await admin.post('/api/backup/restore/check', { password: 'falsch' });
  assert.match(wrong.data.error, /Passwort/);
  assert.equal(wrong.data.code, 'password', 'the page asks for it again');
  const { data, status } = await admin.post('/api/backup/restore/check', { password: KEY });
  assert.equal(status, 200, JSON.stringify(data));
  assert.deepEqual(data.users, ['admin', 'lea']);
  assert.ok(data.files > 4);
  assert.deepEqual((await admin.post('/api/backup/restore/apply')).data, { restarting: true });
  const old = admin.cookie;
  assert.equal(await server.exited, 0);
  await again();

  const stale = server.client();
  stale.cookie = old;
  assert.equal((await stale.get('/api/planner/tasks')).status, 401, 'old sessions have ended');
  assert.deepEqual((await admin.get('/api/planner/tasks')).data.map((t) => t.title), ['Vor dem Backup']);
  assert.ok(!fs.existsSync(path.join(server.dataDir, 'shared', 'neu.txt')));
  assert.equal(fs.readFileSync(path.join(server.dataDir, 'users', '2', 'files', 'letters', 'lea.txt'), 'utf8'), 'auch nicht');
  assert.equal(fs.readFileSync(path.join(server.dataDir, 'caddy', 'state.json'), 'utf8'), '{}', 'not ours, not touched');
  const { restored, befores } = (await admin.get('/api/backup/state')).data;
  assert.equal(restored.ok, true);
  assert.equal(befores.length, 1);
  assert.ok((await admin.get('/api/audit?area=backup')).data.items.some((i) => i.action === 'Backup eingespielt' && i.username === 'admin'));
  assert.ok(!fs.existsSync(path.join(server.dataDir, '.restore')));
});

test('restoring can be undone', async () => {
  const [{ name }] = (await admin.get('/api/backup/state')).data.befores;
  assert.equal((await admin.post('/api/backup/before/before-restore-x/restore')).status, 404);
  assert.equal((await admin.post(`/api/backup/before/${name}/restore`)).status, 200);
  await again();
  assert.deepEqual((await admin.get('/api/planner/tasks')).data.map((t) => t.title).sort(), ['Nach dem Backup', 'Vor dem Backup']);
  assert.equal(fs.readFileSync(path.join(server.dataDir, 'shared', 'neu.txt'), 'utf8'), 'neu');
  const { befores, restored } = (await admin.get('/api/backup/state')).data;
  assert.equal(restored.undo, true);
  assert.equal(befores.length, 1);
  assert.equal((await admin.del(`/api/backup/before/${befores[0].name}`)).data.befores.length, 0);
});

test('archives that do not fit are refused', async () => {
  const pack = (dir) => execFileSync('tar', ['-czf', '-', '-C', dir, '.'], { maxBuffer: 1e8 });
  const attempt = async (dir) => { await send(admin, '/api/backup/restore/upload', 'x.tar.gz', pack(dir)); return (await admin.post('/api/backup/restore/check')).data.error; };
  const dir = path.join(work, 'other');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'homelab.db'), '');
  assert.match(await attempt(dir), /nur die Datenbanken/);
  fs.rmSync(path.join(dir, 'homelab.db'));
  assert.match(await attempt(dir), /kein Nexus-Backup/);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ app: 'nexus', format: 1, version: '99.1.1' }));
  assert.match(await attempt(dir), /neueren Version/);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ app: 'nexus', format: 1, version: '26.1.1' }));
  fs.mkdirSync(path.join(dir, 'databases'));
  fs.writeFileSync(path.join(dir, 'databases', 'homelab.db'), 'keine Datenbank, nur etwas Text');
  assert.match(await attempt(dir), /beschädigt/);
  assert.ok(!fs.existsSync(path.join(server.dataDir, '.restore')), 'nothing is left behind');
});

test('the encrypted file can be opened without Nexus', () => {
  const [from, to] = [path.join(work, 'a.nexusbackup'), path.join(work, 'a.tar')];
  fs.writeFileSync(from, kept);
  const run = (password) => spawnSync(process.execPath, ['src/unpack.js', from, to], { cwd: SERVER_DIR, env: { PATH: process.env.PATH, NEXUS_BACKUP_PASSWORD: password }, encoding: 'utf8' });
  assert.equal(run('falsch').status, 1);
  fs.rmSync(to, { force: true });
  assert.equal(run(KEY).status, 0);
  assert.ok(names(fs.readFileSync(to)).includes('./databases/homelab.db'));
});

test('a swap that breaks off goes on, one that fails is taken back', async () => {
  const { default: Database } = await import('better-sqlite3');
  const make = (dir, mark) => {
    fs.mkdirSync(path.join(dir, '.restore', 'new', 'files'), { recursive: true });
    for (const [at, word] of [[dir, 'alt'], [path.join(dir, '.restore', 'new'), 'neu']]) {
      const db = new Database(path.join(at, 'homelab.db'));
      db.exec(`CREATE TABLE sessions (token TEXT); CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('${word}')`);
      db.close();
      fs.mkdirSync(path.join(at, 'files'), { recursive: true });
      fs.writeFileSync(path.join(at, 'files', word), word);
    }
    writeMark(dir, { phase: 'out', stamp: '2026-12-24-1200', names: ['files', 'homelab.db'], ...mark });
  };
  const state = (dir) => { const db = new Database(path.join(dir, 'homelab.db')); try { return `${db.prepare('SELECT v FROM t').get().v}/${fs.readdirSync(path.join(dir, 'files'))}`; } finally { db.close(); } };

  const half = path.join(work, 'half');
  make(half);
  fs.mkdirSync(path.join(half, '.restore', 'old'));
  fs.renameSync(path.join(half, 'files'), path.join(half, '.restore', 'old', 'files'));
  finishRestore(half);
  assert.equal(state(half), 'neu/neu');
  assert.deepEqual(fs.readdirSync(path.join(half, 'before-restore-2026-12-24-1200')).sort(), ['files', 'homelab.db']);

  // the new data cannot be moved out of a folder without write access
  const bad = path.join(work, 'bad');
  make(bad);
  fs.chmodSync(path.join(bad, '.restore', 'new'), 0o555);
  finishRestore(bad);
  assert.equal(state(bad), 'alt/alt');
  assert.equal(JSON.parse(fs.readFileSync(path.join(bad, '.restore-result.json'), 'utf8')).ok, false);
  finishRestore(bad);
  assert.equal(state(bad), 'alt/alt', 'and it is not tried again');
  fs.chmodSync(path.join(bad, '.restore', 'new'), 0o755);

  const back = path.join(work, 'back');
  make(back, { phase: 'back-old', error: 'x' });
  fs.mkdirSync(path.join(back, '.restore', 'old'));
  fs.renameSync(path.join(back, 'files'), path.join(back, '.restore', 'old', 'files'));
  finishRestore(back);
  assert.equal(state(back), 'alt/alt');
});

test('the message about a failed restore names no paths of the server', async () => {
  const dataDir = tempDir();
  const error = "EACCES: permission denied, rename '/data/files'";
  fs.writeFileSync(path.join(dataDir, '.restore-result.json'), JSON.stringify({ at: Date.now(), by: 'admin', ok: false, error }));
  const other = await startServer({ dataDir });
  try {
    const c = await setupAdmin(other, 'admin', PASSWORD);
    const [{ level, message }] = (await c.get('/api/alerts')).data;
    assert.deepEqual([level, /EACCES|\/data/.test(message), /Einstellungen → Backup/.test(message)], ['error', false, true], message);
    assert.equal((await c.get('/api/backup/state')).data.restored.error, error);
  } finally { await other.stop(); }
});

test('WebDAV as target', async () => {
  const store = new Map();
  let folder = false;
  let quota = Infinity;
  const dav = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c)).on('end', () => {
      const answer = (status, body = '') => { res.writeHead(status); res.end(body); };
      if (req.headers.authorization !== `Basic ${Buffer.from('nexus:p:w').toString('base64')}`) return answer(401);
      const name = decodeURIComponent(req.url.slice('/dav/Nexus%20Backup/'.length));
      const body = Buffer.concat(chunks);
      if (!folder && req.method !== 'MKCOL') return answer(404);
      if (req.method === 'MKCOL') { folder = true; return answer(201); }
      if (req.method === 'PROPFIND') {
        return answer(207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/Nexus%20Backup/</d:href></d:response>${[...store].map(([n, b]) => `<d:response><d:href>/dav/Nexus%20Backup/${encodeURIComponent(n)}</d:href><d:propstat><d:prop><d:getcontentlength>${b.length}</d:getcontentlength><d:getlastmodified>Thu, 24 Dec 2026 12:00:00 GMT</d:getlastmodified></d:prop></d:propstat></d:response>`).join('')}</d:multistatus>`);
      }
      if (req.method === 'PUT') { store.set(name, body.subarray(0, quota)); return answer(201); }
      if (req.method === 'GET') return store.has(name) ? answer(200, store.get(name)) : answer(404);
      if (req.method === 'DELETE') { store.delete(name); return answer(204); }
      if (req.method === 'MOVE') { store.set(decodeURIComponent(req.headers.destination.split('/').at(-1)), store.get(name)); store.delete(name); return answer(201); }
      return answer(405);
    });
  });
  await new Promise((r) => { dav.listen(0, '127.0.0.1', r); });
  try {
    const settings = { enabled: true, target: 'webdav', url: `http://127.0.0.1:${dav.address().port}/dav/Nexus%20Backup/`, user: 'nexus', keep: 1, encrypt: true, password: KEY };
    assert.match((await admin.post('/api/backup/test', { ...settings, pass: 'falsch' })).data.error, /Passwort stimmt nicht/);
    const saved = await admin.put('/api/backup/settings', { ...settings, pass: 'p:w' });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(folder, true);
    for (let i = 0; i < 2; i++) { await admin.post('/api/backup/run'); assert.equal((await finished()).state.error, null); }
    assert.equal(store.size, 1);
    const [name] = store.keys();
    assert.deepEqual((await admin.get('/api/backup/files')).data.map((f) => f.name), [name]);
    quota = 100;
    await admin.post('/api/backup/run');
    assert.match((await finished()).state.error, /nicht vollständig/);
    assert.deepEqual([...store.keys()], [name], 'the good one stays, the half one goes');
    const r = await admin.post('/api/backup/restore/check', { name });
    assert.deepEqual(r.data.users, ['admin', 'lea'], JSON.stringify(r.data));
    assert.equal((await admin.del('/api/backup/restore')).data.staged, null);
    assert.equal((await admin.put('/api/backup/settings', { ...settings, url: 'http://127.0.0.1:9/' })).status, 502);
  } finally { dav.closeAllConnections(); dav.close(); }
});

test('download of everything', async () => {
  const r = await admin.get('/api/backup/download');
  assert.match(r.headers.get('content-disposition'), /\.nexusbackup"$/);
  const file = path.join(work, 'download');
  fs.writeFileSync(file, r.data);
  assert.ok(names(await open(file, KEY)).includes('./shared/plan.txt'));
});

test('the schedule', async () => {
  process.env.DATA_DIR = path.join(work, 'schedule');
  const { lastSlot } = await import('../src/backup.js');
  const at = (c, now) => new Date(lastSlot(c, new Date(now))).toLocaleString('sv-SE').slice(0, 16);
  assert.equal(at({ every: 'day', hour: 3 }, '2026-12-24T03:00:00'), '2026-12-24 03:00');
  assert.equal(at({ every: 'day', hour: 3 }, '2027-01-01T02:59:00'), '2026-12-31 03:00');
  // Thursday
  assert.equal(at({ every: 'week', weekday: 4, hour: 3 }, '2026-12-24T12:00:00'), '2026-12-24 03:00');
  assert.equal(at({ every: 'week', weekday: 4, hour: 13 }, '2026-12-24T12:00:00'), '2026-12-17 13:00');
  assert.equal(at({ every: 'week', weekday: 0, hour: 3 }, '2026-12-24T12:00:00'), '2026-12-20 03:00');
});
