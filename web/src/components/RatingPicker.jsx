import { useState } from 'react';
import { Star } from 'lucide-react';

export const stars = (v) => Number(v).toLocaleString('de-DE');

export default function RatingPicker({ value, onChange }) {
  const [hover, setHover] = useState(0);
  const shown = hover || value || 0;
  const at = (e, n) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientX - r.left < r.width / 2 ? n - 0.5 : n;
  };
  const key = (e) => {
    const step = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = Math.min(10, Math.max(0.5, (value || 0) + step));
    if (next !== value) onChange(next);
  };
  return (
    <div className="mv-stars" onMouseLeave={() => setHover(0)} role="slider" tabIndex={0} onKeyDown={key}
      aria-label="Deine Bewertung" aria-valuemin={0.5} aria-valuemax={10} aria-valuenow={value || 0} aria-valuetext={value ? `${stars(value)} von 10` : 'Nicht bewertet'}>
      {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => {
        const fill = shown >= n ? 100 : shown >= n - 0.5 ? 50 : 0;
        return (
          <button key={n} type="button" tabIndex={-1} className={hover ? 'hovering' : ''}
            onMouseMove={(e) => setHover(at(e, n))}
            onClick={(e) => { const v = at(e, n); setHover(0); onChange(v === value ? null : v); }}
            title={`${stars(n - 0.5)} oder ${stars(n)} (Klick links oder rechts)`}>
            <span className="mv-star">
              <Star size={20} className="mv-star-bg" />
              {fill > 0 && <span className="mv-star-fill" style={{ width: `${fill}%` }}><Star size={20} fill="currentColor" /></span>}
            </span>
          </button>
        );
      })}
      <span className="mv-stars-val">{shown ? `${stars(shown)}/10` : 'Nicht bewertet'}</span>
      {value && !hover ? <button type="button" className="btn sm ghost mv-stars-clear" onClick={() => onChange(null)}>Entfernen</button> : null}
    </div>
  );
}
