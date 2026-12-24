import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

// A restore is unpacked beside the data and swapped in at the next start, before any database is opened. Every step is
// written down first, so a start that breaks off goes on where it stopped.
export const STAGE = '.restore';
export const RESULT = '.restore-result.json';
export const BEFORE = 'before-restore-';

const OTHERS = new Set(['caddy', 'tls', 'lost+found', 'games-cache', 'media-cache', 'backups', STAGE, RESULT]);
/** belongs to Caddy, can be downloaded again or is a backup itself: neither saved nor replaced */
export const notOurs = (name) => OTHERS.has(name) || name.startsWith('imdb.db') || name.startsWith(BEFORE);

export function writeMark(dataDir, mark) {
  const file = path.join(dataDir, STAGE, 'ready.json');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(mark));
  fs.renameSync(`${file}.tmp`, file);
}

export function finishRestore(dataDir) {
  const stage = path.join(dataDir, STAGE);
  const file = path.join(stage, 'ready.json');
  if (!fs.existsSync(file)) return;
  const mark = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [fresh, old] = [path.join(stage, 'new'), path.join(stage, 'old')];
  const move = (from, to, names) => { for (const name of names) fs.renameSync(path.join(from, name), path.join(to, name)); };
  const step = (phase) => { mark.phase = phase; writeMark(dataDir, mark); };
  const report = (more) => fs.writeFileSync(path.join(dataDir, RESULT), JSON.stringify({ at: Date.now(), by: mark.by, created: mark.created, undo: mark.undo, ...more }));
  console.log('Backup wird eingespielt …');
  const cleanUp = () => {
    fs.rmSync(file, { force: true });
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e) { console.error(`${stage}:`, e.message); }
  };
  if (!mark.phase.startsWith('back')) {
    try {
      if (mark.phase === 'out') {
        fs.mkdirSync(old, { recursive: true });
        move(dataDir, old, fs.readdirSync(dataDir).filter((n) => !notOurs(n)));
        step('in');
      }
      if (mark.phase === 'in') {
        move(fresh, dataDir, fs.readdirSync(fresh));
        step('done');
      }
    } catch (e) {
      console.error('Backup einspielen fehlgeschlagen, die bisherigen Daten kommen zurück:', e);
      mark.error = e.message;
      // two steps, so that a second break never takes an old file for a new one
      step(mark.phase === 'in' ? 'back-new' : 'back-old');
    }
  }
  if (mark.phase === 'back-new') {
    move(dataDir, fresh, mark.names.filter((n) => fs.existsSync(path.join(dataDir, n))));
    step('back-old');
  }
  if (mark.phase === 'back-old') {
    if (fs.existsSync(old)) move(old, dataDir, fs.readdirSync(old));
    report({ ok: false, error: mark.error });
    cleanUp();
    return;
  }
  // sessions that were ended since the backup must not come back to life
  const db = new Database(path.join(dataDir, 'homelab.db'));
  try { db.prepare('DELETE FROM sessions').run(); } finally { db.close(); }
  const before = `${BEFORE}${mark.stamp}`;
  if (fs.existsSync(old)) fs.renameSync(old, path.join(dataDir, before));
  report({ ok: true, before });
  cleanUp();
  console.log(`Backup eingespielt, die bisherigen Daten liegen in ${before}`);
}
