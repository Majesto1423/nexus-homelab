// A tree from the internet downwards. Children with children of their own stand side by side; many end devices under
// one parent go into columns, so a switch with 30 devices stays compact. How many stand in one column (`rows`) follows
// the shape of the window.

export const W = 196;
export const H = 52;
const LEVEL = 64; // from the bottom of a parent to the top of its children
const GAP = 22; // between two subtrees
const ROW_GAP = 10;
const COL_GAP = 40;
const TRUNK = 18;
export const COMB = TRUNK / 2 + 1; // from the line beside a column to its boxes
export const ROWS = 6;
const OTHER_ROWS = [7, 5, 8, 4, 9, 3, 10, 12, 14, 17, 20];
const INLINE_LEAVES = 3;
const TREE_GAP = 90;
export const MARGIN = 40;
export const PAD = 24; // around the plan when it is fitted
const MAX_SPREAD = 4;

const RANK = { Internet: 0, Firewall: 1, Router: 2, Switch: 3, 'Access Point': 4, Server: 5, NAS: 6, VM: 7, LXC: 8 };
const rank = (n) => RANK[n?.kind] ?? 9;
const LINK_RANK = { wan: 0, fiber: 1, cable: 2, wifi: 3, virtual: 4, vpn: 5 };
const byName = (a, b) => (a?.label || '').localeCompare(b?.label || '', 'de', { numeric: true });
const cmp = (a, b) => rank(a) - rank(b) || (a?.order ?? 0) - (b?.order ?? 0) || byName(a, b);

export function layoutPlan(nodes, links, maxRows = ROWS) {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const adj = new Map(nodes.map((n) => [n.key, []]));
  for (const l of links) {
    // a VPN is drawn, but it does not shape the trees; in one plan its far end (foreign) hangs on the box the line
    // starts from
    const vpn = l.kind === 'vpn' && !byKey.get(l.a)?.foreign && !byKey.get(l.b)?.foreign;
    if (!adj.has(l.a) || !adj.has(l.b) || vpn) continue;
    adj.get(l.a).push({ to: l.b, l });
    adj.get(l.b).push({ to: l.a, l });
  }

  const children = new Map(nodes.map((n) => [n.key, []]));
  const parent = new Map();
  const seen = new Set();
  const roots = [];
  const order = [...nodes].sort((a, b) => cmp(a, b) || adj.get(b.key).length - adj.get(a.key).length);
  for (const n of order) {
    if (seen.has(n.key) || !adj.get(n.key).length) continue;
    roots.push(n.key);
    seen.add(n.key);
    const queue = [n.key];
    for (let i = 0; i < queue.length; i++) {
      const k = queue[i];
      const next = adj.get(k).filter((e) => !seen.has(e.to))
        .sort((x, y) => (LINK_RANK[x.l.kind] ?? 5) - (LINK_RANK[y.l.kind] ?? 5) || cmp(byKey.get(x.to), byKey.get(y.to)));
      for (const e of next) {
        if (seen.has(e.to)) continue;
        seen.add(e.to);
        parent.set(e.to, { key: k, link: e.l });
        children.get(k).push(e.to);
        queue.push(e.to);
      }
    }
  }
  for (const list of children.values()) list.sort((a, b) => cmp(byKey.get(a), byKey.get(b)));

  const info = new Map();
  const measure = (k) => {
    const kids = children.get(k);
    let branches = kids.filter((c) => children.get(c).length);
    let leaves = kids.filter((c) => !children.get(c).length);
    if (leaves.length <= INLINE_LEAVES) { branches = kids; leaves = []; }
    let block = null;
    if (leaves.length) {
      const cols = Math.ceil(leaves.length / maxRows);
      const rows = Math.ceil(leaves.length / cols);
      block = { cols, rows, w: TRUNK + cols * W + (cols - 1) * COL_GAP };
    }
    const parts = [...branches.map((b) => measure(b).w), ...(block ? [block.w] : [])];
    const inner = parts.reduce((s, x) => s + x, 0) + Math.max(0, parts.length - 1) * GAP;
    const it = { w: Math.max(W, inner), inner, branches, leaves, block };
    info.set(k, it);
    return it;
  };

  const pos = new Map();
  const comb = new Set();
  const place = (k, x, y) => {
    const it = info.get(k);
    pos.set(k, { x: x + (it.w - W) / 2, y });
    let cx = x + (it.w - it.inner) / 2;
    const cy = y + H + LEVEL;
    for (const b of it.branches) {
      place(b, cx, cy);
      cx += info.get(b).w + GAP;
    }
    if (it.block) {
      it.leaves.forEach((c, i) => {
        const col = Math.floor(i / it.block.rows);
        const row = i % it.block.rows;
        const colX = cx + TRUNK + col * (W + COL_GAP);
        pos.set(c, { x: colX, y: cy + row * (H + ROW_GAP) });
        comb.add(c);
      });
    }
  };

  let x = MARGIN;
  for (const r of roots) {
    const it = measure(r);
    place(r, x, MARGIN);
    x += it.w + TREE_GAP;
  }
  const treesRight = Math.max(MARGIN + W, x - TREE_GAP);
  let bottom = MARGIN;
  for (const p of pos.values()) bottom = Math.max(bottom, p.y + H);

  const loose = nodes.filter((n) => !seen.has(n.key)).sort(cmp);
  let looseLabel = null;
  if (loose.length) {
    const top = pos.size ? bottom + 70 : MARGIN + 24;
    const cols = Math.max(3, Math.min(8, Math.floor((treesRight - MARGIN + GAP) / (W + GAP))));
    looseLabel = { x: MARGIN, y: top - 14 };
    loose.forEach((n, i) => pos.set(n.key, { x: MARGIN + (i % cols) * (W + GAP), y: top + Math.floor(i / cols) * (H + ROW_GAP + 8) }));
  }
  return { pos, parent, children, comb, looseLabel, roots, rows: maxRows };
}

// The plan reaches from one side of the window to the other: as large as it fits, then the gaps between the boxes grow.
// Places are always stored without that (spread 1), so they hold for every window.
export const spreadX = (x, by) => MARGIN + (x - MARGIN) * by;
export const unspreadX = (x, by) => MARGIN + (x - MARGIN) / by;

const scaleOf = (box, width, height) => Math.min(1.3, Math.max(0.2, Math.min(width / box.w, height / box.h)));

// The layout that can be shown largest; another one than usual has to be worth it, or the plan jumps for nothing.
export function layoutFor(nodes, links, width, height) {
  let best = layoutPlan(nodes, links);
  let scale = scaleOf(boxOf(best), width, height);
  for (const rows of OTHER_ROWS) {
    const layout = layoutPlan(nodes, links, rows);
    const k = scaleOf(boxOf(layout), width, height);
    if (k > scale * 1.05) { best = layout; scale = k; }
  }
  return best;
}

export function boxOf(layout, places = layout.pos.values()) {
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  for (const p of places) {
    x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x + W); y2 = Math.max(y2, p.y + H);
  }
  if (layout.looseLabel) y1 = Math.min(y1, layout.looseLabel.y - 14);
  if (!Number.isFinite(x1)) return { x: 0, y: 0, w: 400, h: 300 };
  return { x: x1 - PAD, y: y1 - PAD, w: x2 - x1 + 2 * PAD, h: y2 - y1 + 2 * PAD };
}

// A box moved into a gap of a wide window would cover its neighbours in a narrow one. This is the least spread that keeps
// them apart; `movedAt` is the one it was moved at, what overlapped even there was meant to.
export function leastSpread(moved, places, movedAt) {
  let least = 1;
  for (const a of moved) {
    for (const b of places) {
      const dx = Math.abs(a.x - b.x);
      if (Math.abs(a.y - b.y) < H && dx > 0 && dx < W && dx * movedAt >= W) least = Math.max(least, Math.min(movedAt, (W + 8) / dx));
    }
  }
  return least;
}

// `box` as it is at the spread `least`
export function fillWindow(box, width, height, { whole = false, least = 1 } = {}) {
  const across = width / box.w;
  let k = scaleOf(box, width, height);
  // A huge plan is not shrunk until nothing can be read, and on a phone sooner: then only its width has to fit, or not
  // even that.
  const legible = width < 600 ? 0.6 : 0.35;
  if (!whole && k < legible) k = across >= legible ? Math.min(across, 0.75) : 0.75;
  const used = box.w - 2 * PAD - W;
  const free = width / k - 2 * PAD - W;
  return { k, spread: used > 0 ? Math.max(least, Math.min(MAX_SPREAD, (free / used) * least)) : least };
}

export function route(p, c, trunk = null) {
  const pcx = p.x + W / 2;
  const ccx = c.x + W / 2;
  if (trunk !== null && c.y >= p.y + H + 12 && c.x > trunk) {
    const bus = p.y + H + LEVEL / 2;
    const cy = c.y + H / 2;
    return [[pcx, p.y + H], [pcx, bus], [trunk, bus], [trunk, cy], [c.x, cy]];
  }
  if (c.y >= p.y + H + 12) {
    const my = Math.min(p.y + H + LEVEL / 2, (p.y + H + c.y) / 2);
    return [[pcx, p.y + H], [pcx, my], [ccx, my], [ccx, c.y]];
  }
  if (c.y + H <= p.y - 12) {
    const my = (c.y + H + p.y) / 2;
    return [[pcx, p.y], [pcx, my], [ccx, my], [ccx, c.y + H]];
  }
  const pcy = p.y + H / 2;
  const ccy = c.y + H / 2;
  if (c.x >= p.x + W + 12) {
    const mx = (p.x + W + c.x) / 2;
    return [[p.x + W, pcy], [mx, pcy], [mx, ccy], [c.x, ccy]];
  }
  if (c.x + W <= p.x - 12) {
    const mx = (c.x + W + p.x) / 2;
    return [[p.x, pcy], [mx, pcy], [mx, ccy], [c.x + W, ccy]];
  }
  return [[pcx, pcy], [ccx, ccy]];
}

const r1 = (v) => Math.round(v * 10) / 10;

export function pathOf(points, radius = 7) {
  const pts = points.filter((p, i) => i === 0 || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]);
  let d = `M${r1(pts[0][0])} ${r1(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1];
    const [x, y] = pts[i];
    const [nx, ny] = pts[i + 1];
    const l1 = Math.hypot(x - px, y - py);
    const l2 = Math.hypot(nx - x, ny - y);
    const r = Math.min(radius, l1 / 2, l2 / 2);
    if (!r) { d += ` L${r1(x)} ${r1(y)}`; continue; }
    const ax = x - ((x - px) / l1) * r;
    const ay = y - ((y - py) / l1) * r;
    const bx = x + ((nx - x) / l2) * r;
    const by = y + ((ny - y) / l2) * r;
    d += ` L${r1(ax)} ${r1(ay)} Q${r1(x)} ${r1(y)} ${r1(bx)} ${r1(by)}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${r1(last[0])} ${r1(last[1])}`;
}

export function labelAt(points) {
  if (points.length < 2) return null;
  const [x1, y1] = points[points.length - 2];
  const [x2, y2] = points[points.length - 1];
  if (x1 === x2) return { x: x2 + 6, y: y2 > y1 ? y2 - 7 : y2 + 15, anchor: 'start' };
  if (points.length === 4 && points[1][0] === points[2][0]) return { x: points[1][0] + 6, y: (points[1][1] + points[2][1]) / 2 + 4, anchor: 'start' };
  return null;
}
