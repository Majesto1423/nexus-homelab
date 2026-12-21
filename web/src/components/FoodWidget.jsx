import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, CookingPot, ShoppingCart } from 'lucide-react';
import { api } from '../api.js';
import { Skeleton, toast, usePoll } from './ui.jsx';
import { CardHead } from './DashWidgets.jsx';
import { addDays, todayIso } from '../planner.js';

// Dashboard card: what is planned today (and tomorrow), open items on the shopping list.

const MEAL = { breakfast: 'Frühstück', lunch: 'Mittag', dinner: 'Abend', snack: 'Snack' };
const ORDER = ['breakfast', 'lunch', 'snack', 'dinner'];

export default function FoodWidget({ size }) {
  const [d, setD] = useState(null);
  const navigate = useNavigate();
  const today = todayIso();
  const wide = size === 'm' || size === 'l';
  const load = () => Promise.all([api.get(`/api/food/plan?from=${today}&to=${addDays(today, 1)}`), api.get('/api/food/meta')])
    .then(([plan, meta]) => setD({ plan, open: meta.lists.reduce((s, l) => s + l.open, 0) })).catch((e) => setD({ error: e.message }));
  usePoll(load, 5 * 60000);
  const cooked = async (p) => {
    try { await api.post(`/api/food/plan/${p.id}/cooked`, { cooked: !p.cooked }); toast(p.cooked ? 'Zurückgenommen' : 'Gekocht – im Tagebuch eingetragen'); load(); } catch (e) { toast(e.message, true); }
  };
  const day = (iso) => (d?.plan || []).filter((p) => p.date === iso).sort((a, b) => ORDER.indexOf(a.meal) - ORDER.indexOf(b.meal));
  const col = (iso, label) => (
    <div className="fdw-col">
      <div className="plw-day">{label}</div>
      {day(iso).map((p) => (
        <div key={p.id} className={`fdw-row ${p.cooked ? 'done' : ''}`} onClick={() => (p.recipe_id ? navigate(`/food/recipes/${p.recipe_id}?servings=${p.servings}`) : navigate(`/food?date=${iso}`))} role="button" tabIndex={0}>
          {p.image ? <span className="fdw-img" style={{ backgroundImage: `url(${p.image})` }} /> : <span className="fdw-img ph"><CookingPot size={15} /></span>}
          <span className="fdw-text"><small>{MEAL[p.meal]}</small><b>{p.label}</b></span>
          {iso === today && <button className={`pl-check sm ${p.cooked ? 'done' : ''}`} title="Gekocht" aria-label="Gekocht" onClick={(e) => { e.stopPropagation(); cooked(p); }}><Check size={10} strokeWidth={3.2} /></button>}
        </div>
      ))}
      {!day(iso).length && <Link to={`/food${iso === today ? '' : `?date=${iso}`}`} className="plw-empty">Noch nichts geplant</Link>}
    </div>
  );
  return (
    <div className="card">
      <CardHead icon={CookingPot} title="Essen" to="/food" linkLabel="Wochenplan" />
      {!d ? <Skeleton className="pad" /> : d.error ? <div className="empty">{d.error}</div> : (
        <div className="card-body plw">
          <div className={`plw-cols ${wide ? 'wide' : ''}`}>
            {col(today, 'Heute')}
            {wide && col(addDays(today, 1), 'Morgen')}
          </div>
          <Link to="/food/list" className="plw-alert"><ShoppingCart size={15} /> {d.open ? `${d.open} ${d.open === 1 ? 'Artikel' : 'Artikel'} auf der Einkaufsliste` : 'Einkaufsliste ist leer'}</Link>
        </div>
      )}
    </div>
  );
}
