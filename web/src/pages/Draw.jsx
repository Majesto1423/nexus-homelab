import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Brush, Camera, Copy, Loader2, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { Modal, PageSkeleton, toast, useBusy, useLoad } from '../components/ui.jsx';

// Zeichnen: own drawings with layers, pictures to place, stretch and turn. The editor is its own chunk.
// CSS prefix `dr-`.

const Editor = lazy(() => import('../draw/Editor.jsx'));

const PRESETS = [
  ['Quadrat', 2048, 2048],
  ['Hochformat', 1536, 2048],
  ['Querformat', 2048, 1536],
  ['A4 hoch (200 dpi)', 1654, 2339],
  ['Handy-Hintergrund', 1170, 2532],
];

function NewDrawing({ onClose }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [preset, setPreset] = useState(0);
  const [w, setW] = useState(2048);
  const [h, setH] = useState(2048);
  const [bg, setBg] = useState('white');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState('blank'); // blank | photo
  const [photo, setPhoto] = useState(null); // { url, w, h }
  const own = preset === PRESETS.length;
  const MAX_PHOTO = 3000;

  const pickPhoto = async (file) => {
    if (!file?.type.startsWith('image/')) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const { url } = await api.post('/api/images', fd);
      const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('Foto konnte nicht geladen werden')); i.src = url; });
      setPhoto({ url, w: img.naturalWidth, h: img.naturalHeight });
      if (!title.trim()) setTitle('Tattoo-Vorschau');
    } catch (e) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  // canvas in the photo's proportions (at most 3000 px), photo as locked bottom layer, an empty layer on top
  const createFromPhoto = async () => {
    const k = Math.min(1, MAX_PHOTO / Math.max(photo.w, photo.h));
    const width = Math.max(16, Math.round(photo.w * k));
    const height = Math.max(16, Math.round(photo.h * k));
    const d = await api.post('/api/drawings', { title: title.trim() || 'Tattoo-Vorschau', width, height, background: '#ffffff' });
    const doc = {
      background: '#ffffff',
      active: 'l1',
      layers: [
        { id: 'foto', name: 'Foto', type: 'image', locked: true, src: photo.url, w: photo.w, h: photo.h, x: width / 2, y: height / 2, sx: width / photo.w, sy: height / photo.h, rot: 0 },
        { id: 'l1', name: 'Ebene 1', type: 'paint' },
      ],
    };
    const fd = new FormData();
    fd.append('doc', JSON.stringify(doc));
    try {
      await api.put(`/api/drawings/${d.id}`, fd);
    } catch (e) {
      await api.del(`/api/drawings/${d.id}`).catch(() => {}); // without its photo it would only be an empty sheet in the gallery
      throw e;
    }
    navigate(`/draw/${d.id}`);
  };

  const create = async () => {
    if (busy || (mode === 'photo' && !photo)) return; // Enter in the title goes around the locked button
    setBusy(true);
    try {
      if (mode === 'photo') { await createFromPhoto(); return; }
      const [, pw, ph] = PRESETS[preset] || [null, Number(w), Number(h)];
      const d = await api.post('/api/drawings', { title: title.trim() || 'Neue Zeichnung', width: pw, height: ph, background: bg === 'none' ? null : '#ffffff' });
      navigate(`/draw/${d.id}`);
    } catch (e) {
      toast(e.message, true);
      setBusy(false);
    }
  };
  return (
    <Modal title="Neue Zeichnung" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Abbrechen</button><button className="btn primary" onClick={create} disabled={busy || (mode === 'photo' && !photo)}>Anlegen</button></>}>
      <div className="stack">
        <div className="seg dr-full">
          <button className={mode === 'blank' ? 'on' : ''} onClick={() => setMode('blank')}>Leere Leinwand</button>
          <button className={mode === 'photo' ? 'on' : ''} onClick={() => setMode('photo')}>Aus Foto (Tattoo-Vorschau)</button>
        </div>
        <label className="field"><span>Titel</span><input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} placeholder="z. B. Unterarm Rose" /></label>
        {mode === 'photo' ? (
          <div className="field"><span>Foto von der Stelle (z. B. dein Arm)</span>
            <label className="dr-photo-pick">
              {photo ? <img src={photo.url} alt="" /> : busy ? <Loader2 size={22} className="spin" /> : <Camera size={22} />}
              <span>{photo ? `${photo.w} × ${photo.h} px · anderes Foto wählen` : 'Foto aufnehmen oder auswählen'}</span>
              <input type="file" accept="image/*" onChange={(e) => pickPhoto(e.target.files?.[0])} />
            </label>
            <p className="hint">Die Leinwand bekommt die Maße des Fotos (höchstens 3000 px), das Foto liegt gesperrt ganz unten. Darüber zeichnest du oder fügst dein Motiv ein, dann „Um den Arm wickeln“ und „Tattoo-Look“.</p>
          </div>
        ) : (<>
        <div className="field"><span>Größe</span>
          <div className="dr-presets">
            {PRESETS.map(([l, pw, ph], i) => (
              <button key={l} className={preset === i ? 'on' : ''} onClick={() => setPreset(i)}>
                <i style={{ aspectRatio: `${pw} / ${ph}` }} /><b>{l}</b><small>{pw} × {ph}</small>
              </button>
            ))}
            <button className={own ? 'on' : ''} onClick={() => setPreset(PRESETS.length)}><i style={{ borderStyle: 'dashed' }} /><b>Eigene</b><small>bis 4096 px</small></button>
          </div>
        </div>
        {own && (
          <div className="row">
            <label className="field"><span>Breite (px)</span><input type="number" min="16" max="4096" value={w} onChange={(e) => setW(e.target.value)} /></label>
            <label className="field"><span>Höhe (px)</span><input type="number" min="16" max="4096" value={h} onChange={(e) => setH(e.target.value)} /></label>
          </div>
        )}
        <div className="field"><span>Hintergrund</span>
          <div className="seg">
            <button className={bg === 'white' ? 'on' : ''} onClick={() => setBg('white')}>Weiß</button>
            <button className={bg === 'none' ? 'on' : ''} onClick={() => setBg('none')}>Transparent</button>
          </div>
        </div>
        <p className="hint">Für Tattoo-Vorlagen ist „Transparent“ praktisch: Das Motiv lässt sich später ohne weißen Kasten über ein Foto legen.</p>
        </>)}
      </div>
    </Modal>
  );
}

function Card({ d, onChanged }) {
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [busy, once] = useBusy();
  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menu]);
  const rename = async () => {
    const title = window.prompt('Neuer Titel', d.title);
    if (!title?.trim()) return;
    await api.patch(`/api/drawings/${d.id}`, { title }).then(onChanged, (e) => toast(e.message, true));
  };
  const duplicate = once(() => api.post(`/api/drawings/${d.id}/duplicate`).then(onChanged, (e) => toast(e.message, true)));
  const remove = async () => {
    if (!window.confirm(`„${d.title}“ mit allen Ebenen löschen?`)) return;
    await api.del(`/api/drawings/${d.id}`).then(onChanged, (e) => toast(e.message, true));
  };
  return (
    <div className="dr-card card">
      <Link to={`/draw/${d.id}`} className={`dr-thumb ${d.thumb ? '' : 'none'}`} style={{ aspectRatio: `${d.width} / ${d.height}` }} aria-label={`„${d.title}“ öffnen`}>
        {d.thumb
          ? <img src={`/api/drawings/${d.id}/thumb.png?v=${d.updated_at}`} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
          : <><Brush size={26} /><span>Noch leer</span></>}
      </Link>
      <div className="dr-card-foot">
        <div className="dr-card-text" onClick={() => navigate(`/draw/${d.id}`)}>
          <b>{d.title}</b>
          <small>{d.width} × {d.height} · {d.layers} {d.layers === 1 ? 'Ebene' : 'Ebenen'} · {new Date(d.updated_at).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' })}</small>
        </div>
        <div className="dr-menu-wrap">
          <button className="btn sm icon ghost" onClick={(e) => { e.stopPropagation(); setMenu((m) => !m); }} aria-label="Mehr"><MoreHorizontal size={16} /></button>
          {menu && (
            <div className="dr-menu">
              <button onClick={rename}><Pencil size={14} /> Umbenennen</button>
              <button onClick={duplicate} disabled={busy}><Copy size={14} /> Duplizieren</button>
              <button className="danger" onClick={remove}><Trash2 size={14} /> Löschen</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Gallery() {
  const { data: list, error, reload: load } = useLoad('drawings', (signal) => api.get('/api/drawings', signal));
  const [creating, setCreating] = useState(false);
  if (!list) return <PageSkeleton error={error} onRetry={load} />;
  return (
    <div className="dr">
      <div className="page-head">
        <div>
          <h1>Zeichnen</h1>
          <div className="sub">{list.length ? `${list.length} ${list.length === 1 ? 'Zeichnung' : 'Zeichnungen'}` : 'Skizzen, Entwürfe und Tattoo-Vorlagen'}</div>
        </div>
        <div className="spacer" />
        <button className="btn primary" onClick={() => setCreating(true)}><Plus size={16} /> Neue Zeichnung</button>
      </div>
      {list.length ? (
        <div className="dr-grid">{list.map((d) => <Card key={d.id} d={d} onChanged={load} />)}</div>
      ) : (
        <div className="card empty">
          <Brush size={28} />
          <div>Noch keine Zeichnung.</div>
          <button className="btn primary" style={{ marginTop: 12 }} onClick={() => setCreating(true)}><Plus size={16} /> Neue Zeichnung</button>
        </div>
      )}
      {creating && <NewDrawing onClose={() => setCreating(false)} />}
    </div>
  );
}

export default function Draw() {
  const { id } = useParams();
  if (!id) return <Gallery />;
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Editor key={id} id={Number(id)} />
    </Suspense>
  );
}
