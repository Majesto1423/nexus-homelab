import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { db, keepUser, personalSchema, userDir } from '../db.js';
import { HttpError, ah, text, uploadLimit } from '../util.js';
import { TRASH_DAYS, discard, forgetTrash, moveInto, trashEntry, trashed } from '../trash.js';

// A paint layer is drawings/<id>/<layer>.png plus its strokes in <layer>.json, so the eraser can remove a whole stroke.
// The client only sends layers that changed.

personalSchema(() => {
  db.exec(`
  CREATE TABLE IF NOT EXISTS drawings (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    doc TEXT NOT NULL,
    created_at INTEGER,
    updated_at INTEGER
  );
  `);
});

export const drawingsRouter = express.Router();

const MAX_SIDE = 4096;
const MAX_LAYERS = 60;
const LAYER_ID = /^[a-z0-9]{1,24}$/;
const IMAGE_SRC = /^\/api\/images\/[a-f0-9]{24}\.(png|jpg|gif|webp|svg)$/;
const BLENDS = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten'];
const COLOR = /^#[0-9a-f]{6}$/i;

const dirOf = (id) => path.join(userDir('drawings'), String(id));
const num = (v, min, max, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const side = (v, label) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 16 || n > MAX_SIDE) throw new HttpError(400, `${label} muss zwischen 16 und ${MAX_SIDE} Pixeln liegen`);
  return n;
};

// free-warp grid: n cells per side, (n+1)² points with an x/y offset each
function cleanMesh(m) {
  if (!m || typeof m !== 'object') return null;
  const n = Math.round(Number(m.n));
  if (!(n >= 2 && n <= 8) || !Array.isArray(m.d) || m.d.length !== (n + 1) * (n + 1) * 2) return null;
  return { n, d: m.d.map((v) => num(v, -1e5, 1e5)) };
}

function cleanDoc(raw, width, height) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.layers)) throw new HttpError(400, 'Ungültige Zeichnung');
  if (raw.layers.length > MAX_LAYERS) throw new HttpError(400, `Höchstens ${MAX_LAYERS} Ebenen`);
  const seen = new Set();
  const layers = raw.layers.map((l) => {
    if (!LAYER_ID.test(String(l?.id)) || seen.has(l.id)) throw new HttpError(400, 'Ungültige Ebenen-ID');
    seen.add(l.id);
    const base = {
      id: l.id,
      name: text(l.name, 60) || 'Ebene',
      visible: l.visible !== false,
      locked: !!l.locked,
      opacity: num(l.opacity, 0, 1, 1),
      blend: BLENDS.includes(l.blend) ? l.blend : 'normal',
      rev: Math.round(num(l.rev, 0, 1e9, 0)),
    };
    if (l.type === 'image') {
      if (!IMAGE_SRC.test(String(l.src))) throw new HttpError(400, 'Ungültige Bildquelle');
      return {
        ...base, type: 'image', src: l.src,
        w: num(l.w, 1, 20000, 1), h: num(l.h, 1, 20000, 1),
        x: num(l.x, -1e5, 1e5), y: num(l.y, -1e5, 1e5),
        sx: num(l.sx, 0.001, 1000, 1), sy: num(l.sy, 0.001, 1000, 1),
        rot: num(l.rot, -100, 100), flipX: !!l.flipX, flipY: !!l.flipY,
        wrap: num(l.wrap, 0, 1), tilt: num(l.tilt, -1, 1), taper: num(l.taper, -0.6, 0.6), shade: num(l.shade, 0, 1), ink: num(l.ink, 0, 1),
        mesh: cleanMesh(l.mesh),
      };
    }
    return { ...base, type: 'paint', ops: Math.round(num(l.ops, 0, 1e7, 0)) };
  });
  return {
    version: 1,
    width, height,
    background: raw.background === null ? null : COLOR.test(String(raw.background)) ? raw.background : '#ffffff',
    layers,
    active: seen.has(raw.active) ? raw.active : layers[layers.length - 1]?.id || null,
  };
}

const getRow = (id) => {
  const row = db.prepare('SELECT * FROM drawings WHERE id = ?').get(Number(id));
  if (!row) throw new HttpError(404, 'Zeichnung nicht gefunden');
  return row;
};
const summary = (r) => ({
  id: r.id, title: r.title, width: r.width, height: r.height, created_at: r.created_at, updated_at: r.updated_at,
  layers: JSON.parse(r.doc).layers.length, thumb: fs.existsSync(path.join(dirOf(r.id), 'thumb.png')),
});

function writeAtomic(file, buf) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
}

const isPng = (buf) => buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47;

drawingsRouter.get('/drawings', (req, res) => {
  res.json(db.prepare('SELECT * FROM drawings ORDER BY updated_at DESC').all().map(summary));
});

drawingsRouter.post('/drawings', (req, res) => {
  const width = side(req.body?.width, 'Breite');
  const height = side(req.body?.height, 'Höhe');
  const title = text(req.body?.title, 100) || 'Neue Zeichnung';
  const doc = cleanDoc({
    background: req.body?.background === null ? null : req.body?.background || '#ffffff',
    layers: [{ id: 'l1', name: 'Ebene 1', type: 'paint' }],
  }, width, height);
  const now = Date.now();
  const { lastInsertRowid: id } = db.prepare('INSERT INTO drawings (title, width, height, doc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(title, width, height, JSON.stringify(doc), now, now);
  fs.mkdirSync(dirOf(id), { recursive: true });
  res.json(summary(getRow(id)));
});

drawingsRouter.get('/drawings/trash', (req, res) => {
  res.json({ days: TRASH_DAYS, items: trashed('drawing').map((e) => ({ id: e.id, place: e.place, name: e.row.title, path: `${e.row.width} × ${e.row.height}`, at: e.at, by: null, size: e.size, mayPurge: true })) });
});
drawingsRouter.post('/drawings/trash/own/:id/restore', (req, res) => {
  const entry = trashEntry('drawing', 'own', req.params.id);
  const { title, width, height, doc, created_at, updated_at } = entry.row;
  const { lastInsertRowid: id } = db.prepare('INSERT INTO drawings (title, width, height, doc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(title, width, height, doc, created_at, updated_at);
  fs.rmSync(dirOf(id), { recursive: true, force: true }); // left over from a number used before
  if (entry.content) moveInto(entry.content, dirOf(id));
  forgetTrash(entry);
  res.json({ ok: true, url: `/draw/${id}` });
});
drawingsRouter.delete('/drawings/trash/own/:id', (req, res) => {
  forgetTrash(trashEntry('drawing', 'own', req.params.id));
  res.json({ ok: true });
});
drawingsRouter.delete('/drawings/trash', (req, res) => {
  trashed('drawing').forEach(forgetTrash);
  res.json({ ok: true });
});

drawingsRouter.get('/drawings/:id', (req, res) => {
  const row = getRow(req.params.id);
  res.json({ ...summary(row), doc: JSON.parse(row.doc) });
});

drawingsRouter.patch('/drawings/:id', (req, res) => {
  const row = getRow(req.params.id);
  const title = text(req.body?.title, 100);
  if (!title) throw new HttpError(400, 'Titel fehlt');
  db.prepare('UPDATE drawings SET title = ?, updated_at = ? WHERE id = ?').run(title, Date.now(), row.id);
  res.json(summary(getRow(row.id)));
});

// multipart: `doc` (JSON), optional `title`, files `layer_<id>` (PNG), `ops_<id>` (JSON list) and `thumb` (PNG)
const saveUpload = [uploadLimit(300), keepUser(multer({ storage: multer.memoryStorage(), limits: { fileSize: 60 * 1024 * 1024, files: MAX_LAYERS * 2 + 1, fieldSize: 2 * 1024 * 1024 } }).any())];

drawingsRouter.put('/drawings/:id', saveUpload, (req, res) => {
  const row = getRow(req.params.id);
  let raw;
  try { raw = JSON.parse(req.body?.doc || ''); } catch { throw new HttpError(400, 'Ungültige Zeichnung'); }
  const doc = cleanDoc(raw, row.width, row.height);
  const dir = dirOf(row.id);
  fs.mkdirSync(dir, { recursive: true });
  const paintIds = new Set(doc.layers.filter((l) => l.type === 'paint').map((l) => l.id));
  const writes = [];
  for (const f of req.files || []) {
    const m = /^(layer|ops)_([a-z0-9]{1,24})$/.exec(f.fieldname);
    if (f.fieldname === 'thumb' || m?.[1] === 'layer') {
      if (!isPng(f.buffer)) throw new HttpError(400, 'Ebenen müssen PNG sein');
    } else if (m?.[1] === 'ops') {
      let list;
      try { list = JSON.parse(f.buffer.toString('utf8')); } catch { list = null; }
      if (!Array.isArray(list)) throw new HttpError(400, 'Ungültige Striche');
    } else throw new HttpError(400, 'Unbekannte Datei');
    if (m && (!paintIds.has(m[2]) || m[2] === 'thumb')) throw new HttpError(400, 'Unbekannte Ebene');
    writes.push([f.fieldname === 'thumb' ? 'thumb.png' : `${m[2]}.${m[1] === 'ops' ? 'json' : 'png'}`, f.buffer]);
  }
  for (const [name, buf] of writes) writeAtomic(path.join(dir, name), buf);
  for (const name of fs.readdirSync(dir)) {
    const m = /^([a-z0-9]{1,24})\.(png|json)$/.exec(name);
    if (m && m[1] !== 'thumb' && !paintIds.has(m[1])) fs.rmSync(path.join(dir, name), { force: true });
  }
  const title = text(req.body?.title, 100) || row.title;
  db.prepare('UPDATE drawings SET title = ?, doc = ?, updated_at = ? WHERE id = ?').run(title, JSON.stringify(doc), Date.now(), row.id);
  res.json(summary(getRow(row.id)));
});

drawingsRouter.post('/drawings/:id/duplicate', (req, res) => {
  const row = getRow(req.params.id);
  const now = Date.now();
  const { lastInsertRowid: id } = db.prepare('INSERT INTO drawings (title, width, height, doc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`${row.title} (Kopie)`.slice(0, 100), row.width, row.height, row.doc, now, now);
  fs.mkdirSync(dirOf(id), { recursive: true });
  if (fs.existsSync(dirOf(row.id))) {
    for (const name of fs.readdirSync(dirOf(row.id))) {
      if (/\.(png|json)$/.test(name)) fs.copyFileSync(path.join(dirOf(row.id), name), path.join(dirOf(id), name));
    }
  }
  res.json(summary(getRow(id)));
});

drawingsRouter.delete('/drawings/:id', (req, res) => {
  const row = getRow(req.params.id);
  discard('drawing', 'own', fs.existsSync(dirOf(row.id)) ? dirOf(row.id) : null, { row });
  db.prepare('DELETE FROM drawings WHERE id = ?').run(row.id);
  res.json({ ok: true });
});

const sendPng = (res, file) => {
  if (!fs.existsSync(file)) throw new HttpError(404, 'Nicht gefunden');
  res.sendFile(file, { headers: { 'Cache-Control': 'private, max-age=31536000, immutable', 'Content-Type': 'image/png' } });
};

// the client adds ?v=…, so these can be cached for good
drawingsRouter.get('/drawings/:id/thumb.png', ah(async (req, res) => {
  sendPng(res, path.join(dirOf(getRow(req.params.id).id), 'thumb.png'));
}));

drawingsRouter.get('/drawings/:id/layers/:layer.png', ah(async (req, res) => {
  if (!LAYER_ID.test(req.params.layer) || req.params.layer === 'thumb') throw new HttpError(404, 'Nicht gefunden');
  sendPng(res, path.join(dirOf(getRow(req.params.id).id), `${req.params.layer}.png`));
}));

drawingsRouter.get('/drawings/:id/layers/:layer.json', ah(async (req, res) => {
  if (!LAYER_ID.test(req.params.layer)) throw new HttpError(404, 'Nicht gefunden');
  const file = path.join(dirOf(getRow(req.params.id).id), `${req.params.layer}.json`);
  if (!fs.existsSync(file)) throw new HttpError(404, 'Nicht gefunden');
  res.sendFile(file, { headers: { 'Cache-Control': 'private, max-age=31536000, immutable', 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' } });
}));
