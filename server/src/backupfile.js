import crypto from 'node:crypto';
import fs from 'node:fs';
import { Transform } from 'node:stream';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

// An encrypted backup: magic, salt, then frames of at most 1 MiB. A frame is its length (the top bit marks the last
// one), AES-256-GCM ciphertext and tag. The nonce is the number of the frame, so no frame can be moved, repeated or left
// out, and a file that was cut off lacks the last one. The key is new for every file (random salt).
const MAGIC = Buffer.from('NEXUSBK1');
const SALT = 16;
const TAG = 16;
const CHUNK = 1024 * 1024;
const LAST = 0x80000000;
const scrypt = promisify(crypto.scrypt);
const keyOf = (password, salt) => scrypt(String(password).normalize('NFC'), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

const nonceOf = (n) => { const b = Buffer.alloc(12); b.writeBigUInt64BE(BigInt(n), 4); return b; };

class Collect extends Transform {
  parts = [];

  held = 0;

  add(chunk) { this.parts.push(chunk); this.held += chunk.length; }

  take(n) {
    const all = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts, this.held);
    this.parts = all.length > n ? [all.subarray(n)] : [];
    this.held = all.length - n;
    return all.subarray(0, n);
  }
}

export async function encrypt(password) {
  const salt = crypto.randomBytes(SALT);
  const key = await keyOf(password, salt);
  let n = 0;
  const frame = (plain, last) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE((plain.length | (last ? LAST : 0)) >>> 0);
    const c = crypto.createCipheriv('aes-256-gcm', key, nonceOf(n++)).setAAD(head);
    return Buffer.concat([head, c.update(plain), c.final(), c.getAuthTag()]);
  };
  const out = new Collect({
    transform(chunk, _, done) {
      this.add(chunk);
      // one full frame always stays back, because the last one has to be marked
      while (this.held > CHUNK) this.push(frame(this.take(CHUNK), false));
      done();
    },
    flush(done) { this.push(frame(this.take(this.held), true)); done(); },
  });
  out.push(Buffer.concat([MAGIC, salt]));
  return out;
}

export const WRONG_PASSWORD = 'Das Passwort stimmt nicht, oder die Datei ist beschädigt';
const broken = (message) => Object.assign(new Error(message), { status: 400 });

const wrongPassword = () => Object.assign(broken(WRONG_PASSWORD), { code: 'password' });
function decrypt(password) {
  let key = null;
  let n = 0;
  let ended = false;
  const read = (self) => {
    for (;;) {
      if (ended) {
        if (self.held) throw broken('Hinter dem Ende des Backups stehen noch Daten, die Datei ist beschädigt');
        return;
      }
      if (self.held < 4) return;
      const [first] = self.parts;
      if (first.length < 4) self.parts = [Buffer.concat(self.parts, self.held)];
      const head = self.parts[0].readUInt32BE(0);
      const size = (head & ~LAST) >>> 0;
      if (size > CHUNK) throw wrongPassword();
      if (self.held < 4 + size + TAG) return;
      const box = self.take(4 + size + TAG);
      const d = crypto.createDecipheriv('aes-256-gcm', key, nonceOf(n++), { authTagLength: TAG }).setAAD(box.subarray(0, 4)).setAuthTag(box.subarray(4 + size));
      let plain;
      try { plain = Buffer.concat([d.update(box.subarray(4, 4 + size)), d.final()]); } catch { throw n === 1 ? wrongPassword() : broken('Die Datei ist beschädigt'); }
      ended = (head & LAST) !== 0;
      self.push(plain);
    }
  };
  return new Collect({
    transform(chunk, _, done) {
      this.add(chunk);
      (async () => {
        if (!key) {
          if (this.held < MAGIC.length + SALT) return;
          key = await keyOf(password, Buffer.from(this.take(MAGIC.length + SALT).subarray(MAGIC.length)));
        }
        read(this);
      })().then(() => done(), done);
    },
    flush(done) { done(ended ? null : broken('Die Datei ist unvollständig')); },
  });
}

export function kindOf(file) {
  const head = Buffer.alloc(MAGIC.length);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  if (head.equals(MAGIC)) return 'encrypted';
  return head[0] === 0x1f && head[1] === 0x8b ? 'plain' : null;
}

/** the steps from the stored file to the tar archive in it, for pipeline() */
export function unpackSteps(file, password) {
  const kind = kindOf(file);
  if (!kind) throw broken('Das ist kein Nexus-Backup');
  if (kind === 'encrypted' && !password) throw Object.assign(broken('Dieses Backup ist verschlüsselt. Bitte das Backup-Passwort eingeben.'), { code: 'password' });
  return [fs.createReadStream(file, { highWaterMark: CHUNK }), ...(kind === 'encrypted' ? [decrypt(password)] : []), zlib.createGunzip()];
}
