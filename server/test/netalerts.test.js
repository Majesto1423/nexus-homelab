// Outages behind outages: when a switch goes down, only the switch is reported, not everything plugged into it.
// db.js opens its database on import, so the data folder is set to an empty temporary one before anything is loaded.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, beforeEach, describe, test } from 'node:test';
import { tempDir } from './helpers.js';

process.env.DATA_DIR = tempDir();
after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

const { db } = await import('../src/db.js');
const { evaluate, outageCauses, reportOutages } = await import('../src/netalerts.js');

const link = (a, b) => ({ a, b });
const states = (o) => new Map(Object.entries(o));

describe('which outage is the cause (outageCauses)', () => {
  // internet – router – switch – nas, drucker
  const lan = [link('inet', 'dev:1'), link('dev:1', 'dev:2'), link('dev:2', 'dev:3'), link('dev:2', 'dev:4')];

  test('a switch goes down: only the switch is the cause', () => {
    const r = outageCauses(lan, states({ inet: 'up', 'dev:1': 'up', 'dev:2': 'down', 'dev:3': 'down', 'dev:4': 'down' }), ['dev:2', 'dev:3', 'dev:4']);
    assert.deepEqual(r.get('dev:2'), { cause: true });
    assert.deepEqual(r.get('dev:3'), { behind: ['dev:2'] });
    assert.deepEqual(r.get('dev:4'), { behind: ['dev:2'] });
  });

  test('a device on its own is reported', () => {
    const r = outageCauses(lan, states({ 'dev:1': 'up', 'dev:3': 'down' }), ['dev:3']);
    assert.deepEqual(r.get('dev:3'), { cause: true });
  });

  test('a device without links is reported', () => {
    const r = outageCauses(lan, states({ 'dev:1': 'up', 'dev:9': 'down' }), ['dev:9']);
    assert.deepEqual(r.get('dev:9'), { cause: true });
  });

  test('a switch that missed one check may be going down: wait', () => {
    const r = outageCauses(lan, states({ 'dev:1': 'up', 'dev:2': 'suspect', 'dev:3': 'down' }), ['dev:3']);
    assert.deepEqual(r.get('dev:3'), { wait: true });
  });

  test('an unwatched switch passes on what reaches it', () => {
    const r = outageCauses(lan, states({ 'dev:1': 'up', 'dev:2': 'open', 'dev:3': 'down', 'dev:4': 'down' }), ['dev:3', 'dev:4']);
    assert.deepEqual(r.get('dev:3'), { cause: true });
    assert.deepEqual(r.get('dev:4'), { cause: true });
  });

  test('a second way that still works makes it a cause', () => {
    const r = outageCauses([...lan, link('dev:1', 'dev:5'), link('dev:5', 'dev:3')],
      states({ 'dev:1': 'up', 'dev:2': 'down', 'dev:3': 'down', 'dev:5': 'up' }), ['dev:2', 'dev:3']);
    assert.deepEqual(r.get('dev:2'), { cause: true });
    assert.deepEqual(r.get('dev:3'), { cause: true });
  });

  test('a chain: everything behind the first one is behind it', () => {
    const chain = [link('inet', 'dev:1'), link('dev:1', 'dev:2'), link('dev:2', 'dev:3'), link('dev:3', 'dev:4')];
    const r = outageCauses(chain, states({ 'dev:1': 'up', 'dev:2': 'down', 'dev:3': 'down', 'dev:4': 'down' }), ['dev:2', 'dev:3', 'dev:4']);
    assert.deepEqual(r.get('dev:2'), { cause: true });
    assert.deepEqual(r.get('dev:3'), { behind: ['dev:2'] });
    assert.deepEqual(r.get('dev:4'), { behind: ['dev:2'] });
  });

  test('nothing answers at all: what is nearest to the internet is the cause', () => {
    const r = outageCauses(lan, states({ inet: 'open', 'dev:1': 'down', 'dev:2': 'down', 'dev:3': 'down' }), ['dev:1', 'dev:2', 'dev:3']);
    assert.deepEqual(r.get('dev:1'), { cause: true });
    assert.deepEqual(r.get('dev:2'), { behind: ['dev:1'] });
    assert.deepEqual(r.get('dev:3'), { behind: ['dev:1'] });
  });

  test('a second network plan with its own internet: its router is the cause there', () => {
    // home: inet:1 – dev:1 (up); parents: inet:2 – dev:5 – dev:6, nothing of it answers
    const two = [link('inet:1', 'dev:1'), link('inet:2', 'dev:5'), link('dev:5', 'dev:6')];
    const r = outageCauses(two, states({ 'inet:1': 'up', 'dev:1': 'up', 'dev:5': 'down', 'dev:6': 'down' }), ['dev:5', 'dev:6']);
    assert.deepEqual(r.get('dev:5'), { cause: true });
    assert.deepEqual(r.get('dev:6'), { behind: ['dev:5'] });
    // joined by a VPN: the far router borders on what still answers
    const vpn = outageCauses([...two, link('dev:1', 'dev:5')], states({ 'inet:1': 'up', 'dev:1': 'up', 'dev:5': 'down', 'dev:6': 'down' }), ['dev:5', 'dev:6']);
    assert.deepEqual(vpn.get('dev:5'), { cause: true });
    assert.deepEqual(vpn.get('dev:6'), { behind: ['dev:5'] });
  });

  test('nothing answers and no way to the internet: every one is reported', () => {
    const r = outageCauses([link('dev:7', 'dev:8')], states({ 'dev:7': 'down', 'dev:8': 'down' }), ['dev:7', 'dev:8']);
    assert.deepEqual(r.get('dev:7'), { cause: true });
    assert.deepEqual(r.get('dev:8'), { cause: true });
  });

  test('guests of an offline Proxmox node are behind it', () => {
    const r = outageCauses([link('dev:1', 'pve:pve1'), link('pve:pve1', 'dev:6')], states({ 'dev:1': 'up', 'pve:pve1': 'down', 'dev:6': 'down' }), ['dev:6']);
    assert.deepEqual(r.get('dev:6'), { behind: ['pve:pve1'] });
  });
});

describe('reporting after a round (evaluate + reportOutages)', () => {
  const T = 1_800_000_000_000;
  const MIN = 60000;
  let rows;
  const plan = {
    nodes: [{ key: 'inet', status: 'up' }, ...[1, 2, 3, 4].map((id) => ({ key: `dev:${id}`, type: 'device' }))],
    links: [link('inet', 'dev:1'), link('dev:1', 'dev:2'), link('dev:2', 'dev:3'), link('dev:2', 'dev:4')],
  };
  const device = (id, hostname) => ({ id, hostname, ip: `10.0.0.${id}`, monitor: 'ping', status: 'up', notify: 1, last_check: T - MIN, alert_state: null });
  const alerts = () => db.prepare('SELECT level, message FROM alerts ORDER BY id').all();
  // one check of a device: what evaluate decides is stored like netmon.js does
  const check = (id, status, now) => {
    const d = rows.find((x) => x.id === id);
    const state = evaluate(d, { status }, now);
    Object.assign(d, { status, last_check: now, alert_state: JSON.stringify(state) });
  };
  const round = (now, missed = () => false) => {
    for (const [id, state] of reportOutages(rows, plan, { now, missed })) rows.find((x) => x.id === id).alert_state = JSON.stringify(state);
  };

  beforeEach(() => {
    db.prepare('DELETE FROM alerts').run();
    rows = [device(1, 'router'), device(2, 'switch'), device(3, 'nas'), device(4, 'drucker')];
  });

  test('a switch goes down with everything behind it: one message', () => {
    for (const id of [2, 3, 4]) check(id, 'down', T);
    assert.deepEqual(alerts(), []);
    round(T);
    assert.deepEqual(alerts(), [{ level: 'error', message: '"switch" ist nicht erreichbar (dahinter ebenfalls: nas, drucker)' }]);
    round(T + MIN);
    assert.equal(alerts().length, 1, 'no second message');

    // back again: only the switch says so
    for (const id of [3, 2, 4]) check(id, 'up', T + 5 * MIN);
    assert.deepEqual(alerts().slice(1), [{ level: 'ok', message: '"switch" ist wieder erreichbar' }]);
  });

  test('a device on its own is reported as before', () => {
    check(3, 'down', T);
    round(T);
    check(3, 'up', T + MIN);
    assert.deepEqual(alerts(), [
      { level: 'error', message: '"nas" ist nicht erreichbar' },
      { level: 'ok', message: '"nas" ist wieder erreichbar' },
    ]);
  });

  test('the switch only missed one check yet: the device waits for it', () => {
    check(3, 'down', T);
    round(T, (id) => id === 2);
    assert.deepEqual(alerts(), []);
    check(2, 'down', T + MIN);
    round(T + MIN);
    assert.deepEqual(alerts(), [{ level: 'error', message: '"switch" ist nicht erreichbar (dahinter ebenfalls: nas)' }]);
  });

  test('the switch only had a hiccup: the device is reported one round later', () => {
    check(3, 'down', T);
    round(T, (id) => id === 2);
    round(T + MIN);
    assert.deepEqual(alerts(), [{ level: 'error', message: '"nas" ist nicht erreichbar' }]);
  });

  test('the switch is back but the device behind it is not: it is reported after its next check', () => {
    for (const id of [2, 3]) check(id, 'down', T);
    round(T);
    check(2, 'up', T + MIN);
    round(T + MIN);
    assert.equal(alerts().length, 2, 'switch down, switch back');
    check(3, 'down', T + 2 * MIN);
    round(T + 2 * MIN);
    assert.deepEqual(alerts().at(-1), { level: 'error', message: '"nas" ist nicht erreichbar' });
  });

  test('a device that is back before its next check after the switch stays quiet', () => {
    for (const id of [2, 3]) check(id, 'down', T);
    round(T);
    check(2, 'up', T + MIN);
    round(T + MIN);
    check(3, 'up', T + 2 * MIN);
    round(T + 2 * MIN);
    assert.deepEqual(alerts().map((a) => a.message), ['"switch" ist nicht erreichbar (dahinter ebenfalls: nas)', '"switch" ist wieder erreichbar']);
  });

  test('without a plan every outage is reported', () => {
    for (const id of [2, 3]) check(id, 'down', T);
    for (const [id, state] of reportOutages(rows, null, { now: T })) rows.find((x) => x.id === id).alert_state = JSON.stringify(state);
    assert.deepEqual(alerts().map((a) => a.message), ['"switch" ist nicht erreichbar', '"nas" ist nicht erreichbar']);
  });

  test('a device that may be off takes what is behind it along, without a word', () => {
    rows[1].may_be_off = 1;
    for (const id of [2, 3]) check(id, 'down', T);
    round(T);
    assert.deepEqual(alerts(), []);
    assert.deepEqual(JSON.parse(rows[2].alert_state).outage.behind, [{ key: 'dev:2', name: 'switch' }]);
  });

  test('the first check of a new device reports nothing, also not when it comes up', () => {
    rows[2].status = 'unknown';
    check(3, 'down', T);
    round(T);
    check(3, 'up', T + MIN);
    assert.deepEqual(alerts(), []);
  });

  test('an outage from before this version still gets its "wieder erreichbar"', () => {
    rows[2].status = 'down';
    check(3, 'up', T);
    assert.deepEqual(alerts(), [{ level: 'ok', message: '"nas" ist wieder erreichbar' }]);
  });
});
