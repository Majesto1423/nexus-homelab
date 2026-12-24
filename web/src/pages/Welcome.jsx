import { useState } from 'react';
import { api } from '../api.js';
import { BrandLogo } from '../components/NexusLogo.jsx';
import { MODULES, PRESETS, saveModules } from '../modules.js';

const GROUPS = [['Alltag', ['Übersicht', 'Alltag']], ['Homelab', ['Homelab']], ['Medien', ['Medien']], ['Ablage', ['Ablage']]]
  .map(([title, sections]) => ({ title, items: MODULES.filter((m) => sections.includes(m.section)) }));
const CHOICES = [...PRESETS, { id: 'none', label: 'Nichts', ids: [] }];

export default function Welcome({ onDone }) {
  const [on, setOn] = useState(() => new Set(PRESETS[0].ids));
  const [company, setCompany] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const toggle = (id) => setOn((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const same = (ids) => ids.length === on.size && ids.every((id) => on.has(id));
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      if (company) await api.put('/api/settings/branding', { company });
      await saveModules(MODULES.filter((m) => !on.has(m.id)).map((m) => m.id));
      onDone();
    } catch (err) { setError(err.message); setBusy(false); }
  };

  return (
    <form className="wel" onSubmit={submit}>
      <header className="wel-head">
        <BrandLogo size={42} />
        <h1>Was möchtest du nutzen?</h1>
        <p>Was du nicht auswählst, bleibt unsichtbar und läuft auch nicht im Hintergrund. Unter Einstellungen → Module schaltest du es jederzeit mit einem Klick dazu.</p>
        <div className="seg" role="group" aria-label="Schnellauswahl">
          {CHOICES.map(({ id, label, ids }) => (
            <button key={id} type="button" className={same(ids) ? 'on' : ''} aria-pressed={same(ids)} onClick={() => { setOn(new Set(ids)); setCompany(id === 'company'); }}>{label}</button>
          ))}
        </div>
        <label className="check wel-company"><input type="checkbox" checked={company} onChange={(e) => setCompany(e.target.checked)} />
          <span>Nexus läuft in einer Firma<small>Einige Quellen sind nur privat kostenlos. Das Wetter braucht dann einen eigenen Schlüssel, IMDb-Bewertungen bleiben aus. Änderbar unter Einstellungen → Name & Firma.</small></span></label>
      </header>
      {GROUPS.map((g) => (
        <fieldset key={g.title} className="wel-group">
          <legend>{g.title}</legend>
          <div className="wel-grid">
            {g.items.map((m) => (
              <label key={m.id} className="wel-item">
                <input type="checkbox" checked={on.has(m.id)} onChange={() => toggle(m.id)} />
                <m.icon size={18} />
                <span><strong>{m.label}</strong><small>{m.text}</small>{m.needs && <small className="wel-needs">Braucht: {m.needs}</small>}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <footer className="wel-foot">
        {error ? <span className="wel-error" role="alert">{error}</span> : <span>{on.size} von {MODULES.length} ausgewählt</span>}
        <button className="btn primary" disabled={busy}>{busy ? 'Speichere…' : 'Nexus starten'}</button>
      </footer>
    </form>
  );
}
