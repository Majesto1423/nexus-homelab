// What lies above a page (dialogs, the letter scanner, the search) and what is typed on a page but not saved yet.
// Escape and Back on the phone close the topmost of these instead of leaving the page. Whatever would get lost asks
// first, also when a link is clicked or the window is closed.
import { useEffect, useRef, useState } from 'react';

export const UNSAVED = 'Nicht gespeicherte Eingaben verwerfen?';

const layers = []; // { close, question }, the topmost last. Without `close` it is the page itself
const agreed = (layer) => !layer?.question || window.confirm(layer.question);

/** closes a layer, unless something would get lost and the user wants to keep it */
export const dismiss = (layer) => { if (agreed(layer)) layer.close(); };

/** before the code itself opens another page: false when the user wants to stay */
export const mayLeave = () => agreed(layers.filter((l) => l.question).at(-1));

/**
 * close: what Escape and Back do; null for a page, which Back may leave as soon as the question is answered.
 * question: asked before; empty while nothing would get lost. on: false as long as the layer is not there.
 */
export function useLayer(close, question = '', on = true) {
  const layer = useRef({}).current;
  layer.close = close;
  layer.question = question;
  useEffect(() => {
    if (!on) return undefined;
    layers.push(layer);
    const onKey = (e) => { if (e.key === 'Escape' && layer.close && layers.at(-1) === layer) dismiss(layer); };
    window.addEventListener('keydown', onKey);
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      window.removeEventListener('keydown', onKey);
    };
  }, [layer, on]);
  return layer;
}

// ---------- Tab ----------

const CAN_FOCUS = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';
const dialogs = []; // their boxes, the topmost last

/**
 * For the box of a dialog (with tabIndex -1): the focus goes into it, Tab stays inside while it is the topmost, and when
 * it closes the focus returns to where it was.
 */
export function useFocusInside(ref) {
  const [before] = useState(() => document.activeElement); // now, because a field with autoFocus takes it at once
  useEffect(() => {
    const box = ref.current;
    if (!box) return undefined;
    dialogs.push(box);
    if (!box.contains(document.activeElement)) box.focus({ preventScroll: true });
    const onKey = (e) => {
      if (e.key !== 'Tab' || e.defaultPrevented || dialogs.at(-1) !== box) return;
      const all = [...box.querySelectorAll(CAN_FOCUS)].filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
      const here = document.activeElement;
      if (box.contains(here) && here !== box && here !== (e.shiftKey ? all[0] : all.at(-1))) return;
      e.preventDefault();
      (e.shiftKey ? all.at(-1) : all[0])?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      dialogs.splice(dialogs.indexOf(box), 1);
      document.removeEventListener('keydown', onKey);
      if (before?.isConnected && (!document.activeElement || document.activeElement === document.body)) before.focus({ preventScroll: true });
    };
  }, [ref, before]);
}

// ---------- Back ----------

// The browser has already gone back when it tells us. So we go forward again before react-router hears of it, and then
// close what is on top. react-router numbers its entries in history.state.idx.
const place = () => window.history.state?.idx;
let at = place();       // the entry of the page on the screen
let returnTo = null;    // on the way back to it
let late = 0;
let wanted = false;     // the page itself goes back

/** after every change of the address */
export const notePlace = () => { at = place(); };

/** goes back in the history, for a page that wants it: nothing asks or closes */
export function stepBack(navigate) {
  wanted = true;
  navigate(-1);
}

window.addEventListener('popstate', (e) => {
  const top = layers.at(-1);
  clearTimeout(late);
  if (place() == null) { returnTo = null; return; } // not an entry of react-router
  if (returnTo != null) {
    e.stopImmediatePropagation();
    // Back was pressed twice: only when the browser has taken all its steps does the rest of the way add up
    if (place() !== returnTo) { late = setTimeout(() => window.history.go(returnTo - place()), 50); return; }
    returnTo = null;
    if (top?.close) dismiss(top);
    return;
  }
  const leaving = at != null && place() !== at;
  if (wanted || !top || !leaving || (!top.close && agreed(top))) { wanted = false; return; }
  e.stopImmediatePropagation();
  returnTo = at;
  window.history.go(at - place());
}, true);

// ---------- links and closing the window ----------

document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href]');
  if (!a || a.target === '_blank' || a.hasAttribute('download') || a.origin !== window.location.origin || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (!mayLeave()) { e.preventDefault(); e.stopPropagation(); }
}, true);

window.addEventListener('beforeunload', (e) => {
  if (!layers.some((l) => l.question)) return;
  e.preventDefault();
  e.returnValue = '';
});
