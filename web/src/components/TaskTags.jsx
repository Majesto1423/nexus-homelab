import { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { api } from '../api.js';
import { counted } from '../format.js';
import { LoadError, Modal, Skeleton, toast, useBusy, useLoad } from './ui.jsx';

export const TAG_COLORS = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#64748b'];
const loadTags = (signal) => api.get('/api/planner/tags', signal);

export function Tag({ tag, onRemove }) {
  return (
    <span className="tg" style={{ '--c': tag.color || 'var(--muted)' }}>
      {tag.name}
      {onRemove && <button type="button" onClick={onRemove} aria-label={`Tag ${tag.name} entfernen`}><X size={12} /></button>}
    </span>
  );
}

function initials(name) {
  const parts = String(name || '?').split(/[\s._-]+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts.at(-1)[0] : (parts[0] || '?').slice(0, 2)).toUpperCase();
}

export function Avatars({ people, max = 3 }) {
  const shown = people.length > max ? people.slice(0, max - 1) : people;
  const names = people.map((p) => p.name).join(', ');
  return (
    <span className="av-row" title={`Zugewiesen an ${names}`} role="img" aria-label={`Zugewiesen an ${names}`}>
      {shown.map((p) => <i key={p.id} className="av" style={{ '--c': TAG_COLORS[(p.id - 1) % TAG_COLORS.length] }}>{initials(p.name)}</i>)}
      {people.length > shown.length && <i className="av more">+{people.length - shown.length}</i>}
    </span>
  );
}

export function TagPicker({ chosen, onChange }) {
  const { data, setData } = useLoad('tags', loadTags);
  const [text, setText] = useState('');
  const [busy, once] = useBusy();
  const tags = data || [];
  const name = text.trim().replace(/^[\s#]+/, '');
  const has = (t) => chosen.some((c) => c.id === t.id);
  const exact = tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
  const hits = tags.filter((t) => !has(t) && t.name.toLowerCase().includes(name.toLowerCase()));
  const add = ({ id, name: called, color }) => {
    setText('');
    if (!has({ id })) onChange([...chosen, { id, name: called, color }]);
  };
  const enter = once(async () => {
    if (!name) return;
    if (exact) { add(exact); return; }
    try {
      const made = await api.post('/api/planner/tags', { name });
      setData((all) => [...(all || []).filter((t) => t.id !== made.id), made]);
      add(made);
    } catch (e) { toast(e.message, true); }
  });
  return (
    <div className="field" role="group" aria-label="Tags"><span>Tags</span>
      <div className="tg-box">
        {chosen.map((t) => <Tag key={t.id} tag={t} onRemove={() => onChange(chosen.filter((c) => c.id !== t.id))} />)}
        <input value={text} maxLength={40} onChange={(e) => setText(e.target.value)} placeholder={chosen.length ? 'Weiterer Tag' : 'Thema, z. B. „Umzug“'} aria-label="Tag hinzufügen"
          onKeyDown={(e) => {
            if (e.key === 'Enter') enter(e);
            if (e.key === 'Backspace' && !text && chosen.length) onChange(chosen.slice(0, -1));
          }} />
      </div>
      {(hits.length > 0 || (name && !exact)) && (
        <div className="tg-hits">
          {name && !exact && <button type="button" className="tg-new" onClick={enter} disabled={busy}><Plus size={12} /> „{name}“ anlegen</button>}
          {hits.slice(0, 12).map((t) => <button key={t.id} type="button" className="tg" style={{ '--c': t.color || 'var(--muted)' }} onClick={() => add(t)}>{t.name}</button>)}
        </div>
      )}
    </div>
  );
}

function TagRow({ tag, onSaved, onRemove }) {
  const [name, setName] = useState(tag.name);
  const [open, setOpen] = useState(false);
  const save = async (patch) => {
    try { onSaved(await api.put(`/api/planner/tags/${tag.id}`, patch)); } catch (e) { setName(tag.name); toast(e.message, true); }
  };
  const leave = () => {
    if (!name.trim()) setName(tag.name);
    else if (name.trim() !== tag.name) save({ name });
  };
  return (
    <li>
      <div className="tg-row">
        <button type="button" className="tg-color" style={{ background: tag.color || 'var(--muted)' }} onClick={() => setOpen((x) => !x)} aria-label={`Farbe von ${tag.name} ändern`} aria-expanded={open} />
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={leave} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} aria-label={`Name von ${tag.name}`} />
        <span className="faint">{counted(tag.tasks, 'Aufgabe', 'Aufgaben')}</span>
        <button type="button" className="btn sm icon ghost" onClick={onRemove} aria-label={`Tag ${tag.name} löschen`}><Trash2 size={15} /></button>
      </div>
      {open && (
        <span className="pl-swatches">
          {TAG_COLORS.map((c) => <button key={c} type="button" className={tag.color === c ? 'on' : ''} style={{ background: c }} onClick={() => { setOpen(false); save({ color: c }); }} aria-label={c} />)}
        </span>
      )}
    </li>
  );
}

export function TagsModal({ onClose, onChanged }) {
  const { data: tags, error, reload, setData } = useLoad('tags', loadTags);
  const [text, setText] = useState('');
  const [busy, once] = useBusy();
  const add = once(async () => {
    if (!text.trim()) return;
    try { await api.post('/api/planner/tags', { name: text }); setText(''); await reload(); } catch (e) { toast(e.message, true); }
  });
  const remove = async (tag) => {
    if (!window.confirm(`Tag „${tag.name}“ löschen?${tag.tasks ? ` Er verschwindet von ${counted(tag.tasks, 'Aufgabe', 'Aufgaben')}, die Aufgaben bleiben.` : ''}`)) return;
    try { await api.del(`/api/planner/tags/${tag.id}`); setData((all) => all.filter((t) => t.id !== tag.id)); onChanged(); } catch (e) { toast(e.message, true); }
  };
  const saved = (next) => { setData((all) => all.map((t) => (t.id === next.id ? next : t))); onChanged(); };
  return (
    <Modal title="Tags" onClose={onClose} asks={false} footer={<><span className="hint">Änderungen gelten sofort und für alle.</span><div className="spacer" /><button className="btn" onClick={onClose}>Schließen</button></>}>
      {error ? <LoadError error={error} onRetry={reload} /> : !tags ? <Skeleton lines={3} /> : (
        <>
          <ul className="tg-list">{tags.map((t) => <TagRow key={t.id} tag={t} onSaved={saved} onRemove={() => remove(t)} />)}</ul>
          <div className="tg-add">
            <input value={text} maxLength={40} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add(e)} placeholder="Neuer Tag" aria-label="Neuer Tag" />
            <button type="button" className="btn" onClick={add} disabled={busy || !text.trim()}><Plus size={15} /> Anlegen</button>
          </div>
        </>
      )}
    </Modal>
  );
}
