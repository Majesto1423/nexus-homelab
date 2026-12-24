import crypto from 'node:crypto';
import express from 'express';
import { allUsers, db, dropPersonal, getSetting, runAs, setSetting } from '../db.js';
import { EXTRA_AREAS, accountChanged, adminOnly } from '../access.js';
import { record, rightsChanged } from '../audit.js';
import { newInvite, validateCredentials } from '../auth.js';
import { SMTP_DEFAULTS, mailAddress, mailReady, sendMail } from '../mailer.js';
import { MODULES } from '../modules.js';
import { hashPassword } from '../passwords.js';
import { HttpError, ah, trimSlashes } from '../util.js';

export const usersRouter = express.Router();
usersRouter.use('/users', adminOnly);

const AREAS = [...MODULES, ...EXTRA_AREAS];
const cleanPerms = (input) => {
  const out = {};
  for (const id of AREAS) if (['view', 'edit'].includes(input?.[id])) out[id] = input[id];
  return out;
};

const mailOf = (user) => runAs(user, () => getSetting('smtp', SMTP_DEFAULTS).to || '');
const setMail = (id, to) => runAs(id, () => setSetting('smtp', { ...getSetting('smtp', SMTP_DEFAULTS), to }));

const ROWS = `SELECT u.id, u.username, u.is_admin, u.permissions, u.created_at, u.joined_at, u.invite_expires, u.totp_secret IS NOT NULL AS twofactor,
  (SELECT MAX(last_seen) FROM sessions s WHERE s.user_id = u.id) AS last_seen,
  (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires > @now) AS sessions
  FROM users u`;
function shape(row, me) {
  let perms = {};
  try { perms = JSON.parse(row.permissions || '{}') || {}; } catch {}
  return {
    id: row.id, username: row.username, admin: Boolean(row.is_admin), perms: cleanPerms(perms), created_at: row.created_at,
    twofactor: Boolean(row.twofactor), last_seen: row.last_seen, sessions: row.sessions, me: row.id === me,
    email: mailOf(row.id), joined: Boolean(row.joined_at), invited: row.invite_expires || null,
  };
}
const answer = (req) => ({ users: list(req.user.id), areas: AREAS, mail: mailReady() });
const list = (me) => db.prepare(`${ROWS} ORDER BY u.username COLLATE NOCASE`).all({ now: Date.now() }).map((r) => shape(r, me));

function find(id) {
  const user = allUsers().find((u) => u.id === Number(id));
  if (!user) throw new HttpError(404, 'Benutzer nicht gefunden');
  return user;
}

function checkName(name, exceptId = 0) {
  const username = String(name || '').trim();
  if (username.length < 3) throw new HttpError(400, 'Benutzername muss mindestens 3 Zeichen haben');
  if (username.length > 60) throw new HttpError(400, 'Der Benutzername ist zu lang');
  if (allUsers().some((u) => u.id !== exceptId && u.username.toLowerCase() === username.toLowerCase())) throw new HttpError(409, 'Diesen Benutzernamen gibt es schon');
  return username;
}

const otherAdmin = (id) => allUsers().some((u) => u.admin && u.id !== id);

// only the browser of the admin knows the address people open Nexus with
function originOf(value) {
  const url = trimSlashes(String(value || '').trim());
  if (!/^https?:\/\/[^\s/?#@]+$/i.test(url)) throw new HttpError(400, 'Die Adresse von Nexus für den Link fehlt');
  return url;
}

// The token is behind a #, so it does not end up in the log of a proxy. The admin gets the link too, in case the mail
// did not go out.
async function invite(req, id, origin) {
  const user = find(id);
  const email = mailOf(user);
  const { token, expires } = newInvite(user.id);
  const link = `${origin}/invite#${token}`;
  const until = new Date(expires).toLocaleString('de-DE', { dateStyle: 'long', timeStyle: 'short' });
  let error = null;
  if (!mailReady()) error = 'Es ist noch kein Mailserver eingerichtet (Einstellungen → E-Mail)';
  else {
    try {
      await sendMail('Einladung zu Nexus', [
        `Hallo ${user.username},`,
        `${req.user.username} hat für dich ein Konto in Nexus angelegt. Über diesen Link legst du dein Passwort fest und bist danach angemeldet:`,
        link,
        `Dein Benutzername: ${user.username}\nDer Link gilt bis ${until} Uhr und funktioniert nur einmal.`,
        'Wenn du damit nichts anfangen kannst, lösche diese E-Mail einfach. Ohne den Link passiert nichts.',
      ].join('\n\n'), { ...getSetting('smtp', SMTP_DEFAULTS), to: email });
    } catch (e) { error = e.message; }
  }
  return { username: user.username, email, link, expires, error };
}

usersRouter.get('/users', (req, res) => res.json(answer(req)));

usersRouter.post('/users', ah(async (req, res) => {
  const b = req.body || {};
  checkName(b.username);
  const email = mailAddress(b.email);
  const origin = b.invite ? originOf(b.url) : null;
  if (b.invite && !email) throw new HttpError(400, 'Für eine Einladung fehlt die E-Mail-Adresse');
  // nobody knows this password: whoever is invited chooses their own
  const password = b.invite ? crypto.randomBytes(24).toString('base64url') : b.password;
  validateCredentials({ username: String(b.username).trim(), password });
  const hash = await hashPassword(password);
  // ids are never used twice: the id names the folder of the personal data
  const id = db.transaction(() => {
    const username = checkName(b.username);
    const accounts = getSetting('accounts', { lastId: 0 });
    const id = Math.max(accounts.lastId || 0, ...allUsers().map((u) => u.id)) + 1;
    db.prepare('INSERT INTO shared.users (id, username, password_hash, is_admin, permissions, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, username, hash, b.admin ? 1 : 0, JSON.stringify(cleanPerms(b.perms)), Date.now());
    setSetting('accounts', { ...accounts, lastId: id });
    return id;
  })();
  // opens the database of the account, so not before it exists
  if (email) setMail(id, email);
  const made = find(id);
  record('users', 'Konto angelegt', made.username, [...(made.admin ? [{ f: 'Admin' }] : rightsChanged({}, made.perms)), ...(b.invite ? [{ f: 'Einladung' }] : [])]);
  const invitation = b.invite ? await invite(req, id, origin) : undefined;
  res.json({ ...answer(req), invitation });
}));

usersRouter.post('/users/:id(\\d+)/invite', ah(async (req, res) => {
  const user = find(req.params.id);
  const origin = originOf(req.body?.url);
  if (db.prepare('SELECT joined_at FROM shared.users WHERE id = ?').get(user.id).joined_at) throw new HttpError(400, `${user.username} benutzt das Konto schon. Ein vergessenes Passwort setzt du zurück.`);
  if (!mailOf(user)) throw new HttpError(400, 'Für eine Einladung fehlt die E-Mail-Adresse');
  record('users', 'Konto eingeladen', user.username);
  const invitation = await invite(req, user.id, origin);
  res.json({ ...answer(req), invitation });
}));

usersRouter.put('/users/:id(\\d+)', (req, res) => {
  const user = find(req.params.id);
  const b = req.body || {};
  const username = 'username' in b ? checkName(b.username, user.id) : user.username;
  const admin = 'admin' in b ? Boolean(b.admin) : user.admin;
  if (user.admin && !admin && !otherAdmin(user.id)) throw new HttpError(400, 'Mindestens ein Konto muss Admin bleiben');
  // not checked when unchanged: admins could enter several addresses under Einstellungen → E-Mail
  const email = 'email' in b && String(b.email ?? '').trim() !== mailOf(user) ? mailAddress(b.email) : null;
  db.prepare('UPDATE shared.users SET username = ?, is_admin = ?, permissions = ? WHERE id = ?')
    .run(username, admin ? 1 : 0, JSON.stringify('perms' in b ? cleanPerms(b.perms) : user.perms), user.id);
  if (email !== null) {
    setMail(user.id, email);
    db.prepare('UPDATE shared.users SET invite_hash = NULL, invite_expires = NULL WHERE id = ?').run(user.id);
  }
  const now = find(user.id);
  const detail = [
    ...(now.username !== user.username ? [{ f: 'Benutzername', a: user.username, b: now.username }] : []),
    ...(now.admin !== user.admin ? [{ f: 'Admin', a: user.admin ? 'ja' : 'nein', b: now.admin ? 'ja' : 'nein' }] : []),
    ...(email !== null ? [{ f: 'E-Mail-Adresse' }] : []),
    ...rightsChanged(user.perms, now.perms),
  ];
  if (detail.length) record('users', 'Konto geändert', now.username, detail);
  if (admin !== user.admin || 'perms' in b) accountChanged(user.id);
  res.json(answer(req));
});

usersRouter.post('/users/:id(\\d+)/reset', ah(async (req, res) => {
  const user = find(req.params.id);
  if (user.id === req.user.id) throw new HttpError(400, 'Das eigene Passwort änderst du unter Sicherheit');
  const { password, twofactor } = req.body || {};
  if (!password && !twofactor) throw new HttpError(400, 'Nichts ausgewählt');
  if (password) {
    validateCredentials({ username: user.username, password });
    db.prepare('UPDATE shared.users SET password_hash = ?, invite_hash = NULL, invite_expires = NULL WHERE id = ?').run(await hashPassword(password), user.id);
  }
  if (twofactor) db.prepare('UPDATE shared.users SET totp_secret = NULL, totp_pending = NULL, totp_last = NULL, recovery_codes = NULL WHERE id = ?').run(user.id);
  db.prepare('DELETE FROM shared.sessions WHERE user_id = ?').run(user.id);
  accountChanged(user.id);
  record('users', 'Zugang zurückgesetzt', user.username, [...(password ? [{ f: 'Passwort' }] : []), ...(twofactor ? [{ f: 'Zwei-Faktor-Anmeldung' }] : [])]);
  res.json(answer(req));
}));

// what the person added to common modules stays
usersRouter.delete('/users/:id(\\d+)', (req, res) => {
  const user = find(req.params.id);
  if (user.id === req.user.id) throw new HttpError(400, 'Das eigene Konto kannst du nicht löschen');
  if (user.admin && !otherAdmin(user.id)) throw new HttpError(400, 'Mindestens ein Konto muss Admin bleiben');
  // the name has to be sent along, so a stray call cannot delete somebody's diary
  if (req.body?.username !== user.username) throw new HttpError(400, 'Der Benutzername stimmt nicht');
  db.transaction(() => {
    db.prepare('DELETE FROM shared.tasks WHERE owner_id = ?').run(user.id);
    db.prepare('DELETE FROM shared.events WHERE owner_id = ?').run(user.id);
    db.prepare('DELETE FROM shared.alerts WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM shared.sessions WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM shared.users WHERE id = ?').run(user.id);
  })();
  accountChanged(user.id);
  dropPersonal(user.id);
  record('users', 'Konto gelöscht', user.username);
  res.json(answer(req));
});
