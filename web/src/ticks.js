// Ticks on the shopping list. In the supermarket there is often no connection: then they stay on this device, also when
// the app is closed, and are sent as soon as Nexus answers again.
import { useEffect, useState } from 'react';
import { api } from './api.js';
import { currentUser, onUser } from './access.js';
import { isRefused } from './autosave.js';
import { toast } from './components/ui.jsx';

const AGAIN_AFTER = 5000;
const NO_ANSWER = 3000; // so long an answer may take before the page says that a tick is not sent yet

let owner = null;
let state = { ticks: {}, waiting: false }; // article → { on } that Nexus has not confirmed; waiting: it does not answer
let sending = null;
let again = 0;
const listeners = new Set();
const answers = new Set();

const set = (next) => { state = { ...state, ...next }; listeners.forEach((fn) => fn(state)); };
const key = () => `fd-ticks-${owner}`;
const stored = () => { try { return JSON.parse(localStorage.getItem(key())) || {}; } catch { return {}; } };

/** remembers a tick; without `tick` it is done with */
function keep(id, tick) {
  const put = ({ [id]: _, ...rest }) => (tick ? { ...rest, [id]: tick } : rest);
  try {
    const all = put(stored()); // there may be some of another tab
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
    const { items, error } = await api.put(`/api/food/items/${id}`, { checked: tick.on }).catch((e) => ({ error: e }));
    clearTimeout(slow);
    if (owner !== mine) return send(); // somebody else signed in
    if (error && !isRefused(error)) {
      set({ waiting: true });
      again = setTimeout(sendTicks, AGAIN_AFTER);
      return undefined;
    }
    set({ waiting: false });
    if (state.ticks[id] === tick) keep(id); // not when it was ticked again in the meantime
    if (!error) answers.forEach((fn) => fn(items, !Object.keys(state.ticks).length));
    else if (error.status !== 404) toast(`Der Haken wurde nicht gespeichert: ${error.message}`, true); // 404: the article is gone
  }
  return undefined;
}

/** sends what is still here; false when Nexus does not answer */
export async function sendTicks() {
  await (sending ??= send().finally(() => { sending = null; }));
  return !Object.keys(state.ticks).length;
}

/** ticks an article or takes the tick away again */
export const tick = (id, on) => { keep(id, { on }); sendTicks(); };

/** fn(items, done) gets the list after every tick that arrived; done: it was the last one */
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
