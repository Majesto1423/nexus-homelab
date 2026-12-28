import crypto from 'node:crypto';
import express from 'express';
import bcrypt from 'bcryptjs';
import QRCode from 'qrcode';
import { GROUP_RIGHTS, db, getSetting, parseUser, setSetting } from './db.js';
import { sessionsEnded } from './access.js';
import { record } from './audit.js';
import { HttpError, ah } from './util.js';
import { alert } from './monitor.js';
import { askForModules, modulesPending } from './modules.js';
import { brandInfo, brandName, sendLogo } from './brand.js';
import { checkPassword, hashPassword } from './passwords.js';
import { passwordAllowed, ssoInfo, ssoRouter } from './sso.js';

const COOKIE = 'hl_session';
const SESSION_TTL = 30 * 24 * 3600 * 1000;

const WINDOW = 15 * 60 * 1000;
const MAX_PER_IP = 5;
const MAX_PER_USER = 10;
// compared against when the user doesn't exist, so the response time doesn't reveal valid names
const DUMMY_HASH = bcrypt.hashSync('homelab-portal-dummy', 12);

// a broken cookie from another app on the same host must not break the portal
export function cookieValue(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0 || part.slice(0, i).trim() !== name) continue;
    const value = part.slice(i + 1).trim();
    try { return decodeURIComponent(value); } catch { return value; }
  }
  return undefined;
}

const touched = new Map();
function forgetOldTouches(now) {
  if (touched.size < 200) return;
  for (const [token, at] of touched) if (now - at > 5 * 60000) touched.delete(token);
}

export function sessionUser(req) {
  const token = cookieValue(req.headers.cookie, COOKIE);
  if (!token) return null;
  const user = db.prepare(`SELECT users.id, users.username, users.is_admin, users.permissions, users.totp_secret IS NOT NULL AS twofactor, s.rowid AS session, s.sso, ${GROUP_RIGHTS}
    FROM sessions s JOIN users ON users.id = s.user_id WHERE s.token = ? AND s.expires > ?`).get(token, Date.now());
  if (!user) return null;
  if (Date.now() - (touched.get(token) || 0) > 60000) {
    forgetOldTouches(Date.now());
    touched.set(token, Date.now());
    db.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?').run(Date.now(), token);
  }
  const known = parseUser(user);
  return { ...known, session: user.session, sso: Boolean(user.sso), needsTwofactor: !user.twofactor && !user.sso && twofactorRequired(known) };
}

export const TWOFACTOR_FOR = ['off', 'admins', 'all'];
export const securitySettings = () => { const { twofactor } = getSetting('security', {}); return { twofactor: TWOFACTOR_FOR.includes(twofactor) ? twofactor : 'off' }; };
const twofactorRequired = (user) => { const who = securitySettings().twofactor; return who === 'all' || (who === 'admins' && user.admin); };
/** whoever still has to set up the second factor reaches nothing but /api/auth */
export function secondFactorFirst(req, res, next) {
  if (!req.user.needsTwofactor) return next();
  return res.status(403).json({ error: 'Richte zuerst die Zwei-Faktor-Anmeldung ein', code: 'twofactor' });
}

export function startSession(req, res, userId, ssoDays = 0) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const ttl = ssoDays ? ssoDays * 86400000 : SESSION_TTL;
  db.prepare('UPDATE users SET joined_at = COALESCE(joined_at, ?), invite_hash = NULL, invite_expires = NULL WHERE id = ?').run(now, userId);
  db.prepare('INSERT INTO sessions (token, user_id, expires, created_at, last_seen, ip, user_agent, sso) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(token, userId, now + ttl, now, now, req.ip, String(req.headers['user-agent'] || '').slice(0, 300), ssoDays ? 1 : 0);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', maxAge: ttl, path: '/', secure: req.secure });
}

function endOtherSessions(req) {
  const { changes } = db.prepare('DELETE FROM sessions WHERE user_id = ? AND rowid != ?').run(req.user.id, req.user.session);
  sessionsEnded();
  return changes;
}

export function requireAuth(req, res, next) {
  const user = sessionUser(req);
  if (!user) return res.status(401).json({ error: 'Nicht angemeldet' });
  // A plain HTML form cannot set this header, which blocks cross-site posts.
  if (req.method !== 'GET' && req.headers['x-hl'] !== '1') return res.status(403).json({ error: 'Ungültige Anfrage' });
  // the page belongs to somebody who signed out since (web/src/api.js)
  const page = req.headers['x-hl-user'];
  if (page && page !== String(user.id)) return res.status(401).json({ error: 'In diesem Browser ist inzwischen ein anderes Konto angemeldet' });
  req.user = Object.assign(user, { ip: req.ip });
  next();
}

function hasUsers() {
  return db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0;
}

export function validateCredentials({ username, password }) {
  if (!username || typeof username !== 'string' || username.trim().length < 3) {
    throw new HttpError(400, 'Benutzername muss mindestens 3 Zeichen haben');
  }
  if (!password || typeof password !== 'string' || password.length < 8) {
    throw new HttpError(400, 'Passwort muss mindestens 8 Zeichen haben');
  }
}

function recordAttempt(req, username, ok, reason) {
  db.prepare('INSERT INTO login_attempts (ts, ip, username, ok, reason) VALUES (?, ?, ?, ?, ?)')
    .run(Date.now(), req.ip, String(username || '').slice(0, 100), ok ? 1 : 0, reason || null);
}

function failures(column, value) {
  const since = Date.now() - WINDOW;
  const lastOk = db.prepare(`SELECT MAX(ts) AS ts FROM login_attempts WHERE ${column} = ? AND ok = 1`).get(value).ts || 0;
  const r = db.prepare(`SELECT COUNT(*) AS n, MAX(ts) AS last FROM login_attempts WHERE ${column} = ? AND ok = 0 AND ts > ?`)
    .get(value, Math.max(since, lastOk));
  return r;
}

// passwords being checked right now count like failures, or many at once would all get past the lock
const checking = new Map();
async function whileChecking(req, username, job) {
  const keys = [`ip ${req.ip}`, `username ${username}`];
  for (const k of keys) checking.set(k, (checking.get(k) || 0) + 1);
  try {
    return await job();
  } finally {
    for (const k of keys) if (checking.get(k) > 1) checking.set(k, checking.get(k) - 1); else checking.delete(k);
  }
}

function assertNotLocked(req, username) {
  const limits = [['ip', req.ip, MAX_PER_IP]];
  // the account lock skips addresses this account already signed in from, so strangers can't lock the owner out
  const trusted = username && db.prepare('SELECT 1 FROM login_attempts WHERE ip = ? AND username = ? AND ok = 1 AND ts > ? LIMIT 1')
    .get(req.ip, username, Date.now() - 90 * 86400000);
  if (username && !trusted) limits.push(['username', username, MAX_PER_USER]);
  for (const [column, value, max] of limits) {
    const failed = failures(column, value);
    if (failed.n >= max) {
      const min = Math.ceil((failed.last + WINDOW - Date.now()) / 60000);
      const err = new HttpError(429, `Zu viele Fehlversuche. Anmeldung in ${min} ${min === 1 ? 'Minute' : 'Minuten'} wieder möglich.`);
      err.code = 'locked';
      throw err;
    }
    if (failed.n + (checking.get(`${column} ${value}`) || 0) >= max) throw new HttpError(429, 'Es laufen schon mehrere Anmeldungen. Bitte kurz warten.');
  }
}

function failLogin(req, username, reason) {
  recordAttempt(req, username, false, reason);
  // a name that does not exist may be a password typed into the wrong field
  const known = db.prepare('SELECT id, username FROM users WHERE username = ?').get(username || '');
  record('login', reason === '2fa' ? 'Falscher Bestätigungscode' : 'Anmeldung fehlgeschlagen', known?.username ?? 'unbekannter Benutzername', [], { user: null, ip: req.ip });
  const ip = failures('ip', req.ip).n;
  const user = username ? failures('username', username).n : 0;
  if (ip === MAX_PER_IP || user === MAX_PER_USER) {
    alert('loginAlerts', 'warning', `Anmeldung für "${username || '?'}" nach mehreren Fehlversuchen von ${req.ip} für 15 Minuten gesperrt`, known && `user:${known.id}`);
  }
}

export function succeedLogin(req, user, detail = []) {
  const known = db.prepare('SELECT 1 FROM login_attempts WHERE ip = ? AND username = ? AND ok = 1 LIMIT 1').get(req.ip, user.username);
  recordAttempt(req, user.username, true, null);
  record('login', 'Angemeldet', null, detail, { user: { id: user.id, username: user.username }, ip: req.ip });
  if (!known && db.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE ok = 1').get().n > 1) {
    alert('loginAlerts', 'ok', `Neue Anmeldung als "${user.username}" von ${req.ip}`, `user:${user.id}`);
  }
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of String(str).toUpperCase().replace(/[\s=]/g, '')) {
    const i = B32.indexOf(c);
    if (i < 0) continue;
    value = ((value << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function hotp(key, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
}

// one step of clock drift either way, and no step twice
function totpStep(secret, code, lastStep = 0) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const key = base32Decode(secret);
  const now = Math.floor(Date.now() / 30000);
  for (const step of [now, now - 1, now + 1]) {
    if (step <= (lastStep || 0)) continue;
    if (crypto.timingSafeEqual(Buffer.from(hotp(key, step)), Buffer.from(c))) return step;
  }
  return null;
}

const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const normalizeRecovery = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function newRecoveryCodes() {
  return Array.from({ length: 10 }, () => {
    const c = base32Encode(crypto.randomBytes(5)).toLowerCase();
    return `${c.slice(0, 4)}-${c.slice(4, 8)}`;
  });
}

function useRecoveryCode(user, code) {
  const list = JSON.parse(user.recovery_codes || '[]');
  const hash = sha256(normalizeRecovery(code));
  const i = list.indexOf(hash);
  if (i < 0) return false;
  list.splice(i, 1);
  db.prepare('UPDATE users SET recovery_codes = ? WHERE id = ?').run(JSON.stringify(list), user.id);
  return true;
}

const tickets = new Map();

function checkSecondFactor(user, code) {
  const step = totpStep(user.totp_secret, code, user.totp_last);
  if (step) {
    db.prepare('UPDATE users SET totp_last = ? WHERE id = ?').run(step, user.id);
    return 'totp';
  }
  if (normalizeRecovery(code).length === 8 && useRecoveryCode(user, code)) return 'recovery';
  return null;
}

const verifyPassword = (user, password) => checkPassword(password, user.password_hash);

export const authRouter = express.Router();
authRouter.use('/sso', (req, res, next) => ssoRouter(req, res, next));

authRouter.get('/status', (req, res) => {
  const user = sessionUser(req);
  res.json({ setupRequired: !hasUsers(), user, chooseModules: Boolean(user?.admin) && modulesPending(), sso: user ? undefined : ssoInfo(), brand: brandInfo() });
});

authRouter.get('/logo', sendLogo);

authRouter.post('/setup', ah(async (req, res) => {
  if (hasUsers()) throw new HttpError(403, 'Es existiert bereits ein Admin-Konto');
  validateCredentials(req.body);
  const hash = await hashPassword(req.body.password);
  if (hasUsers()) throw new HttpError(403, 'Es existiert bereits ein Admin-Konto');
  const info = db.prepare('INSERT INTO users (username, password_hash, is_admin, created_at) VALUES (?, ?, 1, ?)').run(req.body.username.trim(), hash, Date.now());
  setSetting('files_owner', { id: Number(info.lastInsertRowid) });
  setSetting('accounts', { since: Date.now(), lastId: Number(info.lastInsertRowid) });
  askForModules();
  recordAttempt(req, req.body.username.trim(), true, 'setup');
  startSession(req, res, info.lastInsertRowid);
  res.json({ ok: true });
}));

authRouter.post('/login', ah(async (req, res) => {
  const username = String(req.body?.username || '').trim();
  assertNotLocked(req, username);
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  await whileChecking(req, username, async () => {
    const ok = await checkPassword(req.body?.password, user?.password_hash || DUMMY_HASH);
    if (user && ok) {
      if (!passwordAllowed(user)) throw new HttpError(403, `Dieses Konto meldet sich mit „${ssoInfo().name}“ an`);
      return;
    }
    failLogin(req, username, 'password');
    throw new HttpError(401, 'Benutzername oder Passwort falsch');
  });
  if (user.totp_secret) {
    const ticket = crypto.randomBytes(24).toString('hex');
    tickets.set(ticket, { userId: user.id, expires: Date.now() + 5 * 60 * 1000, tries: 0 });
    for (const [k, t] of tickets) if (t.expires < Date.now()) tickets.delete(k);
    return res.json({ twofactor: true, ticket });
  }
  succeedLogin(req, user);
  startSession(req, res, user.id);
  res.json({ ok: true });
}));

authRouter.post('/login/2fa', ah(async (req, res) => {
  // one key for reading and deleting: a ticket sent as ["…"] must not stay usable after 5 wrong codes or a login
  const key = String(req.body?.ticket || '');
  const t = tickets.get(key);
  if (!t || t.expires < Date.now()) throw new HttpError(401, 'Die Anmeldung ist abgelaufen. Bitte noch einmal mit Passwort anmelden.');
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(t.userId);
  if (!user) {
    tickets.delete(key);
    throw new HttpError(401, 'Die Anmeldung ist abgelaufen. Bitte noch einmal mit Passwort anmelden.');
  }
  assertNotLocked(req, user.username);
  const how = checkSecondFactor(user, req.body?.code);
  if (!how) {
    t.tries++;
    if (t.tries >= 5) tickets.delete(key);
    failLogin(req, user.username, '2fa');
    throw new HttpError(401, t.tries >= 5 ? 'Zu viele falsche Codes. Bitte noch einmal mit Passwort anmelden.' : 'Der Code ist falsch oder abgelaufen');
  }
  tickets.delete(key);
  succeedLogin(req, user);
  startSession(req, res, user.id);
  const left = JSON.parse(db.prepare('SELECT recovery_codes FROM users WHERE id = ?').get(user.id).recovery_codes || '[]').length;
  res.json({ ok: true, recoveryUsed: how === 'recovery', recoveryLeft: left });
}));

const INVITE_DAYS = 7;
export function newInvite(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = Date.now() + INVITE_DAYS * 86400000;
  db.prepare('UPDATE users SET invite_hash = ?, invite_expires = ? WHERE id = ?').run(sha256(token), expires, userId);
  return { token, expires };
}

function invited(token) {
  const user = typeof token === 'string' && token
    ? db.prepare('SELECT id, username, invite_hash FROM users WHERE invite_hash = ? AND invite_expires > ?').get(sha256(token), Date.now()) : null;
  if (!user) throw new HttpError(410, 'Diese Einladung ist abgelaufen oder wurde schon benutzt. Bitte lass dir eine neue schicken.');
  return user;
}

authRouter.post('/invite', (req, res) => res.json({ username: invited(req.body?.token).username }));

authRouter.post('/invite/accept', ah(async (req, res) => {
  const user = invited(req.body?.token);
  validateCredentials({ username: user.username, password: req.body?.password });
  const hash = await hashPassword(req.body.password);
  // the link may have been used or replaced while the password was hashed
  const { changes } = db.prepare('UPDATE users SET password_hash = ?, no_password = 0 WHERE id = ? AND invite_hash = ?').run(hash, user.id, user.invite_hash);
  if (!changes) invited(null);
  succeedLogin(req, user);
  startSession(req, res, user.id);
  res.json({ ok: true });
}));

authRouter.post('/logout', (req, res) => {
  const token = cookieValue(req.headers.cookie, COOKIE);
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  sessionsEnded();
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

authRouter.post('/password', requireAuth, ah(async (req, res) => {
  const { current, next } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (user.no_password) throw new HttpError(400, 'Dieses Konto hat kein Passwort. Ein Admin kann eines festlegen.');
  if (!(await verifyPassword(user, current))) throw new HttpError(400, 'Aktuelles Passwort ist falsch');
  validateCredentials({ username: user.username, password: next });
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(next), user.id);
  endOtherSessions(req);
  record('login', 'Eigenes Passwort geändert', null, [], { user: req.user });
  res.json({ ok: true });
}));

authRouter.get('/security', requireAuth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  const sessions = db.prepare('SELECT rowid AS id, created_at, last_seen, ip, user_agent FROM sessions WHERE user_id = ? AND expires > ? ORDER BY last_seen DESC')
    .all(user.id, Date.now()).map((s) => ({ ...s, current: s.id === req.user.session }));
  const mine = req.user.admin ? '' : 'AND username = @name COLLATE NOCASE';
  const logins = db.prepare(`SELECT ts, ip, username, ok, reason FROM login_attempts WHERE 1 ${mine} ORDER BY ts DESC LIMIT 25`).all({ name: user.username });
  const since = Date.now() - 30 * 86400000;
  const failed30 = db.prepare(`SELECT COUNT(*) AS n FROM login_attempts WHERE ok = 0 AND ts > @since ${mine}`).get({ since, name: user.username }).n;
  res.json({
    twofactor: Boolean(user.totp_secret),
    twofactorRequired: twofactorRequired(req.user),
    password: !user.no_password,
    recoveryLeft: JSON.parse(user.recovery_codes || '[]').length,
    sessions,
    logins,
    failed30,
    lockout: { perIp: MAX_PER_IP, perUser: MAX_PER_USER, minutes: WINDOW / 60000 },
  });
});

authRouter.post('/2fa/setup', requireAuth, ah(async (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!(await verifyPassword(user, req.body?.password))) throw new HttpError(400, 'Passwort ist falsch');
  const secret = base32Encode(crypto.randomBytes(20));
  db.prepare('UPDATE users SET totp_pending = ? WHERE id = ?').run(secret, user.id);
  const label = encodeURIComponent(`${brandName()}:${user.username}`);
  const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(brandName())}&algorithm=SHA1&digits=6&period=30`;
  const qr = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.json({ secret: secret.replace(/(.{4})/g, '$1 ').trim(), uri, qr });
}));

authRouter.post('/2fa/enable', requireAuth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user.totp_pending) throw new HttpError(400, 'Bitte die Einrichtung neu starten');
  const step = totpStep(user.totp_pending, req.body?.code);
  if (!step) throw new HttpError(400, 'Der Code stimmt nicht. Prüfe, ob die Uhrzeit auf Handy und Server stimmt.');
  const codes = newRecoveryCodes();
  db.prepare('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last = ?, recovery_codes = ? WHERE id = ?')
    .run(step, JSON.stringify(codes.map((c) => sha256(normalizeRecovery(c)))), user.id);
  endOtherSessions(req);
  alert('loginAlerts', 'ok', `Zwei-Faktor-Anmeldung für "${user.username}" eingeschaltet`, `user:${user.id}`);
  record('login', 'Zwei-Faktor-Anmeldung eingeschaltet', null, [], { user: req.user });
  res.json({ ok: true, recovery: codes });
});

authRouter.post('/2fa/disable', requireAuth, ah(async (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (twofactorRequired(req.user)) throw new HttpError(400, 'Die Zwei-Faktor-Anmeldung ist hier Pflicht und kann nicht ausgeschaltet werden');
  if (!(await verifyPassword(user, req.body?.password))) throw new HttpError(400, 'Passwort ist falsch');
  if (user.totp_secret && !checkSecondFactor(user, req.body?.code)) throw new HttpError(400, 'Der Code ist falsch');
  db.prepare('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last = NULL, recovery_codes = NULL WHERE id = ?').run(user.id);
  alert('loginAlerts', 'warning', `Zwei-Faktor-Anmeldung für "${user.username}" ausgeschaltet`, `user:${user.id}`);
  record('login', 'Zwei-Faktor-Anmeldung ausgeschaltet', null, [], { user: req.user });
  res.json({ ok: true });
}));

authRouter.post('/2fa/recovery', requireAuth, ah(async (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user.totp_secret) throw new HttpError(400, 'Zwei-Faktor-Anmeldung ist nicht eingeschaltet');
  if (!(await verifyPassword(user, req.body?.password))) throw new HttpError(400, 'Passwort ist falsch');
  const codes = newRecoveryCodes();
  db.prepare('UPDATE users SET recovery_codes = ? WHERE id = ?').run(JSON.stringify(codes.map((c) => sha256(normalizeRecovery(c)))), user.id);
  res.json({ recovery: codes });
}));

authRouter.delete('/sessions/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE rowid = ? AND user_id = ?').run(Number(req.params.id), req.user.id);
  sessionsEnded();
  res.json({ ok: true });
});

authRouter.delete('/sessions', requireAuth, (req, res) => {
  res.json({ ok: true, removed: endOtherSessions(req) });
});
