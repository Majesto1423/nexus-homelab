import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarClock, LayoutGrid, List, MapPin, Plus, Search, Settings2, ShieldAlert, Trash2, Wallet, Boxes, Paperclip, UserRoundCheck, FileDown, FileUp, Printer } from 'lucide-react';
import { api } from '../api.js';
import { amountInput, counted, date, daysUntil, money } from '../format.js';
import { Field, Modal, PageSkeleton, TabRow, opens, toast, useLoad } from '../components/ui.jsx';
import ImagePicker from '../components/ImagePicker.jsx';
import InventoryBoardModal, { STANDARD_FIELDS, boardIcon } from '../components/InventoryBoardModal.jsx';
import InventoryItem, { LoanBadge } from '../components/InventoryItem.jsx';
import InventoryLabels from '../components/InventoryLabels.jsx';
import InventoryImport from '../components/InventoryImport.jsx';
import { Count, MotionList } from '../motion.jsx';

// storage can be unavailable (private mode)
const pref = {
  get: (k, d) => { try { return localStorage.getItem(`inv.${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`inv.${k}`, v); } catch {} },
};
const parseExtra = (j) => { try { return j ? JSON.parse(j) : {}; } catch { return {}; } };
const warrantyDays = (r) => (r.warranty_until ? daysUntil(r.warranty_until) : null);

const SORTS = {
  name: ['Name', (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true })],
  newest: ['Zuletzt hinzugefügt', (a, b) => b.id - a.id],
  price: ['Preis', (a, b) => (Number(b.price) || 0) - (Number(a.price) || 0)],
  purchase: ['Kaufdatum', (a, b) => String(b.purchase_date || '').localeCompare(String(a.purchase_date || ''))],
  warranty: ['Garantie', (a, b) => (warrantyDays(a) ?? Infinity) - (warrantyDays(b) ?? Infinity)],
};

function WarrantyBadge({ value }) {
  if (!value) return null;
  const d = daysUntil(value);
  if (d < 0) return <span className="badge err">Garantie abgelaufen</span>;
  if (d <= 30) return <span className="badge warn">Garantie noch {d} T</span>;
  return <span className="badge ok">Garantie bis {date(value)}</span>;
}

function itemFields(board, boards, values) {
  const on = new Set(board?.fields || []);
  const std = {
    category: { key: 'category', label: 'Kategorie', datalist: board?.categories || [] },
    manufacturer: { key: 'manufacturer', label: 'Hersteller' },
    model: { key: 'model', label: 'Modell' },
    serial: { key: 'serial', label: 'Seriennummer' },
    location: { key: 'location', label: 'Standort' },
    purchase_date: { key: 'purchase_date', label: 'Kaufdatum', type: 'date' },
    price: { key: 'price', label: 'Preis (€)', type: 'money' },
    vendor: { key: 'vendor', label: 'Händler', placeholder: 'Amazon, eBay, …' },
    warranty_until: { key: 'warranty_until', label: 'Garantie bis', type: 'date' },
    notes: { key: 'notes', label: 'Notizen', type: 'textarea', full: true },
    image: {
      key: 'image', label: 'Bild', full: true, component: ImagePicker,
      props: { query: [values.manufacturer, values.model].filter(Boolean).join(' ') || values.name || '', ask: 'eine Bezeichnung oder ein Modell' },
    },
  };
  return [
    { key: 'name', label: 'Bezeichnung', required: true },
    ...(boards.length > 1 ? [{ key: 'board_id', label: 'Board', type: 'select', options: boards.map((b) => [String(b.id), b.name]) }] : []),
    ...STANDARD_FIELDS.filter(([k]) => on.has(k) && k !== 'notes' && k !== 'image').map(([k]) => std[k]),
    ...(board?.custom || []).map((c) => ({ key: c.key, label: c.label, type: c.type, full: c.type === 'textarea' || c.type === 'checkbox' })),
    ...(on.has('notes') ? [std.notes] : []),
    ...(on.has('image') ? [std.image] : []),
  ];
}

function ItemCard({ item, board, showBoard, onOpen }) {
  const Icon = boardIcon(board?.icon);
  const extra = parseExtra(item.extra);
  const customs = (board?.custom || []).filter((c) => extra[c.key] !== undefined && extra[c.key] !== '' && extra[c.key] !== null && c.type !== 'textarea').slice(0, 3);
  const sub = [item.manufacturer, item.model].filter(Boolean).join(' ');
  return (
    <div className="card inv-card" role="button" {...opens(onOpen)}>
      <div className="inv-media">
        {item.image ? <img src={item.image} alt="" loading="lazy" /> : <Icon size={34} strokeWidth={1.5} />}
        {item.category && <span className="inv-cat">{item.category}</span>}
      </div>
      <div className="inv-body">
        {showBoard && board && <span className="inv-board"><Icon size={12} /> {board.name}</span>}
        <strong className="inv-title">{item.name}</strong>
        {sub && <span className="inv-sub">{sub}</span>}
        {customs.length > 0 && (
          <dl className="inv-extra">
            {customs.map((c) => (
              <div key={c.key}><dt>{c.label}</dt><dd>{c.type === 'checkbox' ? (extra[c.key] ? 'Ja' : 'Nein') : c.type === 'date' ? date(extra[c.key]) : c.type === 'number' ? amountInput(extra[c.key]) : String(extra[c.key])}</dd></div>
            ))}
          </dl>
        )}
        <div className="inv-foot">
          {item.location ? <span className="inv-loc"><MapPin size={12} /> {item.location}</span> : <span />}
          {item.files > 0 && <span className="inv-files" title={counted(item.files, 'Datei', 'Dateien')}><Paperclip size={12} /> {item.files}</span>}
          {item.price ? <strong className="inv-price">{money(item.price)}</strong> : null}
        </div>
        <LoanBadge loan={item.loan} />
        <WarrantyBadge value={item.warranty_until} />
      </div>
    </div>
  );
}

function ItemTable({ items, boardOf, showBoard, onOpen }) {
  return (
    <div className="card table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Bezeichnung</th>{showBoard && <th>Board</th>}<th>Kategorie</th><th>Hersteller / Modell</th>
            <th>Standort</th><th>Gekauft</th><th className="num">Preis</th><th>Garantie</th>
          </tr>
        </thead>
        <tbody>
          {items.map((r) => {
            const Icon = boardIcon(boardOf(r)?.icon);
            return (
              <tr key={r.id} className="clickable" {...opens(() => onOpen(r))}>
                <td>
                  <div className="inv-name">
                    <div className="inv-thumb">{r.image ? <img src={r.image} alt="" loading="lazy" /> : <Icon size={16} />}</div>
                    <span className="inv-row-name"><strong>{r.name}</strong><LoanBadge loan={r.loan} /></span>
                  </div>
                </td>
                {showBoard && <td className="muted">{boardOf(r)?.name || '–'}</td>}
                <td>{r.category ? <span className="badge">{r.category}</span> : <span className="faint">–</span>}</td>
                <td>{[r.manufacturer, r.model].filter(Boolean).join(' ') || <span className="faint">–</span>}</td>
                <td>{r.location || <span className="faint">–</span>}</td>
                <td>{r.purchase_date ? date(r.purchase_date) : <span className="faint">–</span>}</td>
                <td className="num">{r.price ? money(r.price) : <span className="faint">–</span>}</td>
                <td>{r.warranty_until ? <WarrantyBadge value={r.warranty_until} /> : <span className="faint">–</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const NONE = [];

export default function Inventory() {
  const { data: boards, error: noBoards, reload: loadBoards } = useLoad('boards', (signal) => api.get('/api/inventory-boards', signal));
  const { data: loaded, error: noItems, reload: loadItems } = useLoad('items', (signal) => api.get('/api/inventory', signal));
  const items = loaded || NONE;
  const [params, setParams] = useSearchParams();
  const linked = params.get('q');
  const linkedBoard = params.get('board');
  const linkedItem = Number(params.get('item')) || null;
  const [active, setActiveState] = useState(() => (linked ? 'all' : linkedBoard || pref.get('board', 'all')));
  const [view, setViewState] = useState(() => pref.get('view', 'grid'));
  const [query, setQuery] = useState(linked || '');
  const [category, setCategory] = useState('');
  const [sort, setSort] = useState('name');
  const [lent, setLent] = useState(false);
  const [tool, setTool] = useState(null);
  useEffect(() => { if (linked || linkedBoard) setParams({}, { replace: true }); }, []);
  const [editing, setEditing] = useState(null);
  const [boardModal, setBoardModal] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  // from the QR code on a label
  useEffect(() => {
    if (!linkedItem || !boards || !loaded) return;
    const item = loaded.find((i) => i.id === linkedItem);
    if (item) openItem(item); else toast('Diesen Eintrag gibt es nicht mehr', true);
    setParams({}, { replace: true });
  }, [linkedItem, boards, loaded]);

  const setActive = (v) => { setActiveState(v); setCategory(''); pref.set('board', v); };
  const setView = (v) => { setViewState(v); pref.set('view', v); };

  const boardById = useMemo(() => new Map((boards || []).map((b) => [b.id, b])), [boards]);
  const board = active === 'all' ? null : boardById.get(Number(active));
  useEffect(() => { if (boards && active !== 'all' && !board) setActive('all'); }, [boards, board]);

  const inBoard = useMemo(() => (board ? items.filter((i) => i.board_id === board.id) : items), [items, board]);
  const categories = useMemo(() => {
    const used = new Set(inBoard.map((i) => i.category).filter(Boolean));
    const order = board ? board.categories : [];
    return [...order.filter((c) => used.has(c)), ...[...used].filter((c) => !order.includes(c)).sort((a, b) => a.localeCompare(b, 'de'))];
  }, [inBoard, board]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return inBoard
      .filter((i) => (!category || i.category === category) && (!lent || i.loan)
        && (!q || [i.name, i.category, i.manufacturer, i.model, i.serial, i.location, i.vendor, i.notes, i.extra, i.loan?.person]
          .some((v) => v && String(v).toLowerCase().includes(q))))
      .sort(SORTS[sort][1]);
  }, [inBoard, query, category, sort, lent]);
  const out = inBoard.filter((i) => i.loan).length;

  const stats = useMemo(() => {
    const value = inBoard.reduce((s, r) => s + (Number(r.price) || 0), 0);
    const soon = inBoard.filter((r) => { const d = warrantyDays(r); return d !== null && d >= 0 && d <= 30; }).length;
    const expired = inBoard.filter((r) => { const d = warrantyDays(r); return d !== null && d < 0; }).length;
    return { count: inBoard.length, value, soon, expired };
  }, [inBoard]);

  const editBoard = editing ? boardById.get(Number(editing.board_id)) : null;
  const fieldsFor = (values) => itemFields(boardById.get(Number(values.board_id)), boards || [], values);

  const openItem = (item) => {
    setError('');
    if (item) {
      setEditing({ ...item, ...parseExtra(item.extra), board_id: String(item.board_id ?? boards[0]?.id) });
    } else {
      const target = board || boards[0];
      setEditing({ board_id: String(target.id), category: category || '' });
    }
  };

  const saveItem = async (e) => {
    e?.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const b = boardById.get(Number(editing.board_id));
      // keep values of fields this board doesn't show, so switching boards loses nothing
      const extra = { ...parseExtra(editing.extra) };
      for (const c of b?.custom || []) extra[c.key] = editing[c.key] ?? '';
      const body = { board_id: Number(editing.board_id), extra };
      for (const f of fieldsFor(editing)) if (!f.key.startsWith('c_') && f.key !== 'board_id') body[f.key] = editing[f.key] ?? '';
      if (editing.id) await api.put(`/api/inventory/${editing.id}`, body);
      else await api.post('/api/inventory', body);
      setEditing(null);
      await Promise.all([loadItems(), loadBoards()]);
      toast('Gespeichert');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const removeItem = async () => {
    if (!window.confirm(`„${editing.name}“${items.find((i) => i.id === editing.id)?.files ? ' mit allen Anhängen' : ''} endgültig löschen?`)) return;
    try { await api.del(`/api/inventory/${editing.id}`); } catch (err) { setError(err.message); return; }
    setEditing(null);
    loadItems();
    loadBoards();
  };

  if (!boards || !loaded) return <PageSkeleton error={noBoards || noItems} onRetry={() => { loadBoards(); loadItems(); }} />;
  const ActiveIcon = boardIcon(board?.icon);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Inventar</h1>
          <div className="sub">Geräte, Kaufbelege, Garantien und wer was hat</div>
        </div>
        <div className="spacer" />
        <div className="seg" role="group" aria-label="Ansicht">
          <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')} aria-label="Kacheln"><LayoutGrid size={15} /></button>
          <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} aria-label="Liste"><List size={15} /></button>
        </div>
        <button className="btn primary" onClick={() => openItem()}><Plus size={16} /> Eintrag</button>
      </div>

      <TabRow className="board-tabs" role="tablist" open={active}>
        <button role="tab" className={`board-tab ${active === 'all' ? 'on' : ''}`} onClick={() => setActive('all')}>
          <Boxes size={16} /> Alle <span className="board-count">{items.length}</span>
        </button>
        {boards.map((b) => {
          const Icon = boardIcon(b.icon);
          return (
            <button role="tab" key={b.id} className={`board-tab ${board?.id === b.id ? 'on' : ''}`} onClick={() => setActive(String(b.id))}>
              <Icon size={16} /> {b.name} <span className="board-count">{b.count}</span>
            </button>
          );
        })}
        <button className="board-tab add" onClick={() => setBoardModal({})}><Plus size={16} /> Board</button>
      </TabRow>

      <div className="inv-stats">
        <div className="card stat">
          <span className="stat-label"><ActiveIcon size={15} /> Einträge</span>
          <span className="stat-value"><Count>{stats.count}</Count></span>
          <span className="stat-sub">{board ? board.name : `in ${counted(boards.length, 'Board', 'Boards')}`}</span>
        </div>
        <div className="card stat">
          <span className="stat-label"><Wallet size={15} /> Gesamtwert</span>
          <span className="stat-value"><Count>{money(stats.value)}</Count></span>
          <span className="stat-sub">Summe der Kaufpreise</span>
        </div>
        <div className="card stat">
          <span className="stat-label"><CalendarClock size={15} /> Garantie läuft bald ab</span>
          <span className={`stat-value ${stats.soon ? 'warn-text' : ''}`}><Count>{stats.soon}</Count></span>
          <span className="stat-sub">in den nächsten 30 Tagen</span>
        </div>
        <div className="card stat">
          <span className="stat-label"><ShieldAlert size={15} /> Garantie abgelaufen</span>
          <span className="stat-value"><Count>{stats.expired}</Count></span>
          <span className="stat-sub">Einträge</span>
        </div>
      </div>

      <div className="inv-toolbar">
        <div className="search">
          <Search size={15} />
          <input aria-label="Inventar durchsuchen" placeholder="Suchen…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sortierung">
          {Object.entries(SORTS).map(([k, [l]]) => <option key={k} value={k}>Sortiert nach {l}</option>)}
        </select>
        {(out > 0 || lent) && <button className={`btn ${lent ? 'on' : ''}`} aria-pressed={lent} onClick={() => setLent(!lent)}><UserRoundCheck size={15} /> Ausgegeben ({out})</button>}
        {board && (
          <button className="btn edit-only" onClick={() => setBoardModal(board)}><Settings2 size={15} /> Board anpassen</button>
        )}
        <span className="btn-group">
          <button className="btn" onClick={() => setTool('labels')} disabled={!visible.length}><Printer size={15} /> Etiketten</button>
          <button className="btn edit-only" onClick={() => setTool('import')}><FileUp size={15} /> Import</button>
          <a className="btn" href={`/api/inventory.csv${board ? `?board=${board.id}` : ''}`}><FileDown size={15} /> CSV</a>
        </span>
      </div>

      {categories.length > 0 && (
        <div className="cat-chips">
          <button className={!category ? 'on' : ''} onClick={() => setCategory('')}>Alle Kategorien</button>
          {categories.map((c) => (
            <button key={c} className={category === c ? 'on' : ''} onClick={() => setCategory(category === c ? '' : c)}>
              {c} <span>{inBoard.filter((i) => i.category === c).length}</span>
            </button>
          ))}
        </div>
      )}

      {visible.length === 0 ? (
        <div className="card empty">
          <ActiveIcon size={30} />
          <div>{inBoard.length ? 'Keine Treffer für diese Suche.' : board ? `Noch nichts in „${board.name}“.` : 'Noch keine Einträge.'}</div>
          {!inBoard.length && <button className="btn primary" style={{ marginTop: 12 }} onClick={() => openItem()}><Plus size={16} /> Ersten Eintrag anlegen</button>}
        </div>
      ) : view === 'grid' ? (
        <MotionList className="inv-grid">
          {visible.map((i) => (
            <ItemCard key={i.id} item={i} board={boardById.get(i.board_id)} showBoard={!board} onOpen={() => openItem(i)} />
          ))}
        </MotionList>
      ) : (
        <ItemTable items={visible} boardOf={(r) => boardById.get(r.board_id)} showBoard={!board} onOpen={openItem} />
      )}

      {editing && (
        <Modal wide title={editing.id ? 'Eintrag bearbeiten' : `Neuer Eintrag${editBoard ? ` in „${editBoard.name}“` : ''}`} onClose={() => setEditing(null)}
          footer={(
            <>
              {editing.id && <button className="btn danger" onClick={removeItem}><Trash2 size={15} /> Löschen</button>}
              <div className="spacer" />
              <button className="btn" onClick={() => setEditing(null)}>Abbrechen</button>
              <button className="btn primary" onClick={saveItem} disabled={saving}>Speichern</button>
            </>
          )}>
          <form className="form-grid" onSubmit={saveItem}>
            {fieldsFor(editing).map((f) => (
              <Field key={f.key} field={f} value={editing[f.key]} onChange={(k, v) => setEditing((s) => ({ ...s, [k]: v }))} />
            ))}
            <button type="submit" hidden />
          </form>
          {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
          {editing.id ? <InventoryItem id={editing.id} onChanged={loadItems} /> : <p className="hint inv-later">Rechnungen anhängen und ausgeben kannst du nach dem Speichern.</p>}
        </Modal>
      )}

      {tool === 'labels' && <InventoryLabels items={visible} onClose={() => setTool(null)} />}
      {tool === 'import' && <InventoryImport boards={boards} board={board} onClose={() => setTool(null)} onDone={(id) => { setTool(null); loadBoards(); loadItems(); setActive(String(id)); }} />}
      {boardModal && (
        <InventoryBoardModal
          board={boardModal.id ? boardModal : null}
          onClose={() => setBoardModal(null)}
          onSaved={async (b) => { setBoardModal(null); toast('Board gespeichert'); await loadBoards(); setActive(String(b.id)); }}
          onDeleted={() => { setBoardModal(null); loadBoards(); setActive('all'); toast('Board gelöscht'); }}
        />
      )}
    </>
  );
}
