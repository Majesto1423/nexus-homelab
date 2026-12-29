import express from 'express';
import { can } from './access.js';
import { allUsers, currentUser, db, runAs, userById } from './db.js';
import { tell } from './tell.js';
import { HttpError } from './util.js';

// Trips and shopping lists are private. Whoever shares one lets others work in it: their requests name the owner
// (/api/of/<owner>/travel/trips/5), are checked against the rights of the person asking and then run in the owner's
// database. Only the addresses below work that way, each one tied to the shared trip or list.
db.exec(`CREATE TABLE IF NOT EXISTS shares (
  kind TEXT NOT NULL,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  edit INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (kind, owner_id, item_id, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_shares_user ON shares(user_id);`);

const KINDS = {
  trip: { area: 'travel', table: 'trips', title: 'title', source: 'Reisen', what: 'die Reise' },
  list: { area: 'food', table: 'shopping_lists', title: 'name', source: 'Essen', what: 'die Einkaufsliste' },
};
const row = (kind, id) => db.prepare(`SELECT * FROM ${KINDS[kind].table} WHERE id = ?`).get(Number(id) || 0);

/** what others share with the current account: fn runs as the owner */
export function fromOthers(kind, fn) {
  const me = currentUser();
  if (!me || !can(KINDS[kind].area)) return [];
  return db.prepare('SELECT owner_id, item_id, edit FROM shared.shares WHERE kind = ? AND user_id = ? ORDER BY owner_id, item_id').all(kind, me.id).flatMap((s) => {
    const owner = userById(s.owner_id);
    // an owner who lost the module keeps the data, but it is closed for everybody
    if (!owner || !can(KINDS[kind].area, 'view', owner)) return [];
    return runAs(owner, () => {
      const item = row(kind, s.item_id);
      return item ? [fn(item, { owner: { id: owner.id, name: owner.username }, edit: Boolean(s.edit) && can(KINDS[kind].area, 'edit', me) })] : [];
    });
  });
}
const sharedWith = (kind, id) => db.prepare('SELECT user_id AS id, edit FROM shared.shares WHERE kind = ? AND owner_id = ? AND item_id = ?').all(kind, currentUser().id, Number(id));
/** for the marks in a list of one's own: id → number of people */
export const shareCounts = (kind) => new Map(db.prepare('SELECT item_id, COUNT(*) AS n FROM shared.shares WHERE kind = ? AND owner_id = ? GROUP BY item_id').all(kind, currentUser().id).map((r) => [r.item_id, r.n]));
export const dropShares = (kind, id) => db.prepare('DELETE FROM shared.shares WHERE kind = ? AND owner_id = ? AND item_id = ?').run(kind, currentUser().id, Number(id));

export function shareRouter(kind, { items, others }) {
  const { area, title, source, what } = KINDS[kind];
  const router = express.Router();
  const own = (id) => { const r = row(kind, id); if (!r) throw new HttpError(404, 'Das gibt es nicht mehr'); return r; };
  const candidates = () => allUsers().filter((u) => u.id !== currentUser().id && can(area, 'view', u));
  const answer = (id) => {
    const known = sharedWith(kind, id);
    return { people: candidates().map((u) => ({ id: u.id, name: u.username, mayEdit: can(area, 'edit', u) })), shared: known.map((s) => s.id), edit: !known.length || known.some((s) => s.edit) };
  };
  router.get(`${items}/:id/share`, (req, res) => res.json(answer(own(req.params.id).id)));
  router.put(`${items}/:id/share`, (req, res) => {
    const item = own(req.params.id);
    const allowed = new Set(candidates().map((u) => u.id));
    const people = [...new Set((Array.isArray(req.body?.people) ? req.body.people : []).map(Number))].filter((id) => allowed.has(id));
    const before = new Set(sharedWith(kind, item.id).map((s) => s.id));
    db.transaction(() => {
      dropShares(kind, item.id);
      const add = db.prepare('INSERT INTO shared.shares (kind, owner_id, item_id, user_id, edit) VALUES (?, ?, ?, ?, ?)');
      for (const id of people) add.run(kind, req.user.id, item.id, id, req.body.edit === false ? 0 : 1);
    })();
    for (const id of people) if (!before.has(id)) tell(id, 'shares', source, `${req.user.username} teilt ${what} „${item[title]}“ mit dir`);
    res.json(answer(item.id));
  });
  router.delete(`${others}/:owner/:id`, (req, res) => {
    db.prepare('DELETE FROM shared.shares WHERE kind = ? AND owner_id = ? AND item_id = ? AND user_id = ?').run(kind, Number(req.params.owner), Number(req.params.id), req.user.id);
    res.json({ ok: true });
  });
  return router;
}

const via = (table, column) => (id) => db.prepare(`SELECT ${column} AS id FROM ${table} WHERE id = ?`).get(Number(id))?.id;
const self = (id) => Number(id);
const CHANGE = ['PUT', 'DELETE'];
const ROUTES = [
  ['trip', ['GET'], /^travel\/trips\/(\d+)(?:\/tips|\/cover-image)?$/, self],
  ['trip', ['PUT'], /^travel\/trips\/(\d+)$/, self],
  ['trip', ['POST'], /^travel\/trips\/(\d+)\/(?:items|items\/order|bookings|packing|packing\/import|packing\/reset|cover\/web|expenses)$/, self],
  ['trip', ['PUT'], /^travel\/trips\/(\d+)\/cover$/, self],
  ['trip', CHANGE, /^travel\/items\/(\d+)$/, via('trip_items', 'trip_id')],
  ['trip', ['POST'], /^travel\/items\/(\d+)\/files$/, via('trip_items', 'trip_id')],
  ['trip', ['GET', 'DELETE'], /^travel\/item-files\/(\d+)$/, (id) => db.prepare('SELECT i.trip_id AS id FROM trip_item_files f JOIN trip_items i ON i.id = f.item_id WHERE f.id = ?').get(Number(id))?.id],
  ['trip', CHANGE, /^travel\/bookings\/(\d+)$/, via('trip_bookings', 'trip_id')],
  ['trip', ['GET', 'POST', 'DELETE'], /^travel\/bookings\/(\d+)\/file$/, via('trip_bookings', 'trip_id')],
  ['trip', CHANGE, /^travel\/packing\/(\d+)$/, via('trip_packing', 'trip_id')],
  ['trip', CHANGE, /^travel\/expenses\/(\d+)$/, via('trip_expenses', 'trip_id')],
  ['list', ['GET', 'POST'], /^food\/lists\/(\d+)\/items$/, self],
  ['list', ['GET'], /^food\/lists\/(\d+)\/frequent$/, self],
  ['list', ['POST'], /^food\/lists\/(\d+)\/(?:clear|checkout)$/, self],
  ['list', CHANGE, /^food\/items\/(\d+)$/, via('shopping_items', 'list_id')],
];

/** before the check of the rights, so that it sees the address the request is really about */
export function readOwner(req, res, next) {
  const m = /^\/of\/(\d{1,9})(\/.*)$/.exec(req.url);
  if (m) { req.ofOwner = Number(m[1]); req.url = m[2]; }
  next();
}

export function asOwner(req, res, next) {
  if (!req.ofOwner) return next();
  const path = req.path.replace(/^\/|\/$/g, '');
  const route = ROUTES.find(([, methods, re]) => methods.includes(req.method) && re.test(path));
  const owner = userById(req.ofOwner);
  const gone = () => res.status(404).json({ error: 'Das wird nicht mehr mit dir geteilt' });
  if (!route || !owner) return gone();
  const [kind, , re, itemOf] = route;
  if (!can(KINDS[kind].area, 'view', owner)) return gone();
  return runAs(owner, () => {
    const share = db.prepare('SELECT edit FROM shared.shares WHERE kind = ? AND owner_id = ? AND item_id = ? AND user_id = ?').get(kind, owner.id, itemOf(re.exec(path)[1]) ?? 0, req.user.id);
    if (!share) return gone();
    if (req.method !== 'GET' && !share.edit) return res.status(403).json({ error: 'Du darfst das nur ansehen', code: 'forbidden' });
    req.mayEdit = Boolean(share.edit) && can(KINDS[kind].area, 'edit', req.user);
    // the finances behind it stay with the owner
    const { finance, ...query } = req.query;
    // Express reads the address again on every access, so deleting from it changes nothing
    Object.defineProperty(req, 'query', { value: query });
    return next();
  });
}
/** a request in something that somebody else shares */
export const isGuest = (req) => currentUser().id !== req.user.id;
