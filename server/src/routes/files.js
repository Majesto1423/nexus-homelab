import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { record } from '../audit.js';
import { IMAGES_DIR, SHARED_FILES_DIR, SHARED_FOLDER, filesRoot, keepUser, runAs } from '../db.js';
import {
  TRASH_DAYS, discard, dropVersions, forgetTrash, forgetVersion, keepVersion, moveInto, renameVersions, trashEntry, trashSize, trashed, versionEntry, versionsOf,
} from '../trash.js';
import { HttpError, ah, where } from '../util.js';
import { fetchFile } from '../webfetch.js';

export const filesRouter = express.Router();

function resolveInside(base, rel = '') {
  const full = path.resolve(base, '.' + path.sep + String(rel));
  if (full !== base && !full.startsWith(base + path.sep)) throw new HttpError(400, 'Ungültiger Pfad');
  return full;
}

export function locate(rel = '') {
  const parts = path.posix.normalize(`/${String(rel).replaceAll('\\', '/')}`).split('/').filter(Boolean);
  if (parts[0] === SHARED_FOLDER) return { root: SHARED_FILES_DIR, full: resolveInside(SHARED_FILES_DIR, parts.slice(1).join('/')) };
  const root = filesRoot();
  return { root, full: resolveInside(root, parts.join('/')) };
}
const pathOf = (rel) => locate(rel).full;
const placeOf = (root) => (root === SHARED_FILES_DIR ? 'shared' : 'own');
const rootOf = (place) => (place === 'shared' ? SHARED_FILES_DIR : filesRoot());
const relOf = (root, full) => path.relative(root, full).split(path.sep).join('/');
/** only what happens in the common folder is anybody else's business */
const note = (root, action, full, detail) => { if (root === SHARED_FILES_DIR) record('files', action, `${SHARED_FOLDER}/${relOf(root, full)}`, detail); };
const reserved = (dir, name) => {
  if (dir === filesRoot() && name.toLowerCase() === SHARED_FOLDER.toLowerCase()) throw new HttpError(409, `„${SHARED_FOLDER}“ ist der gemeinsame Ordner`);
  return name;
};

function cleanName(name) {
  const n = String(name || '').replace(/[/\\\0]/g, '').trim();
  if (!n || n === '.' || n === '..') throw new HttpError(400, 'Ungültiger Name');
  if (Buffer.byteLength(n) > 240) throw new HttpError(400, 'Der Name ist zu lang'); // the file system takes 255 bytes, uniqueName adds „ (2)“
  return n;
}

export function uniqueName(dir, name) {
  if (!fs.existsSync(path.join(dir, name))) return name;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!fs.existsSync(path.join(dir, candidate))) return candidate;
  }
}

// multer delivers original names as latin1; browsers send UTF-8.
const utf8Name = (name) => Buffer.from(name, 'latin1').toString('utf8');

filesRouter.get('/files', (req, res) => {
  const { root, full: dir } = locate(req.query.path);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new HttpError(404, 'Ordner nicht gefunden');
  const entries = fs.readdirSync(dir, { withFileTypes: true }).map((e) => {
    const st = fs.statSync(path.join(dir, e.name));
    return { name: e.name, dir: e.isDirectory(), size: e.isDirectory() ? null : st.size, mtime: st.mtimeMs };
  });
  if (dir === root && root !== SHARED_FILES_DIR) {
    entries.push({ name: SHARED_FOLDER, dir: true, size: null, mtime: fs.statSync(SHARED_FILES_DIR).mtimeMs, shared: true });
  }
  entries.sort((a, b) => (b.shared ? 1 : 0) - (a.shared ? 1 : 0) || (b.dir - a.dir) || a.name.localeCompare(b.name, 'de'));
  res.json(entries);
});

filesRouter.post('/files/mkdir', (req, res) => {
  const { root, full: parent } = locate(req.body?.path);
  const dir = path.join(parent, reserved(parent, cleanName(req.body?.name)));
  if (fs.existsSync(dir)) throw new HttpError(409, 'Existiert bereits');
  fs.mkdirSync(dir);
  note(root, 'Ordner angelegt', dir);
  res.json({ ok: true });
});

const fileUpload = multer({
  storage: multer.diskStorage({
    destination(req, file, cb) {
      try {
        const dir = runAs(req.user, () => pathOf(req.query.path));
        if (!fs.existsSync(dir)) throw new HttpError(404, 'Ordner nicht gefunden');
        cb(null, dir);
      } catch (e) {
        cb(e);
      }
    },
    filename(req, file, cb) {
      try {
        const dir = runAs(req.user, () => pathOf(req.query.path));
        file.wanted = runAs(req.user, () => reserved(dir, cleanName(path.basename(utf8Name(file.originalname)))));
        const name = uniqueName(dir, file.wanted);
        (req.taken ||= new Set()).add(name);
        // take the name at once: the next file of this upload may have the same one
        if (!file.stream.destroyed) fs.closeSync(fs.openSync(path.join(dir, name), 'wx'));
        cb(null, name);
      } catch (e) {
        cb(e);
      }
    },
  }),
});

filesRouter.post('/files/upload', keepUser(fileUpload.array('files')), (req, res) => {
  const { root, full: dir } = locate(req.query.path);
  const names = (req.files || []).map((f) => {
    const old = path.join(dir, f.wanted);
    // two files of the same name in one upload both stay
    const replaces = req.query.replace === '1' && f.filename !== f.wanted && !req.taken.has(f.wanted) && fs.statSync(old).isFile();
    if (replaces) {
      keepVersion(placeOf(root), old, relOf(root, old));
      fs.renameSync(f.path, old);
    }
    note(root, replaces ? 'Neue Fassung hochgeladen' : 'Datei hochgeladen', replaces ? old : f.path);
    return replaces ? f.wanted : f.filename;
  });
  res.json({ ok: true, files: names });
});

const fileAt = (rel) => {
  const { root, full } = locate(rel);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new HttpError(404, 'Datei nicht gefunden');
  return { root, full, place: placeOf(root), rel: relOf(root, full) };
};
filesRouter.get('/files/versions', (req, res) => {
  const f = fileAt(req.query.path);
  const st = fs.statSync(f.full);
  res.json({ now: { at: st.mtimeMs, size: st.size }, versions: versionsOf(f.place, f.rel).map((v) => ({ id: v.id, at: v.mtime, size: v.size, by: v.by })) });
});
filesRouter.get('/files/versions/download', (req, res) => {
  const f = fileAt(req.query.path);
  res.download(versionEntry(f.place, f.rel, req.query.id).content, path.basename(f.full), { dotfiles: 'allow' });
});
filesRouter.post('/files/versions/restore', (req, res) => {
  const f = fileAt(req.body?.path);
  const v = versionEntry(f.place, f.rel, req.body?.id);
  // the file is never missing in between: the old one is put beside it first
  const next = path.join(path.dirname(f.full), `.${v.id}`);
  fs.copyFileSync(v.content, next, fs.constants.COPYFILE_EXCL);
  keepVersion(f.place, f.full, f.rel);
  fs.renameSync(next, f.full);
  forgetVersion(v);
  note(f.root, 'Ältere Fassung wiederhergestellt', f.full);
  res.json({ ok: true });
});

const shownTrash = ({ id, place, name, path: rel, dir, size, at, by }) => ({ id, place, name, path: place === 'shared' ? [SHARED_FOLDER, rel].filter(Boolean).join('/') : rel, dir, size, at, by });
filesRouter.get('/files/trash', (req, res) => {
  const items = [...trashed('file'), ...trashed('file', 'shared')].sort((a, b) => b.at - a.at)
    .map((e) => ({ ...shownTrash(e), mayPurge: e.place === 'own' || req.user.admin }));
  res.json({ days: TRASH_DAYS, items });
});
filesRouter.post('/files/trash/:place/:id/restore', where({ place: /^(own|shared)$/i }), (req, res) => {
  const entry = trashEntry('file', req.params.place, req.params.id);
  const root = rootOf(entry.place);
  const parent = resolveInside(root, entry.path);
  fs.mkdirSync(parent, { recursive: true });
  const target = path.join(parent, uniqueName(parent, entry.name));
  moveInto(entry.content, target);
  forgetTrash(entry);
  note(root, 'Wiederhergestellt', target);
  res.json({ ok: true, path: [entry.place === 'shared' && SHARED_FOLDER, entry.path].filter(Boolean).join('/'), name: path.basename(target) });
});
function purgeFile(entry, req) {
  if (entry.place === 'shared' && !req.user.admin) throw new HttpError(403, 'Aus dem gemeinsamen Ordner löscht nur ein Admin endgültig');
  const rel = [entry.path, entry.name].filter(Boolean).join('/');
  forgetTrash(entry);
  if (!fs.existsSync(resolveInside(rootOf(entry.place), rel))) dropVersions(entry.place, rel);
  if (entry.place === 'shared') record('files', 'Endgültig gelöscht', `${SHARED_FOLDER}/${rel}`);
}
filesRouter.delete('/files/trash/:place/:id', where({ place: /^(own|shared)$/i }), (req, res) => {
  purgeFile(trashEntry('file', req.params.place, req.params.id), req);
  res.json({ ok: true });
});
filesRouter.delete('/files/trash', (req, res) => {
  for (const e of [...trashed('file'), ...(req.user.admin ? trashed('file', 'shared') : [])]) purgeFile(e, req);
  res.json({ ok: true });
});

filesRouter.get('/files/download', (req, res) => {
  const file = pathOf(req.query.path);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, 'Datei nicht gefunden');
  res.download(file, path.basename(file), { dotfiles: 'allow' });
});

// Uploaded files must never run as part of the portal: markup and scripts are sent as plain text, the rest opens in a
// script-free sandbox. Not PDFs, the browser's viewer refuses to work in one.
const ACTIVE = /\.(html?|xht|xhtml|xml|xsl|xslt|js|mjs|cjs)$/i;
const SANDBOX = "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'";
export function sendRaw(res, rel) {
  const file = pathOf(rel);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, 'Datei nicht gefunden');
  const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=60' };
  if (!/\.pdf$/i.test(file)) headers['Content-Security-Policy'] = SANDBOX;
  if (ACTIVE.test(file)) headers['Content-Type'] = 'text/plain; charset=utf-8';
  res.sendFile(file, { dotfiles: 'allow', headers });
}
filesRouter.get('/files/raw', (req, res) => sendRaw(res, req.query.path));

filesRouter.get('/files/stats', (req, res) => {
  let size = 0;
  let files = 0;
  let folders = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { folders++; walk(full); } else if (e.isFile()) { files++; size += fs.statSync(full).size; }
    }
  };
  walk(filesRoot());
  walk(SHARED_FILES_DIR);
  res.json({ size, files, folders, trash: trashSize('own') + trashSize('shared') });
});

filesRouter.post('/files/rename', (req, res) => {
  const { root, full: from } = locate(req.body?.path);
  if (from === root) throw new HttpError(400, 'Dieser Ordner kann nicht umbenannt werden');
  const to = path.join(path.dirname(from), reserved(path.dirname(from), cleanName(req.body?.name)));
  if (fs.existsSync(to)) throw new HttpError(409, 'Ein Eintrag mit diesem Namen existiert bereits');
  fs.renameSync(from, to);
  renameVersions(placeOf(root), relOf(root, from), relOf(root, to));
  note(root, 'Umbenannt', from, [{ f: 'Name', a: path.basename(from), b: path.basename(to) }]);
  res.json({ ok: true });
});

filesRouter.post('/files/share', (req, res) => {
  const { root, full: from } = locate(req.body?.path);
  if (from === root || !fs.existsSync(from)) throw new HttpError(404, 'Datei nicht gefunden');
  const target = root === SHARED_FILES_DIR ? filesRoot() : SHARED_FILES_DIR;
  const name = uniqueName(target, reserved(target, path.basename(from)));
  fs.cpSync(from, path.join(target, name), { recursive: true });
  note(target, 'Geteilt', path.join(target, name));
  res.json({ name, path: target === SHARED_FILES_DIR ? `${SHARED_FOLDER}/${name}` : name });
});

filesRouter.delete('/files', (req, res) => {
  const { root, full: target } = locate(req.query.path);
  if (target === root) throw new HttpError(400, 'Der Hauptordner kann nicht gelöscht werden');
  if (fs.existsSync(target)) {
    const name = path.basename(target);
    discard('file', placeOf(root), target, { name, path: relOf(root, path.dirname(target)), dir: fs.statSync(target).isDirectory() });
    note(root, 'Gelöscht', target);
  }
  res.json({ ok: true });
});

const IMAGE_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg' };

const imageUpload = multer({
  storage: multer.diskStorage({
    destination: IMAGES_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + IMAGE_EXT[file.mimetype]),
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(IMAGE_EXT[file.mimetype] ? null : new HttpError(400, 'Nur Bilder (PNG, JPG, GIF, WebP, SVG) erlaubt'), true),
});

filesRouter.post('/images', keepUser(imageUpload.single('file')), (req, res) => {
  if (!req.file) throw new HttpError(400, 'Keine Datei');
  res.json({ url: `/api/images/${req.file.filename}` });
});

export async function importImage(raw) {
  const { buffer, type } = await fetchFile(raw, {
    types: Object.keys(IMAGE_EXT), maxBytes: 15 * 1024 * 1024,
    wrongType: 'Die Adresse liefert kein Bild (PNG, JPG, GIF, WebP, SVG). Kopiere die Bildadresse, nicht die Seitenadresse.',
    tooBig: 'Das Bild ist größer als 15 MB',
  }).catch((e) => { throw e.privateAddress ? new HttpError(400, 'Bilder aus dem Heimnetz ruft Nexus nicht ab. Lade die Datei stattdessen hoch.') : e; });
  const name = crypto.randomBytes(12).toString('hex') + IMAGE_EXT[type];
  fs.writeFileSync(path.join(IMAGES_DIR, name), buffer);
  return `/api/images/${name}`;
}

filesRouter.post('/images/import', ah(async (req, res) => {
  res.json({ url: await importImage(req.body?.url) });
}));

filesRouter.get('/images/:name', ah(async (req, res) => {
  if (!/^[a-f0-9]{24}\.(png|jpg|gif|webp|svg)$/.test(req.params.name)) throw new HttpError(404, 'Bild nicht gefunden');
  res.sendFile(path.join(IMAGES_DIR, req.params.name), {
    maxAge: '30d',
    immutable: true,
    headers: { 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" },
  });
}));
