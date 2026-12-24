import { useEffect, useRef } from 'react';
import { BookOpen, ChevronDown } from 'lucide-react';

export function slug(text) {
  return String(text).toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function SetCard({ title, nav, status, description, children, actions }) {
  const label = typeof (nav || title) === 'string' ? (nav || title) : null;
  return (
    <section className="set-sec" id={label ? slug(label) : undefined} data-nav={label || undefined}>
      {(title || description) && (
        <header className="set-sec-head">
          {title && <h2>{title}</h2>}
          {status && <div className="set-sec-status">{status}</div>}
          {description && <p>{description}</p>}
        </header>
      )}
      {(children || actions) && (
        <div className="set-panel">
          {children && <div className="set-panel-body">{children}</div>}
          {actions && <footer className="set-panel-foot">{actions}</footer>}
        </div>
      )}
    </section>
  );
}

const SECTION_NAV = { 'Zwei-Faktor-Anmeldung': 'Zwei-Faktor', 'Sitzungen und Anmeldungen': 'Sitzungen' };
export function Section({ icon, title, description, children }) {
  return <SetCard icon={icon} title={title} nav={SECTION_NAV[title]} description={description}><div className="stack">{children}</div></SetCard>;
}

export function Guide({ open, children, label = 'Anleitung' }) {
  const count = Array.isArray(children) ? children.filter(Boolean).length : 1;
  return (
    <details className="set-guide" open={open}>
      <summary><BookOpen size={15} /><span>{label}</span><small>{count} {count === 1 ? 'Schritt' : 'Schritte'}</small><ChevronDown size={16} className="set-guide-chev" /></summary>
      <ol className="set-steps">{children}</ol>
    </details>
  );
}

export function RowsHead({ children }) {
  return <div className="set-rows-head">{children}</div>;
}

export function Toggle({ checked, onChange, disabled, label }) {
  return (
    <button type="button" role="switch" aria-checked={!!checked} aria-label={label} disabled={disabled}
      className={`set-switch ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}>
      <i />
    </button>
  );
}

export function SetRow({ title, description, children, onClick }) {
  const body = (
    <>
      <span className="set-row-text">
        <strong>{title}</strong>
        {description && <small>{description}</small>}
      </span>
      <span className="set-row-control">{children}</span>
    </>
  );
  return onClick ? <div className="set-row clickable" onClick={(e) => !e.target.closest('a') && onClick()}>{body}</div> : <div className="set-row">{body}</div>;
}

export function ToggleRow({ title, description, value, onChange, disabled, label }) {
  return (
    <SetRow title={title} description={description} onClick={disabled ? undefined : () => onChange(!value)}>
      <span onClick={(e) => e.stopPropagation()}><Toggle checked={value} onChange={onChange} disabled={disabled} label={label || title} /></span>
    </SetRow>
  );
}

export function NumberRow({ title, description, value, onChange, unit, min, max }) {
  return (
    <SetRow title={title} description={description}>
      <span className="set-number">
        <input type="number" step={1} min={min} max={max} value={value ?? ''} aria-label={title}
          onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
        {unit && <span className="faint">{unit}</span>}
      </span>
    </SetRow>
  );
}

// scrolls itself into view: with unsaved changes the buttons float above the end of a long card
export function Result({ value }) {
  const box = useRef(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest' }); }, [value?.ok, value?.text]);
  if (!value) return null;
  return <div ref={box} className={`set-result ${value.ok ? 'ok-box' : 'error-box'}`}>{value.text}</div>;
}

export function Pill({ info }) {
  if (!info) return null;
  return <span className={`set-pill ${info.tone}`}><i />{info.text}</span>;
}

export const hourOptions = Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>);
export const weekdays = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
export const secretPh = (has, fallback = '') => (has ? '•••••• (gespeichert)' : fallback);
