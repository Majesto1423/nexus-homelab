import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Plus, Search, FileDown, Trash2, Folder, FolderOpen, FileText, Files, ChevronRight, Clock, Type, Server, BookOpen, Network,
  AlertOctagon, ListTree, Home, X, History, RotateCcw,
} from 'lucide-react';
import { api } from '../api.js';
import { useAutosave } from '../autosave.js';
import { canEdit } from '../access.js';
import Editor from '../components/Editor.jsx';
import { Conflict, LoadError, Modal, Skeleton, toast, useBusy, useLoad } from '../components/ui.jsx';
import { counted, relative, dateTime } from '../format.js';
import { todayIso } from '../planner.js';
import Related from '../components/Related.jsx';
import DocsTabs from '../components/DocsTabs.jsx';
import { Count, Unfold } from '../motion.jsx';
import TrashButton from '../components/Trash.jsx';

const pref = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(`docs.${k}`)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(`docs.${k}`, JSON.stringify(v)); } catch {} },
};

const today = () => new Date().toLocaleDateString('de-DE');
const TEMPLATES = [
  {
    key: 'server', icon: Server, tone: 'blue', title: 'Server-Steckbrief', folder: 'Server', desc: 'Hardware, Netzwerk, Dienste und Zugang eines Hosts',
    content: () => `<h2>Überblick</h2><table><tbody><tr><th><p>Hostname</p></th><td><p></p></td></tr><tr><th><p>Rolle</p></th><td><p></p></td></tr><tr><th><p>Standort</p></th><td><p></p></td></tr><tr><th><p>Betriebssystem</p></th><td><p></p></td></tr></tbody></table><h2>Hardware</h2><ul><li><p>CPU: </p></li><li><p>RAM: </p></li><li><p>Datenträger: </p></li></ul><h2>Netzwerk</h2><table><tbody><tr><th><p>IP-Adresse</p></th><td><p></p></td></tr><tr><th><p>VLAN</p></th><td><p></p></td></tr><tr><th><p>Switch-Port</p></th><td><p></p></td></tr></tbody></table><h2>Dienste</h2><ul><li><p></p></li></ul><h2>Zugang</h2><p>Wo liegen Zugangsdaten und SSH-Schlüssel?</p><h2>Backup</h2><p>Was wird wohin und wie oft gesichert?</p><p><em>Angelegt am ${today()}</em></p>`,
  },
  {
    key: 'howto', icon: BookOpen, tone: 'green', title: 'Anleitung', folder: 'Anleitungen', desc: 'Schritt für Schritt mit Voraussetzungen und Prüfung',
    content: () => `<h2>Ziel</h2><p>Was soll am Ende funktionieren?</p><h2>Voraussetzungen</h2><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p></p></li></ul><h2>Schritte</h2><ol><li><p></p></li><li><p></p></li><li><p></p></li></ol><h2>Prüfen</h2><pre><code></code></pre><h2>Quellen</h2><ul><li><p></p></li></ul>`,
  },
  {
    key: 'network', icon: Network, tone: 'teal', title: 'Netzwerk-Notiz', folder: 'Netzwerk', desc: 'VLANs, Subnetze, Firewall-Regeln und Portbelegung',
    content: () => `<h2>VLANs</h2><table><tbody><tr><th><p>ID</p></th><th><p>Name</p></th><th><p>Subnetz</p></th><th><p>Zweck</p></th></tr><tr><td><p></p></td><td><p></p></td><td><p></p></td><td><p></p></td></tr></tbody></table><h2>Firewall-Regeln</h2><table><tbody><tr><th><p>Von</p></th><th><p>Nach</p></th><th><p>Port</p></th><th><p>Aktion</p></th></tr><tr><td><p></p></td><td><p></p></td><td><p></p></td><td><p></p></td></tr></tbody></table><h2>Notizen</h2><p></p>`,
  },
  {
    key: 'incident', icon: AlertOctagon, tone: 'red', title: 'Störung', folder: 'Störungen', desc: 'Was ist passiert, Ursache, Lösung und Vorbeugung',
    content: () => `<p><strong>Datum:</strong> ${today()}</p><h2>Was ist passiert?</h2><p></p><h2>Auswirkung</h2><p>Welche Dienste waren betroffen und wie lange?</p><h2>Ursache</h2><p></p><h2>Lösung</h2><ol><li><p></p></li></ol><h2>Vorbeugung</h2><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p></p></li></ul>`,
  },
];

const wordsText = (n) => `${n.toLocaleString('de-DE')} ${n === 1 ? 'Wort' : 'Wörter'}`;
const readMin = (n) => Math.max(1, Math.round(n / 200));

function headingsOf(html) {
  const out = [];
  const re = /<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi;
  let m;
  while ((m = re.exec(html || ''))) {
    const text = m[2].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
    if (text) out.push({ level: Number(m[1]), text, index: out.length });
  }
  return out;
}
const countWords = (html) => {
  const t = String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').trim();
  return t ? t.split(/\s+/).length : 0;
};

function DocVersions({ id, onRestore, onClose }) {
  const { data, error, reload } = useLoad(id, (signal) => api.get(`/api/docs/${id}/versions`, signal));
  const [picked, setPicked] = useState(null);
  const chosen = picked ?? data?.versions[0]?.id ?? null;
  const { data: version, stale, error: unread, reload: again } = useLoad(chosen, (signal) => (chosen ? api.get(`/api/docs/${id}/versions/${chosen}`, signal) : null));
  const [busy, once] = useBusy();
  const restore = once(async () => {
    try { await api.post(`/api/docs/${id}/versions/${chosen}/restore`); await onRestore(); toast('Fassung wiederhergestellt'); onClose(); } catch (e) { toast(e.message, true); }
  });
  const none = data && !data.versions.length;
  return (
    <Modal wide title="Frühere Fassungen" onClose={onClose} asks={false}
      footer={<><span className="hint">{none ? '' : 'Die jetzige Fassung bleibt beim Wiederherstellen in dieser Liste.'}</span><div className="spacer" /><button type="button" className="btn" onClick={onClose}>Schließen</button>
        {!none && <button type="button" className="btn primary" onClick={restore} disabled={busy || !version || stale}><RotateCcw size={15} /> Diese Fassung wiederherstellen</button>}</>}>
      {!data ? <Skeleton error={error} onRetry={reload} /> : none ? <p className="muted">Noch keine. Beim Schreiben hebt Nexus etwa alle zehn Minuten eine Fassung auf, höchstens 50.</p> : (
        <div className="vs">
          <div className="vs-list" role="group" aria-label="Fassungen">
            {data.versions.map((v) => (
              <button key={v.id} type="button" data-view className={chosen === v.id ? 'on' : ''} aria-pressed={chosen === v.id} onClick={() => setPicked(v.id)}>
                <strong>{dateTime(v.at)}</strong><small>{[v.by, wordsText(v.words)].filter(Boolean).join(' · ')}</small>
              </button>
            ))}
          </div>
          <div className={`vs-text ${stale ? 'stale' : ''}`}>
            {!version ? <Skeleton error={unread} onRetry={again} /> : <><h2>{version.title}</h2><Editor key={version.id} readOnly content={version.content} /></>}
          </div>
        </div>
      )}
    </Modal>
  );
}

function DocEditor({ id, folders, onSaved, onDeleted }) {
  const [doc, setDoc] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [versions, setVersions] = useState(false);
  const [start, setStart] = useState(0);
  const saving = useAutosave(`/api/docs/${id}`, {
    name: `„${doc?.title || 'Dokument'}“`, version: 'updated_at',
    onSaved: (saved) => { setDoc((d) => d && { ...d, updated_at: saved.updated_at }); onSaved(saved); },
    onOther: (other) => { setDoc(other); setStart((n) => n + 1); onSaved(other); },
  });
  const { state, change: save, flush, load, remove: del } = saving;
  const body = useRef();

  const [error, setError] = useState(null);
  const open = () => { setError(null); load().then(setDoc).catch(setError); };
  useEffect(open, []);

  const change = (patch) => {
    setDoc((d) => ({ ...d, ...patch }));
    save(patch);
  };

  const exportPdf = async () => {
    await flush();
    setExporting(true);
    try {
      await (await import('../pdf.js')).exportDocsPdf([{ ...doc, updated_at: Date.now() }]);
    } catch (e) {
      toast(`PDF-Export fehlgeschlagen: ${e.message}`, true);
    } finally {
      setExporting(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`Dokument „${doc.title}“ in den Papierkorb verschieben?`)) return;
    try {
      await del();
      onDeleted();
    } catch (e) { toast(e.message, true); }
  };

  const toc = useMemo(() => headingsOf(doc?.content), [doc?.content]);
  const words = useMemo(() => countWords(doc?.content), [doc?.content]);
  const jump = (h) => {
    const el = body.current?.querySelectorAll('.ProseMirror h1, .ProseMirror h2, .ProseMirror h3')[h.index];
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (!doc) return <div className="card card-pad"><Skeleton error={error} onRetry={open}><Link className="btn sm" to="/docs">Alle Dokumente</Link></Skeleton></div>;

  const status = state === 'saving' ? ['', 'Speichert…'] : ['dirty', 'conflict'].includes(state) ? ['warn', 'Ungespeichert'] : state === 'error' ? ['err', 'Fehler beim Speichern'] : ['ok', `Gespeichert ${relative(doc.updated_at)}`];

  return (
    <div className={`doc-main ${toc.length > 1 ? 'with-toc' : ''}`}>
      <div className="stack" style={{ minWidth: 0 }}>
        <div className="doc-crumbs">
          <Link to="/docs"><Home size={13} /> Dokumentation</Link>
          {doc.folder && <><ChevronRight size={13} /><span>{doc.folder}</span></>}
        </div>
        <div className="doc-head">
          <input aria-label="Titel" className="doc-title-input" readOnly={!canEdit('docs')} value={doc.title} onChange={(e) => change({ title: e.target.value })} placeholder="Titel" />
          <div className="btn-group" style={{ flexWrap: 'nowrap' }}>
            <button className="btn" onClick={exportPdf} disabled={exporting}><FileDown size={15} /> {exporting ? 'Erstelle PDF…' : 'PDF'}</button>
            <button className="btn icon" onClick={async () => { await flush(); setVersions(true); }} title="Frühere Fassungen" aria-label="Frühere Fassungen"><History size={15} /></button>
            <button className="btn danger icon" onClick={remove} title="Löschen"><Trash2 size={15} /></button>
          </div>
        </div>
        <div className="doc-meta">
          <label className="doc-folder-pick" title="Ordner">
            <Folder size={14} />
            <input list="doc-folders" readOnly={!canEdit('docs')} value={doc.folder || ''} onChange={(e) => change({ folder: e.target.value })} placeholder="Ohne Ordner" />
            <datalist id="doc-folders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
          </label>
          <span><Type size={13} /> {wordsText(words)} · {readMin(words)} Min. Lesezeit</span>
          <span title={`Angelegt ${dateTime(doc.created_at)}`}><Clock size={13} /> angelegt {relative(doc.created_at)}</span>
          <div className="spacer" />
          <span className={`badge ${status[0]}`}>{status[1]}</span>
        </div>
        <div className="card doc-body" ref={body}>
          <Editor key={start} content={doc.content} readOnly={!canEdit('docs')} onChange={(html) => change({ content: html })} />
        </div>
        <Conflict saving={saving} what="Dieses Dokument">{(other) => <><h2>{other.title}</h2><Editor readOnly content={other.content} /></>}</Conflict>
        {versions && <DocVersions id={id} onRestore={saving.takeOther} onClose={() => setVersions(false)} />}
        <Related type="doc" id={id} title="Erwähnt in diesem Dokument" refresh={state === 'saved' ? doc.content : null} />
      </div>
      {toc.length > 1 && (
        <aside className="doc-toc">
          <div className="doc-toc-head"><ListTree size={14} /> Inhalt</div>
          {toc.map((h) => (
            <button key={h.index} className={`lvl-${h.level}`} onClick={() => jump(h)}>{h.text}</button>
          ))}
        </aside>
      )}
    </div>
  );
}

function DocsHome({ docs, onCreate }) {
  const folders = [...new Set(docs.map((d) => d.folder).filter(Boolean))];
  const words = docs.reduce((a, d) => a + (d.words || 0), 0);
  const recent = [...docs].sort((a, b) => b.updated_at - a.updated_at).slice(0, 6);
  const last = recent[0];

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="kpis">
        <div className="card kpi">
          <div className="kpi-head"><span className="chip-icon blue"><FileText size={16} /></span><span className="kpi-label">Dokumente</span></div>
          <div className="kpi-value"><Count>{docs.length}</Count></div>
          <div className="kpi-sub">{counted(docs.reduce((a, d) => a + (d.images || 0), 0), 'Bild', 'Bilder')} eingebettet</div>
        </div>
        <div className="card kpi">
          <div className="kpi-head"><span className="chip-icon amber"><Folder size={16} /></span><span className="kpi-label">Ordner</span></div>
          <div className="kpi-value"><Count>{folders.length}</Count></div>
          <div className="kpi-sub">{docs.filter((d) => !d.folder).length === 1 ? '1 Dokument' : `${docs.filter((d) => !d.folder).length} Dokumente`} ohne Ordner</div>
        </div>
        <div className="card kpi">
          <div className="kpi-head"><span className="chip-icon violet"><Type size={16} /></span><span className="kpi-label">Umfang</span></div>
          <div className="kpi-value"><Count>{words.toLocaleString('de-DE')}</Count></div>
          <div className="kpi-sub">Wörter · etwa {readMin(words)} Min. Lesezeit</div>
        </div>
        <div className="card kpi">
          <div className="kpi-head"><span className="chip-icon teal"><Clock size={16} /></span><span className="kpi-label">Zuletzt bearbeitet</span></div>
          <div className="kpi-value">{last ? relative(last.updated_at) : '–'}</div>
          <div className="kpi-sub">{last ? last.title : 'noch nichts'}</div>
        </div>
      </div>

      <section className="edit-only">
        <h2 className="ph-section">Neu aus Vorlage</h2>
        <div className="doc-templates">
          <button className="card doc-template" onClick={onCreate}>
            <span className="chip-icon plain"><Plus size={16} /></span>
            <span><strong>Leeres Dokument</strong><small>Ohne Vorgaben anfangen</small></span>
          </button>
          {TEMPLATES.map((t) => (
            <button key={t.key} className="card doc-template" onClick={(e) => onCreate(e, t)}>
              <span className={`chip-icon ${t.tone}`}><t.icon size={16} /></span>
              <span><strong>{t.title}</strong><small>{t.desc}</small></span>
            </button>
          ))}
        </div>
      </section>

      {recent.length > 0 && (
        <section>
          <h2 className="ph-section">Zuletzt bearbeitet</h2>
          <div className="doc-cards">
            {recent.map((d) => (
              <Link key={d.id} to={`/docs/${d.id}`} className="card doc-card">
                <div className="doc-card-top">
                  <FileText size={16} className="faint" />
                  <strong>{d.title}</strong>
                </div>
                <p>{d.excerpt || <span className="faint">Noch leer.</span>}</p>
                <div className="doc-card-foot">
                  {d.folder ? <span className="badge"><Folder size={11} /> {d.folder}</span> : <span className="faint">Ohne Ordner</span>}
                  <div className="spacer" />
                  <span className="faint">{wordsText(d.words || 0)} · {relative(d.updated_at)}</span>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export default function Docs() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data: docs, error, reload: load, setData: setDocs } = useLoad('docs', (signal) => api.get('/api/docs', signal));
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [exportingAll, setExportingAll] = useState(false);
  const [busy, once] = useBusy();
  const [closed, setClosedState] = useState(() => pref.get('closed', {}));
  const toggleFolder = (f) => setClosedState((c) => { const n = { ...c, [f]: !c[f] }; pref.set('closed', n); return n; });

  const before = useRef(id);
  useEffect(() => { if (before.current && !id) load(); before.current = id; }, [id, load]);

  useEffect(() => {
    if (!query.trim()) return setResults(null);
    const stop = new AbortController();
    const t = setTimeout(() => api.get(`/api/docs?q=${encodeURIComponent(query)}`, stop.signal).then(setResults).catch(() => {}), 250);
    return () => { clearTimeout(t); stop.abort(); };
  }, [query]);

  const all = docs || [];
  const folders = useMemo(() => [...new Set(all.map((d) => d.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de')), [all]);
  const list = results || all;
  const grouped = useMemo(() => {
    const g = {};
    for (const d of list) (g[d.folder || ''] ||= []).push(d);
    return Object.entries(g).sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'de')));
  }, [list]);
  const current = all.find((d) => String(d.id) === id);

  const create = once(async (e, tpl) => {
    try {
      const doc = await api.post('/api/docs', tpl
        ? { title: tpl.title, folder: tpl.folder, content: tpl.content() }
        : { title: 'Neues Dokument', folder: current?.folder || '' });
      await load();
      navigate(`/docs/${doc.id}`);
    } catch (err) {
      toast(err.message, true);
    }
  });

  const exportAll = async () => {
    setExportingAll(true);
    try {
      const full = await api.get('/api/docs?full=1');
      if (!full.length) return toast('Keine Dokumente vorhanden', true);
      await (await import('../pdf.js')).exportDocsPdf(full, `Nexus-Dokumentation ${todayIso()}`);
    } catch (e) {
      toast(`PDF-Export fehlgeschlagen: ${e.message}`, true);
    } finally {
      setExportingAll(false);
    }
  };

  const onSaved = (saved) => setDocs((ds) => ds?.map((d) => (d.id === saved.id ? {
    ...d, title: saved.title, folder: saved.folder, updated_at: saved.updated_at,
  } : d)));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dokumentation</h1>
          <div className="sub">Anleitungen, Steckbriefe und Notizen, mit Bildern, Tabellen und Code</div>
        </div>
        <div className="spacer" />
        <DocsTabs />
        <div className="head-tools">
          <TrashButton base="/api/docs" onChanged={load} />
          <button className="btn" onClick={exportAll} disabled={exportingAll || !all.length}><Files size={15} /> {exportingAll ? 'Erstelle PDF…' : 'Alle als PDF'}</button>
          <button className="btn primary" onClick={create} disabled={busy}><Plus size={16} /> Dokument</button>
        </div>
      </div>
      <div className="docs-layout">
        <div className="card doc-list">
          <div className="doc-search">
            <div className="search">
              <Search size={15} />
              <input aria-label="Dokumente durchsuchen" placeholder="Volltextsuche…" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            {query && <button className="btn sm icon ghost" onClick={() => setQuery('')} aria-label="Suche löschen"><X size={14} /></button>}
          </div>
          <Link to="/docs" className={`doc-link doc-home ${!id ? 'active' : ''}`}><Home size={14} /> Übersicht</Link>
          {results && <div className="doc-hits">{results.length} Treffer für „{query}“</div>}
          {docs && !list.length && <div className="empty" style={{ padding: 24 }}>{results ? 'Keine Treffer' : 'Noch keine Dokumente'}</div>}
          {grouped.map(([folder, items]) => {
            const isOpen = results || !closed[folder];
            return (
              <div key={folder || '_'} className="doc-group">
                <button className="doc-folder" onClick={() => toggleFolder(folder)}>
                  <ChevronRight size={13} className={`doc-caret ${isOpen ? 'open' : ''}`} />
                  {isOpen ? <FolderOpen size={14} /> : <Folder size={14} />}
                  <span>{folder || 'Ohne Ordner'}</span>
                  <small>{items.length}</small>
                </button>
                {isOpen && <Unfold>{items.map((d) => (
                  <Link key={d.id} to={`/docs/${d.id}`} className={`doc-link ${String(d.id) === id ? 'active' : ''}`}>
                    <span className="doc-link-title">{d.title}</span>
                    {results && d.excerpt ? <small className="doc-link-snip">{d.excerpt}</small> : <small>{relative(d.updated_at)}</small>}
                  </Link>
                ))}</Unfold>}
              </div>
            );
          })}
        </div>
        <div style={{ minWidth: 0 }}>
          {id ? (
            <DocEditor key={id} id={id} folders={folders} onSaved={onSaved} onDeleted={() => { load(); navigate('/docs'); }} />
          ) : docs ? (
            <DocsHome docs={all} onCreate={create} />
          ) : error && <div className="card"><LoadError error={error} onRetry={load} /></div>}
        </div>
      </div>
    </>
  );
}
