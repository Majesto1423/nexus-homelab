import path from 'node:path';
import nodemailer from 'nodemailer';
import { brandName, mailSignature } from './brand.js';
import { currentUser, getSetting } from './db.js';
import { escapeHtml } from './html.js';
import { HttpError, networkError } from './util.js';

export const SMTP_DEFAULTS = { host: '', port: 587, secure: false, user: '', pass: '', from: '', to: '' };

/** one only: a list would let an account write to strangers */
export function mailAddress(value) {
  const to = String(value ?? '').trim();
  if (to && (to.length > 254 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>".]+$/.test(to))) throw new HttpError(400, 'Das ist keine gültige E-Mail-Adresse');
  return to;
}
export const mailReady = () => Boolean(getSetting('smtp', SMTP_DEFAULTS).host);

const LINK = /(https?:\/\/[^\s<>"„“]*[^\s<>"„“.,;:!?)\]])/;
const htmlOf = (text) => text.split(LINK).map((part, i) => (i % 2 ? `<a href="${escapeHtml(part)}">${escapeHtml(part)}</a>` : escapeHtml(part))).join('')
  .replace(/ {2,}/g, (s) => `${'&nbsp;'.repeat(s.length - 1)} `).replace(/\r?\n/g, '<br>\n');

/** Only HTML can show a picture. Outlook takes its size from the attribute, the others from the style. */
function withSignature(text) {
  const picture = mailSignature();
  if (!picture) return { text };
  const { name, width, content } = picture;
  const cid = `${name}@nexus`;
  return {
    text,
    html: `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
<div style="font-family: Arial, Helvetica, sans-serif; font-size: 15px; line-height: 1.5; word-break: break-word">
${htmlOf(text)}
<br><br>
<img src="cid:${cid}" alt="${escapeHtml(brandName())}" width="${width}" style="display: block; width: ${width}px; max-width: 100%; height: auto; border: 0">
</div>
</body></html>`,
    attachments: [{ cid, filename: `signatur${path.extname(name)}`, content }],
  };
}

export async function sendMail(subject, text, override) {
  const s = override || getSetting('smtp', SMTP_DEFAULTS);
  if (!s.host || !s.to) throw new HttpError(400, 'SMTP-Server und Empfänger müssen eingetragen sein');
  const transport = nodemailer.createTransport({
    host: s.host,
    port: Number(s.port) || 587,
    secure: Boolean(s.secure),
    auth: s.user ? { user: s.user, pass: s.pass } : undefined,
    connectionTimeout: 10000,
  });
  try {
    await transport.sendMail({ from: s.from || s.user, to: s.to, subject: subject.replace('[Nexus]', () => `[${brandName()}]`), ...withSignature(text) });
  } catch (e) { throw new HttpError(502, failure(e)); }
}

function failure(e) {
  const said = e.response ? ` (${String(e.response).replace(/\s+/g, ' ').slice(0, 160)})` : '';
  if (e.code === 'EAUTH') return `Der Mailserver lehnt Benutzername oder Passwort ab${said}`;
  if (e.command === 'RCPT TO') return `Der Mailserver nimmt den Empfänger nicht an${said}`;
  if (e.command === 'MAIL FROM') return `Der Mailserver nimmt den Absender nicht an${said}`;
  if (e.command === 'API') return 'Absender oder Empfänger ist keine gültige E-Mail-Adresse';
  if (e.code === 'EPROTOCOL') return 'Unter dieser Adresse und diesem Port antwortet kein Mailserver';
  if (/SSL routines/.test(e.message)) return 'Port und Verschlüsselung passen nicht zusammen: „SSL/TLS direkt“ gehört zu Port 465, nicht zu 587';
  if (/certificate/i.test(e.message)) return 'Das Zertifikat des Mailservers ist ungültig oder gilt für einen anderen Namen';
  if (e.code === 'ETIMEDOUT') return 'Der Mailserver antwortet nicht. Stimmen Adresse, Port und „SSL/TLS direkt“?';
  // the code of the system is only left in the text
  const code = /\bE[A-Z_]{4,}\b/.exec(e.message)?.[0];
  return `Der Mailserver ist nicht erreichbar: ${networkError({ code, message: e.message })}${said}`;
}

// One a minute without admin rights, otherwise an account could flood strangers through this mail server.
const tested = new Map();
export async function testMessage(send) {
  const { id, admin } = currentUser();
  const wait = admin ? 0 : Math.ceil(((tested.get(id) || 0) + 60000 - Date.now()) / 1000);
  if (wait > 0) throw new HttpError(429, `Nur eine Testnachricht pro Minute. Die nächste geht in ${wait} ${wait === 1 ? 'Sekunde' : 'Sekunden'}.`);
  tested.set(id, Date.now());
  const failed = [];
  try { await send(failed); } catch (e) { tested.delete(id); throw e; }
  if (failed.length) throw new HttpError(502, failed.map((e) => e.message).join(' · '));
}
