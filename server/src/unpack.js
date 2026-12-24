// Turns an encrypted backup into an ordinary tar archive, without a running Nexus:
//   node src/unpack.js nexus-backup-….nexusbackup nexus-backup.tar
import fs from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { pipeline } from 'node:stream/promises';
import { kindOf, unpackSteps } from './backupfile.js';

const [file, to] = process.argv.slice(2);
if (!file || !to) {
  console.error('Aufruf: node src/unpack.js <Backup-Datei> <Ziel.tar>');
  process.exit(2);
}
async function ask() {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try { return await rl.question('Backup-Passwort: '); } finally { rl.close(); }
}
try {
  const password = kindOf(file) === 'encrypted' ? process.env.NEXUS_BACKUP_PASSWORD || await ask() : null;
  await pipeline([...unpackSteps(file, password), fs.createWriteStream(to, { flags: 'wx', mode: 0o600 })]);
  console.error(`Entpackt nach ${to}`);
} catch (e) {
  console.error(e.code === 'EEXIST' ? `${to} gibt es schon` : e.message);
  process.exit(1);
}
