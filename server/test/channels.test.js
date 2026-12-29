// db.js opens its database on import, so the data folder is set before anything is loaded.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { after, before, beforeEach, describe, test } from 'node:test';
import { setupAdmin, startServer, tempDir } from './helpers.js';

process.env.DATA_DIR = tempDir();
const { db, runAs, setSetting } = await import('../src/db.js');
const { alert } = await import('../src/monitor.js');
const { wanted } = await import('../src/alertchoice.js');
const { notifyBehind, saveGroup, deleteGroup } = await import('../src/notify.js');
const { channelList, pace } = await import('../src/channels.js');
const { tell } = await import('../src/tell.js');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** answers: what the next requests get, afterwards 200 "ok" */
async function hookServer() {
  const got = [];
  const answers = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      got.push({ path: req.url, headers: req.headers, size: Buffer.byteLength(body), body: JSON.parse(body) });
      const a = answers.shift() || { status: 200, text: 'ok' };
      if (a.hangUp) return req.socket.destroy();
      res.writeHead(a.status, { 'content-type': 'text/plain', ...a.headers });
      return res.end(a.text || '');
    });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  return {
    got, answers, url: `http://127.0.0.1:${server.address().port}`,
    async wait(n, extra = 120) {
      const end = Date.now() + 5000;
      while (got.length < n && Date.now() < end) await sleep(10);
      await sleep(extra);
      return got;
    },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

let hook;
const dev = {};
before(async () => {
  hook = await hookServer();
  Object.assign(pace, { gap: 20, again: [20, 20, 20] });
  db.prepare("INSERT INTO users (id, username, password_hash, is_admin, permissions) VALUES (1, 'chef', 'x', 1, '{}'), (2, 'anna', 'x', 0, '{}')").run();
  // nobody but the channels wants to know
  runAs(1, () => setSetting('notify', { ...Object.fromEntries(['serviceDown', 'deviceDown', 'proxmoxDown', 'loginAlerts'].map((k) => [k, false])), dashboard: 'chosen' }));
  for (const [name, ip] of [['router', '10.0.0.1'], ['switch', '10.0.0.2'], ['nas', '10.0.0.3']]) {
    dev[name] = Number(db.prepare("INSERT INTO net_devices (hostname, ip, monitor, status) VALUES (?, ?, 'ping', 'up')").run(name, ip).lastInsertRowid);
  }
});
after(async () => {
  await hook.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  db.prepare('DELETE FROM notify_channels').run();
  db.prepare('DELETE FROM notify_groups').run();
  await sleep(60);
  hook.got.length = 0;
  hook.answers.length = 0;
});

// straight into the table: Teams and Slack are only allowed with https, the server here has none
function channel(type, { kinds = ['serviceDown', 'deviceDown'], devices = 'all', groups = [], token = '', paused = 0, address = `${hook.url}/${type}` } = {}) {
  const id = Number(db.prepare('INSERT INTO notify_channels (name, type, address, token, kinds, devices, paused) VALUES (?, ?, ?, ?, ?, ?, ?)').run(type, type, address, token, JSON.stringify(kinds), devices, paused).lastInsertRowid);
  for (const g of groups) db.prepare('INSERT INTO notify_channel_groups VALUES (?, ?)').run(id, g);
  return id;
}
const down = (name) => alert('deviceDown', 'error', `"${name}" ist nicht erreichbar`, `netdevice:${dev[name]}`);
const stateOf = (id) => channelList().find((c) => c.id === id);
const inlines = (card) => card.attachments[0].content.body.map((b) => b.inlines.map((x) => x.text).join(''));

describe('what is sent', () => {
  test('Teams gets a card, names in it are not read as Markdown', async () => {
    channel('teams', { kinds: ['newDevices'] });
    alert('newDevices', 'warning', 'Neues Gerät im Netz: [Rechnung](http://evil.example) · 10.0.0.9');
    const [{ body, headers }] = await hook.wait(1);
    assert.equal(headers['content-type'], 'application/json');
    assert.equal(body.type, 'message');
    const [card] = body.attachments;
    assert.equal(card.contentType, 'application/vnd.microsoft.card.adaptive');
    assert.equal(card.content.type, 'AdaptiveCard');
    assert.deepEqual([...new Set(card.content.body.map((b) => b.type))], ['RichTextBlock'], 'a TextBlock would make a link of it');
    assert.equal(inlines(body)[0], 'Warnung · Netzwerk');
    assert.match(inlines(body)[1], /\[Rechnung\]/);
    assert.match(inlines(body)[2], /^Nexus · .+ Uhr$/);
  });

  test('Slack gets text and blocks, nothing in it can call everybody or become a link', async () => {
    channel('slack');
    alert('serviceDown', 'error', '"<!channel> A&B <http://evil.example|hier>" ist nicht erreichbar');
    const [{ body }] = await hook.wait(1);
    const all = JSON.stringify(body);
    assert.doesNotMatch(all, /<|>/);
    assert.match(body.text, /^Fehler · Dienst: "&lt;!channel&gt; A&amp;B /);
    assert.match(body.blocks[0].text.text, /^🔴 \*Fehler · Dienst\*\n/);
    assert.ok(body.blocks.flatMap((b) => [b.text, ...(b.elements || [])]).filter(Boolean).every((t) => t.verbatim === true));
  });

  test('other programs get every event on its own, with the key and the device', async () => {
    const office = saveGroup(null, { name: 'Büro', devices: [dev.switch] });
    channel('json', { token: 'geheim' });
    down('switch');
    alert('serviceDown', 'ok', '"web" ist wieder erreichbar');
    const [a, b] = await hook.wait(2);
    assert.equal(a.headers.authorization, 'Bearer geheim');
    assert.deepEqual({ ...a.body, id: 0, time: 0 }, {
      id: 0, app: 'Nexus', event: 'deviceDown', level: 'error', source: 'Netzwerk', title: 'Fehler · Netzwerk', message: '"switch" ist nicht erreichbar', time: 0,
      devices: [{ id: dev.switch, name: 'switch', ip: '10.0.0.2', groups: ['Büro'] }],
    });
    assert.ok(Math.abs(Date.parse(a.body.time) - Date.now()) < 10000);
    assert.equal(b.body.level, 'ok');
    assert.deepEqual(b.body.devices, []);
    assert.notEqual(a.body.id, b.body.id);
    deleteGroup(office);
  });

  test('what happens at the same time goes out together, within the limits of both', async () => {
    channel('teams');
    channel('slack');
    for (let i = 0; i < 25; i++) alert('serviceDown', 'error', `"${i} ${'€'.repeat(900)}" ist nicht erreichbar`);
    const got = await hook.wait(6);
    const of = (type) => got.filter((g) => g.path === `/${type}`);
    assert.deepEqual([of('teams').length, of('slack').length], [3, 3]);
    assert.ok(of('teams').every((g) => g.size < 28 * 1024), `${of('teams').map((g) => g.size)}`);
    assert.ok(of('slack').every((g) => g.body.blocks.length <= 50 && g.body.blocks.every((b) => !b.text || b.text.text.length <= 3000)));
  });
});

describe('who hears what', () => {
  test('a kind that only a channel wants is reported, one nobody wants is not', async () => {
    assert.equal(wanted('serviceDown'), false);
    const id = channel('json', { kinds: ['serviceDown'] });
    assert.equal(wanted('serviceDown'), true);
    assert.equal(alert('serviceDown', 'error', 'weg'), true);
    assert.equal(alert('proxmoxDown', 'error', 'weg'), false);
    await hook.wait(1);
    assert.deepEqual(hook.got.map((g) => g.body.event), ['serviceDown']);
    db.prepare('UPDATE notify_channels SET paused = 1 WHERE id = ?').run(id);
    assert.equal(wanted('serviceDown'), false, 'a paused channel wants nothing');
  });

  test('only the devices of the chosen groups; a deleted group takes nobody in its place', async () => {
    const office = saveGroup(null, { name: 'Büro', devices: [dev.switch] });
    channel('json', { devices: 'groups', groups: [office] });
    down('switch');
    down('nas');
    await hook.wait(1);
    assert.deepEqual(hook.got.map((g) => g.body.devices[0].name), ['switch']);
    deleteGroup(office);
    assert.equal(saveGroup(null, { name: 'Keller', devices: [dev.nas] }), office, 'the id is used again');
    assert.equal(wanted('deviceDown'), false);
    down('nas');
    await hook.wait(1);
    assert.equal(hook.got.length, 1);
  });

  test('devices behind a cause: silent where the cause was heard, named where it was not', async () => {
    const office = saveGroup(null, { name: 'Büro', devices: [dev.switch] });
    channel('json', { address: `${hook.url}/all` });
    channel('json', { address: `${hook.url}/office`, devices: 'groups', groups: [office] });
    const told = notifyBehind('error', [{ id: dev.switch, name: 'switch', gates: [{ key: `dev:${dev.router}`, name: 'router' }] }]);
    assert.deepEqual([...told], [dev.switch]);
    await hook.wait(1);
    assert.deepEqual(hook.got.map((g) => [g.path, g.body.message]), [['/office', '"switch" ist nicht erreichbar, weil "router" ausgefallen ist']]);
  });

  test('personal messages never get into a channel', async () => {
    channel('json', { kinds: ['serviceDown', 'loans', 'loginAlerts'] });
    tell(2, 'lent', 'Inventar', 'chef hat dir „Laptop“ ausgegeben');
    await hook.wait(0);
    assert.equal(hook.got.length, 0);
  });
});

describe('when something goes wrong', () => {
  test('tries again later, in the right order and without losing anything', async () => {
    const id = channel('json');
    hook.answers.push({ status: 503 }, { hangUp: true }, { status: 429, headers: { 'retry-after': '0' } });
    alert('serviceDown', 'error', 'eins');
    alert('serviceDown', 'ok', 'zwei');
    await hook.wait(5);
    assert.deepEqual(hook.got.map((g) => g.body.message), ['eins', 'eins', 'eins', 'eins', 'zwei']);
    assert.equal(new Set(hook.got.slice(0, 4).map((g) => g.body.id)).size, 1, 'the same id, so the other side can tell');
    assert.equal(stateOf(id).error, null);
    assert.ok(stateOf(id).lastOk);
  });

  test('an address that is gone is not asked again, and the next message still goes out', async () => {
    const id = channel('slack');
    hook.answers.push({ status: 404, text: 'no_service' });
    alert('serviceDown', 'error', 'eins');
    await hook.wait(1);
    assert.equal(hook.got.length, 1);
    assert.match(stateOf(id).error, /Slack kennt diesen Webhook nicht mehr/);
    alert('serviceDown', 'error', 'zwei');
    await hook.wait(2);
    assert.equal(stateOf(id).error, null);
  });

  test('gives up after the last try, and Teams can hide a refusal in a good answer', async () => {
    const id = channel('teams');
    for (let i = 0; i < 4; i++) hook.answers.push({ status: 200, text: 'Webhook message delivery failed with error: Microsoft Teams endpoint returned HTTP error 429' });
    alert('serviceDown', 'error', 'eins');
    await hook.wait(4);
    assert.equal(hook.got.length, 4);
    assert.match(stateOf(id).error, /nimmt gerade keine weiteren Nachrichten an/);
  });

  test('a redirect is not followed', async () => {
    const id = channel('json');
    hook.answers.push({ status: 302, headers: { location: `${hook.url}/anders` } });
    alert('serviceDown', 'error', 'eins');
    await hook.wait(1);
    assert.deepEqual(hook.got.map((g) => g.path), ['/json']);
    assert.match(stateOf(id).error, /leitet auf eine andere Adresse weiter/);
  });
});

describe('settings', () => {
  let server;
  let admin;
  const add = (values) => admin.post('/api/settings/channels', { name: 'IT', type: 'json', address: `${hook.url}/secret-path`, kinds: ['serviceDown'], ...values });
  before(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
  });
  after(() => server?.stop());

  test('the address and the key never come back, not even in the log', async () => {
    const { status, data } = await add({ token: 'geheimer-key' });
    assert.equal(status, 200);
    const c = data.channels.find((x) => x.id === data.id);
    assert.equal(c.host, new URL(hook.url).host);
    assert.equal(c.hasToken, true);
    await admin.put(`/api/settings/channels/${data.id}`, { address: `${hook.url}/secret-other`, token: 'geheimer-neuer' });
    const seen = JSON.stringify([data, (await admin.get('/api/settings')).data, (await admin.get('/api/settings/channels')).data, (await admin.get('/api/audit')).data]);
    assert.match(seen, /Meldungskanal geändert/);
    assert.doesNotMatch(seen, /secret-|geheimer-/);
    assert.doesNotMatch(server.output.join(''), /secret-|geheimer-/);
  });

  test('a change keeps what it does not mention; test uses the stored address', async () => {
    const { data } = await add({ name: 'Büro', token: 'abc' });
    const r = await admin.put(`/api/settings/channels/${data.id}`, { paused: true });
    assert.deepEqual({ ...r.data.channels.find((c) => c.id === data.id), lastOk: 0 }, {
      id: data.id, name: 'Büro', type: 'json', host: new URL(hook.url).host, hasToken: true, kinds: ['serviceDown'], devices: 'all', groups: [], paused: true, lastOk: 0, error: null, failedAt: null,
    });
    hook.got.length = 0;
    assert.equal((await admin.post('/api/settings/channels/test', { id: data.id })).status, 200);
    assert.equal(hook.got[0].path, '/secret-path');
    assert.equal(hook.got[0].headers.authorization, 'Bearer abc');
    assert.equal(hook.got[0].body.level, 'test');
    hook.answers.push({ status: 403, text: 'nein' });
    const refused = await admin.post('/api/settings/channels/test', { id: data.id });
    assert.equal(refused.status, 502);
    assert.match(refused.data.error, /lehnt die Nachricht ab \(403\)/);
    assert.equal((await admin.del(`/api/settings/channels/${data.id}`)).data.channels.some((c) => c.id === data.id), false);
    assert.equal((await admin.put(`/api/settings/channels/${data.id}`, { name: 'x' })).status, 404);
  });

  test('refuses what cannot work', async () => {
    for (const values of [
      { type: 'constructor' }, { type: undefined }, { address: '' }, { address: 'ftp://example.org' }, { address: 'https://a:b@example.org' }, { name: ' ' },
      { type: 'slack' }, { type: 'teams' }, { token: 'mit\r\nUmbruch' },
    ]) assert.equal((await add(values)).status, 400, JSON.stringify(values));
    const { data } = await add({ kinds: ['serviceDown', 'eventReminders', 'toString'], groups: [99, 'x'], devices: 'egal' });
    const c = data.channels.find((x) => x.id === data.id);
    assert.deepEqual([c.kinds, c.groups, c.devices], [['serviceDown'], [], 'all']);
  });

  test('only for admins', async () => {
    assert.equal((await admin.post('/api/users', { username: 'gast', password: 'geheim-12345', perms: { network: 'edit', services: 'edit' } })).status, 200);
    const guest = server.client();
    await guest.login('gast', 'geheim-12345');
    assert.equal((await guest.get('/api/settings/channels')).status, 403);
    assert.equal((await guest.post('/api/settings/channels', { name: 'x' })).status, 403);
    assert.equal((await guest.post('/api/settings/channels/test', { type: 'json', address: hook.url })).status, 403);
    assert.equal((await guest.del('/api/settings/channels/1')).status, 403);
    assert.equal('channels' in (await guest.get('/api/settings')).data, false);
  });
});
