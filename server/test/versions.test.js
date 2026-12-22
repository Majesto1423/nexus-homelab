// The same text open on two devices: the later save must not silently replace what the other one wrote.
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

// address, name of the text and of the field that tells the version
const TEXTS = [
  ['a document', async () => `/api/docs/${(await admin.post('/api/docs', { title: 'Zwei Geräte', content: '<p>Anfang</p>' })).data.id}`, 'content', 'updated_at'],
  ['a day in the diary', async () => '/api/journal/2026-12-01', 'content', 'updated_at'],
  ['the note on the dashboard', async () => '/api/widgets/notes', 'text', 'updated'],
];

for (const [name, open, field, version] of TEXTS) {
  test(`${name}: whoever saves an old version is asked first`, async () => {
    const url = await open();
    const start = (await admin.get(url)).data[version];
    const save = (text, more) => admin.put(url, { [field]: text, ...more });
    const stored = async () => (await admin.get(url)).data[field];

    const phone = await save('<p>Handy</p>', { base: start, tab: 'phone' });
    assert.equal(phone.status, 200, JSON.stringify(phone.data));
    const pc = await save('<p>PC</p>', { base: start, tab: 'pc' });
    assert.equal(pc.status, 409);
    assert.equal(pc.data.code, 'conflict');
    assert.equal(await stored(), '<p>Handy</p>', 'nothing is replaced');

    // the answer to the last save never arrived: the same tab tries again with the old version
    assert.equal((await save('<p>Handy, weiter</p>', { base: start, tab: 'phone' })).status, 200);
    // "keep mine", and pages from before this check
    assert.equal((await save('<p>PC</p>', { tab: 'pc' })).status, 200);
    const again = await save('<p>PC, weiter</p>', { base: (await admin.get(url)).data[version], tab: 'pc' });
    assert.equal(again.status, 200);
    assert.equal(await stored(), '<p>PC, weiter</p>');
    assert.equal((await save('<p>Handy</p>', { base: phone.data[version], tab: 'phone' })).status, 409);
  });
}

test('an emptied day in the diary is a version of its own', async () => {
  const url = '/api/journal/2026-12-02';
  const first = await admin.put(url, { content: '<p>Text</p>', base: null, tab: 'phone' });
  assert.equal(first.status, 200);
  const empty = await admin.put(url, { content: '', base: first.data.updated_at, tab: 'phone' });
  assert.equal(empty.data.updated_at, null);
  assert.equal((await admin.put(url, { content: '<p>PC</p>', base: first.data.updated_at, tab: 'pc' })).status, 409);
  assert.equal((await admin.put(url, { content: '<p>Neu</p>', base: null, tab: 'phone' })).status, 200);
});

test('the number of messages has a limit in both directions', async () => {
  for (const [limit, most] of [['-1', 1], ['99999', 500], ['abc', 100], ['2.7', 2]]) {
    const r = await admin.get(`/api/alerts?limit=${limit}`);
    assert.equal(r.status, 200, limit);
    assert.ok(r.data.length <= most, limit);
  }
});
