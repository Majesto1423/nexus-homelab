import express from 'express';
import { allUsers, currentUser, db, getSetting, runAs, userById } from './db.js';
import { tell } from './tell.js';
import { HttpError } from './util.js';

// Only the arrangement is shared: whoever looks at the dashboard gets the modules their own account may open, filled
// with what that account may see. That is why nothing here runs a request in the name of the owner.
db.exec(`CREATE TABLE IF NOT EXISTS board_shares (
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  board_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (owner_id, board_id, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_board_shares_user ON board_shares(user_id);`);

const boards = () => {
  const saved = getSetting('dashboard', {});
  return saved.version === 5 && Array.isArray(saved.boards) ? saved.boards : [];
};
const sharedWith = (id) => db.prepare('SELECT user_id AS id FROM shared.board_shares WHERE owner_id = ? AND board_id = ?').all(currentUser().id, id).map((r) => r.id);
const dropShares = (id) => db.prepare('DELETE FROM shared.board_shares WHERE owner_id = ? AND board_id = ?').run(currentUser().id, id);

/** after the own boards were saved: a deleted one is gone for everybody, also if its id comes back */
export function keepBoardShares(ids) {
  const kept = new Set(ids);
  const shared = db.prepare('SELECT DISTINCT board_id AS id FROM shared.board_shares WHERE owner_id = ?').all(currentUser().id);
  for (const { id } of shared) if (!kept.has(id)) dropShares(id);
}

function fromOthers() {
  const mine = new Map();
  for (const s of db.prepare('SELECT owner_id, board_id FROM shared.board_shares WHERE user_id = ? ORDER BY owner_id').all(currentUser().id)) {
    mine.set(s.owner_id, (mine.get(s.owner_id) || new Set()).add(s.board_id));
  }
  return [...mine].flatMap(([ownerId, ids]) => {
    const owner = userById(ownerId);
    if (!owner) return [];
    return runAs(owner, boards).filter((b) => ids.has(b.id)).map((b) => ({ ...b, owner: { id: owner.id, name: owner.username } }));
  });
}

const candidates = () => allUsers().filter((u) => u.id !== currentUser().id);
const answer = (id) => ({ people: candidates().map((u) => ({ id: u.id, name: u.username })), shared: sharedWith(id) });

export const boardSharesRouter = express.Router();

boardSharesRouter.get('/dashboard/shared', (req, res) => {
  const counts = db.prepare('SELECT board_id AS id, COUNT(*) AS n FROM shared.board_shares WHERE owner_id = ? GROUP BY board_id').all(req.user.id);
  res.json({ people: candidates().length, shared: Object.fromEntries(counts.map((r) => [r.id, r.n])), others: fromOthers() });
});

boardSharesRouter.delete('/dashboard/shared/:owner/:id', (req, res) => {
  db.prepare('DELETE FROM shared.board_shares WHERE owner_id = ? AND board_id = ? AND user_id = ?').run(Number(req.params.owner), req.params.id, req.user.id);
  res.json({ ok: true });
});

boardSharesRouter.get('/dashboard/boards/:id/share', (req, res) => res.json(answer(req.params.id)));

boardSharesRouter.put('/dashboard/boards/:id/share', (req, res) => {
  const board = boards().find((b) => b.id === req.params.id);
  if (!board) throw new HttpError(404, 'Das Dashboard gibt es nicht mehr');
  const allowed = new Set(candidates().map((u) => u.id));
  const people = [...new Set((Array.isArray(req.body?.people) ? req.body.people : []).map(Number))].filter((id) => allowed.has(id));
  const before = new Set(sharedWith(board.id));
  db.transaction(() => {
    dropShares(board.id);
    const add = db.prepare('INSERT INTO shared.board_shares (owner_id, board_id, user_id) VALUES (?, ?, ?)');
    for (const id of people) add.run(req.user.id, board.id, id);
  })();
  for (const id of people) if (!before.has(id)) tell(id, 'shares', 'Dashboard', `${req.user.username} teilt das Dashboard „${board.label}“ mit dir`);
  res.json(answer(board.id));
});
