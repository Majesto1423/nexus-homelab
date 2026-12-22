import express from 'express';
import { allUsers, db, dropPersonal, getSetting, setSetting } from '../db.js';
import { EXTRA_AREAS, accountChanged, adminOnly } from '../access.js';
import { validateCredentials } from '../auth.js';
import { MODULES } from '../modules.js';
import { hashPassword } from '../passwords.js';
import { HttpError, ah } from '../util.js';

// Accounts and their rights (Einstellungen → Benutzer). Only admins get here.
export const usersRouter = express.Router();
usersRouter.use('/users', adminOnly);

const AREAS = [...MODULES, ...EXTRA_AREAS];
const cleanPerms = (input) => {
  const out = {};
  for (const id of AREAS) if (['view', 'edit'].includes(input?.[id])) out[id] = input[id];
  return out;
};

const ROWS = `SELECT u.id, u.username, u.is_admin, u.permissions, u.created_at, u.totp_secret IS NOT NULL AS twofactor,
  (SELECT MAX(last_seen) FROM sessions s WHERE s.user_id = u.id) AS last_seen,
  (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires > @now) AS sessions
  FROM users u`;
function shape(row, me) {
  let perms = {};
  try { perms = JSON.parse(row.permissions || '{}') || {}; } catch {}
  return {
    id: row.id, username: row.username, admin: Boolean(row.is_admin), perms: cleanPerms(perms), created_at: row.created_at,
    twofactor: Boolean(row.twofactor), last_seen: row.last_seen, sessions: row.sessions, me: row.id === me,
  };
}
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

usersRouter.get('/users', (req, res) => res.json({ users: list(req.user.id), areas: AREAS }));

usersRouter.post('/users', ah(async (req, res) => {
  const b = req.body || {};
  checkName(b.username);
  validateCredentials({ username: String(b.username).trim(), password: b.password });
  const hash = await hashPassword(b.password);
  // ids are never used twice: the id names the folder of the personal data
  db.transaction(() => {
    const username = checkName(b.username);
    const accounts = getSetting('accounts', { lastId: 0 });
    const id = Math.max(accounts.lastId || 0, ...allUsers().map((u) => u.id)) + 1;
    db.prepare('INSERT INTO shared.users (id, username, password_hash, is_admin, permissions, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, username, hash, b.admin ? 1 : 0, JSON.stringify(cleanPerms(b.perms)), Date.now());
    setSetting('accounts', { ...accounts, lastId: id });
  })();
  res.json({ users: list(req.user.id), areas: AREAS });
}));

usersRouter.put('/users/:id(\\d+)', (req, res) => {
  const user = find(req.params.id);
  const b = req.body || {};
  const username = 'username' in b ? checkName(b.username, user.id) : user.username;
  const admin = 'admin' in b ? Boolean(b.admin) : user.admin;
  if (user.admin && !admin && !otherAdmin(user.id)) throw new HttpError(400, 'Mindestens ein Konto muss Admin bleiben');
  db.prepare('UPDATE shared.users SET username = ?, is_admin = ?, permissions = ? WHERE id = ?')
    .run(username, admin ? 1 : 0, JSON.stringify('perms' in b ? cleanPerms(b.perms) : user.perms), user.id);
  if (admin !== user.admin || 'perms' in b) accountChanged(user.id);
  res.json({ users: list(req.user.id), areas: AREAS });
});

// a new password for somebody who forgot it, or whose phone with the codes is gone; all their devices are signed out
usersRouter.post('/users/:id(\\d+)/reset', ah(async (req, res) => {
  const user = find(req.params.id);
  if (user.id === req.user.id) throw new HttpError(400, 'Das eigene Passwort änderst du unter Sicherheit');
  const { password, twofactor } = req.body || {};
  if (!password && !twofactor) throw new HttpError(400, 'Nichts ausgewählt');
  if (password) {
    validateCredentials({ username: user.username, password });
    db.prepare('UPDATE shared.users SET password_hash = ? WHERE id = ?').run(await hashPassword(password), user.id);
  }
  if (twofactor) db.prepare('UPDATE shared.users SET totp_secret = NULL, totp_pending = NULL, totp_last = NULL, recovery_codes = NULL WHERE id = ?').run(user.id);
  db.prepare('DELETE FROM shared.sessions WHERE user_id = ?').run(user.id);
  accountChanged(user.id);
  res.json({ users: list(req.user.id), areas: AREAS });
}));

// deletes the account with everything private; what the person added to common modules stays
usersRouter.delete('/users/:id(\\d+)', (req, res) => {
  const user = find(req.params.id);
  if (user.id === req.user.id) throw new HttpError(400, 'Das eigene Konto kannst du nicht löschen');
  if (user.admin && !otherAdmin(user.id)) throw new HttpError(400, 'Mindestens ein Konto muss Admin bleiben');
  // the name has to be sent along, so a stray call cannot delete somebody's diary
  if (req.body?.username !== user.username) throw new HttpError(400, 'Der Benutzername stimmt nicht');
  db.transaction(() => {
    db.prepare('DELETE FROM shared.tasks WHERE owner_id = ?').run(user.id);
    db.prepare('DELETE FROM shared.alerts WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM shared.sessions WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM shared.users WHERE id = ?').run(user.id);
  })();
  accountChanged(user.id);
  dropPersonal(user.id);
  res.json({ users: list(req.user.id), areas: AREAS });
});
