import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { IMAGES_DIR, SHARED_FILES_DIR, SHARED_FOLDER, filesRoot, keepUser, runAs } from '../db.js';
import { HttpError, ah } from '../util.js';
import { fetchFile } from '../webfetch.js';

export const filesRouter = express.Router();

function resolveInside(base, rel = '') {
  const full = path.resolve(base, '.' + path.sep + String(rel));
  if (full !== base && !full.startsWith(base + path.sep)) throw new HttpError(400, 'Ungültiger Pfad');
  return full;
}

// Everybody has own files. The folder "Gemeinsam" in the root is the same for all; it is stored elsewhere.
// Returns the full path and the root it lies in.
export function locate(rel = '') {
  const parts = path.posix.normalize(`/${String(rel).replaceAll('\\', '/')}`).split('/').filter(Boolean);
  if (parts[0] === SHARED_FOLDER) return { root: SHARED_FILES_DIR, full: resolveInside(SHARED_FILES_DIR, parts.slice(1).join('/')) };
  const root = filesRoot();
  return { root, full: resolveInside(root, parts.join('/')) };
}
const pathOf = (rel) => locate(rel).full;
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

function uniqueName(dir, name) {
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
  const parent = pathOf(req.body?.path);
  const dir = path.join(parent, reserved(parent, cleanName(req.body?.name)));
  if (fs.existsSync(dir)) throw new HttpError(409, 'Existiert bereits');
  fs.mkdirSync(dir);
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
        const name = uniqueName(dir, runAs(req.user, () => reserved(dir, cleanName(path.basename(utf8Name(file.originalname))))));
        // take the name at once: the next file of this upload may be called the same and arrives before this one is written
        if (!file.stream.destroyed) fs.closeSync(fs.openSync(path.join(dir, name), 'wx'));
        cb(null, name);
      } catch (e) {
        cb(e);
      }
    },
  }),
});

filesRouter.post('/files/upload', keepUser(fileUpload.array('files')), (req, res) => {
  res.json({ ok: true, files: (req.files || []).map((f) => f.filename) });
});

filesRouter.get('/files/download', (req, res) => {
  const file = pathOf(req.query.path);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, 'Datei nicht gefunden');
  res.download(file, path.basename(file), { dotfiles: 'allow' });
});

// inline view for the preview dialog. Uploaded files must never run as part of the portal: markup and scripts
// are sent as plain text, and everything except PDFs (the browser's PDF viewer refuses to work in a sandbox)
// opens in a script-free sandbox with its own origin, so even an XML or SVG file with a script in it stays inert.
const ACTIVE = /\.(html?|xht|xhtml|xml|xsl|xslt|js|mjs|cjs)$/i;
const SANDBOX = "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'";
filesRouter.get('/files/raw', (req, res) => {
  const file = pathOf(req.query.path);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, 'Datei nicht gefunden');
  const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=60' };
  if (!/\.pdf$/i.test(file)) headers['Content-Security-Policy'] = SANDBOX;
  if (ACTIVE.test(file)) headers['Content-Type'] = 'text/plain; charset=utf-8';
  res.sendFile(file, { dotfiles: 'allow', headers });
});

// size and number of the own files and the common ones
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
  res.json({ size, files, folders });
});

filesRouter.post('/files/rename', (req, res) => {
  const { root, full: from } = locate(req.body?.path);
  if (from === root) throw new HttpError(400, 'Dieser Ordner kann nicht umbenannt werden');
  const to = path.join(path.dirname(from), reserved(path.dirname(from), cleanName(req.body?.name)));
  if (fs.existsSync(to)) throw new HttpError(409, 'Ein Eintrag mit diesem Namen existiert bereits');
  fs.renameSync(from, to);
  res.json({ ok: true });
});

// from the own files into "Gemeinsam", or from there to the own ones
filesRouter.post('/files/share', (req, res) => {
  const { root, full: from } = locate(req.body?.path);
  if (from === root || !fs.existsSync(from)) throw new HttpError(404, 'Datei nicht gefunden');
  const target = root === SHARED_FILES_DIR ? filesRoot() : SHARED_FILES_DIR;
  const name = uniqueName(target, reserved(target, path.basename(from)));
  fs.cpSync(from, path.join(target, name), { recursive: true });
  res.json({ name, path: target === SHARED_FILES_DIR ? `${SHARED_FOLDER}/${name}` : name });
});

filesRouter.delete('/files', (req, res) => {
  const { root, full: target } = locate(req.query.path);
  if (target === root) throw new HttpError(400, 'Der Hauptordner kann nicht gelöscht werden');
  fs.rmSync(target, { recursive: true, force: true });
  res.json({ ok: true });
});

// ---------- Images embedded in docs ----------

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

// copy an image from the web so it keeps working when the original goes away; only from the internet (webfetch.js)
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
