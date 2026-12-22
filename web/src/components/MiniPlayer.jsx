import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Music, X } from 'lucide-react';
import { Controls, loadStatus, useCoverColor, useMusic, usePlayerPolling, useProgress } from '../music.jsx';

// Small floating player: on other pages while something plays, and on the music page once
// its big "now playing" area has scrolled out of view (same for the dashboard card).
export default function MiniPlayer() {
  const { status, player, heroVisible } = useMusic();
  const location = useLocation();
  const onMusic = location.pathname.startsWith('/music');
  const [hiddenFor, setHiddenFor] = useState(null);

  useEffect(() => { loadStatus().catch(() => {}); }, []);
  usePlayerPolling(Boolean(status?.connected));

  const t = player?.track;
  const { progress, pct } = useProgress(player);
  const color = useCoverColor(t?.album?.image);

  // not while the music page hero or the dashboard card is on screen
  const shown = Boolean(status?.connected && player?.active && t && !heroVisible && (onMusic || (player.playing && hiddenFor !== t.id)));
  // the page keeps its end and what sticks to the bottom clear of the player (--mini in styles.css)
  useEffect(() => {
    document.documentElement.classList.toggle('has-mini', shown);
    return () => document.documentElement.classList.remove('has-mini');
  }, [shown]);
  if (!shown) return null;

  return (
    <div className="mu-mini" style={color ? { '--tint': color } : undefined}>
      <i className="mu-mini-progress" style={{ width: `${pct}%` }} aria-hidden="true" />
      <Link to="/music" className="mu-mini-main" title={onMusic ? 'Nach oben' : 'Musik öffnen'}
        onClick={(e) => { if (onMusic) { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); } }}>
        <span className="mu-mini-cover">{t.album?.image ? <img src={t.album.image} alt="" /> : <Music size={18} />}</span>
        <span className="mu-mini-meta">
          <strong>{t.name}</strong>
          <small>{t.artists.map((a) => a.name).join(', ')}</small>
        </span>
      </Link>
      <Controls player={player} progress={progress} size="sm" />
      {!onMusic && (
        <button className="mu-mini-close" onClick={() => setHiddenFor(t.id)} title="Ausblenden bis zum nächsten Song" aria-label="Ausblenden"><X size={14} /></button>
      )}
    </div>
  );
}
