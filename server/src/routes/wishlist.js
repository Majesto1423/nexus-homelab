import express from 'express';
import { db, personalSchema } from '../db.js';
import { mayWrite } from '../access.js';
import { choice } from '../alertchoice.js';
import { HttpError, ah, isDate, isoDay, text } from '../util.js';
import { sendNtfy } from '../ntfy.js';
import { sendMail } from '../mailer.js';
import { fetchPage } from '../webfetch.js';
import { attrs, ldBlocks, lower, metaOf, typeIs } from '../html.js';
import { importImage } from './files.js';
import { bookExpense } from './finance.js';
import { moduleJob } from '../modules.js';

const WISHES = `(
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  url TEXT,
  image TEXT,
  shop TEXT,
  price REAL,
  currency TEXT DEFAULT 'EUR',
  target_price REAL,
  priority INTEGER DEFAULT 2,
  category TEXT,
  note TEXT,
  gift INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  track INTEGER DEFAULT 0,
  price_checked_at INTEGER,
  price_error TEXT,
  notified_price REAL,
  bought_at TEXT,
  bought_price REAL,
  fin_tx_id INTEGER REFERENCES fin_transactions(id) ON DELETE SET NULL,
  inventory_id INTEGER,
  created_at INTEGER,
  updated_at INTEGER
)`;

personalSchema(() => {
  db.exec(`
  CREATE TABLE IF NOT EXISTS wishes ${WISHES};
  CREATE TABLE IF NOT EXISTS wish_prices (
    wish_id INTEGER NOT NULL REFERENCES wishes(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    price REAL NOT NULL,
    PRIMARY KEY (wish_id, date)
  );
  `);

  // SQLite refuses every insert or delete on a table whose foreign key names a table that is gone (fin_goals, dropped
  // 2026-12-15)
  for (const col of ['goal_id', 'closed_goal']) {
    if (db.prepare(`SELECT 1 FROM pragma_table_info('wishes') WHERE name = '${col}'`).get()) db.exec(`ALTER TABLE wishes DROP COLUMN ${col}`);
  }

  // a foreign key can't point into another database file
  if (/REFERENCES\s+"?inventory/i.test(db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'wishes'").get().sql)) {
    const cols = db.prepare("SELECT name FROM pragma_table_info('wishes')").all().map((c) => c.name).join(', ');
    db.pragma('foreign_keys = OFF');
    db.transaction(() => db.exec(`
      CREATE TABLE wishes_new ${WISHES};
      INSERT INTO wishes_new (${cols}) SELECT ${cols} FROM wishes;
      DROP TABLE wishes;
      ALTER TABLE wishes_new RENAME TO wishes;
    `))();
    db.pragma('foreign_keys = ON');
  }
});

const STATUSES = ['open', 'bought', 'dropped'];
const round = (n) => Math.round(n * 100) / 100;
const money = (v, label = 'Preis') => {
  if (v === '' || v == null) return null;
  const n = typeof v === 'number' ? v : priceOf(v);
  if (n == null || !Number.isFinite(n) || n < 0 || n > 1e7) throw new HttpError(400, `${label} ist ungültig`);
  return round(n);
};
const eur = (n, currency = 'EUR') => Number(n).toLocaleString('de-DE', { style: 'currency', currency: /^[A-Z]{3}$/.test(currency || '') ? currency : 'EUR' });

// "1.299,99 €", "1,299.99", "199.-", 1299 → number
export function priceOf(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 && v < 1e7 ? round(v) : null;
  let s = String(v).slice(0, 40).replace(/[^\d.,]/g, '');
  if (!/\d/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (lastComma >= 0) s = /,\d{1,2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (lastDot >= 0 && (/\.\d{3}$/.test(s) || s.indexOf('.') !== lastDot)) s = s.replace(/\./g, '');
  s = s.replace(/[.,]$/, '');
  const n = Number(s);
  return Number.isFinite(n) && n > 0 && n < 1e7 ? round(n) : null;
}

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', euro: '€', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', ndash: '–', mdash: '—', reg: '®', trade: '™' };
const codePoint = (n) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ');
const clean = (s, max = 300) => String(s ?? '').slice(0, max * 2)
  .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e) => (e[0] === '#' ? codePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m))
  .replace(/\s+/g, ' ').trim().slice(0, max);

function findProduct(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  if (Array.isArray(node)) { for (const n of node.slice(0, 200)) { const r = findProduct(n, depth + 1); if (r) return r; } return null; }
  if (typeIs(node, 'Product', 'ProductGroup', 'IndividualProduct', 'ProductModel', 'Book', 'Vehicle')) return node;
  for (const k of ['@graph', 'mainEntity', 'itemListElement', 'item', 'about']) { const r = findProduct(node[k], depth + 1); if (r) return r; }
  return null;
}
function offerPrice(offers, depth = 0) {
  if (!offers || depth > 4) return null;
  if (Array.isArray(offers)) {
    const prices = offers.slice(0, 50).map((o) => offerPrice(o, depth + 1)).filter(Boolean);
    return prices.sort((a, b) => a.price - b.price)[0] || null;
  }
  const spec = Array.isArray(offers.priceSpecification) ? offers.priceSpecification[0] : offers.priceSpecification;
  const price = priceOf(offers.price ?? offers.lowPrice ?? spec?.price);
  if (price != null) return { price, currency: offers.priceCurrency || spec?.priceCurrency || null };
  return offers.offers ? offerPrice(offers.offers, depth + 1) : null;
}
const firstImage = (img) => {
  const i = Array.isArray(img) ? img[0] : img;
  return typeof i === 'string' ? i : i?.url || i?.contentUrl || null;
};

export function productFromHtml(html, pageUrl) {
  const low = lower(html);
  const meta = metaOf(html, low);
  let product = null;
  for (const block of ldBlocks(html, low)) { product = findProduct(block); if (product) break; }
  let offer = product ? offerPrice(product.offers) || offerPrice(product.hasVariant?.[0]?.offers) : null;
  if (!offer) {
    const p = priceOf(meta['product:price:amount'] || meta['og:price:amount'] || meta.price || meta['twitter:data1']);
    if (p) offer = { price: p, currency: meta['product:price:currency'] || meta['og:price:currency'] || meta.pricecurrency || null };
  }
  if (!offer) {
    const at = low.indexOf('itemprop="price"');
    if (at >= 0) {
      const start = low.lastIndexOf('<', at);
      const end = low.indexOf('>', at);
      const a = end > 0 ? attrs(html.slice(start, end + 1)) : {};
      const after = end > 0 ? html.slice(end + 1, end + 60).split('<')[0] : '';
      const p = priceOf(a.content || after);
      if (p) offer = { price: p, currency: null };
    }
  }
  // Amazon keeps the visible price in an off-screen span
  if (!offer) {
    const at = low.indexOf('class="a-offscreen"');
    if (at >= 0) { const end = low.indexOf('>', at); const p = end > 0 ? priceOf(html.slice(end + 1, end + 40).split('<')[0]) : null; if (p) offer = { price: p, currency: 'EUR' }; }
  }
  let title = clean(product?.name, 200) || clean(meta['og:title'], 200) || clean(meta['twitter:title'], 200);
  if (!title) {
    const t = low.indexOf('<title');
    const s = t >= 0 ? low.indexOf('>', t) : -1;
    const e = s >= 0 ? low.indexOf('</title', s) : -1;
    if (e > s) title = clean(html.slice(s + 1, Math.min(e, s + 600)), 200);
  }
  let image = firstImage(product?.image) || meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || null;
  try { image = image ? new URL(clean(image, 1000), pageUrl).href : null; } catch { image = null; }
  const host = (() => { try { return new URL(pageUrl).hostname.replace(/^www\./, ''); } catch { return null; } })();
  const brand = typeof product?.brand === 'string' ? product.brand : product?.brand?.name;
  return {
    title: title || host || 'Wunsch',
    image: image && /^https?:/.test(image) ? image : null,
    price: offer?.price ?? null,
    currency: /^[A-Z]{3}$/.test(offer?.currency || '') ? offer.currency : 'EUR',
    shop: clean(meta['og:site_name'], 60) || host,
    brand: clean(brand, 60) || null,
    url: pageUrl,
  };
}

async function preview(url) {
  const page = await fetchPage(url, { blocked: 'trag Titel und Preis von Hand ein' });
  return productFromHtml(page.html, page.url);
}

async function localImage(image) {
  if (!image || image.startsWith('/api/images/')) return image;
  try { return await importImage(image); } catch { return /^https:\/\/\S+$/.test(image) ? image.slice(0, 1000) : null; }
}

function recordPrice(id, price, date = isoDay()) {
  if (price == null) return;
  db.prepare('INSERT INTO wish_prices (wish_id, date, price) VALUES (?, ?, ?) ON CONFLICT(wish_id, date) DO UPDATE SET price = excluded.price').run(id, date, price);
}

function rows(where = '', params = []) {
  const list = db.prepare(`SELECT * FROM wishes ${where} ORDER BY status = 'open' DESC, priority, created_at DESC`).all(...params);
  const hist = db.prepare('SELECT date, price FROM wish_prices WHERE wish_id = ? ORDER BY date');
  return list.map((w) => {
    const history = hist.all(w.id);
    const prices = history.map((h) => h.price);
    return {
      ...w, gift: !!w.gift, track: !!w.track,
      history: history.slice(-120),
      first_price: prices[0] ?? null,
      low_price: prices.length ? Math.min(...prices) : null,
      high_price: prices.length ? Math.max(...prices) : null,
      reached: w.target_price != null && w.price != null && w.price <= w.target_price,
    };
  });
}
const one = (id) => {
  const w = rows('WHERE id = ?', [id])[0];
  if (!w) throw new HttpError(404, 'Wunsch nicht gefunden');
  return w;
};

function values(b, prev = null) {
  const v = prev ? { ...prev } : { priority: 2, currency: 'EUR', status: 'open', track: 0, gift: 0 };
  if ('title' in b || !prev) { v.title = text(b.title, 200); if (!v.title) throw new HttpError(400, 'Bitte einen Titel angeben'); }
  if ('url' in b) {
    const u = text(b.url, 1000);
    if (u && !/^https?:\/\/\S+$/i.test(u)) throw new HttpError(400, 'Der Link muss mit http:// oder https:// beginnen');
    v.url = u;
  }
  if ('image' in b) v.image = /^(\/api\/images\/[a-f0-9]{24}\.\w+|https?:\/\/\S+)$/.test(b.image || '') ? String(b.image).slice(0, 1000) : null;
  if ('shop' in b) v.shop = text(b.shop, 80);
  if ('price' in b) v.price = money(b.price);
  if ('currency' in b) v.currency = /^[A-Z]{3}$/.test(b.currency || '') ? b.currency : 'EUR';
  if ('target_price' in b) v.target_price = money(b.target_price, 'Wunschpreis');
  if ('priority' in b) v.priority = [1, 2, 3].includes(Number(b.priority)) ? Number(b.priority) : 2;
  if ('category' in b) v.category = text(b.category, 60);
  if ('note' in b) v.note = text(b.note, 4000);
  if ('gift' in b) v.gift = b.gift ? 1 : 0;
  if ('track' in b) v.track = b.track ? 1 : 0;
  if ('status' in b && STATUSES.includes(b.status) && b.status !== 'bought') v.status = b.status;
  if (!v.url) v.track = 0;
  return v;
}

async function notify(title, message, click) {
  const c = choice();
  const jobs = [];
  if (c.ntfy) jobs.push(sendNtfy('ok', title, message, undefined, { tags: ['moneybag'], click }).catch((e) => console.error('ntfy fehlgeschlagen:', e.message)));
  if (c.email) jobs.push(sendMail(`[Nexus] ${title}`, `${message}\n\nNexus → Wunschliste`).catch((e) => console.error('E-Mail fehlgeschlagen:', e.message)));
  await Promise.all(jobs);
}

// one message per price, again only if it drops further
export async function checkPrice(id, { quiet = false } = {}) {
  const w = db.prepare('SELECT * FROM wishes WHERE id = ?').get(id);
  if (!w?.url) throw new HttpError(400, 'Dieser Wunsch hat keinen Link');
  let p;
  try { p = await preview(w.url); } catch (e) {
    db.prepare('UPDATE wishes SET price_checked_at = ?, price_error = ? WHERE id = ?').run(Date.now(), String(e.message).slice(0, 300), id);
    throw e;
  }
  if (p.price == null) {
    db.prepare('UPDATE wishes SET price_checked_at = ?, price_error = ? WHERE id = ?').run(Date.now(), 'Auf der Seite wurde kein Preis gefunden', id);
    return one(id);
  }
  db.transaction(() => {
    db.prepare('UPDATE wishes SET price = ?, currency = ?, price_checked_at = ?, price_error = NULL, updated_at = ? WHERE id = ?').run(p.price, p.currency, Date.now(), Date.now(), id);
    recordPrice(id, p.price);
  })();
  if (w.target_price != null) {
    if (p.price <= w.target_price && (w.notified_price == null || p.price < w.notified_price) && (quiet || choice().wishPrices)) {
      db.prepare('UPDATE wishes SET notified_price = ? WHERE id = ?').run(p.price, id);
      if (!quiet) {
        notify('Wunschpreis erreicht', `${w.title}: ${eur(p.price, p.currency)} (Wunschpreis ${eur(w.target_price, p.currency)})${w.shop ? ` bei ${w.shop}` : ''}`, `homelab://open/wishlist?wish=${id}`)
          .catch((e) => console.error('Wunschliste: Meldung fehlgeschlagen', e.message));
      }
    } else if (p.price > w.target_price && w.notified_price != null) {
      db.prepare('UPDATE wishes SET notified_price = NULL WHERE id = ?').run(id);
    }
  }
  return one(id);
}

async function watchPrices() {
  const due = db.prepare("SELECT id FROM wishes WHERE status = 'open' AND track = 1 AND url IS NOT NULL AND COALESCE(price_checked_at, 0) < ? ORDER BY COALESCE(price_checked_at, 0) LIMIT 30")
    .all(Date.now() - 20 * 3600 * 1000);
  for (const { id } of due) {
    try { await checkPrice(id); } catch (e) { console.error(`Wunschliste: Preis von #${id} nicht lesbar –`, e.message); }
    await new Promise((r) => setTimeout(r, 4000));
  }
}

export function startWishlist() {
  const run = moduleJob('wishlist', () => watchPrices().catch((e) => console.error('Wunschliste: Preisprüfung', e)), { perUser: true });
  setTimeout(run, 3 * 60 * 1000);
  setInterval(run, 3 * 3600 * 1000);
}

export const wishlistRouter = express.Router();

wishlistRouter.get('/wishlist', (req, res) => {
  const wishes = rows();
  const open = wishes.filter((w) => w.status === 'open');
  let boards = [];
  if (mayWrite('inventory')) boards = db.prepare('SELECT id, name FROM inventory_boards ORDER BY sort, id').all();
  const cats = [...new Set(wishes.map((w) => w.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de'));
  res.json({
    wishes, boards, categories: cats,
    stats: {
      open: open.length,
      total: round(open.reduce((s, w) => s + (w.price || 0), 0)),
      must: round(open.filter((w) => w.priority === 1).reduce((s, w) => s + (w.price || 0), 0)),
      reached: open.filter((w) => w.reached).length,
      bought_year: round(wishes.filter((w) => w.status === 'bought' && String(w.bought_at || '').startsWith(isoDay().slice(0, 4))).reduce((s, w) => s + (w.bought_price || 0), 0)),
    },
  });
});

wishlistRouter.post('/wishlist/preview', ah(async (req, res) => res.json(await preview(req.body?.url))));

wishlistRouter.post('/wishlist', ah(async (req, res) => {
  const v = values(req.body || {});
  v.image = await localImage(v.image);
  if (!('track' in (req.body || {})) && v.url && v.price != null) v.track = 1;
  const now = Date.now();
  const id = db.prepare(`INSERT INTO wishes (title, url, image, shop, price, currency, target_price, priority, category, note, gift, status, track, price_checked_at, created_at, updated_at)
    VALUES (@title, @url, @image, @shop, @price, @currency, @target_price, @priority, @category, @note, @gift, @status, @track, @checked, @now, @now)`)
    .run({ url: null, image: null, shop: null, price: null, target_price: null, category: null, note: null, ...v, checked: v.url && v.price != null ? now : null, now }).lastInsertRowid;
  recordPrice(id, v.price);
  res.json(one(id));
}));

wishlistRouter.put('/wishlist/:id', ah(async (req, res) => {
  const prev = db.prepare('SELECT * FROM wishes WHERE id = ?').get(Number(req.params.id));
  if (!prev) throw new HttpError(404, 'Wunsch nicht gefunden');
  const v = values(req.body || {}, prev);
  if (v.image !== prev.image) v.image = await localImage(v.image);
  if (v.target_price !== prev.target_price) v.notified_price = null;
  db.prepare(`UPDATE wishes SET title = @title, url = @url, image = @image, shop = @shop, price = @price, currency = @currency, target_price = @target_price, priority = @priority,
    category = @category, note = @note, gift = @gift, status = @status, track = @track, notified_price = @notified_price, updated_at = @now WHERE id = @id`).run({ ...v, now: Date.now() });
  if (v.price !== prev.price) recordPrice(prev.id, v.price);
  res.json(one(prev.id));
}));

wishlistRouter.delete('/wishlist/:id', (req, res) => {
  db.prepare('DELETE FROM wishes WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

wishlistRouter.post('/wishlist/:id/check', ah(async (req, res) => res.json(await checkPrice(Number(req.params.id), { quiet: true }))));

wishlistRouter.post('/wishlist/:id/bought', (req, res) => {
  const w = db.prepare('SELECT * FROM wishes WHERE id = ?').get(Number(req.params.id));
  if (!w) throw new HttpError(404, 'Wunsch nicht gefunden');
  if (w.status === 'bought') throw new HttpError(400, 'Schon als gekauft markiert');
  const b = req.body || {};
  const price = money(b.price ?? w.price, 'Kaufpreis');
  const date = isDate(b.date) ? b.date : isoDay();
  const shop = text(b.shop, 80) || w.shop;
  let txId = null;
  let invId = null;
  db.transaction(() => {
    if (b.book) {
      if (!price) throw new HttpError(400, 'Zum Buchen fehlt der Preis');
      txId = bookExpense({ date, amount: price, category: text(b.book.category, 60) || 'Shopping', payee: shop || w.title.slice(0, 120), note: `Wunschliste: ${w.title}`.slice(0, 600) });
    }
    if (b.inventory) {
      if (!mayWrite('inventory')) throw new HttpError(403, 'Dir fehlt das Recht, etwas ins Inventar einzutragen');
      const boardId = Number(b.inventory.board_id);
      if (!db.prepare('SELECT id FROM inventory_boards WHERE id = ?').get(boardId)) throw new HttpError(400, 'Bitte ein Inventar-Board wählen');
      const warranty = b.inventory.warranty_until ? (isDate(b.inventory.warranty_until) ? b.inventory.warranty_until : (() => { throw new HttpError(400, 'Ungültiges Garantiedatum'); })()) : null;
      invId = db.prepare(`INSERT INTO inventory (name, category, purchase_date, price, vendor, warranty_until, location, notes, image, board_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(w.title.slice(0, 200), text(b.inventory.category, 60) || w.category, date, price, shop, warranty, text(b.inventory.location, 120), [w.url, w.note].filter(Boolean).join('\n') || null,
          w.image && w.image.startsWith('/api/images/') ? w.image : null, boardId).lastInsertRowid;
    }
    db.prepare("UPDATE wishes SET status = 'bought', bought_at = ?, bought_price = ?, shop = ?, fin_tx_id = ?, inventory_id = ?, updated_at = ? WHERE id = ?")
      .run(date, price, shop, txId, invId, Date.now(), w.id);
  })();
  res.json(one(w.id));
});

wishlistRouter.post('/wishlist/:id/reopen', (req, res) => {
  const w = db.prepare('SELECT * FROM wishes WHERE id = ?').get(Number(req.params.id));
  if (!w) throw new HttpError(404, 'Wunsch nicht gefunden');
  const undo = req.body?.undo !== false;
  db.transaction(() => {
    if (undo && w.fin_tx_id) db.prepare('DELETE FROM fin_transactions WHERE id = ?').run(w.fin_tx_id);
    if (undo && w.inventory_id && mayWrite('inventory')) db.prepare('DELETE FROM inventory WHERE id = ?').run(w.inventory_id);
    db.prepare("UPDATE wishes SET status = 'open', bought_at = NULL, bought_price = NULL, fin_tx_id = NULL, inventory_id = NULL, updated_at = ? WHERE id = ?").run(Date.now(), w.id);
  })();
  res.json(one(w.id));
});
