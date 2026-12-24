import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, allUsers, currentUser, db, runAs, userDir } from './db.js';
import { HttpError } from './util.js';

// trash/<id>/info.json says what it was, trash/<id>/content is the file or folder itself. versions/ is built alike.
export const TRASH_DAYS = 30;
export const VERSION_DAYS = 90;
export const VERSION_COUNT = 10;

const PLACES = {
  own: (what) => userDir(what),
  shared: (what) => path.join(DATA_DIR, `shared-${what}`),
};
const ID = /^\d{13}-[a-f0-9]{8}$/;

function box(what, place) {
  if (!Object.hasOwn(PLACES, place)) throw new HttpError(400, 'Unbekannter Ort');
  return PLACES[place](what);
}

export function moveInto(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { fs.renameSync(from, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    // on another disk
    fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

export function sizeOf(full) {
  const st = fs.lstatSync(full);
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(full).reduce((n, name) => n + sizeOf(path.join(full, name)), 0);
}

/** from: null when there is no file, only `info` */
function put(what, place, from, info) {
  const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const dir = path.join(box(what, place), id);
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(path.join(dir, 'info.json'), JSON.stringify({ ...info, size: from ? sizeOf(from) : 0, at: Date.now(), by: currentUser()?.username || null }));
    if (from) moveInto(from, path.join(dir, 'content'));
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return id;
}

function read(what, place, id) {
  if (typeof id !== 'string' || !ID.test(id)) return null;
  const dir = path.join(box(what, place), id);
  try {
    const content = path.join(dir, 'content');
    return { id, place, ...JSON.parse(fs.readFileSync(path.join(dir, 'info.json'), 'utf8')), content: fs.existsSync(content) ? content : null };
  } catch { return null; }
}

function all(what, place) {
  let names = [];
  try { names = fs.readdirSync(box(what, place)); } catch { return []; }
  return names.map((id) => read(what, place, id)).filter(Boolean).sort((a, b) => b.at - a.at);
}

function need(what, place, id) {
  const entry = read(what, place, id);
  if (!entry) throw new HttpError(404, 'Das ist nicht mehr im Papierkorb');
  return entry;
}

const drop = (what, place, id) => { if (ID.test(id)) fs.rmSync(path.join(box(what, place), id), { recursive: true, force: true }); };

export const discard = (kind, place, from, info) => put('trash', place, from, { kind, ...info });
export const trashed = (kind, place = 'own') => all('trash', place).filter((e) => e.kind === kind);
export function trashEntry(kind, place, id) {
  const entry = need('trash', place, id);
  if (entry.kind !== kind) throw new HttpError(404, 'Das ist nicht mehr im Papierkorb');
  return entry;
}
export const forgetTrash = (entry) => drop('trash', entry.place, entry.id);
export const trashSize = (place) => all('trash', place).concat(all('versions', place)).reduce((n, e) => n + (e.size || 0), 0);

export const versionsOf = (place, rel) => all('versions', place).filter((e) => e.path === rel);
export function keepVersion(place, from, rel) {
  put('versions', place, from, { path: rel, mtime: fs.statSync(from).mtimeMs });
  for (const old of versionsOf(place, rel).slice(VERSION_COUNT)) drop('versions', place, old.id);
}
export function versionEntry(place, rel, id) {
  const entry = read('versions', place, id);
  if (!entry?.content || entry.path !== rel) throw new HttpError(404, 'Diese Fassung gibt es nicht mehr');
  return entry;
}
export const forgetVersion = (entry) => drop('versions', entry.place, entry.id);

const inside = (p, folder) => p === folder || p.startsWith(`${folder}/`);
export function renameVersions(place, from, to) {
  for (const e of all('versions', place).filter((x) => inside(x.path, from))) {
    const file = path.join(box('versions', place), e.id, 'info.json');
    const info = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...info, path: to + e.path.slice(from.length) }));
  }
}
export function dropVersions(place, rel) {
  for (const e of all('versions', place)) if (inside(e.path, rel)) drop('versions', place, e.id);
}

function purge(what, place, days) {
  const old = Date.now() - days * 86400000;
  let names = [];
  try { names = fs.readdirSync(box(what, place)); } catch { return; }
  // the time is in the name, so entries whose info.json is broken go as well
  for (const id of names) if (ID.test(id) && Number(id.slice(0, 13)) < old) drop(what, place, id);
}

export function purgeTrash() {
  const old = Date.now() - TRASH_DAYS * 86400000;
  db.prepare('DELETE FROM docs WHERE deleted_at IS NOT NULL AND deleted_at < ?').run(old);
  const both = (place) => { purge('trash', place, TRASH_DAYS); purge('versions', place, VERSION_DAYS); };
  both('shared');
  for (const user of allUsers()) {
    try { runAs(user, () => both('own')); } catch (e) { console.error(`Papierkorb von ${user.username}:`, e.message); }
  }
}
