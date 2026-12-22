// the thread behind passwords.js: { id, password, hash } compares, without a hash it makes a new one
import { parentPort } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

parentPort.on('message', ({ id, password, hash }) => {
  try {
    parentPort.postMessage({ id, result: hash ? bcrypt.compareSync(password, hash) : bcrypt.hashSync(password, 12) });
  } catch (e) {
    parentPort.postMessage({ id, error: e.message });
  }
});
