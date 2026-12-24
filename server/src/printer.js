// Printer-MIB (RFC 3805) and the printer part of HOST-RESOURCES-MIB

export const PRT = {
  supplies: '1.3.6.1.2.1.43.11.1',
  colorant: '1.3.6.1.2.1.43.12.1.1.4',
  input: '1.3.6.1.2.1.43.8.2',
  pages: '1.3.6.1.2.1.43.10.2.1.4',
  serial: '1.3.6.1.2.1.43.5.1.1.17',
  status: '1.3.6.1.2.1.25.3.5.1.1',
  errors: '1.3.6.1.2.1.25.3.5.1.2',
};

const TYPES = {
  3: 'Toner', 21: 'Toner', 4: 'Resttonerbehälter', 5: 'Tinte', 6: 'Tinte', 7: 'Farbband', 8: 'Resttintenbehälter', 9: 'Trommel',
  10: 'Entwickler', 15: 'Fixiereinheit', 18: 'Reinigungseinheit', 20: 'Transfereinheit', 32: 'Heftklammern',
};
const INK = new Set([3, 5, 6, 21]);
const COLORED = new Set([...INK, 9, 10]);
const WASTE = new Set([4, 8, 14, 24]);
const PERCENT = 19;
const COLORS = [
  ['black', 'Schwarz', /black|schwarz|noir|\bbk\b/i], ['cyan', 'Cyan', /cyan/i],
  ['magenta', 'Magenta', /magenta/i], ['yellow', 'Gelb', /yellow|gelb|jaune/i],
];
const STATES = { 3: 'bereit', 4: 'druckt', 5: 'wärmt auf' };

// bits of hrPrinterDetectedErrorState, highest bit of the first byte first; `alert` = worth a message
export const FAULTS = [
  ['lowPaper', 'Papier geht zur Neige'],
  ['noPaper', 'Kein Papier', true],
  ['lowToner', 'Toner oder Tinte geht zur Neige'],
  ['noToner', 'Toner oder Tinte leer', true],
  ['doorOpen', 'Klappe offen', true],
  ['jammed', 'Papierstau', true],
  ['offline', 'Offline geschaltet'],
  ['service', 'Wartung nötig', true],
  ['trayMissing', 'Papierfach fehlt', true],
  ['outputMissing', 'Ausgabefach fehlt', true],
  ['supplyMissing', 'Patrone oder Kartusche fehlt', true],
  ['outputNearFull', 'Ausgabefach fast voll'],
  ['outputFull', 'Ausgabefach voll', true],
  ['trayEmpty', 'Ein Papierfach ist leer'],
  ['maintenance', 'Wartung überfällig'],
];

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
// some printers send their names in Latin-1 instead of UTF-8
function text(v) {
  if (v === undefined || v === null) return '';
  if (!Buffer.isBuffer(v)) return String(v).trim();
  const utf = v.toString('utf8');
  return (utf.includes('\ufffd') ? v.toString('latin1') : utf).replace(/[\x00-\x1f]+/g, ' ').trim();
}

// Levels below zero are codes: -3 = something is left, -2 = unknown, -1 = no limit.
function share(level, max, unit) {
  if (level === null || level < 0) return null;
  const p = max > 0 ? (level / max) * 100 : unit === PERCENT ? level : null;
  return p === null ? null : Math.max(0, Math.min(100, Math.round(p)));
}

function readSupplies(rows, colorants) {
  const list = Object.entries(rows).map(([index, r]) => {
    const type = num(r[5]);
    const descr = text(r[6]);
    const device = index.split('.')[0];
    const ink = text(colorants.get(`${device}.${num(r[3])}`));
    const color = COLORED.has(type) || !TYPES[type] ? COLORS.find(([, , re]) => re.test(ink)) || COLORS.find(([, , re]) => re.test(descr)) : null;
    const level = num(r[9]);
    const kind = TYPES[type];
    return {
      id: index,
      name: kind ? [kind, color?.[1]].filter(Boolean).join(' ') : descr || `Material ${index}`,
      descr: descr || null,
      color: color?.[0] || null,
      ink: INK.has(type),
      waste: num(r[4]) === 4 || WASTE.has(type),
      percent: share(level, num(r[8]), num(r[7])),
      some: level === -3,
    };
  });
  const count = new Map();
  for (const s of list) count.set(s.name, (count.get(s.name) || 0) + 1);
  return list.map((s) => (count.get(s.name) > 1 ? { ...s, name: s.descr && s.descr !== s.name ? `${s.name} (${s.descr})` : `${s.name} ${s.id.split('.').pop()}` } : s));
}

function mediaName(v) {
  const m = /^(?:iso|na|jis|jpn|om|prc|roc|oe)[_-]([a-z0-9-]+)/i.exec(v);
  const name = m ? m[1].replace(/-(white|transparent|colored)$/i, '') : v;
  return !name || /^(unknown|other|none)$/i.test(name) ? null : m ? name[0].toUpperCase() + name.slice(1) : name;
}

function readTrays(rows) {
  return Object.entries(rows).map(([index, r], i) => {
    const level = num(r[10]);
    const max = num(r[9]);
    return {
      id: index,
      name: text(r[13]) || text(r[18]) || `Fach ${i + 1}`,
      media: mediaName(text(r[12])),
      level: level !== null && level >= 0 ? level : null,
      max: max > 0 ? max : null,
      unit: num(r[8]) === PERCENT ? '%' : 'Blatt',
      state: level === 0 ? 'empty' : level === null || level === -2 || level === -1 ? 'unknown' : 'ok',
    };
  });
}

function readFaults(values) {
  const on = new Set();
  for (const v of values) {
    if (!Buffer.isBuffer(v)) continue;
    FAULTS.forEach(([key], bit) => { if ((v[bit >> 3] ?? 0) & (0x80 >> (bit & 7))) on.add(key); });
  }
  return [...on];
}

export function printerInfo({ supplies, colorant, input, pages, serial, status, errors }) {
  const counts = [...pages.values()].map(num).filter((v) => v !== null && v >= 0);
  const info = {
    supplies: readSupplies(supplies, colorant),
    trays: readTrays(input),
    pages: counts.length ? Math.max(...counts) : null,
    serial: text([...serial.values()][0]) || null,
    state: STATES[num([...status.values()][0])] || null,
    faults: readFaults(errors.values()),
  };
  return info.supplies.length || info.trays.length || info.pages !== null ? info : null;
}

export const faultText = (key) => FAULTS.find(([k]) => k === key)?.[1] || key;
