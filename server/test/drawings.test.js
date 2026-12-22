// The gallery only fetches a preview that is there: a drawing that was never saved has none.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

let server;
let admin;

before(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
});
after(async () => { await server?.stop(); });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('a drawing says whether it has a preview', async () => {
  const made = await admin.post('/api/drawings', { title: 'Skizze', width: 200, height: 100 });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const { id } = made.data;
  const listed = async () => (await admin.get('/api/drawings')).data.find((d) => d.id === id).thumb;
  const preview = async () => (await admin.get(`/api/drawings/${id}/thumb.png`)).status;
  assert.equal(await listed(), false);
  assert.equal(await preview(), 404);

  const { doc } = (await admin.get(`/api/drawings/${id}`)).data;
  const form = new FormData();
  form.append('doc', JSON.stringify(doc));
  form.append('thumb', new Blob([PNG], { type: 'image/png' }), 'thumb.png');
  const saved = await fetch(`${server.url}/api/drawings/${id}`, { method: 'PUT', headers: { 'x-hl': '1', cookie: admin.cookie }, body: form });
  assert.equal(saved.status, 200, await saved.text());
  assert.equal(await listed(), true);
  assert.equal(await preview(), 200);
});
