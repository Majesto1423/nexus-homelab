import nodemailer from 'nodemailer';
import { getSetting } from './db.js';
import { HttpError, networkError } from './util.js';

export const SMTP_DEFAULTS = { host: '', port: 587, secure: false, user: '', pass: '', from: '', to: '' };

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
    await transport.sendMail({ from: s.from || s.user, to: s.to, subject, text });
  } catch (e) { throw new HttpError(502, failure(e)); }
}

// nodemailer reports in English, a wrong port even with the text of the TLS library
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
