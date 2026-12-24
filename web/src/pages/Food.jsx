import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, Check, ChefHat, ChevronLeft, ChevronRight, Clock, ExternalLink, Heart, Link2, ListChecks, Minus, MoreHorizontal, Pencil, Plus, Receipt,
  Search, ShoppingCart, Trash2, Users, UtensilsCrossed, X, CalendarPlus, CloudOff, Eraser, Package,
} from 'lucide-react';
import { api } from '../api.js';
import { useAutosave } from '../autosave.js';
import { mayLeave, UNSAVED, useFocusInside, useLayer } from '../leave.js';
import { onTicked, sendTicks, tick, useTicks } from '../ticks.js';
import { LoadError, Modal, PageSkeleton, SaveState, Skeleton, opens, toast, useBusy, useLoad, usePoll } from '../components/ui.jsx';
import ImagePicker from '../components/ImagePicker.jsx';
import RatingPicker from '../components/RatingPicker.jsx';
import { amountInput, counted, parseAmount } from '../format.js';
import { moduleOn } from '../modules.js';
import { canEdit } from '../access.js';
import { entryKey, listApi, mayEditEntry } from '../shared.js';
import ShareDialog from '../components/ShareDialog.jsx';
import { WD_SHORT, WD_LONG, addDays, fmtDay, isDay, isoWeek, relDay, todayIso, weekStart, weekdayOf } from '../planner.js';
import { MotionList } from '../motion.jsx';

const MEALS = [['breakfast', 'Frühstück'], ['lunch', 'Mittag'], ['dinner', 'Abend']];
const MEAL_LABEL = { breakfast: 'Frühstück', lunch: 'Mittagessen', dinner: 'Abendessen', snack: 'Snack' };
const SECTION_COLOR = {
  'Obst & Gemüse': '#16a34a', 'Brot & Backwaren': '#b45309', Kühlregal: '#0ea5e9', 'Fleisch & Fisch': '#dc2626', Tiefkühl: '#6366f1', Trockenwaren: '#d97706',
  'Konserven & Gläser': '#7c3aed', 'Gewürze & Backen': '#a16207', 'Süßes & Snacks': '#db2777', Getränke: '#0891b2', 'Drogerie & Haushalt': '#64748b', Sonstiges: '#94a3b8',
};
const pref = {
  get: (k, d) => { try { return localStorage.getItem(`fd-${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`fd-${k}`, v); } catch {} },
};
const fmtNum = (n) => (n == null ? '' : Number(n).toLocaleString('de-DE', { maximumFractionDigits: 2 }));
const qty = (amount, unit) => [fmtNum(amount), unit].filter(Boolean).join(' ');
const minutes = (m) => (!m ? '' : m >= 60 ? `${Math.floor(m / 60)} Std${m % 60 ? ` ${m % 60} Min` : ''}` : `${m} Min`);
const money = (v) => Number(v).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const useMobile = () => {
  const q = '(max-width: 860px)';
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => { const mq = window.matchMedia(q); const on = () => setM(mq.matches); mq.addEventListener('change', on); return () => mq.removeEventListener('change', on); }, []);
  return m;
};

const zutaten = (n) => `${n} ${n === 1 ? 'Zutat' : 'Zutaten'}`;

const HUES = [18, 32, 142, 199, 262, 340, 48, 170];
function Thumb({ recipe, className = '' }) {
  if (recipe?.image) return <span className={`fd-img ${className}`} style={{ backgroundImage: `url(${recipe.image})` }} />;
  const t = recipe?.title || recipe?.label || '?';
  const h = HUES[[...t].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length];
  return <span className={`fd-img ph ${className}`} style={{ background: `linear-gradient(135deg, hsl(${h} 80% 62%), hsl(${(h + 25) % 360} 70% 45%))` }}>{t[0]?.toUpperCase()}</span>;
}

function Stepper({ value, onChange, min = 0.5, step = 1, label = 'Portionen' }) {
  const dec = () => onChange(Math.max(min, value <= 1 ? Math.max(min, value - 0.5) : value - step));
  const inc = () => onChange(value < 1 ? value + 0.5 : value + step);
  return (
    <span className="fd-stepper" role="group" aria-label={label}>
      <button type="button" onClick={dec} disabled={value <= min} aria-label="Weniger"><Minus size={14} /></button>
      <b>{fmtNum(value)}</b>
      <button type="button" onClick={inc} aria-label="Mehr"><Plus size={14} /></button>
    </span>
  );
}

function PlanPicker({ date, meal, recipes, onClose, onDone, preset }) {
  const [q, setQ] = useState('');
  const [d, setD] = useState(date || todayIso());
  const [m, setM] = useState(meal || 'dinner');
  const [servings, setServings] = useState(1);
  const [busy, setBusy] = useState(false);
  const list = useMemo(() => {
    const n = q.trim().toLowerCase();
    return recipes.filter((r) => !n || `${r.title} ${r.tags.join(' ')} ${r.ingredient_text || ''}`.toLowerCase().includes(n))
      .sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || a.title.localeCompare(b.title, 'de')).slice(0, 40);
  }, [q, recipes]);
  const add = async (body) => {
    if (busy) return;
    setBusy(true);
    try { await api.post('/api/food/plan', { date: d, meal: m, servings, ...body }); onDone(); onClose(); } catch (e) { toast(e.message, true); setBusy(false); }
  };
  useEffect(() => { if (preset) add({ recipe_id: preset }); }, []);
  if (preset) return null;
  return (
    <Modal title="Essen planen" onClose={onClose} className="fd-picker" asks={false}>
      <div className="fd-picker-top">
        <input type="date" value={d} onChange={(e) => setD(e.target.value)} aria-label="Datum" />
        <select value={m} onChange={(e) => setM(e.target.value)} aria-label="Mahlzeit">{Object.entries(MEAL_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <span className="row" style={{ gap: 6 }}><Users size={15} className="faint" /><Stepper value={servings} onChange={setServings} /></span>
      </div>
      <div className="search" style={{ margin: '12px 0' }}>
        <Search size={16} />
        <input aria-label="Rezept oder freier Eintrag" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rezept suchen oder frei eintragen, z. B. „Pizza bestellen“" autoFocus
          onKeyDown={(e) => { if (e.key === 'Enter' && q.trim()) { if (list[0] && list[0].title.toLowerCase() === q.trim().toLowerCase()) add({ recipe_id: list[0].id }); else add({ title: q.trim() }); } }} />
      </div>
      {q.trim() && <button className="fd-pick free" disabled={busy} onClick={() => add({ title: q.trim() })}><Plus size={16} /> „{q.trim()}“ ohne Rezept eintragen</button>}
      <div className="fd-pick-list">
        {list.map((r) => (
          <button key={r.id} className="fd-pick" disabled={busy} onClick={() => add({ recipe_id: r.id })}>
            <Thumb recipe={r} className="sm" />
            <span><b>{r.title}</b><small>{[minutes((r.prep_min || 0) + (r.cook_min || 0)), r.last_cooked ? `zuletzt ${relDay(r.last_cooked)}` : 'noch nie gekocht'].filter(Boolean).join(' · ')}</small></span>
            {r.favorite && <Heart size={14} className="fd-fav-ic" />}
          </button>
        ))}
        {!recipes.length && <p className="faint" style={{ padding: 8 }}>Noch keine Rezepte – trag einfach frei ein, was es gibt.</p>}
      </div>
    </Modal>
  );
}

function PlanEntryModal({ entry, onClose, onDone }) {
  const url = `/api/food/plan/${entry.id}`;
  const [e, setE] = useState(entry);
  const navigate = useNavigate();
  // an answer never changes title and note, they save themselves while typing
  const show = (saved) => { setE((x) => ({ ...saved, title: x.title, note: x.note })); onDone(); };
  const texts = useAutosave(url, { name: `„${e.label}“`, onSaved: show });
  useEffect(() => { setE(texts.resume(entry)); }, []);
  const typeTitle = (title) => {
    setE((x) => ({ ...x, title }));
    if (title.trim()) texts.change({ title }); else texts.forget('title');
  };
  const typeNote = (note) => { setE((x) => ({ ...x, note })); texts.change({ note }); };
  const save = async (patch) => {
    try { show(await texts.inTurn(() => api.put(url, patch))); } catch (err) { toast(err.message, true); }
  };
  const cooked = async () => {
    try {
      await texts.flush();
      const r = await api.post(`${url}/cooked`, { cooked: !e.cooked });
      show(r);
      toast(!r.cooked ? 'Zurückgenommen' : moduleOn('journal') ? 'Gekocht – im Tagebuch eingetragen' : 'Als gekocht markiert');
    } catch (err) { toast(err.message, true); }
  };
  const remove = async () => {
    try { await texts.remove(); onDone(); onClose(); } catch (err) { toast(err.message, true); }
  };
  return (
    <Modal title={e.label} onClose={onClose} footer={(
      <>
        <button className="btn danger" onClick={remove}><Trash2 size={15} /> Entfernen</button>
        <div className="spacer" />
        {e.recipe_id && <button className="btn" onClick={() => navigate(`/food/recipes/${e.recipe_id}?servings=${e.servings}`)}><UtensilsCrossed size={15} /> Rezept</button>}
        <button className={`btn ${e.cooked ? '' : 'primary'}`} onClick={cooked}><Check size={15} /> {e.cooked ? 'Nicht gekocht' : 'Gekocht'}</button>
      </>
    )}>
      <div className="fd-form">
        {e.recipe_id && e.image && <div className="fd-entry-img" style={{ backgroundImage: `url(${e.image})` }} />}
        <div className="fd-2">
          <label className="field"><span>Tag</span><input type="date" value={e.date} onChange={(x) => x.target.value && save({ date: x.target.value })} /></label>
          <label className="field"><span>Mahlzeit</span>
            <select value={e.meal} onChange={(x) => save({ meal: x.target.value })}>{Object.entries(MEAL_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </label>
        </div>
        <div className="field"><span>Portionen</span><span><Stepper value={e.servings || 1} onChange={(v) => save({ servings: v })} /></span></div>
        {!e.recipe_id && <label className="field"><span>Titel</span><input value={e.title || ''} onChange={(x) => typeTitle(x.target.value)} onBlur={() => (e.title?.trim() ? texts.flush() : setE((x) => ({ ...x, title: x.label })))} /></label>}
        <label className="field"><span>Notiz <SaveState state={texts.state} /></span><input value={e.note || ''} placeholder="z. B. „Reste für Mittwoch mitkochen“" onChange={(x) => typeNote(x.target.value)} onBlur={texts.flush} /></label>
        {e.prep_note && <div className="fd-prep"><Clock size={14} /> Am Vortag: {e.prep_note}</div>}
        {e.cooked && moduleOn('journal') && <p className="hint">Gekocht – steht im Tagebuch unter {fmtDay(e.date)}.</p>}
      </div>
    </Modal>
  );
}

// the list used last, so that a family puts everything on the shared one
const usualList = (lists) => { const own = lists.filter(mayEditEntry); return own.find((l) => entryKey(l) === pref.get('list', '')) || own[0]; };

function ShoppingPreview({ from, to, lists: all, onClose, onDone }) {
  const lists = all.filter(mayEditEntry);
  const [rows, setRows] = useState(null);
  const [sel, setSel] = useState({});
  const [picked, setPicked] = useState(() => { const l = usualList(all); return l && entryKey(l); });
  const list = lists.find((l) => entryKey(l) === picked);
  const [busy, once] = useBusy();
  useEffect(() => {
    const there = list?.owner ? api.get(`${listApi(list)}/lists/${list.id}/items`).then((r) => new Set(r.items.filter((i) => !i.checked_at).map((i) => i.name.toLowerCase()))) : null;
    Promise.all([api.get(`/api/food/plan/ingredients?from=${from}&to=${to}&list=${list && !list.owner ? list.id : ''}`), there]).then(([planned, names]) => {
      const r = names ? planned.map((i) => ({ ...i, on_list: names.has(i.name.toLowerCase()) })) : planned;
      setRows(r);
      setSel(Object.fromEntries(r.map((i) => [i.key + i.unit, !i.staple && !i.on_list])));
    }).catch((e) => toast(e.message, true));
  }, [from, to, picked]);
  const chosen = (rows || []).filter((i) => sel[i.key + i.unit]);
  const add = once(async () => {
    try {
      await api.post(`${listApi(list)}/lists/${list.id}/items`, { items: chosen.map((i) => ({ name: i.name, amount: i.amount, unit: i.unit, section: i.section, recipe_id: i.recipe_id })) });
      toast(`${zutaten(chosen.length)} auf der Einkaufsliste`);
      onDone(); onClose();
    } catch (e) { toast(e.message, true); }
  });
  return (
    <Modal title="Zutaten auf die Einkaufsliste" onClose={onClose} wide asks={false} footer={(
      <>
        {lists.length > 1 && <select aria-label="Liste" value={picked} onChange={(e) => setPicked(e.target.value)} style={{ width: 'auto' }}>{lists.map((l) => <option key={entryKey(l)} value={entryKey(l)}>{l.owner ? `${l.name} (${l.owner.name})` : l.name}</option>)}</select>}
        <span className="hint">{fmtDay(from)} – {fmtDay(to)} · nur noch nicht gekochte Mahlzeiten</span>
        <div className="spacer" />
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={add} disabled={busy || !chosen.length || !list}><ShoppingCart size={15} /> {chosen.length} hinzufügen</button>
      </>
    )}>
      {!rows ? <Skeleton /> : !rows.length ? <p className="faint">In diesem Zeitraum ist kein Rezept geplant (freie Einträge haben keine Zutaten).</p> : (
        <div className="fd-prev">
          {rows.map((i) => (
            <label key={i.key + i.unit} className={`fd-prev-row ${sel[i.key + i.unit] ? '' : 'off'}`}>
              <input type="checkbox" checked={!!sel[i.key + i.unit]} onChange={(e) => setSel((s) => ({ ...s, [i.key + i.unit]: e.target.checked }))} />
              <i style={{ background: SECTION_COLOR[i.section] }} />
              <span className="fd-prev-name">
                <span className="fd-prev-top">
                  {i.name}
                  {i.staple && <span className="badge">immer da</span>}
                  {i.on_list && <span className="badge ok">schon drauf</span>}
                </span>
                <small>{i.recipes.join(', ')}</small>
              </span>
              <span className="fd-prev-q">{qty(i.amount, i.unit)}</span>
            </label>
          ))}
        </div>
      )}
    </Modal>
  );
}

function PlanView({ anchor, recipes, meta, reloadMeta, mobile }) {
  const start = weekStart(anchor);
  const end = addDays(start, 6);
  const today = todayIso();
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const { data, error, reload: load } = useLoad(start, async (signal) => {
    const from = start < today ? today : start;
    const [planned, ingredients] = await Promise.all([
      api.get(`/api/food/plan?from=${start}&to=${end}`, signal),
      from <= end ? api.get(`/api/food/plan/ingredients?from=${from}&to=${end}`, signal) : null,
    ]);
    return { planned, ingredients };
  });
  const plan = data?.planned;
  const need = data?.ingredients;
  const [suggest, setSuggest] = useState([]);
  const [tag, setTag] = useState('');
  const [q, setQ] = useState('');
  const [pick, setPick] = useState(null);
  const [entry, setEntry] = useState(null);
  const [preview, setPreview] = useState(false);
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);

  useEffect(() => { api.get(`/api/food/suggest${tag ? `?tag=${encodeURIComponent(tag)}` : ''}`).then(setSuggest).catch(() => {}); }, [tag, plan]);

  const found = q.trim() ? recipes.filter((r) => `${r.title} ${r.tags.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8) : null;
  const reload = () => { load(); reloadMeta(); };

  const drop = async (e, date, meal) => {
    e.preventDefault();
    setOver(null);
    const [type, id] = (e.dataTransfer.getData('text/plain') || '').split(':');
    try {
      if (type === 'recipe') await api.post('/api/food/plan', { date, meal, recipe_id: Number(id), servings: 1 });
      else if (type === 'plan') await api.put(`/api/food/plan/${id}`, { date, meal });
      else return;
      reload();
    } catch (err) { toast(err.message, true); }
    setDrag(null);
  };
  const cellProps = (date, meal) => ({
    onDragOver: (e) => { if (drag) { e.preventDefault(); setOver(`${date}|${meal}`); } },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null); },
    onDrop: (e) => drop(e, date, meal),
  });
  const entries = (date, meal) => (plan || []).filter((p) => p.date === date && p.meal === meal);
  const hasSnack = (plan || []).some((p) => p.meal === 'snack');
  const rows = hasSnack ? [...MEALS, ['snack', 'Snack']] : MEALS;
  const toBuy = need ? need.filter((i) => !i.staple && !i.on_list).length : 0;

  const chip = (p) => (
    <button key={p.id} type="button" className={`fd-chip ${p.cooked ? 'cooked' : ''} ${p.recipe_id ? '' : 'free'}`} draggable={!mobile}
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', `plan:${p.id}`); setDrag(`plan:${p.id}`); }} onDragEnd={() => setDrag(null)}
      onClick={() => setEntry(p)}>
      {p.recipe_id && <Thumb recipe={{ image: p.image, title: p.label }} className="xs" />}
      <span>
        <b>{p.label}</b>
        <small>{p.cooked ? <><Check size={11} /> gekocht</> : [minutes((p.prep_min || 0) + (p.cook_min || 0)), `${fmtNum(p.servings)} Port.`].filter(Boolean).join(' · ')}</small>
      </span>
    </button>
  );

  const grid = mobile ? (
    <div className="fd-days">
      {days.filter((d) => d >= today || !days.includes(today)).map((d) => (
        <section key={d} className={`fd-mday ${d === today ? 'today' : ''}`}>
          <h3>{WD_LONG[weekdayOf(d)]}<small>{d === today ? 'Heute' : fmtDay(d, { day: 'numeric', month: 'numeric' })}</small></h3>
          {rows.map(([m, label]) => (
            <div key={m} className="fd-mrow">
              <span className="fd-mlabel">{label}</span>
              <div className="fd-mcell">
                {entries(d, m).map(chip)}
                {!entries(d, m).length && <button aria-label={`${label}, ${fmtDay(d)}: Essen eintragen`} className="fd-add" onClick={() => setPick({ date: d, meal: m })}><Plus size={14} /></button>}
              </div>
            </div>
          ))}
        </section>
      ))}
    </div>
  ) : (
    <div className="fd-grid">
      <div />
      {days.map((d) => (
        <div key={d} className={`fd-dhead ${d === today ? 'today' : ''}`}><span>{WD_SHORT[weekdayOf(d)]}</span><b>{Number(d.slice(8))}</b></div>
      ))}
      {rows.map(([m, label]) => (
        <div key={m} className="fd-gridrow">
          <div className="fd-meal">{label}</div>
          {days.map((d) => (
            <div key={d} className={`fd-cell ${d === today ? 'today' : ''} ${d < today ? 'past' : ''} ${over === `${d}|${m}` ? 'over' : ''}`} {...cellProps(d, m)}
              onClick={(e) => e.target === e.currentTarget && setPick({ date: d, meal: m })}>
              {entries(d, m).map(chip)}
              <button className="fd-add" onClick={() => setPick({ date: d, meal: m })} aria-label="Essen planen"><Plus size={13} /></button>
            </div>
          ))}
        </div>
      ))}
    </div>
  );

  return (
    <div className="fd-plan">
      <div className="fd-week">
        {error ? <LoadError error={error} onRetry={load} /> : !plan ? <Skeleton /> : grid}
        {!mobile && <p className="hint" style={{ marginTop: 10 }}>Rezepte von rechts in ein Feld ziehen, Einträge zwischen Feldern verschieben · Klick auf ein Feld: Rezept wählen oder frei eintragen</p>}
      </div>
      <aside className="fd-side">
        <div className="card fd-side-card">
          <h3><ShoppingCart size={15} /> Für diese Woche einkaufen</h3>
          {!data ? !error && <Skeleton /> : need === null ? <p className="hint">Die Woche ist vorbei.</p> : (
            <>
              <div className="fd-need"><span>Zutaten aus geplanten Rezepten</span><b>{need.length}</b></div>
              <div className="fd-need"><span>schon auf der Liste</span><b>{need.filter((i) => i.on_list).length}</b></div>
              <div className="fd-need"><span>Haben wir immer (Salz, Öl …)</span><b>{need.filter((i) => i.staple).length}</b></div>
              <button className="btn primary" style={{ width: '100%', marginTop: 10 }} disabled={!need.length} onClick={() => setPreview(true)}>
                <ShoppingCart size={15} /> {toBuy ? `${zutaten(toBuy)} auf die Liste` : 'Zutaten ansehen'}
              </button>
            </>
          )}
        </div>
        <div className="card fd-side-card">
          <h3>Vorschläge
            <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Filter">
              <option value="">alle</option>
              {meta.tags.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </h3>
          {(found || suggest).map((r) => (
            <div key={r.id} className="fd-sug" draggable={!mobile} onDragStart={(e) => { e.dataTransfer.setData('text/plain', `recipe:${r.id}`); setDrag(`recipe:${r.id}`); }} onDragEnd={() => setDrag(null)}
              role="button" {...opens(() => setPick({ date: days.find((d) => d >= today && !entries(d, 'dinner').length) || today, meal: 'dinner', preset: null, recipe: r.id }))}>
              <Thumb recipe={r} className="sm" />
              <span><b>{r.title}</b><small>{[minutes((r.prep_min || 0) + (r.cook_min || 0)), r.last_cooked ? `zuletzt ${relDay(r.last_cooked)}` : 'noch nie gekocht'].filter(Boolean).join(' · ')}</small></span>
              {r.favorite && <Heart size={13} className="fd-fav-ic" />}
            </div>
          ))}
          {!(found || suggest).length && <p className="hint">{!recipes.length ? <>Noch keine Rezepte. <Link to="/food/recipes?new=1">Erstes Rezept anlegen</Link></> : found ? 'Nichts gefunden.' : tag ? `Kein ungeplantes Rezept mit „${tag}“.` : 'Alle Rezepte sind schon eingeplant.'}</p>}
          <div className="search" style={{ marginTop: 8 }}><Search size={15} /><input aria-label="Rezept suchen" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rezept suchen …" /></div>
        </div>
      </aside>
      {pick && (pick.recipe
        ? <QuickPlan recipe={recipes.find((r) => r.id === pick.recipe)} date={pick.date} onClose={() => setPick(null)} onDone={reload} />
        : <PlanPicker date={pick.date} meal={pick.meal} recipes={recipes} onClose={() => setPick(null)} onDone={reload} />)}
      {entry && <PlanEntryModal entry={entry} onClose={() => setEntry(null)} onDone={reload} />}
      {preview && <ShoppingPreview from={start < today ? today : start} to={end} lists={meta.lists} onClose={() => setPreview(false)} onDone={reload} />}
    </div>
  );
}

function QuickPlan({ recipe, date, onClose, onDone }) {
  const [d, setD] = useState(date);
  const [m, setM] = useState('dinner');
  const [servings, setServings] = useState(1);
  const [busy, once] = useBusy();
  if (!recipe) return null;
  const add = once(async () => {
    try { await api.post('/api/food/plan', { date: d, meal: m, recipe_id: recipe.id, servings }); toast(`${recipe.title}: ${relDay(d)} geplant`); onDone(); onClose(); } catch (e) { toast(e.message, true); }
  });
  return (
    <Modal title={`„${recipe.title}“ planen`} onClose={onClose} asks={false} footer={<><div className="spacer" /><button className="btn" onClick={onClose}>Abbrechen</button><button className="btn primary" onClick={add} disabled={busy}><CalendarPlus size={15} /> Planen</button></>}>
      <div className="fd-form">
        <div className="fd-2">
          <label className="field"><span>Tag</span><input type="date" value={d} onChange={(e) => setD(e.target.value)} /></label>
          <label className="field"><span>Mahlzeit</span><select value={m} onChange={(e) => setM(e.target.value)}>{Object.entries(MEAL_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        </div>
        <div className="field"><span>Portionen</span><span><Stepper value={servings} onChange={setServings} /></span></div>
      </div>
    </Modal>
  );
}

function RecipesView({ recipes, meta, reload }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [fav, setFav] = useState(false);
  const [sort, setSort] = useState(() => pref.get('sort', 'title'));
  const [importing, setImporting] = useState(params.get('import') === '1');
  useEffect(() => { if (params.get('new') === '1') navigate('/food/recipes/new', { replace: true }); }, [params, navigate]);
  const list = recipes.filter((r) => (!fav || r.favorite) && (!tag || r.tags.includes(tag))
    && (!q.trim() || `${r.title} ${r.tags.join(' ')} ${r.ingredient_text || ''} ${r.description || ''}`.toLowerCase().includes(q.trim().toLowerCase())))
    .sort((a, b) => (sort === 'cooked' ? (a.last_cooked || '').localeCompare(b.last_cooked || '') : sort === 'new' ? b.id - a.id : sort === 'often' ? b.cook_count - a.cook_count : 0) || a.title.localeCompare(b.title, 'de'));
  return (
    <div className="fd-recipes">
      <div className="fd-rtools">
        <div className="search" style={{ flex: 1, minWidth: 200 }}><Search size={16} /><input aria-label="Rezepte durchsuchen" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rezepte, Zutaten oder Tags suchen" /></div>
        <select value={sort} onChange={(e) => { setSort(e.target.value); pref.set('sort', e.target.value); }} style={{ width: 'auto' }} aria-label="Sortierung">
          <option value="title">A–Z</option><option value="cooked">Lange nicht gekocht</option><option value="often">Oft gekocht</option><option value="new">Neueste</option>
        </select>
        <button className="btn" onClick={() => setImporting(true)}><Link2 size={15} /> Aus Link</button>
        <button className="btn primary" onClick={() => navigate('/food/recipes/new')}><Plus size={15} /> Rezept</button>
      </div>
      <div className="fd-tags">
        <button className={!tag && !fav ? 'on' : ''} onClick={() => { setTag(''); setFav(false); }}>Alle {recipes.length}</button>
        <button className={fav ? 'on' : ''} onClick={() => setFav((f) => !f)}><Heart size={13} /> Favoriten</button>
        {meta.tags.slice(0, 14).map((t) => <button key={t} className={tag === t ? 'on' : ''} onClick={() => setTag(tag === t ? '' : t)}>{t}</button>)}
      </div>
      <div className="fd-tiles">
        {list.map((r) => (
          <Link key={r.id} to={`/food/recipes/${r.id}`} className="fd-tile">
            <Thumb recipe={r} />
            {r.favorite && <Heart size={16} className="fd-tile-fav" />}
            <div className="fd-tile-body">
              <b>{r.title}</b>
              <small>{[minutes((r.prep_min || 0) + (r.cook_min || 0)), r.cook_count ? `${r.cook_count}× gekocht` : null].filter(Boolean).join(' · ') || zutaten(r.ingredients)}</small>
            </div>
          </Link>
        ))}
      </div>
      {!list.length && (
        <div className="empty">
          <ChefHat size={30} />
          <div>{recipes.length ? 'Kein Rezept passt.' : 'Noch keine Rezepte.'}</div>
          {!recipes.length && <p className="hint" style={{ marginTop: 6 }}>Lege eins an oder übernimm es per Link von Chefkoch, Lecker, Eat Smarter oder einem Koch-Blog.</p>}
        </div>
      )}
      {importing && <ImportModal onClose={() => { setImporting(false); setParams((p) => { p.delete('import'); return p; }, { replace: true }); }} />}
    </div>
  );
}

function ImportModal({ onClose }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const navigate = useNavigate();
  const go = async () => {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      const draft = await api.post('/api/food/recipes/import', { url });
      sessionStorage.setItem('fd-draft', JSON.stringify(draft));
      navigate('/food/recipes/new?draft=1');
    } catch (e) { setErr(e.message); setBusy(false); }
  };
  return (
    <Modal title="Rezept aus Link übernehmen" onClose={onClose} footer={<><div className="spacer" /><button className="btn" onClick={onClose}>Abbrechen</button><button className="btn primary" onClick={go} disabled={busy || !/^https?:\/\//.test(url.trim())}>{busy ? 'Lade…' : 'Übernehmen'}</button></>}>
      <div className="fd-form">
        <label className="field"><span>Adresse der Rezeptseite</span><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.chefkoch.de/rezepte/…" autoFocus onKeyDown={(e) => e.key === 'Enter' && go()} /></label>
        <p className="hint">Titel, Foto, Zutaten, Schritte und Zeiten werden übernommen. Du siehst alles noch einmal, bevor es gespeichert wird.</p>
        {err && <div className="error-box">{err}</div>}
      </div>
    </Modal>
  );
}

function RecipeDetail({ id, reload, lists }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { data: r, error, reload: load, setData: setR } = useLoad(id, (signal) => api.get(`/api/food/recipes/${id}`, signal));
  const [servings, setServings] = useState(() => Number(params.get('servings')) || 1);
  const [done, setDone] = useState({});
  const [cook, setCook] = useState(null);
  const [plan, setPlan] = useState(false);
  const [busy, once] = useBusy();
  if (error) return <LoadError error={error} onRetry={load}><Link className="btn sm" to="/food/recipes">Zu den Rezepten</Link></LoadError>;
  if (!r) return <PageSkeleton />;
  const factor = servings / (r.servings || 1);
  const scaled = (i) => (i.amount == null ? null : i.amount * factor);
  const groups = [];
  for (const i of r.ingredients) { const g = groups.find((x) => x.name === (i.grp || '')); if (g) g.items.push(i); else groups.push({ name: i.grp || '', items: [i] }); }
  const patch = async (body) => { try { setR(await api.patch(`/api/food/recipes/${id}`, body)); reload(); } catch (e) { toast(e.message, true); } };
  const toList = once(async () => {
    const list = usualList(lists);
    if (!list) return;
    try {
      await api.post(`${listApi(list)}/lists/${list.id}/items`, { items: r.ingredients.map((i) => ({ name: i.name, amount: scaled(i), unit: i.unit, recipe_id: r.id })) });
      toast(`${zutaten(r.ingredients.length)} auf der ${lists.length > 1 ? `Liste „${list.name}“` : 'Einkaufsliste'}`);
      reload();
    } catch (e) { toast(e.message, true); }
  });
  const remove = async () => {
    if (!window.confirm(`„${r.title}“ löschen?`)) return;
    try { await api.del(`/api/food/recipes/${id}`); } catch (e) { toast(e.message, true); return; }
    reload();
    navigate('/food/recipes');
  };
  let n = 0;
  let ci = 0;
  return (
    <div className="fd-detail">
      <div className="fd-detail-top">
        <Link to="/food/recipes" className="btn icon ghost" aria-label="Zurück"><ArrowLeft size={18} /></Link>
        <div className="spacer" />
        <button className="btn icon ghost" onClick={() => patch({ favorite: !r.favorite })} title="Favorit" aria-label="Favorit"><Heart size={18} className={r.favorite ? 'fd-fav-ic' : ''} fill={r.favorite ? 'currentColor' : 'none'} /></button>
        <button className="btn" onClick={() => navigate(`/food/recipes/${id}/edit`)}><Pencil size={15} /> Bearbeiten</button>
        <button className="btn icon ghost danger" onClick={remove} aria-label="Löschen" title="Löschen"><Trash2 size={16} /></button>
      </div>
      <div className="fd-hero">
        <Thumb recipe={r} className="hero" />
        <div className="fd-hero-text">
          <h1>{r.title}</h1>
          <div className="fd-stars"><RatingPicker value={r.rating || null} onChange={(v) => patch({ rating: v || 0 })} /></div>
          {r.description && <p className="fd-desc">{r.description}</p>}
          <div className="fd-facts">
            {r.prep_min ? <span><b>{minutes(r.prep_min)}</b>Zubereitung</span> : null}
            {r.cook_min ? <span><b>{minutes(r.cook_min)}</b>Kochen/Backen</span> : null}
            <span><b>{r.cook_count || 0}×</b>gekocht{r.last_cooked ? `, zuletzt ${relDay(r.last_cooked)}` : ''}</span>
          </div>
          {r.tags.length > 0 && <div className="fd-tags small">{r.tags.map((t) => <span key={t}>{t}</span>)}</div>}
          <div className="row wrap" style={{ gap: 8, marginTop: 'auto' }}>
            <button className="btn primary" onClick={() => setCook(0)} disabled={!r.steps.some((s) => stepHead(s) == null)}><ChefHat size={16} /> Kochen</button>
            <button className="btn" onClick={() => setPlan(true)}><CalendarPlus size={15} /> Planen</button>
            <button className="btn" onClick={toList} disabled={busy || !r.ingredients.length}><ShoppingCart size={15} /> Auf die Liste</button>
            {r.source_url && <a className="btn ghost" href={r.source_url} target="_blank" rel="noreferrer"><ExternalLink size={15} /> Quelle</a>}
          </div>
          {r.planned?.length > 0 && <p className="hint">Geplant: {r.planned.map((p) => `${relDay(p.date)} (${MEAL_LABEL[p.meal]})`).join(', ')}</p>}
          {r.prep_note && <div className="fd-prep"><Clock size={14} /> Am Vortag: {r.prep_note}</div>}
        </div>
      </div>
      <div className="fd-body">
        <section className="card fd-ings">
          <header><h2>Zutaten</h2><span className="row" style={{ gap: 6 }}><Users size={15} className="faint" /><Stepper value={servings} onChange={setServings} /></span></header>
          {r.servings !== servings && <p className="hint" style={{ padding: '0 16px' }}>Rezept ist für {fmtNum(r.servings)} {r.servings === 1 ? 'Portion' : 'Portionen'}, umgerechnet auf {fmtNum(servings)}.</p>}
          {groups.map((g) => (
            <div key={g.name}>
              {g.name && <h4>{g.name}</h4>}
              {g.items.map((i) => (
                <label key={i.id} className={`fd-ing ${done[i.id] ? 'done' : ''}`}>
                  <input type="checkbox" checked={!!done[i.id]} onChange={(e) => setDone((d) => ({ ...d, [i.id]: e.target.checked }))} />
                  <span className="fd-ing-q">{qty(scaled(i) != null ? Math.round(scaled(i) * 100) / 100 : null, i.unit)}</span>
                  <span>{i.name}{i.note && <small> {i.note}</small>}</span>
                </label>
              ))}
            </div>
          ))}
          {!r.ingredients.length && <p className="hint" style={{ padding: 16 }}>Keine Zutaten eingetragen.</p>}
        </section>
        <section className="card fd-steps">
          <header><h2>Zubereitung</h2></header>
          <ol>
            {r.steps.map((s, i) => {
              const head = stepHead(s);
              if (head == null) { ci += 1; return <li key={i} data-n={++n}>{s}</li>; }
              n = 0;
              const start = ci;
              const hasSteps = r.steps[i + 1] != null && stepHead(r.steps[i + 1]) == null;
              return (
                <h4 key={i}>
                  <span>{head}</span>
                  {hasSteps && <button className="btn sm ghost" onClick={() => setCook(start)} title={`Koch-Modus bei „${head}“ starten`}><ChefHat size={14} /> Ab hier kochen</button>}
                </h4>
              );
            })}
          </ol>
          {!r.steps.length && <p className="hint" style={{ padding: 16 }}>Keine Schritte eingetragen.</p>}
          {r.notes && <div className="fd-notes"><b>Notizen</b><p>{r.notes}</p></div>}
        </section>
      </div>
      {cook != null && <CookMode r={r} start={cook} servings={servings} factor={factor} onClose={() => setCook(null)} />}
      {plan && <QuickPlan recipe={r} date={todayIso()} onClose={() => setPlan(false)} onDone={() => { load(); reload(); }} />}
    </div>
  );
}

function CookMode({ r, start = 0, servings, factor, onClose }) {
  const { steps, chapters } = useMemo(() => cookChapters(r.steps), [r.steps]);
  const [i, setI] = useState(() => Math.min(Math.max(0, start), Math.max(0, steps.length - 1)));
  const [showIngs, setShowIngs] = useState(false);
  const box = useRef(null);
  useLayer(onClose);
  useFocusInside(box);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'ArrowRight' || (e.key === ' ' && !e.target.closest('button'))) { e.preventDefault(); setI((x) => Math.min(steps.length - 1, x + 1)); }
      if (e.key === 'ArrowLeft') setI((x) => Math.max(0, x - 1));
    };
    window.addEventListener('keydown', onKey);
    // keeps the screen on; needs https, so mostly in the app
    let lock = null;
    navigator.wakeLock?.request('screen').then((l) => { lock = l; }).catch(() => {});
    return () => { window.removeEventListener('keydown', onKey); lock?.release().catch(() => {}); };
  }, [steps.length]);
  return (
    <div ref={box} className="fd-cook" role="dialog" aria-modal="true" aria-label="Koch-Modus" tabIndex={-1}>
      <div className="fd-cook-top">
        <b>{r.title}</b><span className="faint">{fmtNum(servings)} {servings === 1 ? 'Portion' : 'Portionen'}</span>
        <div className="spacer" />
        <button className={`btn ${showIngs ? 'primary' : ''}`} onClick={() => setShowIngs((s) => !s)}><ListChecks size={16} /> Zutaten</button>
        <button className="btn icon" onClick={onClose} aria-label="Schließen"><X size={18} /></button>
      </div>
      {chapters.length > 1 && (
        <div className="fd-cook-chapters">
          {chapters.map((c, k) => (
            <button key={k} className={`btn sm ${steps[i]?.ch === k ? 'primary' : 'ghost'}`} onClick={() => setI(c.start)}>{c.name || 'Zu Beginn'}</button>
          ))}
        </div>
      )}
      <div className="fd-cook-body">
        {showIngs && (
          <aside className="fd-cook-ings">
            {r.ingredients.map((x) => <div key={x.id}><b>{qty(x.amount == null ? null : Math.round(x.amount * factor * 100) / 100, x.unit)}</b> {x.name}</div>)}
          </aside>
        )}
        <div className="fd-cook-step">
          <div className="fd-cook-n">{steps[i]?.grp && <span>{steps[i].grp}</span>}Schritt {steps[i]?.k} von {steps[i]?.of}</div>
          <p>{steps[i]?.text}</p>
        </div>
      </div>
      <div className="fd-cook-nav">
        <button className="btn" onClick={() => setI((x) => Math.max(0, x - 1))} disabled={i === 0}><ChevronLeft size={20} /> Zurück</button>
        <div className="fd-cook-dots">{steps.map((x, k) => <i key={k} className={`${k === i ? 'on' : k < i ? 'done' : ''} ${x.k === 1 && k > 0 ? 'ch' : ''}`} onClick={() => setI(k)} />)}</div>
        {i < steps.length - 1
          ? <button className="btn primary" onClick={() => setI((x) => x + 1)}>Weiter <ChevronRight size={20} /></button>
          : <button className="btn primary" onClick={onClose}><Check size={18} /> Fertig</button>}
      </div>
    </div>
  );
}

// "## Für den Teig" starts a group, shown as "Für den Teig:"
const stepHead = (s) => (s.startsWith('## ') ? s.slice(3) : null);

// every chapter counts from 1; headings without steps don't become chapters
function cookChapters(list) {
  const steps = [];
  const chapters = [];
  let name = '';
  let open = null;
  for (const s of list || []) {
    const head = stepHead(s);
    if (head != null) { name = head; open = null; continue; }
    if (!open) { open = { name, start: steps.length, count: 0 }; chapters.push(open); }
    open.count += 1;
    steps.push({ text: s, grp: name, ch: chapters.length - 1, k: open.count });
  }
  for (const x of steps) x.of = chapters[x.ch].count;
  return { steps, chapters };
}
function stepsText(steps) {
  let out = '';
  let afterHead = false;
  for (const s of steps || []) {
    const head = stepHead(s);
    // headings the server would not read back as "…:" (they contain a full stop etc.) keep the "## " form
    const line = head != null && /^[^.!?:]{1,60}$/.test(head) ? `${head}:` : s;
    out += (out ? (afterHead ? '\n' : '\n\n') : '') + line;
    afterHead = head != null;
  }
  return out;
}

const ingLine = (i) => [qty(i.amount, i.unit), i.name].filter(Boolean).join(' ') + (i.note ? `, ${i.note}` : '');

function RecipeEditor({ id, reload }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [r, setR] = useState(null);
  const [ingText, setIngText] = useState('');
  const [parsed, setParsed] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [typed, setTyped] = useState(false);
  useLayer(null, typed ? UNSAVED : '');
  const open = () => {
    const fill = (x) => {
      setR({ ...x, tags: (x.tags || []).join(', '), steps: stepsText(x.steps) });
      let grp = null;
      setIngText((x.ingredients || []).map((i) => { const head = i.grp && i.grp !== grp ? `${i.grp}:\n` : ''; grp = i.grp; return head + ingLine(i); }).join('\n'));
    };
    setError(null);
    if (id) api.get(`/api/food/recipes/${id}`).then(fill).catch(setError);
    else {
      let draft = null;
      if (params.get('draft') === '1') { try { draft = JSON.parse(sessionStorage.getItem('fd-draft') || 'null'); } catch {} }
      fill(draft || { title: '', servings: 1, tags: [], steps: [], ingredients: [] });
    }
  };
  useEffect(open, [id]);
  useEffect(() => {
    const lines = ingText.split('\n').filter((l) => l.trim() && !/:\s*$/.test(l.trim()));
    if (!lines.length) { setParsed([]); return undefined; }
    const t = setTimeout(() => api.post('/api/food/parse', { lines }).then(setParsed).catch(() => {}), 350);
    return () => clearTimeout(t);
  }, [ingText]);
  if (!r) return <PageSkeleton error={error} onRetry={open}><Link className="btn sm" to="/food/recipes">Alle Rezepte</Link></PageSkeleton>;
  const set = (patch) => { setTyped(true); setR((x) => ({ ...x, ...patch })); };
  const back = () => (window.history.state?.idx ? navigate(-1) : mayLeave() && navigate('/food/recipes'));
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...r, ingredients: ingText, steps: r.steps.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean) };
      if (body.steps.length === 1 && r.steps.includes('\n')) body.steps = r.steps.split('\n').map((s) => s.trim()).filter(Boolean);
      const saved = id ? await api.put(`/api/food/recipes/${id}`, body) : await api.post('/api/food/recipes', body);
      sessionStorage.removeItem('fd-draft');
      reload();
      navigate(`/food/recipes/${saved.id}`, { replace: true });
    } catch (e) { toast(e.message, true); setBusy(false); }
  };
  return (
    <div className="fd-editor">
      <div className="fd-detail-top">
        <button className="btn icon ghost" onClick={back} aria-label="Zurück"><ArrowLeft size={18} /></button>
        <h1>{id ? 'Rezept bearbeiten' : params.get('draft') ? 'Importiertes Rezept prüfen' : 'Neues Rezept'}</h1>
        <div className="spacer" />
        <button className="btn hide-sm" onClick={back}>Abbrechen</button>
        <button className="btn primary" onClick={save} disabled={busy || !r.title.trim()}>{busy ? 'Speichere…' : 'Speichern'}</button>
      </div>
      <div className="fd-editor-grid">
        <div className="card fd-form fd-pad">
          <label className="field"><span>Titel</span><input value={r.title} onChange={(e) => set({ title: e.target.value })} autoFocus={!id} /></label>
          <div className="field"><span>Foto</span><ImagePicker value={r.image} onChange={(image) => set({ image })} query={r.title} /></div>
          <div className="fd-3">
            <label className="field"><span>Portionen</span><input type="number" min={0.5} step={0.5} value={r.servings ?? 1} onChange={(e) => set({ servings: e.target.value })} /></label>
            <label className="field"><span>Zubereitung (Min)</span><input type="number" min={0} value={r.prep_min ?? ''} onChange={(e) => set({ prep_min: e.target.value })} /></label>
            <label className="field"><span>Kochen/Backen (Min)</span><input type="number" min={0} value={r.cook_min ?? ''} onChange={(e) => set({ cook_min: e.target.value })} /></label>
          </div>
          <label className="field"><span>Tags</span><input value={r.tags} onChange={(e) => set({ tags: e.target.value })} placeholder="vegetarisch, schnell, pasta" /></label>
          <label className="field"><span>Kurzbeschreibung</span><textarea rows={2} value={r.description || ''} onChange={(e) => set({ description: e.target.value })} /></label>
          <label className="field"><span>Am Vortag vorbereiten</span><input value={r.prep_note || ''} onChange={(e) => set({ prep_note: e.target.value })} placeholder="z. B. „Hähnchen auftauen“ – erscheint am Vorabend im Planer" /></label>
          <label className="check"><input type="checkbox" checked={!!r.favorite} onChange={(e) => set({ favorite: e.target.checked })} /> Favorit</label>
          <label className="field"><span>Quelle</span><input value={r.source_url || ''} onChange={(e) => set({ source_url: e.target.value })} placeholder="https://…" /></label>
          <label className="field"><span>Notizen</span><textarea rows={3} value={r.notes || ''} onChange={(e) => set({ notes: e.target.value })} placeholder="z. B. „Weniger Salz, dafür Zitrone“" /></label>
        </div>
        <div className="stack">
          <div className="card fd-form fd-pad">
            <label className="field"><span>Zutaten – eine pro Zeile, „Für die Soße:“ beginnt eine Gruppe</span>
              <textarea rows={10} className="fd-mono" value={ingText} onChange={(e) => { setTyped(true); setIngText(e.target.value); }} placeholder={'500 g Spaghetti\n2 Zwiebeln\n1 Dose gehackte Tomaten\n2 EL Olivenöl\nSalz'} />
            </label>
            {parsed.length > 0 && (
              <div className="fd-parsed">
                {parsed.map((p, k) => p && (
                  <div key={k}><span className="fd-ing-q">{qty(p.amount, p.unit) || '–'}</span><span>{p.name}{p.note && <small> {p.note}</small>}</span><i style={{ background: SECTION_COLOR[p.section] }} title={p.section} /></div>
                ))}
              </div>
            )}
          </div>
          <div className="card fd-form fd-pad">
            <label className="field"><span>Zubereitung – Schritte durch eine Leerzeile trennen, „Für den Teig:“ beginnt eine Gruppe</span>
              <textarea rows={12} value={r.steps} onChange={(e) => set({ steps: e.target.value })} placeholder={'Zwiebeln würfeln und glasig dünsten.\n\nTomaten dazugeben und 20 Minuten köcheln lassen.'} />
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}

function ItemModal({ item, base, sections, onClose, onSaved }) {
  const [v, setV] = useState({ name: item.name, amount: item.amount ?? '', unit: item.unit || '', section: item.section || 'Sonstiges', note: item.note || '', price: amountInput(item.price) });
  const save = async () => {
    try {
      const r = await api.put(`${base}/items/${item.id}`, v);
      onSaved(r.items); onClose();
    } catch (e) { toast(e.message, true); }
  };
  const remove = async () => {
    try {
      const r = await api.del(`${base}/items/${item.id}`);
      onSaved(r.items); onClose();
    } catch (e) { toast(e.message, true); }
  };
  return (
    <Modal title="Artikel" onClose={onClose} footer={(
      <>
        <button className="btn danger" onClick={remove}><Trash2 size={15} /> Löschen</button>
        <div className="spacer" />
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={save}>Speichern</button>
      </>
    )}>
      <div className="fd-form">
        <label className="field"><span>Artikel</span><input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && save()} /></label>
        <div className="fd-3">
          <label className="field"><span>Menge</span><input value={v.amount} inputMode="decimal" onChange={(e) => setV({ ...v, amount: e.target.value.replace(',', '.') })} /></label>
          <label className="field"><span>Einheit</span><input value={v.unit} onChange={(e) => setV({ ...v, unit: e.target.value })} placeholder="g, Pck. …" /></label>
          <label className="field"><span>Preis (optional)</span><input value={v.price} inputMode="decimal" onChange={(e) => setV({ ...v, price: e.target.value })} placeholder="€" /></label>
        </div>
        <label className="field"><span>Bereich im Laden</span>
          <select value={v.section} onChange={(e) => setV({ ...v, section: e.target.value })}>{sections.map((s) => <option key={s} value={s}>{s}</option>)}</select>
          <span className="hint">Wird für diesen Artikel gemerkt.</span>
        </label>
        <label className="field"><span>Notiz</span><input value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} placeholder="z. B. „Bio“, „die große Packung“" /></label>
        {item.recipe_title && <p className="hint">Für {item.recipe_title}</p>}
      </div>
    </Modal>
  );
}

const NOT_SENT = 'Nexus ist gerade nicht erreichbar. Deine Haken werden nachgesendet, versuch es danach noch einmal.';

function Checkout({ list, items, onClose, onDone }) {
  const checked = items.filter((i) => i.checked_at);
  const priced = checked.reduce((s, i) => s + (i.price || 0), 0);
  const [v, setV] = useState({
    store: pref.get('store', ''), amount: priced ? fmtNum(priced) : '', date: todayIso(), book: moduleOn('finance') && pref.get('book', '1') === '1',
  });
  const [stores, setStores] = useState([]);
  useEffect(() => { api.get('/api/food/trips').then((t) => setStores([...new Set(t.map((x) => x.store).filter(Boolean))])).catch(() => {}); }, []);
  const amount = parseAmount(v.amount) || null;
  const [count] = useState(checked.length); // at the start: once the purchase is closed, the open list has nothing ticked any more
  const [busy, once] = useBusy();
  const go = once(async () => {
    try {
      if (!await sendTicks()) throw new Error(NOT_SENT);
      const r = await api.post(`${listApi(list)}/lists/${list.id}/checkout`, { store: v.store, amount: v.book ? amount : null, book: v.book, date: v.date, count });
      if (v.store) pref.set('store', v.store);
      if (moduleOn('finance')) pref.set('book', v.book ? '1' : '0');
      toast(r.booked ? `${money(amount)} bei ${v.store || list.name} in Finanzen gebucht` : 'Einkauf abgeschlossen');
      onDone(r.items); onClose();
    } catch (e) { toast(e.message, true); }
  });
  return (
    <Modal title="Einkauf abschließen" onClose={onClose} footer={(
      <><div className="spacer" /><button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={go} disabled={busy || (v.book && !amount)}><Receipt size={15} /> {v.book && amount ? `${money(amount)} buchen` : 'Abschließen'}</button></>
    )}>
      <div className="fd-form">
        <p className="hint">{checked.length} abgehakte Artikel verschwinden von der Liste, der Rest bleibt.</p>
        <label className="field"><span>Laden</span><input value={v.store} onChange={(e) => setV({ ...v, store: e.target.value })} list="fd-stores" placeholder="z. B. Rewe, Aldi, Edeka" autoFocus />
          <datalist id="fd-stores">{stores.map((s) => <option key={s} value={s} />)}</datalist>
        </label>
        {moduleOn('finance') && <label className="check"><input type="checkbox" checked={v.book} onChange={(e) => setV({ ...v, book: e.target.checked })} /> In Finanzen als Ausgabe buchen (Kategorie Lebensmittel)</label>}
        {v.book && (
          <>
            <div className="fd-2">
              <label className="field"><span>Betrag laut Bon</span><input value={v.amount} inputMode="decimal" onChange={(e) => setV({ ...v, amount: e.target.value })} placeholder="0,00 €" />
                {priced > 0 && <span className="hint">Summe eingetragener Preise: {money(priced)}</span>}
              </label>
              <label className="field"><span>Datum</span><input type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} /></label>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function StaplesModal({ staples, onClose, onSaved }) {
  const [text, setText] = useState(staples.join('\n'));
  const save = async () => {
    try { await api.put('/api/food/staples', { names: text.split('\n').map((s) => s.trim()).filter(Boolean) }); onSaved(); onClose(); } catch (e) { toast(e.message, true); }
  };
  return (
    <Modal title="Haben wir immer" onClose={onClose} footer={<><div className="spacer" /><button className="btn" onClick={onClose}>Abbrechen</button><button className="btn primary" onClick={save}>Speichern</button></>}>
      <div className="fd-form">
        <p className="hint">Diese Zutaten werden beim Übernehmen aus dem Wochenplan nicht vorausgewählt. Eine pro Zeile.</p>
        <textarea aria-label="Zutaten, die immer da sind" rows={12} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
    </Modal>
  );
}

function TripsModal({ onClose }) {
  const { data: trips, error, reload } = useLoad('trips', (signal) => api.get('/api/food/trips', signal));
  return (
    <Modal title="Letzte Einkäufe" onClose={onClose}>
      {!trips ? <Skeleton error={error} onRetry={reload} /> : !trips.length ? <p className="faint">Noch kein Einkauf abgeschlossen.</p> : (
        <div className="fd-trips">
          {trips.map((t) => (
            <div key={t.id} className="fd-trip">
              <div className="row"><b>{t.store || t.list_name || 'Einkauf'}</b><span className="faint">{fmtDay(t.date, { weekday: 'short', day: 'numeric', month: 'numeric', year: '2-digit' })}</span><div className="spacer" />{t.amount != null && <b>{money(t.amount)}</b>}{t.fin_tx_id && <Link to="/finance/transactions" className="badge ok">gebucht</Link>}</div>
              <small className="faint">{t.items.map((i) => i.name).join(', ') || 'ohne Artikel'}</small>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

function ShoppingView({ meta, reloadMeta, mobile }) {
  const lists = meta.lists;
  const [picked, setPicked] = useState(() => pref.get('list', ''));
  const list = lists.find((l) => entryKey(l) === picked) || lists[0];
  const key = list && entryKey(list);
  const base = listApi(list);
  const mayEdit = Boolean(list) && mayEditEntry(list);
  const [share, setShare] = useState(false);
  const [items, setItems] = useState(null);
  const [text, setText] = useState('');
  const [frequent, setFrequent] = useState([]);
  const [edit, setEdit] = useState(null);
  const [checkout, setCheckout] = useState(false);
  const [menu, setMenu] = useState(false);
  const [staples, setStaples] = useState(false);
  const [trips, setTrips] = useState(false);
  const { ticks, waiting } = useTicks();

  const loadFrequent = useCallback(() => { if (list) api.get(`${base}/lists/${list.id}/frequent`).then(setFrequent).catch(() => {}); }, [key]);
  useEffect(() => { setItems(null); loadFrequent(); }, [loadFrequent]);
  const [error, setError] = useState(null);
  const changes = useRef(0);
  const changed = (xs) => { changes.current += 1; setItems(xs); };
  const load = (signal) => {
    if (!list) return;
    const before = changes.current;
    api.get(`${base}/lists/${list.id}/items`, signal).then((r) => {
      setError(null);
      if (before === changes.current) setItems(r.items); // otherwise this answer is older than what is on screen
    }).catch(setError);
  };
  usePoll(load, 5000, [key]);
  useEffect(() => onTicked((xs, done, id) => {
    if (list && xs[0]?.list_id === list.id && (list.owner ? id === `${list.owner.id}-${id.split('-').at(-1)}` : !id.includes('-'))) changed(xs);
    if (done) reloadMeta();
  }), [key, reloadMeta]);
  useEffect(() => { if (key) pref.set('list', key); }, [key]);

  if (!list) return <div className="empty">Keine Einkaufsliste vorhanden.</div>;
  const add = async (t = text) => {
    if (!t.trim()) return;
    if (t === text) setText(''); // at once: a second Enter finds nothing to add again
    try { const r = await api.post(`${base}/lists/${list.id}/items`, { text: t }); changed(r.items); reloadMeta(); loadFrequent(); } catch (e) { setText((now) => now || t); toast(e.message, true); }
  };
  const itemKey = (it) => (list.owner ? `${list.owner.id}-${it.id}` : String(it.id));
  const toggle = (it) => mayEdit && tick(itemKey(it), !it.checked_at);
  const clear = async (everything) => {
    try {
      if (!everything && !await sendTicks()) throw new Error(NOT_SENT);
      const r = await api.post(`${base}/lists/${list.id}/clear`, everything ? { all: true } : {});
      changed(r.items);
      reloadMeta();
    } catch (e) { toast(e.message, true); }
  };
  const all = (items || []).map((i) => (ticks[itemKey(i)] ? { ...i, checked_at: ticks[itemKey(i)].on ? i.checked_at || Date.now() : null, unsent: waiting } : i));
  const unsent = waiting && Object.keys(ticks).length > 0;
  const open = all.filter((i) => !i.checked_at);
  const checked = all.filter((i) => i.checked_at);
  const bySection = meta.sections.map((s) => [s, all.filter((i) => (i.section || 'Sonstiges') === s).sort((a, b) => (a.checked_at ? 1 : 0) - (b.checked_at ? 1 : 0) || a.sort - b.sort)]).filter(([, xs]) => xs.length);

  return (
    <div className={`fd-shop ${checked.length && mayEdit ? 'has-bar' : ''} ${mayEdit ? '' : 'readonly'}`}>
      <div className="fd-shop-head">
        {lists.length > 1 && (
          <div className="seg">{lists.map((l) => <button key={entryKey(l)} className={l === list ? 'on' : ''} onClick={() => setPicked(entryKey(l))} title={l.owner ? `von ${l.owner.name}` : undefined}>{(l.owner || l.shared > 0) && <Users size={13} />} {l.name} {l.open ? <span className="faint">{l.open}</span> : null}</button>)}</div>
        )}
        <div className="fd-shop-input edit-only">
          <Plus size={18} className="faint" />
          <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="Artikel, z. B. „2 kg Kartoffeln“ oder „Milch x2“" aria-label="Artikel hinzufügen" />
          {text && <button className="btn sm primary" onClick={() => add()}>Hinzufügen</button>}
        </div>
        {(list.owner || canEdit('food')) && <button className="btn" onClick={() => setShare(true)} title={list.owner ? `Geteilt von ${list.owner.name}` : 'Liste teilen'} aria-label={list.owner ? `Geteilt von ${list.owner.name}` : list.shared ? `Geteilt mit ${counted(list.shared, 'Person', 'Personen')}` : 'Liste teilen'}>
          <Users size={15} /> {!list.owner && list.shared > 0 && list.shared} <span className="btn-word">{list.owner ? list.owner.name : !list.shared ? 'Teilen' : list.shared === 1 ? 'Person' : 'Personen'}</span></button>}
        <div className="fd-menu-wrap">
          <button className="btn icon" onClick={() => setMenu((m) => !m)} aria-label="Mehr"><MoreHorizontal size={18} /></button>
          {menu && (
            <div className="fd-menu" onClick={() => setMenu(false)}>
              <button onClick={() => setTrips(true)}><Receipt size={15} /> Letzte Einkäufe</button>
              <button onClick={() => setStaples(true)}><Package size={15} /> „Haben wir immer“ bearbeiten</button>
              <button className="edit-only" disabled={!checked.length} onClick={() => clear()}><Eraser size={15} /> Abgehakte entfernen (ohne Buchung)</button>
              <button disabled={!all.length} onClick={() => window.confirm('Die ganze Liste leeren?') && clear(true)}><Trash2 size={15} /> Liste leeren</button>
              <button onClick={async () => {
                const name = window.prompt('Name der neuen Liste (z. B. Drogerie, Baumarkt)');
                if (!name?.trim()) return;
                try { const l = await api.post('/api/food/lists', { name: name.trim() }); setPicked(String(l.id)); reloadMeta(); } catch (e) { toast(e.message, true); }
              }}><Plus size={15} /> Weitere Liste</button>
            </div>
          )}
        </div>
      </div>
      {frequent.length > 0 && mayEdit && (
        <div className="fd-freq">{frequent.map((f) => <button key={f} onClick={() => add(f)}><Plus size={12} /> {f}</button>)}</div>
      )}
      {unsent && (
        <div className="info-box fd-unsent" role="status"><CloudOff size={17} /> Nexus ist gerade nicht erreichbar. Was du abhakst, bleibt auf diesem Gerät gemerkt und wird nachgesendet.</div>
      )}
      {!items ? <Skeleton error={error} onRetry={() => { setError(null); load(); }} /> : !all.length ? (
        <div className="empty"><ShoppingCart size={30} /><div>Die Liste ist leer.</div><p className="hint" style={{ marginTop: 6 }}>{mayEdit ? 'Schreib oben etwas hinein oder übernimm die Zutaten aus dem Wochenplan.' : ''}</p></div>
      ) : (
        <div className="fd-sections">
          {bySection.map(([s, xs]) => (
            <section key={s} className="fd-section">
              <h3><i style={{ background: SECTION_COLOR[s] }} />{s}<span>{xs.filter((x) => !x.checked_at).length}</span></h3>
              <MotionList className="fd-items">
                {xs.map((it) => (
                  <div key={it.id} className={`fd-item ${it.checked_at ? 'done' : ''}`} role="checkbox" aria-checked={!!it.checked_at} {...opens(() => toggle(it))}>
                    <span className="fd-box"><Check size={15} strokeWidth={3} /></span>
                    <span className="fd-item-name"><span><span className="strike">{it.name}</span></span>{(it.note || it.recipe_title) && <small>{[it.note, it.recipe_title && `für ${it.recipe_title}`].filter(Boolean).join(' · ')}</small>}</span>
                    {it.unsent && <span className="fd-item-unsent" title="Noch nicht gesendet"><CloudOff size={15} aria-label="Noch nicht gesendet" /></span>}
                    <span className="fd-item-q">{qty(it.amount, it.unit)}{it.price ? <small>{money(it.price)}</small> : null}</span>
                    <button className="btn sm icon ghost fd-item-edit" onClick={(e) => { e.stopPropagation(); setEdit(it); }} aria-label="Bearbeiten"><Pencil size={14} /></button>
                  </div>
                ))}
              </MotionList>
            </section>
          ))}
        </div>
      )}
      {checked.length > 0 && mayEdit && (
        <div className="fd-bar">
          <ShoppingCart size={18} /> {checked.length} im Wagen{open.length ? <span className="faint"> · {open.length} offen</span> : ' · alles da'}
          <button className="btn" onClick={() => setCheckout(true)}>Abschließen</button>
        </div>
      )}
      {share && (
        <ShareDialog onClose={() => setShare(false)} onSaved={reloadMeta} onLeft={() => { setShare(false); setPicked(''); reloadMeta(); toast('Die Liste wird dir nicht mehr angezeigt'); }}
          what={{ base: '/api/food/lists', leave: '/api/food/shared', id: list.id, title: list.name, owner: list.owner, edit: list.edit, noun: 'Liste', guest: 'Schließt du einen Einkauf ab, wird er in deinen Finanzen gebucht.',
            note: 'Alle sehen dieselbe Liste, Haken erscheinen nach ein paar Sekunden auch bei den anderen. Wer den Einkauf abschließt, bucht ihn in den eigenen Finanzen.' }} />
      )}
      {edit && <ItemModal base={base} item={edit} sections={meta.sections} onClose={() => setEdit(null)} onSaved={(xs) => { changed(xs); reloadMeta(); }} />}
      {checkout && <Checkout list={list} items={all} onClose={() => setCheckout(false)} onDone={(xs) => { changed(xs); reloadMeta(); loadFrequent(); }} />}
      {staples && <StaplesModal staples={meta.staples} onClose={() => setStaples(false)} onSaved={reloadMeta} />}
      {trips && <TripsModal onClose={() => setTrips(false)} />}
    </div>
  );
}

export default function Food() {
  const { tab: rawTab, id, action } = useParams();
  const tab = ['recipes', 'list'].includes(rawTab) ? rawTab : 'plan';
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const mobile = useMobile();
  const anchor = isDay(params.get('date')) ? params.get('date') : todayIso();
  const { data: meta, error, reload: reloadMeta } = useLoad('meta', (signal) => api.get('/api/food/meta', signal));
  const { data: recipes, error: noRecipes, reload: reloadRecipes } = useLoad('recipes', (signal) => api.get('/api/food/recipes', signal));
  const reload = useCallback(() => { reloadMeta(); reloadRecipes(); }, [reloadMeta, reloadRecipes]);

  if (!meta || !recipes) return <PageSkeleton error={error || noRecipes} onRetry={reload} />;
  const openItems = meta.lists.reduce((s, l) => s + l.open, 0);

  if (tab === 'recipes' && id) {
    // key: another recipe starts empty instead of taking over what belongs to the one before
    if (id === 'new' || action === 'edit') return <div className="fd"><RecipeEditor key={id} id={id === 'new' ? null : Number(id)} reload={reload} /></div>;
    return <div className="fd"><RecipeDetail key={id} id={Number(id)} reload={reload} lists={meta.lists} /></div>;
  }

  const s = weekStart(anchor);
  const go = (t, date) => navigate(`/food${t === 'plan' ? '' : `/${t}`}${date && date !== todayIso() ? `?date=${date}` : ''}`);
  const isCurrent = s === weekStart(todayIso());
  return (
    <div className="fd">
      <div className="page-head fd-head">
        <div>
          <h1>Essen</h1>
          <div className="sub">
            {tab === 'plan' ? `KW ${isoWeek(s)} · ${s.slice(5, 7) === addDays(s, 6).slice(5, 7) ? `${Number(s.slice(8))}.` : fmtDay(s, { day: 'numeric', month: 'long' })}–${fmtDay(addDays(s, 6), { day: 'numeric', month: 'long', year: 'numeric' })}`
              : tab === 'recipes' ? counted(recipes.length, 'Rezept', 'Rezepte') : counted(openItems, 'offener Artikel', 'offene Artikel')}
          </div>
        </div>
        <div className="spacer" />
        <div className="seg fd-tabs">
          <button className={tab === 'plan' ? 'on' : ''} onClick={() => go('plan', params.get('date'))}><span className="fd-long">Wochenplan</span><span className="fd-short">Plan</span></button>
          <button className={tab === 'recipes' ? 'on' : ''} onClick={() => go('recipes')}>Rezepte</button>
          <button className={tab === 'list' ? 'on' : ''} onClick={() => go('list')}><span className="fd-long">Einkaufsliste</span><span className="fd-short">Liste</span>{openItems ? <span className="fd-count">{openItems}</span> : null}</button>
        </div>
        {tab === 'plan' && (
          <div className="row" style={{ gap: 6 }}>
            <button className="btn icon" onClick={() => go('plan', addDays(s, -7))} aria-label="Vorige Woche"><ChevronLeft size={18} /></button>
            <button className="btn" onClick={() => go('plan')} disabled={isCurrent}>Heute</button>
            <button className="btn icon" onClick={() => go('plan', addDays(s, 7))} aria-label="Nächste Woche"><ChevronRight size={18} /></button>
          </div>
        )}
      </div>
      {tab === 'plan' && <PlanView anchor={anchor} recipes={recipes} meta={meta} reloadMeta={reload} mobile={mobile} />}
      {tab === 'recipes' && <RecipesView recipes={recipes} meta={meta} reload={reload} />}
      {tab === 'list' && <ShoppingView meta={meta} reloadMeta={reloadMeta} mobile={mobile} />}
    </div>
  );
}

export { Thumb };
