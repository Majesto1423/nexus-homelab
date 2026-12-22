import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, ImageOff, Images, Pause, Play, RefreshCw } from 'lucide-react';
import { api } from '../api.js';

const preview = (id) => `/api/immich/thumb/${id}?size=preview`;

function preload(id) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = img.onerror = () => resolve();
    img.src = preview(id);
  });
}

function caption(p) {
  const when = p.taken ? new Date(p.taken).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const where = [p.city, p.country].filter(Boolean).join(', ');
  return [when, where].filter(Boolean).join(' · ');
}

export default function PhotoSlideshow({ height = 240 }) {
  const [state, setState] = useState({ loading: true });
  const [photos, setPhotos] = useState([]);
  const [index, setIndex] = useState(0);
  // two stacked layers so the next photo can fade in over the current one
  const [layers, setLayers] = useState([null, null]);
  const [front, setFront] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hover, setHover] = useState(false);
  const [tries, setTries] = useState(0);
  const busy = useRef(false);

  const loadBatch = useCallback(() => api.get('/api/immich/random?count=30').then((d) => {
    setState({ webUrl: d.webUrl, interval: (d.slideSeconds || 8) * 1000 });
    return d.photos;
  }), []);

  useEffect(() => {
    let alive = true;
    loadBatch()
      .then(async (list) => {
        if (!alive) return;
        if (list.length) await preload(list[0].id);
        if (!alive) return;
        setPhotos(list);
        setLayers([list[0] || null, null]);
      })
      .catch((e) => alive && setState({ error: e }));
    return () => { alive = false; };
  }, [loadBatch, tries]);
  // mostly Immich is just restarting
  useEffect(() => {
    if (!state.error || state.error.code === 'not_configured') return undefined;
    const id = setTimeout(() => setTries((n) => n + 1), 60000);
    return () => clearTimeout(id);
  }, [state.error]);

  const show = useCallback(async (dir) => {
    if (busy.current || !photos.length) return;
    busy.current = true;
    try {
      let list = photos;
      let next = index + dir;
      if (next >= list.length) {
        // end of the batch: fetch a fresh random set
        list = await loadBatch().catch(() => photos);
        if (!list.length) list = photos;
        next = 0;
        setPhotos(list);
      } else if (next < 0) {
        next = list.length - 1;
      }
      await preload(list[next].id);
      const back = 1 - front;
      setLayers((l) => { const c = [...l]; c[back] = list[next]; return c; });
      setFront(back);
      setIndex(next);
    } finally {
      busy.current = false;
    }
  }, [photos, index, front, loadBatch]);

  useEffect(() => {
    if (paused || hover || photos.length < 2) return undefined;
    const id = setTimeout(() => show(1), state.interval);
    return () => clearTimeout(id);
  }, [paused, hover, photos.length, index, state.interval, show]);

  if (state.error) {
    const notConfigured = state.error.code === 'not_configured';
    return (
      <div className="slideshow empty-map" style={{ height }}>
        {notConfigured ? <Images size={34} /> : <ImageOff size={34} />}
        <div>{notConfigured ? 'Verbinde Immich, um hier deine Fotos zu sehen.' : `Das ließ sich nicht laden: ${state.error.message}`}</div>
        <div className="btn-group">
          {!notConfigured && <button className="btn sm" onClick={() => { setState({ loading: true }); setTries((n) => n + 1); }}><RefreshCw size={14} /> Erneut versuchen</button>}
          <Link className="btn sm" to="/settings/immich">Zu den Einstellungen</Link>
        </div>
      </div>
    );
  }
  if (state.loading) return <div className="slideshow empty-map" style={{ height }}><div className="spinner" /></div>;
  if (!photos.length) {
    return <div className="slideshow empty-map" style={{ height }}><Images size={34} /><div>In Immich gibt es noch keine Fotos.</div></div>;
  }

  const current = layers[front];
  const open = () => current && state.webUrl && window.open(`${state.webUrl}/photos/${current.id}`, '_blank', 'noopener');

  return (
    <div className="slideshow" style={{ height, '--slide-ms': `${state.interval + 1000}ms` }} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {layers.map((p, i) => p && (
        <div key={i} className={`slide ${i === front ? 'active' : ''}`} onClick={open} title={state.webUrl ? 'In Immich öffnen' : undefined}>
          <img className="slide-bg" src={preview(p.id)} alt="" aria-hidden="true" />
          <img className="slide-img" src={preview(p.id)} alt={caption(p)} />
        </div>
      ))}
      {current && caption(current) && <div className="slide-caption">{caption(current)}</div>}
      <div className="slide-controls">
        <button className="slide-btn" onClick={() => show(-1)} aria-label="Vorheriges Foto"><ChevronLeft size={18} /></button>
        <button className="slide-btn" onClick={() => setPaused((v) => !v)} aria-label={paused ? 'Abspielen' : 'Pausieren'}>
          {paused ? <Play size={16} /> : <Pause size={16} />}
        </button>
        <button className="slide-btn" onClick={() => show(1)} aria-label="Nächstes Foto"><ChevronRight size={18} /></button>
      </div>
    </div>
  );
}
