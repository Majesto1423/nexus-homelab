import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setupAdmin, startServer } from './helpers.js';

const PASSWORD = 'geheim-12345';
let server;
let admin;
let lea;

before(async () => {
  server = await startServer();
  admin = await setupAdmin(server, 'admin', PASSWORD);
  await admin.post('/api/users', { username: 'lea', password: PASSWORD, perms: { docs: 'edit', files: 'edit', letters: 'edit', draw: 'edit' } });
  lea = server.client();
  await lea.login('lea', PASSWORD);
});
after(async () => { await server?.stop(); });

const upload = async (c, dir, name, content, query = '') => {
  const form = new FormData();
  form.append('files', new File([content], name));
  const r = await fetch(`${server.url}/api/files/upload?path=${encodeURIComponent(dir)}${query}`, { method: 'POST', headers: { cookie: c.cookie, 'x-hl': '1' }, body: form });
  assert.equal(r.status, 200);
  return (await r.json()).files[0];
};
const text = async (c, p) => { const r = await c.get(`/api/files/download?path=${encodeURIComponent(p)}`); return r.status === 200 ? String(r.data) : r.status; };
const names = async (c, dir = '') => (await c.get(`/api/files?path=${encodeURIComponent(dir)}`)).data.map((e) => e.name);
const trash = async (c, what = 'files') => (await c.get(`/api/${what}/trash`)).data.items;

test('a deleted document is gone everywhere and comes back complete', async () => {
  const { data: doc } = await lea.post('/api/docs', { title: 'Notfallplan', folder: 'IT', content: '<p>Kennwort Zebra</p>' });
  assert.equal((await lea.del(`/api/docs/${doc.id}`)).status, 200);
  for (const c of [admin, lea]) {
    assert.equal((await c.get(`/api/docs/${doc.id}`)).status, 404);
    assert.equal((await c.put(`/api/docs/${doc.id}`, { title: 'x' })).status, 404);
    assert.ok(!(await c.get('/api/docs')).data.some((d) => d.id === doc.id));
    assert.deepEqual((await c.get('/api/search?q=zebra')).data, []);
    assert.ok(!(await c.get('/api/widgets/recent-docs')).data.some((d) => d.id === doc.id));
  }
  assert.equal((await admin.get('/api/dashboard')).data.counts.docs, 0);
  const [item] = await trash(admin, 'docs');
  assert.deepEqual([item.name, item.path, item.by], ['Notfallplan', 'IT', 'lea']);
  assert.equal((await lea.del(`/api/docs/trash/${doc.id}`)).status, 403, 'only an admin deletes for good');
  assert.equal((await lea.post(`/api/docs/trash/${doc.id}/restore`)).status, 200);
  assert.equal((await lea.get(`/api/docs/${doc.id}`)).data.content, '<p>Kennwort Zebra</p>');
  assert.equal((await admin.del(`/api/docs/trash/${doc.id}`)).status, 404, 'what is not in the trash is not deleted from there');
});

test('older versions of a document can be looked at and brought back', async () => {
  const { data: doc } = await admin.post('/api/docs', { title: 'Anleitung', content: '<p>eins</p>' });
  const url = `/api/docs/${doc.id}`;
  for (const n of ['zwei', 'drei', 'vier']) await admin.put(url, { content: `<p>${n}</p>` });
  assert.equal((await admin.get(`${url}/versions`)).data.versions.length, 1, 'not one for every save while typing');
  await lea.put(url, { content: '<p>Lea war hier</p>' });
  const { versions } = (await lea.get(`${url}/versions`)).data;
  assert.deepEqual(versions.map((v) => v.by), ['admin', 'admin']);
  assert.equal((await lea.get(`${url}/versions/${versions[0].id}`)).data.content, '<p>vier</p>');
  assert.equal((await lea.get(`${url}/versions/${versions[1].id}`)).data.content, '<p>eins</p>');
  const back = await admin.post(`${url}/versions/${versions[1].id}/restore`);
  assert.equal(back.data.content, '<p>eins</p>');
  const now = (await admin.get(`${url}/versions`)).data.versions;
  assert.equal((await admin.get(`${url}/versions/${now[0].id}`)).data.content, '<p>Lea war hier</p>', 'what was replaced is kept too');
  const other = (await admin.post('/api/docs', { title: 'Andere' })).data.id;
  assert.equal((await admin.get(`/api/docs/${other}/versions/${now[0].id}`)).status, 404);
});

test('files and folders go to the trash and back to where they were', async () => {
  await lea.post('/api/files/mkdir', { path: '', name: 'Steuer' });
  await upload(lea, 'Steuer', 'bescheid.txt', 'Bescheid 2025');
  await lea.del('/api/files?path=Steuer');
  assert.ok(!(await names(lea)).includes('Steuer'));
  const [item] = await trash(lea);
  assert.deepEqual([item.name, item.path, item.dir, item.size], ['Steuer', '', true, 13]);
  assert.deepEqual(await trash(admin), [], 'private trash is private');
  assert.equal((await admin.post(`/api/files/trash/own/${item.id}/restore`)).status, 404);
  assert.equal((await lea.post(`/api/files/trash/own/${item.id}/restore`)).status, 200);
  assert.equal(await text(lea, 'Steuer/bescheid.txt'), 'Bescheid 2025');

  await lea.del(`/api/files?path=${encodeURIComponent('Steuer/bescheid.txt')}`);
  await lea.del('/api/files?path=Steuer');
  await upload(lea, '', 'Steuer', 'eine Datei mit dem Namen des Ordners');
  await lea.del('/api/files?path=Steuer');
  const file = (await trash(lea)).find((e) => e.name === 'bescheid.txt');
  assert.equal((await lea.post(`/api/files/trash/own/${file.id}/restore`)).status, 200);
  assert.equal(await text(lea, 'Steuer/bescheid.txt'), 'Bescheid 2025', 'the folder is made again');
});

test('a name that is taken meanwhile is not overwritten', async () => {
  await upload(lea, '', 'plan.txt', 'alt');
  await lea.del('/api/files?path=plan.txt');
  await upload(lea, '', 'plan.txt', 'neu');
  const item = (await trash(lea)).find((e) => e.name === 'plan.txt');
  assert.equal((await lea.post(`/api/files/trash/own/${item.id}/restore`)).data.name, 'plan (1).txt');
  assert.equal(await text(lea, 'plan.txt'), 'neu');
  assert.equal(await text(lea, 'plan (1).txt'), 'alt');
});

test('the common folder: everybody restores, only an admin deletes for good', async () => {
  await upload(lea, 'Gemeinsam', 'vertrag.txt', 'v1');
  await lea.del('/api/files?path=Gemeinsam%2Fvertrag.txt');
  const item = (await trash(admin)).find((e) => e.name === 'vertrag.txt');
  assert.deepEqual([item.place, item.path, item.by], ['shared', 'Gemeinsam', 'lea']);
  const refused = await lea.del(`/api/files/trash/shared/${item.id}`);
  assert.equal(refused.status, 403);
  await lea.del('/api/files/trash');
  assert.ok((await trash(admin)).some((e) => e.id === item.id), 'emptying the own trash leaves it');
  assert.equal((await lea.post(`/api/files/trash/shared/${item.id}/restore`)).status, 200);
  assert.equal(await text(admin, 'Gemeinsam/vertrag.txt'), 'v1');
  const log = (await admin.get('/api/audit?area=files')).data.items.map((e) => `${e.action} ${e.target}`);
  assert.deepEqual(log, ['Wiederhergestellt Gemeinsam/vertrag.txt', 'Gelöscht Gemeinsam/vertrag.txt', 'Datei hochgeladen Gemeinsam/vertrag.txt']);
});

test('an entry is only found under its own id', async () => {
  await upload(lea, '', 'bleibt.txt', 'eins');
  await upload(lea, '', 'bleibt.txt', 'zwei', '&replace=1');
  const [version] = (await lea.get('/api/files/versions?path=bleibt.txt')).data.versions;
  await upload(lea, '', 'notiz.txt', 'x');
  await lea.del('/api/files?path=notiz.txt');
  const item = (await trash(lea)).find((e) => e.name === 'notiz.txt');
  const all = () => ['files', 'trash', 'versions'].map((dir) => fs.readdirSync(path.join(server.dataDir, 'users/2', dir), { recursive: true }).sort());
  const before = all();
  const odd = [`../trash/${item.id}`, `../versions/${version.id}`, `${item.id}/content`, `${item.id}/`, `./${item.id}`, '../files', '__proto__', `${'0'.repeat(13)}-00000000`];
  for (const id of [...odd, version.id]) {
    const url = `/api/files/trash/own/${encodeURIComponent(id)}`;
    assert.deepEqual([(await lea.post(`${url}/restore`)).status, (await lea.del(url)).status], [404, 404], id);
  }
  for (const id of [...odd, item.id, [version.id], { id: version.id }, null]) assert.equal((await lea.post('/api/files/versions/restore', { path: 'bleibt.txt', id })).status, 404, JSON.stringify(id));
  for (const id of [...odd, item.id, `${version.id}&id=x`]) assert.equal((await lea.get(`/api/files/versions/download?path=bleibt.txt&id=${id}`)).status, 404, id);
  assert.deepEqual(all(), before);
});

test('a new version of a file keeps the older ones, also after renaming', async () => {
  await upload(lea, '', 'liste.txt', 'eins');
  assert.equal(await upload(lea, '', 'liste.txt', 'zwei', '&replace=1'), 'liste.txt');
  assert.equal(await upload(lea, '', 'liste.txt', 'extra'), 'liste (1).txt', 'without asking for it both stay');
  await upload(lea, '', 'liste.txt', 'drei', '&replace=1');
  assert.equal(await text(lea, 'liste.txt'), 'drei');
  await lea.post('/api/files/rename', { path: 'liste.txt', name: 'packliste.txt' });
  const { versions } = (await lea.get('/api/files/versions?path=packliste.txt')).data;
  assert.equal(versions.length, 2);
  const old = await lea.get(`/api/files/versions/download?path=packliste.txt&id=${versions[1].id}`);
  assert.equal(String(old.data), 'eins');
  assert.equal((await lea.post('/api/files/versions/restore', { path: 'packliste.txt', id: versions[1].id })).status, 200);
  assert.equal(await text(lea, 'packliste.txt'), 'eins');
  const now = (await lea.get('/api/files/versions?path=packliste.txt')).data.versions;
  assert.equal(now.length, 2, 'zwei and drei');
  assert.equal((await lea.get(`/api/files/versions/download?path=${encodeURIComponent('liste (1).txt')}&id=${now[0].id}`)).status, 404);
  assert.equal((await lea.post('/api/files/versions/restore', { path: 'packliste.txt', id: '../../x' })).status, 404);
});

test('two new files of the same name do not replace each other', async () => {
  const both = async () => {
    const form = new FormData();
    for (const content of ['links', 'rechts']) form.append('files', new File([content], 'doppelt.txt'));
    const r = await fetch(`${server.url}/api/files/upload?path=&replace=1`, { method: 'POST', headers: { cookie: lea.cookie, 'x-hl': '1' }, body: form });
    return (await r.json()).files;
  };
  assert.deepEqual(await both(), ['doppelt.txt', 'doppelt (1).txt']);
  assert.deepEqual([await text(lea, 'doppelt.txt'), await text(lea, 'doppelt (1).txt')], ['links', 'rechts']);
  assert.deepEqual((await lea.get('/api/files/versions?path=doppelt.txt')).data.versions, []);
  assert.deepEqual(await both(), ['doppelt.txt', 'doppelt.txt'], 'one that was there before is replaced');
  assert.equal((await lea.get('/api/files/versions?path=doppelt.txt')).data.versions.length, 2);
});

test('an older version also comes back when the name is as long as it can be', async () => {
  const name = `${'n'.repeat(236)}.txt`;
  await upload(lea, '', name, 'alt');
  await upload(lea, '', name, 'neu', '&replace=1');
  const [v] = (await lea.get(`/api/files/versions?path=${name}`)).data.versions;
  assert.equal((await lea.post('/api/files/versions/restore', { path: name, id: v.id })).status, 200);
  assert.equal(await text(lea, name), 'alt');
  assert.ok(!(await names(lea)).some((n) => n.startsWith('.')));
});

test('ten versions stay, an ended folder takes its versions along', async () => {
  await lea.post('/api/files/mkdir', { path: '', name: 'Viele' });
  await upload(lea, 'Viele', 'a.txt', 'v0');
  for (let i = 1; i <= 12; i++) await upload(lea, 'Viele', 'a.txt', `v${i}`, '&replace=1');
  assert.equal((await lea.get('/api/files/versions?path=Viele%2Fa.txt')).data.versions.length, 10);
  await lea.del('/api/files?path=Viele');
  const item = (await trash(lea)).find((e) => e.name === 'Viele');
  await lea.del(`/api/files/trash/own/${item.id}`);
  const kept = fs.readdirSync(path.join(server.dataDir, 'users/2/versions')).map((id) => JSON.parse(fs.readFileSync(path.join(server.dataDir, 'users/2/versions', id, 'info.json'))).path);
  assert.ok(!kept.some((p) => p.startsWith('Viele')));
});

const PDF = Buffer.from(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj
trailer << /Size 4 /Root 1 0 R >>
%%EOF`);

test('a letter comes back with its scan and its deadline', async (t) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ title: 'Kündigung', sender: 'Vermieter', due_date: '2027-02-01' })) form.append(k, v);
  form.append('file', new File([PDF], 'brief.pdf', { type: 'application/pdf' }));
  const r = await fetch(`${server.url}/api/letters`, { method: 'POST', headers: { cookie: lea.cookie, 'x-hl': '1' }, body: form });
  if (r.status === 400) return t.skip('pdfinfo is missing here');
  const letter = await r.json();
  assert.equal((await lea.del(`/api/letters/${letter.id}`)).status, 200);
  assert.equal((await lea.get(`/api/letters/${letter.id}`)).status, 404);
  assert.equal(await text(lea, letter.file), 404);
  const [item] = await trash(lea, 'letters');
  assert.equal(item.name, 'Kündigung');
  const { url } = (await lea.post(`/api/letters/trash/own/${item.id}/restore`)).data;
  const back = (await lea.get(`/api/letters/${url.split('/').at(-1)}`)).data;
  assert.deepEqual([back.title, back.sender, back.due_date, back.file, back.missing], ['Kündigung', 'Vermieter', '2027-02-01', letter.file, false]);
  assert.ok(back.task_id, 'the deadline is in the planner again');
  return undefined;
});

test('a drawing comes back with its layers', async () => {
  const { data: d } = await lea.post('/api/drawings', { width: 100, height: 100, title: 'Skizze' });
  const dir = path.join(server.dataDir, 'users/2/drawings');
  fs.writeFileSync(path.join(dir, String(d.id), 'l1.png'), 'bild');
  await lea.del(`/api/drawings/${d.id}`);
  await lea.post('/api/drawings', { width: 50, height: 50, title: 'Neue' });
  const [item] = await trash(lea, 'drawings');
  const { url } = (await lea.post(`/api/drawings/trash/own/${item.id}/restore`)).data;
  const id = url.split('/').at(-1);
  assert.equal((await lea.get(`/api/drawings/${id}`)).data.title, 'Skizze');
  assert.equal(fs.readFileSync(path.join(dir, id, 'l1.png'), 'utf8'), 'bild');
  assert.equal((await lea.get('/api/drawings')).data.length, 2);
});

test('after 30 days the trash is emptied, nothing else', async () => {
  const { data: old } = await admin.post('/api/docs', { title: 'Uralt', content: '<p>x</p>' });
  const { data: young } = await admin.post('/api/docs', { title: 'Frisch', content: '<p>x</p>' });
  await admin.del(`/api/docs/${old.id}`);
  await admin.del(`/api/docs/${young.id}`);
  await upload(lea, '', 'weg.txt', 'x');
  await lea.del('/api/files?path=weg.txt');
  await server.stop({ keepData: true });
  process.env.DATA_DIR = server.dataDir;
  const { db, runAs } = await import('../src/db.js');
  const { purgeTrash, trashed } = await import('../src/trash.js');
  const DAY = 86400000;
  db.prepare('UPDATE docs SET deleted_at = ? WHERE id = ?').run(Date.now() - 31 * DAY, old.id);
  const left = () => runAs(2, () => trashed('file').map((e) => e.name));
  const dir = path.join(server.dataDir, 'users/2/trash');
  const entry = runAs(2, () => trashed('file').find((e) => e.name === 'weg.txt'));
  fs.renameSync(path.join(dir, entry.id), path.join(dir, `${Date.now() - 31 * DAY}${entry.id.slice(13)}`));
  const before = left().length;
  purgeTrash();
  assert.equal(left().length, before - 1);
  assert.ok(!left().includes('weg.txt'));
  const ids = db.prepare('SELECT id FROM docs').all().map((r) => r.id);
  assert.ok(!ids.includes(old.id));
  assert.ok(ids.includes(young.id));
});
