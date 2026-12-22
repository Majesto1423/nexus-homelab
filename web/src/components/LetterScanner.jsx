import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera, ImagePlus, X, RotateCcw, RotateCw, Sparkles, Maximize2, Trash2, Check, ChevronLeft, ChevronRight, FileText, ArrowRight, Plus,
} from 'lucide-react';
import { uploadWithProgress } from '../api.js';
import { dismiss, useFocusInside, useLayer } from '../leave.js';
import { toast } from './ui.jsx';
import { loadSource, detectCorners, rotateCanvas, rotateCorners, renderPage, FILTERS, FULL } from '../scan.js';
import { todayIso } from '../planner.js';


export const REMIND = [
  ['', 'Keine Erinnerung'],
  ['0', 'Am Fristtag, 9 Uhr'],
  ['1440', '1 Tag vorher'],
  ['4320', '3 Tage vorher'],
  ['10080', '1 Woche vorher'],
  ['20160', '2 Wochen vorher'],
];

let seq = 0;
const FILTER_PREF = 'letters.filter';
const prefFilter = () => { try { return localStorage.getItem(FILTER_PREF) || 'scan'; } catch { return 'scan'; } };

// ---------- corner editor ----------

function CornerEditor({ page, onDone, onCancel, onDelete }) {
  const [src, setSrc] = useState(page.src);
  const [corners, setCorners] = useState(page.corners);
  const [filter, setFilter] = useState(page.filter);
  const [drag, setDrag] = useState(null);
  const [busy, setBusy] = useState(false);
  const view = useRef();
  const wrap = useRef();
  const loupe = useRef();
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayer(onCancel);

  // the photo drawn small enough for the screen; handles work in fractions of it
  useEffect(() => {
    const c = view.current;
    const fit = () => {
      const area = wrap.current?.getBoundingClientRect();
      if (!area) return;
      const s = Math.min(area.width / src.width, area.height / src.height);
      const w = Math.floor(src.width * s), h = Math.floor(src.height * s);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      c.width = w * dpr;
      c.height = h * dpr;
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
      c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
      setBox({ w, h });
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [src]);

  useEffect(() => {
    if (drag == null || !loupe.current) return;
    const l = loupe.current;
    const ctx = l.getContext('2d');
    const [fx, fy] = corners[drag];
    const zoom = 3;
    const size = l.width / zoom;
    const sx = fx * src.width, sy = fy * src.height;
    const k = src.width / box.w;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, l.width, l.height);
    ctx.drawImage(src, sx - (size * k) / 2, sy - (size * k) / 2, size * k, size * k, 0, 0, l.width, l.height);
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(l.width / 2, 0); ctx.lineTo(l.width / 2, l.height);
    ctx.moveTo(0, l.height / 2); ctx.lineTo(l.width, l.height / 2);
    ctx.stroke();
  }, [drag, corners, src, box.w]);

  const pointAt = (e) => {
    const r = view.current.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  const down = (i) => (e) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag(i);
  };
  const move = (e) => {
    if (drag == null) return;
    const p = pointAt(e);
    setCorners((cs) => cs.map((c, i) => (i === drag ? p : c)));
  };
  const up = () => setDrag(null);

  const rotate = (dir) => {
    setSrc((s) => rotateCanvas(s, dir));
    setCorners((cs) => rotateCorners(cs, dir));
  };

  const done = async () => {
    setBusy(true);
    // let the spinner paint before the canvas work blocks the thread
    await new Promise((r) => setTimeout(r, 30));
    try {
      const out = await renderPage(src, corners, filter);
      try { localStorage.setItem(FILTER_PREF, filter); } catch {}
      onDone({ ...page, src, corners, filter, ...out });
    } catch (e) {
      toast(e.message, true);
      setBusy(false);
    }
  };

  const pts = corners.map(([x, y]) => [x * box.w, y * box.h]);
  const loupeLeft = drag != null && corners[drag][0] < 0.5;

  return (
    <div className="lt-editor">
      <div className="lt-editor-top">
        <button className="btn icon ghost" onClick={onCancel} aria-label="Zurück"><ChevronLeft size={20} /></button>
        <strong>Seite {page.index + 1} zuschneiden</strong>
        <div className="spacer" />
        <button className="btn icon ghost danger" onClick={onDelete} title="Seite löschen" aria-label="Seite löschen"><Trash2 size={18} /></button>
      </div>
      <div className="lt-stage" ref={wrap} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <div className="lt-canvas" style={{ width: box.w, height: box.h }}>
          <canvas ref={view} />
          {box.w > 0 && (
            <svg className="lt-quad" width={box.w} height={box.h}>
              <path d={`M0 0H${box.w}V${box.h}H0Z M${pts.map((p) => p.join(' ')).join(' L')} Z`} fillRule="evenodd" className="lt-shade" />
              <polygon points={pts.map((p) => p.join(',')).join(' ')} className="lt-edge" />
            </svg>
          )}
          {box.w > 0 && pts.map(([x, y], i) => (
            <button key={i} type="button" className={`lt-handle ${drag === i ? 'on' : ''}`} style={{ left: x, top: y }}
              onPointerDown={down(i)} aria-label={['Ecke oben links', 'Ecke oben rechts', 'Ecke unten rechts', 'Ecke unten links'][i]} />
          ))}
        </div>
        {drag != null && <canvas ref={loupe} className={`lt-loupe ${loupeLeft ? 'right' : 'left'}`} width={132} height={132} />}
      </div>
      <div className="lt-editor-tools">
        <div className="seg lt-filters" role="group" aria-label="Filter">
          {FILTERS.map(([k, label]) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{label}</button>)}
        </div>
        <div className="row lt-tool-row">
          <button className="btn icon" onClick={() => rotate(-1)} title="Nach links drehen" aria-label="Nach links drehen"><RotateCcw size={17} /></button>
          <button className="btn icon" onClick={() => rotate(1)} title="Nach rechts drehen" aria-label="Nach rechts drehen"><RotateCw size={17} /></button>
          <button className="btn" onClick={() => setCorners(detectCorners(src))} title="Blatt automatisch finden"><Sparkles size={15} /> Auto</button>
          <button className="btn" onClick={() => setCorners(FULL)} title="Ganzes Foto verwenden"><Maximize2 size={15} /> Ganz</button>
          <div className="spacer" />
          <button className="btn primary" onClick={done} disabled={busy}>{busy ? <span className="spinner sm" /> : <Check size={16} />} Übernehmen</button>
        </div>
      </div>
    </div>
  );
}

// ---------- scanner ----------

// mode 'new': photograph pages, then fill in the details and upload. mode 'replace': edit the pages of an
// existing letter (add, remove, reorder, retake) and upload them as its new PDF.
export default function LetterScanner({ mode = 'new', letter, letters = [], categories = [], onClose, onSaved }) {
  const [pages, setPages] = useState([]);
  const [had, setHad] = useState(0); // pages of the stored letter
  const [pdf, setPdf] = useState(null);
  const [editing, setEditing] = useState(null);
  const [step, setStep] = useState('pages');
  const [loading, setLoading] = useState(mode === 'replace');
  const [progress, setProgress] = useState(null);
  const [form, setForm] = useState({ title: '', sender: '', category: '', letter_date: '', received_date: todayIso(), due_date: '', remind: '4320', notes: '' });
  const camera = useRef();
  const picker = useRef();
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const senders = useMemo(() => [...new Set(letters.map((l) => l.sender).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de')), [letters]);
  const cats = useMemo(() => [...new Set([...categories, ...letters.map((l) => l.category).filter(Boolean)])], [categories, letters]);

  // replacing: the current pages come back as ready pages (no second filter pass unless edited)
  useEffect(() => {
    if (mode !== 'replace' || !letter) return;
    let alive = true;
    (async () => {
      try {
        const out = [];
        for (const url of letter.page_urls || []) {
          const blob = await (await fetch(url, { credentials: 'same-origin' })).blob();
          const src = await loadSource(blob);
          out.push({ id: ++seq, src, corners: FULL, filter: 'original', blob, thumb: src.toDataURL('image/jpeg', 0.6), kept: true });
        }
        if (alive) { setPages(out); setHad(out.length); }
      } catch (e) {
        toast(`Seiten konnten nicht geladen werden: ${e.message}`, true);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [mode, letter]);

  // Back and Escape lead from the corners and from the details to the pages, and only from there out of the scanner
  const changed = pdf || pages.length !== had || pages.some((p, i) => !p.kept || p.id < pages[i - 1]?.id);
  const layer = useLayer(onClose, changed && !loading ? 'Der Brief ist noch nicht gespeichert. Seiten verwerfen?' : '');
  useLayer(() => setStep('pages'), '', step === 'details');
  const box = useRef(null);
  useFocusInside(box);

  const addFiles = async (files, edit) => {
    const list = [...files];
    const pdfs = list.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (pdfs.length) {
      if (mode === 'replace' || pages.length) {
        if (!window.confirm('Das PDF ersetzt die fotografierten Seiten. Fortfahren?')) return;
      }
      setPages([]);
      setPdf(pdfs[0]);
      if (mode === 'new') {
        set('title', form.title || pdfs[0].name.replace(/\.pdf$/i, ''));
        setStep('details');
      }
      return;
    }
    setLoading(true);
    try {
      const added = [];
      const filter = prefFilter();
      for (const f of list) {
        const src = await loadSource(f);
        const corners = detectCorners(src);
        const page = { id: ++seq, src, corners, filter };
        // a single new photo goes straight to the corner editor; several are processed with the found corners
        if (!(edit && list.length === 1)) Object.assign(page, await renderPage(src, corners, filter));
        added.push(page);
      }
      setPdf(null);
      setPages((ps) => [...ps, ...added]);
      if (edit && added.length === 1 && !added[0].blob) setEditing(added[0].id);
    } catch (e) {
      toast(e.message, true);
    } finally {
      setLoading(false);
    }
  };

  const shoot = () => camera.current?.click();

  const finishEdit = (page) => {
    setPages((ps) => ps.map((p) => (p.id === page.id ? { ...page, kept: false } : p)));
    setEditing(null);
  };
  const cancelEdit = () => {
    // a fresh photo that was never accepted is dropped again
    setPages((ps) => ps.filter((p) => p.id !== editing || p.blob));
    setEditing(null);
  };
  const removePage = (id) => {
    setPages((ps) => ps.filter((p) => p.id !== id));
    setEditing(null);
  };
  const movePage = (i, d) => setPages((ps) => {
    const n = [...ps];
    const j = i + d;
    if (j < 0 || j >= n.length) return ps;
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  });

  const save = async () => {
    const fd = new FormData();
    if (pdf) fd.append('file', pdf, pdf.name);
    else pages.forEach((p, i) => fd.append('pages', p.blob, `seite-${i + 1}.jpg`));
    let url = `/api/letters/${letter?.id}/file`;
    if (mode === 'new') {
      if (!form.title.trim()) return toast('Bitte einen Betreff angeben', true);
      fd.append('meta', JSON.stringify({ ...form, remind: form.due_date && form.remind !== '' ? Number(form.remind) : null }));
      url = '/api/letters';
    }
    setProgress(0);
    try {
      const saved = await uploadWithProgress(url, fd, setProgress);
      onSaved(saved);
    } catch (e) {
      toast(e.message, true);
      setProgress(null);
    }
  };

  const current = pages.find((p) => p.id === editing);
  const ready = pdf || (pages.length > 0 && pages.every((p) => p.blob));

  return (<>
    <div className="lt-scan-bg" onMouseDown={() => dismiss(layer)} />
    <div ref={box} className="lt-scan" role="dialog" aria-modal="true" aria-label="Brief scannen" tabIndex={-1}>
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { addFiles(e.target.files, true); e.target.value = ''; }} />
      <input ref={picker} type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => { addFiles(e.target.files, false); e.target.value = ''; }} />

      {current ? (
        <CornerEditor key={current.id} page={{ ...current, index: pages.indexOf(current) }} onDone={finishEdit} onCancel={cancelEdit} onDelete={() => removePage(current.id)} />
      ) : (
        <>
          <div className="lt-scan-head">
            {step === 'details'
              ? <button className="btn icon ghost" onClick={() => setStep('pages')} aria-label="Zurück zu den Seiten"><ChevronLeft size={20} /></button>
              : <button className="btn icon ghost" onClick={() => dismiss(layer)} aria-label="Schließen"><X size={20} /></button>}
            <div>
              <strong>{mode === 'replace' ? 'Seiten bearbeiten' : step === 'details' ? 'Angaben zum Brief' : 'Brief scannen'}</strong>
              <small>{pdf ? `PDF: ${pdf.name}` : `${pages.length} ${pages.length === 1 ? 'Seite' : 'Seiten'}`}</small>
            </div>
            <div className="spacer" />
            {step === 'pages' && mode === 'new' && <button className="btn primary" disabled={!ready || loading} onClick={() => setStep('details')}>Weiter <ArrowRight size={15} /></button>}
            {mode === 'replace' && <button className="btn primary" disabled={!ready || loading || progress != null} onClick={save}><Check size={15} /> Speichern</button>}
          </div>

          {step === 'pages' ? (
            <div className="lt-scan-body">
              {loading && <div className="lt-busy"><span className="spinner" /> Seiten werden vorbereitet…</div>}
              {!pages.length && !pdf && !loading ? (
                <div className="lt-start">
                  <button className="lt-shoot" onClick={shoot}><Camera size={34} /><strong>Foto aufnehmen</strong><small>Brief flach auf einen dunklen Untergrund legen</small></button>
                  <button className="btn lg" onClick={() => picker.current?.click()}><ImagePlus size={17} /> Fotos oder PDF wählen</button>
                </div>
              ) : pdf ? (
                <div className="lt-pdf"><FileText size={36} /><strong>{pdf.name}</strong><small>{(pdf.size / 1024 / 1024).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB</small>
                  <button className="btn" onClick={() => setPdf(null)}><X size={15} /> Anderes wählen</button></div>
              ) : (
                <div className="lt-pages">
                  {pages.map((p, i) => (
                    <div key={p.id} className="lt-page">
                      <button className="lt-page-img" onClick={() => setEditing(p.id)} title="Zuschneiden und Filter">
                        {p.thumb ? <img src={p.thumb} alt={`Seite ${i + 1}`} /> : <span className="spinner" />}
                      </button>
                      <div className="lt-page-foot">
                        <button className="btn icon sm ghost" disabled={i === 0} onClick={() => movePage(i, -1)} aria-label="Nach vorn"><ChevronLeft size={15} /></button>
                        <span>{i + 1}</span>
                        <button className="btn icon sm ghost" disabled={i === pages.length - 1} onClick={() => movePage(i, 1)} aria-label="Nach hinten"><ChevronRight size={15} /></button>
                        <div className="spacer" />
                        <button className="btn icon sm ghost" onClick={() => removePage(p.id)} aria-label="Seite löschen"><Trash2 size={14} /></button>
                      </div>
                    </div>
                  ))}
                  <button className="lt-page lt-add" onClick={shoot} disabled={loading}><Camera size={26} /><span>Seite {pages.length + 1}<br />fotografieren</span></button>
                </div>
              )}
              {(pages.length > 0 || pdf) && (
                <div className="lt-scan-more">
                  <button className="btn" onClick={() => picker.current?.click()}><Plus size={15} /> Aus Galerie oder Datei</button>
                </div>
              )}
              {progress != null && <div className="lt-progress"><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
            </div>
          ) : (
            <form className="lt-scan-body lt-details" onSubmit={(e) => { e.preventDefault(); save(); }}>
              <div className="form-grid">
                <label className="field full"><span>Betreff *</span>
                  <input value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="z. B. Beitragsanpassung 2027" autoFocus required /></label>
                <label className="field"><span>Absender</span>
                  <input value={form.sender} onChange={(e) => set('sender', e.target.value)} list="lt-senders" placeholder="z. B. Techniker Krankenkasse" />
                  <datalist id="lt-senders">{senders.map((s) => <option key={s} value={s} />)}</datalist></label>
                <label className="field"><span>Kategorie</span>
                  <input value={form.category} onChange={(e) => set('category', e.target.value)} list="lt-cats" placeholder="Versicherung, Bank …" />
                  <datalist id="lt-cats">{cats.map((s) => <option key={s} value={s} />)}</datalist></label>
                <label className="field"><span>Datum des Briefs</span>
                  <input type="date" value={form.letter_date} onChange={(e) => set('letter_date', e.target.value)} />
                  <span className="hint">Leer lassen: wird nach der Texterkennung vorgeschlagen</span></label>
                <label className="field"><span>Eingegangen am</span>
                  <input type="date" value={form.received_date} onChange={(e) => set('received_date', e.target.value)} /></label>
                <label className="field"><span>Frist</span>
                  <input type="date" value={form.due_date} onChange={(e) => set('due_date', e.target.value)} />
                  <span className="hint">Mit Frist entsteht eine Aufgabe im Planer</span></label>
                {form.due_date && (
                  <label className="field"><span>Erinnerung</span>
                    <select value={form.remind} onChange={(e) => set('remind', e.target.value)}>{REMIND.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
                )}
                <label className="field full"><span>Notizen</span>
                  <textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} rows={3} placeholder="Was ist zu tun? Kundennummer …" /></label>
              </div>
              {progress != null && <div className="lt-progress"><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
              <div className="lt-details-foot">
                <button type="submit" className="btn primary lg" disabled={progress != null}>{progress != null ? <><span className="spinner sm" /> Lädt hoch… {Math.round(progress * 100)} %</> : <><Check size={17} /> Brief speichern</>}</button>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  </>);
}
