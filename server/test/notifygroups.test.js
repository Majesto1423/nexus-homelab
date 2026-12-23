// Notification groups: who gets which mail about a network device, and what the mail says about it.
// db.js opens its database on import, so the data folder is set to an empty temporary one before anything is loaded.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { after, before, beforeEach, describe, test } from 'node:test';
import { mailServer, tempDir } from './helpers.js';
import { topology } from '../../web/src/components/netTree.js';

process.env.DATA_DIR = tempDir();
const { db, runAs, setSetting, getSetting } = await import('../src/db.js');
const { alert } = await import('../src/monitor.js');
const { evaluate, reportOutages } = await import('../src/netalerts.js');
const { checkNetDevice, loadPlan } = await import('../src/netmon.js');
const { createPlan } = await import('../src/netplans.js');
const { controllerData, unifiConfigs } = await import('../src/unifi.js');
const { describeDevice, rememberSurroundings, treeOf } = await import('../src/devicemail.js');
const { dayTraffic } = await import('../src/nethistory.js');
const { groupList, moveDevices, saveGroup, testGroup } = await import('../src/notify.js');

const GB = 1024 ** 3;
const MIN = 60000;
let mail;
let mails;
let controller;
const users = {};
const dev = {};

// what the stand-in UniFi controller answers
const unifi = { devices: [], clients: [] };

before(async () => {
  mail = await mailServer();
  mails = mail.mails;
  controller = http.createServer((req, res) => {
    const list = req.url.endsWith('/stat/device') ? unifi.devices : req.url.endsWith('/stat/sta') ? unifi.clients : null;
    res.statusCode = list ? 200 : 404;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: list }));
  });
  await new Promise((r) => { controller.listen(0, '127.0.0.1', r); });
  const add = db.prepare("INSERT INTO users (id, username, password_hash, is_admin, permissions) VALUES (?, ?, 'x', ?, '{}')");
  [['chef', 1], ['anna', 0], ['ben', 0], ['ohne', 0]].forEach(([name, admin], i) => { add.run(i + 1, name, admin); users[name] = i + 1; });
  runAs(users.chef, () => setSetting('smtp', { ...mail.settings, to: 'chef@example.org' }));
  for (const name of ['anna', 'ben']) runAs(users[name], () => setSetting('smtp', { ...getSetting('smtp'), to: `${name}@example.org` }));
  const device = (name, values) => {
    const v = { hostname: name, monitor: 'ping', status: 'up', notify: 1, last_check: Date.now(), ...values };
    const keys = Object.keys(v);
    dev[name] = Number(db.prepare(`INSERT INTO net_devices (${keys.join(', ')}) VALUES (${keys.map((k) => `@${k}`).join(', ')})`).run(v).lastInsertRowid);
  };
  const port = (index, name, alias = null) => ({ index, name, alias, type: 6, oper: 'up' });
  device('router', { kind: 'Router', ip: '10.0.0.1' });
  device('switch', { kind: 'Switch', ip: '10.0.0.2', mac: 'aa:bb:cc:00:00:02', location: 'Keller', monitor: 'snmp',
    snmp_info: JSON.stringify({ descr: 'USW-24-PoE, 7.1.26' }), snmp_ports: JSON.stringify({ ports: [port(1, 'Port 1', 'Uplink'), port(3, 'Port 3'), port(4, 'Port 4'), port(9, 'br0')] }) });
  device('nas', { kind: 'NAS', ip: '10.0.0.3' });
  device('ap', { kind: 'Access Point', ip: '10.0.0.4' });
  device('drucker', { kind: 'Drucker', ip: '10.0.0.5' });
  const link = (a, b, aPort = null, bPort = null) => db.prepare("INSERT INTO net_links (a, b, kind, a_port, b_port) VALUES (?, ?, 'cable', ?, ?)").run(`dev:${dev[a]}`, `dev:${dev[b]}`, aPort, bPort);
  link('router', 'switch', 'LAN 8', 'Port 1');
  link('switch', 'nas', 'Port 3');
  link('switch', 'ap');
  link('ap', 'drucker');
  // 24 hours ago until now, one value a minute: 8 Mbit/s are 1 MB a second
  const now = Date.now();
  const row = db.prepare('INSERT INTO net_traffic (device_id, ts, port, in_rate, out_rate) VALUES (?, ?, ?, ?, ?)');
  db.transaction(() => {
    for (let t = now - 25 * 3600000; t <= now; t += MIN) {
      row.run(dev.switch, t, 1, 8_000_000, 1_600_000);
      row.run(dev.switch, t, 3, 1_600_000, 8_000_000);
      row.run(dev.switch, t, 4, 0, 800_000); // broadcasts, they left on the other ports too
      row.run(dev.switch, t, 9, 99_000_000, 99_000_000); // a bridge repeats what the ports did
      row.run(dev.switch, t, 40, 99_000_000, 99_000_000); // so did a port that is no longer there
    }
  })();
});
after(async () => {
  await mail?.close();
  await new Promise((r) => { controller.close(r); });
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});
beforeEach(() => {
  mails.length = 0;
  db.prepare('DELETE FROM notify_groups').run();
  runAs(users.chef, () => setSetting('alerts', { email: false, ntfy: false }));
});

const group = (name, people, devices) => saveGroup(null, { name, users: people.map((p) => users[p]), devices: devices.map((d) => dev[d]) });
const to = () => mails.map((m) => m.to.split('@')[0]).sort();
const down = (name) => alert('error', 'Netzwerk', `"${name}" ist nicht erreichbar`, `netdevice:${dev[name]}`);

describe('who gets a mail', () => {
  test('the people of a group about its devices, nobody else', async () => {
    group('Büro', ['anna'], ['switch']);
    group('Garage', ['ben'], ['nas']);
    down('switch');
    await mail.wait(1);
    assert.deepEqual(to(), ['anna']);
    assert.equal(mails[0].subject, '[Nexus] Gruppe Büro · Fehler: "switch" ist nicht erreichbar');
    mails.length = 0;
    down('nas');
    await mail.wait(1);
    assert.deepEqual(to(), ['ben']);
    assert.match(mails[0].subject, /Gruppe Garage/);
    mails.length = 0;
    down('router');
    await mail.wait(0);
    assert.deepEqual(to(), [], 'a device without a group');
  });

  test('admins get everything as before, and never two mails about the same thing', async () => {
    runAs(users.chef, () => setSetting('alerts', { ...getSetting('alerts'), email: true }));
    group('Büro', ['anna'], ['switch']);
    group('Keller', ['anna', 'chef'], ['switch']);
    down('switch');
    down('router');
    await mail.wait(3);
    assert.deepEqual(to(), ['anna', 'chef', 'chef']);
    const about = (name) => mails.filter((m) => m.subject.includes(name));
    assert.deepEqual(about('switch').map((m) => m.subject).sort(), [
      '[Nexus] Gruppe Keller · Fehler: "switch" ist nicht erreichbar',
      '[Nexus] Gruppen Büro, Keller · Fehler: "switch" ist nicht erreichbar',
    ]);
    assert.equal(about('router')[0].subject, '[Nexus] Fehler: "router" ist nicht erreichbar');
    // other messages do not go to groups
    mails.length = 0;
    alert('error', 'Dienst', '"web" ist nicht erreichbar');
    await mail.wait(1);
    assert.deepEqual(to(), ['chef']);
  });

  test('an admin who is not in the group still sees which groups the device has', async () => {
    runAs(users.chef, () => setSetting('alerts', { ...getSetting('alerts'), email: true }));
    group('Büro', [], ['switch']);
    down('switch');
    await mail.wait(1);
    assert.deepEqual(to(), ['chef']);
    assert.match(mails[0].subject, /Gruppe Büro/);
    assert.doesNotMatch(mails[0].text, /Du bekommst diese E-Mail, weil/);
  });

  test('somebody without an address is skipped, the others get theirs', async () => {
    const id = group('Büro', ['ohne', 'anna'], ['switch']);
    down('switch');
    await mail.wait(1);
    assert.deepEqual(to(), ['anna']);
    const r = await testGroup(id);
    assert.deepEqual(r, { sent: ['anna'], failed: [{ name: 'ohne', error: 'keine E-Mail-Adresse' }] });
    assert.equal(mails.at(-1).subject, '[Nexus] Gruppe Büro · Test: So sehen Meldungen zu "switch" aus');
  });

  test('a line break in a name does not get into the head of the mail', async () => {
    group('Büro\r\nBcc: fremd@example.org', ['anna'], ['switch']);
    down('switch');
    await mail.wait(1);
    assert.deepEqual(to(), ['anna']);
    assert.match(mails[0].subject, /Gruppe Büro Bcc: fremd@example\.org · Fehler/);
  });
});

describe('what the mail says', () => {
  test('group, device, what hangs behind it and the traffic of a day', async () => {
    group('Büro', ['anna'], ['switch']);
    down('switch');
    const [{ text }] = await mail.wait(1);
    const lines = text.split('\n');
    for (const line of ['Gerät: switch', 'Gruppe: Büro', 'Typ: Switch', 'System: USW-24-PoE, 7.1.26', 'IP-Adresse: 10.0.0.2', 'MAC-Adresse: aa:bb:cc:00:00:02', 'Standort: Keller', 'Hängt an: router, LAN 8']) {
      assert.ok(lines.includes(line), `${line}\n\n${text}`);
    }
    // the access point with the printer behind it, and the NAS with what went through its port: 1.2 MB a second
    const day = (n) => (n * 86400 / GB).toLocaleString('de-DE', { maximumFractionDigits: 1 });
    const at = lines.findIndex((l) => /^Dahinter angeschlossen: 3 Geräte \(Stand \d\d:\d\d Uhr\)$/.test(l));
    assert.ok(at > 0, text);
    assert.deepEqual(lines.slice(at + 1, at + 4), [
      '- ap (Access Point, 10.0.0.4)', '    - drucker (Drucker, 10.0.0.5)', `- nas (NAS, 10.0.0.3), Port 3: ${day(1.2e6)} GB in 24 Stunden`,
    ]);
    const traffic = lines.indexOf('Datenverkehr in den letzten 24 Stunden');
    assert.deepEqual(lines.slice(traffic + 1, traffic + 6), [
      `${day(1.2e6)} GB durchgeleitet`,
      `- Port 1 (Uplink): ${day(1e6)} GB empfangen, ${day(0.2e6)} GB gesendet`,
      `- Port 3: ${day(0.2e6)} GB empfangen, ${day(1e6)} GB gesendet`,
      `- Port 4: 0 B empfangen, ${day(0.1e6)} GB gesendet`,
      '',
    ], 'the bridge and the port that is gone are left out, broadcasts do not count as passed on');
    assert.equal(lines.at(-1), 'Du bekommst diese E-Mail, weil du in Nexus in der Gruppe Büro bist.');
  });

  test('without numbers of its own: those of the port in front of it, else it says so', async () => {
    group('Büro', ['anna'], ['nas', 'drucker']);
    down('nas');
    const day = (n) => (n * 86400 / GB).toLocaleString('de-DE', { maximumFractionDigits: 1 });
    let [{ text }] = await mail.wait(1);
    assert.match(text, /Dahinter angeschlossen\nNichts, soweit Nexus es aus dem Netzplan kennt/);
    // what the switch sends out of the port is what the NAS gets
    assert.ok(text.includes(`${day(1.2e6)} GB insgesamt: ${day(1e6)} GB empfangen, ${day(0.2e6)} GB gesendet, gemessen an switch, Port 3`), text);
    mails.length = 0;
    down('drucker');
    [{ text }] = await mail.wait(1);
    assert.match(text, /Datenverkehr in den letzten 24 Stunden\nNicht bekannt\. Nexus misst/);
    // watched by SNMP, so that is not the reason
    db.prepare("UPDATE net_devices SET monitor = 'snmp' WHERE id = ?").run(dev.drucker);
    assert.match((await describeDevice(dev.drucker))([]), /\nNicht bekannt, das Gerät hat dazu keine Werte geliefert\.$/);
    db.prepare("UPDATE net_devices SET monitor = 'ping' WHERE id = ?").run(dev.drucker);
  });

  test('a gap in the measurements is not filled up, and the mail tells how long was measured', async () => {
    const id = dev.router;
    const row = db.prepare('INSERT INTO net_traffic (device_id, ts, port, in_rate, out_rate) VALUES (?, ?, 5, 8000000, 0)');
    const now = Date.now();
    for (const t of [300, 299, 298, 2, 1, 0]) row.run(id, now - t * MIN);
    const port = dayTraffic(id, now).get(5);
    // five steps of a minute and ten minutes at most for the gap of almost five hours
    assert.equal(port.in, 15 * 60 * 1e6);
    assert.equal(port.hours, 0.25);
    group('Büro', ['anna'], ['router']);
    down('router');
    const [{ text }] = await mail.wait(1);
    assert.match(text, /gemessen über weniger als eine Stunde/);
    db.prepare('DELETE FROM net_traffic WHERE device_id = ?').run(id);
  });
});

describe('outages behind outages', () => {
  const plan = () => ({
    nodes: [{ key: 'inet:1', type: 'inet', status: 'up' }, ...['router', 'switch', 'nas', 'ap', 'drucker'].map((n) => ({ key: `dev:${dev[n]}`, type: 'device' }))],
    links: [['router', 'switch'], ['switch', 'nas'], ['switch', 'ap'], ['ap', 'drucker']].map(([a, b]) => ({ a: `dev:${dev[a]}`, b: `dev:${dev[b]}` })),
  });
  let rows;
  let T;
  const row = (name) => rows.find((d) => d.id === dev[name]);
  const check = (name, status) => {
    const d = row(name);
    const state = evaluate(d, { status }, T);
    Object.assign(d, { status, last_check: T, alert_state: JSON.stringify(state) });
  };
  const round = () => { for (const [id, state] of reportOutages(rows, plan(), { now: T })) rows.find((d) => d.id === id).alert_state = JSON.stringify(state); };
  beforeEach(() => {
    T = 1_800_000_000_000;
    rows = db.prepare('SELECT * FROM net_devices').all().map((d) => ({ ...d, monitor: 'ping', status: 'up', last_check: T - MIN, alert_state: null }));
  });

  test('a group hears about its device although the cause is not in the group, once, and when it is back', async () => {
    group('Büro', ['anna'], ['switch', 'nas']);
    group('Garage', ['ben'], ['nas', 'drucker']);
    for (const n of ['switch', 'nas', 'ap', 'drucker']) check(n, 'down');
    round();
    await mail.wait(2);
    const of = (who) => mails.filter((m) => m.to.startsWith(who)).map((m) => m.subject);
    assert.deepEqual(of('anna'), ['[Nexus] Gruppe Büro · Fehler: "switch" ist nicht erreichbar (dahinter ebenfalls: nas, ap, drucker)']);
    assert.deepEqual(of('ben'), ['[Nexus] Gruppe Garage · Fehler: 2 Geräte sind nicht erreichbar, weil "switch" ausgefallen ist: "nas", "drucker"']);
    const { text } = mails.find((m) => m.to.startsWith('ben'));
    assert.match(text, /Gerät: nas\nGruppe: Garage[\s\S]*Gerät: drucker\nGruppe: Garage/);

    T += MIN;
    round();
    await mail.wait(2);
    assert.equal(mails.length, 2, 'not again in the next round');

    mails.length = 0;
    T += MIN;
    for (const n of ['switch', 'nas', 'ap', 'drucker']) check(n, 'up');
    round();
    await mail.wait(2);
    assert.deepEqual(of('anna'), ['[Nexus] Gruppe Büro · OK: "switch" ist wieder erreichbar']);
    assert.deepEqual(of('ben'), ['[Nexus] Gruppe Garage · OK: 2 Geräte sind wieder erreichbar: "nas", "drucker"']);
    T += MIN;
    round();
    await mail.wait(2);
    assert.equal(mails.length, 2);
    assert.ok(rows.every((d) => !JSON.parse(d.alert_state || '{}').back));
  });

  test('a cause that may be off or is being maintained is no news for the groups behind it either', async () => {
    group('Garage', ['ben'], ['nas']);
    row('switch').may_be_off = 1;
    for (const n of ['switch', 'nas']) check(n, 'down');
    round();
    await mail.wait(0);
    assert.deepEqual(to(), []);
    assert.equal(JSON.parse(row('nas').alert_state).outage.told, undefined);
  });

  test('the cause is back but the device is not: now it is reported itself, and only once back', async () => {
    group('Garage', ['ben'], ['nas']);
    for (const n of ['switch', 'nas']) check(n, 'down');
    round();
    T += MIN;
    check('switch', 'up');
    round();
    T += MIN;
    check('nas', 'down');
    round();
    T += MIN;
    check('nas', 'up');
    round();
    await mail.wait(3);
    assert.deepEqual(mails.map((m) => m.subject).sort(), [
      '[Nexus] Gruppe Garage · Fehler: "nas" ist nicht erreichbar',
      '[Nexus] Gruppe Garage · Fehler: "nas" ist nicht erreichbar, weil "switch" ausgefallen ist',
      '[Nexus] Gruppe Garage · OK: "nas" ist wieder erreichbar',
    ]);
  });
});

describe('groups', () => {
  test('names are needed and unique, unknown members are left out, only what is sent changes', () => {
    const id = group('Büro', ['anna'], ['nas']);
    assert.throws(() => saveGroup(null, { name: ' ' }), /Namen angeben/);
    assert.throws(() => saveGroup(null, { name: 'büro' }), /gibt es schon/);
    assert.throws(() => saveGroup(999, { name: 'x' }), /gibt es nicht mehr/);
    saveGroup(id, { users: [users.ben, 999, 'x', users.ben] });
    assert.deepEqual(groupList({ people: true }), [{ id, name: 'Büro', devices: [dev.nas], users: [users.ben] }]);
    assert.equal('users' in groupList()[0], false);
    assert.equal(moveDevices(id, [dev.nas, dev.ap, 999], true), 1);
    assert.equal(moveDevices(id, [dev.nas, dev.switch], false), 1);
    assert.deepEqual(groupList()[0].devices, [dev.ap]);
  });
});

describe('the network plan for the mail', () => {
  test('hangs together like the device list sorted by topology', () => {
    const node = (key, kind = null, type = 'device') => ({ key, kind, type, label: key });
    const plans = [
      { nodes: [node('inet:1', null, 'inet'), node('dev:1', 'Router'), node('dev:2'), node('dev:3'), node('dev:4')],
        links: [{ a: 'inet:1', b: 'dev:1' }, { a: 'dev:1', b: 'dev:2' }, { a: 'dev:2', b: 'dev:3' }, { a: 'dev:1', b: 'dev:3', up: 'dev:1' }, { a: 'dev:3', b: 'dev:4' }] },
      // no way to the internet, a VPN between two places and a box that is no device
      { nodes: [node('dev:1', 'Router'), node('uni:x', 'Switch', 'unifi'), node('dev:2'), node('dev:3', 'Router'), node('dev:4')],
        links: [{ a: 'uni:x', b: 'dev:2', up: 'uni:x' }, { a: 'dev:1', b: 'uni:x', up: 'dev:1' }, { a: 'dev:1', b: 'dev:3', kind: 'vpn' }, { a: 'dev:4', b: 'dev:3' }] },
      // a ring
      { nodes: [node('inet:1', null, 'inet'), node('dev:1'), node('dev:2'), node('dev:3'), node('dev:4')],
        links: [{ a: 'inet:1', b: 'dev:1' }, { a: 'dev:1', b: 'dev:2' }, { a: 'dev:2', b: 'dev:4', up: 'dev:4' }, { a: 'dev:1', b: 'dev:3' }, { a: 'dev:3', b: 'dev:4', up: 'dev:3' }] },
    ];
    for (const plan of plans) {
      const web = topology(plan, [1, 2, 3, 4].map((id) => ({ id })), () => 0).parent;
      const tree = treeOf(plan);
      for (const [id, parent] of web) {
        let up = tree.get(`dev:${id}`).parent;
        while (up && !up.startsWith('dev:')) up = tree.get(up).parent;
        assert.equal(up ? Number(up.slice(4)) : null, parent, `dev:${id}`);
      }
    }
  });
});

describe('with UniFi', () => {
  const MAC = { sw: 'aa:bb:cc:00:01:01', ap: 'aa:bb:cc:00:01:02', pc: 'bc:24:11:00:01:05', phone: 'de:ad:be:ef:01:06', a: 'bc:24:11:00:01:07', b: 'bc:24:11:00:01:08' };
  const port = (idx, rx, tx) => ({ port_idx: idx, name: `Port ${idx}`, up: true, speed: 1000, rx_bytes: rx, tx_bytes: tx });
  const answer = (n) => {
    unifi.devices = [
      { mac: MAC.sw, name: 'USW', model: 'USW-Lite-8', type: 'usw', state: 1, port_table: [port(1, 5 * GB + n * 30e6, 9 * GB), port(2, 7, 7 + n * 6e6), port(3, 1, 1 + n * 1e6)] },
      { mac: MAC.ap, name: 'AP Flur', model: 'U6-Lite', type: 'uap', state: 1, port_table: [port(1, n * 12e6, 0)], uplink: { uplink_mac: MAC.sw, uplink_remote_port: 1 } },
    ];
    unifi.clients = [
      { mac: MAC.pc, hostname: 'pc', is_wired: true, sw_mac: MAC.sw, sw_port: 2 },
      { mac: MAC.a, hostname: 'vm-a', is_wired: true, sw_mac: MAC.sw, sw_port: 3 },
      { mac: MAC.b, hostname: 'vm-b', is_wired: true, sw_mac: MAC.sw, sw_port: 3 },
      { mac: MAC.phone, hostname: 'handy', is_wired: false, ap_mac: MAC.ap, essid: 'Zuhause', rx_bytes: 0, tx_bytes: n * 3e6 },
    ];
  };
  const ids = {};
  const refresh = () => controllerData(unifiConfigs()[0], { fresh: true });

  before(async () => {
    answer(0);
    createPlan({ name: 'Haus' }, { url: `http://127.0.0.1:${controller.address().port}`, apiKey: 'k', site: 'default', neighbors: false });
    for (const [name, mac, kind] of [['uni-ap', MAC.ap, 'Access Point'], ['pc', MAC.pc, 'Client'], ['vm-a', MAC.a, 'VM'], ['handy', MAC.phone, 'Client']]) {
      ids[name] = Number(db.prepare("INSERT INTO net_devices (hostname, mac, kind, monitor, status, notify) VALUES (?, ?, ?, 'unifi', 'up', 1)").run(name, mac, kind).lastInsertRowid);
    }
  });

  test('its counters tell the traffic of devices without SNMP, as the device sees it', async () => {
    await refresh();
    for (const id of Object.values(ids)) await checkNetDevice({ id });
    await new Promise((r) => { setTimeout(r, 1000); });
    answer(1);
    for (const id of Object.values(ids)) await checkNetDevice({ id }, { fresh: true });
    const sum = (name) => db.prepare('SELECT port, in_rate AS i, out_rate AS o FROM net_traffic WHERE device_id = ?').all(ids[name]);
    // about a second between the two answers
    const near = (value, bytes) => assert.ok(value > bytes * 8 * 0.5 && value < bytes * 8 * 1.2, `${value} for ${bytes} bytes`);
    assert.equal(sum('uni-ap')[0].port, 1);
    near(sum('uni-ap')[0].i, 12e6);
    near(sum('pc')[0].i, 6e6);
    assert.equal(sum('pc')[0].o, 0);
    near(sum('handy')[0].i, 3e6);
    assert.deepEqual(sum('vm-a'), [], 'two machines on one port: nobody knows whose it was');
    assert.match((await describeDevice(ids['vm-a']))([]), /\nNicht bekannt, UniFi hat dazu keine Werte geliefert\.$/);
  });

  test('who was connected is remembered when the controller forgets it', async () => {
    await rememberSurroundings(() => false);
    unifi.clients = [];
    unifi.devices = unifi.devices.map((d) => ({ ...d, state: 0 }));
    await refresh();
    assert.ok(!(await loadPlan()).plan.nodes.some((n) => n.label === 'handy' && n.type === 'client'));
    saveGroup(null, { name: 'WLAN', users: [users.anna], devices: [ids['uni-ap']] });
    alert('error', 'Netzwerk', '"uni-ap" ist nicht erreichbar', `netdevice:${ids['uni-ap']}`);
    const [{ text }] = await mail.wait(1);
    assert.match(text, /Modell: U6-Lite\n/);
    assert.match(text, /Hängt an: USW, Port 1\n/);
    assert.match(text, /Dahinter angeschlossen: 1 Gerät \(Stand \d\d:\d\d Uhr\)\n- handy \(Client\), WLAN „Zuhause“: [\d,]+ MB in 24 Stunden\n/);
  });
});
