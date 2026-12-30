import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlignLeft, ArrowLeft, ArrowRight, Bell, CalendarDays, Check, CheckCheck, ChevronLeft, ChevronRight, Clock, Columns3, EllipsisVertical,
  Eraser, Hourglass, LayoutGrid, Link2, ListChecks, Lock, MapPin, Pencil, Plus, Repeat, Settings, Tags, Trash2, Users, X,
} from 'lucide-react';
import { api } from '../api.js';
import { canEdit, currentUser, isAdmin } from '../access.js';
import { counted } from '../format.js';
import { useAutosave } from '../autosave.js';
import { stepBack, useFocusInside, useLayer } from '../leave.js';
import { LoadError, Modal, PageSkeleton, SaveState, Skeleton, TabRow, opens, toast, useBusy, useLoad } from '../components/ui.jsx';
import {
  PRIORITIES, REMIND_OPTIONS, WD_LONG, WD_SHORT, addDays, addMonthsIso, diffDays, dueIn, fmtDay, isDay, isoOf, isoWeek, monthStart, parseIso,
  parseQuick, relDay, remindLabel, repeatLabel, todayIso, weekStart, weekdayOf,
} from '../planner.js';
import { MotionList } from '../motion.jsx';
import PickList from '../components/PickList.jsx';
import { Avatars, Tag, TagPicker, TagsModal } from '../components/TaskTags.jsx';

const LIST_COLORS = ['#64748b', '#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c'];
const EVENT_COLORS = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#64748b'];
const useMedia = (q) => {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return m;
};

function dayItems(items, iso) {
  const list = items.filter((i) => (i.end_date ? i.date <= iso && iso <= i.end_date : i.date === iso));
  const rank = (i) => {
    if (i.source === 'waste') return 0;
    if (i.end_date || (i.kind === 'event' && !i.time) || (i.source === 'trips' && !i.time)) return 1;
    if (i.time) return 2;
    if (i.kind === 'task') return 3;
    return 4;
  };
  return {
    holidays: list.filter((i) => i.source === 'holidays'),
    rest: list.filter((i) => i.source !== 'holidays').sort((a, b) => rank(a) - rank(b) || (a.time || '').localeCompare(b.time || '') || (a.done ? 1 : 0) - (b.done ? 1 : 0) || (b.priority || 0) - (a.priority || 0)),
  };
}

// The second half of a double click is dropped: the list has moved on by then, and it would tick off what lies there now.
function Check0({ done, priority, disabled, onClick, small }) {
  const color = PRIORITIES[priority || 0]?.[2];
  return (
    <button type="button" className={`pl-check ${done ? 'done' : ''} ${small ? 'sm' : ''}`} style={color && !done ? { borderColor: color } : undefined}
      disabled={disabled} onClick={(e) => { e.stopPropagation(); if (e.detail < 2) onClick?.(); }} aria-label={done ? 'Als offen markieren' : 'Erledigt'}>
      <Check size={small ? 10 : 12} strokeWidth={3.2} />
    </button>
  );
}

function QuickAdd({ lists, defaults = {}, onCreated, autoFocus, placeholder = 'Neue Aufgabe oder Termin – z. B. „Müll rausbringen jeden Do 18 Uhr #haushalt“', compact, inputRef }) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState(null);
  const [busy, setBusy] = useState(false);
  const p = useMemo(() => parseQuick(text, { lists, today: todayIso() }), [text, lists]);
  const effKind = kind || p.kind;

  const submit = async () => {
    if (!p.title || busy) return;
    setBusy(true);
    try {
      const date = p.date || defaults.date || null;
      if (effKind === 'event') {
        await api.post('/api/planner/events', {
          title: p.title, start_date: date || todayIso(), start_time: p.time, end_time: p.endTime, location: p.location, repeat: p.repeat, remind: p.remind,
        });
        toast(`Termin „${p.title}“ angelegt`);
      } else {
        await api.post('/api/planner/tasks', {
          title: p.title, due_date: date, due_time: p.time, repeat: p.repeat, priority: p.priority, list_id: p.listId || defaults.listId || undefined, remind: p.remind, end: defaults.end, people: defaults.people, tags: defaults.tags,
        });
      }
      setText('');
      setKind(null);
      onCreated?.();
    } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };

  return (
    <div className={`pl-quick ${compact ? 'compact' : ''}`}>
      <div className="pl-quick-box">
        <Plus size={compact ? 15 : 18} className="pl-quick-plus" />
        <input ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} autoFocus={autoFocus}
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') { setText(''); e.currentTarget.blur(); } }} aria-label="Schnell-Eingabe" />
        {text && !compact && <button className="btn sm primary" onClick={submit} disabled={busy || !p.title}>Anlegen</button>}
      </div>
      {text.trim() && (
        <div className="pl-chips">
          <span className="seg pl-kind">
            <button type="button" className={effKind === 'task' ? 'on' : ''} onClick={() => setKind('task')}>Aufgabe</button>
            <button type="button" className={effKind === 'event' ? 'on' : ''} onClick={() => setKind('event')}>Termin</button>
          </span>
          {!p.date && defaults.date && <span className="pl-chip">{relDay(defaults.date)}</span>}
          {effKind === 'task' && defaults.hints?.map((h) => <span key={h} className="pl-chip">{h}</span>)}
          {p.chips.map(([k, label]) => <span key={k} className={`pl-chip ${k}`}>{label}</span>)}
          {!p.chips.length && !defaults.date && <span className="faint">ohne Datum</span>}
        </div>
      )}
    </div>
  );
}

// may be empty while a new number is typed; leaving it like that brings back the last one
function Interval({ value, onChange }) {
  const [typed, setTyped] = useState(null);
  const type = (text) => {
    setTyped(text);
    const n = Number(text);
    if (Number.isInteger(n) && n >= 1 && n <= 365) onChange(n);
  };
  return <input type="number" min={1} max={365} value={typed ?? value} onChange={(e) => type(e.target.value)} onBlur={() => setTyped(null)} style={{ width: 70 }} aria-label="Intervall" />;
}

function RepeatEditor({ value, onChange, anchor }) {
  const r = value || null;
  const set = (patch) => onChange({ ...(r || { every: 1, unit: 'week' }), ...patch });
  const unitLabel = { day: ['Tag', 'Tage'], week: ['Woche', 'Wochen'], month: ['Monat', 'Monate'], year: ['Jahr', 'Jahre'] };
  return (
    <div className="pl-repeat">
      <select value={r ? r.unit : ''} onChange={(e) => {
        const unit = e.target.value;
        if (!unit) return onChange(null);
        onChange({ every: r?.every || 1, unit, ...(unit === 'week' && anchor ? { days: [weekdayOf(anchor)] } : {}), ...(r?.from ? { from: r.from } : {}), ...(r?.until ? { until: r.until } : {}) });
      }} aria-label="Wiederholung">
        <option value="">Nicht wiederholen</option>
        <option value="day">Täglich / alle n Tage</option>
        <option value="week">Wöchentlich / alle n Wochen</option>
        <option value="month">Monatlich / alle n Monate</option>
        <option value="year">Jährlich</option>
      </select>
      {r && (
        <>
          <div className="row wrap" style={{ gap: 8 }}>
            <span className="faint">alle</span>
            <Interval value={r.every || 1} onChange={(every) => set({ every })} />
            <span className="faint">{unitLabel[r.unit][(r.every || 1) === 1 ? 0 : 1]}</span>
          </div>
          {r.unit === 'week' && (
            <div className="pl-wd">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => {
                const on = r.days?.includes(d);
                return <button key={d} type="button" className={on ? 'on' : ''} onClick={() => set({ days: on ? r.days.filter((x) => x !== d) : [...(r.days || []), d] })}>{WD_SHORT[d]}</button>;
              })}
            </div>
          )}
          <div className="row wrap" style={{ gap: 14 }}>
            <label className="check"><input type="checkbox" checked={r.from === 'done'} onChange={(e) => set({ from: e.target.checked ? 'done' : undefined })} /> ab Erledigung zählen</label>
            <label className="row" style={{ gap: 6 }}><span className="faint">bis</span><input type="date" value={r.until || ''} onChange={(e) => set({ until: e.target.value || undefined })} style={{ width: 'auto' }} /></label>
          </div>
        </>
      )}
    </div>
  );
}

function TaskDrawer({ id, lists, onClose, onChanged }) {
  const [t, setT] = useState(null);
  const [error, setError] = useState(null);
  const [sub, setSub] = useState('');
  const savedTitle = useRef('');
  const { state, change: save, forget, flush, load: get, remove: del } = useAutosave(`/api/planner/tasks/${id}`, {
    name: t?.title ? `Die Aufgabe „${t.title}“` : 'Die Aufgabe',
    onSaved: (saved, typed) => {
      savedTitle.current = saved.title;
      setT((x) => x && { ...x, ...saved, ...typed, title: x.title, notes: x.notes }); // the texts stay as they are typed
      onChanged();
    },
  });

  const { data: everybody } = useLoad('people', (signal) => api.get('/api/planner/people', signal).catch(() => []));

  const box = useRef(null);
  useLayer(onClose);
  useFocusInside(box);

  const load = () => get().then((x) => { savedTitle.current = x.title; setT(x); setError(null); }, (e) => (t ? toast(e.message, true) : setError(e)));
  useEffect(() => { load(); }, []);

  const change = (patch, wait = 0) => {
    setT((x) => ({ ...x, ...patch }));
    save(patch, wait);
  };
  const typeTitle = (title) => {
    if (title.trim()) return change({ title }, 600);
    setT((x) => ({ ...x, title }));
    forget('title');
  };
  const leaveTitle = () => {
    if (t.title.trim()) return flush();
    change({ title: savedTitle.current });
    toast('Eine Aufgabe braucht einen Titel', true);
  };

  const toggle = async (task, done) => {
    try {
      await flush();
      const res = await api.post(`/api/planner/tasks/${task.id}/done`, { done, due: task.due_date });
      if (task.id === id && done && t.repeat && res.due_date) toast(`Erledigt – wieder fällig ${relDay(res.due_date)}`);
      await load();
      onChanged();
    } catch (e) { toast(e.message, true); }
  };
  const addSub = async () => {
    const title = sub.trim();
    if (!title) return;
    setSub(''); // at once: a second Enter finds nothing to add again
    try { await api.post('/api/planner/tasks', { title, parent_id: id }); load(); onChanged(); } catch (e) { setSub((now) => now || title); toast(e.message, true); }
  };
  const remove = async () => {
    if (!window.confirm(`„${t.title}“ löschen?`)) return;
    try {
      await del();
      onChanged();
      onClose();
    } catch (e) { toast(e.message, true); }
  };

  const linked = ['letter', 'trip', 'journal'].includes(t?.link_type);
  // somebody who has lost the planner since then stays in the list, so that the box can be cleared
  const who = [...(everybody || []), ...(t?.people || []).filter((p) => !everybody?.some((x) => x.id === p.id))];

  return (
    <>
      <div className="pl-scrim" onClick={onClose} />
      <aside ref={box} className="pl-drawer" role="dialog" aria-modal="true" aria-label="Aufgabe" tabIndex={-1}>
        {error ? <LoadError error={error} onRetry={load}><button className="btn sm" onClick={onClose}>Schließen</button></LoadError> : !t ? <Skeleton lines={5} className="pad" /> : (
          <>
            <div className="pl-drawer-head">
              <Check0 done={!!t.done_at} priority={t.priority} onClick={() => toggle(t, !t.done_at)} />
              <textarea className="pl-title-input" rows={1} value={t.title} onChange={(e) => typeTitle(e.target.value.replace(/\n/g, ' '))} onBlur={leaveTitle} aria-label="Titel" />
              <button className="btn icon ghost" onClick={onClose} aria-label="Schließen"><X size={18} /></button>
            </div>
            <div className="pl-drawer-body">
              <div className="pl-form">
                <label className="field"><span>Liste</span>
                  <select value={t.list_id} onChange={(e) => change({ list_id: Number(e.target.value) })} disabled={!!t.parent_id}>
                    {lists.filter((l) => !l.archived || l.id === t.list_id).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                </label>
                <div className="pl-2">
                  <label className="field"><span>Fällig am</span>
                    <input type="date" value={t.due_date || ''} onChange={(e) => change({ due_date: e.target.value || null, ...(e.target.value ? {} : { repeat: null, due_time: null }) })} />
                  </label>
                  <label className="field"><span>Uhrzeit</span>
                    <input type="time" value={t.due_time || ''} disabled={!t.due_date} onChange={(e) => change({ due_time: e.target.value || null })} />
                  </label>
                </div>
                {t.due_date && (
                  <div className="field" role="group" aria-label="Wiederholen"><span>Wiederholen</span>
                    <RepeatEditor value={t.repeat} anchor={t.due_date} onChange={(repeat) => change({ repeat }, 400)} />
                  </div>
                )}
                <div className="field" role="group" aria-label="Priorität"><span>Priorität</span>
                  <span className="seg pl-prio">
                    {PRIORITIES.map(([v, label, color]) => (
                      <button key={v} type="button" className={(t.priority || 0) === v ? 'on' : ''} onClick={() => change({ priority: v })}>
                        {color && <i style={{ background: color }} />}{label}
                      </button>
                    ))}
                  </span>
                </div>
                {t.due_date && (
                  <label className="field"><span>Erinnerung</span>
                    <select value={t.remind ?? ''} onChange={(e) => change({ remind: e.target.value === '' ? null : Number(e.target.value) })}>
                      {REMIND_OPTIONS.map(([v, l]) => <option key={l} value={v}>{l}</option>)}
                    </select>
                    {t.remind != null && !t.due_time && <span className="hint">Ohne Uhrzeit gilt 9:00 Uhr.</span>}
                  </label>
                )}
                {!t.parent_id && canEdit('planner') && <TagPicker chosen={t.tags} onChange={(tags) => change({ tags })} />}
                {!t.parent_id && !canEdit('planner') && t.tags.length > 0 && <div className="tg-hits">{t.tags.map((g) => <Tag key={g.id} tag={g} />)}</div>}
                {!t.parent_id && !linked && !t.owner && (
                  <div>
                    <PickList label="Zugewiesen an" items={who.map((p) => ({ id: p.id, label: p.me ? `${p.name} (ich)` : p.name }))} chosen={t.people.map((p) => p.id)}
                      onChange={(ids) => change({ people: ids.map((x) => who.find((p) => p.id === x)).filter(Boolean).map(({ id: person, name }) => ({ id: person, name })) }, 1500)} />
                    <p className="hint pl-assign-hint">
                      {t.people.length ? 'Nur diese Personen werden erinnert. Wer neu dazukommt, bekommt eine Meldung.' : 'Ohne Auswahl gilt die Aufgabe für alle.'}
                      {who.length === 1 && isAdmin() && <> Weitere Personen brauchen ein eigenes Konto, das legst du unter <Link to="/settings/users">Einstellungen → Benutzer</Link> an.</>}
                    </p>
                  </div>
                )}
                {t.owner && <p className="hint">{`Private Aufgabe von ${t.owner}, zugewiesen an ${t.people.map((p) => p.name).join(', ')}. Löschen und anderen zuweisen kann sie nur ${t.owner}.`}</p>}
                {!t.parent_id && !t.owner && (
                  <label className="check" title={linked ? 'Aufgaben zu Briefen, Reisen und Tagebuch sieht immer nur, wer sie angelegt hat' : undefined}>
                    <input type="checkbox" checked={!!t.private} disabled={t.private && linked} onChange={(e) => change({ private: e.target.checked })} />
                    {`Nur für mich${t.people.length ? ' und die Zugewiesenen' : ''} sichtbar`}
                  </label>
                )}
                <label className="field"><span>Notizen</span>
                  <textarea value={t.notes || ''} onChange={(e) => change({ notes: e.target.value }, 800)} onBlur={flush} placeholder="Details, Links, Nummern …" rows={4} />
                </label>
              </div>

              {!t.parent_id && (
                <section className="pl-subs">
                  <h3>Unteraufgaben {t.subtasks.length > 0 && <span className="faint">{t.subtasks.filter((s) => s.done_at).length}/{t.subtasks.length}</span>}</h3>
                  {t.subtasks.map((s) => (
                    <div key={s.id} className={`pl-sub ${s.done_at ? 'done' : ''}`}>
                      <Check0 small done={!!s.done_at} onClick={() => toggle(s, !s.done_at)} />
                      <span>{s.title}</span>
                      <button className="btn sm icon ghost" onClick={() => api.del(`/api/planner/tasks/${s.id}`).then(() => { load(); onChanged(); }).catch((e) => toast(e.message, true))} aria-label="Unteraufgabe löschen"><X size={14} /></button>
                    </div>
                  ))}
                  <div className="pl-sub add">
                    <Plus size={14} className="faint" />
                    <input aria-label="Neue Unteraufgabe" value={sub} onChange={(e) => setSub(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addSub()} placeholder="Unteraufgabe hinzufügen" />
                  </div>
                </section>
              )}

              {t.link?.url && (
                <Link to={t.link.url} className="pl-link" onClick={onClose}><Link2 size={15} /> {t.link.title || 'Verknüpfter Eintrag'}</Link>
              )}

              {t.history?.length > 0 && (
                <section className="pl-history">
                  <h3>Zuletzt erledigt</h3>
                  {t.history.slice(0, 8).map((h) => (
                    <div key={h.done_at} className="row"><Check size={13} className="faint" /> <span>{h.due_date ? fmtDay(h.due_date) : '–'}</span><span className="faint">erledigt {new Date(h.done_at).toLocaleDateString('de-DE')}</span></div>
                  ))}
                </section>
              )}
            </div>
            <div className="pl-drawer-foot">
              <span className="faint">Angelegt {new Date(t.created_at).toLocaleDateString('de-DE')}</span>
              <SaveState state={state} />
              <div className="spacer" />
              {!t.owner && <button className="btn danger" onClick={remove}><Trash2 size={15} /> Löschen</button>}
            </div>
          </>
        )}
      </aside>
    </>
  );
}

function EventModal({ id, date, preset, onClose, onChanged }) {
  const [e, setE] = useState(null);
  const [busy, setBusy] = useState(false);
  const { data: people } = useLoad('people', (signal) => api.get('/api/planner/people', signal).catch(() => []));
  useEffect(() => {
    if (id) api.get(`/api/planner/events/${id}`).then(setE).catch((err) => { toast(err.message, true); onClose(); });
    else setE({ title: '', start_date: date || todayIso(), start_time: '', end_date: '', end_time: '', location: '', notes: '', color: '', repeat: null, remind: null, private: false, people: [], mayEdit: true, ...preset });
  // only a different event starts over; onClose is a new function on every render
  }, [id, date]);
  if (!e) return null;
  const set = (patch) => setE((x) => ({ ...x, ...patch }));
  const allDay = !e.start_time;
  const chosen = e.people || [];
  const showPeople = people?.length > 1 || chosen.length > 0;
  const mayEdit = e.mayEdit && canEdit('planner');

  const save = async () => {
    if (busy || !mayEdit) return;
    setBusy(true);
    try {
      if (id) await api.put(`/api/planner/events/${id}`, e); else await api.post('/api/planner/events', e);
      onChanged();
      onClose();
    } catch (err) { toast(err.message, true); } finally { setBusy(false); }
  };
  const remove = async (only) => {
    try {
      await api.del(`/api/planner/events/${id}${only ? `?date=${date}` : ''}`);
      onChanged();
      onClose();
    } catch (err) { toast(err.message, true); }
  };

  return (
    <Modal title={!id ? 'Neuer Termin' : mayEdit ? 'Termin bearbeiten' : 'Termin'} onClose={onClose} className={mayEdit ? '' : 'readonly'} footer={!mayEdit ? (
      <><span className="hint">{canEdit('planner') ? `Diesen Termin kann nur ${e.owner || 'die Person'} ändern.` : 'Du kannst Termine nur ansehen.'}</span><div className="spacer" /><button className="btn" onClick={onClose}>Schließen</button></>
    ) : (
      <>
        {id && (e.repeat
          ? <><button className="btn danger" onClick={() => remove(true)}>Nur am {fmtDay(date)} löschen</button><button className="btn danger" onClick={() => window.confirm('Die ganze Serie löschen?') && remove(false)}>Serie löschen</button></>
          : <button className="btn danger" onClick={() => window.confirm(`„${e.title}“ löschen?`) && remove(false)}><Trash2 size={15} /> Löschen</button>)}
        <div className="spacer" />
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={save} disabled={busy || !e.title.trim()}>Speichern</button>
      </>
    )}>
      <fieldset className="pl-form" disabled={!mayEdit}>
        <label className="field"><span>Titel</span><input value={e.title} onChange={(x) => set({ title: x.target.value })} autoFocus={!id} onKeyDown={(x) => x.key === 'Enter' && save()} /></label>
        <label className="check"><input type="checkbox" checked={allDay} onChange={(x) => set(x.target.checked ? { start_time: '', end_time: '' } : { start_time: '09:00', end_time: '10:00' })} /> Ganztägig</label>
        <div className="pl-2">
          <label className="field"><span>Beginn</span><input type="date" value={e.start_date} onChange={(x) => set({ start_date: x.target.value })} /></label>
          {!allDay && <label className="field"><span>Uhrzeit</span><input type="time" value={e.start_time || ''} onChange={(x) => set({ start_time: x.target.value })} /></label>}
        </div>
        <div className="pl-2">
          <label className="field"><span>Ende {allDay ? '(mehrtägig)' : ''}</span><input type="date" value={e.end_date || ''} min={e.start_date} onChange={(x) => set({ end_date: x.target.value })} /></label>
          {!allDay && <label className="field"><span>Uhrzeit</span><input type="time" value={e.end_time || ''} onChange={(x) => set({ end_time: x.target.value })} /></label>}
        </div>
        <label className="field"><span>Ort</span><input value={e.location || ''} onChange={(x) => set({ location: x.target.value })} placeholder="optional" /></label>
        <div className="field" role="group" aria-label="Wiederholen"><span>Wiederholen</span><RepeatEditor value={e.repeat} anchor={e.start_date} onChange={(repeat) => set({ repeat })} /></div>
        <div className="pl-2">
          <label className="field"><span>Erinnerung</span>
            <select value={e.remind ?? ''} onChange={(x) => set({ remind: x.target.value === '' ? null : Number(x.target.value) })}>
              {REMIND_OPTIONS.map(([v, l]) => <option key={l} value={v}>{l}</option>)}
            </select>
          </label>
          <div className="field" role="group" aria-label="Farbe"><span>Farbe</span>
            <span className="pl-swatches">
              {EVENT_COLORS.map((c) => <button key={c} type="button" className={(e.color || EVENT_COLORS[0]) === c ? 'on' : ''} style={{ background: c }} onClick={() => set({ color: c })} aria-label={c} />)}
            </span>
          </div>
        </div>
        {showPeople && (
          <PickList label="Zugewiesen an" items={(people || []).map((p) => ({ id: p.id, label: p.me ? `${p.name} (ich)` : p.name }))} chosen={chosen} onChange={(ids) => set({ people: ids })} />
        )}
        {showPeople && <p className="hint pl-people-hint">{chosen.length ? 'Nur diese Personen werden erinnert. Wer neu dazukommt, bekommt eine Meldung. Beides kann jeder unter Einstellungen → Meldungen ausschalten.' : 'Ohne Auswahl gilt der Termin für alle.'}</p>}
        <label className="check"><input type="checkbox" checked={!!e.private} onChange={(x) => set({ private: x.target.checked })} /> {`Nur für ${mayEdit || !e.owner ? 'mich' : e.owner}${chosen.length ? ' und die Zugewiesenen' : ''} sichtbar`}</label>
        <label className="field"><span>Notizen</span><textarea value={e.notes || ''} onChange={(x) => set({ notes: x.target.value })} rows={3} /></label>
      </fieldset>
    </Modal>
  );
}

function ForeignModal({ it, onClose }) {
  const last = it.end_date && it.end_date !== it.date ? it.end_date : null;
  const when = [fmtDay(it.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), it.time && `${it.time} Uhr`].filter(Boolean).join(', ');
  const until = [last && fmtDay(last, { weekday: 'long', day: 'numeric', month: 'long' }), it.end_time && `${it.end_time} Uhr`].filter(Boolean).join(', ');
  return (
    <Modal title={it.title} onClose={onClose} asks={false} footer={<><span className="hint">Ändern kannst du ihn nur im Kalender „{it.calendar}“.</span><div className="spacer" /><button className="btn" onClick={onClose}>Schließen</button></>}>
      <dl className="pl-facts">
        <dt>Wann</dt><dd>{when}{until && ` bis ${until}`}</dd>
        {it.repeat && <><dt>Wiederholt</dt><dd>ja</dd></>}
        {it.sub && it.sub !== it.calendar && <><dt>Ort</dt><dd>{it.sub}</dd></>}
        <dt>Kalender</dt><dd><i className="pl-dot" style={{ background: it.color }} /> {it.calendar}</dd>
        {it.notes && <><dt>Notizen</dt><dd className="pl-notes">{it.notes}</dd></>}
      </dl>
    </Modal>
  );
}

function ListModal({ list, onClose, onChanged }) {
  const [l, setL] = useState(list || { name: '', color: LIST_COLORS[1], kind: 'tasks' });
  const [busy, once] = useBusy();
  const save = once(async () => {
    try {
      if (list?.id) await api.put(`/api/planner/lists/${list.id}`, l); else await api.post('/api/planner/lists', l);
      onChanged(); onClose();
    } catch (e) { toast(e.message, true); }
  });
  const remove = async () => {
    const inside = [list.open && counted(list.open, 'offenen Aufgabe', 'offenen Aufgaben'), list.done && counted(list.done, 'erledigten Aufgabe', 'erledigten Aufgaben')].filter(Boolean).join(' und ');
    if (!window.confirm(`Liste „${list.name}“${inside && ` mit ${inside}`} endgültig löschen?`)) return;
    try { await api.del(`/api/planner/lists/${list.id}`); onChanged(); onClose(); } catch (e) { toast(e.message, true); }
  };
  return (
    <Modal title={list?.id ? 'Liste bearbeiten' : 'Neue Liste'} onClose={onClose} footer={(
      <>
        {list?.id && <button className="btn danger" onClick={remove}><Trash2 size={15} /> Löschen</button>}
        <div className="spacer" />
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={save} disabled={busy || !l.name.trim()}>Speichern</button>
      </>
    )}>
      <div className="pl-form">
        <label className="field"><span>Name</span><input value={l.name} onChange={(e) => setL({ ...l, name: e.target.value })} autoFocus onKeyDown={(e) => e.key === 'Enter' && save()} /></label>
        <div className="field" role="group" aria-label="Farbe"><span>Farbe</span>
          <span className="pl-swatches">{LIST_COLORS.map((c) => <button key={c} type="button" className={l.color === c ? 'on' : ''} style={{ background: c }} onClick={() => setL({ ...l, color: c })} aria-label={c} />)}</span>
        </div>
        {list?.id && <label className="check"><input type="checkbox" checked={!!l.archived} onChange={(e) => setL({ ...l, archived: e.target.checked })} /> Archiviert (in der Übersicht ausblenden)</label>}
      </div>
    </Modal>
  );
}

function Item({ it, onTask, onEvent, onForeign, onToggle, onCheck, dragging, setDragging, compact }) {
  const navigate = useNavigate();
  if (it.source === 'waste') {
    return (
      <button type="button" className={`pl-item waste ${it.done ? 'done' : ''}`} onClick={() => onCheck(it)} title={it.done ? 'Rausgestellt – nochmal tippen zum Zurücknehmen' : 'Als rausgestellt abhaken'}>
        <i className="pl-bin" style={{ background: it.color || '#78716c' }} />
        <span>{it.title}</span>
        {it.done && <Check size={13} className="pl-ok" />}
      </button>
    );
  }
  if (it.kind === 'task') {
    const canDrag = !it.projected && !it.logged && !compact;
    const late = !it.done && !it.projected && it.date && it.date < todayIso();
    return (
      <div className={`pl-item task ${it.done ? 'done' : ''} ${late ? 'late' : ''} ${it.projected ? 'projected' : ''} ${dragging === it.id ? 'drag' : ''}`}
        draggable={canDrag} onDragStart={(e) => { e.dataTransfer.setData('text/plain', `task:${it.id}`); e.dataTransfer.effectAllowed = 'move'; setDragging?.(it.id); }}
        onDragEnd={() => setDragging?.(null)} role="button" {...opens(() => onTask(it.id))}>
        <Check0 small done={it.done} priority={it.priority} disabled={it.projected || it.logged} onClick={() => onToggle(it)} />
        <span className="pl-item-text">
          <span className="pl-item-title"><span className="strike">{it.title}</span></span>
          {!compact && (it.time || it.repeat || it.sub || it.people?.length > 0) && (
            <span className="pl-item-meta">
              {it.time && <><Clock size={11} />{it.time}</>}
              {it.repeat && <Repeat size={11} />}
              {it.sub && <span>{it.color && <i className="pl-dot" style={{ background: it.color }} />}{it.sub}</span>}
              {it.people?.length > 0 && <span><Users size={11} />{it.people.join(', ')}</span>}
            </span>
          )}
        </span>
      </div>
    );
  }
  if (it.kind === 'event') {
    return (
      <button type="button" className={`pl-item event ${it.end_date ? 'span' : ''}`} style={{ '--c': it.color || 'var(--accent)' }} onClick={() => onEvent(it.id, it.date)}>
        <span className="pl-item-text">
          <span className="pl-item-title">{it.time && <><b>{it.time}</b> </>}{it.title}</span>
          {!compact && (it.sub || it.end_time || it.people?.length > 0) && <span className="pl-item-meta">{it.end_time && <>bis {it.end_time}</>}{it.sub && <span><MapPin size={11} />{it.sub}</span>}{it.people?.length > 0 && <span><Users size={11} />{it.people.join(', ')}</span>}</span>}
        </span>
        {it.private && !compact && <Lock size={12} className="faint" aria-label="Privat" />}
        {it.repeat && !compact && <Repeat size={12} className="faint" />}
      </button>
    );
  }
  return (
    <button type="button" className={`pl-item layer ${it.source} ${it.end_date ? 'span' : ''}`} style={{ '--c': it.color }} onClick={() => (it.source === 'calendar' ? onForeign(it) : it.url && navigate(it.url))} title={[it.title, it.sub].filter(Boolean).join(' · ')}>
      <span className="pl-item-text">
        <span className="pl-item-title">{it.time && <><b>{it.time}</b> </>}{it.title}</span>
        {!compact && it.sub && <span className="pl-item-meta">{it.sub}</span>}
      </span>
    </button>
  );
}

function WeekBoard({ anchor, items, tasks, lists, overdue, mobile, actions, reload }) {
  const start = weekStart(anchor);
  const today = todayIso();
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const [dragging, setDragging] = useState(null);
  const [over, setOver] = useState(null);
  const [adding, setAdding] = useState(null);
  const [showPast, setShowPast] = useState(false);
  const undated = tasks.filter((t) => !t.parent_id && !t.done_at && !t.due_date);

  const drop = async (e, date) => {
    e.preventDefault();
    setOver(null);
    const [type, id] = (e.dataTransfer.getData('text/plain') || '').split(':');
    if (type !== 'task') return;
    try { await api.put(`/api/planner/tasks/${id}`, { due_date: date }); reload(); } catch (err) { toast(err.message, true); }
  };
  const dropProps = (key, date) => ({
    onDragOver: (e) => { if (dragging) { e.preventDefault(); setOver(key); } },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver((o) => (o === key ? null : o)); },
    onDrop: (e) => drop(e, date),
  });
  const visibleDays = mobile && !showPast && days.includes(today) ? days.filter((d) => d >= today) : days;
  const sideOverdue = overdue.filter((t) => !visibleDays.includes(t.due_date));

  const side = (
    <div className={`pl-col pl-side ${over === 'none' ? 'over' : ''}`} {...dropProps('none', null)}>
      {sideOverdue.length > 0 && (
        <>
          <h4 className="pl-col-title err">Überfällig <span>{sideOverdue.length}</span></h4>
          {sideOverdue.map((t) => (
            <Item key={t.id} it={{ key: `o${t.id}`, kind: 'task', id: t.id, title: t.title, priority: t.priority, time: t.due_time, repeat: !!t.repeat, sub: relDay(t.due_date), color: t.list?.color }}
              {...actions} dragging={dragging} setDragging={setDragging} />
          ))}
        </>
      )}
      <h4 className="pl-col-title">Ohne Datum <span>{undated.length}</span></h4>
      {undated.map((t) => (
        <Item key={t.id} it={{ key: `u${t.id}`, kind: 'task', id: t.id, title: t.title, priority: t.priority, color: lists.find((l) => l.id === t.list_id)?.color, sub: lists.find((l) => l.id === t.list_id)?.name }}
          {...actions} dragging={dragging} setDragging={setDragging} />
      ))}
      {!undated.length && <p className="pl-hint">Aufgaben ohne Datum landen hier.</p>}
      {!mobile && <p className="pl-hint">Ziehen auf einen Tag plant eine Aufgabe ein, zurück hierher nimmt das Datum weg.</p>}
      {adding === 'none' ? <QuickAdd compact lists={lists} autoFocus onCreated={() => { reload(); }} placeholder="Aufgabe ohne Datum" />
        : <button className="pl-add" onClick={() => setAdding('none')}><Plus size={13} /> hinzufügen</button>}
    </div>
  );

  return (
    <div className="pl-week"><div className={`pl-board ${dragging ? 'dragging' : ''}`}>
      {!mobile && side}
      {mobile && days.includes(today) && !showPast && days[0] < today && (
        <button className="btn sm ghost pl-past" onClick={() => setShowPast(true)}>Vergangene Tage dieser Woche zeigen</button>
      )}
      {visibleDays.map((d) => {
        const { holidays, rest } = dayItems(items, d);
        const wd = weekdayOf(d);
        return (
          <MotionList key={d} className={`pl-col pl-day ${d === today ? 'today' : ''} ${d < today ? 'past' : ''} ${wd === 0 || wd === 6 ? 'we' : ''} ${over === d ? 'over' : ''}`} {...dropProps(d, d)}>
            <div className="pl-day-head">
              <span>{mobile ? `${WD_LONG[wd]}${d === today ? ' · Heute' : ''}` : WD_SHORT[wd]}</span>
              <b>{Number(d.slice(8))}{mobile && <small>.{Number(d.slice(5, 7))}.</small>}</b>
            </div>
            {holidays.map((h) => <div key={h.key} className="pl-holiday">{h.title}</div>)}
            {rest.map((it) => <Item key={it.key} it={it} {...actions} dragging={dragging} setDragging={setDragging} />)}
            {adding === d
              ? <QuickAdd compact lists={lists} autoFocus defaults={{ date: d }} onCreated={reload} placeholder="Aufgabe, z. B. „Arzt 9 Uhr“" />
              : <button className="pl-add" onClick={() => setAdding(d)}><Plus size={13} /> hinzufügen</button>}
          </MotionList>
        );
      })}
      {mobile && side}
    </div></div>
  );
}

function MonthGrid({ anchor, items, onPick, actions }) {
  const first = monthStart(anchor);
  const start = weekStart(first);
  const month = first.slice(0, 7);
  const today = todayIso();
  const weeks = Math.ceil((diffDays(start, first) + new Date(+first.slice(0, 4), +first.slice(5, 7), 0).getDate()) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i));
  return (
    <div className="pl-month">
      {[1, 2, 3, 4, 5, 6, 0].map((d) => <div key={d} className="pl-month-wd">{WD_SHORT[d]}</div>)}
      {days.map((d) => {
        const { holidays, rest } = dayItems(items, d);
        const shown = rest.slice(0, 4);
        const wd = weekdayOf(d);
        return (
          <div key={d} className={`pl-mday ${d.slice(0, 7) !== month ? 'out' : ''} ${d === today ? 'today' : ''} ${wd === 0 || wd === 6 ? 'we' : ''}`} role="button" {...opens(() => onPick(d))}>
            <div className="pl-mday-head">
              <b className={holidays.length ? 'hol' : ''}>{Number(d.slice(8))}</b>
              {holidays[0] && <span className="pl-mday-hol">{holidays[0].title}</span>}
            </div>
            {shown.map((it) => (
              <div key={it.key} className={`pl-mchip ${it.kind} ${it.done ? 'done' : ''} ${it.projected ? 'projected' : ''}`} style={{ '--c': it.color || 'var(--accent)' }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (it.kind === 'task') actions.onTask(it.id);
                  else if (it.kind === 'event') actions.onEvent(it.id, it.date);
                  else if (it.source === 'waste') actions.onCheck(it);
                  else if (it.source === 'calendar') actions.onForeign(it);
                  else onPick(d);
                }}>
                {it.source === 'waste' ? <i className="pl-bin sm" style={{ background: it.color }} /> : it.kind === 'task' ? <span className={`pl-mcheck ${it.done ? 'done' : ''}`} /> : <i className="pl-dot" />}
                <span>{it.time && <b>{it.time} </b>}{it.title}</span>
              </div>
            ))}
            {rest.length > shown.length && <div className="pl-more">+{rest.length - shown.length} weitere</div>}
          </div>
        );
      })}
    </div>
  );
}

const FILTERS = [
  ['open', 'Alle', () => true],
  ['today', 'Heute & überfällig', (t) => t.due_date && t.due_date <= todayIso()],
  ['planned', 'Geplant', (t) => t.due_date],
  ['undated', 'Ohne Datum', (t) => !t.due_date],
];
const byDate = (a, b) => a.due_date.localeCompare(b.due_date) || (a.due_time || '99').localeCompare(b.due_time || '99') || (b.priority || 0) - (a.priority || 0);
const bySort = (a, b) => a.sort - b.sort || a.id - b.id;
const DONE_STEP = 60; // enough to fill any screen, the rest follows while scrolling
const LONG_DAY = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };

function ColumnMenu({ name, children }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useLayer(() => setOpen(false), '', open);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, [open]);
  return (
    <div className="pl-kmenu-wrap edit-only" ref={box}>
      <button className="btn sm icon ghost" onClick={() => setOpen((x) => !x)} aria-label={`Menü für ${name}`} aria-expanded={open}><EllipsisVertical size={17} /></button>
      {open && <div className="pl-kmenu" onClick={() => setOpen(false)}>{children}</div>}
    </div>
  );
}

function TaskCard({ t, list, subs, mark, actions, ...drag }) {
  const done = !!t.done_at;
  const late = !done && t.due_date && t.due_date < todayIso();
  const day = done ? isoOf(new Date(t.done_at)) : t.due_date;
  const DayIcon = done ? Check : late ? Hourglass : CalendarDays;
  const time = !done && t.due_time && Math.abs(diffDays(todayIso(), t.due_date)) <= 2 ? ` ${t.due_time}` : '';
  const subsDone = subs.filter((x) => x.done_at).length;
  const secret = t.owner ? `Private Aufgabe von ${t.owner}` : `Nur für mich${t.people.length ? ' und die Zugewiesenen' : ''} sichtbar`;
  return (
    <div className={`pl-kcard ${done ? 'done' : ''} ${mark}`} data-id={t.id} role="button" {...opens(() => actions.onTask(t.id))} {...drag}>
      <div className="pl-kcard-top">
        <span className="pl-knum">#{t.id}</span>
        {day && (
          <span className={`pl-kdue ${late ? 'late' : ''}`} title={`${done ? 'Erledigt' : 'Fällig'} am ${fmtDay(day, LONG_DAY)}${!done && t.due_time ? `, ${t.due_time} Uhr` : ''}`}>
            <DayIcon size={12} />{dueIn(day)}{time}
          </span>
        )}
      </div>
      <div className="pl-kcard-title">
        <Check0 small done={done} priority={t.priority} onClick={() => actions.onToggle({ id: t.id, repeat: !!t.repeat, done, due_date: t.due_date, title: t.title })} />
        <span><span className="strike">{t.title}</span></span>
      </div>
      {(list || t.tags.length > 0 || t.people.length > 0 || t.notes || subs.length > 0 || t.repeat || t.remind != null || t.link || t.private) && (
        <div className="pl-kcard-meta">
          {t.tags.map((g) => <Tag key={g.id} tag={g} />)}
          {list && <span><i className="pl-dot" style={{ background: list.color || 'var(--muted)' }} />{list.name}</span>}
          {t.notes && <span title={t.notes.slice(0, 300)} role="img" aria-label="Hat Notizen"><AlignLeft size={13} /></span>}
          {subs.length > 0 && <span title={`${subsDone} von ${counted(subs.length, 'Unteraufgabe', 'Unteraufgaben')} erledigt`}><ListChecks size={13} />{subsDone}/{subs.length}</span>}
          {t.repeat && <span title="Wiederholt sich"><Repeat size={13} />{repeatLabel(t.repeat)}</span>}
          {t.remind != null && <span title={`Erinnerung: ${remindLabel(t.remind)}`} role="img" aria-label={`Erinnerung: ${remindLabel(t.remind)}`}><Bell size={13} /></span>}
          {t.link && <span title="Verknüpft"><Link2 size={13} /><em>{t.link.title || 'verknüpft'}</em></span>}
          {t.private && <span title={secret} role="img" aria-label={secret}><Lock size={13} /></span>}
          {t.people.length > 0 && <Avatars people={t.people} />}
        </div>
      )}
    </div>
  );
}

/**
 * Holding a card and then moving the finger, because browsers hardly offer drag and drop for touch. `on` gets
 * start(id), over(column element, y) and end(dropped).
 */
function useTouchDrag(board, enabled, on) {
  const now = useRef(on);
  now.current = on;
  useEffect(() => {
    const box = board.current;
    if (!box || !enabled) return undefined;
    let hold = 0;
    let frame = 0;
    let from = null; // { card, x, y }
    let ghost = null;
    let at = null;
    const stop = (dropped) => {
      clearTimeout(hold);
      cancelAnimationFrame(frame);
      from = null;
      if (!ghost) return;
      ghost.remove();
      ghost = null;
      box.classList.remove('touching');
      now.current.end(dropped);
    };
    const columnAt = () => [...box.querySelectorAll('.pl-kcol')].find((c) => { const r = c.getBoundingClientRect(); return at.x >= r.left && at.x <= r.right; });
    const tick = () => {
      const edge = 44;
      const pull = (v, lo, hi) => (v < lo + edge ? -1 : v > hi - edge ? 1 : 0) * 9;
      const view = box.getBoundingClientRect();
      box.scrollLeft += pull(at.x, view.left, view.right);
      const col = columnAt();
      const cards = col?.querySelector('.pl-kcards');
      if (cards) { const r = cards.getBoundingClientRect(); cards.scrollTop += pull(at.y, r.top, r.bottom); }
      now.current.over(col, at.y);
      frame = requestAnimationFrame(tick);
    };
    const lift = () => {
      const { card, x, y } = from;
      if (!card.isConnected) return;
      const r = card.getBoundingClientRect();
      at = { x, y };
      ghost = card.cloneNode(true);
      ghost.removeAttribute('data-id');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.classList.add('ghost');
      Object.assign(ghost.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px` });
      board.current.parentElement.appendChild(ghost);
      box.classList.add('touching');
      navigator.vibrate?.(15);
      now.current.start(Number(card.dataset.id));
      tick();
    };
    const down = (e) => {
      stop(false);
      const card = e.touches.length === 1 && !e.target.closest('.pl-check') && e.target.closest('.pl-kcard:not(.is-leaving)');
      if (!card) return;
      from = { card, x: e.touches[0].clientX, y: e.touches[0].clientY };
      hold = setTimeout(lift, 350);
    };
    const go = (e) => {
      if (!from) return;
      const { clientX: x, clientY: y } = e.touches[0];
      if (!ghost) { if (Math.hypot(x - from.x, y - from.y) > 8) stop(false); return; }
      e.preventDefault(); // otherwise the page would scroll along
      at = { x, y };
      ghost.style.transform = `translate(${x - from.x}px, ${y - from.y}px) rotate(1.5deg)`;
    };
    const up = (e) => {
      if (ghost) e.preventDefault(); // no click afterwards, it would open the task
      stop(e.type === 'touchend');
    };
    const menu = (e) => { if (from || ghost) e.preventDefault(); };
    box.addEventListener('touchstart', down, { passive: true });
    box.addEventListener('touchmove', go, { passive: false });
    box.addEventListener('touchend', up, { passive: false });
    box.addEventListener('touchcancel', up);
    box.addEventListener('contextmenu', menu);
    return () => {
      stop(false);
      box.removeEventListener('touchstart', down);
      box.removeEventListener('touchmove', go);
      box.removeEventListener('touchend', up);
      box.removeEventListener('touchcancel', up);
      box.removeEventListener('contextmenu', menu);
    };
  }, [board, enabled]);
}

function TaskBoard({ tasks, lists, actions, reload, setTasks, onEditList }) {
  const [filter, setFilter] = useState('open');
  const [person, setPerson] = useState(''); // '', 'me', 'none' or an id
  const [tag, setTag] = useState('');
  const [editTags, setEditTags] = useState(false);
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null); // { col: list id or 'done', before: task id or null for the end }
  const [adding, setAdding] = useState(null);
  const [doneShown, setDoneShown] = useState(DONE_STEP);
  const board = useRef(null);
  const mayEdit = canEdit('planner');
  const touch = useMedia('(hover: none)');
  const columns = lists.filter((l) => !l.archived);
  const archived = lists.filter((l) => l.archived);
  const me = currentUser()?.id;
  const all = tasks.filter((t) => !t.parent_id);
  const unique = (list) => [...new Map(list.map((x) => [x.id, x])).values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const tags = unique(all.flatMap((t) => t.tags));
  const others = unique(all.flatMap((t) => t.people)).filter((p) => p.id !== me);
  // the last task with it may be gone while it is still chosen
  const onlyTag = tags.find((g) => g.id === Number(tag));
  const onlyPerson = person === 'me' ? { id: me, name: 'mir' } : others.find((p) => p.id === Number(person));
  const top = all.filter((t) => (!onlyTag || t.tags.some((g) => g.id === onlyTag.id))
    && (person === 'none' ? !t.people.length : !onlyPerson || t.people.some((p) => p.id === onlyPerson.id)));
  const plain = filter === 'open' && !onlyTag && !onlyPerson && person !== 'none';
  const open = top.filter((t) => !t.done_at && columns.some((l) => l.id === t.list_id));
  const done = top.filter((t) => t.done_at).sort((a, b) => b.done_at - a.done_at);
  const dated = filter === 'today' || filter === 'planned';
  const inList = (id, from = open) => from.filter((t) => t.list_id === id && !t.done_at).sort(bySort);

  const move = async (task, col, before) => {
    if (col === 'done') {
      if (!task.done_at) await actions.onToggle({ id: task.id, repeat: !!task.repeat, done: false, due_date: task.due_date, title: task.title });
      return;
    }
    const moved = task.list_id !== col || !!task.done_at;
    const old = inList(col, all).map((t) => t.id);
    const ids = old.filter((id) => id !== task.id);
    ids.splice(before ? ids.indexOf(before) : ids.length, 0, task.id);
    if (!moved && (!plain || ids.join() === old.join())) return;
    setTasks((all) => all.map((t) => (ids.includes(t.id) ? { ...t, sort: ids.indexOf(t.id), ...(t.id === task.id ? { list_id: col, done_at: null } : {}) } : t)));
    try {
      if (moved) await api.put(`/api/planner/tasks/${task.id}`, { list_id: col, ...(task.done_at ? { done: false } : {}) });
      await api.put('/api/planner/tasks-order', { ids });
    } catch (e) { toast(e.message, true); }
    reload();
  };

  const target = (box, y, col) => {
    if (col === 'done' || !plain) return null;
    for (const el of box.querySelectorAll('.pl-kcard:not(.is-leaving)')) {
      const id = Number(el.dataset.id);
      const r = el.getBoundingClientRect();
      if (id !== drag && y < r.top + r.height / 2) return id;
    }
    return null;
  };
  const hover = (box, y) => {
    const col = box && (Number(box.dataset.col) || box.dataset.col);
    const next = col ? { col, before: target(box, y, col) } : null;
    setOver((o) => (o?.col === next?.col && o?.before === next?.before ? o : next));
  };
  // called on the drop itself: the card leaves its column at once, and a removed element gets no dragend
  const finish = (to) => {
    const task = top.find((t) => t.id === drag);
    setDrag(null);
    setOver(null);
    if (task && to) move(task, to.col, to.before);
  };
  useTouchDrag(board, mayEdit && touch, { start: setDrag, over: hover, end: (dropped) => finish(dropped && over) });
  const dropProps = (col) => ({
    'data-col': col,
    onDragOver: (e) => { if (drag) { e.preventDefault(); hover(e.currentTarget, e.clientY); } },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver((o) => (o?.col === col ? null : o)); },
    onDrop: (e) => { if (drag) { e.preventDefault(); finish({ col, before: target(e.currentTarget, e.clientY, col) }); } },
  });
  const card = (t, col, shown) => {
    const here = drag && over?.col === col && col !== 'done' && plain;
    const mark = [drag === t.id && 'drag', here && over.before === t.id && 'before', here && !over.before && t === shown.at(-1) && 'after'].filter(Boolean).join(' ');
    return (
      <TaskCard key={t.id} t={t} mark={mark} actions={actions} subs={tasks.filter((x) => x.parent_id === t.id)}
        list={col === 'done' ? lists.find((l) => l.id === t.list_id) : null} draggable={mayEdit && !touch}
        onDragStart={(e) => { e.dataTransfer.setData('text/plain', `task:${t.id}`); e.dataTransfer.effectAllowed = 'move'; setDrag(t.id); }}
        onDragEnd={() => { setDrag(null); setOver(null); }} />
    );
  };

  const shift = async (i, by) => {
    const ids = columns.map((l) => l.id);
    ids.splice(i + by, 0, ...ids.splice(i, 1));
    try { await api.put('/api/planner/lists-order', { ids }); } catch (e) { toast(e.message, true); }
    reload();
  };
  const mine = done.filter((t) => !t.owner);
  const clearDone = async () => {
    if (!window.confirm(`${counted(mine.length, 'erledigte Aufgabe', 'erledigte Aufgaben')} endgültig löschen?`)) return;
    try { await api.post('/api/planner/tasks/clear-done', { ids: mine.map((t) => t.id) }); } catch (e) { toast(e.message, true); }
    reload();
  };
  const moreDone = ({ currentTarget: box }) => {
    if (doneShown < done.length && box.scrollTop + box.clientHeight > box.scrollHeight - 600) setDoneShown((n) => n + DONE_STEP);
  };
  const added = async (id) => {
    await reload();
    requestAnimationFrame(() => { const box = board.current?.querySelector(`[data-col="${id}"] .pl-kcards`); if (box) box.scrollTop = box.scrollHeight; });
  };

  return (
    <>
      <div className="pl-kbar">
        <TabRow open={filter} className="seg pl-kfilter" role="group" aria-label="Aufgaben filtern">
          {FILTERS.map(([k, label, test]) => (
            <button key={k} className={filter === k ? 'on' : ''} aria-pressed={filter === k} onClick={() => setFilter(k)}>{label} <em>{open.filter(test).length}</em></button>
          ))}
        </TabRow>
        {(tags.length > 0 || others.length > 0 || all.some((t) => t.people.length)) && (
          <div className="pl-kselects">
            {all.some((t) => t.people.length) && (
              <select value={person === 'me' || person === 'none' ? person : onlyPerson?.id || ''} onChange={(e) => setPerson(e.target.value)} className={onlyPerson || person === 'none' ? 'on' : ''} aria-label="Nach Person filtern">
                <option value="">Alle Personen</option>
                <option value="me">Mir zugewiesen</option>
                {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                <option value="none">Niemandem zugewiesen</option>
              </select>
            )}
            {tags.length > 0 && (
              <select value={onlyTag?.id || ''} onChange={(e) => setTag(e.target.value)} className={onlyTag ? 'on' : ''} aria-label="Nach Tag filtern">
                <option value="">Alle Tags</option>
                {tags.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            )}
          </div>
        )}
        <div className="pl-kactions edit-only">
          <button className="btn" onClick={() => setEditTags(true)} aria-label="Tags bearbeiten"><Tags size={15} /> <span>Tags</span></button>
          <button className="btn" onClick={() => onEditList({})} aria-label="Neue Liste"><Plus size={15} /> <span>Neue Liste</span></button>
        </div>
      </div>
      <div className="pl-kb" ref={board}>
        {columns.map((l, i) => {
          const shown = inList(l.id).filter(FILTERS.find(([k]) => k === filter)[2]);
          if (dated) shown.sort(byDate);
          return (
            <section key={l.id} className={`pl-kcol ${drag && over?.col === l.id ? 'over' : ''}`} aria-label={l.name} {...dropProps(l.id)}>
              <header className="pl-khead">
                <i className="pl-dot" style={{ background: l.color || 'var(--muted)' }} />
                <h2>{l.name}</h2>
                <span className="pl-kcount">{shown.length}</span>
                <ColumnMenu name={l.name}>
                  <button onClick={() => onEditList(l)}><Pencil size={15} /> Bearbeiten</button>
                  <button disabled={i === 0} onClick={() => shift(i, -1)}><ArrowLeft size={15} /> Nach links</button>
                  <button disabled={i === columns.length - 1} onClick={() => shift(i, 1)}><ArrowRight size={15} /> Nach rechts</button>
                </ColumnMenu>
              </header>
              <MotionList className="pl-kcards">{shown.map((t) => card(t, l.id, shown))}</MotionList>
              {adding === l.id
                ? <QuickAdd compact lists={lists} autoFocus defaults={{
                  listId: l.id, end: true, date: dated ? todayIso() : undefined, people: onlyPerson && [onlyPerson.id], tags: onlyTag && [onlyTag.id],
                  hints: [onlyTag?.name, onlyPerson && `für ${onlyPerson.name === 'mir' ? 'mich' : onlyPerson.name}`].filter(Boolean),
                }} onCreated={() => added(l.id)} placeholder="z. B. „Angebot prüfen morgen !!“" />
                : <button className="pl-add" onClick={() => setAdding(l.id)}><Plus size={14} /> Aufgabe hinzufügen</button>}
            </section>
          );
        })}
        <section className={`pl-kcol ${drag && over?.col === 'done' ? 'over' : ''}`} aria-label="Erledigt" {...dropProps('done')}>
          <header className="pl-khead">
            <CheckCheck size={16} className="pl-kdone" />
            <h2>Erledigt</h2>
            <span className="pl-kcount">{done.length}</span>
            {mine.length > 0 && <ColumnMenu name="Erledigt"><button className="danger" onClick={clearDone}><Eraser size={15} /> Erledigte löschen</button></ColumnMenu>}
          </header>
          <MotionList className="pl-kcards" onScroll={moreDone}>{done.slice(0, doneShown).map((t) => card(t, 'done', done))}</MotionList>
          {!done.length && <p className="pl-hint">{top.length === all.length ? 'Noch nichts erledigt.' : 'Hierzu ist nichts erledigt.'}</p>}
        </section>
        {mayEdit && archived.length > 0 && (
          <div className="pl-kmore">
            <h3>Archiv</h3>
            {archived.map((l) => <button key={l.id} className="pl-add" onClick={() => onEditList(l)}><i className="pl-dot" /> {l.name}{l.open > 0 && ` (${l.open} offen)`}</button>)}
          </div>
        )}
      </div>
      {editTags && <TagsModal onClose={() => setEditTags(false)} onChanged={reload} />}
    </>
  );
}

const NOTHING = [[], [], [], { overdue: [] }];

export default function Planner() {
  const { tab: rawTab } = useParams();
  const tab = rawTab === 'month' ? 'month' : rawTab === 'tasks' ? 'tasks' : 'week';
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { state: step } = useLocation();
  const mobile = useMedia('(max-width: 860px)');
  const anchor = isDay(params.get('date')) ? params.get('date') : todayIso();
  const [listEdit, setListEdit] = useState(null);
  const [newEvent, setNewEvent] = useState(null);
  const [foreign, setForeign] = useState(null);
  const quickRef = useRef();
  const taskId = Number(params.get('task')) || null;
  const eventId = Number(params.get('event')) || null;

  const range = useMemo(() => {
    if (tab === 'month') {
      const first = monthStart(anchor);
      return [weekStart(first), addDays(weekStart(first), 41)];
    }
    const s = weekStart(anchor);
    return [s, addDays(s, 6)];
  }, [tab, anchor]);

  const { data, error, reload, setData } = useLoad(range.join(), (signal) => Promise.all([
    api.get('/api/planner/lists', signal), api.get(`/api/planner/tasks${tab === 'tasks' ? '?done=all' : ''}`, signal), api.get(`/api/planner/agenda?from=${range[0]}&to=${range[1]}`, signal), api.get('/api/planner/overview?days=1', signal),
  ]), [tab]);
  const loaded = Boolean(data);
  const setTasks = (change) => setData(([l, t, ...rest]) => [l, change(t), ...rest]);
  const [lists, tasks, items, { overdue }] = data || NOTHING;
  useEffect(() => {
    const on = () => document.visibilityState === 'visible' && reload();
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, [reload]);
  useEffect(() => {
    if (params.get('add') === '1') {
      quickRef.current?.focus();
      setParams((p) => { p.delete('add'); return p; }, { replace: true });
    }
  }, [params, setParams, loaded]);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey && !/input|textarea|select/i.test(e.target.tagName) && !e.target.isContentEditable) {
        e.preventDefault(); quickRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // a step of its own in the history, so that "back" closes it; closing it otherwise takes that step back
  const open = (what) => setParams((p) => { for (const [k, v] of Object.entries(what)) p.set(k, v); return p; }, { state: { opened: true } });
  const close = () => {
    if (step?.opened) return stepBack(navigate);
    setParams((p) => { for (const k of ['task', 'event', 'edate']) p.delete(k); return p; }, { replace: true });
  };
  const go = (t, date) => navigate(`/planner${t === 'week' ? '' : `/${t}`}${date && date !== todayIso() ? `?date=${date}` : ''}`);
  const page = (n) => go(tab, tab === 'month' ? addMonthsIso(anchor, n) : addDays(weekStart(anchor), 7 * n));

  const actions = useMemo(() => ({
    onTask: (id) => open({ task: id }),
    onEvent: (id, date) => open({ event: id, edate: date }),
    onForeign: setForeign,
    onToggle: async (it) => {
      try {
        const res = await api.post(`/api/planner/tasks/${it.id}/done`, { done: !it.done, due: it.date || it.due_date });
        if (!it.done && it.repeat && res.due_date) {
          toast(`„${it.title}“ erledigt – wieder fällig ${relDay(res.due_date)}`);
        }
        reload();
      } catch (e) { toast(e.message, true); }
    },
    onCheck: async (it) => {
      try { await api.post('/api/planner/check', { key: `waste:${it.date}`, done: !it.done }); reload(); } catch (e) { toast(e.message, true); }
    },
  }), [reload, setParams]);

  const s = weekStart(anchor);
  const title = tab === 'tasks' ? 'Aufgaben'
    : tab === 'month' ? parseIso(anchor).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })
      : `KW ${isoWeek(s)} · ${s.slice(5, 7) === addDays(s, 6).slice(5, 7) ? `${Number(s.slice(8))}.` : fmtDay(s, { day: 'numeric', month: 'long' })}–${fmtDay(addDays(s, 6), { day: 'numeric', month: 'long', year: 'numeric' })}`;
  const isCurrent = tab === 'month' ? anchor.slice(0, 7) === todayIso().slice(0, 7) : weekStart(anchor) === weekStart(todayIso());
  const openToday = tasks.filter((t) => !t.parent_id && !t.done_at && t.due_date === todayIso()).length;

  return (
    <div className="pl">
      <div className="page-head pl-head">
        <div>
          <h1>Planer</h1>
          <div className="sub">{title}{tab !== 'tasks' && isCurrent && loaded && <> · {openToday} heute offen{overdue.length > 0 && <span className="pl-err"> · {overdue.length} überfällig</span>}</>}</div>
        </div>
        <div className="spacer" />
        <div className="seg pl-tabs">
          <button className={tab === 'week' ? 'on' : ''} onClick={() => go('week', params.get('date'))}><Columns3 size={15} /> Woche</button>
          <button className={tab === 'month' ? 'on' : ''} onClick={() => go('month', params.get('date'))}><LayoutGrid size={15} /> Monat</button>
          <button className={tab === 'tasks' ? 'on' : ''} onClick={() => go('tasks')}><ListChecks size={15} /> Listen</button>
        </div>
        {tab !== 'tasks' && (
          <div className="row pl-nav" style={{ gap: 6 }}>
            <button className="btn icon" onClick={() => page(-1)} aria-label="Zurück"><ChevronLeft size={18} /></button>
            <button className="btn" onClick={() => go(tab)} disabled={isCurrent}>Heute</button>
            <button className="btn icon" onClick={() => page(1)} aria-label="Weiter"><ChevronRight size={18} /></button>
          </div>
        )}
        <button className="btn edit-only" onClick={() => setNewEvent({ date: tab === 'week' && !isCurrent ? weekStart(anchor) : todayIso() })}><CalendarDays size={15} /> Termin</button>
        <Link to="/settings/planner" className="btn icon ghost pl-gear" title="Planer-Einstellungen" aria-label="Planer-Einstellungen"><Settings size={18} /></Link>
      </div>

      {tab !== 'tasks' && <QuickAdd lists={lists} onCreated={reload} inputRef={quickRef} placeholder={mobile ? 'Neu: „Arzt Di 9 Uhr“, „Müll jeden Do“ …' : undefined} />}

      {error ? <LoadError error={error} onRetry={reload} /> : !loaded ? <PageSkeleton compact /> : tab === 'week' ? (
        <WeekBoard anchor={anchor} items={items} tasks={tasks} lists={lists} overdue={overdue} mobile={mobile} actions={actions} reload={reload} />
      ) : tab === 'month' ? (
        <MonthGrid anchor={anchor} items={items} actions={actions} onPick={(d) => go('week', d)} />
      ) : (
        <TaskBoard tasks={tasks} lists={lists} actions={actions} reload={reload} setTasks={setTasks} onEditList={setListEdit} />
      )}

      {taskId && <TaskDrawer key={taskId} id={taskId} lists={lists} onClose={close} onChanged={reload} />}
      {eventId && <EventModal id={eventId} date={params.get('edate') || params.get('date')} onClose={close} onChanged={reload} />}
      {newEvent && <EventModal date={newEvent.date} onClose={() => setNewEvent(null)} onChanged={reload} />}
      {foreign && <ForeignModal it={foreign} onClose={() => setForeign(null)} />}
      {listEdit && <ListModal list={listEdit.id ? listEdit : null} onClose={() => setListEdit(null)} onChanged={reload} />}
    </div>
  );
}
