import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Area, AreaChart, ResponsiveContainer, YAxis } from 'recharts';
import {
  AlertTriangle, Annoyed, BellRing, CalendarClock, CalendarDays, Check, CheckCircle2, CookingPot,
  Cpu, Flame, Frown, Gift, HardDrive, Laugh, ListTodo, Mail, Meh, MemoryStick, NotebookPen, PartyPopper,
  Plane, Plus, ScanLine, Server, ShieldAlert, Smile, Trash2, TrendingDown, Wrench,
} from 'lucide-react';
import { api } from '../api.js';
import { canEdit } from '../access.js';
import { LoadError, Skeleton, toast, usePoll, usePolled } from './ui.jsx';
import { Count } from '../motion.jsx';
import { CardHead, FitList, PveWait } from './DashWidgets.jsx';
import { bytes, date, duration, money, pct, pctText } from '../format.js';
import { todayIso } from '../planner.js';
import { moduleOn } from '../modules.js';

const Loading = (props) => <Skeleton className="pad" {...props} />;

const inDays = (d) => (d < 0 ? `seit ${-d} ${-d === 1 ? 'Tag' : 'Tagen'}` : d === 0 ? 'heute' : d === 1 ? 'morgen' : `in ${d} Tagen`);
const shortDays = (d) => (d < 0 ? 'überfällig' : d === 0 ? 'heute' : d === 1 ? 'morgen' : `in ${d} T`);

// ---------- shared "today" data: several cards read it, one request every few minutes ----------

let todayCache = { at: 0, promise: null };
function loadToday(force) {
  if (force || !todayCache.promise || Date.now() - todayCache.at > 60000) {
    todayCache = { at: Date.now(), promise: api.get('/api/dashboard/today') };
    todayCache.promise.catch(() => { todayCache.at = 0; });
  }
  return todayCache.promise;
}
function useToday(withReload) {
  const [t, setT] = useState(null);
  const load = (force) => loadToday(force).then(setT, (error) => setT((x) => (x && !x.error ? x : { error })));
  usePoll(() => load(false), 3 * 60000);
  return withReload ? [t, () => load(true)] : t;
}

// ---------- Heute: the day as one agenda, with the small facts of the day beside it ----------

const MEAL_LABEL = { breakfast: 'Frühstück', lunch: 'Mittag', snack: 'Snack', dinner: 'Abend' };

function AgendaRow({ it, onToggle }) {
  const can = canEdit('planner') && ((it.kind === 'task' && it.id && !it.logged) || it.source === 'waste');
  return (
    <div className={`td-row ${it.done ? 'done' : ''}`}>
      <span className="td-time mono">{it.time ? it.time.slice(0, 5) : ''}</span>
      {can ? (
        <button className={`td-check ${it.done ? 'on' : ''}`} onClick={(e) => e.detail < 2 && onToggle(it)}
          aria-label={it.done ? `${it.title} wieder öffnen` : `${it.title} erledigt`} title={it.done ? 'Wieder öffnen' : 'Erledigt'}>
          <Check size={12} strokeWidth={3} />
        </button>
      ) : <span className="td-mark" style={it.color ? { background: it.color } : undefined} />}
      <Link to={it.url} className="td-row-main">
        <span className="td-row-title"><span className="strike">{it.title}</span></span>
        {it.sub && <small>{it.sub}</small>}
      </Link>
    </div>
  );
}

function Fact({ to, label, value, sub, tone }) {
  return (
    <Link to={to} className={`td-fact ${tone ? `is-${tone}` : ''}`}>
      <span className="td-fact-label">{label}</span>
      <strong>{value}</strong>
      {sub && <small>{sub}</small>}
    </Link>
  );
}

// facts whose own card is on the dashboard (hide) are left out, so nothing shows twice
export function TodayWidget({ size, hide }) {
  const [t, reload] = useToday(true);
  const cell = size === 's';
  if (!t) return <div className="card"><CardHead icon={CalendarDays} title="Heute" /><Loading /></div>;
  if (t.error) return <div className="card"><CardHead icon={CalendarDays} title="Heute" /><LoadError error={t.error} onRetry={reload} /></div>;

  const onToggle = async (it) => {
    try {
      if (it.source === 'waste') await api.post('/api/planner/check', { key: `waste:${it.date}`, done: !it.done });
      else {
        const r = await api.post(`/api/planner/tasks/${it.id}/done`, { done: !it.done, due: it.date });
        if (!it.done && it.repeat && r.due_date) toast(`Erledigt – wieder fällig am ${date(r.due_date)}`);
      }
      reload();
    } catch (e) { toast(e.message, true); }
  };

  const all = t.agenda || [];
  // what has a time comes first, in order of the clock; then the rest; done items last.
  // When the cell is short, rows are dropped from the end, so appointments stay visible.
  const order = (a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || (a.time ? 0 : 1) - (b.time ? 0 : 1)
    || (a.time || '').localeCompare(b.time || '') || (a.kind === 'event' ? 0 : 1) - (b.kind === 'event' ? 0 : 1);
  const today = all.filter((i) => i.date === t.today).sort(order);
  const tomorrow = all.filter((i) => i.date === t.tomorrow && !i.done).sort(order);
  const overdue = t.overdueList || [];
  const openCount = today.filter((i) => !i.done).length;

  const facts = [];
  const meals = t.meals || [];
  const shown = (id) => !hide?.has(id);
  if (shown('food') && moduleOn('food')) facts.push(
    <Fact key="fd" to="/food" label="Essen"
      value={meals.length ? meals.map((m) => m.label).join(', ') : 'Nichts geplant'}
      sub={[meals.length > 1 ? meals.map((m) => MEAL_LABEL[m.meal]).filter(Boolean).join(' · ') : null,
        t.shopping ? `${t.shopping} auf der Einkaufsliste` : null].filter(Boolean).join(' · ') || null} />,
  );
  if (t.deadlines?.length && shown('letters')) {
    const d = t.deadlines[0];
    facts.push(<Fact key="dl" to={d.url} label="Frist" tone={d.days <= 3 ? 'err' : 'warn'} value={d.title}
      sub={`${inDays(d.days)}${t.deadlines.length > 1 ? ` · ${t.deadlines.length - 1} weitere` : ''}`} />);
  }
  if (t.trip && (t.trip.active || t.trip.days <= 60) && shown('travel')) {
    facts.push(<Fact key="tr" to={`/travel/${t.trip.id}`} label="Reise"
      value={t.trip.active ? `Tag ${t.trip.day} · ${t.trip.destination || t.trip.title}` : t.trip.destination || t.trip.title}
      sub={t.trip.active ? (t.trip.days ? `noch ${t.trip.days} ${t.trip.days === 1 ? 'Tag' : 'Tage'}` : 'letzter Tag') : `${inDays(t.trip.days)} · ${date(t.trip.start)}`} />);
  }
  const j = t.journal;
  if (j && shown('journal')) {
    facts.push(<Fact key="jr" to="/journal" label="Tagebuch" tone={!j.written && new Date().getHours() >= 19 ? 'warn' : null}
      value={j.written ? (j.title || 'Geschrieben') : 'Noch nicht geschrieben'}
      sub={j.streak > 1 ? `${j.streak} Tage in Folge` : j.written ? 'heute' : 'Wie war dein Tag?'} />);
  }
  if (t.wishes > 0 && shown('wishlist')) facts.push(<Fact key="wl" to="/wishlist" label="Wunschliste" tone="ok" value={`${t.wishes}× Wunschpreis erreicht`} sub="jetzt zuschlagen?" />);

  const moreFacts = (n) => <span key="more" className="td-more faint">+ {n} weitere</span>;
  // in a small cell the facts are the last rows of the list; the planner only has the others
  const more = (n) => {
    const rows = cell ? n - facts.length : n;
    return rows > 0 ? <Link key="more" to="/planner" className="td-more">+ {rows} weitere im Planer</Link> : moreFacts(n);
  };

  return (
    <div className={`card td2 size-${size || 'l'} ${facts.length && !cell ? '' : 'no-facts'} ${today.length || overdue.length ? '' : 'is-free'}`}>
      <CardHead icon={CalendarDays} title="Heute" to="/planner" linkLabel="Planer">
        {t.holiday && <span className="badge accent"><PartyPopper size={12} /> {t.holiday}</span>}
        <span className="faint td-count">{openCount ? `${openCount} offen` : today.length ? 'alles erledigt' : ''}</span>
      </CardHead>
      <div className="td2-body">
        <FitList className="td-agenda" more={more}>
          {overdue.length > 0 && (
            <Link key="od" to="/planner/tasks" className="td-overdue">
              <AlertTriangle size={14} />
              <span>{overdue.length === 1 ? `Überfällig: ${overdue[0].title}` : `${overdue.length}${overdue.length === 5 ? '+' : ''} überfällige Aufgaben`}</span>
            </Link>
          )}
          {today.length ? today.map((it, i) => <AgendaRow key={`t${i}`} it={it} onToggle={onToggle} />) : (
            <div key="free" className="td-free">
              <strong>Der Tag ist frei.</strong>
              <span>Keine Termine und keine fälligen Aufgaben. <Link to="/planner">Etwas planen</Link></span>
            </div>
          )}
          {tomorrow.length > 0 && <div key="mh" data-head="1" className="td-sub-head">Morgen</div>}
          {tomorrow.slice(0, 4).map((it, i) => <AgendaRow key={`m${i}`} it={it} onToggle={onToggle} />)}
          {cell && facts.map((f) => <div key={`f-${f.key}`} className="td-fact-line">{f}</div>)}
        </FitList>
        {!cell && facts.length > 0 && <FitList className="td-facts" more={moreFacts}>{facts}</FitList>}
      </div>
    </div>
  );
}

// ---------- Tagebuch ----------

const MOOD_ICON = { 1: Frown, 2: Annoyed, 3: Meh, 4: Smile, 5: Laugh };
const MOOD_LABEL = { 1: 'Schlecht', 2: 'Mäßig', 3: 'Okay', 4: 'Gut', 5: 'Super' };

export function JournalWidget() {
  const [t, reload] = useToday(true);
  const [last, setLast] = useState(null);
  usePoll(() => { api.get('/api/journal').then((l) => setLast(l.find((e) => e.preview || e.title) || null)).catch(() => {}); }, 10 * 60000);
  const j = t?.journal;
  const wd = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'narrow' });
  return (
    <div className="card">
      <CardHead icon={NotebookPen} title="Tagebuch" to="/journal" linkLabel="Öffnen" />
      {!t || t.error ? <Loading error={t?.error} onRetry={reload} /> : !j ? <div className="empty">Tagebuch nicht verfügbar.</div> : (
        <div className="card-body stack jw">
          <div className={`jw-today ${j.written ? 'done' : ''}`}>
            <div className="jw-today-text">
              <small>{new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })}</small>
              <strong>{j.written ? (j.title || 'Eintrag geschrieben') : 'Wie war dein Tag?'}</strong>
              {j.written && j.mood && <span className="jw-mood">{(() => { const I = MOOD_ICON[j.mood]; return <I size={14} />; })()} {MOOD_LABEL[j.mood]}</span>}
            </div>
            {canEdit('journal') && <Link to="/journal" className={`btn sm ${j.written ? '' : 'primary'}`}>{j.written ? 'Weiterschreiben' : <><Plus size={14} /> Schreiben</>}</Link>}
          </div>
          <div className="jw-week" aria-label="Die letzten sieben Tage">
            {j.week.map((d) => {
              const I = d.mood ? MOOD_ICON[d.mood] : null;
              return (
                <Link key={d.date} to={`/journal/${d.date}`} className={`jw-day ${d.written ? 'on' : ''} ${d.date === t.today ? 'today' : ''} ${d.mood ? `m${d.mood}` : ''}`}
                  title={`${date(d.date)}${d.written ? ` · ${d.mood ? MOOD_LABEL[d.mood] : 'geschrieben'}` : ' · kein Eintrag'}`}>
                  <small>{wd(d.date)}</small>
                  <span>{I ? <I size={15} /> : d.written ? <Check size={13} /> : null}</span>
                </Link>
              );
            })}
          </div>
          <div className="jw-foot">
            {j.streak > 0 && <span className="jw-streak"><Flame size={14} /> {j.streak} {j.streak === 1 ? 'Tag' : 'Tage'} in Folge</span>}
            {j.yearAgo && <Link to={`/journal/${j.yearAgo.date}`} className="jw-ago">Vor einem Jahr: {j.yearAgo.title || 'Eintrag lesen'}</Link>}
          </div>
          {last && last.date !== t.today && (
            <Link to={`/journal/${last.date}`} className="jw-last">
              <small>Zuletzt · {date(last.date)}</small>
              <span>{last.title ? <b>{last.title} </b> : null}{last.preview}</span>
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- Wunschliste ----------

export function WishlistWidget({ size }) {
  const { data: d, error, reload } = usePolled((signal) => api.get('/api/wishlist', signal), 15 * 60000);
  const list = useMemo(() => (d?.wishes || []).filter((w) => w.status === 'open').map((w) => ({
    ...w, drop: w.first_price && w.price != null ? (w.first_price - w.price) / w.first_price : 0,
  })).sort((a, b) => Number(b.reached) - Number(a.reached) || a.priority - b.priority || b.drop - a.drop), [d]);
  const shown = list.slice(0, size === 's' ? 4 : 6);
  return (
    <div className="card">
      <CardHead icon={Gift} title="Wunschliste" to="/wishlist" linkLabel="Alle" />
      {!d ? <Loading error={error} onRetry={reload} /> : !list.length ? (
        <div className="empty">Keine offenen Wünsche. <Link to="/wishlist?add=1">Wunsch hinzufügen</Link></div>
      ) : (
        <>
          <div className="wlw-sum">
            <span><strong>{d.stats.open}</strong> {d.stats.open === 1 ? 'Wunsch' : 'Wünsche'}</span>
            <span><strong><Count>{money(d.stats.total)}</Count></strong> zusammen</span>
            {d.stats.reached > 0 && <span className="ok-text"><BellRing size={13} /> {d.stats.reached}× Wunschpreis</span>}
          </div>
          <div className="dash-list">
            {shown.map((w) => (
              <Link key={w.id} to={`/wishlist?wish=${w.id}`} className="dash-row wlw-row">
                <span className="wlw-img">{w.image ? <img src={w.image} alt="" loading="lazy" /> : <Gift size={15} />}</span>
                <span className="dash-row-main">
                  <strong>{w.title}</strong>
                  <small>
                    {w.reached ? <span className="ok-text">Wunschpreis erreicht</span> : w.target_price != null ? `Wunschpreis ${money(w.target_price)}` : w.shop || w.category || (w.priority === 1 ? 'Muss her' : '')}
                  </small>
                </span>
                <span className="dash-row-side mono">
                  {w.price != null ? money(w.price) : '–'}
                  {w.drop >= 0.01 && <small className="ok-text"><TrendingDown size={11} /> {Math.round(w.drop * 100)} %</small>}
                </span>
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ---------- Briefe ----------

export function LettersWidget() {
  const { data: d, error, reload } = usePolled((signal) => api.get('/api/letters', signal), 10 * 60000);
  const navigate = useNavigate();
  const today = todayIso();
  const days = (iso) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  const letters = d?.letters || [];
  const open = letters.filter((l) => l.status !== 'done')
    .sort((a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999') || (b.received_date || '').localeCompare(a.received_date || ''));
  const recent = open.length ? [] : letters.slice(0, 3);
  const year = letters.filter((l) => String(l.letter_date || l.received_date || '').startsWith(today.slice(0, 4))).length;
  return (
    <div className="card">
      <CardHead icon={Mail} title="Briefe" to="/docs/briefe" linkLabel="Alle">
        {canEdit('letters') && <button className="btn sm ghost" onClick={() => navigate('/docs/briefe?scan=1')} title="Brief scannen"><ScanLine size={14} /> Scannen</button>}
      </CardHead>
      {!d ? <Loading error={error} onRetry={reload} /> : !letters.length ? (
        <div className="empty">Noch keine Briefe. Scanne den ersten mit dem Handy.</div>
      ) : (
        <>
          <div className="wlw-sum">
            <span><strong>{open.length}</strong> offen</span>
            <span><strong>{year}</strong> in {today.slice(0, 4)}</span>
          </div>
          <div className="dash-list">
            {(open.length ? open.slice(0, 5) : recent).map((l) => {
              const dd = l.due_date ? days(l.due_date) : null;
              return (
                <Link key={l.id} to={`/docs/briefe/${l.id}`} className="dash-row ltw-row">
                  <span className="ltw-thumb">{l.thumb ? <img src={l.thumb} alt="" loading="lazy" /> : <Mail size={14} />}</span>
                  <span className="dash-row-main">
                    <strong>{l.title}</strong>
                    <small>{[l.sender, l.letter_date || l.received_date ? date(l.letter_date || l.received_date) : null].filter(Boolean).join(' · ')}</small>
                  </span>
                  {dd !== null && l.status !== 'done'
                    ? <span className={`badge ${dd <= 3 ? 'err' : dd <= 10 ? 'warn' : ''}`}>{shortDays(dd)}</span>
                    : l.status === 'done' ? <CheckCircle2 size={15} className="ok-text" /> : null}
                </Link>
              );
            })}
          </div>
          {!open.length && <div className="faint ltw-calm"><CheckCircle2 size={14} /> Alles erledigt</div>}
        </>
      )}
    </div>
  );
}

// ---------- Proxmox cluster ----------

const level = (v) => (v >= 90 ? 'err' : v >= 75 ? 'warn' : 'ok');

function Spark({ data, k, color }) {
  if (!data?.length) return <div className="cl-spark" />;
  return (
    <div className="cl-spark">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={`cl-${k}-${color.slice(1)}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.25} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <YAxis hide domain={[0, 100]} />
          <Area type="monotone" dataKey={k} stroke={color} strokeWidth={1.5} fill={`url(#cl-${k}-${color.slice(1)})`} isAnimationActive={false} dot={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function ClMeter({ icon: Icon, label, value, sub, data, k, color }) {
  return (
    <div className="cl-meter">
      <div className="cl-meter-head">
        <span><Icon size={13} /> {label}</span>
        <strong className={level(value)}>{pctText(value)}</strong>
      </div>
      {k && <Spark data={data} k={k} color={color} />}
      <div className={`cl-bar ${level(value)}`}><i style={{ width: `${Math.min(100, value)}%` }} /></div>
      <small>{sub}</small>
    </div>
  );
}

function NodeBlock({ n, compact }) {
  const [hist, setHist] = useState([]);
  usePoll(() => {
    if (!n.online || compact) return;
    api.get(`/api/proxmox/rrd/node?timeframe=hour&node=${encodeURIComponent(n.node)}`).then((rows) => setHist(rows.map((r) => ({
      cpu: r.cpu !== undefined ? r.cpu * 100 : null,
      mem: r.memtotal ? (r.memused / r.memtotal) * 100 : null,
    })))).catch(() => {});
  }, 60000, [n.node, n.online, compact]);
  const st = n.status;
  const maint = !!n.in_maintenance;
  return (
    <div className={`cl-node ${n.online ? '' : 'off'}`}>
      <Link to={`/proxmox?node=${encodeURIComponent(n.node)}`} className="cl-node-head">
        <span className={`dot ${n.online ? 'running' : 'stopped'}`} />
        <strong>{n.node}</strong>
        {maint && <span className="badge warn"><Wrench size={11} /> Wartung</span>}
        <span className="spacer" />
        <small className="faint">{n.running ?? 0}/{n.guests ?? 0} Gäste{st ? ` · ${duration(st.uptime)}` : ''}</small>
      </Link>
      {!n.online || !st ? (
        <div className="cl-off"><AlertTriangle size={15} /> {n.online ? 'Keine Daten' : 'Node nicht erreichbar'}</div>
      ) : (
        <div className={`cl-meters ${compact ? 'compact' : ''}`}>
          <ClMeter icon={Cpu} label="CPU" value={st.cpu * 100} data={hist} k={compact ? null : 'cpu'} color="#3b82f6"
            sub={`${st.cpuinfo?.cpus ?? '–'} Threads · Load ${st.loadavg?.[0] ?? '–'}`} />
          <ClMeter icon={MemoryStick} label="RAM" value={pct(st.memory.used, st.memory.total)} data={hist} k={compact ? null : 'mem'} color="#8b5cf6"
            sub={`${bytes(st.memory.used)} / ${bytes(st.memory.total)}`} />
          {st.rootfs && <ClMeter icon={HardDrive} label="System" value={pct(st.rootfs.used, st.rootfs.total)} sub={`${bytes(st.rootfs.used)} / ${bytes(st.rootfs.total)}`} />}
        </div>
      )}
    </div>
  );
}

// one equal dashboard cell: every node as a row of three figures with a thin meter under each
function ClusterTable({ nodes }) {
  return (
    <div className="clt">
      {nodes.map((n) => {
        const st = n.status;
        const meters = st ? [
          ['CPU', st.cpu * 100],
          ['RAM', pct(st.memory.used, st.memory.total)],
          ['Platte', st.rootfs ? pct(st.rootfs.used, st.rootfs.total) : null],
        ] : [];
        return (
          <Link key={n.node} to={`/proxmox?node=${encodeURIComponent(n.node)}`} className={`clt-node ${n.online ? '' : 'off'}`}>
            <span className="clt-head">
              <span className={`dot ${n.online ? 'running' : 'stopped'}`} />
              <strong>{n.node}</strong>
              {n.in_maintenance && <span className="badge warn"><Wrench size={11} /> Wartung</span>}
              <span className="spacer" />
              <small>{n.running ?? 0}/{n.guests ?? 0} Gäste{st ? ` · ${duration(st.uptime)}` : ''}</small>
            </span>
            {!n.online || !st ? <span className="clt-off"><AlertTriangle size={14} /> {n.online ? 'Keine Daten' : 'Node nicht erreichbar'}</span> : (
              <span className="clt-meters">
                {meters.filter(([, v]) => v !== null).map(([label, v]) => (
                  <span key={label} className={`clt-m ${v >= 90 ? 'err' : v >= 80 ? 'warn' : ''}`}>
                    <span className="clt-label">{label}</span>
                    <strong>{pctText(v)}</strong>
                    <i><b style={{ width: `${Math.min(100, v)}%` }} /></i>
                  </span>
                ))}
              </span>
            )}
          </Link>
        );
      })}
    </div>
  );
}

export function ClusterWidget({ pve, error, onRetry, size }) {
  const nodes = pve?.nodes || [];
  const versions = [...new Set(nodes.map((n) => n.status?.pveversion?.split('/')[1]).filter(Boolean))];
  const online = nodes.filter((n) => n.online).length;
  const cell = size === 's';
  return (
    <div className="card">
      <CardHead icon={Server} title={pve?.cluster ? `Cluster ${pve.cluster}` : nodes.length === 1 ? nodes[0].node : 'Proxmox'} to="/proxmox" linkLabel={cell ? 'Alle' : 'Proxmox'}>
        {nodes.length > 0 && <span className="faint dash-meta">{cell ? (nodes.length > 1 ? `${online}/${nodes.length} online` : '') : `${nodes.length > 1 ? `${online}/${nodes.length} Nodes online · ` : ''}PVE ${versions.join(', ') || '–'}`}</span>}
      </CardHead>
      {!pve ? <PveWait error={error} onRetry={onRetry} /> : cell ? <ClusterTable nodes={nodes} /> : (
        <div className={`cl-nodes n${Math.min(nodes.length, 3)} size-${size}`}>
          {nodes.map((n) => <NodeBlock key={n.node} n={n} compact={false} />)}
        </div>
      )}
    </div>
  );
}

