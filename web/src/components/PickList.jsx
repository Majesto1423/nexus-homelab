import { useState } from 'react';
import { Search } from 'lucide-react';

export default function PickList({ label, items, chosen, onChange, empty }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = items.filter((x) => !q || `${x.label} ${x.sub || ''}`.toLowerCase().includes(q));
  const set = new Set(chosen);
  const all = shown.length > 0 && shown.every((x) => set.has(x.id));
  const toggle = (id) => onChange(set.has(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  const toggleAll = () => {
    const ids = new Set(shown.map((x) => x.id));
    onChange(all ? chosen.filter((id) => !ids.has(id)) : [...new Set([...chosen, ...ids])]);
  };
  return (
    <fieldset className="ng-pick">
      <legend>{label} <span className="faint">{chosen.length} von {items.length}</span></legend>
      {!items.length ? <p className="hint">{empty}</p> : (
        <>
          {items.length > 8 && (
            <div className="ng-tools">
              <div className="search"><Search size={15} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Suchen" aria-label={`${label} suchen`} /></div>
              <button type="button" className="btn sm ghost" onClick={toggleAll} disabled={!shown.length}>{all ? 'Alle abwählen' : 'Alle auswählen'}</button>
            </div>
          )}
          <div className="ng-list">
            {shown.map((x) => (
              <label key={x.id} className="ng-item">
                <input type="checkbox" checked={set.has(x.id)} onChange={() => toggle(x.id)} />
                <span><strong>{x.label}</strong>{x.sub && <small className={x.warn ? 'warn-text' : ''}>{x.sub}</small>}</span>
              </label>
            ))}
            {!shown.length && <p className="hint">Nichts gefunden.</p>}
          </div>
        </>
      )}
    </fieldset>
  );
}
