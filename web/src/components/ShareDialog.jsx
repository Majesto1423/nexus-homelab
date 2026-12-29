import { useState } from 'react';
import { LogOut } from 'lucide-react';
import { api } from '../api.js';
import PickList from './PickList.jsx';
import { Modal, Skeleton, toast, useBusy, useLoad } from './ui.jsx';

const NOUNS = {
  Reise: { these: 'diese Reise', it: 'sie', nobody: 'Niemand sonst darf Reisen benutzen. Rechte vergibt ein Admin unter Einstellungen → Benutzer.' },
  Liste: { these: 'diese Liste', it: 'sie', nobody: 'Niemand sonst darf Essen benutzen. Rechte vergibt ein Admin unter Einstellungen → Benutzer.' },
  Dashboard: { these: 'dieses Dashboard', it: 'es', nobody: 'Es gibt noch kein anderes Konto. Konten legt ein Admin unter Einstellungen → Benutzer an.', lookOnly: true },
};

/** what: { base: '/api/travel/trips', leave: '/api/travel/shared', id, title, owner, noun: 'Reise', note, before } */
export default function ShareDialog({ what, onSaved, onLeft, onClose, children }) {
  const { base, leave, id, title, owner, noun, note } = what;
  const { these, it, nobody, lookOnly } = NOUNS[noun];
  const { data, error, reload } = useLoad(owner ? '' : `${base}/${id}/share`, (signal) => (owner ? {} : api.get(`${base}/${id}/share`, signal)));
  const [edited, setEdited] = useState(null);
  const [busy, once] = useBusy();
  const v = edited || (data && { people: data.shared, edit: data.edit });
  const save = once(async () => {
    try {
      await what.before?.();
      const r = await api.put(`${base}/${id}/share`, v);
      toast(r.shared.length ? 'Gespeichert' : `${noun} wird nicht mehr geteilt`);
      onSaved(r.shared.length);
      onClose();
    } catch (e) { toast(e.message, true); }
  });
  const go = once(async () => {
    if (!window.confirm(`„${title}“ nicht mehr anzeigen? ${owner.name} kann ${it} dir jederzeit wieder freigeben.`)) return;
    try { await api.del(`${leave}/${owner.id}/${id}`); onLeft(); } catch (e) { toast(e.message, true); }
  });
  if (owner) {
    return (
      <Modal title={title} onClose={onClose} asks={false}
        footer={<><button type="button" className="btn" onClick={go} disabled={busy}><LogOut size={15} /> Nicht mehr anzeigen</button><div className="spacer" />{children}<button type="button" className="btn" onClick={onClose}>Schließen</button></>}>
        <p>{owner.name} teilt {these} mit dir. {lookOnly ? '' : what.edit === false ? 'Du kannst alles ansehen, aber nichts ändern. ' : 'Du kannst alles ansehen und ändern. '}{what.guest}</p>
      </Modal>
    );
  }
  const readers = v ? data.people.filter((p) => v.people.includes(p.id) && !p.mayEdit) : [];
  return (
    <Modal title={`„${title}“ teilen`} onClose={onClose} asks={Boolean(edited)}
      footer={<><div className="spacer" /><button type="button" className="btn" onClick={onClose}>Abbrechen</button><button type="button" className="btn primary" onClick={save} disabled={busy || !edited}>Speichern</button></>}>
      {!v ? <Skeleton error={error} onRetry={reload} /> : (
        <div className="stack">
          <PickList label="Teilen mit" items={data.people.map((p) => ({ id: p.id, label: p.name }))} chosen={v.people} onChange={(people) => setEdited({ ...v, people })}
            empty={nobody} />
          {!lookOnly && v.people.length > 0 && <label className="check"><input type="checkbox" checked={v.edit} onChange={(e) => setEdited({ ...v, edit: e.target.checked })} /> Dürfen auch ändern</label>}
          {!lookOnly && v.people.length > 0 && v.edit && readers.length > 0 && <p className="hint">{readers.map((p) => p.name).join(', ')} {readers.length === 1 ? 'hat' : 'haben'} für diesen Bereich nur das Recht „Ansehen“.</p>}
          <p className="hint">{note} Wer neu dazukommt, bekommt eine Meldung.</p>
        </div>
      )}
    </Modal>
  );
}
