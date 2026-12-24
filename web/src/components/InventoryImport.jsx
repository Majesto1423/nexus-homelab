import { useRef, useState } from 'react';
import { ChevronRight, FileUp } from 'lucide-react';
import { api } from '../api.js';
import { counted } from '../format.js';
import { Modal, toast, useBusy } from './ui.jsx';

// Excel still saves CSV in the old Windows character set.
async function read(file) {
  const data = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { return new TextDecoder('windows-1252').decode(data); }
}

export default function InventoryImport({ boards, board, onDone, onClose }) {
  const [boardId, setBoardId] = useState(board?.id || boards[0].id);
  const [file, setFile] = useState(null);
  const [check, setCheck] = useState(null);
  const [skip, setSkip] = useState(true);
  const [error, setError] = useState('');
  const [busy, once] = useBusy();
  const input = useRef(null);

  // the columns are asked again for another board: it has other fields
  const ask = once(async (_, next) => {
    const now = { file, board_id: boardId, mapping: check?.mapping, skip, ...next };
    setError('');
    try { setCheck(await api.post('/api/inventory/import', { board_id: now.board_id, text: now.file.text, skip: now.skip, ...(now.mapping && { mapping: now.mapping }) })); } catch (e) { setError(e.message); if (!now.mapping) setCheck(null); }
  });
  const choose = async (f) => {
    if (!f) return;
    if (f.size > 4 * 1024 * 1024) { setError('Die Datei ist größer als 4 MB. Teile sie auf.'); return; }
    const next = { name: f.name, text: await read(f) };
    setFile(next);
    ask(null, { file: next, mapping: null });
  };
  const run = once(async () => {
    setError('');
    try {
      const r = await api.post('/api/inventory/import', { board_id: boardId, text: file.text, mapping: check.mapping, skip, run: true });
      toast(`${counted(r.done, 'Eintrag', 'Einträge')} übernommen`);
      onDone(boardId);
    } catch (e) { setError(e.message); }
  });
  const named = check?.mapping.includes('name');
  return (
    <Modal wide title="Aus CSV übernehmen" onClose={onClose} asks={false}
      footer={<><div className="spacer" /><button type="button" className="btn" onClick={onClose}>Abbrechen</button>
        <button type="button" className="btn primary" onClick={run} disabled={busy || !check?.ready || !named}>{check?.ready && named ? `${counted(check.ready, 'Eintrag', 'Einträge')} übernehmen` : 'Übernehmen'}</button></>}>
      <div className="stack">
        {error && <div className="error-box">{error}</div>}
        <p className="muted">Die erste Zeile muss die Überschriften enthalten. Excel und LibreOffice speichern Tabellen mit „Speichern unter → CSV“.</p>
        <div className="form-grid">
          <div className="field"><span>Datei</span><button type="button" className="btn im-file" onClick={() => input.current.click()}><FileUp size={15} /> <span>{file ? file.name : 'CSV-Datei auswählen'}</span></button></div>
          <label className="field"><span>Board</span><select value={boardId} onChange={(e) => { const id = Number(e.target.value); setBoardId(id); if (file) ask(null, { board_id: id, mapping: null }); }}>{boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        </div>
        <input ref={input} type="file" accept=".csv,.txt,text/csv,text/plain" hidden onChange={(e) => { const [f] = e.target.files; e.target.value = ''; choose(f); }} />
        {check && (
          <>
            <div className="table-wrap im-table">
              <table className="table">
                <thead><tr><th>Spalte in der Datei</th><th>Feld in Nexus</th></tr></thead>
                <tbody>
                  {check.head.map((h, i) => (
                    <tr key={i}>
                      <td>{h || <span className="faint">(ohne Überschrift)</span>}<small>{check.sample.map((r) => r[i]).find(Boolean) || 'leer'}</small></td>
                      <td><select value={check.mapping[i]} aria-label={`Feld für ${h || `Spalte ${i + 1}`}`} disabled={busy} onChange={(e) => ask(null, { mapping: check.mapping.map((m, n) => (n === i ? e.target.value : m === e.target.value ? '' : m)) })}>
                        <option value="">Nicht übernehmen</option>{check.targets.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                      </select></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <label className="check"><input type="checkbox" checked={skip} disabled={busy} onChange={(e) => { setSkip(e.target.checked); ask(null, { skip: e.target.checked }); }} /> Was es schon gibt, überspringen (gleiche Seriennummer, sonst gleicher Name, Modell und Kaufdatum)</label>
            {!named ? <div className="error-box">Ordne eine Spalte der Bezeichnung zu.</div> : (
              <p>{[`${counted(check.total, 'Zeile', 'Zeilen')} gelesen`, `${check.ready} bereit`, check.skipped && `${check.skipped} schon da`, check.failed && `${check.failed} fehlerhaft`].filter(Boolean).join(', ')}.</p>
            )}
            {named && check.errors.length > 0 && (
              <details className="inv-past"><summary><ChevronRight size={14} /> Fehlerhafte Zeilen, sie werden ausgelassen</summary><ul className="im-errors">{check.errors.map((x) => <li key={x.line}>Zeile {x.line}: {x.error}</li>)}{check.failed > check.errors.length && <li>und {check.failed - check.errors.length} weitere</li>}</ul></details>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
