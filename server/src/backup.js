import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import express from 'express';
import multer from 'multer';
import { adminOnly } from './access.js';
import { record } from './audit.js';
import { encrypt, kindOf, unpackSteps } from './backupfile.js';
import { DATA_DIR, allUsers, currentUser, databaseFiles, getSetting, runAsSystem, setSetting } from './db.js';
import { alert } from './monitor.js';
import { BEFORE, RESULT, STAGE, notOurs, writeMark } from './restoreSwap.js';
import { VERSION, newer } from './updates.js';
import { HttpError, ah, isoDay, text, trimSlashes } from './util.js';
import { webdav } from './webdav.js';

const SOURCE = 'Nexus-Backup';
const HOUR = 3600000;
const DAY = 24 * HOUR;
const KEEP_BEFORE = 14 * DAY;
// below this much free space the databases themselves would soon be unable to write
const MIN_FREE = 300 * 1024 * 1024;
const MIN_PASSWORD = 10;
const NAME = /^nexus-backup-\d{4}-\d{2}-\d{2}-\d{4}(?:-\d)?(?:\.nexusbackup|\.tar\.gz)$/;
// left behind by a run that was cut off
const unfinished = (name) => name.endsWith('.part') && NAME.test(name.slice(0, -5));
const OWN_FOLDER = path.join(DATA_DIR, 'backups');
const stageDir = path.join(DATA_DIR, STAGE);

const DEFAULTS = {
  enabled: false, target: 'folder', folder: OWN_FOLDER, otherDisk: false, disk: null, url: '', user: '', pass: '', verifyTls: true,
  every: 'day', weekday: 0, hour: 3, keep: 14, encrypt: true, password: '',
};
const config = () => getSetting('backup', DEFAULTS);
const state = () => getSetting('backup-state', {});
const saveState = (more) => setSetting('backup-state', { ...state(), ...more });

const two = (n) => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${isoDay(d)}-${two(d.getHours())}${two(d.getMinutes())}`;
const freeSpace = (dir) => { const st = fs.statfsSync(dir); return st.bavail * st.bsize; };
const DISK_FULL = 'Es ist zu wenig Speicherplatz frei';
const niceError = (e) => ({ ENOSPC: DISK_FULL, EACCES: 'Nexus darf in diesen Ordner nicht schreiben', EROFS: 'Der Ordner ist schreibgeschützt', ENOENT: 'Den Ordner gibt es nicht' }[e.code] || e.message);

function watchSpace(dir, seen = () => {}) {
  let since = 0;
  let total = 0;
  return new Transform({
    transform(chunk, _, done) {
      since += chunk.length;
      total += chunk.length;
      if (since < 16 * 1024 * 1024) return done(null, chunk);
      since = 0;
      seen(total);
      try { return done(freeSpace(dir) < MIN_FREE ? new Error(DISK_FULL) : null, chunk); } catch (e) { return done(e); }
    },
  });
}

// ---------- writing

const CACHES = ['./letters', './users/*/letters'];

async function snapshot(dir) {
  for (const { name, backup } of databaseFiles()) {
    const to = path.join(dir, 'databases', name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    await backup(to);
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ app: 'nexus', format: 1, version: VERSION, created: Date.now(), users: allUsers().map((u) => u.username) }));
}

const spawned = (child, okCodes) => new Promise((resolve, reject) => {
  let said = '';
  child.stderr?.on('data', (d) => { said = `${said}${d}`.slice(-500); });
  child.on('error', reject);
  child.on('close', (code) => (okCodes.includes(code) ? resolve() : reject(new Error(`tar: ${said.trim().split('\n').at(-1) || `beendet mit ${code}`}`))));
});

/** tar stops reading at the end of the archive; the rest of the file still has to be checked */
function feed({ stdin }) {
  let open = true;
  stdin.on('error', () => { open = false; });
  stdin.on('close', () => { open = false; });
  return new Writable({
    write(chunk, _, done) {
      if (!open) return done();
      let waiting = true;
      const go = () => {
        stdin.off('close', go);
        if (waiting) done();
        waiting = false;
      };
      stdin.once('close', go);
      return stdin.write(chunk, go);
    },
    final(done) { if (open) stdin.end(); done(); },
  });
}

async function writeArchive(out, password, seen) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-backup-'));
  let tar;
  try {
    await snapshot(dir);
    const names = fs.readdirSync(DATA_DIR).filter((n) => !notOurs(n) && !n.startsWith('homelab.db')).map((n) => `./${n}`);
    tar = spawn('tar', [
      '-c', '--anchored', '--no-wildcards-match-slash', ...CACHES.map((c) => `--exclude=${c}`), '--exclude=./users/*/personal.db*',
      '-C', dir, './manifest.json', './databases', '-C', DATA_DIR, ...names,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    // 1: a file changed or vanished while it was read
    const ended = spawned(tar, [0, 1]);
    ended.catch(() => {});
    await pipeline([tar.stdout, zlib.createGzip(), ...(password ? [await encrypt(password)] : []), ...(seen ? [seen] : []), out]);
    await ended;
  } finally {
    tar?.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function verifyArchive(file, password) {
  const tar = spawn('tar', ['-t'], { stdio: ['pipe', 'ignore', 'pipe'] });
  const ended = spawned(tar, [0]);
  ended.catch(() => {});
  try {
    await pipeline([...unpackSteps(file, password), feed(tar)]);
    await ended;
  } catch (e) {
    throw new Error(`Das Backup ist nach dem Schreiben nicht lesbar: ${e.message}`);
  } finally { tar.kill(); }
}

// ---------- targets

const inside = (dir, parent) => { const rel = path.relative(parent, dir); return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
const device = (dir) => fs.statSync(dir).dev;
const diskKind = (dir) => fs.statfsSync(dir).type;
const MOUNT = 'Der Ordner muss im Container eingebunden sein, siehe README, Abschnitt „Backup“.';

function folderTarget({ folder, otherDisk, disk }) {
  const ready = () => {
    if (folder === OWN_FOLDER) fs.mkdirSync(folder, { recursive: true });
    let st;
    try { st = fs.statSync(folder); } catch { throw new HttpError(400, `Den Ordner ${folder} gibt es nicht. ${MOUNT}`); }
    if (!st.isDirectory()) throw new HttpError(400, `${folder} ist kein Ordner`);
    // without its mount the folder lies on the disk of the server, which is not always the one of the data
    if (otherDisk && (st.dev === device(DATA_DIR) || diskKind(folder) !== disk)) {
      throw new HttpError(400, `Das Laufwerk unter ${folder} ist gerade nicht eingebunden. Hast du es gewechselt, speichere das Ziel noch einmal.`);
    }
  };
  const at = (name) => path.join(folder, name);
  return {
    async check() {
      ready();
      const probe = at(`.nexus-${crypto.randomBytes(4).toString('hex')}`);
      try { fs.writeFileSync(probe, ''); fs.rmSync(probe); } catch (e) { throw new HttpError(400, niceError(e)); }
      return { sameDisk: device(folder) === device(DATA_DIR), free: freeSpace(folder) };
    },
    async list() {
      ready();
      return fs.readdirSync(folder).filter((n) => NAME.test(n)).map((name) => { const st = fs.statSync(at(name)); return { name, size: st.size, at: st.mtimeMs }; });
    },
    async store(name, password, seen) {
      ready();
      for (const old of fs.readdirSync(folder).filter(unfinished)) fs.rmSync(at(old), { force: true });
      const part = at(`${name}.part`);
      try {
        await writeArchive(fs.createWriteStream(part, { mode: 0o600 }), password, watchSpace(folder, seen));
        await verifyArchive(part, password);
        fs.renameSync(part, at(name));
      } catch (e) {
        fs.rmSync(part, { force: true });
        throw e;
      }
      return fs.statSync(at(name)).size;
    },
    async read(name) {
      ready();
      let fd;
      try { fd = fs.openSync(at(name)); } catch (e) { throw new HttpError(404, e.code === 'ENOENT' ? 'Dieses Backup gibt es nicht mehr' : niceError(e)); }
      return fs.createReadStream('', { fd });
    },
    remove: async (name) => { ready(); fs.rmSync(at(name), { force: true }); },
  };
}

function webdavTarget(c) {
  const dav = webdav(c);
  return {
    async check() {
      await dav.makeFolder();
      const probe = `nexus-test-${crypto.randomBytes(4).toString('hex')}.txt`;
      await dav.putText(probe, 'Test von Nexus');
      await dav.remove(probe);
      return { sameDisk: false, free: null };
    },
    list: async () => (await dav.list()).filter((f) => NAME.test(f.name)),
    async store(name, password, seen) {
      await dav.makeFolder();
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-backup-'));
      const file = path.join(dir, 'archive');
      try {
        await writeArchive(fs.createWriteStream(file, { mode: 0o600 }), password, watchSpace(dir, seen));
        await verifyArchive(file, password);
        const { size } = fs.statSync(file);
        for (const old of (await dav.list()).filter((f) => unfinished(f.name))) await dav.remove(old.name);
        await dav.putFile(`${name}.part`, file);
        const there = (await dav.list()).find((f) => f.name === `${name}.part`);
        if (there?.size !== size) {
          await dav.remove(`${name}.part`).catch(() => {});
          throw new Error('WebDAV: Die Datei ist auf dem Ziel nicht vollständig angekommen');
        }
        await dav.move(`${name}.part`, name);
        return size;
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    },
    read: (name) => dav.read(name),
    remove: (name) => dav.remove(name),
  };
}
const targetOf = (c) => (c.target === 'webdav' ? webdavTarget(c) : folderTarget(c));
const newestFirst = (list) => [...list].sort((a, b) => (a.name < b.name ? 1 : -1));

// ---------- a run

let busy = null;
const only = async (what, fn) => {
  if (busy) throw new HttpError(409, busy.what === 'backup' ? 'Es läuft gerade ein Backup' : 'Es wird gerade ein Backup eingelesen');
  busy = { what, since: Date.now(), bytes: 0 };
  try { return await fn((bytes) => { busy.bytes = bytes; }); } finally { busy = null; }
};

async function run() {
  const c = config();
  const started = Date.now();
  saveState({ lastTry: started });
  try {
    if (c.encrypt && !c.password) throw new HttpError(400, 'Es fehlt noch ein Backup-Passwort');
    const target = targetOf(c);
    const known = new Set((await target.list()).map((f) => f.name));
    const end = c.encrypt ? '.nexusbackup' : '.tar.gz';
    const base = `nexus-backup-${stamp()}`;
    const name = [`${base}${end}`, ...Array.from({ length: 9 }, (_, i) => `${base}-${i + 1}${end}`)].find((n) => !known.has(n));
    const size = await target.store(name, c.encrypt ? c.password : null, (bytes) => { if (busy) busy.bytes = bytes; });
    for (const old of newestFirst(await target.list()).slice(c.keep)) await target.remove(old.name);
    const { failing } = state();
    saveState({ lastOk: Date.now(), name, size, sec: Math.round((Date.now() - started) / 1000), error: null, failing: false });
    if (failing) alert('ok', SOURCE, 'Das Backup von Nexus läuft wieder');
    return name;
  } catch (e) {
    const error = niceError(e);
    const { failing } = state();
    saveState({ error, failing: true });
    if (!failing) alert('error', SOURCE, `Das Backup von Nexus ist fehlgeschlagen: ${error}`);
    throw e instanceof HttpError ? e : new HttpError(500, error);
  }
}

export function lastSlot(c, now = new Date()) {
  const slot = new Date(now.getFullYear(), now.getMonth(), now.getDate(), c.hour);
  if (c.every === 'week') slot.setDate(slot.getDate() - ((slot.getDay() - c.weekday + 7) % 7));
  if (slot > now) slot.setDate(slot.getDate() - (c.every === 'week' ? 7 : 1));
  return slot.getTime();
}
function nextSlot(c, now = new Date()) {
  const d = new Date(lastSlot(c, now));
  d.setDate(d.getDate() + (c.every === 'week' ? 7 : 1));
  return d.getTime();
}
async function runIfDue() {
  const c = config();
  const s = state();
  if (!c.enabled || busy || (s.lastOk || 0) >= lastSlot(c) || Date.now() - (s.lastTry || 0) < HOUR) return;
  await only('backup', run);
}

// ---------- restoring

const sandbox = path.join(stageDir, 'new');
const inbox = path.join(stageDir, 'upload');
const clearStage = () => fs.rmSync(stageDir, { recursive: true, force: true });
let staged = null;

/** counts what is there and throws out everything that is neither a file nor a folder */
function tidy(dir, sum = { files: 0, bytes: 0, dropped: 0 }) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) tidy(full, sum);
    else if (e.isFile()) { sum.files++; sum.bytes += fs.statSync(full).size; } else { fs.rmSync(full, { force: true }); sum.dropped++; }
  }
  return sum;
}

function checkDatabase(file, look) {
  let db;
  try {
    db = new Database(file, { readonly: true });
    if (db.pragma('quick_check(1)', { simple: true }) !== 'ok') throw new Error();
    return look(db);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, 'Eine Datenbank in diesem Backup ist beschädigt');
  } finally { db?.close(); }
}

async function unpack(file, password) {
  fs.rmSync(sandbox, { recursive: true, force: true });
  fs.mkdirSync(sandbox, { recursive: true });
  const tar = spawn('tar', ['-x', '--no-same-owner', '--no-same-permissions', '--delay-directory-restore', '-C', sandbox], { stdio: ['pipe', 'ignore', 'pipe'] });
  const ended = spawned(tar, [0]);
  ended.catch(() => {});
  try {
    await pipeline([...unpackSteps(file, password), watchSpace(DATA_DIR, (bytes) => { if (busy) busy.bytes = bytes; }), feed(tar)]);
    await ended;
  } catch (e) {
    if (e.status) throw e;
    throw new HttpError(400, e.message === DISK_FULL ? `${DISK_FULL}, um das Backup auszupacken` : 'Die Datei ist kein lesbares Backup oder beschädigt');
  } finally { tar.kill(); }
}

function inspect() {
  let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(path.join(sandbox, 'manifest.json'), 'utf8')); } catch {}
  if (manifest?.app !== 'nexus') {
    throw new HttpError(400, fs.existsSync(path.join(sandbox, 'homelab.db'))
      ? 'Dieses Archiv enthält nur die Datenbanken, keine Dateien. Wie du es von Hand einspielst, steht in der README.'
      : 'Das ist kein Nexus-Backup');
  }
  if (manifest.format !== 1 || !/^\d+\.\d+\.\d+$/.test(manifest.version) || newer(manifest.version, VERSION)) {
    throw new HttpError(400, `Das Backup stammt aus einer neueren Version von Nexus (${text(manifest.version, 20) || 'unbekannt'}). Aktualisiere Nexus zuerst.`);
  }
  const sum = tidy(sandbox);
  const databases = path.join(sandbox, 'databases');
  const users = checkDatabase(path.join(databases, 'homelab.db'), (db) => db.prepare('SELECT username, is_admin FROM users ORDER BY id').all());
  if (!users.some((u) => u.is_admin)) throw new HttpError(400, 'In diesem Backup gibt es kein Konto mit Admin-Rechten');
  const personal = path.join(databases, 'users');
  for (const id of fs.existsSync(personal) ? fs.readdirSync(personal) : []) {
    if (!/^\d+$/.test(id)) throw new HttpError(400, 'Der Aufbau dieses Backups ist unbekannt');
    checkDatabase(path.join(personal, id, 'personal.db'), () => null);
    fs.mkdirSync(path.join(sandbox, 'users', id), { recursive: true });
    fs.renameSync(path.join(personal, id, 'personal.db'), path.join(sandbox, 'users', id, 'personal.db'));
  }
  fs.renameSync(path.join(databases, 'homelab.db'), path.join(sandbox, 'homelab.db'));
  fs.rmSync(databases, { recursive: true });
  fs.rmSync(path.join(sandbox, 'manifest.json'));
  for (const name of fs.readdirSync(sandbox)) if (notOurs(name)) fs.rmSync(path.join(sandbox, name), { recursive: true });
  return { created: Number(manifest.created) || null, version: manifest.version, users: users.map((u) => u.username), files: sum.files, bytes: sum.bytes };
}

/** a folder that is a mount of its own cannot be exchanged by renaming */
function mountedApart() {
  const here = device(DATA_DIR);
  return fs.readdirSync(DATA_DIR).filter((n) => !notOurs(n) && fs.lstatSync(path.join(DATA_DIR, n)).dev !== here);
}

const receive = (get) => only('restore', async () => {
  staged = null;
  const apart = mountedApart();
  if (apart.length) throw new HttpError(400, `${apart.join(', ')} ist einzeln eingebunden. So lässt sich ein Backup nicht im Browser einspielen, siehe README.`);
  try {
    const { file, password } = await get();
    await unpack(file, password);
    fs.rmSync(inbox, { recursive: true, force: true });
    staged = inspect();
    return staged;
  } catch (e) {
    // a missing or wrong password can be typed again without uploading the file once more
    if (e.code !== 'password' && !(fs.existsSync(inbox) && kindSafe(inbox) === 'encrypted')) clearStage();
    else fs.rmSync(sandbox, { recursive: true, force: true });
    throw Object.assign(new HttpError(e.status || 500, e.status ? e.message : niceError(e)), e.code === 'password' && { code: 'password' });
  }
});
const kindSafe = (file) => { try { return kindOf(file); } catch { return null; } };

const befores = () => fs.readdirSync(DATA_DIR).filter((n) => n.startsWith(BEFORE)).sort().reverse()
  .map((name) => { const m = /(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})/.exec(name); return { name, at: m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]).getTime() : 0 }; });

function restart(mark) {
  writeMark(DATA_DIR, { phase: 'out', stamp: stamp(), by: currentUser()?.username, names: fs.readdirSync(sandbox), ...mark });
  // Docker starts it again; the exchange happens before the databases are opened
  setTimeout(() => process.kill(process.pid, 'SIGTERM'), 300);
}

function tellResult() {
  const file = path.join(DATA_DIR, RESULT);
  let r;
  try { r = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return; }
  fs.rmSync(file, { force: true });
  const from = r.created ? ` vom ${new Date(r.created).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}` : '';
  const what = r.undo ? 'Der Stand vor dem Einspielen' : `Das Backup${from}`;
  setSetting('backup-restored', { at: r.at, ok: r.ok, undo: Boolean(r.undo), created: r.created || null, error: r.error || null });
  record('backup', r.ok ? (r.undo ? 'Einspielen rückgängig gemacht' : 'Backup eingespielt') : 'Einspielen fehlgeschlagen', from.trim() || null, [], { user: { id: null, username: r.by } });
  alert(r.ok ? 'ok' : 'error', SOURCE, r.ok ? `${what} wurde eingespielt` : `${what} konnte nicht eingespielt werden, es gilt weiter der bisherige Stand. Der Grund steht unter Einstellungen → Backup.`);
}

function purgeBefores() {
  for (const { name, at } of befores()) if (Date.now() - at > KEEP_BEFORE) fs.rmSync(path.join(DATA_DIR, name), { recursive: true, force: true });
}

export function startBackup() {
  try { tellResult(); clearStage(); } catch (e) { console.error('Backup:', e.message); }
  const round = () => runAsSystem(async () => { purgeBefores(); await runIfDue(); }).catch((e) => console.error('Backup:', e.message));
  setTimeout(round, 90 * 1000);
  setInterval(round, 10 * 60000);
}

// ---------- API

function merge(b) {
  const old = config();
  const whole = (v, min, max, normal) => { const n = Math.round(Number(v ?? normal)); return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : normal; };
  const c = {
    enabled: Boolean(b.enabled ?? old.enabled),
    target: b.target === 'webdav' ? 'webdav' : 'folder',
    folder: path.resolve('/', text(b.folder, 500) || OWN_FOLDER),
    otherDisk: false,
    disk: null,
    url: trimSlashes(text(b.url, 1000) || ''),
    user: text(b.user) || '',
    pass: b.pass ? String(b.pass).slice(0, 500) : old.pass,
    verifyTls: b.verifyTls !== false,
    every: b.every === 'week' ? 'week' : 'day',
    weekday: whole(b.weekday, 0, 6, old.weekday),
    hour: whole(b.hour, 0, 23, old.hour),
    keep: whole(b.keep, 1, 365, old.keep),
    encrypt: b.encrypt !== false,
    password: b.password ? String(b.password).slice(0, 500) : old.password,
  };
  if (c.target === 'webdav') {
    if (!/^https?:\/\/[^/]/i.test(c.url)) throw new HttpError(400, 'Die WebDAV-Adresse muss mit https:// oder http:// beginnen');
    // the stored password only goes to the server it was typed for
    if (!b.pass && c.url !== old.url) c.pass = '';
  } else if (inside(c.folder, DATA_DIR) && !inside(c.folder, OWN_FOLDER)) {
    throw new HttpError(400, `Im Datenordner von Nexus ist nur ${OWN_FOLDER} möglich`);
  }
  if (b.password && String(b.password).length < MIN_PASSWORD) throw new HttpError(400, `Das Backup-Passwort braucht mindestens ${MIN_PASSWORD} Zeichen`);
  if (c.encrypt && !c.password) throw new HttpError(400, 'Lege ein Backup-Passwort fest oder schalte die Verschlüsselung aus');
  return c;
}

const shown = () => {
  const c = config();
  const { pass, password, ...rest } = c;
  const s = state();
  return {
    settings: { ...rest, hasPass: Boolean(pass), hasPassword: Boolean(password) },
    ownFolder: OWN_FOLDER,
    state: { lastOk: s.lastOk || null, lastTry: s.lastTry || null, name: s.name || null, size: s.size || null, sec: s.sec ?? null, error: s.error || null },
    next: c.enabled ? nextSlot(c) : null,
    running: busy,
    staged,
    befores: befores(),
    restored: getSetting('backup-restored', null),
  };
};
export const backupState = () => { const { settings, state: s, next } = shown(); return { enabled: settings.enabled, target: settings.target, lastOk: s.lastOk, error: s.error, next }; };

export const backupRouter = express.Router();
const admin = express.Router();
backupRouter.use('/backup', adminOnly, admin);

admin.get('/state', (req, res) => res.json(shown()));

admin.put('/settings', ah(async (req, res) => {
  const c = merge(req.body || {});
  let checked = null;
  if (c.enabled) {
    checked = await targetOf(c).check();
    c.otherDisk = c.target === 'folder' && !checked.sameDisk;
    c.disk = c.otherDisk ? diskKind(c.folder) : null;
  }
  const before = config();
  setSetting('backup', c);
  const place = (x) => (x.target === 'webdav' ? x.url : x.folder);
  record('backup', 'Einstellungen geändert', null, [
    ...(before.enabled !== c.enabled ? [{ f: 'Automatisches Backup', a: before.enabled ? 'an' : 'aus', b: c.enabled ? 'an' : 'aus' }] : []),
    ...(place(before) !== place(c) ? [{ f: 'Ziel', a: place(before), b: place(c) }] : []),
    ...(before.encrypt !== c.encrypt ? [{ f: 'Verschlüsselung', a: before.encrypt ? 'an' : 'aus', b: c.encrypt ? 'an' : 'aus' }] : []),
    ...(before.password !== c.password ? [{ f: 'Backup-Passwort geändert' }] : []),
  ]);
  res.json({ ...shown(), checked });
}));

admin.post('/test', ah(async (req, res) => res.json(await targetOf(merge({ ...req.body, enabled: true })).check())));

admin.post('/run', (req, res, next) => {
  const c = config();
  if (busy) return next(new HttpError(409, 'Es läuft gerade ein Backup'));
  if (c.encrypt && !c.password) return next(new HttpError(400, 'Lege zuerst ein Backup-Passwort fest'));
  record('backup', 'Backup gestartet');
  runAsSystem(() => only('backup', run)).catch((e) => console.error('Backup:', e.message));
  return res.json(shown());
});

admin.get('/files', ah(async (req, res) => res.json(newestFirst(await targetOf(config()).list()))));

const named = (v) => { if (typeof v !== 'string' || !NAME.test(v)) throw new HttpError(400, 'Ungültiger Dateiname'); return v; };
const attach = (res, name) => res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });

admin.get('/files/:name', ah(async (req, res) => {
  const name = named(req.params.name);
  const from = await targetOf(config()).read(name);
  record('backup', 'Backup heruntergeladen', name);
  await pipeline(from, attach(res, name)).catch((e) => console.error('Backup herunterladen:', e.message));
}));

admin.delete('/files/:name', ah(async (req, res) => {
  const name = named(req.params.name);
  await targetOf(config()).remove(name);
  record('backup', 'Backup gelöscht', name);
  res.json({ ok: true });
}));

admin.get('/download', ah((req, res) => only('backup', async (seen) => {
  const c = config();
  const locked = c.encrypt && c.password;
  const name = `nexus-backup-${stamp()}${locked ? '.nexusbackup' : '.tar.gz'}`;
  record('backup', 'Alles heruntergeladen', name);
  attach(res, name);
  try { await writeArchive(res, locked ? c.password : null, watchSpace(os.tmpdir(), seen)); } catch (e) {
    console.error('Backup herunterladen:', e.message);
    // cut off, so that the browser does not take half a file for a whole one
    res.destroy();
  }
})));

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, done) => { try { clearStage(); fs.mkdirSync(stageDir, { recursive: true }); done(null, stageDir); } catch (e) { done(e); } },
    filename: (req, file, done) => done(null, 'upload'),
  }),
  limits: { files: 1, fields: 0 },
}).single('file');
const roomFor = (req, res, next) => {
  if (busy) return next(new HttpError(409, 'Es läuft gerade ein Backup'));
  // the packed file and what is in it lie side by side for a moment
  return next(Number(req.headers['content-length']) * 2 > freeSpace(DATA_DIR) - MIN_FREE ? new HttpError(413, `${DISK_FULL}, um dieses Backup einzuspielen`) : undefined);
};

admin.post('/restore/upload', roomFor, upload, (req, res, next) => {
  staged = null;
  if (!req.file) return next(new HttpError(400, 'Es wurde keine Datei hochgeladen'));
  const kind = kindSafe(inbox);
  if (!kind) { clearStage(); return next(new HttpError(400, 'Das ist kein Nexus-Backup')); }
  return res.json({ encrypted: kind === 'encrypted', size: req.file.size });
});

admin.post('/restore/check', ah(async (req, res) => {
  const { name, password } = req.body || {};
  const typed = typeof password === 'string' && password ? password : null;
  res.json(await receive(async () => {
    if (!name) {
      if (!fs.existsSync(inbox)) throw new HttpError(400, 'Lade zuerst ein Backup hoch');
      return { file: inbox, password: typed };
    }
    const c = config();
    clearStage();
    fs.mkdirSync(stageDir, { recursive: true });
    await pipeline(await targetOf(c).read(named(name)), watchSpace(DATA_DIR), fs.createWriteStream(inbox, { mode: 0o600 }));
    return { file: inbox, password: typed || c.password };
  }));
}));

admin.post('/restore/apply', (req, res, next) => {
  if (busy) return next(new HttpError(409, 'Es läuft gerade ein Backup'));
  if (!staged || !fs.existsSync(sandbox)) return next(new HttpError(409, 'Es ist kein Backup vorbereitet. Wähle es noch einmal aus.'));
  record('backup', 'Einspielen gestartet', staged.created ? new Date(staged.created).toLocaleString('de-DE') : null);
  restart({ created: staged.created });
  return res.json({ restarting: true });
});

admin.delete('/restore', (req, res, next) => {
  if (busy) return next(new HttpError(409, 'Es wird gerade ein Backup eingelesen'));
  staged = null;
  clearStage();
  return res.json(shown());
});

const before = (name) => { const b = befores().find((x) => x.name === name); if (!b) throw new HttpError(404, 'Diesen Stand gibt es nicht mehr'); return b; };

admin.post('/before/:name/restore', (req, res, next) => {
  if (busy) return next(new HttpError(409, 'Es läuft gerade ein Backup'));
  const { name } = before(req.params.name);
  staged = null;
  clearStage();
  fs.mkdirSync(stageDir, { recursive: true });
  fs.renameSync(path.join(DATA_DIR, name), sandbox);
  record('backup', 'Einspielen wird rückgängig gemacht');
  restart({ undo: true });
  return res.json({ restarting: true });
});

admin.delete('/before/:name', ah(async (req, res) => {
  const { name } = before(req.params.name);
  await fs.promises.rm(path.join(DATA_DIR, name), { recursive: true, force: true });
  record('backup', 'Alten Stand gelöscht', name);
  res.json(shown());
}));
