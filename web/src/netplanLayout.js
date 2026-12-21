// Where the boxes of the network plan go when nobody has moved them, and how the lines between them run.
// The plan is a tree from the internet downwards: every node gets the parent it is first reached from. Children
// that have children of their own stand side by side; many end devices under one parent go into columns, each
// with a vertical line along its left side (a comb), so a switch with 30 devices stays compact.

export const W = 196;
export const H = 52;
const LEVEL = 64; // from the bottom of a parent to the top of its children
const GAP = 22; // between two subtrees
const ROW_GAP = 10;
const COL_GAP = 40;
const TRUNK = 18;
const MAX_ROWS = 6;
const INLINE_LEAVES = 3;
const TREE_GAP = 90;
export const MARGIN = 40;

const RANK = { Internet: 0, Firewall: 1, Router: 2, Switch: 3, 'Access Point': 4, Server: 5, NAS: 6, VM: 7, LXC: 8 };
const rank = (n) => RANK[n?.kind] ?? 9;
const LINK_RANK = { wan: 0, fiber: 1, cable: 2, wifi: 3, virtual: 4, vpn: 5 };
const byName = (a, b) => (a?.label || '').localeCompare(b?.label || '', 'de', { numeric: true });
// `order`: the internets of several plans stand in the order of the plans
const cmp = (a, b) => rank(a) - rank(b) || (a?.order ?? 0) - (b?.order ?? 0) || byName(a, b);

export function layoutPlan(nodes, links) {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const adj = new Map(nodes.map((n) => [n.key, []]));
  for (const l of links) {
    // a VPN joins two plans, each a tree from its own internet: it is drawn, but it does not shape the trees.
    // In one plan its far end (foreign) hangs on the box the line starts from
    const vpn = l.kind === 'vpn' && !byKey.get(l.a)?.foreign && !byKey.get(l.b)?.foreign;
    if (!adj.has(l.a) || !adj.has(l.b) || vpn) continue;
    adj.get(l.a).push({ to: l.b, l });
    adj.get(l.b).push({ to: l.a, l });
  }

  // ---- spanning trees, one per group of connected nodes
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

  // ---- sizes
  const info = new Map();
  const measure = (k) => {
    const kids = children.get(k);
    let branches = kids.filter((c) => children.get(c).length);
    let leaves = kids.filter((c) => !children.get(c).length);
    if (leaves.length <= INLINE_LEAVES) { branches = kids; leaves = []; }
    let block = null;
    if (leaves.length) {
      const cols = Math.ceil(leaves.length / MAX_ROWS);
      const rows = Math.ceil(leaves.length / cols);
      block = { cols, rows, w: TRUNK + cols * W + (cols - 1) * COL_GAP };
    }
    const parts = [...branches.map((b) => measure(b).w), ...(block ? [block.w] : [])];
    const inner = parts.reduce((s, x) => s + x, 0) + Math.max(0, parts.length - 1) * GAP;
    const it = { w: Math.max(W, inner), inner, branches, leaves, block };
    info.set(k, it);
    return it;
  };

  // ---- places
  const pos = new Map();
  const comb = new Map();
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
        comb.set(c, { trunk: colX - TRUNK / 2 - 1 });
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

  // ---- what is connected to nothing, in a grid below
  const loose = nodes.filter((n) => !seen.has(n.key)).sort(cmp);
  let looseLabel = null;
  if (loose.length) {
    const top = pos.size ? bottom + 70 : MARGIN + 24;
    const cols = Math.max(3, Math.min(8, Math.floor((treesRight - MARGIN + GAP) / (W + GAP))));
    looseLabel = { x: MARGIN, y: top - 14 };
    loose.forEach((n, i) => pos.set(n.key, { x: MARGIN + (i % cols) * (W + GAP), y: top + Math.floor(i / cols) * (H + ROW_GAP + 8) }));
  }
  return { pos, parent, children, comb, looseLabel, roots };
}

// ---------- Lines ----------

// the corners of a line from box p to box c; `trunk` for an end device in a column under its parent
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

// an SVG path through the points with rounded corners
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

// where a short text about the line fits: just above the lower box, or in the middle of a sideways line
export function labelAt(points) {
  if (points.length < 2) return null;
  const [x1, y1] = points[points.length - 2];
  const [x2, y2] = points[points.length - 1];
  if (x1 === x2) return { x: x2 + 6, y: y2 > y1 ? y2 - 7 : y2 + 15, anchor: 'start' };
  if (points.length === 4 && points[1][0] === points[2][0]) return { x: points[1][0] + 6, y: (points[1][1] + points[2][1]) / 2 + 4, anchor: 'start' };
  return null;
}
