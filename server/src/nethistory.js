import { db } from './db.js';

// History of the network devices. Every check writes one row to net_metrics (ping time, reachable, CPU, memory,
// temperature) and one per active port to net_traffic. Once an hour the finished quarter hours are averaged into
// the _15 tables; the raw rows stay 3 days, the averages 90.

const STEP = 15 * 60000;
const DAY = 86400000;
const RAW_DAYS = 3;
const KEEP_DAYS = 90;

export const RANGES = {
  day: [DAY, 10 * 60000],
  week: [7 * DAY, 3600000],
  month: [30 * DAY, 4 * 3600000],
  quarter: [90 * DAY, 12 * 3600000],
};

const addMetric = db.prepare('INSERT INTO net_metrics (device_id, ts, ok, latency, cpu, mem, temp) VALUES (@id, @ts, @ok, @latency, @cpu, @mem, @temp)');
export function recordMetric(id, m) {
  addMetric.run({ id, ts: m.ts, ok: m.ok ? 1 : 0, latency: m.latency ?? null, cpu: m.cpu ?? null, mem: m.mem ?? null, temp: m.temp ?? null });
}

const lastBucket = (table) => db.prepare(`SELECT MAX(ts) AS t FROM ${table}`).get().t;
// start of what the averages don't cover yet
const rawFrom = (table) => { const t = lastBucket(table); return t === null ? 0 : t + STEP; };

export function rollup(now = Date.now()) {
  // two minutes of slack for a check that is still running
  const end = Math.floor((now - 120000) / STEP) * STEP;
  const run = (table, sql) => {
    const from = rawFrom(table);
    if (from < end) db.prepare(sql).run(from, end);
  };
  // the step is written into the statement: bound numbers arrive as REAL and would turn the division into a fraction
  run('net_metrics_15', `INSERT OR REPLACE INTO net_metrics_15 (device_id, ts, n, ok, latency, cpu, mem, temp)
    SELECT device_id, ts / ${STEP} * ${STEP} AS b, COUNT(*), SUM(ok), AVG(latency), AVG(cpu), AVG(mem), AVG(temp)
    FROM net_metrics WHERE ts >= ? AND ts < ? GROUP BY device_id, b`);
  run('net_traffic_15', `INSERT OR REPLACE INTO net_traffic_15 (device_id, port, ts, in_rate, out_rate)
    SELECT device_id, port, ts / ${STEP} * ${STEP} AS b, CAST(AVG(in_rate) AS INTEGER), CAST(AVG(out_rate) AS INTEGER)
    FROM net_traffic WHERE ts >= ? AND ts < ? GROUP BY device_id, port, b`);
}

export function netHousekeeping(now = Date.now()) {
  db.transaction(() => {
    rollup(now);
    for (const t of ['net_metrics', 'net_traffic']) {
      db.prepare(`DELETE FROM ${t} WHERE ts < ?`).run(now - RAW_DAYS * DAY);
      db.prepare(`DELETE FROM ${t}_15 WHERE ts < ?`).run(now - KEEP_DAYS * DAY);
    }
  })();
}

// averages plus the raw rows since the last one; a single day comes from the raw rows alone
function source(kind, span) {
  const metrics = kind === 'metrics';
  const where = metrics ? 'device_id = @id' : 'device_id = @id AND port = @port';
  const raw = metrics ? 'ts, 1 AS n, ok, latency, cpu, mem, temp FROM net_metrics' : 'ts, in_rate, out_rate FROM net_traffic';
  if (span <= RAW_DAYS * DAY) return { sql: `SELECT ${raw} WHERE ${where} AND ts >= @from`, cut: 0 };
  const avg = metrics ? 'ts, n, ok, latency, cpu, mem, temp FROM net_metrics_15' : 'ts, in_rate, out_rate FROM net_traffic_15';
  return {
    sql: `SELECT ${avg} WHERE ${where} AND ts >= @from AND ts < @cut UNION ALL SELECT ${raw} WHERE ${where} AND ts >= MAX(@cut, @from)`,
    cut: rawFrom(metrics ? 'net_metrics_15' : 'net_traffic_15'),
  };
}

const round = (v, d = 0) => (v === null || v === undefined ? null : Math.round(v * 10 ** d) / 10 ** d);

function buckets(kind, range, params, columns) {
  const [span, step] = RANGES[range] || RANGES.day;
  const from = Math.floor((Date.now() - span) / step) * step;
  const src = source(kind, span);
  return db.prepare(`SELECT CAST((ts - @from) / ${step} AS INTEGER) AS b, ${columns} FROM (${src.sql}) GROUP BY b ORDER BY b`)
    .all({ ...params, from, ...(src.cut || src.sql.includes('@cut') ? { cut: src.cut } : {}) })
    .map((r) => ({ ...r, time: Math.round((from + (r.b + 0.5) * step) / 1000) }));
}

export function metricSeries(id, range) {
  return buckets('metrics', range, { id }, 'SUM(ok) * 100.0 / SUM(n) AS uptime, AVG(latency) AS latency, AVG(cpu) AS cpu, AVG(mem) AS mem, AVG(temp) AS temp')
    .map((r) => ({ time: r.time, uptime: round(r.uptime, 1), latency: round(r.latency, 2), cpu: round(r.cpu, 1), mem: round(r.mem, 1), temp: round(r.temp, 1) }));
}

export function trafficSeries(id, port, range) {
  return buckets('traffic', range, { id, port }, 'AVG(in_rate) AS i, AVG(out_rate) AS o')
    .map((r) => ({ time: r.time, in: round(r.i), out: round(r.o) }));
}

export function uptimeOf(id) {
  const since = (days) => {
    const src = source('metrics', days * DAY);
    const r = db.prepare(`SELECT SUM(ok) * 100.0 / SUM(n) AS up FROM (${src.sql})`)
      .get({ id, from: Date.now() - days * DAY, ...(src.sql.includes('@cut') ? { cut: src.cut } : {}) });
    return round(r.up, 2);
  };
  return { d1: since(1), d7: since(7), d30: since(30), d90: since(90) };
}

// bridges, VLANs and shaping interfaces (ifb) only mirror traffic of real ports
export const VIRTUAL_PORT = /^(ifb|br|switch|vlan|bond|veth|docker|virbr|tun|tap|wg|lo)|\./i;

/**
 * bytes per port in the last 24 hours: Map port → { in, out, hours: how much of the day was measured }.
 * A rate counts for the time since the one before it, but not for a gap: nothing is known about that.
 */
const MAX_STEP = 10 * 60000;
export function dayTraffic(id, now = Date.now()) {
  const rows = db.prepare(`SELECT port, SUM(in_rate * dt) / 8000 AS i, SUM(out_rate * dt) / 8000 AS o, SUM(dt) AS t FROM (
    SELECT port, in_rate, out_rate, MIN(ts - LAG(ts, 1, ts - 60000) OVER (PARTITION BY port ORDER BY ts), ${MAX_STEP}) AS dt
    FROM net_traffic WHERE device_id = ? AND ts > ? AND ts <= ?) GROUP BY port`).all(id, now - DAY, now);
  return new Map(rows.map((r) => [r.port, { in: r.i, out: r.o, hours: r.t / 3600000 }]));
}

// 24 hourly buckets and the share of successful checks per device, for the device list
export function dayOverview() {
  const now = Date.now();
  const map = new Map();
  for (const r of db.prepare(`SELECT device_id, CAST((? - ts) / 3600000 AS INTEGER) AS age, SUM(ok) AS ok, COUNT(*) AS n
    FROM net_metrics WHERE ts > ? GROUP BY device_id, age`).all(now, now - DAY)) {
    if (!map.has(r.device_id)) map.set(r.device_id, Array.from({ length: 24 }, () => ({ ok: 0, n: 0 })));
    const b = map.get(r.device_id)[23 - Math.min(23, Math.max(0, r.age))];
    b.ok += r.ok;
    b.n += r.n;
  }
  return (id) => {
    const list = map.get(id);
    if (!list) return { buckets: null, uptime: null };
    const n = list.reduce((t, b) => t + b.n, 0);
    return { buckets: list, uptime: round((list.reduce((t, b) => t + b.ok, 0) / n) * 100, 2) };
  };
}
