import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, CalendarDays, ChevronLeft, ChevronRight, Clock, Disc3, ExternalLink, Heart, ListMusic, ListOrdered, ListPlus, MessageSquare, Mic, Music, Play, Trophy, RefreshCw, Search, Sparkles, Star, User, X,
} from 'lucide-react';
import { api } from '../api.js';
import { counted } from '../format.js';
import { useFocusInside, useLayer } from '../leave.js';
import { Modal, TabRow, toast, useLoad } from '../components/ui.jsx';
import {
  Controls, DeviceButton, Seek, Stars, VolumeSlider, artistsText, command, control, loadQueue, loadStatus, mmss, playContext, playTracks, queueTrack,
  ratingOf, saveRating, setHeroVisible, starText, useCoverColor, useMusic, useProgress,
} from '../music.jsx';

const TABS = [['home', 'Start'], ['search', 'Suche'], ['library', 'Bibliothek'], ['ratings', 'Bewertungen'], ['review', 'Rückblick']];
const pref = {
  get: (k, d) => { try { return localStorage.getItem(`music.${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`music.${k}`, v); } catch {} },
};
const one = (v) => starText(Math.round(v * 10) / 10);

const useGet = (url) => useLoad(url, (signal) => api.get(url, signal));

// as long as there is nothing to show: a spinner, or what went wrong and the ways out
const Loading = ({ error, onRetry, children }) => (error ? (
  <div className="mu-error" role="alert">
    {error.message}
    <div className="btn-group">
      {error.status !== 404 && <button className="btn sm" onClick={onRetry}>Erneut versuchen</button>}
      {children}
    </div>
  </div>
) : <div className="mu-loading"><div className="spinner" /></div>);
const Cover = ({ src, round, icon: Icon = Disc3, size = 28 }) => (
  <span className={`mu-cover ${round ? 'round' : ''}`}>{src ? <img src={src} alt="" loading="lazy" /> : <Icon size={size} />}</span>
);
const Artists = ({ artists }) => (
  <>{artists.map((a, i) => <span key={a.id || i}>{i > 0 && ', '}{a.id ? <Link to={`/music/artist/${a.id}`} onClick={(e) => e.stopPropagation()}>{a.name}</Link> : a.name}</span>)}</>
);
const RatingBadge = ({ value }) => (value == null ? null : <span className="mu-badge"><Star size={11} fill="currentColor" /> {starText(value)}</span>);

/* ---------- now playing ---------- */

function NowPlaying() {
  const { player, ratings, queue, error } = useMusic();
  const [queueOpen, setQueueOpen] = useState(false);
  const ref = useRef(null);
  const t = player?.track;
  const { progress, duration } = useProgress(player);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const io = new IntersectionObserver(([e]) => setHeroVisible(e.isIntersecting), { threshold: 0.15 });
    io.observe(el);
    return () => { io.disconnect(); setHeroVisible(false); };
  }, []);

  const [lyricsOpen, setLyricsOpen] = useState(false);
  // the queue changes with every track
  useEffect(() => { if (t?.id) loadQueue(); }, [t?.id]);
  const upNext = queue?.items?.[0];
  // "L" toggles the lyrics while something plays
  useEffect(() => {
    const onKey = (e) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'l' || e.key === 'L') setLyricsOpen((o) => !o);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const r = t ? ratingOf(t, { ratings }) : null;
  const toggleLike = () => command(() => api.post('/api/spotify/like', { uri: t.uri, liked: !player.liked }), { liked: !player.liked });

  return (
    <section className={`mu-now ${t ? '' : 'idle'} ${player?.playing ? 'playing' : ''}`} ref={ref}>
      {t?.album?.image && <div className="mu-now-bg" style={{ backgroundImage: `url("${t.album.image}")` }} aria-hidden="true" />}
      <div className="mu-now-inner">
        <Link to={t?.album?.id ? `/music/album/${t.album.id}` : '#'} className="mu-now-cover" aria-label={t?.album?.name || 'Album'} onClick={(e) => !t?.album?.id && e.preventDefault()}>
          <Cover src={t?.album?.image} icon={Music} size={56} />
        </Link>
        <div className="mu-now-body">
          <span className="mu-eyebrow">
            {player?.playing && <span className="mu-eq"><i /><i /><i /></span>}
            {!player ? (error ? 'Keine Antwort' : 'Verbinde …') : !player.active ? 'Gerade läuft nichts' : player.playing ? 'Läuft gerade' : 'Pausiert'}
          </span>
          {t ? (
            <>
              <h2 className="mu-now-title">{t.name}</h2>
              <div className="mu-now-sub"><Artists artists={t.artists} />{t.album?.name && <> · <Link to={`/music/album/${t.album.id}`}>{t.album.name}</Link></>}</div>
              <div className="mu-now-rate">
                <Stars value={r.rating} onChange={(v) => saveRating(t, { rating: v })} size={20} showValue label={`Bewertung für ${t.name}`} />
                {player.liked != null && (
                  <button className={`mu-icon-btn mu-like ${player.liked ? 'on' : ''}`} onClick={toggleLike} aria-pressed={player.liked}
                    title={player.liked ? 'Aus Lieblingssongs entfernen' : 'Zu Lieblingssongs hinzufügen'}>
                    <Heart size={20} fill={player.liked ? 'currentColor' : 'none'} />
                  </button>
                )}
                <button className="mu-lyrics-btn" onClick={() => setLyricsOpen(true)} title="Songtext anzeigen (L)"><Mic size={16} /> Songtext</button>
              </div>
            </>
          ) : (
            <>
              <h2 className="mu-now-title">{player?.episode ? player.episode.name : 'Bereit, wenn du es bist'}</h2>
              <div className="mu-now-sub">{player?.episode ? player.episode.show : (!player && error) || 'Wähle ein Gerät oder starte unten einen Song. Läuft Spotify nirgends, öffne die App kurz auf Handy oder PC.'}</div>
            </>
          )}
          <div className="mu-now-player">
            <Controls player={player} progress={progress} />
            {t && <Seek progress={progress} duration={duration} />}
          </div>
          <div className="mu-now-foot">
            <DeviceButton device={player?.device} up={false} />
            <VolumeSlider device={player?.device} />
            {t && (
              <button className="mu-upnext" onClick={() => setQueueOpen(true)} title="Warteschlange anzeigen">
                {upNext?.album?.image && <img src={upNext.album.image} alt="" />}
                <span><small>Als Nächstes</small><strong>{upNext ? `${upNext.name} · ${artistsText(upNext.artists)}` : 'Warteschlange'}</strong></span>
                <ListOrdered size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
      {lyricsOpen && <Lyrics onClose={() => setLyricsOpen(false)} />}
      {queueOpen && <QueueDrawer onClose={() => setQueueOpen(false)} />}
    </section>
  );
}

/* ---------- queue ---------- */

function QueueDrawer({ onClose }) {
  const { queue, player } = useMusic();
  const tint = useCoverColor(player?.track?.album?.image);
  const [busy, setBusy] = useState(false);
  const refresh = () => { setBusy(true); loadQueue().finally(() => setBusy(false)); };
  useEffect(refresh, []);
  const box = useRef(null);
  useLayer(onClose);
  useFocusInside(box);
  const items = queue?.items || [];
  const current = queue?.current || player?.track;
  return createPortal(
    <div className="mu-drawer-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside ref={box} className="mu-drawer" role="dialog" aria-modal="true" aria-label="Warteschlange" tabIndex={-1} style={tint ? { '--tint': tint } : undefined}>
        <header className="mu-drawer-head">
          <h2>Warteschlange</h2>
          <button className="mu-icon-btn" onClick={refresh} title="Aktualisieren" aria-label="Aktualisieren"><RefreshCw size={16} className={busy ? 'spin' : ''} /></button>
          <button className="mu-icon-btn" onClick={onClose} title="Schließen (Esc)" aria-label="Schließen"><X size={20} /></button>
        </header>
        <div className="mu-drawer-body">
          {current && (
            <>
              <span className="mu-eyebrow">{player?.playing && <span className="mu-eq"><i /><i /><i /></span>} Läuft gerade</span>
              <div className="mu-songs one"><SongCard t={current} onPlay={() => {}} onNote={() => {}} /></div>
            </>
          )}
          <span className="mu-eyebrow">Als Nächstes</span>
          {!queue && <Loading />}
          {queue && !items.length && <p className="mu-empty-line">Danach kommt nichts mehr. Füge Songs mit <ListPlus size={13} /> hinzu.</p>}
          {items.length > 0 && <QueueList items={items} />}
          <p className="mu-drawer-hint">Mit <ListPlus size={13} /> bei einem Song hängst du ihn hinten an. Umsortieren oder Entfernen erlaubt Spotify über die Schnittstelle nicht.</p>
        </div>
      </aside>
    </div>,
    document.body,
  );
}

function QueueList({ items }) {
  const [openNote, modal] = useNote();
  return (
    <>
      <div className="mu-songs one">
        {items.map((t, i) => <SongCard key={t.key || `${t.id}-${i}`} t={t} rank={i + 1} onNote={openNote} onPlay={() => playTracks(items, i)} />)}
      </div>
      {modal}
    </>
  );
}

/* ---------- lyrics ---------- */

// "[01:23.45] text" → [{ t: 83450, text }]
function parseLrc(lrc) {
  const out = [];
  for (const line of String(lrc || '').split(/\r?\n/)) {
    const stamps = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!stamps.length) continue;
    const text = line.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of stamps) out.push({ t: Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000), text });
  }
  return out.sort((a, b) => a.t - b.t);
}

const lyricsCache = new Map();
function Lyrics({ onClose }) {
  const { player } = useMusic();
  const t = player?.track;
  const { progress, duration } = useProgress(player);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const box = useRef(null);
  const listRef = useRef(null);
  const pausedUntil = useRef(0);

  useLayer(onClose);
  useFocusInside(box);
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, []);

  useEffect(() => {
    if (!t) return undefined;
    let alive = true;
    setError('');
    if (lyricsCache.has(t.id)) { setData(lyricsCache.get(t.id)); return undefined; }
    setData(null);
    const q = new URLSearchParams({ name: t.name, artist: t.artists[0]?.name || '', album: t.album?.name || '', duration: t.duration_ms || '' });
    api.get(`/api/spotify/lyrics/${t.id}?${q}`)
      .then((d) => { lyricsCache.set(t.id, d); if (alive) setData(d); })
      .catch((e) => alive && setError(e.message));
    return () => { alive = false; };
  }, [t?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const lines = useMemo(() => parseLrc(data?.synced), [data]);
  // Spotify reports the position slightly late; look a bit ahead
  const at = progress + 300;
  let current = -1;
  for (let i = 0; i < lines.length && lines[i].t <= at; i++) current = i;

  useEffect(() => {
    if (current < 0 || Date.now() < pausedUntil.current) return;
    listRef.current?.querySelector(`[data-i="${current}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [current]);
  // when the user scrolls by hand, stop following for a few seconds
  const holdScroll = () => { pausedUntil.current = Date.now() + 4000; };

  const tint = useCoverColor(t?.album?.image);
  // rendered into <body>, so it sits above the sidebar and the mobile top bar
  return createPortal(
    <div ref={box} className="mu-lyrics" role="dialog" aria-modal="true" aria-label="Songtext" tabIndex={-1} style={tint ? { '--tint': tint } : undefined}>
      {t?.album?.image && <div className="mu-now-bg" style={{ backgroundImage: `url("${t.album.image}")` }} aria-hidden="true" />}
      <header className="mu-lyrics-head">
        <span className="mu-lyrics-cover"><Cover src={t?.album?.image} icon={Music} size={20} /></span>
        <div className="mu-lyrics-meta">
          <strong>{t?.name || 'Gerade läuft nichts'}</strong>
          {t && <span>{artistsText(t.artists)}</span>}
        </div>
        <button className="mu-icon-btn" onClick={onClose} title="Schließen (Esc)" aria-label="Schließen"><X size={22} /></button>
      </header>
      <div className={`mu-lyrics-body ${lines.length ? 'synced' : ''}`} ref={listRef} onWheel={holdScroll} onTouchMove={holdScroll}>
        {!t && <p className="mu-lyrics-msg">Starte einen Song, dann erscheint hier sein Text.</p>}
        {t && error && <p className="mu-lyrics-msg">{error}</p>}
        {t && !data && !error && <div className="mu-loading"><div className="spinner" /></div>}
        {t && data && !data.found && <p className="mu-lyrics-msg">Für diesen Song gibt es noch keinen Songtext.</p>}
        {t && data?.instrumental && !data.plain && !lines.length && <p className="mu-lyrics-msg">♪ Instrumental ♪</p>}
        {lines.length > 0 && (
          <>
            <div className="mu-lyrics-pad" />
            {lines.map((l, i) => (
              <button key={i} data-i={i} className={`mu-line ${i === current ? 'now' : i < current ? 'past' : ''}`}
                onClick={() => { pausedUntil.current = 0; control('seek', l.t, { progress_ms: l.t }); }}>
                {l.text || '♪'}
              </button>
            ))}
            <div className="mu-lyrics-pad" />
          </>
        )}
        {!lines.length && data?.plain && <div className="mu-lyrics-plain">{data.plain}</div>}
      </div>
      <footer className="mu-lyrics-foot">
        {t && <Seek progress={progress} duration={duration} />}
        <Controls player={player} progress={progress} size="sm" />
        <small>{data?.found && <>Songtext von <a href="https://lrclib.net" target="_blank" rel="noopener noreferrer">LRCLIB</a>{!lines.length && data.plain ? ' · nicht synchronisiert' : ''}</>}</small>
      </footer>
    </div>,
    document.body,
  );
}

/* ---------- song building blocks ---------- */

function NoteModal({ track, onClose }) {
  const { ratings } = useMusic();
  const r = ratingOf(track, { ratings });
  const [note, setNote] = useState(r.note || '');
  const [rating, setRating] = useState(r.rating);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const ok = await saveRating(track, { rating, note });
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Modal title="Bewertung" onClose={onClose} className="mu-modal"
      footer={<><a className="btn ghost" href={`https://open.spotify.com/track/${track.id}`} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} /> In Spotify</a>
        <div className="spacer" /><button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn primary" onClick={submit} disabled={busy}>Speichern</button></>}>
      <div className="mu-note-head">
        <Cover src={track.album?.image} icon={Music} size={22} />
        <div><strong>{track.name}</strong><span>{artistsText(track.artists)}{track.album?.name ? ` · ${track.album.name}` : ''}</span></div>
      </div>
      <div className="mu-note-stars">
        <Stars value={rating} onChange={setRating} size={24} showValue label="Deine Bewertung" />
        {rating ? <button className="btn sm ghost" onClick={() => setRating(null)}>Entfernen</button> : null}
      </div>
      <label className="field full">
        <span>Notiz</span>
        <textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Was gefällt dir daran? Wo hast du den Song entdeckt?" maxLength={2000} />
      </label>
    </Modal>
  );
}

// one shared note dialog per list
function useNote() {
  const [noteFor, setNoteFor] = useState(null);
  const modal = noteFor && <NoteModal track={noteFor} onClose={() => setNoteFor(null)} />;
  return [setNoteFor, modal];
}

function PlayOverlay({ current, playing }) {
  return (
    <span className={`mu-play-ov ${current ? 'current' : ''}`}>
      {current && playing ? <span className="mu-eq"><i /><i /><i /></span> : <Play size={18} fill="currentColor" />}
    </span>
  );
}

// a song as a horizontal card: cover, title, artists, stars (grid of these instead of a table)
function SongCard({ t, onPlay, onNote, rank, note }) {
  const { player, ratings } = useMusic();
  const r = ratingOf(t, { ratings });
  const current = player?.track?.id === t.id;
  return (
    <div className={`mu-song ${current ? 'current' : ''} ${t.playable === false ? 'off' : ''}`}>
      {rank != null && <span className="mu-rank">{rank}</span>}
      <button className="mu-song-cover" onClick={onPlay} aria-label={`${t.name} abspielen`} title="Abspielen">
        <Cover src={t.album?.image} icon={Music} size={18} />
        <PlayOverlay current={current} playing={player?.playing} />
      </button>
      <div className="mu-song-text">
        <strong title={t.name}>{t.name}{t.explicit && <span className="mu-explicit" title="Explicit">E</span>}</strong>
        <span><Artists artists={t.artists} /></span>
        {note && r.note && <em title={r.note}>„{r.note}“</em>}
        <Stars value={r.rating} onChange={(v) => saveRating(t, { rating: v })} size={13} label={`Bewertung für ${t.name}`} />
      </div>
      <div className="mu-song-side">
        <span className="mu-song-actions">
          <button className={`mu-icon-btn ${r.note ? 'on' : ''}`} onClick={() => onNote(t)} title={r.note ? `Notiz: ${r.note}` : 'Notiz schreiben'}><MessageSquare size={14} /></button>
          <button className="mu-icon-btn" onClick={() => queueTrack(t)} title="Als Nächstes spielen"><ListPlus size={15} /></button>
        </span>
      </div>
    </div>
  );
}

function SongGrid({ tracks, context, ranked, notes, empty = 'Keine Songs.' }) {
  const [openNote, modal] = useNote();
  if (!tracks?.length) return <p className="mu-empty-line">{empty}</p>;
  return (
    <>
      <div className="mu-songs">
        {tracks.map((t, i) => (
          <SongCard key={`${t.id}-${i}`} t={t} rank={ranked ? i + 1 : null} note={notes} onNote={openNote} onPlay={() => playTracks(tracks, i, context)} />
        ))}
      </div>
      {modal}
    </>
  );
}

// horizontally scrolling shelf with arrow buttons
function Shelf({ title, sub, children, action }) {
  const ref = useRef(null);
  const scroll = (dir) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.8, behavior: 'smooth' });
  return (
    <section className="mu-section">
      <div className="mu-section-head">
        <div><h2>{title}</h2>{sub && <small>{sub}</small>}</div>
        <div className="spacer" />
        {action}
        <button className="mu-icon-btn mu-shelf-arrow" onClick={() => scroll(-1)} aria-label="Zurück"><ChevronLeft size={18} /></button>
        <button className="mu-icon-btn mu-shelf-arrow" onClick={() => scroll(1)} aria-label="Weiter"><ChevronRight size={18} /></button>
      </div>
      <div className="mu-shelf" ref={ref}>{children}</div>
    </section>
  );
}

function SongTile({ t, onPlay }) {
  const { player, ratings } = useMusic();
  const r = ratingOf(t, { ratings });
  const current = player?.track?.id === t.id;
  return (
    <div className={`mu-tile ${current ? 'current' : ''}`}>
      <button className="mu-tile-cover" onClick={onPlay} aria-label={`${t.name} abspielen`}>
        <Cover src={t.album?.image} icon={Music} />
        <PlayOverlay current={current} playing={player?.playing} />
        {r.rating != null && <RatingBadge value={r.rating} />}
      </button>
      <strong title={t.name}>{t.name}</strong>
      <small><Artists artists={t.artists} /></small>
    </div>
  );
}

// big card for rating something you just heard
function RateCard({ t, onPlay }) {
  const { ratings } = useMusic();
  const r = ratingOf(t, { ratings });
  return (
    <div className={`mu-ratecard ${r.rating != null ? 'done' : ''}`}>
      <button className="mu-tile-cover" onClick={onPlay} aria-label={`${t.name} abspielen`}>
        <Cover src={t.album?.image} icon={Music} />
        <PlayOverlay />
      </button>
      <strong title={t.name}>{t.name}</strong>
      <small>{artistsText(t.artists)}</small>
      <Stars value={r.rating} onChange={(v) => saveRating(t, { rating: v })} size={14} label={`Bewertung für ${t.name}`} />
    </div>
  );
}

function CollectionTile({ x, kind }) {
  const sub = kind === 'album'
    ? [x.year, x.type === 'single' ? 'Single' : x.type === 'compilation' ? 'Compilation' : artistsText(x.artists)].filter(Boolean).join(' · ')
    : kind === 'playlist' ? [x.owner, x.total != null && counted(x.total, 'Song', 'Songs')].filter(Boolean).join(' · ')
      : (x.genres.slice(0, 2).join(', ') || 'Künstler');
  return (
    <Link to={`/music/${kind}/${x.id}`} className={`mu-tile ${kind === 'artist' ? 'artist' : ''}`}>
      <span className="mu-tile-cover">
        <Cover src={x.image} round={kind === 'artist'} icon={kind === 'artist' ? User : kind === 'playlist' ? ListMusic : Disc3} />
        {kind !== 'artist' && (
          <button className="mu-fab" title="Abspielen" aria-label={`${x.name} abspielen`} onClick={(e) => { e.preventDefault(); playContext(x.uri); }}>
            <Play size={18} fill="currentColor" />
          </button>
        )}
      </span>
      <strong title={x.name}>{x.name}</strong>
      <small>{sub}</small>
    </Link>
  );
}

const TileGrid = ({ items, kind }) => (items?.length ? <div className="mu-grid">{items.map((x) => <CollectionTile key={x.id} x={x} kind={kind} />)}</div> : null);

function Pills({ value, onChange, options, label }) {
  return (
    <div className="mu-pills" role="group" aria-label={label}>
      {options.map(([v, l]) => <button key={v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

/* ---------- tabs ---------- */

const RANGES = [['short_term', '4 Wochen'], ['medium_term', '6 Monate'], ['long_term', 'Insgesamt']];

function Home() {
  const [range, setRangeState] = useState(() => pref.get('range', 'short_term'));
  const setRange = (v) => { setRangeState(v); pref.set('range', v); };
  const { data, stale, error, reload } = useGet(`/api/spotify/home?range=${range}`);
  const { ratings } = useMusic();
  return (
    <>
      <NowPlaying />
      {!data && <Loading error={error} onRetry={reload} />}
      {data && (() => {
        // keep the cards that were unrated when the page loaded, so a fresh rating does not make them jump away
        const unrated = data.recent.filter((t) => t.rating == null).slice(0, 10);
        const done = unrated.filter((t) => ratingOf(t, { ratings }).rating != null).length;
        return (
          <>
            {unrated.length > 0 && (
              <Shelf title="Noch bewerten" sub={done ? `${done} von ${unrated.length} geschafft` : 'Zuletzt gehört, noch ohne Sterne'}>
                {unrated.map((t, i) => <RateCard key={t.id} t={t} onPlay={() => playTracks(unrated, i)} />)}
              </Shelf>
            )}
            <Shelf title="Zuletzt gehört">
              {data.recent.length ? data.recent.map((t, i) => <SongTile key={t.id} t={t} onPlay={() => playTracks(data.recent, i)} />)
                : <p className="mu-empty-line">Spotify meldet noch keine zuletzt gehörten Songs.</p>}
            </Shelf>
            <section className="mu-section">
              <div className="mu-section-head">
                <div><h2>Deine Top-Songs</h2></div>
                <div className="spacer" />
                <Pills value={range} onChange={setRange} options={RANGES} label="Zeitraum" />
              </div>
              <div className={stale ? 'stale' : ''}><SongGrid tracks={data.top} ranked empty="Für diesen Zeitraum hat Spotify noch keine Top-Songs." /></div>
            </section>
          </>
        );
      })()}
    </>
  );
}

const SEARCH_TYPES = [['track', 'Songs'], ['album', 'Alben'], ['artist', 'Künstler'], ['playlist', 'Playlists']];

function SearchTab() {
  const [q, setQ] = useState(() => sessionStorage.getItem('music.q') || '');
  const [type, setType] = useState(() => sessionStorage.getItem('music.type') || 'track');
  const [term, setTerm] = useState(q.trim());
  const [res, setRes] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setTerm(q.trim()), 350);
    try { sessionStorage.setItem('music.q', q); } catch {}
    return () => clearTimeout(id);
  }, [q]);
  useEffect(() => { try { sessionStorage.setItem('music.type', type); } catch {} }, [type]);
  useEffect(() => {
    setRes(null);
    setError('');
    if (term.length < 2) return undefined;
    let alive = true;
    setBusy(true);
    api.get(`/api/spotify/search?type=${type}&q=${encodeURIComponent(term)}`)
      .then((r) => alive && setRes(r)).catch((e) => alive && setError(e.message)).finally(() => alive && setBusy(false));
    return () => { alive = false; };
  }, [term, type]);

  const more = () => {
    setBusy(true);
    api.get(`/api/spotify/search?type=${type}&q=${encodeURIComponent(term)}&offset=${res.next}`)
      .then((r) => setRes((old) => (old !== res ? old // something else was searched meanwhile
        : { ...r, items: [...old.items, ...r.items.filter((x) => !old.items.some((o) => o.id === x.id))] })))
      .catch((e) => toast(e.message, true)).finally(() => setBusy(false));
  };

  return (
    <>
      <div className="mu-bigsearch">
        <Search size={22} />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Was willst du hören?" aria-label="Suchen"
          onKeyDown={(e) => e.key === 'Escape' && setQ('')} />
        {busy ? <div className="spinner sm" /> : q && <button className="mu-icon-btn" onClick={() => setQ('')} aria-label="Leeren"><X size={18} /></button>}
      </div>
      <Pills value={type} onChange={setType} options={SEARCH_TYPES} label="Suchen nach" />
      <div className="mu-search-results">
        {error && <div className="mu-error">{error}</div>}
        {term.length < 2 && <div className="mu-hint-big"><Sparkles size={26} /><span>Songs, Alben, Künstler oder Playlists</span></div>}
        {res && !res.items.length && <p className="mu-empty-line">Keine Treffer für „{term}“.</p>}
        {res && res.items.length > 0 && (type === 'track' ? <SongGrid tracks={res.items} /> : <TileGrid items={res.items} kind={type} />)}
        {res?.next != null && res.items.length < res.total && <button className="mu-more" onClick={more} disabled={busy}>Mehr laden</button>}
      </div>
    </>
  );
}

function Library() {
  const [view, setViewState] = useState(() => pref.get('library', 'playlists'));
  const setView = (v) => { setViewState(v); pref.set('library', v); };
  return (
    <>
      <Pills value={view} onChange={setView} options={[['playlists', 'Playlists'], ['saved', 'Lieblingssongs']]} label="Bibliothek" />
      <div className="mu-search-results">{view === 'playlists' ? <Playlists /> : <Saved />}</div>
    </>
  );
}

function Playlists() {
  const { data, error, reload } = useGet('/api/spotify/playlists');
  if (!data) return <Loading error={error} onRetry={reload} />;
  if (!data.length) return <div className="mu-hint-big"><ListMusic size={26} /><span>Du hast noch keine Playlists.</span></div>;
  return <TileGrid items={data} kind="playlist" />;
}

function Saved() {
  const { data, error, reload, setData } = useGet('/api/spotify/saved');
  const [busy, setBusy] = useState(false);
  if (!data) return <Loading error={error} onRetry={reload} />;
  const more = () => {
    setBusy(true);
    api.get(`/api/spotify/saved?offset=${data.next}`).then((r) => setData({ ...r, items: [...data.items, ...r.items] }))
      .catch((e) => toast(e.message, true)).finally(() => setBusy(false));
  };
  return (
    <>
      <div className="mu-section-head">
        <div><h2>{data.total} Lieblingssongs</h2></div>
        <div className="spacer" />
        {data.items.length > 0 && <button className="mu-play-all" onClick={() => playTracks(data.items, 0)}><Play size={16} fill="currentColor" /> Abspielen</button>}
      </div>
      <SongGrid tracks={data.items} empty="Noch keine Lieblingssongs." />
      {data.next != null && <button className="mu-more" onClick={more} disabled={busy}>Mehr laden</button>}
    </>
  );
}

/* ---------- ratings ---------- */

const MINS = [[0, 'Alle'], [6, 'ab 6 ★'], [8, 'ab 8 ★'], [9, 'ab 9 ★'], [10, '10 ★']];
const RSORTS = [['rating', 'Beste zuerst'], ['recent', 'Zuletzt bewertet'], ['artist', 'Künstler'], ['title', 'Titel'], ['year', 'Erscheinungsjahr']];
const sortFns = {
  rating: (a, b) => (b.rating ?? -1) - (a.rating ?? -1) || b.updated_at - a.updated_at,
  recent: (a, b) => b.updated_at - a.updated_at,
  artist: (a, b) => artistsText(a.artists).localeCompare(artistsText(b.artists), 'de') || a.name.localeCompare(b.name, 'de'),
  title: (a, b) => a.name.localeCompare(b.name, 'de'),
  year: (a, b) => (b.year || 0) - (a.year || 0) || (b.rating ?? -1) - (a.rating ?? -1),
};

function BestPlaylist({ info, onChange }) {
  const [min, setMin] = useState(info.min);
  const [busy, setBusy] = useState(false);
  useEffect(() => setMin(info.min), [info.min]);
  const sync = async () => {
    setBusy(true);
    try {
      const r = await api.post('/api/spotify/best-playlist/sync', { min });
      onChange(r);
      toast(`Playlist mit ${counted(r.count, 'Song', 'Songs')} gespeichert`);
    } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };
  const setAuto = (auto) => api.put('/api/spotify/best-playlist', { auto }).then(onChange).catch((e) => toast(e.message, true));
  return (
    <div className="mu-glass mu-best">
      <span className="mu-eyebrow">Bestenliste</span>
      <strong>Nexus ★ ab {starText(min)}</strong>
      <p>Alle Songs ab dieser Bewertung als private Spotify-Playlist, überall hörbar.</p>
      <div className="mu-best-row">
        <select value={min} onChange={(e) => setMin(Number(e.target.value))} aria-label="Mindestbewertung" className="mu-select">
          {[6, 7, 7.5, 8, 8.5, 9, 9.5, 10].map((v) => <option key={v} value={v}>ab {starText(v)} Sternen</option>)}
        </select>
        <button className="mu-play-all" onClick={sync} disabled={busy}><RefreshCw size={15} className={busy ? 'spin' : ''} /> {info.id ? 'Aktualisieren' : 'Anlegen'}</button>
        {info.url && <a className="mu-icon-btn" href={info.url} target="_blank" rel="noopener noreferrer" title="In Spotify öffnen"><ExternalLink size={16} /></a>}
      </div>
      {info.id && (
        <label className="mu-check">
          <input type="checkbox" checked={info.auto} onChange={(e) => setAuto(e.target.checked)} /> Nach jeder Bewertung automatisch aktualisieren
        </label>
      )}
      {info.syncedAt && <small>Zuletzt aktualisiert {new Date(info.syncedAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}</small>}
      {info.error && <div className="mu-error">Automatische Aktualisierung fehlgeschlagen: {info.error}</div>}
    </div>
  );
}

function Ratings() {
  const { data, error, reload: load, setData } = useGet('/api/spotify/ratings');
  const { ratings: local } = useMusic();
  const [q, setQ] = useState('');
  const [min, setMinState] = useState(() => Number(pref.get('min', 0)));
  const [sort, setSortState] = useState(() => pref.get('rsort', 'rating'));
  const setMin = (v) => { setMinState(v); pref.set('min', v); };
  const setSort = (v) => { setSortState(v); pref.set('rsort', v); };

  const items = useMemo(() => (data?.items || []).map((t) => (local[t.id] ? { ...t, ...local[t.id] } : t)), [data, local]);
  useEffect(() => {
    if (data && Object.keys(local).some((id) => !data.items.some((t) => t.id === id) && local[id].rating != null)) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local]);

  const rated = useMemo(() => items.filter((t) => t.rating != null), [items]);
  const stats = useMemo(() => {
    const dist = Array.from({ length: 10 }, (_, i) => rated.filter((t) => Math.ceil(t.rating) === i + 1).length);
    const avg = rated.length ? rated.reduce((s, t) => s + t.rating, 0) / rated.length : 0;
    const byArtist = new Map();
    for (const t of rated) {
      for (const a of t.artists) {
        const e = byArtist.get(a.id || a.name) || { id: a.id, name: a.name, n: 0, sum: 0, image: t.album?.image };
        e.n += 1; e.sum += t.rating;
        byArtist.set(a.id || a.name, e);
      }
    }
    const artists = [...byArtist.values()].filter((a) => a.n >= 2).map((a) => ({ ...a, avg: a.sum / a.n }))
      .sort((a, b) => b.avg - a.avg || b.n - a.n).slice(0, 8);
    const tens = rated.filter((t) => t.rating === 10).length;
    const covers = [...rated].sort(sortFns.rating).map((t) => t.album?.image).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).slice(0, 4);
    return { dist, avg, artists, tens, covers };
  }, [rated]);

  if (!data) return <Loading error={error} onRetry={load} />;

  if (!items.length) {
    return (
      <div className="mu-hint-big">
        <Star size={28} />
        <span>Du hast noch keine Songs bewertet.</span>
        <small>Unter „Start“ warten die zuletzt gehörten Songs auf deine Sterne.</small>
      </div>
    );
  }

  const needle = q.trim().toLowerCase();
  const shown = items
    .filter((t) => (min ? t.rating != null && t.rating >= min : true))
    .filter((t) => !needle || `${t.name} ${artistsText(t.artists)} ${t.album?.name || ''} ${t.note || ''}`.toLowerCase().includes(needle))
    .sort(sortFns[sort] || sortFns.rating);
  const maxDist = Math.max(1, ...stats.dist);

  return (
    <>
      <section className="mu-stats-hero">
        <div className="mu-mosaic" aria-hidden="true">{stats.covers.map((c) => <img key={c} src={c} alt="" />)}</div>
        <div className="mu-stat"><strong>{rated.length}</strong><span>Songs bewertet</span></div>
        <div className="mu-stat"><strong>{rated.length ? one(stats.avg) : '–'}</strong><span>Sterne im Schnitt</span></div>
        <div className="mu-stat"><strong>{stats.tens}</strong><span>volle 10 Sterne</span></div>
        <div className="mu-dist" aria-label="Verteilung">
          {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => (
            <button key={n} className={min === n ? 'on' : ''} onClick={() => setMin(min === n ? 0 : n)} title={`Ab ${n} Sternen zeigen`}>
              <span>{n}★</span><i><b style={{ width: `${(stats.dist[n - 1] / maxDist) * 100}%` }} /></i><small>{stats.dist[n - 1]}</small>
            </button>
          ))}
        </div>
      </section>

      {stats.artists.length > 0 && (
        <Shelf title="Lieblingskünstler" sub="nach Durchschnitt, ab 2 bewerteten Songs">
          {stats.artists.map((a, i) => (
            <Link key={a.id || a.name} to={a.id ? `/music/artist/${a.id}` : '#'} className="mu-artist-chip">
              <span className="mu-artist-rank">{i + 1}</span>
              <Cover src={a.image} round icon={User} size={18} />
              <span><strong>{a.name}</strong><small>{counted(a.n, 'Song', 'Songs')} · ★ {one(a.avg)}</small></span>
            </Link>
          ))}
        </Shelf>
      )}

      <div className="mu-ratings">
        <div className="mu-ratings-main">
          <div className="mu-filterbar">
            <div className="mu-bigsearch sm">
              <Search size={17} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="In Bewertungen und Notizen suchen" aria-label="Bewertungen durchsuchen" />
            </div>
            <Pills value={min} onChange={setMin} options={MINS} label="Mindestbewertung" />
          </div>
          <div className="mu-section-head">
            <div><h2>{shown.length} {shown.length === 1 ? 'Song' : 'Songs'}</h2></div>
            <div className="spacer" />
            <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sortierung" className="mu-select">
              {RSORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            {shown.length > 0 && <button className="mu-play-all" onClick={() => playTracks(shown, 0)}><Play size={16} fill="currentColor" /> Alle abspielen</button>}
          </div>
          <SongGrid tracks={shown} ranked={sort === 'rating' && !needle} notes empty="Keine Bewertungen passen zum Filter." />
        </div>
        <BestPlaylist info={data.playlist} onChange={(p) => setData((d) => ({ ...d, playlist: p }))} />
      </div>
    </>
  );
}

/* ---------- year in review ---------- */

const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

function Review({ year: yearParam }) {
  const { data, error, reload, setData } = useGet('/api/spotify/ratings');
  const { ratings: local } = useMusic();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  const all = useMemo(() => (data?.items || []).map((t) => (local[t.id] ? { ...t, ...local[t.id] } : t)).filter((t) => t.rating != null && t.rated_at), [data, local]);
  const years = useMemo(() => [...new Set(all.map((t) => new Date(t.rated_at).getFullYear()))].sort((a, b) => b - a), [all]);
  const now = new Date().getFullYear();
  const year = Number(yearParam) || (years.includes(now) ? now : years[0]) || now;

  const r = useMemo(() => {
    const list = all.filter((t) => new Date(t.rated_at).getFullYear() === year)
      .sort((a, b) => b.rating - a.rating || a.rated_at - b.rated_at);
    const artists = new Map();
    for (const t of list) for (const a of t.artists) {
      const e = artists.get(a.id || a.name) || { id: a.id, name: a.name, n: 0, sum: 0, image: t.album?.image };
      e.n += 1; e.sum += t.rating; artists.set(a.id || a.name, e);
    }
    const topArtists = [...artists.values()].map((a) => ({ ...a, avg: a.sum / a.n }))
      .sort((a, b) => b.n - a.n || b.avg - a.avg).slice(0, 6);
    const months = MONTHS.map((_, m) => {
      const inMonth = list.filter((t) => new Date(t.rated_at).getMonth() === m);
      return { n: inMonth.length, avg: inMonth.length ? inMonth.reduce((s, t) => s + t.rating, 0) / inMonth.length : null };
    });
    const minutes = Math.round(list.reduce((s, t) => s + (t.duration_ms || 0), 0) / 60000);
    const avg = list.length ? list.reduce((s, t) => s + t.rating, 0) / list.length : 0;
    const best = months.reduce((b, m, i) => (m.n > (months[b]?.n || 0) ? i : b), 0);
    return { list, topArtists, months, minutes, avg, artistCount: artists.size, bestMonth: list.length ? best : null };
  }, [all, year]);

  if (!data) return <Loading error={error} onRetry={reload} />;
  if (!all.length) {
    return <div className="mu-hint-big"><Trophy size={28} /><span>Noch kein Rückblick.</span><small>Bewerte Songs, dann entsteht hier dein Musikjahr.</small></div>;
  }

  const top = r.list.slice(0, 10);
  const song = top[0];
  const maxMonth = Math.max(1, ...r.months.map((m) => m.n));
  const savedId = data.yearPlaylists?.[year];
  const savePlaylist = async () => {
    setBusy(true);
    try {
      const p = await api.post(`/api/spotify/review/${year}/playlist`, { limit: 50 });
      setData((d) => ({ ...d, yearPlaylists: { ...(d.yearPlaylists || {}), [year]: p.id } }));
      toast(`„Nexus Rückblick ${year}“ mit ${counted(p.count, 'Song', 'Songs')} gespeichert`);
    } catch (e) { toast(e.message, true); } finally { setBusy(false); }
  };

  return (
    <div className="mu-review">
      {years.length > 1 && (
        <Pills value={year} onChange={(y) => navigate(`/music/review/${y}`)} options={years.map((y) => [y, String(y)])} label="Jahr" />
      )}

      <section className="mu-review-hero">
        <div className="mu-review-mosaic" aria-hidden="true">{top.slice(0, 6).map((t, i) => t.album?.image && <img key={i} src={t.album.image} alt="" />)}</div>
        <span className="mu-eyebrow"><CalendarDays size={14} /> Rückblick</span>
        <h2>Dein Musikjahr {year}</h2>
        {r.list.length ? (
          <div className="mu-review-stats">
            <div><strong>{r.list.length}</strong><span>Songs bewertet</span></div>
            <div><strong>{one(r.avg)}</strong><span>Sterne im Schnitt</span></div>
            <div><strong>{r.artistCount}</strong><span>Künstler</span></div>
            <div><strong>{r.minutes.toLocaleString('de-DE')}</strong><span>Minuten Musik</span></div>
          </div>
        ) : <p>In {year} hast du noch keine Songs bewertet.</p>}
        {r.list.length > 0 && (
          <div className="mu-hero-actions">
            <button className="mu-play-all" onClick={() => playTracks(top, 0)}><Play size={16} fill="currentColor" /> Top 10 abspielen</button>
            <button className="mu-more inline" onClick={savePlaylist} disabled={busy}>
              <RefreshCw size={15} className={busy ? 'spin' : ''} /> {savedId ? 'Playlist aktualisieren' : 'Als Playlist speichern'}
            </button>
            {savedId && <a className="mu-icon-btn" href={`https://open.spotify.com/playlist/${savedId}`} target="_blank" rel="noopener noreferrer" title="In Spotify öffnen"><ExternalLink size={17} /></a>}
          </div>
        )}
      </section>

      {song && (
        <section className="mu-soty">
          {song.album?.image && <div className="mu-now-bg" style={{ backgroundImage: `url("${song.album.image}")` }} aria-hidden="true" />}
          <button className="mu-soty-cover" onClick={() => playTracks(top, 0)} aria-label={`${song.name} abspielen`}>
            <Cover src={song.album?.image} icon={Music} size={48} /><PlayOverlay />
          </button>
          <div className="mu-soty-body">
            <span className="mu-eyebrow"><Trophy size={14} /> Dein Song des Jahres</span>
            <h3>{song.name}</h3>
            <div className="mu-now-sub"><Artists artists={song.artists} />{song.album?.name && <> · {song.album.name}</>}</div>
            <Stars value={song.rating} readOnly size={18} showValue />
            {song.note && <blockquote>„{song.note}“</blockquote>}
            <small>Bewertet am {new Date(song.rated_at).toLocaleDateString('de-DE', { dateStyle: 'long' })}</small>
          </div>
        </section>
      )}

      {top.length > 1 && (
        <section className="mu-section">
          <div className="mu-section-head"><div><h2>Deine Top 10</h2><small>Beste Bewertung zuerst, bei Gleichstand der früher entdeckte Song</small></div></div>
          <ol className="mu-top10">
            {top.map((t, i) => (
              <li key={t.id}>
                <span className="mu-top10-n">{i + 1}</span>
                <button className="mu-top10-cover" onClick={() => playTracks(top, i)} aria-label={`${t.name} abspielen`}>
                  <Cover src={t.album?.image} icon={Music} /><PlayOverlay />
                </button>
                <div className="mu-song-text">
                  <strong>{t.name}</strong>
                  <span><Artists artists={t.artists} /></span>
                  <span className="mu-top10-stars"><Star size={12} fill="currentColor" /> {starText(t.rating)}</span>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {r.list.length > 0 && (
        <div className="mu-review-grid">
          <section className="mu-glass mu-months">
            <span className="mu-eyebrow"><Clock size={14} /> Dein Jahr Monat für Monat</span>
            {r.bestMonth != null && <strong>Am meisten bewertet im {['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'][r.bestMonth]}</strong>}
            <div className="mu-month-bars">
              {r.months.map((m, i) => (
                <div key={i} className={`mu-month ${i === r.bestMonth ? 'best' : ''}`} title={m.n ? `${MONTHS[i]}: ${counted(m.n, 'Song', 'Songs')}, ★ ${one(m.avg)}` : `${MONTHS[i]}: keine`}>
                  <small>{m.n || ''}</small>
                  <i style={{ height: `${(m.n / maxMonth) * 100}%` }} />
                  <span>{MONTHS[i]}</span>
                </div>
              ))}
            </div>
          </section>
          {r.topArtists.length > 0 && (
            <section className="mu-glass mu-review-artists">
              <span className="mu-eyebrow"><User size={14} /> Deine Künstler {year}</span>
              {r.topArtists.map((a, i) => (
                <Link key={a.id || a.name} to={a.id ? `/music/artist/${a.id}` : '#'} className="mu-review-artist">
                  <span className="mu-artist-rank">{i + 1}</span>
                  <Cover src={a.image} round icon={User} size={16} />
                  <span><strong>{a.name}</strong><small>{a.n} {a.n === 1 ? 'Song' : 'Songs'} · ★ {one(a.avg)}</small></span>
                </Link>
              ))}
            </section>
          )}
        </div>
      )}

      {r.list.length > 10 && (
        <section className="mu-section">
          <div className="mu-section-head"><div><h2>Weitere Songs aus {year}</h2><small>Platz 11 bis {r.list.length}</small></div></div>
          <SongGrid tracks={r.list.slice(10)} notes />
        </section>
      )}
    </div>
  );
}

/* ---------- detail pages ---------- */

const TO_MUSIC = <Link className="btn sm" to="/music">Zur Musik</Link>;

function DetailHero({ image, round, kind, title, sub, onPlay, url, children }) {
  const navigate = useNavigate();
  return (
    <section className="mu-hero">
      {image && <div className="mu-now-bg" style={{ backgroundImage: `url("${image}")` }} aria-hidden="true" />}
      <button className="mu-back" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/music'))}><ArrowLeft size={16} /> Zurück</button>
      <div className="mu-now-inner">
        <span className="mu-now-cover"><Cover src={image} round={round} icon={round ? User : Disc3} size={56} /></span>
        <div className="mu-now-body">
          <span className="mu-eyebrow">{kind}</span>
          <h1 className="mu-now-title">{title}</h1>
          <div className="mu-now-sub">{sub}</div>
          <div className="mu-hero-actions">
            {onPlay && <button className="mu-fab big" onClick={onPlay} title="Abspielen" aria-label="Abspielen"><Play size={24} fill="currentColor" /></button>}
            {url && <a className="mu-icon-btn" href={url} target="_blank" rel="noopener noreferrer" title="In Spotify öffnen"><ExternalLink size={18} /></a>}
            {children}
          </div>
        </div>
      </div>
    </section>
  );
}

// album and playlist songs: light rows, no table columns
function TrackRows({ tracks, context, numbered }) {
  const { player, ratings } = useMusic();
  const [openNote, modal] = useNote();
  if (!tracks.length) return <p className="mu-empty-line">Keine Songs.</p>;
  return (
    <>
      <ol className="mu-rows">
        {tracks.map((t, i) => {
          const r = ratingOf(t, { ratings });
          const current = player?.track?.id === t.id;
          return (
            <li key={`${t.id}-${i}`} className={`mu-trow ${current ? 'current' : ''}`} onDoubleClick={() => playTracks(tracks, i, context)}>
              <button className="mu-trow-n" onClick={() => playTracks(tracks, i, context)} aria-label={`${t.name} abspielen`}>
                <span>{current && player?.playing ? <span className="mu-eq"><i /><i /><i /></span> : numbered ? i + 1 : <Cover src={t.album?.image} icon={Music} size={14} />}</span>
                <Play size={15} fill="currentColor" />
              </button>
              <div className="mu-song-text">
                <strong>{t.name}{t.explicit && <span className="mu-explicit">E</span>}</strong>
                <span><Artists artists={t.artists} /></span>
              </div>
              <Stars value={r.rating} onChange={(v) => saveRating(t, { rating: v })} size={12} label={`Bewertung für ${t.name}`} />
              <span className="mu-song-actions">
                <button className={`mu-icon-btn ${r.note ? 'on' : ''}`} onClick={() => openNote(t)} title={r.note ? `Notiz: ${r.note}` : 'Notiz schreiben'}><MessageSquare size={14} /></button>
                <button className="mu-icon-btn" onClick={() => queueTrack(t)} title="Als Nächstes spielen"><ListPlus size={15} /></button>
              </span>
              <span className="mu-trow-time">{mmss(t.duration_ms)}</span>
            </li>
          );
        })}
      </ol>
      {modal}
    </>
  );
}

function avgOf(tracks, local) {
  const r = tracks.map((t) => ratingOf(t, { ratings: local }).rating).filter((v) => v != null);
  return r.length ? { n: r.length, avg: r.reduce((a, b) => a + b, 0) / r.length } : null;
}
const longDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? new Date(d).toLocaleDateString('de-DE', { dateStyle: 'long' }) : d);

function AlbumView({ id, onCover }) {
  const { data: a, error, reload } = useGet(`/api/spotify/album/${id}`);
  const { ratings } = useMusic();
  useEffect(() => { onCover(a?.image || null); }, [a, onCover]);
  if (!a) return <Loading error={error} onRetry={reload}>{TO_MUSIC}</Loading>;
  const total = a.tracks.reduce((s, t) => s + (t.duration_ms || 0), 0);
  const avg = avgOf(a.tracks, ratings);
  return (
    <>
      <DetailHero image={a.image} kind={a.type === 'single' ? 'Single' : 'Album'} title={a.name}
        sub={<><Artists artists={a.artists} /> · {a.year} · {counted(a.tracks.length, 'Song', 'Songs')} · {mmss(total)}</>}
        onPlay={() => playContext(a.uri)} url={`https://open.spotify.com/album/${a.id}`}>
        {avg && <span className="mu-badge lg"><Star size={13} fill="currentColor" /> {one(avg.avg)} · {avg.n} von {a.tracks.length} bewertet</span>}
      </DetailHero>
      <TrackRows tracks={a.tracks} context={a.uri} numbered />
      {a.label && <p className="mu-credit">{longDate(a.release_date)} · {a.label}</p>}
    </>
  );
}

function ArtistView({ id, onCover }) {
  const { data: a, error, reload } = useGet(`/api/spotify/artist/${id}`);
  useEffect(() => { onCover(a?.image || null); }, [a, onCover]);
  if (!a) return <Loading error={error} onRetry={reload}>{TO_MUSIC}</Loading>;
  return (
    <>
      <DetailHero image={a.image} round kind="Künstler" title={a.name} sub={a.genres.slice(0, 3).join(' · ')}
        onPlay={() => playContext(a.uri)} url={`https://open.spotify.com/artist/${a.id}`} />
      {a.rated.length > 0 && (
        <section className="mu-section"><div className="mu-section-head"><div><h2>Deine Bewertungen</h2></div></div><SongGrid tracks={a.rated} ranked /></section>
      )}
      {a.albums.length > 0 && <Shelf title="Alben">{a.albums.map((x) => <CollectionTile key={x.id} x={x} kind="album" />)}</Shelf>}
      {a.singles.length > 0 && <Shelf title="Singles und EPs">{a.singles.map((x) => <CollectionTile key={x.id} x={x} kind="album" />)}</Shelf>}
    </>
  );
}

// playlist descriptions come with HTML entities and sometimes links; show them as plain text
const plainText = (html) => new DOMParser().parseFromString(html, 'text/html').body.textContent || '';

function PlaylistView({ id, onCover }) {
  const { data: p, error, reload } = useGet(`/api/spotify/playlist/${id}`);
  const { ratings } = useMusic();
  useEffect(() => { onCover(p?.image || null); }, [p, onCover]);
  if (!p) return <Loading error={error} onRetry={reload}>{TO_MUSIC}</Loading>;
  const avg = avgOf(p.tracks, ratings);
  return (
    <>
      <DetailHero image={p.image} kind="Playlist" title={p.name}
        sub={<>{p.description && <span className="mu-desc">{plainText(p.description)}</span>}{[p.owner, p.total != null && counted(p.total, 'Song', 'Songs')].filter(Boolean).join(' · ')}</>}
        onPlay={() => playContext(p.uri)} url={`https://open.spotify.com/playlist/${p.id}`}>
        {avg && <span className="mu-badge lg"><Star size={13} fill="currentColor" /> {one(avg.avg)} · {avg.n} bewertet</span>}
      </DetailHero>
      {p.restricted
        ? <div className="mu-hint-big"><ListMusic size={26} /><span>Spotify zeigt die Songs nur bei eigenen Playlists.</span><small>Abspielen geht trotzdem.</small></div>
        : <TrackRows tracks={p.tracks} context={p.uri} />}
    </>
  );
}

/* ---------- page ---------- */

export default function MusicPage() {
  const { tab = 'home', id } = useParams();
  const navigate = useNavigate();
  const { status, player } = useMusic();
  const [error, setError] = useState(null);
  const [detailCover, setDetailCover] = useState(null);
  const load = () => { setError(null); loadStatus().catch(setError); };
  useEffect(load, []);

  const detail = { album: AlbumView, artist: ArtistView, playlist: PlaylistView }[tab];
  const isDetail = Boolean(detail && id);
  useEffect(() => { if (!isDetail) setDetailCover(null); }, [isDetail]);
  // the page takes its accent from the open album/artist, otherwise from what is playing
  const tint = useCoverColor(isDetail ? detailCover : player?.track?.album?.image);
  const style = tint ? { '--tint': tint } : undefined;

  if (!status) return <div className="mu-page"><Loading error={error} onRetry={load} /></div>;

  if (!status.connected) {
    return (
      <div className="mu-page">
        <div className="mu-setup">
          <span className="mu-setup-icon"><Music size={34} /></span>
          <h1>Deine Musik, mit Sternen</h1>
          <p>Verbinde dein Spotify-Konto, um hier zu suchen, abzuspielen und Songs zu bewerten.</p>
          <Link className="mu-play-all" to="/settings/spotify">Spotify verbinden</Link>
        </div>
      </div>
    );
  }

  if (isDetail) {
    const View = detail;
    return <div className="mu-page" style={style}><View key={id} id={id} onCover={setDetailCover} /></div>;
  }
  const active = TABS.some(([v]) => v === tab) ? tab : 'home';

  return (
    <div className="mu-page" style={style}>
      <header className="mu-top">
        <h1>Musik</h1>
        <TabRow className="mu-tabs" role="tablist" open={active}>
          {TABS.map(([v, l]) => (
            <button key={v} role="tab" aria-selected={active === v} className={active === v ? 'on' : ''} onClick={() => navigate(v === 'home' ? '/music' : `/music/${v}`)}>{l}</button>
          ))}
        </TabRow>
        {status.user && <span className="mu-user" title="Verbundenes Spotify-Konto">{status.user.name}</span>}
      </header>
      {active === 'home' && <Home />}
      {active === 'search' && <SearchTab />}
      {active === 'library' && <Library />}
      {active === 'ratings' && <Ratings />}
      {active === 'review' && <Review key={id || 'now'} year={id} />}
    </div>
  );
}
