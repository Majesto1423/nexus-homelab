import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ChevronLeft, ChevronRight, Download, LayoutDashboard, ListOrdered, Plus, Receipt, Search, Trash2 } from 'lucide-react';
import { api, downloadBlob } from '../api.js';
import { date, money } from '../format.js';
import { Field, LoadError, Modal, PageSkeleton, toast, useLoad } from '../components/ui.jsx';
import { todayIso } from '../planner.js';
import { Count, MotionList } from '../motion.jsx';

// Finanzen: an expense book. Every entry is money spent, with a category; Tagebuch, Essen, Reisen and
// Wunschliste book their costs here as well.

const CATEGORIES = [
  'Wohnen', 'Nebenkosten', 'Lebensmittel', 'Restaurant & Café', 'Mobilität', 'Versicherungen', 'Abos & Verträge', 'Internet & Telefon',
  'Freizeit', 'Shopping', 'Gesundheit', 'Urlaub', 'Technik & Homelab', 'Geschenke', 'Bildung', 'Steuern & Gebühren', 'Sonstiges',
];

const TABS = [['overview', 'Übersicht', LayoutDashboard], ['transactions', 'Ausgaben', ListOrdered]];

const pad = (n) => String(n).padStart(2, '0');
const thisMonth = () => todayIso().slice(0, 7);
const shiftMonth = (key, n) => { const [y, m] = key.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const monthEnd = (key) => { const [y, m] = key.split('-').map(Number); return `${key}-${pad(new Date(y, m, 0).getDate())}`; };
const monthLabel = (key, short) => { const [y, m] = key.split('-').map(Number); return new Date(y, m - 1, 1).toLocaleDateString('de-DE', short ? { month: 'short' } : { month: 'long', year: 'numeric' }); };
const compact = (v) => (Math.abs(v) >= 1000 ? `${(v / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} T€` : `${Math.round(v)} €`);

const pref = {
  get: (k, d) => { try { return localStorage.getItem(`fin.${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`fin.${k}`, v); } catch {} },
};

// the standard list plus every category used so far
const categoryList = (used) => [...CATEGORIES, ...used.map((c) => c.category).filter((c) => !CATEGORIES.includes(c))];

function MonthNav({ month, setMonth }) {
  return (
    <div className="fin-month">
      <button className="btn icon ghost" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Vormonat"><ChevronLeft size={18} /></button>
      <strong>{monthLabel(month)}</strong>
      <button className="btn icon ghost" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Nächster Monat"><ChevronRight size={18} /></button>
      {month !== thisMonth() && <button className="btn sm" onClick={() => setMonth(thisMonth())}>Aktuell</button>}
    </div>
  );
}

function Stat({ label, value, sub }) {
  return (
    <div className="card stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value"><Count>{value}</Count></span>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  );
}

// ---------- dialog ----------

function TxModal({ tx, categories, onClose, onSaved }) {
  const [v, setV] = useState(() => ({ date: todayIso(), ...tx }));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k, val) => setV((s) => ({ ...s, [k]: val }));

  const fields = [
    { key: 'amount', label: 'Betrag (€)', type: 'money', required: true },
    { key: 'date', label: 'Datum', type: 'date', required: true },
    { key: 'category', label: 'Kategorie', datalist: categoryList(categories), placeholder: 'z. B. Lebensmittel', full: true },
    { key: 'payee', label: 'Wofür / Wo', placeholder: 'z. B. Rewe, Tankstelle, Kino', full: true },
    { key: 'note', label: 'Notiz', type: 'textarea', full: true },
  ];

  const save = async (e) => {
    e?.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      if (v.id) await api.put(`/api/finance/transactions/${v.id}`, v);
      else await api.post('/api/finance/transactions', v);
      onSaved();
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!window.confirm('Ausgabe wirklich löschen?')) return;
    try { await api.del(`/api/finance/transactions/${v.id}`); } catch (err) { setError(err.message); return; }
    onSaved('Gelöscht');
  };

  return (
    <Modal wide title={v.id ? 'Ausgabe bearbeiten' : 'Neue Ausgabe'} onClose={onClose}
      footer={(
        <>
          {v.id && <button className="btn danger" onClick={remove}><Trash2 size={15} /> Löschen</button>}
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Abbrechen</button>
          <button className="btn primary" onClick={save} disabled={saving}>Speichern</button>
        </>
      )}>
      <form className="form-grid" onSubmit={save}>
        {fields.map((f) => <Field key={f.key} field={f} value={v[f.key]} onChange={set} />)}
        <button type="submit" hidden />
      </form>
      {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
    </Modal>
  );
}

function exportCsv(list) {
  const q = (s) => (/[;"\n]/.test(String(s ?? '')) ? `"${String(s).replace(/"/g, '""')}"` : String(s ?? ''));
  const lines = [['Datum', 'Betrag', 'Kategorie', 'Wofür / Wo', 'Notiz'].join(';')];
  for (const t of [...list].reverse()) {
    lines.push([date(t.date), t.amount.toFixed(2).replace('.', ','), t.category, t.payee, t.note].map(q).join(';'));
  }
  downloadBlob(new Blob([`﻿${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' }), `ausgaben-${todayIso()}.csv`);
}

// ---------- views ----------

function TxList({ list, onOpen }) {
  const groups = useMemo(() => {
    const out = [];
    for (const t of list) {
      if (out.at(-1)?.date !== t.date) out.push({ date: t.date, items: [] });
      out.at(-1).items.push(t);
    }
    return out;
  }, [list]);
  return (
    <MotionList className="card fin-list">
      {groups.map((g) => (
        <MotionList key={g.date}>
          <div className="fin-day">{new Date(`${g.date}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
          {g.items.map((t) => (
            <button key={t.id} className="fin-row" onClick={() => onOpen(t)}>
              <span className="fin-main">
                <strong>{t.payee || t.category || 'Ausgabe'}</strong>
                <span>
                  {t.payee ? t.category || 'Ohne Kategorie' : ''}
                  {t.note ? <span className="fin-note">{t.payee ? ' · ' : ''}{t.note}</span> : null}
                </span>
              </span>
              <span className="fin-amount">{money(t.amount)}</span>
            </button>
          ))}
        </MotionList>
      ))}
    </MotionList>
  );
}

function Overview({ month, setMonth, reloadKey, onAdd, openTx }) {
  const { data, stale, error, reload } = useLoad(month, (signal) => Promise.all([
    api.get(`/api/finance/summary?month=${month}`, signal), api.get(`/api/finance/transactions?from=${month}-01&to=${monthEnd(month)}`, signal),
  ]), [reloadKey]);
  const navigate = useNavigate();
  const toolbar = <div className="fin-toolbar"><MonthNav month={month} setMonth={setMonth} /></div>;
  if (!data) return <>{toolbar}{error ? <LoadError error={error} onRetry={reload} /> : <PageSkeleton compact />}</>;

  const [summary, all] = data;
  const recent = all.slice(0, 8);
  const cur = summary.months.at(-1) || { expense: 0, count: 0 };
  const prev = summary.months.at(-2);
  const earlier = summary.months.slice(0, -1).filter((m) => m.expense);
  const avg = earlier.length ? earlier.reduce((s, m) => s + m.expense, 0) / earlier.length : 0;
  const cats = summary.categories;
  const maxCat = Math.max(1, ...cats.map((c) => c.total));

  return (
    <>
      {toolbar}
      <div className={`inv-stats fin-stats-3 ${stale ? 'stale' : ''}`}>
        <Stat label="Ausgaben" value={money(cur.expense)} sub={`${cur.count} ${cur.count === 1 ? 'Eintrag' : 'Einträge'}`} />
        <Stat label="Vormonat" value={prev ? money(prev.expense) : '–'}
          sub={prev?.expense ? `${cur.expense >= prev.expense ? '+' : '−'}${money(Math.abs(cur.expense - prev.expense))} zum Vormonat` : ' '} />
        <Stat label="Monatsschnitt" value={avg ? money(avg) : '–'} sub={earlier.length ? `aus ${earlier.length} ${earlier.length === 1 ? 'Monat' : 'Monaten'} davor` : 'noch keine Vormonate'} />
      </div>

      <div className={`fin-grid ${stale ? 'stale' : ''}`}>
        <div className="card fin-span">
          <div className="card-head"><h2>Ausgaben pro Monat</h2></div>
          <div className="card-body chart-box">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.months} margin={{ top: 6, right: 6, bottom: 0, left: 0 }}
                onClick={(e) => e?.activeLabel && setMonth(e.activeLabel)}>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="month" tickFormatter={(m) => monthLabel(m, true)} stroke="var(--text-3)" fontSize={11} tickLine={false} axisLine={false} />
                <YAxis tickFormatter={compact} stroke="var(--text-3)" fontSize={11} tickLine={false} axisLine={false} width={56} />
                <Tooltip cursor={{ fill: 'var(--surface-2)' }} content={({ active, payload, label }) => (active && payload?.length ? (
                  <div className="chart-tip">
                    <div className="t">{monthLabel(label)}</div>
                    <div className="r">Ausgaben: <strong>{money(payload[0].payload.expense)}</strong></div>
                  </div>
                ) : null)} />
                <Bar dataKey="expense" fill="var(--accent)" radius={[3, 3, 0, 0]} maxBarSize={28} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="card">
          <div className="card-head"><h2>Nach Kategorie</h2></div>
          <div className="card-body">
            {cats.length === 0 ? <div className="empty" style={{ padding: 20 }}>Keine Ausgaben in diesem Monat.</div> : (
              <div className="fin-cats">
                {cats.map((c) => (
                  <button key={c.category} className="fin-cat" onClick={() => navigate(`/finance/transactions?month=${month}&category=${encodeURIComponent(c.category)}`)}>
                    <span className="fin-cat-name">{c.category}</span>
                    <span className="fin-cat-val">{money(c.total)} <span className="faint">{cur.expense ? Math.round((c.total / cur.expense) * 100) : 0} %</span></span>
                    <span className="fin-cat-bar"><i style={{ width: `${(c.total / maxCat) * 100}%` }} /></span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-head"><h2>Zuletzt</h2><div className="spacer" /><button className="btn sm" onClick={onAdd}><Plus size={14} /> Ausgabe</button></div>
          {recent.length === 0 ? <div className="card-body faint">Noch keine Ausgaben in diesem Monat.</div> : <TxList list={recent} onOpen={openTx} />}
        </div>
      </div>
    </>
  );
}

function Transactions({ reloadKey, openTx }) {
  const [params, setParams] = useSearchParams();
  const [mode, setMode] = useState(() => (params.get('month') ? 'month' : pref.get('period', 'month')));
  const [month, setMonth] = useState(params.get('month') || thisMonth());
  const [category, setCategory] = useState(params.get('category') || '');
  const [query, setQuery] = useState('');
  // links from the overview and the dashboard carry filters in the URL; apply them and clean up
  useEffect(() => {
    if (!params.get('month') && !params.has('category')) return;
    if (params.get('month')) { setMode('month'); setMonth(params.get('month')); }
    if (params.has('category')) setCategory(params.get('category') || '');
    const next = new URLSearchParams(params);
    next.delete('month');
    next.delete('category');
    setParams(next, { replace: true });
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const year = month.slice(0, 4);
  const range = mode === 'month' ? `from=${month}-01&to=${monthEnd(month)}` : mode === 'year' ? `from=${year}-01-01&to=${year}-12-31` : '';
  const { data: list, stale, error, reload } = useLoad(range, (signal) => api.get(`/api/finance/transactions?${range}`, signal), [reloadKey]);
  // a hit of the search (Strg K) opens the expense itself, once its month is there
  useEffect(() => {
    if (!params.get('tx') || params.get('month') || !list || stale) return;
    const tx = list.find((t) => t.id === Number(params.get('tx')));
    if (tx) openTx(tx);
    const next = new URLSearchParams(params);
    next.delete('tx');
    setParams(next, { replace: true });
  }, [params, list, stale]); // eslint-disable-line react-hooks/exhaustive-deps

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list || []).filter((t) => (!category || (t.category || 'Ohne Kategorie') === category)
      && (!q || [t.payee, t.category, t.note, String(t.amount).replace('.', ',')].some((v) => v && String(v).toLowerCase().includes(q))));
  }, [list, category, query]);
  const sum = visible.reduce((s, t) => s + t.amount, 0);
  const usedCats = useMemo(() => [...new Set((list || []).map((t) => t.category || 'Ohne Kategorie'))].sort((a, b) => a.localeCompare(b, 'de')), [list]);
  const setPeriod = (m) => { setMode(m); pref.set('period', m); };

  return (
    <>
      <div className="fin-toolbar">
        <div className="seg" role="group" aria-label="Zeitraum">
          {[['month', 'Monat'], ['year', 'Jahr'], ['all', 'Alle']].map(([k, l]) => <button key={k} className={mode === k ? 'on' : ''} onClick={() => setPeriod(k)}>{l}</button>)}
        </div>
        {mode === 'month' && <MonthNav month={month} setMonth={setMonth} />}
        {mode === 'year' && (
          <div className="fin-month">
            <button className="btn icon ghost" onClick={() => setMonth(shiftMonth(month, -12))} aria-label="Vorjahr"><ChevronLeft size={18} /></button>
            <strong>{year}</strong>
            <button className="btn icon ghost" onClick={() => setMonth(shiftMonth(month, 12))} aria-label="Nächstes Jahr"><ChevronRight size={18} /></button>
          </div>
        )}
        <div className="spacer" />
        <button className="btn" disabled={!visible.length || stale} onClick={() => exportCsv(visible)}><Download size={15} /> Export</button>
      </div>
      <div className="inv-toolbar">
        <div className="search">
          <Search size={15} />
          <input aria-label="Ausgaben durchsuchen" placeholder="Wofür, Notiz, Betrag …" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Kategorie">
          <option value="">Alle Kategorien</option>
          {[...new Set([...usedCats, ...(category ? [category] : [])])].map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      {list && (
        <div className={`fin-sums ${stale ? 'stale' : ''}`}>
          <span>{visible.length} {visible.length === 1 ? 'Ausgabe' : 'Ausgaben'}</span>
          <span>Summe <strong>{money(sum)}</strong></span>
        </div>
      )}
      {error ? <LoadError error={error} onRetry={reload} /> : !list ? <PageSkeleton compact /> : visible.length === 0 ? (
        <div className="card empty">
          <Receipt size={30} />
          <div>{list.length ? 'Keine Treffer für diese Filter.' : 'Keine Ausgaben in diesem Zeitraum.'}</div>
          {!list.length && <button className="btn primary" style={{ marginTop: 12 }} onClick={() => openTx({})}><Plus size={16} /> Ausgabe erfassen</button>}
        </div>
      ) : <div className={stale ? 'stale' : ''}><TxList list={visible} onOpen={openTx} /></div>}
    </>
  );
}

export default function Finance() {
  const { tab = 'overview' } = useParams();
  const navigate = useNavigate();
  const [categories, setCategories] = useState([]);
  const [month, setMonth] = useState(thisMonth());
  const [reloadKey, setReloadKey] = useState(0);
  const [modal, setModal] = useState(null);

  const reload = useCallback(() => {
    api.get('/api/finance/categories').then(setCategories).catch(() => {});
    setReloadKey((k) => k + 1);
  }, []);
  useEffect(() => { reload(); }, [reload]);

  // ?add=1 (dashboard card, launcher shortcut or push message of the Android app) opens a new expense right away
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (params.get('add') !== '1') return;
    const next = new URLSearchParams(params);
    next.delete('add');
    setParams(next, { replace: true });
    setModal({});
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const saved = (msg = 'Gespeichert') => { setModal(null); reload(); toast(msg); };
  const openTx = (tx) => setModal(tx || {});
  const current = TABS.find(([k]) => k === tab) ? tab : 'overview';

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Finanzen</h1>
          <div className="sub">Ausgaben nach Kategorien</div>
        </div>
        <div className="spacer" />
        <button className="btn primary" onClick={() => openTx()}><Plus size={16} /> Ausgabe</button>
      </div>

      <div className="board-tabs" role="tablist">
        {TABS.map(([k, label, Icon]) => (
          <button key={k} role="tab" className={`board-tab ${current === k ? 'on' : ''}`} onClick={() => navigate(k === 'overview' ? '/finance' : `/finance/${k}`)}>
            <Icon size={16} /> {label}
          </button>
        ))}
      </div>

      {current === 'overview' && <Overview month={month} setMonth={setMonth} reloadKey={reloadKey} onAdd={() => openTx()} openTx={openTx} />}
      {current === 'transactions' && <Transactions reloadKey={reloadKey} openTx={openTx} />}

      {/* on phones the button in the header scrolls away; this one stays at the thumb */}
      {!modal && <button className="fin-fab" onClick={() => openTx()} aria-label="Ausgabe hinzufügen"><Plus size={24} /></button>}

      {modal && <TxModal tx={modal} categories={categories} onClose={() => setModal(null)} onSaved={saved} />}
    </>
  );
}
