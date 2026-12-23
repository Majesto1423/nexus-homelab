// The boxes of the dashboard grid (2026-12-21): 24 columns of fluid width and rows of fixed height. Every module is
// a box { id, x, y, w, h } in grid units. Boxes never overlap and rise to the top like in a column of type: moving
// or resizing one pushes what it covers down, the rest closes the gaps. Every row goes across the whole width, with
// one exception: a box somebody pulled narrower keeps that width (`own: true`) while there is free room beside it.
// Plain calculations without React, so the tests can use them; components/DashGrid.jsx draws the boxes.
export const COLS = 24;
export const MAX_H = 40;

const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const sameRows = (a, b) => a.y < b.y + b.h && b.y < a.y + a.h;
const overlapsAny = (list) => list.some((a, i) => list.some((b, j) => i < j && hit(a, b)));
const byYX = (a, b) => a.y - b.y || a.x - b.x;
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// the first free spot for a w×h box: row by row, left to right
export function freeSpot(items, w, h, cols = COLS) {
  const ww = Math.min(w, cols);
  for (let y = 0; y < 10000; y++) {
    for (let x = 0; x + ww <= cols; x++) {
      const box = { x, y, w: ww, h };
      if (!items.some((i) => hit(i, box))) return { x, y };
    }
  }
  return { x: 0, y: 0 };
}

// boxes in their order, each in the first spot where it fits
export function pack(list, cols = COLS) {
  const out = [];
  for (const it of list) {
    const w = Math.min(cols, it.w);
    out.push({ ...it, w, ...freeSpot(out, w, it.h, cols) });
  }
  return out;
}

// every box rises until it touches the one above
function compact(items) {
  const out = [];
  for (const it of [...items].sort(byYX)) {
    let { y } = it;
    while (y > 0 && !out.some((o) => hit(o, { ...it, y: y - 1 }))) y--;
    out.push({ ...it, y });
  }
  return out;
}

// a saved layout made safe: sizes within the grid, overlaps pushed apart, gaps closed
export function tidy(items) {
  const placed = [];
  for (const it of [...items].sort(byYX)) {
    const w = clamp(Math.round(it.w) || 6, 1, COLS);
    let b = { ...it, w, h: clamp(Math.round(it.h) || 6, 1, MAX_H), x: clamp(Math.round(it.x) || 0, 0, COLS - w), y: Math.max(0, Math.round(it.y) || 0) };
    let c;
    while ((c = placed.find((p) => hit(p, b)))) b = { ...b, y: c.y + c.h };
    placed.push(b);
  }
  return settle(placed);
}

const hasRoom = (items, it, side) => {
  const box = side === 'right' ? { ...it, w: it.w + 1 } : { ...it, x: it.x - 1, w: it.w + 1 };
  return box.x >= 0 && box.x + box.w <= COLS && !items.some((o) => o.id !== it.id && hit(o, box));
};

// every row goes across the whole width (2026-12-21): a box grows to the right into free columns up to the
// next box or the edge, a gap at the start of a row goes to the box after it. Boxes with their own width stay.
function fill(items) {
  const out = items.map((i) => ({ ...i }));
  // a plain row (boxes of the same top and height, nothing else in those rows) shares the width in proportion
  const bands = new Map();
  for (const it of out) bands.set(`${it.y}:${it.h}`, [...(bands.get(`${it.y}:${it.h}`) || []), it]);
  for (const row of bands.values()) {
    const total = row.reduce((t, i) => t + i.w, 0);
    if (total >= COLS || row.some((i) => i.own) || out.some((o) => !row.includes(o) && sameRows(o, row[0]))) continue;
    let cum = 0;
    for (const it of row.sort((a, b) => a.x - b.x)) {
      const x = Math.round((cum * COLS) / total);
      cum += it.w;
      it.w = Math.round((cum * COLS) / total) - x;
      it.x = x;
    }
  }
  for (const it of [...out].sort((a, b) => b.x - a.x)) {
    while (!it.own && hasRoom(out, it, 'right')) it.w += 1;
  }
  for (const it of [...out].sort((a, b) => a.x - b.x)) {
    while (!it.own && hasRoom(out, it, 'left')) { it.x -= 1; it.w += 1; }
  }
  return out;
}

// everything rises and the rows fill up. Sharing a row can move a box under free room, where it rises once more.
// Once something stands in the free room beside a box, that box is one of a full row again.
function settle(items) {
  const out = fill(compact(items));
  const up = compact(out);
  if (up.some((b) => b.y < out.find((o) => o.id === b.id).y)) return settle(up);
  return out.map(({ own, ...it }) => (own && (hasRoom(out, it, 'right') || hasRoom(out, it, 'left')) ? { ...it, own } : it));
}

// `from` and every box that hangs on it: next(a, b) says whether b, in the same rows as a, belongs to it
function joined(items, from, next) {
  const set = new Set(from);
  for (const a of set) for (const b of items) if (sameRows(a, b) && next(a, b)) set.add(b); // also walks what it adds
  return set;
}

// the right edge of a box one column out (dir 1) or in (-1); null when there is no room to get wider
function step(items, id, dir, minW) {
  const it = items.find((o) => o.id === id);
  const edge = it.x + it.w;
  // the edge is part of a line between boxes: those on its other side, the ones beside them, and so on
  const line = joined(items, [it], (a, b) => (a.x === edge ? b.x + b.w : b.x) === edge);
  const right = [...line].filter((o) => o.x === edge);
  const behind = joined(items, right, (a, b) => b.x === a.x + a.w);
  const wider = (o) => ({ ...o, w: o.w + dir });
  const ways = [
    // free room at the end of the row: what stands on the right keeps its width and slides along
    right.length > 0 && [...behind].every((o) => o.x + o.w < COLS)
      && ((o) => (behind.has(o) ? { ...o, x: o.x + dir } : line.has(o) ? wider(o) : o)),
    // the whole line moves: what one side gains, the other gives
    (o) => (!line.has(o) ? o : o.x === edge ? { ...o, x: o.x + dir, w: o.w - dir } : wider(o)),
    // some other box on the line is as narrow as it gets: narrower alone, wider with the direct neighbours
    (o) => (o === it ? wider(o) : dir > 0 && o.x === edge && sameRows(o, it) ? { ...o, x: o.x + 1, w: o.w - 1 } : o),
  ];
  for (const way of ways) {
    const next = way && items.map(way);
    if (next && next.every((o, i) => o.x + o.w <= COLS && (o.id === id || o.w >= items[i].w || o.w >= minW(o.id))) && !overlapsAny(next)) return next;
  }
  return null;
}

// A new size. The right edge goes where it is pulled and takes along what stands there; with nothing beside it,
// a narrower box leaves the room free.
export function resize(items, id, w, h, minW = () => 2) {
  const it = items.find((o) => o.id === id);
  const dir = Math.sign(w - it.w);
  let list = items;
  for (let n = Math.abs(w - it.w); n > 0; n--) {
    const next = step(list, id, dir, minW);
    if (!next) break;
    list = next;
  }
  const cur = { ...list.find((o) => o.id === id), h };
  if (dir < 0) cur.own = true;
  if (dir > 0 && list === items) cur.w = w; // no room beside it: it pushes down below
  return place(list, cur);
}

// the moved (or resized) box takes its spot; what it covers moves down below it, then everything rises
export function place(items, moved) {
  const m = { ...moved, w: clamp(moved.w, 1, COLS), h: clamp(moved.h, 1, MAX_H) };
  m.x = clamp(m.x, 0, COLS - m.w);
  m.y = Math.max(0, m.y);
  const placed = [m];
  for (const it of items.filter((i) => i.id !== m.id).sort(byYX)) {
    let b = { ...it };
    let c;
    while ((c = placed.find((p) => hit(p, b)))) b = { ...b, y: c.y + c.h };
    placed.push(b);
  }
  return settle(placed);
}

// a narrower screen: small boxes get wider, the rest takes half or the whole width, in reading order; every row is
// full there. small(id) names modules that still read well narrow (key figures): a quarter on a tablet, half on a phone.
const WIDTH_FOR = {
  mid: (w, sm) => (w <= 4 || (sm && w <= 8) ? 6 : w <= 12 ? 12 : COLS),
  phone: (w, sm) => (w <= 4 || (sm && w <= 12) ? 12 : COLS),
};
export function forMode(items, mode, small = () => false) {
  if (mode === 'full') return items;
  return fill(pack([...items].sort(byYX).map(({ own, ...i }) => ({ ...i, w: WIDTH_FOR[mode](i.w, small(i.id)) }))));
}
