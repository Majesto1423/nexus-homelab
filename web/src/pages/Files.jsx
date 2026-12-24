import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Upload, FolderPlus, Folder, File, FileText, FileImage, FileVideo, FileAudio, FileArchive, FileCode, FileSpreadsheet, Disc,
  Download, Pencil, Trash2, ChevronRight, Users, Lock, HardDrive, Home, Search, LayoutGrid, List, X, CheckSquare, Eye, ExternalLink, RefreshCw, History, RotateCcw,
} from 'lucide-react';
import { api, uploadWithProgress } from '../api.js';
import { LoadError, Modal, Skeleton, opens, toast, useBusy, useLoad } from '../components/ui.jsx';
import { canEdit } from '../access.js';
import { bytes, dateTime, relative, pct } from '../format.js';
import { MotionList } from '../motion.jsx';
import TrashButton from '../components/Trash.jsx';

const pref = {
  get: (k, d) => { try { return localStorage.getItem(`files.${k}`) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`files.${k}`, v); } catch {} },
};

const TYPES = [
  ['image', FileImage, '#8b5cf6', /\.(png|jpe?g|gif|webp|bmp|svg|heic|avif|ico)$/i],
  ['video', FileVideo, '#ec4899', /\.(mp4|webm|mkv|mov|avi|m4v)$/i],
  ['audio', FileAudio, '#f59e0b', /\.(mp3|wav|ogg|flac|m4a|aac|opus)$/i],
  ['pdf', FileText, '#ef4444', /\.pdf$/i],
  ['archive', FileArchive, '#a16207', /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|zst)$/i],
  ['disk', Disc, '#0e7490', /\.(iso|img|qcow2|vmdk|vdi|raw)$/i],
  ['sheet', FileSpreadsheet, '#16a34a', /\.(csv|xlsx?|ods)$/i],
  ['code', FileCode, '#3b82f6', /\.(json|ya?ml|toml|ini|conf|cfg|env|sh|bash|py|js|ts|jsx|tsx|go|rs|c|h|cpp|java|php|rb|sql|xml|html?|css|dockerfile|service)$/i],
  ['text', FileText, '#64748b', /\.(txt|md|log|rtf|docx?|odt|pem|crt|key|pub)$/i],
];
const typeOf = (e) => (e.dir ? null : TYPES.find((t) => t[3].test(e.name)) || null);
const shorten = (name) => (name.length > 60 ? `${name.slice(0, 48)}…${name.slice(-8)}` : name);
const previewable = (e) => ['image', 'video', 'audio', 'pdf', 'code', 'text', 'sheet'].includes(typeOf(e)?.[0]) && !/\.(docx?|odt|xlsx?|ods|rtf)$/i.test(e.name);

function FileIcon({ entry, size = 18 }) {
  if (entry.shared) return <Users size={size} className="file-ic dir" />;
  if (entry.dir) return <Folder size={size} className="file-ic dir" />;
  const t = typeOf(entry);
  const Icon = t?.[1] || File;
  return <Icon size={size} className="file-ic" style={{ color: t?.[2] || 'var(--text-3)' }} />;
}

function NameDialog({ title, label, initial, action, onSubmit, onClose }) {
  const [v, setV] = useState(initial || '');
  const [error, setError] = useState('');
  const [busy, once] = useBusy();
  const submit = once(async () => {
    if (!v.trim()) return;
    try { await onSubmit(v.trim()); } catch (err) { setError(err.message); }
  });
  return (
    <Modal title={title} onClose={onClose}
      footer={<><div className="spacer" /><button className="btn" onClick={onClose}>Abbrechen</button><button className="btn primary" onClick={submit} disabled={busy || !v.trim()}>{action}</button></>}>
      <form onSubmit={submit}>
        <label className="field">
          <span>{label}</span>
          <input autoFocus value={v} onChange={(e) => setV(e.target.value)}
            onFocus={(e) => { const dot = e.target.value.lastIndexOf('.'); e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length); }} />
        </label>
      </form>
      {error && <div className="error-box" style={{ marginTop: 12 }}>{error}</div>}
    </Modal>
  );
}

function ReplaceDialog({ names, onPick, onClose }) {
  const one = names.length === 1;
  return (
    <Modal title={one ? 'Datei gibt es schon' : `${names.length} Dateien gibt es schon`} onClose={onClose} asks={false}
      footer={<><button type="button" className="btn" onClick={onClose}>Abbrechen</button><div className="spacer" /><button type="button" className="btn" onClick={() => onPick(false)}>Beide behalten</button><button type="button" className="btn primary" onClick={() => onPick(true)}>Ersetzen</button></>}>
      <div className="stack">
        <p>{one ? <>In diesem Ordner liegt schon „{names[0]}“.</> : <>In diesem Ordner liegen schon: {names.slice(0, 8).map((n) => `„${shorten(n)}“`).join(', ')}{names.length > 8 && ` und ${names.length - 8} weitere`}.</>}</p>
        <p className="hint">Beim Ersetzen bleibt die alte Datei 90 Tage unter „Frühere Fassungen“. „Beide behalten“ hängt der neuen eine Nummer an.</p>
      </div>
    </Modal>
  );
}

function VersionsDialog({ entry, path, onChanged, onClose }) {
  const { data, error, reload } = useLoad(path, (signal) => api.get(`/api/files/versions?path=${encodeURIComponent(path)}`, signal));
  const [busy, once] = useBusy();
  const restore = once(async (_, v) => {
    try { await api.post('/api/files/versions/restore', { path, id: v.id }); toast('Fassung wiederhergestellt'); onChanged(); reload(); } catch (e) { toast(e.message, true); }
  });
  return (
    <Modal title="Frühere Fassungen" onClose={onClose} asks={false} footer={<><div className="spacer" /><button type="button" className="btn" onClick={onClose}>Schließen</button></>}>
      {!data ? <Skeleton error={error} onRetry={reload} /> : (
        <>
          <ul className="rec-list">
            <li className="rec-row"><span className="rec-main"><strong>{entry.name}</strong><small>Jetzige Fassung · {dateTime(data.now.at)} · {bytes(data.now.size)}</small></span></li>
            {data.versions.map((v) => (
              <li key={v.id} className="rec-row">
                <span className="rec-main"><strong>{dateTime(v.at)}</strong><small>{[bytes(v.size), v.by && `ersetzt von ${v.by}`].filter(Boolean).join(' · ')}</small></span>
                <span className="btn-group">
                  <a className="btn sm icon" href={`/api/files/versions/download?path=${encodeURIComponent(path)}&id=${encodeURIComponent(v.id)}`} title="Herunterladen" aria-label={`Fassung vom ${dateTime(v.at)} herunterladen`}><Download size={14} /></a>
                  {canEdit('files') && <button type="button" className="btn sm" disabled={busy} onClick={(e) => restore(e, v)}><RotateCcw size={14} /> Wiederherstellen</button>}
                </span>
              </li>
            ))}
          </ul>
          {!data.versions.length && <p className="hint">Noch keine älteren. Lädst du eine Datei mit demselben Namen hoch und wählst „Ersetzen“, bleibt die alte hier 90 Tage, höchstens zehn je Datei.</p>}
        </>
      )}
    </Modal>
  );
}

// a folder in the address may hold a broken % sequence, typed by hand or cut off
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

function TextPreview({ url }) {
  const { data, error, reload } = useLoad(url, (signal) => api.text(url, signal));
  return data == null ? <Skeleton error={error} onRetry={reload} /> : <pre className="file-text">{data}</pre>;
}

function Preview({ entry, url, downloadUrl, onClose, onPrev, onNext }) {
  const kind = typeOf(entry)?.[0];
  const text = ['code', 'text', 'sheet'].includes(kind);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'ArrowLeft') onPrev?.(); if (e.key === 'ArrowRight') onNext?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onPrev, onNext]);

  return (
    <Modal wide title={entry.name} onClose={onClose}
      footer={(
        <>
          <span className="faint" style={{ fontSize: 12.5 }}>{bytes(entry.size)} · geändert {dateTime(entry.mtime)}</span>
          <div className="spacer" />
          {onPrev && <button className="btn" onClick={onPrev}>Vorherige</button>}
          {onNext && <button className="btn" onClick={onNext}>Nächste</button>}
          <a className="btn" href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} /> Neuer Tab</a>
          <a className="btn primary" href={downloadUrl}><Download size={14} /> Herunterladen</a>
        </>
      )}>
      <div className={`file-preview ${text ? 'text' : ''}`}>
        {kind === 'image' && <img src={url} alt={entry.name} />}
        {kind === 'video' && <video src={url} controls autoPlay />}
        {kind === 'audio' && <audio src={url} controls autoPlay />}
        {kind === 'pdf' && <iframe src={url} title={entry.name} />}
        {text && (entry.size > 512 * 1024
          ? <div className="empty">Die Datei ist zu groß für die Vorschau. Lade sie herunter, um sie zu öffnen.</div>
          : <TextPreview key={url} url={url} />)}
      </div>
    </Modal>
  );
}

export default function Files() {
  const location = useLocation();
  const navigate = useNavigate();
  const path = decode(location.pathname.replace(/^\/files\/?/, ''));
  const { data: entries, shown: folder, stale, error, reload } = useLoad(path, (signal) => api.get(`/api/files?path=${encodeURIComponent(path)}`, signal));
  const [uploads, setUploads] = useState([]);
  const [over, setOver] = useState(false);
  const [disk, setDisk] = useState(null);
  const [stats, setStats] = useState(null);
  const [query, setQuery] = useState('');
  const [sort, setSortState] = useState(() => pref.get('sort', 'name'));
  const [view, setViewState] = useState(() => pref.get('view', 'list'));
  const [selected, setSelected] = useState(new Set());
  const [dialog, setDialog] = useState(null);
  const [preview, setPreview] = useState(null);
  const [taken, setTaken] = useState(null);
  const [versions, setVersions] = useState(null);
  const input = useRef();
  const [params, setParams] = useSearchParams();
  const setSort = (v) => { setSortState(v); pref.set('sort', v); };
  const setView = (v) => { setViewState(v); pref.set('view', v); };

  const loadUsage = () => {
    api.get('/api/system').then((s) => setDisk(s.disk)).catch(() => {});
    api.get('/api/files/stats').then(setStats).catch(() => {});
  };
  const load = () => { reload(); loadUsage(); };
  useEffect(() => { setSelected(new Set()); setQuery(''); loadUsage(); }, [path]);

  const join = (name) => (folder ? `${folder}/${name}` : name);
  const go = (p) => navigate(`/files${p ? '/' + p.split('/').map(encodeURIComponent).join('/') : ''}`);
  const rawUrl = (name) => `/api/files/raw?path=${encodeURIComponent(join(name))}`;
  const downloadUrl = (name) => `/api/files/download?path=${encodeURIComponent(join(name))}`;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (entries || []).filter((e) => !q || e.name.toLowerCase().includes(q));
    const cmp = {
      name: (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }),
      size: (a, b) => (b.size || 0) - (a.size || 0),
      date: (a, b) => b.mtime - a.mtime,
    }[sort];
    return list.sort((a, b) => (Boolean(b.shared) - Boolean(a.shared)) || (b.dir - a.dir) || cmp(a, b));
  }, [entries, query, sort]);
  const previewList = shown.filter((e) => !e.dir && previewable(e));

  useEffect(() => {
    const name = params.get('open');
    if (!name || !entries || stale) return;
    const e = entries.find((x) => x.name === name);
    if (e && !e.dir && previewable(e)) setPreview(name);
    else if (e) setQuery(name);
    setParams({}, { replace: true });
  }, [entries, stale, params]);

  const send = async (batch) => {
    const patch = (id, change) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, ...change } : x)));
    let done = 0;
    for (const item of batch) {
      const fd = new FormData();
      fd.append('files', item.file);
      patch(item.id, { progress: 0, error: null });
      try {
        await uploadWithProgress(`/api/files/upload?path=${encodeURIComponent(item.to)}${item.replace ? '&replace=1' : ''}`, fd, (progress) => patch(item.id, { progress }));
        done += 1;
        setUploads((u) => u.filter((x) => x.id !== item.id));
      } catch (e) {
        patch(item.id, { error: e.message });
      }
    }
    const n = batch.length;
    if (done === n) toast(`${n} ${n === 1 ? 'Datei' : 'Dateien'} hochgeladen`);
    else toast(n === 1 ? `„${shorten(batch[0].name)}“ wurde nicht hochgeladen` : done ? `${done} von ${n} Dateien hochgeladen` : 'Keine Datei wurde hochgeladen', true);
    if (done) load();
  };
  const upload = (files) => {
    const batch = [...files].map((f, i) => ({ id: `${Date.now()}-${i}`, name: f.name, size: f.size, progress: 0, file: f, to: path }));
    if (!batch.length) return;
    const there = new Set(stale ? [] : (entries || []).filter((e) => !e.dir).map((e) => e.name));
    if (batch.some((x) => there.has(x.name))) setTaken({ batch, names: batch.map((x) => x.name).filter((n) => there.has(n)) });
    else start(batch);
  };
  const start = (batch) => { setUploads((u) => [...u, ...batch]); send(batch); };
  const failedUploads = uploads.filter((u) => u.error);

  const [copying, once] = useBusy();
  const forEach = async (list, action, message) => {
    const failed = [];
    for (const e of list) {
      try { await action(e); } catch (err) { failed.push(`„${shorten(e.name)}“: ${err.message}`); }
    }
    const n = list.length - failed.length;
    if (failed.length) toast(`${list.length > 1 ? `${n} von ${list.length} erledigt. ` : ''}${failed.slice(0, 3).join(' · ')}${failed.length > 3 ? ' …' : ''}`, true);
    else if (message) toast(message);
    setSelected(new Set());
    load();
  };

  const mkdir = () => setDialog({
    title: 'Neuer Ordner', label: 'Name des Ordners', action: 'Anlegen', initial: '',
    onSubmit: async (name) => { await api.post('/api/files/mkdir', { path, name }); setDialog(null); load(); },
  });
  const rename = (entry) => setDialog({
    title: `${entry.dir ? 'Ordner' : 'Datei'} umbenennen`, label: 'Neuer Name', action: 'Umbenennen', initial: entry.name,
    onSubmit: async (name) => {
      if (name !== entry.name) await api.post('/api/files/rename', { path: join(entry.name), name });
      setDialog(null);
      load();
    },
  });
  const removeMany = async (list) => {
    const names = list.map((e) => `${e.dir ? '📁 ' : ''}${e.name}`);
    const msg = list.length === 1
      ? `${list[0].dir ? 'Ordner (mit gesamtem Inhalt)' : 'Datei'} „${list[0].name}“ in den Papierkorb verschieben?`
      : `${list.length} Einträge in den Papierkorb verschieben?\n\n${names.slice(0, 12).join('\n')}${names.length > 12 ? '\n…' : ''}`;
    if (!window.confirm(msg)) return;
    await forEach(list, (e) => api.del(`/api/files?path=${encodeURIComponent(join(e.name))}`));
  };
  const inShared = path === 'Gemeinsam' || path.startsWith('Gemeinsam/');
  const share = once((_, list) => forEach(list, (e) => api.post('/api/files/share', { path: join(e.name) }),
    `${list.length === 1 ? `„${list[0].name}“` : `${list.length} Einträge`} nach ${inShared ? '„Eigene Dateien“' : '„Gemeinsam“'} kopiert`));
  const downloadMany = (list) => {
    // browsers may ask once whether multiple downloads are allowed
    list.filter((e) => !e.dir).forEach((e, i) => setTimeout(() => {
      const a = document.createElement('a');
      a.href = downloadUrl(e.name);
      a.download = e.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, i * 400));
  };

  const toggle = (name) => !entries?.find((e) => e.name === name)?.shared && setSelected((s) => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });
  const chosen = shown.filter((e) => selected.has(e.name));
  const choosable = shown.filter((e) => !e.shared);
  const allChosen = choosable.length > 0 && chosen.length === choosable.length;
  const open = (e) => {
    if (e.dir) go(join(e.name));
    else if (previewable(e)) setPreview(e.name);
    else window.location.href = downloadUrl(e.name);
  };

  const crumbs = path ? path.split('/') : [];
  const folderCount = shown.filter((e) => e.dir).length;
  const fileCount = shown.length - folderCount;
  const usedDisk = disk ? disk.total - disk.free : 0;
  const previewIndex = previewList.findIndex((e) => e.name === preview);

  const about = (e) => (e.shared ? 'für alle sichtbar' : `${e.dir ? 'Ordner' : bytes(e.size)} · ${relative(e.mtime)}`);
  const actions = (e) => !e.shared && (
    <div className="btn-group file-actions" onClick={(ev) => ev.stopPropagation()}>
      {!e.dir && previewable(e) && <button className="btn sm icon opt" title="Vorschau" onClick={() => setPreview(e.name)}><Eye size={14} /></button>}
      {!e.dir && <a className="btn sm icon opt" title="Herunterladen" href={downloadUrl(e.name)}><Download size={14} /></a>}
      {!e.dir && <button className="btn sm icon opt" title="Frühere Fassungen" onClick={() => setVersions(e)}><History size={14} /></button>}
      {canEdit('files') && <button className="btn sm icon opt" title={inShared ? 'Zu den eigenen Dateien kopieren' : 'Nach „Gemeinsam“ kopieren'} disabled={copying} onClick={(ev) => share(ev, [e])}>{inShared ? <Lock size={14} /> : <Users size={14} />}</button>}
      <button className="btn sm icon" title="Umbenennen" onClick={() => rename(e)}><Pencil size={14} /></button>
      <button className="btn sm icon danger" title="Löschen" onClick={() => removeMany([e])}><Trash2 size={14} /></button>
    </div>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dateien</h1>
          <div className="sub">Ablage für Konfigurationen, ISOs, Handbücher und Backups</div>
        </div>
        <div className="spacer" />
        <div className="head-tools">
          <TrashButton base="/api/files" onChanged={load} />
          <button className="btn" onClick={mkdir}><FolderPlus size={15} /> Ordner</button>
          <button className="btn primary" onClick={() => input.current.click()}><Upload size={15} /> Hochladen</button>
        </div>
        <input ref={input} type="file" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
      </div>

      {(disk || stats) && (
        <div className="card files-storage">
          <span className="chip-icon blue"><HardDrive size={16} /></span>
          <div className="files-storage-main">
            <div className="files-storage-head">
              <strong>{stats ? `${bytes(stats.size)} in ${stats.files.toLocaleString('de-DE')} ${stats.files === 1 ? 'Datei' : 'Dateien'}` : 'Speicher'}</strong>
              {stats && <span className="faint">{stats.folders} Ordner{stats.trash > 0 && ` · ${bytes(stats.trash)} im Papierkorb und in Fassungen`}</span>}
              <div className="spacer" />
              {disk && <span className="faint">{bytes(disk.free)} frei von {bytes(disk.total)}</span>}
            </div>
            {disk && (
              <div className="files-storage-bar" title={`Belegt: ${bytes(usedDisk)} · davon Nexus-Dateien ${bytes(stats?.size || 0)}`}>
                <div className="other" style={{ width: `${pct(usedDisk - (stats?.size || 0), disk.total)}%` }} />
                <div className="mine" style={{ width: `${pct(stats?.size || 0, disk.total)}%` }} />
              </div>
            )}
            {disk && (
              <div className="files-storage-legend">
                <span><i className="mine" /> Nexus-Dateien</span>
                <span><i className="other" /> Sonstiges auf dem Laufwerk</span>
                <span><i /> Frei</span>
              </div>
            )}
          </div>
        </div>
      )}

      <div
        className={`card files-card ${over ? 'over' : ''}`}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files); }}
      >
        {over && <div className="files-drop"><Upload size={34} /><strong>Loslassen zum Hochladen</strong><span>nach {path ? `/${path}` : 'Dateien'}</span></div>}

        <div className="files-bar">
          <div className="breadcrumb">
            <button onClick={() => go('')} title="Hauptordner"><Home size={15} /></button>
            {crumbs.map((c, i) => (
              <span key={i} className="row" style={{ gap: 4 }}>
                <ChevronRight size={14} className="faint" />
                <button onClick={() => go(crumbs.slice(0, i + 1).join('/'))}>{c}</button>
              </span>
            ))}
          </div>
          <div className="spacer" />
          <div className="search files-search">
            <Search size={15} />
            <input aria-label="In diesem Ordner suchen" placeholder="In diesem Ordner suchen…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sortierung">
            <option value="name">Name</option>
            <option value="date">Zuletzt geändert</option>
            <option value="size">Größe</option>
          </select>
          <div className="seg" role="group" aria-label="Ansicht">
            <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')} aria-label="Liste"><List size={15} /></button>
            <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')} aria-label="Kacheln"><LayoutGrid size={15} /></button>
          </div>
        </div>

        {chosen.length > 0 && (
          <div className="bulk-bar files-bulk">
            <CheckSquare size={16} />
            <strong>{chosen.length} ausgewählt</strong>
            <div className="spacer" />
            {chosen.some((e) => !e.dir) && <button className="btn sm" onClick={() => downloadMany(chosen)}><Download size={14} /> Herunterladen</button>}
            {chosen.length === 1 && !chosen[0].dir && <button className="btn sm" onClick={() => setVersions(chosen[0])}><History size={14} /> Frühere Fassungen</button>}
            {canEdit('files') && <button className="btn sm" disabled={copying} onClick={(ev) => share(ev, chosen)}><Users size={14} /> {inShared ? 'Zu den eigenen Dateien' : 'Nach „Gemeinsam“'}</button>}
            <button className="btn sm danger" onClick={() => removeMany(chosen)}><Trash2 size={14} /> Löschen</button>
            <button className="btn sm ghost" onClick={() => setSelected(new Set())}><X size={14} /> Aufheben</button>
          </div>
        )}

        {uploads.length > 0 && (
          <div className="files-uploads">
            {uploads.map((u) => (u.error ? (
              <div key={u.id} className="files-upload failed" role="alert">
                <FileIcon entry={{ name: u.name }} size={16} />
                <span className="files-upload-name" title={u.name}>{u.name}<small>Nicht hochgeladen: {u.error}</small></span>
                <button className="btn sm" onClick={() => send([u])}><RefreshCw size={14} /> Erneut versuchen</button>
                <button className="btn sm icon ghost" onClick={() => setUploads((l) => l.filter((x) => x.id !== u.id))} title="Verwerfen" aria-label={`${u.name} verwerfen`}><X size={14} /></button>
              </div>
            ) : (
              <div key={u.id} className="files-upload">
                <FileIcon entry={{ name: u.name }} size={16} />
                <span className="files-upload-name">{u.name}</span>
                <span className="faint mono">{bytes(u.size * u.progress)} / {bytes(u.size)}</span>
                <div className="bar"><div style={{ width: `${u.progress * 100}%` }} /></div>
              </div>
            )))}
            {failedUploads.length > 1 && (
              <div className="row">
                <button className="btn sm" onClick={() => send(failedUploads)}><RefreshCw size={14} /> Alle {failedUploads.length} erneut versuchen</button>
                <button className="btn sm ghost" onClick={() => setUploads((l) => l.filter((x) => !x.error))}>Alle verwerfen</button>
              </div>
            )}
          </div>
        )}

        {error ? (
          <LoadError error={error} onRetry={reload}>{path && <button className="btn sm" onClick={() => go('')}><Home size={14} /> Zum Hauptordner</button>}</LoadError>
        ) : !entries ? (
          <Skeleton className="pad" />
        ) : entries.length === 0 ? (
          <div className="empty files-empty">
            <Upload size={34} />
            <strong>{path ? 'Dieser Ordner ist leer' : 'Noch keine Dateien'}</strong>
            <div>Ziehe Dateien hierher oder lade sie hoch.</div>
            <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
              <button className="btn primary" onClick={() => input.current.click()}><Upload size={15} /> Hochladen</button>
              <button className="btn" onClick={mkdir}><FolderPlus size={15} /> Ordner</button>
            </div>
          </div>
        ) : !shown.length ? (
          <div className="empty">Nichts gefunden für „{query}“.</div>
        ) : view === 'grid' ? (
          <MotionList className={`files-grid ${stale ? 'stale' : ''}`}>
            {shown.map((e) => {
              const isImg = typeOf(e)?.[0] === 'image';
              return (
                <div key={e.name} className={`files-tile ${selected.has(e.name) ? 'selected' : ''}`} role="button" {...opens(() => open(e))} title={e.name}>
                  <label className="files-check" onClick={(ev) => ev.stopPropagation()}>
                    {!e.shared && <input type="checkbox" checked={selected.has(e.name)} onChange={() => toggle(e.name)} aria-label="Auswählen" />}
                  </label>
                  <div className="files-thumb">
                    {isImg ? <img src={rawUrl(e.name)} alt="" loading="lazy" /> : <FileIcon entry={e} size={40} />}
                  </div>
                  <div className="files-tile-name">{e.name}</div>
                  <div className="files-tile-meta">{about(e)}</div>
                  {actions(e)}
                </div>
              );
            })}
          </MotionList>
        ) : (
          <div className={`table-wrap ${stale ? 'stale' : ''}`}>
            <table className="table files-table">
              <thead>
                <tr>
                  <th style={{ width: 34 }}>
                    <input type="checkbox" checked={allChosen} onChange={() => setSelected(allChosen ? new Set() : new Set(choosable.map((e) => e.name)))} aria-label="Alle auswählen" />
                  </th>
                  <th>Name</th><th className="num">Größe</th><th>Geändert</th><th />
                </tr>
              </thead>
              <MotionList as="tbody">
                {shown.map((e) => (
                  <tr key={e.name} className={`clickable ${selected.has(e.name) ? 'selected' : ''}`} {...opens(() => open(e))}>
                    <td onClick={(ev) => ev.stopPropagation()}>
                      {!e.shared && <input type="checkbox" checked={selected.has(e.name)} onChange={() => toggle(e.name)} aria-label="Auswählen" />}
                    </td>
                    <td>
                      <span className="row" style={{ gap: 10 }}>
                        <FileIcon entry={e} />
                        <span className="files-label">
                          <span className="files-name" style={{ fontWeight: e.dir ? 600 : 450 }}>{e.name}</span>
                          <span className={e.shared ? 'faint' : 'faint files-meta'}>{about(e)}</span>
                        </span>
                      </span>
                    </td>
                    <td className="num mono faint">{e.dir ? '' : bytes(e.size)}</td>
                    <td className="nowrap faint" title={dateTime(e.mtime)}>{relative(e.mtime)}</td>
                    <td>{actions(e)}</td>
                  </tr>
                ))}
              </MotionList>
            </table>
          </div>
        )}

        {entries?.length > 0 && (
          <div className="files-foot">
            {folderCount > 0 && `${folderCount} Ordner`}{folderCount > 0 && fileCount > 0 && ' · '}
            {fileCount > 0 && `${fileCount} ${fileCount === 1 ? 'Datei' : 'Dateien'} · ${bytes(shown.reduce((a, e) => a + (e.size || 0), 0))}`}
            <div className="spacer" />
            <span className="faint">Dateien einfach hierher ziehen zum Hochladen</span>
          </div>
        )}
      </div>

      {taken && <ReplaceDialog names={taken.names} onClose={() => setTaken(null)} onPick={(replace) => { start(taken.batch.map((x) => ({ ...x, replace: replace && taken.names.includes(x.name) }))); setTaken(null); }} />}
      {versions && <VersionsDialog entry={versions} path={join(versions.name)} onChanged={load} onClose={() => setVersions(null)} />}
      {dialog && <NameDialog {...dialog} onClose={() => setDialog(null)} />}
      {preview && previewIndex >= 0 && (
        <Preview entry={previewList[previewIndex]} url={rawUrl(preview)} downloadUrl={downloadUrl(preview)} onClose={() => setPreview(null)}
          onPrev={previewIndex > 0 ? () => setPreview(previewList[previewIndex - 1].name) : null}
          onNext={previewIndex < previewList.length - 1 ? () => setPreview(previewList[previewIndex + 1].name) : null} />
      )}
    </>
  );
}
