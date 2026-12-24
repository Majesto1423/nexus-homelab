import { useRef, useState } from 'react';
import { ChevronRight, Paperclip, Trash2, Undo2, Upload, UserRoundCheck } from 'lucide-react';
import { api, uploadWithProgress } from '../api.js';
import { canEdit } from '../access.js';
import { bytes, date, daysUntil } from '../format.js';
import { todayIso } from '../planner.js';
import { Bar, Skeleton, toast, useBusy, useLoad } from './ui.jsx';

export const overdue = (loan) => Boolean(loan?.due_date) && daysUntil(loan.due_date) < 0;
export function LoanBadge({ loan }) {
  if (!loan) return null;
  return <span className={`badge ${overdue(loan) ? 'err' : 'accent'} inv-loan`}><UserRoundCheck size={12} /> {loan.person}{loan.due_date ? ` · bis ${date(loan.due_date)}` : ''}</span>;
}

const said = (l) => [`${date(l.out_date)} bis ${date(l.back_date)}`, l.note, l.back_note && `Rückgabe: ${l.back_note}`, l.taken_by && `zurückgenommen von ${l.taken_by}`].filter(Boolean).join(' · ');

function LoanForm({ mode, loan, onSend, onClose }) {
  const giving = mode === 'out';
  const { data } = useLoad(giving ? 'people' : '', (signal) => (giving ? api.get('/api/inventory/people', signal) : null));
  const [v, setV] = useState({ person: '', out_date: todayIso(), due_date: loan?.due_date || '', back_date: todayIso(), note: mode === 'due' ? loan.note || '' : '' });
  const [busy, once] = useBusy();
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const user = data?.users.find((u) => u.name.toLowerCase() === v.person.trim().toLowerCase());
  const send = once(() => onSend(giving ? { user_id: user?.id, person: v.person, out_date: v.out_date, due_date: v.due_date, note: v.note }
    : mode === 'due' ? { due_date: v.due_date, note: v.note } : { back_date: v.back_date, note: v.note }));
  const enter = (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!giving || v.person.trim()) send(); } };
  return (
    <div className="inv-loan-form" onKeyDown={enter}>
      {giving && (
        <label className="field full"><span>An wen</span><input value={v.person} onChange={set('person')} list="inv-people" autoFocus autoComplete="off" placeholder="Benutzer oder Name" />
          <datalist id="inv-people">{[...(data?.users || []).map((u) => u.name), ...(data?.recent || [])].map((n) => <option key={n} value={n} />)}</datalist>
          <small className="hint">{user ? `${user.name} bekommt eine Meldung und wird an die Rückgabe erinnert.` : 'Wer ein Nexus-Konto hat, bekommt eine Meldung.'}</small></label>
      )}
      {giving && <label className="field"><span>Ausgegeben am</span><input type="date" value={v.out_date} onChange={set('out_date')} /></label>}
      {mode === 'back' ? <label className="field"><span>Zurück am</span><input type="date" value={v.back_date} min={loan.out_date} onChange={set('back_date')} /></label>
        : <label className="field"><span>Rückgabe bis</span><input type="date" value={v.due_date} min={giving ? v.out_date : loan.out_date} onChange={set('due_date')} /></label>}
      <label className={`field ${giving ? 'full' : ''}`}><span>Notiz</span><input value={v.note} onChange={set('note')} placeholder={mode === 'back' ? 'Zustand, fehlendes Zubehör …' : 'optional'} /></label>
      <div className="btn-group full">
        <button type="button" className="btn primary" onClick={send} disabled={busy || (giving && !v.person.trim())}>{giving ? 'Ausgeben' : mode === 'due' ? 'Speichern' : 'Zurücknehmen'}</button>
        <button type="button" className="btn" onClick={onClose}>Abbrechen</button>
      </div>
    </div>
  );
}

function Loans({ item, onDetail }) {
  const [form, setForm] = useState(null);
  const [busy, once] = useBusy();
  const { loan } = item;
  const past = item.loans.filter((l) => l.back_date);
  const send = async (body) => {
    try {
      onDetail(form === 'out' ? await api.post(`/api/inventory/${item.id}/loan`, body) : form === 'due' ? await api.put(`/api/inventory/${item.id}/loan`, body) : await api.post(`/api/inventory/${item.id}/return`, body));
      toast({ out: 'Ausgegeben', due: 'Gespeichert', back: 'Zurückgenommen' }[form]);
      setForm(null);
    } catch (e) { toast(e.message, true); }
  };
  const forget = once(async (_, l) => {
    if (!window.confirm(`Ausgabe an ${l.person} aus dem Verlauf löschen?`)) return;
    try { onDetail(await api.del(`/api/inventory/loans/${l.id}`)); } catch (e) { toast(e.message, true); }
  });
  return (
    <section className="inv-sec">
      <h3>Ausgabe</h3>
      <div className="inv-sec-line">
        <span>{loan ? <><strong>{loan.person}</strong> seit {date(loan.out_date)}{loan.due_date && <span className={overdue(loan) ? 'err-text' : ''}>, Rückgabe bis {date(loan.due_date)}{overdue(loan) ? ' (überfällig)' : ''}</span>}{loan.note && <small>{loan.note}</small>}</> : <span className="muted">Nicht ausgegeben</span>}</span>
        {canEdit('inventory') && !form && (loan ? (
          <span className="btn-group">
            <button type="button" className="btn sm" onClick={() => setForm('due')}>Rückgabe ändern</button>
            <button type="button" className="btn sm" onClick={() => setForm('back')}><Undo2 size={14} /> Zurücknehmen</button>
          </span>
        ) : <button type="button" className="btn sm" onClick={() => setForm('out')}><UserRoundCheck size={14} /> Ausgeben</button>)}
      </div>
      {form && <LoanForm key={form} mode={form} loan={loan} onSend={send} onClose={() => setForm(null)} />}
      {past.length > 0 && (
        <details className="inv-past">
          <summary><ChevronRight size={14} /> Verlauf ({past.length})</summary>
          <ul className="rec-list">
            {past.map((l) => (
              <li key={l.id} className="rec-row"><span className="rec-main"><strong>{l.person}</strong><small>{said(l)}</small></span>
                {canEdit('inventory') && <button type="button" className="btn sm icon ghost" disabled={busy} onClick={(e) => forget(e, l)} title="Aus dem Verlauf löschen" aria-label={`Ausgabe an ${l.person} löschen`}><Trash2 size={14} /></button>}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Attachments({ item, onDetail }) {
  const input = useRef(null);
  const [progress, setProgress] = useState(null);
  const [busy, once] = useBusy();
  const add = async (files) => {
    if (!files.length || progress != null) return;
    const fd = new FormData();
    for (const f of files) fd.append('files', f);
    setProgress(0);
    try { onDetail(await uploadWithProgress(`/api/inventory/${item.id}/files`, fd, setProgress)); toast(files.length === 1 ? 'Datei angehängt' : `${files.length} Dateien angehängt`); } catch (e) { toast(e.message, true); } finally { setProgress(null); }
  };
  const remove = once(async (_, f) => {
    if (!window.confirm(`„${f.name}“ löschen?`)) return;
    try { onDetail(await api.del(`/api/inventory/files/${f.id}`)); } catch (e) { toast(e.message, true); }
  });
  return (
    <section className="inv-sec">
      <h3>Rechnungen und Dokumente</h3>
      {item.attachments.length > 0 && (
        <ul className="rec-list">
          {item.attachments.map((f) => (
            <li key={f.id} className="rec-row">
              <Paperclip size={15} className="faint" />
              <span className="rec-main"><a href={`/api/inventory/files/${f.id}`} target="_blank" rel="noreferrer">{f.name}</a><small>{bytes(f.size)} · {date(f.added_at)}{f.added_by ? ` von ${f.added_by}` : ''}</small></span>
              {canEdit('inventory') && <button type="button" className="btn sm icon ghost" disabled={busy} onClick={(e) => remove(e, f)} title="Löschen" aria-label={`${f.name} löschen`}><Trash2 size={14} /></button>}
            </li>
          ))}
        </ul>
      )}
      {!item.attachments.length && !canEdit('inventory') && <p className="muted">Nichts angehängt</p>}
      {progress != null && <Bar value={progress * 100} />}
      <div className="edit-only inv-sec-add"><button type="button" className="btn sm" onClick={() => input.current.click()} disabled={progress != null}><Upload size={14} /> Datei anhängen</button><span className="hint">Bis 40 MB je Datei, sichtbar für alle, die das Inventar sehen.</span></div>
      <input ref={input} type="file" multiple hidden onChange={(e) => { const files = [...e.target.files]; e.target.value = ''; add(files); }} />
    </section>
  );
}

/** these save at once, apart from the form of the entry above them */
export default function InventoryItem({ id, onChanged }) {
  const { data, setData, error, reload } = useLoad(id, (signal) => api.get(`/api/inventory/${id}`, signal));
  const show = (next) => { setData(next); onChanged(next); };
  if (!data) return <Skeleton error={error} onRetry={reload} />;
  return <div className="inv-more" data-saves><Loans item={data} onDetail={show} /><Attachments item={data} onDetail={show} /></div>;
}
