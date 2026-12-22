import { useEffect, useMemo, useState } from 'react';
import { Plus, Search, Trash2, ChevronUp, ChevronDown } from 'lucide-react';
import { api } from '../api.js';
import { Field, Modal, opens, toast } from './ui.jsx';

// Generic list + add/edit dialog for simple tables (inventory, network devices, subnets).
// `fields` may be a function of the form values when options depend on other fields;
// a field's `resets` lists keys to clear when it changes.
export default function CrudTable({
  endpoint, columns, fields: fieldsProp, title, singular, defaultSort, sortValue, summary, rows: externalRows, onChange, emptyText,
}) {
  const [rows, setRows] = useState(externalRows || []);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState(defaultSort || { key: columns[0].key, dir: 1 });
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const fieldsFor = (values) => (typeof fieldsProp === 'function' ? fieldsProp(values || {}) : fieldsProp);

  const load = () => api.get(endpoint).then((r) => { setRows(r); onChange?.(r); }).catch((e) => toast(e.message, true));
  useEffect(() => { if (!externalRows) load(); }, [endpoint]);
  useEffect(() => { if (externalRows) setRows(externalRows); }, [externalRows]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = rows;
    if (q) list = rows.filter((r) => Object.values(r).some((v) => v !== null && String(v).toLowerCase().includes(q)));
    const val = (r) => (sortValue?.(sort.key, r) ?? r[sort.key]);
    return [...list].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      if (x === y) return 0;
      if (x === null || x === undefined || x === '') return 1;
      if (y === null || y === undefined || y === '') return -1;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'de', { numeric: true })) * sort.dir;
    });
  }, [rows, query, sort, sortValue]);

  const openNew = () => {
    const blank = {};
    for (const f of fieldsFor({})) blank[f.key] = f.default ?? (f.type === 'checkbox' ? false : '');
    setError('');
    setEditing(blank);
  };

  const save = async (e) => {
    e?.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const body = {};
      for (const f of fieldsFor(editing)) body[f.key] = editing[f.key];
      if (editing.id) await api.put(`${endpoint}/${editing.id}`, body);
      else await api.post(endpoint, body);
      setEditing(null);
      await load();
      toast('Gespeichert');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`"${editing[columns[0].key]}" wirklich löschen?`)) return;
    try { await api.del(`${endpoint}/${editing.id}`); } catch (err) { setError(err.message); return; }
    setEditing(null);
    load();
  };

  const header = (c) => {
    const active = sort.key === c.key;
    return (
      <th key={c.key} className={`sortable ${c.num ? 'num' : ''}`} onClick={() => setSort({ key: c.key, dir: active ? -sort.dir : 1 })}>
        {c.label}{active && (sort.dir === 1 ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
      </th>
    );
  };

  return (
    <div className="card">
      <div className="card-head">
        <h2>{title}</h2>
        <span className="badge">{rows.length}</span>
        <div className="spacer" />
        <div className="search" style={{ width: 220 }}>
          <Search size={15} />
          <input aria-label="Suchen" placeholder="Suchen…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <button className="btn primary" onClick={openNew}><Plus size={16} /> {singular}</button>
      </div>
      {summary && <div className="card-body" style={{ borderBottom: '1px solid var(--border)' }}>{summary(rows)}</div>}
      {visible.length === 0 ? (
        <div className="empty">{rows.length ? 'Keine Treffer.' : emptyText || 'Noch keine Einträge.'}</div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr>{columns.map(header)}</tr></thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.id} className="clickable" {...opens(() => { setError(''); setEditing({ ...r }); })}>
                  {columns.map((c) => (
                    <td key={c.key} className={c.num ? 'num' : c.className}>
                      {c.render ? c.render(r) : (r[c.key] ?? <span className="faint">–</span>)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <Modal
          wide
          title={editing.id ? `${singular} bearbeiten` : `${singular} hinzufügen`}
          onClose={() => setEditing(null)}
          footer={(
            <>
              {editing.id && <button className="btn danger" onClick={remove}><Trash2 size={15} /> Löschen</button>}
              <div className="spacer" />
              <button className="btn" onClick={() => setEditing(null)}>Abbrechen</button>
              <button className="btn primary" onClick={save} disabled={saving}>Speichern</button>
            </>
          )}
        >
          <form className="form-grid" onSubmit={save}>
            {fieldsFor(editing).map((f) => (
              <Field key={f.key} field={f} value={editing[f.key]} onChange={(k, v) => setEditing((s) => {
                const next = { ...s, [k]: v };
                for (const r of f.resets || []) next[r] = '';
                return next;
              })} />
            ))}
            <button type="submit" hidden />
          </form>
          {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
        </Modal>
      )}
    </div>
  );
}
