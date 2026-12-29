import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { can } from '../access.js';
import { gets } from '../alertchoice.js';
import { record } from '../audit.js';
import { parseCsv, toCsv } from '../csv.js';
import { DATA_DIR, allUsers, currentUser, db, keepUser, runAs, userById } from '../db.js';
import { amount, check, day, notes, string } from '../fields.js';
import { moduleJob } from '../modules.js';
import { alert } from '../monitor.js';
import { tell } from '../tell.js';
import { HttpError, ah, isDate, isoDay, optDate, ownKey, parseAmount, text, uploadLimit, where, NUMBER } from '../util.js';

export const FILES_DIR = path.join(DATA_DIR, 'inventory-files');
fs.mkdirSync(FILES_DIR, { recursive: true });

db.exec(`CREATE TABLE IF NOT EXISTS inventory_files (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES inventory(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  file TEXT NOT NULL,
  size INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  added_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_inventory_files ON inventory_files(item_id);
CREATE TABLE IF NOT EXISTS inventory_loans (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES inventory(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  person TEXT NOT NULL,
  out_date TEXT NOT NULL,
  due_date TEXT,
  back_date TEXT,
  note TEXT,
  back_note TEXT,
  given_by TEXT,
  taken_by TEXT,
  reminded INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_inventory_loans ON inventory_loans(item_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_loans_out ON inventory_loans(item_id) WHERE back_date IS NULL;`);

const extraFields = {
  clean(v) {
    if (typeof v === 'object') return JSON.stringify(v);
    try { JSON.parse(v); return v; } catch { throw new HttpError(400, 'Ungültige Zusatzfelder'); }
  },
};
const boardId = {
  missing: 'Bitte ein Board wählen',
  clean(v) {
    const id = Number(v);
    if (!db.prepare('SELECT id FROM inventory_boards WHERE id = ?').get(id)) throw new HttpError(400, 'Unbekanntes Board');
    return id;
  },
};
export const ITEM_RULES = {
  name: string('Bezeichnung', 200, 'Bitte eine Bezeichnung angeben'), category: string('Kategorie'), manufacturer: string('Hersteller'), model: string('Modell'),
  serial: string('Seriennummer'), purchase_date: day('Kaufdatum'), price: amount('Preis'), vendor: string('Händler'), warranty_until: day('Garantie bis'),
  location: string('Standort'), notes, image: string('Bild', 2000), board_id: boardId, extra: extraFields,
};

const LOAN = 'id, item_id, user_id, person, out_date, due_date, back_date, note, back_note, given_by, taken_by';
const parse = (j, fallback) => { try { return JSON.parse(j) ?? fallback; } catch { return fallback; } };

export function withState(items) {
  const files = new Map(db.prepare('SELECT item_id, COUNT(*) AS n FROM inventory_files GROUP BY item_id').all().map((r) => [r.item_id, r.n]));
  const loans = new Map(db.prepare(`SELECT ${LOAN} FROM inventory_loans WHERE back_date IS NULL`).all().map((l) => [l.item_id, l]));
  return items.map((i) => ({ ...i, files: files.get(i.id) || 0, loan: loans.get(i.id) || null }));
}

/** rows go by foreign key, also when an entry disappears elsewhere (undone wish), the files follow here */
export function sweepItemFiles() {
  const known = new Set(db.prepare('SELECT file FROM inventory_files').all().map((r) => r.file));
  for (const name of fs.readdirSync(FILES_DIR)) {
    const full = path.join(FILES_DIR, name);
    // an upload has its file before its row
    if (!known.has(name) && Date.now() - fs.statSync(full).mtimeMs > 3600000) fs.rmSync(full, { force: true });
  }
}
export const dropItemFiles = (names) => { for (const name of names) fs.rmSync(path.join(FILES_DIR, name), { force: true }); };
export const itemFileNames = (id) => db.prepare('SELECT file FROM inventory_files WHERE item_id = ?').all(id).map((r) => r.file);

const need = (id) => {
  const item = db.prepare('SELECT * FROM inventory WHERE id = ?').get(Number(id) || 0);
  if (!item) throw new HttpError(404, 'Diesen Eintrag gibt es nicht mehr');
  return item;
};
function detail(id) {
  const item = need(id);
  return {
    ...withState([item])[0],
    attachments: db.prepare('SELECT id, name, size, added_at, added_by FROM inventory_files WHERE item_id = ? ORDER BY id').all(item.id),
    loans: db.prepare(`SELECT ${LOAN} FROM inventory_loans WHERE item_id = ? ORDER BY id DESC`).all(item.id),
  };
}

export const inventoryRouter = express.Router();

// ---------- attachments

const MAX_FILE = 40;
const upload = multer({
  storage: multer.diskStorage({ destination: FILES_DIR, filename: (req, file, done) => done(null, crypto.randomBytes(16).toString('hex')) }),
  limits: { fileSize: MAX_FILE * 1024 * 1024, files: 10 },
});
const fileName = (s) => path.basename(Buffer.from(String(s), 'latin1').toString('utf8')).replace(/[/\\\x00-\x1f\x7f]/g, ' ').trim().slice(-150) || 'Datei';

inventoryRouter.post('/inventory/:id/files', (req, res, next) => { need(req.params.id); next(); }, uploadLimit(200), keepUser(upload.array('files', 10)), (req, res) => {
  const files = req.files || [];
  if (!files.length) throw new HttpError(400, 'Es wurde keine Datei hochgeladen');
  let item;
  try {
    item = need(req.params.id);
    const add = db.prepare('INSERT INTO shared.inventory_files (item_id, name, file, size, added_at, added_by) VALUES (?, ?, ?, ?, ?, ?)');
    db.transaction(() => { for (const f of files) add.run(item.id, fileName(f.originalname), f.filename, f.size, Date.now(), req.user.username); })();
  } catch (e) {
    dropItemFiles(files.map((f) => f.filename));
    throw e;
  }
  record('inventory', 'Datei angehängt', item.name, files.map((f) => ({ f: fileName(f.originalname) })));
  res.json(detail(item.id));
});

const needFile = (id) => {
  const f = db.prepare('SELECT f.*, i.name AS item FROM inventory_files f JOIN inventory i ON i.id = f.item_id WHERE f.id = ?').get(Number(id) || 0);
  if (!f) throw new HttpError(404, 'Diese Datei gibt es nicht mehr');
  return f;
};
// Only these open in the browser, everything else is downloaded. The PDF viewer refuses to work in a sandbox.
const INLINE = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', txt: 'text/plain; charset=utf-8' };
inventoryRouter.get('/inventory/files/:id', (req, res) => {
  const f = needFile(req.params.id);
  const ext = path.extname(f.name).slice(1).toLowerCase();
  const type = ownKey(INLINE, ext) ? INLINE[ext] : null;
  res.set({
    'Content-Type': type || 'application/octet-stream', 'Cache-Control': 'private, max-age=3600',
    'Content-Disposition': `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
    ...(ext === 'pdf' ? {} : { 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'" }),
  });
  res.sendFile(path.join(FILES_DIR, f.file), (e) => {
    if (e && !res.headersSent) res.status(404).json({ error: 'Diese Datei fehlt auf der Platte' });
  });
});
inventoryRouter.delete('/inventory/files/:id', (req, res) => {
  const f = needFile(req.params.id);
  db.prepare('DELETE FROM shared.inventory_files WHERE id = ?').run(f.id);
  dropItemFiles([f.file]);
  record('inventory', 'Angehängte Datei gelöscht', f.item, [{ f: f.name }]);
  res.json(detail(f.item_id));
});

// ---------- labels

const MAX_LABELS = 500;
inventoryRouter.get('/inventory/labels', ah(async (req, res) => {
  const ids = [...new Set(String(req.query.ids || '').split(',').map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) throw new HttpError(400, 'Wähle zuerst Einträge aus');
  if (ids.length > MAX_LABELS) throw new HttpError(400, `Höchstens ${MAX_LABELS} Etiketten auf einmal`);
  const base = String(req.query.base || '');
  if (!/^https?:\/\/[^\s/?#]{1,255}$/.test(base)) throw new HttpError(400, 'Die Adresse von Nexus ist ungültig');
  const out = [];
  for (const id of ids) {
    const item = db.prepare('SELECT id, name, manufacturer, model, serial, location FROM inventory WHERE id = ?').get(id);
    if (item) out.push({ ...item, svg: await QRCode.toString(`${base}/inventory?item=${id}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' }) });
  }
  res.json(out);
}));

// ---------- handing out

const loanDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('de-DE');
const people = () => ({
  users: allUsers().map((u) => ({ id: u.id, name: u.username })),
  recent: db.prepare('SELECT person, MAX(id) AS last FROM inventory_loans WHERE user_id IS NULL GROUP BY person ORDER BY last DESC LIMIT 100').all().map((r) => r.person),
});
inventoryRouter.get('/inventory/people', (req, res) => {
  if (!can('inventory', 'edit')) throw new HttpError(403, 'Du darfst das nur ansehen');
  res.json(people());
});

const current = (id) => db.prepare(`SELECT ${LOAN} FROM inventory_loans WHERE item_id = ? AND back_date IS NULL`).get(id);
const dueAfter = (due, out) => { if (due && due < out) throw new HttpError(400, 'Die Rückgabe liegt vor der Ausgabe'); return due; };

inventoryRouter.post('/inventory/:id/loan', (req, res) => {
  const item = need(req.params.id);
  const b = req.body || {};
  const user = b.user_id ? userById(Number(b.user_id)) : null;
  if (b.user_id && !user) throw new HttpError(400, 'Dieses Konto gibt es nicht mehr');
  const person = user?.username || text(b.person, 120);
  if (!person) throw new HttpError(400, 'An wen wird der Eintrag ausgegeben?');
  const had = current(item.id);
  if (had) throw new HttpError(409, `„${item.name}“ ist schon an ${had.person} ausgegeben`);
  const out = optDate(b.out_date, 'Das Datum der Ausgabe') || isoDay();
  const due = dueAfter(optDate(b.due_date, 'Das Datum der Rückgabe'), out);
  db.prepare('INSERT INTO shared.inventory_loans (item_id, user_id, person, out_date, due_date, note, given_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(item.id, user?.id ?? null, person, out, due, text(b.note, 1000), req.user.username);
  record('inventory', 'Ausgegeben', item.name, [{ f: 'An', a: '', b: person }, ...(due ? [{ f: 'Rückgabe bis', a: '', b: due }] : [])]);
  if (user && user.id !== req.user.id) tell(user.id, 'lent', 'Inventar', `${req.user.username} hat dir „${item.name}“ ausgegeben${due ? `, Rückgabe bis ${loanDate(due)}` : ''}`);
  res.json(detail(item.id));
});

inventoryRouter.put('/inventory/:id/loan', (req, res) => {
  const item = need(req.params.id);
  const had = current(item.id);
  if (!had) throw new HttpError(409, `„${item.name}“ ist nicht ausgegeben`);
  const due = 'due_date' in (req.body || {}) ? dueAfter(optDate(req.body.due_date, 'Das Datum der Rückgabe'), had.out_date) : had.due_date;
  db.prepare('UPDATE shared.inventory_loans SET due_date = ?, note = ?, reminded = CASE WHEN due_date IS ? THEN reminded ELSE 0 END WHERE id = ?')
    .run(due, 'note' in req.body ? text(req.body.note, 1000) : had.note, due, had.id);
  if (due !== had.due_date) {
    record('inventory', 'Rückgabe geändert', item.name, [{ f: 'Rückgabe bis', a: had.due_date || '', b: due || '' }]);
    if (had.user_id && had.user_id !== req.user.id) tell(had.user_id, 'lent', 'Inventar', due ? `„${item.name}“: Rückgabe jetzt bis ${loanDate(due)}` : `„${item.name}“ hat keinen Rückgabetermin mehr`);
  }
  res.json(detail(item.id));
});

inventoryRouter.post('/inventory/:id/return', (req, res) => {
  const item = need(req.params.id);
  const had = current(item.id);
  if (!had) throw new HttpError(409, `„${item.name}“ ist nicht ausgegeben`);
  const back = optDate(req.body?.back_date, 'Das Datum der Rückgabe') || isoDay();
  if (back < had.out_date) throw new HttpError(400, 'Die Rückgabe liegt vor der Ausgabe');
  db.prepare('UPDATE shared.inventory_loans SET back_date = ?, back_note = ?, taken_by = ? WHERE id = ?').run(back, text(req.body?.note, 1000), req.user.username, had.id);
  record('inventory', 'Zurückgenommen', item.name, [{ f: 'Von', a: '', b: had.person }]);
  if (had.user_id && had.user_id !== req.user.id) tell(had.user_id, 'lent', 'Inventar', `Deine Rückgabe von „${item.name}“ ist eingetragen`);
  res.json(detail(item.id));
});

inventoryRouter.delete('/inventory/loans/:id', (req, res) => {
  const l = db.prepare('SELECT l.*, i.name AS item FROM inventory_loans l JOIN inventory i ON i.id = l.item_id WHERE l.id = ?').get(Number(req.params.id) || 0);
  if (!l) throw new HttpError(404, 'Diese Ausgabe gibt es nicht mehr');
  db.prepare('DELETE FROM shared.inventory_loans WHERE id = ?').run(l.id);
  record('inventory', 'Ausgabe aus dem Verlauf gelöscht', l.item, [{ f: 'An', a: l.person, b: '' }]);
  res.json(detail(l.item_id));
});

export function checkLoans(today = isoDay()) {
  const late = db.prepare(`SELECT l.id, l.user_id, l.person, l.due_date, i.name FROM inventory_loans l JOIN inventory i ON i.id = l.item_id
    WHERE l.back_date IS NULL AND l.reminded = 0 AND l.due_date < ?`).all(today);
  for (const l of late) {
    const due = loanDate(l.due_date);
    const borrower = userById(l.user_id);
    const told = [
      alert('loans', 'warning', `„${l.name}“ ist noch bei ${l.person}, die Rückgabe war am ${due} fällig`),
      // whoever hears about every item that is late has just been told
      borrower && !runAs(borrower, () => gets('loans')) && tell(borrower.id, 'lent', 'Inventar', `Bitte gib „${l.name}“ zurück, das war am ${due} fällig`, { level: 'warning' }),
    ];
    if (told.some(Boolean)) db.prepare('UPDATE inventory_loans SET reminded = 1 WHERE id = ?').run(l.id);
  }
}

export function startInventory() {
  const job = moduleJob('inventory', () => checkLoans());
  const round = () => { Promise.resolve().then(() => { sweepItemFiles(); return job(); }).catch((e) => console.error('Inventar:', e.message)); };
  setTimeout(round, 10000);
  setInterval(round, 6 * 3600000);
}

// ---------- CSV

const COLUMNS = [
  ['name', 'Bezeichnung', ['name', 'titel', 'artikel', 'gerät', 'geraet', 'gegenstand', 'item', 'title', 'asset']], ['category', 'Kategorie', ['category', 'typ', 'art', 'type']],
  ['manufacturer', 'Hersteller', ['marke', 'manufacturer', 'brand', 'make']], ['model', 'Modell', ['model', 'modellnummer', 'typbezeichnung']],
  ['serial', 'Seriennummer', ['serial', 'serial number', 'serien-nr.', 'serien-nr', 'seriennr.', 'seriennr', 's/n', 'sn']],
  ['location', 'Standort', ['ort', 'raum', 'location', 'lagerort', 'platz', 'room']], ['purchase_date', 'Kaufdatum', ['gekauft am', 'gekauft', 'anschaffungsdatum', 'purchase date', 'datum']],
  ['price', 'Preis', ['kaufpreis', 'price', 'betrag', 'wert', 'anschaffungspreis', 'preis (€)', 'cost']], ['vendor', 'Händler', ['lieferant', 'vendor', 'shop', 'supplier', 'verkäufer']],
  ['warranty_until', 'Garantie bis', ['garantie', 'warranty', 'garantieende', 'gewährleistung bis']], ['notes', 'Notizen', ['notiz', 'bemerkung', 'bemerkungen', 'kommentar', 'notes', 'beschreibung']],
];
const boardRow = (id) => {
  const b = db.prepare('SELECT * FROM inventory_boards WHERE id = ?').get(Number(id) || 0);
  if (!b) throw new HttpError(400, 'Bitte ein Board wählen');
  return { ...b, fields: parse(b.fields, []), custom: parse(b.custom, []) };
};
const german = (iso) => (isDate(iso) ? iso.split('-').reverse().join('.') : iso);
const euro = (n) => (n == null ? '' : String(n).replace('.', ','));

inventoryRouter.get('/inventory.csv', (req, res) => {
  const boards = db.prepare('SELECT * FROM inventory_boards ORDER BY sort, id').all().map((b) => ({ ...b, custom: parse(b.custom, []) }))
    .filter((b) => !req.query.board || b.id === Number(req.query.board));
  const custom = boards.flatMap((b) => b.custom.map((c) => ({ ...c, board: b.id })));
  const labels = [...new Set(custom.map((c) => c.label))];
  const rows = [['Nr.', 'Board', ...COLUMNS.map(([, label]) => label), 'Ausgegeben an', 'Ausgegeben am', 'Rückgabe bis', ...labels]];
  for (const b of boards) {
    for (const i of withState(db.prepare('SELECT * FROM inventory WHERE board_id = ? ORDER BY name COLLATE NOCASE').all(b.id))) {
      const extra = parse(i.extra, {});
      const own = new Map(b.custom.map((c) => [c.label, c.type === 'checkbox' ? (extra[c.key] ? 'Ja' : 'Nein') : c.type === 'number' ? euro(extra[c.key]) : c.type === 'date' ? german(extra[c.key]) : extra[c.key]]));
      rows.push([
        i.id, b.name, ...COLUMNS.map(([key]) => (key === 'price' ? euro(i.price) : key.endsWith('_date') || key === 'warranty_until' ? german(i[key]) : i[key])),
        i.loan?.person, german(i.loan?.out_date), german(i.loan?.due_date), ...labels.map((l) => own.get(l)),
      ]);
    }
  }
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="nexus-inventar-${isoDay()}.csv"`, 'Cache-Control': 'no-store' }).send(toCsv(rows));
});

const MAX_ROWS = 5000;
const MAX_COLUMNS = 200;
const known = (v) => String(v || '').trim().toLowerCase();

function anyDate(v, label) {
  const s = String(v).trim();
  if (isDate(s)) return s;
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})$/.exec(s) || /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  const iso = m && `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (!iso || !isDate(iso)) throw new HttpError(400, `${label}: „${s.slice(0, 40)}“ ist kein Datum`);
  return iso;
}
const YES = new Set(['1', 'ja', 'j', 'x', 'yes', 'y', 'true', 'wahr']);
function customValue(field, v) {
  if (field.type === 'checkbox') return YES.has(known(v));
  if (field.type === 'date') return anyDate(v, field.label);
  if (field.type !== 'number') return v.slice(0, 5000);
  const n = parseAmount(v);
  if (!Number.isFinite(n)) throw new HttpError(400, `${field.label}: „${v.slice(0, 40)}“ ist keine Zahl`);
  return n;
}

inventoryRouter.post('/inventory/import', (req, res) => {
  const b = req.body || {};
  const board = boardRow(b.board_id);
  const file = typeof b.text === 'string' ? b.text : '';
  if (file.length > 4 * 1024 * 1024) throw new HttpError(400, 'Die Datei ist größer als 4 MB. Teile sie auf.');
  const [head, ...lines] = parseCsv(file, MAX_ROWS + 2);
  if (!head || !lines.length) throw new HttpError(400, 'Die Datei enthält keine Zeilen. Die erste Zeile muss die Überschriften enthalten.');
  if (head.length > MAX_COLUMNS) throw new HttpError(400, `Höchstens ${MAX_COLUMNS} Spalten`);
  if (lines.length > MAX_ROWS) throw new HttpError(400, `Höchstens ${MAX_ROWS.toLocaleString('de-DE')} Zeilen auf einmal`);
  const targets = [...COLUMNS.map(([key, label]) => ({ key, label })), ...board.custom.map((c) => ({ key: c.key, label: c.label }))];
  const guess = () => {
    const taken = new Set();
    return head.map((h) => {
      const at = known(h);
      const key = [...COLUMNS, ...board.custom.map((c) => [c.key, c.label, []])].find(([k, label, others]) => !taken.has(k) && (known(label) === at || others.includes(at)))?.[0] || '';
      if (key) taken.add(key);
      return key;
    });
  };
  const mapping = Array.isArray(b.mapping) ? head.map((_, i) => targets.find((t) => t.key === b.mapping[i])?.key || '') : guess();
  const double = mapping.find((k, i) => k && mapping.indexOf(k) !== i);
  if (double) throw new HttpError(400, `„${targets.find((t) => t.key === double).label}“ ist zwei Spalten zugeordnet`);

  const same = (r) => `${known(r.name)}|${known(r.model)}|${r.purchase_date || ''}`;
  const existing = db.prepare('SELECT name, model, serial, purchase_date FROM inventory WHERE board_id = ?').all(board.id);
  const serials = new Set(existing.map((r) => known(r.serial)).filter(Boolean));
  const others = new Set(existing.filter((r) => !r.serial).map(same));
  const custom = new Map(board.custom.map((c) => [c.key, c]));
  const items = [];
  const errors = [];
  let skipped = 0;
  lines.forEach((cells, n) => {
    const v = { board_id: board.id };
    const extra = {};
    try {
      mapping.forEach((key, i) => {
        const value = (cells[i] ?? '').trim();
        if (!key || !value) return;
        if (custom.has(key)) extra[key] = customValue(custom.get(key), value);
        else if (key === 'purchase_date' || key === 'warranty_until') v[key] = anyDate(value, COLUMNS.find(([k]) => k === key)[1]);
        else v[key] = value;
      });
      check(v, ITEM_RULES);
      if (b.skip !== false && (v.serial ? serials.has(known(v.serial)) : others.has(same(v)))) { skipped++; return; }
      items.push({ ...v, extra: JSON.stringify(extra) });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      errors.push({ line: n + 2, error: e.message });
    }
  });
  const answer = { head, mapping, targets, sample: lines.slice(0, 3), total: lines.length, ready: items.length, skipped, errors: errors.slice(0, 50), failed: errors.length };
  if (!b.run) return res.json(answer);
  if (!items.length) throw new HttpError(400, 'Es gibt keine Zeile, die übernommen werden kann');
  const keys = Object.keys(ITEM_RULES).filter((k) => k !== 'image');
  const add = db.prepare(`INSERT INTO inventory (${keys.join(', ')}) VALUES (${keys.map((k) => `@${k}`).join(', ')})`);
  db.transaction(() => {
    for (const i of items) add.run(Object.fromEntries(keys.map((k) => [k, i[k] ?? null])));
    // what was just filled in must be visible in the board
    const shown = [...new Set([...board.fields, ...mapping.filter((k) => k && k !== 'name' && !custom.has(k))])];
    if (shown.length > board.fields.length) db.prepare('UPDATE inventory_boards SET fields = ? WHERE id = ?').run(JSON.stringify(shown), board.id);
  })();
  record('inventory', 'Aus CSV übernommen', board.name, [{ f: 'Einträge', a: '', b: String(items.length) }], { user: currentUser() });
  return res.json({ ...answer, done: items.length });
});

inventoryRouter.get('/inventory/:id', where({ id: NUMBER }), (req, res) => res.json(detail(req.params.id)));
