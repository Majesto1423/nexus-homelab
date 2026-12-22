import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { currentUser, onUser } from './access.js';
import { toast } from './components/ui.jsx';

// Saving while you type. Every change belongs to the address it was typed for (/api/docs/5) and goes nowhere else.
// What could not be saved stays in this tab and is tried again, also when the page was left in the meantime.
const AGAIN_AFTER = 8000;
const LONGEST = 10000; // somebody types or draws without a pause: save in between

const TAB = Math.random().toString(36).slice(2); // see server/src/versions.js

const queues = new Map(); // address → its requests one after the other, so an older save can't overtake a newer one
const open = new Set(); // pages that are open right now: { url, user, pending, … }
const left = new Map(); // user + address → changes of pages that were closed before saving worked
let running = 0; // saves on their way

const some = (changes) => Object.keys(changes).length > 0;
const userId = () => currentUser()?.id ?? null;
// the server looked at it and said no, the same request again won't help
export const isRefused = (e) => e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status);

function inTurn(url, job) {
  const run = (queues.get(url) || Promise.resolve()).then(() => job(), () => job());
  queues.set(url, run);
  return run.finally(() => { if (queues.get(url) === run) queues.delete(url); });
}

async function put({ url, send = api.put, version, base }, changes) {
  running += 1;
  try { return await send(url, version ? { ...changes, base, tab: TAB } : changes); } finally { running -= 1; }
}

function flush(box) {
  clearTimeout(box.timer);
  return inTurn(box.url, async () => {
    if (!some(box.pending)) return;
    if (box.user !== userId()) return box.open ? undefined : keep(box); // never into the account of somebody else
    if (box.conflict) return box.open ? undefined : keep(box, box.conflict); // waits for a decision
    const changes = box.pending;
    box.pending = {};
    box.since = null;
    box.show('saving');
    let saved;
    try {
      saved = await put(box, changes);
    } catch (e) {
      box.pending = { ...changes, ...box.pending };
      if (!box.open) return keep(box, e);
      if (e.code !== 'conflict') return failed(box, e);
      box.conflict = e;
      return box.show('conflict');
    }
    box.failed = false;
    if (box.version) box.base = saved[box.version];
    box.show(some(box.pending) ? 'dirty' : 'saved');
    // what was typed wins over the answer: the server trims texts, and a space at the end would vanish while typing
    box.onSaved?.(saved, { ...changes, ...box.pending });
    // the same entry can be on screen twice (a dashboard module in its cell and enlarged)
    open.forEach((b) => {
      if (b === box || b.url !== box.url || some(b.pending)) return;
      b.base = box.base;
      b.onSaved?.(saved, {});
    });
  });
}

function failed(box, e) {
  box.show('error');
  if (!box.failed && e.status !== 401) toast(`Speichern fehlgeschlagen: ${e.message}`, true); // 401: the sign-in covers the page
  box.failed = true;
  if (isRefused(e)) return;
  clearTimeout(box.timer);
  box.timer = setTimeout(() => flush(box), AGAIN_AFTER);
}

// the page is closed and its last changes are not saved; without an error there is nobody to tell: they signed out
function keep({ url, user, name, send, version, base, pending }, e) {
  if (e?.status === 404) return toast(`${name} gibt es nicht mehr, die letzte Änderung ließ sich nicht speichern`, true);
  const key = `${user} ${url}`;
  left.set(key, { key, url, user, name, send, version, base, changes: { ...left.get(key)?.changes, ...pending }, refused: Boolean(e) && isRefused(e) });
  if (e) toast(isRefused(e)
    ? `${name} wurde nicht gespeichert: ${e.message}. Beim nächsten Öffnen ist deine Änderung noch da.`
    : `${name} ist noch nicht gespeichert: ${e.message}. Nexus versucht es weiter, bitte diesen Tab offen lassen.`, true);
  sendLeftSoon();
}

let leftTimer;
function sendLeftSoon() {
  clearTimeout(leftTimer);
  if ([...left.values()].some((l) => !l.refused && l.user === userId())) leftTimer = setTimeout(sendLeft, AGAIN_AFTER);
}
async function sendLeft() {
  for (const l of [...left.values()]) {
    if (l.refused || l.user !== userId()) continue;
    await inTurn(l.url, async () => {
      if (left.get(l.key) !== l) return; // the page was opened again and took them over
      try {
        await put(l, l.changes);
        left.delete(l.key);
        toast(`${l.name} ist jetzt gespeichert`);
      } catch (e) {
        l.refused = isRefused(e);
        if (e.status === 404) left.delete(l.key);
      }
    });
  }
  sendLeftSoon();
}

const retry = () => { open.forEach((box) => box.failed && flush(box)); sendLeft(); };
onUser(() => { if (currentUser()) retry(); }); // signed in again
window.addEventListener('online', retry);
// switching apps on the phone or hiding the tab: the window may never come back
document.addEventListener('visibilitychange', () => { open.forEach(document.visibilityState === 'hidden' ? flush : lookAgain); });

// back in this tab: the text may have been changed on another device in the meantime
function lookAgain(box) {
  if (!box.version || box.base === undefined || some(box.pending)) return;
  inTurn(box.url, async () => {
    const entry = await api.get(box.url);
    if (!box.open || box.user !== userId() || some(box.pending) || entry[box.version] === box.base) return;
    box.base = entry[box.version];
    box.onOther(entry);
  }).catch(() => {}); // then it comes out with the next save
}
window.addEventListener('beforeunload', (e) => {
  if (!running && !left.size && ![...open].some((box) => some(box.pending))) return;
  e.preventDefault();
  e.returnValue = '';
});

/** before signing out: what was typed in the last second is not saved yet */
export const saveNow = () => Promise.all([...open].map(flush));

/**
 * state: saved, dirty, saving or error. name appears in messages („Titel“), onSaved gets the answer and what was typed.
 * delay: null for values that must not be saved half-typed; they go out with flush() or when the window closes.
 * send(url, changes): when the changes have to become something else than a PUT of themselves
 * version: the field of the answer that changes with every save, for texts that may be open on two devices. Then nothing
 * is overwritten that was written elsewhere: state becomes "conflict" until keepOwn() or takeOther() (see Conflict in
 * ui.jsx), and onOther(entry) gets the version from the other device, also when somebody comes back to this tab.
 */
export function useAutosave(url, { name, delay = 1200, send, onSaved, version, onOther }) {
  const [state, setState] = useState('saved');
  const ref = useRef(null);
  if (ref.current?.url !== url) ref.current = { url, user: userId(), pending: {}, timer: null, failed: false, open: true };
  const box = ref.current;
  Object.assign(box, { name, send, onSaved, version, onOther, show: (s) => box.open && setState(s) });

  useEffect(() => {
    box.open = true;
    open.add(box);
    setState('saved');
    return () => {
      box.open = false;
      open.delete(box);
      if (some(box.pending)) flush(box); else clearTimeout(box.timer);
    };
  }, [box]);

  const later = (wait) => {
    clearTimeout(box.timer);
    if (wait == null) return;
    box.since ??= Date.now();
    box.timer = setTimeout(() => flush(box), Math.min(wait, box.since + LONGEST - Date.now()));
  };
  // an entry plus what is typed but not saved yet, also what was left over when its window was closed
  const resume = (entry) => {
    const key = `${box.user} ${url}`;
    const kept = left.get(key);
    if (version && !some(box.pending)) box.base = entry[version];
    if (kept && box.open) {
      left.delete(key);
      box.base = kept.base;
      box.pending = { ...kept.changes, ...box.pending };
      setState('dirty');
      later(0);
    }
    return { ...entry, ...box.pending };
  };

  return {
    state,
    change: (patch, wait = delay) => {
      box.pending = { ...box.pending, ...patch };
      if (box.conflict) return;
      setState('dirty');
      later(wait);
    },
    // a value that can't be saved the way it is typed right now (an emptied title), the last saved one stays
    forget: (field) => {
      const { [field]: _, ...rest } = box.pending;
      box.pending = rest;
      if (some(rest)) return;
      clearTimeout(box.timer);
      box.since = null;
      setState((s) => (s === 'saving' ? s : 'saved'));
    },
    flush: () => flush(box),
    load: () => inTurn(url, async () => resume(await api.get(url))),
    resume,
    // another request about the same entry: waits for running saves, so the answers arrive in order too
    inTurn: (job) => inTurn(url, job),
    // state "conflict": the version from the other device
    other: () => api.get(url),
    // what is typed here replaces it …
    keepOwn: () => {
      box.conflict = null;
      box.base = undefined;
      return flush(box);
    },
    // … or the other way round
    takeOther: () => inTurn(url, async () => {
      const entry = await api.get(url);
      Object.assign(box, { conflict: null, pending: {}, since: null, base: entry[version] });
      setState('saved');
      onOther(entry);
    }),
    // nothing may be saved after deleting, or the entry would come back; if deleting fails, the text is still there
    remove: () => {
      clearTimeout(box.timer);
      return inTurn(url, async () => {
        const held = box.pending;
        box.pending = {};
        try {
          await api.del(url);
          clearTimeout(box.timer);
          Object.assign(box, { pending: {}, conflict: null, base: undefined });
          setState('saved');
        } catch (e) {
          box.pending = { ...held, ...box.pending };
          if (some(box.pending)) later(delay);
          throw e;
        }
      });
    },
  };
}
