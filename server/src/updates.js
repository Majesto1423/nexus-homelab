import fs from 'node:fs';
import express from 'express';
import { getSetting, setSetting } from './db.js';
import { ah, HttpError } from './util.js';

// Tells the user that a newer Nexus exists; installing it stays a job for the command line (README).
// The only thing it does is read CHANGELOG.md and the list of releases of the public repository, at most once a day,
// and nothing about this installation is sent along. If you run your own version of Nexus, point REPO at its repository.
// A version counts once its GitHub release exists: the release workflow creates it only after the Docker image is
// uploaded, so nobody is told about an update that update.sh cannot fetch yet.
const REPO = 'Majesto1423/nexus-homelab';
const CHANGELOG = `https://raw.githubusercontent.com/${REPO}/main/CHANGELOG.md`;
const RELEASES = `https://api.github.com/repos/${REPO}/releases?per_page=30`;
const DAY = 24 * 3600 * 1000;

export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const parts = (v) => v.split('.').map(Number);
export function newer(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

// "## 1.2.0 – 24.12.2026" starts a version, "- text" is one change (indented lines continue it)
export function parseChangelog(text) {
  const list = [];
  let cur = null;
  for (const line of String(text).split(/\r?\n/)) {
    const head = /^##\s+v?(\d{1,4}\.\d{1,4}\.\d{1,4})(?:\s+[–—-]\s+(.{1,40}))?\s*$/.exec(line);
    if (head) { cur = { version: head[1], date: head[2] || '', changes: [] }; list.push(cur); continue; }
    if (!cur) continue;
    const item = /^[-*]\s+(.+)$/.exec(line);
    if (item) cur.changes.push(item[1].trim().slice(0, 400));
    else if (/^\s+\S/.test(line) && cur.changes.length) cur.changes.push(`${cur.changes.pop()} ${line.trim()}`.slice(0, 400));
  }
  return list.slice(0, 30).map((e) => ({ ...e, changes: e.changes.slice(0, 40) }));
}

const enabled = () => getSetting('updates', { enabled: true }).enabled !== false;

/** the versions newer than `current` that are released, newest first; entries saved before 1.7.0 have no `released` */
export function pending(entries, current) {
  return (Array.isArray(entries) ? entries : [])
    .filter((e) => newer(e.version, current) && e.released !== false)
    .sort((a, b) => (newer(a.version, b.version) ? -1 : 1));
}

export function updateInfo() {
  const { checkedAt, entries } = getSetting('updates-state', { checkedAt: null, entries: [] });
  const fresh = pending(entries, VERSION);
  return { version: VERSION, enabled: enabled(), checkedAt, latest: fresh[0]?.version || null, entries: fresh, url: `https://github.com/${REPO}` };
}

async function load(url, accept) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Nexus-Homelab-Portal', Accept: accept }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.text()).slice(0, 500000);
  } catch (e) {
    throw new HttpError(502, `GitHub ist nicht erreichbar (${e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.message})`);
  }
}

/** tag names of the published releases, without the "v" */
export function releasedVersions(json) {
  let list;
  try { list = JSON.parse(json); } catch { return null; }
  if (!Array.isArray(list)) return null;
  return new Set(list.filter((r) => r && !r.draft && !r.prerelease && typeof r.tag_name === 'string').map((r) => r.tag_name.replace(/^v/, '')));
}

async function check() {
  const [text, releases] = await Promise.all([load(CHANGELOG, 'text/plain'), load(RELEASES, 'application/vnd.github+json')]);
  const released = releasedVersions(releases);
  if (!released) throw new HttpError(502, 'Die Liste der Versionen auf GitHub ist nicht lesbar');
  const entries = parseChangelog(text).map((e) => ({ ...e, released: released.has(e.version) }));
  if (!entries.length) throw new HttpError(502, 'Die Änderungsliste auf GitHub ist nicht lesbar');
  setSetting('updates-state', { checkedAt: Date.now(), entries });
}

function checkIfDue() {
  if (!enabled()) return;
  const { checkedAt } = getSetting('updates-state', { checkedAt: 0 });
  if (Date.now() - (checkedAt || 0) < DAY) return;
  check().catch((e) => console.error('Update-Prüfung:', e.message));
}

export function startUpdates() {
  setTimeout(checkIfDue, 60 * 1000);
  setInterval(checkIfDue, 3 * 3600 * 1000);
}

export const updatesRouter = express.Router();

updatesRouter.get('/updates', (req, res) => res.json(updateInfo()));

updatesRouter.put('/updates', (req, res) => {
  setSetting('updates', { enabled: Boolean(req.body?.enabled) });
  res.json(updateInfo());
  checkIfDue();
});

updatesRouter.post('/updates/check', ah(async (req, res) => {
  await check();
  res.json(updateInfo());
}));
