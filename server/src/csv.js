// A cell that starts like this would run as a formula in Excel or LibreOffice.
const FORMULA = /^[=+\-@\t\r]/;
const NUMBER = /^-?\d+([.,]\d+)?$/;

function cell(value) {
  let s = String(value ?? '');
  if (FORMULA.test(s) && !NUMBER.test(s)) s = `'${s}`;
  return /[";\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** semicolons and a byte order mark, which is what a German Excel opens correctly */
export const toCsv = (rows) => `\uFEFF${rows.map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;

function separatorOf(text) {
  const counts = new Map([[';', 0], [',', 0], ['\t', 0]]);
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '\n') break;
    else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

export function parseCsv(input, maxRows = Infinity) {
  const text = String(input ?? '').replace(/^\uFEFF/, '');
  const separator = separatorOf(text);
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  const endCell = () => { row.push(/^'[=+\-@]/.test(value) ? value.slice(1) : value); value = ''; };
  const endRow = () => { endCell(); if (row.some((c) => c.trim())) rows.push(row); row = []; };
  for (let i = 0; i < text.length && rows.length < maxRows; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') value += ch;
      else if (text[i + 1] === '"') { value += '"'; i++; } else quoted = false;
    } else if (ch === '"' && !value) quoted = true;
    else if (ch === separator) endCell();
    else if (ch === '\n') endRow();
    else if (ch !== '\r') value += ch;
  }
  if (value || row.length) endRow();
  return rows;
}
