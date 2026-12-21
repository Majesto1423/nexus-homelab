import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Camera, Search, X, Mail, MailCheck, CalendarClock, ChevronRight, Download, ExternalLink, FolderOpen, Trash2, Layers, ScanText, Copy,
  AlertTriangle, CheckCircle2, Circle, Home, Link2, RefreshCw, FileText,
} from 'lucide-react';
import { api } from '../api.js';
import { copyText, PageSkeleton, Skeleton, toast } from '../components/ui.jsx';
import { relative, daysUntil } from '../format.js';
import LetterScanner, { REMIND } from '../components/LetterScanner.jsx';
import DocsTabs from '../components/DocsTabs.jsx';
import { moduleOn } from '../modules.js';

const dmy = (iso, opts = { day: '2-digit', month: '2-digit', year: 'numeric' }) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('de-DE', opts) : '');
const dueText = (iso) => {
  const d = daysUntil(iso);
  if (d < 0) return `${-d === 1 ? 'seit gestern' : `seit ${-d} Tagen`} überfällig`;
  if (d === 0) return 'heute fällig';
  if (d === 1) return 'morgen fällig';
  return d <= 14 ? `in ${d} Tagen fällig` : `fällig am ${dmy(iso)}`;
};
const dueTone = (iso) => { const d = daysUntil(iso); return d < 0 ? 'err' : d <= 3 ? 'warn' : ''; };
const fileFolder = (file) => (file ? file.split('/').slice(0, -1).join('/') : '');
const filesUrl = (folder) => `/files/${folder.split('/').map(encodeURIComponent).join('/')}`;
const OCR_LABEL = { pending: 'Texterkennung wartet…', running: 'Text wird erkannt…', failed: 'Texterkennung fehlgeschlagen', done: null };

function DueBadge({ letter }) {
  if (!letter.due_date) return null;
  if (letter.status === 'done') return <span className="badge ok"><CheckCircle2 size={11} /> erledigt</span>;
  return <span className={`badge ${dueTone(letter.due_date)}`}><CalendarClock size={11} /> {dueText(letter.due_date)}</span>;
}

function LetterCard({ l }) {
  return (
    <Link to={`/docs/briefe/${l.id}`} className={`card lt-card ${l.status === 'done' ? 'done' : ''}`}>
      <div className="lt-thumb">
        {l.thumb && !l.missing ? <img src={l.thumb} alt="" loading="lazy" /> : <FileText size={28} className="faint" />}
        {l.pages > 1 && <span className="lt-pagecount"><Layers size={11} /> {l.pages}</span>}
      </div>
      <div className="lt-card-body">
        <strong>{l.title}</strong>
        <span className="lt-card-sub">{[l.sender, dmy(l.letter_date || l.received_date)].filter(Boolean).join(' · ')}</span>
        {l.snippet && <small className="lt-snip">{l.snippet}</small>}
        <div className="lt-card-badges">
          {l.category && <span className="badge">{l.category}</span>}
          <DueBadge letter={l} />
          {l.missing && <span className="badge err">Datei fehlt</span>}
        </div>
      </div>
    </Link>
  );
}

// ---------- detail ----------

function LetterDetail({ id, letters, categories, onChanged, onDeleted }) {
  const [l, setL] = useState(null);
  const [state, setState] = useState('saved');
  const [rescan, setRescan] = useState(false);
  const [showText, setShowText] = useState(false);
  const pending = useRef({});
  const timer = useRef();

  const load = () => api.get(`/api/letters/${id}`).then(setL).catch((e) => toast(e.message, true));
  useEffect(() => { setL(null); setShowText(false); load(); }, [id]);

  // the OCR runs in the background; check back until it is through
  useEffect(() => {
    if (!l || !['pending', 'running'].includes(l.ocr_state)) return undefined;
    const t = setTimeout(() => api.get(`/api/letters/${id}`).then((n) => setL({ ...n, ...pending.current })).catch(() => {}), 4000);
    return () => clearTimeout(t);
  }, [l, id]);

  const flush = async () => {
    clearTimeout(timer.current);
    const changes = pending.current;
    if (!Object.keys(changes).length) return;
    pending.current = {};
    setState('saving');
    try {
      const saved = await api.put(`/api/letters/${id}`, changes);
      setL((cur) => ({ ...saved, ...pending.current, ocr_text: saved.ocr_text ?? cur?.ocr_text }));
      setState(Object.keys(pending.current).length ? 'dirty' : 'saved');
      onChanged(saved);
    } catch (e) {
      pending.current = { ...changes, ...pending.current };
      setState('error');
      toast(`Speichern fehlgeschlagen: ${e.message}`, true);
    }
  };
  useEffect(() => () => { flush(); }, [id]);

  const change = (patch, now = false) => {
    pending.current = { ...pending.current, ...patch };
    setL((cur) => ({ ...cur, ...patch }));
    setState('dirty');
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, now ? 0 : 900);
  };

  const remove = async () => {
    if (!window.confirm(`Brief „${l.title}“ löschen? Das PDF unter Dateien wird ebenfalls gelöscht${l.task_id ? ', eine offene Planer-Aufgabe dazu auch' : ''}.`)) return;
    pending.current = {};
    try {
      await api.del(`/api/letters/${id}`);
      onDeleted();
    } catch (e) { toast(e.message, true); }
  };
  const ocrAgain = async () => {
    try { setL(await api.post(`/api/letters/${id}/ocr`)); } catch (e) { toast(e.message, true); }
  };
  const copyOcr = () => copyText(l.ocr_text || '', 'Text kopiert');

  if (!l) return <div className="card card-pad"><Skeleton /></div>;

  const status = state === 'saving' ? ['', 'Speichert…'] : state === 'dirty' ? ['warn', 'Ungespeichert'] : state === 'error' ? ['err', 'Fehler beim Speichern'] : ['ok', 'Gespeichert'];
  const raw = `/api/files/raw?path=${encodeURIComponent(l.file || '')}`;
  const download = `/api/files/download?path=${encodeURIComponent(l.file || '')}`;
  const suggestDate = l.date_guess && l.date_guess !== l.letter_date;

  return (
    <div className="lt-detail">
      <div className="doc-crumbs">
        <Link to="/docs/briefe"><Home size={13} /> Briefe</Link>
        {l.category && <><ChevronRight size={13} /><span>{l.category}</span></>}
      </div>
      <div className="lt-detail-grid">
        <div className="lt-detail-pages">
          {l.missing ? (
            <div className="card empty"><AlertTriangle size={26} /><div>Die PDF-Datei wurde unter Dateien verschoben oder gelöscht.</div>
              <div className="faint" style={{ marginTop: 4 }}>Erwartet: {l.file}</div></div>
          ) : (
            l.page_urls.map((u, i) => (
              <a key={u} href={u} target="_blank" rel="noreferrer" className="card lt-sheet">
                <img src={u} alt={`Seite ${i + 1}`} loading={i ? 'lazy' : 'eager'} />
                {l.pages > 1 && <span className="lt-sheet-no">{i + 1} / {l.pages}</span>}
              </a>
            ))
          )}
        </div>

        <div className="lt-detail-side">
          <div className="card lt-side-card">
            <input className="lt-title-input" value={l.title} onChange={(e) => change({ title: e.target.value })} onBlur={flush} aria-label="Betreff" />
            <div className="row wrap" style={{ gap: 6 }}>
              <span className={`badge ${status[0]}`}>{status[1]}</span>
              {OCR_LABEL[l.ocr_state] && <span className={`badge ${l.ocr_state === 'failed' ? 'err' : ''}`} title={l.ocr_error || ''}>{l.ocr_state !== 'failed' && <span className="spinner xs" />}{OCR_LABEL[l.ocr_state]}</span>}
              <span className="faint" style={{ fontSize: 12 }}>{l.pages} {l.pages === 1 ? 'Seite' : 'Seiten'} · {(l.size / 1024 / 1024).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB · angelegt {relative(l.created_at)}</span>
            </div>

            <button className={`lt-status ${l.status === 'done' ? 'done' : ''}`} onClick={() => change({ status: l.status === 'done' ? 'open' : 'done' }, true)}>
              {l.status === 'done' ? <CheckCircle2 size={18} /> : <Circle size={18} />}
              <span><strong>{l.status === 'done' ? 'Erledigt' : 'Offen'}</strong><small>{l.status === 'done' ? 'Tippen, um den Brief wieder zu öffnen' : 'Tippen, wenn nichts mehr zu tun ist'}</small></span>
            </button>

            <div className="form-grid lt-form">
              <label className="field"><span>Absender</span>
                <input value={l.sender || ''} onChange={(e) => change({ sender: e.target.value })} onBlur={flush} list="lt-d-senders" />
                <datalist id="lt-d-senders">{[...new Set(letters.map((x) => x.sender).filter(Boolean))].map((s) => <option key={s} value={s} />)}</datalist></label>
              <label className="field"><span>Kategorie</span>
                <input value={l.category || ''} onChange={(e) => change({ category: e.target.value })} onBlur={flush} list="lt-d-cats" />
                <datalist id="lt-d-cats">{[...new Set([...categories, ...letters.map((x) => x.category).filter(Boolean)])].map((s) => <option key={s} value={s} />)}</datalist></label>
              <label className="field"><span>Datum des Briefs</span>
                <input type="date" value={l.letter_date || ''} onChange={(e) => change({ letter_date: e.target.value }, true)} />
                {suggestDate && (
                  <button type="button" className="lt-suggest" onClick={() => change({ letter_date: l.date_guess }, true)}>
                    Im Text erkannt: {dmy(l.date_guess)} übernehmen
                  </button>
                )}</label>
              <label className="field"><span>Eingegangen am</span>
                <input type="date" value={l.received_date || ''} onChange={(e) => change({ received_date: e.target.value }, true)} /></label>
              <label className="field"><span>Frist</span>
                <input type="date" value={l.due_date || ''} onChange={(e) => change({ due_date: e.target.value, ...(e.target.value && l.remind == null && !l.due_date ? { remind: 4320 } : {}) }, true)} /></label>
              <label className="field"><span>Erinnerung</span>
                <select value={l.remind == null ? '' : String(l.remind)} disabled={!l.due_date} onChange={(e) => change({ remind: e.target.value === '' ? null : Number(e.target.value) }, true)}>
                  {REMIND.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
              <label className="field full"><span>Notizen</span>
                <textarea rows={3} value={l.notes || ''} onChange={(e) => change({ notes: e.target.value })} onBlur={flush} placeholder="Was ist zu tun? Kundennummer …" /></label>
            </div>
            {l.due_date && (
              <div className={`lt-task ${l.status === 'done' ? 'done' : dueTone(l.due_date)}`}>
                <CalendarClock size={16} />
                <span>{l.status === 'done' ? 'Frist erledigt' : dueText(l.due_date)}</span>
                <div className="spacer" />
                {l.task_id && moduleOn('planner') && <Link to={`/planner/tasks?task=${l.task_id}`} className="btn sm ghost"><Link2 size={13} /> Im Planer</Link>}
              </div>
            )}
          </div>

          <div className="card lt-side-card">
            <div className="lt-actions">
              {!l.missing && <a className="btn" href={download} download><Download size={15} /> PDF</a>}
              {!l.missing && <a className="btn lt-desktop" href={raw} target="_blank" rel="noreferrer"><ExternalLink size={15} /> Öffnen</a>}
              <button className="btn" onClick={() => setRescan(true)} disabled={l.missing}><Camera size={15} /> Seiten bearbeiten</button>
              {l.file && <Link className="btn" to={filesUrl(fileFolder(l.file))}><FolderOpen size={15} /> In Dateien</Link>}
              <div className="spacer" />
              <button className="btn danger icon" onClick={remove} title="Brief löschen" aria-label="Brief löschen"><Trash2 size={15} /></button>
            </div>
          </div>

          <div className="card lt-side-card">
            <div className="row">
              <strong className="row" style={{ gap: 7 }}><ScanText size={16} /> Erkannter Text</strong>
              <div className="spacer" />
              {l.ocr_text && <button className="btn sm ghost icon" onClick={copyOcr} title="Text kopieren" aria-label="Text kopieren"><Copy size={14} /></button>}
              {['done', 'failed'].includes(l.ocr_state) && <button className="btn sm ghost icon" onClick={ocrAgain} title="Text neu erkennen" aria-label="Text neu erkennen"><RefreshCw size={14} /></button>}
            </div>
            {l.ocr_state === 'done' ? (
              l.ocr_text ? (
                <>
                  <pre className={`lt-ocr ${showText ? 'open' : ''}`}>{l.ocr_text}</pre>
                  {l.ocr_text.length > 600 && <button className="btn sm ghost" onClick={() => setShowText((s) => !s)}>{showText ? 'Weniger zeigen' : 'Ganzen Text zeigen'}</button>}
                </>
              ) : <div className="faint">Kein Text gefunden.</div>
            ) : l.ocr_state === 'failed' ? (
              <div className="faint">{l.ocr_error || 'Unbekannter Fehler'}</div>
            ) : (
              <div className="faint row" style={{ gap: 8 }}><span className="spinner xs" /> Läuft im Hintergrund, das dauert pro Seite einige Sekunden. Danach findet die Suche den Brief auch über seinen Inhalt.</div>
            )}
          </div>
        </div>
      </div>

      {rescan && (
        <LetterScanner mode="replace" letter={l} onClose={() => setRescan(false)}
          onSaved={(saved) => { setRescan(false); setL(saved); onChanged(saved); toast('Seiten gespeichert'); }} />
      )}
    </div>
  );
}

// ---------- page ----------

export default function Letters() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState(null);
  const [cat, setCat] = useState('');
  const [show, setShow] = useState('all');
  const [scanning, setScanning] = useState(false);

  const load = () => api.get('/api/letters').then(setData).catch((e) => toast(e.message, true));
  useEffect(() => { if (!id || !data) load(); }, [id]);

  // homelab://open/docs/briefe?scan=1 (launcher shortcut "Brief scannen")
  useEffect(() => {
    if (params.get('scan') === '1') {
      setScanning(true);
      params.delete('scan');
      setParams(params, { replace: true });
    }
  }, [params]);

  useEffect(() => {
    if (!query.trim()) return setHits(null);
    const t = setTimeout(() => api.get(`/api/letters?q=${encodeURIComponent(query)}`).then((r) => setHits(r.letters)).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [query]);

  const all = data?.letters || [];
  const categories = data?.categories || [];
  const usedCats = useMemo(() => [...new Set(all.map((l) => l.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de')), [all]);
  const deadlines = useMemo(() => all.filter((l) => l.due_date && l.status !== 'done').sort((a, b) => a.due_date.localeCompare(b.due_date)), [all]);
  const list = useMemo(() => (hits || all).filter((l) => (!cat || l.category === cat) && (show === 'all' || (show === 'open' ? l.status !== 'done' : l.status === 'done'))), [hits, all, cat, show]);
  const byYear = useMemo(() => {
    const g = new Map();
    for (const l of list) {
      const y = (l.letter_date || l.received_date || '').slice(0, 4) || 'Ohne Datum';
      if (!g.has(y)) g.set(y, []);
      g.get(y).push(l);
    }
    return [...g];
  }, [list]);

  const onChanged = (saved) => setData((d) => d && ({ ...d, letters: d.letters.map((x) => (x.id === saved.id ? { ...x, ...saved } : x)) }));
  const onCreated = (saved) => {
    setScanning(false);
    toast('Brief gespeichert');
    load();
    navigate(`/docs/briefe/${saved.id}`);
  };

  const overdue = deadlines.filter((l) => daysUntil(l.due_date) < 0).length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Briefe</h1>
          <div className="sub">
            {data ? <>{all.length} {all.length === 1 ? 'Brief' : 'Briefe'}{deadlines.length > 0 && <> · {deadlines.length} offene {deadlines.length === 1 ? 'Frist' : 'Fristen'}</>}{overdue > 0 && <span className="lt-err"> · {overdue} überfällig</span>}</> : 'Post fotografieren, ablegen und Fristen im Blick behalten'}
          </div>
        </div>
        <div className="spacer" />
        <DocsTabs />
        <button className="btn primary" onClick={() => setScanning(true)}><Camera size={16} /> Brief scannen</button>
      </div>

      {id ? (
        <LetterDetail id={id} letters={all} categories={categories} onChanged={onChanged} onDeleted={() => { load(); navigate('/docs/briefe'); }} />
      ) : !data ? (
        <PageSkeleton />
      ) : !all.length ? (
        <div className="card lt-empty">
          <Mail size={34} />
          <h2>Noch keine Briefe</h2>
          <p>Fotografiere einen Brief mit dem Handy: Nexus findet das Blatt, richtet es gerade, macht ein sauberes PDF daraus und liest den Text, damit du ihn später über die Suche wiederfindest. Mit einer Frist landet er auch im Planer.</p>
          <button className="btn primary lg" onClick={() => setScanning(true)}><Camera size={17} /> Ersten Brief scannen</button>
        </div>
      ) : (
        <div className="stack" style={{ gap: 18 }}>
          {deadlines.length > 0 && !hits && (
            <section>
              <h2 className="ph-section"><CalendarClock size={14} /> Offene Fristen</h2>
              <div className="lt-deadlines">
                {deadlines.slice(0, 6).map((l) => (
                  <Link key={l.id} to={`/docs/briefe/${l.id}`} className={`card lt-deadline ${dueTone(l.due_date)}`}>
                    <div className="lt-deadline-day"><strong>{dmy(l.due_date, { day: 'numeric' })}</strong><small>{dmy(l.due_date, { month: 'short' })}</small></div>
                    <div className="lt-deadline-text"><strong>{l.title}</strong><small>{[l.sender, dueText(l.due_date)].filter(Boolean).join(' · ')}</small></div>
                  </Link>
                ))}
              </div>
            </section>
          )}

          <div className="lt-toolbar">
            <div className="search lt-search">
              <Search size={15} />
              <input placeholder="Betreff, Absender oder Text im Brief…" value={query} onChange={(e) => setQuery(e.target.value)} />
              {query && <button className="btn sm icon ghost" onClick={() => setQuery('')} aria-label="Suche löschen"><X size={14} /></button>}
            </div>
            <div className="seg" role="group" aria-label="Status">
              <button className={show === 'all' ? 'on' : ''} onClick={() => setShow('all')}>Alle</button>
              <button className={show === 'open' ? 'on' : ''} onClick={() => setShow('open')}><Mail size={13} /> Offen</button>
              <button className={show === 'done' ? 'on' : ''} onClick={() => setShow('done')}><MailCheck size={13} /> Erledigt</button>
            </div>
          </div>
          {usedCats.length > 0 && (
            <div className="lt-chips">
              <button className={`lt-chip ${!cat ? 'on' : ''}`} onClick={() => setCat('')}>Alle Kategorien</button>
              {usedCats.map((c) => <button key={c} className={`lt-chip ${cat === c ? 'on' : ''}`} onClick={() => setCat(cat === c ? '' : c)}>{c}</button>)}
            </div>
          )}
          {hits && <div className="faint">{list.length} Treffer für „{query}“</div>}
          {!list.length && <div className="card empty">Keine Briefe gefunden</div>}
          {byYear.map(([year, items]) => (
            <section key={year}>
              <h2 className="ph-section">{year} <span className="faint">· {items.length}</span></h2>
              <div className="lt-grid">{items.map((l) => <LetterCard key={l.id} l={l} />)}</div>
            </section>
          ))}
        </div>
      )}

      {scanning && <LetterScanner letters={all} categories={categories} onClose={() => setScanning(false)} onSaved={onCreated} />}
    </>
  );
}
