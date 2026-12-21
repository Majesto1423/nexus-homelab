import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  BellRing, Check, Copy, ExternalLink, Gift, Link2, Loader2, MoreHorizontal, Package, RefreshCw, RotateCcw, Search, Share2, ShoppingBag, Trash2, TrendingDown, TrendingUp, Undo2,
} from 'lucide-react';
import { api } from '../api.js';
import { copyText, Modal, PageSkeleton, toast } from '../components/ui.jsx';
import ImagePicker from '../components/ImagePicker.jsx';
import { moduleOn } from '../modules.js';
import { addDays, fmtDay, todayIso } from '../planner.js';
import { Count, MotionList } from '../motion.jsx';

// Wunschliste: things to buy some day. Paste a shop link and title, picture and price come along; the price is
// checked daily and a message goes out when it reaches the Wunschpreis. Linked to Finanzen and Inventar.
// CSS prefix `wl-`.

const PRIO = { 1: 'Muss her', 2: 'Wäre schön', 3: 'Irgendwann' };
const SORTS = {
  prio: ['Priorität', (a, b) => a.priority - b.priority || (b.created_at || 0) - (a.created_at || 0)],
  cheap: ['Preis aufsteigend', (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity)],
  dear: ['Preis absteigend', (a, b) => (b.price ?? -1) - (a.price ?? -1)],
  new: ['Neueste', (a, b) => (b.created_at || 0) - (a.created_at || 0)],
  drop: ['Preis gefallen', (a, b) => drop(b) - drop(a)],
};
const EXPENSE_CATS = ['Shopping', 'Technik & Homelab', 'Freizeit', 'Wohnen', 'Geschenke', 'Bildung', 'Gesundheit', 'Mobilität', 'Sonstiges'];
const pref = {
  get: (k, d) => { try { return localStorage.getItem(`wl-${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`wl-${k}`, v); } catch {} },
};
const money = (v, c = 'EUR') => (v == null ? '' : Number(v).toLocaleString('de-DE', { style: 'currency', currency: c || 'EUR' }));
const parseMoney = (v) => {
  const s = String(v ?? '').replace(/\s|€/g, '');
  if (!s) return null;
  const n = Number(s.includes(',') ? s.replace(/\.(?=\d{3}\b)/g, '').replace(',', '.') : s);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
};
const fmtMoneyInput = (v) => (v == null ? '' : String(v).replace('.', ','));
const isUrl = (s) => /^https?:\/\/\S+$/i.test(String(s || '').trim());
// share of the first recorded price the wish got cheaper (0 when not)
const drop = (w) => (w.first_price && w.price != null && w.price < w.first_price ? (w.first_price - w.price) / w.first_price : 0);
const pct = (x) => `${Math.round(x * 100)} %`;

// ---------- price history: one series, 2px line, dashed Wunschpreis, hover shows the day ----------

function PriceChart({ history, target, currency, height = 120 }) {
  const ref = useRef();
  const [hover, setHover] = useState(null);
  const [width, setWidth] = useState(420);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(160, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (history.length < 2) {
    return <p className="hint">{history.length ? `Bisher ein Preis (${money(history[0].price, currency)} am ${fmtDay(history[0].date, { day: 'numeric', month: 'numeric', year: '2-digit' })}). Der Verlauf entsteht mit der täglichen Preisprüfung.` : 'Noch kein Preis erfasst.'}</p>;
  }
  const pad = { l: 44, r: 8, t: 10, b: 20 };
  const t0 = Date.parse(history[0].date);
  const t1 = Date.parse(history[history.length - 1].date);
  const prices = history.map((h) => h.price).concat(target != null ? [target] : []);
  let lo = Math.min(...prices);
  let hi = Math.max(...prices);
  if (hi - lo < 1) { lo -= 1; hi += 1; }
  const span = hi - lo;
  lo = Math.max(0, lo - span * 0.12);
  hi += span * 0.12;
  const x = (iso) => pad.l + ((Date.parse(iso) - t0) / Math.max(1, t1 - t0)) * (width - pad.l - pad.r);
  const y = (p) => pad.t + (1 - (p - lo) / (hi - lo)) * (height - pad.t - pad.b);
  // prices hold until they change: steps, not slopes
  let d = '';
  history.forEach((h, i) => { d += i ? ` H${x(h.date).toFixed(1)} V${y(h.price).toFixed(1)}` : `M${x(h.date).toFixed(1)} ${y(h.price).toFixed(1)}`; });
  const ticks = [lo + (hi - lo) * 0.15, lo + (hi - lo) * 0.85];
  const onMove = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    let best = 0;
    history.forEach((h, i) => { if (Math.abs(x(h.date) - px) < Math.abs(x(history[best].date) - px)) best = i; });
    setHover(best);
  };
  const h = hover != null ? history[hover] : null;
  return (
    <div className="wl-chart" ref={ref}>
      <svg width={width} height={height} onPointerMove={onMove} onPointerLeave={() => setHover(null)} role="img" aria-label={`Preisverlauf von ${money(history[0].price, currency)} bis ${money(history[history.length - 1].price, currency)}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} className="wl-grid" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="wl-axis">{Math.round(t).toLocaleString('de-DE')} €</text>
          </g>
        ))}
        {target != null && (
          <g>
            <line x1={pad.l} x2={width - pad.r} y1={y(target)} y2={y(target)} className="wl-target" />
            <text x={width - pad.r} y={y(target) - 5} textAnchor="end" className="wl-axis">Wunschpreis</text>
          </g>
        )}
        <path d={d} className="wl-line" />
        <text x={pad.l} y={height - 4} className="wl-axis">{fmtDay(history[0].date, { day: 'numeric', month: 'numeric', year: '2-digit' })}</text>
        <text x={width - pad.r} y={height - 4} textAnchor="end" className="wl-axis">{fmtDay(history[history.length - 1].date, { day: 'numeric', month: 'numeric', year: '2-digit' })}</text>
        {h && (
          <g>
            <line x1={x(h.date)} x2={x(h.date)} y1={pad.t} y2={height - pad.b} className="wl-cross" />
            <circle cx={x(h.date)} cy={y(h.price)} r={4.5} className="wl-dot" />
          </g>
        )}
        <rect x={0} y={0} width={width} height={height} fill="transparent" />
      </svg>
      {h && (
        <div className="wl-tip" style={{ left: Math.min(Math.max(x(h.date), 70), width - 70) }}>
          <b>{money(h.price, currency)}</b><span>{fmtDay(h.date, { weekday: 'short', day: 'numeric', month: 'numeric', year: '2-digit' })}</span>
        </div>
      )}
    </div>
  );
}

// tiny trend for the cards: just the line, no axes
function Spark({ history }) {
  if (history.length < 2) return null;
  const w = 64;
  const hgt = 26;
  const ps = history.map((h) => h.price);
  const lo = Math.min(...ps);
  const hi = Math.max(...ps);
  const t0 = Date.parse(history[0].date);
  const t1 = Date.parse(history[history.length - 1].date);
  const x = (iso) => 1 + ((Date.parse(iso) - t0) / Math.max(1, t1 - t0)) * (w - 2);
  const y = (p) => (hi === lo ? hgt / 2 : 3 + (1 - (p - lo) / (hi - lo)) * (hgt - 6));
  let d = '';
  history.forEach((h, i) => { d += i ? ` H${x(h.date).toFixed(1)} V${y(h.price).toFixed(1)}` : `M${x(h.date).toFixed(1)} ${y(h.price).toFixed(1)}`; });
  return <svg width={w} height={hgt} className="wl-spark" aria-hidden="true"><path d={d} /></svg>;
}

// ---------- create / edit ----------

function WishModal({ wish, meta, onClose, onSaved, onDeleted, onBought }) {
  const isNew = !wish.id;
  const [v, setV] = useState(() => ({
    title: wish.title || '', url: wish.url || '', image: wish.image || null, shop: wish.shop || '', price: fmtMoneyInput(wish.price), target_price: fmtMoneyInput(wish.target_price),
    priority: wish.priority || 2, category: wish.category || '', note: wish.note || '', gift: !!wish.gift, track: wish.id ? !!wish.track : !!(wish.url && wish.price != null), currency: wish.currency || 'EUR',
  }));
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (patch) => setV((x) => ({ ...x, ...patch }));

  const reload = async () => {
    if (!isUrl(v.url)) return;
    setLoading(true);
    try {
      const p = await api.post('/api/wishlist/preview', { url: v.url.trim() });
      set({ title: v.title || p.title, image: v.image || p.image, shop: v.shop || p.shop, price: p.price != null ? fmtMoneyInput(p.price) : v.price, currency: p.currency, url: p.url, track: p.price != null ? true : v.track });
      toast(p.price != null ? `Preis gefunden: ${money(p.price, p.currency)}` : 'Seite gelesen, aber kein Preis gefunden');
    } catch (e) { toast(e.message, true); }
    setLoading(false);
  };
  const body = () => {
    const price = parseMoney(v.price);
    const target = parseMoney(v.target_price);
    if (Number.isNaN(price)) throw new Error('Der Preis ist keine Zahl');
    if (Number.isNaN(target)) throw new Error('Der Wunschpreis ist keine Zahl');
    return { ...v, price, target_price: target, url: v.url.trim() || null };
  };
  const save = async () => {
    setBusy(true);
    try {
      const b = body();
      const r = isNew ? await api.post('/api/wishlist', b) : await api.put(`/api/wishlist/${wish.id}`, b);
      onSaved(r, isNew); onClose();
    } catch (e) { toast(e.message, true); setBusy(false); }
  };
  const check = async () => {
    setLoading(true);
    try { const r = await api.post(`/api/wishlist/${wish.id}/check`); onSaved(r); set({ price: fmtMoneyInput(r.price) }); toast(r.price_error || `Aktueller Preis: ${money(r.price, r.currency)}`, !!r.price_error); } catch (e) { toast(e.message, true); }
    setLoading(false);
  };
  const setStatus = async (status) => {
    try { onSaved(await api.put(`/api/wishlist/${wish.id}`, { status })); onClose(); toast(status === 'dropped' ? 'Verworfen' : 'Wieder auf der Liste'); } catch (e) { toast(e.message, true); }
  };
  const remove = async () => {
    if (!window.confirm(`„${wish.title}“ löschen? Der Preisverlauf geht verloren.`)) return;
    await api.del(`/api/wishlist/${wish.id}`);
    onDeleted(wish.id); onClose();
  };

  return (
    <Modal title={isNew ? 'Neuer Wunsch' : wish.title} onClose={onClose} wide className="wl-modal" footer={(
      <>
        {!isNew && <button className="btn ghost danger" onClick={remove}><Trash2 size={15} /> Löschen</button>}
        {!isNew && wish.status === 'open' && <button className="btn ghost" onClick={() => setStatus('dropped')}>Verwerfen</button>}
        {!isNew && wish.status === 'dropped' && <button className="btn ghost" onClick={() => setStatus('open')}><RotateCcw size={15} /> Wieder aufnehmen</button>}
        <div className="spacer" />
        {!isNew && wish.status === 'open' && <button className="btn" onClick={() => { onClose(); onBought(wish); }}><ShoppingBag size={15} /> Gekauft</button>}
        <button className="btn primary" onClick={save} disabled={busy || !v.title.trim()}>{busy ? 'Speichere…' : 'Speichern'}</button>
      </>
    )}>
      <div className="wl-edit">
        <div className="fd-form">
          <label className="field"><span>Link zum Shop</span>
            <span className="wl-url">
              <input value={v.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://…" onKeyDown={(e) => e.key === 'Enter' && reload()} />
              <button type="button" className="btn" onClick={reload} disabled={!isUrl(v.url) || loading} title="Titel, Bild und Preis von der Seite übernehmen">{loading ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />} Lesen</button>
            </span>
          </label>
          <label className="field"><span>Was</span><input value={v.title} onChange={(e) => set({ title: e.target.value })} autoFocus={isNew && !v.title} /></label>
          <div className="fd-3">
            <label className="field"><span>Preis</span><input value={v.price} inputMode="decimal" onChange={(e) => set({ price: e.target.value })} placeholder="€" /></label>
            <label className="field"><span>Wunschpreis</span><input value={v.target_price} inputMode="decimal" onChange={(e) => set({ target_price: e.target.value })} placeholder="optional" /></label>
            <label className="field"><span>Shop</span><input value={v.shop} onChange={(e) => set({ shop: e.target.value })} placeholder="z. B. Thomann" /></label>
          </div>
          <div className="field"><span>Wie dringend</span>
            <div className="seg wl-prio">{[1, 2, 3].map((p) => <button key={p} type="button" className={v.priority === p ? 'on' : ''} onClick={() => set({ priority: p })}>{PRIO[p]}</button>)}</div>
          </div>
          <label className="field"><span>Kategorie</span>
            <input value={v.category} onChange={(e) => set({ category: e.target.value })} list="wl-cats" placeholder="z. B. Technik, Küche, Hobby" />
            <datalist id="wl-cats">{[...new Set([...meta.categories, 'Technik', 'Haushalt', 'Küche', 'Kleidung', 'Hobby', 'Bücher', 'Garten', 'Sport'])].map((c) => <option key={c} value={c} />)}</datalist>
          </label>
          <label className="field"><span>Notiz</span><textarea rows={2} value={v.note} onChange={(e) => set({ note: e.target.value })} placeholder="Größe, Farbe, Alternativen …" /></label>
          <label className="check"><input type="checkbox" checked={v.track} disabled={!isUrl(v.url)} onChange={(e) => set({ track: e.target.checked })} /> Preis täglich prüfen{v.target_price ? ' und melden, wenn der Wunschpreis erreicht ist' : ''}</label>
          <label className="check"><input type="checkbox" checked={v.gift} onChange={(e) => set({ gift: e.target.checked })} /> Geschenkidee (kommt beim Teilen mit)</label>
        </div>
        <div className="fd-form">
          <div className="field"><span>Bild</span><ImagePicker value={v.image} onChange={(image) => set({ image })} query={v.title} /></div>
          {!isNew && (
            <div className="wl-box">
              <div className="wl-box-head">
                <b>Preisverlauf</b>
                {wish.url && <button className="btn sm ghost" onClick={check} disabled={loading}>{loading ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} Jetzt prüfen</button>}
              </div>
              <PriceChart history={wish.history} target={wish.target_price} currency={wish.currency} />
              {wish.low_price != null && wish.history.length > 1 && <p className="hint">Tiefstpreis {money(wish.low_price, wish.currency)} · höchster {money(wish.high_price, wish.currency)}{wish.price_checked_at ? ` · zuletzt geprüft ${new Date(wish.price_checked_at).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}</p>}
              {wish.price_error && <p className="hint wl-err">Letzte Prüfung: {wish.price_error}</p>}
            </div>
          )}
          {!isNew && wish.status === 'bought' && (
            <div className="wl-box">
              <b>Gekauft am {fmtDay(wish.bought_at, { day: 'numeric', month: 'numeric', year: 'numeric' })}{wish.bought_price != null ? ` für ${money(wish.bought_price, wish.currency)}` : ''}</b>
              <div className="row wrap" style={{ gap: 8, marginTop: 6 }}>
                {wish.fin_tx_id && moduleOn('finance') && <Link className="badge ok" to="/finance/transactions">in Finanzen gebucht</Link>}
                {wish.inventory_id && moduleOn('inventory') && <Link className="badge ok" to={`/inventory?q=${encodeURIComponent(wish.title)}`}>im Inventar</Link>}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ---------- bought ----------

function BoughtModal({ wish, meta, onClose, onSaved }) {
  const [v, setV] = useState(() => ({
    price: fmtMoneyInput(wish.price), date: todayIso(), shop: wish.shop || '',
    book: moduleOn('finance') && pref.get('book', '1') === '1', category: pref.get('category', 'Shopping'),
    inventory: moduleOn('inventory') && meta.boards.length > 0 && pref.get('inventory', '1') === '1', board_id: Number(pref.get('board', '')) || meta.boards[0]?.id || '', warranty: addDays(todayIso(), 730), location: '',
  }));
  const set = (patch) => setV((x) => ({ ...x, ...patch }));
  const go = async () => {
    const price = parseMoney(v.price);
    if (Number.isNaN(price)) { toast('Der Preis ist keine Zahl', true); return; }
    try {
      const r = await api.post(`/api/wishlist/${wish.id}/bought`, {
        price, date: v.date, shop: v.shop,
        book: v.book ? { category: v.category } : null,
        inventory: v.inventory ? { board_id: v.board_id, warranty_until: v.warranty || null, location: v.location } : null,
      });
      if (moduleOn('finance')) pref.set('book', v.book ? '1' : '0');
      if (v.book) pref.set('category', v.category);
      if (moduleOn('inventory')) pref.set('inventory', v.inventory ? '1' : '0');
      if (v.inventory) pref.set('board', String(v.board_id));
      toast(['Gekauft', r.fin_tx_id && `${money(price, wish.currency)} gebucht`, r.inventory_id && 'im Inventar'].filter(Boolean).join(' · '));
      onSaved(r); onClose();
    } catch (e) { toast(e.message, true); }
  };
  const price = parseMoney(v.price);
  return (
    <Modal title={`„${wish.title}“ gekauft`} onClose={onClose} footer={(
      <><div className="spacer" /><button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={go} disabled={v.book && !price}><Check size={15} /> {v.book && price ? `${money(price, wish.currency)} buchen` : 'Als gekauft markieren'}</button></>
    )}>
      <div className="fd-form">
        <div className="fd-3">
          <label className="field"><span>Bezahlt</span><input value={v.price} inputMode="decimal" onChange={(e) => set({ price: e.target.value })} autoFocus placeholder="€" /></label>
          <label className="field"><span>Am</span><input type="date" value={v.date} onChange={(e) => set({ date: e.target.value })} /></label>
          <label className="field"><span>Bei</span><input value={v.shop} onChange={(e) => set({ shop: e.target.value })} /></label>
        </div>
        {moduleOn('finance') && <label className="check"><input type="checkbox" checked={v.book} onChange={(e) => set({ book: e.target.checked })} /> In Finanzen als Ausgabe buchen</label>}
        {v.book && (
          <div className="fd-2">
            <label className="field"><span>Kategorie</span><input value={v.category} list="wl-expcats" onChange={(e) => set({ category: e.target.value })} /><datalist id="wl-expcats">{EXPENSE_CATS.map((c) => <option key={c} value={c} />)}</datalist></label>
          </div>
        )}
        {moduleOn('inventory') && <label className="check"><input type="checkbox" checked={v.inventory} disabled={!meta.boards.length} onChange={(e) => set({ inventory: e.target.checked })} /> Ins Inventar übernehmen (mit Garantie-Erinnerung)</label>}
        {v.inventory && (
          <div className="fd-3">
            <label className="field"><span>Board</span><select value={v.board_id} onChange={(e) => set({ board_id: Number(e.target.value) })}>{meta.boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
            <label className="field"><span>Garantie bis</span><input type="date" value={v.warranty} onChange={(e) => set({ warranty: e.target.value })} /></label>
            <label className="field"><span>Standort</span><input value={v.location} onChange={(e) => set({ location: e.target.value })} placeholder="optional" /></label>
          </div>
        )}
        {v.inventory && <p className="hint">Vorgeschlagen sind 2 Jahre gesetzliche Gewährleistung; gibt der Hersteller länger Garantie, trag das Datum ein.</p>}
      </div>
    </Modal>
  );
}

// ---------- share as text ----------

function ShareModal({ wishes, onClose }) {
  const [onlyGifts, setOnlyGifts] = useState(() => wishes.some((w) => w.gift));
  const [prices, setPrices] = useState(true);
  const [links, setLinks] = useState(true);
  const list = wishes.filter((w) => !onlyGifts || w.gift).sort(SORTS.prio[1]);
  const txt = ['Meine Wunschliste', '', ...list.map((w) => `• ${w.title}${prices && w.price != null ? ` – ca. ${money(w.price, w.currency)}` : ''}${w.note ? ` (${w.note.split('\n')[0].slice(0, 80)})` : ''}${links && w.url ? `\n  ${w.url}` : ''}`)].join('\n');
  return (
    <Modal title="Wunschliste teilen" onClose={onClose} footer={<><div className="spacer" /><button className="btn" onClick={onClose}>Schließen</button><button className="btn primary" onClick={() => copyText(txt)} disabled={!list.length}><Copy size={15} /> Text kopieren</button></>}>
      <div className="fd-form">
        <p className="hint">Das Portal ist nur im Heimnetz erreichbar, darum wird die Liste als Text geteilt, z. B. per Messenger an die Familie.</p>
        <div className="row wrap" style={{ gap: 14 }}>
          <label className="check"><input type="checkbox" checked={onlyGifts} onChange={(e) => setOnlyGifts(e.target.checked)} /> nur Geschenkideen</label>
          <label className="check"><input type="checkbox" checked={prices} onChange={(e) => setPrices(e.target.checked)} /> Preise</label>
          <label className="check"><input type="checkbox" checked={links} onChange={(e) => setLinks(e.target.checked)} /> Links</label>
        </div>
        <textarea rows={12} readOnly value={list.length ? txt : 'Keine passenden Wünsche.'} className="fd-mono" />
      </div>
    </Modal>
  );
}

// ---------- page ----------

function WishCard({ w, onOpen, onBought, onReopen }) {
  const d = drop(w);
  const up = w.first_price && w.price != null && w.price > w.first_price;
  return (
    <div className={`wl-card ${w.status !== 'open' ? 'past' : ''}`} onClick={() => onOpen(w)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpen(w)}>
      <div className="wl-img" style={w.image ? { backgroundImage: `url(${w.image})` } : undefined}>
        {!w.image && <Gift size={34} />}
        {w.status === 'open' && w.priority === 1 && <span className="wl-flag">Muss her</span>}
        {w.reached && w.status === 'open' && <span className="wl-flag ok"><BellRing size={12} /> Wunschpreis</span>}
      </div>
      <div className="wl-body">
        <b className="wl-title">{w.title}</b>
        <small className="wl-meta">{[w.shop, w.category, w.gift && 'Geschenkidee'].filter(Boolean).join(' · ') || ' '}</small>
        {w.status === 'bought' ? (
          <div className="wl-bought"><Check size={14} /> gekauft {fmtDay(w.bought_at, { day: 'numeric', month: 'numeric', year: '2-digit' })}{w.bought_price != null ? ` · ${money(w.bought_price, w.currency)}` : ''}</div>
        ) : (
          <div className="wl-price-row">
            <span className="wl-price">{w.price != null ? money(w.price, w.currency) : <span className="faint">kein Preis</span>}</span>
            {d >= 0.01 && <span className="wl-trend down" title={`Erster Preis ${money(w.first_price, w.currency)}`}><TrendingDown size={13} /> {pct(d)}</span>}
            {up && <span className="wl-trend up" title={`Erster Preis ${money(w.first_price, w.currency)}`}><TrendingUp size={13} /></span>}
            <Spark history={w.history} />
          </div>
        )}
        {w.status === 'open' && w.target_price != null && !w.reached && <small className="wl-meta">Wunschpreis {money(w.target_price, w.currency)}{w.price != null ? ` · noch ${money(w.price - w.target_price, w.currency)}` : ''}</small>}
        <div className="wl-actions" onClick={(e) => e.stopPropagation()}>
          {w.status === 'open' && <button className="btn sm" onClick={() => onBought(w)}><ShoppingBag size={14} /> Gekauft</button>}
          {w.status !== 'open' && <button className="btn sm ghost" onClick={() => onReopen(w)}><Undo2 size={14} /> Wieder auf die Liste</button>}
          {w.url && <a className="btn sm icon ghost" href={w.url} target="_blank" rel="noreferrer" title="Im Shop öffnen" aria-label="Im Shop öffnen"><ExternalLink size={14} /></a>}
          <button className="btn sm icon ghost" onClick={() => onOpen(w)} aria-label="Bearbeiten"><MoreHorizontal size={15} /></button>
        </div>
      </div>
    </div>
  );
}

export default function Wishlist() {
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [status, setStatus] = useState('open');
  const [cat, setCat] = useState('');
  const [gifts, setGifts] = useState(false);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState(() => pref.get('sort', 'prio'));
  const [input, setInput] = useState('');
  const [reading, setReading] = useState(false);
  const [edit, setEdit] = useState(null);
  const [bought, setBought] = useState(null);
  const [share, setShare] = useState(false);
  const inputRef = useRef();

  const load = useCallback(() => api.get('/api/wishlist').then(setData).catch((e) => toast(e.message, true)), []);
  useEffect(() => { load(); }, [load]);
  // deep links: ?wish=id from the search and the price message, ?add=1 from the command palette
  useEffect(() => {
    if (!data) return;
    const id = Number(params.get('wish'));
    if (id) { const w = data.wishes.find((x) => x.id === id); if (w) { setStatus(w.status); setEdit(w); } }
    if (params.get('add') === '1') inputRef.current?.focus();
    if (params.get('wish') || params.get('add')) setParams({}, { replace: true });
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const saved = (w) => {
    setData((d) => (d ? { ...d, wishes: d.wishes.some((x) => x.id === w.id) ? d.wishes.map((x) => (x.id === w.id ? w : x)) : [w, ...d.wishes] } : d));
    setEdit((e) => (e && e.id === w.id ? w : e));
    load();
  };
  const add = async () => {
    const t = input.trim();
    if (!t) return;
    if (!isUrl(t)) { setEdit({ title: t }); setInput(''); return; }
    setReading(true);
    try {
      const p = await api.post('/api/wishlist/preview', { url: t });
      setEdit({ ...p, track: p.price != null });
    } catch (e) {
      toast(`${e.message}`, true);
      setEdit({ url: t, title: '' });
    }
    setReading(false);
    setInput('');
  };
  const reopen = async (w) => {
    const made = [w.fin_tx_id && 'die Buchung in Finanzen', w.inventory_id && 'den Inventar-Eintrag'].filter(Boolean);
    if (w.status === 'bought' && made.length && !window.confirm(`„${w.title}“ wieder auf die Liste setzen? Dabei werden ${made.join(' und ')} wieder entfernt.`)) return;
    try { saved(w.status === 'bought' ? await api.post(`/api/wishlist/${w.id}/reopen`, { undo: true }) : await api.put(`/api/wishlist/${w.id}`, { status: 'open' })); toast('Wieder auf der Liste'); } catch (e) { toast(e.message, true); }
  };

  const list = useMemo(() => {
    if (!data) return [];
    const term = q.trim().toLowerCase();
    return data.wishes.filter((w) => w.status === status && (!cat || w.category === cat) && (!gifts || w.gift)
      && (!term || [w.title, w.shop, w.category, w.note].some((x) => x && x.toLowerCase().includes(term))))
      .sort(status === 'open' ? SORTS[sort][1] : (a, b) => String(b.bought_at || b.updated_at).localeCompare(String(a.bought_at || a.updated_at)));
  }, [data, status, cat, gifts, q, sort]);

  if (!data) return <PageSkeleton />;
  const s = data.stats;
  const counts = { open: 0, bought: 0, dropped: 0 };
  for (const w of data.wishes) counts[w.status]++;
  const cats = [...new Set(data.wishes.filter((w) => w.status === status).map((w) => w.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de'));

  return (
    <div className="wl">
      <div className="page-head">
        <div>
          <h1>Wunschliste</h1>
          <div className="sub">{s.open ? `${s.open} ${s.open === 1 ? 'Wunsch' : 'Wünsche'} · zusammen ${money(s.total)}` : 'Was du dir irgendwann kaufen willst'}{s.reached ? ` · ${s.reached}× Wunschpreis erreicht` : ''}</div>
        </div>
        <div className="spacer" />
        <div className="seg">
          {[['open', 'Offen'], ['bought', 'Gekauft'], ['dropped', 'Verworfen']].map(([k, l]) => <button key={k} className={status === k ? 'on' : ''} onClick={() => { setStatus(k); setCat(''); }}>{l} <span className="seg-count">{counts[k]}</span></button>)}
        </div>
        <button className="btn" onClick={() => setShare(true)} disabled={!counts.open}><Share2 size={15} /> Teilen</button>
      </div>

      {s.open > 0 && status === 'open' && (
        <div className="wl-stats">
          <div className="card stat"><span className="stat-label">Alles zusammen</span><span className="stat-value"><Count>{money(s.total)}</Count></span><span className="stat-sub">{s.open} offene Wünsche</span></div>
          <div className="card stat"><span className="stat-label">Muss her</span><span className="stat-value"><Count>{money(s.must)}</Count></span><span className="stat-sub">höchste Priorität</span></div>
          <div className="card stat"><span className="stat-label">{new Date().getFullYear()} gekauft</span><span className="stat-value"><Count>{money(s.bought_year)}</Count></span><span className="stat-sub">von der Wunschliste</span></div>
        </div>
      )}

      <div className="wl-add">
        <div className="fd-shop-input">
          {reading ? <Loader2 size={18} className="faint spin" /> : <Link2 size={18} className="faint" />}
          <input ref={inputRef} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} disabled={reading}
            placeholder="Shop-Link einfügen – oder einfach aufschreiben, was du dir wünschst" aria-label="Neuer Wunsch" />
          <button className="btn sm primary" onClick={add} disabled={reading || !input.trim()}>{reading ? 'Lese Seite…' : isUrl(input) ? 'Übernehmen' : 'Hinzufügen'}</button>
        </div>
      </div>

      <div className="wl-tools">
        <div className="fd-tags">
          <button className={!cat && !gifts ? 'on' : ''} onClick={() => { setCat(''); setGifts(false); }}>Alle</button>
          <button className={gifts ? 'on' : ''} onClick={() => setGifts((g) => !g)}><Gift size={13} /> Geschenkideen</button>
          {cats.map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(cat === c ? '' : c)}>{c}</button>)}
        </div>
        <div className="spacer" />
        <div className="search wl-search"><Search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Suchen" /></div>
        {status === 'open' && (
          <select value={sort} onChange={(e) => { setSort(e.target.value); pref.set('sort', e.target.value); }} style={{ width: 'auto' }} aria-label="Sortierung">
            {Object.entries(SORTS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
          </select>
        )}
      </div>

      {list.length ? (
        <MotionList className="wl-grid">
          {list.map((w) => <WishCard key={w.id} w={w} onOpen={setEdit} onBought={setBought} onReopen={reopen} />)}
        </MotionList>
      ) : (
        <div className="empty">
          {status === 'bought' ? <Package size={30} /> : <Gift size={30} />}
          <div>{status === 'open' ? (data.wishes.some((w) => w.status === 'open') ? 'Nichts passt zum Filter.' : 'Noch keine Wünsche.') : status === 'bought' ? 'Noch nichts von der Liste gekauft.' : 'Nichts verworfen.'}</div>
          {status === 'open' && !counts.open && <p className="hint" style={{ marginTop: 6 }}>Füg oben einen Link aus einem Shop ein: Titel, Bild und Preis werden übernommen, der Preis täglich geprüft.</p>}
        </div>
      )}

      {edit && <WishModal wish={edit} meta={data} onClose={() => setEdit(null)} onSaved={saved} onDeleted={() => load()} onBought={setBought} />}
      {bought && <BoughtModal wish={bought} meta={data} onClose={() => setBought(null)} onSaved={saved} />}
      {share && <ShareModal wishes={data.wishes.filter((w) => w.status === 'open')} onClose={() => setShare(false)} />}
    </div>
  );
}
