import crypto from 'node:crypto';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { accountChanged, adminOnly } from './access.js';
import { record } from './audit.js';
import { cookieValue, requireAuth, secondFactorFirst, startSession, succeedLogin } from './auth.js';
import { allUsers, db, getSetting, runAs, setSetting, userById } from './db.js';
import { begin, discover, finish, forgetProvider } from './oidc.js';
import { hashPassword } from './passwords.js';
import { HttpError, ah, logLine, text, trimSlashes } from './util.js';

const DEFAULTS = {
  enabled: false, name: 'Firmenkonto', issuer: '', clientId: '', clientSecret: '', scopes: 'openid profile email', address: '', create: false, groupClaim: 'groups', map: [], onlyMapped: false,
  onlySso: false, days: 7,
};
const config = () => getSetting('oidc', DEFAULTS);
const ready = (c) => Boolean(c.enabled && c.issuer && c.clientId && c.address);
const redirectOf = (c) => `${c.address}/api/auth/sso/callback`;

/** what the sign-in page may know */
export const ssoInfo = () => { const c = config(); return ready(c) ? { name: c.name, only: c.onlySso } : null; };
/** with "only the company account" a password is the emergency entrance of the admins */
export const passwordAllowed = (user) => { const c = config(); return !(ready(c) && c.onlySso) || Boolean(user?.is_admin); };

const COOKIE = 'hl_sso';
const WAIT = 10 * 60000;
const PER_ADDRESS = 300;
const flows = new Map();
function remember(res, req, flow) {
  for (const [k, f] of flows) if (f.expires < Date.now()) flows.delete(k);
  // one device must not use up the places of all others; a whole office may share an address
  const same = [...flows].filter(([, f]) => f.ip === req.ip);
  if (same.length >= PER_ADDRESS) flows.delete(same[0][0]);
  if (flows.size >= 2000) throw new HttpError(429, 'Gerade laufen zu viele Anmeldungen. Bitte gleich noch einmal versuchen.');
  // the return is only accepted in the browser that began
  const key = crypto.randomBytes(24).toString('hex');
  flows.set(key, { ...flow, ip: req.ip, expires: Date.now() + WAIT });
  res.cookie(COOKIE, key, { httpOnly: true, sameSite: 'lax', maxAge: WAIT, path: '/api/auth/sso', secure: req.secure });
}

// a path in Nexus, never another host ("//evil", "/\evil")
const localPath = (v) => (typeof v === 'string' && /^\/(?![/\\])[^\s\\]{0,500}$/.test(v) && !v.startsWith('/api/') ? v : '/');

export const ssoRouter = express.Router();

async function start(req, res, extra) {
  const c = config();
  const { url, ...flow } = await begin({ ...c, redirect: redirectOf(c) });
  remember(res, req, { ...flow, ...extra });
  return url;
}
// the page shows a sentence of its own for each of these
const back = (res, code, page = '/') => res.redirect(`${page}?sso=${code}`);

ssoRouter.get('/start', ah(async (req, res) => {
  const c = config();
  if (!ready(c)) return back(res, 'off');
  const next = localPath(req.query.next);
  // the cookie has to be set where the service sends the browser back to
  if (req.query.here !== '1' && new URL(c.address).host !== req.headers.host) return res.redirect(`${c.address}/api/auth/sso/start?here=1&next=${encodeURIComponent(next)}`);
  try { return res.redirect(await start(req, res, { next })); } catch (e) {
    console.error('Firmenkonto:', logLine(e.message));
    return back(res, e.status === 429 ? 'busy' : 'down');
  }
}));

ssoRouter.post('/link', requireAuth, secondFactorFirst, ah(async (req, res) => {
  const c = config();
  if (!ready(c)) throw new HttpError(400, 'Die Anmeldung mit dem Firmenkonto ist nicht eingerichtet');
  if (new URL(c.address).host !== req.headers.host) throw new HttpError(400, `Öffne Nexus dafür unter ${c.address}`);
  res.json({ url: await start(req, res, { link: req.user.id }) });
}));

const find = (iss, sub) => db.prepare('SELECT l.*, u.username FROM user_logins l JOIN users u ON u.id = l.user_id WHERE l.issuer = ? AND l.subject = ?').get(iss, sub);
const labelOf = (claims) => text([claims.preferred_username, claims.email, claims.name].find((v) => typeof v === 'string' && v), 120);

function claimedGroups(c, claims) {
  const v = claims[c.groupClaim];
  const list = (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : []).filter((x) => typeof x === 'string');
  const has = new Set(list.flatMap((x) => [x, x.replace(/^\//, '')]));
  return c.map.filter((m) => has.has(m.value) && db.prepare('SELECT 1 FROM user_groups WHERE id = ?').get(m.group)).map((m) => m.group);
}
/** memberships that an admin gave by hand stay as they are */
function syncGroups(userId, wanted) {
  const next = new Set(wanted);
  const now = db.prepare('SELECT group_id, sso FROM user_group_members WHERE user_id = ?').all(userId);
  let changed = false;
  for (const m of now) if (m.sso && !next.has(m.group_id)) { db.prepare('DELETE FROM user_group_members WHERE user_id = ? AND group_id = ?').run(userId, m.group_id); changed = true; }
  for (const id of next) if (!now.some((m) => m.group_id === id)) { db.prepare('INSERT INTO user_group_members (group_id, user_id, sso) VALUES (?, ?, 1)').run(id, userId); changed = true; }
  if (changed) accountChanged(userId);
}

async function createAccount(claims) {
  const name = (labelOf(claims) || '').split('@')[0].trim().slice(0, 60);
  if (name.length < 3) throw Object.assign(new Error('Im Ausweis steht kein brauchbarer Benutzername'), { back: 'name' });
  const hash = await hashPassword(crypto.randomBytes(24).toString('base64url'));
  // somebody with that name may be another person, so the account is never taken over: its owner connects it
  if (allUsers().some((u) => u.username.toLowerCase() === name.toLowerCase())) throw Object.assign(new Error(`Das Konto ${name} gibt es schon`), { back: 'exists' });
  const id = db.transaction(() => {
    const accounts = getSetting('accounts', { lastId: 0 });
    const next = Math.max(accounts.lastId || 0, ...allUsers().map((u) => u.id)) + 1;
    db.prepare("INSERT INTO users (id, username, password_hash, is_admin, permissions, created_at, no_password) VALUES (?, ?, ?, 0, '{}', ?, 1)").run(next, name, hash, Date.now());
    setSetting('accounts', { ...accounts, lastId: next });
    return next;
  })();
  if (typeof claims.email === 'string' && /^[^\s@,;<>"]+@[^\s@,;<>"]+$/.test(claims.email)) runAs(id, () => setSetting('smtp', { to: claims.email.slice(0, 200) }));
  return id;
}

// every return asks the company's service, and nobody has to be signed in for that
const brake = rateLimit({ windowMs: 60000, limit: PER_ADDRESS, legacyHeaders: false, handler: (req, res) => back(res, 'busy') });
ssoRouter.get('/callback', brake, ah(async (req, res) => {
  const key = cookieValue(req.headers.cookie, COOKIE) || '';
  const flow = flows.get(key);
  flows.delete(key);
  res.clearCookie(COOKIE, { path: '/api/auth/sso' });
  const c = config();
  const page = flow?.link ? '/settings/security' : '/';
  if (!ready(c)) return back(res, 'off');
  if (!flow || flow.expires < Date.now() || typeof req.query.state !== 'string' || req.query.state !== flow.state) return back(res, 'expired', page);
  if (typeof req.query.code !== 'string') return back(res, req.query.error === 'access_denied' ? 'denied' : 'failed', page);
  try {
    const claims = await finish({ ...c, redirect: redirectOf(c) }, { ...flow, code: req.query.code });
    const groups = claimedGroups(c, claims);
    const known = find(claims.iss, claims.sub);
    const label = labelOf(claims);
    if (flow.link) {
      const user = userById(flow.link);
      if (!user || (known && known.user_id !== user.id)) return back(res, 'taken', page);
      db.prepare('DELETE FROM user_logins WHERE user_id = ?').run(user.id);
      db.prepare('INSERT INTO user_logins (issuer, subject, user_id, name, linked_at) VALUES (?, ?, ?, ?, ?)').run(claims.iss, claims.sub, user.id, label, Date.now());
      syncGroups(user.id, groups);
      record('login', 'Firmenkonto verbunden', label, [], { user, ip: req.ip });
      return back(res, 'linked', page);
    }
    if (c.onlyMapped && !groups.length) return back(res, 'nogroup');
    if (!known && !c.create) return back(res, 'unknown');
    const id = known?.user_id ?? await createAccount(claims);
    db.prepare('INSERT INTO user_logins (issuer, subject, user_id, name, linked_at, last_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(issuer, subject) DO UPDATE SET name = excluded.name, last_at = excluded.last_at')
      .run(claims.iss, claims.sub, id, label, Date.now(), Date.now());
    syncGroups(id, groups);
    const user = userById(id);
    if (!known) record('users', 'Konto angelegt', user.username, [{ f: 'Firmenkonto' }], { user, ip: req.ip });
    succeedLogin(req, user, [{ f: 'Firmenkonto' }]);
    startSession(req, res, id, c.days);
    return res.redirect(flow.next);
  } catch (e) {
    console.error('Firmenkonto:', logLine(e.message));
    record('login', 'Anmeldung mit dem Firmenkonto fehlgeschlagen', null, [{ f: text(e.message, 200) || 'Fehler' }], { user: null, ip: req.ip });
    return back(res, e.back || 'failed', page);
  }
}));

ssoRouter.get('/linked', requireAuth, (req, res) => {
  const l = db.prepare('SELECT name, linked_at, last_at FROM user_logins WHERE user_id = ?').get(req.user.id);
  res.json({ sso: ssoInfo(), linked: l || null });
});
ssoRouter.delete('/link', requireAuth, secondFactorFirst, (req, res) => {
  const { no_password: noPassword } = db.prepare('SELECT no_password FROM users WHERE id = ?').get(req.user.id);
  if (noPassword) throw new HttpError(400, 'Ohne Passwort kämst du danach nicht mehr hinein. Lass dir zuerst von einem Admin eines festlegen.');
  db.prepare('DELETE FROM user_logins WHERE user_id = ?').run(req.user.id);
  record('login', 'Firmenkonto getrennt', null, [], { user: req.user });
  res.json({ ok: true });
});

// ---------- settings

export const ssoSettings = express.Router();
const shown = () => { const { clientSecret, ...c } = config(); return { ...c, hasSecret: Boolean(clientSecret), redirect: c.address ? redirectOf(c) : '' }; };

function merge(b) {
  const old = config();
  const url = (v) => { const s = trimSlashes(text(v, 500) || ''); if (s && !/^https?:\/\/[^\s?#@]+$/i.test(s)) throw new HttpError(400, 'Die Adresse muss mit https:// oder http:// beginnen'); return s; };
  // some services end their name with a slash, and it counts
  const issuer = text(b.issuer, 500) || '';
  url(issuer);
  const groups = new Set(db.prepare('SELECT id FROM user_groups').all().map((g) => g.id));
  const scopes = [...new Set(['openid', ...String(b.scopes ?? old.scopes).split(/[\s,]+/)])].filter((s) => /^[\w:./-]{1,100}$/.test(s)).slice(0, 20).join(' ');
  const c = {
    enabled: Boolean(b.enabled), name: text(b.name, 40) || DEFAULTS.name, issuer, clientId: text(b.clientId, 300) || '',
    clientSecret: b.clientSecret ? String(b.clientSecret).trim().slice(0, 500) : issuer === old.issuer ? old.clientSecret : '',
    scopes, address: url(b.address).replace(/^(https?:\/\/[^/]+).*$/i, '$1'), create: Boolean(b.create), groupClaim: text(b.groupClaim, 100) || DEFAULTS.groupClaim,
    map: (Array.isArray(b.map) ? b.map : []).slice(0, 100).map((m) => ({ value: text(m?.value, 200), group: Number(m?.group) })).filter((m) => m.value && groups.has(m.group)),
    onlyMapped: Boolean(b.onlyMapped), onlySso: Boolean(b.onlySso), days: Math.min(Math.max(Math.round(Number(b.days)) || DEFAULTS.days, 1), 30),
  };
  if (c.enabled && !ready(c)) throw new HttpError(400, 'Adresse des Dienstes, Client-ID und Adresse von Nexus werden gebraucht');
  return c;
}

ssoSettings.use('/settings/oidc', adminOnly);
ssoSettings.get('/settings/oidc', (req, res) => res.json(shown()));
ssoSettings.put('/settings/oidc', ah(async (req, res) => {
  const c = merge(req.body || {});
  forgetProvider();
  if (c.enabled) await discover(c.issuer);
  setSetting('oidc', c);
  res.json(shown());
}));
ssoSettings.post('/settings/oidc/test', ah(async (req, res) => {
  const c = merge({ ...req.body, enabled: false });
  if (!c.issuer) throw new HttpError(400, 'Trage zuerst die Adresse des Dienstes ein');
  forgetProvider();
  const { doc } = await discover(c.issuer);
  res.json({ issuer: doc.issuer, host: new URL(doc.authorization_endpoint).host, groups: Array.isArray(doc.claims_supported) ? doc.claims_supported.includes(c.groupClaim) : null });
}));
