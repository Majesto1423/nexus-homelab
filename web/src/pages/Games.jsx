import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  BarChart3, Clock, ExternalLink, Gamepad2, Library, Plus, RefreshCw, Search, Star, Trash2, Trophy,
} from 'lucide-react';
import { api } from '../api.js';
import { counted, parseAmount } from '../format.js';
import { Modal, PageSkeleton, toast, useBusy, useLoad } from '../components/ui.jsx';
import { stars } from '../components/RatingPicker.jsx';
import { GAME_STATUS as STATUS, ago, hours, hoursNum, scoreTone } from '../games.js';
import { todayIso } from '../planner.js';
import {
  BarList, DetailPending, PosterCard, RatingNotes, RatingsCard, ResultCard, SearchBar, SearchResults, StatsModal, StatusField, StatusTabs,
  Suggestions, TimelineChart, VS_GROUPS, VsRows, day, makePref, n1, names, useAct, useItem, usePref, useSearch,
} from '../components/Collection.jsx';

const STATUSES = ['playing', 'planned', 'paused', 'done', 'dropped'];
const TABS = [['playing', 'Spiele ich'], ['planned', 'Geplant'], ['paused', 'Pausiert'], ['done', 'Durchgespielt'], ['dropped', 'Abgebrochen'], ['all', 'Alle']];
const SORTS = [
  ['recent', 'Zuletzt aktiv'], ['added', 'Zuletzt hinzugefügt'], ['title', 'Titel'], ['my', 'Meine Bewertung'], ['score', 'IGDB-Wertung'],
  ['time', 'Spielzeit'], ['finished', 'Durchgespielt am'], ['year', 'Erscheinungsjahr'],
];

const pref = makePref('games');
const monthYear = (d) => (d ? new Date(d).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }) : '');
const activity = (g) => Math.max(g.steam?.last_played || 0, g.updated_at || 0);
const steamStore = (appid) => `https://store.steampowered.com/app/${appid}/`;

/* ---------- small pieces ---------- */

function Cover({ url, fallback, title }) {
  const [step, setStep] = useState(0);
  useEffect(() => setStep(0), [url]);
  const src = step === 0 ? url : step === 1 ? fallback : null;
  if (!src) return <div className="mv-noposter"><Gamepad2 size={28} /><span>{title}</span></div>;
  return <img src={src} alt="" loading="lazy" className={step === 1 ? 'gm-wide' : ''} onError={() => setStep((s) => (s === 0 && fallback ? 1 : 2))} />;
}

function Score({ v, big, title }) {
  if (v == null) return null;
  return <span className={`gm-score ${scoreTone(v)} ${big ? 'big' : ''}`} title={title || 'IGDB-Gesamtwertung aus Kritiken und Spielerbewertungen (0–100)'}>{v}</span>;
}

function sub(g) {
  const today = todayIso();
  if (g.status === 'playing') {
    if (g.steam?.last_played) return `zuletzt ${ago(g.steam.last_played)}`;
    if (g.started_on) return `seit ${day(g.started_on)}`;
  }
  if (g.status === 'done' && g.finished_on) return `durchgespielt ${monthYear(g.finished_on)}`;
  if (g.release_date && g.release_date > today) return `erscheint ${day(g.release_date)}`;
  if (g.status === 'planned' && g.owned && !g.minutes) return 'In deiner Bibliothek';
  return [g.year, g.kind || g.genres?.[0]].filter(Boolean).join(' · ');
}

function GameCard({ g, onOpen }) {
  const upcoming = g.release_date && g.release_date > todayIso();
  return (
    <PosterCard title={g.title} sub={sub(g)} coverClass="gm-cover" onOpen={onOpen}>
      <Cover url={g.cover_url} fallback={g.cover_fallback} title={g.title} />
      <div className="mv-badges">
        <Score v={g.total_rating} />
        {g.my_rating && <span className="mv-mine" title="Deine Bewertung"><Star size={11} fill="currentColor" /> {stars(g.my_rating)}</span>}
      </div>
      {g.completed && <span className="mv-flag gm-flag-100" title="100 % geschafft"><Trophy size={12} /><span className="gm-flag-txt"> 100 %</span></span>}
      {!g.completed && upcoming && <span className="mv-flag">Erscheint bald</span>}
      {g.minutes > 0 && <span className="gm-time" title={g.steam ? 'Spielzeit laut Steam' : 'Spielzeit'}><Clock size={11} /> {hours(g.minutes)}</span>}
      {g.status === 'playing' && g.progress != null && <div className="mv-progress" title={`${g.progress} % der üblichen Spieldauer`}><div style={{ width: `${g.progress}%` }} /></div>}
    </PosterCard>
  );
}

function GameResult({ r, onOpen, onAdd, busy }) {
  return (
    <ResultCard r={r} statusMap={STATUS} coverClass="gm-cover" busy={busy} onOpen={onOpen} onAdd={onAdd}
      cover={<Cover url={r.cover_url} title={r.title} />}
      badges={<><Score v={r.total_rating} />{r.owned && <span className="gm-owned">Steam</span>}</>}
      sub={[r.year, r.kind, r.platforms?.slice(0, 2).join(', ')].filter(Boolean).join(' · ')} />
  );
}

/* ---------- suggestions ---------- */

function GameSuggestions({ onOpen, onAdded, version }) {
  const [owned, setOwned] = usePref(pref, 'sugOwned', '0');
  const query = `/api/games/suggestions${owned === '1' ? '?owned=1' : ''}`;
  const hint = (data) => {
    if (data.mode === 'rated') return `Weil dir ${names(data.seeds)} gefallen ${data.seeds.length === 1 ? 'hat' : 'haben'}`;
    if (data.mode === 'played') return `Passend zu ${names(data.seeds)}. Bewerte Spiele mit 7 oder mehr Sternen, dann zählen deine Favoriten stärker.`;
    if (data.mode === 'top') return data.seeds.length ? 'Zu deinen Favoriten gab es nichts Neues. Das wurde in den letzten zwölf Monaten am besten bewertet:' : 'Die am besten bewerteten Spiele der letzten zwölf Monate. Bewerte gespielte Spiele, dann werden die Vorschläge persönlich.';
    return '';
  };
  return (
    <Suggestions pref={pref} query={query} version={version} coverClass="gm-cover" idOf={(r) => r.igdb_id}
      onAdd={(r) => api.post('/api/games', { igdb_id: r.igdb_id, status: 'planned' })}
      onHide={(r) => api.post('/api/games/hidden', { igdb_id: r.igdb_id })}
      onUnhide={() => api.del('/api/games/hidden')}
      onAdded={onAdded} onOpen={onOpen} hint={hint}
      emptyText={(data) => (data.onlyOwned ? 'In deiner Bibliothek ist gerade nichts Passendes.' : 'Gerade keine neuen Vorschläge.')}
      tools={(data) => (data?.owned > 0 || owned === '1') && (
        <button className={`btn sm mv-toggle ${owned === '1' ? 'on' : ''}`} onClick={() => setOwned(owned === '1' ? '0' : '1')} aria-pressed={owned === '1'}
          title="Nur Spiele, die schon in deiner Steam-Bibliothek sind">
          <Library size={14} /> Aus meiner Bibliothek
        </button>
      )}
      renderCover={(r) => (
        <>
          <Cover url={r.cover_url} title={r.title} />
          <div className="mv-badges"><Score v={r.total_rating} /></div>
          {r.owned && <span className="mv-flag own accent gm-flag-owned">Hast du</span>}
        </>
      )} />
  );
}

/* ---------- detail ---------- */

function TimeToBeat({ ttb, minutes }) {
  if (!ttb) return null;
  const parts = [['main', 'Hauptstory'], ['extra', 'mit Nebenaufgaben'], ['full', '100 %']].filter(([k]) => ttb[k]);
  if (!parts.length) return null;
  return (
    <div className="gm-ttb" title={ttb.count ? `Aus ${ttb.count} Angaben von Spielern bei IGDB` : 'Übliche Spieldauer laut IGDB'}>
      <Clock size={14} />
      {parts.map(([k, l]) => <span key={k}><b>{hoursNum(ttb[k])}</b> {l}</span>)}
      {minutes > 0 && ttb.main && <span className="faint">· du: {hours(minutes)}</span>}
    </div>
  );
}

function Detail({ id, preview, platforms, onClose, onChanged }) {
  const [notes, setNotes] = useState('');
  const [time, setTime] = useState('');
  const navigate = useNavigate();
  const own = Boolean(id);
  const { item, setItem, err, texts } = useItem(own ? `/api/games/${id}` : `/api/games/igdb/${preview}`, own, (x) => {
    setNotes(x.notes || '');
    setTime(x.playtime ? String(Math.round((x.playtime / 60) * 10) / 10).replace('.', ',') : '');
  }, onChanged);
  const [busy, act] = useAct(setItem, onChanged);

  const save = (body) => act(() => texts.inTurn(() => api.put(`/api/games/${item.id}`, body)));
  const add = async (status) => {
    const x = await act(() => api.post('/api/games', { igdb_id: item.igdb_id, status }), `„${item.title}“ hinzugefügt`);
    if (x) navigate(`/games/${x.id}`, { replace: true });
  };
  const remove = async () => {
    const steamNote = item.steam_appid ? ' Steam nimmt es auch nicht mehr von selbst auf.' : '';
    if (!window.confirm(`„${item.title}“ aus deiner Liste entfernen? Bewertung und Notizen gehen verloren.${steamNote}`)) return;
    if (await act(() => texts.remove().then(() => true), 'Entfernt')) onClose();
  };
  const typeTime = (text) => {
    setTime(text);
    const h = parseAmount(text);
    if (Number.isNaN(h)) texts.forget('playtime'); else texts.change({ playtime: h === null ? null : Math.round(h * 60) });
  };
  const leaveTime = () => {
    if (Number.isNaN(parseAmount(time))) toast('Bitte die Stunden als Zahl eintragen', true); else texts.flush();
  };

  if (err || !item) return <DetailPending err={err} errTitle="Spiel" onClose={onClose} />;

  const dev = item.companies?.dev?.slice(0, 2).join(', ');
  const meta = [item.release_date ? day(item.release_date) : item.year, item.kind, item.genres?.slice(0, 3).join(', '), dev].filter(Boolean);
  const summary = item.summary_de || item.summary;
  const english = !item.summary_de && item.summary;
  const igdbLink = item.slug ? `https://www.igdb.com/games/${item.slug}` : null;
  const s = item.steam;
  const links = (
    <>
      {igdbLink && <a className="btn ghost" href={igdbLink} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} /> IGDB</a>}
      {item.steam_appid && <a className="btn ghost" href={steamStore(item.steam_appid)} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} /> Steam</a>}
    </>
  );

  return (
    <Modal title={item.title} onClose={onClose} wide asks={false} className="mv-modal gm-modal"
      footer={own ? (
        <>
          <button className="btn ghost danger" onClick={remove} disabled={busy}><Trash2 size={15} /> Entfernen</button>
          <div className="spacer" />
          {links}
          <button className="btn ghost" onClick={() => act(() => api.post(`/api/games/${item.id}/refresh`), 'Aktualisiert')} disabled={busy}><RefreshCw size={15} /> Aktualisieren</button>
        </>
      ) : (
        <>
          {links}
          <div className="spacer" />
          {item.own ? (
            <Link className="btn primary" to={`/games/${item.own.id}`} replace>In deiner Liste öffnen</Link>
          ) : (
            <>
              <button className="btn" onClick={() => add('done')} disabled={busy}>Schon durchgespielt</button>
              <button className="btn" onClick={() => add('playing')} disabled={busy}>Spiele ich gerade</button>
              <button className="btn primary" onClick={() => add('planned')} disabled={busy}><Plus size={15} /> Merken</button>
            </>
          )}
        </>
      )}>
      <div className="mv-hero gm-hero" style={item.art_url ? { '--mv-bg': `url(${item.art_url})` } : undefined}>
        <div className="mv-hero-poster gm-cover"><Cover url={item.cover_url} fallback={item.cover_fallback} title={item.title} /></div>
        <div className="mv-hero-text">
          {item.parent && <div className="mv-orig">{item.kind || 'Erweiterung'} zu {item.parent}</div>}
          <div className="mv-hero-meta">{meta.join(' · ')}</div>
          <div className="mv-scores">
            {item.total_rating != null && (
              <span className="mv-score"><Score v={item.total_rating} big /><small>IGDB gesamt</small></span>
            )}
            {item.critic_rating != null && <span className="mv-score"><span className="gm-sub">Kritiker {n1(item.critic_rating)}</span><small>{item.critic_votes} Tests</small></span>}
            {item.igdb_rating != null && <span className="mv-score"><span className="gm-sub">Spieler {n1(item.igdb_rating)}</span><small>{item.igdb_votes?.toLocaleString('de-DE')} Stimmen</small></span>}
          </div>
          <TimeToBeat ttb={item.ttb} minutes={item.minutes} />
          {item.platforms?.length > 0 && <div className="gm-plats">{item.platforms.slice(0, 8).map((p) => <span key={p}>{p}</span>)}</div>}
        </div>
      </div>

      {summary && <p className="mv-overview">{summary}{english && <span className="faint mv-small"> (Englisch, von IGDB)</span>}</p>}

      {!own && s && (
        <div className="gm-owned-note"><Library size={15} /> In deiner Steam-Bibliothek{s.playtime ? `, ${hours(s.playtime)} gespielt` : ', noch nicht gespielt'}</div>
      )}

      {own && (
        <div className="mv-own">
          <StatusField statuses={STATUSES} statusMap={STATUS} item={item} busy={busy} save={save} />
          <div className="mv-field">
            <span className="mv-label">Spielzeit</span>
            {s ? (
              <div className="gm-steamtime">
                <strong>{hours(s.playtime)}</strong>
                <span className="faint mv-small">
                  laut Steam{s.last_played ? ` · zuletzt ${ago(s.last_played)}` : ''}{s.recent ? ` · ${hours(s.recent)} in den letzten 2 Wochen` : ''}
                </span>
              </div>
            ) : (
              <span className="gm-inline">
                <input className="gm-hours" inputMode="decimal" value={time} onChange={(e) => typeTime(e.target.value)} onBlur={leaveTime}
                  onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} placeholder="0" aria-label="Spielzeit in Stunden" />
                <span className="faint">Stunden</span>
              </span>
            )}
          </div>
          {item.progress != null && ['playing', 'paused'].includes(item.status) && (
            <div className="mv-field">
              <span className="mv-label">Fortschritt</span>
              <div className="gm-progress">
                <div className="bar"><div style={{ width: `${item.progress}%` }} /></div>
                <small className="faint">{item.progress >= 100 ? 'Übliche Spieldauer erreicht' : `etwa ${item.progress} % der üblichen Spieldauer`}</small>
              </div>
            </div>
          )}
          {s?.ach_total > 0 && (
            <div className="mv-field">
              <span className="mv-label">Erfolge</span>
              <div className="gm-progress">
                <div className="bar ok"><div style={{ width: `${Math.round((s.ach_done / s.ach_total) * 100)}%` }} /></div>
                <small className="faint"><Trophy size={12} /> {s.ach_done} von {s.ach_total} ({Math.round((s.ach_done / s.ach_total) * 100)} %)</small>
              </div>
            </div>
          )}
          <div className="mv-field">
            <span className="mv-label">Plattform</span>
            <select aria-label="Plattform" className="gm-select" value={item.platform || ''} disabled={busy} onChange={(e) => save({ platform: e.target.value || null })}>
              <option value="">–</option>
              {[...new Set([...(platforms || []), ...(item.platform ? [item.platform] : [])])].map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
          <div className="mv-field">
            <span className="mv-label">Zeitraum</span>
            <span className="gm-inline gm-dates">
              <label><span className="faint mv-small">angefangen</span>
                <input type="date" value={item.started_on || ''} max={todayIso()} disabled={busy} onChange={(e) => save({ started_on: e.target.value || null })} />
              </label>
              {(item.status === 'done' || item.finished_on) && (
                <label><span className="faint mv-small">durchgespielt</span>
                  <input type="date" value={item.finished_on || ''} max={todayIso()} disabled={busy} onChange={(e) => save({ finished_on: e.target.value || null })} />
                </label>
              )}
            </span>
          </div>
          <div className="mv-field">
            <span className="mv-label">Extras</span>
            <span className="gm-inline">
              <label className="gm-check"><input type="checkbox" checked={item.completed} disabled={busy} onChange={(e) => save({ completed: e.target.checked })} /> 100 % geschafft</label>
              <label className="gm-check" title="Für Multiplayer- und Dauerspiele ohne Ende: keine Spieldauer-Anzeige"><input type="checkbox" checked={item.endless} disabled={busy} onChange={(e) => save({ endless: e.target.checked })} /> Endlos (Multiplayer)</label>
            </span>
          </div>
          <RatingNotes item={item} save={save} texts={texts} notes={notes} onNotes={(v) => { setNotes(v); texts.change({ notes: v }); }} placeholder="Was dir gefallen hat, welches Ende, Build, mit wem gespielt …" />
        </div>
      )}
    </Modal>
  );
}

/* ---------- Steam import ---------- */

const guess = (g) => {
  if (!g.playtime) return 'planned';
  if (g.last_played && Date.now() - g.last_played < 14 * 86400000) return 'playing';
  return 'paused';
};

function SteamImport({ onClose, onDone }) {
  const [lib, setLib] = useState(null);
  const [err, setErr] = useState('');
  const [picked, setPicked] = useState(() => new Map()); // appid → status
  const [filter, setFilter] = useState('played');
  const [q, setQ] = useState('');
  const [job, setJob] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const poll = useRef(null);
  const [busy, once] = useBusy();

  const load = useCallback(() => api.get('/api/games/steam/library').then(setLib).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => () => clearInterval(poll.current), []);
  // the first sync after setting up Steam runs in the background
  useEffect(() => {
    if (!lib?.running) return undefined;
    const t = setTimeout(load, 2500);
    return () => clearTimeout(t);
  }, [lib, load]);

  const sync = async () => {
    setSyncing(true);
    try { await api.post('/api/games/steam/sync'); await load(); } catch (e) { toast(e.message, true); } finally { setSyncing(false); }
  };

  const items = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (lib?.items || []).filter((g) => (filter === 'all' || (filter === 'played' ? g.playtime > 0 : !g.playtime))
      && (!needle || g.name.toLowerCase().includes(needle)));
  }, [lib, filter, q]);

  const toggle = (g) => setPicked((m) => {
    const n = new Map(m);
    if (n.has(g.appid)) n.delete(g.appid); else n.set(g.appid, guess(g));
    return n;
  });
  const setStatus = (appid, st) => setPicked((m) => new Map(m).set(appid, st));
  const allShown = items.length > 0 && items.every((g) => picked.has(g.appid));
  const toggleAll = () => setPicked((m) => {
    const n = new Map(m);
    for (const g of items) { if (allShown) n.delete(g.appid); else if (!n.has(g.appid)) n.set(g.appid, guess(g)); }
    return n;
  });
  const setAll = (st) => setPicked((m) => new Map([...m.keys()].map((k) => [k, st])));

  const start = once(async () => {
    try {
      const s = await api.post('/api/games/steam/import', { items: [...picked].map(([appid, status]) => ({ appid, status })) });
      setJob(s);
      let missed = 0;
      poll.current = setInterval(async () => {
        try {
          const x = await api.get('/api/games/steam/import');
          missed = 0;
          setJob(x);
          if (!x.running) {
            clearInterval(poll.current);
            const ok = x.done - x.failed.length;
            toast(`${ok} ${ok === 1 ? 'Spiel' : 'Spiele'} übernommen${x.failed.length ? `, ${x.failed.length} fehlgeschlagen` : ''}`, x.failed.length > 0 && ok === 0);
            onDone();
            onClose();
          }
        } catch (e) {
          missed += 1;
          if (missed < 5) return; // the import runs on the server, a lost answer does not matter
          clearInterval(poll.current);
          setJob(null); // otherwise the window could not be closed any more
          toast(`Stand des Imports unbekannt, er läuft auf dem Server weiter: ${e.message}`, true);
        }
      }, 1200);
    } catch (e) { toast(e.message, true); }
  });

  const running = job?.running;
  return (
    <Modal title="Aus Steam übernehmen" onClose={running ? undefined : onClose} wide className="gm-import"
      footer={(
        <>
          {picked.size > 0 && !running && (
            <label className="gm-inline faint mv-small">Status für alle
              <select className="gm-select" value="" onChange={(e) => e.target.value && setAll(e.target.value)}>
                <option value="">ändern …</option>
                {STATUSES.map((st) => <option key={st} value={st}>{STATUS[st].label}</option>)}
              </select>
            </label>
          )}
          <div className="spacer" />
          {running && <span className="faint mv-small">{job.done} von {job.total} …</span>}
          <button className="btn primary" onClick={start} disabled={busy || !picked.size || running}>
            {running ? 'Übernehme…' : `${picked.size || ''} ${picked.size === 1 ? 'Spiel' : 'Spiele'} übernehmen`}
          </button>
        </>
      )}>
      <div className="gm-import-body">
        {err && <div className="error-box">{err}</div>}
        {!lib && !err && <div className="mv-eps-loading"><div className="spinner" /></div>}
        {lib && !lib.configured && (
          <div className="empty">Steam ist noch nicht verbunden. <Link to="/settings/games">Einrichten</Link></div>
        )}
        {lib?.configured && (
          <>
            <div className="gm-import-head">
              <span className="faint mv-small">
                {lib.running ? 'Steam wird gerade abgeglichen …' : lib.syncedAt ? `Abgeglichen ${ago(lib.syncedAt)}, ${new Date(lib.syncedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr` : 'Noch nicht abgeglichen'}
                {' · '}{counted(lib.count, 'Spiel', 'Spiele')} bei Steam, {lib.items.length} noch nicht in deiner Liste
              </span>
              <div className="spacer" />
              <button className="btn sm ghost" onClick={sync} disabled={syncing || lib.running}><RefreshCw size={14} /> {syncing ? 'Gleiche ab…' : 'Jetzt abgleichen'}</button>
            </div>
            {lib.error && <div className="error-box">{lib.error}</div>}
            <div className="gm-import-tools">
              <div className="seg">
                {[['played', 'Gespielt'], ['unplayed', 'Ungespielt'], ['all', 'Alle']].map(([v, l]) => (
                  <button key={v} className={filter === v ? 'on' : ''} onClick={() => setFilter(v)}>{l}</button>
                ))}
              </div>
              <div className="search gm-import-search">
                <Search size={15} />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filtern …" aria-label="Filtern" />
              </div>
              <button className="btn sm ghost" onClick={toggleAll} disabled={!items.length}>{allShown ? 'Keins' : 'Alle'} auswählen</button>
            </div>
            {running && <div className="bar"><div style={{ width: `${(job.done / Math.max(1, job.total)) * 100}%` }} /></div>}
            {!items.length && <p className="faint mv-none">{lib.items.length ? 'In dieser Ansicht ist nichts.' : 'Alles aus deiner Steam-Bibliothek ist schon in der Liste.'}</p>}
            <div className="gm-import-list">
              {items.map((g) => {
                const on = picked.has(g.appid);
                return (
                  <div key={g.appid} className={`gm-import-row ${on ? 'on' : ''}`}>
                    <label className="gm-import-main">
                      <input type="checkbox" checked={on} onChange={() => toggle(g)} disabled={running} />
                      <span className="gm-capsule"><img src={`/api/games/steamimg/${g.appid}/capsule_231x87.jpg`} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /></span>
                      <span className="gm-import-text">
                        <strong>{g.name}</strong>
                        <small>{g.playtime ? `${hours(g.playtime)}${g.last_played ? ` · zuletzt ${ago(g.last_played)}` : ''}` : 'Noch nicht gespielt'}{g.ignored ? ' · von dir entfernt' : ''}</small>
                      </span>
                    </label>
                    {on && (
                      <select className="gm-select" value={picked.get(g.appid)} onChange={(e) => setStatus(g.appid, e.target.value)} disabled={running} aria-label={`Status für ${g.name}`}>
                        {STATUSES.map((st) => <option key={st} value={st}>{STATUS[st].label}</option>)}
                      </select>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/* ---------- statistics ---------- */

function TimeTip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="chart-tip">
      <div className="t">{d.label}</div>
      <div><strong>{n1(d.hours)} Std.</strong></div>
      {d.finished > 0 && <div className="faint">{d.finished} durchgespielt</div>}
    </div>
  );
}

function GameStats({ onClose, onOpen }) {
  return (
    <StatsModal url="/api/games/stats" onClose={onClose}>
      {(d) => {
        const t = d.totals;
        const hasTime = d.timeline.some((b) => b.hours > 0);
        return (
          <>
            <div className="mv-kpis">
              <div className="mv-kpi"><span>Durchgespielt</span><strong>{t.finished}</strong><small>{t.completed ? `davon ${t.completed} mit 100 %` : d.year ? `in ${d.year}` : 'insgesamt'}</small></div>
              <div className="mv-kpi"><span>Spielzeit</span><strong>{t.hours} Std.</strong><small>{d.year ? 'laut Steam' : 'insgesamt'}</small></div>
              <div className="mv-kpi"><span>Ø deine Bewertung</span><strong>{n1(d.ratings.mine)}</strong>
                <small>{d.ratings.criticsOnBoth != null ? `IGDB Ø ${n1(d.ratings.criticsOnBoth)} (du: ${n1(d.ratings.mineOnBoth)})` : `${d.ratings.count} bewertet`}</small></div>
              <div className="mv-kpi"><span>Backlog</span><strong>{t.planned}</strong><small>{t.unplayed ? `+ ${t.unplayed} ungespielt bei Steam` : 'geplant'}</small></div>
            </div>

            <section className="card">
              <div className="card-head"><h2>Spielzeit pro {d.year ? 'Monat' : 'Jahr'}</h2></div>
              <div className="card-body mv-chart">
                {!hasTime
                  ? <div className="empty">{d.since ? 'In diesem Zeitraum keine Spielzeit bei Steam.' : 'Sobald Steam verbunden ist, wird die Spielzeit hier Tag für Tag mitgeschrieben.'}</div>
                  : <TimelineChart data={d.timeline} tip={<TimeTip />} />}
              </div>
            </section>

            {d.finishedList.length > 0 && (
              <section className="card">
                <div className="card-head"><h2>{d.year ? `${d.year} durchgespielt` : 'Durchgespielt'}</h2><div className="spacer" /><span className="faint mv-small">{d.finishedList.length} {d.finishedList.length === 1 ? 'Spiel' : 'Spiele'}</span></div>
                <div className="card-body">
                  <div className="mv-sug-row gm-done-row">
                    {d.finishedList.map((g) => (
                      <PosterCard key={g.id} title={g.title} sub={day(g.finished_on)} coverClass="gm-cover" onOpen={() => onOpen(g.id)}>
                        <Cover url={g.cover_url} title={g.title} />
                        <div className="mv-badges"><span />{g.my_rating && <span className="mv-mine"><Star size={11} fill="currentColor" /> {stars(g.my_rating)}</span>}</div>
                        {g.completed && <span className="mv-flag gm-flag-100"><Trophy size={12} /> 100 %</span>}
                      </PosterCard>
                    ))}
                  </div>
                </div>
              </section>
            )}

            <div className="mv-stat-cols">
              <BarList title="Meistgespielt" empty="Noch keine Spielzeit." className="gm-top"
                rows={d.top.map((g) => ({ key: `${g.id}:${g.title}`, label: g.title, value: g.minutes, text: hours(g.minutes), tip: `${g.title}: ${hours(g.minutes)}` }))} />
              <BarList title="Lieblingsgenres" empty="Noch keine gespielten Spiele."
                rows={d.genres.map((g) => ({ key: g.name, label: g.name, value: g.n, tip: `${g.name}: ${counted(g.n, 'Spiel', 'Spiele')}` }))} />
            </div>

            <div className="mv-stat-cols">
              <RatingsCard ratings={d.ratings} noun={['Spiel', 'Spiele']} />
              <section className="card">
                <div className="card-head"><h2>Du und IGDB</h2></div>
                <div className="card-body">
                  {!d.ratings.higher.length && !d.ratings.lower.length && <div className="faint mv-small">Nichts Auffälliges.</div>}
                  {VS_GROUPS.filter(([k]) => d.ratings[k].length).map(([k, label]) => (
                    <div key={k} className="gm-vs-block">
                      <div className="mv-label mv-vs-head">{label}</div>
                      <VsRows list={d.ratings[k]} source="IGDB" other={(x) => x.critics} />
                    </div>
                  ))}
                </div>
              </section>
            </div>
            <p className="faint mv-small">
              Durchgespielt zählt am eingetragenen Datum. Die Spielzeit pro Monat kommt aus dem Steam-Abgleich alle zwei Stunden{d.since ? ` (seit ${day(d.since)})` : ''}; ältere Spielzeit steckt nur in „Gesamt“.
            </p>
          </>
        );
      }}
    </StatsModal>
  );
}

/* ---------- page ---------- */

export default function Games() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { data, error, reload: load } = useLoad('games', (signal) => api.get('/api/games', signal));
  const [tab, setTab] = usePref(pref, 'tab', '');
  const [sort, setSort] = usePref(pref, 'sort', 'recent');
  const [q, setQ] = useState('');
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [sugVersion, setSugVersion] = useState(0);
  const [showStats, setShowStats] = useState(false);
  const showImport = params.get('import') === '1';
  const setShowImport = (v) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set('import', '1'); else n.delete('import'); return n; }, { replace: true });


  // IGDB search, debounced
  const term = q.trim();
  const igdb = data?.igdb;
  const { results, setResults, searching, searchErr } = useSearch(term.length >= 2 && igdb ? `/api/games/search?q=${encodeURIComponent(term)}` : null);

  const items = data?.items || [];
  const counts = useMemo(() => {
    const c = { all: items.length };
    for (const g of items) c[g.status] = (c[g.status] || 0) + 1;
    return c;
  }, [items]);
  const activeTab = tab && (tab === 'all' || counts[tab]) ? tab : counts.playing ? 'playing' : 'all';

  const shown = useMemo(() => {
    const needle = term.toLowerCase();
    const list = items.filter((g) => (needle ? `${g.title} ${g.franchise || ''}`.toLowerCase().includes(needle) : activeTab === 'all' || g.status === activeTab));
    const by = {
      recent: (a, b) => activity(b) - activity(a),
      added: (a, b) => (b.added_at || 0) - (a.added_at || 0),
      title: (a, b) => a.title.localeCompare(b.title, 'de'),
      my: (a, b) => (b.my_rating || 0) - (a.my_rating || 0) || activity(b) - activity(a),
      score: (a, b) => (b.total_rating || 0) - (a.total_rating || 0),
      time: (a, b) => (b.minutes || 0) - (a.minutes || 0),
      finished: (a, b) => String(b.finished_on || '').localeCompare(String(a.finished_on || '')) || activity(b) - activity(a),
      year: (a, b) => (b.year || 0) - (a.year || 0),
    }[sort] || (() => 0);
    return list.sort(by);
  }, [items, term, activeTab, sort]);

  const addResult = async (r) => {
    setBusy(true);
    try {
      const x = await api.post('/api/games', { igdb_id: r.igdb_id, status: 'planned' });
      setResults((list) => list?.map((y) => (y.igdb_id === r.igdb_id ? { ...y, own: { id: x.id, status: x.status } } : y)));
      toast(`„${r.title}“ gemerkt`);
      await load();
    } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };

  // ratings may have changed in the detail view; new suggestions once it closes
  const closeDetail = () => { setPreview(null); setSugVersion((v) => v + 1); if (id) navigate('/games'); };
  const steam = data?.steam;

  return (
    <div className="mv-page gm-page">
      <div className="page-head">
        <h1>Spiele</h1>
        {data && <span className="sub">{items.length} {items.length === 1 ? 'Spiel' : 'Spiele'} in deiner Liste</span>}
        <div className="spacer" />
        {steam?.configured && <button className="btn" onClick={() => setShowImport(true)}><Library size={16} /> Steam-Bibliothek</button>}
        <button className="btn" onClick={() => setShowStats(true)}><BarChart3 size={16} /> Statistik</button>
      </div>

      <SearchBar q={q} setQ={setQ} searching={searching} placeholder={igdb ? 'Spiele suchen …' : 'In deiner Liste suchen …'}
        sorts={SORTS} sort={sort} setSort={setSort} showSort={!term} />

      {!data && <PageSkeleton compact error={error} onRetry={load} />}

      {data && !igdb && (
        <div className="card mv-setup">
          <Gamepad2 size={22} />
          <div>
            <strong>IGDB noch nicht verbunden</strong>
            <span>Für Suche, Cover, Spieldauer und Vorschläge brauchst du eine kostenlose Twitch-Developer-App (Client-ID und Client-Secret).</span>
          </div>
          <Link className="btn primary" to="/settings/games">Einrichten</Link>
        </div>
      )}
      {data && igdb && !steam?.configured && (
        <div className="card mv-setup">
          <Library size={22} />
          <div>
            <strong>Steam verbinden</strong>
            <span>Dann kommen deine Bibliothek und die Spielzeit automatisch, und was du neu spielst, landet von selbst unter „Spiele ich“.</span>
          </div>
          <Link className="btn" to="/settings/games">Einrichten</Link>
        </div>
      )}
      {data && steam?.configured && steam.error && <div className="error-box">Steam-Abgleich: {steam.error}</div>}

      {data && igdb && !term && (
        <GameSuggestions version={sugVersion} onAdded={load} onOpen={(r) => setPreview(r.igdb_id)} />
      )}

      {data && !term && (
        <StatusTabs tabs={TABS} counts={counts} active={activeTab} onChange={setTab} />
      )}

      {data && term && <h2 className="mv-section">In deiner Liste</h2>}
      {data && (shown.length ? (
        <div className="mv-grid">
          {shown.map((g) => <GameCard key={g.id} g={g} onOpen={() => navigate(`/games/${g.id}`)} />)}
        </div>
      ) : term ? (
        <p className="faint mv-none">Nichts in deiner Liste gefunden.</p>
      ) : (
        <div className="card empty">
          <Gamepad2 size={30} />
          <div>{counts.all ? 'In dieser Ansicht ist nichts.' : 'Deine Liste ist noch leer.'}</div>
          {igdb && <div className="faint">Oben nach einem Spiel suchen und auf „Merken“ tippen{steam?.configured ? ' oder Spiele aus deiner Steam-Bibliothek übernehmen' : ''}.</div>}
          {steam?.configured && !counts.all && <button className="btn primary" onClick={() => setShowImport(true)}><Library size={15} /> Steam-Bibliothek öffnen</button>}
        </div>
      ))}

      {term && igdb && (
        <SearchResults source="IGDB" term={term} results={results} searchErr={searchErr}>
          {results?.map((r) => (
            <GameResult key={r.igdb_id} r={r} busy={busy} onAdd={addResult}
              onOpen={() => (r.own ? navigate(`/games/${r.own.id}`) : setPreview(r.igdb_id))} />
          ))}
        </SearchResults>
      )}

      <p className="mv-credit">
        Spieldaten, Cover und Spieldauer von <a href="https://www.igdb.com" target="_blank" rel="noopener noreferrer">IGDB.com</a>.
        Bibliothek, Spielzeit und deutsche Beschreibungen von Steam. Dieses Portal ist weder von Twitch noch von Valve unterstützt.
      </p>

      {showStats && <GameStats onClose={() => setShowStats(false)} onOpen={(gid) => { setShowStats(false); navigate(`/games/${gid}`); }} />}
      {showImport && <SteamImport onClose={() => setShowImport(false)} onDone={load} />}
      {(id || preview) && <Detail key={id || `igdb:${preview}`} id={id} preview={preview} platforms={data?.platforms} onClose={closeDetail} onChanged={load} />}
    </div>
  );
}
