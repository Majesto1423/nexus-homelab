import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { amountInput } from '../format.js';
import { dismiss, UNSAVED, useFocusInside, useLayer } from '../leave.js';
import { EASE_IN, useExit } from '../motion.jsx';

// dialogs and the command palette fade and shrink a little when they close
export function useDialogExit(ref, panel) {
  useExit(ref, (node) => {
    node.querySelector(panel)?.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.97) translateY(4px)' }], { duration: 140, easing: EASE_IN, fill: 'forwards' });
    return node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: EASE_IN, fill: 'forwards' });
  });
}

// For what opens on a click without being a button itself: a card with buttons in it, a row of a table. Tab reaches it,
// Enter and Space open it. Keys pressed on a button inside belong to that button.
export const opens = (open) => ({
  tabIndex: 0,
  onClick: () => open(),
  onKeyDown: (e) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    open();
  },
});

const stay = () => {};

// Without `onClose` it can only be closed by its own buttons: no ✕, no Escape, no Back, no click beside it.
// What was typed asks before one of these throws it away. asks={false} where nothing gets lost: because it is saved at
// once, or because it was only a choice. Searching and ticking boxes do not count as typing.
export function Modal({ title, onClose, children, footer, wide, className = '', asks = true }) {
  const ref = useRef(null);
  const box = useRef(null);
  const name = useId();
  const [typed, setTyped] = useState(false);
  const layer = useLayer(onClose || stay, typed && asks && onClose ? UNSAVED : '');
  useFocusInside(box);
  useDialogExit(ref, '.modal');
  const onInput = ({ target }) => { if (!/^(checkbox|radio)$/.test(target.type) && !target.closest('[class*="search"]')) setTyped(true); };
  return (
    <div ref={ref} className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose && dismiss(layer)}>
      <div ref={box} className={`modal ${wide ? 'wide' : ''} ${className}`} role="dialog" aria-modal="true" aria-labelledby={name} tabIndex={-1}>
        <div className="modal-head">
          <h2 id={name}>{title}</h2>
          {onClose && <button className="btn icon ghost" onClick={() => dismiss(layer)} aria-label="Schließen"><X size={18} /></button>}
        </div>
        <div className="modal-body" onInput={onInput}>{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// Tabs in one row that scrolls sideways on narrow screens. The open one (class "on") is brought into view, at the start
// and whenever `open` changes.
export function TabRow({ open, children, ...props }) {
  const row = useRef(null);
  useEffect(() => {
    const tab = row.current.querySelector('.on')?.getBoundingClientRect();
    const box = row.current.getBoundingClientRect();
    if (tab && (tab.left < box.left || tab.right > box.right)) row.current.scrollLeft += (tab.left + tab.right - box.left - box.right) / 2;
  }, [open]);
  return <div {...props} ref={row}>{children}</div>;
}

export function Bar({ value }) {
  const v = Math.max(0, Math.min(100, value || 0));
  const cls = v >= 90 ? 'err' : v >= 75 ? 'warn' : '';
  return <div className={`bar ${cls}`}><div style={{ width: `${v}%` }} /></div>;
}

export function Field({ field, value, onChange }) {
  const { key, label, type = 'text', options, placeholder, hint, required } = field;
  const set = (v) => onChange(key, v);
  if (type === 'checkbox') {
    return (
      <label className="check">
        <input type="checkbox" checked={!!value} onChange={(e) => set(e.target.checked)} /> {label}
      </label>
    );
  }
  // custom editors (e.g. an image picker) bring several controls, so they can't sit inside a <label>
  if (field.component) {
    const Editor = field.component;
    return (
      <div className={`field ${field.full ? 'full' : ''}`}>
        <span>{label}</span>
        <Editor value={value} onChange={set} {...field.props} />
      </div>
    );
  }
  let input;
  if (type === 'textarea') {
    input = <textarea value={value ?? ''} placeholder={placeholder} onChange={(e) => set(e.target.value)} />;
  } else if (type === 'select') {
    input = (
      <select value={value ?? ''} onChange={(e) => set(e.target.value)}>
        {options.map((o) => {
          const [v, l] = Array.isArray(o) ? o : [o, o];
          return <option key={v} value={v}>{l}</option>;
        })}
      </select>
    );
  } else if (type === 'money') {
    // text, so "1.299,50" arrives as typed; the server reads it (optAmount)
    input = <input inputMode="decimal" value={amountInput(value)} placeholder={placeholder} required={required} onChange={(e) => set(e.target.value)} />;
  } else {
    input = (
      <input
        type={type}
        value={value ?? ''}
        placeholder={placeholder}
        required={required}
        list={field.datalist ? `dl-${key}` : undefined}
        step={type === 'number' ? field.step || 'any' : undefined}
        onChange={(e) => set(type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)}
      />
    );
  }
  return (
    <label className={`field ${field.full ? 'full' : ''}`}>
      <span>{label}{required && ' *'}</span>
      {input}
      {field.datalist && (
        <datalist id={`dl-${key}`}>{field.datalist.map((d) => <option key={d} value={d} />)}</datalist>
      )}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

// copy to the clipboard; on plain http navigator.clipboard is missing, so fall back to a hidden textarea
export function copyText(value, message = 'In die Zwischenablage kopiert') {
  const done = () => toast(message);
  const fail = () => toast('Kopieren nicht möglich', true);
  if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(value).then(done, fail); return; }
  const ta = document.createElement('textarea');
  ta.value = value;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { if (!document.execCommand('copy')) throw new Error(); done(); } catch { fail(); }
  ta.remove();
}

let pushToast = () => {};
export function toast(message, error = false) {
  pushToast({ message, error, id: Date.now() });
}

export function ToastHost() {
  const [t, setT] = useState(null);
  const timer = useRef();
  useEffect(() => {
    pushToast = (next) => {
      setT(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setT(null), next.error ? 6000 : 2800);
    };
    return () => { pushToast = () => {}; };
  }, []);
  if (!t) return null;
  return <Toast key={t.id} t={t} onClose={() => setT(null)} />;
}

function Toast({ t, onClose }) {
  const ref = useRef(null);
  useExit(ref, (node) => node.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(8px)' }], { duration: 160, easing: EASE_IN, fill: 'forwards' }));
  return <div ref={ref} className={`toast ${t.error ? 'err' : ''}`} onClick={onClose} role="status">{t.message}</div>;
}

// beside fields that save themselves while you type (useAutosave)
export function SaveState({ state }) {
  if (state === 'saved') return null;
  return <small className={`save-state ${state}`} role="status">{state === 'error' ? 'nicht gespeichert' : 'speichert …'}</small>;
}

// loading failed: says so and offers another try, instead of looking empty or loading forever
/**
 * The same text was changed on another device in the meantime (state "conflict" of useAutosave): nothing is saved until
 * one of the two versions is chosen. children(other) shows the other one.
 */
export function Conflict({ saving, what, children }) {
  const [other, setOther] = useState(null);
  if (saving.state !== 'conflict') return null;
  const look = () => saving.other().then(setOther, (e) => toast(e.message, true));
  const take = () => saving.takeOther().then(() => setOther(null), (e) => toast(e.message, true));
  const keep = <button type="button" className="btn sm" onClick={() => { setOther(null); saving.keepOwn(); }}>Meine Fassung behalten</button>;
  return (
    <>
      <div className="two-versions" role="alert">
        <span><strong>{what} wurde inzwischen woanders geändert.</strong> Was du hier zuletzt geschrieben hast, ist noch nicht gespeichert.</span>
        <button type="button" className="btn sm" onClick={look}>Andere Fassung ansehen</button>
        {keep}
      </div>
      {other && (
        <Modal wide title="Die andere Fassung" onClose={() => setOther(null)}
          footer={<><span className="hint">Die Fassung, die du nicht nimmst, geht verloren.</span><div className="spacer" />{keep}<button type="button" className="btn sm primary" onClick={take}>Diese Fassung übernehmen</button></>}>
          {children(other)}
        </Modal>
      )}
    </>
  );
}

export function LoadError({ error, onRetry, children }) {
  const final = [403, 404].includes(error?.status); // no right to see it, or it is gone: trying again does not help
  return (
    <div className="empty load-error" role="alert">
      <div>{final ? error.message : `Das ließ sich nicht laden: ${error?.message || 'unbekannter Fehler'}`}</div>
      <div className="btn-group">
        {onRetry && !final && <button className="btn sm" onClick={onRetry}><RefreshCw size={14} /> Erneut versuchen</button>}
        {children}
      </div>
    </div>
  );
}

// Placeholders while something loads: grey blocks in roughly the shape of what comes, shown after a short pause.
// With `error` they say what went wrong instead; `children` are more ways out, such as a link back.
export function Skeleton({ lines = 3, className = '', error, onRetry, children }) {
  if (error) return <LoadError error={error} onRetry={onRetry}>{children}</LoadError>;
  return (
    <div className={`skel-lines ${className}`} aria-busy="true" aria-label="Lädt">
      {Array.from({ length: lines }, (_, i) => <i key={i} className="skel" style={{ width: `${[92, 78, 64, 84, 70][i % 5]}%` }} />)}
    </div>
  );
}

export function PageSkeleton({ compact = false, error, onRetry, children }) {
  if (error) return <LoadError error={error} onRetry={onRetry}>{children}</LoadError>;
  return (
    <div className={`skel-page ${compact ? 'compact' : ''}`} aria-busy="true" aria-label="Lädt">
      {!compact && <i className="skel skel-title" />}
      <div className="skel-row">{[0, 1, 2].map((i) => <i key={i} className="skel skel-block" />)}</div>
      <div className="skel-lines">{[90, 76, 84, 60].map((w, i) => <i key={i} className="skel" style={{ width: `${w}%` }} />)}</div>
    </div>
  );
}

// Runs `fn` now and every `ms`. It gets a signal for api.get(): when something else is chosen (`deps`) or the page is
// left, answers to the old question are dropped. Nothing runs in the background, coming back makes up for it.
export function usePoll(fn, ms, deps = []) {
  useEffect(() => {
    const stop = new AbortController();
    let missed = false;
    const run = () => { missed = document.visibilityState === 'hidden'; if (!missed) fn(stop.signal); };
    const back = () => missed && run();
    fn(stop.signal);
    const id = setInterval(run, ms);
    document.addEventListener('visibilitychange', back);
    window.addEventListener('online', run);
    return () => { stop.abort(); clearInterval(id); document.removeEventListener('visibilitychange', back); window.removeEventListener('online', run); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

// For what changes by itself: loads now and every `ms`, `load` gets the signal of usePoll. When that fails, what is
// there stays without a word; `error` says why there is nothing yet.
export function usePolled(load, ms, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const ask = (signal) => load(signal).then((d) => { setData(d); setError(null); }, setError);
  usePoll(ask, ms, deps);
  return { data, setData, error, reload: () => { setError(null); return ask(); } };
}

// Loads what belongs to `key` (a month, a folder …): `load` gets a signal for api.get(). Whatever arrives after another
// key was chosen is dropped. Until the new data is there `data` keeps the old one, `stale` is true and `shown` is the key
// it belongs to. A failure ends up in `error` when there is nothing to show, otherwise in a message.
export function useLoad(key, load, again = []) {
  const [state, setState] = useState({ key, data: null, error: null });
  const now = useRef({ asked: 0, answered: 0 }).current;
  Object.assign(now, { key, load, state });
  const reload = useCallback(async () => {
    const { key: mine, stop } = now;
    const n = ++now.asked;
    const outdated = () => stop.signal.aborted || n < now.answered;
    if (now.state.error) setState({ key: mine, data: null, error: null });
    try {
      const data = await now.load(stop.signal);
      if (outdated()) return;
      now.answered = n;
      setState({ key: mine, data, error: null });
    } catch (error) {
      if (outdated()) return;
      if (now.state.key === mine && now.state.data != null) toast(error.message, true);
      else setState({ key: mine, data: null, error });
    }
  }, [now]);
  useEffect(() => {
    now.stop = new AbortController();
    reload();
    return () => now.stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ...again]);
  const setData = useCallback((next) => setState((s) => ({ ...s, data: typeof next === 'function' ? next(s.data) : next })), []);
  const stale = state.key !== key;
  return { data: state.data, shown: state.key, stale, error: stale ? null : state.error, reload, setData };
}

/**
 * Saves once: const [busy, once] = useBusy(); const save = once(async (e) => { … }). While `save` is running, further
 * calls are ignored, and so is the second half of a double click: each of them would create the same entry again.
 * An event belongs in the first place of the arguments. Lock the button with `busy` as well.
 */
export function useBusy() {
  const [busy, setBusy] = useState(false);
  const once = (job) => async (...args) => {
    args[0]?.preventDefault?.(); // also when the call is ignored: the browser must never send a form itself
    if (busy || args[0]?.detail > 1) return;
    setBusy(true);
    try { await job(...args); } finally { setBusy(false); }
  };
  return [busy, once];
}

export function StatusBadge({ status }) {
  const map = {
    running: ['ok', 'läuft'], stopped: ['err', 'gestoppt'], paused: ['warn', 'pausiert'],
    template: ['', 'Vorlage'], up: ['ok', 'online'], down: ['err', 'offline'], unknown: ['', 'unbekannt'],
  };
  const [cls, label] = map[status] || ['', status];
  return <span className={`badge ${cls}`}><span className={`dot ${status}`} style={{ boxShadow: 'none' }} />{label}</span>;
}
