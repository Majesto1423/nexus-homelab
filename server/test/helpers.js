// Starts a real Nexus server for a test file: its own empty data folder, a free port, no internet needed.
// Background jobs stay asleep, because a new installation waits until the modules are chosen (modules.js).
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const tempDir = (prefix = 'nexus-test-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** starts the server; `dataDir` may be given to start again on the data of an earlier run */
export async function startServer({ dataDir = tempDir(), env = {} } = {}) {
  const port = await freePort();
  const output = [];
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_DIR,
    env: { PATH: process.env.PATH, TZ: 'Europe/Berlin', NODE_ENV: 'test', DATA_DIR: dataDir, PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => output.push(String(d)));
  child.stderr.on('data', (d) => output.push(String(d)));
  // no server is left running when the test file ends early
  process.once('exit', () => child.kill('SIGKILL'));
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve(code ?? signal)));
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`Server beendet mit ${child.exitCode}:\n${output.join('')}`);
    try {
      const r = await fetch(`${url}/api/auth/status`);
      if (r.ok) break;
    } catch {}
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`Server startet nicht:\n${output.join('')}`);
    }
    await sleep(100);
  }
  return {
    url,
    dataDir,
    output,
    child,
    /** resolves with the exit code (or the signal that killed the server) */
    exited,
    client: () => client(url),
    async stop({ keepData = false } = {}) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        // unref: once the server is gone, the rest of the 15 s must not keep the test file running
        await Promise.race([exited, new Promise((r) => { setTimeout(r, 15000).unref(); })]);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await exited;
      }
      if (!keepData) fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** a browser stand-in: keeps the session cookie and sends the X-HL header like web/src/api.js */
export function client(base) {
  let cookie = '';
  async function call(method, url, body, { csrf = true, headers = {} } = {}) {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    if (method !== 'GET' && csrf) h['x-hl'] = '1';
    let payload;
    if (body !== undefined) {
      h['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(base + url, { method, headers: h, body: payload, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const [name, value] = pair.split('=');
      if (name === 'hl_session') cookie = value ? `hl_session=${value}` : '';
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, data };
  }
  return {
    get: (url, opts) => call('GET', url, undefined, opts),
    post: (url, body = {}, opts) => call('POST', url, body, opts),
    put: (url, body = {}, opts) => call('PUT', url, body, opts),
    del: (url, body, opts) => call('DELETE', url, body, opts),
    get cookie() { return cookie; },
    set cookie(v) { cookie = v; },
    async login(username, password) {
      const r = await call('POST', '/api/auth/login', { username, password });
      if (r.status !== 200) throw new Error(`Anmeldung als ${username}: ${r.status} ${JSON.stringify(r.data)}`);
      return r;
    },
  };
}

/** creates the first account (admin) and returns its signed-in client */
export async function setupAdmin(server, username = 'admin', password = 'geheim-12345') {
  const c = server.client();
  const r = await c.post('/api/auth/setup', { username, password });
  if (r.status !== 200) throw new Error(`Einrichtung: ${r.status} ${JSON.stringify(r.data)}`);
  return c;
}

// ---------- TOTP, independent of auth.js ----------

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Decode(str) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of String(str).toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    value = ((value << 5) | B32.indexOf(ch)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const totpStepNow = () => Math.floor(Date.now() / 30000);

export function totp(secret, step = totpStepNow()) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
}
