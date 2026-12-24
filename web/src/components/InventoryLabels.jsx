import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer } from 'lucide-react';
import { api } from '../api.js';
import { counted } from '../format.js';
import PickList from './PickList.jsx';
import { Modal, toast, useBusy } from './ui.jsx';

// millimetres; top and left are the edges of the usual sheets
const FORMATS = [
  { id: 'a4-24', label: 'A4, 24 Stück (70 × 37 mm)', cols: 3, rows: 8, w: 70, h: 37, top: 0.5, left: 0, page: [210, 297] },
  { id: 'a4-40', label: 'A4, 40 Stück (48,5 × 25,4 mm)', cols: 4, rows: 10, w: 48.5, h: 25.4, top: 21.5, left: 8, page: [210, 297] },
  { id: 'single', label: 'Etikettendrucker (62 × 29 mm)', cols: 1, rows: 1, w: 62, h: 29, top: 0, left: 0, page: [62, 29] },
];
const KEY = 'inv.labels';
const saved = () => { try { return FORMATS.find((f) => f.id === localStorage.getItem(KEY)) || FORMATS[0]; } catch { return FORMATS[0]; } };

function Pages({ labels, format: f, skip }) {
  const per = f.cols * f.rows;
  const cells = [...Array(skip).fill(null), ...labels];
  const pages = Array.from({ length: Math.ceil(cells.length / per) }, (_, i) => cells.slice(i * per, (i + 1) * per));
  return pages.map((page, n) => (
    <div key={n} className="lbl-page" style={{ width: `${f.page[0]}mm`, height: `${f.page[1]}mm` }}>
      {page.map((l, i) => l && (
        <div key={l.id} className="lbl" style={{ width: `${f.w}mm`, height: `${f.h}mm`, left: `${f.left + (i % f.cols) * f.w}mm`, top: `${f.top + Math.floor(i / f.cols) * f.h}mm` }}>
          <span className="lbl-qr" style={{ width: `${f.h - 8}mm`, height: `${f.h - 8}mm` }} dangerouslySetInnerHTML={{ __html: l.svg }} />
          <span className="lbl-text">
            <strong>{l.name}</strong>
            {(l.manufacturer || l.model) && <span>{[l.manufacturer, l.model].filter(Boolean).join(' ')}</span>}
            {l.serial && <span>SN {l.serial}</span>}
            <b>Nr. {l.id}</b>
          </span>
        </div>
      ))}
    </div>
  ));
}

export default function InventoryLabels({ items, onClose }) {
  const [chosen, setChosen] = useState(() => (items.length <= 100 ? items.map((i) => i.id) : []));
  const [format, setFormat] = useState(saved);
  const [start, setStart] = useState(1);
  const [sheet, setSheet] = useState(null);
  const [busy, once] = useBusy();
  const per = format.cols * format.rows;
  const skip = Math.min(Math.max(Math.round(Number(start)) || 1, 1), per) - 1;
  const pages = Math.ceil((skip + chosen.length) / per);

  useEffect(() => {
    if (!sheet) return undefined;
    const style = document.createElement('style');
    style.textContent = `@page { size: ${format.page[0]}mm ${format.page[1]}mm; margin: 0; }`;
    document.head.append(style);
    document.documentElement.classList.add('print-labels');
    const done = () => setSheet(null);
    window.addEventListener('afterprint', done);
    const t = setTimeout(() => window.print(), 100);
    return () => { clearTimeout(t); window.removeEventListener('afterprint', done); document.documentElement.classList.remove('print-labels'); style.remove(); };
  }, [sheet]);

  const print = once(async () => {
    if (window.HomelabApp) { toast('In der App lässt sich nicht drucken. Öffne Nexus dafür im Browser.', true); return; }
    try {
      const labels = await api.get(`/api/inventory/labels?ids=${chosen.join(',')}&base=${encodeURIComponent(window.location.origin)}`);
      const order = new Map(chosen.map((id, i) => [id, i]));
      setSheet(labels.sort((a, b) => order.get(a.id) - order.get(b.id)));
      try { localStorage.setItem(KEY, format.id); } catch {}
    } catch (e) { toast(e.message, true); }
  });
  return (
    <Modal title="Etiketten drucken" onClose={onClose} asks={false}
      footer={<><span className="hint">{chosen.length > 0 && per > 1 ? counted(pages, 'Bogen', 'Bögen') : ''}</span><div className="spacer" /><button type="button" className="btn" onClick={onClose}>Abbrechen</button>
        <button type="button" className="btn primary" data-view onClick={print} disabled={busy || !chosen.length || chosen.length > 500}><Printer size={15} /> Drucken</button></>}>
      <div className="stack">
        <PickList label="Einträge" items={items.map((i) => ({ id: i.id, label: i.name, sub: [i.manufacturer, i.model, i.location].filter(Boolean).join(' · ') }))} chosen={chosen} onChange={setChosen} empty="In dieser Ansicht gibt es keine Einträge." />
        {chosen.length > 500 && <p className="error-box">Höchstens 500 Etiketten auf einmal.</p>}
        <div className="form-grid">
          <label className="field"><span>Format</span><select value={format.id} onChange={(e) => { setFormat(FORMATS.find((f) => f.id === e.target.value)); setStart(1); }}>{FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select></label>
          {per > 1 && <label className="field"><span>Beginnen bei Etikett</span><input type="number" min={1} max={per} step={1} value={start} onChange={(e) => setStart(e.target.value)} /><small className="hint">Für angefangene Bögen</small></label>}
        </div>
        <p className="hint">Der QR-Code öffnet den Eintrag unter {window.location.origin}. Wähle beim Drucken „Tatsächliche Größe“ oder 100 % und keine Ränder.</p>
      </div>
      {sheet && createPortal(<div className="lbl-print"><Pages labels={sheet} format={format} skip={skip} /></div>, document.body)}
    </Modal>
  );
}
