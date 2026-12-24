import { useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { bytes, counted, dateTime, daysUntil } from '../format.js';
import { Modal, Skeleton, toast, useBusy, useLoad } from './ui.jsx';

const DAY = 86400000;
const leftText = (at, days) => {
  const n = daysUntil(new Date(at + days * DAY).toLocaleDateString('sv-SE'));
  return n > 0 ? `noch ${counted(n, 'Tag', 'Tage')}` : 'wird heute gelöscht';
};

/** base: /api/docs, /api/files, /api/letters or /api/drawings */
function TrashDialog({ base, onChanged, onClose }) {
  const { data, error, reload } = useLoad(base, (signal) => api.get(`${base}/trash`, signal));
  const [busy, once] = useBusy();
  const navigate = useNavigate();
  const items = data?.items || [];
  const own = (i) => i.mayPurge ?? data.mayPurge;
  const address = (i) => `${base}/trash/${i.place ? `${i.place}/` : ''}${i.id}`;
  const act = (job) => once(async () => { try { await job(); } catch (e) { toast(e.message, true); } reload(); })();
  const restore = (i) => act(async () => {
    const r = await api.post(`${address(i)}/restore`);
    onChanged();
    if (r.name && r.name !== i.name) toast(`Wiederhergestellt als „${r.name}“, den alten Namen gibt es inzwischen wieder`);
    else toast(`„${i.name}“ wiederhergestellt`);
    if (r.url && items.length === 1) { onClose(); navigate(r.url); }
  });
  const purge = (i) => window.confirm(`„${i.name}“ endgültig löschen? Das lässt sich nicht rückgängig machen.`) && act(() => api.del(address(i)));
  const purgeable = items.filter(own);
  const empty = () => window.confirm(`${counted(purgeable.length, 'Eintrag', 'Einträge')} endgültig löschen? Das lässt sich nicht rückgängig machen.`) && act(() => api.del(`${base}/trash`));
  return (
    <Modal wide title="Papierkorb" onClose={onClose} asks={false}
      footer={<>{purgeable.length > 0 && <button type="button" className="btn danger" onClick={empty} disabled={busy}>Papierkorb leeren</button>}<div className="spacer" /><button type="button" className="btn" onClick={onClose}>Schließen</button></>}>
      {!data ? <Skeleton error={error} onRetry={reload} /> : !items.length ? <p className="muted">Der Papierkorb ist leer. Gelöschtes bleibt hier {data.days} Tage.</p> : (
        <ul className="rec-list">
          {items.map((i) => (
            <li key={`${i.place || ''}${i.id}`} className="rec-row">
              <span className="rec-main">
                <strong>{i.name}{i.dir && <span className="faint"> (Ordner)</span>}</strong>
                <small>{[i.path, i.size != null && bytes(i.size), i.note, `gelöscht ${dateTime(i.at)}${i.by ? ` von ${i.by}` : ''}`, leftText(i.at, data.days)].filter(Boolean).join(' · ')}</small>
              </span>
              <span className="btn-group">
                <button type="button" className="btn sm" disabled={busy} onClick={() => restore(i)}><RotateCcw size={14} /> Wiederherstellen</button>
                {own(i) && <button type="button" className="btn sm icon danger" disabled={busy} onClick={() => purge(i)} title="Endgültig löschen" aria-label={`„${i.name}“ endgültig löschen`}><Trash2 size={14} /></button>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export default function TrashButton({ base, onChanged, small = false }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`btn edit-only ${small ? 'sm ghost' : ''}`} onClick={() => setOpen(true)} title="Papierkorb" aria-label="Papierkorb"><Trash2 size={15} /> <span className="btn-word">Papierkorb</span></button>
      {open && <TrashDialog base={base} onChanged={onChanged} onClose={() => setOpen(false)} />}
    </>
  );
}
