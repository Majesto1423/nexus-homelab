// CSS animations are switched off by the custom stylesheet; the Web Animations started here are not, so they ask
// motionOk() first.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { getCustom } from './theme.js';

let cached = null;
if (typeof window !== 'undefined') {
  window.addEventListener('hl:theme', () => { cached = null; });
  window.addEventListener('storage', () => { cached = null; });
}

export function motionOk() {
  if (typeof window === 'undefined' || document.visibilityState === 'hidden') return false;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  if (cached === null) cached = getCustom().motion === 'on';
  return cached;
}

export const EASE_OUT = 'cubic-bezier(.2, .8, .2, 1)';
export const EASE_IN = 'cubic-bezier(.4, 0, 1, 1)';

/* React removes an element at once. The detached node is put back for the length of its exit animation; React no
   longer knows it and never touches it again. */
export function playExit(node, parent, next, run) {
  if (!node || !parent?.isConnected || node.isConnected) return;
  node.setAttribute('inert', '');
  node.setAttribute('aria-hidden', 'true');
  node.classList.add('is-leaving');
  node.style.pointerEvents = 'none';
  parent.insertBefore(node, next && next.parentNode === parent ? next : null);
  let anim;
  try { anim = run(node); } catch { anim = null; }
  if (!anim) { node.remove(); return; }
  const done = () => node.remove();
  anim.onfinish = done;
  anim.oncancel = done;
  setTimeout(done, 1000); // safety net, e.g. when the tab is hidden and animations stall
}

export function useExit(ref, run) {
  const runRef = useRef(run);
  runRef.current = run;
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (!node || !motionOk()) return;
      const parent = node.parentNode;
      const next = node.nextSibling;
      // the cleanup runs before React takes the node out; put it back right after that
      queueMicrotask(() => playExit(node, parent, next, runRef.current));
    };
  }, [ref]);
}

/* The wrapper has no padding, so height 0 means hidden. */
export function Unfold({ className = '', children, ...rest }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !motionOk()) return;
    const h = el.offsetHeight;
    if (!h) return;
    el.style.overflow = 'hidden';
    const a = el.animate([{ height: '0px', opacity: 0 }, { height: `${h}px`, opacity: 1 }], { duration: Math.min(320, 160 + h / 6), easing: EASE_OUT });
    a.onfinish = a.oncancel = () => { el.style.overflow = ''; };
  }, []);
  useExit(ref, (node) => {
    node.style.overflow = 'hidden';
    const h = node.offsetHeight;
    return node.animate([{ height: `${h}px`, opacity: 1 }, { height: '0px', opacity: 0 }], { duration: Math.min(260, 130 + h / 8), easing: EASE_IN, fill: 'forwards' });
  });
  return <div ref={ref} className={`unfold ${className}`} {...rest}>{children}</div>;
}

/* React keeps the same DOM node for the same key, so nodes are matched by identity. Many changes at once (a new
   filter, another week) count as a reload: no fades. */
const MOVE_MS = 260;
const BIG_CHANGE = 6;

function relRect(el, box, cont) {
  const r = el.getBoundingClientRect();
  return { x: r.left - box.left + cont.scrollLeft, y: r.top - box.top + cont.scrollTop, w: r.width, h: r.height };
}

export function useListMotion({ enter = true, exit = true } = {}) {
  const ref = useRef(null);
  const state = useRef({ pos: new Map(), first: true });
  useLayoutEffect(() => {
    const cont = ref.current;
    if (!cont) return;
    const st = state.current;
    const kids = [...cont.children].filter((el) => !el.classList.contains('is-leaving'));
    const box = cont.getBoundingClientRect();
    const ok = !st.first && motionOk() && box.width > 0;
    const now = new Map();
    const moves = [];
    const added = [];
    for (const el of kids) {
      const seen = el._lmAnim ? relRect(el, box, cont) : null;
      if (el._lmAnim) { el._lmAnim.cancel(); el._lmAnim = null; }
      const at = relRect(el, box, cont);
      now.set(el, at);
      const before = st.pos.get(el);
      if (!before) { added.push(el); continue; }
      // an interrupted slide still had an offset: the entry starts where it was seen, not where it was laid out
      const from = seen ? { x: before.x + seen.x - at.x, y: before.y + seen.y - at.y } : before;
      const dx = from.x - at.x;
      const dy = from.y - at.y;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) moves.push([el, dx, dy]);
    }
    const removed = [...st.pos.keys()].filter((el) => !now.has(el));
    const prev = st.pos;
    st.pos = now;
    st.first = false;
    if (!ok) return;
    const big = added.length + removed.length > BIG_CHANGE;
    const view = window.innerHeight;
    const visible = (el, r) => box.top + r.y - cont.scrollTop < view && box.top + r.y - cont.scrollTop + r.h > 0;

    for (const [el, dx, dy] of moves) {
      if (!visible(el, now.get(el)) && !visible(el, { ...now.get(el), y: now.get(el).y + dy })) continue;
      const a = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: EASE_OUT });
      el._lmAnim = a;
      a.onfinish = () => { if (el._lmAnim === a) el._lmAnim = null; };
    }
    if (big) return;
    if (enter) {
      for (const el of added) {
        if (!visible(el, now.get(el))) continue;
        el.animate([{ opacity: 0, transform: 'translateY(-6px) scale(.98)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE_OUT, delay: 40 * Math.min(added.indexOf(el), 4), fill: 'backwards' });
      }
    }
    if (exit) {
      for (const el of removed) {
        const r = prev.get(el);
        // a table row cannot stand on its own; it simply goes, the rows below still close up
        if (!r || el.tagName === 'TR' || !visible(el, r)) continue;
        playExit(el, cont, null, (node) => {
          Object.assign(node.style, { position: 'absolute', margin: '0', left: '0px', top: '0px', width: `${r.w}px`, height: `${r.h}px`, boxSizing: 'border-box', zIndex: '1' });
          const g = node.getBoundingClientRect();
          node.style.left = `${box.left + r.x - cont.scrollLeft - g.left}px`;
          node.style.top = `${box.top + r.y - cont.scrollTop - g.top}px`;
          return node.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.96)' }], { duration: 200, easing: EASE_IN, fill: 'forwards' });
        });
      }
    }
  });
  return ref;
}

export function MotionList({ as: Tag = 'div', enter, exit, children, ...rest }) {
  const ref = useListMotion({ enter, exit });
  return <Tag ref={ref} {...rest}>{children}</Tag>;
}

/* Only a text with exactly one German-formatted number counts up, anything else (a date, "keine") is shown as it is. */
const NUM = /-?\d{1,3}(?:\.\d{3})+(?:,\d+)?|-?\d+(?:,\d+)?/g;

function parseFigure(text) {
  const hits = text.match(NUM);
  if (!hits || hits.length !== 1) return null;
  const raw = hits[0];
  const at = text.indexOf(raw);
  const decimals = raw.includes(',') ? raw.split(',')[1].length : 0;
  return {
    value: Number(raw.replace(/\./g, '').replace(',', '.')),
    decimals,
    group: raw.includes('.'),
    before: text.slice(0, at),
    after: text.slice(at + raw.length),
  };
}

export function Count({ children, duration = 650, className = '' }) {
  const ref = useRef(null);
  const last = useRef(null);
  const text = typeof children === 'number' ? String(children) : children;
  useLayoutEffect(() => {
    const el = ref.current;
    const node = el?.firstChild;
    if (typeof text !== 'string' || !node || node.nodeType !== 3) return;
    const fig = parseFigure(text);
    const prev = last.current;
    last.current = fig;
    if (!fig || !motionOk()) { node.nodeValue = text; return; }
    const from = prev ? (prev.before === fig.before && prev.after === fig.after ? prev.shown ?? prev.value : null) : 0;
    if (from === null || from === fig.value || !Number.isFinite(fig.value)) { node.nodeValue = text; return; }
    const fmt = (v) => fig.before + v.toLocaleString('de-DE', { minimumFractionDigits: fig.decimals, maximumFractionDigits: fig.decimals, useGrouping: fig.group }) + fig.after;
    const t0 = performance.now();
    let raf;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / duration);
      const v = from + (fig.value - from) * (1 - (1 - k) ** 3);
      fig.shown = v;
      node.nodeValue = k < 1 ? fmt(v) : text;
      if (k < 1) raf = requestAnimationFrame(step);
      else fig.shown = fig.value;
    };
    node.nodeValue = fmt(from);
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [text, duration]);
  return <span ref={ref} className={`count ${className}`}>{text}</span>;
}

/* Only opacity: a transform on <main> would make it the frame of every position:fixed element inside. */
export function usePageEnter(ref, key) {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const el = ref.current;
    if (!el || !motionOk()) return;
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: EASE_OUT });
  }, [ref, key]);
}

/* Watches the class "on" moving between siblings, so it works for every tab bar at once. */
const TAB_HOSTS = '.seg, .pve-tabs, .mv-tabs, .tr-tabs, .mu-tabs, .board-tabs, .dash-tabs';
const COPY = ['backgroundColor', 'boxShadow', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderTopStyle', 'borderRightStyle', 'borderBottomStyle', 'borderLeftStyle',
  'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor'];

function slideTab(host, from, to) {
  const fr = from.getBoundingClientRect();
  const tr = to.getBoundingClientRect();
  if (!fr.width || !tr.width) return;
  const cs = getComputedStyle(to);
  const ghost = document.createElement('span');
  ghost.className = 'tab-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  for (const k of COPY) ghost.style[k] = cs[k];
  Object.assign(ghost.style, { position: 'absolute', left: '0px', top: '0px', width: `${tr.width}px`, height: `${tr.height}px`, boxSizing: 'border-box', pointerEvents: 'none', zIndex: '-1' });
  host.dataset.tabSliding = '';
  to.dataset.tabTo = '';
  host.insertBefore(ghost, host.firstChild);
  const g = ghost.getBoundingClientRect();
  ghost.style.left = `${tr.left - g.left}px`;
  ghost.style.top = `${tr.top - g.top}px`;
  const a = ghost.animate([
    { transform: `translate(${fr.left - tr.left}px, ${fr.top - tr.top}px)`, width: `${fr.width}px`, height: `${fr.height}px` },
    { transform: 'none', width: `${tr.width}px`, height: `${tr.height}px` },
  ], { duration: 240, easing: EASE_OUT });
  const done = () => {
    ghost.remove();
    delete to.dataset.tabTo;
    if (!host.querySelector('.tab-ghost')) delete host.dataset.tabSliding;
  };
  a.onfinish = done;
  a.oncancel = done;
}

let tabsInstalled = false;
export function installTabSlides() {
  if (tabsInstalled || typeof MutationObserver === 'undefined') return;
  tabsInstalled = true;
  const mo = new MutationObserver((records) => {
    if (!motionOk()) return;
    const gained = new Map();
    const lost = new Map();
    for (const r of records) {
      const el = r.target;
      const had = ` ${r.oldValue || ''} `.includes(' on ');
      const has = el.classList.contains('on');
      if (had === has) continue;
      const host = el.parentElement;
      if (!host || !host.matches(TAB_HOSTS)) continue;
      (has ? gained : lost).set(host, el);
    }
    for (const [host, to] of gained) {
      const from = lost.get(host);
      if (from && from.isConnected && !from.classList.contains('on')) slideTab(host, from, to);
    }
  });
  mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
}
