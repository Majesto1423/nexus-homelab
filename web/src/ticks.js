// In the supermarket there is often no connection: ticks stay on this device, also when the app is closed, and are sent
// as soon as Nexus answers again.
import { useEffect, useState } from 'react';
import { api } from './api.js';
import { currentUser, onUser } from './access.js';
import { isRefused } from './autosave.js';
import { toast } from './components/ui.jsx';

const AGAIN_AFTER = 5000;
const NO_ANSWER = 3000;

let owner = null;
let state = { ticks: {}, waiting: false }; // article (5, or 2-5 on a list of account 2) → { on } that Nexus has not confirmed; waiting: it does not answer
let sending = null;
let again = 0;
const listeners = new Set();
const answers = new Set();

const set = (next) => { state = { ...state, ...next }; listeners.forEach((fn) => fn(state)); };
const address = (id) => { const [item, from] = String(id).split('-').reverse(); return `/api/${from ? `of/${from}/` : ''}food/items/${item}`; };
const key = () => `fd-ticks-${owner}`;
const stored = () => { try { return JSON.parse(localStorage.getItem(key())) || {}; } catch { return {}; } };

function keep(id, tick) {
  const put = ({ [id]: _, ...rest }) => (tick ? { ...rest, [id]: tick } : rest);
  try {
    const all = put(stored());
    if (Object.keys(all).length) localStorage.setItem(key(), JSON.stringify(all)); else localStorage.removeItem(key());
  } catch {}
  set({ ticks: put(state.ticks) });
}

async function send() {
  clearTimeout(again);
  const mine = owner;
  for (let id; (id = Object.keys(state.ticks)[0]) !== undefined;) {
    const tick = state.ticks[id];
    const slow = setTimeout(() => owner === mine && set({ waiting: true }), NO_ANSWER);
    const { items, error } = await api.put(address(id), { checked: tick.on }).catch((e) => ({ error: e }));
    clearTimeout(slow);
    if (owner !== mine) return send();
    if (error && !isRefused(error)) {
      set({ waiting: true });
      again = setTimeout(sendTicks, AGAIN_AFTER);
      return undefined;
    }
    set({ waiting: false });
    if (state.ticks[id] === tick) keep(id);
    if (!error) answers.forEach((fn) => fn(items, !Object.keys(state.ticks).length, id));
    else if (error.status !== 404) toast(`Der Haken wurde nicht gespeichert: ${error.message}`, true);
  }
  return undefined;
}

export async function sendTicks() {
  await (sending ??= send().finally(() => { sending = null; }));
  return !Object.keys(state.ticks).length;
}

export const tick = (id, on) => { keep(id, { on }); sendTicks(); };

export const onTicked = (fn) => { answers.add(fn); return () => answers.delete(fn); };

export function useTicks() {
  const [now, setNow] = useState(state);
  useEffect(() => { setNow(state); listeners.add(setNow); return () => listeners.delete(setNow); }, []);
  return now;
}

const follow = () => {
  const id = currentUser()?.id ?? null;
  if (id !== owner) { owner = id; set({ ticks: id == null ? {} : stored(), waiting: false }); }
  if (id != null) sendTicks();
};
onUser(follow);
follow();
window.addEventListener('online', () => sendTicks());
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && sendTicks());
