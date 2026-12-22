import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Heart, Music } from 'lucide-react';
import { api } from '../api.js';
import { ZoomButton } from './DashWidgets.jsx';
import { LoadError, usePoll } from './ui.jsx';
import {
  Controls, DeviceButton, Seek, Stars, command, loadStatus, ratingOf, saveRating, setHeroVisible, useCoverColor, useMusic,
  usePlayerPolling, useProgress,
} from '../music.jsx';

// Dashboard card "Läuft gerade": same dark look as the music page, accent from the cover.
// While it is on screen the floating mini player stays hidden.
export default function NowPlayingWidget({ size = 's' }) {
  const { status, player, ratings, error } = useMusic();
  const ref = useRef(null);
  const [offline, setOffline] = useState(null);
  const connect = () => loadStatus().then(() => setOffline(null), setOffline);
  usePoll(connect, 30000); // asks only until there is an answer
  usePlayerPolling(Boolean(status?.connected));
  const t = player?.track;
  const { progress, duration } = useProgress(player);
  const tint = useCoverColor(t?.album?.image);

  const me = useRef({});
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const io = new IntersectionObserver(([e]) => setHeroVisible(e.isIntersecting, me.current), { threshold: 0.3 });
    io.observe(el);
    return () => { io.disconnect(); setHeroVisible(false, me.current); };
  }, [status?.connected]);

  const wide = size !== 's';
  const head = (
    <div className="mu-dash-head">
      <span className="mu-eyebrow">
        {player?.playing && <span className="mu-eq"><i /><i /><i /></span>}
        {!status?.connected ? 'Musik' : !player ? (error ? 'Keine Antwort' : 'Verbinde …') : !player.active || !t ? 'Gerade läuft nichts' : player.playing ? 'Läuft gerade' : 'Pausiert'}
      </span>
      <Link to="/music" className="mu-dash-link">Musik <ChevronRight size={14} /></Link>
      <ZoomButton className="on-dark" />
    </div>
  );

  if (!status && offline) return <div className="card mu-dash" ref={ref}>{head}<LoadError error={offline} onRetry={connect} /></div>;
  if (status && !status.connected) {
    return (
      <div className="card mu-dash" ref={ref}>
        {head}
        <div className="mu-dash-empty">
          <span className="mu-dash-cover"><span className="mu-cover"><Music size={26} /></span></span>
          <div><strong>Spotify ist nicht verbunden</strong><small>Dann siehst und steuerst du hier, was gerade läuft.</small></div>
          <Link className="mu-play-all" to="/settings/spotify">Verbinden</Link>
        </div>
      </div>
    );
  }

  const r = t ? ratingOf(t, { ratings }) : null;
  const toggleLike = () => command(() => api.post('/api/spotify/like', { uri: t.uri, liked: !player.liked }), { liked: !player.liked });

  return (
    <div className={`card mu-dash ${wide ? 'wide' : ''} ${t ? '' : 'idle'}`} ref={ref} style={tint ? { '--tint': tint } : undefined}>
      {t?.album?.image && <div className="mu-now-bg" style={{ backgroundImage: `url("${t.album.image}")` }} aria-hidden="true" />}
      {head}
      <div className="mu-dash-body">
        <Link to={t?.album?.id ? `/music/album/${t.album.id}` : '/music'} className="mu-dash-cover">
          <span className="mu-cover">{t?.album?.image ? <img src={t.album.image} alt="" /> : <Music size={26} />}</span>
        </Link>
        <div className="mu-dash-main">
          {t ? (
            <>
              <strong className="mu-dash-title" title={t.name}>{t.name}</strong>
              <span className="mu-dash-sub">{t.artists.map((a) => a.name).join(', ')}</span>
              <div className="mu-dash-rate">
                <Stars value={r.rating} onChange={(v) => saveRating(t, { rating: v })} size={wide ? 16 : 13} label={`Bewertung für ${t.name}`} />
                {player.liked != null && (
                  <button className={`mu-icon-btn mu-like ${player.liked ? 'on' : ''}`} onClick={toggleLike} aria-pressed={player.liked}
                    title={player.liked ? 'Aus Lieblingssongs entfernen' : 'Zu Lieblingssongs hinzufügen'}>
                    <Heart size={17} fill={player.liked ? 'currentColor' : 'none'} />
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <strong className="mu-dash-title">{player?.episode ? player.episode.name : 'Stille'}</strong>
              <span className="mu-dash-sub">{player?.episode ? player.episode.show : (!player && error) || 'Wähle ein Gerät oder starte in der Musik einen Song.'}</span>
            </>
          )}
        </div>
      </div>
      <div className="mu-dash-player">
        {t && <Seek progress={progress} duration={duration} />}
        <div className="mu-dash-row">
          <Controls player={player} progress={progress} size={wide ? 'lg' : 'sm'} />
          <DeviceButton device={player?.device} up={false} label={wide} />
        </div>
      </div>
    </div>
  );
}
