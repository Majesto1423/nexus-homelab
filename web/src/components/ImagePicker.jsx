import { useRef, useState } from 'react';
import { ExternalLink, ImagePlus, Link2, Trash2, Upload } from 'lucide-react';
import { api, uploadImage } from '../api.js';

const isUrl = (t) => /^https?:\/\/\S+$/i.test(String(t || '').trim());

// Image for a record: upload, paste (Ctrl+V), drag & drop from another tab or copy from a URL.
// The server keeps its own copy, so the picture stays even if the source disappears.
// query: what the web is searched for; leave it out where a picture is not searched by a name. ask: what to fill in for it.
export default function ImagePicker({ value, onChange, query, ask = 'einen Titel' }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const fileRef = useRef();

  const take = async (job) => {
    setBusy(true);
    setError('');
    try {
      onChange(await job());
      setUrl('');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const fromFile = (file) => file && take(() => uploadImage(file));
  const fromUrl = (u) => isUrl(u) && take(async () => (await api.post('/api/images/import', { url: u.trim() })).url);

  const fromTransfer = (dt) => {
    const file = [...(dt.files || [])].find((f) => f.type.startsWith('image/'));
    if (file) {
      fromFile(file);
      return true;
    }
    // an image dragged out of another browser tab arrives as its address
    const text = dt.getData('text/uri-list')?.split('\n').find((l) => l && !l.startsWith('#')) || dt.getData('text/plain');
    if (isUrl(text)) {
      fromUrl(text);
      return true;
    }
    return false;
  };

  const search = query?.trim() ? `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(query.trim())}` : null;

  return (
    <div className="img-picker">
      <div
        className={`img-drop ${over ? 'over' : ''} ${value ? 'has' : ''}`}
        tabIndex={0}
        onPaste={(e) => { if (fromTransfer(e.clipboardData)) e.preventDefault(); }}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!fromTransfer(e.dataTransfer)) setError('Hier kann nur ein Bild abgelegt werden'); }}
        onClick={() => !value && fileRef.current?.click()}
      >
        {busy ? (
          <div className="spinner" />
        ) : value ? (
          <img src={value} alt="" />
        ) : (
          <div className="img-drop-hint">
            <ImagePlus size={26} />
            <span>Bild hierher ziehen, mit Strg+V einfügen oder klicken</span>
          </div>
        )}
      </div>

      <div className="img-side">
        <div className="img-url">
          <input aria-label="Bildadresse" placeholder="Bildadresse einfügen (https://…)" value={url}
            onChange={(e) => setUrl(e.target.value)}
            onPaste={(e) => { const f = [...e.clipboardData.files].find((x) => x.type.startsWith('image/')); if (f) { e.preventDefault(); fromFile(f); } }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); fromUrl(url); } }} />
          <button type="button" className="btn" disabled={busy || !isUrl(url)} onClick={() => fromUrl(url)}><Link2 size={14} /> Übernehmen</button>
        </div>
        <div className="btn-group">
          {search && (
            <a className="btn" href={search} target="_blank" rel="noreferrer noopener"><ExternalLink size={14} /> Im Web suchen</a>
          )}
          <button type="button" className="btn" onClick={() => fileRef.current?.click()} disabled={busy}><Upload size={14} /> Datei</button>
          {value && <button type="button" className="btn danger" onClick={() => onChange('')} disabled={busy}><Trash2 size={14} /> Entfernen</button>}
        </div>
        {query !== undefined && (
          <span className="hint">
            {search ? '„Im Web suchen“ öffnet die Bildsuche. Bild von dort hierher ziehen oder per Rechtsklick „Bildadresse kopieren“ und oben einfügen.' : `Trage zuerst ${ask} ein, um im Web zu suchen.`}
          </span>
        )}
        {error && <div className="error-box" style={{ fontSize: 13 }}>{error}</div>}
      </div>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { fromFile(e.target.files[0]); e.target.value = ''; }} />
    </div>
  );
}
