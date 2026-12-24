import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { allUsers, currentUser, db, filesRoot, keepUser, personalSchema, runAs, userDir } from '../db.js';
import { HttpError, ah, isoDay, text, optDate, uploadLimit } from '../util.js';
import { TRASH_DAYS, discard, forgetTrash, keepVersion, moveInto, trashEntry, trashed } from '../trash.js';
import { uniqueName } from './files.js';
// planner.js creates its tables (tasks, task_lists) on import; ours refer to them
import './planner.js';

personalSchema(() => {
  db.exec(`
  CREATE TABLE IF NOT EXISTS letters (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    sender TEXT,
    category TEXT,
    letter_date TEXT,
    received_date TEXT,
    due_date TEXT,
    remind INTEGER,
    status TEXT NOT NULL DEFAULT 'open',
    notes TEXT,
    file TEXT,
    pages INTEGER DEFAULT 0,
    size INTEGER DEFAULT 0,
    stamp INTEGER,
    ocr_state TEXT DEFAULT 'pending',
    ocr_text TEXT,
    ocr_error TEXT,
    date_guess TEXT,
    task_id INTEGER,
    created_at INTEGER,
    updated_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_letters_date ON letters(received_date);
  `);
  db.prepare("UPDATE letters SET ocr_state = 'pending' WHERE ocr_state = 'running'").run();
});

export const lettersRouter = express.Router();

const ROOT = 'Briefe';
const MAX_PAGES = 40;
const OCR_PAGES = 15;

export const CATEGORIES = ['Bank', 'Versicherung', 'Behörde', 'Steuer', 'Arzt', 'Vermieter', 'Arbeit', 'Verträge', 'Rechnung', 'Sonstiges'];

const optRemind = (v) => {
  if (v === '' || v == null || v === 'null') return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0 || n > 60 * 24 * 14) throw new HttpError(400, 'Ungültige Erinnerung');
  return n;
};
const safeName = (s, max = 60) => String(s || '').replace(/[/\\\0:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();

function run(cmd, args, { timeout = 120000, maxBuffer = 16 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer, env: { ...process.env, OMP_THREAD_LIMIT: '1' } }, (err, stdout, stderr) => {
      if (err) {
        err.message = err.code === 'ENOENT' ? `${cmd} ist nicht installiert` : (String(stderr || '').trim().split('\n').pop() || err.message);
        reject(err);
      } else resolve(String(stdout));
    });
  });
}

export function jpegInfo(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const m = buf[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), comps: buf[i + 9] };
    }
    i += 2 + len;
  }
  return null;
}

const pdfString = (s) => `<FEFF${Buffer.from(String(s), 'utf16le').swap16().toString('hex').toUpperCase()}>`;

// the JPEG data goes in unchanged (DCTDecode)
export function pdfFromJpegs(images, title) {
  const chunks = [];
  const offsets = [];
  let size = 0;
  const push = (b) => { const buf = Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1'); chunks.push(buf); size += buf.length; };
  const obj = (n, body) => { offsets[n] = size; push(`${n} 0 obj\n`); for (const part of [].concat(body)) push(part); push('\nendobj\n'); };

  push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  const pageIds = images.map((_, i) => 4 + i * 3);
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${images.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`);
  obj(3, `<< /Title ${pdfString(title || 'Brief')} /Producer (Nexus) /CreationDate (D:${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}) >>`);
  images.forEach(({ buf, width, height, comps }, i) => {
    const long = 841.89;
    const scale = long / Math.max(width, height);
    const w = (width * scale).toFixed(2);
    const h = (height * scale).toFixed(2);
    const id = pageIds[i];
    const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    obj(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
    obj(id + 1, [`<< /Length ${content.length} >>\nstream\n`, content, '\nendstream']);
    obj(id + 2, [
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /${comps === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${buf.length} >>\nstream\n`,
      buf, '\nendstream',
    ]);
  });
  const count = 4 + images.length * 3;
  const xref = size;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

const absPath = (rel) => {
  const root = filesRoot();
  const full = path.resolve(root, `.${path.sep}${rel}`);
  if (!full.startsWith(root + path.sep)) throw new HttpError(400, 'Ungültiger Pfad');
  return full;
};
const fileOf = (l) => {
  if (!l.file) return null;
  const full = absPath(l.file);
  return fs.existsSync(full) ? full : null;
};

function wantedName(l) {
  const day = l.letter_date || l.received_date || isoDay();
  const parts = [day, safeName(l.sender, 50), safeName(l.title, 70)].filter(Boolean);
  return { folder: path.join(ROOT, day.slice(0, 4)), name: `${parts[0]} ${parts.slice(1).join(' – ')}`.trim() };
}

function uniqueIn(dir, stem, ext, keep) {
  let name = `${stem}${ext}`;
  for (let i = 1; fs.existsSync(path.join(dir, name)) && path.join(dir, name) !== keep; i++) name = `${stem} (${i})${ext}`;
  return name;
}

function placeFile(l, buf) {
  const { folder, name } = wantedName(l);
  const dir = path.join(filesRoot(), folder);
  fs.mkdirSync(dir, { recursive: true });
  const current = fileOf(l);
  const target = path.join(dir, uniqueIn(dir, name, '.pdf', current));
  if (buf) {
    if (current) keepVersion('own', current, path.relative(filesRoot(), target).split(path.sep).join('/'));
    fs.writeFileSync(target, buf);
  } else if (current && current !== target) {
    fs.renameSync(current, target);
  } else if (!current) {
    return l.file;
  }
  return path.relative(filesRoot(), target).split(path.sep).join('/');
}

const cacheDir = (id) => path.join(userDir('letters'), String(Number(id)));
const clearCache = (id) => fs.rmSync(cacheDir(id), { recursive: true, force: true });

const rendering = new Map();
function renderPage(l, page, kind) {
  const file = fileOf(l);
  if (!file) throw new HttpError(404, 'Die PDF-Datei wurde verschoben oder gelöscht');
  const dir = cacheDir(l.id);
  const base = path.join(dir, `${kind}-${l.stamp}-${page}`);
  const out = `${base}.jpg`;
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (rendering.has(out)) return rendering.get(out);
  fs.mkdirSync(dir, { recursive: true });
  const job = run('pdftoppm', ['-jpeg', '-jpegopt', `quality=${kind === 'thumb' ? 78 : 84}`, '-f', String(page), '-l', String(page),
    '-scale-to', kind === 'thumb' ? '520' : '1700', '-singlefile', file, base], { timeout: 60000 })
    .then(() => out)
    .finally(() => rendering.delete(out));
  rendering.set(out, job);
  return job;
}

async function pageCount(file) {
  const info = await run('pdfinfo', [file], { timeout: 30000 });
  const m = info.match(/^Pages:\s+(\d+)/m);
  if (!m) throw new Error('Seitenzahl nicht lesbar');
  return Number(m[1]);
}

const MONTHS = { januar: 1, jänner: 1, februar: 2, märz: 3, maerz: 3, april: 4, mai: 5, juni: 6, juli: 7, august: 8, september: 9, oktober: 10, november: 11, dezember: 12 };
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function guessDate(txt, today = isoDay()) {
  const found = [];
  const re = /(?<![\d.])(\d{1,2})\.\s?(?:(\d{1,2})\.\s?|([A-Za-zÄÖÜäöü]{3,9})\.?\s)(\d{4}|\d{2})(?![\d])/g;
  let m;
  while ((m = re.exec(txt || '')) && found.length < 12) {
    const day = Number(m[1]);
    const month = m[2] ? Number(m[2]) : MONTHS[m[3].toLowerCase()] || MONTHS[Object.keys(MONTHS).find((k) => k.startsWith(m[3].toLowerCase().slice(0, 3)))];
    let year = Number(m[4]);
    if (year < 100) year += 2000;
    if (!month || month > 12 || day < 1 || day > 31) continue;
    const d = iso(year, month, day);
    const t = new Date(`${d}T00:00:00Z`);
    if (Number.isNaN(t.getTime()) || t.getUTCDate() !== day) continue;
    const diff = (t - new Date(`${today}T00:00:00Z`)) / 86400000;
    if (diff > 14 || diff < -365 * 3) continue;
    found.push({ d, at: m.index });
  }
  return found[0]?.d || null;
}

const tidy = (s) => String(s || '').replace(/\f/g, '\n\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

async function ocrLetter(l) {
  const file = fileOf(l);
  if (!file) throw new Error('Die PDF-Datei fehlt');
  // PDFs from a computer usually carry their text already
  let digital = '';
  try { digital = tidy(await run('pdftotext', ['-layout', '-l', String(OCR_PAGES), file, '-'], { timeout: 60000 })); } catch {}
  if (digital.replace(/\s/g, '').length >= 60 * Math.min(l.pages || 1, OCR_PAGES)) return digital;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-ocr-'));
  try {
    const out = [];
    for (let p = 1; p <= Math.min(l.pages || 1, OCR_PAGES); p++) {
      const base = path.join(tmp, `p${p}`);
      await run('pdftoppm', ['-r', '300', '-gray', '-png', '-f', String(p), '-l', String(p), '-singlefile', file, base], { timeout: 90000 });
      out.push(tidy(await run('tesseract', [`${base}.png`, 'stdout', '-l', 'deu', '--psm', '3'], { timeout: 240000 })));
      fs.rmSync(`${base}.png`, { force: true });
    }
    return out.filter(Boolean).join('\n\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// one at a time, also across the accounts: text recognition needs the whole processor
let ocrBusy = false;
let ocrAgain = false;
async function ocrQueue() {
  ocrAgain = true;
  if (ocrBusy) return;
  ocrBusy = true;
  try {
    while (ocrAgain) {
      ocrAgain = false;
      for (const user of allUsers()) await runAs(user, ocrLetters);
    }
  } finally {
    ocrBusy = false;
  }
}

async function ocrLetters() {
  for (;;) {
    const l = db.prepare("SELECT * FROM letters WHERE ocr_state = 'pending' ORDER BY id LIMIT 1").get();
    if (!l) break;
    db.prepare("UPDATE letters SET ocr_state = 'running', ocr_error = NULL WHERE id = ?").run(l.id);
    try {
      const txt = (await ocrLetter(l)).slice(0, 400000);
      const still = db.prepare('SELECT stamp FROM letters WHERE id = ?').get(l.id);
      if (!still || still.stamp !== l.stamp) continue;
      db.prepare("UPDATE letters SET ocr_state = 'done', ocr_text = ?, date_guess = ? WHERE id = ?").run(txt, guessDate(txt.slice(0, 4000)), l.id);
    } catch (e) {
      console.error(`Brief ${l.id}: Texterkennung fehlgeschlagen:`, e.message);
      db.prepare("UPDATE letters SET ocr_state = CASE WHEN stamp = ? THEN 'failed' ELSE ocr_state END, ocr_error = ? WHERE id = ?").run(l.stamp, String(e.message).slice(0, 300), l.id);
    }
  }
}

export function startLetters() {
  ocrQueue().catch((e) => console.error('Briefe: OCR-Warteschlange', e));
}

const taskTitle = (l) => `Frist: ${l.title}${l.sender ? ` (${l.sender})` : ''}`.slice(0, 200);

function syncTask(l) {
  const task = l.task_id ? db.prepare('SELECT * FROM tasks WHERE id = ?').get(l.task_id) : null;
  const now = Date.now();
  if (!l.due_date || (!task && l.status === 'done')) {
    if (task && !task.done_at) db.prepare('DELETE FROM shared.tasks WHERE id = ?').run(task.id);
    if (l.task_id) db.prepare('UPDATE letters SET task_id = NULL WHERE id = ?').run(l.id);
    return;
  }
  const notes = [l.sender && `Absender: ${l.sender}`, l.letter_date && `Brief vom ${l.letter_date.split('-').reverse().join('.')}`, 'Brief in Nexus: Dokumente → Briefe'].filter(Boolean).join('\n');
  const doneAt = l.status === 'done' ? (task?.done_at || now) : null;
  if (task) {
    db.prepare('UPDATE shared.tasks SET title = ?, notes = ?, due_date = ?, due_time = NULL, remind = ?, done_at = ?, link_type = ?, link_id = ?, updated_at = ? WHERE id = ?')
      .run(taskTitle(l), notes, l.due_date, l.remind, doneAt, 'letter', String(l.id), now, task.id);
    return;
  }
  const list = db.prepare("SELECT id FROM task_lists WHERE archived = 0 AND kind = 'tasks' ORDER BY sort, id LIMIT 1").get();
  if (!list) return;
  const sort = (db.prepare('SELECT MIN(sort) AS m FROM tasks WHERE list_id = ? AND parent_id IS NULL').get(list.id).m ?? 1) - 1;
  const { lastInsertRowid } = db.prepare(`INSERT INTO shared.tasks (list_id, title, notes, due_date, priority, remind, done_at, sort, link_type, link_id, owner_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, 2, ?, ?, ?, 'letter', ?, ?, ?, ?)`).run(list.id, taskTitle(l), notes, l.due_date, l.remind, doneAt, sort, String(l.id), currentUser().id, now, now);
  db.prepare('UPDATE letters SET task_id = ? WHERE id = ?').run(lastInsertRowid, l.id);
}

const STAMP = () => Date.now();

function shape(l, full = false) {
  const task = l.task_id ? db.prepare('SELECT id, done_at, due_date FROM tasks WHERE id = ?').get(l.task_id) : null;
  const out = {
    id: l.id, title: l.title, sender: l.sender, category: l.category, letter_date: l.letter_date, received_date: l.received_date,
    due_date: l.due_date, remind: l.remind, status: l.status, notes: l.notes, file: l.file, pages: l.pages, size: l.size,
    ocr_state: l.ocr_state, date_guess: l.date_guess, task_id: task?.id || null,
    missing: !!l.file && !fileOf(l),
    thumb: l.file ? `/api/letters/${l.id}/thumb?v=${l.stamp}` : null,
    created_at: l.created_at, updated_at: l.updated_at,
  };
  if (full) {
    out.ocr_text = l.ocr_text;
    out.ocr_error = l.ocr_error;
    out.page_urls = Array.from({ length: l.pages || 0 }, (_, i) => `/api/letters/${l.id}/page/${i + 1}?v=${l.stamp}`);
  } else if (l.snippet) out.snippet = l.snippet;
  return out;
}

const get = (id) => {
  const l = db.prepare('SELECT * FROM letters WHERE id = ?').get(Number(id));
  if (!l) throw new HttpError(404, 'Brief nicht gefunden');
  return l;
};

function values(b, prev = {}) {
  const v = { ...prev };
  if ('title' in b || !prev.id) {
    v.title = text(b.title, 160);
    if (!v.title) throw new HttpError(400, 'Bitte einen Betreff angeben');
  }
  if ('sender' in b) v.sender = text(b.sender, 120);
  if ('category' in b) v.category = text(b.category, 40);
  if ('letter_date' in b) v.letter_date = optDate(b.letter_date, 'Briefdatum');
  if ('received_date' in b) v.received_date = optDate(b.received_date, 'Eingangsdatum');
  if (!v.received_date) v.received_date = isoDay();
  if ('due_date' in b) v.due_date = optDate(b.due_date, 'Frist');
  if ('remind' in b) v.remind = optRemind(b.remind);
  if ('status' in b) v.status = b.status === 'done' ? 'done' : 'open';
  if ('notes' in b) v.notes = text(b.notes, 20000);
  return v;
}

function snippetOf(txt, q) {
  const i = (txt || '').toLowerCase().indexOf(q);
  if (i < 0) return null;
  const start = Math.max(0, i - 50);
  const flat = txt.slice(start, i + q.length + 80).replace(/\s+/g, ' ').trim();
  return `${start ? '…' : ''}${flat}…`;
}

lettersRouter.get('/letters', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  let rows = db.prepare('SELECT * FROM letters ORDER BY COALESCE(letter_date, received_date) DESC, id DESC').all();
  if (q) {
    const words = q.split(/\s+/);
    rows = rows.filter((l) => {
      const hay = [l.title, l.sender, l.category, l.notes, l.ocr_text].filter(Boolean).join(' ').toLowerCase();
      return words.every((w) => hay.includes(w));
    }).map((l) => {
      const head = [l.title, l.sender, l.category].filter(Boolean).join(' ').toLowerCase();
      return words.every((w) => head.includes(w)) ? l : { ...l, snippet: snippetOf(l.ocr_text || l.notes, words.find((w) => !head.includes(w))) };
    });
  }
  res.json({ letters: rows.map((l) => shape(l)), categories: CATEGORIES });
});

lettersRouter.get('/letters/trash', (req, res) => {
  res.json({ days: TRASH_DAYS, items: trashed('letter').map((e) => ({ id: e.id, place: e.place, name: e.row.title, path: e.row.sender || '', at: e.at, by: null, size: e.size, mayPurge: true })) });
});
lettersRouter.post('/letters/trash/own/:id/restore', (req, res) => {
  const entry = trashEntry('letter', 'own', req.params.id);
  const { id: _, task_id: __, ...row } = entry.row;
  if (entry.content && row.file) {
    const dir = path.join(filesRoot(), path.dirname(row.file));
    fs.mkdirSync(dir, { recursive: true });
    const name = uniqueName(dir, path.basename(row.file));
    moveInto(entry.content, path.join(dir, name));
    row.file = path.posix.join(path.posix.dirname(row.file), name);
  }
  const keys = Object.keys(row).filter((k) => /^[a-z_]+$/.test(k));
  const { lastInsertRowid } = db.prepare(`INSERT INTO letters (${keys.join(', ')}) VALUES (${keys.map((k) => `@${k}`).join(', ')})`).run(row);
  forgetTrash(entry);
  syncTask(get(lastInsertRowid));
  res.json({ ok: true, url: `/docs/briefe/${lastInsertRowid}` });
});
lettersRouter.delete('/letters/trash/own/:id', (req, res) => {
  forgetTrash(trashEntry('letter', 'own', req.params.id));
  res.json({ ok: true });
});
lettersRouter.delete('/letters/trash', (req, res) => {
  trashed('letter').forEach(forgetTrash);
  res.json({ ok: true });
});

lettersRouter.get('/letters/:id', (req, res) => res.json(shape(get(req.params.id), true)));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024, files: MAX_PAGES, fields: 30 } });
const uploadFields = [uploadLimit(200), keepUser(upload.fields([{ name: 'pages', maxCount: MAX_PAGES }, { name: 'file', maxCount: 1 }]))];

async function pdfFromUpload(req, title) {
  const pages = req.files?.pages || [];
  const file = req.files?.file?.[0];
  if (pages.length) {
    const images = pages.map((p, i) => {
      const info = jpegInfo(p.buffer);
      if (!info || ![1, 3].includes(info.comps) || !info.width || !info.height) throw new HttpError(400, `Seite ${i + 1} ist kein gültiges JPEG-Bild`);
      return { ...info, buf: p.buffer };
    });
    return { buf: pdfFromJpegs(images, title), pages: images.length };
  }
  if (file) {
    if (file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'Bitte ein PDF oder Fotos hochladen');
    // two uploads at once must never share a file
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-letter-'));
    const tmp = path.join(dir, 'upload.pdf');
    try {
      fs.writeFileSync(tmp, file.buffer);
      const pages = await pageCount(tmp).catch(() => { throw new HttpError(400, 'Das PDF lässt sich nicht lesen'); });
      return { buf: file.buffer, pages };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  return null;
}

const meta = (req) => {
  try { return typeof req.body?.meta === 'string' ? JSON.parse(req.body.meta) : (req.body || {}); } catch { throw new HttpError(400, 'Ungültige Angaben'); }
};

lettersRouter.post('/letters', uploadFields, ah(async (req, res) => {
  const v = values(meta(req));
  const doc = await pdfFromUpload(req, v.title);
  if (!doc) throw new HttpError(400, 'Keine Seiten empfangen');
  const now = Date.now();
  const row = { status: 'open', sender: null, category: null, letter_date: null, due_date: null, remind: null, notes: null, ...v };
  const { lastInsertRowid: id } = db.prepare(`INSERT INTO letters (title, sender, category, letter_date, received_date, due_date, remind, status, notes, pages, size, stamp, ocr_state, created_at, updated_at)
    VALUES (@title, @sender, @category, @letter_date, @received_date, @due_date, @remind, @status, @notes, @pages, @size, @stamp, 'pending', @now, @now)`)
    .run({ ...row, pages: doc.pages, size: doc.buf.length, stamp: STAMP(), now });
  const l = get(id);
  try {
    const rel = placeFile(l, doc.buf);
    db.prepare('UPDATE letters SET file = ? WHERE id = ?').run(rel, id);
  } catch (e) {
    db.prepare('DELETE FROM letters WHERE id = ?').run(id);
    throw e;
  }
  syncTask(get(id));
  ocrQueue().catch(() => {});
  res.json(shape(get(id), true));
}));

lettersRouter.put('/letters/:id', (req, res) => {
  const prev = get(req.params.id);
  const v = values(req.body || {}, prev);
  db.prepare(`UPDATE letters SET title = @title, sender = @sender, category = @category, letter_date = @letter_date, received_date = @received_date,
    due_date = @due_date, remind = @remind, status = @status, notes = @notes, updated_at = @now WHERE id = @id`).run({ ...v, now: Date.now() });
  let l = get(prev.id);
  if (['title', 'sender', 'letter_date', 'received_date'].some((k) => prev[k] !== l[k])) {
    try {
      const rel = placeFile(l);
      if (rel !== l.file) db.prepare('UPDATE letters SET file = ? WHERE id = ?').run(rel, l.id);
    } catch (e) {
      console.error(`Brief ${l.id}: Datei nicht umbenannt:`, e.message);
    }
  }
  l = get(prev.id);
  syncTask(l);
  res.json(shape(get(prev.id), true));
});

lettersRouter.post('/letters/:id/file', uploadFields, ah(async (req, res) => {
  const l = get(req.params.id);
  const doc = await pdfFromUpload(req, l.title);
  if (!doc) throw new HttpError(400, 'Keine Seiten empfangen');
  const rel = placeFile(l, doc.buf);
  clearCache(l.id);
  db.prepare("UPDATE letters SET file = ?, pages = ?, size = ?, stamp = ?, ocr_state = 'pending', ocr_text = NULL, ocr_error = NULL, date_guess = NULL, updated_at = ? WHERE id = ?")
    .run(rel, doc.pages, doc.buf.length, STAMP(), Date.now(), l.id);
  ocrQueue().catch(() => {});
  res.json(shape(get(l.id), true));
}));

lettersRouter.post('/letters/:id/ocr', (req, res) => {
  const l = get(req.params.id);
  if (l.ocr_state !== 'running') db.prepare("UPDATE letters SET ocr_state = 'pending', ocr_error = NULL WHERE id = ?").run(l.id);
  ocrQueue().catch(() => {});
  res.json(shape(get(l.id), true));
});

lettersRouter.delete('/letters/:id', (req, res) => {
  const l = get(req.params.id);
  const file = fileOf(l);
  if (req.query.keepFile !== '1') discard('letter', 'own', file, { row: l });
  clearCache(l.id);
  if (l.task_id) db.prepare('DELETE FROM shared.tasks WHERE id = ? AND done_at IS NULL AND owner_id = ?').run(l.task_id, currentUser().id);
  db.prepare('DELETE FROM letters WHERE id = ?').run(l.id);
  res.json({ ok: true });
});

const sendJpeg = (res, file) => res.sendFile(file, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' } });

lettersRouter.get('/letters/:id/thumb', ah(async (req, res) => {
  sendJpeg(res, await renderPage(get(req.params.id), 1, 'thumb'));
}));

lettersRouter.get('/letters/:id/page/:n', ah(async (req, res) => {
  const l = get(req.params.id);
  const n = Number(req.params.n);
  if (!Number.isInteger(n) || n < 1 || n > (l.pages || 0)) throw new HttpError(404, 'Seite nicht gefunden');
  sendJpeg(res, await renderPage(l, n, 'page'));
}));
