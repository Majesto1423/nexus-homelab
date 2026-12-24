import { AlertTriangle } from 'lucide-react';
import { relative } from '../format.js';

// same keys as FAULTS in server/src/printer.js
const FAULTS = {
  lowPaper: 'Papier geht zur Neige', noPaper: 'Kein Papier', lowToner: 'Toner oder Tinte geht zur Neige', noToner: 'Toner oder Tinte leer',
  doorOpen: 'Klappe offen', jammed: 'Papierstau', offline: 'Offline geschaltet', service: 'Wartung nötig', trayMissing: 'Papierfach fehlt',
  outputMissing: 'Ausgabefach fehlt', supplyMissing: 'Patrone oder Kartusche fehlt', outputNearFull: 'Ausgabefach fast voll',
  outputFull: 'Ausgabefach voll', trayEmpty: 'Ein Papierfach ist leer', maintenance: 'Wartung überfällig',
};
export const faultTexts = (p) => p.faults.map((f) => FAULTS[f] || f);

const amount = (s) => (s.percent !== null ? `${s.percent} %${s.waste ? ' frei' : ''}` : s.some ? 'vorhanden' : 'unbekannt');
const isLow = (s, limit) => s.percent !== null && s.percent <= (limit || 0);

export function InkBars({ printer, limit }) {
  const inks = printer.supplies.filter((s) => s.ink);
  const known = inks.filter((s) => s.percent !== null);
  const faults = faultTexts(printer);
  const lowest = known.length ? Math.min(...known.map((s) => s.percent)) : null;
  return (
    <span className="ink-mini" title={[...faults, ...inks.map((s) => `${s.name}: ${amount(s)}`)].join('\n')}>
      {faults.length > 0 && <AlertTriangle size={14} className="warn-text" aria-label={faults.join(', ')} />}
      {known.slice(0, 8).map((s) => <i key={s.id} className={`ink-${s.color || 'other'}`}><b style={{ height: `${s.percent}%` }} /></i>)}
      <span className={lowest !== null && lowest <= limit ? 'warn-text' : ''}>
        {lowest !== null ? `${known.length > 1 ? 'ab ' : ''}${lowest} %` : inks.length ? 'Füllstand unbekannt' : ''}
      </span>
    </span>
  );
}

export default function PrinterPanel({ printer: p, limit, live }) {
  const faults = faultTexts(p);
  return (
    <div className="card">
      <div className="card-head prn-head">
        <h2>Drucker</h2>
        <span className="faint">{live ? p.state || '' : p.ts ? `Stand ${relative(p.ts)}` : ''}</span>
        <div className="spacer" />
        {p.pages !== null && <span><strong>{p.pages.toLocaleString('de-DE')}</strong> <span className="faint">Seiten gedruckt</span></span>}
      </div>
      {live && faults.length > 0 && <div className="prn-faults"><AlertTriangle size={16} /> {faults.join(', ')}</div>}
      <div className="prn-body">
        {p.supplies.length > 0 && (
          <div className="prn-supplies">
            {p.supplies.map((s) => (
              <div key={s.id} className="prn-supply" title={s.descr || undefined}>
                <span className="prn-name">{s.name}</span>
                <span className={`prn-val ${isLow(s, limit) ? 'warn-text' : s.percent === null ? 'faint' : ''}`}>{amount(s)}</span>
                <span className={`prn-bar ink-${s.color || 'other'} ${s.percent === null ? 'unknown' : ''}`}><b style={{ width: `${s.percent ?? 0}%` }} /></span>
              </div>
            ))}
          </div>
        )}
        {p.trays.length > 0 && (
          <dl className="kv nd-facts prn-trays">
            {p.trays.map((t) => (
              <div key={t.id}>
                <dt>{t.name}{t.media && <small className="faint"> {t.media}</small>}</dt>
                <dd className={t.state === 'empty' ? 'warn-text' : t.state === 'unknown' ? 'faint' : ''}>
                  {t.state === 'empty' ? 'leer' : t.state === 'unknown' ? 'Füllstand unbekannt' : t.level === null ? 'Papier vorhanden' : t.unit === '%' ? `${t.level} %` : t.max ? `${t.level} von ${t.max} Blatt` : `${t.level} Blatt`}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}
