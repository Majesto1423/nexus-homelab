import { useSyncExternalStore } from 'react';
import {
  CalendarCheck, Wallet, CookingPot, Gift, Plane, NotebookPen, Images, Clapperboard, Gamepad2, Music, Brush,
  Cpu, Globe, Network, Server, Package, FileText, FolderOpen, House, Mail,
} from 'lucide-react';
import { api } from './api.js';
import { can, onUser } from './access.js';

// `id` is also the first part of the address; keep the ids in sync with server/src/modules.js. `needs`: what it takes
// besides Nexus. `shared`: the same for everybody; in all other modules each account has its own data.
export const MODULES = [
  { id: 'planner', shared: true, section: 'Übersicht', label: 'Planer', icon: CalendarCheck, text: 'Aufgaben, Termine, Müllabfuhr und Erinnerungen' },
  { id: 'finance', section: 'Alltag', label: 'Finanzen', icon: Wallet, text: 'Ausgaben mit Kategorien' },
  { id: 'food', section: 'Alltag', label: 'Essen', icon: CookingPot, text: 'Wochenplan, Rezepte und Einkaufsliste' },
  { id: 'wishlist', section: 'Alltag', label: 'Wunschliste', icon: Gift, text: 'Wünsche mit täglicher Preisprüfung' },
  { id: 'travel', section: 'Alltag', label: 'Reisen', icon: Plane, text: 'Reiseplanung, Buchungen und Packlisten' },
  { id: 'journal', section: 'Alltag', label: 'Tagebuch', icon: NotebookPen, text: 'Tägliche Einträge mit Stimmung, Arbeit und Essen' },
  { id: 'photos', shared: true, section: 'Medien', label: 'Fotos', icon: Images, text: 'Bilder und Diashow aus Immich', needs: 'Immich-Server' },
  { id: 'media', section: 'Medien', label: 'Filme & Serien', icon: Clapperboard, text: 'Merkliste, Fortschritt und neue Folgen', needs: 'TMDB-Schlüssel (kostenlos)' },
  { id: 'games', section: 'Medien', label: 'Spiele', icon: Gamepad2, text: 'Spieleliste mit Steam-Abgleich', needs: 'IGDB-Schlüssel (kostenlos)' },
  { id: 'music', section: 'Medien', label: 'Musik', icon: Music, text: 'Spotify steuern und Songs bewerten', needs: 'Spotify-Konto' },
  { id: 'draw', section: 'Medien', label: 'Zeichnen', icon: Brush, text: 'Zeichnungen mit Ebenen' },
  { id: 'proxmox', shared: true, section: 'Homelab', label: 'Proxmox', icon: Cpu, text: 'Nodes, VMs und Container überwachen und steuern', needs: 'Proxmox VE' },
  { id: 'services', shared: true, section: 'Homelab', label: 'Dienste', icon: Globe, text: 'Links mit Verfügbarkeits-Check' },
  { id: 'network', shared: true, section: 'Homelab', label: 'Netzwerk', icon: Network, text: 'Geräte, IP-Adressen und Überwachung' },
  { id: 'rack', shared: true, section: 'Homelab', label: 'Serverschrank', icon: Server, text: 'Rack zeichnen und Ports belegen' },
  { id: 'inventory', shared: true, section: 'Homelab', label: 'Inventar', icon: Package, text: 'Geräte, Kaufpreise und Garantien' },
  { id: 'docs', shared: true, section: 'Ablage', label: 'Dokumente', icon: FileText, text: 'Dokumentation und gescannte Briefe' },
  { id: 'files', section: 'Ablage', label: 'Dateien', icon: FolderOpen, text: 'Dateiablage auf dem Server' },
];
// rights without a module of their own (EXTRA_AREAS in server/src/access.js)
export const EXTRA_AREAS = [
  { id: 'homeassistant', shared: true, section: 'Homelab', label: 'Home Assistant', icon: House, text: 'Werte und Schalter auf dem Dashboard' },
  { id: 'letters', section: 'Ablage', label: 'Briefe', icon: Mail, text: 'Gescannte Briefe unter Dokumente' },
];
const inSections = (...names) => MODULES.filter((m) => names.includes(m.section)).map((m) => m.id);
export const PRESETS = [
  { id: 'all', label: 'Alles', ids: MODULES.map((m) => m.id) },
  { id: 'homelab', label: 'Nur Homelab', ids: inSections('Homelab', 'Ablage') },
  { id: 'daily', label: 'Nur Alltag', ids: inSections('Übersicht', 'Alltag', 'Ablage') },
  { id: 'company', label: 'Unternehmen', ids: inSections('Übersicht', 'Homelab', 'Ablage') },
];
export const MODULE = Object.fromEntries(MODULES.map((m) => [m.id, m]));

// kept on the device, so switched-off tabs don't flash up while the page loads
const KEY = 'hl-modules-off';
const listeners = new Set();
let stored = [];
let disabled = new Set();
let off = new Set();
try { const list = JSON.parse(localStorage.getItem(KEY) || '[]'); if (Array.isArray(list)) stored = list; } catch {}

function refresh() {
  const next = [...new Set([...stored, ...[...MODULES, ...EXTRA_AREAS].map((m) => m.id).filter((id) => !can(id))])];
  if (next.length === off.size && next.every((id) => off.has(id))) return;
  off = new Set(next);
  listeners.forEach((fn) => fn());
}
function apply(r) {
  stored = r.off;
  disabled = new Set(r.disabled || r.off);
  try { localStorage.setItem(KEY, JSON.stringify(stored)); } catch {}
  refresh();
}
refresh();
onUser(refresh);

export const loadModules = () => api.get('/api/modules').then(apply).catch(() => {});
export const saveModules = (list) => api.put('/api/modules', { off: list }).then(apply);
export const isDisabled = (id) => disabled.has(id);

const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const useModulesOff = () => useSyncExternalStore(subscribe, () => off);

export const moduleOn = (id) => !off.has(id);

export function moduleOfUrl(url) {
  if (/^\/docs\/briefe(?:[/?#]|$)/.test(url || '')) return 'letters';
  const id = /^\/([a-z]+)(?:[/?#]|$)/.exec(url || '')?.[1];
  return id && MODULE[id] ? id : null;
}
export const urlOn = (url) => !off.has(moduleOfUrl(url));
