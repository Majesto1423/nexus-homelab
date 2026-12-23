import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

// Up to version 1.4 Nexus had one account and everything was in homelab.db. This moves the private tables of that
// account to users/<id>/personal.db, once. It is safe to interrupt: the personal file appears under its final name
// only when it is complete, and homelab.db is cleaned up in one transaction afterwards.

// everything that stays in homelab.db; any other table (also of long gone features) is private. A new common table
// has to be listed here, or a fresh installation drops it on its first start
export const COMMON_TABLES = new Set([
  'users', 'sessions', 'login_attempts', 'settings', 'alerts',
  'services', 'service_checks', 'docs', 'inventory', 'inventory_boards', 'racks', 'rack_devices', 'rack_cables',
  'subnets', 'net_devices', 'net_metrics', 'net_metrics_15', 'net_traffic', 'net_traffic_15', 'net_neighbors', 'snmp_profiles', 'net_links', 'net_plans', 'notify_groups', 'notify_group_users', 'notify_group_devices', 'wan_checks', 'wan_outages', 'wan_ips', 'wan_speed',
  'pve_backups', 'pve_backup_runs', 'pve_disks',
  'task_lists', 'tasks', 'task_log', 'events', 'waste_dates', 'planner_checks',
]);
const MARK = 'accounts';

const tables = (c) => c.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name);
const columns = (c, t) => c.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map((x) => x.name);
const q = (name) => `"${name.replaceAll('"', '""')}"`;

export function splitDatabase({ base, file, homeDir, splitSetting, PERSONAL_SETTINGS }) {
  if (base.prepare('SELECT 1 FROM settings WHERE key = ?').get(MARK)) return;
  const own = tables(base).filter((t) => !COMMON_TABLES.has(t));
  const user = base.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get();
  const hasKind = tables(base).includes('task_lists') && columns(base, 'task_lists').includes('kind');
  const put = base.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const all = base.prepare('SELECT key, value FROM settings').all();
  const value = (row) => { try { return JSON.parse(row.value); } catch { return null; } };

  if (user) {
    const target = path.join(homeDir(user.id), 'personal.db');
    if (!fs.existsSync(target)) {
      console.log('Mehrere Benutzer: private Daten bekommen eine eigene Datenbank …');
      const backup = `${file}.bak-before-accounts`;
      if (!fs.existsSync(backup)) {
        const part = `${backup}.part`;
        fs.rmSync(part, { force: true });
        base.prepare('VACUUM INTO ?').run(part);
        fs.renameSync(part, backup);
      }
      fs.mkdirSync(homeDir(user.id), { recursive: true });
      const part = `${target}.part`;
      for (const x of ['', '-wal', '-shm', '-journal']) fs.rmSync(part + x, { force: true });
      base.prepare('VACUUM INTO ?').run(part);
      const c = new Database(part);
      c.pragma('foreign_keys = OFF');
      c.transaction(() => {
        c.exec('CREATE TABLE user_settings (key TEXT PRIMARY KEY, value TEXT)');
        const add = c.prepare('INSERT INTO user_settings (key, value) VALUES (?, ?)');
        for (const row of all) {
          const mine = PERSONAL_SETTINGS[row.key] ? splitSetting(row.key, value(row)).own : null;
          if (mine) add.run(row.key, JSON.stringify(mine));
        }
        for (const t of tables(c)) if (COMMON_TABLES.has(t) && !(t === 'task_lists' && hasKind)) c.exec(`DROP TABLE ${q(t)}`);
        if (hasKind) {
          // shopping lists were stored with the task lists; renaming keeps the references of the entries
          c.exec("DELETE FROM task_lists WHERE kind IS NOT 'shopping'; ALTER TABLE task_lists RENAME TO shopping_lists");
        }
      })();
      c.exec('VACUUM');
      c.close();
      fs.renameSync(part, target);
    }
  }

  base.pragma('foreign_keys = OFF');
  base.transaction(() => {
    for (const t of own) base.exec(`DROP TABLE ${q(t)}`);
    if (hasKind) base.exec("DELETE FROM task_lists WHERE kind = 'shopping'");
    for (const row of all) {
      // the place of the weather stays as the default for further accounts
      if (!PERSONAL_SETTINGS[row.key] || row.key === 'weather') continue;
      const { common } = splitSetting(row.key, value(row));
      if (common) put.run(row.key, JSON.stringify(common));
      else base.prepare('DELETE FROM settings WHERE key = ?').run(row.key);
    }
    if (user) {
      base.prepare('UPDATE users SET is_admin = 1, created_at = COALESCE(created_at, (SELECT MIN(ts) FROM login_attempts WHERE ok = 1)) WHERE id = ?').run(user.id);
      put.run('files_owner', JSON.stringify({ id: user.id }));
    }
    put.run(MARK, JSON.stringify({ since: Date.now(), lastId: user?.id || 0 }));
  })();
  base.pragma('foreign_keys = ON');
  if (own.length) base.exec('VACUUM');
}
