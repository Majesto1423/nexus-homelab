import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import {
  Boxes, Globe, AlertTriangle, CheckCircle2, ShieldAlert, Trash2, Images, Network, Server, Rocket, Pencil,
  ArrowLeft, ArrowRight, RotateCcw, Bell, Database, Activity, Plus, LayoutGrid, Sun, StickyNote, ArrowDownUp, Radar, House,
  PackageCheck, ShieldCheck, Gauge, FileClock, LockKeyhole, Coins, Bookmark, Clapperboard, Wallet, Music, CalendarCheck, CookingPot,
  Plane, Gamepad2, CalendarDays, NotebookPen, Gift, Mail, Search, Cpu, MemoryStick, HardDrive, Router, Users, Copy,
} from 'lucide-react';
import { api } from '../api.js';
import { useFocusInside, useLayer } from '../leave.js';
import { Bar, LoadError, Modal, Skeleton, TabRow, useBusy, usePoll, usePolled, toast } from '../components/ui.jsx';
import ShareDialog from '../components/ShareDialog.jsx';
import PhotoSlideshow from '../components/PhotoSlideshow.jsx';
import { ServiceIcon, openService, isPaused } from './Services.jsx';
import {
  CardHead, UptimeWidget, PingWidget, TrafficWidget, NotesWidget, WeatherWidget, HaWidget, UpdatesWidget, InternetWidget,
  CertsWidget, TopGuestsWidget, RecentDocsWidget, SecurityWidget, InventoryValueWidget, ImmichStatsWidget, BookmarksWidget,
  WatchingWidget, FinanceWidget, PlayingWidget, NetPlanWidget, DashZoom, ZoomButton, FitList, PveWait,
} from '../components/DashWidgets.jsx';
import { CpuKpi, RamKpi, StorageKpi, ServicesKpi, GuestsKpi, NetworkKpi } from '../components/DashKpi.jsx';
import DashGrid from '../components/DashGrid.jsx';
import NowPlayingWidget from '../components/MusicWidget.jsx';
import PlannerWidget from '../components/PlannerWidget.jsx';
import FoodWidget from '../components/FoodWidget.jsx';
import TravelTodayWidget from '../components/TravelToday.jsx';
import { TodayWidget, JournalWidget, WishlistWidget, LettersWidget, ClusterWidget } from '../components/LifeWidgets.jsx';
import { bytes, counted, pct, pctText, relative, date, daysUntil } from '../format.js';
import { moduleOn, urlOn, useModulesOff } from '../modules.js';
import { isAdmin } from '../access.js';
import { COLS, freeSpot, pack, tidy } from '../dashLayout.js';

function greeting(h) {
  if (h < 5) return 'Gute Nacht';
  if (h < 11) return 'Guten Morgen';
  if (h < 18) return 'Guten Tag';
  return 'Guten Abend';
}

// Size on a fresh board: w of 24 columns × h rows of about 40 px; min = the smallest that still makes sense.
const GROUPS = ['Kennzahlen', 'Alltag', 'Medien', 'Homelab', 'Allgemein'];
const WIDGETS = [
  { id: 'kpi-services', group: 'Kennzahlen', label: 'Dienste erreichbar', w: 4, h: 4, icon: Activity, text: 'Wie viele Dienste erreichbar sind, mit einem Feld je Dienst' },
  { id: 'kpi-guests', group: 'Kennzahlen', label: 'VMs & Container laufen', w: 4, h: 4, icon: Boxes, text: 'Laufende VMs und Container, ein Feld je Gast' },
  { id: 'kpi-cpu', group: 'Kennzahlen', label: 'CPU-Last', w: 4, h: 4, icon: Cpu, text: 'CPU-Last von Proxmox als Messuhr oder Zahl, mit Verlauf der letzten Stunde' },
  { id: 'kpi-ram', group: 'Kennzahlen', label: 'Arbeitsspeicher', w: 4, h: 4, icon: MemoryStick, text: 'Belegter Arbeitsspeicher als Messuhr oder Zahl, mit Verlauf der letzten Stunde' },
  { id: 'kpi-storage', group: 'Kennzahlen', label: 'Speicherbelegung', w: 4, h: 4, icon: HardDrive, text: 'Der vollste Proxmox-Speicher als Messuhr, darunter alle weiteren' },
  { id: 'kpi-network', group: 'Kennzahlen', label: 'Netzwerkgeräte', w: 4, h: 4, icon: Router, text: 'Erreichbare Netzwerkgeräte und mittlere Antwortzeit, ein Feld je Gerät' },
  { id: 'today', group: 'Alltag', label: 'Heute', w: 9, h: 10, min: [4, 4], icon: CalendarDays, text: 'Der Tag als Ablauf: Termine und Aufgaben zum Abhaken, Müll, morgen – daneben Essen, Fristen, Reise und Tagebuch' },
  { id: 'planner', group: 'Alltag', label: 'Planer', w: 8, h: 9, min: [4, 4], icon: CalendarCheck, text: 'Heute und morgen: Aufgaben zum Abhaken, Termine, Müllabfuhr und Überfälliges' },
  { id: 'food', group: 'Alltag', label: 'Essen', w: 6, h: 8, icon: CookingPot, text: 'Was heute (und morgen) auf dem Plan steht, mit Haken für „gekocht“, und die Einkaufsliste' },
  { id: 'journal', group: 'Alltag', label: 'Tagebuch', w: 6, h: 8, icon: NotebookPen, text: 'Heutiger Eintrag, Stimmung der letzten sieben Tage, Serie und „Vor einem Jahr“' },
  { id: 'finance', group: 'Alltag', label: 'Finanzen', w: 8, h: 8, icon: Wallet, text: 'Ausgaben des Monats, die größten Kategorien und der Verlauf der letzten Monate' },
  { id: 'wishlist', group: 'Alltag', label: 'Wunschliste', w: 6, h: 8, icon: Gift, text: 'Offene Wünsche mit Preis, Preisrückgang und erreichtem Wunschpreis' },
  { id: 'letters', group: 'Alltag', label: 'Briefe', w: 6, h: 8, icon: Mail, text: 'Offene Briefe mit Frist und ein Knopf zum Scannen' },
  { id: 'travel', group: 'Alltag', label: 'Reise', w: 6, h: 8, icon: Plane, text: 'Während einer Reise: Tagesplan, nächster Flug oder Check-in, Wetter vor Ort und Ausgaben; sonst die nächste Reise' },
  { id: 'weather', group: 'Alltag', label: 'Wetter', w: 6, h: 8, icon: Sun, text: 'Aktuelles Wetter und Vorhersage für deinen Ort' },
  { id: 'ha', group: 'Alltag', label: 'Home Assistant', w: 8, h: 7, icon: House, text: 'Ausgewählte Geräte aus Home Assistant schalten' },
  { id: 'watching', group: 'Medien', label: 'Schaue ich gerade', w: 6, h: 8, icon: Clapperboard, text: 'Serien, die du gerade schaust, mit der nächsten Folge zum Abhaken' },
  { id: 'games-playing', group: 'Medien', label: 'Spiele ich gerade', w: 6, h: 8, icon: Gamepad2, text: 'Spiele, die du gerade spielst, mit Spielzeit und zuletzt gespielt' },
  { id: 'now-playing', group: 'Medien', label: 'Läuft gerade', w: 6, h: 7, icon: Music, text: 'Aktueller Spotify-Song mit Steuerung und Sternen zum Bewerten' },
  { id: 'photos', group: 'Medien', label: 'Fotos', w: 8, h: 8, icon: Images, text: 'Diashow mit zufälligen Fotos aus Immich' },
  { id: 'immich', group: 'Medien', label: 'Immich-Statistik', w: 6, h: 6, icon: Images, text: 'Anzahl der Fotos, Videos und Favoriten und belegter Speicher' },
  { id: 'cluster', group: 'Homelab', label: 'Proxmox-Cluster', w: 9, h: 6, icon: Server, text: 'Alle Nodes mit CPU, Arbeitsspeicher, Systemplatte und Wartungsfenster' },
  { id: 'launch', group: 'Homelab', label: 'Schnellstart', w: 24, h: 4, icon: Rocket, text: 'Alle Dienste als Kacheln zum direkten Öffnen' },
  { id: 'guests', group: 'Homelab', label: 'VMs & Container', w: 6, h: 8, icon: Boxes, text: 'Laufende VMs und Container mit CPU und Speicher, nach Node' },
  { id: 'alerts', group: 'Homelab', label: 'Meldungen', w: 6, h: 10, icon: Bell, text: 'Die letzten Ausfälle, Warnungen und Anmeldungen als Ereignisliste' },
  { id: 'network', group: 'Homelab', label: 'Netzwerk', w: 6, h: 8, icon: Activity, text: 'Überwachte Netzwerkgeräte mit Antwortzeit' },
  { id: 'netplan', group: 'Homelab', label: 'Netzplan', w: 12, h: 9, icon: Network, text: 'Der Netzplan im Kleinen, mit Status; ein Klick öffnet ihn' },
  { id: 'storage', group: 'Homelab', label: 'Speicher & Garantie', w: 6, h: 7, icon: Database, text: 'Belegung der Proxmox-Speicher und auslaufende Garantien' },
  { id: 'uptime', group: 'Homelab', label: 'Verfügbarkeit (24 h)', w: 9, h: 7, icon: Activity, text: 'Erreichbarkeit jedes Dienstes Stunde für Stunde' },
  { id: 'updates', group: 'Homelab', label: 'Updates', w: 6, h: 8, icon: PackageCheck, text: 'Verfügbare Paket-Updates für den Proxmox-Host' },
  { id: 'internet', group: 'Homelab', label: 'Internet & öffentliche IP', w: 6, h: 7, icon: Globe, text: 'Verbindung, öffentliche IP-Adresse und DNS-Antwortzeiten' },
  { id: 'traffic', group: 'Homelab', label: 'Durchsatz', w: 12, h: 7, icon: ArrowDownUp, text: 'Datenverkehr eines Switch-Ports per SNMP' },
  { id: 'top-guests', group: 'Homelab', label: 'Top-Verbraucher', w: 6, h: 7, icon: Gauge, text: 'VMs und Container mit der höchsten CPU- oder RAM-Last' },
  { id: 'certs', group: 'Homelab', label: 'Zertifikate', w: 6, h: 7, icon: ShieldCheck, text: 'Ablaufdaten der TLS-Zertifikate aller HTTPS-Dienste' },
  { id: 'ping', group: 'Homelab', label: 'Ping', w: 6, h: 6, icon: Radar, text: 'Eine IP-Adresse oder einen Hostnamen anpingen' },
  { id: 'security', group: 'Homelab', label: 'Sicherheit', w: 6, h: 6, icon: LockKeyhole, text: 'Zwei-Faktor-Anmeldung, Fehlversuche und angemeldete Geräte' },
  { id: 'notes', group: 'Allgemein', label: 'Notizen', w: 6, h: 6, icon: StickyNote, text: 'Freies Notizfeld direkt auf dem Dashboard' },
  { id: 'bookmarks', group: 'Allgemein', label: 'Lesezeichen', w: 6, h: 6, icon: Bookmark, text: 'Eigene Links, z. B. zur Router-Oberfläche' },
  { id: 'recent-docs', group: 'Allgemein', label: 'Zuletzt bearbeitet', w: 6, h: 7, icon: FileClock, text: 'Die zuletzt geänderten Dokumente' },
  { id: 'inventory-value', group: 'Allgemein', label: 'Inventarwert', w: 6, h: 6, icon: Coins, text: 'Gesamtwert des Inventars nach Kaufpreis, aufgeteilt nach Boards' },
];
const WIDGET = Object.fromEntries(WIDGETS.map((w) => [w.id, w]));
const isKpi = (id) => id.startsWith('kpi-');
const minOf = (id) => {
  const m = WIDGET[id]?.min;
  return m ? { w: m[0], h: m[1] } : { w: 2, h: 2 };
};
// the saved board keeps modules whose tab is switched off
const WIDGET_TAB = {
  today: 'planner', planner: 'planner', food: 'food', journal: 'journal', finance: 'finance', wishlist: 'wishlist', letters: 'letters', travel: 'travel',
  watching: 'media', 'games-playing': 'games', 'now-playing': 'music', photos: 'photos', immich: 'photos',
  cluster: 'proxmox', guests: 'proxmox', storage: 'proxmox', updates: 'proxmox', 'top-guests': 'proxmox',
  'kpi-guests': 'proxmox', 'kpi-cpu': 'proxmox', 'kpi-ram': 'proxmox', 'kpi-storage': 'proxmox', 'kpi-services': 'services', 'kpi-network': 'network',
  launch: 'services', uptime: 'services', certs: 'services', network: 'network', traffic: 'network', 'recent-docs': 'docs', 'inventory-value': 'inventory', internet: 'network', ping: 'network', netplan: 'network', ha: 'homeassistant',
};
const widgetOn = (id) => !WIDGET_TAB[id] || moduleOn(WIDGET_TAB[id]);

// { id, label, items: [{ id, x, y, w, h, own }] }, see dashLayout.js
const at = (id, x, y, w, h) => ({ id, x, y, w, h });
const overview = () => [
  at('kpi-services', 0, 0, 4, 4), at('kpi-guests', 4, 0, 4, 4), at('kpi-cpu', 8, 0, 4, 4), at('kpi-ram', 12, 0, 4, 4), at('kpi-storage', 16, 0, 4, 4), at('kpi-network', 20, 0, 4, 4),
  at('today', 0, 4, 9, 10), at('cluster', 9, 4, 9, 6), at('alerts', 18, 4, 6, 10), at('weather', 9, 10, 9, 4),
  at('uptime', 0, 14, 12, 7), at('netplan', 12, 14, 12, 7),
];
const defaultBoards = () => [
  { id: 'main', label: 'Übersicht', items: overview() },
  { id: 'alltag', label: 'Alltag', items: pack([
    at('today', 0, 0, 10, 10), at('weather', 0, 0, 7, 5), at('finance', 0, 0, 7, 10), at('food', 0, 0, 7, 5),
    at('letters', 0, 0, 8, 8), at('wishlist', 0, 0, 8, 8), at('journal', 0, 0, 8, 8),
  ]) },
  { id: 'medien', label: 'Medien', items: pack([
    at('watching', 0, 0, 8, 9), at('games-playing', 0, 0, 8, 9), at('now-playing', 0, 0, 8, 9), at('photos', 0, 0, 24, 10),
  ]) },
  { id: 'homelab', label: 'Homelab', items: pack([
    at('kpi-cpu', 0, 0, 6, 4), at('kpi-ram', 0, 0, 6, 4), at('kpi-storage', 0, 0, 6, 4), at('kpi-guests', 0, 0, 6, 4),
    at('cluster', 0, 0, 12, 6), at('alerts', 0, 0, 6, 12), at('guests', 0, 0, 6, 12), at('netplan', 0, 0, 12, 8),
    at('network', 0, 0, 6, 8), at('updates', 0, 0, 6, 8), at('uptime', 0, 0, 12, 6), at('launch', 0, 0, 24, 4),
  ]) },
];
const rows = (ids, per = 4, h = 8) => ids.map((id, i) => {
  const r = Math.floor(i / per);
  const n = Math.min(per, ids.length - r * per);
  const k = i - r * per;
  const x = Math.round((k * COLS) / n);
  return at(id, x, r * h, Math.round(((k + 1) * COLS) / n) - x, h);
});
const cleanItems = (list) => {
  const seen = new Set();
  return tidy((Array.isArray(list) ? list : []).filter((w) => WIDGET[w?.id] && !seen.has(w.id) && seen.add(w.id))
    .map((w) => ({ id: w.id, x: +w.x || 0, y: +w.y || 0, w: +w.w || WIDGET[w.id].w, h: +w.h || WIDGET[w.id].h, own: w.own === true })));
};

// A version 4 dashboard (one page with groups) becomes the new overview plus one board per group.
function readBoards(saved) {
  if (saved?.version === 5 && Array.isArray(saved.boards) && saved.boards.length) {
    const ids = new Set();
    return saved.boards.filter((b) => b?.id && !ids.has(b.id) && ids.add(b.id))
      .map((b) => ({ id: b.id, rev: b.rev, label: b.label || 'Dashboard', items: cleanItems(b.items) }));
  }
  if (saved?.version === 4 && Array.isArray(saved.widgets)) {
    const sections = Array.isArray(saved.sections) && saved.sections.length ? saved.sections : [{ id: 'allgemein', label: 'Allgemein' }];
    return [
      { id: 'main', label: 'Übersicht', items: overview() },
      ...sections.filter((s) => s?.id && s.id !== 'main').map((s) => ({
        id: s.id, label: s.label || 'Gruppe', items: rows(saved.widgets.filter((w) => w.section === s.id && WIDGET[w.id]).map((w) => w.id)),
      })),
    ];
  }
  return defaultBoards();
}

// the wide form from about 620 px
function Sized({ render }) {
  const ref = useRef(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setWide(el.clientWidth >= 620));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div ref={ref} className="dash-sized">{render(wide ? 'm' : 's')}</div>;
}

const previewBox = (w, h) => {
  const fs = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fs')) || 1;
  const col = (1600 - 23 * 10) / COLS;
  return { width: Math.round(w * col + (w - 1) * 10), height: Math.round(h * 40 * fs + (h - 1) * 10) };
};

function ScaledPreview({ w, h, children }) {
  const outer = useRef(null);
  const inner = useRef(null);
  const natural = useMemo(() => previewBox(w, h), [w, h]);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const measure = () => { if (outer.current) setScale(Math.min(1, outer.current.clientWidth / natural.width, 460 / natural.height)); };
    const ro = new ResizeObserver(measure);
    ro.observe(outer.current);
    measure();
    return () => ro.disconnect();
  }, [natural]);
  useEffect(() => { if (inner.current) inner.current.inert = true; }, []);
  return (
    <div ref={outer} className="card-preview-stage" style={{ height: natural.height * scale }}>
      <div ref={inner} className="card-preview-inner" aria-hidden="true"
        style={{ width: natural.width, height: natural.height, transform: `scale(${scale})` }}>
        {children}
      </div>
    </div>
  );
}

function AddCardModal({ board, render, onAdd, onClose }) {
  const present = new Set(board.items.map((w) => w.id));
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const available = WIDGETS.filter((w) => !present.has(w.id) && widgetOn(w.id) && (!needle || `${w.label} ${w.text} ${w.group}`.toLowerCase().includes(needle)));
  const [selected, setSelected] = useState(available[0]?.id);
  const card = WIDGET[selected] && !present.has(selected) ? WIDGET[selected] : null;
  const left = WIDGETS.filter((w) => !present.has(w.id) && widgetOn(w.id)).length;

  return (
    <Modal wide className="modal-picker" title={`Modul hinzufügen · ${board.label}`} onClose={onClose}>
      {!left ? (
        <div className="empty">Alle Module sind schon auf diesem Dashboard.</div>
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
                      onClick={() => setSelected(w.id)} onDoubleClick={() => onAdd(w.id)}>
                      <span className="card-pick-icon"><w.icon size={16} /></span>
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
                    <small>Vorschau mit deinen Daten · Größe danach frei ziehbar</small>
                  </div>
                  <button className="btn sm primary" onClick={() => onAdd(card.id)}><Plus size={14} /> Hinzufügen</button>
                </div>
                <ScaledPreview key={card.id} w={card.w} h={card.h}>
                  <div className="dash-preview-cell dash-item">
                    <div className="dash-item-body">
                      {render(card.id) || <div className="card empty">{card.label} erscheint, sobald es Daten dafür gibt.</div>}
                    </div>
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

function DashCell({ id, editing, onZoom, children }) {
  const zoom = useMemo(() => (editing || id.startsWith('kpi-') ? null : { open: false, toggle: () => onZoom(id) }), [editing, onZoom, id]);
  return (
    <div className={`dash-item ${id.startsWith('kpi-') ? 'is-kpi' : ''}`}>
      <DashZoom.Provider value={zoom}>
        <div className="dash-item-body">{children}</div>
        {zoom && <ZoomButton className="dash-zoom-corner" />}
      </DashZoom.Provider>
    </div>
  );
}

const ZOOM_FILL = new Set(['netplan', 'photos']);
const ZOOM_WIDE = new Set(['today', 'planner', 'food', 'finance', 'cluster', 'launch', 'uptime', 'traffic', 'ha', 'weather', 'travel', 'now-playing']);
const zoomKind = (id) => (ZOOM_FILL.has(id) ? 'fill' : ZOOM_WIDE.has(id) ? 'wide' : 'list');
const ZOOM_OUT_MS = 300;
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function ZoomLayer({ id, label, onClose, onClosed, closing, children }) {
  const sheet = useRef(null);
  useLayer(onClose);
  useFocusInside(sheet);
  const [phase, setPhase] = useState('from'); // from → open → closing
  const zoom = useMemo(() => ({ open: true, toggle: onClose }), [onClose]);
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
  }, []);
  useEffect(() => {
    if (!closing) return undefined;
    const el = sheet.current;
    el.style.transform = toCell();
    // with motion switched off there is nothing to wait for
    const css = getComputedStyle(el).transitionDuration.split(',').map((x) => parseFloat(x) * (x.trim().endsWith('ms') ? 1 : 1000));
    const t = setTimeout(onClosed, Math.min(ZOOM_OUT_MS, Math.max(0, ...css)));
    return () => clearTimeout(t);
  }, [closing]);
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

const ALERT_TIME = (ts) => {
  const d = new Date(ts);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
};
const BOARD_KEY = 'dash.board';
const MAX_BOARDS = 20; // as in server/src/routes/dashboard.js
const mayChange = (b) => !b.owner || b.edit;

// a colon never occurs in the id of an own board
const readForeign = (others) => others.map((b) => ({ id: `${b.owner.id}:${b.id}`, sharedId: b.id, owner: b.owner, edit: b.edit, rev: b.rev, label: b.label, items: cleanItems(b.items) }));
function inOrder(boards, order = []) {
  const place = new Map(order.map((id, i) => [id, i]));
  return boards.map((b, i) => ({ b, at: place.get(b.id) ?? order.length + i })).sort((x, y) => x.at - y.at).map((x) => x.b);
}

// What was not touched here is not sent, so it cannot undo what somebody else changed meanwhile. A board without `rev`
// was never saved, only made up here for a new account.
const contentOf = (b) => ({ label: b.label.trim() || 'Dashboard', items: b.items.map(({ id, x, y, w, h, own }) => ({ id, x, y, w, h, own })) });
function toSave(boards, saved) {
  const same = (b) => {
    const old = b.rev && saved.find((x) => x.id === b.id);
    return Boolean(old) && JSON.stringify(contentOf(old)) === JSON.stringify(contentOf(b));
  };
  return {
    boards: boards.filter((b) => !b.owner).map((b) => (same(b) ? { id: b.id, keep: true } : { id: b.id, rev: b.rev, ...contentOf(b) })),
    others: boards.filter((b) => b.owner && b.edit && !same(b)).map((b) => ({ owner: b.owner.id, id: b.sharedId, rev: b.rev, ...contentOf(b) })),
    order: boards.map((b) => b.id),
  };
}

export default function Dashboard() {
  const { user } = useOutletContext() || {};
  useModulesOff(); // render again when a module is switched
  const { data, error: dataError, reload: reloadData } = usePolled((signal) => api.get('/api/dashboard', signal), 15000);
  const { data: pve, error: pveError, reload: reloadPve } = usePolled(async (signal) => (moduleOn('proxmox') ? api.get('/api/proxmox/overview', signal) : null), 15000);
  const [now, setNow] = useState(() => new Date());
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [boards, setBoards] = useState(null);
  const [saved, setSaved] = useState(null);
  const [editing, setEditing] = useState(false);
  const [zoom, setZoom] = useState(null);
  const openZoom = useCallback((id) => setZoom({ id, closing: false }), []);
  const closeZoom = useCallback(() => setZoom((z) => (z && !z.closing ? { ...z, closing: true } : z)), []);
  const endZoom = useCallback(() => setZoom(null), []);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(null);

  const [sharing, setSharing] = useState({ people: 0, shared: {} });
  const [share, setShare] = useState(null);
  const [copying, onceCopy] = useBusy();
  const [starting, onceStart] = useBusy();

  const [boardsError, setBoardsError] = useState(null);
  const held = useRef(false); // while something is being changed here, an answer must not replace it
  const asked = useRef(0);
  const loadBoards = useCallback(async (signal) => {
    asked.current += 1;
    const mine = asked.current;
    try {
      const [layout, { others, ...rest }] = await Promise.all([api.get('/api/dashboard/layout', signal), api.get('/api/dashboard/shared', signal)]);
      if (held.current || mine !== asked.current) return;
      const b = inOrder([...readBoards(layout), ...readForeign(others)], layout.order);
      setBoards(b);
      setSaved(b);
      setSharing(rest);
      setBoardsError(null);
    } catch (e) { setBoardsError(e); }
  }, []);
  usePoll(loadBoards, 60000);
  useEffect(() => {
    if (!boardsError) return undefined;
    const t = setTimeout(() => loadBoards(), 10000);
    return () => clearTimeout(t);
  }, [boardsError, loadBoards]);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 20000);
    return () => clearInterval(id);
  }, []);

  const wanted = params.get('d') || (() => { try { return localStorage.getItem(BOARD_KEY); } catch { return null; } })();
  const board = boards?.find((b) => b.id === wanted) || boards?.[0] || null;
  const ownCount = (boards || []).filter((b) => !b.owner).length;
  const sharedTo = (!board?.owner && sharing.shared[board?.id]) || 0;
  // A shared board is changed the way it is stored, also with the modules this account does not see. Closing the gaps
  // here would move everything for the others.
  const locked = Boolean(editing && board && !mayChange(board));
  const whole = Boolean(editing && board && !locked && (board.owner || sharedTo));
  const openBoard = (id) => {
    try { localStorage.setItem(BOARD_KEY, id); } catch {}
    setParams((p) => { const n = new URLSearchParams(p); n.set('d', id); return n; }, { replace: true });
    setZoom(null);
  };

  const patchBoard = (id, fn) => setBoards((list) => list.map((b) => (b.id === id ? fn(b) : b)));
  // the grid only knows the modules on screen; switched-off ones keep their place in the saved board
  const setItems = (shown) => patchBoard(board.id, (b) => ({ ...b, items: whole ? shown : [...shown, ...b.items.filter((w) => !widgetOn(w.id))] }));
  const removeWidget = (id) => {
    if (board.owner && !widgetOn(id)) { toast(`„${WIDGET[id].label}“ entfernt nur, wer das Modul auch sieht`, true); return; }
    patchBoard(board.id, (b) => ({ ...b, items: tidy(b.items.filter((w) => w.id !== id)) }));
  };
  const addWidget = (id) => {
    patchBoard(board.id, (b) => {
      const { w, h } = WIDGET[id];
      return { ...b, items: [...b.items, { id, w, h, ...freeSpot(b.items, w, h) }] };
    });
    setAdding(false);
    setTimeout(() => document.getElementById(`dash-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
  };

  const full = () => {
    if (ownCount < MAX_BOARDS) return false;
    toast(`Mehr als ${MAX_BOARDS} eigene Dashboards gehen nicht`, true);
    return true;
  };
  const addBoard = () => {
    if (full()) return;
    const id = `d-${Date.now().toString(36)}`;
    setBoards((list) => [...list, { id, label: 'Neues Dashboard', items: [] }]);
    openBoard(id);
    setRenaming(id);
  };
  const renameBoard = (id, label) => patchBoard(id, (b) => ({ ...b, label: label.slice(0, 40) }));
  const moveBoard = (id, dir) => setBoards((list) => {
    const i = list.findIndex((b) => b.id === id);
    const j = i + dir;
    if (j < 0 || j >= list.length) return list;
    const c = [...list];
    [c[i], c[j]] = [c[j], c[i]];
    return c;
  });
  const removeBoard = (id) => {
    if (ownCount < 2) return;
    const b = boards.find((x) => x.id === id);
    const others = sharing.shared[id];
    if ((b.items.length || others) && !window.confirm(`Dashboard „${b.label}“ mit ${counted(b.items.length, 'Modul', 'Modulen')} löschen?${others ? ` Es verschwindet auch bei ${counted(others, 'Person', 'Personen')}, mit ${others === 1 ? 'der' : 'denen'} du es teilst.` : ''}`)) return;
    const rest = boards.filter((x) => x.id !== id);
    setBoards(rest);
    openBoard(rest[Math.max(0, boards.indexOf(b) - 1)].id);
  };

  // the newest state first, or somebody else's last changes would only turn up when saving
  const startEdit = onceStart(async (e, add = false) => {
    await Promise.race([loadBoards(), new Promise((r) => { setTimeout(r, 1500); })]);
    held.current = true;
    setEditing(true);
    if (add) setAdding(true);
  });
  const endEdit = () => {
    held.current = false;
    setEditing(false);
    setAdding(false);
    setRenaming(null);
    loadBoards();
  };
  /** null when somebody else was faster and that is to stay for now */
  const store = async (next) => {
    const body = toSave(next, saved);
    try {
      return await api.put('/api/dashboard/layout', body);
    } catch (e) {
      if (e.code !== 'conflict') throw e;
      if (window.confirm(`${e.message} Mit deinem Stand überschreiben?`)) return api.put('/api/dashboard/layout', { ...body, force: true });
      toast('Nicht gespeichert. Mit „Abbrechen“ siehst du die andere Fassung.', true);
      return null;
    }
  };
  const save = async () => {
    setSaving(true);
    try {
      const r = await store(boards);
      if (!r) return;
      setSaved(boards);
      endEdit();
      if (r.lost.length) toast(`Nicht gespeichert: ${r.lost.map((x) => `„${x}“`).join(', ')}. Das darfst du nicht mehr ändern.`, true);
      else toast('Dashboard gespeichert');
    } catch (e) {
      toast(e.message, true);
    } finally {
      setSaving(false);
    }
  };
  const cancelEdit = () => { setBoards(saved); endEdit(); };
  const copyBoard = onceCopy(async (from) => {
    if (full()) return;
    const id = `d-${Date.now().toString(36)}`;
    const next = [...boards, { id, label: from.label, items: tidy(from.items.filter((w) => widgetOn(w.id))) }];
    try {
      if (!await store(next)) return;
      setBoards(next);
      setSaved(next);
      setShare(null);
      openBoard(id);
      loadBoards();
      toast('Kopie angelegt, sie gehört dir');
    } catch (e) { toast(e.message, true); }
  });
  const leftBoard = () => {
    setShare(null);
    openBoard(boards.find((b) => !b.owner).id);
    loadBoards();
    toast('Das Dashboard wird dir nicht mehr angezeigt');
  };

  const clearAlerts = async () => {
    if (!window.confirm('Deine Liste der Meldungen leeren?')) return;
    await api.del('/api/alerts').catch((e) => toast(e.message, true));
    reloadData();
  };

  const guests = pve?.guests.filter((g) => !g.template) || [];
  const services = data?.services || [];
  const checked = services.filter((s) => s.status !== 'unknown' && !isPaused(s));
  const down = checked.filter((s) => s.status === 'down');
  const netDevices = data?.network || [];
  const netDown = netDevices.filter((d) => d.status === 'down' && !d.may_be_off);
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
    ...(pveError && !dataError && pveError.code !== 'not_configured' && moduleOn('proxmox') ? [{ text: 'Proxmox nicht erreichbar', to: isAdmin() ? '/settings/proxmox' : '/proxmox' }] : []),
  ].filter((p) => urlOn(p.to));

  const alertCount = data?.alerts?.length ?? 0;
  const waiting = <Skeleton className="pad" error={dataError} onRetry={reloadData} />;
  const more = (to, word = 'weitere') => (n) => <Link key="more" to={to} className="dash-more">+ {n} {word}</Link>;

  const widgets = {
    'kpi-services': () => <ServicesKpi services={data?.services} error={dataError} />,
    'kpi-guests': () => <GuestsKpi pve={pve} error={pveError} />,
    'kpi-cpu': () => <CpuKpi pve={pve} error={pveError} />,
    'kpi-ram': () => <RamKpi pve={pve} error={pveError} />,
    'kpi-storage': () => <StorageKpi pve={pve} error={pveError} />,
    'kpi-network': () => <NetworkKpi devices={data?.network} error={dataError} />,

    today: (size) => <TodayWidget size={size} hide={new Set((board?.items || []).map((w) => w.id))} />,
    journal: () => <JournalWidget />,
    wishlist: (size) => <WishlistWidget size={size} />,
    letters: () => <LettersWidget />,
    cluster: (size) => <ClusterWidget pve={pve} error={pveError} onRetry={reloadPve} size={size} />,

    launch: () => (!data || services.length > 0) && (
      <div className="card">
        <CardHead icon={Rocket} title="Schnellstart" to="/services" linkLabel="Alle Dienste" />
        {!data ? waiting : (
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
        )}
      </div>
    ),

    photos: (size) => (
      <div className="card" style={{ overflow: 'hidden' }}>
        <CardHead icon={Images} title="Fotos" to="/photos" linkLabel="Alle Fotos" />
        <PhotoSlideshow height={size === 's' ? 344 : 320} />
      </div>
    ),

    guests: () => (
      <div className="card">
        <CardHead icon={Boxes} title="VMs & Container" to="/proxmox" linkLabel="Alle" />
        {!pve ? <PveWait error={pveError} onRetry={reloadPve} /> : !guests.length ? <div className="empty">Keine VMs oder Container</div> : (
          <FitList className="dash-list" more={more('/proxmox')}>
            {[...guests].sort((a, b) => (a.status === 'running' ? 0 : 1) - (b.status === 'running' ? 0 : 1) || a.vmid - b.vmid).map((g) => (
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
          </FitList>
        )}
      </div>
    ),

    network: () => (
      <div className="card">
        <CardHead icon={Activity} title="Netzwerk" to="/network" linkLabel="Geräte" />
        {!data ? waiting : !netDevices.length ? (
          <div className="empty">Noch keine überwachten Geräte. <Link to="/network">Überwachung einrichten</Link></div>
        ) : (
          <FitList className="dash-list" more={more('/network')}>
            {netDevices.map((d) => (
              <Link key={d.id} to={`/network/${d.id}`} className="dash-row">
                <span className={`dot ${d.status === 'down' && d.may_be_off ? '' : d.status}`} />
                <span className="dash-row-main">
                  <strong>{d.hostname}</strong>
                  <small className="mono">{d.ip || d.kind || ''}</small>
                </span>
                <span className={`dash-row-side mono ${d.status === 'down' && !d.may_be_off ? 'err-text' : ''}`}>
                  {d.status === 'down' ? (d.may_be_off ? 'aus' : 'offline') : d.status === 'unknown' ? '…'
                    : d.latency === null || d.latency === undefined ? 'online' : `${d.latency.toLocaleString('de-DE', { maximumFractionDigits: 1 })} ms`}
                  {d.status === 'down' && d.last_change && <small>seit {relative(d.last_change).replace(/^vor /, '')}</small>}
                </span>
              </Link>
            ))}
          </FitList>
        )}
      </div>
    ),

    alerts: () => (
      <div className="card">
        <CardHead icon={Bell} title="Meldungen">
          {alertCount > 0 && <button className="btn sm ghost" onClick={clearAlerts}><Trash2 size={14} /> Leeren</button>}
        </CardHead>
        {!data ? waiting : !alertCount ? (
          <div className="empty dash-calm"><CheckCircle2 size={26} /><div>Keine Meldungen – alles ruhig.</div></div>
        ) : (
          <FitList className="dash-list dash-events" more={more('/settings/alerts', 'ältere')}>
            {data.alerts.map((a) => (
              <div key={a.id} className={`dash-event ${a.level}`}>
                <time className="dash-event-time" dateTime={new Date(a.ts).toISOString()}>{ALERT_TIME(a.ts)}</time>
                <i className="dash-event-mark" aria-label={a.level === 'error' ? 'Fehler' : a.level === 'warning' ? 'Warnung' : 'Info'} />
                <span className="dash-row-main">
                  <span>{a.message}</span>
                  <small>{a.source} · {relative(a.ts)}</small>
                </span>
              </div>
            ))}
          </FitList>
        )}
      </div>
    ),

    storage: () => (
      <div className="card">
        <CardHead icon={Database} title="Speicher & Garantie" to="/proxmox" linkLabel="Proxmox" />
        {!pve && <PveWait error={pveError} onRetry={reloadPve} />}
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
                <span className={`badge ${d < 0 ? 'err' : 'warn'}`}>{d < 0 ? `abgelaufen ${date(w.warranty_until)}` : `noch ${counted(d, 'Tag', 'Tage')}`}</span>
              </Link>
            );
          })}
        </div>
        {pve && data && !pve.storage?.length && !data.warranty?.length && <div className="empty">Keine Daten</div>}
        {pve && !data && dataError && <LoadError error={dataError} onRetry={reloadData} />}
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
    'top-guests': () => <TopGuestsWidget pve={pve} error={pveError} onRetry={reloadPve} />,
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
  const SIZED = new Set(['today', 'planner', 'food', 'finance']);
  const content = (id) => {
    if (SIZED.has(id)) return <Sized render={(size) => widgets[id](size) || null} />;
    return widgets[id]('s');
  };

  const timeText = now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const items = board ? tidy(whole ? board.items : board.items.filter((w) => widgetOn(w.id))) : [];
  const shareTitle = board?.owner ? `Geteilt von ${board.owner.name}` : sharedTo ? `Geteilt mit ${counted(sharedTo, 'Person', 'Personen')}` : 'Dashboard teilen';
  const cells = {};
  for (const it of items) {
    cells[it.id] = (
      <DashCell id={it.id} editing={editing} onZoom={openZoom}>
        {!widgetOn(it.id) ? <div className="card empty dash-unseen">Für dein Konto nicht sichtbar</div>
          : content(it.id) || <div className="card empty dash-wait">{WIDGET[it.id].label} erscheint, sobald es Daten dafür gibt.</div>}
      </DashCell>
    );
  }

  return (
    <div className={`dash ${editing ? 'is-editing' : ''}`}>
      <header className="dash-head">
        <div className="dash-hello">
          <h1>{greeting(now.getHours())}{user ? `, ${user.username}` : ''}</h1>
          <span className="dash-date">{now.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
        </div>
        <div className="spacer" />
        <div className="dash-clock" aria-label={`Uhrzeit ${timeText}`}>{timeText}</div>
      </header>

      <div className="dash-nav">
        <TabRow className="dash-tabs" role="tablist" aria-label="Dashboards" open={board?.id}>
          {(boards || []).map((b) => (
            editing && renaming === b.id ? (
              <input key={b.id} className="dash-tab-name" value={b.label} autoFocus aria-label="Name des Dashboards"
                onFocus={(e) => e.target.select()} onChange={(e) => renameBoard(b.id, e.target.value)}
                onBlur={() => setRenaming(null)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') setRenaming(null); }} />
            ) : (
              <button key={b.id} role="tab" aria-selected={b.id === board?.id} className={b.id === board?.id ? 'on' : ''}
                onClick={() => openBoard(b.id)} onDoubleClick={() => editing && mayChange(b) && setRenaming(b.id)}
                title={editing && mayChange(b) ? 'Doppelklick zum Umbenennen' : b.owner ? `Geteilt von ${b.owner.name}` : undefined}>
                {b.owner && <Users size={14} aria-hidden="true" />}
                {b.label}
                {b.owner && <span className="dash-tab-owner">{b.owner.name}</span>}
                {editing && <span className="dash-tab-count">{b.items.length}</span>}
              </button>
            )
          ))}
          {editing && <button className="dash-tab-add" onClick={addBoard} title="Dashboard hinzufügen" aria-label="Dashboard hinzufügen"><Plus size={15} /></button>}
        </TabRow>
        {!editing && board && !board.owner && sharing.people > 0 && (
          <button className="btn sm ghost dash-edit-btn" onClick={() => setShare(board)} title={shareTitle} aria-label={shareTitle}>
            <Users size={14} /> {sharedTo || ''} <span>{sharedTo ? (sharedTo === 1 ? 'Person' : 'Personen') : 'Teilen'}</span>
          </button>
        )}
        {!editing && board?.owner && <button className="btn sm ghost dash-edit-btn" onClick={() => setShare(board)} title={shareTitle} aria-label={shareTitle}><Users size={14} /> <span>Geteilt</span></button>}
        {!editing && board && <button className="btn sm ghost dash-edit-btn" onClick={startEdit} disabled={starting} title="Dashboard anpassen" aria-label="Dashboard anpassen"><Pencil size={14} /> <span>Anpassen</span></button>}
      </div>

      {editing ? (
        <div className="dash-bar editing">
          {board && (
            <div className="dash-board-tools">
              {!locked && <button className="btn sm" onClick={() => setRenaming(board.id)}><Pencil size={14} /> Umbenennen</button>}
              <button className="btn sm icon" onClick={() => moveBoard(board.id, -1)} disabled={boards[0].id === board.id} title="Nach links" aria-label="Dashboard nach links"><ArrowLeft size={15} /></button>
              <button className="btn sm icon" onClick={() => moveBoard(board.id, 1)} disabled={boards.at(-1).id === board.id} title="Nach rechts" aria-label="Dashboard nach rechts"><ArrowRight size={15} /></button>
              {!board.owner && <button className="btn sm icon danger" onClick={() => removeBoard(board.id)} disabled={ownCount < 2} title="Dashboard löschen" aria-label={`Dashboard ${board.label} löschen`}><Trash2 size={15} /></button>}
            </div>
          )}
          {!locked && <span className="dash-bar-text">Module ziehen, an Ecke oder Kanten größer und kleiner ziehen. Der Nachbar rechts passt sich an, ohne Nachbar bleibt der Platz frei.</span>}
          <div className="spacer" />
          <button className="btn sm ghost" onClick={() => { if (window.confirm(`Alle Dashboards auf den Standard zurücksetzen?${Object.keys(sharing.shared).length ? ' Das gilt auch für die, die du mit anderen teilst.' : ''}`)) { const d = defaultBoards(); setBoards([...d, ...boards.filter((b) => b.owner)]); openBoard(d[0].id); } }}><RotateCcw size={14} /> Standard</button>
          {!locked && <button className="btn sm" onClick={() => setAdding(true)}><Plus size={14} /> Modul hinzufügen</button>}
          <button className="btn sm" onClick={cancelEdit}>Abbrechen</button>
          <button className="btn sm primary" onClick={save} disabled={saving}>{saving ? 'Speichere…' : 'Speichern'}</button>
        </div>
      ) : (dataError || problems.length > 0) && (
        <div className="dash-problems">
          {dataError && <button className="dash-problem" onClick={() => { reloadData(); reloadPve(); }} title="Erneut versuchen"><AlertTriangle size={14} /> {dataError.message}</button>}
          {problems.map((p, i) => (
            <Link key={i} to={p.to} className="dash-problem"><AlertTriangle size={14} /> {p.text}</Link>
          ))}
        </div>
      )}

      {boardsError && !boards && <div className="card"><LoadError error={boardsError} onRetry={() => loadBoards()} /></div>}
      {whole && <p className="dg-hint">Dieses Dashboard ist geteilt. Was du änderst, ändert sich für alle{board.owner ? ', nur den Platz des Reiters legt jeder für sich fest' : ''}.</p>}
      {locked && <p className="dg-hint">Ändern kann dieses Dashboard nur {board.owner.name}. Seinen Platz in der Reihe kannst du mit den Pfeilen ändern.</p>}
      <div className="dash-board" key={board?.id}>
        {board && !items.length && (
          <div className="dash-empty">
            <LayoutGrid size={28} />
            <div>{board.owner && board.items.length ? `Die Module auf „${board.label}“ darf dein Konto nicht öffnen.` : board.owner || boards.length > 1 ? `„${board.label}“ ist noch leer.` : 'Auf dem Dashboard sind noch keine Module.'}</div>
            {mayChange(board) && <button className="btn primary" onClick={(e) => (editing ? setAdding(true) : startEdit(e, true))}><Plus size={14} /> Modul hinzufügen</button>}
          </div>
        )}
        {board && items.length > 0 && (
          <DashGrid items={items} cells={cells} editing={editing && !locked} onChange={setItems} onRemove={removeWidget}
            label={(id) => WIDGET[id]?.label || id} min={minOf} small={isKpi} zoomed={zoom && !zoom.closing ? zoom.id : null} />
        )}
      </div>

      {zoom && !editing && widgetOn(zoom.id) && items.some((w) => w.id === zoom.id) && (
        <ZoomLayer key={zoom.id} id={zoom.id} label={WIDGET[zoom.id].label} closing={zoom.closing} onClose={closeZoom} onClosed={endZoom}>
          {widgets[zoom.id]('l') || <div className="card empty">{WIDGET[zoom.id].label} erscheint, sobald es Daten dafür gibt.</div>}
        </ZoomLayer>
      )}
      {share && (
        <ShareDialog onClose={() => setShare(null)} onSaved={() => loadBoards()} onLeft={leftBoard}
          what={{
            base: '/api/dashboard/boards', leave: '/api/dashboard/shared', id: share.sharedId || share.id, title: share.label, owner: share.owner, noun: 'Dashboard',
            before: async () => { if (!share.rev) await store(boards); },
            note: 'Geteilt wird nur, welche Module wo liegen. Jeder sieht darauf die Module, die sein Konto öffnen darf, bei Finanzen, Essen, Notizen und Ähnlichem mit seinen eigenen Daten. Wer etwas ändert, ändert es für alle. Löschen und für weitere Personen freigeben kannst es nur du.',
            rights: share.edit ? 'Mit „Anpassen“ kannst du es ändern, das gilt dann für alle.' : `Ändern kann es nur ${share.owner?.name}.`,
            guest: 'Du siehst darauf die Module, die dein Konto öffnen darf, bei Finanzen, Essen, Notizen und Ähnlichem mit deinen eigenen Daten. Möchtest du es nur für dich anders haben, leg dir eine Kopie an.',
          }}>
          <button type="button" className="btn" onClick={() => copyBoard(share)} disabled={copying}><Copy size={15} /> Kopie anlegen</button>
        </ShareDialog>
      )}
      {adding && board && <AddCardModal board={board} render={(id) => widgets[id]('s')} onAdd={addWidget} onClose={() => setAdding(false)} />}
    </div>
  );
}

