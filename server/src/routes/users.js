import crypto from 'node:crypto';
import express from 'express';
import { addRights, allUsers, db, dropPersonal, getSetting, runAs, setSetting } from '../db.js';
import { EXTRA_AREAS, accountChanged, adminOnly } from '../access.js';
import { record, rightsChanged } from '../audit.js';
import { TWOFACTOR_FOR, newInvite, securitySettings, validateCredentials } from '../auth.js';
import { SMTP_DEFAULTS, mailAddress, mailReady, sendMail } from '../mailer.js';
import { brandName } from '../brand.js';
import { MODULES } from '../modules.js';
import { hashPassword } from '../passwords.js';
import { HttpError, ah, text, trimSlashes, where, NUMBER } from '../util.js';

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

const groupRows = () => db.prepare('SELECT * FROM shared.user_groups ORDER BY name COLLATE NOCASE').all().map((g) => ({ id: g.id, name: g.name, perms: cleanPerms(rights(g.permissions)) }));
const membership = () => db.prepare('SELECT group_id, user_id, sso FROM shared.user_group_members').all();
const rights = (json) => { try { return JSON.parse(json || '{}') || {}; } catch { return {}; } };

const ROWS = `SELECT u.id, u.username, u.is_admin, u.permissions, u.created_at, u.joined_at, u.invite_expires, u.totp_secret IS NOT NULL AS twofactor, u.no_password,
  (SELECT COUNT(*) FROM shared.user_logins l WHERE l.user_id = u.id) AS logins,
  (SELECT MAX(last_seen) FROM sessions s WHERE s.user_id = u.id) AS last_seen,
  (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires > @now) AS sessions
  FROM users u`;
function shape(row, me, groups, members) {
  const mine = members.filter((m) => m.user_id === row.id);
  const perms = cleanPerms(rights(row.permissions));
  return {
    id: row.id, username: row.username, admin: Boolean(row.is_admin), perms, created_at: row.created_at,
    groups: mine.map((m) => m.group_id), ssoGroups: mine.filter((m) => m.sso).map((m) => m.group_id),
    effective: addRights(perms, mine.map((m) => groups.find((g) => g.id === m.group_id)?.perms || {})),
    sso: row.logins > 0, password: !row.no_password,
    twofactor: Boolean(row.twofactor), last_seen: row.last_seen, sessions: row.sessions, me: row.id === me,
    email: mailOf(row.id), joined: Boolean(row.joined_at), invited: row.invite_expires || null,
  };
}
function answer(req) {
  const [groups, members] = [groupRows(), membership()];
  return {
    users: db.prepare(`${ROWS} ORDER BY u.username COLLATE NOCASE`).all({ now: Date.now() }).map((r) => shape(r, req.user.id, groups, members)),
    groups: groups.map((g) => ({ ...g, users: members.filter((m) => m.group_id === g.id).map((m) => m.user_id) })),
    areas: AREAS, mail: mailReady(), twofactor: securitySettings().twofactor,
  };
}
const ownPerms = (id) => cleanPerms(rights(db.prepare('SELECT permissions FROM shared.users WHERE id = ?').get(id)?.permissions));
const groupNames = (ids) => groupRows().filter((g) => ids.includes(g.id)).map((g) => g.name).join(', ');
const groupsOf = (id) => db.prepare('SELECT group_id FROM shared.user_group_members WHERE user_id = ?').all(id).map((m) => m.group_id);

/** a membership that came from the company login stays one, so that it can also end there */
function setGroups(userId, wanted) {
  const known = new Set(groupRows().map((g) => g.id));
  const next = [...new Set((Array.isArray(wanted) ? wanted : []).map(Number))].filter((id) => known.has(id));
  for (const id of groupsOf(userId)) if (!next.includes(id)) db.prepare('DELETE FROM shared.user_group_members WHERE group_id = ? AND user_id = ?').run(id, userId);
  const add = db.prepare('INSERT OR IGNORE INTO shared.user_group_members (group_id, user_id) VALUES (?, ?)');
  for (const id of next) add.run(id, userId);
}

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
      await sendMail(`Einladung zu ${brandName()}`, [
        `Hallo ${user.username},`,
        `${req.user.username} hat für dich ein Konto in ${brandName()} angelegt. Über diesen Link legst du dein Passwort fest und bist danach angemeldet:`,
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
    if ('groups' in b) setGroups(id, b.groups);
    return id;
  })();
  // opens the database of the account, so not before it exists
  if (email) setMail(id, email);
  const made = find(id);
  record('users', 'Konto angelegt', made.username, [...(made.admin ? [{ f: 'Admin' }] : rightsChanged(null, ownPerms(id))), ...(groupsOf(id).length ? [{ f: 'Gruppen', a: '', b: groupNames(groupsOf(id)) }] : []), ...(b.invite ? [{ f: 'Einladung' }] : [])]);
  const invitation = b.invite ? await invite(req, id, origin) : undefined;
  res.json({ ...answer(req), invitation });
}));

usersRouter.post('/users/:id/invite', where({ id: NUMBER }), ah(async (req, res) => {
  const user = find(req.params.id);
  const origin = originOf(req.body?.url);
  if (db.prepare('SELECT joined_at FROM shared.users WHERE id = ?').get(user.id).joined_at) throw new HttpError(400, `${user.username} benutzt das Konto schon. Ein vergessenes Passwort setzt du zurück.`);
  if (!mailOf(user)) throw new HttpError(400, 'Für eine Einladung fehlt die E-Mail-Adresse');
  record('users', 'Konto eingeladen', user.username);
  const invitation = await invite(req, user.id, origin);
  res.json({ ...answer(req), invitation });
}));

usersRouter.put('/users/:id', where({ id: NUMBER }), (req, res) => {
  const user = find(req.params.id);
  const b = req.body || {};
  const username = 'username' in b ? checkName(b.username, user.id) : user.username;
  const admin = 'admin' in b ? Boolean(b.admin) : user.admin;
  if (user.admin && !admin && !otherAdmin(user.id)) throw new HttpError(400, 'Mindestens ein Konto muss Admin bleiben');
  // not checked when unchanged: admins could enter several addresses under Einstellungen → E-Mail
  const email = 'email' in b && String(b.email ?? '').trim() !== mailOf(user) ? mailAddress(b.email) : null;
  const before = { perms: ownPerms(user.id), groups: groupNames(groupsOf(user.id)) };
  db.transaction(() => {
    db.prepare('UPDATE shared.users SET username = ?, is_admin = ? WHERE id = ?').run(username, admin ? 1 : 0, user.id);
    if ('perms' in b) db.prepare('UPDATE shared.users SET permissions = ? WHERE id = ?').run(JSON.stringify(cleanPerms(b.perms)), user.id);
    if ('groups' in b) setGroups(user.id, b.groups);
  })();
  if (email !== null) {
    setMail(user.id, email);
    db.prepare('UPDATE shared.users SET invite_hash = NULL, invite_expires = NULL WHERE id = ?').run(user.id);
  }
  const now = find(user.id);
  const detail = [
    ...(now.username !== user.username ? [{ f: 'Benutzername', a: user.username, b: now.username }] : []),
    ...(now.admin !== user.admin ? [{ f: 'Admin', a: user.admin ? 'ja' : 'nein', b: now.admin ? 'ja' : 'nein' }] : []),
    ...(email !== null ? [{ f: 'E-Mail-Adresse' }] : []),
    ...rightsChanged(before.perms, ownPerms(user.id)),
    ...(before.groups !== groupNames(groupsOf(user.id)) ? [{ f: 'Gruppen', a: before.groups, b: groupNames(groupsOf(user.id)) }] : []),
  ];
  if (detail.length) record('users', 'Konto geändert', now.username, detail);
  if (admin !== user.admin || 'perms' in b || 'groups' in b) accountChanged(user.id);
  res.json(answer(req));
});

usersRouter.post('/users/:id/reset', where({ id: NUMBER }), ah(async (req, res) => {
  const user = find(req.params.id);
  if (user.id === req.user.id) throw new HttpError(400, 'Das eigene Passwort änderst du unter Sicherheit');
  const { password, twofactor } = req.body || {};
  if (!password && !twofactor) throw new HttpError(400, 'Nichts ausgewählt');
  if (password) {
    validateCredentials({ username: user.username, password });
    db.prepare('UPDATE shared.users SET password_hash = ?, no_password = 0, invite_hash = NULL, invite_expires = NULL WHERE id = ?').run(await hashPassword(password), user.id);
  }
  if (twofactor) db.prepare('UPDATE shared.users SET totp_secret = NULL, totp_pending = NULL, totp_last = NULL, recovery_codes = NULL WHERE id = ?').run(user.id);
  db.prepare('DELETE FROM shared.sessions WHERE user_id = ?').run(user.id);
  accountChanged(user.id);
  record('users', 'Zugang zurückgesetzt', user.username, [...(password ? [{ f: 'Passwort' }] : []), ...(twofactor ? [{ f: 'Zwei-Faktor-Anmeldung' }] : [])]);
  res.json(answer(req));
}));

const needGroup = (id) => { const g = groupRows().find((x) => x.id === Number(id)); if (!g) throw new HttpError(404, 'Diese Gruppe gibt es nicht mehr'); return g; };
const membersOf = (id) => db.prepare('SELECT user_id FROM shared.user_group_members WHERE group_id = ?').all(id).map((m) => m.user_id);
function groupName(name, except = 0) {
  const s = text(name, 60);
  if (!s) throw new HttpError(400, 'Bitte einen Namen für die Gruppe angeben');
  if (groupRows().some((g) => g.id !== except && g.name.toLowerCase() === s.toLowerCase())) throw new HttpError(409, `Eine Gruppe „${s}“ gibt es schon`);
  return s;
}
function setMembers(groupId, wanted) {
  const known = new Set(allUsers().map((u) => u.id));
  const next = [...new Set((Array.isArray(wanted) ? wanted : []).map(Number))].filter((id) => known.has(id));
  for (const id of membersOf(groupId)) if (!next.includes(id)) db.prepare('DELETE FROM shared.user_group_members WHERE group_id = ? AND user_id = ?').run(groupId, id);
  const add = db.prepare('INSERT OR IGNORE INTO shared.user_group_members (group_id, user_id) VALUES (?, ?)');
  for (const id of next) add.run(groupId, id);
}
const nameList = (ids) => allUsers().filter((u) => ids.includes(u.id)).map((u) => u.username).join(', ');

usersRouter.post('/users/groups', (req, res) => {
  const b = req.body || {};
  const name = groupName(b.name);
  const perms = cleanPerms(b.perms);
  const id = db.transaction(() => {
    const made = Number(db.prepare('INSERT INTO shared.user_groups (name, permissions) VALUES (?, ?)').run(name, JSON.stringify(perms)).lastInsertRowid);
    setMembers(made, b.users);
    return made;
  })();
  const members = membersOf(id);
  members.forEach(accountChanged);
  record('users', 'Gruppe angelegt', name, [...rightsChanged(null, perms), ...(members.length ? [{ f: 'Mitglieder', a: '', b: nameList(members) }] : [])]);
  res.json({ ...answer(req), id });
});
usersRouter.put('/users/groups/:id', where({ id: NUMBER }), (req, res) => {
  const group = needGroup(req.params.id);
  const b = req.body || {};
  const name = 'name' in b ? groupName(b.name, group.id) : group.name;
  const perms = 'perms' in b ? cleanPerms(b.perms) : group.perms;
  const before = membersOf(group.id);
  db.transaction(() => {
    db.prepare('UPDATE shared.user_groups SET name = ?, permissions = ? WHERE id = ?').run(name, JSON.stringify(perms), group.id);
    if ('users' in b) setMembers(group.id, b.users);
  })();
  const members = membersOf(group.id);
  new Set([...before, ...members]).forEach((id) => accountChanged(id));
  const detail = [...(name !== group.name ? [{ f: 'Name', a: group.name, b: name }] : []), ...rightsChanged(group.perms, perms), ...(nameList(before) !== nameList(members) ? [{ f: 'Mitglieder', a: nameList(before), b: nameList(members) }] : [])];
  if (detail.length) record('users', 'Gruppe geändert', name, detail);
  res.json(answer(req));
});
usersRouter.delete('/users/groups/:id', where({ id: NUMBER }), (req, res) => {
  const group = needGroup(req.params.id);
  const members = membersOf(group.id);
  db.prepare('DELETE FROM shared.user_groups WHERE id = ?').run(group.id);
  members.forEach(accountChanged);
  record('users', 'Gruppe gelöscht', group.name, members.length ? [{ f: 'Mitglieder', a: nameList(members), b: '' }] : []);
  res.json(answer(req));
});

usersRouter.put('/users/twofactor', (req, res) => {
  const who = req.body?.who;
  if (!TWOFACTOR_FOR.includes(who)) throw new HttpError(400, 'Ungültige Auswahl');
  const before = securitySettings().twofactor;
  // or the person who switches it on could be the first one locked out
  if (who !== 'off' && !db.prepare('SELECT totp_secret FROM shared.users WHERE id = ?').get(req.user.id).totp_secret) throw new HttpError(400, 'Richte zuerst unter Sicherheit deine eigene Zwei-Faktor-Anmeldung ein');
  setSetting('security', { ...getSetting('security', {}), twofactor: who });
  const LABEL = { off: 'freiwillig', admins: 'Pflicht für Admins', all: 'Pflicht für alle' };
  if (before !== who) {
    record('settings', 'Einstellungen geändert', 'Zwei-Faktor-Anmeldung', [{ f: 'Zwei-Faktor-Anmeldung', a: LABEL[before], b: LABEL[who] }]);
    // open consoles belong to people who may now be asked for a second factor
    for (const u of allUsers()) if (u.id !== req.user.id) accountChanged(u.id);
  }
  res.json(answer(req));
});

// what the person added to common modules stays
usersRouter.delete('/users/:id', where({ id: NUMBER }), (req, res) => {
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
