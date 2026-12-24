import { Worker } from 'node:worker_threads';
import { HttpError } from './util.js';

// bcrypt takes a good 200 ms of computing: it has its own thread, and only a few may queue up.
const MAX_WAITING = 8;

const waiting = new Map();
let worker = null;
let lastId = 0;

function start() {
  const w = new Worker(new URL('./passwordWorker.js', import.meta.url));
  w.unref();
  w.on('message', ({ id, result, error }) => {
    const job = waiting.get(id);
    waiting.delete(id);
    if (error) job?.reject(new Error(error)); else job?.resolve(result);
  });
  const gone = (e) => {
    if (worker !== w) return;
    worker = null;
    for (const job of waiting.values()) job.reject(e);
    waiting.clear();
  };
  w.on('error', gone);
  w.on('exit', () => gone(new Error('Passwortprüfung abgebrochen')));
  return w;
}

function ask(password, hash) {
  if (waiting.size >= MAX_WAITING) return Promise.reject(new HttpError(429, 'Gerade laufen zu viele Anmeldungen. Bitte gleich noch einmal versuchen.'));
  worker ||= start();
  return new Promise((resolve, reject) => {
    const id = ++lastId;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, password: String(password ?? ''), hash });
  });
}

export const checkPassword = (password, hash) => ask(password, hash);
export const hashPassword = (password) => ask(password, null);
