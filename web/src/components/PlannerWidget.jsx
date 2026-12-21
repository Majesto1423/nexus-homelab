import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, CalendarCheck, Check, Clock, MapPin, Plus, Repeat } from 'lucide-react';
import { api } from '../api.js';
import { canEdit } from '../access.js';
import { toast, usePoll } from './ui.jsx';
import { CardHead, FitList } from './DashWidgets.jsx';
import { addDays, fmtDay, relDay, todayIso } from '../planner.js';

// Dashboard card: overdue tasks, today (and tomorrow on wider cards), bins to put out.

function Row({ it, onToggle, onCheck }) {
  const navigate = useNavigate();
  const open = () => navigate(it.kind === 'task' ? `/planner/tasks?task=${it.id}` : it.kind === 'event' ? `/planner?event=${it.id}&edate=${it.date}` : it.url || '/planner');
  if (it.source === 'waste') {
    return (
      <button type="button" className={`plw-row waste ${it.done ? 'done' : ''}`} disabled={!canEdit('planner')} onClick={() => onCheck(it)} title="Als rausgestellt abhaken">
        <i className="pl-bin" style={{ background: it.color }} /><span>{it.title}</span>{it.done && <Check size={13} className="pl-ok" />}
      </button>
    );
  }
  return (
    <div className={`plw-row ${it.kind} ${it.done ? 'done' : ''}`} onClick={open} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && open()} style={{ '--c': it.color || 'var(--accent)' }}>
      {it.kind === 'task' ? (
        <button type="button" disabled={!canEdit('planner')} className={`pl-check sm ${it.done ? 'done' : ''}`} onClick={(e) => { e.stopPropagation(); onToggle(it); }} aria-label="Erledigt">
          {it.done && <Check size={10} strokeWidth={3.2} />}
        </button>
      ) : <i className="plw-bar" />}
      <span className="plw-text">
        <span className="plw-title">{it.time && <b>{it.time}</b>}{it.title}</span>
        {(it.sub || it.repeat) && <span className="plw-sub">{it.repeat && <Repeat size={11} />}{it.kind === 'event' && it.sub && <MapPin size={11} />}{it.sub}</span>}
      </span>
    </div>
  );
}

export default function PlannerWidget({ size }) {
  const [o, setO] = useState(null);
  const wide = size === 'm' || size === 'l';
  const load = () => api.get('/api/planner/overview?days=2').then(setO).catch((e) => setO({ error: e.message }));
  usePoll(load, 5 * 60000);

  const today = o?.today || todayIso();
  const tomorrow = addDays(today, 1);
  const onToggle = async (it) => {
    try {
      const r = await api.post(`/api/planner/tasks/${it.id}/done`, { done: !it.done });
      if (!it.done && it.repeat && r.due_date) toast(`Erledigt – wieder fällig ${relDay(r.due_date)}`);
      load();
    } catch (e) { toast(e.message, true); }
  };
  const onCheck = (it) => api.post('/api/planner/check', { key: `waste:${it.date}`, done: !it.done }).then(load).catch((e) => toast(e.message, true));

  const day = (iso) => (o?.items || []).filter((i) => (i.end_date ? i.date <= iso && iso <= i.end_date : i.date === iso))
    .sort((a, b) => (a.source === 'waste' ? -1 : 0) - (b.source === 'waste' ? -1 : 0) || (a.done ? 1 : 0) - (b.done ? 1 : 0) || (a.time || '99').localeCompare(b.time || '99'));
  const todayItems = day(today);
  const tomorrowItems = day(tomorrow);
  const binsTomorrow = tomorrowItems.filter((i) => i.source === 'waste');
  const limit = size === 'l' ? Infinity : wide ? 7 : 6; // 'l' = enlarged over the dashboard

  const column = (iso, list, label) => {
    const to = `/planner${iso === today ? '' : `?date=${iso}`}`;
    return (
      <div className="plw-col">
        <div className="plw-day">{label} <span className="faint">{fmtDay(iso)}</span></div>
        <FitList className="plw-fit" more={(n) => <Link key="more" to={to} className="plw-more">+{n} weitere</Link>}>
          {list.slice(0, limit).map((it) => <Row key={it.key} it={it} onToggle={onToggle} onCheck={onCheck} />)}
          {list.length > limit && <Link key="over" to={to} className="plw-more">+{list.length - limit} weitere</Link>}
        </FitList>
        {!list.length && <div className="plw-empty">Nichts geplant</div>}
      </div>
    );
  };

  return (
    <div className="card">
      <CardHead icon={CalendarCheck} title="Planer" to="/planner" linkLabel="Öffnen">
        {canEdit('planner') && <Link to="/planner?add=1" className="btn sm icon ghost" title="Aufgabe erfassen" aria-label="Aufgabe erfassen"><Plus size={16} /></Link>}
      </CardHead>
      {!o ? <div className="empty"><div className="spinner" style={{ margin: '0 auto' }} /></div> : o.error ? <div className="empty">{o.error}</div> : (
        <div className="card-body plw">
          {o.overdue.length > 0 && (
            <Link to="/planner/tasks" className="plw-alert err"><AlertTriangle size={15} /> {o.overdue.length} {o.overdue.length === 1 ? 'Aufgabe überfällig' : 'Aufgaben überfällig'}<span className="faint">{o.overdue.slice(0, 2).map((t) => t.title).join(', ')}{o.overdue.length > 2 ? ' …' : ''}</span></Link>
          )}
          {binsTomorrow.length > 0 && !wide && (
            <div className="plw-alert"><Clock size={15} /> Morgen raus: {binsTomorrow.map((b) => <span key={b.key} className="plw-bin"><i className="pl-bin sm" style={{ background: b.color }} />{b.title}</span>)}</div>
          )}
          <div className={`plw-cols ${wide ? 'wide' : ''}`}>
            {column(today, todayItems, 'Heute')}
            {wide && column(tomorrow, tomorrowItems, 'Morgen')}
          </div>
        </div>
      )}
    </div>
  );
}
