import { useState } from 'react';
import {
  Bike, BookOpen, Box, Camera, Car, Gamepad2, Gift, Home, Lamp, Leaf, Monitor, Music, Package, Plus, Server, Shirt, Sofa,
  Trash2, Utensils, Wrench, X,
} from 'lucide-react';
import { api } from '../api.js';
import { Modal, toast } from './ui.jsx';

export const BOARD_ICONS = {
  package: Package, server: Server, monitor: Monitor, sofa: Sofa, lamp: Lamp, home: Home, wrench: Wrench, car: Car,
  bike: Bike, book: BookOpen, shirt: Shirt, utensils: Utensils, gamepad: Gamepad2, camera: Camera, music: Music,
  leaf: Leaf, gift: Gift, box: Box,
};
export const boardIcon = (name) => BOARD_ICONS[name] || Package;

// built-in fields a board can switch on or off; the name is always there
export const STANDARD_FIELDS = [
  ['category', 'Kategorie'], ['manufacturer', 'Hersteller'], ['model', 'Modell'], ['serial', 'Seriennummer'],
  ['location', 'Standort'], ['purchase_date', 'Kaufdatum'], ['price', 'Preis'], ['vendor', 'Händler'],
  ['warranty_until', 'Garantie bis'], ['notes', 'Notizen'], ['image', 'Bild'],
];
const CUSTOM_TYPES = [['text', 'Text'], ['number', 'Zahl'], ['date', 'Datum'], ['url', 'Link'], ['checkbox', 'Ja/Nein'], ['textarea', 'Langer Text']];

const PRESETS = {
  empty: { label: 'Leer', icon: 'package', categories: [], fields: ['category', 'location', 'notes', 'image'], custom: [] },
  hardware: {
    label: 'Hardware', icon: 'server',
    categories: ['Server', 'Netzwerk', 'Storage', 'Festplatte / SSD', 'RAM', 'USV / Strom', 'Kabel & Zubehör', 'Sonstiges'],
    fields: STANDARD_FIELDS.map(([k]) => k), custom: [],
  },
  furniture: {
    label: 'Möbel', icon: 'sofa',
    categories: ['Wohnzimmer', 'Schlafzimmer', 'Küche', 'Büro', 'Bad', 'Flur', 'Keller', 'Garten'],
    fields: ['category', 'manufacturer', 'model', 'location', 'purchase_date', 'price', 'vendor', 'notes', 'image'],
    custom: [{ label: 'Maße (B × H × T)', type: 'text' }, { label: 'Farbe / Material', type: 'text' }],
  },
  electronics: {
    label: 'Elektronik', icon: 'monitor',
    categories: ['TV & Audio', 'Computer', 'Smartphone & Tablet', 'Haushaltsgeräte', 'Smart Home', 'Zubehör'],
    fields: ['category', 'manufacturer', 'model', 'serial', 'location', 'purchase_date', 'price', 'vendor', 'warranty_until', 'notes', 'image'],
    custom: [],
  },
  tools: {
    label: 'Werkzeug', icon: 'wrench',
    categories: ['Akkuwerkzeug', 'Handwerkzeug', 'Messen', 'Garten', 'Verbrauchsmaterial'],
    fields: ['category', 'manufacturer', 'model', 'location', 'purchase_date', 'price', 'warranty_until', 'notes', 'image'],
    custom: [{ label: 'Verliehen an', type: 'text' }],
  },
};

function ChipInput({ values, onChange, placeholder }) {
  const [text, setText] = useState('');
  const add = () => {
    const parts = text.split(',').map((s) => s.trim()).filter((s) => s && !values.includes(s));
    if (parts.length) onChange([...values, ...parts]);
    setText('');
  };
  return (
    <div className="chip-input">
      {values.map((v) => (
        <span key={v} className="chip">
          {v}
          <button type="button" aria-label={`${v} entfernen`} onClick={() => onChange(values.filter((x) => x !== v))}><X size={12} /></button>
        </span>
      ))}
      <input aria-label="Neue Kategorie" value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={add}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); }
          if (e.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1));
        }} />
    </div>
  );
}

export default function InventoryBoardModal({ board, onClose, onSaved, onDeleted }) {
  const [form, setForm] = useState(() => (board
    ? { ...board, custom: board.custom.map((c) => ({ ...c })) }
    : { name: '', ...PRESETS.empty, preset: 'empty' }));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const applyPreset = (key) => {
    const p = PRESETS[key];
    setForm((f) => ({
      ...f, preset: key, icon: p.icon, categories: [...p.categories], fields: [...p.fields], custom: p.custom.map((c) => ({ ...c })),
      name: !f.name || Object.values(PRESETS).some((x) => x.label === f.name) ? (key === 'empty' ? '' : p.label) : f.name,
    }));
  };

  const toggleField = (key) => set({ fields: form.fields.includes(key) ? form.fields.filter((k) => k !== key) : [...form.fields, key] });
  const setCustom = (i, patch) => set({ custom: form.custom.map((c, j) => (j === i ? { ...c, ...patch } : c)) });

  const save = async (e) => {
    e?.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const body = { name: form.name, icon: form.icon, categories: form.categories, fields: form.fields, custom: form.custom, sort: form.sort };
      const saved = board ? await api.put(`/api/inventory-boards/${board.id}`, body) : await api.post('/api/inventory-boards', body);
      onSaved(saved);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`Board "${board.name}" wirklich löschen?`)) return;
    try {
      await api.del(`/api/inventory-boards/${board.id}`);
      onDeleted(board);
    } catch (err) {
      toast(err.message, true);
    }
  };

  return (
    <Modal wide title={board ? 'Board bearbeiten' : 'Neues Board'} onClose={onClose}
      footer={(
        <>
          {board && <button className="btn danger" onClick={remove}><Trash2 size={15} /> Löschen</button>}
          <div className="spacer" />
          <button className="btn" onClick={onClose}>Abbrechen</button>
          <button className="btn primary" onClick={save} disabled={saving || !form.name.trim()}>Speichern</button>
        </>
      )}>
      <form className="stack board-form" onSubmit={save}>
        {!board && (
          <div className="field">
            <span>Vorlage</span>
            <div className="seg wrap">
              {Object.entries(PRESETS).map(([k, p]) => (
                <button type="button" key={k} className={form.preset === k ? 'on' : ''} onClick={() => applyPreset(k)}>{p.label}</button>
              ))}
            </div>
          </div>
        )}

        <label className="field">
          <span>Name *</span>
          <input value={form.name} placeholder="z. B. Möbel" onChange={(e) => set({ name: e.target.value })} autoFocus />
        </label>

        <div className="field">
          <span>Symbol</span>
          <div className="icon-pick">
            {Object.entries(BOARD_ICONS).map(([k, Icon]) => (
              <button type="button" key={k} className={form.icon === k ? 'on' : ''} onClick={() => set({ icon: k })} aria-label={k}>
                <Icon size={18} />
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span>Kategorien</span>
          <ChipInput values={form.categories} onChange={(categories) => set({ categories })} placeholder="Kategorie eingeben und Enter drücken" />
        </div>

        <div className="field">
          <span>Felder</span>
          <div className="field-toggles">
            <label className="check on-always"><input type="checkbox" checked disabled /> Bezeichnung</label>
            {STANDARD_FIELDS.map(([k, l]) => (
              <label key={k} className="check"><input type="checkbox" checked={form.fields.includes(k)} onChange={() => toggleField(k)} /> {l}</label>
            ))}
          </div>
        </div>

        <div className="field">
          <span>Eigene Felder</span>
          <div className="custom-fields">
            {form.custom.map((c, i) => (
              <div key={c.key || i} className="custom-field">
                <input aria-label="Bezeichnung des Felds" value={c.label} placeholder="Bezeichnung, z. B. Maße" onChange={(e) => setCustom(i, { label: e.target.value })} />
                <select aria-label="Art des Felds" value={c.type} onChange={(e) => setCustom(i, { type: e.target.value })}>
                  {CUSTOM_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <button type="button" className="btn icon ghost" aria-label="Feld entfernen"
                  onClick={() => set({ custom: form.custom.filter((_, j) => j !== i) })}><Trash2 size={15} /></button>
              </div>
            ))}
            <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }}
              onClick={() => set({ custom: [...form.custom, { label: '', type: 'text' }] })}><Plus size={14} /> Feld hinzufügen</button>
            {board && form.custom.length < board.custom.length && (
              <span className="hint">Werte entfernter Felder bleiben gespeichert, werden aber nicht mehr angezeigt.</span>
            )}
          </div>
        </div>
        <button type="submit" hidden />
      </form>
      {error && <div className="error-box" style={{ marginTop: 14 }}>{error}</div>}
    </Modal>
  );
}
