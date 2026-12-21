import { db, getSetting, setSetting } from './db.js';
import { HttpError, text } from './util.js';

// The network plans. Every UniFi controller brings its own plan, named like the controller; more can be made by
// hand (a network without UniFi, the parents' house …). One of them is the main plan: the network Nexus itself runs
// in. Its internet box shows the internet check, and whatever the plan cannot place anywhere else ends up there.
// Which plan a device belongs to is found out in netplan.js; this file only keeps the plans themselves.

const parse = (s, fallback) => {
  try { return s ? JSON.parse(s) : fallback; } catch { return fallback; }
};
const MAX_PLANS = 50;
const ALL_POS = 'net_plan_all';

// up to 1.8 there was one plan (positions in the setting net_plan) and at most one controller (setting unifi)
function migrate() {
  db.transaction(() => {
    if (db.prepare('SELECT COUNT(*) AS n FROM net_plans').get().n) return;
    const old = getSetting('unifi', {});
    const unifi = old.url || old.apiKey ? JSON.stringify(old) : null;
    const pos = { ...(getSetting('net_plan', {}).pos || {}) };
    const { lastInsertRowid } = db.prepare('INSERT INTO net_plans (name, sort, main, unifi) VALUES (?, 0, 1, ?)').run('Zuhause', unifi);
    const id = Number(lastInsertRowid);
    if (pos.inet) { pos[`inet:${id}`] = pos.inet; delete pos.inet; }
    db.prepare('UPDATE net_plans SET pos = ? WHERE id = ?').run(JSON.stringify(pos), id);
    db.prepare("UPDATE net_links SET a = ? WHERE a = 'inet'").run(`inet:${id}`);
    db.prepare("UPDATE net_links SET b = ? WHERE b = 'inet'").run(`inet:${id}`);
    // "Neu im Netz" was filled once already: the next round brings news, not the inventory
    if (getSetting('unifi_synced', false) && unifi) setSetting('unifi_synced', { plans: [id] });
  })();
}

function rows() {
  let list = db.prepare('SELECT * FROM net_plans ORDER BY sort, id').all();
  if (!list.length) {
    migrate();
    list = db.prepare('SELECT * FROM net_plans ORDER BY sort, id').all();
  }
  if (!list.some((p) => p.main)) {
    db.prepare('UPDATE net_plans SET main = 1 WHERE id = ?').run(list[0].id);
    list[0].main = 1;
  }
  return list;
}

/** all plans, with their UniFi connection (secrets included: only for the server) */
export const plans = () => rows().map((p) => ({ id: p.id, name: p.name, sort: p.sort, main: !!p.main, unifi: parse(p.unifi, null) }));
export const mainPlan = () => plans().find((p) => p.main);
export const planById = (id) => plans().find((p) => p.id === Number(id)) || null;

/** what the browser may know */
export const planList = () => plans().map(({ id, name, main, unifi }) => ({ id, name, main, unifi: !!unifi }));

function checkName(name, id = null) {
  const n = text(name, 60);
  if (!n) throw new HttpError(400, 'Bitte einen Namen angeben');
  if (plans().some((p) => p.id !== id && p.name.toLowerCase() === n.toLowerCase())) throw new HttpError(400, `Einen Netzplan „${n}“ gibt es schon`);
  return n;
}

export function createPlan({ name, main } = {}, unifi = null) {
  const list = plans();
  if (list.length >= MAX_PLANS) throw new HttpError(400, 'Zu viele Netzpläne');
  const n = checkName(name);
  const sort = Math.max(0, ...list.map((p) => p.sort)) + 1;
  const id = Number(db.prepare('INSERT INTO net_plans (name, sort, main, unifi) VALUES (?, ?, 0, ?)').run(n, sort, unifi ? JSON.stringify(unifi) : null).lastInsertRowid);
  if (main) setMain(id);
  return planById(id);
}

function setMain(id) {
  db.transaction(() => {
    db.prepare('UPDATE net_plans SET main = 0').run();
    db.prepare('UPDATE net_plans SET main = 1 WHERE id = ?').run(id);
  })();
}

export function updatePlan(id, body = {}) {
  const p = planById(id);
  if (!p) throw new HttpError(404, 'Diesen Netzplan gibt es nicht');
  if ('name' in body) db.prepare('UPDATE net_plans SET name = ? WHERE id = ?').run(checkName(body.name, p.id), p.id);
  if (body.main) setMain(p.id);
  return planById(p.id);
}

export function setPlanUnifi(id, unifi) {
  db.prepare('UPDATE net_plans SET unifi = ? WHERE id = ?').run(unifi ? JSON.stringify(unifi) : null, Number(id));
}

export function deletePlan(id) {
  const p = planById(id);
  if (!p) throw new HttpError(404, 'Diesen Netzplan gibt es nicht');
  if (plans().length <= 1) throw new HttpError(400, 'Der letzte Netzplan kann nicht gelöscht werden');
  db.transaction(() => {
    db.prepare('DELETE FROM net_plans WHERE id = ?').run(p.id);
    db.prepare('DELETE FROM net_links WHERE a = ? OR b = ?').run(`inet:${p.id}`, `inet:${p.id}`);
  })();
  rows(); // a new main plan, if it was the main one
}

// ---------- Positions ----------

/** where boxes were moved to by hand, in one plan or in the view of all plans ('all') */
export function planPositions(plan) {
  if (plan === 'all') {
    const pos = getSetting(ALL_POS, {}).pos;
    return pos && typeof pos === 'object' ? pos : {};
  }
  const row = db.prepare('SELECT pos FROM net_plans WHERE id = ?').get(Number(plan));
  const pos = parse(row?.pos, {});
  return pos && typeof pos === 'object' ? pos : {};
}

export function storePositions(plan, pos) {
  if (plan === 'all') { setSetting(ALL_POS, { pos }); return; }
  db.prepare('UPDATE net_plans SET pos = ? WHERE id = ?').run(JSON.stringify(pos), Number(plan));
}
