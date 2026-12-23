import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  ArrowLeft, BedDouble, Bus, CalendarDays, Car, Check, ChevronDown, ChevronUp, Copy, Download, ExternalLink, Landmark, Lightbulb,
  Luggage, MapPin, Navigation, Paperclip, Pencil, Plane, Plus, RotateCcw, Search, Ship, ShoppingBag, Ticket, TrainFront, Trash2, Trees, Utensils,
  Wallet, X, AlertTriangle, Image as ImageIcon, Images, LayoutList, ArrowUpDown, Play, Undo2, Landmark as Bank, EyeOff, Eye,
  Plug, Banknote, Zap, Star, Compass, Clock, CloudRain, Sun, Snowflake, Thermometer, FileText, ShieldAlert, Sparkles, Frown, Annoyed, Meh, Smile, Laugh, BookOpen,
} from 'lucide-react';
import { api, uploadWithProgress } from '../api.js';
import { useAutosave } from '../autosave.js';
import { amountInput, counted, money, parseAmount } from '../format.js';
import { Bar, copyText, Field, LoadError, Modal, PageSkeleton, Skeleton, TabRow, opens, toast, useBusy, useLoad } from '../components/ui.jsx';
import { useTheme } from '../components/Layout.jsx';
import { Viewer } from './Photos.jsx';
import { TodayPanel, TodayPage } from '../components/TravelToday.jsx';
import { todayIso } from '../planner.js';
import { moduleOn } from '../modules.js';
import { MotionList, Unfold } from '../motion.jsx';

// ---------- constants & helpers ----------

const TRIP_COLORS = ['#2563eb', '#0891b2', '#16a34a', '#d97706', '#dc2626', '#db2777', '#9333ea', '#64748b'];
const DAY_COLORS = ['#2563eb', '#db2777', '#15803d', '#b45309', '#9333ea', '#0e7490', '#dc2626', '#4d7c0f']; // white numbers stand on them

const ITEM_KINDS = {
  sight: ['Sehenswürdigkeit', Landmark], food: ['Essen & Trinken', Utensils], activity: ['Aktivität', Ticket],
  nature: ['Natur & Strand', Trees], shopping: ['Einkaufen', ShoppingBag], other: ['Sonstiges', MapPin],
};
const BOOKING_KINDS = {
  stay: ['Unterkunft', BedDouble], flight: ['Flug', Plane], train: ['Zug', TrainFront], bus: ['Bus', Bus],
  car: ['Mietwagen / Auto', Car], ferry: ['Fähre', Ship], other: ['Sonstiges', Ticket],
};


const pad = (n) => String(n).padStart(2, '0');
const utc = (iso) => new Date(`${iso}T00:00:00Z`);
const addDays = (iso, n) => new Date(utc(iso).getTime() + n * 86400000).toISOString().slice(0, 10);
const diffDays = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
const fmt = (iso, opts) => utc(iso).toLocaleDateString('de-DE', { timeZone: 'UTC', ...opts });
const dayLabel = (iso) => fmt(iso, { weekday: 'short', day: 'numeric', month: 'short' });
const shortDate = (iso) => fmt(iso, { day: 'numeric', month: 'short' });
const rangeLabel = (a, b) => (a.slice(0, 4) === b.slice(0, 4)
  ? `${shortDate(a)} – ${fmt(b, { day: 'numeric', month: 'short', year: 'numeric' })}`
  : `${fmt(a, { dateStyle: 'medium' })} – ${fmt(b, { dateStyle: 'medium' })}`);

function dayList(trip) {
  const n = diffDays(trip.start_date, trip.end_date);
  return Array.from({ length: n + 1 }, (_, i) => addDays(trip.start_date, i));
}

function tripStatus(trip) {
  const t = todayIso();
  if (t < trip.start_date) return { kind: 'upcoming', days: diffDays(t, trip.start_date) };
  if (t > trip.end_date) return { kind: 'past' };
  return { kind: 'running', day: diffDays(trip.start_date, t) + 1, total: diffDays(trip.start_date, trip.end_date) + 1 };
}

const nightsLabel = (n) => (n === 1 ? '1 Nacht' : `${n} Nächte`);
const mapsLink = (p) => (p.lat != null && p.lng != null
  ? `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`
  : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.address || p.title)}`);
const fileUrl = (rel, download) => `/api/files/${download ? 'download' : 'raw'}?path=${encodeURIComponent(rel)}`;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- map ----------

const BED_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 20v-8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v8"/><path d="M4 10V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4"/><path d="M12 4v6"/><path d="M2 18h20"/></svg>';
const PLANE_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/></svg>';
const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

// points: [{ id, lat, lng, label, color, title, sub, stay, svg }], lines: [{ color, coords, solid }]
// extra: suggestions from "In der Nähe" [{ id, lat, lng, color, svg, title, sub, famous, have }], on their own layer
// onView({ s, w, n, e, zoom }) after every move, mapRef receives the Leaflet map
function TripMap({ points, lines, fitKey, center, selected, onSelect, fitTo, extra, extraSel, onExtra, onView, onMapClick, mapRef }) {
  const el = useRef();
  const map = useRef();
  const layer = useRef();
  const extraLayer = useRef();
  const tiles = useRef();
  const markers = useRef(new Map());
  const cb = useRef({});
  cb.current = { onView, onMapClick };
  const [theme] = useTheme();

  useEffect(() => {
    const m = L.map(el.current, { zoomControl: true, worldCopyJump: true });
    m.attributionControl.setPrefix(false);
    layer.current = L.layerGroup().addTo(m);
    extraLayer.current = L.layerGroup().addTo(m);
    map.current = m;
    if (mapRef) mapRef.current = m;
    m.setView([48, 10], 4);
    const report = () => {
      const b = m.getBounds();
      cb.current.onView?.({ s: b.getSouth(), w: b.getWest(), n: b.getNorth(), e: b.getEast(), zoom: m.getZoom() });
    };
    m.on('moveend', report);
    m.on('click', () => cb.current.onMapClick?.());
    report();
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    // left while still zooming: Leaflet would finish the zoom on the removed map and throw
    return () => { ro.disconnect(); m._animatingZoom = false; m.remove(); map.current = null; if (mapRef) mapRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // OpenStreetMap wants a referrer, which the portal's same-origin policy would otherwise drop
    tiles.current = L.tileLayer(TILES, {
      maxZoom: 19,
      referrerPolicy: 'strict-origin-when-cross-origin',
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>-Mitwirkende',
    }).addTo(map.current);
  }, []);

  useEffect(() => {
    const g = layer.current;
    g.clearLayers();
    markers.current.clear();
    for (const l of lines) if (l.coords.length > 1) L.polyline(l.coords, { color: l.color, weight: 3, opacity: 0.75, dashArray: l.solid ? null : '6 7' }).addTo(g);
    for (const p of points) {
      const icon = L.divIcon({
        className: 'tr-pin-wrap',
        html: `<span class="tr-pin ${p.stay || p.svg ? 'stay' : ''} ${selected === p.id ? 'on' : ''}" style="--c:${p.color}">${p.stay ? BED_SVG : p.svg || esc(p.label)}</span>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });
      const mk = L.marker([p.lat, p.lng], { icon, zIndexOffset: selected === p.id ? 1000 : p.stay ? -100 : 0 })
        .bindTooltip(`<strong>${esc(p.title)}</strong>${p.sub ? `<br><span>${esc(p.sub)}</span>` : ''}`, { direction: 'top', offset: [0, -14] })
        .addTo(g);
      mk.getElement()?.setAttribute('aria-label', p.title);
      if (onSelect) mk.on('click', () => onSelect(p.id));
      markers.current.set(p.id, mk);
    }
  }, [points, lines, selected, onSelect]);

  useEffect(() => {
    const g = extraLayer.current;
    g.clearLayers();
    for (const p of extra || []) {
      const on = extraSel === p.id;
      const icon = L.divIcon({
        className: 'tr-pin-wrap',
        html: `<span class="tr-sug ${on ? 'on' : ''} ${p.famous ? 'famous' : ''} ${p.have ? 'have' : ''}" style="--c:${p.color}">${p.svg}</span>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });
      const mk = L.marker([p.lat, p.lng], { icon, zIndexOffset: on ? 900 : p.famous ? -200 : -400 })
        .bindTooltip(`<strong>${esc(p.title)}</strong>${p.sub ? `<br><span>${esc(p.sub)}</span>` : ''}`, { direction: 'top', offset: [0, -13] })
        .addTo(g);
      mk.getElement()?.setAttribute('aria-label', p.title);
      if (onExtra) mk.on('click', () => onExtra(p.id)); // markers do not pass clicks on to the map
    }
  }, [extra, extraSel, onExtra]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const coords = (fitTo?.length ? fitTo : points).map((p) => [p.lat, p.lng]);
    if (coords.length > 1) m.fitBounds(L.latLngBounds(coords), { padding: [36, 36], maxZoom: 15 });
    else if (coords.length === 1) m.setView(coords[0], 14);
    else if (center) m.setView(center, 11);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  useEffect(() => {
    const mk = selected != null && markers.current.get(selected);
    if (mk) map.current.panTo(mk.getLatLng(), { animate: true });
  }, [selected]);

  // Leaflet owns the classes of its container, so the theme class sits on a wrapper
  return <div className={`tr-map ${theme === 'dark' ? 'dark' : ''}`}><div ref={el} className="tr-map-inner" /></div>;
}

// ---------- place search (OpenStreetMap) ----------

function PlaceSearch({ query, onQuery, onPick, near, placeholder }) {
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    const q = query.trim();
    if (q.length < 2) return;
    setBusy(true);
    setError('');
    try {
      const at = near?.lat != null ? `&lat=${near.lat}&lng=${near.lng}` : '';
      setResults(await api.get(`/api/travel/geocode?q=${encodeURIComponent(q)}${at}`));
    } catch (e) { setError(e.message); setResults(null); }
    setBusy(false);
  };
  return (
    <div className="tr-search">
      <div className="tr-search-row">
        <input aria-label="Ort suchen" value={query} placeholder={placeholder} onChange={(e) => { onQuery(e.target.value); setResults(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } }} />
        <button type="button" className="btn" onClick={run} disabled={busy || query.trim().length < 2}>
          {busy ? <span className="spinner sm" /> : <Search size={15} />} Suchen
        </button>
      </div>
      {error && <div className="error-box">{error}</div>}
      {results && (
        <div className="tr-search-res">
          {results.length ? results.map((r, i) => (
            <button type="button" key={i} onClick={() => { onPick(r); setResults(null); }}>
              <MapPin size={15} />
              <span><strong>{r.name}</strong><small>{r.address}</small></span>
            </button>
          )) : <div className="faint" style={{ padding: 10 }}>Nichts gefunden. Versuch es mit Ort und Stadt, z. B. „Kolosseum Rom“.</div>}
        </div>
      )}
    </div>
  );
}

// ---------- dialogs ----------

function ModalFoot({ onDelete, onClose, onSave, saving }) {
  return (
    <>
      {onDelete && <button className="btn danger" onClick={onDelete}><Trash2 size={15} /> Löschen</button>}
      <div className="spacer" />
      <button className="btn" onClick={onClose}>Abbrechen</button>
      <button className="btn primary" onClick={onSave} disabled={saving}>Speichern</button>
    </>
  );
}

// Deleting something whose costs were taken over into Finanzen: whether the expenses stay there is asked, not assumed.
// `rows` are its cost rows; onDelete('?finance=delete') takes them out of Finanzen as well.
function DeleteBooked({ title, children, rows, onDelete, onClose }) {
  const sum = money(rows.reduce((s, r) => s + r.cost, 0));
  return (
    <Modal title={title} onClose={onClose}
      footer={(
        <>
          <button className="btn" onClick={onClose}>Abbrechen</button>
          <div className="spacer" />
          <button className="btn danger" onClick={() => onDelete('?finance=delete')}>Auch in Finanzen löschen</button>
          <button className="btn primary" onClick={() => onDelete('')}>In Finanzen behalten</button>
        </>
      )}>
      {children}
      <p style={{ margin: 0 }}>{rows.length === 1 ? `In Finanzen steht dafür eine Ausgabe über ${sum}. Soll sie dort bleiben?` : `In Finanzen stehen dafür ${rows.length} Ausgaben, zusammen ${sum}. Sollen sie dort bleiben?`}</p>
    </Modal>
  );
}

// what is in Finanzen already: of the whole trip, of one kind of cost or of a single one
const bookedRows = (trip, type, id) => (moduleOn('finance') ? costRows(trip).filter((r) => r.fin && (!type || r.type === type) && (!id || r.id === id)) : []);

// shown in the form of a cost that is in Finanzen
function BookedHint({ value }) {
  if (!value.fin_tx_id || !moduleOn('finance')) return null;
  return <div className="hint" style={{ marginTop: 10 }}>In Finanzen gebucht – {parseAmount(value.cost) ? 'Änderungen werden dort übernommen.' : 'ohne Preis wird die Ausgabe dort gelöscht.'}</div>;
}

function TripModal({ trip, onClose, onSaved }) {
  const navigate = useNavigate();
  const [v, setV] = useState(() => {
    const start = addDays(todayIso(), 30);
    return { color: TRIP_COLORS[0], start_date: start, end_date: addDays(start, 6), destination: '', ...trip };
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k, val) => setV((s) => {
    const next = { ...s, [k]: val };
    // moving the start keeps the length of the trip
    if (k === 'start_date' && s.start_date && s.end_date && val && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
      next.end_date = addDays(val, Math.max(0, diffDays(s.start_date, s.end_date)));
    }
    return next;
  });
  const save = async (e) => {
    e?.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const r = v.id ? await api.put(`/api/travel/trips/${v.id}`, v) : await api.post('/api/travel/trips', v);
      if (r.moved) toast(r.moved === 1 ? '1 Eintrag lag außerhalb der neuen Daten und ist jetzt unter „Ideen“' : `${r.moved} Einträge lagen außerhalb der neuen Daten und sind jetzt unter „Ideen“`);
      onSaved(r);
    } catch (err) { setError(err.message); setSaving(false); }
  };
  const [asking, setAsking] = useState(false);
  const booked = v.id ? bookedRows(trip) : [];
  const del = async (query = '') => {
    try {
      await api.del(`/api/travel/trips/${v.id}${query}`);
      toast('Reise gelöscht');
      navigate('/travel');
    } catch (err) { toast(err.message, true); }
  };
  const remove = () => {
    if (booked.length) setAsking(true);
    else if (window.confirm(`Reise „${trip.title}“ mit Plan, Buchungen und Packliste wirklich löschen? Angehängte Dateien bleiben unter Dateien erhalten.`)) del();
  };
  const nights = v.start_date && v.end_date ? diffDays(v.start_date, v.end_date) : null;
  if (asking) {
    return (
      <DeleteBooked title={`Reise „${trip.title}“ löschen`} rows={booked} onDelete={del} onClose={() => setAsking(false)}>
        <p style={{ marginTop: 0 }}>Plan, Buchungen und Packliste werden gelöscht. Angehängte Dateien bleiben unter Dateien erhalten.</p>
      </DeleteBooked>
    );
  }
  return (
    <Modal wide title={v.id ? 'Reise bearbeiten' : 'Neue Reise'} onClose={onClose}
      footer={<ModalFoot onDelete={v.id && remove} onClose={onClose} onSave={save} saving={saving} />}>
      <form className="form-grid" onSubmit={save}>
        <Field field={{ key: 'title', label: 'Name der Reise', required: true, placeholder: 'z. B. Sommerurlaub Italien', full: true }} value={v.title} onChange={set} />
        <div className="field full">
          <span>Reiseziel</span>
          <PlaceSearch query={v.destination || ''} placeholder="Stadt, Region oder Land"
            onQuery={(q) => setV((s) => ({ ...s, destination: q, lat: null, lng: null }))}
            onPick={(r) => setV((s) => ({ ...s, destination: r.name, lat: r.lat, lng: r.lng }))} />
          <span className="hint">{v.lat != null ? <><MapPin size={12} /> Auf der Karte gefunden: dort startet die Karte, und die Ortssuche bevorzugt Treffer in der Nähe.</> : 'Optional: suchen, damit die Karte gleich am Ziel startet.'}</span>
        </div>
        <Field field={{ key: 'start_date', label: 'Anreise', type: 'date', required: true }} value={v.start_date} onChange={set} />
        <Field field={{ key: 'end_date', label: 'Abreise', type: 'date', required: true, hint: nights != null && nights >= 0 ? `${counted(nights + 1, 'Tag', 'Tage')}, ${nightsLabel(nights)}` : undefined }} value={v.end_date} onChange={set} />
        <Field field={{ key: 'budget', label: 'Budget (€)', type: 'money', placeholder: 'optional' }} value={v.budget} onChange={set} />
        <div className="field full">
          <span>Farbe</span>
          <div className="tr-colors">
            {TRIP_COLORS.map((c) => (
              <button type="button" key={c} className={v.color === c ? 'on' : ''} style={{ background: c }} onClick={() => set('color', c)} aria-label={c} aria-pressed={v.color === c}>
                {v.color === c && <Check size={14} />}
              </button>
            ))}
          </div>
        </div>
        <Field field={{ key: 'notes', label: 'Notizen', type: 'textarea', full: true, placeholder: 'Mitreisende, Ideen, Visa, Impfungen …' }} value={v.notes} onChange={set} />
        <button type="submit" hidden />
      </form>
      {v.id && <div className="faint" style={{ marginTop: 10, fontSize: 12.5 }}>Verschiebst du die Daten, wandert der Tagesplan mit.</div>}
      {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
    </Modal>
  );
}

function ItemModal({ trip, item, onClose, onSaved }) {
  const days = dayList(trip);
  const [v, setV] = useState(() => ({ kind: 'sight', ...item, day: item.day || '', files: item.files || [] }));
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState([]); // chosen files, uploaded on save
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k, val) => setV((s) => ({ ...s, [k]: val }));
  const save = async (e) => {
    e?.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const { files: _f, ...body } = { ...v, day: v.day || null };
      const saved = v.id ? await api.put(`/api/travel/items/${v.id}`, body) : await api.post(`/api/travel/trips/${trip.id}/items`, body);
      setV((s) => ({ ...s, id: saved.id })); // a failed upload must not create the item twice
      if (pending.length) {
        const fd = new FormData();
        for (const f of pending) fd.append('files', f);
        setProgress(0);
        await uploadWithProgress(`/api/travel/items/${saved.id}/files`, fd, setProgress);
      }
      onSaved();
    } catch (err) { setError(err.message); setSaving(false); setProgress(null); }
  };
  const detach = async (f) => {
    if (!window.confirm(`„${f.file.split('/').pop()}“ von diesem Eintrag lösen? Die Datei bleibt unter Dateien gespeichert.`)) return;
    try {
      await api.del(`/api/travel/item-files/${f.id}`);
      setV((s) => ({ ...s, files: s.files.filter((x) => x.id !== f.id) }));
    } catch (err) { toast(err.message, true); }
  };
  const [asking, setAsking] = useState(false);
  const booked = v.id ? bookedRows(trip, 'item', v.id) : [];
  const del = async (query = '') => {
    try {
      await api.del(`/api/travel/items/${v.id}${query}`);
      onSaved('Gelöscht');
    } catch (err) { toast(err.message, true); }
  };
  const remove = () => {
    if (booked.length) setAsking(true);
    else if (window.confirm(`„${item.title}“ aus dem Plan löschen?`)) del();
  };
  if (asking) return <DeleteBooked title={`„${item.title}“ aus dem Plan löschen`} rows={booked} onDelete={del} onClose={() => setAsking(false)} />;
  const dayOpts = [['', 'Ideen (noch ohne Tag)'], ...days.map((d, i) => [d, `Tag ${i + 1} · ${dayLabel(d)}`])];
  return (
    <Modal wide title={v.id ? 'Eintrag bearbeiten' : 'Ort oder Aktivität hinzufügen'} onClose={onClose}
      footer={<ModalFoot onDelete={v.id && remove} onClose={onClose} onSave={save} saving={saving} />}>
      <div className="tr-kinds" role="group" aria-label="Art">
        {Object.entries(ITEM_KINDS).map(([k, [label, Icon]]) => (
          <button key={k} type="button" className={v.kind === k ? 'on' : ''} onClick={() => set('kind', k)}><Icon size={15} /> {label}</button>
        ))}
      </div>
      <form className="form-grid" onSubmit={save}>
        <div className="field full">
          <span>Ort suchen</span>
          <PlaceSearch query={query} onQuery={setQuery} near={trip} placeholder="z. B. Trevi-Brunnen oder Restaurantname"
            onPick={(r) => setV((s) => ({ ...s, title: s.title || r.name, address: r.short || r.address, lat: r.lat, lng: r.lng }))} />
          {v.lat != null && (
            <div className="tr-picked">
              <MapPin size={14} /> <span>{v.address || `${v.lat.toFixed(5)}, ${v.lng.toFixed(5)}`}</span>
              <button type="button" className="btn sm ghost" onClick={() => setV((s) => ({ ...s, address: null, lat: null, lng: null }))}><X size={14} /> Entfernen</button>
            </div>
          )}
        </div>
        <Field field={{ key: 'title', label: 'Titel', required: true, full: true }} value={v.title} onChange={set} />
        <Field field={{ key: 'day', label: 'Tag', type: 'select', options: dayOpts }} value={v.day} onChange={set} />
        <Field field={{ key: 'time', label: 'Uhrzeit', type: 'time' }} value={v.time} onChange={set} />
        <Field field={{ key: 'cost', label: 'Kosten (€)', type: 'money', placeholder: 'Eintritt, Essen …' }} value={v.cost} onChange={set} />
        <Field field={{ key: 'url', label: 'Link', placeholder: 'Webseite, Tickets …' }} value={v.url} onChange={set} />
        {v.lat == null && <Field field={{ key: 'address', label: 'Adresse (ohne Karte)', full: true }} value={v.address} onChange={set} />}
        <Field field={{ key: 'notes', label: 'Notizen', type: 'textarea', full: true, placeholder: 'Öffnungszeiten, Reservierung, Tipps …' }} value={v.notes} onChange={set} />
        <div className="field full">
          <span>Dateien (Buchungsbestätigung, Tickets, Codes)</span>
          {(v.files.length > 0 || pending.length > 0) && (
            <div className="tr-files">
              {v.files.map((f) => (
                <div key={f.id} className="tr-picked">
                  <Paperclip size={14} /> <a href={fileUrl(f.file)} target="_blank" rel="noreferrer">{f.file.split('/').pop()}</a>
                  <a className="btn sm icon ghost" href={fileUrl(f.file, true)} download title="Herunterladen" aria-label="Herunterladen"><Download size={14} /></a>
                  <button type="button" className="btn sm ghost" onClick={() => detach(f)}><X size={14} /> Lösen</button>
                </div>
              ))}
              {pending.map((f, i) => (
                <div key={`p${i}`} className="tr-picked pending">
                  <Plus size={14} /> <span>{f.name}</span>
                  <button type="button" className="btn sm ghost" onClick={() => setPending((p) => p.filter((_, j) => j !== i))}><X size={14} /> Weg</button>
                </div>
              ))}
            </div>
          )}
          <input type="file" multiple onChange={(e) => { const add = [...e.target.files]; e.target.value = ''; setPending((p) => [...p, ...add]); }} />
          <span className="hint">{pending.length ? `${pending.length} neue ${pending.length === 1 ? 'Datei wird' : 'Dateien werden'} beim Speichern hochgeladen. ` : ''}Abgelegt unter Dateien › Reisen › {trip.title}.</span>
          {progress != null && <Bar value={progress * 100} />}
        </div>
        <button type="submit" hidden />
      </form>
      <BookedHint value={v} />
      {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
    </Modal>
  );
}

function BookingModal({ trip, booking, onClose, onSaved }) {
  const [v, setV] = useState(() => {
    const kind = booking.kind || 'stay';
    return { kind, start_date: trip.start_date, end_date: kind === 'stay' ? trip.end_date : '', ...booking };
  });
  const [query, setQuery] = useState('');
  const [file, setFile] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k, val) => setV((s) => ({ ...s, [k]: val }));
  const stay = v.kind === 'stay';
  const setKind = (k) => setV((s) => ({ ...s, kind: k, ...(k === 'stay' && !s.end_date ? { end_date: trip.end_date } : {}) }));

  const save = async (e) => {
    e?.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const saved = v.id ? await api.put(`/api/travel/bookings/${v.id}`, v) : await api.post(`/api/travel/trips/${trip.id}/bookings`, v);
      setV((s) => ({ ...s, id: saved.id })); // a failed upload must not create the booking twice
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        setProgress(0);
        await uploadWithProgress(`/api/travel/bookings/${saved.id}/file`, fd, setProgress);
      }
      onSaved();
    } catch (err) { setError(err.message); setSaving(false); setProgress(null); }
  };
  const [asking, setAsking] = useState(false);
  const booked = v.id ? bookedRows(trip, 'booking', v.id) : [];
  const del = async (query = '') => {
    try {
      await api.del(`/api/travel/bookings/${v.id}${query}`);
      onSaved('Gelöscht');
    } catch (err) { toast(err.message, true); }
  };
  const remove = () => {
    if (booked.length) setAsking(true);
    else if (window.confirm(`„${booking.title}“ löschen?`)) del();
  };
  const detach = async () => {
    try { await api.del(`/api/travel/bookings/${v.id}/file`); } catch (err) { setError(err.message); return; }
    set('file', null);
  };
  const unlink = async () => {
    if (!window.confirm('Verknüpfung mit AirTrail lösen? Der Flug bleibt in AirTrail gespeichert.')) return;
    try { await api.del(`/api/travel/bookings/${v.id}/airtrail`); } catch (err) { setError(err.message); return; }
    set('airtrail_id', null);
  };
  if (asking) return <DeleteBooked title={`„${booking.title}“ löschen`} rows={booked} onDelete={del} onClose={() => setAsking(false)} />;

  return (
    <Modal wide title={v.id ? 'Buchung bearbeiten' : 'Neue Buchung'} onClose={onClose}
      footer={<ModalFoot onDelete={v.id && remove} onClose={onClose} onSave={save} saving={saving} />}>
      <div className="tr-kinds" role="group" aria-label="Art">
        {Object.entries(BOOKING_KINDS).map(([k, [label, Icon]]) => (
          <button key={k} type="button" className={v.kind === k ? 'on' : ''} onClick={() => setKind(k)}><Icon size={15} /> {label}</button>
        ))}
      </div>
      <form className="form-grid" onSubmit={save}>
        {stay ? (
          <>
            <div className="field full">
              <span>Unterkunft suchen</span>
              <PlaceSearch query={query} onQuery={setQuery} near={trip} placeholder="Hotelname oder Adresse"
                onPick={(r) => setV((s) => ({ ...s, title: s.title || r.name, address: r.short || r.address, lat: r.lat, lng: r.lng }))} />
            </div>
            <Field field={{ key: 'title', label: 'Name der Unterkunft', required: true }} value={v.title} onChange={set} />
            <Field field={{ key: 'address', label: 'Adresse' }} value={v.address} onChange={(k, val) => setV((s) => ({ ...s, address: val, lat: null, lng: null }))} />
            <Field field={{ key: 'start_date', label: 'Check-in', type: 'date' }} value={v.start_date} onChange={set} />
            <Field field={{ key: 'start_time', label: 'Check-in ab', type: 'time' }} value={v.start_time} onChange={set} />
            <Field field={{ key: 'end_date', label: 'Check-out', type: 'date' }} value={v.end_date} onChange={set} />
            <Field field={{ key: 'end_time', label: 'Check-out bis', type: 'time' }} value={v.end_time} onChange={set} />
          </>
        ) : (
          <>
            <Field field={{ key: 'from_place', label: 'Von', placeholder: 'z. B. Frankfurt (FRA)' }} value={v.from_place} onChange={set} />
            <Field field={{ key: 'to_place', label: 'Nach', placeholder: 'z. B. Rom (FCO)' }} value={v.to_place} onChange={set} />
            <Field field={{ key: 'title', label: 'Bezeichnung', placeholder: v.kind === 'flight' ? 'z. B. LH 232' : v.kind === 'car' ? 'z. B. Sixt, VW Golf' : 'optional', full: true }} value={v.title} onChange={set} />
            <Field field={{ key: 'start_date', label: v.kind === 'car' ? 'Abholung' : 'Abfahrt', type: 'date' }} value={v.start_date} onChange={set} />
            <Field field={{ key: 'start_time', label: 'Uhrzeit', type: 'time' }} value={v.start_time} onChange={set} />
            <Field field={{ key: 'end_date', label: v.kind === 'car' ? 'Rückgabe' : 'Ankunft', type: 'date' }} value={v.end_date} onChange={set} />
            <Field field={{ key: 'end_time', label: 'Uhrzeit', type: 'time' }} value={v.end_time} onChange={set} />
          </>
        )}
        <Field field={{ key: 'booking_ref', label: 'Buchungsnummer', placeholder: 'Bestätigungs- oder Buchungscode' }} value={v.booking_ref} onChange={set} />
        <Field field={{ key: 'cost', label: 'Preis (€)', type: 'money' }} value={v.cost} onChange={set} />
        <Field field={{ key: 'url', label: 'Link', placeholder: 'Buchungsseite, Check-in …', full: true }} value={v.url} onChange={set} />
        <Field field={{ key: 'paid', label: 'Bereits bezahlt', type: 'checkbox' }} value={v.paid} onChange={set} />
        <div className="field full">
          <span>Dokument (Ticket, Bestätigung)</span>
          {v.file && !file ? (
            <div className="tr-picked">
              <Paperclip size={14} /> <a href={fileUrl(v.file)} target="_blank" rel="noreferrer">{v.file.split('/').pop()}</a>
              <button type="button" className="btn sm ghost" onClick={detach}><X size={14} /> Lösen</button>
            </div>
          ) : (
            <input type="file" onChange={(e) => setFile(e.target.files[0] || null)} />
          )}
          <span className="hint">Wird unter Dateien › Reisen › {trip.title} abgelegt.</span>
          {progress != null && <Bar value={progress * 100} />}
        </div>
        <Field field={{ key: 'notes', label: 'Notizen', type: 'textarea', full: true, placeholder: 'Gepäck, Sitzplatz, Anfahrt, Schlüsselübergabe …' }} value={v.notes} onChange={set} />
        {v.kind === 'flight' && v.airtrail_id && (
          <div className="field full">
            <span>AirTrail</span>
            <div className="tr-picked">
              <Check size={14} /> <span>In AirTrail eingetragen. Änderungen hier ändern den Flug dort nicht.</span>
              <button type="button" className="btn sm ghost" onClick={unlink}><X size={14} /> Verknüpfung lösen</button>
            </div>
          </div>
        )}
        <button type="submit" hidden />
      </form>
      <BookedHint value={v} />
      {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
    </Modal>
  );
}

// ---------- shared bits of the app-like layout ----------

const coverUrl = (id) => `/api/immich/thumb/${id}?size=preview`;
const thumbUrl = (id) => `/api/immich/thumb/${id}`;

function km(a, b) {
  const R = 6371;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const distLabel = (d) => (d < 1 ? `${Math.round(d * 100) * 10} m` : `${d.toLocaleString('de-DE', { maximumFractionDigits: d < 10 ? 1 : 0 })} km`);

// cover photo from Immich, or a gradient in the trip color
// cover photo from the internet (stored by the portal) or from Immich
const coverSrc = (trip) => (trip.cover_file ? `/api/travel/trips/${trip.id}/cover-image?v=${encodeURIComponent(trip.cover_file)}` : trip.cover ? coverUrl(trip.cover) : null);
const coverCredit = (trip) => { try { return trip.cover_credit ? JSON.parse(trip.cover_credit) : null; } catch { return null; } };

function Cover({ trip, className = '', children }) {
  const src = coverSrc(trip);
  const [failed, setFailed] = useState(null);
  const photo = src && failed !== src;
  return (
    <div className={`tr-cover ${photo ? 'photo' : ''} ${className}`} style={{ '--acc': trip.color || 'var(--accent)' }}>
      {photo ? <img src={src} alt="" loading="lazy" onError={() => setFailed(src)} /> : <Plane className="tr-cover-plane" size={120} strokeWidth={1.2} />}
      <div className="tr-cover-shade" />
      {children}
    </div>
  );
}

function Countdown({ trip }) {
  const s = tripStatus(trip);
  if (s.kind === 'upcoming') {
    if (s.days === 0) return <div className="tr-count"><strong>Heute</strong><span>geht's los</span></div>;
    return <div className="tr-count"><strong>{s.days}</strong><span>{s.days === 1 ? 'Tag noch' : 'Tage noch'}</span></div>;
  }
  if (s.kind === 'running') return <div className="tr-count"><strong>Tag {s.day}</strong><span>von {s.total}</span></div>;
  return null;
}

function Ring({ value, size = 56, stroke = 6, children }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value || 0));
  return (
    <div className="tr-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-3)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={v >= 1 ? 'var(--ok)' : 'var(--accent)'} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - v)} transform={`rotate(-90 ${size / 2} ${size / 2})`} style={{ transition: 'stroke-dashoffset .4s' }} />
      </svg>
      <span>{children}</span>
    </div>
  );
}

// ---------- cover picker ----------

function CoverModal({ trip, onClose, onSaved }) {
  const [q, setQ] = useState(trip.destination || '');
  const [items, setItems] = useState(null);
  const [own, setOwn] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [web, setWeb] = useState(null); // { items, nextPage, q }
  const [webError, setWebError] = useState('');
  const [webBusy, setWebBusy] = useState(false);
  const [saving, setSaving] = useState(null);
  const credit = coverCredit(trip);

  const searchWeb = useCallback(async (term, page = 1) => {
    setWebBusy(true);
    setWebError('');
    try {
      const r = await api.get(`/api/travel/webimages/search?q=${encodeURIComponent(term)}&page=${page}`);
      setWeb((w) => ({ ...r, q: term, items: page > 1 && w ? [...w.items, ...r.items] : r.items }));
    } catch (e) { setWebError(e.message); }
    setWebBusy(false);
  }, []);

  const searchImmich = useCallback(async (term) => {
    setBusy(true);
    setError('');
    try {
      const r = await api.get(`/api/immich/library?q=${encodeURIComponent(term)}&type=IMAGE`);
      setItems(r.items || []);
    } catch (e) { setError(e.code === 'not_configured' ? 'Immich ist noch nicht verbunden. Richte es unter Einstellungen › Immich ein.' : e.message); setItems([]); }
    setBusy(false);
  }, []);

  const search = useCallback((term) => {
    const t = term.trim();
    if (!t) return;
    searchImmich(t);
    searchWeb(t);
  }, [searchImmich, searchWeb]);

  const pickWeb = async (p) => {
    setSaving(p.id);
    setWebError('');
    try {
      await api.post(`/api/travel/trips/${trip.id}/cover/web`, { id: p.id });
      onSaved('Titelbild gesetzt');
    } catch (e) { setWebError(e.message); setSaving(null); }
  };

  useEffect(() => {
    api.get(`/api/travel/trips/${trip.id}/photos`).then((r) => setOwn((r.items || []).filter((x) => x.type === 'IMAGE').slice(0, 24))).catch(() => {});
    const dest = (trip.destination || '').trim();
    if (!dest) return;
    // "Dublin" alone finds the lions of Dublin zoo; "Dublin Ireland" finds Dublin. The country comes from the place search, in English.
    const at = trip.lat != null ? `&lat=${trip.lat}&lng=${trip.lng}` : '';
    api.get(`/api/travel/geocode?q=${encodeURIComponent(dest)}${at}&lang=en`).then((list) => {
      const parts = String(list?.[0]?.address || '').split(',').map((x) => x.trim()).filter(Boolean);
      const country = parts.length > 1 ? parts[parts.length - 1] : '';
      return country && !dest.toLowerCase().includes(country.toLowerCase()) ? `${dest} ${country}` : dest;
    }).catch(() => dest).then((term) => { setQ(term); search(term); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = async (asset) => {
    try { await api.put(`/api/travel/trips/${trip.id}/cover`, { asset }); } catch (err) { toast(err.message, true); return; }
    onSaved(asset ? 'Titelbild gesetzt' : 'Titelbild entfernt');
  };

  const grid = (list) => (
    <div className="tr-cover-grid">
      {list.map((p) => (
        <button aria-label="Dieses Foto als Titelbild" key={p.id} className={trip.cover === p.id ? 'on' : ''} onClick={() => pick(p.id)}><img src={thumbUrl(p.id)} alt="" loading="lazy" /></button>
      ))}
    </div>
  );

  return (
    <Modal wide title="Titelbild wählen" onClose={onClose}
      footer={(
        <>
          {(trip.cover || trip.cover_file) && <button className="btn danger" onClick={() => pick(null)}><Trash2 size={15} /> Titelbild entfernen</button>}
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Schließen</button>
        </>
      )}>
      {own.length > 0 && (
        <>
          <h3 className="tr-sub-h">Fotos von dieser Reise</h3>
          {grid(own)}
        </>
      )}
      {credit && (
        <div className="tr-credit">
          <ImageIcon size={14} />
          <span>
            Aktuelles Titelbild: {credit.url ? <a href={credit.url} target="_blank" rel="noreferrer">{credit.title || 'Foto'}</a> : credit.title || 'Foto'}
            {credit.creator && <> von {credit.creatorUrl ? <a href={credit.creatorUrl} target="_blank" rel="noreferrer">{credit.creator}</a> : credit.creator}</>}
            {' · '}{credit.licenseUrl ? <a href={credit.licenseUrl} target="_blank" rel="noreferrer">{credit.license}</a> : credit.license}{credit.source ? ` · ${credit.source}` : ''}
          </span>
        </div>
      )}
      <form className="tr-search-row" onSubmit={(e) => { e.preventDefault(); search(q); }}>
        <input aria-label="Fotos suchen" value={q} onChange={(e) => setQ(e.target.value)} placeholder="z. B. Rom, Strand, Berge, Sonnenuntergang" />
        <button className="btn" type="submit" disabled={busy || webBusy}>{busy || webBusy ? <span className="spinner sm" /> : <Search size={15} />} Suchen</button>
      </form>

      <h3 className="tr-sub-h" style={{ marginTop: 16 }}>Aus dem Internet <span className="faint">· freie Fotos von Flickr, Wikimedia & Co. über Openverse</span></h3>
      {webError && <div className="error-box" style={{ marginTop: 10 }}>{webError}</div>}
      {web && (web.items.length ? (
        <>
          <div className="tr-cover-grid web">
            {web.items.map((p) => (
              <button key={p.id} className={trip.cover_file?.includes(`-${p.id.replace(/-/g, '')}.`) ? 'on' : ''}
                onClick={() => pickWeb(p)} disabled={saving != null} title={[p.title, p.creator && `von ${p.creator}`, p.license, p.source].filter(Boolean).join(' · ')}>
                <img src={p.thumb} alt={p.title} loading="lazy" referrerPolicy="no-referrer" />
                <small>{p.creator || p.source}</small>
                {saving === p.id && <span className="tr-cover-busy"><span className="spinner sm" /></span>}
              </button>
            ))}
          </div>
          {web.nextPage && <button className="btn sm" onClick={() => searchWeb(web.q, web.nextPage)} disabled={webBusy}>{webBusy ? <span className="spinner sm" /> : <Plus size={14} />} Mehr Fotos</button>}
        </>
      ) : !webBusy && web.q && <div className="faint" style={{ padding: '6px 0 14px' }}>Keine Fotos gefunden.</div>)}
      {web?.items.length > 0 && <div className="hint" style={{ marginTop: 6 }}>Genauer suchen hilft, gern auf Englisch, z. B. „Dublin Temple Bar“, „Cliffs of Moher“ oder „Rome Colosseum“.</div>}

      <h3 className="tr-sub-h" style={{ marginTop: 16 }}>Aus Immich</h3>
      {error && <div className="error-box" style={{ marginTop: 10 }}>{error}</div>}
      {items && !error && (items.length ? grid(items.slice(0, 60)) : <div className="faint" style={{ padding: '14px 0' }}>Keine Fotos gefunden.</div>)}
      <div className="hint" style={{ marginTop: 10 }}>Immich nutzt die intelligente Suche: Du kannst auch beschreiben, was auf dem Bild zu sehen sein soll. Ein Foto aus dem Internet lädt Nexus einmal herunter und speichert es bei der Reise; Urheber und Lizenz stehen dann oben im Dialog.</div>
    </Modal>
  );
}

// ---------- trip list ----------

function TripTile({ trip }) {
  const nights = diffDays(trip.start_date, trip.end_date);
  const s = tripStatus(trip);
  return (
    <Link to={`/travel/${trip.id}`} className="tr-tile">
      <Cover trip={trip} className="tr-tile-cover">
        {s.kind !== 'past' && <span className={`tr-pill ${s.kind}`}>{s.kind === 'running' ? `Tag ${s.day}/${s.total}` : s.days === 0 ? 'heute' : s.days === 1 ? 'morgen' : `in ${s.days} Tagen`}</span>}
      </Cover>
      <div className="tr-tile-body">
        <strong>{trip.title}</strong>
        <span>{[trip.destination, rangeLabel(trip.start_date, trip.end_date)].filter(Boolean).join(' · ')}</span>
        <span className="tr-tile-facts">
          {counted(nights + 1, 'Tag', 'Tage')} · {counted(trip.item_count, 'Ort', 'Orte')}{trip.cost ? ` · ${money(trip.cost)}` : ''}
        </span>
      </div>
    </Link>
  );
}

function NextTrip({ trip }) {
  const packPct = trip.pack_total ? trip.pack_done / trip.pack_total : 0;
  return (
    <Link to={`/travel/${trip.id}`} className="tr-next">
      <Cover trip={trip} className="tr-next-cover">
        <div className="tr-next-text">
          <span className="tr-next-label">{tripStatus(trip).kind === 'running' ? 'Gerade unterwegs' : 'Nächste Reise'}</span>
          <strong>{trip.title}</strong>
          <span>{[trip.destination, rangeLabel(trip.start_date, trip.end_date)].filter(Boolean).join(' · ')}</span>
        </div>
        <Countdown trip={trip} />
      </Cover>
      <div className="tr-next-stats">
        <div><span>Orte</span><strong>{trip.item_count}</strong></div>
        <div><span>Buchungen</span><strong>{trip.booking_count}</strong></div>
        <div><span>Kosten</span><strong>{trip.cost ? money(trip.cost) : '–'}</strong></div>
        <div className="tr-next-pack"><span>Packliste</span><strong>{trip.pack_total ? `${trip.pack_done}/${trip.pack_total}` : '–'}</strong>{trip.pack_total > 0 && <i style={{ '--p': packPct }} />}</div>
      </div>
    </Link>
  );
}

function AirStats() {
  const { data: r, error, reload } = useLoad('airstats', (signal) => api.get('/api/travel/airtrail/stats', signal));
  const st = r?.stats;
  const failed = error?.message || r?.error;
  if (!failed && (!st || st.flights === 0)) return null; // not connected, or no flight yet
  const figure = (v, unit = '') => (v == null ? '–' : `${v.toLocaleString('de-DE')}${unit}`);
  return (
    <>
      <h2 className="tr-section">Flüge <span>aus AirTrail</span></h2>
      {failed ? <LoadError error={{ message: failed }} onRetry={reload} /> : (
        <div className="tr-airstats">
          <div className="tr-next-stats">
            <div><span>Flüge</span><strong>{figure(st.flights)}</strong></div>
            <div><span>Strecke</span><strong>{figure(st.distanceKm, ' km')}</strong></div>
            <div><span>In der Luft</span><strong>{figure(Math.round((st.durationSeconds || 0) / 3600) || null, ' h')}</strong></div>
            <div><span>Flughäfen</span><strong>{figure(st.airports)}</strong></div>
          </div>
          {r.webUrl && <a className="tr-airstats-link" href={r.webUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} /> AirTrail öffnen</a>}
        </div>
      )}
    </>
  );
}

function TripList() {
  const { data: trips, error, reload } = useLoad('trips', (signal) => api.get('/api/travel/trips', signal));
  const [modal, setModal] = useState(false);
  const navigate = useNavigate();
  if (!trips) return <PageSkeleton error={error} onRetry={reload} />;
  const t = todayIso();
  const upcoming = trips.filter((x) => x.end_date >= t).sort((a, b) => a.start_date.localeCompare(b.start_date));
  const [next, ...later] = upcoming;
  const past = trips.filter((x) => x.end_date < t);
  const totalDays = past.reduce((s, x) => s + diffDays(x.start_date, x.end_date) + 1, 0);
  return (
    <div className="tr-page">
      <div className="tr-list-head">
        <h1>Reisen</h1>
        <span className="spacer" />
        {trips.length > 0 && <button className="btn primary hide-sm-flex" onClick={() => setModal(true)}><Plus size={16} /> Neue Reise</button>}
      </div>
      {!trips.length ? (
        <div className="tr-empty-hero">
          <Cover trip={{ color: '#0891b2' }} className="tr-empty-cover" />
          <strong>Wohin geht die nächste Reise?</strong>
          <p>Lege Ziel und Zeitraum fest. Dann planst du die Tage auf der Karte, trägst Flüge, Züge und Unterkünfte ein und hakst kurz vor der Abfahrt die Packliste ab.</p>
          <button className="btn primary" onClick={() => setModal(true)}><Plus size={16} /> Erste Reise anlegen</button>
        </div>
      ) : (
        <>
          {/* a trip that runs or starts within two days gets the "today" card instead of the big tile */}
          {next && (tripStatus(next).kind === 'running' || tripStatus(next).days <= 2)
            ? <TodayPanel fallback={<NextTrip trip={next} />} />
            : <><TodayPanel />{next && <NextTrip trip={next} />}</>}
          {later.length > 0 && (
            <>
              <h2 className="tr-section">Geplant</h2>
              <div className="tr-tiles">{later.map((x) => <TripTile key={x.id} trip={x} />)}</div>
            </>
          )}
          {past.length > 0 && (
            <>
              <h2 className="tr-section">Vergangen <span>{past.length} {past.length === 1 ? 'Reise' : 'Reisen'} · {totalDays} Tage unterwegs</span></h2>
              <div className="tr-tiles">{past.map((x) => <TripTile key={x.id} trip={x} />)}</div>
            </>
          )}
        </>
      )}
      <AirStats />
      {!modal && trips.length > 0 && <button className="fin-fab" onClick={() => setModal(true)} aria-label="Neue Reise"><Plus size={24} /></button>}
      {modal && <TripModal trip={{}} onClose={() => setModal(false)} onSaved={(r) => navigate(`/travel/${r.id}`)} />}
    </div>
  );
}

// ---------- plan ----------

function bookingWhen(b) {
  const s = [b.start_date && shortDate(b.start_date), b.start_time].filter(Boolean).join(' ');
  const e = [b.end_date && b.end_date !== b.start_date && shortDate(b.end_date), b.end_time].filter(Boolean).join(' ');
  return [s, e].filter(Boolean).join(' – ');
}

function dayBookings(day, bookings) {
  const chips = [];
  for (const b of bookings) {
    const [, Icon] = BOOKING_KINDS[b.kind] || BOOKING_KINDS.other;
    if (b.kind === 'stay') {
      if (b.start_date && b.end_date && b.start_date <= day && day < b.end_date) {
        const first = b.start_date === day;
        chips.push({ b, Icon, text: `${b.title}${first ? ` · Check-in${b.start_time ? ` ${b.start_time}` : ''}` : ''}`, cls: 'stay' });
      } else if (b.end_date === day) {
        chips.push({ b, Icon, text: `Check-out ${b.title}${b.end_time ? ` · ${b.end_time}` : ''}`, cls: 'stay out' });
      }
    } else if (b.start_date === day) {
      const route = [b.from_place, b.to_place].filter(Boolean).join(' → ');
      chips.push({ b, Icon, text: [b.start_time, route || b.title].filter(Boolean).join(' · '), cls: 'move' });
    } else if (b.end_date === day && b.kind === 'car') {
      chips.push({ b, Icon, text: `Rückgabe ${b.title}${b.end_time ? ` · ${b.end_time}` : ''}`, cls: 'move' });
    }
  }
  return chips;
}

function DayStrip({ days, sel, setSel, groups, today, drag, onDropDay }) {
  const ref = useRef();
  const [over, setOver] = useState(undefined);
  useEffect(() => {
    ref.current?.querySelector('.ds-chip.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [sel]);
  const drop = (day) => ({
    onDragOver: (e) => { if (drag == null || day === 'all') return; e.preventDefault(); setOver(day); },
    onDragLeave: () => setOver(undefined),
    onDrop: (e) => { e.preventDefault(); setOver(undefined); onDropDay(day === 'ideas' ? null : day); },
  });
  const ideas = groups.get(null).length;
  return (
    <div className="ds" ref={ref} role="tablist" aria-label="Tage">
      <button className={`ds-chip ds-all ${sel === 'all' ? 'on' : ''}`} onClick={() => setSel('all')} role="tab">
        <LayoutList size={18} /><span className="ds-m">Alle</span>
      </button>
      {days.map((d, i) => {
        const n = (groups.get(d) || []).length;
        const first = i === 0 || d.slice(8) === '01';
        return (
          <button key={d} role="tab" className={`ds-chip ${sel === d ? 'on' : ''} ${d === today ? 'today' : ''} ${over === d ? 'drop' : ''}`}
            style={{ '--c': DAY_COLORS[i % DAY_COLORS.length] }} onClick={() => setSel(d)} {...drop(d)} title={`Tag ${i + 1} · ${dayLabel(d)}`}>
            <span className="ds-wd">{d === today ? 'heute' : fmt(d, { weekday: 'short' }).replace('.', '')}</span>
            <span className="ds-d">{Number(d.slice(8))}</span>
            <span className="ds-m">{first ? fmt(d, { month: 'short' }).replace('.', '') : `Tag ${i + 1}`}</span>
            <span className="ds-dots">{Array.from({ length: Math.min(n, 4) }, (_, k) => <i key={k} />)}</span>
          </button>
        );
      })}
      <button className={`ds-chip ds-all ${sel === 'ideas' ? 'on' : ''} ${over === 'ideas' ? 'drop' : ''}`} onClick={() => setSel('ideas')} role="tab" {...drop('ideas')}>
        <Lightbulb size={18} /><span className="ds-m">Ideen{ideas ? ` ${ideas}` : ''}</span>
      </button>
    </div>
  );
}

function TimelineRow({ item, num, color, first, last, selected, dragging, overPos, sorting, canUp, canDown, onOpen, onToggle, onMove, dragProps }) {
  const [label, Icon] = ITEM_KINDS[item.kind] || ITEM_KINDS.other;
  return (
    <div id={`tr-item-${item.id}`} className={`tl-row ${first ? 'first' : ''} ${last ? 'last' : ''} ${selected ? 'on' : ''} ${item.done ? 'done' : ''} ${dragging ? 'dragging' : ''} ${overPos ? `over-${overPos}` : ''}`}
      style={{ '--c': color }} {...dragProps}>
      <span className="tl-time">{item.time || ''}</span>
      <span className="tl-node"><span className="tl-dot">{item.done ? <Check size={13} strokeWidth={3} /> : num}</span></span>
      <button className="tl-body" onClick={onOpen}>
        <strong>{item.title}</strong>
        <span className="tl-sub"><Icon size={13} /> <span>{item.address || label}</span></span>
        {item.notes && <span className="tl-note">{item.notes}</span>}
      </button>
      <span className="tl-side">
        {sorting ? (
          <>
            <button className="btn sm icon ghost" onClick={() => onMove(-1)} disabled={!canUp} aria-label="Nach oben"><ChevronUp size={16} /></button>
            <button className="btn sm icon ghost" onClick={() => onMove(1)} disabled={!canDown} aria-label="Nach unten"><ChevronDown size={16} /></button>
          </>
        ) : (
          <>
            {item.files?.length === 1 && (
              <a className="tl-file" href={fileUrl(item.files[0].file)} target="_blank" rel="noreferrer" title={item.files[0].file.split('/').pop()} aria-label="Datei öffnen"
                onClick={(e) => e.stopPropagation()} draggable={false}><Paperclip size={14} /></a>
            )}
            {item.files?.length > 1 && (
              <button className="tl-file" onClick={onOpen} title={`${item.files.length} Dateien`} aria-label={`${item.files.length} Dateien anzeigen`}><Paperclip size={14} /><small>{item.files.length}</small></button>
            )}
            {item.cost ? <span className="tl-cost">{money(item.cost)}</span> : null}
            <button className={`tl-check ${item.done ? 'on' : ''}`} onClick={onToggle} aria-label={item.done ? 'Als offen markieren' : 'Erledigt'} title={item.done ? 'Als offen markieren' : 'Erledigt'}><Check size={14} /></button>
          </>
        )}
      </span>
    </div>
  );
}

// ---------- suggestions near the map view ("In der Nähe") ----------

const svgIcon = (body) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const NEAR_CATS = {
  wiki: { label: 'Bekannt', Icon: Star, color: '#ca8a04', svg: svgIcon('<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>') },
  sight: { label: 'Sehenswert', Icon: Landmark, color: '#7c3aed', svg: svgIcon('<path d="M3 22h18"/><path d="M6 18v-7"/><path d="M10 18v-7"/><path d="M14 18v-7"/><path d="M18 18v-7"/><polygon points="12 2 20 7 4 7"/>') },
  activity: { label: 'Aktivitäten', Icon: Ticket, color: '#db2777', svg: svgIcon('<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2"/><path d="M13 17v2"/><path d="M13 11v2"/>') },
  nature: { label: 'Natur & Strand', Icon: Trees, color: '#16a34a', svg: svgIcon('<path d="M10 10v.2A3 3 0 0 1 8.9 16H5a3 3 0 0 1-1-5.8V10a3 3 0 0 1 6 0Z"/><path d="M7 16v6"/><path d="M13 19v3"/><path d="M12 19h8.3a1 1 0 0 0 .7-1.7L18 14h.3a1 1 0 0 0 .7-1.7L16 9h.2a1 1 0 0 0 .8-1.7L13 3l-1.4 1.5"/>') },
  food: { label: 'Essen & Trinken', Icon: Utensils, color: '#ea580c', svg: svgIcon('<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>') },
  shopping: { label: 'Einkaufen', Icon: ShoppingBag, color: '#0891b2', svg: svgIcon('<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>') },
};
const NEAR_DEFAULT = ['wiki', 'sight', 'activity'];
const NEAR_MIN_ZOOM = 11;
const FAMOUS_LANGS = 25; // Wikipedia languages from which a place counts as well known (same as the server)
const nearKey = 'tr-near-cats';
const inBox = (v, b) => b && v.s >= b.s - 1e-6 && v.n <= b.n + 1e-6 && v.w >= b.w - 1e-6 && v.e <= b.e + 1e-6;
const wikiLink = (w) => { const m = /^([a-z-]+):(.+)$/.exec(w || ''); return m ? `https://${m[1]}.wikipedia.org/wiki/${encodeURIComponent(m[2].replace(/ /g, '_'))}` : null; };
const normName = (t) => String(t || '').toLowerCase().replace(/\s+\([^)]*\)$/, '').trim();

// state and loading for the suggestions; the overlay and the map pins read from it
function useNearby(trip) {
  const [on, setOn] = useState(false);
  const [cats, setCats] = useState(() => {
    try { const v = JSON.parse(localStorage.getItem(nearKey)); if (Array.isArray(v) && v.every((c) => NEAR_CATS[c])) return v; } catch {}
    return NEAR_DEFAULT;
  });
  const [box, setBox] = useState(null); // the area the loaded results belong to (snapped by the server)
  const [data, setData] = useState({}); // cat → { busy, items, error }
  const [sel, setSel] = useState(null);
  const [info, setInfo] = useState({}); // suggestion id → Wikipedia summary (null = none, undefined = not loaded)
  const gen = useRef(0);

  const search = useCallback((view) => {
    setBox(null);
    setSel(null);
    gen.current += 1;
    setData({});
    const q = `s=${view.s}&w=${view.w}&n=${view.n}&e=${view.e}&trip=${trip.id}`;
    const g = gen.current;
    for (const c of cats) {
      setData((d) => ({ ...d, [c]: { busy: true, items: [] } }));
      api.get(`/api/travel/nearby?cat=${c}&${q}`)
        .then((r) => { if (g !== gen.current) return; setBox(r.box); setData((d) => ({ ...d, [c]: { items: r.items } })); })
        .catch((e) => { if (g === gen.current) setData((d) => ({ ...d, [c]: { items: [], error: e.message } })); });
    }
  }, [cats, trip.id]);

  const toggleCat = useCallback((c, view) => {
    setCats((list) => {
      const next = list.includes(c) ? list.filter((x) => x !== c) : [...list, c];
      try { localStorage.setItem(nearKey, JSON.stringify(next)); } catch {}
      return next;
    });
    if (!cats.includes(c) && (!data[c] || data[c].error) && (box || view)) {
      const b = box || view;
      const g = gen.current;
      setData((d) => ({ ...d, [c]: { busy: true, items: [] } }));
      api.get(`/api/travel/nearby?cat=${c}&s=${b.s}&w=${b.w}&n=${b.n}&e=${b.e}&trip=${trip.id}`)
        .then((r) => { if (g === gen.current) setData((d) => ({ ...d, [c]: { items: r.items } })); })
        .catch((e) => { if (g === gen.current) setData((d) => ({ ...d, [c]: { items: [], error: e.message } })); });
    }
  }, [box, cats, data, trip.id]);

  const close = useCallback(() => { setOn(false); setSel(null); }, []);

  // what is shown: active categories, a Wikipedia article that is also an OSM place only once (as the place)
  const items = useMemo(() => {
    if (!on) return [];
    const osm = cats.filter((c) => c !== 'wiki').flatMap((c) => data[c]?.items || []);
    const seen = new Set();
    const qids = new Set(osm.map((x) => x.qid).filter(Boolean));
    const wiki = cats.includes('wiki') ? (data.wiki?.items || []).filter((x) => !x.qid || !qids.has(x.qid)) : [];
    return [...wiki, ...osm].filter((x) => (seen.has(x.id) ? false : seen.add(x.id)));
  }, [on, cats, data]);

  const current = items.find((x) => x.id === sel) || null;
  useEffect(() => {
    if (!current || (!current.qid && !current.wiki) || info[current.id] !== undefined) return;
    setInfo((m) => ({ ...m, [current.id]: 'loading' }));
    api.get(`/api/travel/nearby/info?qid=${encodeURIComponent(current.qid || '')}&wiki=${encodeURIComponent(current.wiki || '')}`)
      .then((r) => setInfo((m) => ({ ...m, [current.id]: r || null })))
      .catch(() => setInfo((m) => ({ ...m, [current.id]: null })));
  }, [current, info]);

  return { on, setOn, close, cats, toggleCat, box, data, items, sel, setSel, current, info: current ? info[current.id] : undefined, search };
}

function NearbyCard({ trip, s, planned, dayTarget, onAdd, onQuick, onClose }) {
  const c = NEAR_CATS[s.cat] || NEAR_CATS.sight;
  const info = s.info === 'loading' ? null : s.info;
  const stays = trip.bookings.filter((b) => b.kind === 'stay' && b.lat != null);
  const near = stays.map((b) => ({ b, d: km(b, s) })).sort((a, b) => a.d - b.d)[0];
  const wurl = info?.url || wikiLink(s.wiki);
  return (
    <div className="tr-near-card" style={{ '--c': c.color }} role="dialog" aria-label={s.name}>
      <button className="btn sm icon ghost tr-near-x" onClick={onClose} aria-label="Schließen"><X size={16} /></button>
      <div className="tr-near-top">
        {info?.thumb && <img src={info.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" />}
        <div className="tr-near-head">
          <span className="tr-near-kind"><c.Icon size={13} /> {s.type || c.label}</span>
          <strong>{s.name}</strong>
          <span className="tr-near-meta">
            {s.langs >= FAMOUS_LANGS && <span className="tr-near-famous"><Star size={12} /> sehr bekannt</span>}
            {s.langs > 0 && <span title="So viele Sprachversionen hat der Wikipedia-Artikel">Wikipedia in {s.langs} {s.langs === 1 ? 'Sprache' : 'Sprachen'}</span>}
            {near && <span><BedDouble size={12} /> {distLabel(near.d)} zur Unterkunft</span>}
          </span>
        </div>
      </div>
      {s.info === 'loading' && <div className="tr-near-extract faint">Lade Beschreibung …</div>}
      {info?.extract && <p className="tr-near-extract">{info.extract}</p>}
      {(s.hours || s.cuisine || s.fee || s.address) && (
        <dl className="tr-near-facts">
          {s.address && <><dt><MapPin size={13} /></dt><dd>{s.address}</dd></>}
          {s.hours && <><dt><Clock size={13} /></dt><dd>{s.hours}</dd></>}
          {s.cuisine && <><dt><Utensils size={13} /></dt><dd>{s.cuisine}</dd></>}
          {s.fee && <><dt><Ticket size={13} /></dt><dd>{s.fee}</dd></>}
        </dl>
      )}
      <div className="tr-near-links">
        {s.website && <a href={s.website} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Webseite</a>}
        {wurl && <a href={wurl} target="_blank" rel="noreferrer"><BookOpen size={13} /> Wikipedia</a>}
        <a href={mapsLink(s)} target="_blank" rel="noreferrer"><Navigation size={13} /> Google Maps</a>
        {s.osm && <a href={s.osm} target="_blank" rel="noreferrer"><MapPin size={13} /> OSM</a>}
      </div>
      <div className="tr-near-actions">
        {planned ? <span className="tr-near-have"><Check size={14} /> Schon im Plan{planned.day ? ` (${dayLabel(planned.day)})` : ' (Ideen)'}</span> : (
          <>
            <button className="btn sm" onClick={onQuick}><Lightbulb size={14} /> Merken</button>
            <button className="btn sm primary" onClick={onAdd}><Plus size={14} /> {dayTarget ? `Zu Tag ${dayTarget.n}` : 'Zum Plan'} …</button>
          </>
        )}
      </div>
      {info && <div className="tr-near-credit">Text: Wikipedia, CC BY-SA</div>}
    </div>
  );
}

// toolbar, chips and card on top of the plan map
function NearbyOverlay({ nb, view, trip, planned, dayTarget, onAdd, onQuick, zoomIn }) {
  const zoomOk = view && view.zoom >= NEAR_MIN_ZOOM;
  const busy = nb.cats.some((c) => nb.data[c]?.busy);
  const errors = [...new Set(nb.cats.map((c) => nb.data[c]?.error).filter(Boolean))];
  const moved = nb.on && zoomOk && nb.box && !busy && !inBox(view, nb.box);
  const pending = useRef(false);
  const start = () => {
    if (nb.on) { nb.close(); return; }
    nb.setOn(true);
    if (!zoomOk) { pending.current = true; zoomIn(); } else if (!inBox(view, nb.box)) nb.search(view);
  };
  useEffect(() => {
    if (pending.current && nb.on && zoomOk) { pending.current = false; nb.search(view); }
  }, [view, zoomOk, nb]);
  return (
    <>
      <div className={`tr-near-bar ${nb.on ? 'on' : ''}`}>
        <button className={`tr-near-chip tr-near-main ${nb.on ? 'on' : ''}`} onClick={start} aria-pressed={nb.on}>
          {nb.on ? <X size={14} /> : <Compass size={14} />} In der Nähe
        </button>
        {nb.on && Object.entries(NEAR_CATS).map(([k, c]) => {
          const active = nb.cats.includes(k);
          const d = nb.data[k];
          return (
            <button key={k} className={`tr-near-chip ${active ? 'on' : ''}`} style={{ '--c': c.color }} aria-pressed={active}
              onClick={() => nb.toggleCat(k, zoomOk ? view : null)}>
              <c.Icon size={13} /> {c.label}
              {active && (d?.busy ? <span className="spinner sm" /> : d?.items && !d.error ? <small>{d.items.length}</small> : null)}
            </button>
          );
        })}
      </div>
      {nb.on && !nb.current && (
        <div className="tr-near-foot">
          {errors.length > 0 && <div className="tr-near-err"><AlertTriangle size={14} /> {errors[0]}</div>}
          {!zoomOk ? <button className="btn sm" onClick={() => { pending.current = true; zoomIn(); }}><Search size={14} /> Zum Suchen näher heranzoomen</button>
            : (moved || (!busy && (!nb.box || errors.length > 0))) && <button className="btn sm primary" onClick={() => nb.search(view)}><Search size={14} /> In diesem Bereich suchen</button>}
        </div>
      )}
      {nb.on && nb.current && (
        <NearbyCard trip={trip} s={{ ...nb.current, info: nb.info }} planned={planned(nb.current)} dayTarget={dayTarget}
          onAdd={() => onAdd(nb.current, nb.info)} onQuick={() => onQuick(nb.current, nb.info)} onClose={() => nb.setSel(null)} />
      )}
    </>
  );
}

function PlanView({ trip, setTrip, reload, openItem, openBooking, air }) {
  const days = useMemo(() => dayList(trip), [trip.start_date, trip.end_date]); // eslint-disable-line react-hooks/exhaustive-deps
  const today = todayIso();
  const [sel, setSel] = useState(() => (today >= trip.start_date && today <= trip.end_date ? today : 'all'));
  const [selected, setSelected] = useState(null);
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  const [sorting, setSorting] = useState(false);
  const [view, setView] = useState(null);
  const [, once] = useBusy();
  const mapRef = useRef();
  const nb = useNearby(trip);

  const dayIdx = useCallback((d) => (d == null ? days.length : days.indexOf(d)), [days]);
  const groups = useMemo(() => {
    const m = new Map([...days.map((d) => [d, []]), [null, []]]);
    for (const it of trip.items) (m.get(it.day) || m.get(null)).push(it);
    for (const list of m.values()) list.sort((a, b) => a.sort - b.sort || a.id - b.id);
    return m;
  }, [trip.items, days]);
  const flat = useMemo(() => [...groups.values()].flat(), [groups]);

  const applyOrder = (list) => {
    const pos = new Map();
    const next = list.map((it) => {
      const k = it.day ?? '';
      const sort = pos.get(k) ?? 0;
      pos.set(k, sort + 1);
      return { ...it, sort };
    });
    setTrip((t) => ({ ...t, items: next }));
    api.post(`/api/travel/trips/${trip.id}/items/order`, { items: next.map(({ id, day }) => ({ id, day })) })
      .catch((e) => { toast(e.message, true); reload(); });
  };
  const insertAt = (rest, day, atStart) => {
    const di = dayIdx(day);
    const i = rest.findIndex((x) => (atStart ? dayIdx(x.day) >= di : dayIdx(x.day) > di));
    return i < 0 ? rest.length : i;
  };
  const dropOn = (target, id = drag) => {
    const it = flat.find((x) => x.id === id);
    if (!it || !target) return;
    const rest = flat.filter((x) => x.id !== id);
    let idx;
    let day;
    if (target.id) {
      const ti = rest.findIndex((x) => x.id === target.id);
      if (ti < 0) return;
      day = rest[ti].day;
      idx = ti + (target.after ? 1 : 0);
    } else {
      day = target.day;
      idx = insertAt(rest, day, false);
    }
    rest.splice(idx, 0, { ...it, day });
    applyOrder(rest);
  };
  const dropOnDay = (day) => {
    const it = flat.find((x) => x.id === drag);
    if (it && it.day !== day) {
      dropOn({ day });
      toast(day ? `„${it.title}“ auf Tag ${dayIdx(day) + 1} verschoben` : `„${it.title}“ zu den Ideen verschoben`);
    }
    setDrag(null);
    setOver(null);
  };
  const move = (it, dir) => {
    const list = groups.get(it.day) || [];
    const i = list.indexOf(it);
    const neighbor = list[i + dir];
    const rest = flat.filter((x) => x.id !== it.id);
    if (neighbor) {
      const ni = rest.indexOf(neighbor);
      rest.splice(dir < 0 ? ni : ni + 1, 0, it);
    } else {
      const di = dayIdx(it.day) + dir;
      if (di < 0 || di > days.length) return;
      const day = di === days.length ? null : days[di];
      rest.splice(insertAt(rest, day, dir > 0), 0, { ...it, day });
      if (sel !== 'all') setSel(day ?? 'ideas');
    }
    applyOrder(rest);
  };
  const toggle = async (it) => {
    setTrip((t) => ({ ...t, items: t.items.map((x) => (x.id === it.id ? { ...x, done: it.done ? 0 : 1 } : x)) }));
    try { await api.put(`/api/travel/items/${it.id}`, { done: !it.done }); } catch (e) { toast(e.message, true); reload(); }
  };
  const selectFromMap = useCallback((id) => {
    setSelected(id);
    document.getElementById(`tr-item-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  const shownDays = sel === 'all' ? days : sel === 'ideas' ? [] : [sel];

  // a suggestion counts as planned when an entry sits right there or nearby with the same name
  const planned = useCallback((x) => trip.items.find((it) => {
    if (it.lat == null) return false;
    const d = km(it, x);
    if (d < 0.015) return true;
    const a = normName(it.title);
    const b = normName(x.name);
    return d < 0.15 && a && b && (a.includes(b) || b.includes(a));
  }) || null, [trip.items]);
  const extra = useMemo(() => nb.items.map((x) => {
    const c = NEAR_CATS[x.cat] || NEAR_CATS.sight;
    return { id: x.id, lat: x.lat, lng: x.lng, color: c.color, svg: c.svg, title: x.name, sub: x.type || c.label, famous: x.langs >= FAMOUS_LANGS, have: !!planned(x) };
  }), [nb.items, planned]);
  const dayTarget = days.includes(sel) ? { day: sel, n: dayIdx(sel) + 1 } : null;
  const fromSuggestion = (x, info) => ({
    kind: x.cat === 'wiki' ? x.kind || 'sight' : x.cat,
    title: x.name,
    address: x.address || null,
    lat: x.lat,
    lng: x.lng,
    url: x.website || (info && info !== 'loading' ? info.url : null) || wikiLink(x.wiki),
    notes: [x.type, x.hours && `Öffnungszeiten: ${x.hours}`, x.cuisine && `Küche: ${x.cuisine}`, x.fee].filter(Boolean).join('\n') || null,
  });
  const addSuggestion = (x, info) => openItem({ ...fromSuggestion(x, info), day: dayTarget?.day || '' });
  const keepSuggestion = once(async (x, info) => {
    try {
      await api.post(`/api/travel/trips/${trip.id}/items`, { ...fromSuggestion(x, info), day: null });
      toast(`„${x.name}“ bei den Ideen gemerkt`);
      reload();
    } catch (e) { toast(e.message, true); }
  });
  const zoomIn = () => {
    const m = mapRef.current;
    if (!m) return;
    m.setView(m.getZoom() < 7 && trip.lat != null ? [trip.lat, trip.lng] : m.getCenter(), 13);
  };
  const closeSuggestion = useCallback(() => nb.setSel(null), [nb.setSel]); // eslint-disable-line react-hooks/exhaustive-deps
  const { points, lines } = useMemo(() => {
    const pts = [];
    const lns = [];
    days.forEach((d, di) => {
      if (sel !== 'all' && sel !== d) return;
      const color = DAY_COLORS[di % DAY_COLORS.length];
      const coords = [];
      (groups.get(d) || []).forEach((it, i) => {
        if (it.lat == null) return;
        coords.push([it.lat, it.lng]);
        pts.push({ id: it.id, lat: it.lat, lng: it.lng, label: i + 1, color, title: it.title, sub: `Tag ${di + 1}${it.time ? ` · ${it.time}` : ''}` });
      });
      lns.push({ color, coords });
    });
    if (sel === 'ideas' || sel === 'all') {
      for (const it of groups.get(null)) if (it.lat != null) pts.push({ id: it.id, lat: it.lat, lng: it.lng, label: '?', color: '#64748b', title: it.title, sub: 'Idee' });
    }
    if (sel !== 'ideas') {
      for (const b of trip.bookings) {
        if (b.kind !== 'stay' || b.lat == null) continue;
        if (sel !== 'all' && !(b.start_date <= sel && sel <= (b.end_date || b.start_date))) continue;
        pts.push({ id: `b${b.id}`, lat: b.lat, lng: b.lng, stay: true, color: '#475569', title: b.title, sub: bookingWhen(b) });
      }
    }
    return { points: pts, lines: lns };
  }, [days, groups, sel, trip.bookings]);

  // while suggestions are shown, adding one must not make the map jump back to the whole plan
  const fitCount = useRef(points.length);
  if (!nb.on) fitCount.current = points.length;

  const rowDrop = (day) => ({
    onDragOver: (e) => {
      if (drag == null) return;
      e.preventDefault();
      const row = e.target.closest('.tl-row');
      if (row) {
        const id = Number(row.id.replace('tr-item-', ''));
        const r = row.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        if (over?.id !== id || over?.after !== after) setOver({ id, after });
      } else if (over?.id || over?.day !== day) setOver({ day });
    },
    onDrop: (e) => { e.preventDefault(); dropOn(over); setDrag(null); setOver(null); },
  });

  const renderList = (day) => {
    const list = groups.get(day) || [];
    const di = dayIdx(day);
    const color = day ? DAY_COLORS[di % DAY_COLORS.length] : '#64748b';
    const rows = [];
    list.forEach((it, i) => {
      const prev = list[i - 1];
      if (prev && prev.lat != null && it.lat != null) {
        rows.push(<div key={`g${it.id}`} className="tl-gap" style={{ '--c': color }}><span /><span className="tl-node" /><span>{distLabel(km(prev, it))}</span></div>);
      }
      rows.push(
        <TimelineRow key={it.id} item={it} num={day ? i + 1 : '?'} color={color} first={i === 0} last={i === list.length - 1}
          selected={selected === it.id} dragging={drag === it.id} sorting={sorting}
          canUp={!(di === 0 && i === 0)} canDown={!(day === null && i === list.length - 1)}
          overPos={over?.id === it.id && drag !== it.id ? (over.after ? 'after' : 'before') : null}
          onOpen={() => openItem(it)} onToggle={() => toggle(it)} onMove={(dir) => move(it, dir)}
          dragProps={{
            draggable: !sorting,
            onDragStart: (e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(it.id)); setDrag(it.id); },
            onDragEnd: () => { setDrag(null); setOver(null); },
            onMouseEnter: () => it.lat != null && setSelected(it.id),
          }} />,
      );
    });
    return (
      <div className={`tl ${over?.day === day && !over?.id ? 'drop' : ''}`} {...rowDrop(day)}>
        {rows}
        <button className="tl-add" onClick={() => openItem({ day })}><Plus size={15} /> {day ? 'Ort oder Aktivität' : 'Idee merken'}</button>
      </div>
    );
  };

  const dayBlock = (d) => {
    const di = dayIdx(d);
    const list = groups.get(d) || [];
    const cost = list.reduce((s, x) => s + (x.cost || 0), 0);
    const chips = dayBookings(d, trip.bookings);
    const flights = (air?.flights || []).filter((f) => !f.booking_id && (f.dep?.date || f.date) === d);
    return (
      <section key={d} id={`tr-day-${d}`} className="tr-dayblock" style={{ '--c': DAY_COLORS[di % DAY_COLORS.length] }}>
        <header className="tr-dayhead">
          <button className="tr-dayhead-title" onClick={() => setSel(d)} disabled={sel === d}>
            <span className="tr-dayhead-num">Tag {di + 1}</span>
            <strong>{fmt(d, { weekday: 'long', day: 'numeric', month: 'long' })}</strong>
          </button>
          <span className="spacer" />
          {cost > 0 && <span className="tl-cost">{money(cost)}</span>}
        </header>
        {chips.length + flights.length > 0 && (
          <div className="tr-daychips">
            {chips.map((c, i) => (
              <button key={i} className={`tr-chip ${c.cls}`} onClick={() => openBooking(c.b)} title={c.b.title}><c.Icon size={13} /> <span>{c.text}</span></button>
            ))}
            {flights.map((f) => (
              <a key={`f${f.id}`} className="tr-chip move" href={air.webUrl || undefined} target="_blank" rel="noreferrer" title="Flug aus AirTrail">
                <Plane size={13} /> <span>{[f.dep?.time, [f.from?.code, f.to?.code].filter(Boolean).join(' → '), f.flightNumber].filter(Boolean).join(' · ')}</span>
              </a>
            ))}
          </div>
        )}
        {renderList(d)}
      </section>
    );
  };

  return (
    <div className="tr-plan">
      <DayStrip days={days} sel={sel} setSel={(v) => { setSel(v); setSelected(null); }} groups={groups} today={today} drag={drag} onDropDay={dropOnDay} />
      <div className="tr-plan-grid">
        <div className="tr-plan-list">
          <div className="tr-plan-tools">
            <span className="faint">
              {sel === 'all' ? `${counted(trip.items.filter((x) => x.day).length, 'Eintrag', 'Einträge')} an ${counted(days.length, 'Tag', 'Tagen')}` : sel === 'ideas' ? 'Noch keinem Tag zugeordnet' : `Tag ${dayIdx(sel) + 1} von ${days.length}`}
            </span>
            <span className="spacer" />
            {trip.items.length > 1 && (
              <button className={`btn sm ${sorting ? 'primary' : 'ghost'}`} onClick={() => setSorting((v) => !v)}>
                <ArrowUpDown size={14} /> {sorting ? 'Fertig' : 'Sortieren'}
              </button>
            )}
          </div>
          {sel === 'all' && trip.notes && <div className="tr-notes">{trip.notes}</div>}
          {shownDays.map(dayBlock)}
          {sel === 'ideas' && (
            <section className="tr-dayblock" style={{ '--c': '#64748b' }}>
              <header className="tr-dayhead"><span className="tr-dayhead-title"><Lightbulb size={16} /> <strong>Ideen und Merkliste</strong></span></header>
              {!groups.get(null).length && <p className="tr-hint">Hier sammelst du Orte, die du noch keinem Tag zugeordnet hast. Später ziehst du sie auf einen Tag oben in der Leiste.</p>}
              {renderList(null)}
            </section>
          )}
          {!sorting && drag == null && <p className="tr-hint hide-touch">Tipp: Einträge mit der Maus auf einen anderen Tag in der Leiste oben ziehen.</p>}
        </div>
        <aside className={`tr-plan-map ${nb.on ? 'near' : ''}`}>
          <TripMap points={points} lines={lines} fitKey={`${trip.id}|${sel}|${fitCount.current}`} center={trip.lat != null ? [trip.lat, trip.lng] : null}
            selected={selected} onSelect={selectFromMap} mapRef={mapRef} onView={setView}
            extra={extra} extraSel={nb.sel} onExtra={nb.setSel} onMapClick={closeSuggestion} />
          {!points.length && !nb.on && <div className="tr-map-empty"><MapPin size={16} /> Orte mit Adresse erscheinen hier auf der Karte</div>}
          <NearbyOverlay nb={nb} view={view} trip={trip} planned={planned} dayTarget={dayTarget} onAdd={addSuggestion} onQuick={keepSuggestion} zoomIn={zoomIn} />
        </aside>
      </div>
    </div>
  );
}

// ---------- flights from AirTrail ----------

const airportName = (a) => (a ? `${a.city || a.name}${a.code ? ` (${a.code})` : ''}` : '');

// "Frankfurt (FRA)" or "FRA" → FRA, otherwise the text itself is the search
function airportQuery(place) {
  const t = String(place || '').trim();
  const m = /\(([A-Z]{3,4})\)/.exec(t) || /^([A-Z]{3,4})$/.exec(t); // capitals only: "Rom" is a city, not a code
  return { q: m ? m[1].toUpperCase() : t, code: m ? m[1].toUpperCase() : null };
}

function flightDuration(f) {
  const ms = Date.parse(f.arrival) - Date.parse(f.departure);
  if (!(ms > 0)) return null;
  const min = Math.round(ms / 60000);
  return `${Math.floor(min / 60)} h ${pad(min % 60)} min`;
}

// great-circle arc as a polyline; longitudes stay continuous so Leaflet does not draw across the whole world
function arc(a, b, n = 48) {
  const rad = Math.PI / 180;
  const [f1, l1, f2, l2] = [a.lat * rad, a.lng * rad, b.lat * rad, b.lng * rad];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((f2 - f1) / 2) ** 2 + Math.cos(f1) * Math.cos(f2) * Math.sin((l2 - l1) / 2) ** 2));
  if (!d) return [[a.lat, a.lng], [b.lat, b.lng]];
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const A = Math.sin((1 - t) * d) / Math.sin(d);
    const B = Math.sin(t * d) / Math.sin(d);
    const x = A * Math.cos(f1) * Math.cos(l1) + B * Math.cos(f2) * Math.cos(l2);
    const y = A * Math.cos(f1) * Math.sin(l1) + B * Math.cos(f2) * Math.sin(l2);
    const z = A * Math.sin(f1) + B * Math.sin(f2);
    let lng = Math.atan2(y, x) / rad;
    if (pts.length) { const prev = pts[pts.length - 1][1]; while (lng - prev > 180) lng -= 360; while (lng - prev < -180) lng += 360; }
    pts.push([Math.atan2(z, Math.sqrt(x * x + y * y)) / rad, lng]);
  }
  return pts;
}

function FlightMap({ flights }) {
  const { points, lines } = useMemo(() => {
    const pts = new Map();
    const lns = [];
    for (const f of flights) {
      if (f.from?.lat == null || f.to?.lat == null) continue;
      for (const a of [f.from, f.to]) {
        if (!pts.has(a.id)) pts.set(a.id, { id: `a${a.id}`, lat: a.lat, lng: a.lng, svg: PLANE_SVG, color: '#0284c7', title: airportName(a), sub: a.name });
      }
      lns.push({ color: '#0284c7', coords: arc(f.from, f.to), solid: true });
    }
    return { points: [...pts.values()], lines: lns };
  }, [flights]);
  if (!points.length) return null;
  return (
    <div className="tr-flightmap">
      <TripMap points={points} lines={lines} fitKey={points.map((p) => p.id).join(',')} />
    </div>
  );
}

function AirportPick({ label, place, value, onPick }) {
  const [query, setQuery] = useState(() => airportQuery(place).q);
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (q = query, auto = null) => {
    if (q.trim().length < 2) return;
    setBusy(true);
    setError('');
    try {
      const list = await api.get(`/api/travel/airtrail/airports?q=${encodeURIComponent(q.trim())}`);
      const exact = auto && list.find((a) => a.iata === auto || a.icao === auto);
      if (exact) { onPick(exact); setResults(null); } else setResults(list);
    } catch (e) { setError(e.message); setResults(null); }
    setBusy(false);
  };
  // a code in the booking ("Rom (FCO)") is looked up right away
  useEffect(() => { const { q, code } = airportQuery(place); if (q.length >= 2 && !value) run(q, code); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="field full">
      <span>{label}</span>
      {value ? (
        <div className="tr-picked">
          <Plane size={14} /> <span><strong>{value.code}</strong> · {value.name}{value.city && !value.name.includes(value.city) ? `, ${value.city}` : ''}</span>
          <button type="button" className="btn sm ghost" onClick={() => onPick(null)}><X size={14} /> Ändern</button>
        </div>
      ) : (
        <div className="tr-search">
          <div className="tr-search-row">
            <input aria-label="Flughafen" value={query} placeholder="Stadt, Flughafen oder Code (FRA)" onChange={(e) => { setQuery(e.target.value); setResults(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } }} />
            <button type="button" className="btn" onClick={() => run()} disabled={busy || query.trim().length < 2}>
              {busy ? <span className="spinner sm" /> : <Search size={15} />} Suchen
            </button>
          </div>
          {error && <div className="error-box">{error}</div>}
          {results && (
            <div className="tr-search-res">
              {results.length ? results.map((a) => (
                <button type="button" key={a.id} onClick={() => { onPick(a); setResults(null); }}>
                  <Plane size={15} />
                  <span><strong>{a.code} · {a.name}</strong><small>{[a.city, a.country].filter(Boolean).join(', ')}</small></span>
                </button>
              )) : <div className="faint" style={{ padding: 10 }}>Kein Flughafen gefunden. Versuch es mit der Stadt oder dem Code.</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const SEAT_CLASSES = [['', '–'], ['economy', 'Economy'], ['economy+', 'Premium Economy'], ['business', 'Business'], ['first', 'First']];
const SEATS = [['', '–'], ['window', 'Fenster'], ['middle', 'Mitte'], ['aisle', 'Gang']];
const REASONS = [['leisure', 'Urlaub'], ['business', 'Geschäftlich'], ['other', 'Sonstiges']];
const FLIGHT_NO = /^[A-Z0-9]{2}\s?\d{1,4}[A-Z]?$/i;

function AirTrailModal({ booking: b, onClose, onDone }) {
  const [v, setV] = useState({ from: null, to: null, flightNumber: FLIGHT_NO.test(b.title || '') ? b.title.toUpperCase() : '', seatClass: '', seat: '', seatNumber: '', flightReason: 'leisure' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k, val) => setV((s) => ({ ...s, [k]: val }));
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await api.post(`/api/travel/bookings/${b.id}/airtrail`, { ...v, fromId: v.from?.id, toId: v.to?.id });
      onDone('In AirTrail eingetragen');
    } catch (e) { setError(e.message); setSaving(false); }
  };
  const when = [b.start_date && dayLabel(b.start_date), b.start_time].filter(Boolean).join(' ');
  return (
    <Modal wide title="In AirTrail eintragen" onClose={onClose}
      footer={<><div className="spacer" /><button className="btn" onClick={onClose}>Abbrechen</button><button className="btn primary" onClick={save} disabled={saving || !v.from || !v.to}><Plane size={15} /> Eintragen</button></>}>
      <p className="faint" style={{ margin: '0 0 14px', fontSize: 13.5 }}>
        {when || 'Ohne Datum'}{b.end_time ? ` – ${b.end_date && b.end_date !== b.start_date ? `${shortDate(b.end_date)} ` : ''}${b.end_time}` : ''}. Die Uhrzeiten gelten als Ortszeit am jeweiligen Flughafen.
      </p>
      <form className="form-grid" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <AirportPick label="Abflug" place={b.from_place} value={v.from} onPick={(a) => set('from', a)} />
        <AirportPick label="Ziel" place={b.to_place} value={v.to} onPick={(a) => set('to', a)} />
        <Field field={{ key: 'flightNumber', label: 'Flugnummer', placeholder: 'z. B. LH 232' }} value={v.flightNumber} onChange={set} />
        <Field field={{ key: 'flightReason', label: 'Anlass', type: 'select', options: REASONS }} value={v.flightReason} onChange={set} />
        <Field field={{ key: 'seatClass', label: 'Klasse', type: 'select', options: SEAT_CLASSES }} value={v.seatClass} onChange={set} />
        <Field field={{ key: 'seat', label: 'Platz', type: 'select', options: SEATS }} value={v.seat} onChange={set} />
        <Field field={{ key: 'seatNumber', label: 'Sitznummer', placeholder: 'z. B. 23A' }} value={v.seatNumber} onChange={set} />
        <button type="submit" hidden />
      </form>
      {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
    </Modal>
  );
}

// a flight that is in AirTrail but not (yet) a booking of this trip
function AirFlightCard({ f, webUrl, onImport }) {
  const dur = flightDuration(f);
  return (
    <div className="bp air">
      <div className="bp-top">
        <span className="bp-kind"><Plane size={15} /> Flug{f.flightNumber ? ` · ${f.flightNumber}` : ''}{f.airline ? ` · ${f.airline.name}` : ''}</span>
        <span className="spacer" />
        <span className="bp-src">AirTrail</span>
      </div>
      <div className="bp-route">
        <div className="bp-end">
          <strong>{f.dep?.time || f.from?.code || '––:––'}</strong>
          <span>{airportName(f.from) || 'Start'}</span>
          <small>{dayLabel(f.dep?.date || f.date)}</small>
        </div>
        <div className="bp-line">{dur ? <em>{dur}</em> : <span><Plane size={16} /></span>}</div>
        <div className="bp-end right">
          <strong>{f.arr?.time || f.to?.code || '––:––'}</strong>
          <span>{airportName(f.to) || 'Ziel'}</span>
          <small>{f.arr?.date && f.arr.date !== (f.dep?.date || f.date) ? dayLabel(f.arr.date) : ''}</small>
        </div>
      </div>
      <div className="bp-foot">
        <button className="tr-chip" onClick={onImport}><Plus size={13} /> Als Buchung übernehmen</button>
        {f.seat && <span className="tr-chip">Sitz {f.seat}</span>}
        {webUrl && <a className="tr-chip" href={webUrl} target="_blank" rel="noreferrer"><ExternalLink size={13} /> In AirTrail</a>}
      </div>
    </div>
  );
}

// ---------- bookings ----------

function FootChips({ b, air, onAir }) {
  const airChip = b.kind === 'flight' && air?.configured && b.id;
  if (!(airChip || b.booking_ref || b.file || b.url || (b.kind === 'stay' && (b.address || b.lat != null)))) return null;
  return (
    <div className="bp-foot" onClick={(e) => e.stopPropagation()}>
      {airChip && (b.airtrail_id
        ? <a className="tr-chip air" href={air.webUrl || undefined} target="_blank" rel="noreferrer" title="Dieser Flug ist in AirTrail eingetragen"><Check size={13} /> AirTrail</a>
        : <button className="tr-chip" onClick={() => onAir(b)} title="Flug in AirTrail eintragen"><Plane size={13} /> In AirTrail eintragen</button>)}
      {b.booking_ref && <button className="tr-chip" onClick={() => copyText(b.booking_ref)} title="Buchungsnummer kopieren"><Copy size={13} /> <span className="mono">{b.booking_ref}</span></button>}
      {b.file && (
        <span className="tr-chip">
          <Paperclip size={13} /> <a href={fileUrl(b.file)} target="_blank" rel="noreferrer">{b.file.split('/').pop()}</a>
          <a href={fileUrl(b.file, true)} download title="Herunterladen"><Download size={13} /></a>
        </span>
      )}
      {b.url && <a className="tr-chip" href={b.url} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Link</a>}
      {b.kind === 'stay' && (b.address || b.lat != null) && <a className="tr-chip" href={mapsLink(b)} target="_blank" rel="noreferrer"><Navigation size={13} /> Route</a>}
    </div>
  );
}

function PriceTag({ b }) {
  if (b.cost == null) return null;
  return <span className={`bp-price ${b.paid ? 'paid' : ''}`}>{money(b.cost)}<small>{b.paid ? 'bezahlt' : 'offen'}</small></span>;
}

function TransportCard({ b, onOpen, air, onAir }) {
  const [label, Icon] = BOOKING_KINDS[b.kind] || BOOKING_KINDS.other;
  const car = b.kind === 'car';
  return (
    <div className="bp" role="button" {...opens(onOpen)}>
      <div className="bp-top">
        <span className="bp-kind"><Icon size={15} /> {label}{b.title && !b.title.includes('→') ? ` · ${b.title}` : ''}</span>
        <span className="spacer" />
        <PriceTag b={b} />
      </div>
      <div className="bp-route">
        <div className="bp-end">
          <strong>{b.start_time || '––:––'}</strong>
          <span>{b.from_place || (car ? 'Abholung' : 'Start')}</span>
          <small>{b.start_date ? dayLabel(b.start_date) : 'Datum offen'}</small>
        </div>
        <div className="bp-line"><span><Icon size={16} /></span></div>
        <div className="bp-end right">
          <strong>{b.end_time || '––:––'}</strong>
          <span>{b.to_place || (car ? 'Rückgabe' : 'Ziel')}</span>
          <small>{b.end_date ? dayLabel(b.end_date) : ''}</small>
        </div>
      </div>
      {b.notes && <div className="bp-note">{b.notes}</div>}
      <FootChips b={b} air={air} onAir={onAir} />
    </div>
  );
}

function StayCard({ b, onOpen }) {
  const nights = b.start_date && b.end_date ? diffDays(b.start_date, b.end_date) : null;
  return (
    <div className="bp stay" role="button" {...opens(onOpen)}>
      <div className="bp-top">
        <span className="bp-kind"><BedDouble size={15} /> Unterkunft</span>
        <span className="spacer" />
        <PriceTag b={b} />
      </div>
      <div className="bp-stay-title">
        <strong>{b.title}</strong>
        {b.address && <span>{b.address}</span>}
      </div>
      <div className="bp-route">
        <div className="bp-end">
          <small>Check-in</small>
          <strong>{b.start_date ? shortDate(b.start_date) : '–'}</strong>
          <span>{b.start_time ? `ab ${b.start_time}` : ''}</span>
        </div>
        <div className="bp-line stay">{nights != null && <em>{nightsLabel(nights)}</em>}</div>
        <div className="bp-end right">
          <small>Check-out</small>
          <strong>{b.end_date ? shortDate(b.end_date) : '–'}</strong>
          <span>{b.end_time ? `bis ${b.end_time}` : ''}</span>
        </div>
      </div>
      {b.notes && <div className="bp-note">{b.notes}</div>}
      <FootChips b={b} />
    </div>
  );
}

// ---------- offline copy in the Android app ----------

// what the app's start page shows without connection; tickets are saved next to it under `file`
function offlinePayload(trip) {
  const names = new Map();
  const files = [];
  const taken = new Set();
  const add = (rel, prefix) => {
    let name = rel.split('/').pop();
    if (taken.has(name)) name = `${prefix}-${name}`;
    taken.add(name);
    files.push({ url: `${window.location.origin}/api/files/download?path=${encodeURIComponent(rel)}`, name });
    return name;
  };
  for (const b of trip.bookings) if (b.file) names.set(b.id, add(b.file, b.id));
  const days = dayList(trip).map((d) => ({
    date: d,
    items: trip.items.filter((i) => i.day === d).sort((a, b) => a.sort - b.sort || a.id - b.id)
      .map((i) => ({ time: i.time, title: i.title, address: i.address, notes: i.notes, files: (i.files || []).map((f) => add(f.file, `i${f.id}`)) })),
  })).filter((d) => d.items.length);
  return {
    trip: {
      id: trip.id, title: trip.title, destination: trip.destination, start_date: trip.start_date, end_date: trip.end_date, notes: trip.notes,
      bookings: trip.bookings.map((b) => ({
        kind: b.kind, title: b.title, start_date: b.start_date, start_time: b.start_time, end_date: b.end_date, end_time: b.end_time,
        from_place: b.from_place, to_place: b.to_place, address: b.address, booking_ref: b.booking_ref, notes: b.notes, file: names.get(b.id) || null,
      })),
      days,
      packing: [...trip.packing].sort((a, b) => (a.category || '').localeCompare(b.category || '') || a.sort - b.sort).map((p) => ({ category: p.category, title: p.title, checked: !!p.checked })),
    },
    files,
  };
}

function OfflineBar({ trip }) {
  const app = window.HomelabApp;
  const read = useCallback(() => { try { const s = app.offlineStatus(String(trip.id)); return s ? JSON.parse(s) : null; } catch { return null; } }, [app, trip.id]);
  const [status, setStatus] = useState(() => (app?.offlineStatus ? read() : null));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!app?.offlineSave) return undefined;
    const done = (e) => { if (String(e.detail?.id) === String(trip.id)) { setBusy(false); setStatus(read()); } };
    window.addEventListener('homelab-offline', done);
    return () => window.removeEventListener('homelab-offline', done);
  }, [app, trip.id, read]);
  if (!app?.offlineSave) return null; // only inside the Nexus app
  const save = () => {
    const { trip: data, files } = offlinePayload(trip);
    setBusy(true);
    app.offlineSave(String(trip.id), JSON.stringify(data), JSON.stringify(files));
  };
  const remove = () => {
    if (!window.confirm('Offline-Unterlagen dieser Reise vom Handy löschen?')) return;
    app.offlineDelete(String(trip.id));
    setStatus(null);
  };
  const files = trip.bookings.filter((b) => b.file).length + trip.items.filter((i) => i.day).reduce((n, i) => n + (i.files?.length || 0), 0);
  const when = status?.savedAt ? new Date(status.savedAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : null;
  return (
    <div className={`tr-banner tr-offline ${status ? 'ok' : ''}`}>
      <Download size={17} />
      <span>
        <strong>{status ? 'Offline auf diesem Handy' : 'Für unterwegs offline speichern'}</strong>
        <small>{status
          ? `Stand ${when} · ${status.files} ${status.files === 1 ? 'Datei' : 'Dateien'}${status.failed ? ` · ${status.failed} fehlgeschlagen` : ''}. Ohne Verbindung auf der Startseite der App.`
          : `Buchungen, Tagesplan, Packliste${files ? ` und ${files} ${files === 1 ? 'Datei' : 'Dateien'}` : ''} – lesbar auch ohne Netz und VPN.`}</small>
      </span>
      {status && <button className="btn sm ghost" onClick={remove} disabled={busy}>Entfernen</button>}
      <button className="btn sm primary" onClick={save} disabled={busy}>{busy ? <span className="spinner sm" /> : status ? 'Aktualisieren' : 'Speichern'}</button>
    </div>
  );
}

function BookingsView({ trip, openBooking, air, onAir, onImport }) {
  const sorted = [...trip.bookings].sort((a, b) => `${a.start_date || '9'}${a.start_time || ''}`.localeCompare(`${b.start_date || '9'}${b.start_time || ''}`));
  const stays = sorted.filter((b) => b.kind === 'stay');
  const transport = sorted.filter((b) => b.kind !== 'stay');
  const nights = dayList(trip).slice(0, -1);
  const open = nights.filter((n) => !stays.some((s) => s.start_date && s.end_date && s.start_date <= n && n < s.end_date));
  const unpaid = trip.bookings.filter((b) => b.cost && !b.paid).reduce((s, b) => s + b.cost, 0);
  const loose = (air?.flights || []).filter((f) => !f.booking_id);
  // AirTrail-only flights are sorted in between the bookings by departure
  const moves = [
    ...transport.map((b) => ({ key: `b${b.id}`, at: `${b.start_date || '9'}${b.start_time || ''}`, b })),
    ...loose.map((f) => ({ key: `f${f.id}`, at: `${f.dep?.date || f.date}${f.dep?.time || ''}`, f })),
  ].sort((x, y) => x.at.localeCompare(y.at));
  return (
    <div className="tr-bookings">
      <OfflineBar trip={trip} />
      {air?.error && <div className="tr-banner" style={{ marginBottom: 10 }}><AlertTriangle size={17} /><span><strong>AirTrail nicht erreichbar</strong><small>{air.error}</small></span></div>}
      {air?.flights?.length > 0 && <FlightMap flights={air.flights} />}
      {(open.length > 0 || unpaid > 0) && (
        <div className="tr-banners">
          {open.length > 0 && (
            <button className="tr-banner warn" onClick={() => openBooking({ kind: 'stay', start_date: open[0], end_date: addDays(open[0], 1) })}>
              <AlertTriangle size={17} />
              <span><strong>{nightsLabel(open.length)} ohne Unterkunft</strong><small>{open.slice(0, 5).map(shortDate).join(', ')}{open.length > 5 ? ' …' : ''}</small></span>
              <Plus size={17} />
            </button>
          )}
          {unpaid > 0 && (
            <div className="tr-banner">
              <Wallet size={17} />
              <span><strong>{money(unpaid)} noch offen</strong><small>bei {counted(trip.bookings.filter((b) => b.cost && !b.paid).length, 'Buchung', 'Buchungen')}</small></span>
            </div>
          )}
        </div>
      )}
      <div className="tr-bookings-cols">
        <section>
          <h2 className="tr-section">Unterwegs</h2>
          {moves.map((m) => (m.b
            ? <TransportCard key={m.key} b={m.b} onOpen={() => openBooking(m.b)} air={air} onAir={onAir} />
            : <AirFlightCard key={m.key} f={m.f} webUrl={air.webUrl} onImport={() => onImport(m.f)} />))}
          <button className="tl-add boxed" onClick={() => openBooking({ kind: 'flight' })}><Plus size={15} /> Flug, Zug, Bus oder Mietwagen</button>
        </section>
        <section>
          <h2 className="tr-section">Unterkünfte</h2>
          {stays.map((b) => <StayCard key={b.id} b={b} onOpen={() => openBooking(b)} />)}
          <button className="tl-add boxed" onClick={() => openBooking({ kind: 'stay' })}><Plus size={15} /> Unterkunft</button>
        </section>
      </div>
    </div>
  );
}

// ---------- packing list ----------

// Saves the price when you leave the field or the page, never half-typed: a booking in Finanzen follows it.
function PackPrice({ item, onSaved }) {
  const [v, setV] = useState(amountInput(item.price));
  const { change, forget, flush } = useAutosave(`/api/travel/packing/${item.id}`, { name: `„${item.title}“`, delay: null, onSaved });
  const invalid = Number.isNaN(parseAmount(v));
  const type = (text) => {
    setV(text);
    const price = parseAmount(text);
    if (Number.isNaN(price)) forget('price'); else change({ price });
  };
  const leave = () => { if (invalid) toast('Ungültiger Betrag', true); else flush(); };
  return (
    <label className="tr-pack-price">
      <input inputMode="decimal" value={v} placeholder="Preis" onChange={(e) => type(e.target.value)} onBlur={leave}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} aria-label="Preis in Euro" />
      <span>€</span>
    </label>
  );
}

const BUY_STATES = [[0, 'Habe ich'], [1, 'Muss ich kaufen'], [2, 'Gekauft']];

const FACT_ICONS = { plug: Plug, money: Banknote, car: Car, volt: Zap, doc: FileText };
const deDate = (iso) => (iso ? fmt(iso, { day: 'numeric', month: 'numeric', year: 'numeric' }) : '');
const tipOpenKey = (id) => `tr-tips-open-${id}`;

function weatherLine(w) {
  const range = `${shortDate(w.from)} – ${shortDate(w.to)}`;
  const temp = `${Math.round(w.min)}–${Math.round(w.max)} °C`;
  const rain = `Niederschlag an ${Math.round(w.rainShare * 100)} % der Tage`;
  return w.kind === 'forecast'
    ? { label: `Vorhersage ${range}`, text: `${temp} · ${rain}` }
    : { label: `Üblich für ${range}`, text: `${temp} · ${rain}`, hint: `Durchschnitt der Jahre ${w.years}` };
}

// what to pack for the destination country: documents, plug, money, weather; suggestions go onto the list with one click
function CountryTips({ trip, list, onAdded }) {
  const [tips, setTips] = useState(undefined);
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(tipOpenKey(trip.id)) !== '0'; } catch { return true; } });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setTips(undefined);
    api.get(`/api/travel/trips/${trip.id}/tips`).then(setTips).catch((e) => setTips({ country: null, error: e.message }));
  }, [trip.id, trip.destination, trip.lat, trip.lng, trip.start_date, trip.end_date]);
  const toggle = () => setOpen((v) => { try { localStorage.setItem(tipOpenKey(trip.id), v ? '0' : '1'); } catch {} return !v; });

  if (tips === undefined) return <div className="tr-tips loading"><span className="spinner sm" /> Tipps für das Reiseziel werden geladen …</div>;
  if (!tips?.country) {
    if (tips?.reason === 'no_destination') return <div className="tr-tips muted"><MapPin size={15} /> Trag bei der Reise ein Reiseziel ein, dann zeigt Nexus hier Tipps für das Land.</div>;
    return tips?.error ? <div className="tr-tips muted"><AlertTriangle size={15} /> Ländertipps nicht verfügbar: {tips.error}</div> : null;
  }
  const has = (sug) => { try { const re = new RegExp(sug.match, 'i'); return list.some((p) => re.test(p.title)); } catch { return false; } };
  const missing = tips.suggestions.filter((x) => !has(x));
  const addAll = async (items) => {
    setBusy(true);
    try {
      // a suggestion may sharpen an item that is already there ("Reiseadapter" → "Reiseadapter Typ G")
      const renames = [];
      const fresh = [];
      for (const x of items) {
        let target = null;
        try { target = x.replace && list.find((p) => new RegExp(x.replace, 'i').test(p.title.trim())); } catch {}
        if (target) renames.push(api.put(`/api/travel/packing/${target.id}`, { title: x.title }));
        else fresh.push({ title: x.title, category: x.category });
      }
      await Promise.all(renames);
      const r = fresh.length ? await api.post(`/api/travel/trips/${trip.id}/packing/import`, { items: fresh }) : { added: 0 };
      const n = r.added + renames.length;
      toast(items.length === 1 ? (renames.length ? `Umbenannt in „${items[0].title}“` : `„${items[0].title}“ hinzugefügt`) : `${counted(n, 'Sache', 'Sachen')} übernommen`);
      onAdded();
    } catch (e) { toast(e.message, true); }
    setBusy(false);
  };
  const aa = tips.aa;
  const w = tips.weather && !tips.weather.error ? weatherLine(tips.weather) : null;
  const WIcon = tips.weather?.max >= 25 ? Sun : tips.weather?.max <= 3 ? Snowflake : tips.weather?.rainShare >= 0.3 ? CloudRain : Thermometer;
  const warn = aa && !aa.error && (aa.warning ? 'Reisewarnung' : aa.partialWarning ? 'Teilreisewarnung' : aa.situationWarning ? 'Hinweis zur aktuellen Lage' : null);

  return (
    <section className={`tr-tips ${open ? 'open' : ''}`}>
      <button className="tr-tips-head" onClick={toggle} aria-expanded={open}>
        <span className="tr-tips-flag" aria-hidden>{tips.country.flag}</span>
        <span className="tr-tips-title"><strong>Tipps für {tips.country.name}</strong><small>{missing.length ? `${missing.length} ${missing.length === 1 ? 'Vorschlag' : 'Vorschläge'} für die Packliste` : 'Alles Wichtige ist auf der Liste'}</small></span>
        {warn && <span className="badge warn"><ShieldAlert size={13} /> {warn}</span>}
        <ChevronDown size={18} className="tr-tips-chev" />
      </button>
      {open && (
        <Unfold><div className="tr-tips-body">
          {warn && (
            <a className="tr-banner warn" href={aa.url} target="_blank" rel="noreferrer">
              <ShieldAlert size={17} /><span><strong>Das Auswärtige Amt hat eine {warn} für {tips.country.name}</strong><small>Bitte vor der Reise die aktuellen Hinweise lesen</small></span><ExternalLink size={15} />
            </a>
          )}
          <ul className="tr-tips-facts">
            {tips.facts.map((f, i) => {
              const Icon = FACT_ICONS[f.kind] || FileText;
              return <li key={i} className={f.ok === false ? 'warn' : ''}><Icon size={15} /> <span>{f.text}</span></li>;
            })}
            {w && <li><WIcon size={15} /> <span><b>{w.label}:</b> {w.text}{w.hint && <small> ({w.hint})</small>}</span></li>}
            {tips.weather?.error && <li className="faint"><CloudRain size={15} /> <span>Wetter nicht verfügbar: {tips.weather.error}</span></li>}
          </ul>
          {tips.suggestions.length > 0 && (
            <div className="tr-tips-sugs">
              {tips.suggestions.map((x) => (has(x)
                ? <span key={x.title} className="tr-chip done" title="Schon auf der Liste"><Check size={13} /> {x.title}</span>
                : <button key={x.title} className="tr-chip" onClick={() => addAll([x])} disabled={busy} title={x.reason}><Plus size={13} /> {x.title}<small>{x.reason}</small></button>))}
              {missing.length > 1 && <button className="btn sm primary" onClick={() => addAll(missing)} disabled={busy}><Plus size={14} /> Alle {missing.length} übernehmen</button>}
            </div>
          )}
          {aa && !aa.error && (aa.docs.length > 0 || aa.notes || aa.visa) && (
            <details className="tr-tips-aa">
              <summary><FileText size={14} /> Einreise laut Auswärtigem Amt{aa.updated ? ` (Stand ${deDate(aa.updated)})` : ''}</summary>
              {aa.docs.length > 0 && <dl>{aa.docs.map((d) => <div key={d.label}><dt>{d.label}</dt><dd>{d.value}</dd></div>)}</dl>}
              {aa.notes && <p>{aa.notes}</p>}
              {aa.visa && <><h4>Visum</h4><p>{aa.visa}</p></>}
              <a href={aa.url} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Alle Reise- und Sicherheitshinweise</a>
            </details>
          )}
          {aa?.error && <div className="faint" style={{ fontSize: 12.5 }}>Hinweise des Auswärtigen Amts nicht verfügbar: {aa.error}</div>}
          <div className="tr-tips-foot">Ohne Gewähr: Einreiseregeln können sich kurzfristig ändern. Stecker, Währung und Verkehr aus Nexus' eigener Tabelle, Wetter von Open-Meteo.</div>
        </div></Unfold>
      )}
    </section>
  );
}

function PackingView({ trip, setTrip, reload }) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('');
  const [hideDone, setHideDone] = useState(false);
  const [onlyBuy, setOnlyBuy] = useState(false);
  const [edit, setEdit] = useState(null);
  const [others, setOthers] = useState([]);
  const input = useRef();
  const [, once] = useBusy();
  const list = trip.packing;
  const done = list.filter((p) => p.checked).length;
  const cats = [...new Set(list.map((p) => p.category || 'Sonstiges'))];
  const toBuy = list.filter((p) => p.buy === 1);
  const bought = list.filter((p) => p.buy === 2);
  const sum = (rows) => rows.reduce((s, p) => s + (p.price || 0), 0);
  const unpriced = toBuy.filter((p) => p.price == null).length;

  const show = (p) => setTrip((t) => ({ ...t, packing: t.packing.map((x) => (x.id === p.id ? { ...x, ...p } : x)) }));
  const update = (p, patch) => {
    show({ id: p.id, ...patch });
    api.put(`/api/travel/packing/${p.id}`, patch).catch((e) => { toast(e.message, true); reload(); });
  };

  useEffect(() => {
    api.get('/api/travel/trips').then((all) => setOthers(all.filter((t) => t.id !== trip.id && t.pack_total > 0))).catch(() => {});
  }, [trip.id]);

  const add = async (e) => {
    e.preventDefault();
    const name = title.trim();
    if (!name) return;
    setTitle(''); // at once: a second Enter finds nothing to add again
    input.current?.focus();
    try {
      const row = await api.post(`/api/travel/trips/${trip.id}/packing`, { title: name, category: category || null });
      setTrip((t) => ({ ...t, packing: [...t.packing, row] }));
    } catch (err) { setTitle((now) => now || name); toast(err.message, true); }
  };
  const toggle = (p) => {
    // packing something that was still to buy means it has been bought (the server does the same)
    const patch = { checked: p.checked ? 0 : 1, ...(!p.checked && p.buy === 1 ? { buy: 2 } : {}) };
    setTrip((t) => ({ ...t, packing: t.packing.map((x) => (x.id === p.id ? { ...x, ...patch } : x)) }));
    api.put(`/api/travel/packing/${p.id}`, { checked: !p.checked }).catch((e) => { toast(e.message, true); reload(); });
  };
  const [asking, setAsking] = useState(null); // item to delete that is in Finanzen, or 'all'
  const askingFor = asking === 'all' ? bookedRows(trip, 'packing') : asking ? bookedRows(trip, 'packing', asking.id) : [];
  const remove = (p, query) => {
    if (query == null && bookedRows(trip, 'packing', p.id).length) { setAsking(p); return; }
    setAsking(null);
    setTrip((t) => ({ ...t, packing: t.packing.filter((x) => x.id !== p.id) }));
    api.del(`/api/travel/packing/${p.id}${query || ''}`).catch((e) => { toast(e.message, true); reload(); });
  };
  const importFrom = once(async (from) => {
    if (!from) return;
    try {
      const r = await api.post(`/api/travel/trips/${trip.id}/packing/import`, { from });
      toast(r.added ? `${counted(r.added, 'Eintrag', 'Einträge')} hinzugefügt` : 'Alles schon auf der Liste');
      reload();
    } catch (e) { toast(e.message, true); }
  });
  const reset = async (clear, query) => {
    if (clear && query == null) {
      if (bookedRows(trip, 'packing').length) { setAsking('all'); return; }
      if (!window.confirm('Die ganze Packliste leeren?')) return;
    }
    setAsking(null);
    try {
      await api.post(`/api/travel/trips/${trip.id}/packing/reset${query || ''}`, { clear });
      reload();
    } catch (e) { toast(e.message, true); }
  };

  return (
    <div className="tr-packing">
      <div className="tr-pack-top">
        <Ring value={list.length ? done / list.length : 0} size={64}>{list.length ? `${Math.round((done / list.length) * 100)}%` : '–'}</Ring>
        <div className="tr-pack-top-text">
          <strong>{list.length ? (done === list.length ? 'Alles gepackt!' : `${counted(list.length - done, 'Sache', 'Sachen')} noch einpacken`) : 'Packliste'}</strong>
          <span>{list.length ? `${done} von ${list.length} erledigt` : 'Starte mit der Standardliste oder übernimm eine Liste einer früheren Reise.'}</span>
        </div>
        <div className="tr-pack-top-actions">
          {list.length > 0 && (
            <button className="btn sm ghost" onClick={() => setHideDone((v) => !v)}>{hideDone ? <Eye size={14} /> : <EyeOff size={14} />} <span className="hide-sm">{hideDone ? 'Alle zeigen' : 'Gepacktes ausblenden'}</span></button>
          )}
          {done > 0 && <button className="btn sm ghost" onClick={() => reset(false)} title="Alle Haken entfernen"><RotateCcw size={14} /> <span className="hide-sm">Zurücksetzen</span></button>}
        </div>
      </div>

      <CountryTips trip={trip} list={list} onAdded={reload} />

      {(toBuy.length > 0 || bought.length > 0) && (
        <div className="tr-pack-shop">
          <ShoppingBag size={18} />
          <span>
            <strong>{toBuy.length ? `Noch kaufen: ${toBuy.length} ${toBuy.length === 1 ? 'Sache' : 'Sachen'}` : 'Alles besorgt'}{sum(toBuy) > 0 ? ` · ca. ${money(sum(toBuy))}` : ''}</strong>
            <small>
              {[unpriced > 0 && `${unpriced} ohne Preis`, bought.length > 0 && `Schon gekauft: ${bought.length}${sum(bought) > 0 ? ` für ${money(sum(bought))}` : ''}`, (sum(toBuy) + sum(bought)) > 0 && `zusammen ${money(sum(toBuy) + sum(bought))}`].filter(Boolean).join(' · ')}
            </small>
          </span>
          {toBuy.length > 0 && <button className={`btn sm ${onlyBuy ? 'primary' : 'ghost'}`} onClick={() => setOnlyBuy((v) => !v)}>{onlyBuy ? 'Alle zeigen' : 'Nur Einkäufe'}</button>}
        </div>
      )}

      <form className="tr-pack-add" onSubmit={add}>
        <Plus size={18} className="faint" />
        <input aria-label="Neuer Gegenstand" ref={input} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Etwas hinzufügen …" />
        <input aria-label="Kategorie" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Kategorie" list="tr-pack-cats" className="tr-pack-cat" />
        <datalist id="tr-pack-cats">{[...new Set([...cats, 'Dokumente', 'Kleidung', 'Hygiene', 'Technik', 'Sonstiges'])].map((c) => <option key={c} value={c} />)}</datalist>
        <button className="btn primary sm" type="submit" disabled={!title.trim()}>Hinzufügen</button>
      </form>

      {!list.length || others.length > 0 ? (
        <div className="tr-pack-import">
          <button className="tr-chip" onClick={() => importFrom('default')}><Luggage size={13} /> Standardliste einfügen</button>
          {others.map((t) => <button key={t.id} className="tr-chip" onClick={() => importFrom(t.id)}><Copy size={13} /> Von „{t.title}“ ({t.pack_total})</button>)}
        </div>
      ) : null}

      <div className="tr-pack-grid">
        {cats.map((c) => {
          const rows = list.filter((p) => (p.category || 'Sonstiges') === c);
          const shown = rows.filter((p) => (!hideDone || !p.checked) && (!onlyBuy || p.buy === 1)).sort((a, b) => a.checked - b.checked);
          const n = rows.filter((p) => p.checked).length;
          if ((hideDone || onlyBuy) && !shown.length) return null;
          return (
            <MotionList as="section" key={c} className="tr-pack-sec">
              <h3><span>{c}</span><small className={n === rows.length ? 'ok' : ''}>{n}/{rows.length}</small></h3>
              {shown.map((p) => (
                <div key={p.id} className={`tr-pack-row ${edit === p.id ? 'open' : ''}`}>
                  <div className={`tr-pack-item ${p.checked ? 'on' : ''}`}>
                    <button className="tr-pack-check" onClick={() => toggle(p)} aria-pressed={!!p.checked}>
                      <span className="tl-check-circle"><Check size={13} strokeWidth={3} /></span>
                      <span className="tr-pack-text">
                        <span className="tr-pack-title"><span className="strike">{p.title}</span></span>
                        {p.buy === 1 && <span className="tr-pack-tag buy">kaufen{p.price != null ? ` · ${money(p.price)}` : ''}</span>}
                        {p.buy === 2 && <span className="tr-pack-tag ok">gekauft{p.price != null ? ` · ${money(p.price)}` : ''}</span>}
                      </span>
                    </button>
                    <button className={`btn sm icon ghost tr-pack-shopbtn ${p.buy ? 'set' : ''}`} onClick={() => setEdit(edit === p.id ? null : p.id)}
                      aria-expanded={edit === p.id} aria-label="Habe ich / kaufen" title="Habe ich schon? Preis?"><ShoppingBag size={14} /></button>
                    <button className="btn sm icon ghost tr-pack-x" onClick={() => remove(p)} aria-label="Entfernen"><X size={14} /></button>
                  </div>
                  {edit === p.id && (
                    <div className="tr-pack-edit">
                      <div className="seg" role="radiogroup" aria-label={`${p.title}: habe ich schon?`}>
                        {BUY_STATES.map(([k, label]) => (
                          <button key={k} type="button" role="radio" aria-checked={(p.buy || 0) === k} className={(p.buy || 0) === k ? 'on' : ''} onClick={() => update(p, { buy: k })}>{label}</button>
                        ))}
                      </div>
                      {p.buy > 0 && <PackPrice key={p.id} item={p} onSaved={show} />}
                    </div>
                  )}
                </div>
              ))}
            </MotionList>
          );
        })}
      </div>
      {list.length > 0 && <button className="btn sm ghost danger tr-pack-clear" onClick={() => reset(true)}><Trash2 size={14} /> Liste leeren</button>}
      {asking && (
        <DeleteBooked title={asking === 'all' ? 'Packliste leeren' : `„${asking.title}“ von der Packliste löschen`} rows={askingFor}
          onDelete={(query) => (asking === 'all' ? reset(true, query) : remove(asking, query))} onClose={() => setAsking(null)} />
      )}
    </div>
  );
}

// ---------- costs ----------

const EXPENSE_CATS = {
  food: ['Essen & Trinken', Utensils], transport: ['Transport vor Ort', Bus], sight: ['Eintritt & Ausflüge', Ticket],
  shopping: ['Einkaufen', ShoppingBag], stay: ['Unterkunft', BedDouble], other: ['Sonstiges', Wallet],
};
const COMMON_CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'DKK', 'SEK', 'NOK', 'PLN', 'CZK', 'HUF', 'TRY', 'THB', 'JPY', 'AUD', 'CAD'];
const fmtNum = (n, d = 2) => Number(n).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const curAmount = (n, cur) => { try { return Number(n).toLocaleString('de-DE', { style: 'currency', currency: cur }); } catch { return `${fmtNum(n)} ${cur}`; } };
// an exchange rate, not an amount: "1.085" is 1,085 here
const parseRate = (v) => Number(String(v ?? '').replace(/\s/g, '').replace(',', '.'));

function ExpenseModal({ trip, expense, onClose, onSaved }) {
  const today = todayIso();
  const lastCur = (() => { try { return localStorage.getItem(`tr-exp-cur-${trip.id}`); } catch { return null; } })();
  const [v, setV] = useState(() => ({
    category: 'food',
    date: today >= trip.start_date && today <= trip.end_date ? today : trip.start_date,
    currency: lastCur || trip.currency || 'EUR',
    ...expense,
    amount: amountInput(expense.amount),
    rate: expense.rate != null && expense.currency !== 'EUR' ? amountInput(expense.rate) : '',
  }));
  const [auto, setAuto] = useState(null); // { rate, date, source } fetched for the chosen currency and day
  const [rateErr, setRateErr] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [localCur, setLocalCur] = useState(trip.currency);
  const set = (k, val) => setV((s) => ({ ...s, [k]: val }));
  const setCur = (c) => setV((s) => ({ ...s, currency: c, rate: c === s.currency ? s.rate : '' })); // a rate belongs to its currency

  // the currency of the country is only known once the tips found the country
  useEffect(() => {
    if (trip.currency || expense.id) return;
    api.get(`/api/travel/trips/${trip.id}/tips`).then((t) => {
      const c = t?.country?.currency;
      if (!c) return;
      setLocalCur(c);
      if (!lastCur) setV((s) => (s.currency === 'EUR' && !s.amount ? { ...s, currency: c } : s));
    }).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const cur = String(v.currency || 'EUR').toUpperCase();
  useEffect(() => {
    setAuto(null);
    setRateErr('');
    if (cur === 'EUR' || !/^[A-Z]{3}$/.test(cur)) return undefined;
    const stop = new AbortController(); // a late rate must not be used for the currency chosen since
    const t = setTimeout(() => {
      api.get(`/api/travel/rates?cur=${cur}&date=${v.date || ''}`, stop.signal).then(setAuto).catch((e) => setRateErr(e.message));
    }, 250);
    return () => { clearTimeout(t); stop.abort(); };
  }, [cur, v.date]);

  const amount = parseAmount(v.amount);
  const manual = v.rate !== '' && v.rate != null ? parseRate(v.rate) : NaN;
  const rate = cur === 'EUR' ? 1 : Number.isFinite(manual) && manual > 0 ? manual : auto?.rate;
  const eur = Number.isFinite(amount) && rate ? Math.round(amount * rate * 100) / 100 : null;

  const save = async (e) => {
    e?.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const body = { ...v, currency: cur, amount: v.amount, rate: cur === 'EUR' ? 1 : rate };
      if (v.id) await api.put(`/api/travel/expenses/${v.id}`, body);
      else await api.post(`/api/travel/trips/${trip.id}/expenses`, body);
      try { localStorage.setItem(`tr-exp-cur-${trip.id}`, cur); } catch {}
      onSaved(v.id ? 'Gespeichert' : `${eur != null ? money(eur) : 'Ausgabe'} erfasst`);
    } catch (err) { setError(err.message); setSaving(false); }
  };
  const remove = async () => {
    if (!window.confirm(`„${v.title}“ löschen?${v.fin_tx_id ? ' Die Buchung in Finanzen wird ebenfalls gelöscht.' : ''}`)) return;
    try { await api.del(`/api/travel/expenses/${v.id}`); } catch (err) { setError(err.message); return; }
    onSaved('Gelöscht');
  };
  const curOptions = [...new Set(['EUR', localCur, ...COMMON_CURRENCIES].filter(Boolean))];
  return (
    <Modal title={v.id ? 'Ausgabe bearbeiten' : 'Ausgabe erfassen'} onClose={onClose}
      footer={<ModalFoot onDelete={v.id && remove} onClose={onClose} onSave={save} saving={saving} />}>
      <form onSubmit={save}>
        <div className="tr-exp-amount">
          <input className="tr-exp-input" inputMode="decimal" autoFocus={!v.id} placeholder="0,00" value={v.amount} onChange={(e) => set('amount', e.target.value)} aria-label="Betrag" />
          <input className="tr-exp-cur" value={v.currency} list="tr-exp-curs" maxLength={3} onChange={(e) => setCur(e.target.value.toUpperCase())} aria-label="Währung" />
          <datalist id="tr-exp-curs">{curOptions.map((c) => <option key={c} value={c} />)}</datalist>
        </div>
        {localCur && localCur !== 'EUR' && (
          <div className="tr-exp-quick">
            {[...new Set(['EUR', localCur])].map((c) => <button type="button" key={c} className={`tr-chip ${cur === c ? 'move' : ''}`} onClick={() => setCur(c)}>{c}</button>)}
          </div>
        )}
        {cur !== 'EUR' && (
          <div className="tr-exp-conv">
            {eur != null ? <strong>= {money(eur)}</strong> : <span className="faint">{rateErr || (auto ? '' : 'Kurs wird geladen …')}</span>}
            <label>
              <span>1 {cur} =</span>
              <input inputMode="decimal" value={v.rate} placeholder={auto ? auto.rate.toLocaleString('de-DE', { maximumSignificantDigits: 5 }) : ''} onChange={(e) => set('rate', e.target.value)} aria-label="Wechselkurs" />
              <span>€</span>
            </label>
            <small>{v.rate ? 'eigener Kurs (z. B. von der Kartenabrechnung)' : auto ? `Kurs ${auto.source} vom ${shortDate(auto.date)}` : ''}</small>
          </div>
        )}
        <div className="tr-kinds" role="group" aria-label="Kategorie" style={{ marginTop: 14 }}>
          {Object.entries(EXPENSE_CATS).map(([k, [label, Icon]]) => (
            <button key={k} type="button" className={v.category === k ? 'on' : ''} onClick={() => set('category', k)}><Icon size={15} /> {label}</button>
          ))}
        </div>
        <div className="form-grid">
          <Field field={{ key: 'title', label: 'Wofür', required: true, placeholder: 'z. B. Abendessen im Pub', full: true }} value={v.title} onChange={set} />
          <Field field={{ key: 'date', label: 'Datum', type: 'date' }} value={v.date} onChange={set} />
        </div>
        <button type="submit" hidden />
      </form>
      {v.fin_tx_id && <div className="hint" style={{ marginTop: 10 }}>In Finanzen gebucht – Änderungen werden dort übernommen.</div>}
      {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
    </Modal>
  );
}

const GROUP_COLORS = ['#2563eb', '#0891b2', '#16a34a', '#d97706', '#db2777', '#9333ea', '#64748b', '#dc2626', '#65a30d', '#0f766e'];

function costRows(trip) {
  return [
    ...trip.bookings.filter((b) => b.cost).map((b) => ({
      key: `booking:${b.id}`, type: 'booking', id: b.id, group: BOOKING_KINDS[b.kind]?.[0] || 'Sonstiges', Icon: (BOOKING_KINDS[b.kind] || BOOKING_KINDS.other)[1],
      title: b.kind !== 'stay' && (b.from_place || b.to_place) ? [b.from_place, b.to_place].filter(Boolean).join(' → ') : b.title,
      date: b.start_date, cost: b.cost, paid: !!b.paid, booking: true, fin: b.fin_tx_id,
    })),
    ...trip.items.filter((i) => i.cost).map((i) => ({
      key: `item:${i.id}`, type: 'item', id: i.id, group: ITEM_KINDS[i.kind]?.[0] || 'Sonstiges', Icon: (ITEM_KINDS[i.kind] || ITEM_KINDS.other)[1],
      title: i.title, date: i.day, cost: i.cost, fin: i.fin_tx_id,
    })),
    ...(trip.expenses || []).map((x) => ({
      key: `expense:${x.id}`, type: 'expense', id: x.id, group: (EXPENSE_CATS[x.category] || EXPENSE_CATS.other)[0], Icon: (EXPENSE_CATS[x.category] || EXPENSE_CATS.other)[1],
      title: x.title, date: x.date, cost: x.eur, fin: x.fin_tx_id, spent: true, paid: true, expense: x,
      foreign: x.currency !== 'EUR' ? curAmount(x.amount, x.currency) : null,
    })),
    ...trip.packing.filter((p) => p.buy === 2 && p.price).map((p) => ({
      key: `packing:${p.id}`, type: 'packing', id: p.id, group: 'Einkäufe vor der Reise', Icon: ShoppingBag,
      title: p.title, date: null, cost: p.price, fin: p.fin_tx_id, paid: true, shop: true,
    })),
  ];
}

function FinanceModal({ trip, rows, onClose, onSaved }) {
  const [category, setCategory] = useState('Urlaub');
  const open = rows.filter((r) => !r.fin);
  const [picked, setPicked] = useState(() => new Set(open.map((r) => r.key)));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const sum = open.filter((r) => picked.has(r.key)).reduce((s, r) => s + r.cost, 0);
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const r = await api.post(`/api/travel/trips/${trip.id}/finance`, {
        category, entries: open.filter((x) => picked.has(x.key)).map((x) => ({ type: x.type, id: x.id })),
      });
      onSaved(`${r.added} ${r.added === 1 ? 'Ausgabe' : 'Ausgaben'} in Finanzen gebucht`);
    } catch (e) { setError(e.message); setSaving(false); }
  };
  const toggle = (k) => setPicked((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });
  return (
    <Modal title="In Finanzen übernehmen" onClose={onClose}
      footer={(
        <>
          <span className="faint">{picked.size} Posten · {money(sum)}</span>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Abbrechen</button>
          <button className="btn primary" onClick={save} disabled={saving || !picked.size}>Buchen</button>
        </>
      )}>
      <div className="form-grid">
        <Field field={{ key: 'category', label: 'Kategorie', datalist: ['Urlaub', 'Mobilität', 'Restaurant & Café', 'Freizeit'] }} value={category} onChange={(k, v) => setCategory(v)} />
      </div>
      <div className="tr-fin-list">
        {open.map((r) => (
          <label key={r.key} className="tr-fin-row">
            <input type="checkbox" checked={picked.has(r.key)} onChange={() => toggle(r.key)} />
            <span className="tr-ellipsis" style={{ flex: 1 }}>{r.title}</span>
            <span className="faint">{r.date ? shortDate(r.date) : shortDate(trip.start_date)}</span>
            <strong className="fin-amount">{money(r.cost)}</strong>
          </label>
        ))}
      </div>
      <div className="hint" style={{ marginTop: 10 }}>Jeder Posten wird eine Ausgabe am Datum der Buchung bzw. des Reisetags, mit der Notiz „Reise: {trip.title}“. Übernommene Buchungen gelten als bezahlt.</div>
      {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
    </Modal>
  );
}

function CostsView({ trip, onEdit, reload, openExpense }) {
  const [modal, setModal] = useState(false);
  const rows = costRows(trip);
  const total = rows.reduce((s, r) => s + r.cost, 0);
  const spent = rows.filter((r) => r.spent).reduce((s, r) => s + r.cost, 0);
  const today = todayIso();
  const spentToday = rows.filter((r) => r.spent && r.date === today).reduce((s, r) => s + r.cost, 0);
  const running = today >= trip.start_date && today <= trip.end_date;
  const paid = rows.filter((r) => r.paid || r.fin).reduce((s, r) => s + r.cost, 0);
  const inFinance = rows.filter((r) => r.fin).reduce((s, r) => s + r.cost, 0);
  const days = diffDays(trip.start_date, trip.end_date) + 1;
  const groups = [...rows.reduce((m, r) => m.set(r.group, (m.get(r.group) || 0) + r.cost), new Map())].sort((a, b) => b[1] - a[1]);
  const left = trip.budget ? trip.budget - total : null;
  const openCount = rows.filter((r) => !r.fin).length;
  const unlink = async (r) => {
    if (!window.confirm(`Die Ausgabe „${r.title}“ wieder aus Finanzen löschen?`)) return;
    try { await api.del(`/api/travel/finance/${r.type}/${r.id}`); } catch (err) { toast(err.message, true); return; }
    toast('Aus Finanzen entfernt');
    reload();
  };
  return (
    <div className="tr-costs">
      <div className="tr-cost-hero">
        <div className="tr-cost-total">
          <small>Kosten der Reise</small>
          <strong>{money(total)}</strong>
          <span>{money(total / days)} pro Tag · {money(paid)} bezahlt{spent ? ` · ${money(spent)} unterwegs ausgegeben` : ''}</span>
          {running && <span className="tr-cost-today">Heute ausgegeben: <b>{money(spentToday)}</b></span>}
        </div>
        {trip.budget ? (
          <Ring value={total / trip.budget} size={86} stroke={8}>
            <b className={left < 0 ? 'fin-neg' : ''}>{Math.round((total / trip.budget) * 100)}%</b><small>vom Budget</small>
          </Ring>
        ) : <button className="btn sm" onClick={onEdit}>Budget festlegen</button>}
      </div>
      {trip.budget ? (
        <div className={`tr-banner ${left < 0 ? 'warn' : ''}`} style={{ cursor: 'default' }}>
          <Wallet size={17} />
          <span><strong>{left >= 0 ? `Noch ${money(left)} frei` : `${money(-left)} über Budget`}</strong><small>Budget {money(trip.budget)}</small></span>
        </div>
      ) : null}

      <button className="tr-banner tr-exp-add" onClick={() => openExpense({})}>
        <Plus size={17} />
        <span><strong>Ausgabe erfassen</strong><small>Essen, Taxi, Eintritt … auch in {trip.currency && trip.currency !== 'EUR' ? trip.currency : 'Fremdwährung'}, wird zum Tageskurs umgerechnet</small></span>
      </button>

      {!rows.length ? (
        <div className="tr-hint" style={{ textAlign: 'center', padding: '30px 10px' }}>Noch keine Kosten. Trag Preise bei Buchungen und bei Orten im Tagesplan ein oder erfasse unterwegs, was du ausgibst.</div>
      ) : (
        <>
          <div className="tr-stack" aria-hidden="true">
            {groups.map(([g, v], i) => <i key={g} style={{ flex: v, background: GROUP_COLORS[i % GROUP_COLORS.length] }} />)}
          </div>
          <div className="tr-legend">
            {groups.map(([g, v], i) => (
              <span key={g}><i style={{ background: GROUP_COLORS[i % GROUP_COLORS.length] }} />{g}<b>{money(v)}</b></span>
            ))}
          </div>

          {moduleOn('finance') && <div className="tr-fin-bar">
            <Bank size={17} />
            <span><strong>Finanzen</strong><small>{inFinance ? `${money(inFinance)} schon gebucht` : 'Noch nichts gebucht'}{openCount ? ` · ${openCount} Posten offen` : ''}</small></span>
            <span className="spacer" />
            {openCount > 0 && <button className="btn sm primary" onClick={() => setModal(true)}>Übernehmen</button>}
          </div>}

          <div className="tr-cost-list">
            {[...rows].sort((a, b) => (a.date || '').localeCompare(b.date || '') || b.cost - a.cost).map((r) => (
              <div key={r.key} className={`tr-cost-row ${r.expense ? 'click' : ''}`} {...(r.expense && { role: 'button', ...opens(() => openExpense(r.expense)) })}>
                <span className="tr-cost-icon"><r.Icon size={15} /></span>
                <span className="tr-cost-text"><strong>{r.title}</strong><small>{[r.foreign, r.group, r.date && shortDate(r.date)].filter(Boolean).join(' · ')}</small></span>
                {r.fin ? (
                  <button className="tr-tag ok" onClick={(e) => { e.stopPropagation(); unlink(r); }} title="Wieder aus Finanzen entfernen"><Check size={12} /> Finanzen <Undo2 size={12} /></button>
                ) : r.booking ? <span className={`tr-tag ${r.paid ? 'ok' : 'warn'}`}>{r.paid ? 'bezahlt' : 'offen'}</span> : null}
                <strong className="fin-amount">{money(r.cost)}</strong>
              </div>
            ))}
          </div>
        </>
      )}
      {modal && <FinanceModal trip={trip} rows={rows} onClose={() => setModal(false)} onSaved={(msg) => { setModal(false); toast(msg); reload(); }} />}
    </div>
  );
}

// ---------- photos ----------

function PhotosView({ trip, reload }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [tries, setTries] = useState(0);
  const [open, setOpen] = useState(null);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    let alive = true;
    setError(null);
    (async () => {
      let first;
      try {
        let page = 1;
        let items = [];
        // a trip rarely has more than a few thousand photos; load them all, page by page
        for (let i = 0; i < 12 && page; i++) {
          const r = await api.get(`/api/travel/trips/${trip.id}/photos?page=${page}`);
          first = first || r;
          items = items.concat(r.items || []);
          page = r.nextPage;
          if (alive) setData({ ...first, items, loading: !!page });
        }
      } catch (e) {
        if (!alive) return;
        if (!first) { setError(e); return; }
        setData((d) => ({ ...d, loading: false }));
        toast(`Es sind noch nicht alle Fotos da: ${e.message}`, true);
      }
    })();
    return () => { alive = false; };
  }, [trip.id, tries]);

  if (error) return <LoadError error={error} onRetry={() => setTries((n) => n + 1)} />;
  if (!data) return <div className="center-screen" style={{ minHeight: 200 }}><div className="spinner" /></div>;
  if (!data.configured) {
    return (
      <div className="tr-empty-state">
        <Images size={30} />
        <strong>Immich ist nicht verbunden</strong>
        <p>Verbinde Immich unter Einstellungen, dann erscheinen hier automatisch alle Fotos aus dem Reisezeitraum.</p>
        <Link className="btn" to="/settings/immich">Immich einrichten</Link>
      </div>
    );
  }
  const items = data.items;
  if (!items.length) {
    const upcoming = tripStatus(trip).kind === 'upcoming';
    return (
      <div className="tr-empty-state">
        <Images size={30} />
        <strong>{upcoming ? 'Noch keine Fotos' : 'Keine Fotos in diesem Zeitraum'}</strong>
        <p>{upcoming ? 'Sobald du unterwegs fotografierst und Immich die Bilder hochlädt, erscheinen sie hier, sortiert nach Reisetag.' : `Immich hat zwischen ${shortDate(trip.start_date)} und ${shortDate(trip.end_date)} keine Fotos.`}</p>
      </div>
    );
  }
  const days = dayList(trip);
  const byDay = new Map();
  items.forEach((p, i) => {
    const d = (p.taken || '').slice(0, 10);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push({ p, i });
  });
  const setCover = async (p) => {
    try { await api.put(`/api/travel/trips/${trip.id}/cover`, { asset: p.id }); } catch (err) { toast(err.message, true); return; }
    toast('Titelbild gesetzt');
    setPicking(false);
    reload();
  };
  return (
    <div className="tr-photos">
      <div className="tr-plan-tools">
        <span className="faint">{data.loading ? `${items.length}+ Fotos und Videos` : counted(items.length, 'Aufnahme', 'Fotos und Videos')}</span>
        <span className="spacer" />
        <button className={`btn sm ${picking ? 'primary' : 'ghost'}`} onClick={() => setPicking((v) => !v)}><ImageIcon size={14} /> {picking ? 'Foto antippen …' : 'Titelbild wählen'}</button>
        {data.webUrl && <a className="btn sm ghost" href={data.webUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Immich</a>}
      </div>
      {[...byDay].map(([d, list]) => {
        const di = days.indexOf(d);
        return (
          <section key={d} className="tr-photo-day">
            <h3>{di >= 0 && <span className="tr-dayhead-num" style={{ '--c': DAY_COLORS[di % DAY_COLORS.length] }}>Tag {di + 1}</span>} {d ? dayLabel(d) : 'Ohne Datum'} <small>{list.length}</small></h3>
            <div className="tr-photo-grid">
              {list.map(({ p, i }) => (
                <button key={p.id} className={`${picking ? 'picking' : ''} ${trip.cover === p.id ? 'cover' : ''}`} onClick={() => (picking ? setCover(p) : setOpen(i))}>
                  <img src={thumbUrl(p.id)} alt="" loading="lazy" />
                  {p.type === 'VIDEO' && <span className="tr-photo-badge"><Play size={12} /></span>}
                </button>
              ))}
            </div>
          </section>
        );
      })}
      {open != null && <Viewer items={items} index={open} webUrl={data.webUrl} title={trip.title} slideMs={5000} onClose={() => setOpen(null)} onIndex={setOpen} />}
    </div>
  );
}

// ---------- trip detail ----------

// ---------- review ----------

const MOODS = { 1: ['Schlecht', Frown], 2: ['Mäßig', Annoyed], 3: ['Okay', Meh], 4: ['Gut', Smile], 5: ['Super', Laugh] };
const fmtKm = (n) => `${Math.round(n).toLocaleString('de-DE')} km`;

function ReviewView({ trip }) {
  const { data: r, error, reload } = useLoad(trip.id, (signal) => api.get(`/api/travel/trips/${trip.id}/review`, signal));
  const [open, setOpen] = useState(null);
  const days = dayList(trip);
  const status = tripStatus(trip);

  const planned = trip.items.filter((i) => i.day);
  const done = planned.filter((i) => i.done);
  // walked/driven between the places of each day, as the crow flies
  const groundKm = days.reduce((sum, d) => {
    const pts = planned.filter((i) => i.day === d && i.lat != null).sort((a, b) => a.sort - b.sort);
    return sum + pts.slice(1).reduce((s, p, i) => s + km(pts[i], p), 0);
  }, 0);
  const rows = costRows(trip);
  const total = rows.reduce((s, x) => s + x.cost, 0);
  const groups = [...rows.reduce((m, x) => m.set(x.group, (m.get(x.group) || 0) + x.cost), new Map())].sort((a, b) => b[1] - a[1]);
  const moods = (r?.journal || []).filter((e) => e.mood);
  const moodAvg = moods.length ? moods.reduce((s, e) => s + e.mood, 0) / moods.length : null;
  const [moodLabel, MoodIcon] = moodAvg ? MOODS[Math.round(moodAvg)] : [];
  const flights = r?.flights?.list || [];

  const { points, lines } = useMemo(() => {
    const pts = [];
    const lns = [];
    days.forEach((d, di) => {
      const color = DAY_COLORS[di % DAY_COLORS.length];
      const list = planned.filter((i) => i.day === d && i.lat != null).sort((a, b) => a.sort - b.sort);
      list.forEach((it) => pts.push({ id: it.id, lat: it.lat, lng: it.lng, label: di + 1, color, title: it.title, sub: `Tag ${di + 1}${it.done ? ' · erledigt' : ''}` }));
      lns.push({ color, coords: list.map((i) => [i.lat, i.lng]) });
    });
    for (const b of trip.bookings) if (b.kind === 'stay' && b.lat != null) pts.push({ id: `b${b.id}`, lat: b.lat, lng: b.lng, stay: true, color: '#475569', title: b.title, sub: bookingWhen(b) });
    const seen = new Set();
    for (const f of flights) {
      if (f.from?.lat == null || f.to?.lat == null) continue;
      for (const a of [f.from, f.to]) if (!seen.has(a.id)) { seen.add(a.id); pts.push({ id: `a${a.id}`, lat: a.lat, lng: a.lng, svg: PLANE_SVG, color: '#0284c7', title: airportName(a), sub: a.name }); }
      lns.push({ color: '#0284c7', coords: arc(f.from, f.to), solid: true });
    }
    return { points: pts, lines: lns };
  }, [trip, flights]); // eslint-disable-line react-hooks/exhaustive-deps

  const stats = [
    ['Tage', `${days.length}`, nightsLabel(days.length - 1)],
    ['Orte', `${planned.length}`, done.length ? `${done.length} abgehakt` : 'im Tagesplan'],
    groundKm >= 1 && ['Vor Ort', fmtKm(groundKm), 'Luftlinie zwischen den Orten'],
    r?.flights?.km > 0 && ['Geflogen', fmtKm(r.flights.km), `${flights.length} ${flights.length === 1 ? 'Flug' : 'Flüge'}${r.flights.minutes ? ` · ${Math.floor(r.flights.minutes / 60)} h ${pad(r.flights.minutes % 60)} min` : ''}`],
    r?.photos?.count > 0 && ['Fotos', `${r.photos.count}${r.photos.more ? '+' : ''}`, r.photos.cities?.length ? r.photos.cities.slice(0, 3).join(', ') : 'in Immich'],
    total > 0 && ['Kosten', money(total), `${money(total / days.length)} pro Tag${trip.budget ? ` · ${Math.round((total / trip.budget) * 100)} % vom Budget` : ''}`],
    moodAvg && ['Stimmung', moodLabel, `Ø aus ${moods.length} ${moods.length === 1 ? 'Tagebuch-Tag' : 'Tagebuch-Tagen'}`],
  ].filter(Boolean);

  const photoItems = r?.photos?.highlights || [];
  return (
    <div className="tr-review">
      {status.kind === 'upcoming' && <div className="tr-hint" style={{ marginBottom: 12 }}>Die Reise hat noch nicht begonnen. Der Rückblick füllt sich mit Tagesplan, Fotos, Tagebuch und Ausgaben, sobald es losgeht.</div>}
      <div className="tr-rv-stats">
        {stats.map(([label, value, sub]) => (
          <div key={label}><span>{label}</span><strong>{label === 'Stimmung' && MoodIcon ? <><MoodIcon size={20} className={`mood-${Math.round(moodAvg)}`} style={{ color: 'var(--mood)' }} /> {value}</> : value}</strong><small>{sub}</small></div>
        ))}
      </div>

      {points.length > 0 && (
        <div className="tr-rv-map"><TripMap points={points} lines={lines} fitKey={`rv-${trip.id}-${points.length}`} fitTo={points.filter((p) => !p.svg)} /></div>
      )}

      {!r ? <Skeleton error={error} onRetry={reload} /> : (
        <>
          {photoItems.length > 0 && (
            <>
              <h2 className="tr-section">Highlights <span>{r.photos.highlights.some((p) => p.fav) ? 'Favoriten und Fotos über die ganze Reise verteilt' : 'Fotos über die ganze Reise verteilt'}</span></h2>
              <div className="tr-rv-photos">
                {photoItems.map((p, i) => (
                  <button aria-label="Foto öffnen" key={p.id} onClick={() => setOpen(i)} className={i === 0 ? 'big' : ''}><img src={thumbUrl(p.id)} alt="" loading="lazy" />{p.fav && <Sparkles size={13} className="tr-rv-fav" />}</button>
                ))}
              </div>
            </>
          )}
          {r.photos?.error && <div className="faint" style={{ fontSize: 13 }}>Fotos nicht verfügbar: {r.photos.error}</div>}

          {r.journal.length > 0 && (
            <>
              <h2 className="tr-section">Tagebuch <span>{r.journal.length} {r.journal.length === 1 ? 'Eintrag' : 'Einträge'}</span></h2>
              <div className="tr-rv-journal">
                {r.journal.map((e) => {
                  const M = MOODS[e.mood];
                  const MIcon = M?.[1];
                  return (
                    <Link key={e.date} to={`/journal/${e.date}`} className="tr-rv-day">
                      <span className="tr-rv-day-date"><small>Tag {diffDays(trip.start_date, e.date) + 1}</small>{fmt(e.date, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                      <span className="tr-rv-day-text">
                        <strong>{MIcon && <MIcon size={15} className={`mood-${e.mood}`} style={{ color: 'var(--mood)' }} />} {e.title || (M ? M[0] : 'Eintrag')}</strong>
                        {e.text && <small>{e.text}</small>}
                      </span>
                    </Link>
                  );
                })}
              </div>
            </>
          )}
          {!r.journal.length && status.kind !== 'upcoming' && moduleOn('journal') && <p className="tr-hint"><BookOpen size={14} /> Für diese Tage gibt es keinen Tagebuch-Eintrag. Was du unterwegs im <Link to={`/journal/${trip.start_date}`}>Tagebuch</Link> schreibst, erscheint hier.</p>}

          {groups.length > 0 && (
            <>
              <h2 className="tr-section">Wofür das Geld ging <span>{money(total)}</span></h2>
              <div className="tr-stack" aria-hidden="true">{groups.map(([g, v], i) => <i key={g} style={{ flex: v, background: GROUP_COLORS[i % GROUP_COLORS.length] }} />)}</div>
              <div className="tr-legend">{groups.map(([g, v], i) => <span key={g}><i style={{ background: GROUP_COLORS[i % GROUP_COLORS.length] }} />{g}<b>{money(v)}</b></span>)}</div>
            </>
          )}
        </>
      )}
      {open != null && <Viewer items={photoItems} index={open} webUrl={r.photos.webUrl} title={trip.title} slideMs={5000} onClose={() => setOpen(null)} onIndex={setOpen} />}
    </div>
  );
}

const TABS = [['plan', 'Plan', CalendarDays], ['bookings', 'Buchungen', Ticket], ['packing', 'Packliste', Luggage], ['costs', 'Kosten', Wallet], ['photos', 'Fotos', Images], ['review', 'Rückblick', Sparkles]];

function TripDetail({ id, tab }) {
  const navigate = useNavigate();
  const { data: trip, error, reload: loadTrip, setData: setTrip } = useLoad(id, (signal) => api.get(`/api/travel/trips/${id}`, signal));
  const { data: air, reload: loadAir } = useLoad(id, (signal) => api.get(`/api/travel/trips/${id}/flights`, signal).catch(() => null));
  const reload = useCallback(() => { loadTrip(); loadAir(); }, [loadTrip, loadAir]);
  const [modal, setModal] = useState(null);
  const [, once] = useBusy();

  const [params, setParams] = useSearchParams();

  // /travel/<id>/costs?expense=1 (from the "today" card) opens the expense dialog right away
  useEffect(() => {
    if (!trip || !params.get('expense')) return;
    setModal({ type: 'expense', value: {} });
    params.delete('expense');
    setParams(params, { replace: true });
  }, [trip?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!trip) return <PageSkeleton error={error} onRetry={reload}><Link className="btn sm" to="/travel">Zu den Reisen</Link></PageSkeleton>;

  const current = TABS.some(([k]) => k === tab) ? tab : 'plan';
  const close = () => setModal(null);
  const saved = (msg = 'Gespeichert') => { setModal(null); reload(); toast(msg); };
  const openItem = (item) => setModal({ type: 'item', value: item || {} });
  const openBooking = (b) => setModal({ type: 'booking', value: b || {} });
  const openAir = (b) => setModal({ type: 'airtrail', value: b });
  const openExpense = (x) => setModal({ type: 'expense', value: x || {} });
  const importFlight = once(async (f) => {
    try {
      await api.post(`/api/travel/trips/${trip.id}/airtrail-import`, { flight_id: f.id });
      reload();
      toast('Als Buchung übernommen');
    } catch (e) { toast(e.message, true); }
  });
  const nights = diffDays(trip.start_date, trip.end_date);
  const packDone = trip.packing.filter((p) => p.checked).length;
  const primary = { plan: ['Ort / Aktivität', () => openItem()], bookings: ['Buchung', () => openBooking()], costs: ['Ausgabe', () => openExpense()] }[current];
  const counts = {
    bookings: trip.bookings.length || null,
    packing: trip.packing.length ? `${packDone}/${trip.packing.length}` : null,
    costs: null,
  };

  return (
    <div className="tr-page">
      <Cover trip={trip} className="tr-hero">
        <div className="tr-hero-top">
          <Link to="/travel" className="tr-round" aria-label="Zurück zu den Reisen"><ArrowLeft size={18} /></Link>
          <span className="spacer" />
          <button className="tr-round" onClick={() => setModal({ type: 'cover' })} title="Titelbild"><ImageIcon size={17} /></button>
          <button className="tr-round" onClick={() => setModal({ type: 'trip' })} title="Reise bearbeiten"><Pencil size={16} /></button>
        </div>
        <div className="tr-hero-bottom">
          <div className="tr-hero-text">
            <h1>{trip.title}</h1>
            <span>{[trip.destination, `${rangeLabel(trip.start_date, trip.end_date)} · ${counted(nights + 1, 'Tag', 'Tage')}`].filter(Boolean).join(' · ')}</span>
          </div>
          <Countdown trip={trip} />
        </div>
      </Cover>

      <TabRow className="tr-tabs" role="tablist" open={current}>
        {TABS.map(([k, label, Icon]) => (
          <button key={k} role="tab" aria-selected={current === k} className={current === k ? 'on' : ''}
            onClick={() => navigate(k === 'plan' ? `/travel/${trip.id}` : `/travel/${trip.id}/${k}`, { replace: true })}>
            <Icon size={16} /> <span>{label}</span>{counts[k] && <small>{counts[k]}</small>}
          </button>
        ))}
        <span className="spacer" />
        {primary && <button className="btn primary sm hide-sm-flex" onClick={primary[1]}><Plus size={15} /> {primary[0]}</button>}
      </TabRow>

      {current === 'plan' && <PlanView trip={trip} setTrip={setTrip} reload={reload} openItem={openItem} openBooking={openBooking} air={air} />}
      {current === 'bookings' && <BookingsView trip={trip} openBooking={openBooking} air={air} onAir={openAir} onImport={importFlight} />}
      {current === 'packing' && <PackingView trip={trip} setTrip={setTrip} reload={reload} />}
      {current === 'costs' && <CostsView trip={trip} reload={reload} onEdit={() => setModal({ type: 'trip' })} openExpense={openExpense} />}
      {current === 'photos' && <PhotosView trip={trip} reload={reload} />}
      {current === 'review' && <ReviewView trip={trip} />}

      {primary && !modal && <button className="fin-fab" onClick={primary[1]} aria-label={`${primary[0]} hinzufügen`}><Plus size={24} /></button>}
      {modal?.type === 'trip' && <TripModal trip={trip} onClose={close} onSaved={() => saved()} />}
      {modal?.type === 'cover' && <CoverModal trip={trip} onClose={close} onSaved={saved} />}
      {modal?.type === 'item' && <ItemModal trip={trip} item={modal.value} onClose={close} onSaved={saved} />}
      {modal?.type === 'booking' && <BookingModal trip={trip} booking={modal.value} onClose={close} onSaved={saved} />}
      {modal?.type === 'airtrail' && <AirTrailModal booking={modal.value} onClose={close} onDone={saved} />}
      {modal?.type === 'expense' && <ExpenseModal trip={trip} expense={modal.value} onClose={close} onSaved={saved} />}
    </div>
  );
}

export default function Travel() {
  const { id, tab } = useParams();
  if (id === 'today') return <TodayPage />;
  // key: another trip starts empty, late answers for the one before are dropped with it
  return id ? <TripDetail key={id} id={id} tab={tab} /> : <TripList />;
}
