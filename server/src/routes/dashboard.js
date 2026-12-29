import crypto from 'node:crypto';
import express from 'express';
import { addColumn, allUsers, currentUser, db, getSetting, runAs, setSetting, userById } from '../db.js';
import { tell } from '../tell.js';
import { HttpError } from '../util.js';

// Only the arrangement is shared: whoever looks at the dashboard gets the modules their own account may open, filled
// with what that account may see.
db.exec(`CREATE TABLE IF NOT EXISTS board_shares (
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  board_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (owner_id, board_id, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_board_shares_user ON board_shares(user_id);`);
// up to 26.12.5 only the owner could change a shared dashboard, those shares stay that way
addColumn('board_shares', 'edit', 'INTEGER NOT NULL DEFAULT 0');

// layout version 5: several boards, a module is { id, x, y, w, h } in a grid of 24 columns. `order` holds the tabs, also
// those of others as <owner>:<board>.
const ID_RE = /^[a-z0-9-]{1,40}$/;
const TAB_RE = /^(\d{1,9}:)?[a-z0-9-]{1,40}$/;
const int = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.max(lo, Math.min(hi, Math.round(+v))) : d);
function cleanBoards(list) {
  const ids = new Set();
  return list.slice(0, 20)
    .filter((b) => b && typeof b.id === 'string' && ID_RE.test(b.id) && !ids.has(b.id) && ids.add(b.id))
    .map((b) => {
      const seen = new Set();
      const items = (Array.isArray(b.items) ? b.items.slice(0, 60) : [])
        .filter((w) => w && typeof w.id === 'string' && ID_RE.test(w.id) && !seen.has(w.id) && seen.add(w.id))
        .map((w) => {
          const wd = int(w.w, 1, 24, 6);
          // own: pulled narrower by hand, the room beside it stays free (web/src/dashLayout.js)
          return { id: w.id, x: int(w.x, 0, 24 - wd, 0), y: int(w.y, 0, 2000, 0), w: wd, h: int(w.h, 1, 40, 6), ...(w.own === true && { own: true }) };
        });
      return { id: b.id, label: (typeof b.label === 'string' ? b.label.trim().slice(0, 40) : '') || 'Dashboard', items };
    });
}
const cleanOrder = (list) => [...new Set((Array.isArray(list) ? list : []).filter((id) => typeof id === 'string' && TAB_RE.test(id)))].slice(0, 200);

const ownBoards = () => {
  const saved = getSetting('dashboard', {});
  return saved.version === 5 && Array.isArray(saved.boards) ? saved.boards : [];
};
// made from the content, so it also changes when an older version or another account saves
const revOf = (b) => crypto.createHash('sha256').update(JSON.stringify([b.label, b.items])).digest('base64url').slice(0, 22);
const withRev = (b) => ({ ...b, rev: revOf(b) });

const sharedWith = (id) => db.prepare('SELECT user_id AS id, edit FROM shared.board_shares WHERE owner_id = ? AND board_id = ?').all(currentUser().id, id);
const dropShares = (id) => db.prepare('DELETE FROM shared.board_shares WHERE owner_id = ? AND board_id = ?').run(currentUser().id, id);
/** a deleted board is gone for everybody, also if its id comes back */
function keepShares(ids) {
  const kept = new Set(ids);
  const shared = db.prepare('SELECT DISTINCT board_id AS id FROM shared.board_shares WHERE owner_id = ?').all(currentUser().id);
  for (const { id } of shared) if (!kept.has(id)) dropShares(id);
}

export const dashboardRouter = express.Router();

dashboardRouter.get('/dashboard/layout', (req, res) => {
  const saved = getSetting('dashboard', { widgets: [] });
  res.json(saved.version === 5 && Array.isArray(saved.boards) ? { ...saved, boards: saved.boards.map(withRev) } : saved);
});

/** a board of somebody else, null if it is not (or no longer) shared for changing */
function openToMe(b) {
  const owner = userById(Number(b?.owner) || 0);
  const share = owner && db.prepare('SELECT edit FROM shared.board_shares WHERE owner_id = ? AND board_id = ? AND user_id = ?').get(owner.id, String(b.id), currentUser().id);
  const old = share?.edit ? runAs(owner, ownBoards).find((x) => x.id === b.id) : null;
  return old ? { owner, old, next: cleanBoards([b])[0], rev: b.rev } : null;
}

// `boards` are all own ones, { id, keep: true } leaves one as it is stored; `others` only those that were changed. A
// `rev` that is no longer the stored one means that somebody else was faster: nothing is saved, the page asks first.
dashboardRouter.put('/dashboard/layout', (req, res) => {
  const b = req.body || {};
  if (!Array.isArray(b.boards)) return res.json(saveGroups(b));
  const before = new Map(ownBoards().map((x) => [x.id, x]));
  const boards = cleanBoards(b.boards.flatMap((x) => (x?.keep ? before.get(x.id) || [] : x)));
  const sent = (Array.isArray(b.others) ? b.others : []).slice(0, 100);
  const foreign = sent.map(openToMe);
  const changes = [
    ...b.boards.filter((x) => x?.rev && !x.keep).map((x) => ({ old: before.get(x.id), next: boards.find((y) => y.id === x.id), rev: x.rev })),
    ...foreign.filter(Boolean),
  ];
  const late = changes.filter(({ old, next, rev }) => old && next && ![rev, revOf(next)].includes(revOf(old)));
  if (late.length && b.force !== true) {
    const names = late.map((x) => `„${x.old.label}“`).join(', ');
    throw Object.assign(new HttpError(409, `${names} ${late.length === 1 ? 'wurde' : 'wurden'} inzwischen woanders geändert.`), { code: 'conflict' });
  }
  if (!boards.length) boards.push({ id: 'main', label: 'Übersicht', items: [] });
  const order = cleanOrder(b.order);
  setSetting('dashboard', { version: 5, boards, ...(order.length && { order }) });
  keepShares(boards.map((x) => x.id));
  for (const f of foreign.filter(Boolean)) {
    runAs(f.owner, () => setSetting('dashboard', { ...getSetting('dashboard', {}), boards: ownBoards().map((x) => (x.id === f.next.id ? f.next : x)) }));
  }
  const lost = cleanBoards(sent.filter((x, i) => !foreign[i])).map((x) => x.label);
  return res.json({ version: 5, boards: boards.map(withRev), lost });
});

// layout version 4; the client migrates version 3 on read
const DEFAULT_SECTIONS = [
  { id: 'alltag', label: 'Alltag' }, { id: 'medien', label: 'Medien' }, { id: 'homelab', label: 'Homelab' }, { id: 'allgemein', label: 'Allgemein' },
];
function saveGroups(b) {
  const ids = new Set();
  let sections = (Array.isArray(b.sections) ? b.sections.slice(0, 30) : [])
    .filter((x) => x && typeof x.id === 'string' && ID_RE.test(x.id) && !ids.has(x.id) && ids.add(x.id))
    .map((x) => ({ id: x.id, label: (typeof x.label === 'string' ? x.label.trim().slice(0, 40) : '') || 'Gruppe' }));
  if (!sections.length) sections = DEFAULT_SECTIONS;
  const valid = new Set(sections.map((x) => x.id));
  const list = Array.isArray(b.widgets) ? b.widgets.slice(0, 50) : [];
  const seen = new Set();
  const widgets = list
    .filter((w) => w && typeof w.id === 'string' && ID_RE.test(w.id) && !seen.has(w.id) && seen.add(w.id))
    .map((w) => ({ id: w.id, size: 's', section: valid.has(w.section) ? w.section : sections[0].id }));
  setSetting('dashboard', { version: 4, sections, widgets });
  keepShares([]);
  return { version: 4, sections, widgets };
}

function fromOthers() {
  const mine = new Map();
  for (const s of db.prepare('SELECT owner_id, board_id, edit FROM shared.board_shares WHERE user_id = ? ORDER BY owner_id').all(currentUser().id)) {
    mine.set(s.owner_id, (mine.get(s.owner_id) || new Map()).set(s.board_id, Boolean(s.edit)));
  }
  return [...mine].flatMap(([ownerId, shares]) => {
    const owner = userById(ownerId);
    if (!owner) return [];
    return runAs(owner, ownBoards).filter((b) => shares.has(b.id)).map((b) => ({ ...withRev(b), owner: { id: owner.id, name: owner.username }, edit: shares.get(b.id) }));
  });
}

const candidates = () => allUsers().filter((u) => u.id !== currentUser().id);
function answer(id) {
  const known = sharedWith(id);
  return { people: candidates().map((u) => ({ id: u.id, name: u.username, mayEdit: true })), shared: known.map((s) => s.id), edit: !known.length || known.some((s) => s.edit) };
}

dashboardRouter.get('/dashboard/shared', (req, res) => {
  const counts = db.prepare('SELECT board_id AS id, COUNT(*) AS n FROM shared.board_shares WHERE owner_id = ? GROUP BY board_id').all(req.user.id);
  res.json({ people: candidates().length, shared: Object.fromEntries(counts.map((r) => [r.id, r.n])), others: fromOthers() });
});

dashboardRouter.delete('/dashboard/shared/:owner/:id', (req, res) => {
  db.prepare('DELETE FROM shared.board_shares WHERE owner_id = ? AND board_id = ? AND user_id = ?').run(Number(req.params.owner), req.params.id, req.user.id);
  res.json({ ok: true });
});

dashboardRouter.get('/dashboard/boards/:id/share', (req, res) => res.json(answer(req.params.id)));

dashboardRouter.put('/dashboard/boards/:id/share', (req, res) => {
  const board = ownBoards().find((b) => b.id === req.params.id);
  if (!board) throw new HttpError(404, 'Das Dashboard gibt es nicht mehr');
  const allowed = new Set(candidates().map((u) => u.id));
  const people = [...new Set((Array.isArray(req.body?.people) ? req.body.people : []).map(Number))].filter((id) => allowed.has(id));
  const before = new Set(sharedWith(board.id).map((s) => s.id));
  db.transaction(() => {
    dropShares(board.id);
    const add = db.prepare('INSERT INTO shared.board_shares (owner_id, board_id, user_id, edit) VALUES (?, ?, ?, ?)');
    for (const id of people) add.run(req.user.id, board.id, id, req.body.edit === false ? 0 : 1);
  })();
  for (const id of people) if (!before.has(id)) tell(id, 'shares', 'Dashboard', `${req.user.username} teilt das Dashboard „${board.label}“ mit dir`);
  res.json(answer(board.id));
});
