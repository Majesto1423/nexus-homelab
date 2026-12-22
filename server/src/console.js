import crypto from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { can, whileAllowed } from './access.js';
import { sessionUser } from './auth.js';
import { consoleTicket, consoleUpstream } from './proxmox.js';

// Browser console (noVNC) <-> portal <-> Proxmox. The browser can't talk to Proxmox itself:
// the API token stays on the server and is added to the upstream connection here.

const pending = new Map();
const TTL = 30000;

export async function openConsole(type, vmid, user) {
  const t = await consoleTicket(type, vmid);
  const id = crypto.randomBytes(16).toString('hex');
  pending.set(id, { ...t, type, vmid, user: user.id, expires: Date.now() + TTL });
  setTimeout(() => pending.delete(id), TTL);
  // noVNC authenticates against the VNC server with the ticket as password
  return { id, password: t.ticket };
}

export function attachConsole(server) {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    // Node drops its own error handler before 'upgrade'; anything thrown or emitted here would end the process,
    // and this runs before any login check
    socket.on('error', () => {});
    try {
      const m = /^\/api\/proxmox\/console\/ws\/([a-f0-9]{32})$/.exec(String(req.url || '').split('?')[0]);
      if (!m) return socket.destroy();
      const user = sessionUser(req);
      const session = pending.get(m[1]);
      // same-origin only, so another site can't open a console with the user's cookie
      let sameOrigin = false;
      try { sameOrigin = Boolean(req.headers.origin) && new URL(req.headers.origin).host === req.headers.host; } catch {}
      if (!user || !can('proxmox', 'edit', user) || !session || session.user !== user.id || session.expires < Date.now() || !sameOrigin) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return undefined;
      }
      pending.delete(m[1]);
      wss.handleUpgrade(req, socket, head, (client) => bridge(client, session, user));
    } catch (e) {
      console.error('Konsole:', e.message);
      socket.destroy();
    }
    return undefined;
  });
}

function bridge(client, session, user) {
  const up = consoleUpstream(session, session.type, session.vmid);
  const upstream = new WebSocket(up.url, ['binary'], { headers: up.headers, rejectUnauthorized: up.verifyTls });
  const queue = [];
  const close = (code, reason) => {
    for (const ws of [client, upstream]) {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try { ws.close(code, reason); } catch { ws.terminate(); }
      }
    }
  };
  client.on('message', (data, isBinary) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
    else queue.push([data, isBinary]);
  });
  upstream.on('open', () => { for (const [d, b] of queue.splice(0)) upstream.send(d, { binary: b }); });
  upstream.on('message', (data, isBinary) => { if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary }); });
  upstream.on('error', (e) => { console.error('Konsole:', e.message); close(1011, 'Proxmox-Verbindung fehlgeschlagen'); });
  upstream.on('unexpected-response', (req, res) => { console.error('Konsole: Proxmox antwortet mit', res.statusCode); close(1011, `Proxmox ${res.statusCode}`); });
  upstream.on('close', () => close(1000));
  const release = whileAllowed(user, () => close(1000));
  client.on('close', () => { release(); close(1000); });
  client.on('error', () => close(1000));
}
