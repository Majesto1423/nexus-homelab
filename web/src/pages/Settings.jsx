import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, Bell, BellRing, Check, ChevronRight, Clapperboard, Cpu, DatabaseBackup, Download, House, RefreshCw, Images, KeyRound, Mail,
  Monitor, Moon, Music, Palette, Search, ShieldCheck, Shuffle, Star, Sun, Copy, ExternalLink, LogIn, Unplug, CalendarCheck, Plane, Smartphone,
  Gamepad2, Library, LayoutGrid, Server, BookOpen, ChevronDown, CircleAlert, Undo2, Users, Router, Plus, Trash2,
} from 'lucide-react';
import { api } from '../api.js';
import { counted } from '../format.js';
import { isAdmin } from '../access.js';
import UserSettings from '../components/UserSettings.jsx';
import NotifyGroups from '../components/NotifyGroups.jsx';
import { SOURCE_URL } from '../source.js';
import { MODULES, isDisabled, moduleOn, saveModules, useModulesOff } from '../modules.js';
import { copyText, Field, LoadError, PageSkeleton, Skeleton, toast, useLoad } from '../components/ui.jsx';
import { TwoFactorSection, SessionsSection } from '../components/SecuritySettings.jsx';
import { DESIGNS, getDesign, getMode, setMode, effectiveTheme, getCustom, setCustom, chooseDesign, isCustomized, isLocalOnly, setLocalOnly, SWATCHES, validHex, contrast, onColor, fitContrast, autoDark } from '../theme.js';

// long random topic: on the public ntfy.sh server the topic name is the only protection
function randomTopic() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return 'nexus-' + Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

/* ---------- building blocks ---------- */

// anchor id of a card, also used by the section bar and the deep search on the overview
function slug(text) {
  return String(text).toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// one section of a settings page: title, state and explanation on the left (above on narrow screens),
// the controls on a panel to the right. `nav` is the short label in the index and the section chips (defaults to the title).
function SetCard({ title, nav, status, description, children, actions }) {
  const label = typeof (nav || title) === 'string' ? (nav || title) : null;
  return (
    <section className="set-sec" id={label ? slug(label) : undefined} data-nav={label || undefined}>
      {(title || description) && (
        <header className="set-sec-head">
          {title && <h2>{title}</h2>}
          {status && <div className="set-sec-status">{status}</div>}
          {description && <p>{description}</p>}
        </header>
      )}
      {(children || actions) && (
        <div className="set-panel">
          {children && <div className="set-panel-body">{children}</div>}
          {actions && <footer className="set-panel-foot">{actions}</footer>}
        </div>
      )}
    </section>
  );
}

// for SecuritySettings.jsx, which renders its content through a Section component
const SECTION_NAV = { 'Zwei-Faktor-Anmeldung': 'Zwei-Faktor', 'Sitzungen und Anmeldungen': 'Sitzungen' };
function Section({ icon, title, description, children }) {
  return <SetCard icon={icon} title={title} nav={SECTION_NAV[title]} description={description}><div className="stack">{children}</div></SetCard>;
}

// setup instructions; open until the thing is set up, then folded away
function Guide({ open, children, label = 'Anleitung' }) {
  const count = Array.isArray(children) ? children.filter(Boolean).length : 1;
  return (
    <details className="set-guide" open={open}>
      <summary><BookOpen size={15} /><span>{label}</span><small>{count} {count === 1 ? 'Schritt' : 'Schritte'}</small><ChevronDown size={16} className="set-guide-chev" /></summary>
      <ol className="set-steps">{children}</ol>
    </details>
  );
}

// small label between groups of rows inside one card
function RowsHead({ children }) {
  return <div className="set-rows-head">{children}</div>;
}

function Toggle({ checked, onChange, disabled, label }) {
  return (
    <button type="button" role="switch" aria-checked={!!checked} aria-label={label} disabled={disabled}
      className={`set-switch ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}>
      <i />
    </button>
  );
}

// a row with title/description on the left and a control on the right
function SetRow({ title, description, children, onClick }) {
  const body = (
    <>
      <span className="set-row-text">
        <strong>{title}</strong>
        {description && <small>{description}</small>}
      </span>
      <span className="set-row-control">{children}</span>
    </>
  );
  return onClick ? <div className="set-row clickable" onClick={(e) => !e.target.closest('a') && onClick()}>{body}</div> : <div className="set-row">{body}</div>;
}

function ToggleRow({ title, description, value, onChange, disabled, label }) {
  return (
    <SetRow title={title} description={description} onClick={disabled ? undefined : () => onChange(!value)}>
      <span onClick={(e) => e.stopPropagation()}><Toggle checked={value} onChange={onChange} disabled={disabled} label={label || title} /></span>
    </SetRow>
  );
}

function NumberRow({ title, description, value, onChange, unit, min, max }) {
  return (
    <SetRow title={title} description={description}>
      <span className="set-number">
        <input type="number" step={1} min={min} max={max} value={value ?? ''} aria-label={title}
          onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
        {unit && <span className="faint">{unit}</span>}
      </span>
    </SetRow>
  );
}

function Result({ value }) {
  if (!value) return null;
  return <div className={value.ok ? 'ok-box' : 'error-box'}>{value.text}</div>;
}

// the portal's own address for the Spotify login; Spotify only accepts it over https
const spotifyCallback = () => `${window.location.origin}/api/spotify/callback`;

function SpotifyAccount({ saved, onChanged }) {
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState('');
  const [res, setRes] = useState(null);
  const sp = saved.spotify;
  const ready = Boolean(sp.clientId && sp.hasSecret);
  const missing = isAdmin() ? 'Speichere zuerst oben Client-ID und Client-Secret.' : 'Ein Admin muss zuerst die Spotify-App eintragen. Dein Spotify-Konto muss dort außerdem unter „User Management“ freigeschaltet sein.';
  // with the portal's own callback address Spotify sends the browser straight back, no copying needed
  const direct = sp.redirectUri === spotifyCallback();
  const [params, setParams] = useSearchParams();

  // back from Spotify (see /api/spotify/callback)
  useEffect(() => {
    if (params.get('spotify') === 'ok') setRes({ ok: true, text: `Verbunden als ${params.get('name') || 'dein Konto'}. Unter „Musik“ geht es los.` });
    else if (params.get('spotify_error')) setRes({ ok: false, text: params.get('spotify_error') });
    else return;
    setParams((p) => { p.delete('spotify'); p.delete('name'); p.delete('spotify_error'); return p; }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = async () => {
    setBusy('login'); setRes(null);
    try {
      const { url } = await api.get('/api/spotify/login');
      if (direct) { window.location.assign(url); return; }
      window.open(url, '_blank', 'noopener');
    } catch (e) { setRes({ ok: false, text: e.message }); } finally { setBusy(''); }
  };
  const connect = async () => {
    setBusy('connect'); setRes(null);
    try {
      const r = await api.post('/api/spotify/connect', { url: pasted });
      setPasted('');
      setRes({ ok: true, text: `Verbunden als ${r.user?.name}. Unter „Musik“ geht es los.` });
      onChanged();
    } catch (e) { setRes({ ok: false, text: e.message }); } finally { setBusy(''); }
  };
  const disconnect = async () => {
    if (!window.confirm('Spotify-Verbindung trennen? Deine Bewertungen bleiben erhalten.')) return;
    setBusy('disconnect');
    try { await api.post('/api/spotify/disconnect'); onChanged(); setRes(null); } catch (e) { toast(e.message, true); } finally { setBusy(''); }
  };

  if (sp.connected) {
    return (
      <SetCard title="Konto" nav="Konto" status={<Pill info={{ tone: 'ok', text: 'Verbunden' }} />}>
        <div className="set-rows">
          <SetRow title={sp.user?.name || 'Verbunden'} description="Dieses Spotify-Konto ist mit Nexus verbunden.">
            <span className="row" style={{ gap: 6 }}>
              <Link className="btn sm" to="/music"><Music size={14} /> Zur Musik</Link>
              <button className="btn sm ghost" onClick={disconnect} disabled={!!busy}><Unplug size={14} /> Trennen</button>
            </span>
          </SetRow>
        </div>
        <Result value={res} />
      </SetCard>
    );
  }
  if (direct) {
    return (
      <SetCard title="Konto verbinden" nav="Konto"
        description={ready
          ? 'Einmalig nötig. Spotify fragt nach deiner Zustimmung und schickt dich danach hierher zurück. Nexus bleibt angemeldet und erneuert den Zugang selbst.'
          : missing}>
        <button className="btn primary" onClick={login} disabled={!ready || !!busy}><LogIn size={15} /> {busy === 'login' ? 'Weiter zu Spotify…' : 'Bei Spotify anmelden'}</button>
        <Result value={res} />
      </SetCard>
    );
  }
  return (
    <SetCard title="Konto verbinden" nav="Konto"
      description={ready
        ? 'Einmalig nötig. Danach bleibt Nexus angemeldet und erneuert den Zugang selbst.'
        : missing}>
      <ol className="set-steps">
        <li>
          <span>Auf <b>Bei Spotify anmelden</b> klicken und den Zugriff erlauben.</span>
          <button className="btn primary sm" onClick={login} disabled={!ready || !!busy}><LogIn size={14} /> Bei Spotify anmelden</button>
        </li>
        <li><span>Danach öffnet sich eine Fehlerseite („Diese Seite ist nicht erreichbar“). Das ist normal. Kopiere die komplette Adresse aus der Adresszeile. Sie beginnt mit <code>{sp.redirectUri}?code=</code></span></li>
        <li>
          <span>Hier einfügen und verbinden:</span>
          <div className="row" style={{ gap: 6, flexWrap: 'nowrap', width: '100%' }}>
            <input className="mono" value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder={`${sp.redirectUri}?code=…`} style={{ flex: 1, minWidth: 0 }}
              onKeyDown={(e) => e.key === 'Enter' && pasted && connect()} aria-label="Adresse nach der Anmeldung" />
            <button className="btn primary" onClick={connect} disabled={!ready || !pasted.trim() || !!busy}>{busy === 'connect' ? 'Verbinde…' : 'Verbinden'}</button>
          </div>
        </li>
      </ol>
      <Result value={res} />
    </SetCard>
  );
}

/* ---------- Planer ---------- */

const hourOptions = Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>);

const LAYER_TAB = { food: ['food'], trips: ['travel'], warranty: ['inventory'], maintenance: ['services', 'proxmox'] };
const layerOn = (k) => !LAYER_TAB[k] || LAYER_TAB[k].some(moduleOn);

function PlannerSettings() {
  const { data: p, error, reload, setData: setP } = useLoad('planner', (signal) => api.get('/api/planner/settings', signal));
  const { data: types, error: noTypes, reload: loadTypes } = useLoad('waste types', (signal) => api.get('/api/planner/waste/types', signal));
  const [busy, setBusy] = useState('');
  const [res, setRes] = useState(null);
  const [streetQ, setStreetQ] = useState('');
  const [streets, setStreets] = useState(null);
  const [cityQ, setCityQ] = useState('');
  const [cities, setCities] = useState(null);
  const [preview, setPreview] = useState(null);

  // street search, debounced
  useEffect(() => {
    if (!p || streetQ.trim().length < 2) { setStreets(null); return undefined; }
    const stop = new AbortController();
    const t = setTimeout(() => api.get(`/api/planner/waste/streets?q=${encodeURIComponent(streetQ.trim())}`, stop.signal).then(setStreets).catch((e) => setRes({ ok: false, text: e.message })), 250);
    return () => { clearTimeout(t); stop.abort(); };
  }, [streetQ, p?.waste.city_id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (cityQ.trim().length < 2) { setCities(null); return undefined; }
    const stop = new AbortController();
    const t = setTimeout(() => api.get(`/api/planner/waste/cities?q=${encodeURIComponent(cityQ.trim())}`, stop.signal).then(setCities).catch((e) => setRes({ ok: false, text: e.message })), 250);
    return () => { clearTimeout(t); stop.abort(); };
  }, [cityQ]);

  if (!p) return <PageSkeleton error={error} onRetry={() => { reload(); loadTypes(); }} />;

  const save = async (patch, key = 'save', ok) => {
    setBusy(key);
    try {
      const next = await api.put('/api/planner/settings', patch);
      setP(next);
      if (ok) setRes({ ok: true, text: ok });
      return next;
    } catch (e) { toast(e.message, true); return null; } finally { setBusy(''); }
  };
  const setIcs = (body) => api.post('/api/planner/ics/token', body).then(setP).catch((e) => toast(e.message, true));
  const ws = p.wasteState || {};
  const icsUrl = p.ics ? `${window.location.origin}${p.ics}` : '';
  const pickStreet = async (s) => {
    setStreetQ(''); setStreets(null);
    const next = await save({ waste: { city_id: p.waste.city_id, street_id: s.id } }, 'street');
    if (next) {
      loadTypes();
      setRes(next.wasteState?.error ? { ok: false, text: next.wasteState.error } : { ok: true, text: `${s.name}: ${next.wasteState?.count ?? 0} Abholtermine geladen.` });
    }
  };
  const pickCity = async (c) => {
    setCityQ(''); setCities(null);
    const next = await save({ waste: { city_id: c.id, street_id: '' } }, 'city');
    if (next) { loadTypes(); setRes({ ok: true, text: c.has_streets ? `${c.name} gewählt – jetzt die Straße suchen.` : `${c.name}: ${next.wasteState?.count ?? 0} Abholtermine geladen.` }); }
  };

  return (
    <>
      <SetCard title="Kalender-Ebenen" nav="Ebenen" description="Was der Planer zusätzlich zu deinen Aufgaben und Terminen anzeigt.">
        <div className="set-rows">
          {Object.entries(p.layerNames).filter(([k]) => layerOn(k)).map(([k, label]) => (
            <ToggleRow key={k} title={label} value={!!p.layers[k]} onChange={(v) => save({ layers: { [k]: v } })}
              description={{
                holidays: 'Gesetzliche Feiertage deines Bundeslands', waste: 'Abholtermine deiner Straße (siehe unten)',
                warranty: 'Wann die Garantie im Inventar endet', trips: 'Reisen und Buchungen (Flüge, Check-in …)', maintenance: 'Wartungsfenster der Dienste (nur Woche und Monat)',
              }[k]} />
          ))}
          {isAdmin() && <SetRow title="Bundesland" description="Für die Feiertage, gilt für alle Benutzer">
            <select value={p.state} onChange={(e) => save({ state: e.target.value })} style={{ width: 'auto' }} aria-label="Bundesland">
              {Object.entries(p.states).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
            </select>
          </SetRow>}
        </div>
      </SetCard>

      <SetCard title="Müllabfuhr" description="Abholtermine über die MyMuell-App-Schnittstelle (die Quelle, die auch die Home-Assistant-Integration „Waste Collection Schedule“ nutzt). Wird zweimal täglich aktualisiert.">
        <div className="set-rows">
          {!isAdmin() && <SetRow title="Abholort" description={[p.waste.street, p.waste.city].filter(Boolean).join(', ') || 'Noch nicht gewählt'}><span className="faint">stellt ein Admin ein</span></SetRow>}
          {isAdmin() && <>
          <SetRow title="Ort" description={p.waste.city || 'Nicht gewählt'}>
            <span style={{ position: 'relative', display: 'block', width: 220 }}>
              <input value={cityQ} onChange={(e) => setCityQ(e.target.value)} placeholder={p.waste.city ? 'Anderen Ort suchen' : 'Ort suchen'} aria-label="Ort suchen" />
              {cities && (
                <span className="pl-suggest">
                  {cities.map((c) => <button key={c.id} type="button" onClick={() => pickCity(c)}>{c.name}</button>)}
                  {!cities.length && <span className="faint">Nicht in MyMuell</span>}
                </span>
              )}
            </span>
          </SetRow>
          <SetRow title="Straße" description={p.waste.street || (p.waste.area_id ? 'Für diesen Ort nicht nötig' : 'Noch nicht gewählt')}>
            <span style={{ position: 'relative', display: 'block', width: 220 }}>
              <input value={streetQ} onChange={(e) => setStreetQ(e.target.value)} placeholder={busy === 'street' ? 'Lade Termine…' : 'Straße suchen'} disabled={!p.waste.city_id || busy === 'street'} aria-label="Straße suchen" />
              {streets && (
                <span className="pl-suggest">
                  {streets.map((s) => <button key={s.id} type="button" onClick={() => pickStreet(s)}>{s.name}</button>)}
                  {!streets.length && <span className="faint">Keine Straße gefunden</span>}
                </span>
              )}
            </span>
          </SetRow>
          {p.waste.area_id && (
            <SetRow title="Stand" description={ws.error ? `Fehler: ${ws.error}` : ws.at ? `${counted(ws.count, 'Termin', 'Termine')}${ws.last ? ` bis ${new Date(`${ws.last}T00:00:00`).toLocaleDateString('de-DE')}` : ''} · aktualisiert ${new Date(ws.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}` : 'Noch nicht geladen'}>
              <button className="btn sm" disabled={!!busy} onClick={async () => {
                setBusy('refresh');
                try { const r = await api.post('/api/planner/waste/refresh'); setP((x) => ({ ...x, wasteState: r.state })); setRes({ ok: true, text: `${r.count} Abholtermine geladen.` }); } catch (e) { setRes({ ok: false, text: e.message }); } finally { setBusy(''); }
              }}>{busy === 'refresh' ? 'Lade…' : 'Jetzt aktualisieren'}</button>
            </SetRow>
          )}
          {noTypes && <LoadError error={noTypes} onRetry={loadTypes} />}
          {types?.map((t) => (
            <ToggleRow key={t.type} title={<span className="row" style={{ gap: 8 }}><i className="pl-bin" style={{ background: t.color }} />{t.title}</span>} label={t.title} value={t.on}
              onChange={async (v) => { await save({ waste: { bins: { ...p.waste.bins, [t.type]: v } } }); loadTypes(); }} />
          ))}
          </>}
          <ToggleRow title="Erinnerung am Vorabend" description="„Müll rausstellen: Biotonne, Altpapier“ per Push/E-Mail" value={p.wasteReminder} onChange={(v) => save({ wasteReminder: v })} />
          {p.wasteReminder && (
            <SetRow title="Erinnerung ab" description="Uhrzeit am Vorabend">
              <select value={p.wasteHour} onChange={(e) => save({ wasteHour: Number(e.target.value) })} style={{ width: 'auto' }} aria-label="Uhrzeit">{hourOptions}</select>
            </SetRow>
          )}
        </div>
        <Result value={res} />
      </SetCard>

      <SetCard title="Tägliche Zusammenfassung" nav="Zusammenfassung" description={<>Morgens kommt eine Nachricht mit überfälligen und heutigen Aufgaben, Terminen, Müllabfuhr und Essensplan. Erinnerungen an einzelne Aufgaben stellst du an der Aufgabe selbst ein. Verschickt wird über die Kanäle unter <Link to="/settings/alerts">Meldungen</Link> (Push und/oder E-Mail).</>}>
        <div className="set-rows">
          <ToggleRow title="Zusammenfassung" value={p.summary} onChange={(v) => save({ summary: v })} />
          {p.summary && (
            <SetRow title="Uhrzeit" description="Kommt einmal am Tag, nur wenn etwas ansteht">
              <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                <select value={p.summaryHour} onChange={(e) => save({ summaryHour: Number(e.target.value) })} style={{ width: 'auto' }} aria-label="Uhrzeit">{hourOptions}</select>
                <button type="button" className="btn sm" onClick={() => api.get('/api/planner/summary/preview').then((r) => setPreview(r.text || 'Heute steht nichts an.')).catch((e) => toast(e.message, true))}>Vorschau</button>
                <button type="button" className="btn sm" onClick={() => api.post('/api/planner/summary/test').then(() => toast('Zusammenfassung verschickt')).catch((e) => toast(e.message, true))}>Test</button>
              </span>
            </SetRow>
          )}
        </div>
        {preview && <pre className="pl-preview">{preview}</pre>}
      </SetCard>

      <SetCard title="Kalender-Abo (ICS)" nav="Kalender-Abo" description="Aufgaben, Termine, Müllabfuhr, Essensplan und Reisen im Kalender deines Handys – nur lesend, aktualisiert sich stündlich. Feiertage und Wartungsfenster sind nicht enthalten.">
        {p.ics ? (
          <div className="stack" style={{ gap: 10 }}>
            <div className="row" style={{ gap: 6 }}>
              <input className="mono" readOnly value={icsUrl} onFocus={(e) => e.target.select()} aria-label="Abo-Adresse" style={{ flex: 1, minWidth: 0 }} />
              <button className="btn" onClick={() => copyText(icsUrl)}><Copy size={15} /> Kopieren</button>
            </div>
            <p className="hint">
              Android: in der App <b>ICSx⁵</b> (F-Droid/Play Store) „Abonnement hinzufügen“ und diese Adresse einfügen – das Handy ruft sie selbst ab, unterwegs über den VPN.
              Google Kalender im Browser kann sie nicht abonnieren, weil Google das Portal im Heimnetz nicht erreicht. Die Adresse ist der Schlüssel: nicht weitergeben.
            </p>
            <div className="row wrap" style={{ gap: 8 }}>
              <button className="btn sm" onClick={() => window.confirm('Neue Adresse erzeugen? Die alte funktioniert dann nicht mehr.') && setIcs({})}>Neue Adresse erzeugen</button>
              <button className="btn sm danger" onClick={() => window.confirm('Abo abschalten? Kalender mit dieser Adresse bekommen dann keine Termine mehr. Beim Wiedereinschalten entsteht eine neue Adresse.') && setIcs({ off: true })}>Abo abschalten</button>
            </div>
          </div>
        ) : (
          <button className="btn primary" onClick={() => setIcs({})}>Abo-Adresse erzeugen</button>
        )}
      </SetCard>
    </>
  );
}

/* ---------- Nexus Android app (only shown inside the app) ---------- */

const appBridge = () => (typeof window !== 'undefined' ? window.HomelabApp : null);
const IN_APP = !!appBridge();

function readApp() {
  try {
    const x = JSON.parse(appBridge().appSettings());
    return x && x.server ? x : null;
  } catch { return null; }
}

function lockTimeoutLabel(sec) {
  if (sec === 0) return 'Sofort';
  if (sec < 60) return `${sec} Sekunden`;
  if (sec < 3600) return sec === 60 ? '1 Minute' : `${sec / 60} Minuten`;
  return sec === 3600 ? '1 Stunde' : `${sec / 3600} Stunden`;
}

function AppSettings() {
  const app = appBridge();
  const supported = !!(app && app.appSettings);
  const [st, setSt] = useState(() => (supported ? readApp() : null));
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!supported) return undefined;
    // the app fires this once the lock prompt is done (confirmed or cancelled)
    const sync = () => { setSt(readApp()); setPending(false); };
    window.addEventListener('homelab-app-settings', sync);
    // a cancelled prompt on an old WebView might not report back: read again when the page is visible
    const onVis = () => document.visibilityState === 'visible' && sync();
    document.addEventListener('visibilitychange', onVis);
    return () => { window.removeEventListener('homelab-app-settings', sync); document.removeEventListener('visibilitychange', onVis); };
  }, [supported]);

  if (!app) {
    return <SetCard title="Nur in der App" description="Diese Einstellungen gibt es nur in der Nexus-App auf dem Handy." />;
  }
  if (!supported || !st) {
    return (
      <SetCard title="App aktualisieren"
        description={<>Diese Einstellungen gibt es ab Version 1.9.0 der Nexus-App. Das Update bietet die App beim nächsten Start an, die Datei liegt auch unter <Link to="/files/Gemeinsam">Dateien → Gemeinsam</Link>. Bis dahin findest du App-Sperre und Server auf der Startseite der App (Zurück-Taste).</>} />
    );
  }

  const toggleLock = (v) => {
    setPending(true);
    app.requestLock(v);
  };
  const canTimeout = !!app.requestLockTimeout && Array.isArray(st.lockTimeouts);
  const changeTimeout = (sec) => {
    setPending(true);
    app.requestLockTimeout(sec);
  };

  return (
    <>
      <SetCard title="App-Sperre" description={`Fragt beim Öffnen und ${canTimeout ? 'nach der eingestellten Zeit' : 'nach 1 Minute'} im Hintergrund nach Fingerabdruck, Gesicht oder PIN. Zum Ausschalten oder für eine längere Sperrzeit musst du dich einmal bestätigen.`}>
        <ToggleRow title="App-Sperre" description={st.lock ? 'An' : 'Aus'} value={st.lock} onChange={toggleLock} disabled={pending} />
        {st.lock && canTimeout && (
          <SetRow title="Sperren nach" description="So lange darf die App im Hintergrund sein, bevor sie wieder fragt">
            <select value={st.lockTimeout} onChange={(e) => changeTimeout(Number(e.target.value))} disabled={pending} aria-label="Sperren nach" style={{ width: 'auto' }}>
              {st.lockTimeouts.map((t) => <option key={t} value={t}>{lockTimeoutLabel(t)}</option>)}
            </select>
          </SetRow>
        )}
        {st.lock && !canTimeout && (
          <SetRow title="Sperren nach" description="Einstellbar ab App-Version 1.10.0 – das Update bietet die App beim nächsten Start an"><span className="badge">1 Minute</span></SetRow>
        )}
        {!st.deviceLock && (
          <div className="error-box">Auf diesem Handy ist keine Displaysperre eingerichtet. Solange bleibt die App auch mit eingeschalteter Sperre offen.</div>
        )}
      </SetCard>
      <SetCard title="Server" description="Mit diesem Nexus-Portal verbindet sich die App. Unterwegs zuerst das VPN aktivieren.">
        <SetRow title="Verbunden mit" description={<span className="mono">{st.server}</span>}>
          <button type="button" className="btn" onClick={() => app.requestServerChange()}>Ändern</button>
        </SetRow>
      </SetCard>
      <SetCard title="Über die App" nav="Version">
        <SetRow title="Version" description="Updates bietet die App von selbst an, sobald eine neue Version unter Dateien → Gemeinsam liegt. Dafür braucht das Konto das Recht, Dateien zu sehen.">
          <span className="badge">{st.version}</span>
        </SetRow>
      </SetCard>
    </>
  );
}

/* ---------- modules ---------- */

function ModuleSettings() {
  const off = useModulesOff();
  const [busy, setBusy] = useState(false);
  const save = async (list) => {
    setBusy(true);
    try { await saveModules(list); } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  const sections = [...new Set(MODULES.map((m) => m.section))];
  return (
    <>
      <p className="set-small">Ein ausgeschaltetes Modul verschwindet aus Seitenleiste, Suche, Dashboard und Einstellungen, und seine Prüfungen und Meldungen pausieren. Gelöscht wird nichts: Nach dem Einschalten ist alles wieder da.</p>
      {sections.map((name) => (
        <SetCard key={name} title={name}>
          <div className="set-rows">
            {MODULES.filter((m) => m.section === name).map((m) => (
              <ToggleRow key={m.id} label={m.label} title={<span className="row" style={{ gap: 8 }}><m.icon size={15} />{m.label}</span>} description={m.text} value={!isDisabled(m.id)} disabled={busy}
                onChange={(v) => save(v ? [...off].filter((id) => id !== m.id) : [...off, m.id])} />
            ))}
          </div>
        </SetCard>
      ))}
      {off.size > 0 && <div><button type="button" className="btn" disabled={busy} onClick={() => save([])}>Alle einschalten</button></div>}
    </>
  );
}

/* ---------- updates ---------- */

// update.sh in the folder of Nexus, for the finished image and for whoever builds Nexus themselves
const UPDATE_COMMAND = './update.sh';

function UpdateSettings({ info, onInfo }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn) => {
    setBusy(true); setError('');
    try { onInfo(await fn()); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const checked = info.checkedAt ? new Date(info.checkedAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : null;
  return (
    <>
      <SetCard title="Version" description="Nexus meldet neue Versionen nur. Installiert wird ein Update auf dem Server.">
        <div className="set-rows">
          <SetRow title="Installiert" description={info.latest ? `Version ${info.latest} ist verfügbar` : checked ? 'Das ist die neueste Version' : 'Noch nicht nach Updates gesucht'}>
            <span className="badge">{info.version}</span>
          </SetRow>
          <SetRow title="Zuletzt geprüft" description={checked || 'Noch nie'}>
            <button type="button" className="btn sm" disabled={busy} onClick={() => run(() => api.post('/api/updates/check'))}>{busy ? 'Prüfe…' : 'Jetzt prüfen'}</button>
          </SetRow>
          <ToggleRow title="Täglich nach Updates suchen" description="Liest einmal am Tag die Änderungsliste und die veröffentlichten Versionen von GitHub. Über dein Nexus wird dabei nichts übertragen, GitHub sieht nur deine öffentliche IP-Adresse."
            value={info.enabled} disabled={busy} onChange={(v) => run(() => api.put('/api/updates', { enabled: v }))} />
        </div>
        {error && <Result value={{ ok: false, text: error }} />}
      </SetCard>
      {info.latest && (
        <SetCard title="Installieren" description="Auf dem Server im Ordner von Nexus ausführen. Deine Daten bleiben erhalten, ein Backup vorher schadet trotzdem nicht."
          actions={<>
            <a className="btn ghost" href={`${info.url}#aktualisieren`} target="_blank" rel="noopener noreferrer">Anleitung <ExternalLink size={13} /></a>
            <div className="spacer" />
            <button type="button" className="btn primary" onClick={() => copyText(UPDATE_COMMAND)}><Copy size={15} /> Befehl kopieren</button>
          </>}>
          <pre className="set-cmd">{UPDATE_COMMAND}</pre>
        </SetCard>
      )}
      {info.entries.length > 0 && (
        <SetCard title="Neuerungen" description="Was seit deiner Version dazugekommen ist.">
          {info.entries.map((e) => (
            <div key={e.version} className="set-changes">
              <h3>{e.version}{e.date && <small>{e.date}</small>}</h3>
              <ul>{e.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
            </div>
          ))}
        </SetCard>
      )}
    </>
  );
}

/* ---------- categories ---------- */

// `sections`: the cards of that page as [section-bar label, extra search words]; the overview search finds them
// and jumps straight to the card (#slug). Keep the labels in sync with the `nav`/`title` of the SetCards.
const GROUPS = [
  {
    title: 'Homelab',
    items: [
      { id: 'proxmox', admin: true, module: 'proxmox', icon: Cpu, color: '#e57000', title: 'Proxmox VE', text: 'Server, VMs und Container', keywords: 'api token tls node',
        sections: [['Verbindung', 'adresse token secret node tls zertifikat']] },
      { id: 'homeassistant', admin: true, icon: House, color: '#18bcf2', title: 'Home Assistant', text: 'Werte und Schalter auf dem Dashboard', keywords: 'smart home token',
        sections: [['Verbindung', 'adresse zugangs-token tls']] },
      { id: 'unifi', admin: true, module: 'network', icon: Router, color: '#006fff', title: 'UniFi', text: 'Wer an welchem Port und Access Point hängt', keywords: 'ubiquiti udm dream machine controller network api schlüssel switch access point clients mehrere netzplan',
        sections: [['Verbindung', 'adresse api-schlüssel site tls zertifikat neu im netz weitere anbindung hinzufügen']] },
      { id: 'immich', admin: true, module: 'photos', icon: Images, color: '#4250af', title: 'Immich', text: 'Fotos und Diashow', keywords: 'fotos bilder api schlüssel',
        sections: [['Verbindung', 'adresse api-schlüssel diashow sekunden']] },
      { id: 'airtrail', module: 'travel', icon: Plane, color: '#0284c7', title: 'AirTrail', text: 'Flüge im Reisen-Tab', keywords: 'flug flüge flughafen airtrail reisen urlaub api schlüssel',
        sections: [['Verbindung', 'adresse api-schlüssel']] },
    ],
  },
  {
    title: 'Medien',
    items: [
      { id: 'media', module: 'media', icon: Clapperboard, color: '#0e7490', title: 'Filme & Serien', text: 'TMDB, IMDb-Bewertungen und Jellyfin', keywords: 'tmdb imdb film serie token kino jellyfin mediaserver bibliothek abspielen gesehen',
        sections: [['TMDB', 'token sprache streamingdienste netflix prime disney'], ['IMDb', 'bewertungen datensatz'], ['Jellyfin', 'mediaserver api-schlüssel benutzer gesehen'], ['Abgleich', 'jellyfin synchronisieren übertragen']] },
      { id: 'games', module: 'games', icon: Gamepad2, color: '#7c3aed', title: 'Spiele', text: 'IGDB-Daten und Steam-Bibliothek', keywords: 'igdb twitch steam spiele games spielzeit bibliothek client id secret api schlüssel key',
        sections: [['IGDB', 'twitch client-id secret'], ['Steam', 'web-api-schlüssel steam-id profil'], ['Steam-Abgleich', 'bibliothek spielzeit übernehmen']] },
      { id: 'spotify', module: 'music', icon: Music, color: '#1db954', title: 'Spotify', text: 'Musik steuern und Songs bewerten', keywords: 'musik song player client id secret',
        sections: [['App', 'client-id secret redirect-uri'], ['Konto', 'anmelden verbinden trennen'], ['Bewerten', 'liken lieblingssongs sterne']] },
    ],
  },
  {
    title: 'Alltag & Meldungen',
    items: [
      { id: 'planner', module: 'planner', icon: CalendarCheck, color: '#0d9488', title: 'Planer & Kalender', text: 'Müllabfuhr, Feiertage, Zusammenfassung, Kalender-Abo', keywords: 'müll abfall tonne feiertage kalender ics abo aufgaben termine erinnerung zusammenfassung',
        sections: [['Ebenen', 'feiertage bundesland garantien reisen essensplan wartung'], ['Müllabfuhr', 'müll abfall tonne straße ort mymuell'], ['Zusammenfassung', 'morgens täglich uhrzeit'], ['Kalender-Abo', 'ics icsx handy kalender']] },
      { id: 'alerts', icon: Bell, color: '#f59e0b', title: 'Meldungen', text: 'Wann und wohin gemeldet wird', keywords: 'warnung alarm speicher garantie zertifikat',
        sections: [['Kanäle', 'dashboard e-mail push'], ['Homelab', 'dienste vms container netzwerk proxmox anmeldung ip port neustart snmp neue geräte drucker papierstau backup sicherung festplatte smart zfs'], ['Gruppen', 'benachrichtigungsgruppen benutzer geräte empfänger verteiler e-mail'], ['Medien', 'folgen serien spiele erscheinen'], ['Erinnerungen', 'finanzen reisen wöchentlich'], ['Schwellenwerte', 'speicher garantie zertifikat netzwerk cpu ram temperatur drucker toner tinte backup alter ssd verschleiß']] },
      { id: 'email', icon: Mail, color: '#3b82f6', title: 'E-Mail (SMTP)', text: 'Versand von Meldungen per E-Mail', keywords: 'smtp mail server',
        sections: [['SMTP-Server', 'port benutzer passwort absender empfänger']] },
      { id: 'push', icon: BellRing, color: '#8b5cf6', title: 'Push (ntfy)', text: 'Meldungen sofort aufs Handy', keywords: 'ntfy handy app topic',
        sections: [['ntfy', 'server thema token']] },
    ],
  },
  {
    title: 'Konto & Gerät',
    items: [
      { id: 'modules', admin: true, icon: LayoutGrid, color: '#0891b2', title: 'Module', text: 'Nicht gebrauchte Tabs ausschalten', keywords: 'modul tab reiter menü seitenleiste ausblenden verstecken ausschalten einschalten',
        sections: [['Übersicht', 'planer'], ['Alltag', 'finanzen essen wunschliste reisen tagebuch'], ['Medien', 'fotos filme serien spiele musik zeichnen'], ['Homelab', 'proxmox dienste netzwerk serverschrank inventar'], ['Ablage', 'dokumente dateien']] },
      { id: 'users', admin: true, icon: Users, color: '#7c3aed', title: 'Benutzer', text: 'Konten und was jeder sehen und ändern darf', keywords: 'benutzer konto konten user rechte zugriff berechtigung admin familie passwort zurücksetzen löschen anlegen e-mail adresse einladen einladung',
        sections: [['Konten', 'anlegen rechte admin passwort löschen e-mail einladen'], ['Getrennt', 'gemeinsam privat eigene daten dateien']] },
      { id: 'security', icon: ShieldCheck, color: '#16a34a', title: 'Sicherheit', text: 'Passwort, Zwei-Faktor-Anmeldung, Sitzungen', keywords: 'passwort 2fa totp sitzungen geräte anmeldung',
        sections: [['Passwort', 'ändern'], ['Zwei-Faktor', '2fa totp authenticator wiederherstellungscodes'], ['Sitzungen', 'geräte abmelden anmeldungen']] },
      { id: 'appearance', icon: Palette, color: '#db2777', title: 'Design', text: 'Farben, Ecken und hell/dunkel', keywords: 'design theme farbe dunkel hell modus aussehen stil rund eckig',
        sections: [['Vorlage', 'design vorlage zurücksetzen'], ['Farben', 'primärfarbe sekundärfarbe hintergrund tönung kontrast'], ['Form', 'ecken rund eckig abgerundet badges karten rahmen'], ['Schrift', 'schriftart schriftgröße dichte abstände kompakt'], ['Seitenleiste', 'seitenleiste animationen bewegung'], ['Modus', 'hell dunkel system'], ['Geräte', 'server synchron handy gerät speichern']] },
      { id: 'app', icon: Smartphone, color: '#2563eb', title: 'Nexus-App', text: 'App-Sperre und Server', appOnly: true, keywords: 'app handy android sperre sperrzeit zeit minuten timeout biometrie fingerabdruck gesicht pin entsperren server adresse verbindung vpn',
        sections: [['App-Sperre', 'fingerabdruck pin sperrzeit'], ['Server', 'adresse vpn'], ['Version', 'update']] },
      { id: 'backup', admin: true, icon: DatabaseBackup, color: '#64748b', title: 'Backup', text: 'Datenbanken herunterladen', keywords: 'sicherung export datenbank',
        sections: [['Datenbank', 'herunterladen']] },
      { id: 'updates', admin: true, icon: RefreshCw, color: '#475569', title: 'Updates', text: 'Version und neue Funktionen', keywords: 'update aktualisieren version neu änderungen changelog github',
        sections: [['Version', 'installiert prüfen suchen'], ['Installieren', 'befehl skript update.sh git docker'], ['Neuerungen', 'änderungen changelog']] },
    ],
  },
];
// what the pages are about for somebody who only sees their own part of them
const OWN = {
  airtrail: { text: 'Eigenes AirTrail-Konto verbinden' },
  media: { title: 'Jellyfin', text: 'Gesehenes mit deinem Jellyfin-Benutzer abgleichen', sections: [['Jellyfin', 'mediaserver benutzer gesehen'], ['Abgleich', 'jellyfin synchronisieren übertragen']] },
  games: { title: 'Steam', text: 'Eigene Steam-Bibliothek abgleichen', sections: [['Steam', 'web-api-schlüssel steam-id profil'], ['Steam-Abgleich', 'bibliothek spielzeit übernehmen']] },
  spotify: { text: 'Eigenes Spotify-Konto verbinden', sections: [['Konto', 'anmelden verbinden trennen'], ['Bewerten', 'liken lieblingssongs sterne']] },
  planner: { text: 'Ebenen, Erinnerungen, Zusammenfassung, Kalender-Abo' },
  alerts: { sections: [['Kanäle', 'dashboard e-mail push'], ['Medien', 'folgen serien spiele erscheinen'], ['Erinnerungen', 'finanzen reisen wöchentlich']] },
  email: { title: 'E-Mail', text: 'Wohin deine Meldungen gehen', sections: [['Empfänger', 'adresse mail']] },
};
const mine = (i) => (isAdmin() || !OWN[i.id] ? i : { ...i, ...OWN[i.id] });
const ITEMS = Object.fromEntries(GROUPS.flatMap((g) => g.items).map((i) => [i.id, i]));
// pages that belong to a module disappear with it; their address still works
const itemOn = (i) => (!i.admin || isAdmin()) && (!i.appOnly || IN_APP) && (!i.module || moduleOn(i.module));
const visibleGroups = () => GROUPS.map((g) => ({ ...g, items: g.items.filter(itemOn).map(mine) })).filter((g) => g.items.length);
// things that count as "connected" in the overview summary
const SERVICES = ['proxmox', 'homeassistant', 'unifi', 'immich', 'airtrail', 'media', 'games', 'spotify'];

// can Nexus send this person a mail? Without admin rights only `ready` is known about the server
const mailOk = (saved) => Boolean((saved.smtp.host || saved.smtp.ready) && saved.smtp.to);

// status of one settings page: tone ok (set up), warn (needs attention), off (not set up), info (just a value)
function statusInfo(id, saved, sec) {
  const setup = (ok, text) => (ok ? { tone: 'ok', text: text || 'Eingerichtet' } : { tone: 'off', text: 'Nicht eingerichtet' });
  if (saved.own) {
    switch (id) {
      case 'airtrail': return setup(saved.airtrail.url && saved.airtrail.hasKey);
      case 'media': return setup(saved.jellyfin.ready && saved.jellyfin.connected, saved.jellyfin.userName || 'Verbunden');
      case 'games': return setup(saved.steam.hasKey && saved.steam.steamId, 'Verbunden');
      case 'spotify': return setup(saved.spotify.connected, 'Verbunden');
      default:
    }
  }
  switch (id) {
    case 'proxmox': return setup(saved.proxmox.url && saved.proxmox.hasSecret);
    case 'homeassistant': return setup(saved.homeassistant.url && saved.homeassistant.hasToken);
    case 'unifi': return saved.unifi?.some((u) => u.status?.error) ? { tone: 'warn', text: 'Fehler' } : setup(saved.unifi?.some((u) => u.url && u.hasKey), saved.unifi?.length > 1 ? `${saved.unifi.length} Anbindungen` : undefined);
    case 'immich': return setup(saved.immich.url && saved.immich.hasKey);
    case 'airtrail': return setup(saved.airtrail?.url && saved.airtrail?.hasKey);
    case 'media': return setup(saved.tmdb.hasToken, saved.jellyfin?.hasKey && saved.jellyfin?.userId ? 'TMDB · Jellyfin' : 'TMDB');
    case 'games': {
      const igdb = !!(saved.igdb?.clientId && saved.igdb?.hasSecret);
      const steam = !!(saved.steam?.hasKey && saved.steam?.steamId);
      if (!igdb && steam) return { tone: 'warn', text: 'IGDB fehlt' };
      return setup(igdb, steam ? 'IGDB · Steam' : 'IGDB');
    }
    case 'spotify':
      if (saved.spotify.connected) return { tone: 'ok', text: 'Verbunden' };
      return saved.spotify.clientId && saved.spotify.hasSecret ? { tone: 'warn', text: 'Konto fehlt' } : setup(false);
    case 'email': return setup(mailOk(saved));
    case 'push': return setup(saved.ntfy.topic);
    case 'alerts': {
      if (saved.alerts.email && !mailOk(saved)) return { tone: 'warn', text: 'E-Mail fehlt' };
      if (saved.alerts.ntfy && !saved.ntfy.topic) return { tone: 'warn', text: 'Push fehlt' };
      const ch = ['Dashboard', saved.alerts.email && 'E-Mail', saved.alerts.ntfy && 'Push'].filter(Boolean);
      return { tone: 'info', text: ch.join(' · ') };
    }
    case 'app': {
      const a = appBridge()?.appSettings ? readApp() : null;
      return a ? { tone: a.lock ? 'ok' : 'warn', text: a.lock ? 'Sperre an' : 'Sperre aus' } : null;
    }
    case 'modules': {
      const n = MODULES.filter((m) => isDisabled(m.id)).length;
      return { tone: 'info', text: n ? `${n} aus` : 'Alle an' };
    }
    case 'updates':
      if (!saved.updates) return null;
      return saved.updates.latest ? { tone: 'warn', text: `${saved.updates.latest} verfügbar` } : { tone: 'info', text: `Version ${saved.updates.version}` };
    case 'appearance': return { tone: 'info', text: DESIGNS.find((d) => d.id === getDesign())?.name + (isCustomized() ? ' · angepasst' : '') };
    case 'security':
      if (!sec) return null;
      return sec.twofactor ? { tone: 'ok', text: '2FA an' } : { tone: 'warn', text: '2FA aus' };
    default: return null;
  }
}

// state as text with a dot; colour only says something when it is a problem
function Pill({ info }) {
  if (!info) return null;
  return <span className={`set-pill ${info.tone}`}><i />{info.text}</span>;
}

// right edge of an index entry: a dot, or the problem in words
function Mark({ st }) {
  if (!st || st.tone === 'info') return null;
  if (st.tone === 'warn') return <span className="set-ix-warn">{st.text}</span>;
  return <i className={`set-dot ${st.tone}`} title={st.text} />;
}

// search over pages and their cards
function useSettingsSearch(q) {
  return useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return null;
    const words = needle.split(/\s+/);
    const hit = (text) => words.every((w) => text.toLowerCase().includes(w));
    const pages = [];
    const cards = [];
    for (const g of visibleGroups()) {
      for (const i of g.items) {
        if (hit(`${i.title} ${i.text} ${i.keywords} ${g.title}`)) pages.push(i);
        for (const [label, kw] of i.sections || []) {
          if (i.sections.length > 1 && hit(`${label} ${kw} ${i.title}`) && !hit(`${i.title}`)) cards.push({ item: i, label });
        }
      }
    }
    return { pages, cards };
  }, [q]);
}

const attentionOf = (saved, sec) => visibleGroups().flatMap((g) => g.items)
  .map((i) => ({ i, st: statusInfo(i.id, saved, sec) })).filter((x) => x.st?.tone === 'warn');

// the sections of the open page and the one in view; feeds the index (wide) and the chip bar (narrow)
function useSections(stackRef) {
  const [cards, setCards] = useState([]);
  const [active, setActive] = useState('');
  const location = useLocation();
  const jumped = useRef(false);

  // the sections appear asynchronously (loading states), so watch the page
  useEffect(() => {
    const el = stackRef.current;
    if (!el) return undefined;
    const read = () => {
      const list = [...el.querySelectorAll('.set-sec[data-nav]')].map((c) => ({ id: c.id, label: c.dataset.nav }));
      setCards((prev) => (JSON.stringify(prev) === JSON.stringify(list) ? prev : list));
      const hash = decodeURIComponent(location.hash.slice(1));
      if (hash && !jumped.current) {
        const target = document.getElementById(hash);
        if (target) { jumped.current = true; setTimeout(() => target.scrollIntoView({ block: 'start' }), 50); setActive(hash); }
      }
    };
    read();
    const mo = new MutationObserver(read);
    mo.observe(el, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [stackRef, location.hash]);

  // scroll spy: the last section whose top passed the upper fifth of the screen
  useEffect(() => {
    if (cards.length < 2) return undefined;
    const onScroll = () => {
      const line = Math.min(220, window.innerHeight * 0.25);
      let cur = cards[0].id;
      for (const c of cards) {
        const el = document.getElementById(c.id);
        if (el && el.getBoundingClientRect().top <= line) cur = c.id;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = cards[cards.length - 1].id;
      setActive(cur);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => { window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll); };
  }, [cards]);

  const jump = (id) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.history.replaceState(window.history.state, '', `#${id}`);
    setActive(id);
  };
  return { cards: cards.length > 1 ? cards : [], active, jump };
}

// chips for the sections; only on narrow screens, where the index is not visible
function SectionBar({ cards, active, onJump }) {
  const barRef = useRef(null);
  useEffect(() => {
    const chip = barRef.current?.querySelector('.on');
    const bar = barRef.current?.querySelector('.set-chips');
    if (chip && bar) bar.scrollTo({ left: chip.offsetLeft - bar.clientWidth / 2 + chip.clientWidth / 2, behavior: 'smooth' });
  }, [active]);
  if (!cards.length) return null;
  return (
    <div className="set-sectionbar" ref={barRef}>
      <div className="set-chips" role="tablist" aria-label="Abschnitte">
        {cards.map((c) => (
          <button key={c.id} type="button" role="tab" aria-selected={active === c.id} className={active === c.id ? 'on' : ''} onClick={() => onJump(c.id)}>{c.label}</button>
        ))}
      </div>
    </div>
  );
}

// the register of all settings pages: left column on wide screens, the start page on narrow ones
function SettingsIndex({ saved, sec, current, sections, active, onJump }) {
  const [q, setQ] = useState('');
  const navigate = useNavigate();
  const found = useSettingsSearch(q);
  const attention = attentionOf(saved, sec);
  // Enter: a matching section is the more precise hit, so it wins over the page
  const first = found && (found.cards[0] ? `/settings/${found.cards[0].item.id}#${slug(found.cards[0].label)}` : found.pages[0] ? `/settings/${found.pages[0].id}` : null);
  const go = (to) => { setQ(''); navigate(to); };

  const entry = (i) => {
    const st = statusInfo(i.id, saved, sec);
    return (
      <div key={i.id} className="set-ix-entry">
        <NavLink to={`/settings/${i.id}`} className="set-ix-item" onClick={() => setQ('')}>
          <i.icon size={16} className="set-ix-icon" />
          <span className="set-ix-text"><strong>{i.title}</strong><small>{i.text}</small></span>
          <Mark st={st} />
          <ChevronRight size={16} className="set-ix-chev" />
        </NavLink>
        {!found && current === i.id && sections.length > 0 && (
          <div className="set-ix-secs">
            {sections.map((c) => <button key={c.id} type="button" className={active === c.id ? 'on' : ''} onClick={() => onJump(c.id)}>{c.label}</button>)}
          </div>
        )}
      </div>
    );
  };

  return (
    <nav className="set-ix" aria-label="Einstellungen">
      <h1 className="set-ix-title"><Link to="/settings">Einstellungen</Link></h1>
      <div className="search set-ix-search">
        <Search size={15} />
        <input placeholder="Suchen" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Einstellungen durchsuchen"
          onKeyDown={(e) => { if (e.key === 'Enter' && first) go(first); if (e.key === 'Escape') setQ(''); }} />
      </div>

      {found ? (
        <div className="set-ix-group">
          {!found.pages.length && !found.cards.length && <p className="set-ix-none">Nichts gefunden für „{q.trim()}“.</p>}
          {found.pages.length > 0 && <div className="set-ix-list">{found.pages.map(entry)}</div>}
          {found.cards.length > 0 && (
            <>
              <h2>Abschnitte</h2>
              <div className="set-ix-list">
                {found.cards.map(({ item, label }) => (
                  <Link key={`${item.id}-${label}`} to={`/settings/${item.id}#${slug(label)}`} className="set-ix-item" onClick={() => setQ('')}>
                    <item.icon size={16} className="set-ix-icon" />
                    <span className="set-ix-text"><strong>{label}</strong><small>{item.title}</small></span>
                    <ChevronRight size={16} className="set-ix-chev" />
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <>
          {attention.length > 0 && (
            <div className="set-ix-group set-ix-attn">
              <h2>Zu erledigen</h2>
              <div className="set-ix-list">
                {attention.map(({ i, st }) => (
                  <Link key={i.id} to={`/settings/${i.id}`} className="set-ix-item">
                    <CircleAlert size={16} className="set-ix-icon" />
                    <span className="set-ix-text"><strong>{i.title}</strong><small>{st.text}</small></span>
                    <ChevronRight size={16} className="set-ix-chev" />
                  </Link>
                ))}
              </div>
            </div>
          )}
          {visibleGroups().map((g) => (
            <div key={g.title} className="set-ix-group">
              <h2>{g.title}</h2>
              <div className="set-ix-list">{g.items.map(entry)}</div>
            </div>
          ))}
        </>
      )}
      <p className="set-ix-none">Nexus ist freie Software (AGPL-3.0). <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">Quellcode</a></p>
    </nav>
  );
}

// index + content; `head` is the page title block, the sections go below it
function Shell({ id, saved, sec, head, children }) {
  const stackRef = useRef(null);
  const { cards, active, jump } = useSections(stackRef);
  return (
    <div className={`set-shell ${id ? 'is-sub' : 'is-home'}`}>
      <SettingsIndex saved={saved} sec={sec} current={id} sections={cards} active={active} onJump={jump} />
      <div className="set-main">
        {head}
        <SectionBar cards={cards} active={active} onJump={jump} />
        <div className="set-stack" ref={stackRef}>{children}</div>
      </div>
    </div>
  );
}

function SubPage({ id, saved, sec, children }) {
  const item = mine(ITEMS[id]);
  return (
    <Shell id={id} saved={saved} sec={sec} head={(
      <header className="set-head">
        <Link to="/settings" className="set-back"><ArrowLeft size={15} /> Einstellungen</Link>
        <div className="set-head-row">
          <h1>{item.title}</h1>
          <Pill info={statusInfo(id, saved, sec)} />
        </div>
        <p>{item.text}</p>
      </header>
    )}>
      {children}
    </Shell>
  );
}

const hostOf = (url) => { try { return new URL(url).host; } catch { return url || ''; } };

// what each connection points to, for the table on the start page
function detailOf(id, saved) {
  if (saved.own) {
    switch (id) {
      case 'media': return saved.jellyfin.userName || '';
      case 'games': return saved.steam.steamId || '';
      case 'email': return saved.smtp.to;
      default:
    }
  }
  switch (id) {
    case 'proxmox': return [hostOf(saved.proxmox.url), saved.proxmox.node].filter(Boolean).join(' · ');
    case 'homeassistant': return hostOf(saved.homeassistant.url);
    case 'unifi': return (saved.unifi || []).map((u) => (saved.unifi.length > 1 ? u.name : hostOf(u.url))).join(' · ');
    case 'immich': return hostOf(saved.immich.url);
    case 'airtrail': return hostOf(saved.airtrail?.url);
    case 'media': return saved.jellyfin?.url ? hostOf(saved.jellyfin.url) : saved.tmdb.hasToken ? 'themoviedb.org' : '';
    case 'games': return [saved.igdb?.hasSecret && 'IGDB', saved.steam?.hasKey && 'Steam'].filter(Boolean).join(' · ');
    case 'spotify': return saved.spotify.user?.name || (saved.spotify.clientId ? 'App eingetragen' : '');
    case 'email': return saved.smtp.host ? `${saved.smtp.host}:${saved.smtp.port}` : '';
    case 'push': return saved.ntfy.topic ? hostOf(saved.ntfy.server) : '';
    default: return '';
  }
}

// start page (wide screens): what is connected where, what needs doing, and the switches one changes often
function Overview({ saved, sec, onSaved }) {
  const { design, mode } = useAppearance();
  const [busy, setBusy] = useState(false);
  const attention = attentionOf(saved, sec);
  const smtpOk = mailOk(saved);
  const ntfyOk = !!saved.ntfy.topic;
  const channel = async (k, v) => {
    setBusy(true);
    try { onSaved(await api.put('/api/settings/alerts', { ...saved.alerts, [k]: v })); toast('Gespeichert'); } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  const rows = [...SERVICES, 'email', 'push'].map((id) => ITEMS[id]).filter(itemOn).map(mine);

  return (
    <Shell saved={saved} sec={sec} head={(
      <header className="set-head">
        <div className="set-head-row"><h1>Übersicht</h1></div>
        <p>Was mit Nexus verbunden ist, was noch fehlt, und was man öfter umstellt.</p>
      </header>
    )}>
      {attention.length > 0 && (
        <SetCard title="Zu erledigen" description="Hier fehlt noch etwas.">
          <div className="set-rows">
            {attention.map(({ i, st }) => (
              <SetRow key={i.id} title={i.title} description={<span className="set-warn-text">{st.text}</span>}>
                <Link className="btn sm" to={`/settings/${i.id}`}>Öffnen</Link>
              </SetRow>
            ))}
          </div>
        </SetCard>
      )}

      <SetCard title="Anschlüsse" description="Dienste, mit denen Nexus spricht. Ein Klick öffnet die Einstellungen.">
        <div className="set-table" role="table" aria-label="Anschlüsse">
          <div className="set-tr set-th" role="row"><span role="columnheader">Dienst</span><span role="columnheader">Zustand</span><span role="columnheader">Ziel</span></div>
          {rows.map((i) => (
            <Link key={i.id} to={`/settings/${i.id}`} className="set-tr" role="row">
              <span role="cell" className="set-td-name"><i.icon size={15} />{i.title}</span>
              <span role="cell"><Pill info={statusInfo(i.id, saved, sec)} /></span>
              <span role="cell" className="set-td-mono">{detailOf(i.id, saved) || '–'}</span>
            </Link>
          ))}
        </div>
      </SetCard>

      <SetCard title="Schnell umstellen" description="Alles Weitere unter Design und Meldungen.">
        <div className="set-rows">
          <SetRow title="Hell oder dunkel" description="Nur für dieses Gerät">
            <Choice label="Modus" value={mode} onChange={setMode} options={[['light', 'Hell'], ['dark', 'Dunkel'], ['system', 'System']]} />
          </SetRow>
          <SetRow title="Vorlage" description={isCustomized() ? 'Mit eigenen Anpassungen' : undefined}>
            <select value={design} onChange={(e) => chooseDesign(e.target.value)} aria-label="Vorlage" style={{ width: 'auto' }}>
              {DESIGNS.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </SetRow>
          <ToggleRow title="Meldungen per E-Mail" disabled={busy || (!smtpOk && !saved.alerts.email)} value={saved.alerts.email} onChange={(v) => channel('email', v)}
            description={smtpOk ? `An ${saved.smtp.to}` : <>{saved.own ? 'Empfänger' : 'SMTP'} fehlt noch. <Link to="/settings/email">Einrichten</Link></>} />
          <ToggleRow title="Meldungen als Push" disabled={busy || (!ntfyOk && !saved.alerts.ntfy)} value={saved.alerts.ntfy} onChange={(v) => channel('ntfy', v)}
            description={ntfyOk ? 'Über ntfy aufs Handy' : <>ntfy fehlt noch. <Link to="/settings/push">Einrichten</Link></>} />
          {isAdmin() && (
            <SetRow title="Backup" description="Datenbanken ohne hochgeladene Dateien">
              <a className="btn sm" href="/api/backup"><Download size={14} /> Herunterladen</a>
            </SetRow>
          )}
        </div>
      </SetCard>
    </Shell>
  );
}

// the streaming services the user subscribes to; TMDB lists the ones of the selected region
function ServicePicker({ value, onChange, enabled }) {
  const { data: list, error, reload } = useLoad(enabled, (signal) => (enabled ? api.get('/api/media/services', signal) : null));
  const [all, setAll] = useState(false);
  const chosen = new Set(value || []);
  const toggle = (id) => onChange(chosen.has(id) ? [...chosen].filter((x) => x !== id) : [...chosen, id]);
  if (!enabled) return <p className="faint set-small">Erst den Token speichern, dann kannst du hier deine Dienste auswählen.</p>;
  if (!list) return <Skeleton error={error} onRetry={reload} />;
  const shown = all ? list.services : list.services.filter((x, i) => i < 24 || chosen.has(x.id));
  return (
    <div className="set-services">
      <div className="set-services-grid">
        {shown.map((x) => (
          <button key={x.id} type="button" className={`set-service ${chosen.has(x.id) ? 'on' : ''}`} onClick={() => toggle(x.id)} aria-pressed={chosen.has(x.id)}>
            {x.logo ? <img src={`/api/media/img/w92${x.logo}`} alt="" loading="lazy" /> : <span className="set-service-ph">{x.name.slice(0, 1)}</span>}
            <span>{x.name}</span>
          </button>
        ))}
      </div>
      {list.services.length > 24 && (
        <button type="button" className="btn sm ghost" onClick={() => setAll(!all)}>{all ? 'Weniger anzeigen' : `Alle ${list.services.length} Dienste anzeigen`}</button>
      )}
    </div>
  );
}

// state of the daily IMDb ratings download
function ImdbCard() {
  const [st, setSt] = useState(null);
  const [error, setError] = useState(null);
  const load = () => api.get('/api/settings/imdb').then(setSt).catch(setError);
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!st?.running) return undefined;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [st?.running]);
  const refresh = () => api.post('/api/settings/imdb/refresh').then(setSt).catch((e) => toast(e.message, true));
  const when = (t) => (t ? new Date(t).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'noch nie');
  return (
    <SetCard title="IMDb-Bewertungen" nav="IMDb" icon={Star}
      description="Die Bewertungen kommen aus den offiziellen IMDb-Datensätzen (nur für private Nutzung). Das Portal lädt sie täglich automatisch, ohne Konto oder Schlüssel."
      actions={(
        <>
          <div className="spacer" />
          <button className="btn" onClick={refresh} disabled={!st || st.running}>{st?.running ? 'Lädt…' : 'Jetzt aktualisieren'}</button>
        </>
      )}>
      {!st ? <Skeleton error={error} onRetry={() => { setError(null); load(); }} /> : (
        <div className="set-rows">
          <SetRow title="Titel mit Bewertung" description={st.running ? 'Wird gerade heruntergeladen (etwa 8 MB) …' : undefined}>
            <span className="badge">{st.count ? st.count.toLocaleString('de-DE') : '–'}</span>
          </SetRow>
          <SetRow title="Stand" description={st.checkedAt ? `Zuletzt geprüft: ${when(st.checkedAt)}` : undefined}>
            <span className="faint">{when(st.updatedAt)}</span>
          </SetRow>
          {st.error && <div className="error-box">Letzter Versuch fehlgeschlagen: {st.error}</div>}
        </div>
      )}
    </SetCard>
  );
}

// state of the Steam sync, with a button to run it now
function SteamSyncCard({ enabled }) {
  const [st, setSt] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.get('/api/games/steam/library').then(setSt).catch(setError);
  useEffect(() => { if (enabled) load(); }, [enabled]);
  useEffect(() => {
    if (!st?.running) return undefined;
    const t = setTimeout(load, 2500);
    return () => clearTimeout(t);
  }, [st]);
  const sync = async () => {
    setBusy(true);
    try { await api.post('/api/games/steam/sync'); await load(); } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  if (!enabled) return null;
  const when = (t) => (t ? new Date(t).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'noch nie');
  return (
    <SetCard title="Steam-Abgleich" icon={Library}
      description="Alle zwei Stunden liest Nexus deine Steam-Bibliothek und die Spielzeiten. Was seit dem letzten Mal dazugekommen ist, zählt für diesen Tag in der Statistik."
      actions={(
        <>
          <Link className="btn ghost" to="/games?import=1">Spiele übernehmen</Link>
          <div className="spacer" />
          <button className="btn" onClick={sync} disabled={busy || !st || st.running}>{busy || st?.running ? 'Gleiche ab…' : 'Jetzt abgleichen'}</button>
        </>
      )}>
      {!st ? <Skeleton error={error} onRetry={() => { setError(null); load(); }} /> : (
        <div className="set-rows">
          <SetRow title="Spiele bei Steam"><span className="badge">{st.count.toLocaleString('de-DE')}</span></SetRow>
          <SetRow title="Noch nicht in der Liste"><span className="badge">{st.items.length.toLocaleString('de-DE')}</span></SetRow>
          <SetRow title="Zuletzt abgeglichen"><span className="faint">{when(st.syncedAt)}</span></SetRow>
          {st.error && <div className="error-box">{st.error}</div>}
        </div>
      )}
    </SetCard>
  );
}

// without admin rights: the server is set up already, here somebody only says who they are there
// ---------- UniFi: one card per controller, each with a network plan of the same name ----------

const UNIFI_ABOUT = 'API-Schlüssel in UniFi Network im Bereich „Integrationen“ (eigener Punkt in der linken Seitenleiste) erstellen. Ein Schlüssel aus dem Site Manager (unifi.ui.com) funktioniert hier nicht. Der Schlüssel bleibt auf dem Server. Nexus liest nur, es ändert nichts am Controller.';

function UnifiSettings({ saved, onSaved }) {
  const list = saved.unifi || [];
  const [adding, setAdding] = useState(false);
  // plans made by hand that a controller can take over (a new installation has one, „Zuhause“)
  const free = (saved.netPlans || []).filter((p) => !p.unifi);
  return (
    <>
      {list.map((u, i) => <UnifiCard key={u.id} saved={u} several={list.length > 1} description={i === 0 ? UNIFI_ABOUT : undefined} onSaved={onSaved} />)}
      {adding || !list.length ? (
        <UnifiCard saved={null} free={free} first={!list.length} description={list.length ? 'Ein weiterer Controller, z. B. bei den Eltern oder im Büro. Er bekommt einen eigenen Netzplan mit seinem Namen.' : UNIFI_ABOUT}
          onSaved={(x) => { onSaved(x); setAdding(false); }} onCancel={list.length ? () => setAdding(false) : null} />
      ) : (
        <SetCard title="Weitere Anbindung" description="Für jeden Controller entsteht ein eigener Netzplan. Unter Netzwerk → Netzplan → „Alle“ lassen sich die Pläne verbinden, z. B. über ein VPN."
          actions={<><div className="spacer" /><button className="btn" onClick={() => setAdding(true)}><Plus size={15} /> UniFi-Anbindung hinzufügen</button></>} />
      )}
    </>
  );
}

function UnifiCard({ saved, free = [], first = false, several = false, description, onSaved, onCancel }) {
  const fresh = () => {
    if (saved) return { name: saved.name, url: saved.url, apiKey: '', site: saved.site, verifyTls: saved.verifyTls, neighbors: saved.neighbors };
    // the first controller takes over the plan that is already there
    const plan = first && free.length === 1 ? free[0] : null;
    return { name: plan?.name || '', plan: plan?.id ?? '', url: '', apiKey: '', site: 'default', verifyTls: false, neighbors: true };
  };
  const [v, setV] = useState(fresh);
  const [busy, setBusy] = useState('');
  const [res, setRes] = useState(null);
  const savedJson = JSON.stringify(saved);
  useEffect(() => { setV(fresh()); }, [savedJson]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k, x) => setV((o) => {
    const next = { ...o, [k]: x };
    // choosing a plan: its name, unless one was typed
    if (k === 'plan') {
      const before = free.find((p) => String(p.id) === String(o.plan))?.name || '';
      if (!o.name || o.name === before) next.name = free.find((p) => String(p.id) === String(x))?.name || '';
    }
    return next;
  });
  const dirty = JSON.stringify(v) !== JSON.stringify(fresh());
  const run = async (what, fn) => {
    setBusy(what);
    setRes(null);
    try { await fn(); } catch (e) { setRes({ ok: false, text: e.message }); } finally { setBusy(''); }
  };
  const test = () => run('test', async () => {
    const r = await api.post('/api/settings/unifi/test', { ...v, id: saved?.id });
    setRes({ ok: true, text: `Verbindung erfolgreich: ${r.devices} UniFi-${r.devices === 1 ? 'Gerät' : 'Geräte'} und ${r.clients} Clients${r.mode === 'integration' ? ' über die offizielle API (ohne Portnummern)' : ''}.${dirty ? ' Vergiss nicht zu speichern.' : ''}` });
  });
  const save = () => run('save', async () => {
    const body = { ...v, plan: v.plan || undefined };
    const x = saved ? await api.put(`/api/settings/unifi/${saved.id}`, body) : await api.post('/api/settings/unifi', body);
    onSaved(x);
    if (saved) setRes({ ok: true, text: 'Gespeichert.' });
    else toast(`Gespeichert. Der Netzplan „${v.name.trim()}“ zeigt jetzt, wer an welchem Port und Access Point hängt.`);
  });
  const remove = () => {
    if (!window.confirm(`UniFi-Anbindung „${saved.name}“ entfernen? Der Netzplan „${saved.name}“ bleibt mit allem, was dort gezogen und verschoben wurde; löschen lässt er sich unter Netzwerk → Netzplan.`)) return;
    run('remove', async () => { onSaved(await api.del(`/api/settings/unifi/${saved.id}`)); toast('Anbindung entfernt'); });
  };
  const status = saved && <Pill info={saved.status?.error ? { tone: 'warn', text: 'Fehler' } : { tone: 'ok', text: 'Eingerichtet' }} />;
  return (
    <SetCard title={saved ? saved.name : first ? 'Verbindung' : 'Neue Anbindung'} nav={saved && !several ? 'Verbindung' : undefined} status={status} description={description}
      actions={(
        <>
          <button className="btn ghost" onClick={test} disabled={!!busy}>{busy === 'test' ? 'Teste…' : 'Verbindung testen'}</button>
          {saved && <button className="btn ghost danger" onClick={remove} disabled={!!busy}><Trash2 size={15} /> Entfernen</button>}
          <div className="spacer" />
          {saved && dirty && <span className="hint set-dirty">Ungespeicherte Änderungen</span>}
          {onCancel && <button className="btn" onClick={onCancel} disabled={!!busy}>Abbrechen</button>}
          <button className="btn primary" onClick={save} disabled={!!busy || (saved ? !dirty : !(v.name.trim() && v.url && v.apiKey))}>
            {busy === 'save' ? 'Speichere…' : 'Speichern'}
          </button>
        </>
      )}>
      <div className="form-grid">
        <Field field={{ key: 'name', label: 'Name', placeholder: 'z. B. Zuhause, Eltern, Büro', hint: 'So heißt auch der Netzplan dieses Controllers' }} value={v.name} onChange={set} />
        {!saved && free.length > 0 && (
          <Field field={{ key: 'plan', label: 'Netzplan', type: 'select', options: [['', 'Neuer Netzplan'], ...free.map((p) => [p.id, `„${p.name}“ übernehmen`])] }} value={v.plan} onChange={set} />
        )}
        <Field field={{ key: 'url', label: 'Adresse des Controllers', placeholder: 'https://192.168.1.1', full: true }} value={v.url} onChange={set} />
        <Field field={{ key: 'apiKey', label: 'API-Schlüssel', type: 'password', placeholder: saved?.hasKey ? '•••••• (gespeichert)' : '' }} value={v.apiKey} onChange={set} />
        <Field field={{ key: 'site', label: 'Site', placeholder: 'default' }} value={v.site} onChange={set} />
      </div>
      <div className="set-rows">
        <ToggleRow title="TLS-Zertifikat prüfen" description="Aus lassen bei selbstsigniertem Zertifikat (Standard bei UDM und Cloud Key)"
          value={v.verifyTls} onChange={(x) => set('verifyTls', x)} />
        <ToggleRow title="Clients in „Neu im Netz“" description="Alle fünf Minuten die Clients des Controllers mit Namen übernehmen"
          value={v.neighbors} onChange={(x) => set('neighbors', x)} />
      </div>
      {saved?.status?.error && <div className="error-box">Letzter Abruf fehlgeschlagen: {saved.status.error}</div>}
      <Result value={res} />
    </SetCard>
  );
}

function JellyfinOwn({ saved, onSaved }) {
  const jf = saved.jellyfin;
  const [v, setV] = useState({ username: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const run = async (fn, text) => {
    setBusy(true); setRes(null);
    try { onSaved(await fn()); if (text) setRes({ ok: true, text }); } catch (e) { setRes({ ok: false, text: e.message }); } finally { setBusy(false); }
  };
  const flag = (k) => (on) => run(() => api.put('/api/settings/jellyfin', { [k]: on }));
  if (!jf.ready) return <SetCard title="Jellyfin"><p className="hint">Ein Admin muss zuerst den Jellyfin-Server eintragen.</p></SetCard>;
  return (
    <>
      {jf.connected ? (
        <SetCard title="Jellyfin" status={<Pill info={{ tone: 'ok', text: 'Verbunden' }} />} description="Was du in Jellyfin schaust, wird hier als gesehen eingetragen, und umgekehrt.">
          <div className="set-rows">
            <SetRow title={jf.userName || 'Verbunden'} description="Dein Benutzer in Jellyfin"><button type="button" className="btn sm ghost" disabled={busy} onClick={() => run(() => api.del('/api/settings/jellyfin/login'))}><Unplug size={14} /> Trennen</button></SetRow>
            <ToggleRow title="In Jellyfin Gesehenes übernehmen" value={jf.importWatched} disabled={busy} onChange={flag('importWatched')} />
            <ToggleRow title="Neue Titel automatisch aufnehmen" value={jf.autoAdd} disabled={busy || !jf.importWatched} onChange={flag('autoAdd')} />
            <ToggleRow title="Hier Abgehaktes auch in Jellyfin markieren" value={jf.pushWatched} disabled={busy} onChange={flag('pushWatched')} />
          </div>
          <Result value={res} />
        </SetCard>
      ) : (
        <SetCard title="Jellyfin" description="Melde dich einmal mit deinem Jellyfin-Benutzer an, damit Nexus weiß, welcher Stand deiner ist. Das Passwort wird nur dafür benutzt und nicht gespeichert."
          actions={<><div className="spacer" /><button type="button" className="btn primary" disabled={busy || !v.username} onClick={() => run(() => api.post('/api/settings/jellyfin/login', v), 'Verbunden. Der erste Abgleich läuft jetzt.')}>{busy ? 'Melde an…' : 'Anmelden'}</button></>}>
          <div className="form-grid">
            <Field field={{ key: 'username', label: 'Benutzername in Jellyfin' }} value={v.username} onChange={(k, x) => setV((o) => ({ ...o, [k]: x }))} />
            <Field field={{ key: 'password', label: 'Passwort in Jellyfin', type: 'password' }} value={v.password} onChange={(k, x) => setV((o) => ({ ...o, [k]: x }))} />
          </div>
          <Result value={res} />
        </SetCard>
      )}
      <JellyfinSyncCard enabled={jf.connected} />
    </>
  );
}

// state of the Jellyfin sync, with buttons to run it now and to send the portal's history over once
function JellyfinSyncCard({ enabled }) {
  const [st, setSt] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.get('/api/media/jellyfin').then(setSt).catch(setError);
  useEffect(() => { if (enabled) load(); }, [enabled]);
  useEffect(() => {
    if (!st?.running && !st?.pushing) return undefined;
    const t = setTimeout(load, 2500);
    return () => clearTimeout(t);
  }, [st]);
  const sync = async () => {
    setBusy(true);
    try { setSt(await api.post('/api/media/jellyfin/sync')); } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  const push = async () => {
    if (!window.confirm('Alles, was du im Portal als gesehen markiert hast, wird auch in Jellyfin als gesehen markiert (nur Titel, die in deiner Jellyfin-Bibliothek sind). Fortfahren?')) return;
    try { await api.post('/api/media/jellyfin/push'); toast('Übertragung läuft'); load(); } catch (e) { toast(e.message, true); }
  };
  if (!enabled) return null;
  const when = (t) => (t ? new Date(t).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'noch nie');
  const imp = st?.imported;
  return (
    <SetCard title="Jellyfin-Abgleich" nav="Abgleich" icon={Library}
      description="Alle zehn Minuten liest Nexus deine Jellyfin-Bibliothek und was du dort gesehen hast. Der Knopf links trägt einmalig alles nach, was hier abgehakt ist; danach kümmert sich der tägliche Abgleich um neu hinzugekommene Titel und Folgen."
      actions={(
        <>
          <button className="btn ghost" onClick={push} disabled={!st || st.pushing}>{st?.pushing ? 'Überträgt…' : 'Gesehenes nach Jellyfin übertragen'}</button>
          <div className="spacer" />
          <button className="btn" onClick={sync} disabled={busy || !st || st.running}>{busy || st?.running ? 'Gleiche ab…' : 'Jetzt abgleichen'}</button>
        </>
      )}>
      {!st ? <Skeleton error={error} onRetry={() => { setError(null); load(); }} /> : (
        <div className="set-rows">
          <SetRow title="In der Bibliothek"><span className="badge">{counted(st.movies, 'Film', 'Filme')} · {counted(st.series, 'Serie', 'Serien')}</span></SetRow>
          <SetRow title="Davon in deiner Liste"><span className="badge">{st.listed.toLocaleString('de-DE')}</span></SetRow>
          <SetRow title="Zuletzt abgeglichen" description={imp && (imp.movies || imp.episodes || imp.added) ? `Übernommen: ${counted(imp.movies, 'Film', 'Filme')}, ${counted(imp.episodes, 'Folge', 'Folgen')}${imp.added ? `, ${imp.added} neu in der Liste` : ''}` : undefined}>
            <span className="faint">{when(st.syncedAt)}</span>
          </SetRow>
          {st.autoPushed && (
            <SetRow title="Neu auf dem Server, nachgetragen" description={st.autoPushed.movies || st.autoPushed.episodes ? `${counted(st.autoPushed.movies, 'Film', 'Filme')}, ${counted(st.autoPushed.episodes, 'Folge', 'Folgen')}` : 'Nichts Neues'}>
              <span className="faint">{when(st.autoPushed.at)}</span>
            </SetRow>
          )}
          {st.pushed && <SetRow title="Zuletzt übertragen" description={`${counted(st.pushed.movies, 'Film', 'Filme')}, ${counted(st.pushed.episodes, 'Folge', 'Folgen')}`}><span className="faint">{when(st.pushed.at)}</span></SetRow>}
          {st.error && <div className="error-box">{st.error}</div>}
        </div>
      )}
    </SetCard>
  );
}

/* ---------- page ---------- */

/* ---------- appearance ---------- */

function useAppearance() {
  const read = () => ({ design: getDesign(), mode: getMode(), theme: effectiveTheme(), custom: getCustom(), local: isLocalOnly() });
  const [v, setV] = useState(read);
  useEffect(() => {
    const sync = () => setV(read());
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    window.addEventListener('hl:theme', sync);
    mq.addEventListener('change', sync);
    return () => { window.removeEventListener('hl:theme', sync); mq.removeEventListener('change', sync); };
  }, []);
  return v;
}

// a tiny drawing of the portal in that design: sidebar, page and two cards
function DesignPreview({ d, theme }) {
  const [bg, surface, sidebar, accent] = d[theme];
  const r = (px) => px * d.round;
  return (
    <svg viewBox="0 0 120 72" className="design-preview" aria-hidden="true">
      <rect width="120" height="72" fill={bg} />
      <rect width="30" height="72" fill={sidebar} />
      <rect x="6" y="6" width="9" height="9" rx={r(2.5)} fill={accent} />
      {[22, 30, 38, 46].map((y, i) => <rect key={y} x="6" y={y} width={i === 0 ? 18 : 14} height="3.5" rx={r(1.75)} fill={i === 0 ? accent : '#888'} opacity={i === 0 ? 1 : 0.45} />)}
      <rect x="38" y="8" width="34" height="5" rx={r(2.5)} fill="#888" opacity=".55" />
      <rect x="38" y="20" width="36" height="22" rx={r(4)} fill={surface} stroke="#000" strokeOpacity=".08" />
      <rect x="78" y="20" width="36" height="22" rx={r(4)} fill={surface} stroke="#000" strokeOpacity=".08" />
      <rect x="38" y="48" width="76" height="18" rx={r(4)} fill={surface} stroke="#000" strokeOpacity=".08" />
      <rect x="43" y="26" width="16" height="3" rx={r(1.5)} fill="#888" opacity=".5" />
      <rect x="83" y="26" width="20" height="3" rx={r(1.5)} fill="#888" opacity=".5" />
      <rect x="43" y="33" width="10" height="5" rx={r(1.5)} fill={accent} />
      <rect x="96" y="54" width="13" height="6" rx={r(3)} fill={accent} />
    </svg>
  );
}

// segmented choice; options are [id, label] pairs
function Choice({ value, options, onChange, label }) {
  return (
    <div className="seg ap-choice" role="radiogroup" aria-label={label}>
      {options.map(([id, text]) => (
        <button key={String(id)} type="button" role="radio" aria-checked={value === id} className={value === id ? 'on' : ''} onClick={() => onChange(id)}>{text}</button>
      ))}
    </div>
  );
}

// one setting inside a card: label + hint on top, control below
function ApRow({ title, hint, children }) {
  return (
    <div className="ap-row">
      <div className="ap-row-text"><strong>{title}</strong>{hint && <small>{hint}</small>}</div>
      <div className="ap-row-control">{children}</div>
    </div>
  );
}

function ColorField({ value, onChange, fallback, label }) {
  const [text, setText] = useState(value || '');
  useEffect(() => setText(value || ''), [value]);
  const commit = (t) => {
    let h = t.trim().toLowerCase();
    if (/^[0-9a-f]{6}$/.test(h)) h = '#' + h;
    if (/^#[0-9a-f]{3}$/.test(h)) h = '#' + h.slice(1).split('').map((x) => x + x).join('');
    if (validHex(h)) onChange(h); else if (!h) onChange(''); else setText(value || '');
  };
  return (
    <div className="ap-color">
      <div className="ap-swatches" role="radiogroup" aria-label={label}>
        {SWATCHES.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={c} title={c}
            className={value === c ? 'on' : ''} style={{ '--sw': c }} onClick={() => onChange(c)} />
        ))}
      </div>
      <div className="ap-color-input">
        <label className="ap-color-pick" style={{ '--sw': value || fallback }} title="Farbe frei wählen">
          <input type="color" value={value || fallback} onChange={(e) => onChange(e.target.value)} aria-label={`${label} frei wählen`} />
        </label>
        <input type="text" value={text} placeholder={fallback} spellCheck={false} maxLength={7} aria-label={`${label} als Hex-Wert`}
          onChange={(e) => setText(e.target.value)} onBlur={(e) => commit(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && commit(e.target.value)} />
        {value && <button type="button" className="btn sm ghost" onClick={() => onChange('')}><Undo2 size={14} /> Wie Vorlage</button>}
      </div>
    </div>
  );
}

// warns when a colour is hard to read as text on the page or carries weak button text
function ContrastNote({ color, ground, where, onFix }) {
  if (!validHex(color)) return null;
  const asText = contrast(color, ground), onFill = contrast(color, onColor(color));
  if (asText >= 4.5 && onFill >= 4.5) return null;
  const what = asText < 4.5 ? `als Schrift auf ${where} Grund schwer lesbar (${asText.toFixed(1)} : 1, gut ab 4,5)` : `Schrift auf Buttons wird schwach (${onFill.toFixed(1)} : 1)`;
  return (
    <div className="ap-warn">
      <CircleAlert size={15} />
      <span>Diese Farbe ist {what}.</span>
      <button type="button" className="btn sm" onClick={onFix}>Automatisch anpassen</button>
    </div>
  );
}

const ROUND_PRESETS = [[null, 'Wie Vorlage'], [0, 'Eckig'], [0.35, 'Leicht'], [0.6, 'Abgerundet'], [1, 'Rund'], [1.4, 'Sehr rund']];

// the real classes of the app, so every setting shows here exactly as it will look
function LivePreview() {
  return (
    <div className="ap-pv" aria-hidden="true" inert="">
      <div className="ap-pv-side">
        <div className="ap-pv-brand"><span className="brand-logo"><Server size={15} /></span><span>Nexus</span></div>
        <div className="nav">
          <a className="active"><House size={16} /> Dashboard</a>
          <a><CalendarCheck size={16} /> Planer</a>
          <a><Music size={16} /> Musik</a>
        </div>
      </div>
      <div className="ap-pv-main">
        <div className="page-head"><h1>Heute</h1></div>
        <div className="card">
          <div className="card-head"><h2>Woche</h2><span className="spacer" /><span className="badge accent">3 neu</span></div>
          <div className="card-body ap-pv-body">
            <div className="seg"><button type="button" className="on">Woche</button><button type="button">Monat</button></div>
            <div className="cat-chips"><button type="button" className="on">Alle</button><button type="button">Arbeit</button></div>
            <input type="text" value="Einkaufen" readOnly />
            <div className="bar"><div style={{ width: '62%' }} /></div>
            <p>Text mit <a>Link</a> und <span className="badge">Hinweis</span></p>
            <div className="ap-pv-btns"><button type="button" className="btn primary">Speichern</button><button type="button" className="btn">Abbrechen</button></div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Appearance() {
  const { design, mode, theme, custom: c, local } = useAppearance();
  const set = (patch) => setCustom(patch);
  const d = DESIGNS.find((x) => x.id === design) || DESIGNS[0];
  const lightSurface = d.light[1], darkSurface = d.dark[1];
  const [ownDark, setOwnDark] = useState(!!(c.primaryDark || c.secondaryDark));
  const darkOf = (hex) => (validHex(hex) ? autoDark(hex, darkSurface) : null);
  const customized = isCustomized(c);
  const modes = [
    { id: 'light', label: 'Hell', icon: Sun },
    { id: 'dark', label: 'Dunkel', icon: Moon },
    { id: 'system', label: 'System', icon: Monitor },
  ];
  const roundValue = c.round ?? d.round;
  return (
    <div className="ap-layout">
      <aside className="ap-preview">
        <div className="ap-preview-head"><strong>Vorschau</strong><small>Alle Änderungen gelten sofort im ganzen Portal.</small></div>
        <LivePreview />
      </aside>
      <div className="ap-cards">
        <SetCard title="Vorlage" nav="Vorlage" description="Die Vorlage legt alles fest, was du unten nicht selbst änderst. Deine Anpassungen bleiben beim Wechsel der Vorlage erhalten."
          actions={customized && (<><span className="set-muted">Eigene Anpassungen aktiv</span><span className="spacer" /><button type="button" className="btn sm" onClick={() => { setCustom(null); setOwnDark(false); }}><Undo2 size={14} /> Anpassungen zurücksetzen</button></>)}>
          <div className="design-grid" role="radiogroup" aria-label="Vorlage">
            {DESIGNS.map((x) => (
              <button key={x.id} type="button" role="radio" aria-checked={design === x.id}
                className={`design-opt ${design === x.id ? 'on' : ''}`} onClick={() => chooseDesign(x.id)}>
                <DesignPreview d={x} theme={theme} />
                <span className="design-opt-text">
                  <strong>{x.name}{design === x.id && <Check size={15} />}</strong>
                  <small>{x.text}</small>
                </span>
              </button>
            ))}
          </div>
        </SetCard>

        <SetCard title="Farben" description="Die Primärfarbe ist für Aktionen da: Buttons, Links, Schalter. Die Sekundärfarbe markiert, was ausgewählt oder aktiv ist: Eintrag in der Seitenleiste, Tabs, Chips, Fortschrittsbalken und „heute“ in Planer, Essen und Tagebuch.">
          <ApRow title="Primärfarbe" hint={validHex(c.primary) ? null : `Aus der Vorlage: ${d.light[3]}`}>
            <ColorField label="Primärfarbe" value={c.primary} fallback={d.light[3]} onChange={(v) => set({ primary: v })} />
            <ContrastNote color={c.primary} ground={lightSurface} where="hellem" onFix={() => set({ primary: fitContrast(c.primary, lightSurface, 4.6) })} />
          </ApRow>
          <ApRow title="Sekundärfarbe" hint={validHex(c.secondary) ? 'Schrift darauf und Textvarianten werden automatisch lesbar gehalten.' : 'Ohne eigene Farbe bleibt die Auswahl neutral wie in der Vorlage.'}>
            <ColorField label="Sekundärfarbe" value={c.secondary} fallback="#0e7490" onChange={(v) => set({ secondary: v })} />
          </ApRow>
          <ApRow title="Im Dunkelmodus" hint="Normalerweise werden die Farben automatisch so aufgehellt, dass sie auf dunklem Grund lesbar sind.">
            <Choice label="Dunkelmodus-Farben" value={ownDark} onChange={(v) => { setOwnDark(v); if (!v) set({ primaryDark: '', secondaryDark: '' }); }}
              options={[[false, 'Automatisch'], [true, 'Selbst wählen']]} />
            {!ownDark && (validHex(c.primary) || validHex(c.secondary)) && (
              <div className="ap-auto">
                {validHex(c.primary) && <span><i style={{ background: darkOf(c.primary) }} /> Primär {darkOf(c.primary)}</span>}
                {validHex(c.secondary) && <span><i style={{ background: darkOf(c.secondary) }} /> Sekundär {darkOf(c.secondary)}</span>}
              </div>
            )}
            {ownDark && (
              <div className="ap-dark-colors">
                <small>Primär dunkel</small>
                <ColorField label="Primärfarbe dunkel" value={c.primaryDark} fallback={darkOf(c.primary) || d.dark[3]} onChange={(v) => set({ primaryDark: v })} />
                <ContrastNote color={c.primaryDark} ground={darkSurface} where="dunklem" onFix={() => set({ primaryDark: fitContrast(c.primaryDark, darkSurface, 4.6) })} />
                <small>Sekundär dunkel</small>
                <ColorField label="Sekundärfarbe dunkel" value={c.secondaryDark} fallback={darkOf(c.secondary) || '#22a3c4'} onChange={(v) => set({ secondaryDark: v })} />
              </div>
            )}
          </ApRow>
          <ApRow title="Hintergrund" hint="Tönt Seite, Karten und Seitenleiste leicht ein, damit eigene Farben nicht auf einem fremden Grau sitzen.">
            <Choice label="Hintergrund" value={c.tint} onChange={(v) => set({ tint: v })}
              options={[['design', 'Wie Vorlage'], ['neutral', 'Neutral'], ['warm', 'Warm'], ['cool', 'Kalt'], ['primary', 'Primärfarbe']]} />
          </ApRow>
        </SetCard>

        <SetCard title="Form" description="Wie rund Ecken, Badges und Karten aussehen.">
          <ApRow title="Ecken">
            <div className="ap-rounds" role="radiogroup" aria-label="Ecken">
              {ROUND_PRESETS.map(([v, text]) => (
                <button key={text} type="button" role="radio" aria-checked={c.round === v} className={`ap-round ${c.round === v ? 'on' : ''}`} onClick={() => set({ round: v })}>
                  <i style={{ borderRadius: `${12 * (v ?? d.round)}px` }} />{text}
                </button>
              ))}
            </div>
            <label className="ap-slider">
              <input type="range" min="0" max="1.6" step="0.05" value={roundValue} onChange={(e) => set({ round: Number(e.target.value) })} aria-label="Rundung stufenlos" />
              <span>{Math.round(roundValue * 100)} %</span>
            </label>
          </ApRow>
          <ApRow title="Badges und Balken" hint="Kleine Markierungen wie „3 neu“ und Fortschrittsbalken.">
            <Choice label="Badges" value={c.pill} onChange={(v) => set({ pill: v })} options={[['design', 'Wie Vorlage'], ['square', 'Wie die Ecken'], ['pill', 'Pille']]} />
          </ApRow>
          <ApRow title="Karten" hint="Rahmen: wie bisher. Fläche: ohne Rand, nur heller Grund. Linien: nur eine Trennlinie oben, sehr ruhig.">
            <Choice label="Karten" value={c.cards} onChange={(v) => set({ cards: v })} options={[['border', 'Rahmen'], ['flat', 'Fläche'], ['lines', 'Linien']]} />
          </ApRow>
        </SetCard>

        <SetCard title="Schrift und Dichte" nav="Schrift">
          <ApRow title="Schrift">
            <Choice label="Schrift" value={c.font} onChange={(v) => set({ font: v })} options={[['design', 'Wie Vorlage'], ['barlow', 'Barlow (DIN)'], ['system', 'System'], ['mono', 'Monospace']]} />
          </ApRow>
          <ApRow title="Überschriften" hint="Schmal spart Platz bei großen Zahlen und Titeln.">
            <Choice label="Überschriften" value={c.display} onChange={(v) => set({ display: v })} options={[['design', 'Wie Vorlage'], ['condensed', 'Schmal'], ['same', 'Wie Text']]} />
          </ApRow>
          <ApRow title="Schriftgröße" hint="Größer ist praktisch fürs Handy oder ein Tablet an der Wand.">
            <Choice label="Schriftgröße" value={c.size} onChange={(v) => set({ size: v })} options={[['small', 'Klein'], ['normal', 'Normal'], ['large', 'Groß'], ['xlarge', 'Sehr groß']]} />
          </ApRow>
          <ApRow title="Dichte" hint="Abstände in Seiten, Karten, Listen und Tabellen.">
            <Choice label="Dichte" value={c.density} onChange={(v) => set({ density: v })} options={[['compact', 'Kompakt'], ['normal', 'Normal'], ['airy', 'Luftig']]} />
          </ApRow>
        </SetCard>

        <SetCard title="Seitenleiste und Bewegung" nav="Seitenleiste">
          <ApRow title="Seitenleiste">
            <Choice label="Seitenleiste" value={c.sidebar} onChange={(v) => set({ sidebar: v })}
              options={[['design', 'Wie Vorlage'], ['light', 'Hell'], ['dark', 'Dunkel'], ['primary', 'Primärfarbe'], ['bg', 'Wie Hintergrund']]} />
          </ApRow>
          <ApRow title="Animationen" hint="Reduziert: Übergänge kurz, keine Bewegung. Aus: alles springt sofort.">
            <Choice label="Animationen" value={c.motion} onChange={(v) => set({ motion: v })} options={[['on', 'An'], ['reduced', 'Reduziert'], ['off', 'Aus']]} />
          </ApRow>
        </SetCard>

        <SetCard title="Hell oder dunkel" nav="Modus" description="„System“ folgt der Einstellung des Geräts. Der Knopf unten in der Seitenleiste wechselt ebenfalls. Das gilt immer nur für dieses Gerät.">
          <div className="seg design-mode" role="radiogroup" aria-label="Modus">
            {modes.map((m) => (
              <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} className={mode === m.id ? 'on' : ''} onClick={() => setMode(m.id)}>
                <m.icon size={15} /> {m.label}
              </button>
            ))}
          </div>
        </SetCard>

        <SetCard title="Geräte" description={local
          ? 'Dieses Gerät hat ein eigenes Design. Änderungen hier bleiben auf diesem Gerät. Zurück auf „Alle Geräte“ übernimmt wieder das gemeinsame Design.'
          : 'Vorlage und Anpassungen werden auf dem Server gespeichert, damit PC, Handy und App gleich aussehen.'}>
          <Choice label="Gilt für" value={local} onChange={(v) => setLocalOnly(v)} options={[[false, 'Alle Geräte'], [true, 'Nur dieses Gerät']]} />
        </SetCard>
      </div>
    </div>
  );
}

// alerts that belong to a module
const ALERT_TAB = {
  serviceDown: 'services', guestDown: 'proxmox', deviceDown: 'network', deviceLimits: 'network', deviceEvents: 'network', newDevices: 'network', printerAlerts: 'network', wanDown: 'network', proxmoxDown: 'proxmox', backupAlerts: 'proxmox', diskHealth: 'proxmox',
  newEpisodes: 'media', gameReleases: 'games', financeReminder: 'finance', travelReminders: 'travel',
};

export default function Settings() {
  const { section } = useParams();
  useModulesOff(); // the index and the pages follow the switches
  const [saved, setSaved] = useState(null); // last state from the server
  const [s, setS] = useState(null); // edited state
  const [error, setError] = useState(null); // why there is none
  const [result, setResult] = useState({});
  const [pw, setPw] = useState({ current: '', next: '', repeat: '' });
  const [busy, setBusy] = useState('');
  const [jfUsers, setJfUsers] = useState(null);
  const [sec, setSec] = useState(null); // 2FA state for the status pills

  const apply = (x) => {
    setSaved(x);
    setS((prev) => ({ ...(prev || {}), ...x, ntfy: x.ntfy.topic ? x.ntfy : { ...x.ntfy, topic: prev?.ntfy?.topic || randomTopic() } }));
  };

  const load = () => { setError(null); api.get('/api/settings').then(apply).catch(setError); };
  useEffect(load, []);
  useEffect(() => { setResult({}); if (!window.location.hash) window.scrollTo(0, 0); }, [section]);
  useEffect(() => { api.get('/api/auth/security').then(setSec).catch(() => {}); }, [section]);

  if (!s) return <PageSkeleton error={error} onRetry={load} />;
  if (!section) return <Overview saved={saved} sec={sec} onSaved={apply} />;
  if (!ITEMS[section] || (ITEMS[section].admin && !isAdmin())) return <div className="error-box">{ITEMS[section] ? 'Diese Einstellung kann nur ein Admin öffnen.' : 'Diese Einstellung gibt es nicht.'} <Link to="/settings">Zur Übersicht</Link></div>;

  const set = (key) => (k, v) => setS((x) => ({ ...x, [key]: { ...x[key], [k]: v } }));
  const dirty = (key) => JSON.stringify(s[key]) !== JSON.stringify(saved[key]);
  const say = (key, ok, text) => setResult((r) => ({ ...r, [key]: { ok, text } }));

  const run = async (key, fn) => {
    setBusy(key);
    try { await fn(); } finally { setBusy(''); }
  };
  const save = (key, path, okText = 'Gespeichert.') => run(`${key}-save`, async () => {
    try {
      const x = await api.put(path, s[key]);
      setSaved(x);
      setS((prev) => ({ ...prev, [key]: key === 'ntfy' && !x.ntfy.topic ? prev.ntfy : x[key] }));
      say(key, true, okText);
    } catch (e) { say(key, false, e.message); }
  });
  const test = (key, path, okText) => run(`${key}-test`, async () => {
    try { say(key, true, okText(await api.post(path, s[key]))); } catch (e) { say(key, false, e.message); }
  });

  const actions = (key, path, { testLabel = 'Verbindung testen', busyLabel = 'Teste…', testOk, saveOk, testDisabled } = {}) => (
    <>
      {testOk && (
        <button className="btn ghost" onClick={() => test(key, `${path}/test`, testOk)} disabled={!!busy || testDisabled}>
          {busy === `${key}-test` ? busyLabel : testLabel}
        </button>
      )}
      <div className="spacer" />
      {dirty(key) && <span className="hint set-dirty">Ungespeicherte Änderungen</span>}
      <button className="btn primary" onClick={() => save(key, path, saveOk)} disabled={!!busy || !dirty(key)}>
        {busy === `${key}-save` ? 'Speichere…' : 'Speichern'}
      </button>
    </>
  );

  const changePassword = () => run('pw', async () => {
    if (pw.next !== pw.repeat) return say('pw', false, 'Die neuen Passwörter stimmen nicht überein');
    try {
      await api.post('/api/auth/password', { current: pw.current, next: pw.next });
      setPw({ current: '', next: '', repeat: '' });
      say('pw', true, 'Passwort geändert.');
    } catch (e) { say('pw', false, e.message); }
  });
  const setPwField = (k, v) => setPw((p) => ({ ...p, [k]: v }));

  const secretPh = (has, fallback = '') => (has ? '•••••• (gespeichert)' : fallback);
  const conn = (ok) => <Pill info={ok ? { tone: 'ok', text: 'Eingerichtet' } : { tone: 'off', text: 'Nicht eingerichtet' }} />;

  let body;
  switch (section) {
    case 'app':
      body = <AppSettings />;
      break;
    case 'appearance':
      body = <Appearance />;
      break;
    case 'modules':
      body = <ModuleSettings />;
      break;
    case 'users':
      body = <UserSettings SetCard={SetCard} onOwnMail={(to) => { setSaved((x) => ({ ...x, smtp: { ...x.smtp, to } })); setS((x) => ({ ...x, smtp: { ...x.smtp, to } })); }} />;
      break;
    case 'updates':
      body = <UpdateSettings info={saved.updates} onInfo={(updates) => setSaved((x) => ({ ...x, updates }))} />;
      break;
    case 'planner':
      body = <PlannerSettings />;
      break;
    case 'proxmox':
      body = (
        <SetCard title="Verbindung"
          description="API-Token mit den Rechten Sys.Audit, VM.Audit, VM.PowerMgmt und Datastore.Audit (Privilege Separation aus)."
          actions={actions('proxmox', '/api/settings/proxmox', {
            testOk: (r) => `Verbindung erfolgreich: Proxmox VE ${r.version}, Node "${r.node}". Vergiss nicht zu speichern.`,
          })}>
          <div className="form-grid">
            <Field field={{ key: 'url', label: 'Proxmox-Adresse', placeholder: 'https://192.168.1.5:8006', full: true }} value={s.proxmox.url} onChange={set('proxmox')} />
            <Field field={{ key: 'tokenId', label: 'Token-ID', placeholder: 'homelab@pve!dashboard' }} value={s.proxmox.tokenId} onChange={set('proxmox')} />
            <Field field={{ key: 'secret', label: 'Token-Secret', type: 'password', placeholder: secretPh(s.proxmox.hasSecret, 'xxxxxxxx-xxxx-…') }} value={s.proxmox.secret} onChange={set('proxmox')} />
            <Field field={{ key: 'node', label: 'Standard-Node fürs Dashboard (optional)', placeholder: 'automatisch (erster Node)', full: true }} value={s.proxmox.node} onChange={set('proxmox')} />
          </div>
          <div className="set-rows">
            <ToggleRow title="TLS-Zertifikat prüfen" description="Aus lassen bei selbstsigniertem Zertifikat (Standard bei Proxmox)"
              value={s.proxmox.verifyTls} onChange={(v) => set('proxmox')('verifyTls', v)} />
          </div>
          <Result value={result.proxmox} />
        </SetCard>
      );
      break;

    case 'homeassistant':
      body = (
        <SetCard title="Verbindung"
          description="Token in Home Assistant unter Profil → Sicherheit → Langlebige Zugangs-Token erstellen. Die Entitäten wählst du direkt auf dem Dashboard aus."
          actions={actions('homeassistant', '/api/settings/homeassistant', {
            testOk: (r) => `Verbindung erfolgreich: ${r.name || 'Home Assistant'} (Version ${r.version}). Vergiss nicht zu speichern.`,
            saveOk: 'Gespeichert. Die Entitäten wählst du direkt auf dem Dashboard aus.',
          })}>
          <div className="form-grid">
            <Field field={{ key: 'url', label: 'Home Assistant-Adresse', placeholder: 'http://192.168.1.30:8123', full: true }} value={s.homeassistant.url} onChange={set('homeassistant')} />
            <Field field={{ key: 'token', label: 'Zugangs-Token', type: 'password', placeholder: secretPh(s.homeassistant.hasToken), full: true }} value={s.homeassistant.token} onChange={set('homeassistant')} />
          </div>
          <div className="set-rows">
            <ToggleRow title="TLS-Zertifikat prüfen" description="Aus lassen bei selbstsigniertem Zertifikat"
              value={s.homeassistant.verifyTls} onChange={(v) => set('homeassistant')('verifyTls', v)} />
          </div>
          <Result value={result.homeassistant} />
        </SetCard>
      );
      break;

    case 'unifi':
      body = <UnifiSettings saved={saved} onSaved={apply} />;
      break;

    case 'media':
      body = saved.own ? <JellyfinOwn saved={saved} onSaved={apply} /> : (
        <>
          <SetCard title="TMDB" status={conn(saved.tmdb.hasToken)}
            description="Für Suche, Poster, Beschreibungen und Episodenlisten. Kostenloses Konto auf themoviedb.org anlegen, dann unter Einstellungen → API den „API-Lesezugriffs-Token“ (beginnt mit eyJ…) kopieren. Der Token bleibt auf dem Server."
            actions={actions('tmdb', '/api/settings/tmdb', {
              testOk: () => 'Verbindung erfolgreich. Vergiss nicht zu speichern.',
              saveOk: 'Gespeichert. Unter „Filme & Serien“ kannst du jetzt suchen.',
              testDisabled: !s.tmdb.token && !s.tmdb.hasToken,
            })}>
            <div className="form-grid">
              <Field field={{ key: 'token', label: 'API-Lesezugriffs-Token', type: 'password', placeholder: secretPh(s.tmdb.hasToken, 'eyJhbGciOi…'), full: true }} value={s.tmdb.token} onChange={set('tmdb')} />
              <Field field={{
                key: 'language', label: 'Sprache für Titel und Beschreibungen', type: 'select', full: true,
                options: [['de-DE', 'Deutsch (Deutschland)'], ['de-AT', 'Deutsch (Österreich)'], ['de-CH', 'Deutsch (Schweiz)'], ['en-US', 'Englisch (USA)'], ['en-GB', 'Englisch (UK)']],
              }} value={s.tmdb.language} onChange={set('tmdb')} />
            </div>
            <div className="set-subhead">
              <strong>Meine Streamingdienste</strong>
              <small>Diese Dienste werden bei „Wo läuft das?“ hervorgehoben, und du kannst Liste und Vorschläge danach filtern.</small>
            </div>
            <ServicePicker value={s.tmdb.services} onChange={(v) => set('tmdb')('services', v)} enabled={saved.tmdb.hasToken} />
            <Result value={result.tmdb} />
          </SetCard>
          <ImdbCard />
          <SetCard title="Jellyfin" icon={Server} status={conn(saved.jellyfin?.url && saved.jellyfin?.hasKey && saved.jellyfin?.userId)}
            description="Verbindet deinen eigenen Mediaserver: Titel aus deiner Jellyfin-Bibliothek bekommen im Tab einen „In Jellyfin abspielen“-Knopf, was du dort schaust, wird hier als gesehen eingetragen, und umgekehrt. Der Schlüssel bleibt auf dem Server."
            actions={actions('jellyfin', '/api/settings/jellyfin', {
              testOk: (r) => {
                setJfUsers(r.users);
                if (!s.jellyfin.userId && r.userId) set('jellyfin')('userId', r.userId);
                const lib = r.movies != null ? `, ${counted(r.movies, 'Film', 'Filme')} und ${counted(r.series, 'Serie', 'Serien')}` : '';
                return `Verbunden mit „${r.server}“ (Version ${r.version})${lib}. ${r.users.length > 1 && !s.jellyfin.userId ? 'Wähle unten deinen Benutzer, dann speichern.' : 'Vergiss nicht zu speichern.'}`;
              },
              saveOk: 'Gespeichert. Der erste Abgleich läuft jetzt.',
              testDisabled: !s.jellyfin.url || (!s.jellyfin.apiKey && !s.jellyfin.hasKey),
            })}>
            <Guide open={!saved.jellyfin?.hasKey}>
              <li><span>In Jellyfin unter <b>Dashboard → API-Schlüssel</b> (bei neueren Versionen <b>Administration → API-Schlüssel</b>) auf <b>+</b> klicken, als Name z. B. <code>Nexus</code> eintragen und den Schlüssel kopieren.</span></li>
              <li><span>Adresse und Schlüssel hier eintragen, <b>Verbindung testen</b> und danach deinen Benutzer wählen. Dessen „Gesehen“-Stand wird abgeglichen.</span></li>
            </Guide>
            <div className="form-grid">
              <Field field={{ key: 'url', label: 'Jellyfin-Adresse', placeholder: 'http://192.168.1.20:8096', full: true }} value={s.jellyfin.url} onChange={set('jellyfin')} />
              <Field field={{ key: 'apiKey', label: 'API-Schlüssel', type: 'password', placeholder: secretPh(s.jellyfin.hasKey, '32 Zeichen'), full: true }} value={s.jellyfin.apiKey} onChange={set('jellyfin')} />
              {(jfUsers?.length > 0 || s.jellyfin.userId) && (
                <Field field={{
                  key: 'userId', label: 'Benutzer', type: 'select', full: true,
                  options: jfUsers ? [['', 'Bitte wählen …'], ...jfUsers.map((u) => [u.id, u.name])] : [[s.jellyfin.userId, 'Gespeichert (zum Ändern „Verbindung testen“)']],
                }} value={s.jellyfin.userId} onChange={set('jellyfin')} />
              )}
              <Field field={{ key: 'publicUrl', label: 'Link-Adresse (optional)', placeholder: 'https://jellyfin.example.de', hint: 'Falls du Jellyfin im Browser oder in der App unter einer anderen Adresse öffnest', full: true }} value={s.jellyfin.publicUrl} onChange={set('jellyfin')} />
            </div>
            <div className="set-rows">
              <RowsHead>Abgleich</RowsHead>
              <ToggleRow title="In Jellyfin Gesehenes übernehmen" description="Gespielte Filme werden „Gesehen“, gespielte Folgen abgehakt. Läuft alle zehn Minuten."
                value={s.jellyfin.importWatched} onChange={(v) => set('jellyfin')('importWatched', v)} />
              <ToggleRow title="Neue Titel automatisch aufnehmen" description="Schaust du in Jellyfin etwas, das noch nicht in deiner Liste ist, kommt es dazu (Serien unter „Schaue ich“, Filme unter „Gesehen“)."
                value={s.jellyfin.autoAdd} disabled={!s.jellyfin.importWatched} onChange={(v) => set('jellyfin')('autoAdd', v)} />
              <ToggleRow title="Hier Abgehaktes auch in Jellyfin markieren" description="Markierst du im Portal eine Folge oder einen Film als gesehen (oder nimmst es zurück), passiert das auch in Jellyfin. Einmal am Tag wird außerdem nachgetragen, was neu auf den Server gekommen ist und hier schon abgehakt war."
                value={s.jellyfin.pushWatched} onChange={(v) => set('jellyfin')('pushWatched', v)} />
              <RowsHead>Verbindung</RowsHead>
              <ToggleRow title="TLS-Zertifikat prüfen" description="Nur bei https mit gültigem Zertifikat" value={s.jellyfin.verifyTls} onChange={(v) => set('jellyfin')('verifyTls', v)} />
            </div>
            <Result value={result.jellyfin} />
          </SetCard>
          <JellyfinSyncCard enabled={!!(saved.jellyfin?.url && saved.jellyfin?.hasKey && saved.jellyfin?.userId)} />
        </>
      );
      break;

    case 'games':
      body = (
        <>
          {isAdmin() && <SetCard title="IGDB (über Twitch)" nav="IGDB" icon={Gamepad2} status={conn(saved.igdb?.clientId && saved.igdb?.hasSecret)}
            description="Die Spieledatenbank IGDB gehört zu Twitch und ist kostenlos. Daher kommen Suche, Cover, Genres, Wertungen, die übliche Spieldauer und die Vorschläge. Client-ID und Secret bleiben auf dem Server."
            actions={actions('igdb', '/api/settings/igdb', {
              testOk: (r) => `Verbindung erfolgreich${r.sample ? ` (Testabfrage: „${r.sample}“)` : ''}. Vergiss nicht zu speichern.`,
              saveOk: 'Gespeichert. Unter „Spiele“ kannst du jetzt suchen.',
              testDisabled: !s.igdb.clientId || (!s.igdb.clientSecret && !s.igdb.hasSecret),
            })}>
            <Guide open={!saved.igdb?.hasSecret}>
              <li><span>Auf <a href="https://dev.twitch.tv/console/apps" target="_blank" rel="noopener noreferrer">dev.twitch.tv/console/apps <ExternalLink size={12} /></a> mit deinem Twitch-Konto anmelden. Twitch verlangt dafür eine eingeschaltete Zwei-Faktor-Anmeldung (Twitch → Einstellungen → Sicherheit und Privatsphäre).</span></li>
              <li><span><b>Deine Anwendung registrieren</b> (Register Your Application): Name frei wählbar, aber einmalig, z. B. <code>Nexus Spiele</code> plus dein Name. Bei OAuth-Weiterleitungs-URL <code>https://localhost</code> eintragen (wird nie aufgerufen, Twitch verlangt nur das Feld) und auf <b>Hinzufügen</b> klicken. Kategorie <b>Website Integration</b>, Client-Typ <b>Vertraulich</b> (Confidential).</span></li>
              <li><span>Nach dem Erstellen bei der App auf <b>Verwalten</b> (Manage): die <b>Client-ID</b> kopieren, dann <b>Neues Geheimnis</b> (New Secret) erzeugen und das <b>Client-Secret</b> kopieren. Das Secret zeigt Twitch nur einmal an.</span></li>
            </Guide>
            <div className="form-grid">
              <Field field={{ key: 'clientId', label: 'Client-ID', placeholder: 'z. B. abcd1234efgh5678…', full: true }} value={s.igdb.clientId} onChange={set('igdb')} />
              <Field field={{ key: 'clientSecret', label: 'Client-Secret', type: 'password', placeholder: secretPh(s.igdb.hasSecret), full: true }} value={s.igdb.clientSecret} onChange={set('igdb')} />
            </div>
            <Result value={result.igdb} />
          </SetCard>}
          <SetCard title="Steam" icon={Library} status={conn(saved.steam?.hasKey && saved.steam?.steamId)}
            description="Für deine Bibliothek, die Spielzeit und die Erfolge. Nexus liest nur, es kauft oder ändert nichts."
            actions={actions('steam', '/api/settings/steam', {
              testOk: (r) => (r.private
                ? `Profil „${r.name}“ gefunden, aber Steam zeigt keine Spiele. Stell in den Privatsphäre-Einstellungen „Spieldetails“ auf „Öffentlich“.`
                : `Verbindung erfolgreich: ${r.name}, ${counted(r.games, 'Spiel', 'Spiele')}. Vergiss nicht zu speichern.`),
              saveOk: 'Gespeichert. Die Bibliothek wird jetzt abgeglichen, danach findest du sie unter Spiele → Steam-Bibliothek.',
              testDisabled: !s.steam.steamId || (!s.steam.apiKey && !s.steam.hasKey),
            })}>
            <Guide open={!saved.steam?.hasKey}>
              <li><span>Auf <a href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noopener noreferrer">steamcommunity.com/dev/apikey <ExternalLink size={12} /></a> anmelden, als Domain z. B. <code>nexus.example.de</code> eintragen und den <b>Web-API-Schlüssel</b> (32 Zeichen) kopieren.</span></li>
              <li><span>Als Steam-ID geht die lange Zahl (beginnt mit 7656…), der Link zu deinem Profil oder dein eigener Profilname aus <code>steamcommunity.com/id/…</code>.</span></li>
              <li><span>In Steam unter Profil bearbeiten → <b>Privatsphäre-Einstellungen</b> die <b>Spieldetails</b> auf <b>Öffentlich</b> stellen, sonst gibt Steam keine Spiele und Spielzeiten heraus.</span></li>
            </Guide>
            <div className="form-grid">
              <Field field={{ key: 'apiKey', label: 'Web-API-Schlüssel', type: 'password', placeholder: secretPh(s.steam.hasKey, '32 Zeichen, 0–9 und A–F'), full: true }} value={s.steam.apiKey} onChange={set('steam')} />
              <Field field={{ key: 'steamId', label: 'Steam-ID oder Profil-Link', placeholder: '7656119… oder https://steamcommunity.com/id/…', full: true }} value={s.steam.steamId} onChange={set('steam')} />
            </div>
            <div className="set-rows">
              <ToggleRow title="Neu gespielte Spiele automatisch aufnehmen" description="Spielst du ein Steam-Spiel, das noch nicht in der Liste ist, landet es unter „Spiele ich“. Gemerkte und pausierte Spiele wechseln von selbst dorthin."
                value={s.steam.autoAdd} onChange={(v) => set('steam')('autoAdd', v)} />
            </div>
            <Result value={result.steam} />
          </SetCard>
          <SteamSyncCard enabled={!!(saved.steam?.hasKey && saved.steam?.steamId)} />
        </>
      );
      break;

    case 'spotify': {
      const reload = () => api.get('/api/settings').then((x) => { setSaved(x); setS((prev) => ({ ...prev, spotify: x.spotify })); }).catch(() => {});
      const saveLike = (v) => api.put('/api/settings/spotify', { ...saved.spotify, clientSecret: '', likeAt: v === '' ? null : Number(v) })
        .then((x) => { setSaved(x); setS((prev) => ({ ...prev, spotify: { ...prev.spotify, likeAt: x.spotify.likeAt } })); toast('Gespeichert'); })
        .catch((e) => toast(e.message, true));
      body = (
        <>
          {isAdmin() && <SetCard title="Spotify-App" nav="App" status={conn(saved.spotify.clientId && saved.spotify.hasSecret)}
            description="Nexus spricht über eine eigene App im Spotify-Entwicklerbereich mit deinem Konto. Für die Steuerung braucht dein Konto Premium."
            actions={actions('spotify', '/api/settings/spotify', { saveOk: saved.spotify.connected ? 'Gespeichert.' : 'Gespeichert. Jetzt unten das Konto verbinden.' })}>
            <Guide open={!saved.spotify.hasSecret}>
              <li><span>Auf <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener noreferrer">developer.spotify.com/dashboard <ExternalLink size={12} /></a> eine App anlegen (Name z. B. „Nexus“), bei „Which API/SDKs“ <b>Web API</b> und <b>Web Playback SDK</b> anhaken.</span></li>
              <li><span>Dort als Redirect-URI genau die Adresse unten eintragen.</span></li>
              <li><span>Client-ID und Client-Secret hier eintragen und speichern.</span></li>
            </Guide>
            <div className="form-grid">
              <Field field={{ key: 'clientId', label: 'Client-ID', placeholder: '32 Zeichen', full: true }} value={s.spotify.clientId} onChange={set('spotify')} />
              <Field field={{ key: 'clientSecret', label: 'Client-Secret', type: 'password', placeholder: secretPh(s.spotify.hasSecret), full: true }} value={s.spotify.clientSecret} onChange={set('spotify')} />
              <div className="field full">
                <span>Redirect-URI</span>
                <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                  <input aria-label="Redirect-URI" className="mono" value={s.spotify.redirectUri} onChange={(e) => set('spotify')('redirectUri', e.target.value)} style={{ flex: 1, minWidth: 0 }} />
                  <button type="button" className="btn icon" title="Kopieren" aria-label="Redirect-URI kopieren" onClick={() => copyText(s.spotify.redirectUri)}><Copy size={15} /></button>
                </div>
                <small className="hint">
                  Muss im Spotify-Dashboard exakt so stehen.
                  {window.isSecureContext && s.spotify.redirectUri !== spotifyCallback()
                    ? <> Über HTTPS geht es ohne Kopieren: <button type="button" className="btn sm ghost wrap" onClick={() => set('spotify')('redirectUri', spotifyCallback())}>{spotifyCallback()} verwenden</button> (danach speichern).</>
                    : s.spotify.redirectUri === spotifyCallback() ? ' Spotify leitet nach der Anmeldung direkt hierher zurück.' : ' Unter 127.0.0.1 muss nichts laufen.'}
                </small>
              </div>
            </div>
            <Result value={result.spotify} />
          </SetCard>}
          <SpotifyAccount saved={saved} onChanged={reload} />
          <SetCard title="Bewerten">
            <div className="set-rows">
              <SetRow title="Automatisch liken" description="Songs ab dieser Bewertung landen auch in deinen Spotify-Lieblingssongs">
                <select value={saved.spotify.likeAt ?? ''} onChange={(e) => saveLike(e.target.value)} aria-label="Automatisch liken ab" style={{ width: 'auto' }}>
                  <option value="">Aus</option>
                  {[6, 7, 7.5, 8, 8.5, 9, 9.5, 10].map((v) => <option key={v} value={v}>ab {String(v).replace('.', ',')} Sternen</option>)}
                </select>
              </SetRow>
            </div>
          </SetCard>
        </>
      );
      break;
    }

    case 'airtrail':
      body = (
        <>
          <SetCard title="Verbindung"
            description="In AirTrail unter Einstellungen → Security → API Keys einen Schlüssel anlegen. Rechte: profile.read, flight.read.own, flight.create.own, reference_data.read; optional stats.read für die Flugstatistik."
            actions={actions('airtrail', '/api/settings/airtrail', {
              testOk: (r) => (r.missing.length
                ? `Verbunden als ${r.user}, aber dem Schlüssel fehlen Rechte: ${r.missing.join(', ')}.`
                : `Verbunden als ${r.user}.${r.missingOptional.length ? ' Ohne stats.read fehlt die Flugstatistik.' : ''} Vergiss nicht zu speichern.`),
            })}>
            <div className="form-grid">
              {isAdmin() && <Field field={{ key: 'url', label: 'AirTrail-Adresse', placeholder: 'http://192.168.1.20:3000', hint: 'Gilt für alle Benutzer, der API-Schlüssel nur für dich', full: true }} value={s.airtrail.url} onChange={set('airtrail')} />}
              <Field field={{ key: 'apiKey', label: 'API-Schlüssel', type: 'password', placeholder: secretPh(s.airtrail.hasKey), full: true }} value={s.airtrail.apiKey} onChange={set('airtrail')} />
              {isAdmin() && <Field field={{ key: 'publicUrl', label: 'Link-Adresse (optional)', placeholder: 'https://flug.example.de', hint: 'Falls du AirTrail im Browser unter einer anderen Adresse öffnest', full: true }} value={s.airtrail.publicUrl} onChange={set('airtrail')} />}
            </div>
            {saved.own && !saved.airtrail.url && <p className="hint">Ein Admin muss zuerst die Adresse von AirTrail eintragen.</p>}
            {isAdmin() && <div className="set-rows">
              <ToggleRow title="TLS-Zertifikat prüfen" description="Nur bei https mit gültigem Zertifikat" value={s.airtrail.verifyTls} onChange={(v) => set('airtrail')('verifyTls', v)} />
            </div>}
            <Result value={result.airtrail} />
          </SetCard>
        </>
      );
      break;

    case 'immich':
      body = (
        <>
          <SetCard title="Verbindung"
            description="API-Schlüssel in Immich unter Kontoeinstellungen → API-Schlüssel anlegen. Rechte: asset.read, asset.view; optional für Statistik, Erinnerungen, Zeitleiste und Personen: asset.statistics, memory.read, timeline.read, person.read."
            actions={actions('immich', '/api/settings/immich', {
              testOk: (r) => (r.count ? 'Verbindung erfolgreich. Vergiss nicht zu speichern.' : 'Verbindung erfolgreich, aber in Immich wurden keine Fotos gefunden.'),
            })}>
            <div className="form-grid">
              <Field field={{ key: 'url', label: 'Immich-Adresse', placeholder: 'http://192.168.1.20:2283', full: true }} value={s.immich.url} onChange={set('immich')} />
              <Field field={{ key: 'apiKey', label: 'API-Schlüssel', type: 'password', placeholder: secretPh(s.immich.hasKey), full: true }} value={s.immich.apiKey} onChange={set('immich')} />
              <Field field={{ key: 'publicUrl', label: 'Link-Adresse (optional)', placeholder: 'https://fotos.example.de', hint: 'Falls du Immich im Browser unter einer anderen Adresse öffnest', full: true }} value={s.immich.publicUrl} onChange={set('immich')} />
            </div>
            <div className="set-rows">
              <ToggleRow title="TLS-Zertifikat prüfen" value={s.immich.verifyTls} onChange={(v) => set('immich')('verifyTls', v)} />
              <NumberRow title="Diashow" description="Sekunden pro Foto, zwischen 3 und 600" unit="s" min={3} max={600}
                value={s.immich.slideSeconds} onChange={(v) => set('immich')('slideSeconds', v)} />
            </div>
            <Result value={result.immich} />
          </SetCard>
        </>
      );
      break;

    case 'email':
      body = saved.own ? (
        <SetCard title="Empfänger" description="Der Mailserver ist vom Admin eingerichtet. Hier steht nur, wohin deine eigenen Meldungen gehen."
          actions={actions('smtp', '/api/settings/smtp', {
            testLabel: 'Test-E-Mail senden', busyLabel: 'Sende…', testDisabled: !s.smtp.to || !saved.smtp.ready,
            testOk: () => `Test-E-Mail an ${s.smtp.to} gesendet.`,
          })}>
          {!saved.smtp.ready && <p className="hint">Es ist noch kein Mailserver eingerichtet. Das kann nur ein Admin.</p>}
          <div className="form-grid">
            <Field field={{ key: 'to', label: 'E-Mail-Adresse', placeholder: 'du@example.de', full: true }} value={s.smtp.to} onChange={set('smtp')} />
          </div>
          <Result value={result.smtp} />
        </SetCard>
      ) : (
        <SetCard title="SMTP-Server" description="Für Meldungen per E-Mail. Bei Gmail, GMX oder Web.de ein App-Passwort verwenden."
          actions={actions('smtp', '/api/settings/smtp', {
            testLabel: 'Test-E-Mail senden', busyLabel: 'Sende…', testDisabled: !s.smtp.to,
            testOk: () => `Test-E-Mail an ${s.smtp.to} gesendet.`,
          })}>
          <div className="form-grid">
            <Field field={{ key: 'host', label: 'SMTP-Server', placeholder: 'mail.example.de' }} value={s.smtp.host} onChange={set('smtp')} />
            <Field field={{ key: 'port', label: 'Port', type: 'number', step: 1, hint: '587 (STARTTLS) oder 465 (SSL)' }} value={s.smtp.port} onChange={set('smtp')} />
            <Field field={{ key: 'user', label: 'Benutzername' }} value={s.smtp.user} onChange={set('smtp')} />
            <Field field={{ key: 'pass', label: 'Passwort', type: 'password', placeholder: secretPh(s.smtp.hasPass) }} value={s.smtp.pass} onChange={set('smtp')} />
            <Field field={{ key: 'from', label: 'Absender', placeholder: 'leer = Benutzername' }} value={s.smtp.from} onChange={set('smtp')} />
            <Field field={{ key: 'to', label: 'Empfänger', placeholder: 'du@example.de' }} value={s.smtp.to} onChange={set('smtp')} />
          </div>
          <div className="set-rows">
            <ToggleRow title="SSL/TLS direkt" description="Für Port 465. Bei Port 587 aus lassen (STARTTLS)."
              value={s.smtp.secure} onChange={(v) => set('smtp')('secure', v)} />
          </div>
          <Result value={result.smtp} />
        </SetCard>
      );
      break;

    case 'push':
      body = (
        <SetCard title="ntfy"
          description="Schickt Meldungen sofort aufs Handy, auch ohne VPN. Dazu die App „ntfy“ installieren und dort den Server und das Thema abonnieren. Wer das Thema kennt, kann mitlesen, deshalb einen langen Zufallsnamen verwenden."
          actions={actions('ntfy', '/api/settings/ntfy', {
            testLabel: 'Test-Nachricht senden', busyLabel: 'Sende…', testDisabled: !s.ntfy.topic,
            testOk: () => 'Test-Nachricht gesendet. Sie sollte in wenigen Sekunden auf dem Handy erscheinen.',
            saveOk: s.alerts.ntfy ? 'Gespeichert.' : 'Gespeichert. Schalte unter „Meldungen“ noch „Push“ ein.',
          })}>
          <div className="form-grid">
            <Field field={{ key: 'server', label: 'Server', placeholder: 'https://ntfy.sh', full: true }} value={s.ntfy.server} onChange={set('ntfy')} />
            <div className="field full">
              <span>Thema</span>
              <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                <input aria-label="Thema" className="mono" value={s.ntfy.topic} onChange={(e) => set('ntfy')('topic', e.target.value)} style={{ flex: 1, minWidth: 0 }} />
                <button type="button" className="btn icon" title="Neues Zufallsthema" aria-label="Neues Zufallsthema" onClick={() => set('ntfy')('topic', randomTopic())}><Shuffle size={15} /></button>
              </div>
            </div>
            <Field field={{ key: 'token', label: 'Zugangs-Token (optional)', type: 'password', placeholder: secretPh(s.ntfy.hasToken, 'nur bei geschütztem eigenem Server'), full: true }} value={s.ntfy.token} onChange={set('ntfy')} />
          </div>
          <Result value={result.ntfy} />
        </SetCard>
      );
      break;

    case 'alerts': {
      const alertOn = (k) => !ALERT_TAB[k] || moduleOn(ALERT_TAB[k]);
      const a = (k) => (v) => set('alerts')(k, v);
      const smtpOk = mailOk(saved);
      const ntfyOk = !!saved.ntfy.topic;
      const on = (keys) => {
        const list = keys.filter(alertOn);
        const n = list.filter((k) => s.alerts[k] ?? true).length;
        return <Pill info={{ tone: n ? 'ok' : 'off', text: `${n} von ${list.length} an` }} />;
      };
      body = (
        <>
          <SetCard title="Kanäle" description="Meldungen erscheinen immer im Dashboard. Optional zusätzlich per E-Mail oder als Push aufs Handy.">
            <div className="set-rows">
              <ToggleRow title="Dashboard" description="Immer aktiv" value disabled onChange={() => {}} />
              <ToggleRow title="E-Mail"
                description={smtpOk ? `An ${saved.smtp.to}` : <>{saved.own ? 'Es ist noch kein Empfänger eingetragen.' : 'SMTP ist noch nicht eingerichtet.'} <Link to="/settings/email">Einrichten</Link></>}
                value={s.alerts.email} onChange={a('email')} />
              <ToggleRow title="Push (ntfy)"
                description={ntfyOk ? `Thema ${saved.ntfy.topic.slice(0, 16)}…` : <>ntfy ist noch nicht eingerichtet. <Link to="/settings/push">Einrichten</Link></>}
                value={s.alerts.ntfy} onChange={a('ntfy')} />
              {saved.notifyGroups.length > 0 && (
                <SetRow title={saved.notifyGroups.length > 1 ? 'Gruppen' : 'Gruppe'}
                  description={<>Meldungen zu den Geräten in {saved.notifyGroups.join(', ')} bekommst du immer per E-Mail{smtpOk ? ` an ${saved.smtp.to}.` : <>, dafür fehlt aber noch {saved.smtp.to ? 'ein Mailserver' : 'deine Adresse'}. {(isAdmin() || !saved.smtp.to) && <Link to="/settings/email">Einrichten</Link>}</>}</>} />
              )}
            </div>
          </SetCard>
          {isAdmin() && <SetCard title="Homelab" status={on(['serviceDown', 'guestDown', 'deviceDown', 'deviceLimits', 'deviceEvents', 'printerAlerts', 'newDevices', 'proxmoxDown', 'backupAlerts', 'diskHealth', 'loginAlerts', 'ipChange', 'wanDown'])} description="Wenn im Homelab etwas ausfällt oder sich ändert. Gilt für alle: Im Dashboard sieht sie, wer das Modul sehen darf, E-Mail und Push gehen an Admins und bei Netzwerkgeräten auch an deren Gruppen.">
            <div className="set-rows">
              {alertOn('serviceDown') && <ToggleRow title="Dienste" description="Dienst nicht erreichbar / wieder erreichbar" value={s.alerts.serviceDown} onChange={a('serviceDown')} />}
              {alertOn('guestDown') && <ToggleRow title="VMs und Container" description="Unerwartet gestoppt" value={s.alerts.guestDown} onChange={a('guestDown')} />}
              {alertOn('deviceDown') && <ToggleRow title="Netzwerkgeräte" description="Nicht erreichbar / wieder erreichbar" value={s.alerts.deviceDown} onChange={a('deviceDown')} />}
              {alertOn('deviceLimits') && <ToggleRow title="Auslastung und Temperatur" description="Ein Netzwerkgerät liegt 5 Minuten über einem Schwellenwert" value={s.alerts.deviceLimits ?? true} onChange={a('deviceLimits')} />}
              {alertOn('deviceEvents') && <ToggleRow title="Ports, Neustarts und SNMP" description="Ein überwachter Port fällt auf, ein Gerät startet neu oder SNMP antwortet nicht mehr" value={s.alerts.deviceEvents ?? true} onChange={a('deviceEvents')} />}
              {alertOn('printerAlerts') && <ToggleRow title="Drucker" description="Toner oder Tinte fast leer, Papierstau, kein Papier und andere Störungen" value={s.alerts.printerAlerts ?? true} onChange={a('printerAlerts')} />}
              {alertOn('newDevices') && <ToggleRow title="Neue Geräte im Netz" description="Ein unbekanntes Gerät meldet sich beim Router. Handys wechseln ihre Adresse und können mehrfach auftauchen" value={s.alerts.newDevices ?? false} onChange={a('newDevices')} />}
              {alertOn('proxmoxDown') && <ToggleRow title="Proxmox" description="Proxmox nicht erreichbar" value={s.alerts.proxmoxDown} onChange={a('proxmoxDown')} />}
              {alertOn('backupAlerts') && <ToggleRow title="Backups" description="Proxmox-Backup fehlgeschlagen, zu alt oder keins bekannt" value={s.alerts.backupAlerts ?? true} onChange={a('backupAlerts')} />}
              {alertOn('diskHealth') && <ToggleRow title="Festplatten" description="SMART-Fehler, verschlissene SSD, fehlende Platte oder gestörter ZFS-Pool in Proxmox" value={s.alerts.diskHealth ?? true} onChange={a('diskHealth')} />}
              <ToggleRow title="Anmeldungen" description="Anmeldung gesperrt / Anmeldung von neuer IP-Adresse" value={s.alerts.loginAlerts} onChange={a('loginAlerts')} />
              <ToggleRow title="Öffentliche IP" description="Öffentliche IP-Adresse hat sich geändert" value={s.alerts.ipChange} onChange={a('ipChange')} />
              {alertOn('wanDown') && <ToggleRow title="Internet" description="Internet seit zwei Minuten weg / wieder da, mit Dauer" value={s.alerts.wanDown ?? true} onChange={a('wanDown')} />}
            </div>
          </SetCard>}
          {isAdmin() && moduleOn('network') && <NotifyGroups SetCard={SetCard} />}
          {['newEpisodes', 'gameReleases'].some(alertOn) && <SetCard title="Medien" status={on(['newEpisodes', 'gameReleases'])}>
            <div className="set-rows">
              {alertOn('newEpisodes') && <ToggleRow title="Neue Folgen" description="Neue Folge einer Serie, die du schaust oder gesehen hast" value={s.alerts.newEpisodes} onChange={a('newEpisodes')} />}
              {alertOn('gameReleases') && <ToggleRow title="Spiele erscheinen" description="Ein Spiel aus deiner Liste erscheint heute" value={s.alerts.gameReleases ?? true} onChange={a('gameReleases')} />}
            </div>
          </SetCard>}
          {['financeReminder', 'travelReminders'].some(alertOn) && <SetCard title="Erinnerungen" status={on(['financeReminder', 'travelReminders'])} description="Regelmäßige Hinweise. Müllabfuhr und Tageszusammenfassung stellst du unter Planer & Kalender ein.">
            <div className="set-rows">
              {alertOn('financeReminder') && <ToggleRow title="Ausgaben eintragen" description="Wöchentliche Erinnerung, deine Ausgaben in Finanzen zu erfassen" value={s.alerts.financeReminder ?? true} onChange={a('financeReminder')} />}
              {alertOn('financeReminder') && (s.alerts.financeReminder ?? true) && (
                <SetRow title="Erinnerung am" description="Tag und Uhrzeit der Finanz-Erinnerung">
                  <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                    <select value={s.alerts.financeReminderDay ?? 6} onChange={(e) => a('financeReminderDay')(Number(e.target.value))} aria-label="Wochentag" style={{ width: 'auto' }}>
                      {['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'].map((d, i) => <option key={i} value={i}>{d}</option>)}
                    </select>
                    <select value={s.alerts.financeReminderHour ?? 10} onChange={(e) => a('financeReminderHour')(Number(e.target.value))} aria-label="Uhrzeit" style={{ width: 'auto' }}>
                      {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
                    </select>
                    <button type="button" className="btn sm" onClick={() => api.post('/api/finance/reminder/test').then(() => toast('Erinnerung verschickt')).catch((e) => toast(e.message, true))}>Test</button>
                  </span>
                </SetRow>
              )}
              {alertOn('travelReminders') && <ToggleRow title="Reisen" description="Am Abend vorher: Abreise, Check-in, Flüge und Züge, offene Packliste" value={s.alerts.travelReminders ?? true} onChange={a('travelReminders')} />}
              {alertOn('travelReminders') && (s.alerts.travelReminders ?? true) && (
                <SetRow title="Reise-Erinnerung ab" description="Uhrzeit am Vortag">
                  <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                    <select value={s.alerts.travelReminderHour ?? 18} onChange={(e) => a('travelReminderHour')(Number(e.target.value))} aria-label="Uhrzeit" style={{ width: 'auto' }}>
                      {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
                    </select>
                    <button type="button" className="btn sm" onClick={() => api.post('/api/travel/reminder/test').then(() => toast('Erinnerung verschickt')).catch((e) => toast(e.message, true))}>Test</button>
                  </span>
                </SetRow>
              )}
            </div>
          </SetCard>}
          {isAdmin() && <SetCard title="Schwellenwerte" description="Ab wann das Dashboard warnt, für alle Benutzer.">
            <div className="set-rows">
              <NumberRow title="Speicher-Warnung" description="Ab dieser Belegung eines Speichers" unit="%" min={1} max={100} value={s.alerts.diskThreshold} onChange={a('diskThreshold')} />
              {alertOn('deviceLimits') && (s.alerts.deviceLimits ?? true) && (
                <>
                  <NumberRow title="Netzwerkgeräte: CPU" description="0 = aus, pro Gerät änderbar" unit="%" min={0} max={100} value={s.alerts.netCpu ?? 90} onChange={a('netCpu')} />
                  <NumberRow title="Netzwerkgeräte: RAM" description="0 = aus, pro Gerät änderbar" unit="%" min={0} max={100} value={s.alerts.netMem ?? 90} onChange={a('netMem')} />
                  <NumberRow title="Netzwerkgeräte: Temperatur" description="Wärmster Sensor, 0 = aus, pro Gerät änderbar" unit="°C" min={0} max={120} value={s.alerts.netTemp ?? 80} onChange={a('netTemp')} />
                </>
              )}
              {alertOn('printerAlerts') && (s.alerts.printerAlerts ?? true) && (
                <NumberRow title="Drucker: Toner und Tinte" description="Ab diesem Rest, 0 = aus, pro Gerät änderbar" unit="%" min={0} max={100} value={s.alerts.netToner ?? 10} onChange={a('netToner')} />
              )}
              {alertOn('backupAlerts') && (s.alerts.backupAlerts ?? true) && (
                <NumberRow title="Backup zu alt" description="Nach so vielen Tagen ohne neues Backup, 0 = aus" unit="Tage" min={0} max={365} value={s.alerts.backupDays ?? 8} onChange={a('backupDays')} />
              )}
              {alertOn('diskHealth') && (s.alerts.diskHealth ?? true) && (
                <NumberRow title="SSD verschlissen" description="Ab dieser restlichen Lebensdauer, 0 = aus" unit="%" min={0} max={100} value={s.alerts.diskWear ?? 10} onChange={a('diskWear')} />
              )}
              <NumberRow title="Garantie-Warnung" description="So viele Tage vor Ablauf" unit="Tage" min={0} value={s.alerts.warrantyDays} onChange={a('warrantyDays')} />
              <NumberRow title="Zertifikats-Warnung" description="So viele Tage vor Ablauf, 0 = aus" unit="Tage" min={0} value={s.alerts.certDays} onChange={a('certDays')} />
            </div>
          </SetCard>}
          <Result value={result.alerts} />
          {dirty('alerts') && (
            <div className="set-savebar" role="status">
              <span>Ungespeicherte Änderungen</span>
              <div className="spacer" />
              <button className="btn ghost" onClick={() => setS((x) => ({ ...x, alerts: saved.alerts }))} disabled={!!busy}><Undo2 size={15} /> Verwerfen</button>
              <button className="btn primary" onClick={() => save('alerts', '/api/settings/alerts')} disabled={!!busy}>{busy === 'alerts-save' ? 'Speichere…' : 'Speichern'}</button>
            </div>
          )}
        </>
      );
      break;
    }

    case 'security':
      body = (
        <>
          <SetCard icon={KeyRound} title="Passwort ändern"
            actions={<><span className="hint">Andere angemeldete Geräte werden dabei abgemeldet.</span><div className="spacer" />
              <button className="btn primary" onClick={changePassword} disabled={!!busy || !pw.current || !pw.next}>Passwort ändern</button></>}>
            <div className="form-grid">
              <Field field={{ key: 'current', label: 'Aktuelles Passwort', type: 'password', full: true }} value={pw.current} onChange={setPwField} />
              <Field field={{ key: 'next', label: 'Neues Passwort', type: 'password' }} value={pw.next} onChange={setPwField} />
              <Field field={{ key: 'repeat', label: 'Wiederholen', type: 'password' }} value={pw.repeat} onChange={setPwField} />
            </div>
            <Result value={result.pw} />
          </SetCard>
          <TwoFactorSection Section={Section} />
          <SessionsSection Section={Section} />
        </>
      );
      break;

    case 'backup':
      body = (
        <SetCard title="Datenbank"
          description="Lädt ein Archiv mit allen Datenbanken herunter: die gemeinsame (homelab.db) und für jeden Benutzer die private (users/…/personal.db), auch mit den gespeicherten Zugangsdaten. Hochgeladene Dateien und Bilder liegen auf dem Server im Ordner data/ und sind nicht enthalten. Wie du sie zurückspielst, steht in der README."
          actions={<><div className="spacer" /><a className="btn primary" href="/api/backup"><Download size={15} /> Datenbanken herunterladen</a></>} />
      );
      break;

    default:
      body = null;
  }

  return <SubPage key={section} id={section} saved={saved} sec={sec}>{body}</SubPage>;
}
