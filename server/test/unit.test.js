// db.js opens its database on import, so the data folder is set before anything is loaded.
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { SERVER_DIR, tempDir } from './helpers.js';

process.env.DATA_DIR = tempDir();
after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

const { isPrivateIp, publicFetch, fetchCalendar, fetchPage } = await import('../src/webfetch.js');
const { newer, parseChangelog, pending, releasedVersions, VERSION } = await import('../src/updates.js');
const { ownKey, isDate, optDate, text, isoDay, yearBefore, trimSlashes, logLine, proxyList } = await import('../src/util.js');
const { stripTags, attrs, metaOf, lower, decodeEntities, plainText } = await import('../src/html.js');

describe('addresses at home are recognised (webfetch.js)', () => {
  const home = [
    '10.0.0.1', '127.0.0.1', '127.255.255.254', '192.168.178.1', '172.16.0.1', '172.31.255.255', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fd00::1', 'fe80::1',
    'ff02::1', '64:ff9b::a00:1', '2002:c0a8:101::1', '2001:0:4136:e378::1', '2001:db8::1',
  ];
  const internet = ['1.1.1.1', '8.8.8.8', '172.32.0.1', '172.15.255.255', '100.128.0.1', '192.169.0.1', '2a00:1450:4001:80b::200e', '2606:4700::1111'];
  for (const ip of home) test(`${ip} is at home`, () => assert.equal(isPrivateIp(ip), true));
  for (const ip of internet) test(`${ip} is on the internet`, () => assert.equal(isPrivateIp(ip), false));
});

describe('links never reach devices at home', () => {
  let local;
  let hits = 0;
  const port = () => local.address().port;
  before(async () => {
    local = http.createServer((req, res) => { hits++; res.end('<html><title>intern</title></html>'); });
    await new Promise((r) => local.listen(0, '127.0.0.1', r));
  });
  // also when a test failed: an open server would keep this file running forever
  after(async () => {
    local.closeAllConnections();
    await new Promise((r) => local.close(r));
  });
  for (const host of ['127.0.0.1', 'localhost', '[::ffff:127.0.0.1]']) {
    test(`publicFetch refuses http://${host}`, async () => {
      await assert.rejects(publicFetch(`http://${host}:${port()}/`), (e) => e.privateAddress === true || e.status === 400);
    });
  }
  test('fetchPage refuses it with a message for the user', async () => {
    await assert.rejects(fetchPage(`http://127.0.0.1:${port()}/`), (e) => e.status === 400 && /Heimnetz/.test(e.message));
  });
  test('other schemes are refused', async () => {
    await assert.rejects(fetchPage('file:///etc/passwd'), (e) => e.status === 400);
    await assert.rejects(fetchPage('ftp://example.org/'), (e) => e.status === 400);
  });
  test('the local server was never reached', () => {
    assert.equal(hits, 0);
  });
});

describe('where an address typed by an admin may lead', () => {
  const { lookup } = dns;
  const calendar = 'BEGIN:VCALENDAR\nEND:VCALENDAR';
  let web;
  let seen;
  const load = (host, path, lan = true) => { seen = []; return fetchCalendar(`http://${host}:${web.address().port}/${path}`, { maxBytes: 1000, lan }); };
  before(async () => {
    web = http.createServer((req, res) => {
      seen.push(req.headers.host.split(':')[0] + req.url);
      const at = (host, path) => `http://${host}:${web.address().port}/${path}`;
      const to = { '/number': at('127.0.0.1', 'secret'), '/name': at('nas.example', 'secret'), '/out': at('web.example', 'number'), '/next': at('nas.example', 'calendar') }[req.url];
      if (to) res.writeHead(302, { location: to }).end(); else res.end(calendar);
    });
    await new Promise((r) => web.listen(0, '127.0.0.1', r));
    // web.example is on the internet when it is checked and this machine when it is connected to
    dns.lookup = (host, options, done) => {
      let asked = 0;
      const entry = { family: 4, get address() { return host === 'web.example' && !asked++ ? '203.0.113.9' : '127.0.0.1'; } };
      return options.all ? done(null, [entry]) : done(null, entry.address, 4);
    };
  });
  after(async () => {
    dns.lookup = lookup;
    web.closeAllConnections();
    await new Promise((r) => web.close(r));
  });
  test('a device at home, and from there to another one', async () => {
    assert.equal(await load('127.0.0.1', 'calendar'), calendar);
    assert.equal(await load('127.0.0.1', 'next'), calendar);
    assert.deepEqual(seen, ['127.0.0.1/next', 'nas.example/calendar']);
    await assert.rejects(load('nas.example', 'calendar', false), /Heimnetz/, 'only admins');
    assert.deepEqual(seen, []);
  });
  test('the internet, but not from there into the home network', async () => {
    assert.equal(await load('web.example', 'calendar'), calendar);
    for (const path of ['number', 'name']) {
      await assert.rejects(load('web.example', path), /Heimnetz/);
      assert.deepEqual(seen, [`web.example/${path}`]);
    }
    await assert.rejects(load('nas.example', 'out'), /Heimnetz/);
    assert.deepEqual(seen, ['nas.example/out', 'web.example/number']);
  });
});

describe('update notice (updates.js)', () => {
  test('version comparison', () => {
    assert.equal(newer('1.6.1', '1.6.0'), true);
    assert.equal(newer('1.10.0', '1.9.9'), true);
    assert.equal(newer('2.0.0', '1.99.99'), true);
    assert.equal(newer('26.12.1', '1.10.0'), true);
    assert.equal(newer('27.1.1', '26.12.9'), true);
    assert.equal(newer('1.6.0', '1.6.0'), false);
    assert.equal(newer('1.5.9', '1.6.0'), false);
  });
  test('changelog format', () => {
    const list = parseChangelog('# Änderungen\n\nText\n\n## 1.2.0 – 24.12.2026\n\n- Erstens\n  geht weiter\n- Zweitens\n\n## v1.1.0\n* Alt\n');
    assert.deepEqual(list, [
      { version: '1.2.0', date: '24.12.2026', changes: ['Erstens geht weiter', 'Zweitens'] },
      { version: '1.1.0', date: '', changes: ['Alt'] },
    ]);
  });
  test('only released versions are announced', () => {
    const entries = [
      { version: '1.8.0', changes: ['a'], released: false },
      { version: '1.7.1', changes: ['b'], released: true },
      { version: '1.7.0', changes: ['c'] },
      { version: '1.6.0', changes: ['d'], released: true },
    ];
    assert.deepEqual(pending(entries, '1.6.0').map((e) => e.version), ['1.7.1', '1.7.0']);
    assert.deepEqual(pending(entries, '1.7.1'), []);
    assert.deepEqual(pending(null, '1.0.0'), []);
  });
  test('the list of releases from GitHub', () => {
    const json = JSON.stringify([
      { tag_name: 'v1.7.0', draft: false, prerelease: false },
      { tag_name: 'v1.8.0', draft: true, prerelease: false },
      { tag_name: 'v1.9.0-beta', draft: false, prerelease: true },
      { tag_name: 42 },
      null,
    ]);
    assert.deepEqual([...releasedVersions(json)], ['1.7.0']);
    assert.equal(releasedVersions('{"message":"API rate limit exceeded"}'), null);
    assert.equal(releasedVersions('<html>'), null);
  });
  // The installed portals read CHANGELOG.md from GitHub; a release whose number is not on top announces nothing.
  const changelog = path.join(SERVER_DIR, '..', 'CHANGELOG.md');
  test('CHANGELOG.md starts with the version in package.json', { skip: !fs.existsSync(changelog) && 'kein CHANGELOG.md' }, () => {
    const list = parseChangelog(fs.readFileSync(changelog, 'utf8'));
    assert.ok(list.length > 0);
    assert.equal(list[0].version, VERSION);
    assert.match(list[0].date, /^\d{2}\.\d{2}\.\d{4}$/);
    assert.ok(list.every((e) => e.changes.length > 0), 'every version lists its changes');
    for (let i = 1; i < list.length; i++) assert.ok(newer(list[i - 1].version, list[i].version), `${list[i - 1].version} vor ${list[i].version}`);
  });
});

describe('input helpers (util.js)', () => {
  test('ownKey only accepts the table\'s own keys', () => {
    const table = { a: 1 };
    assert.equal(ownKey(table, 'a'), true);
    for (const k of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'b']) assert.equal(ownKey(table, k), false, k);
    assert.equal(ownKey(table, ['a']), false);
  });
  test('dates', () => {
    assert.equal(isDate('2026-12-19'), true);
    assert.equal(isDate('2028-02-29'), true);
    for (const v of ['2026-13-01', '2026-1-1', '19.12.2026', '', null, '2026-12-19T00:00']) assert.equal(isDate(v), false, String(v));
    for (const v of ['2026-02-31', '2027-02-29', '2026-04-31', '2026-12-32', '2026-01-00']) assert.equal(isDate(v), false, `${v} does not exist`);
    assert.equal(isDate(['2026-12-19']), false, '?from=…&from=… arrives as an array');
    assert.equal(optDate('', 'Datum'), null);
    assert.throws(() => optDate('morgen', 'Datum'), /Datum ist ungültig/);
    assert.equal(isoDay(new Date(2026, 0, 5, 23, 30)), '2026-01-05');
  });
  test('a year ago is the same day of the calendar, also around a leap year', () => {
    for (const [day, before] of [['2026-12-31', '2025-12-31'], ['2028-03-01', '2027-03-01'], ['2028-12-31', '2027-12-31'], ['2029-01-15', '2028-01-15']]) assert.equal(yearBefore(day), before);
  });
  test('text is trimmed and capped', () => {
    assert.equal(text('  hallo  '), 'hallo');
    assert.equal(text('   '), null);
    assert.equal(text(undefined), null);
    assert.equal(text('x'.repeat(500), 10).length, 10);
  });
  test('trailing slashes go, in linear time', () => {
    assert.equal(trimSlashes('https://pve:8006///'), 'https://pve:8006');
    assert.equal(trimSlashes('/'), '');
    assert.equal(trimSlashes(undefined), '');
    const t = Date.now();
    assert.equal(trimSlashes(`${'/'.repeat(1000000)}x`).length, 1000001);
    assert.ok(Date.now() - t < 500, `took ${Date.now() - t} ms`);
  });
  test('addresses of reverse proxies, separated by commas or spaces', (t) => {
    assert.deepEqual(proxyList('172.29.71.0/24'), ['172.29.71.0/24']);
    assert.deepEqual(proxyList(' 192.168.1.5/32  10.0.0.7,fd00::/8 '), ['192.168.1.5/32', '10.0.0.7', 'fd00::/8']);
    assert.deepEqual(proxyList('private_ranges'), ['loopback', 'uniquelocal']);
    for (const empty of ['', undefined, ' , ']) assert.deepEqual(proxyList(empty), []);
    const log = t.mock.method(console, 'error', () => {});
    assert.deepEqual(proxyList('proxy.home 192.168.1.5/33 192.168.1.5/0 192.168.1.5/24/1 10.0.0.300 10.0.0.7'), ['10.0.0.7']);
    assert.equal(log.mock.callCount(), 5, 'every typo is reported');
  });
  test('a log entry stays one line', () => {
    assert.equal(logLine('Anmeldung für "a\r\n[alert:ok] gefälscht"'), 'Anmeldung für "a [alert:ok] gefälscht"');
  });
  test('a log entry cannot control the terminal', () => {
    assert.equal(logLine('Anmeldung für "\x1b[2J\x1b[31mrot\x07\x9b1m"'), 'Anmeldung für "[2J[31mrot1m"');
    assert.equal(logLine('Tab\tbleibt ein Abstand, „Ümläute“ € 🦢 bleiben'), 'Tab bleibt ein Abstand, „Ümläute“ € 🦢 bleiben');
  });
});

describe('reading web pages (html.js)', () => {
  test('tags and attributes', () => {
    assert.equal(stripTags('<p>Hallo <b>Welt</b></p>', ' ').replace(/\s+/g, ' ').trim(), 'Hallo Welt');
    assert.deepEqual(attrs('<meta property="og:title" content=\'Kuchen &amp; mehr\'>').content, 'Kuchen &amp; mehr');
    const page = '<head><meta property="og:title" content="Apfelkuchen"></head>';
    assert.equal(metaOf(page, lower(page))['og:title'], 'Apfelkuchen');
  });
  test('entities are decoded once', () => {
    assert.equal(decodeEntities('Kuchen &amp; mehr &lt;b&gt; &quot;x&quot; &#39;y&#x27; &nbsp;'), 'Kuchen & mehr <b> "x" \'y\'  ');
    assert.equal(decodeEntities('&amp;lt;script&amp;gt;'), '&lt;script&gt;');
    assert.equal(decodeEntities('&#99999999; &#0; &valueOf; &unknown;'), '    &valueOf; &unknown;');
  });
  test('a document becomes one line of text', () => {
    assert.equal(plainText('<h1>Titel</h1><p>Eins</p><p>Zwei<br>drei</p>'), 'Titel Eins Zwei drei');
    assert.equal(plainText('<p>Ne<b>xus</b>&nbsp;&amp; mehr</p>\n\t<p>  Ende </p>'), 'Nexus & mehr Ende');
    assert.equal(plainText('<table><tr><th>IP</th><td>10.0.0.1</td></tr></table><pre><code>ls</code></pre><p>x</p>'), 'IP 10.0.0.1 ls x');
    assert.equal(plainText('<style>p { color: red }</style><p>a</p><script>x()</script>'), 'a');
    assert.equal(plainText('<p></p>'), '');
    assert.equal(plainText(null), '');
  });
  test('lower case keeps every position', () => {
    assert.equal(lower('<DIV>Äpfel'), '<div>äpfel');
    const page = 'İstanbul <TITLE>x</TITLE>';
    assert.equal(lower(page).indexOf('<title>'), page.indexOf('<TITLE>'));
  });
  test('hostile pages are read in linear time', () => {
    const hostile = ['<a'.repeat(200000), '<meta content='.repeat(50000), `<div${' x="1"'.repeat(100000)}`];
    for (const html of hostile) {
      const t = Date.now();
      stripTags(html);
      metaOf(html, lower(html));
      plainText(html);
      assert.ok(Date.now() - t < 2000, `${html.slice(0, 20)}… took ${Date.now() - t} ms`);
    }
  });
});
