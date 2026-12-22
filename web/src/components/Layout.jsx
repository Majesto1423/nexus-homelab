import { Component, Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  LayoutDashboard, Settings, LogOut, Sun, Moon, Menu, PanelLeftClose, PanelLeftOpen, Search, ChevronDown,
} from 'lucide-react';
import { api } from '../api.js';
import { PageSkeleton, toast, ToastHost } from './ui.jsx';
import { usePageEnter } from '../motion.jsx';
import CommandPalette from './CommandPalette.jsx';
import NexusLogo from './NexusLogo.jsx';
import { saveNow } from '../autosave.js';
import { mayLeave, notePlace } from '../leave.js';
import { sendTicks } from '../ticks.js';
import { EXTRA_AREAS, MODULE, MODULES, loadModules, moduleOfUrl, useModulesOff } from '../modules.js';
import { can, canEdit, isAdmin } from '../access.js';
import { effectiveTheme, setMode, syncAppearance } from '../theme.js';

const MiniPlayer = lazy(() => import('./MiniPlayer.jsx'));

// sidebar categories; each one can be folded away (remembered per device). The tabs come from modules.js
const tabs = (section) => MODULES.filter((m) => m.section === section).map((m) => ({ id: m.id, to: `/${m.id}`, label: m.label, icon: m.icon }));
const NAV = [
  { section: 'Übersicht', items: [{ to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true }, ...tabs('Übersicht')] },
  ...['Alltag', 'Medien', 'Homelab', 'Ablage'].map((section) => ({ section, items: tabs(section) })),
  { section: 'System', items: [{ to: '/settings', label: 'Einstellungen', icon: Settings }] },
];
const isActive = (item, path) => (item.end ? path === item.to : path === item.to || path.startsWith(`${item.to}/`));

// Keeps a crash to the part it happens in: a page says so, a `silent` extra is left out
class PageBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidUpdate(prev) {
    if (prev.path !== this.props.path && this.state.error) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.silent) return null;
    return (
      <div className="card empty">
        <div>Diese Seite konnte nicht angezeigt werden.</div>
        <div className="faint mono" style={{ fontSize: 12, marginTop: 6 }}>{String(this.state.error.message || this.state.error)}</div>
        <button className="btn sm" style={{ marginTop: 12 }} onClick={() => this.setState({ error: null })}>Erneut versuchen</button>
      </div>
    );
  }
}

const stop = (e) => { e.preventDefault(); e.stopPropagation(); };

// shown in place of a page whose module is off (old link, bookmark, shortcut of the Android app)
function ModuleOff({ id }) {
  const m = MODULE[id] || EXTRA_AREAS.find((x) => x.id === id);
  if (!can(id)) {
    return (
      <div className="card empty">
        <m.icon size={28} />
        <div>Du hast keinen Zugriff auf „{m.label}“.</div>
        <div className="faint" style={{ marginTop: 6 }}>Ein Admin kann ihn dir unter Einstellungen → Benutzer geben.</div>
      </div>
    );
  }
  return (
    <div className="card empty">
      <m.icon size={28} />
      <div>Das Modul „{m.label}“ ist ausgeschaltet.</div>
      {isAdmin() && <Link className="btn sm" style={{ marginTop: 12 }} to="/settings/modules">Module verwalten</Link>}
    </div>
  );
}

export function useTheme() {
  const [theme, setTheme] = useState(effectiveTheme);
  useEffect(() => {
    const sync = () => setTheme(effectiveTheme());
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    window.addEventListener('hl:theme', sync);
    mq.addEventListener('change', sync);
    return () => { window.removeEventListener('hl:theme', sync); mq.removeEventListener('change', sync); };
  }, []);
  const toggle = () => setMode(effectiveTheme() === 'dark' ? 'light' : 'dark');
  return [theme, toggle];
}

export default function Layout({ user, onLogout }) {
  const [theme, toggleTheme] = useTheme();
  useEffect(() => { syncAppearance(); loadModules(); }, []);
  const off = useModulesOff();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('hl-sidebar') === 'collapsed'; } catch { return false; } });
  const location = useLocation();
  const pageModule = moduleOfUrl(location.pathname);
  const mainRef = useRef(null);
  usePageEnter(mainRef, location.pathname.split('/')[1]);
  const fullBleed = !off.has(pageModule) && (/^\/services\/\d+\/view/.test(location.pathname) || /^\/draw\/\d+/.test(location.pathname));
  const wide = location.pathname === '/';
  const immersive = location.pathname.startsWith('/music') && !off.has(pageModule);
  // only looking is allowed: the buttons that change something are hidden (styles.css). Playing music changes nothing here
  const readonly = pageModule && pageModule !== 'music' && !off.has(pageModule) && !canEdit(pageModule);
  const [searching, setSearching] = useState(false);
  const [folded, setFolded] = useState(() => { try { return JSON.parse(localStorage.getItem('hl-nav-folded') || '[]'); } catch { return []; } });
  const toggleSection = (name) => setFolded((f) => {
    const next = f.includes(name) ? f.filter((x) => x !== name) : [...f, name];
    try { localStorage.setItem('hl-nav-folded', JSON.stringify(next)); } catch {}
    return next;
  });

  // Ctrl+K / Cmd+K anywhere, or "/" outside of text fields
  useEffect(() => {
    const onKey = (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(notePlace, [location]);

  const toggleCollapsed = () => setCollapsed((c) => {
    try { localStorage.setItem('hl-sidebar', c ? 'open' : 'collapsed'); } catch {}
    // charts and the map measure their container; let them pick up the new width
    setTimeout(() => window.dispatchEvent(new Event('resize')), 220);
    return !c;
  });

  const logout = async () => {
    if (!mayLeave()) return;
    await Promise.all([saveNow(), sendTicks()]);
    try {
      await api.post('/api/auth/logout');
    } catch (e) { toast(`Du bist noch angemeldet: ${e.message}`, true); return; }
    onLogout();
  };

  return (
    <div className="app">
      <aside className={`sidebar ${open ? 'open' : ''} ${collapsed ? 'collapsed' : ''}`}>
        <div className="brand">
          <div className="brand-logo"><NexusLogo size={19} /></div>
          <span className="brand-name">Nexus</span>
          <button className="collapse-btn" onClick={toggleCollapsed} title={collapsed ? 'Seitenleiste ausklappen' : 'Seitenleiste einklappen'}>
            {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
        </div>
        <button className="nav-search" onClick={() => setSearching(true)} title="Suchen (Strg+K)">
          <Search size={16} /> <span className="nav-label">Suchen…</span> <kbd className="nav-label">Strg K</kbd>
        </button>
        <nav className="nav">
          {NAV.map((group) => {
            // a folded category still shows the page you are on; the icon-only sidebar shows everything
            const isFolded = !collapsed && folded.includes(group.section);
            const shown = group.items
              // somebody who may see the letters but not the documentation still gets there
              .map((item) => (item.id === 'docs' && off.has('docs') && !off.has('letters') ? { id: 'letters', to: '/docs/briefe', label: 'Briefe', icon: item.icon } : item))
              .filter((item) => !off.has(item.id));
            if (!shown.length) return null;
            const items = isFolded ? shown.filter((item) => isActive(item, location.pathname)) : shown;
            return (
              <div key={group.section} className={`nav-group ${isFolded ? 'folded' : ''}`}>
                <button type="button" className="nav-section" onClick={() => toggleSection(group.section)} aria-expanded={!isFolded}
                  title={collapsed ? undefined : isFolded ? `${group.section} ausklappen` : `${group.section} einklappen`}>
                  <span>{group.section}</span>
                  <ChevronDown size={13} className="nav-fold" />
                </button>
                {items.map((item) => (
                  <NavLink key={item.to} to={item.to} end={item.end} title={collapsed ? item.label : undefined}>
                    <item.icon size={18} /> <span className="nav-label">{item.label}</span>
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          <span className="user" title={user.username}>{user.username}</span>
          <button onClick={toggleTheme} title={theme === 'dark' ? 'Helles Design' : 'Dunkles Design'}>
            {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
          </button>
          <button onClick={logout} title="Abmelden"><LogOut size={17} /></button>
        </div>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <div className="main">
        <div className="topbar">
          <button className="btn icon ghost" onClick={() => setOpen(true)} aria-label="Menü"><Menu size={20} /></button>
          <strong>Nexus</strong>
          <span className="spacer" />
          <button className="btn icon ghost" onClick={() => setSearching(true)} aria-label="Suchen"><Search size={19} /></button>
        </div>
        <main ref={mainRef} className={`content ${fullBleed ? 'full' : ''} ${wide ? 'wide' : ''} ${immersive ? 'immersive' : ''} ${readonly ? 'readonly' : ''} ${isAdmin() ? '' : 'member'}`}
          onDragStartCapture={readonly ? stop : undefined} onDropCapture={readonly ? stop : undefined}>
          {readonly && !fullBleed && <p className="readonly-note">Du kannst hier alles ansehen, aber nichts ändern.</p>}
          <PageBoundary path={location.pathname}>
            {off.has(pageModule) ? <ModuleOff id={pageModule} />
              : <Suspense fallback={<PageSkeleton />}><Outlet context={{ user }} /></Suspense>}
          </PageBoundary>
        </main>
        {!fullBleed && !off.has('music') && <PageBoundary path={location.pathname} silent><Suspense fallback={null}><MiniPlayer /></Suspense></PageBoundary>}
      </div>
      <ToastHost />
      {searching && <CommandPalette onClose={() => setSearching(false)} />}
    </div>
  );
}
