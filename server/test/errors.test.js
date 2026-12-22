// What a person learns when something goes wrong: a sentence, never paths, SQL or the texts of libraries.
import assert from 'node:assert/strict';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { answerTo } from '../src/errors.js';
import { HttpError } from '../src/util.js';
import { setupAdmin, startServer } from './helpers.js';

test('only what was raised on purpose is passed on word for word', () => {
  const missing = Object.assign(new HttpError(400, 'Erst einrichten'), { code: 'not_configured' });
  assert.deepEqual(answerTo(missing), [400, 'Erst einrichten', 'not_configured']);
  const file = Object.assign(new Error("ENOENT: no such file or directory, open '/data/users/2/files/a.txt'"), { code: 'ENOENT', syscall: 'open' });
  assert.deepEqual(answerTo(file), [404, 'Das gibt es nicht mehr']);
  assert.deepEqual(answerTo(Object.assign(file, { status: 404, expose: false })), [404, 'Das gibt es nicht mehr'], 'the same from sendFile()');
  assert.deepEqual(answerTo(Object.assign(new Error('spawn tar ENOENT'), { code: 'ENOENT', syscall: 'spawn tar' })), [500, 'Serverfehler']);
  assert.equal(answerTo(Object.assign(new Error('NOT NULL constraint failed: racks.name'), { code: 'SQLITE_CONSTRAINT_NOTNULL' }))[0], 400);
  assert.equal(answerTo(new TypeError('SQLite3 can only bind numbers, strings, bigints, buffers, and null'))[0], 400);
  assert.deepEqual(answerTo(Object.assign(new Error('File too large'), { name: 'MulterError', code: 'LIMIT_FILE_SIZE' })), [413, 'Die Datei ist zu groß']);
  assert.deepEqual(answerTo(new TypeError("Cannot read properties of undefined (reading 'id')")), [500, 'Serverfehler']);
  for (const e of [file, new TypeError('x is not a function')]) assert.doesNotMatch(answerTo(e)[1], /data|function/);
});

let server;
let admin;
before(async () => { server = await startServer(); admin = await setupAdmin(server); });
after(() => server?.stop());

test('a file that is gone, broken JSON and a broken address', async () => {
  const gone = await admin.post('/api/files/rename', { path: 'weg.txt', name: 'neu.txt' });
  assert.deepEqual([gone.status, gone.data], [404, { error: 'Das gibt es nicht mehr' }]);
  const headers = { cookie: admin.cookie, 'x-hl': '1', 'content-type': 'application/json' };
  const broken = await fetch(`${server.url}/api/docs`, { method: 'POST', headers, body: '{"title":' });
  assert.deepEqual([broken.status, await broken.json()], [400, { error: 'Die Anfrage ist nicht lesbar' }]);
  const address = await fetch(`${server.url}/api/docs/%E0%A4%A`, { headers });
  assert.deepEqual([address.status, await address.json()], [400, { error: 'Ungültige Anfrage' }]);
});

test('a mail that cannot be sent: the reason in German', async () => {
  const listen = (say) => new Promise((resolve) => {
    const s = net.createServer((c) => { c.on('error', () => {}); c.write('220 mail.test ESMTP\r\n'); c.on('data', (d) => c.write(`${say(String(d).split(/\s/)[0].toUpperCase())}\r\n`)); });
    s.unref().listen(0, '127.0.0.1', () => resolve(s));
  });
  const why = async (values) => {
    const r = await admin.post('/api/settings/smtp/test', { host: '127.0.0.1', from: 'nexus@example.org', to: 'admin@example.org', user: '', pass: '', secure: false, ...values });
    assert.equal(r.status, 502, JSON.stringify(r.data));
    return r.data.error;
  };
  const picky = await listen((c) => ({ EHLO: '250 AUTH PLAIN', AUTH: '535 5.7.8 wrong password', MAIL: '250 ok', RCPT: '550 5.1.1 unknown user' }[c] || '250 ok'));
  const { port } = picky.address();
  assert.equal(await why({ port, user: 'nexus', pass: 'falsch' }), 'Der Mailserver lehnt Benutzername oder Passwort ab (535 5.7.8 wrong password)');
  assert.equal(await why({ port }), 'Der Mailserver nimmt den Empfänger nicht an (550 5.1.1 unknown user)');
  assert.equal(await why({ port, secure: true }), 'Port und Verschlüsselung passen nicht zusammen: „SSL/TLS direkt“ gehört zu Port 465, nicht zu 587');
  await new Promise((resolve) => { picky.close(resolve); });
  assert.equal(await why({ port }), 'Der Mailserver ist nicht erreichbar: Verbindung abgelehnt');
});
