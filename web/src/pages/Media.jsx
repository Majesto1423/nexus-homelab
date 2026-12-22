import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  BarChart3, Check, ChevronDown, ChevronRight, Clapperboard, ExternalLink, Film, MonitorPlay, ListChecks, Plus, RefreshCw, Star, Trash2, Tv,
} from 'lucide-react';
import { api } from '../api.js';
import { Modal, PageSkeleton, toast } from '../components/ui.jsx';
import { img, epLabel } from '../media.js';
import { stars } from '../components/RatingPicker.jsx';
import {
  BarList, DetailPending, PosterCard, RatingNotes, RatingsCard, ResultCard, SearchBar, SearchResults, StatsModal, StatusField, StatusTabs,
  Suggestions, TimelineChart, VS_GROUPS, VsRows, day, makePref, n1, names, useAct, useItem, usePref, useSearch,
} from '../components/Collection.jsx';

const one = (v) => (v == null ? '–' : Number(v).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const votes = (n) => (n >= 1e6 ? `${(n / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 1 })} Mio.` : n >= 1000 ? `${Math.round(n / 1000).toLocaleString('de-DE')} Tsd.` : String(n));
const aired = (d) => Boolean(d) && d <= new Date().toISOString().slice(0, 10);

const STATUS = {
  watching: { label: 'Schaue ich', short: 'Schaue ich', tone: 'accent' },
  planned: { label: 'Geplant', short: 'Geplant', tone: '' },
  paused: { label: 'Pausiert', short: 'Pausiert', tone: 'warn' },
  done: { label: 'Gesehen', short: 'Gesehen', tone: 'ok' },
  dropped: { label: 'Abgebrochen', short: 'Abgebr.', tone: 'err' },
};
const STATUS_FOR = { tv: ['watching', 'planned', 'paused', 'done', 'dropped'], movie: ['planned', 'done', 'dropped'] };
const TABS = [['watching', 'Schaue ich'], ['planned', 'Geplant'], ['paused', 'Pausiert'], ['done', 'Gesehen'], ['dropped', 'Abgebrochen'], ['all', 'Alle']];
const SORTS = [
  ['recent', 'Zuletzt aktiv'], ['added', 'Zuletzt hinzugefügt'], ['title', 'Titel'], ['my', 'Meine Bewertung'], ['imdb', 'IMDb-Bewertung'], ['year', 'Erscheinungsjahr'],
];

const pref = makePref('media');

const activity = (m) => Math.max(m.progress?.last?.at || 0, m.updated_at || 0, m.watched_at || 0);
const pct = (p) => (p?.aired ? Math.round((p.watched / p.aired) * 100) : 0);

function ImdbBadge({ imdb, imdbId, small }) {
  if (!imdb) return null;
  const body = <><b>IMDb</b> {one(imdb.rating)}</>;
  const title = `${one(imdb.rating)}/10 bei ${imdb.votes.toLocaleString('de-DE')} Stimmen`;
  return imdbId && !small
    ? <a className="mv-imdb" href={`https://www.imdb.com/title/${imdbId}/`} target="_blank" rel="noopener noreferrer" title={title} onClick={(e) => e.stopPropagation()}>{body}</a>
    : <span className={`mv-imdb ${small ? 'sm' : ''}`} title={title}>{body}</span>;
}

function Poster({ path, title, kind, size }) {
  const [failed, setFailed] = useState(false);
  const src = img(path, size);
  if (!src || failed) {
    const Icon = kind === 'tv' ? Tv : Film;
    return <div className="mv-noposter"><Icon size={28} /><span>{title}</span></div>;
  }
  return <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} />;
}

/* ---------- streaming services ---------- */

function ServiceLogo({ p, size = 22 }) {
  return p.logo
    ? <img className="mv-logo" src={img(p.logo, 'w92')} width={size} height={size} alt={p.name} title={p.name} loading="lazy" />
    : <span className="mv-logo txt" style={{ width: size, height: size }} title={p.name}>{p.name.slice(0, 1)}</span>;
}

// Jellyfin's mark: a small gradient triangle in its colors, drawn here instead of loading the logo
function JellyfinMark({ size = 22 }) {
  const g = `mv-jf-${useId().replace(/:/g, '')}`;
  return (
    <svg className="mv-logo mv-jf" width={size} height={size} viewBox="0 0 24 24" role="img" aria-label="Jellyfin">
      <defs>
        <linearGradient id={g} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#aa5cc3" />
          <stop offset="1" stopColor="#00a4dc" />
        </linearGradient>
      </defs>
      <rect width="24" height="24" fill="#101522" />
      <path d="M12 4.5 4.6 18.2c-.4.8.1 1.3.9 1.3h13c.8 0 1.3-.5.9-1.3L12 4.5Zm0 6.2 3.3 6.1H8.7L12 10.7Z" fill={`url(#${g})`} />
    </svg>
  );
}

// small logos of the own services on a poster; Jellyfin first, it is the own library
function OnMine({ list, jellyfin }) {
  if (!list?.length && !jellyfin) return null;
  const names = [jellyfin && 'Jellyfin', ...(list || []).map((p) => p.name)].filter(Boolean);
  return (
    <span className="mv-on" title={jellyfin ? `Verfügbar: ${names.join(', ')}` : `Im Abo: ${names.join(', ')}`}>
      {jellyfin && <JellyfinMark size={22} />}
      {(list || []).slice(0, jellyfin ? 1 : 2).map((p) => <ServiceLogo key={p.id} p={p} size={22} />)}
    </span>
  );
}

function JellyfinRow({ jf }) {
  if (!jf) return null;
  return (
    <div className="mv-where-row">
      <span className="mv-label">Eigene Bibliothek</span>
      <div className="mv-where-list">
        <a className="mv-prov mine mv-jf-link" href={jf.url} target="_blank" rel="noopener noreferrer" title="In Jellyfin öffnen">
          <JellyfinMark size={24} />
          <span>In Jellyfin abspielen</span>
          <ExternalLink size={13} />
        </a>
      </div>
    </div>
  );
}

function WhereToWatch({ kind, tmdbId, jellyfin }) {
  const [p, setP] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let alive = true;
    api.get(`/api/media/providers/${kind}/${tmdbId}`).then((x) => alive && setP(x)).catch((e) => alive && setErr(e.message));
    return () => { alive = false; };
  }, [kind, tmdbId]);

  const mine = new Set(p?.mine || []);
  const groups = p ? [['flat', 'Im Abo / gratis'], ['rent', 'Leihen'], ['buy', 'Kaufen']].filter(([k]) => p[k].length) : [];
  return (
    <div className="mv-where">
      <h3><MonitorPlay size={16} /> Wo läuft das?</h3>
      <JellyfinRow jf={jellyfin} />
      {err && <p className="faint mv-small">{err}</p>}
      {!p && !err && <div className="spinner sm" />}
      {p && !groups.length && <p className="faint mv-small">Gerade bei keinem Streamingdienst verfügbar.</p>}
      {groups.map(([k, label]) => (
        <div key={k} className="mv-where-row">
          <span className="mv-label">{label}</span>
          <div className="mv-where-list">
            {p[k].map((x) => (
              <span key={x.id} className={`mv-prov ${mine.has(x.id) ? 'mine' : ''} ${k === 'flat' ? '' : 'compact'}`} title={mine.has(x.id) ? `${x.name}: hast du` : x.name}>
                <ServiceLogo p={x} size={k === 'flat' ? 24 : 26} />
                {k === 'flat' && <span>{x.name}</span>}
                {mine.has(x.id) && <Check size={12} className="mv-prov-check" />}
              </span>
            ))}
          </div>
        </div>
      ))}
      {p && (
        <p className="mv-where-foot">
          Streaming-Daten von JustWatch{p.link && <> · <a href={p.link} target="_blank" rel="noopener noreferrer">Alle Angebote ansehen</a></>}
        </p>
      )}
    </div>
  );
}

/* ---------- cards ---------- */

function sub(m) {
  const kind = m.kind === 'tv' ? 'Serie' : 'Film';
  if (m.kind === 'tv' && m.progress) {
    const p = m.progress;
    if (m.status === 'watching' && p.next) return `Weiter mit ${epLabel(p.next.season, p.next.episode)}`;
    if (p.aired && p.watched >= p.aired && m.status !== 'dropped') {
      return m.next_air ? `Neue Folge ${day(m.next_air.date)}` : `${kind} · alles gesehen`;
    }
    if (p.watched) return `${p.watched} von ${p.aired} Folgen`;
  }
  return [m.year, kind].filter(Boolean).join(' · ');
}

function MediaCard({ m, onOpen, onNext, busy }) {
  const p = m.progress;
  const newEpisodes = m.kind === 'tv' && m.status === 'done' && p && p.watched < p.aired;
  return (
    <PosterCard title={m.title} sub={sub(m)} onOpen={onOpen}>
      <Poster path={m.poster} title={m.title} kind={m.kind} />
      <div className="mv-badges">
        <ImdbBadge imdb={m.imdb} small />
        {m.my_rating && <span className="mv-mine" title="Deine Bewertung"><Star size={11} fill="currentColor" /> {stars(m.my_rating)}</span>}
      </div>
      {newEpisodes && <span className="mv-flag">Neue Folgen</span>}
      {!newEpisodes && ['planned', 'watching', 'paused'].includes(m.status) && <OnMine list={m.mine} jellyfin={Boolean(m.jellyfin)} />}
      {m.status === 'watching' && p?.next && onNext && (
        <button className="mv-next" disabled={busy} title={`${epLabel(p.next.season, p.next.episode)} als gesehen markieren`}
          onClick={(e) => { e.stopPropagation(); onNext(m); }}>
          <Check size={14} /> {epLabel(p.next.season, p.next.episode)}
        </button>
      )}
      {m.kind === 'tv' && p?.aired > 0 && p.watched > 0 && <div className="mv-progress"><div style={{ width: `${pct(p)}%` }} /></div>}
    </PosterCard>
  );
}

function MediaResult({ r, onOpen, onAdd, busy }) {
  return (
    <ResultCard r={r} statusMap={STATUS} busy={busy} onOpen={onOpen} onAdd={onAdd}
      cover={<Poster path={r.poster} title={r.title} kind={r.kind} />}
      badges={<ImdbBadge imdb={r.imdb} small />}
      sub={[r.year, r.kind === 'tv' ? 'Serie' : 'Film'].filter(Boolean).join(' · ')} />
  );
}

/* ---------- suggestions ---------- */

function MediaSuggestions({ onOpen, onAdded, version, services }) {
  const [kind, setKind] = usePref(pref, 'sugKind', 'movie');
  const [onlyMine, setOnlyMine] = usePref(pref, 'sugMine', '0');
  const query = `/api/media/suggestions?kind=${kind}${onlyMine === '1' && services ? '&mine=1' : ''}`;
  const what = kind === 'tv' ? 'Serien' : 'Filme';
  const hint = (data) => {
    if (data.mode === 'rated') return `Weil dir ${names(data.seeds)} gefallen ${data.seeds.length === 1 ? 'hat' : 'haben'}`;
    if (data.mode === 'watched') return `Passend zu ${names(data.seeds)}. Bewerte ${what} mit 7 oder mehr Sternen, dann zählen deine Favoriten stärker.`;
    if (data.mode === 'trending') return data.seeds.length ? 'Zu deinen Favoriten gab es nichts Neues. Das ist diese Woche beliebt:' : `Diese Woche beliebt. Bewerte gesehene ${what}, dann werden die Vorschläge persönlich.`;
    return '';
  };
  return (
    <Suggestions pref={pref} query={query} version={version} idOf={(r) => r.tmdb_id}
      onAdd={(r) => api.post('/api/media', { kind: r.kind, tmdb_id: r.tmdb_id, status: 'planned' })}
      onHide={(r) => api.post('/api/media/hidden', { kind: r.kind, tmdb_id: r.tmdb_id })}
      onUnhide={() => api.del(`/api/media/hidden?kind=${kind}`)}
      onAdded={onAdded} onOpen={onOpen} hint={hint}
      emptyText={(data) => (data.onlyMine ? 'Gerade nichts Passendes bei deinen Diensten.' : 'Gerade keine neuen Vorschläge.')}
      tools={() => (
        <>
          {services > 0 && (
            <button className={`btn sm mv-toggle ${onlyMine === '1' ? 'on' : ''}`} onClick={() => setOnlyMine(onlyMine === '1' ? '0' : '1')} aria-pressed={onlyMine === '1'}
              title="Nur Titel, die bei deinen Streamingdiensten im Abo sind">
              <MonitorPlay size={14} /> Meine Dienste
            </button>
          )}
          <div className="seg">
            {[['movie', 'Filme'], ['tv', 'Serien']].map(([v, l]) => (
              <button key={v} className={kind === v ? 'on' : ''} onClick={() => setKind(v)}>{l}</button>
            ))}
          </div>
        </>
      )}
      renderCover={(r) => (
        <>
          <Poster path={r.poster} title={r.title} kind={r.kind} />
          <div className="mv-badges"><ImdbBadge imdb={r.imdb} small /></div>
          <OnMine list={r.mine} />
        </>
      )} />
  );
}

/* ---------- detail ---------- */

function Season({ item, s, watched, onMark, busy }) {
  const [open, setOpen] = useState(false);
  const [eps, setEps] = useState(null);
  const [err, setErr] = useState('');
  const seenHere = [...watched].filter((k) => k.startsWith(`${s.n}:`)).length;
  const full = s.aired > 0 && seenHere >= s.aired;

  useEffect(() => {
    if (!open || eps) return;
    api.get(`/api/media/${item.id}/season/${s.n}`).then(setEps).catch((e) => setErr(e.message));
  }, [open, eps, item.id, s.n]);

  return (
    <div className={`mv-season ${open ? 'open' : ''}`}>
      <div className="mv-season-head" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        <span className="mv-season-name">
          <strong>{s.name || `Staffel ${s.n}`}</strong>
          <small>
            {seenHere} / {s.aired < s.count ? `${s.aired} (von ${s.count})` : s.count} Folgen
            {s.air_date ? ` · ${s.air_date.slice(0, 4)}` : ''}
          </small>
        </span>
        <div className="mv-season-bar"><div style={{ width: `${s.aired ? (seenHere / s.aired) * 100 : 0}%` }} /></div>
        <button className={`btn sm ${full ? '' : 'ghost'}`} disabled={busy || !s.aired} onClick={(e) => { e.stopPropagation(); onMark({ season: s.n, watched: !full }); }}
          title={full ? 'Staffel als ungesehen markieren' : 'Ganze Staffel als gesehen markieren'}>
          <Check size={14} /> {full ? 'Gesehen' : 'Alle'}
        </button>
      </div>
      {open && (
        <div className="mv-eps">
          {err && <div className="error-box">{err}</div>}
          {!eps && !err && <div className="mv-eps-loading"><div className="spinner" /></div>}
          {eps?.map((e) => {
            const seen = watched.has(`${s.n}:${e.episode}`);
            const out = aired(e.date);
            return (
              <div key={e.episode} className={`mv-ep ${seen ? 'seen' : ''} ${out ? '' : 'future'}`}>
                <button className="mv-ep-check" disabled={busy} aria-pressed={seen}
                  onClick={() => onMark({ season: s.n, episode: e.episode, watched: !seen })}
                  title={seen ? 'Als ungesehen markieren' : 'Als gesehen markieren'}>
                  <Check size={14} />
                </button>
                <span className="mv-ep-main">
                  <strong><span className="faint">{e.episode}.</span> {e.name || `Folge ${e.episode}`}</strong>
                  <small>{[e.date ? day(e.date) : 'Termin offen', e.runtime && `${e.runtime} Min.`].filter(Boolean).join(' · ')}</small>
                </span>
                {!seen && out && (
                  <button className="btn sm icon ghost" disabled={busy} onClick={() => onMark({ season: s.n, episode: e.episode, upTo: true, watched: true })}
                    title="Alles bis hier als gesehen markieren">
                    <ListChecks size={15} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Detail({ id, preview, onClose, onChanged }) {
  const [notes, setNotes] = useState('');
  const navigate = useNavigate();
  const own = Boolean(id);
  const { item, setItem, err, texts } = useItem(own ? `/api/media/${id}` : `/api/media/tmdb/${preview.kind}/${preview.tmdb_id}`, own, (x) => setNotes(x.notes || ''), onChanged);
  const [busy, act] = useAct(setItem, onChanged);

  const watched = useMemo(() => new Set((item?.watched || []).map(([a, b]) => `${a}:${b}`)), [item]);

  const save = (body) => act(() => texts.inTurn(() => api.put(`/api/media/${item.id}`, body)));
  const mark = (body) => act(() => texts.inTurn(() => api.post(`/api/media/${item.id}/episodes`, body)));
  const add = async (status) => {
    const x = await act(() => api.post('/api/media', { kind: item.kind, tmdb_id: item.tmdb_id, status }), `„${item.title}“ hinzugefügt`);
    if (x) navigate(`/media/${x.id}`, { replace: true });
  };
  const remove = async () => {
    if (!window.confirm(`„${item.title}“ aus deiner Liste entfernen? Bewertung und Fortschritt gehen verloren.`)) return;
    if (await act(() => texts.remove().then(() => true), 'Entfernt')) onClose();
  };

  if (err || !item) return <DetailPending err={err} errTitle="Titel" onClose={onClose} />;

  const p = item.progress;
  const meta = [item.year, item.kind === 'tv' ? 'Serie' : 'Film', item.genres?.slice(0, 3).join(', '),
    item.runtime && (item.kind === 'tv' ? `ca. ${item.runtime} Min./Folge` : `${Math.floor(item.runtime / 60)} Std. ${item.runtime % 60} Min.`)].filter(Boolean);
  const seasonsCount = item.seasons?.length || 0;
  const showState = { 'Returning Series': 'läuft noch', Ended: 'abgeschlossen', Canceled: 'abgesetzt', 'In Production': 'in Produktion', Planned: 'angekündigt' }[item.show_status];

  return (
    <Modal title={item.title} onClose={onClose} wide className="mv-modal"
      footer={own ? (
        <>
          <button className="btn ghost danger" onClick={remove} disabled={busy}><Trash2 size={15} /> Entfernen</button>
          <div className="spacer" />
          <a className="btn ghost" href={`https://www.themoviedb.org/${item.kind}/${item.tmdb_id}`} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} /> TMDB</a>
          {item.jellyfin && <a className="btn" href={item.jellyfin.url} target="_blank" rel="noopener noreferrer"><JellyfinMark size={16} /> Abspielen</a>}
          <button className="btn ghost" onClick={() => act(() => api.post(`/api/media/${item.id}/refresh`), 'Aktualisiert')} disabled={busy}><RefreshCw size={15} /> Aktualisieren</button>
        </>
      ) : (
        <>
          <a className="btn ghost" href={`https://www.themoviedb.org/${item.kind}/${item.tmdb_id}`} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} /> TMDB</a>
          <div className="spacer" />
          {item.own ? (
            <Link className="btn primary" to={`/media/${item.own.id}`} replace>In deiner Liste öffnen</Link>
          ) : (
            <>
              <button className="btn" onClick={() => add(item.kind === 'tv' ? 'watching' : 'done')} disabled={busy}>
                {item.kind === 'tv' ? 'Schaue ich gerade' : 'Schon gesehen'}
              </button>
              <button className="btn primary" onClick={() => add('planned')} disabled={busy}><Plus size={15} /> Merken</button>
            </>
          )}
        </>
      )}>
      <div className="mv-hero" style={item.backdrop ? { '--mv-bg': `url(${img(item.backdrop, 'w780')})` } : undefined}>
        <div className="mv-hero-poster"><Poster path={item.poster} title={item.title} kind={item.kind} size="w500" /></div>
        <div className="mv-hero-text">
          {item.original_title && item.original_title !== item.title && <div className="mv-orig">{item.original_title}</div>}
          <div className="mv-hero-meta">{meta.join(' · ')}</div>
          <div className="mv-scores">
            {item.imdb
              ? <span className="mv-score"><ImdbBadge imdb={item.imdb} imdbId={item.imdb_id} /><small>{votes(item.imdb.votes)} Stimmen</small></span>
              : item.imdb_id && <a className="mv-score faint" href={`https://www.imdb.com/title/${item.imdb_id}/`} target="_blank" rel="noopener noreferrer">IMDb öffnen</a>}
            {item.tmdb_rating != null && <span className="mv-score"><span className="mv-tmdb">TMDB {one(item.tmdb_rating)}</span></span>}
          </div>
          {item.kind === 'tv' && (
            <div className="mv-hero-meta">
              {seasonsCount} {seasonsCount === 1 ? 'Staffel' : 'Staffeln'}{showState ? ` · ${showState}` : ''}
              {item.next_air && ` · nächste Folge ${epLabel(item.next_air.season, item.next_air.episode)} am ${day(item.next_air.date)}`}
            </div>
          )}
        </div>
      </div>

      {item.overview && <p className="mv-overview">{item.overview}</p>}

      {(!own || item.jellyfin || ['planned', 'watching', 'paused', 'dropped'].includes(item.status) || item.kind === 'tv') && <WhereToWatch kind={item.kind} tmdbId={item.tmdb_id} jellyfin={item.jellyfin} />}

      {own && (
        <div className="mv-own">
          <StatusField statuses={STATUS_FOR[item.kind]} statusMap={STATUS} item={item} busy={busy} save={save}>
            {item.kind === 'movie' && item.watched_at && <span className="faint mv-small">gesehen am {day(item.watched_at)}</span>}
          </StatusField>
          <RatingNotes item={item} save={save} texts={texts} notes={notes} onNotes={(v) => { setNotes(v); texts.change({ notes: v }); }} placeholder="Was dir gefallen hat, wo du schaust, Empfehlung von …" />
        </div>
      )}

      {own && item.kind === 'tv' && p && (
        <div className="mv-tv">
          <div className="mv-tv-head">
            <div className="mv-tv-sum">
              <strong>{p.watched} von {p.aired} Folgen gesehen</strong>
              <small>{pct(p)} %{p.total > p.aired ? ` · ${p.total - p.aired} Folgen noch nicht erschienen` : ''}{p.last ? ` · zuletzt ${epLabel(p.last.season, p.last.episode)} am ${day(p.last.at)}` : ''}</small>
              <div className="bar"><div style={{ width: `${pct(p)}%` }} /></div>
            </div>
            {p.next && (
              <button className="btn primary" disabled={busy} onClick={() => mark({ season: p.next.season, episode: p.next.episode, watched: true })}>
                <Check size={15} /> {epLabel(p.next.season, p.next.episode)} gesehen
              </button>
            )}
          </div>
          <div className="mv-seasons">
            {item.seasons.map((s) => <Season key={s.n} item={item} s={s} watched={watched} onMark={mark} busy={busy} />)}
          </div>
        </div>
      )}
    </Modal>
  );
}

/* ---------- statistics ---------- */

function StatTip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="chart-tip">
      <div className="t">{d.label}</div>
      <div><strong>{n1(d.hours)} Std.</strong></div>
      <div className="faint">{d.movies} {d.movies === 1 ? 'Film' : 'Filme'} · {d.episodes} {d.episodes === 1 ? 'Folge' : 'Folgen'}</div>
    </div>
  );
}

function MediaStats({ onClose }) {
  return (
    <StatsModal url="/api/media/stats" onClose={onClose}>
      {(d) => {
        const t = d.totals;
        const empty = !t.movies && !t.episodes;
        return (
          <>
            <div className="mv-kpis">
              <div className="mv-kpi"><span>Filme</span><strong>{t.movies}</strong><small>{t.movieHours} Std.</small></div>
              <div className="mv-kpi"><span>Folgen</span><strong>{t.episodes}</strong><small>{t.episodeHours} Std.</small></div>
              <div className="mv-kpi"><span>Stunden</span><strong>{t.hours}</strong><small>geschätzt</small></div>
              <div className="mv-kpi"><span>Ø deine Bewertung</span><strong>{n1(d.ratings.mine)}</strong>
                <small>{d.ratings.imdbOnBoth != null ? `IMDb Ø ${n1(d.ratings.imdbOnBoth)} (du: ${n1(d.ratings.mineOnBoth)})` : `${d.ratings.count} bewertet`}</small></div>
            </div>

            <section className="card">
              <div className="card-head"><h2>Stunden pro {d.year ? 'Monat' : 'Jahr'}</h2></div>
              <div className="card-body mv-chart">
                {empty
                  ? <div className="empty">{d.year ? `${d.year} noch nichts als gesehen markiert.` : 'Noch nichts als gesehen markiert.'}</div>
                  : <TimelineChart data={d.timeline} tip={<StatTip />} />}
              </div>
            </section>

            <div className="mv-stat-cols">
              <BarList title="Lieblingsgenres" empty="Noch keine gesehenen Titel."
                rows={d.genres.map((g) => ({ key: g.name, label: g.name, value: g.n, tip: `${g.name}: ${g.n} Titel` }))} />
              <RatingsCard ratings={d.ratings} noun={['Titel', 'Titel']} />
            </div>

            {(d.ratings.higher.length > 0 || d.ratings.lower.length > 0) && (
              <section className="card">
                <div className="card-head"><h2>Du und IMDb</h2></div>
                <div className="card-body mv-stat-cols">
                  {VS_GROUPS.map(([k, label]) => (
                    <div key={k}>
                      <div className="mv-label mv-vs-head">{label}</div>
                      {!d.ratings[k].length && <div className="faint mv-small">Nichts Auffälliges.</div>}
                      <VsRows list={d.ratings[k]} source="IMDb" other={(x) => x.imdb} />
                    </div>
                  ))}
                </div>
              </section>
            )}
            <p className="faint mv-small">Folgen und Filme zählen an dem Tag, an dem du sie abgehakt hast. Hakst du ältere Staffeln nachträglich ab, landen sie im aktuellen Monat.</p>
          </>
        );
      }}
    </StatsModal>
  );
}

/* ---------- page ---------- */

export default function Media() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = usePref(pref, 'tab', '');
  const [kind, setKind] = usePref(pref, 'kind', 'all');
  const [sort, setSort] = usePref(pref, 'sort', 'recent');
  const [q, setQ] = useState('');
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [sugVersion, setSugVersion] = useState(0);
  const [showStats, setShowStats] = useState(false);
  const [onlyMinePref, setOnlyMinePref] = usePref(pref, 'onlyMine', '0');
  const onlyMine = onlyMinePref === '1';
  const setOnlyMine = (v) => setOnlyMinePref(v ? '1' : '0');

  const load = useCallback(() => api.get('/api/media').then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  // TMDB search, debounced
  const term = q.trim();
  const { results, setResults, searching, searchErr } = useSearch(term.length >= 2 ? `/api/media/search?q=${encodeURIComponent(term)}${kind !== 'all' ? `&kind=${kind}` : ''}` : null);

  const services = (data?.services || 0) + (data?.jellyfin ? 1 : 0);
  const mineFilter = onlyMine && services > 0;
  const items = useMemo(() => (data?.items || []).filter((m) => !mineFilter || m.mine?.length || m.jellyfin), [data, mineFilter]);
  const counts = useMemo(() => {
    const c = { all: 0 };
    for (const m of items) if (kind === 'all' || m.kind === kind) { c[m.status] = (c[m.status] || 0) + 1; c.all++; }
    return c;
  }, [items, kind]);
  const activeTab = tab && (tab === 'all' || counts[tab]) ? tab : counts.watching ? 'watching' : 'all';

  const shown = useMemo(() => {
    const needle = term.toLowerCase();
    const list = items.filter((m) => (kind === 'all' || m.kind === kind)
      && (needle ? `${m.title} ${m.original_title || ''}`.toLowerCase().includes(needle) : activeTab === 'all' || m.status === activeTab));
    const by = {
      recent: (a, b) => activity(b) - activity(a),
      added: (a, b) => (b.added_at || 0) - (a.added_at || 0),
      title: (a, b) => a.title.localeCompare(b.title, 'de'),
      my: (a, b) => (b.my_rating || 0) - (a.my_rating || 0) || activity(b) - activity(a),
      imdb: (a, b) => (b.imdb?.rating || 0) - (a.imdb?.rating || 0),
      year: (a, b) => (b.year || 0) - (a.year || 0),
    }[sort] || (() => 0);
    return list.sort(by);
  }, [items, kind, term, activeTab, sort]);

  const quick = async (fn) => {
    setBusy(true);
    try { await fn(); await load(); } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  const markNext = (m) => quick(async () => {
    await api.post(`/api/media/${m.id}/episodes`, { season: m.progress.next.season, episode: m.progress.next.episode, watched: true });
    toast(`${m.title}: ${epLabel(m.progress.next.season, m.progress.next.episode)} gesehen`);
  });
  const addResult = (r) => quick(async () => {
    const x = await api.post('/api/media', { kind: r.kind, tmdb_id: r.tmdb_id, status: 'planned' });
    setResults((list) => list?.map((y) => (y.kind === r.kind && y.tmdb_id === r.tmdb_id ? { ...y, own: { id: x.id, status: x.status } } : y)));
    toast(`„${r.title}“ gemerkt`);
  });

  // ratings may have changed in the detail view; new suggestions once it closes
  const closeDetail = () => { setPreview(null); setSugVersion((v) => v + 1); if (id) navigate('/media'); };
  const configured = data?.configured;

  return (
    <div className="mv-page">
      <div className="page-head">
        <h1>Filme & Serien</h1>
        {data && <span className="sub">{data.items.length} Titel in deiner Liste</span>}
        <div className="spacer" />
        <button className="btn" onClick={() => setShowStats(true)}><BarChart3 size={16} /> Statistik</button>
        <div className="seg">
          {[['all', 'Alle'], ['tv', 'Serien'], ['movie', 'Filme']].map(([v, l]) => (
            <button key={v} className={kind === v ? 'on' : ''} onClick={() => setKind(v)}>{l}</button>
          ))}
        </div>
      </div>

      <SearchBar q={q} setQ={setQ} searching={searching} placeholder={configured ? 'Filme und Serien suchen …' : 'In deiner Liste suchen …'}
        sorts={SORTS} sort={sort} setSort={setSort} showSort={!term}>
        {!term && services > 0 && (
          <button className={`btn mv-toggle ${mineFilter ? 'on' : ''}`} onClick={() => setOnlyMine(!onlyMine)} aria-pressed={mineFilter}
            title={data?.jellyfin ? 'Nur Titel zeigen, die in deiner Jellyfin-Bibliothek oder bei deinen Streamingdiensten im Abo sind' : 'Nur Titel zeigen, die bei deinen Streamingdiensten im Abo sind'}>
            <MonitorPlay size={15} /> Meine Dienste
          </button>
        )}
      </SearchBar>

      {error && <div className="error-box">{error}</div>}
      {!data && !error && <PageSkeleton />}

      {data && !configured && (
        <div className="card mv-setup">
          <Clapperboard size={22} />
          <div>
            <strong>TMDB noch nicht verbunden</strong>
            <span>Für die Suche, Poster und Episodenlisten brauchst du einen kostenlosen TMDB-Lesezugriffs-Token.</span>
          </div>
          <Link className="btn primary" to="/settings/media">Einrichten</Link>
        </div>
      )}

      {data && configured && !term && (
        <MediaSuggestions version={sugVersion} services={services} onAdded={load} onOpen={(r) => setPreview({ kind: r.kind, tmdb_id: r.tmdb_id })} />
      )}

      {data && !term && (
        <StatusTabs tabs={TABS} counts={counts} active={activeTab} onChange={setTab} />
      )}

      {data && term && <h2 className="mv-section">In deiner Liste</h2>}
      {data && (shown.length ? (
        <div className="mv-grid">
          {shown.map((m) => <MediaCard key={m.id} m={m} busy={busy} onOpen={() => navigate(`/media/${m.id}`)} onNext={markNext} />)}
        </div>
      ) : term ? (
        <p className="faint mv-none">Nichts in deiner Liste gefunden.</p>
      ) : (
        <div className="card empty">
          <Clapperboard size={30} />
          <div>{mineFilter && (data?.items || []).length ? 'Nichts davon läuft gerade bei deinen Diensten.' : counts.all ? 'In dieser Ansicht ist nichts.' : 'Deine Liste ist noch leer.'}</div>
          {configured && <div className="faint">Oben nach einem Film oder einer Serie suchen und auf „Merken“ tippen.</div>}
        </div>
      ))}

      {term && configured && (
        <SearchResults source="TMDB" term={term} results={results} searchErr={searchErr}>
          {results?.map((r) => (
            <MediaResult key={`${r.kind}:${r.tmdb_id}`} r={r} busy={busy} onAdd={addResult}
              onOpen={() => (r.own ? navigate(`/media/${r.own.id}`) : setPreview({ kind: r.kind, tmdb_id: r.tmdb_id }))} />
          ))}
        </SearchResults>
      )}

      <p className="mv-credit">
        Daten und Bilder von <a href="https://www.themoviedb.org" target="_blank" rel="noopener noreferrer">TMDB</a>.
        Dieses Portal nutzt die TMDB-API, ist aber nicht von TMDB unterstützt oder zertifiziert.
        Bewertungen aus den <a href="https://developer.imdb.com/non-commercial-datasets/" target="_blank" rel="noopener noreferrer">IMDb-Datensätzen</a> (nur privat).
      </p>

      {showStats && <MediaStats onClose={() => setShowStats(false)} />}
      {(id || preview) && <Detail key={id || `${preview.kind}:${preview.tmdb_id}`} id={id} preview={preview} onClose={closeDetail} onChanged={load} />}
    </div>
  );
}
