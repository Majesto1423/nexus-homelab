import { Agent, WebSocket } from 'undici';
import { getSetting } from './db.js';
import { trimSlashes } from './util.js';

export const HA_DEFAULTS = { url: '', token: '', verifyTls: false, entities: [] };
export const TOGGLE_DOMAINS = new Set(['switch', 'light', 'input_boolean', 'fan', 'automation']);

export const haState = (s) => ({
  entity_id: s.entity_id,
  name: s.attributes?.friendly_name || s.entity_id,
  state: s.state,
  unit: s.attributes?.unit_of_measurement || null,
  device_class: s.attributes?.device_class || null,
  icon: s.attributes?.icon || null,
  changed: s.last_changed,
  toggle: TOGGLE_DOMAINS.has(String(s.entity_id || '').split('.')[0]),
});

const insecure = new Agent({ connect: { rejectUnauthorized: false } });
const listeners = new Set();
let ws = null;
let states = new Map();
let connected = false;
let error = null;
let retryTimer = null;
let closeTimer = null;
let emitTimer = null;
let backoff = 5000;

const config = () => getSetting('homeassistant', HA_DEFAULTS);

export function snapshot() {
  const c = config();
  if (!c.url || !c.token) return { configured: false, connected: false, entities: [] };
  return {
    configured: true,
    connected,
    error,
    entities: connected
      ? c.entities.map((id) => (states.has(id) ? haState(states.get(id)) : { entity_id: id, name: id, state: 'nicht gefunden', missing: true }))
      : [],
  };
}

function emit() {
  clearTimeout(emitTimer);
  emitTimer = setTimeout(() => {
    // an exception in a timer would end the whole process
    try {
      const data = snapshot();
      for (const fn of listeners) fn(data);
    } catch (e) {
      console.error('Home Assistant: Aktualisierung fehlgeschlagen', e);
    }
  }, 120);
}

function disconnect() {
  clearTimeout(retryTimer);
  retryTimer = null;
  if (ws) {
    ws.onclose = null;
    try { ws.close(); } catch {}
  }
  ws = null;
  connected = false;
  states = new Map();
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  if (!listeners.size) return;
  retryTimer = setTimeout(connect, backoff);
  backoff = Math.min(backoff * 2, 60000);
}

function connect() {
  disconnect();
  const c = config();
  if (!c.url || !c.token || !listeners.size) return;
  const url = `${trimSlashes(c.url.trim()).replace(/\/api$/, '').replace(/^http/i, 'ws')}/api/websocket`;
  let socket;
  try {
    socket = new WebSocket(url, c.verifyTls ? undefined : { dispatcher: insecure });
  } catch (e) {
    error = `Ungültige Adresse: ${e.message}`;
    emit();
    return;
  }
  ws = socket;
  let nextId = 1;
  const send = (msg) => socket.send(JSON.stringify({ id: nextId++, ...msg }));

  const handleMessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'auth_required') {
      socket.send(JSON.stringify({ type: 'auth', access_token: c.token.trim() }));
    } else if (msg.type === 'auth_invalid') {
      error = 'Home Assistant lehnt den Token ab.';
      backoff = 60000;
      emit();
      socket.close();
    } else if (msg.type === 'auth_ok') {
      send({ type: 'get_states' });
      send({ type: 'subscribe_events', event_type: 'state_changed' });
    } else if (msg.type === 'result' && msg.id === 1 && msg.success && Array.isArray(msg.result)) {
      states = new Map(msg.result.filter((s) => s && typeof s.entity_id === 'string').map((s) => [s.entity_id, s]));
      connected = true;
      error = null;
      backoff = 5000;
      emit();
    } else if (msg.type === 'event' && msg.event?.event_type === 'state_changed' && msg.event.data) {
      const { entity_id: id, new_state: next } = msg.event.data;
      if (typeof id !== 'string') return;
      if (next && typeof next === 'object') states.set(id, { ...next, entity_id: id });
      else states.delete(id);
      if (connected && config().entities.includes(id)) emit();
    }
  };
  // an exception in a WebSocket event handler would end the whole process
  socket.onmessage = (ev) => {
    try {
      handleMessage(ev);
    } catch (e) {
      console.error('Home Assistant: unerwartete Nachricht', e);
    }
  };
  socket.onerror = () => {
    if (!connected) error = 'Home Assistant nicht erreichbar.';
  };
  socket.onclose = () => {
    if (ws !== socket) return;
    ws = null;
    if (connected) error = 'Verbindung zu Home Assistant unterbrochen, verbinde neu…';
    connected = false;
    emit();
    scheduleRetry();
  };
}

export function haSubscribe(fn) {
  listeners.add(fn);
  clearTimeout(closeTimer);
  if (!ws && !retryTimer) connect();
  fn(snapshot());
  return () => {
    listeners.delete(fn);
    if (!listeners.size) closeTimer = setTimeout(() => { if (!listeners.size) disconnect(); }, 60000);
  };
}

export function haRestart() {
  backoff = 5000;
  error = null;
  if (listeners.size) connect();
}

export function haEntitiesChanged() {
  emit();
}
