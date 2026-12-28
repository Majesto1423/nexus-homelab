// db.js opens its database on import, so the data folder is set before anything is loaded.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { mailServer, tempDir } from './helpers.js';

process.env.DATA_DIR = tempDir();
const { IMAGES_DIR, setSetting } = await import('../src/db.js');
const { sendMail } = await import('../src/mailer.js');

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x0d, 0x0a, 0x2e, 0x0d, 0x0a, 0xff, 0xd9]);
const NAME = `${'ab12'.repeat(6)}.jpg`;
const FILE = path.join(IMAGES_DIR, NAME);
let mail;

before(async () => { mail = await mailServer(); });
after(async () => { await mail?.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });
beforeEach(() => {
  mail.mails.length = 0;
  fs.writeFileSync(FILE, JPG);
  setSetting('branding', { name: 'Muster & "Söhne"', signature: `/api/images/${NAME}`, signatureWidth: 240 });
});

async function sent(text) {
  await sendMail('[Nexus] Prüfung', text, { ...mail.settings, to: 'anna@example.org' });
  return (await mail.wait(1))[0];
}
/** what a mail program shows of it */
const shown = (html) => html.slice(html.indexOf('<div'), html.indexOf('<br><br>\n<img')).replace(/^<div[^>]*>\n|\n$/g, '');

test('the picture is part of the e-mail and stands below the text', async () => {
  const m = await sent('Hallo');
  assert.equal(m.subject, '[Muster & "Söhne"] Prüfung');
  assert.equal(m.text, 'Hallo');
  assert.equal(shown(m.html), 'Hallo');
  assert.equal(m.images.length, 1);
  const [picture] = m.images;
  assert.match(picture.type, /^image\/jpeg/);
  assert.match(picture.disposition, /^inline; filename=signatur\.jpg/);
  assert.ok(picture.data.equals(JPG));
  assert.ok(m.html.includes(`<img src="cid:${picture.cid}" alt="Muster &amp; &quot;Söhne&quot;" width="240" style="display: block; width: 240px; max-width: 100%;`), m.html);
});

test('lines and indents look the same as in the plain text', async () => {
  const text = 'Dahinter angeschlossen: 2 Geräte\n- switch (Switch)\n    - nas, Port 3\n\nDatenverkehr';
  const m = await sent(text);
  assert.equal(m.text, text);
  assert.equal(shown(m.html), 'Dahinter angeschlossen: 2 Geräte<br>\n- switch (Switch)<br>\n&nbsp;&nbsp;&nbsp; - nas, Port 3<br>\n<br>\nDatenverkehr');
});

test('a name with HTML in it stays text', async () => {
  const text = 'Termin „<img src=x onerror="alert(1)">“ & </div><script>';
  const m = await sent(text);
  assert.equal(m.text, text);
  assert.equal(shown(m.html), 'Termin „&lt;img src=x onerror=&quot;alert(1)&quot;&gt;“ &amp; &lt;/div&gt;&lt;script&gt;');
});

test('addresses can be clicked, and nothing gets out of them', async () => {
  const link = (url) => `<a href="${url}">${url}</a>`;
  for (const [text, html] of [
    ['https://nexus.example.org/invite#aB-_', link('https://nexus.example.org/invite#aB-_')],
    ['Siehe https://a.example/x?b=1&c=2.', `Siehe ${link('https://a.example/x?b=1&amp;c=2')}.`],
    ['„http://a.example“ (http://b.example), http://c.example!', `„${link('http://a.example')}“ (${link('http://b.example')}), ${link('http://c.example')}!`],
    ['https://a.example/"onclick="alert(1)', `${link('https://a.example/')}&quot;onclick=&quot;alert(1)`],
    ['javascript:alert(1) https:// http://...', 'javascript:alert(1) https:// http://...'],
  ]) {
    mail.mails.length = 0;
    assert.equal(shown((await sent(text)).html), html);
  }
});

test('without the file the e-mail goes out as plain text', async () => {
  fs.rmSync(FILE);
  const m = await sent('Router ist nicht erreichbar');
  assert.deepEqual([m.text, m.html, m.images], ['Router ist nicht erreichbar', undefined, []]);
});
