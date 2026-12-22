// Uploading and downloading in the Dateien tab.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

let server;
let admin;
before(async () => { server = await startServer(); admin = await setupAdmin(server); });
after(() => server?.stop());

const headers = () => ({ cookie: admin.cookie, 'x-hl': '1' });
const names = async () => (await admin.get('/api/files')).data.filter((e) => !e.dir).map((e) => e.name).sort();

test('files of the same name in one upload all arrive', async () => {
  const form = new FormData();
  for (let i = 1; i <= 5; i++) form.append('files', new File([`Bericht ${i}`], 'bericht.txt'));
  const r = await fetch(`${server.url}/api/files/upload?path=`, { method: 'POST', headers: headers(), body: form });
  assert.equal(r.status, 200);
  const { files } = await r.json();
  assert.equal(new Set(files).size, 5);
  assert.deepEqual(await names(), ['bericht (1).txt', 'bericht (2).txt', 'bericht (3).txt', 'bericht (4).txt', 'bericht.txt']);
  const texts = await Promise.all(files.map(async (f) => String((await admin.get(`/api/files/raw?path=${encodeURIComponent(f)}`)).data)));
  assert.deepEqual(texts.sort(), ['Bericht 1', 'Bericht 2', 'Bericht 3', 'Bericht 4', 'Bericht 5']);
});

test('an upload that breaks off leaves nothing behind', async () => {
  const before = await names();
  await new Promise((resolve) => {
    const req = http.request(`${server.url}/api/files/upload?path=`, { method: 'POST', headers: { ...headers(), 'content-type': 'multipart/form-data; boundary=x', 'content-length': 100000 } });
    req.on('error', () => {});
    req.on('close', resolve);
    req.write('--x\r\nContent-Disposition: form-data; name="files"; filename="halb.txt"\r\nContent-Type: text/plain\r\n\r\nhalb');
    setTimeout(() => req.destroy(), 300);
  });
  for (let i = 0; i < 50 && (await names()).length !== before.length; i++) await new Promise((r) => { setTimeout(r, 50); });
  assert.deepEqual(await names(), before);
});

test('a file whose name starts with a dot can be downloaded', async () => {
  const form = new FormData();
  form.append('files', new File(['geheim'], '.notizen'));
  await fetch(`${server.url}/api/files/upload?path=`, { method: 'POST', headers: headers(), body: form });
  const r = await admin.get('/api/files/download?path=.notizen');
  assert.equal(r.status, 200);
  assert.equal(String(r.data), 'geheim');
  assert.match(r.headers.get('content-disposition'), /filename=".notizen"/);
});

// letters, drawings and tickets of a trip are read in memory; multer only knows a limit for each file
test('uploads that are read in memory have a limit together', async () => {
  const send = (method, url, mb) => new Promise((resolve, reject) => {
    const req = http.request(server.url + url, { method, headers: { ...headers(), 'content-type': 'multipart/form-data; boundary=x', 'content-length': mb * 1024 * 1024 } }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => { resolve([res.statusCode, JSON.parse(body).error]); req.destroy(); });
    });
    req.on('error', reject);
    req.flushHeaders(); // the answer comes before the files are sent
  });
  assert.deepEqual(await send('POST', '/api/letters', 1200), [413, 'Zusammen sind die Dateien zu groß, höchstens 200 MB auf einmal']);
  assert.deepEqual(await send('POST', '/api/travel/items/1/files', 800), [413, 'Zusammen sind die Dateien zu groß, höchstens 200 MB auf einmal']);
  assert.deepEqual(await send('PUT', '/api/drawings/1', 7000), [413, 'Zusammen sind die Dateien zu groß, höchstens 300 MB auf einmal']);
});
