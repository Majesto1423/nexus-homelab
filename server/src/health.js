import fs from 'node:fs';
import { DATA_DIR, db } from './db.js';

// Answers without a login, so it tells nothing but which check failed.

const MIN_FREE = 100 * 1024 * 1024;
const EVERY = 10000;

db.exec('CREATE TABLE IF NOT EXISTS health (id INTEGER PRIMARY KEY CHECK (id = 1), ts INTEGER NOT NULL)');
const touch = db.prepare('INSERT INTO health (id, ts) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET ts = excluded.ts');

let stopping = false;
export const markStopping = () => { stopping = true; };

function check() {
  const failed = [];
  try { touch.run(Date.now()); } catch { failed.push('database'); }
  try { fs.accessSync(DATA_DIR, fs.constants.W_OK); } catch { failed.push('data'); }
  try {
    const st = fs.statfsSync(DATA_DIR);
    if (st.bavail * st.bsize < MIN_FREE) failed.push('space');
  } catch { failed.push('space'); }
  return failed;
}

let last = { at: 0, failed: [] };
export function health(req, res) {
  res.set('Cache-Control', 'no-store');
  if (stopping) return res.status(503).json({ status: 'stopping' });
  if (Date.now() - last.at >= EVERY) last = { at: Date.now(), failed: check() };
  if (last.failed.length) return res.status(503).json({ status: 'error', failed: last.failed });
  return res.json({ status: 'ok' });
}
