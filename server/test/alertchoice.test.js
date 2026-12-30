// db.js opens its database on import, so the data folder is set before anything is loaded.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { after, before, beforeEach, describe, test } from 'node:test';
import { mailServer, tempDir } from './helpers.js';

process.env.DATA_DIR = tempDir();
const { ALERT_DEFAULTS, db, getSetting, runAs, setSetting } = await import('../src/db.js');
const { choice, clearAlerts, onDashboard, saveChoice, shownAlerts, wanted } = await import('../src/alertchoice.js');
const { alert } = await import('../src/monitor.js');
const { evaluate, reportOutages } = await import('../src/netalerts.js');
const { chooseGroups, groupList, myGroups, people, saveGroup, testGroup } = await import('../src/notify.js');
const { checkReminders } = await import('../src/routes/planner.js');
const { checkLoans } = await import('../src/routes/inventory.js');
const { tell } = await import('../src/tell.js');

const users = {};
const dev = {};
const pushes = [];
let mail;
let ntfy;

before(async () => {
  mail = await mailServer();
  ntfy = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => { pushes.push(JSON.parse(body)); res.end('{}'); });
  });
  await new Promise((r) => { ntfy.listen(0, '127.0.0.1', r); });
  const add = db.prepare("INSERT INTO users (id, username, password_hash, is_admin, permissions) VALUES (?, ?, 'x', ?, ?)");
  [['chef', 1, {}], ['carl', 1, {}], ['anna', 0, { network: 'view', planner: 'edit' }], ['ben', 0, { services: 'view', planner: 'edit' }], ['gast', 0, {}]]
    .forEach(([name, admin, perms], i) => { add.run(i + 1, name, admin, JSON.stringify(perms)); users[name] = i + 1; });
  for (const name of ['router', 'switch', 'nas', 'drucker']) dev[name] = Number(db.prepare("INSERT INTO net_devices (hostname, monitor, status, notify) VALUES (?, 'ping', 'up', 1)").run(name).lastInsertRowid);
});
after(async () => {
  await mail?.close();
  await new Promise((r) => { ntfy.close(r); });
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});
const as = (name, fn) => runAs(users[name], fn);
beforeEach(() => {
  mail.mails.length = 0;
  pushes.length = 0;
  db.prepare('DELETE FROM notify_groups').run();
  db.prepare('DELETE FROM alerts').run();
  db.prepare("DELETE FROM settings WHERE key = 'alerts'").run();
  for (const name of Object.keys(users)) {
    as(name, () => {
      db.prepare("DELETE FROM user_settings WHERE key IN ('notify', 'alerts', 'alerts_cleared', 'planner', 'planner_sent')").run();
      setSetting('smtp', { ...mail.settings, to: `${name}@example.org` });
      setSetting('ntfy', { server: `http://127.0.0.1:${ntfy.address().port}`, topic: name, token: '' });
    });
  }
});

/** nothing but these kinds */
const only = (name, kinds, more = {}) => as(name, () => {
  saveChoice({ ...Object.fromEntries(Object.entries(choice()).filter(([, v]) => v === true).map(([k]) => [k, false])), ...Object.fromEntries(kinds.map((k) => [k, true])), ...more });
  setSetting('alerts', { ...getSetting('alerts', ALERT_DEFAULTS), email: true, ntfy: false });
});
/** the others only show what they switched on, so that nothing is stored for them */
const quiet = () => { for (const name of ['anna', 'ben', 'gast']) as(name, () => saveChoice({ dashboard: 'chosen' })); };
const by = (name, email, push) => as(name, () => setSetting('alerts', { ...getSetting('alerts', ALERT_DEFAULTS), email, ntfy: push }));
const group = (name, members, devices) => saveGroup(null, { name, users: members.map((p) => users[p]), devices: devices.map((d) => dev[d]) });
const down = (name) => alert('deviceDown', 'error', `"${name}" ist nicht erreichbar`, `netdevice:${dev[name]}`);
const login = (name) => alert('loginAlerts', 'ok', `Neue Anmeldung als "${name}" von 10.0.0.9`, `user:${users[name]}`);
const mailed = async (n) => (await mail.wait(n)).map((m) => `${m.to.split('@')[0]}: ${m.subject.replace(/^\[Nexus\] /, '')}`).sort();
const shown = (name, limit = 50) => as(name, () => shownAlerts(limit).map((a) => a.message));

describe('everybody hears about what they chose', () => {
  test('one about devices that fail, another one about logins', async () => {
    only('chef', ['deviceDown']);
    only('carl', ['loginAlerts']);
    down('nas');
    login('anna');
    alert('deviceLimits', 'warning', '"nas": Temperatur seit 5 Minuten bei 90 °C', `netdevice:${dev.nas}`);
    alert('serviceDown', 'error', '"web" ist nicht erreichbar');
    assert.deepEqual(await mailed(2), ['carl: OK: Neue Anmeldung als "anna" von 10.0.0.9', 'chef: Fehler: "nas" ist nicht erreichbar']);
    assert.deepEqual(shown('chef'), ['"nas" ist nicht erreichbar']);
    assert.deepEqual(shown('carl'), ['Neue Anmeldung als "anna" von 10.0.0.9']);
  });

  test('the same without being an admin, but only what the rights allow', async () => {
    for (const name of ['chef', 'carl']) only(name, []);
    only('anna', ['deviceDown', 'loginAlerts'], { devices: 'all' });
    only('ben', ['serviceDown', 'deviceDown', 'loginAlerts'], { devices: 'all' });
    // stored although the right is missing, as it is when somebody loses it later
    as('gast', () => { setSetting('notify', { serviceDown: true, deviceDown: true, devices: 'all', ungrouped: true }); });
    by('gast', true, false);
    down('nas');
    alert('serviceDown', 'error', '"web" ist nicht erreichbar');
    login('anna');
    login('chef');
    assert.deepEqual(await mailed(3), ['anna: Fehler: "nas" ist nicht erreichbar', 'anna: OK: Neue Anmeldung als "anna" von 10.0.0.9', 'ben: Fehler: "web" ist nicht erreichbar']);
    assert.deepEqual(shown('gast'), []);
    assert.ok(!shown('ben').some((m) => /Anmeldung|nas/.test(m)));
  });

  test('what nobody wants is not stored, and does not count as told', async () => {
    for (const name of ['chef', 'carl']) only(name, []);
    quiet();
    assert.equal(wanted('serviceDown'), false);
    assert.equal(alert('serviceDown', 'error', '"web" ist nicht erreichbar'), false);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM alerts').get().n, 0);
    const d = { id: dev.nas, hostname: 'nas', monitor: 'snmp', status: 'up', notify: 1, last_check: Date.now() - 60000, alert_state: JSON.stringify({ over: { temp: Date.now() - 6 * 60000 } }) };
    const hot = () => evaluate(d, { status: 'up', sample: { temp: 95 } }).limit;
    assert.deepEqual(hot(), {});
    only('chef', ['deviceLimits']);
    assert.deepEqual(hot(), { temp: 1 }, 'told as soon as somebody wants it');
    assert.deepEqual(await mailed(1), ['chef: Warnung: "nas": Temperatur seit 5 Minuten bei 95 °C (Grenze 80 °C)']);
  });

  test('a broken account does not keep the message from the others', async () => {
    by('chef', true, false);
    by('carl', true, false);
    as('chef', () => db.prepare("UPDATE user_settings SET value = '{\"to\": 5}' WHERE key = 'smtp'").run());
    as('chef', () => db.prepare("INSERT INTO user_settings (key, value) VALUES ('notify', '7')").run());
    down('nas');
    assert.ok((await mailed(1)).includes('carl: Fehler: "nas" ist nicht erreichbar'));
  });
});

describe('where a choice starts', () => {
  test('admins keep what was switched on for everybody, new kinds are on', () => {
    as('chef', () => setSetting('alerts', { ...ALERT_DEFAULTS, backupAlerts: false, newDevices: false, ipChange: false }));
    const c = as('chef', choice);
    assert.deepEqual([c.serviceDown, c.certs, c.storageFull, c.backupAlerts, c.newDevices, c.ipChange], [true, true, true, false, false, false]);
    assert.deepEqual([c.devices, c.dashboard], ['all', 'chosen']);
  });

  test('nobody else gets anything new unasked', () => {
    const c = as('anna', choice);
    assert.deepEqual(Object.entries(c).filter(([, v]) => v === true).map(([k]) => k).sort(),
      ['deviceDown', 'deviceEvents', 'deviceLimits', 'eventReminders', 'events', 'lent', 'printerAlerts', 'shares', 'taskReminders', 'tasks', 'wishPrices']);
    assert.deepEqual([c.devices, c.dashboard, c.ungrouped], ['groups', 'all', false], 'devices only through groups');
  });

  test('saving one switch keeps the others as they were shown', () => {
    as('chef', () => setSetting('alerts', { ...ALERT_DEFAULTS, ipChange: false }));
    as('chef', () => saveChoice({ certs: false }));
    as('chef', () => setSetting('alerts', { ...ALERT_DEFAULTS, ipChange: true, wanDown: false }));
    const c = as('chef', choice);
    assert.deepEqual([c.certs, c.ipChange, c.wanDown], [false, false, true]);
    as('anna', () => saveChoice({ proxmoxDown: true, deviceDown: false, nonsense: true, dashboard: 'nix' }));
    assert.deepEqual(as('anna', () => ['proxmoxDown', 'nonsense', 'deviceDown', 'dashboard'].map((k) => getSetting('notify')[k])), [undefined, undefined, false, 'all']);
  });
});

describe('groups of devices', () => {
  test('messages about some groups and not about others', async () => {
    const a = group('Büro', ['anna'], ['nas']);
    const b = group('Garage', ['anna'], ['drucker']);
    down('nas');
    down('drucker');
    down('router');
    assert.deepEqual(await mailed(2), ['anna: Gruppe Büro · Fehler: "nas" ist nicht erreichbar', 'anna: Gruppe Garage · Fehler: "drucker" ist nicht erreichbar']);
    mail.mails.length = 0;
    as('anna', () => chooseGroups({ [b]: false }));
    down('nas');
    down('drucker');
    assert.deepEqual(await mailed(1), ['anna: Gruppe Büro · Fehler: "nas" ist nicht erreichbar']);
    assert.deepEqual(as('anna', myGroups).map((g) => [g.id, g.devices, g.on]), [[a, 1, true], [b, 1, false]]);
    assert.deepEqual(groupList({ people: true }).map((g) => [g.users, g.muted]), [[[users.anna], []], [[users.anna], [users.anna]]], 'the admin sees who switched it off');
  });

  test('with the right to see the network somebody joins on their own, without it only an admin decides', () => {
    const id = group('Büro', [], ['nas']);
    const mine = group('Garage', ['ben'], ['drucker']);
    as('anna', () => chooseGroups({ [id]: true, 999: true }));
    as('ben', () => chooseGroups({ [id]: true, [mine]: false }));
    assert.deepEqual(groupList({ people: true }).map((g) => [g.users, g.muted]), [[[users.anna], []], [[users.ben], [users.ben]]]);
    assert.deepEqual(as('ben', myGroups).map((g) => g.name), ['Garage']);
    as('ben', () => chooseGroups({ [mine]: true }));
    assert.deepEqual(as('ben', myGroups).map((g) => g.on), [true]);
    as('ben', () => chooseGroups('x'));
    as('ben', () => chooseGroups({ [mine]: 'nein' }));
    assert.deepEqual(as('ben', myGroups).map((g) => g.on), [true]);
  });

  test('a group an admin saves does not switch it on again for anybody', () => {
    const id = group('Büro', ['anna', 'ben'], ['nas']);
    as('anna', () => chooseGroups({ [id]: false }));
    saveGroup(id, { users: [users.anna, users.gast], devices: [dev.nas, dev.switch] });
    const { devices, ...rest } = groupList({ people: true })[0];
    assert.deepEqual(rest, { id, name: 'Büro', users: [users.anna, users.gast], muted: [users.anna] });
    assert.deepEqual(devices.sort(), [dev.nas, dev.switch].sort());
  });

  test('the devices without a group can be chosen on their own', async () => {
    only('chef', ['deviceDown'], { devices: 'groups', ungrouped: true });
    only('carl', ['deviceDown'], { devices: 'groups' });
    const id = group('Büro', [], ['nas']);
    as('carl', () => chooseGroups({ [id]: true }));
    down('nas');
    down('router');
    assert.deepEqual(await mailed(2), ['carl: Gruppe Büro · Fehler: "nas" ist nicht erreichbar', 'chef: Fehler: "router" ist nicht erreichbar']);
    assert.deepEqual(shown('chef'), ['"router" ist nicht erreichbar']);
    assert.deepEqual(shown('carl'), ['"nas" ist nicht erreichbar']);
  });

  test('the kinds count for groups too', async () => {
    group('Büro', ['anna'], ['nas']);
    as('anna', () => saveChoice({ deviceDown: false }));
    down('nas');
    alert('printerAlerts', 'warning', '"nas": Papierstau', `netdevice:${dev.nas}`);
    assert.deepEqual(await mailed(1), ['anna: Gruppe Büro · Warnung: "nas": Papierstau']);
  });
});

describe('the ways', () => {
  test('only what is switched on; a member of a group without any way gets an e-mail', async () => {
    const id = group('Büro', ['anna', 'ben', 'gast', 'carl'], ['nas']);
    by('anna', false, true);
    by('ben', true, true);
    down('nas');
    assert.deepEqual(await mailed(3), ['ben', 'carl', 'gast'].map((n) => `${n}: Gruppe Büro · Fehler: "nas" ist nicht erreichbar`));
    assert.deepEqual(pushes.map((p) => [p.topic, p.title]).sort(), [['anna', 'Nexus Fehler: Gruppe Büro'], ['ben', 'Nexus Fehler: Gruppe Büro']]);
    mail.mails.length = 0;
    down('router');
    assert.deepEqual(await mailed(0), [], 'the e-mail without a way is only for the groups');

    as('gast', () => setSetting('ntfy', { server: 'http://127.0.0.1:1', topic: '' }));
    as('carl', () => { chooseGroups({ [id]: false }); });
    as('ben', () => { saveChoice({ deviceDown: false, deviceLimits: false, deviceEvents: false, printerAlerts: false }); });
    as('gast', () => setSetting('smtp', { ...getSetting('smtp'), to: '' }));
    pushes.length = 0;
    assert.deepEqual(await testGroup(id), {
      sent: ['anna'],
      failed: [{ name: 'carl', error: 'hat die Gruppe bei sich ausgeschaltet' }, { name: 'ben', error: 'hat Meldungen zu Geräten bei sich ausgeschaltet' }, { name: 'gast', error: 'keine E-Mail-Adresse' }],
    });
    assert.deepEqual(pushes.map((p) => p.title), ['Nexus Test: Gruppe Büro']);
    assert.deepEqual(people().map(({ name, push, mail: to, all, off }) => [name, push, to, all, off]), [
      ['anna', true, null, false, false], ['ben', true, 'ben@example.org', false, true], ['carl', false, 'carl@example.org', false, false],
      ['chef', false, 'chef@example.org', false, false], ['gast', false, null, false, false],
    ]);
  });
});

describe('what hangs behind an outage', () => {
  const T = 1_800_000_000_000;
  const fail = () => {
    const rows = ['router', 'switch', 'nas', 'drucker'].map((n) => ({ id: dev[n], hostname: n, monitor: 'ping', status: 'up', notify: 1, last_check: T - 60000, alert_state: null }));
    const plan = {
      nodes: [{ key: 'inet:1', type: 'inet', status: 'up' }, ...rows.map((d) => ({ key: `dev:${d.id}`, type: 'device' }))],
      links: [['router', 'switch'], ['switch', 'nas'], ['switch', 'drucker']].map(([a, b]) => ({ a: `dev:${dev[a]}`, b: `dev:${dev[b]}` })),
    };
    for (const d of rows.slice(1)) Object.assign(d, { alert_state: JSON.stringify(evaluate(d, { status: 'down' }, T)), status: 'down', last_check: T });
    return reportOutages(rows, plan, { now: T });
  };

  test('whoever heard about the cause gets nothing more, the others are told why', async () => {
    only('chef', ['deviceDown']);
    only('carl', ['deviceDown'], { devices: 'groups' });
    const id = group('Büro', ['anna'], ['nas']);
    as('carl', () => chooseGroups({ [id]: true }));
    by('anna', false, true);
    const state = fail();
    assert.deepEqual(await mailed(2), [
      'carl: Gruppe Büro · Fehler: "nas" ist nicht erreichbar, weil "switch" ausgefallen ist',
      'chef: Fehler: "switch" ist nicht erreichbar (dahinter ebenfalls: nas, drucker)',
    ]);
    assert.deepEqual(pushes.map((p) => p.message), ['"nas" ist nicht erreichbar, weil "switch" ausgefallen ist']);
    assert.deepEqual(shown('carl'), ['"nas" ist nicht erreichbar, weil "switch" ausgefallen ist'], 'the list says the same');
    assert.ok(state.get(dev.nas).outage.told);
  });

  test('an admin in a group without any way hears about its devices, as somebody who heard nothing of the cause', async () => {
    group('Büro', ['chef'], ['nas']);
    fail();
    assert.deepEqual(await mailed(1), ['chef: Gruppe Büro · Fehler: "nas" ist nicht erreichbar, weil "switch" ausgefallen ist']);
  });

  test('nobody wants to know: quiet for the whole outage', async () => {
    for (const name of ['chef', 'carl']) only(name, ['printerAlerts']);
    quiet();
    const state = fail();
    assert.deepEqual(await mailed(0), []);
    assert.equal(state.get(dev.switch).outage.quiet, 1);
    assert.equal(state.get(dev.switch).outage.sent, undefined);
  });
});

describe('the list on the dashboard', () => {
  beforeEach(() => { for (const name of Object.keys(users)) as(name, () => setSetting('smtp', { ...getSetting('smtp'), to: '' })); });

  test('either everything somebody may see or only what is switched on', () => {
    alert('serviceDown', 'error', '"web" ist nicht erreichbar');
    alert('certs', 'warning', 'Zertifikat von "web" läuft am 1.1.2027 ab (noch 3 Tage)');
    down('nas');
    login('ben');
    login('chef');
    assert.equal(shown('chef').length, 5);
    assert.deepEqual(shown('ben').sort(), ['"web" ist nicht erreichbar', 'Neue Anmeldung als "ben" von 10.0.0.9', 'Zertifikat von "web" läuft am 1.1.2027 ab (noch 3 Tage)']);
    as('ben', () => saveChoice({ dashboard: 'chosen' }));
    assert.deepEqual(shown('ben'), []);
    as('ben', () => saveChoice({ serviceDown: true }));
    assert.deepEqual(shown('ben'), ['"web" ist nicht erreichbar']);
    as('ben', () => tell(users.ben, 'shares', 'Reisen', 'anna teilt etwas'));
    assert.equal(shown('ben').length, 2, 'what is for one person is always there');
    assert.equal(shown('ben', 1).length, 1);
  });

  test('what one person switches off or clears stays for the others', () => {
    for (const name of ['chef', 'carl']) only(name, []);
    alert('serviceDown', 'error', '"web" ist nicht erreichbar');
    assert.deepEqual([shown('chef'), shown('ben')], [[], ['"web" ist nicht erreichbar']]);
    assert.equal(alert('newDevices', 'warning', 'Neues Gerät im Netz: 10.0.0.77 (aa:bb:cc:dd:ee:ff)'), false, 'was off for everybody and nobody switched it on');
    assert.deepEqual(as('anna', () => [onDashboard('deviceDown'), onDashboard('wanDown'), onDashboard('newDevices')]), [true, true, false]);
    only('carl', ['serviceDown', 'newDevices']);
    alert('newDevices', 'warning', 'Neues Gerät im Netz: 10.0.0.77 (aa:bb:cc:dd:ee:ff)');
    assert.equal(shown('anna').length, 1);
    as('ben', () => tell(users.ben, 'shares', 'Reisen', 'anna teilt etwas'));
    as('ben', () => clearAlerts());
    assert.deepEqual([shown('ben').length, shown('carl').length], [0, 2]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM alerts WHERE user_id IS NOT NULL').get().n, 0, 'only the own ones are gone for good');
    db.prepare("INSERT INTO alerts (ts, level, source, message, kind) VALUES (?, 'ok', 'Dienst', 'später', 'serviceDown')").run(Date.now() + 5);
    assert.deepEqual(shown('ben'), ['später']);
  });

  test('a member of a group sees its devices, also without the right to the network', () => {
    const id = group('Büro', ['gast'], ['nas']);
    down('nas');
    down('router');
    assert.deepEqual(shown('gast'), ['"nas" ist nicht erreichbar']);
    as('gast', () => chooseGroups({ [id]: false }));
    assert.deepEqual(shown('gast'), []);
  });

  test('entries from before the update go by what they say', () => {
    const put = db.prepare('INSERT INTO alerts (ts, level, source, message, ref) VALUES (?, ?, ?, ?, ?)');
    const old = [
      ['Dienst', '"web" ist wieder erreichbar'], ['Dienst', 'Zertifikat von "web" ist am 1.12.2026 abgelaufen'],
      ['Proxmox', 'Node pve1 ist nicht erreichbar'], ['Proxmox', 'VM 101 (web) auf pve1 läuft nicht mehr (Status: stopped)'], ['Proxmox', 'Speicher "local" auf pve1 ist zu 93 % voll'],
      ['Internet', 'Internet weg seit 12:00 Uhr: Leitung'], ['Internet', 'Öffentliche IP-Adresse hat sich geändert: 1.2.3.4 → 1.2.3.5'],
      ['Netzwerk', '"nas" ist nicht erreichbar', `netdevice:${dev.nas}`], ['Netzwerk', '"nas" wurde neu gestartet', `netdevice:${dev.nas}`], ['Netzwerk', '"nas": Port 3 hat keine Verbindung mehr', `netdevice:${dev.nas}`],
      ['Netzwerk', '"nas": CPU-Auslastung seit 5 Minuten bei 95 % (Grenze 90 %)', `netdevice:${dev.nas}`], ['Netzwerk', '"drucker": Papierstau', `netdevice:${dev.drucker}`],
      ['Netzwerk', 'Neues Gerät im Netz: handy · 10.0.0.77 (aa:bb:cc:dd:ee:ff)'],
      ['Inventar', 'Garantie von "NAS" läuft am 1.1.2027 ab'], ['Inventar', '„Bohrer“ ist noch bei Eva, die Rückgabe war am 1.12.2026 fällig'],
      ['Anmeldung', 'Neue Anmeldung als "chef" von 10.0.0.9'], ['Nexus-Backup', 'Das Backup von Nexus läuft wieder'], ['Backup', 'Backup wieder aktuell: web'], ['Festplatte', 'sda auf pve1: wieder in Ordnung'],
    ];
    old.forEach(([source, message, ref = null], i) => put.run(i + 1, 'ok', source, message, ref));
    assert.equal(shown('chef').length, old.length - 1, 'all but new devices, which were off');
    const expect = {
      serviceDown: 1, certs: 1, proxmoxDown: 1, guestDown: 1, storageFull: 1, wanDown: 1, ipChange: 1, deviceDown: 1, deviceEvents: 2, deviceLimits: 1, printerAlerts: 1, newDevices: 1,
      warranty: 1, loans: 1, loginAlerts: 1, ownBackup: 1, backupAlerts: 1, diskHealth: 1,
    };
    for (const [kind, n] of Object.entries(expect)) {
      only('carl', [kind]);
      assert.equal(shown('carl').length, n, `${kind}: ${shown('carl')}`);
    }
  });
});

describe('the calendar', () => {
  const now = new Date(2027, 2, 4, 9, 55);
  before(() => {
    const list = db.prepare("SELECT id FROM task_lists LIMIT 1").get().id;
    db.prepare("INSERT INTO events (title, start_date, start_time, remind, created_at) VALUES ('Sommerfest', '2027-03-04', '10:00', 15, 0)").run();
    db.prepare("INSERT INTO tasks (list_id, title, due_date, due_time, remind, created_at) VALUES (?, 'Reifen wechseln', '2027-03-04', '10:00', 15, 0)").run(list);
  });
  const reminded = async (name, n) => { as(name, () => checkReminders(now)); return (await mailed(n)).map((s) => s.slice(name.length + 2)); };

  test('reminders of events and tasks, the summary and messages about events are switched on their own', async () => {
    by('anna', true, false);
    as('anna', () => setSetting('planner', { summary: false, wasteReminder: false }));
    assert.deepEqual(await reminded('anna', 2), ['Reifen wechseln', 'Sommerfest']);
    mail.mails.length = 0;
    by('ben', true, false);
    as('ben', () => { setSetting('planner', { summary: false, wasteReminder: false }); saveChoice({ eventReminders: false }); });
    assert.deepEqual(await reminded('ben', 1), ['Reifen wechseln']);
    mail.mails.length = 0;
    as('ben', () => saveChoice({ eventReminders: true, taskReminders: false }));
    assert.deepEqual(await reminded('ben', 1), ['Sommerfest'], 'switched on again before it is over');
    mail.mails.length = 0;
    assert.equal(as('chef', () => tell(users.ben, 'events', 'Planer', 'chef: Neuer Termin „Inventur“')), true);
    as('ben', () => saveChoice({ events: false }));
    assert.equal(as('chef', () => tell(users.ben, 'events', 'Planer', 'chef: Neuer Termin „Umzug“')), false);
    assert.deepEqual(await mailed(1), ['ben: chef: Neuer Termin „Inventur“']);
    assert.deepEqual(shown('ben'), ['chef: Neuer Termin „Inventur“']);
  });
});

describe('things that were handed out', () => {
  test('one message for whoever is late, and only one for somebody who hears about all of them', async () => {
    const item = () => db.prepare("INSERT INTO inventory (name) VALUES ('Bohrer')").run().lastInsertRowid;
    const lend = (user) => db.prepare("INSERT INTO inventory_loans (item_id, user_id, person, out_date, due_date, given_by) VALUES (?, ?, 'x', '2026-11-01', '2026-12-01', 'chef')").run(item(), user).lastInsertRowid;
    const reminded = (id) => db.prepare('SELECT reminded FROM inventory_loans WHERE id = ?').get(id).reminded;
    for (const name of ['chef', 'gast']) by(name, true, false);
    only('carl', []);
    const a = lend(users.gast);
    checkLoans('2026-12-10');
    assert.deepEqual(await mailed(2), ['chef: Warnung: „Bohrer“ ist noch bei x, die Rückgabe war am 1.12.2026 fällig', 'gast: Bitte gib „Bohrer“ zurück, das war am 1.12.2026 fällig']);
    assert.equal(reminded(a), 1);
    mail.mails.length = 0;
    lend(users.chef);
    lend(users.carl);
    checkLoans('2026-12-10');
    assert.deepEqual(await mailed(2), ['chef: Warnung: „Bohrer“ ist noch bei x, die Rückgabe war am 1.12.2026 fällig', 'chef: Warnung: „Bohrer“ ist noch bei x, die Rückgabe war am 1.12.2026 fällig']);
    mail.mails.length = 0;
    only('chef', []);
    as('gast', () => saveChoice({ lent: false }));
    const b = lend(users.gast);
    checkLoans('2026-12-10');
    assert.deepEqual(await mailed(0), []);
    assert.equal(reminded(b), 0, 'nobody was told');
  });
});
