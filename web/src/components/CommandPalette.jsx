import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, CornerDownLeft, ArrowUp, ArrowDown, X } from 'lucide-react';
import { api } from '../api.js';
import { TYPE_META } from './Related.jsx';
import { moduleOn, urlOn } from '../modules.js';
import { isAdmin } from '../access.js';
import { mayLeave, useFocusInside, useLayer } from '../leave.js';
import { LoadError, useDialogExit } from './ui.jsx';

const PAGES = [
  ['Dashboard', '/'], ['Planer', '/planner'], ['Planer: Monat', '/planner/month'], ['Aufgaben', '/planner/tasks'], ['Neue Aufgabe', '/planner?add=1'], ['Essen: Wochenplan', '/food'], ['Rezepte', '/food/recipes'], ['Rezept aus Link', '/food/recipes?import=1'], ['Einkaufsliste', '/food/list'], ['Wunschliste', '/wishlist'], ['Zeichnen', '/draw'], ['Wunsch aus Link', '/wishlist?add=1'], ['Proxmox', '/proxmox'], ['Dienste', '/services'], ['Fotos', '/photos'], ['Filme & Serien', '/media'], ['Spiele', '/games'], ['Steam-Bibliothek', '/games?import=1'], ['Finanzen', '/finance'], ['Ausgaben', '/finance/transactions'], ['Reisen', '/travel'], ['Tagebuch', '/journal'], ['Tagebuch: Heute', '/journal/today'], ['Serverschrank', '/rack'],
  ['Dokumente', '/docs'], ['Briefe', '/docs/briefe'], ['Brief scannen', '/docs/briefe?scan=1'], ['Netzwerk', '/network'], ['Neu im Netz', '/network?tab=new'], ['Inventar', '/inventory'], ['Dateien', '/files'], ['Einstellungen', '/settings'],
  ['Sicherheit & Zwei-Faktor', '/settings/security'], ['Proxmox-Verbindung', '/settings/proxmox'], ['Home Assistant', '/settings/homeassistant'], ['Immich', '/settings/immich'], ['TMDB & IMDb', '/settings/media'], ['IGDB & Steam', '/settings/games'], ['Meldungen', '/settings/alerts'], ['Benachrichtigungsgruppen', '/settings/alerts#gruppen'], ['E-Mail (SMTP)', '/settings/email'], ['Push (ntfy)', '/settings/push'], ['Backup', '/settings/backup'], ['Module ein- und ausschalten', '/settings/modules'], ['Benutzer & Rechte', '/settings/users'],
];
// pages of the settings that belong to a module
const SETTINGS_OF = { '/settings/proxmox': 'proxmox', '/settings/immich': 'photos', '/settings/media': 'media', '/settings/games': 'games' };
const ADMIN_PAGES = new Set(['proxmox', 'homeassistant', 'immich', 'backup', 'modules', 'users', 'updates'].map((id) => `/settings/${id}`));
const pageOn = (url) => (isAdmin() || !ADMIN_PAGES.has(url)) && urlOn(url) && (!SETTINGS_OF[url] || moduleOn(SETTINGS_OF[url]));

function highlight(text, q) {
  if (!q || !text) return text;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

export default function CommandPalette({ onClose }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [again, setAgain] = useState(0);
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const listRef = useRef();
  const bgRef = useRef(null);
  useDialogExit(bgRef, '.cmdk');
  useLayer(onClose);
  useFocusInside(bgRef);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setResults([]); setError(null); setLoading(false); return undefined; }
    setLoading(true);
    let alive = true;
    const t = setTimeout(() => {
      api.get(`/api/search?q=${encodeURIComponent(term)}`)
        .then((r) => { if (alive) { setResults(r); setError(null); setActive(0); } })
        .catch((e) => { if (alive) { setResults([]); setError(e); } })
        .finally(() => alive && setLoading(false));
    }, 160);
    return () => { alive = false; clearTimeout(t); };
  }, [q, again]);

  // flat list for the keyboard, grouped for display; pages first
  const items = useMemo(() => {
    const term = q.trim().toLowerCase();
    const pages = PAGES.filter(([l, url]) => pageOn(url) && (!term || l.toLowerCase().includes(term))).slice(0, term ? 3 : 10)
      .map(([title, url]) => ({ type: 'page', id: title, title, sub: 'Seite öffnen', url }));
    return [...pages, ...results];
  }, [q, results]);
  const groups = useMemo(() => {
    const out = [];
    items.forEach((it, i) => {
      const g = it.type === 'page' ? 'Seiten' : TYPE_META[it.type]?.group || 'Weitere';
      let grp = out.find((x) => x.name === g);
      if (!grp) out.push(grp = { name: g, items: [] });
      grp.items.push({ ...it, index: i });
    });
    return out;
  }, [items]);

  const go = (it) => {
    if (!it || !mayLeave()) return;
    onClose();
    navigate(it.url);
  };

  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); go(items[active]); }
  };

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const term = q.trim();
  return (
    <div ref={bgRef} className="cmdk-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Suche">
        <div className="cmdk-input">
          <Search size={18} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
            placeholder="VMs, Dienste, IPs, Dokumente, Dateien, Geräte suchen…" aria-label="Suchbegriff" />
          {loading ? <div className="spinner sm" /> : q && <button className="btn sm icon ghost" onClick={() => setQ('')} aria-label="Leeren"><X size={15} /></button>}
          <kbd>Esc</kbd>
        </div>
        <div className="cmdk-list" ref={listRef}>
          {groups.map((g) => (
            <div key={g.name} className="cmdk-group">
              <div className="cmdk-group-name">{g.name}</div>
              {g.items.map((it) => {
                const Icon = it.type === 'page' ? CornerDownLeft : TYPE_META[it.type]?.icon || Search;
                return (
                  <button key={`${it.type}:${it.id}`} data-index={it.index} className={`cmdk-item ${it.index === active ? 'on' : ''}`}
                    onMouseMove={() => setActive(it.index)} onClick={() => go(it)}>
                    <span className="cmdk-ic"><Icon size={15} /></span>
                    <span className="cmdk-main">
                      <strong>{highlight(it.title, term)}</strong>
                      <small>{it.snippet ? highlight(it.snippet, term.split(/\s+/)[0]) : highlight(it.sub, term)}</small>
                    </span>
                    {it.status && <span className={`dot ${it.status}`} />}
                  </button>
                );
              })}
            </div>
          ))}
          {error && <LoadError error={error} onRetry={() => setAgain((n) => n + 1)} />}
          {term.length >= 2 && !loading && !error && !results.length && (
            <div className="cmdk-empty">Nichts gefunden für „{term}“.</div>
          )}
        </div>
        <div className="cmdk-foot">
          <span><ArrowUp size={12} /><ArrowDown size={12} /> auswählen</span>
          <span><CornerDownLeft size={12} /> öffnen</span>
          <span className="spacer" />
          <span>Suche öffnen mit <kbd>Strg</kbd> <kbd>K</kbd></span>
        </div>
      </div>
    </div>
  );
}
