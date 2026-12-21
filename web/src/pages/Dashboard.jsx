import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useOutletContext } from 'react-router-dom';
import {
  Boxes, Globe, AlertTriangle, CheckCircle2, XCircle, ShieldAlert, Trash2, Images, Network, Server, Rocket, Pencil, GripVertical,
  ArrowLeft, ArrowRight, ArrowUp, ArrowDown, FolderPlus, RotateCcw, Bell, Database, Activity, Plus, LayoutGrid, Sun, StickyNote, BarChart3, ArrowDownUp, Radar, House,
  PackageCheck, ShieldCheck, Gauge, FileClock, LockKeyhole, Coins, Bookmark, Clapperboard, Wallet, Music, CalendarCheck, CookingPot,
  Plane, Gamepad2, CalendarDays, NotebookPen, Gift, Mail, Search,
} from 'lucide-react';
import { api } from '../api.js';
import { Bar, Modal, usePoll, toast } from '../components/ui.jsx';
import PhotoSlideshow from '../components/PhotoSlideshow.jsx';
import { ServiceIcon, openService, isPaused } from './Services.jsx';
import {
  CardHead, UptimeWidget, PingWidget, TrafficWidget, NotesWidget, WeatherWidget, HaWidget, UpdatesWidget, InternetWidget,
  CertsWidget, TopGuestsWidget, RecentDocsWidget, SecurityWidget, InventoryValueWidget, ImmichStatsWidget, BookmarksWidget,
  WatchingWidget, FinanceWidget, PlayingWidget, NetPlanWidget, DashZoom, ZoomButton,
} from '../components/DashWidgets.jsx';
import NowPlayingWidget from '../components/MusicWidget.jsx';
import PlannerWidget from '../components/PlannerWidget.jsx';
import FoodWidget from '../components/FoodWidget.jsx';
import TravelTodayWidget from '../components/TravelToday.jsx';
import { TodayWidget, JournalWidget, WishlistWidget, LettersWidget, ClusterWidget } from '../components/LifeWidgets.jsx';
import { bytes, pct, pctText, relative, date, daysUntil } from '../format.js';
import { moduleOn, urlOn, useModulesOff } from '../modules.js';
import { isAdmin } from '../access.js';
import { Count } from '../motion.jsx';

const ALERT_ICON = { ok: CheckCircle2, warning: AlertTriangle, error: XCircle };

function greeting(h) {
  if (h < 5) return 'Gute Nacht';
  if (h < 11) return 'Guten Morgen';
  if (h < 18) return 'Guten Tag';
  return 'Guten Abend';
}

// every card the dashboard can show; its group is the section it lands in. Size s = one column, m = two, l = full row
const GROUPS = ['Alltag', 'Medien', 'Homelab', 'Allgemein'];
const SECTIONS = [
  { id: 'alltag', label: 'Alltag', group: 'Alltag' },
  { id: 'medien', label: 'Medien', group: 'Medien' },
  { id: 'homelab', label: 'Homelab', group: 'Homelab' },
  { id: 'allgemein', label: 'Allgemein', group: 'Allgemein' },
];
const SECTION_OF_GROUP = Object.fromEntries(SECTIONS.map((x) => [x.group, x.id]));
const WIDGETS = [
  // Alltag
  { id: 'today', group: 'Alltag', label: 'Heute', size: 'm', icon: CalendarDays, text: 'Der Tag als Ablauf: Termine und Aufgaben zum Abhaken, Müll, morgen – daneben Essen, Fristen, Reise und Tagebuch' },
  { id: 'planner', group: 'Alltag', label: 'Planer', size: 's', icon: CalendarCheck, text: 'Heute und morgen: Aufgaben zum Abhaken, Termine, Müllabfuhr und Überfälliges' },
  { id: 'food', group: 'Alltag', label: 'Essen', size: 's', icon: CookingPot, text: 'Was heute (und morgen) auf dem Plan steht, mit Haken für „gekocht“, und die Einkaufsliste' },
  { id: 'journal', group: 'Alltag', label: 'Tagebuch', size: 's', icon: NotebookPen, text: 'Heutiger Eintrag, Stimmung der letzten sieben Tage, Serie und „Vor einem Jahr“' },
  { id: 'finance', group: 'Alltag', label: 'Finanzen', size: 'm', icon: Wallet, text: 'Ausgaben des Monats, die größten Kategorien und der Verlauf der letzten Monate' },
  { id: 'wishlist', group: 'Alltag', label: 'Wunschliste', size: 's', icon: Gift, text: 'Offene Wünsche mit Preis, Preisrückgang und erreichtem Wunschpreis' },
  { id: 'letters', group: 'Alltag', label: 'Briefe', size: 's', icon: Mail, text: 'Offene Briefe mit Frist und ein Knopf zum Scannen' },
  { id: 'travel', group: 'Alltag', label: 'Reise', size: 's', icon: Plane, text: 'Während einer Reise: Tagesplan, nächster Flug oder Check-in, Wetter vor Ort und Ausgaben; sonst die nächste Reise' },
  { id: 'weather', group: 'Alltag', label: 'Wetter', size: 's', icon: Sun, text: 'Aktuelles Wetter und Vorhersage für deinen Ort' },
  // Medien
  { id: 'watching', group: 'Medien', label: 'Schaue ich gerade', size: 's', icon: Clapperboard, text: 'Serien, die du gerade schaust, mit der nächsten Folge zum Abhaken' },
  { id: 'games-playing', group: 'Medien', label: 'Spiele ich gerade', size: 's', icon: Gamepad2, text: 'Spiele, die du gerade spielst, mit Spielzeit und zuletzt gespielt' },
  { id: 'now-playing', group: 'Medien', label: 'Läuft gerade', size: 's', icon: Music, text: 'Aktueller Spotify-Song mit Steuerung und Sternen zum Bewerten' },
  { id: 'photos', group: 'Medien', label: 'Fotos', size: 'm', icon: Images, text: 'Diashow mit zufälligen Fotos aus Immich' },
  { id: 'immich', group: 'Medien', label: 'Immich-Statistik', size: 's', icon: Images, text: 'Anzahl der Fotos, Videos und Favoriten und belegter Speicher' },
  // Homelab
  { id: 'cluster', group: 'Homelab', label: 'Proxmox-Cluster', size: 'm', icon: Server, text: 'Alle Nodes mit CPU, Arbeitsspeicher, Systemplatte, Verlauf und Wartungsfenster' },
  { id: 'launch', group: 'Homelab', label: 'Schnellstart', size: 'l', icon: Rocket, text: 'Alle Dienste als Kacheln zum direkten Öffnen' },
  { id: 'guests', group: 'Homelab', label: 'VMs & Container', size: 's', icon: Boxes, text: 'Laufende VMs und Container mit CPU und Speicher, nach Node' },
  { id: 'alerts', group: 'Homelab', label: 'Meldungen', size: 's', icon: Bell, text: 'Die letzten Ausfälle, Warnungen und Anmeldungen' },
  { id: 'network', group: 'Homelab', label: 'Netzwerk', size: 's', icon: Activity, text: 'Überwachte Netzwerkgeräte mit Antwortzeit' },
  { id: 'netplan', group: 'Homelab', label: 'Netzplan', size: 'm', icon: Network, text: 'Der Netzplan im Kleinen, mit Status; ein Klick öffnet ihn' },
  { id: 'storage', group: 'Homelab', label: 'Speicher & Garantie', size: 's', icon: Database, text: 'Belegung der Proxmox-Speicher und auslaufende Garantien' },
  { id: 'uptime', group: 'Homelab', label: 'Verfügbarkeit (24 h)', size: 'm', icon: Activity, text: 'Erreichbarkeit jedes Dienstes Stunde für Stunde' },
  { id: 'updates', group: 'Homelab', label: 'Updates', size: 's', icon: PackageCheck, text: 'Verfügbare Paket-Updates für den Proxmox-Host' },
  { id: 'internet', group: 'Homelab', label: 'Internet & öffentliche IP', size: 's', icon: Globe, text: 'Verbindung, öffentliche IP-Adresse und DNS-Antwortzeiten' },
  { id: 'traffic', group: 'Homelab', label: 'Durchsatz', size: 'l', icon: ArrowDownUp, text: 'Datenverkehr eines Switch-Ports per SNMP' },
  { id: 'ha', group: 'Alltag', label: 'Home Assistant', size: 'm', icon: House, text: 'Ausgewählte Geräte aus Home Assistant schalten' },
  { id: 'top-guests', group: 'Homelab', label: 'Top-Verbraucher', size: 's', icon: Gauge, text: 'VMs und Container mit der höchsten CPU- oder RAM-Last' },
  { id: 'certs', group: 'Homelab', label: 'Zertifikate', size: 's', icon: ShieldCheck, text: 'Ablaufdaten der TLS-Zertifikate aller HTTPS-Dienste' },
  { id: 'ping', group: 'Homelab', label: 'Ping', size: 's', icon: Radar, text: 'Eine IP-Adresse oder einen Hostnamen anpingen' },
  { id: 'security', group: 'Homelab', label: 'Sicherheit', size: 's', icon: LockKeyhole, text: 'Zwei-Faktor-Anmeldung, Fehlversuche und angemeldete Geräte' },
  // Allgemein
  { id: 'notes', group: 'Allgemein', label: 'Notizen', size: 's', icon: StickyNote, text: 'Freies Notizfeld direkt auf dem Dashboard' },
  { id: 'bookmarks', group: 'Allgemein', label: 'Lesezeichen', size: 's', icon: Bookmark, text: 'Eigene Links, z. B. zur Router-Oberfläche' },
  { id: 'recent-docs', group: 'Allgemein', label: 'Zuletzt bearbeitet', size: 's', icon: FileClock, text: 'Die zuletzt geänderten Dokumente' },
  { id: 'inventory-value', group: 'Allgemein', label: 'Inventarwert', size: 's', icon: Coins, text: 'Gesamtwert des Inventars nach Kaufpreis, aufgeteilt nach Boards' },
];
const WIDGET = Object.fromEntries(WIDGETS.map((w) => [w.id, w]));
// cards that belong to a tab disappear with it (Einstellungen → Module); the saved layout keeps their place
const WIDGET_TAB = {
  today: 'planner', planner: 'planner', food: 'food', journal: 'journal', finance: 'finance', wishlist: 'wishlist', letters: 'letters', travel: 'travel',
  watching: 'media', 'games-playing': 'games', 'now-playing': 'music', photos: 'photos', immich: 'photos',
  cluster: 'proxmox', guests: 'proxmox', storage: 'proxmox', updates: 'proxmox', 'top-guests': 'proxmox',
  launch: 'services', uptime: 'services', certs: 'services', network: 'network', traffic: 'network', 'recent-docs': 'docs', 'inventory-value': 'inventory', internet: 'network', ping: 'network', netplan: 'network', ha: 'homeassistant',
};
const widgetOn = (id) => !WIDGET_TAB[id] || moduleOn(WIDGET_TAB[id]);
// a fresh dashboard: the day first, then media, then the homelab
const DEFAULT_LAYOUT = [
  ['today', 'm'], ['weather', 's'], ['food', 's'], ['journal', 's'], ['finance', 'm'], ['letters', 's'], ['wishlist', 's'],
  ['watching', 's'], ['games-playing', 's'],
  ['cluster', 'm'], ['alerts', 's'], ['launch', 'l'], ['guests', 's'], ['network', 's'], ['updates', 's'], ['uptime', 'm'],
];
// the group a module lands in: the default group of its kind if the user still has it, else the first group
const sectionOf = (id, sections = SECTIONS) => {
  const want = SECTION_OF_GROUP[WIDGET[id]?.group] || 'allgemein';
  return sections.some((x) => x.id === want) ? want : sections[0]?.id || 'allgemein';
};
const defaultLayout = () => DEFAULT_LAYOUT.map(([id, size]) => ({ id, size, section: sectionOf(id) }));
const defaultSections = () => SECTIONS.map(({ id, label }) => ({ id, label }));

// the user's own groups (id + name, in order); before 2026-12-17 the four default groups
function readSections(saved) {
  const ids = new Set();
  const list = (saved?.version === 4 && Array.isArray(saved.sections) ? saved.sections : [])
    .filter((x) => x?.id && !ids.has(x.id) && ids.add(x.id))
    .map((x) => ({ id: x.id, label: x.label || 'Gruppe' }));
  return list.length ? list : defaultSections();
}
const OLD_DEFAULT = new Set(['today', 'planner', 'weather', 'food', 'finance', 'journal', 'books', 'watching', 'games-playing', 'cluster', 'status',
  'launch', 'wishlist', 'letters', 'guests', 'updates', 'network', 'uptime', 'alerts']);

// the saved list is the dashboard: unknown cards are dropped, nothing is added on its own.
// Version 3 (before 2026-12-17) gets the new default plus every card that was added on top of the old default.
function readLayout(saved) {
  const valid = (w) => WIDGET[w?.id];
  const sections = readSections(saved);
  const size = (w) => (['s', 'm', 'l'].includes(w.size) ? w.size : WIDGET[w.id].size);
  if (saved?.version === 4) {
    return saved.widgets.filter(valid).map((w) => ({ id: w.id, size: size(w), section: sections.some((x) => x.id === w.section) ? w.section : sectionOf(w.id, sections) }));
  }
  const base = defaultLayout();
  if (saved?.version !== 3) return base;
  const extra = saved.widgets.filter((w) => valid(w) && !OLD_DEFAULT.has(w.id) && !base.some((b) => b.id === w.id))
    .map((w) => ({ id: w.id, size: size(w), section: sectionOf(w.id) }));
  // extras go to the end of their section
  const out = [];
  for (const sec of SECTIONS) out.push(...base.filter((w) => w.section === sec.id), ...extra.filter((w) => w.section === sec.id));
  return out;
}

function EditBar({ item, index, count, sections, onMove, onSet, onRemove }) {
  return (
    <div className="dash-edit-bar">
      <GripVertical size={16} className="dash-grip" />
      <span className="dash-edit-label">{WIDGET[item.id].label}</span>
      <div className="spacer" />
      <select className="dash-sec-select" value={item.section} aria-label="Gruppe" title="Gruppe"
        onChange={(e) => onSet(item.id, { section: e.target.value })}>
        {sections.map((x) => <option key={x.id} value={x.id}>{x.label || 'Gruppe'}</option>)}
      </select>
      <button className="btn sm icon" onClick={() => onMove(index, -1)} disabled={index === 0} title="Nach vorne"><ArrowLeft size={15} /></button>
      <button className="btn sm icon" onClick={() => onMove(index, 1)} disabled={index === count - 1} title="Nach hinten"><ArrowRight size={15} /></button>
      <button className="btn sm icon danger" onClick={() => onRemove(item.id)} title="Modul entfernen" aria-label={`${WIDGET[item.id].label} entfernen`}>
        <Trash2 size={15} />
      </button>
    </div>
  );
}

// width each size has on a desktop dashboard; the preview renders at that width and scales down to fit.
// On phones every card spans the full width, so there the preview simply uses the available width.
const NATURAL_WIDTH = { s: 380, m: 776, l: 1172 };
const PHONE = 760;

function ScaledPreview({ size, children }) {
  const outer = useRef(null);
  const inner = useRef(null);
  const [box, setBox] = useState({ scale: 1, height: 0, width: NATURAL_WIDTH[size] });
  useEffect(() => {
    const measure = () => {
      if (!outer.current || !inner.current) return;
      const avail = outer.current.clientWidth;
      const width = window.innerWidth <= PHONE ? avail : NATURAL_WIDTH[size];
      const scale = Math.min(1, avail / width);
      setBox({ scale, width, height: inner.current.offsetHeight * scale });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(outer.current);
    ro.observe(inner.current);
    measure();
    return () => ro.disconnect();
  }, [size]);
  // the preview is a picture of the card: no clicks, no typing, no focus
  useEffect(() => { if (inner.current) inner.current.inert = true; }, []);
  return (
    <div ref={outer} className="card-preview-stage" style={{ height: box.height || undefined }}>
      <div ref={inner} className="card-preview-inner" aria-hidden="true"
        style={{ width: box.width, transform: `scale(${box.scale})` }}>
        {children}
      </div>
    </div>
  );
}

function AddCardModal({ layout, sections, render, onAdd, onClose }) {
  const present = new Set(layout.map((w) => w.id));
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const available = WIDGETS.filter((w) => !present.has(w.id) && widgetOn(w.id) && (!needle || `${w.label} ${w.text} ${w.group}`.toLowerCase().includes(needle)));
  const [selected, setSelected] = useState(available[0]?.id);
  const size = 's';
  const [target, setTarget] = useState(null);
  const pick = (w) => { setSelected(w.id); setTarget(null); };
  const card = WIDGET[selected] && !present.has(selected) ? WIDGET[selected] : null;
  const content = card && render(card.id, size);
  const left = WIDGETS.filter((w) => !present.has(w.id) && widgetOn(w.id)).length;

  return (
    <Modal wide className="modal-picker" title="Modul hinzufügen" onClose={onClose}>
      {!left ? (
        <div className="empty">Alle Module sind schon auf dem Dashboard.</div>
      ) : (
        <div className="card-picker">
          <div className="card-picker-list" role="listbox" aria-label="Module">
            <label className="card-picker-search">
              <Search size={15} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Modul suchen…" autoFocus />
            </label>
            {GROUPS.map((g) => {
              const list = available.filter((w) => w.group === g);
              if (!list.length) return null;
              return (
                <div key={g} className="card-pick-group">
                  <div className="card-pick-group-head">{g}</div>
                  {list.map((w) => (
                    <button key={w.id} role="option" aria-selected={w.id === selected}
                      className={`card-pick ${w.id === selected ? 'on' : ''}`}
                      onClick={() => pick(w)} onDoubleClick={() => onAdd(w.id, sectionOf(w.id, sections))}>
                      <span className={`chip-icon ${GROUP_TONE[w.group]}`}><w.icon size={16} /></span>
                      <span className="card-pick-text">
                        <strong>{w.label}</strong>
                        <small>{w.text}</small>
                      </span>
                    </button>
                  ))}
                </div>
              );
            })}
            {!available.length && <div className="empty">Kein passendes Modul.</div>}
          </div>
          <div className="card-picker-preview">
            {card ? (
              <>
                <div className="card-preview-head">
                  <div className="card-preview-title">
                    <strong>{card.label}</strong>
                    <small>Vorschau mit deinen aktuellen Daten</small>
                  </div>
                  <select className="dash-sec-select" aria-label="In Gruppe" title="In Gruppe"
                    value={target || sectionOf(card.id, sections)} onChange={(e) => setTarget(e.target.value)}>
                    {sections.map((x) => <option key={x.id} value={x.id}>{x.label || 'Gruppe'}</option>)}
                  </select>
                  <button className="btn sm primary" onClick={() => onAdd(card.id, target || sectionOf(card.id, sections))}><Plus size={14} /> Hinzufügen</button>
                </div>
                <ScaledPreview key={card.id} size={size}>
                  <div className="dash-preview-cell">
                    {content || <div className="card empty">{card.label} erscheint, sobald es Daten dafür gibt.</div>}
                  </div>
                </ScaledPreview>
              </>
            ) : <div className="empty">Wähle links ein Modul aus.</div>}
          </div>
        </div>
      )}
    </Modal>
  );
}

const GROUP_TONE = { Alltag: 'green', Medien: 'violet', Homelab: 'blue', Allgemein: 'amber' };

// the homelab in one ruled strip under the greeting: each figure links to its page, a problem turns its figure red
function StatusStrip({ items }) {
  return (
    <div className={`dash-strip ${items.length < 6 ? 'few' : ''}`} role="list">
      {items.map((it) => (
        <Link key={it.label} to={it.to} role="listitem" className={`dash-strip-item ${it.bad ? 'bad' : ''} ${it.warn ? 'warn' : ''}`}>
          <span className="dash-strip-label">{it.label}</span>
          <strong className="dash-strip-value"><Count>{it.value}</Count></strong>
          <small className="dash-strip-sub">{it.sub}</small>
        </Link>
      ))}
    </div>
  );
}

// The dashboard has no cards: each section is one ruled sheet of equal cells. Every module gets the same
// width and height; the column count follows the width. Rules are drawn by each cell (right and bottom edge).
const COL_MIN = 380;

function Sheet({ count, children }) {
  const ref = useRef(null);
  const [cols, setCols] = useState(3);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setCols(Math.max(1, Math.min(5, Math.floor(el.clientWidth / COL_MIN)))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // empty cells fill the last row, so the ruled grid stays closed
  const fill = (cols - (count % cols)) % cols;
  return (
    <div ref={ref} className="dash-sheet" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {children(cols)}
      {Array.from({ length: fill }, (_, i) => <div key={`f${i}`} className={`dash-item dash-fill ${(count + i) % cols === cols - 1 ? 'last-col' : ''}`} aria-hidden="true" />)}
    </div>
  );
}

function DashItem({ w, firstCol, lastCol, editing, dragging, zoomed, onZoom, bar, onDragStart, onDragOver, onDragEnd, children }) {
  const zoom = useMemo(() => (editing ? null : { open: false, toggle: () => onZoom(w.id) }), [editing, onZoom, w.id]);
  return (
    <div id={`dash-${w.id}`}
      className={`dash-item ${firstCol ? 'first-col' : ''} ${lastCol ? 'last-col' : ''} ${editing ? 'editable' : ''} ${dragging ? 'dragging' : ''} ${zoomed ? 'zoom-src' : ''}`}
      draggable={editing}
      onDragStart={onDragStart} onDragOver={onDragOver} onDrop={(e) => e.preventDefault()} onDragEnd={onDragEnd}>
      {bar}
      <DashZoom.Provider value={zoom}>
        <div className="dash-item-body">{children}</div>
        {zoom && <ZoomButton className="dash-zoom-corner" />}
      </DashZoom.Provider>
    </div>
  );
}

// How big a module gets when enlarged: the plan and the photos take the screen, wide modules a wide sheet,
// lists a readable column. The sheet grows out of the cell and shrinks back into it.
const ZOOM_FILL = new Set(['netplan', 'photos']);
const ZOOM_WIDE = new Set(['today', 'planner', 'food', 'finance', 'cluster', 'launch', 'uptime', 'traffic', 'ha', 'weather', 'travel', 'now-playing']);
const zoomKind = (id) => (ZOOM_FILL.has(id) ? 'fill' : ZOOM_WIDE.has(id) ? 'wide' : 'list');
const ZOOM_OUT_MS = 300;
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function ZoomLayer({ id, label, onClose, onClosed, closing, children }) {
  const sheet = useRef(null);
  const [phase, setPhase] = useState('from'); // from → open → closing
  const zoom = useMemo(() => ({ open: true, toggle: onClose }), [onClose]);
  // the transform that lays the sheet exactly over the module's cell
  const toCell = () => {
    const el = sheet.current;
    const cell = document.getElementById(`dash-${id}`)?.getBoundingClientRect();
    if (!el || !cell || !cell.width || reducedMotion()) return 'scale(.96)';
    const r = { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
    return `translate(${cell.left - r.left}px, ${cell.top - r.top}px) scale(${cell.width / r.width}, ${cell.height / r.height})`;
  };
  useLayoutEffect(() => {
    const el = sheet.current;
    el.style.transition = 'none';
    el.style.transform = toCell();
    el.getBoundingClientRect(); // commit the start before animating
    const raf = requestAnimationFrame(() => {
      el.style.transition = '';
      el.style.transform = '';
      setPhase('open');
    });
    return () => cancelAnimationFrame(raf);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!closing) return undefined;
    const el = sheet.current;
    el.style.transform = toCell();
    // with motion switched off (Einstellungen → Design) there is nothing to wait for
    const css = getComputedStyle(el).transitionDuration.split(',').map((x) => parseFloat(x) * (x.trim().endsWith('ms') ? 1 : 1000));
    const t = setTimeout(onClosed, Math.min(ZOOM_OUT_MS, Math.max(0, ...css)));
    return () => clearTimeout(t);
  }, [closing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Escape closes a dialog or the device details of the plan first, then the enlarged module
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.modal-bg:not(.is-leaving), .dash-zoom .np-panel')) onClose(); };
    window.addEventListener('keydown', onKey, true); // before the plan's own handler clears its details
    sheet.current?.focus({ preventScroll: true });
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return createPortal(
    <div className={`dash-zoom is-${closing ? 'closing' : phase} k-${zoomKind(id)}`} onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dash-zoom-back" aria-hidden="true" />
      <div ref={sheet} className="dash-item dash-zoom-sheet" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        <DashZoom.Provider value={zoom}>
          <div className="dash-item-body">{children}</div>
          <ZoomButton className="dash-zoom-corner" />
        </DashZoom.Provider>
      </div>
    </div>,
    document.body,
  );
}

export default function Dashboard() {
  const { user } = useOutletContext() || {};
  useModulesOff(); // render again when a module is switched
  const [data, setData] = useState(null);
  const [pve, setPve] = useState(null);
  const [pveError, setPveError] = useState(null);
  const [now, setNow] = useState(() => new Date());
  const navigate = useNavigate();
  const [layout, setLayout] = useState(null);
  const [saved, setSaved] = useState(null);
  const [editing, setEditing] = useState(false);
  const [zoom, setZoom] = useState(null); // { id, closing }
  const openZoom = useCallback((id) => setZoom({ id, closing: false }), []);
  const closeZoom = useCallback(() => setZoom((z) => (z && !z.closing ? { ...z, closing: true } : z)), []);
  const endZoom = useCallback(() => setZoom(null), []);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [sections, setSections] = useState(defaultSections);
  const [savedSections, setSavedSections] = useState(defaultSections);
  const [newSection, setNewSection] = useState(null);
  const dragId = useRef(null);
  const [dragging, setDragging] = useState(null);

  useEffect(() => {
    api.get('/api/dashboard/layout').then((d) => {
      const l = readLayout(d);
      setLayout(l);
      setSaved(l);
      setSections(readSections(d));
      setSavedSections(readSections(d));
    }).catch(() => { setLayout(defaultLayout()); setSaved(defaultLayout()); });
  }, []);

  usePoll(() => {
    api.get('/api/dashboard').then(setData).catch(() => {});
    if (moduleOn('proxmox')) api.get('/api/proxmox/overview').then((d) => { setPve(d); setPveError(null); }).catch((e) => setPveError(e));
  }, 15000);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 20000);
    return () => clearInterval(id);
  }, []);

  // moves a card past its neighbour in the same section
  const move = (id, dir) => setLayout((l) => {
    const from = l.findIndex((w) => w.id === id);
    const sec = l[from].section;
    let to = from + dir;
    while (to >= 0 && to < l.length && (l[to].section !== sec || !widgetOn(l[to].id))) to += dir;
    if (to < 0 || to >= l.length) return l;
    const c = [...l];
    [c[from], c[to]] = [c[to], c[from]];
    return c;
  });
  const setWidget = (id, patch) => setLayout((l) => l.map((w) => (w.id === id ? { ...w, ...patch } : w)));
  const removeWidget = (id) => setLayout((l) => l.filter((w) => w.id !== id));
  const addWidget = (id, section) => {
    setLayout((l) => [...l, { id, size: 's', section: section || sectionOf(id, sections) }]);
    setAdding(false);
    // the new card goes to the end; bring it into view once it is rendered
    setTimeout(() => document.getElementById(`dash-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  };
  const dragOver = (e, id) => {
    if (!dragId.current) return;
    e.preventDefault();
    if (id === dragId.current) return;
    setLayout((l) => {
      const from = l.findIndex((w) => w.id === dragId.current);
      const to = l.findIndex((w) => w.id === id);
      const c = [...l];
      c.splice(to, 0, { ...c.splice(from, 1)[0], section: l[to].section });
      return c;
    });
  };
  // dragging over an empty section (or its free space) moves the card to the end of that section
  const dragOverSection = (e, sec) => {
    if (!dragId.current || e.target !== e.currentTarget) return;
    e.preventDefault();
    setLayout((l) => {
      const from = l.findIndex((w) => w.id === dragId.current);
      if (l[from].section === sec && l.filter((w) => w.section === sec).at(-1)?.id === dragId.current) return l;
      const c = [...l];
      const item = { ...c.splice(from, 1)[0], section: sec };
      const last = c.map((w) => w.section).lastIndexOf(sec);
      c.splice(last < 0 ? c.length : last + 1, 0, item);
      return c;
    });
  };
  const endDrag = () => { dragId.current = null; setDragging(null); };

  const saveLayout = async () => {
    setSaving(true);
    try {
      const d = await api.put('/api/dashboard/layout', { widgets: layout, sections: sections.map((x) => ({ ...x, label: x.label.trim() || 'Gruppe' })) });
      const l = readLayout(d);
      setLayout(l);
      setSaved(l);
      setSections(readSections(d));
      setSavedSections(readSections(d));
      setEditing(false);
      toast('Dashboard gespeichert');
    } catch (e) {
      toast(e.message, true);
    } finally {
      setSaving(false);
    }
  };
  const cancelEdit = () => { setLayout(saved); setSections(savedSections); setEditing(false); setAdding(false); };

  // ---- the user's own groups ----
  const addSection = () => {
    const id = `g-${Date.now().toString(36)}`;
    setSections((x) => [...x, { id, label: 'Neue Gruppe' }]);
    setNewSection(id);
    setTimeout(() => document.getElementById(`sec-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  };
  const renameSection = (id, label) => setSections((x) => x.map((g) => (g.id === id ? { ...g, label: label.slice(0, 40) } : g)));
  const moveSection = (id, dir) => setSections((x) => {
    const i = x.findIndex((g) => g.id === id);
    const j = i + dir;
    if (j < 0 || j >= x.length) return x;
    const c = [...x];
    [c[i], c[j]] = [c[j], c[i]];
    return c;
  });
  const removeSection = (id) => {
    const rest = sections.filter((g) => g.id !== id);
    if (!rest.length) return;
    const n = (layout || []).filter((w) => w.section === id).length;
    const gone = sections.find((g) => g.id === id);
    if (n && !window.confirm(`Gruppe „${gone.label || 'Gruppe'}“ löschen? ${n === 1 ? 'Das Modul wandert' : `Die ${n} Module wandern`} nach „${rest[0].label}“.`)) return;
    setLayout((l) => l.map((w) => (w.section === id ? { ...w, section: rest[0].id } : w)));
    setSections(rest);
  };

  const clearAlerts = async () => {
    if (!window.confirm(isAdmin() ? 'Alle Meldungen löschen?' : 'Deine eigenen Meldungen löschen? Meldungen aus dem Homelab kann nur ein Admin löschen.')) return;
    await api.del('/api/alerts').catch((e) => toast(e.message, true));
    api.get('/api/dashboard').then(setData).catch(() => {});
  };

  const guests = pve?.guests.filter((g) => !g.template) || [];
  const running = guests.filter((g) => g.status === 'running').length;
  const services = data?.services || [];
  const checked = services.filter((s) => s.status !== 'unknown' && !isPaused(s));
  const up = checked.filter((s) => s.status === 'up').length;
  const down = checked.filter((s) => s.status === 'down');
  const netDevices = data?.network || [];
  const netOff = netDevices.filter((d) => d.status === 'down' && d.may_be_off).length;
  const netDown = netDevices.filter((d) => d.status === 'down' && !d.may_be_off);
  const netUp = netDevices.filter((d) => d.status === 'up' || d.status === 'warn').length;
  const fullStorage = (pve?.storage || []).filter((s) => pct(s.disk, s.maxdisk) >= 90);
  const offlineNodes = (pve?.nodes || []).filter((n) => !n.online);
  const multiNode = (pve?.nodes || []).length > 1;

  const problems = [
    ...down.map((s) => ({ text: `${s.name} offline`, to: '/services' })),
    ...offlineNodes.map((n) => ({ text: `Node ${n.node} nicht erreichbar`, to: '/proxmox' })),
    ...netDown.map((d) => ({ text: `${d.hostname} nicht erreichbar`, to: `/network/${d.id}` })),
    ...fullStorage.map((s) => ({ text: `Speicher ${s.storage} fast voll`, to: '/proxmox' })),
    ...(pve?.health?.no_backup ? [{ text: `${pve.health.no_backup} ohne aktuelles Backup`, to: '/proxmox?tab=backups' }] : []),
    ...(pve?.health?.failed ? [{ text: `${pve.health.failed} Backup${pve.health.failed > 1 ? 's' : ''} fehlgeschlagen`, to: '/proxmox?tab=backups' }] : []),
    ...(pve?.health?.disks || []).map((d) => ({ text: `${d.name}: ${d.text}`, to: `/proxmox?tab=hardware&node=${encodeURIComponent(d.node)}` })),
    ...(pveError && pveError.code !== 'not_configured' && moduleOn('proxmox') ? [{ text: 'Proxmox nicht erreichbar', to: isAdmin() ? '/settings/proxmox' : '/proxmox' }] : []),
  ].filter((p) => urlOn(p.to));

  const alertCount = data?.alerts?.length ?? 0;
  const freshError = !!data?.alerts?.some((a) => a.level === 'error' && Date.now() - a.ts < 24 * 3600e3);
  const nodes = pve?.nodes || [];
  const onlineNodes = nodes.filter((n) => n.online && n.status);
  const avg = (f) => (onlineNodes.length ? onlineNodes.reduce((t, n) => t + f(n.status), 0) / onlineNodes.length : null);
  const cpuAvg = avg((st) => st.cpu * 100);
  const ramAvg = avg((st) => pct(st.memory.used, st.memory.total));
  const fullest = [...(pve?.storage || [])].filter((x) => x.maxdisk).sort((x, y) => pct(y.disk, y.maxdisk) - pct(x.disk, x.maxdisk))[0];
  const noPve = !pve;
  const strip = [
    { label: 'Dienste', to: '/services', value: services.length ? `${up}/${checked.length}` : '–', bad: down.length > 0,
      sub: services.length ? (down.length ? `${down.length} offline` : 'alle erreichbar') : 'noch keine Dienste' },
    { label: 'VMs & Container', to: '/proxmox', value: noPve ? '–' : `${running}/${guests.length}`,
      sub: noPve ? 'keine Daten' : guests.length - running ? `${guests.length - running} gestoppt` : 'alle laufen' },
    { label: multiNode ? 'Cluster · CPU' : 'Proxmox · CPU', to: '/proxmox', value: noPve ? '–' : cpuAvg === null ? 'aus' : pctText(cpuAvg), bad: offlineNodes.length > 0,
      sub: noPve ? 'keine Daten' : [ramAvg !== null ? `RAM ${pctText(ramAvg)}` : null, multiNode ? `${nodes.length - offlineNodes.length}/${nodes.length} Nodes` : null].filter(Boolean).join(' · ') },
    { label: 'Speicher', to: '/proxmox', value: fullest ? pctText(pct(fullest.disk, fullest.maxdisk)) : '–', bad: fullStorage.length > 0,
      warn: fullest && pct(fullest.disk, fullest.maxdisk) >= 80, sub: fullest ? `voller: ${fullest.storage}` : 'keine Daten' },
    { label: 'Netzwerk', to: '/network', value: netDevices.length ? `${netUp}/${netDevices.length}` : '–', bad: netDown.length > 0,
      sub: netDevices.length ? (netDown.length ? `${netDown.length} nicht erreichbar` : netOff ? `${netOff} ausgeschaltet` : 'alle erreichbar') : 'nicht überwacht' },
    // only a fresh error colours the figure; the list keeps old ones until it is cleared
    { label: 'Meldungen', to: '/settings/alerts', value: data ? String(alertCount) : '–', warn: freshError,
      sub: data?.alerts?.[0] ? `zuletzt ${relative(data.alerts[0].ts)}` : 'alles ruhig' },
  ].filter((x) => urlOn(x.to));

  const widgets = {
    today: (size) => <TodayWidget size={size} hide={new Set((layout || []).map((w) => w.id))} />,
    journal: () => <JournalWidget />,
    wishlist: (size) => <WishlistWidget size={size} />,
    letters: () => <LettersWidget />,
    cluster: (size) => <ClusterWidget pve={pve} error={pveError} size={size} />,

    launch: () => services.length > 0 && (
      <div className="card">
        <CardHead icon={Rocket} title="Schnellstart" to="/services" linkLabel="Alle Dienste" />
        <div className="launch">
          {services.map((s) => (
            <button key={s.id} className="launch-item" title={s.url}
              onClick={() => openService(s, navigate)}>
              <ServiceIcon service={s} />
              <span className="launch-name">{s.name}</span>
              <span className={`dot ${isPaused(s) ? 'paused' : s.status}`} />
            </button>
          ))}
        </div>
      </div>
    ),

    photos: (size) => (
      <div className="card" style={{ overflow: 'hidden' }}>
        <CardHead icon={Images} title="Fotos" to="/photos" linkLabel="Alle Fotos" />
        <PhotoSlideshow height={size === 's' ? 344 : 320} />
      </div>
    ),

    guests: (size) => (
      <div className="card">
        <CardHead icon={Boxes} title="VMs & Container" to="/proxmox" linkLabel="Alle" />
        {!pve ? <div className="empty">Keine Daten</div> : !guests.length ? <div className="empty">Keine VMs oder Container</div> : (
          <div className="dash-list">
            {[...guests].sort((a, b) => (a.status === 'running' ? 0 : 1) - (b.status === 'running' ? 0 : 1) || a.vmid - b.vmid).slice(0, size === 'l' ? guests.length : 5).map((g) => (
              <Link key={g.vmid} to={`/proxmox/${g.type}/${g.vmid}`} className="dash-row">
                <span className={`dot ${g.status}`} />
                <span className="dash-row-main">
                  <strong>{g.name}</strong>
                  <small>{g.type === 'lxc' ? 'Container' : 'VM'} {g.vmid}{multiNode ? ` · ${g.node}` : ''}</small>
                </span>
                {g.status === 'running'
                  ? <span className="dash-row-side mono">{pctText(g.cpu * 100)}<small>{bytes(g.mem)}</small></span>
                  : <span className="dash-row-side faint">gestoppt</span>}
              </Link>
            ))}
            {size !== 'l' && guests.length > 5 && <Link to="/proxmox" className="dash-more">+ {guests.length - 5} weitere</Link>}
          </div>
        )}
      </div>
    ),

    network: (size) => (
      <div className="card">
        <CardHead icon={Activity} title="Netzwerk" to="/network" linkLabel="Geräte" />
        {!netDevices.length ? (
          <div className="empty">Noch keine überwachten Geräte. <Link to="/network">Überwachung einrichten</Link></div>
        ) : (
          <div className="dash-list">
            {netDevices.slice(0, size === 'l' ? netDevices.length : 6).map((d) => (
              <Link key={d.id} to={`/network/${d.id}`} className="dash-row">
                <span className={`dot ${d.status === 'down' && d.may_be_off ? '' : d.status}`} />
                <span className="dash-row-main">
                  <strong>{d.hostname}</strong>
                  <small className="mono">{d.ip || d.kind || ''}</small>
                </span>
                <span className={`dash-row-side mono ${d.status === 'down' && !d.may_be_off ? 'err-text' : ''}`}>
                  {d.status === 'down' ? (d.may_be_off ? 'aus' : 'offline') : d.status === 'unknown' ? '…' : `${(d.latency ?? 0).toLocaleString('de-DE', { maximumFractionDigits: 1 })} ms`}
                  {d.status === 'down' && d.last_change && <small>seit {relative(d.last_change)}</small>}
                </span>
              </Link>
            ))}
            {size !== 'l' && netDevices.length > 6 && <Link to="/network" className="dash-more">+ {netDevices.length - 6} weitere</Link>}
          </div>
        )}
      </div>
    ),

    alerts: (size) => (
      <div className="card">
        <CardHead icon={Bell} title="Meldungen">
          {alertCount > 0 && <button className="btn sm ghost" onClick={clearAlerts}><Trash2 size={14} /> Leeren</button>}
        </CardHead>
        {!alertCount ? (
          <div className="empty dash-calm"><CheckCircle2 size={26} /><div>Keine Meldungen – alles ruhig.</div></div>
        ) : (
          <div className="dash-list">
            {data.alerts.slice(0, size === 'l' ? data.alerts.length : 5).map((a) => {
              const Icon = ALERT_ICON[a.level] || AlertTriangle;
              return (
                <div key={a.id} className={`dash-alert ${a.level}`}>
                  <Icon size={15} />
                  <span className="dash-row-main">
                    <span>{a.message}</span>
                    <small>{a.source} · {relative(a.ts)}</small>
                  </span>
                </div>
              );
            })}
            {alertCount > (size === 'l' ? data.alerts.length : 5) && <Link to="/settings/alerts" className="dash-more">+ {alertCount - (size === 'l' ? data.alerts.length : 5)} ältere</Link>}
          </div>
        )}
      </div>
    ),

    storage: () => (
      <div className="card">
        <CardHead icon={Database} title="Speicher & Garantie" to="/proxmox" linkLabel="Proxmox" />
        <div className="dash-list">
          {pve?.storage.map((s) => {
            const p = pct(s.disk, s.maxdisk);
            return (
              <div key={`${s.node}-${s.storage}`} className="dash-storage">
                <div className="dash-storage-head">
                  <strong>{s.storage}{multiNode && !s.shared ? <small className="faint"> · {s.node}</small> : null}</strong>
                  <span className="mono faint">{bytes(s.disk)} / {bytes(s.maxdisk)}</span>
                </div>
                <Bar value={p} />
              </div>
            );
          })}
          {data?.warranty?.map((w) => {
            const d = daysUntil(w.warranty_until);
            return (
              <Link key={w.id} to="/inventory" className="dash-row">
                <ShieldAlert size={15} color={d < 0 ? 'var(--err)' : 'var(--warn)'} />
                <span className="dash-row-main"><strong>{w.name}</strong><small>Garantie</small></span>
                <span className={`badge ${d < 0 ? 'err' : 'warn'}`}>{d < 0 ? `abgelaufen ${date(w.warranty_until)}` : `noch ${d} Tage`}</span>
              </Link>
            );
          })}
        </div>
        {!pve?.storage?.length && !data?.warranty?.length && <div className="empty">Keine Daten</div>}
      </div>
    ),

    uptime: () => <UptimeWidget />,
    ping: () => <PingWidget devices={netDevices} />,
    netplan: () => <NetPlanWidget />,
    traffic: () => <TrafficWidget />,
    notes: () => <NotesWidget />,
    weather: (size) => <WeatherWidget size={size} />,
    ha: () => <HaWidget />,
    updates: () => <UpdatesWidget compact />,
    internet: () => <InternetWidget />,
    certs: () => <CertsWidget />,
    'top-guests': () => <TopGuestsWidget pve={pve} error={pveError} />,
    'recent-docs': () => <RecentDocsWidget />,
    security: () => <SecurityWidget />,
    'inventory-value': () => <InventoryValueWidget />,
    immich: () => <ImmichStatsWidget />,
    bookmarks: () => <BookmarksWidget />,
    watching: () => <WatchingWidget />,
    'games-playing': () => <PlayingWidget />,
    finance: (size) => <FinanceWidget size={size} />,
    'now-playing': (size) => <NowPlayingWidget size={size} />,
    planner: (size) => <PlannerWidget size={size} />,
    food: (size) => <FoodWidget size={size} />,
    travel: () => <TravelTodayWidget />,
  };

  const timeText = now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const list = (layout || []).filter((w) => widgetOn(w.id));

  return (
    <div className={`dash ${editing ? 'is-editing' : ''}`}>
      <header className="dash-head">
        <div className="dash-hello">
          <h1>{greeting(now.getHours())}{user ? `, ${user.username}` : ''}</h1>
          <span className="dash-date">{now.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
        </div>
        <div className="spacer" />
        <div className="dash-clock" aria-label={`Uhrzeit ${timeText}`}>{timeText}</div>
        {!editing && <button className="btn ghost dash-edit-btn" onClick={() => setEditing(true)} title="Dashboard anpassen"><Pencil size={14} /> Anpassen</button>}
      </header>

      {editing ? (
        <div className="dash-bar editing">
          <Pencil size={15} />
          <span className="dash-bar-text">Module ziehen, Gruppen benennen und ordnen.</span>
          <div className="spacer" />
          <button className="btn sm ghost" onClick={() => { setLayout(defaultLayout()); setSections(defaultSections()); }}><RotateCcw size={14} /> Standard</button>
          <button className="btn sm" onClick={addSection}><FolderPlus size={14} /> Gruppe hinzufügen</button>
          <button className="btn sm" onClick={() => setAdding(true)}><Plus size={14} /> Modul hinzufügen</button>
          <button className="btn sm" onClick={cancelEdit}>Abbrechen</button>
          <button className="btn sm primary" onClick={saveLayout} disabled={saving}>{saving ? 'Speichere…' : 'Speichern'}</button>
        </div>
      ) : (
        <>
          {/* the number of alerts alone is no status of a homelab */}
          {strip.length > 1 && <StatusStrip items={strip} />}
          {problems.length > 0 && (
            <div className="dash-problems">
              {problems.map((p, i) => (
                <Link key={i} to={p.to} className="dash-problem"><AlertTriangle size={14} /> {p.text}</Link>
              ))}
            </div>
          )}
        </>
      )}

      {layout && !list.length && !editing && (
        <div className="card empty dash-empty">
          <LayoutGrid size={28} />
          <div>Auf dem Dashboard sind noch keine Module.</div>
          <button className="btn primary" onClick={() => { setEditing(true); setAdding(true); }}><Plus size={14} /> Modul hinzufügen</button>
        </div>
      )}

      {sections.map((sec, si) => {
        const items = list.filter((w) => w.section === sec.id);
        const rendered = items.map((w) => ({ w, content: widgets[w.id]('s') })).filter((x) => x.content || editing);
        if (!rendered.length && !editing) return null;
        if (!list.length && !editing) return null;
        return (
          <section key={sec.id} id={`sec-${sec.id}`} className="dash-sec" aria-label={sec.label || 'Gruppe'}>
            {editing ? (
              <div className="dash-sec-head is-editing">
                <input className="dash-sec-name" value={sec.label} placeholder="Name der Gruppe" aria-label="Name der Gruppe"
                  autoFocus={sec.id === newSection} onFocus={(e) => { if (sec.id === newSection) { e.target.select(); setNewSection(null); } }}
                  onChange={(e) => renameSection(sec.id, e.target.value)} />
                <span className="dash-sec-count">{items.length} {items.length === 1 ? 'Modul' : 'Module'}</span>
                <div className="spacer" />
                <button className="btn sm icon" onClick={() => moveSection(sec.id, -1)} disabled={si === 0} title="Gruppe nach oben" aria-label="Gruppe nach oben"><ArrowUp size={15} /></button>
                <button className="btn sm icon" onClick={() => moveSection(sec.id, 1)} disabled={si === sections.length - 1} title="Gruppe nach unten" aria-label="Gruppe nach unten"><ArrowDown size={15} /></button>
                <button className="btn sm icon danger" onClick={() => removeSection(sec.id)} disabled={sections.length === 1}
                  title="Gruppe löschen" aria-label={`Gruppe ${sec.label} löschen`}><Trash2 size={15} /></button>
              </div>
            ) : <h2 className="dash-sec-head">{sec.label}</h2>}
            <div className="dash-sec-body" onDragOver={(e) => dragOverSection(e, sec.id)}>
              {rendered.length > 0 && (
                <Sheet count={rendered.length}>
                  {(cols) => rendered.map(({ w, content }, i) => (
                    <DashItem key={w.id} w={w} firstCol={i % cols === 0} lastCol={i % cols === cols - 1} editing={editing} dragging={dragging === w.id}
                      zoomed={zoom?.id === w.id && !zoom.closing} onZoom={openZoom}
                      bar={editing && <EditBar item={w} index={i} count={rendered.length} sections={sections} onMove={(_, dir) => move(w.id, dir)} onSet={setWidget} onRemove={removeWidget} />}
                      onDragStart={(e) => { dragId.current = w.id; setDragging(w.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', w.id); }}
                      onDragOver={(e) => dragOver(e, w.id)}
                      onDragEnd={endDrag}>
                      {content || <div className="card empty">{WIDGET[w.id].label} erscheint, sobald es Daten dafür gibt.</div>}
                    </DashItem>
                  ))}
                </Sheet>
              )}
              {editing && !rendered.length && <div className="dash-sec-drop" onDragOver={(e) => dragOverSection(e, sec.id)}>Modul hierher ziehen</div>}
            </div>
          </section>
        );
      })}
      {zoom && !editing && widgetOn(zoom.id) && (layout || []).some((w) => w.id === zoom.id) && (
        <ZoomLayer key={zoom.id} id={zoom.id} label={WIDGET[zoom.id].label} closing={zoom.closing} onClose={closeZoom} onClosed={endZoom}>
          {widgets[zoom.id]('l') || <div className="card empty">{WIDGET[zoom.id].label} erscheint, sobald es Daten dafür gibt.</div>}
        </ZoomLayer>
      )}
      {adding && <AddCardModal layout={layout || []} sections={sections} render={(id, size) => widgets[id](size)} onAdd={addWidget} onClose={() => setAdding(false)} />}
    </div>
  );
}
