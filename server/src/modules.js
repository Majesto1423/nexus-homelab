import express from 'express';
import { allUsers, db, getSetting, runAs, runAsSystem, setSetting } from './db.js';
import { EXTRA_AREAS, adminOnly, can } from './access.js';

// Only the switched-off ones are stored, so modules of later versions start switched on. Keep the ids in sync with
// web/src/modules.js.
export const MODULES = [
  'planner', 'finance', 'food', 'wishlist', 'travel', 'journal', 'photos', 'media', 'games', 'music', 'draw',
  'proxmox', 'services', 'network', 'rack', 'inventory', 'docs', 'files',
];

const PART_OF = { letters: 'docs' };

function disabled() {
  const { off } = getSetting('modules', { off: [] });
  return Array.isArray(off) ? off.filter((id) => MODULES.includes(id)) : [];
}

export function modulesOff() {
  const off = new Set(disabled());
  return [...MODULES, ...EXTRA_AREAS].filter((id) => off.has(PART_OF[id] || id) || !can(id));
}

export const askForModules = () => setSetting('modules', { off: [], pending: true });
export const modulesPending = () => getSetting('modules', {}).pending === true;
const hasAccount = db.prepare('SELECT 1 FROM users LIMIT 1');
const waiting = () => modulesPending() || !hasAccount.get();

export const moduleOn = (id) => !modulesOff().includes(id);

export function moduleOfUrl(url) {
  if (/^\/docs\/briefe(?:[/?#]|$)/.test(String(url || ''))) return 'letters';
  const id = /^\/([a-z]+)(?:[/?#]|$)/.exec(String(url || ''))?.[1];
  return MODULES.includes(id) ? id : null;
}

export function urlFilter() {
  const off = new Set(modulesOff());
  return (x) => !off.has(moduleOfUrl(x.url));
}

// With `perUser` it runs for every account that may see the module, as that person; without it for nobody, reaching
// only the common data.
const jobs = new Map();
const active = new Set();
let stopped = false;
export function stopJobs() {
  stopped = true;
  return Promise.allSettled([...active]);
}
export function moduleJob(id, fn, { onEnable = true, perUser = false, area = id } = {}) {
  let running = null;
  const round = async () => {
    if (!perUser) return runAsSystem(fn);
    for (const user of allUsers().filter((u) => can(area, 'view', u))) {
      try {
        await runAs(user, fn);
      } catch (e) {
        console.error(`Modul ${id} (${user.username}):`, e.message);
      }
    }
    return undefined;
  };
  const job = () => {
    if (stopped || disabled().includes(id) || waiting()) return undefined;
    if (!running) {
      const r = round().finally(() => { running = null; active.delete(r); });
      running = r;
      active.add(r);
    }
    return running;
  };
  if (onEnable) jobs.set(id, [...(jobs.get(id) || []), job]);
  return job;
}

export const modulesRouter = express.Router();

modulesRouter.get('/modules', (req, res) => res.json({ off: modulesOff(), disabled: disabled() }));

modulesRouter.put('/modules', adminOnly, (req, res) => {
  const before = modulesPending() ? MODULES : disabled();
  const wanted = Array.isArray(req.body?.off) ? req.body.off : [];
  const off = MODULES.filter((id) => wanted.includes(id));
  setSetting('modules', { off });
  res.json({ off: modulesOff(), disabled: off });
  for (const id of before.filter((x) => !off.includes(x))) {
    for (const job of jobs.get(id) || []) Promise.resolve().then(job).catch((e) => console.error(`Modul ${id}:`, e.message));
  }
});
