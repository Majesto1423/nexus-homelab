import { db, getSetting, setSetting } from './db.js';
import { pve, isConfigured } from './proxmox.js';
import { nodeInMaintenance } from './pvemaint.js';
import { alert, alertSettings } from './monitor.js';
import { moduleJob } from './modules.js';
import { HttpError } from './util.js';

// Backups and disks of the Proxmox nodes.
//
// Whether a backup worked is read from the task log: the read-only token may see every task, while Proxmox
// leaves backup files out of the storage list unless the token could also create backups.
// smartctl wakes sleeping disks, so disks are only read every six hours.

const DAY = 86400000;
const KEEP = 90 * DAY;
const DISK_EVERY = 6 * 3600000;
const LOG_PAGE = 2000;
const LOG_MAX = 40000;

const parse = (json, fallback) => { try { return JSON.parse(json) ?? fallback; } catch { return fallback; } };
const meta = () => getSetting('pve_health', { backups: 0, disks: 0, files: 0, jobs: [], errors: [] });
const saveMeta = (patch) => setSetting('pve_health', { ...meta(), ...patch });
const guestLabel = (g) => `${g.type === 'lxc' ? 'Container' : 'VM'} ${g.vmid} (${g.name || 'ohne Namen'})`;

// ---------- Backups ----------

// the result of each guest from the log of one vzdump task
export function parseBackupLog(lines) {
  const ok = new Set();
  const failed = {};
  for (const line of lines) {
    const done = /Finished Backup of VM (\d+)/.exec(line);
    if (done) { ok.add(Number(done[1])); delete failed[done[1]]; continue; }
    const bad = /Backup of VM (\d+) failed - (.*)/.exec(line);
    if (bad) { failed[bad[1]] = bad[2].trim().slice(0, 200) || 'unbekannter Fehler'; ok.delete(Number(bad[1])); }
  }
  return { ok: [...ok], failed };
}

async function taskLog(node, upid) {
  const lines = [];
  for (let start = 0; start < LOG_MAX; start += LOG_PAGE) {
    const page = await pve('GET', `/nodes/${node}/tasks/${encodeURIComponent(upid)}/log`, { start, limit: LOG_PAGE });
    lines.push(...page.map((l) => String(l.t ?? '')));
    if (page.length < LOG_PAGE) break;
  }
  return lines;
}

// finished backup runs that are not in the database yet, oldest first
async function newRuns(nodes, now) {
  const runs = [];
  for (const node of nodes) {
    const tasks = await pve('GET', `/nodes/${node}/tasks`, { typefilter: 'vzdump', source: 'all', limit: 500, since: Math.floor((now - KEEP) / 1000) });
    for (const t of tasks) {
      if (!t.endtime || db.prepare('SELECT 1 FROM pve_backup_runs WHERE upid = ?').get(t.upid)) continue;
      const status = String(t.status || 'unbekannt');
      const good = status === 'OK' || /^WARNINGS/.test(status);
      let result;
      try {
        result = parseBackupLog(await taskLog(node, t.upid));
      } catch (e) {
        // a log that is gone will not come back; a hiccup gets another try
        if (now - t.endtime * 1000 < DAY) throw e;
        result = { ok: [], failed: {} };
      }
      // the id is filled when the task was for one guest only
      if (good && !result.ok.length && /^\d+$/.test(t.id || '')) result.ok.push(Number(t.id));
      runs.push({ upid: t.upid, node, start: t.starttime * 1000, end: t.endtime * 1000, status, good, ...result });
    }
  }
  return runs.sort((a, b) => a.end - b.end);
}

// also counts files nobody has a task log for any more, if the token may see them
async function backupFiles(resources) {
  const seen = new Set();
  const files = new Map();
  for (const s of resources) {
    if (s.type !== 'storage' || !/\bbackup\b/.test(s.content || '') || s.status !== 'available') continue;
    if (s.shared && seen.has(s.storage)) continue;
    seen.add(s.storage);
    const list = await pve('GET', `/nodes/${s.node}/storage/${encodeURIComponent(s.storage)}/content`, { content: 'backup' }).catch(() => []);
    for (const f of list) if (f.vmid && f.ctime && !(files.get(Number(f.vmid))?.ts > f.ctime * 1000)) files.set(Number(f.vmid), { ts: f.ctime * 1000, size: f.size || null });
  }
  return files;
}

const stateOf = (g, days, now) => {
  if (g.ignored) return 'ignored';
  if (!g.last_ok) return g.error ? 'failed' : 'none';
  if (g.error && g.last_try > g.last_ok) return 'failed';
  return days && now - g.last_ok > days * DAY ? 'old' : 'ok';
};

// "a, b und 3 weitere"
const dayText = (n) => (n === 1 ? '1 Tag' : `${n} Tage`);
const names = (list) => (list.length > 6 ? `${list.slice(0, 5).map((g) => g.name).join(', ')} und ${list.length - 5} weitere` : list.map((g) => g.name).join(', '));

export async function checkBackups({ now = Date.now(), force = false } = {}) {
  const settings = alertSettings();
  const on = settings.backupAlerts !== false;
  const days = Number(settings.backupDays ?? 8) || 0;
  const m = meta();
  const first = !m.backups;
  const [nodeList, resources] = await Promise.all([pve('GET', '/nodes'), pve('GET', '/cluster/resources')]);
  const online = nodeList.filter((n) => n.status === 'online').map((n) => n.node);
  const guests = resources.filter((r) => (r.type === 'qemu' || r.type === 'lxc') && !r.template);

  const [jobs, uncovered, runs] = await Promise.all([
    pve('GET', '/cluster/backup'),
    pve('GET', '/cluster/backup-info/not-backed-up').catch(() => null),
    newRuns(online, now),
  ]);
  const readFiles = force || runs.length > 0 || now - m.files > DISK_EVERY;
  const files = readFiles ? await backupFiles(resources) : new Map();
  const bare = uncovered && new Set(uncovered.map((g) => Number(g.vmid)));
  const messages = [];
  const worked = new Set();

  db.transaction(() => {
    const put = db.prepare(`INSERT INTO pve_backups (vmid, name, type, node, in_job, first_seen) VALUES (@vmid, @name, @type, @node, @in_job, @first)
      ON CONFLICT(vmid) DO UPDATE SET name = excluded.name, type = excluded.type, node = excluded.node, in_job = excluded.in_job`);
    const known = new Set(guests.map((g) => g.vmid));
    for (const { vmid } of db.prepare('SELECT vmid FROM pve_backups').all()) if (!known.has(vmid)) db.prepare('DELETE FROM pve_backups WHERE vmid = ?').run(vmid);
    // guests that are there from the start are judged at once, later ones get time for their first backup
    for (const g of guests) put.run({ vmid: g.vmid, name: g.name || null, type: g.type, node: g.node, in_job: bare ? (bare.has(g.vmid) ? 0 : 1) : null, first: first ? 0 : now });

    const guest = db.prepare('SELECT * FROM pve_backups WHERE vmid = ?');
    for (const r of runs) {
      db.prepare('INSERT INTO pve_backup_runs (upid, node, start, end, status, ok, failed) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(r.upid, r.node, r.start, r.end, r.status, JSON.stringify(r.ok), JSON.stringify(r.failed));
      for (const vmid of r.ok) {
        const g = guest.get(vmid);
        if (!g) continue;
        if (g.fail_told) { messages.push(['ok', `Backup von ${guestLabel(g)} hat wieder geklappt`]); worked.add(vmid); }
        db.prepare('UPDATE pve_backups SET last_ok = max(coalesce(last_ok, 0), ?), last_try = ?, error = NULL, fail_told = 0 WHERE vmid = ?').run(r.end, r.end, vmid);
      }
      for (const [vmid, error] of Object.entries(r.failed)) {
        const g = guest.get(Number(vmid));
        if (!g) continue;
        // once per streak, not every night
        const tell = on && !first && !g.ignored && !g.fail_told;
        if (tell) messages.push(['error', `Backup von ${guestLabel(g)} ist fehlgeschlagen: ${error}`]);
        db.prepare('UPDATE pve_backups SET last_try = ?, error = ?, fail_told = ? WHERE vmid = ?').run(r.end, error, g.fail_told || tell ? 1 : 0, g.vmid);
      }
      if (!r.good && !Object.keys(r.failed).length && on && !first) messages.push(['error', `Backup-Aufgabe auf ${r.node} ist fehlgeschlagen: ${r.status.slice(0, 200)}`]);
    }
    for (const [vmid, f] of files) {
      db.prepare('UPDATE pve_backups SET last_ok = max(coalesce(last_ok, 0), ?), size = ? WHERE vmid = ?').run(f.ts, f.size, vmid);
    }
    db.prepare('DELETE FROM pve_backup_runs WHERE end < ?').run(now - KEEP);

    if (on && days) {
      const never = [];
      const old = [];
      const back = [];
      for (const g of db.prepare('SELECT * FROM pve_backups WHERE ignored = 0 ORDER BY vmid').all()) {
        if (!online.includes(g.node) || nodeInMaintenance(g.node, now)) continue;
        const late = now - (g.last_ok || g.first_seen) > days * DAY;
        if (late && !g.stale_told) (g.last_ok ? old : never).push(g);
        else if (!late && g.last_ok && g.stale_told) { if (!worked.has(g.vmid)) back.push(g); }
        else continue;
        db.prepare('UPDATE pve_backups SET stale_told = ? WHERE vmid = ?').run(late ? 1 : 0, g.vmid);
      }
      if (never.length) messages.push(['warning', never.length === 1 ? `Von ${guestLabel(never[0])} ist kein Backup bekannt` : `Von ${never.length} VMs und Containern ist kein Backup bekannt: ${names(never)}`]);
      if (old.length === 1) messages.push(['warning', `Das letzte Backup von ${guestLabel(old[0])} ist ${dayText(Math.floor((now - old[0].last_ok) / DAY))} alt`]);
      else if (old.length) messages.push(['warning', `Bei ${old.length} VMs und Containern ist das letzte Backup älter als ${dayText(days)}: ${names(old)}`]);
      if (back.length) messages.push(['ok', `Backup wieder aktuell: ${names(back)}`]);
    }
    saveMeta({
      backups: now,
      ...(readFiles ? { files: now } : {}),
      jobs: jobs.map((j) => ({
        id: j.id, enabled: j.enabled === undefined || !!Number(j.enabled), schedule: j.schedule || null, next: j['next-run'] ? j['next-run'] * 1000 : null,
        storage: j.storage || null, node: j.node || null, all: !!Number(j.all || 0), vmids: String(j.vmid || '').split(',').filter(Boolean).map(Number),
        exclude: String(j.exclude || '').split(',').filter(Boolean).map(Number), pool: j.pool || null, comment: j.comment || null,
      })),
    });
  })();
  for (const [level, message] of messages) alert(level, 'Backup', message);
}

export function backupReport(now = Date.now()) {
  const m = meta();
  const days = Number(alertSettings().backupDays ?? 8) || 0;
  return {
    checked: m.backups || null,
    error: m.backupError || null,
    days,
    jobs: m.jobs,
    guests: db.prepare('SELECT * FROM pve_backups ORDER BY vmid').all().map((g) => ({
      vmid: g.vmid, name: g.name, type: g.type, node: g.node, last_ok: g.last_ok, last_try: g.last_try, error: g.error, size: g.size,
      in_job: g.in_job === null ? null : !!g.in_job, ignored: !!g.ignored, state: stateOf(g, days, now),
    })),
    runs: db.prepare('SELECT * FROM pve_backup_runs ORDER BY end DESC LIMIT 20').all().map((r) => ({ ...r, ok: parse(r.ok, []), failed: parse(r.failed, {}) })),
  };
}

export function ignoreBackup(vmid, ignored) {
  const r = db.prepare('UPDATE pve_backups SET ignored = ?, stale_told = 0, fail_told = 0 WHERE vmid = ?').run(ignored ? 1 : 0, Number(vmid));
  if (!r.changes) throw new HttpError(404, 'Diese VM gibt es nicht');
}

// ---------- Disks ----------

const GOOD = /^(passed|ok|unknown|smart disabled)?$/i;
const COUNTERS = {
  5: ['realloc', 'ausgelagerte Sektoren'], 187: ['uncorrect', 'nicht korrigierbare Fehler'],
  197: ['pending', 'schwebende Sektoren'], 198: ['offline', 'nicht lesbare Sektoren'],
};
const NVME_BITS = ['Reservespeicher fast aufgebraucht', 'Temperatur außerhalb des erlaubten Bereichs', 'Zuverlässigkeit eingeschränkt', 'nur noch lesbar', 'Notstrom-Puffer defekt'];
const lead = (v) => { const m = /^\s*(\d[\d.,]*)/.exec(String(v ?? '')); return m ? Number(m[1].replace(/[.,]/g, '')) : null; };

export const diskId = (node, d) => (d.serial && !/^unknown$/i.test(d.serial) ? `${d.model || 'disk'}|${d.serial}` : `${node}|${d.by_id_link || d.devpath}`);

// what SMART says about one disk; `counts` are numbers that should stay 0
export function readSmart(smart) {
  const out = { temp: null, hours: null, counts: {}, failing: [], critical: 0 };
  for (const a of smart?.attributes || []) {
    const id = Number(a.id);
    const raw = lead(a.raw);
    if (COUNTERS[id] && raw !== null && raw < 1e9) out.counts[COUNTERS[id][0]] = raw;
    if (id === 9) out.hours = raw;
    if ((id === 194 || (id === 190 && out.temp === null)) && raw > 0 && raw < 150) out.temp = raw;
    if (/now/i.test(a.fail || '')) out.failing.push(a.name);
  }
  const text = smart?.text || '';
  const field = (re) => re.exec(text)?.[1];
  if (text) {
    out.critical = parseInt(field(/Critical Warning:\s*(0x[0-9a-f]+)/i) || '0', 16) || 0;
    out.temp = lead(field(/^Temperature:\s*(\d+)/im) ?? field(/Current Drive Temperature:\s*(\d+)/i)) ?? out.temp;
    out.hours = lead(field(/Power On Hours:\s*([\d.,]+)/i)) ?? out.hours;
    const media = lead(field(/Media and Data Integrity Errors:\s*([\d.,]+)/i));
    if (media !== null) out.counts.media = media;
  }
  return out;
}

const COUNT_TEXT = { ...Object.fromEntries(Object.values(COUNTERS)), media: 'Datenfehler', vdev: 'Lese-, Schreib- oder Prüfsummenfehler' };

export function diskProblems(d, wearLimit) {
  const list = [];
  if (!GOOD.test(d.health || '')) list.push({ key: 'health', level: 'error', text: `SMART meldet „${d.health}“` });
  NVME_BITS.forEach((text, bit) => { if ((d.critical || 0) & (1 << bit)) list.push({ key: `nvme${bit}`, level: 'error', text }); });
  for (const name of d.failing || []) list.push({ key: `attr:${name}`, level: 'error', text: `SMART-Wert ${name} unter dem Grenzwert` });
  for (const [key, n] of Object.entries(d.counts || {})) if (n > 0) list.push({ key, level: 'warning', value: n, text: `${n.toLocaleString('de-DE')} ${COUNT_TEXT[key] || key}` });
  if (wearLimit && Number.isFinite(d.wearout) && d.wearout !== null && d.wearout <= wearLimit) list.push({ key: 'wear', level: 'warning', text: `nur noch ${d.wearout} % Lebensdauer` });
  return list;
}

export function poolProblems(p) {
  const list = [];
  if (p.health && p.health !== 'ONLINE') list.push({ key: 'health', level: 'error', text: `Zustand ist ${p.health}` });
  if (p.errors && !/^no known data errors/i.test(p.errors)) list.push({ key: 'errors', level: 'error', text: `Datenfehler: ${p.errors.slice(0, 160)}` });
  if (p.counts?.vdev > 0) list.push({ key: 'vdev', level: 'warning', value: p.counts.vdev, text: `${p.counts.vdev.toLocaleString('de-DE')} ${COUNT_TEXT.vdev}` });
  return list;
}

const vdevErrors = (children) => (children || []).reduce((n, c) => n + (c.children?.length ? vdevErrors(c.children) : (Number(c.read) || 0) + (Number(c.write) || 0) + (Number(c.cksum) || 0)), 0);
const itemProblems = (kind, data, wear) => (kind === 'zfs' ? poolProblems(data) : diskProblems(data, wear));
const itemLabel = (kind, node, data) => (kind === 'zfs' ? `ZFS-Pool ${data.name} auf ${node}` : `${data.model || 'Festplatte'} in ${node} (${data.devpath})`);

async function readNode(node) {
  const [disks, pools] = await Promise.all([pve('GET', `/nodes/${node}/disks/list`), pve('GET', `/nodes/${node}/disks/zfs`).catch(() => null)]);
  const items = [];
  // one after the other, smartctl keeps a disk busy for a moment
  for (const d of disks) {
    const smart = await pve('GET', `/nodes/${node}/disks/smart`, { disk: d.devpath }).catch(() => null);
    items.push({
      id: diskId(node, d), kind: 'disk', partial: !smart,
      data: { devpath: d.devpath, model: d.model || null, serial: d.serial || null, type: d.type, health: d.health || null,
        wearout: d.wearout !== null && d.wearout !== '' && Number.isFinite(Number(d.wearout)) ? Number(d.wearout) : null, ...readSmart(smart) },
    });
  }
  for (const z of pools || []) {
    const detail = await pve('GET', `/nodes/${node}/disks/zfs/${encodeURIComponent(z.name)}`).catch(() => null);
    items.push({
      id: `zfs|${node}|${z.name}`, kind: 'zfs', partial: !detail,
      data: { name: z.name, health: z.health, errors: detail?.errors || null, scan: detail?.scan || null, counts: detail ? { vdev: vdevErrors(detail.children) } : {} },
    });
  }
  return { items, poolsRead: pools !== null };
}

export async function checkDisks({ now = Date.now() } = {}) {
  const settings = alertSettings();
  const on = settings.diskHealth !== false;
  const wear = Number(settings.diskWear ?? 10) || 0;
  const nodes = await pve('GET', '/nodes');
  const names_ = nodes.map((n) => n.node);
  for (const r of db.prepare('SELECT id, node FROM pve_disks').all()) if (!names_.includes(r.node)) db.prepare('DELETE FROM pve_disks WHERE id = ?').run(r.id);

  const found = new Set();
  const complete = [];
  const errors = [];
  for (const { node, status } of nodes) {
    if (status !== 'online' || nodeInMaintenance(node, now)) continue;
    let read;
    try { read = await readNode(node); } catch (e) { errors.push(`${node}: ${e.message}`); continue; }
    if (read.items.some((i) => i.kind === 'disk')) complete.push({ node, pools: read.poolsRead });
    for (const item of read.items) {
      found.add(item.id);
      const row = db.prepare('SELECT * FROM pve_disks WHERE id = ?').get(item.id);
      const old = parse(row?.data, {});
      // no answer from smartctl this time: keep what was known instead of calling it healthy
      const data = item.partial && row
        ? { ...old, ...Object.fromEntries(Object.entries(item.data).filter(([k, v]) => v !== null && !['counts', 'failing', 'critical'].includes(k))) }
        : item.data;
      const told = parse(row?.told, {});
      const label = itemLabel(item.kind, node, data);
      const next = {};
      const problems = itemProblems(item.kind, data, wear);
      for (const p of problems) {
        const before = told[p.key];
        const worse = before === undefined || (p.value && p.value > before);
        if (!worse) { next[p.key] = p.value ? Math.max(before, p.value) : 1; continue; }
        if (!on) { if (before !== undefined) next[p.key] = before; continue; }
        alert(p.level, 'Festplatte', `${label}: ${p.text}${before > 0 && p.value ? `, vorher ${before.toLocaleString('de-DE')}` : ''}`);
        next[p.key] = p.value || 1;
      }
      const solved = Object.keys(told).filter((k) => !(k in next) && !problems.some((p) => p.key === k) && k !== 'wear');
      if (on && solved.length) alert('ok', 'Festplatte', `${label}: ${problems.length ? 'ein Problem ist behoben' : 'wieder in Ordnung'}`);
      if (on && row?.missing > 1) alert('ok', 'Festplatte', `${label} ist wieder da`);
      db.prepare(`INSERT INTO pve_disks (id, node, kind, data, told, seen, missing) VALUES (?, ?, ?, ?, ?, ?, 0)
        ON CONFLICT(id) DO UPDATE SET node = excluded.node, data = excluded.data, told = excluded.told, seen = excluded.seen, missing = 0`)
        .run(item.id, node, item.kind, JSON.stringify(data), JSON.stringify(next), now);
    }
  }
  // gone twice in a row: pulled out or no longer recognised
  for (const { node, pools } of complete) {
    for (const r of db.prepare('SELECT * FROM pve_disks WHERE node = ?').all(node)) {
      const data = parse(r.data, {});
      if (found.has(r.id) || (r.kind === 'zfs' && !pools)) continue;
      if (data.type === 'usb' || now - r.seen > 30 * DAY) { db.prepare('DELETE FROM pve_disks WHERE id = ?').run(r.id); continue; }
      if (r.missing === 1 && on) alert('error', 'Festplatte', `${itemLabel(r.kind, node, data)} wird nicht mehr erkannt`);
      if (r.missing < 2) db.prepare('UPDATE pve_disks SET missing = missing + 1 WHERE id = ?').run(r.id);
    }
  }
  saveMeta({ disks: now, errors });
}

export function diskReport(node) {
  const wear = Number(alertSettings().diskWear ?? 10) || 0;
  const rows = node ? db.prepare('SELECT * FROM pve_disks WHERE node = ?').all(node) : db.prepare('SELECT * FROM pve_disks').all();
  return rows.map((r) => {
    const data = parse(r.data, {});
    return { id: r.id, node: r.node, kind: r.kind, ...data, seen: r.seen, missing: r.missing > 1, problems: itemProblems(r.kind, data, wear) };
  });
}

// a removed disk the user knows about
export function forgetDisk(id) {
  const r = db.prepare('DELETE FROM pve_disks WHERE id = ? AND missing > 0').run(String(id));
  if (!r.changes) throw new HttpError(404, 'Nur fehlende Platten lassen sich entfernen');
}

// the hardware page of one node with what the last disk check found
export function withDiskHealth(hw) {
  const list = diskReport(hw.node);
  const by = new Map(list.map((x) => [x.id, x]));
  const pick = (x) => ({ temp: x?.temp ?? null, hours: x?.hours ?? null, problems: x?.problems || [] });
  return {
    ...hw,
    disks: hw.disks.map((d) => ({ ...d, ...pick(by.get(diskId(hw.node, d))) })),
    zfs: hw.zfs.map((z) => { const x = by.get(`zfs|${hw.node}|${z.name}`); return { ...z, scan: x?.scan || null, problems: x?.problems || [] }; }),
    missing: list.filter((x) => x.missing).map((x) => ({ id: x.id, kind: x.kind, name: x.kind === 'zfs' ? x.name : x.model, serial: x.serial || null, seen: x.seen })),
    disks_checked: meta().disks || null,
  };
}

// short version for the dashboard
export function healthSummary() {
  const s = alertSettings();
  const now = Date.now();
  const days = Number(s.backupDays ?? 8) || 0;
  const guests = s.backupAlerts === false ? [] : db.prepare('SELECT * FROM pve_backups WHERE ignored = 0').all();
  const late = days ? guests.filter((g) => now - (g.last_ok || g.first_seen) > days * DAY) : [];
  return {
    no_backup: late.length,
    failed: guests.filter((g) => stateOf(g, days, now) === 'failed' && !late.includes(g)).length,
    disks: s.diskHealth === false ? [] : diskReport().filter((d) => d.missing || d.problems.length)
      .map((d) => ({ node: d.node, name: d.kind === 'zfs' ? `ZFS-Pool ${d.name}` : d.model || d.devpath, text: d.missing ? 'wird nicht mehr erkannt' : d.problems[0].text })),
  };
}

// ---------- Schedule ----------

let running = null;
export function checkHealth({ force = false } = {}) {
  if (!isConfigured()) return Promise.resolve();
  running ||= (async () => {
    try {
      let backupError = null;
      try { await checkBackups({ force }); } catch (e) { backupError = e.message; }
      if (backupError !== (meta().backupError || null)) saveMeta({ backupError });
      // a disk that was missing once is looked for again soon
      const again = db.prepare('SELECT 1 FROM pve_disks WHERE missing = 1').get();
      if (force || again || Date.now() - meta().disks >= DISK_EVERY) await checkDisks().catch((e) => saveMeta({ errors: [e.message] }));
    } finally { running = null; }
  })();
  return running;
}

export function startHealthMonitor() {
  const job = moduleJob('proxmox', () => checkHealth());
  const run = () => Promise.resolve().then(job).catch((e) => console.error(e));
  setTimeout(run, 20000);
  setInterval(run, 15 * 60000);
}
