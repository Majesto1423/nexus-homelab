// The colour wheel of the drawing editor (web/src/draw/color.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hexToHsv, hsvToHex, parseHex, wheelColor, wheelPoint } from '../../web/src/draw/color.js';

test('every colour survives the way to the wheel and back', () => {
  for (let n = 0; n <= 0xffffff; n += 251) {
    const hex = `#${n.toString(16).padStart(6, '0')}`;
    const hsv = hexToHsv(hex);
    assert.equal(hsvToHex(hsv), hex);
    const { x, y } = wheelPoint(hsv);
    // almost grey colours lie so close to the middle that a pointer there means grey
    if (hsv.s >= 0.05) assert.equal(hsvToHex({ ...hsv, ...wheelColor(x, y) }), hex);
  }
});

test('the wheel starts with red at the top and goes on clockwise', () => {
  const hex = (x, y) => hsvToHex({ h: 0, v: 1, ...wheelColor(x, y) });
  assert.equal(hex(0, -1), '#ff0000');
  assert.equal(hex(Math.sin(Math.PI * 2 / 3), -Math.cos(Math.PI * 2 / 3)), '#00ff00');
  assert.equal(hex(-Math.sin(Math.PI * 2 / 3), -Math.cos(Math.PI * 2 / 3)), '#0000ff');
  assert.equal(hex(0, 1), '#00ffff');
  assert.equal(hex(0, 7), '#00ffff', 'beyond the edge the colour on the edge counts');
  assert.equal(hex(0.01, -0.02), '#ffffff', 'the middle is white');
});

test('the middle keeps the hue, so that grey can become colourful again', () => {
  assert.deepEqual({ h: 210, s: 1, v: 1, ...wheelColor(0, 0) }, { h: 210, s: 0, v: 1 });
});

test('colour codes', () => {
  assert.equal(parseHex(' 1E4F8B '), '#1e4f8b');
  assert.equal(parseHex('#abc'), '#aabbcc');
  for (const bad of ['', '#', 'rot', '#12345', '#1234567', null, undefined]) assert.equal(parseHex(bad), null);
});
