// The device list sorted by topology, like UniFi shows it: every device one step further in than the one it
// hangs on. Where something hangs comes from the network plan (UniFi uplinks, rack cables, Proxmox, lines drawn
// by hand); the way from the internet decides who is in front of whom.

const UPLINKS = new Set(['Router', 'Firewall']);

// plan: { nodes, links, alias } from /api/net-plan; devices: the device list
// returns { order: [device ids in tree order], depth: Map id → level, kids: Map id → number of devices below,
//           parent: Map id → id of the device it hangs on, loose: Set of ids the plan connects to nothing }
export function topology(plan, devices, byName) {
  const keyOf = (id) => plan.alias?.[`dev:${id}`] || `dev:${id}`;
  const nodes = new Map(plan.nodes.map((n) => [n.key, n]));
  const nb = new Map();
  const join = (a, b) => {
    if (!nb.has(a)) nb.set(a, []);
    nb.get(a).push(b);
  };
  // UniFi knows which way a device is connected (a = its uplink); that wins over a shorter way through other lines
  const uplink = new Map();
  for (const l of plan.links) {
    // a VPN joins two places, each with its own internet: nothing hangs on the other place through it
    if (!nodes.has(l.a) || !nodes.has(l.b) || l.kind === 'vpn') continue;
    join(l.a, l.b);
    join(l.b, l.a);
    if (l.up === l.a || l.up === l.b) {
      const down = l.up === l.a ? l.b : l.a;
      if (!uplink.has(down)) uplink.set(down, l.up);
    }
  }

  // shortest way from the internet; parts without a way there start at their router, else their best-connected box
  const from = new Map(); // node key → the key it is reached from (null for a start)
  const spread = (starts, strict) => {
    const queue = [...starts];
    for (let i = 0; i < queue.length; i++) {
      for (const n of nb.get(queue[i]) || []) {
        if (from.has(n) || (strict && uplink.has(n) && uplink.get(n) !== queue[i])) continue;
        from.set(n, queue[i]);
        queue.push(n);
      }
    }
  };
  const begin = (start) => {
    from.set(start, null);
    spread([start], true);
    // an uplink that can only be reached through the device itself: take any way
    spread([...from.keys()], false);
  };
  // one internet for each network plan ("inet:1" …)
  for (const n of plan.nodes) if (n.type === 'inet' && nb.has(n.key) && !from.has(n.key)) begin(n.key);
  const rest = () => [...nb.keys()].filter((k) => !from.has(k));
  for (let left = rest(); left.length; left = rest()) {
    // start at a router, else at a box UniFi puts nothing in front of, else at the best-connected one
    const score = (k) => (UPLINKS.has(nodes.get(k)?.kind) ? 2 : 0) + (uplink.has(k) ? 0 : 1);
    left.sort((a, b) => (score(b) - score(a)) || (nb.get(b).length - nb.get(a).length) || a.localeCompare(b));
    begin(left[0]);
  }

  // a device hangs on the nearest device in front of it; boxes that are no device (the internet, a UniFi device
  // not taken over, a rack box) are passed through
  const devOfKey = new Map();
  for (const d of devices) devOfKey.set(keyOf(d.id), d.id);
  const parent = new Map();
  const loose = new Set();
  for (const d of devices) {
    const key = keyOf(d.id);
    if (!from.has(key)) { loose.add(d.id); continue; }
    let up = from.get(key);
    while (up != null && !devOfKey.has(up)) up = from.get(up);
    parent.set(d.id, up == null ? null : devOfKey.get(up));
  }

  const children = new Map();
  for (const [id, p] of parent) {
    if (!children.has(p)) children.set(p, []);
    children.get(p).push(id);
  }
  const kids = new Map();
  const count = (id) => {
    const c = children.get(id) || [];
    const n = c.reduce((sum, x) => sum + 1 + count(x), 0);
    kids.set(id, n);
    return n;
  };
  for (const id of children.get(null) || []) count(id);

  // branches before leaves (like UniFi), then by name
  const sorted = (ids) => [...ids].sort((a, b) => (!!children.get(b)?.length - !!children.get(a)?.length) || byName(a, b));
  const order = [];
  const depth = new Map();
  const walk = (id, level) => {
    order.push(id);
    depth.set(id, level);
    for (const c of sorted(children.get(id) || [])) walk(c, level + 1);
  };
  for (const id of sorted(children.get(null) || [])) walk(id, 0);
  for (const id of sorted(loose)) { order.push(id); depth.set(id, 0); kids.set(id, 0); }
  return { order, depth, kids, parent, loose };
}
