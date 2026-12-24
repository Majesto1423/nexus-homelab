import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.TZ = 'Europe/Berlin';
const { calendarItems, parseCalendar } = await import('../src/ical.js');

const cal = (...events) => parseCalendar(['BEGIN:VCALENDAR', 'X-WR-CALNAME:Arbeit\\, Team', ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n'));
const show = (c, from, to) => calendarItems(c, from, to).map((i) => [i.date, i.time, i.end_date, i.end_time].map((x) => x ?? '-').join(' '));
const days = (rule, start, from, to) => calendarItems(cal([`DTSTART;VALUE=DATE:${start}`, `RRULE:${rule}`, 'SUMMARY:x', 'UID:1']), from, to).map((i) => i.date);

test('names, folded lines and escaped characters', () => {
  const c = cal(['UID:1', 'SUMMARY:Besprechung\\, groß', 'LOCATION:Raum 1\\nHinterhaus', 'DESCRIPTION:Eine lange', '  Zeile', 'DTSTART:20261224T090000Z', 'DTEND:20261224T100000Z']);
  assert.equal(c.name, 'Arbeit, Team');
  const [i] = calendarItems(c, '2026-12-24', '2026-12-24');
  assert.deepEqual([i.title, i.place, i.notes, i.time, i.end_time], ['Besprechung, groß', 'Raum 1\nHinterhaus', 'Eine lange Zeile', '10:00', '11:00']);
  assert.equal(parseCalendar('<html>Anmelden</html>'), null);
  assert.equal(parseCalendar('\uFEFFBEGIN:VCALENDAR\nEND:VCALENDAR').events.length, 0, 'some write a byte order mark first');
});

test('time zones: UTC, names, Windows names, unknown ones and the change of the clock', () => {
  const at = (start) => show(cal(['UID:1', `DTSTART${start}`]), '2026-01-01', '2026-12-31')[0].slice(0, 16);
  assert.equal(at(':20260701T100000Z'), '2026-07-01 12:00');
  assert.equal(at(';TZID=America/New_York:20260701T180000'), '2026-07-02 00:00');
  assert.equal(at(';TZID="W. Europe Standard Time":20260701T180000'), '2026-07-01 18:00');
  assert.equal(at(';TZID=/mozilla.org/2005/Europe/London:20260701T180000'), '2026-07-01 19:00');
  assert.equal(at(':20260701T180000'), '2026-07-01 18:00');
  const own = parseCalendar(['BEGIN:VCALENDAR', 'BEGIN:VTIMEZONE', 'TZID:Meine Zone', 'BEGIN:STANDARD', 'TZOFFSETTO:+0500', 'END:STANDARD', 'END:VTIMEZONE', 'BEGIN:VEVENT', 'DTSTART;TZID=Meine Zone:20260701T180000', 'END:VEVENT', 'END:VCALENDAR'].join('\n'));
  assert.equal(show(own, '2026-07-01', '2026-07-01')[0].slice(0, 16), '2026-07-01 15:00');
  // weekly at 9 in New York: the clocks change on different days, so it is an hour earlier here in between
  const c = cal(['UID:1', 'DTSTART;TZID=America/New_York:20260302T090000', 'DURATION:PT30M', 'RRULE:FREQ=WEEKLY;COUNT=5']);
  assert.deepEqual(show(c, '2026-03-01', '2026-04-30'), ['2026-03-02 15:00 - 15:30', '2026-03-09 14:00 - 14:30', '2026-03-16 14:00 - 14:30', '2026-03-23 14:00 - 14:30', '2026-03-30 15:00 - 15:30']);
});

test('length: all day, several days, until midnight, overnight', () => {
  const one = (...lines) => show(cal(['UID:1', ...lines]), '2026-12-01', '2026-12-31');
  assert.deepEqual(one('DTSTART;VALUE=DATE:20261224', 'DTEND;VALUE=DATE:20261227'), ['2026-12-24 - 2026-12-26 -']);
  assert.deepEqual(one('DTSTART;VALUE=DATE:20261224'), ['2026-12-24 - - -']);
  assert.deepEqual(one('DTSTART:20261224T200000', 'DTEND:20261225T000000'), ['2026-12-24 20:00 - 00:00']);
  assert.deepEqual(one('DTSTART:20261224T200000', 'DTEND:20261225T020000'), ['2026-12-24 20:00 2026-12-25 02:00']);
  assert.deepEqual(one('DTSTART:20261224T200000'), ['2026-12-24 20:00 - -']);
  const long = cal(['UID:1', 'DTSTART;VALUE=DATE:20261220', 'DTEND;VALUE=DATE:20270105']);
  assert.equal(show(long, '2026-12-31', '2026-12-31').length, 1, 'running events count as well');
  assert.equal(show(long, '2027-01-05', '2027-01-05').length, 0);
});

test('repetitions', () => {
  assert.deepEqual(days('FREQ=DAILY;INTERVAL=3;COUNT=3', '20261201', '2026-12-01', '2026-12-31'), ['2026-12-01', '2026-12-04', '2026-12-07']);
  assert.deepEqual(days('FREQ=DAILY', '20100101', '2026-12-24', '2026-12-26'), ['2026-12-24', '2026-12-25', '2026-12-26']);
  assert.deepEqual(days('FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2;UNTIL=20261220', '20261202', '2026-12-01', '2026-12-31'), ['2026-12-02', '2026-12-14', '2026-12-16']);
  assert.deepEqual(days('FREQ=MONTHLY', '20260131', '2026-01-01', '2026-06-30'), ['2026-01-31', '2026-03-31', '2026-05-31']);
  assert.deepEqual(days('FREQ=MONTHLY;BYDAY=-1FR', '20260130', '2026-01-01', '2026-03-31'), ['2026-01-30', '2026-02-27', '2026-03-27']);
  assert.deepEqual(days('FREQ=MONTHLY;BYDAY=2TU', '20260113', '2026-01-01', '2026-03-31'), ['2026-01-13', '2026-02-10', '2026-03-10']);
  assert.deepEqual(days('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '20260130', '2026-01-01', '2026-03-31'), ['2026-01-30', '2026-02-27', '2026-03-31']);
  assert.deepEqual(days('FREQ=MONTHLY;BYMONTHDAY=-1', '20260131', '2026-01-01', '2026-03-31'), ['2026-01-31', '2026-02-28', '2026-03-31']);
  assert.deepEqual(days('FREQ=YEARLY', '19920229', '2027-01-01', '2032-12-31'), ['2028-02-29', '2032-02-29']);
  assert.deepEqual(days('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', '20251127', '2026-01-01', '2027-12-31'), ['2026-11-26', '2027-11-25']);
  assert.deepEqual(days('FREQ=YEARLY;BYDAY=1MO', '20260105', '2026-01-01', '2027-12-31'), ['2026-01-05', '2027-01-04']);
  assert.deepEqual(days('FREQ=HOURLY', '20261224', '2026-12-01', '2026-12-31'), ['2026-12-24'], 'what is not understood is shown once');
});

test('left out, moved and cancelled dates of a series', () => {
  const c = cal(
    ['UID:a', 'DTSTART;TZID=Europe/Berlin:20261201T090000', 'DTEND;TZID=Europe/Berlin:20261201T100000', 'RRULE:FREQ=DAILY;UNTIL=20261205T080000Z', 'EXDATE;TZID=Europe/Berlin:20261202T090000', 'SUMMARY:Runde'],
    ['UID:a', 'RECURRENCE-ID;TZID=Europe/Berlin:20261203T090000', 'DTSTART;TZID=Europe/Berlin:20261203T140000', 'DTEND;TZID=Europe/Berlin:20261203T150000', 'SUMMARY:Runde verschoben'],
    ['UID:a', 'RECURRENCE-ID;TZID=Europe/Berlin:20261204T090000', 'DTSTART;TZID=Europe/Berlin:20261204T090000', 'STATUS:CANCELLED'],
  );
  assert.deepEqual(show(c, '2026-12-01', '2026-12-31'), ['2026-12-01 09:00 - 10:00', '2026-12-03 14:00 - 15:00', '2026-12-05 09:00 - 10:00']);
});

test('strange input takes no time', () => {
  const quick = (name, max, f) => { const start = Date.now(); f(); assert.ok(Date.now() - start < max, `${name}: ${Date.now() - start} ms`); };
  const look = (c) => calendarItems(c, '2026-11-30', '2027-01-10');
  const each = (n, f) => cal(...Array.from({ length: n }, (_, i) => [`UID:${i}`, ...f(i)]));
  const long = (part) => look(parseCalendar(`BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20261224T100000\n${part}\nEND:VEVENT\nEND:VCALENDAR`));
  quick('never closed', 1000, () => parseCalendar(`BEGIN:VCALENDAR\n${'BEGIN:VEVENT\n'.repeat(50000)}`));
  quick('quotes', 1000, () => parseCalendar(`BEGIN:VCALENDAR\nX${';a="'.repeat(200000)}`));
  for (const part of ['\n', 'A:\n', 'RDATE:\n', '\n x', `X${';'.repeat(99)}\n`]) quick(JSON.stringify(part.slice(0, 9)), 1500, () => long(part.repeat(2000000 / part.length)));
  quick('dates', 1500, () => long(`RDATE;TZID=America/New_York:${'20261224T100000,'.repeat(200000)}`));
  quick('days', 1500, () => long(`RRULE:FREQ=MONTHLY;BYDAY=${'MO,'.repeat(300000)}`));
  quick('days that never come', 1500, () => days('FREQ=MONTHLY;BYMONTH=2;BYMONTHDAY=30', '20260101', '2026-01-01', '2026-12-31'));
  quick('many that never come', 1500, () => look(each(3000, () => ['DTSTART;VALUE=DATE:19700101', 'RRULE:FREQ=DAILY;COUNT=99999;BYMONTH=2;BYMONTHDAY=30'])));
  quick('from the year 1000', 1500, () => look(each(300, () => ['DTSTART;TZID=Europe/Berlin:10000101T100000', 'RRULE:FREQ=YEARLY;BYDAY=1MO;COUNT=999999'])));
  quick('every day', 1500, () => assert.equal(look(each(9000, () => ['DTSTART;TZID=America/New_York:20260101T100000', 'RRULE:FREQ=DAILY'])).length, 5000));
  quick('all moved', 1500, () => look(cal(...Array.from({ length: 10000 }, (_, i) => ['UID:a', 'DTSTART:20200101T100000', i % 2 ? 'RRULE:FREQ=DAILY' : `RECURRENCE-ID:202001${String(1 + (i % 28)).padStart(2, '0')}T10${String(i % 60).padStart(2, '0')}00`]))));
  quick('zones', 2000, () => long(Array.from({ length: 50000 }, (_, i) => `RDATE;TZID=${[...'america/new_york'].map((c, k) => (i >> k & 1 ? c.toUpperCase() : c)).join('')}:20261224T100000`).join('\n')));
});
