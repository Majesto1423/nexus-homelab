import express from 'express';
import { db, getSetting, personalSchema, setSetting } from '../db.js';
import { mayWrite } from '../access.js';
import { HttpError, ah, isDate, isoDay, optAmount, ownKey, text } from '../util.js';
import { importImage } from './files.js';
import { fetchPage } from '../webfetch.js';
import { decodeEntities, ldBlocks, lower, metaOf, stripTags, typeIs } from '../html.js';
import { bookExpense } from './finance.js';
import { moduleOn } from '../modules.js';

// Essen: recipes (with import from recipe sites), a weekly meal plan and shopping lists.
// Shopping lists are rows in shopping_lists, their items live in shopping_items.
// Finishing a shopping trip books it as an expense in Finanzen; "gekocht" adds a meal to the Tagebuch.

personalSchema(() => {
  const newAccount = !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'pantry_staples'").get();
  db.exec(`
  CREATE TABLE IF NOT EXISTS recipes (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    image TEXT,
    servings REAL DEFAULT 1,
    prep_min INTEGER,
    cook_min INTEGER,
    source_url TEXT,
    tags TEXT,
    rating INTEGER DEFAULT 0,
    favorite INTEGER DEFAULT 0,
    steps TEXT,
    notes TEXT,
    prep_note TEXT,
    last_cooked TEXT,
    cook_count INTEGER DEFAULT 0,
    created_at INTEGER,
    updated_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS recipe_ingredients (
    id INTEGER PRIMARY KEY,
    recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    sort INTEGER DEFAULT 0,
    amount REAL,
    unit TEXT,
    name TEXT NOT NULL,
    note TEXT,
    grp TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_recipe_ingredients ON recipe_ingredients(recipe_id, sort);
  CREATE TABLE IF NOT EXISTS meal_plan (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    meal TEXT NOT NULL DEFAULT 'dinner',
    sort INTEGER DEFAULT 0,
    recipe_id INTEGER REFERENCES recipes(id) ON DELETE SET NULL,
    title TEXT,
    servings REAL DEFAULT 1,
    note TEXT,
    cooked_at INTEGER,
    journal_meal_id INTEGER,
    created_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_meal_plan ON meal_plan(date, meal, sort);
  CREATE TABLE IF NOT EXISTS shopping_lists (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT,
    icon TEXT,
    kind TEXT NOT NULL DEFAULT 'shopping',
    sort INTEGER DEFAULT 0,
    archived INTEGER DEFAULT 0,
    created_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS shopping_items (
    id INTEGER PRIMARY KEY,
    list_id INTEGER NOT NULL REFERENCES shopping_lists(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    amount REAL,
    unit TEXT,
    section TEXT,
    note TEXT,
    price REAL,
    recipe_id INTEGER REFERENCES recipes(id) ON DELETE SET NULL,
    checked_at INTEGER,
    sort INTEGER DEFAULT 0,
    created_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_shopping_items ON shopping_items(list_id, checked_at);
  CREATE TABLE IF NOT EXISTS shopping_trips (
    id INTEGER PRIMARY KEY,
    list_id INTEGER,
    date TEXT NOT NULL,
    store TEXT,
    amount REAL,
    items TEXT,
    fin_tx_id INTEGER REFERENCES fin_transactions(id) ON DELETE SET NULL,
    created_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS pantry_staples (
    key TEXT PRIMARY KEY,
    name TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS food_sections (
    key TEXT PRIMARY KEY,
    section TEXT NOT NULL
  );
  `);

  if (!db.prepare("SELECT id FROM shopping_lists LIMIT 1").get()) {
    db.prepare("INSERT INTO shopping_lists (name, color, icon, created_at) VALUES ('Einkaufsliste', '#16a34a', 'cart', ?)").run(Date.now());
  }
  // the Vorrat (best-before tracking) was removed on 2026-12-15 at the user's request
  db.exec('DROP TABLE IF EXISTS pantry_items; DROP TABLE IF EXISTS pantry_log; DROP TABLE IF EXISTS pantry_habits;');
  if (newAccount) { // only then: whoever empties the list wants to see salt and oil on the shopping list
    const ins = db.prepare('INSERT OR IGNORE INTO pantry_staples (key, name) VALUES (?, ?)');
    for (const n of ['Salz', 'Pfeffer', 'Wasser', 'Öl', 'Zucker']) ins.run(n.toLowerCase(), n);
  }
  // recipe stars went from 1–5 whole to 0.5–10 in half steps (2026-11-08): double the old values once.
  // The setting key guards it, never remove it.
  if (getSetting('food').ratingScale !== 10) {
    db.transaction(() => {
      db.prepare('UPDATE recipes SET rating = MIN(10, rating * 2) WHERE rating > 0').run();
      setSetting('food', { ...getSetting('food'), ratingScale: 10 });
    })();
  }
});

// 0 = not rated, otherwise 0.5 to 10 in half steps
const ratingValue = (v) => {
  const r = Math.round(Number(v) * 2) / 2;
  return r >= 0.5 ? Math.min(r, 10) : 0;
};

export const MEALS = { breakfast: 'Frühstück', lunch: 'Mittagessen', dinner: 'Abendessen', snack: 'Snack' };
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const num = (v, { min = 0, max = 1e6, label = 'Zahl' } = {}) => {
  if (v === '' || v == null) return null;
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${label} ist ungültig`);
  return n;
};

// ---------- ingredients: "1 1/2 EL Olivenöl, kalt gepresst" → { amount: 1.5, unit: 'EL', name: 'Olivenöl', note: 'kalt gepresst' } ----------

const UNITS = [
  ['g', ['g', 'gr', 'gramm']], ['kg', ['kg', 'kilo', 'kilogramm']], ['mg', ['mg']], ['ml', ['ml', 'milliliter']], ['l', ['l', 'liter', 'ltr']],
  ['cl', ['cl']], ['dl', ['dl']], ['EL', ['el', 'essl', 'esslöffel', 'eßlöffel']], ['TL', ['tl', 'teel', 'teelöffel']],
  ['Prise', ['prise', 'prisen', 'pr']], ['Msp.', ['msp', 'messerspitze', 'messerspitzen']], ['Pck.', ['pck', 'päckchen', 'packung', 'packungen', 'pkg', 'pack', 'tüte', 'tüten', 'beutel']],
  ['Dose', ['dose', 'dosen', 'ds']], ['Bund', ['bund', 'bd']], ['Stk.', ['stk', 'stück', 'st']], ['Zehe', ['zehe', 'zehen']], ['Scheibe', ['scheibe', 'scheiben']],
  ['Becher', ['becher']], ['Tasse', ['tasse', 'tassen']], ['Glas', ['glas', 'gläser']], ['Würfel', ['würfel']], ['Blatt', ['blatt', 'blätter']],
  ['Zweig', ['zweig', 'zweige']], ['Handvoll', ['handvoll', 'hand voll']], ['Tropfen', ['tropfen']], ['Spritzer', ['spritzer']], ['Schuss', ['schuss']],
  ['Flasche', ['flasche', 'flaschen']], ['Kopf', ['kopf', 'köpfe']], ['Knolle', ['knolle', 'knollen']], ['Stange', ['stange', 'stangen']],
  ['Netz', ['netz']], ['Schale', ['schale', 'schalen']], ['Rolle', ['rolle', 'rollen']], ['Tafel', ['tafel', 'tafeln']], ['Kugel', ['kugel', 'kugeln']],
];
const UNIT_OF = new Map(UNITS.flatMap(([u, alts]) => alts.map((a) => [a, u])));
const FRACTIONS = { '½': 0.5, '⅓': 1 / 3, '⅔': 2 / 3, '¼': 0.25, '¾': 0.75, '⅛': 0.125 };

function parseAmount(s) {
  const t = s.replace(/[½⅓⅔¼¾⅛]/g, (f) => ` ${FRACTIONS[f]}`).trim();
  // ranges "2-3" use the upper value (better too much on the list than too little)
  const range = t.match(/^(\d+(?:[.,]\d+)?)\s*(?:-|–|bis)\s*(\d+(?:[.,]\d+)?)$/);
  if (range) return Number(range[2].replace(',', '.'));
  let total = 0;
  for (const part of t.split(/\s+/)) {
    if (/^\d+\/\d+$/.test(part)) { const [a, b] = part.split('/').map(Number); if (!b) return null; total += a / b; } else if (/^\d*[.,]?\d+$/.test(part)) total += Number(part.replace(',', '.'));
    else return null;
  }
  return total || null;
}

export function parseIngredient(line) {
  let s = String(line || '').slice(0, 500).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const out = { amount: null, unit: null, name: '', note: null };
  // "Milch x2" / "2x Milch"
  let m = s.match(/^(.*\S)\s+[x×]\s*(\d+)$/i) || s.match(/^(\d+)\s*[x×]\s+(.+)$/i);
  if (m) {
    const [count, rest] = /^\d+$/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
    out.amount = Number(count);
    s = rest;
  } else {
    m = s.match(/^((?:\d+\/\d+|\d+(?:[.,]\d+)?|[½⅓⅔¼¾⅛])(?:\s*(?:-|–|bis)\s*\d+(?:[.,]\d+)?|\s+\d+\/\d+|\s*[½⅓⅔¼¾⅛])?)\s*(.*)$/);
    if (m) {
      out.amount = parseAmount(m[1]);
      s = m[2];
    }
  }
  // unit right after the amount ("500g", "2 EL", "1 Pck.")
  const u = s.match(/^([A-Za-zÄÖÜäöüß]+)(?:\/n|\/e|\/en|\(n\)|\(e\)|\(en\))?\.?(?=\s|$)\s*(.*)$/);
  if (u && UNIT_OF.has(u[1].toLowerCase()) && (out.amount !== null || /^(prise|msp|etwas|schuss|spritzer|handvoll)/i.test(u[1])) && u[2]) {
    out.unit = UNIT_OF.get(u[1].toLowerCase());
    s = u[2];
  } else {
    // Chefkoch style "1 TL, gestr. Backpulver": the unit is followed by a comma and the rest is the ingredient
    const c = s.match(/^([A-Za-zÄÖÜäöüß]+)(?:\/n|\/e|\(n\))?\.?,\s*(.+)$/);
    if (c && UNIT_OF.has(c[1].toLowerCase()) && out.amount !== null) {
      out.unit = UNIT_OF.get(c[1].toLowerCase());
      s = c[2];
    }
  }
  s = s.replace(/^(gestr\.?|gestrichene?r?|gehäufte?r?|gut gehäufte?r?|knapp|reichlich)\s+/i, (w) => { out.note = w.trim(); return ''; });
  // "etwas Salz", "n. B. Pfeffer"
  s = s.replace(/^(etwas|evtl\.?|ca\.?|n\.\s?b\.?|nach belieben)\s+/i, (w) => { out.note = w.trim(); return ''; });
  const comma = s.indexOf(',');
  if (comma > 0) {
    out.note = [out.note, s.slice(comma + 1).trim()].filter(Boolean).join(', ') || null;
    s = s.slice(0, comma);
  }
  out.name = s.trim().slice(0, 120);
  if (!out.name) return null;
  if (out.note) out.note = out.note.slice(0, 160);
  return out;
}

// the key two ingredients merge on: lower case, without "(n)" and similar plural hints
// plus a light plural cut on the last word, so "Zwiebel" and "Zwiebeln", "Tomate" and "Tomaten" meet
const stem = (w) => (w === 'eier' ? 'ei' : w.length > 4 && /(ln|rn)$/.test(w) ? w.slice(0, -1) : w.length > 5 && /en$/.test(w) ? w.slice(0, -1) : w.length > 4 && /[^s]s$/.test(w) ? w.slice(0, -1) : w);
export const keyOf = (name) => {
  const words = String(name || '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9äöüß ]/g, ' ').replace(/\s+/g, ' ').trim().split(' ');
  words[words.length - 1] = stem(words[words.length - 1]);
  return words.join(' ');
};

// g/kg and ml/l add up; the result is shown in the bigger unit from 1000 on
const BASE = { g: ['g', 1], kg: ['g', 1000], mg: ['g', 0.001], ml: ['ml', 1], cl: ['ml', 10], dl: ['ml', 100], l: ['ml', 1000] };
export function toBase(amount, unit) {
  const b = BASE[unit];
  return b ? [amount * b[1], b[0]] : [amount, unit || ''];
}
export function fromBase(amount, unit) {
  if (unit === 'g' && amount >= 1000) return [round(amount / 1000, 3), 'kg'];
  if (unit === 'ml' && amount >= 1000) return [round(amount / 1000, 3), 'l'];
  return [round(amount, 2), unit || null];
}

// ---------- supermarket sections ----------

export const SECTIONS = ['Obst & Gemüse', 'Brot & Backwaren', 'Kühlregal', 'Fleisch & Fisch', 'Tiefkühl', 'Trockenwaren', 'Konserven & Gläser', 'Gewürze & Backen', 'Süßes & Snacks', 'Getränke', 'Drogerie & Haushalt', 'Sonstiges'];
const SECTION_WORDS = [
  ['Tiefkühl', 'tiefkühl tk tiefgefroren gefroren rahmspinat pommes eiscreme eis fischstäbchen'],
  ['Drogerie & Haushalt', 'klopapier toilettenpapier küchenrolle taschentuch spülmittel spülmaschin tabs waschmittel weichspüler shampoo duschgel seife zahnpasta zahnbürste deo rasier müllbeutel alufolie frischhaltefolie backpapier schwamm batterie handcreme sonnencreme'],
  ['Gewürze & Backen', 'salz pfeffer paprikapulver currypulver curry kreuzkümmel kümmel zimt muskat oregano gewürz vanille vanillezucker vanillinzucker backpulver natron mehl zucker puderzucker speisestärke stärke kakao schokotropfen gelatine brühwürfel olivenöl rapsöl sonnenblumenöl öl essig'],
  ['Konserven & Gläser', 'passiert passata tomatenmark stückig pizzatomaten dosentomaten kichererbsen kidneybohnen oliven kapern brühe fond kokosmilch apfelmus marmelade konfitüre honig senf ketchup mayo mayonnaise sojasauce sojasoße pesto gewürzgurken'],
  ['Obst & Gemüse', 'apfel äpfel birne banane orange zitrone limette mandarine traube erdbeer himbeer heidelbeer beere kiwi mango ananas melone pfirsich pflaume kirsche avocado tomate gurke paprika zucchini aubergine karotte möhre kartoffel süßkartoffel zwiebel schalotte knoblauch lauch porree sellerie brokkoli blumenkohl kohl rosenkohl wirsing spinat salat eisberg rucola feldsalat champignon pilz radieschen rettich ingwer chili petersilie schnittlauch basilikum koriander dill minze rosmarin thymian frühlingszwiebel fenchel kürbis mais spargel bohne kräuter rote bete kohlrabi pastinake'],
  ['Brot & Backwaren', 'brot brötchen toast baguette croissant brezel laugen wrap tortilla fladenbrot ciabatta knäcke zwieback'],
  ['Fleisch & Fisch', 'hack hackfleisch hähnchen huhn hühn pute rind schwein steak schnitzel wurst salami schinken speck bacon filet lachs thunfisch fisch garnele shrimps gyros bratwurst würstchen kotelett braten gulasch lamm ente chorizo'],
  ['Kühlregal', 'milch butter sahne schmand crème creme fraiche quark joghurt jogurt käse gouda mozzarella feta parmesan frischkäse mascarpone ricotta ei margarine tofu hefe aufschnitt kefir buttermilch skyr halloumi gnocchi blätterteig pizzateig'],
  ['Trockenwaren', 'nudel spaghetti penne fusilli pasta lasagne reis couscous bulgur quinoa linsen haferflocken müsli cornflakes nüsse mandel walnuss cashew erdnuss sesam leinsamen chia rosinen'],
  ['Süßes & Snacks', 'schokolade chips keks kekse gummibär bonbon riegel kuchen cracker popcorn'],
  ['Getränke', 'wasser saft cola limo bier wein sekt kaffee tee mate eistee sprudel'],
].map(([section, words]) => [section, words.split(' ')]);

const UNIT_SECTION = { Dose: 'Konserven & Gläser', Glas: 'Konserven & Gläser', Zehe: 'Obst & Gemüse', Bund: 'Obst & Gemüse', Knolle: 'Obst & Gemüse', Kopf: 'Obst & Gemüse' };
// short words ("ei", "öl", "tee") only count as a whole word, longer ones also at the start or end of a compound
const hits = (part, w) => (w.length <= 3 ? part === w || part === `${w}er` || part === `${w}n` : part.startsWith(w) || part.endsWith(w));
export function sectionOf(name, unit) {
  const key = keyOf(name);
  const learned = db.prepare('SELECT section FROM food_sections WHERE key = ?').get(key);
  if (learned) return learned.section;
  if (UNIT_SECTION[unit]) return UNIT_SECTION[unit];
  const parts = String(name || '').toLowerCase().replace(/\([^)]*\)/g, '').split(/[^a-z0-9äöüß]+/).filter(Boolean);
  for (const [section, words] of SECTION_WORDS) {
    if (words.some((w) => w && parts.some((part) => hits(part, w)))) return section;
  }
  return 'Sonstiges';
}

// ---------- recipes ----------

const json = (v, fallback) => { try { return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
const recipeRow = (r) => (r ? { ...r, tags: json(r.tags, []), steps: json(r.steps, []), favorite: !!r.favorite } : r);
const ingredientsOf = (id) => db.prepare('SELECT id, amount, unit, name, note, grp FROM recipe_ingredients WHERE recipe_id = ? ORDER BY sort, id').all(id);

function recipeValues(b) {
  const title = text(b?.title, 200);
  if (!title) throw new HttpError(400, 'Bitte einen Titel angeben');
  const tags = (Array.isArray(b.tags) ? b.tags : String(b.tags || '').split(','))
    .map((t) => String(t).trim().replace(/^#/, '').slice(0, 30)).filter(Boolean);
  const steps = stepValues(b.steps);
  return {
    title,
    description: text(b.description, 2000),
    image: /^(\/api\/images\/[a-f0-9]{24}\.\w+|https?:\/\/\S+)$/.test(b.image || '') ? b.image : null,
    servings: num(b.servings, { min: 0.25, max: 100, label: 'Portionen' }) || 1,
    prep_min: num(b.prep_min, { max: 10000, label: 'Zubereitungszeit' }),
    cook_min: num(b.cook_min, { max: 10000, label: 'Koch-/Backzeit' }),
    source_url: /^https?:\/\/\S+$/.test(b.source_url || '') ? String(b.source_url).slice(0, 500) : null,
    tags: JSON.stringify([...new Set(tags)].slice(0, 20)),
    rating: ratingValue(b.rating),
    favorite: b.favorite ? 1 : 0,
    steps: JSON.stringify(steps),
    notes: text(b.notes, 10000),
    prep_note: text(b.prep_note, 300),
  };
}

// steps are stored as a list of strings, "## Für den Teig" starts a group (the import writes HowToSections that way).
// A short line of its own ending in ":" ("Für den Teig:") or "# Teig" starts one too, like with the ingredients;
// sentences ("Ca. 10 Min. backen:") are not headings.
// two expressions and trimming by hand: one combined expression took quadratic time on a long line of spaces
const HASH_HEAD = /^#+\s*([^#\s].*)$/;
const COLON_HEAD = /^([^.!?:]{1,60}):$/;
function stepHead(line) {
  const hash = HASH_HEAD.exec(line);
  if (hash) {
    const t = hash[1].trimEnd();
    return (t.endsWith(':') ? t.slice(0, -1) : t).trim();
  }
  return COLON_HEAD.exec(line)?.[1].trim() ?? null;
}
function stepValues(input) {
  const out = [];
  const paras = Array.isArray(input) ? input : String(input || '').split(/\n\s*\n|\r?\n/);
  for (const para of paras) {
    let cur = [];
    const flush = () => { const s = cur.join('\n').trim(); if (s) out.push(s.slice(0, 4000)); cur = []; };
    for (const raw of String(para ?? '').split(/\r?\n/)) {
      const line = raw.trim();
      const head = stepHead(line);
      if (head) { flush(); out.push(`## ${head.slice(0, 60)}`); } else cur.push(line);
    }
    flush();
  }
  return out.slice(0, 80);
}

// ingredients come as rows ({amount, unit, name, note, grp}) or as text lines; "Für die Soße:" starts a group
function ingredientValues(input) {
  const out = [];
  let grp = null;
  const rows = Array.isArray(input) ? input : String(input || '').slice(0, 200000).split(/\r?\n/);
  for (const row of rows.slice(0, 150)) {
    if (typeof row === 'string') {
      const line = row.slice(0, 500).trim();
      if (!line) continue;
      const head = line.endsWith(':') && line.slice(0, -1).replace(/^#+/, '').trim();
      if (head) { grp = head.slice(0, 60); continue; }
      const p = parseIngredient(line);
      if (p) out.push({ ...p, grp });
    } else if (row && text(row.name, 120)) {
      out.push({
        amount: num(row.amount, { max: 1e6, label: 'Menge' }), unit: text(row.unit, 20), name: text(row.name, 120), note: text(row.note, 160), grp: text(row.grp, 60),
      });
    }
  }
  return out;
}

async function localImage(image) {
  if (!image || image.startsWith('/api/images/')) return image;
  try { return await importImage(image); } catch { return null; }
}

function saveIngredients(id, list) {
  db.prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?').run(id);
  const ins = db.prepare('INSERT INTO recipe_ingredients (recipe_id, sort, amount, unit, name, note, grp) VALUES (?, ?, ?, ?, ?, ?, ?)');
  list.forEach((i, n) => ins.run(id, n, i.amount, i.unit, i.name, i.note, i.grp));
}

export function recipeFull(id) {
  const r = recipeRow(db.prepare('SELECT * FROM recipes WHERE id = ?').get(id));
  if (!r) return null;
  const planned = db.prepare('SELECT date, meal FROM meal_plan WHERE recipe_id = ? AND date >= ? ORDER BY date LIMIT 5').all(id, isoDay());
  return { ...r, ingredients: ingredientsOf(id), planned };
}

// ---------- import from recipe websites (schema.org/Recipe in JSON-LD) ----------

const decode = (s, max = 20000) => decodeEntities(stripTags(String(s ?? '').slice(0, max), ' ')).replace(/\s+/g, ' ').trim();
const minutes = (iso) => {
  const m = String(iso || '').slice(0, 60).match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/i);
  if (!m) return null;
  const v = (Number(m[1]) || 0) * 1440 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0);
  return v || null;
};

function findRecipe(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return null;
  if (Array.isArray(node)) { for (const n of node) { const r = findRecipe(n, depth + 1); if (r) return r; } return null; }
  if (typeIs(node, 'Recipe')) return node;
  for (const k of ['@graph', 'mainEntity', 'itemListElement']) { const r = findRecipe(node[k], depth + 1); if (r) return r; }
  return null;
}

const MAX_STEPS = 80;
function stepsOf(ins, out = [], depth = 0) {
  if (!ins || depth > 8 || out.length >= MAX_STEPS) return out;
  if (typeof ins === 'string') {
    out.push(...ins.slice(0, 100000).replace(/<(?=(?:br|\/p|\/li|\/div)\b)/gi, '\n<').split(/\r?\n/).map((l) => decode(l)).filter(Boolean));
    return out;
  }
  if (Array.isArray(ins)) { for (const i of ins) { if (out.length >= MAX_STEPS) break; stepsOf(i, out, depth + 1); } return out; }
  if (ins['@type'] === 'HowToSection' || ins.itemListElement) {
    if (ins.name && !/^(zubereitung|anleitung|instructions?|directions?|method)$/i.test(decode(ins.name))) out.push(`## ${decode(ins.name)}`);
    return stepsOf(ins.itemListElement, out, depth + 1);
  }
  if (ins.text || ins.name) out.push(decode(ins.text || ins.name));
  return out;
}

export function recipeFromHtml(html, url) {
  const low = lower(html);
  let r = null;
  for (const block of ldBlocks(html, low)) { r = findRecipe(block); if (r) break; }
  if (!r) throw new HttpError(422, 'Auf der Seite wurde kein Rezept gefunden. Viele Seiten liefern ihre Rezepte maschinenlesbar mit; diese leider nicht – leg es von Hand an.');
  let image = Array.isArray(r.image) ? r.image[0] : r.image;
  image = typeof image === 'string' ? image : image?.url || image?.contentUrl || null;
  // some sites only reference the image by @id; the page preview image is a good fallback
  if (!image || !/^https?:/.test(image)) image = metaOf(html, low)['og:image'] || null;
  const yieldText = Array.isArray(r.recipeYield) ? r.recipeYield.find((y) => /\d/.test(String(y))) ?? r.recipeYield[0] : r.recipeYield;
  const servings = Number(String(yieldText ?? '').slice(0, 100).match(/\d+(?:[.,]\d+)?/)?.[0]?.replace(',', '.')) || 1;
  const tags = [
    ...String(Array.isArray(r.keywords) ? r.keywords.slice(0, 50).join(',') : r.keywords || '').slice(0, 3000).split(','),
    ...[r.recipeCategory, r.recipeCuisine].flat().slice(0, 50),
  ].map((t) => decode(t)).filter((t) => t && t.length <= 30);
  const total = minutes(r.totalTime);
  const prep = minutes(r.prepTime);
  const cook = minutes(r.cookTime) ?? (total && prep ? total - prep : null);
  const ingredients = (Array.isArray(r.recipeIngredient) ? r.recipeIngredient : Array.isArray(r.ingredients) ? r.ingredients : []).slice(0, 200)
    .map((i) => parseIngredient(decode(i))).filter(Boolean);
  return {
    title: decode(r.name).slice(0, 200) || 'Rezept',
    description: decode(r.description).slice(0, 2000) || null,
    image: image ? decode(image, 2000) : null,
    servings,
    prep_min: prep ?? (total && !cook ? total : null),
    cook_min: cook,
    source_url: url,
    tags: [...new Set(tags.map((t) => t.toLowerCase()))].slice(0, 8),
    steps: stepsOf(r.recipeInstructions).slice(0, MAX_STEPS),
    ingredients,
  };
}

// ---------- shopping ----------

const shoppingList = (id) => db.prepare("SELECT * FROM shopping_lists WHERE id = ?").get(Number(id));
const itemsOf = (listId) => db.prepare(`SELECT i.*, r.title AS recipe_title FROM shopping_items i LEFT JOIN recipes r ON r.id = i.recipe_id
  WHERE i.list_id = ? ORDER BY i.checked_at IS NOT NULL, i.checked_at DESC, i.sort, i.id`).all(listId);

// adds to an open item with the same name and compatible unit, else creates one
function addItem(listId, it) {
  const key = keyOf(it.name);
  const open = db.prepare('SELECT * FROM shopping_items WHERE list_id = ? AND checked_at IS NULL').all(listId).filter((x) => keyOf(x.name) === key);
  if (it.amount != null) {
    const [a, base] = toBase(it.amount, it.unit);
    const same = open.find((x) => x.amount != null && toBase(x.amount, x.unit)[1] === base);
    if (same) {
      const [sum, unit] = fromBase(toBase(same.amount, same.unit)[0] + a, base);
      db.prepare('UPDATE shopping_items SET amount = ?, unit = ?, note = COALESCE(note, ?) WHERE id = ?').run(sum, unit, it.note || null, same.id);
      return same.id;
    }
  } else if (open.some((x) => x.amount == null)) {
    return open.find((x) => x.amount == null).id;
  }
  const sort = (db.prepare('SELECT MAX(sort) AS m FROM shopping_items WHERE list_id = ?').get(listId).m ?? -1) + 1;
  const [amount, unit] = it.amount != null ? fromBase(...toBase(it.amount, it.unit)) : [null, it.unit || null];
  const { lastInsertRowid } = db.prepare(`INSERT INTO shopping_items (list_id, name, amount, unit, section, note, price, recipe_id, sort, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(listId, it.name, amount, unit, it.section || sectionOf(it.name, it.unit), it.note || null, it.price ?? null, it.recipe_id || null, sort, Date.now());
  return lastInsertRowid;
}

// what to buy: spoonfuls and pinches are not bought by amount; pieces, tins and packs are bought whole;
// grams and millilitres round up to a sensible step
const NO_AMOUNT = new Set(['EL', 'TL', 'Prise', 'Msp.', 'Tropfen', 'Spritzer', 'Schuss', 'Handvoll', 'Blatt', 'Zweig', 'Tasse']);
export function shoppingAmount(amount, unit) {
  if (amount == null) return { amount: null, unit: NO_AMOUNT.has(unit) ? null : unit };
  if (NO_AMOUNT.has(unit)) return { amount: null, unit: null };
  if (unit === 'g' || unit === 'ml') {
    const step = amount >= 500 ? 50 : amount >= 100 ? 25 : amount >= 20 ? 10 : 5;
    return { amount: Math.ceil(amount / step - 1e-9) * step, unit };
  }
  if (unit === 'kg' || unit === 'l') return { amount: Math.ceil(amount * 10 - 1e-9) / 10, unit };
  return { amount: Math.ceil(amount - 1e-9), unit };
}

// everything the planned meals between from and to need, scaled to the planned servings
export function planIngredients(from, to) {
  const staples = new Set(db.prepare('SELECT key FROM pantry_staples').all().map((s) => s.key));
  const entries = db.prepare('SELECT p.*, r.title AS recipe_title, r.servings AS base FROM meal_plan p JOIN recipes r ON r.id = p.recipe_id WHERE p.date >= ? AND p.date <= ? AND p.cooked_at IS NULL ORDER BY p.date').all(from, to);
  const sum = new Map();
  for (const e of entries) {
    const factor = (e.servings || 1) / (e.base || 1);
    for (const i of ingredientsOf(e.recipe_id)) {
      const key = keyOf(i.name);
      const [a, base] = i.amount != null ? toBase(i.amount * factor, i.unit) : [null, i.unit || ''];
      const k = `${key}|${i.amount != null ? base : '-'}`;
      const cur = sum.get(k) || { key, name: i.name, amount: null, base, unit: i.unit, recipes: [], recipe_ids: [], staple: staples.has(key) };
      if (a != null) cur.amount = (cur.amount || 0) + a;
      if (!cur.recipes.includes(e.recipe_title)) { cur.recipes.push(e.recipe_title); cur.recipe_ids.push(e.recipe_id); }
      sum.set(k, cur);
    }
  }
  return [...sum.values()].map((x) => {
    let [amount, unit] = x.amount != null ? fromBase(x.amount, x.base) : [null, x.unit || null];
    ({ amount, unit } = shoppingAmount(amount, unit));
    return {
      key: x.key, name: x.name, amount, unit, recipes: x.recipes, recipe_id: x.recipe_ids.length === 1 ? x.recipe_ids[0] : null, staple: x.staple, section: sectionOf(x.name, x.unit),
    };
  }).sort((a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section) || a.name.localeCompare(b.name, 'de'));
}

// ---------- router ----------

export const foodRouter = express.Router();

foodRouter.get('/food/meta', (req, res) => {
  const lists = db.prepare(`SELECT l.id, l.name, l.color, (SELECT COUNT(*) FROM shopping_items i WHERE i.list_id = l.id AND i.checked_at IS NULL) AS open
    FROM shopping_lists l WHERE l.archived = 0 ORDER BY l.sort, l.id`).all();
  const tags = new Map();
  for (const r of db.prepare('SELECT tags FROM recipes').all()) for (const t of json(r.tags, [])) tags.set(t, (tags.get(t) || 0) + 1);
  res.json({
    meals: MEALS, sections: SECTIONS, lists,
    tags: [...tags.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t),
    staples: db.prepare('SELECT name FROM pantry_staples ORDER BY name COLLATE NOCASE').all().map((s) => s.name),
  });
});

foodRouter.post('/food/lists', (req, res) => {
  const name = text(req.body?.name, 60);
  if (!name) throw new HttpError(400, 'Bitte einen Namen angeben');
  const sort = (db.prepare('SELECT MAX(sort) AS m FROM shopping_lists').get().m ?? -1) + 1;
  const { lastInsertRowid } = db.prepare("INSERT INTO shopping_lists (name, color, icon, kind, sort, created_at) VALUES (?, '#0891b2', 'cart', 'shopping', ?, ?)").run(name, sort, Date.now());
  res.json({ id: lastInsertRowid, name });
});

foodRouter.get('/food/recipes', (req, res) => {
  const rows = db.prepare(`SELECT r.id, r.title, r.image, r.servings, r.prep_min, r.cook_min, r.tags, r.rating, r.favorite, r.last_cooked, r.cook_count, r.description, r.prep_note, r.updated_at,
      (SELECT COUNT(*) FROM recipe_ingredients i WHERE i.recipe_id = r.id) AS ingredients,
      (SELECT GROUP_CONCAT(name, ' ') FROM recipe_ingredients i WHERE i.recipe_id = r.id) AS ingredient_text
    FROM recipes r ORDER BY r.title COLLATE NOCASE`).all();
  res.json(rows.map((r) => ({ ...r, tags: json(r.tags, []), favorite: !!r.favorite })));
});

foodRouter.get('/food/recipes/:id', (req, res) => {
  const r = recipeFull(Number(req.params.id));
  if (!r) throw new HttpError(404, 'Rezept nicht gefunden');
  res.json(r);
});

foodRouter.post('/food/recipes', ah(async (req, res) => {
  const v = recipeValues(req.body);
  v.image = await localImage(v.image);
  const ings = ingredientValues(req.body.ingredients);
  const now = Date.now();
  const id = db.transaction(() => {
    const { lastInsertRowid } = db.prepare(`INSERT INTO recipes (title, description, image, servings, prep_min, cook_min, source_url, tags, rating, favorite, steps, notes, prep_note, created_at, updated_at)
      VALUES (@title, @description, @image, @servings, @prep_min, @cook_min, @source_url, @tags, @rating, @favorite, @steps, @notes, @prep_note, @now, @now)`).run({ ...v, now });
    saveIngredients(lastInsertRowid, ings);
    return lastInsertRowid;
  })();
  res.json(recipeFull(id));
}));

foodRouter.put('/food/recipes/:id', ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT id FROM recipes WHERE id = ?').get(id)) throw new HttpError(404, 'Rezept nicht gefunden');
  const v = recipeValues(req.body);
  v.image = await localImage(v.image);
  db.transaction(() => {
    db.prepare(`UPDATE recipes SET title = @title, description = @description, image = @image, servings = @servings, prep_min = @prep_min, cook_min = @cook_min,
      source_url = @source_url, tags = @tags, rating = @rating, favorite = @favorite, steps = @steps, notes = @notes, prep_note = @prep_note, updated_at = @now WHERE id = @id`).run({ ...v, now: Date.now(), id });
    if ('ingredients' in req.body) saveIngredients(id, ingredientValues(req.body.ingredients));
  })();
  res.json(recipeFull(id));
}));

// small changes from the recipe page (favourite, stars) without sending the whole recipe
foodRouter.patch('/food/recipes/:id', (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  if ('favorite' in b) db.prepare('UPDATE recipes SET favorite = ? WHERE id = ?').run(b.favorite ? 1 : 0, id);
  if ('rating' in b) db.prepare('UPDATE recipes SET rating = ? WHERE id = ?').run(ratingValue(b.rating), id);
  const r = recipeFull(id);
  if (!r) throw new HttpError(404, 'Rezept nicht gefunden');
  res.json(r);
});

foodRouter.delete('/food/recipes/:id', (req, res) => {
  db.prepare('DELETE FROM recipes WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// parses a recipe page without saving; the editor shows the result for review
foodRouter.post('/food/recipes/import', ah(async (req, res) => {
  const { html, url } = await fetchPage(req.body?.url, { maxBytes: 5 * 1024 * 1024, blocked: 'leg das Rezept von Hand an' });
  res.json(recipeFromHtml(html, url));
}));

// ingredient lines → rows, for the live preview in the editor and the shopping list input
foodRouter.post('/food/parse', (req, res) => {
  const lines = Array.isArray(req.body?.lines) ? req.body.lines.slice(0, 150) : [];
  res.json(lines.map((l) => { const p = parseIngredient(l); return p ? { ...p, section: sectionOf(p.name) } : null; }));
});

// ideas: favourites first, then what was not cooked for a long time
foodRouter.get('/food/suggest', (req, res) => {
  const tag = String(req.query.tag || '');
  const planned = new Set(db.prepare('SELECT recipe_id FROM meal_plan WHERE recipe_id IS NOT NULL AND date >= ? AND date <= ?').all(isoDay(), isoDay(new Date(Date.now() + 7 * 864e5))).map((p) => p.recipe_id));
  const rows = db.prepare('SELECT id, title, image, tags, favorite, rating, last_cooked, cook_count, prep_min, cook_min FROM recipes').all()
    .map((r) => ({ ...r, tags: json(r.tags, []), favorite: !!r.favorite }))
    .filter((r) => !planned.has(r.id) && (!tag || r.tags.includes(tag)));
  const today = Date.parse(isoDay());
  const score = (r) => (r.favorite ? 30 : 0) + r.rating * 2 + Math.min(60, r.last_cooked ? (today - Date.parse(r.last_cooked)) / 864e5 : 45) + Math.random() * 12;
  res.json(rows.map((r) => ({ ...r, score: score(r) })).sort((a, b) => b.score - a.score).slice(0, 8));
});

// ---------- meal plan ----------

const planRows = (from, to) => db.prepare(`SELECT p.*, r.title AS recipe_title, r.image, r.prep_min, r.cook_min, r.prep_note, r.servings AS recipe_servings
  FROM meal_plan p LEFT JOIN recipes r ON r.id = p.recipe_id WHERE p.date >= ? AND p.date <= ? ORDER BY p.date, p.meal, p.sort, p.id`).all(from, to)
  .map((p) => ({ ...p, cooked: !!p.cooked_at, label: p.recipe_title || p.title || 'Ohne Titel' }));

function planValues(b, prev = {}) {
  const v = { ...prev };
  if ('date' in b || !prev.date) { if (!isDate(b.date)) throw new HttpError(400, 'Ungültiges Datum'); v.date = b.date; }
  if ('meal' in b || !prev.meal) v.meal = ownKey(MEALS, b.meal) ? b.meal : prev.meal || 'dinner';
  if ('recipe_id' in b) {
    v.recipe_id = Number(b.recipe_id) || null;
    if (v.recipe_id && !db.prepare('SELECT id FROM recipes WHERE id = ?').get(v.recipe_id)) throw new HttpError(400, 'Das Rezept gibt es nicht');
  }
  if ('title' in b) v.title = text(b.title, 200);
  if (!v.recipe_id && !v.title) throw new HttpError(400, 'Bitte ein Rezept wählen oder einen Titel angeben');
  if ('servings' in b || prev.servings == null) v.servings = num(b.servings, { min: 0.25, max: 100, label: 'Portionen' }) || 1;
  if ('note' in b) v.note = text(b.note, 500);
  return v;
}

foodRouter.get('/food/plan', (req, res) => {
  const from = isDate(req.query.from) ? req.query.from : isoDay();
  const to = isDate(req.query.to) ? req.query.to : from;
  res.json(planRows(from, to));
});

foodRouter.post('/food/plan', (req, res) => {
  const v = planValues(req.body || {});
  v.sort = (db.prepare('SELECT MAX(sort) AS m FROM meal_plan WHERE date = ? AND meal = ?').get(v.date, v.meal).m ?? -1) + 1;
  const { lastInsertRowid } = db.prepare('INSERT INTO meal_plan (date, meal, sort, recipe_id, title, servings, note, created_at) VALUES (@date, @meal, @sort, @recipe_id, @title, @servings, @note, @now)')
    .run({ recipe_id: null, title: null, note: null, ...v, now: Date.now() });
  res.json(planRows(v.date, v.date).find((p) => p.id === lastInsertRowid));
});

foodRouter.put('/food/plan/:id', (req, res) => {
  const prev = db.prepare('SELECT * FROM meal_plan WHERE id = ?').get(Number(req.params.id));
  if (!prev) throw new HttpError(404, 'Eintrag nicht gefunden');
  const v = planValues(req.body || {}, prev);
  if (v.date !== prev.date || v.meal !== prev.meal) v.sort = (db.prepare('SELECT MAX(sort) AS m FROM meal_plan WHERE date = ? AND meal = ?').get(v.date, v.meal).m ?? -1) + 1;
  db.prepare('UPDATE meal_plan SET date = @date, meal = @meal, sort = @sort, recipe_id = @recipe_id, title = @title, servings = @servings, note = @note WHERE id = @id').run(v);
  res.json(planRows(v.date, v.date).find((p) => p.id === prev.id));
});

foodRouter.delete('/food/plan/:id', (req, res) => {
  db.prepare('DELETE FROM meal_plan WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// cooked: counts for the recipe and (optionally) becomes a meal in the Tagebuch; undo takes both back
foodRouter.post('/food/plan/:id/cooked', (req, res) => {
  const p = db.prepare('SELECT * FROM meal_plan WHERE id = ?').get(Number(req.params.id));
  if (!p) throw new HttpError(404, 'Eintrag nicht gefunden');
  const cooked = req.body?.cooked !== false;
  db.transaction(() => {
    if (cooked && !p.cooked_at) {
      let mealId = null;
      if (req.body?.journal !== false && moduleOn('journal') && mayWrite('journal')) {
        try {
          const title = p.recipe_id ? db.prepare('SELECT title FROM recipes WHERE id = ?').get(p.recipe_id)?.title : p.title;
          const sort = (db.prepare('SELECT MAX(sort) AS m FROM journal_meals WHERE date = ?').get(p.date).m ?? -1) + 1;
          mealId = db.prepare("INSERT INTO journal_meals (date, sort, meal, title, source, created_at) VALUES (?, ?, ?, ?, 'home', ?)")
            .run(p.date, sort, p.meal === 'snack' ? 'snack' : p.meal, title || p.title, Date.now()).lastInsertRowid;
        } catch (e) { if (!/no such table/.test(e.message)) throw e; }
      }
      db.prepare('UPDATE meal_plan SET cooked_at = ?, journal_meal_id = ? WHERE id = ?').run(Date.now(), mealId, p.id);
      if (p.recipe_id) {
        db.prepare('UPDATE recipes SET cook_count = cook_count + 1, last_cooked = MAX(COALESCE(last_cooked, \'\'), ?) WHERE id = ?').run(p.date, p.recipe_id);
      }
    } else if (!cooked && p.cooked_at) {
      if (p.journal_meal_id) {
        // only remove the diary meal while it is still unbooked, so nothing in Finanzen goes missing
        try { db.prepare('DELETE FROM journal_meals WHERE id = ? AND fin_tx_id IS NULL').run(p.journal_meal_id); } catch {}
      }
      db.prepare('UPDATE meal_plan SET cooked_at = NULL, journal_meal_id = NULL WHERE id = ?').run(p.id);
      if (p.recipe_id) {
        const last = db.prepare('SELECT MAX(date) AS d FROM meal_plan WHERE recipe_id = ? AND cooked_at IS NOT NULL').get(p.recipe_id).d;
        db.prepare('UPDATE recipes SET cook_count = MAX(cook_count - 1, 0), last_cooked = ? WHERE id = ?').run(last, p.recipe_id);
      }
    }
  })();
  res.json(planRows(p.date, p.date).find((x) => x.id === p.id));
});

foodRouter.get('/food/plan/ingredients', (req, res) => {
  const from = isDate(req.query.from) ? req.query.from : isoDay();
  const to = isDate(req.query.to) ? req.query.to : from;
  const listId = Number(req.query.list) || db.prepare("SELECT id FROM shopping_lists ORDER BY sort, id LIMIT 1").get()?.id;
  const onList = new Set(listId ? db.prepare('SELECT name FROM shopping_items WHERE list_id = ? AND checked_at IS NULL').all(listId).map((i) => keyOf(i.name)) : []);
  res.json(planIngredients(from, to).map((i) => ({ ...i, on_list: onList.has(i.key) })));
});

// ---------- shopping lists ----------

foodRouter.get('/food/lists/:id/items', (req, res) => {
  const list = shoppingList(req.params.id);
  if (!list) throw new HttpError(404, 'Liste nicht gefunden');
  res.json({ list, items: itemsOf(list.id), sections: SECTIONS });
});

// { text: "2 kg Kartoffeln" } or { items: [{ name, amount, unit, ... }] }
foodRouter.post('/food/lists/:id/items', (req, res) => {
  const list = shoppingList(req.params.id);
  if (!list) throw new HttpError(404, 'Liste nicht gefunden');
  const b = req.body || {};
  const rows = Array.isArray(b.items) ? b.items : String(b.text || '').split(/\r?\n|;/).map((l) => parseIngredient(l)).filter(Boolean);
  if (!rows.length) throw new HttpError(400, 'Bitte einen Artikel angeben');
  db.transaction(() => {
    for (const r of rows.slice(0, 200)) {
      const name = text(r.name, 120);
      if (!name) continue;
      let amount = num(r.amount, { max: 1e6, label: 'Menge' });
      let unit = text(r.unit, 20);
      // straight from a recipe: buy whole pieces and drop spoonfuls
      if (r.recipe_id) ({ amount, unit } = shoppingAmount(amount, unit));
      addItem(list.id, {
        name, amount, unit, note: text(r.note, 160),
        section: SECTIONS.includes(r.section) ? r.section : null, recipe_id: Number(r.recipe_id) || null, price: optAmount(r.price, 'Preis', 100000),
      });
    }
  })();
  res.json({ list, items: itemsOf(list.id) });
});

foodRouter.put('/food/items/:id', (req, res) => {
  const it = db.prepare('SELECT * FROM shopping_items WHERE id = ?').get(Number(req.params.id));
  if (!it) throw new HttpError(404, 'Artikel nicht gefunden');
  const b = req.body || {};
  const v = { ...it };
  if ('name' in b) { v.name = text(b.name, 120); if (!v.name) throw new HttpError(400, 'Bitte einen Namen angeben'); }
  if ('amount' in b) v.amount = num(b.amount, { max: 1e6, label: 'Menge' });
  if ('unit' in b) v.unit = text(b.unit, 20);
  if ('note' in b) v.note = text(b.note, 160);
  if ('price' in b) v.price = optAmount(b.price, 'Preis', 100000);
  if ('section' in b && SECTIONS.includes(b.section)) {
    v.section = b.section;
    // remember the correction for next time
    db.prepare('INSERT INTO food_sections (key, section) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET section = excluded.section').run(keyOf(v.name), b.section);
  }
  if ('checked' in b) v.checked_at = b.checked ? it.checked_at || Date.now() : null;
  db.prepare('UPDATE shopping_items SET name = @name, amount = @amount, unit = @unit, note = @note, price = @price, section = @section, checked_at = @checked_at WHERE id = @id').run(v);
  res.json({ items: itemsOf(it.list_id) });
});

foodRouter.delete('/food/items/:id', (req, res) => {
  const it = db.prepare('SELECT list_id FROM shopping_items WHERE id = ?').get(Number(req.params.id));
  db.prepare('DELETE FROM shopping_items WHERE id = ?').run(Number(req.params.id));
  res.json({ items: it ? itemsOf(it.list_id) : [] });
});

foodRouter.post('/food/lists/:id/clear', (req, res) => {
  const list = shoppingList(req.params.id);
  if (!list) throw new HttpError(404, 'Liste nicht gefunden');
  db.prepare(req.body?.all ? 'DELETE FROM shopping_items WHERE list_id = ?' : 'DELETE FROM shopping_items WHERE list_id = ? AND checked_at IS NOT NULL').run(list.id);
  res.json({ list, items: itemsOf(list.id) });
});

// finishing a trip: the checked items leave the list; with an amount it becomes an expense in Finanzen (unless book is false)
foodRouter.post('/food/lists/:id/checkout', (req, res) => {
  const list = shoppingList(req.params.id);
  if (!list) throw new HttpError(404, 'Liste nicht gefunden');
  const b = req.body || {};
  const checked = db.prepare('SELECT * FROM shopping_items WHERE list_id = ? AND checked_at IS NOT NULL ORDER BY section, name').all(list.id);
  const amount = optAmount(b.amount, 'Betrag', 100000);
  const date = isDate(b.date) ? b.date : isoDay();
  const store = text(b.store, 120);
  if (!checked.length && !amount) throw new HttpError(400, 'Nichts abgehakt und kein Betrag – es gibt nichts abzuschließen');
  // the browser still sees ticked articles: its first try did arrive, only the answer got lost, or someone else was faster
  if (!checked.length && b.count > 0) throw new HttpError(409, 'Dieser Einkauf ist schon abgeschlossen. Auf der Liste ist nichts mehr abgehakt.');
  let txId = null;
  db.transaction(() => {
    if (amount && b.book !== false && mayWrite('finance')) {
      const names = checked.map((i) => i.name);
      const note = `Einkauf · ${checked.length} ${checked.length === 1 ? 'Artikel' : 'Artikel'}${names.length ? `: ${names.slice(0, 12).join(', ')}${names.length > 12 ? ' …' : ''}` : ''}`.slice(0, 600);
      txId = bookExpense({ date, amount, category: text(b.category, 60) || 'Lebensmittel', payee: store || list.name, note });
    }
    db.prepare('INSERT INTO shopping_trips (list_id, date, store, amount, items, fin_tx_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(list.id, date, store, amount || null, JSON.stringify(checked.map((i) => ({ name: i.name, amount: i.amount, unit: i.unit, price: i.price }))), txId, Date.now());
    db.prepare('DELETE FROM shopping_items WHERE list_id = ? AND checked_at IS NOT NULL').run(list.id);
  })();
  res.json({ list, items: itemsOf(list.id), booked: !!txId, tx_id: txId });
});

foodRouter.get('/food/trips', (req, res) => {
  const rows = db.prepare('SELECT t.*, l.name AS list_name FROM shopping_trips t LEFT JOIN shopping_lists l ON l.id = t.list_id ORDER BY t.date DESC, t.id DESC LIMIT 60').all();
  res.json(rows.map((t) => ({ ...t, items: json(t.items, []) })));
});

// often bought, for one-tap re-adding: names from past trips not on the list right now
foodRouter.get('/food/lists/:id/frequent', (req, res) => {
  const count = new Map();
  for (const t of db.prepare('SELECT items FROM shopping_trips ORDER BY id DESC LIMIT 40').all()) {
    for (const i of json(t.items, [])) { const k = keyOf(i.name); const c = count.get(k) || { name: i.name, n: 0 }; c.n++; count.set(k, c); }
  }
  const onList = new Set(db.prepare('SELECT name FROM shopping_items WHERE list_id = ? AND checked_at IS NULL').all(Number(req.params.id)).map((i) => keyOf(i.name)));
  res.json([...count.entries()].filter(([k, c]) => !onList.has(k) && c.n >= 2).sort((a, b) => b[1].n - a[1].n).slice(0, 14).map(([, c]) => c.name));
});

foodRouter.put('/food/staples', (req, res) => {
  const names = (Array.isArray(req.body?.names) ? req.body.names : []).map((n) => text(n, 60)).filter(Boolean).slice(0, 200);
  db.transaction(() => {
    db.prepare('DELETE FROM pantry_staples').run();
    const ins = db.prepare('INSERT OR IGNORE INTO pantry_staples (key, name) VALUES (?, ?)');
    for (const n of names) ins.run(keyOf(n), n);
  })();
  res.json(db.prepare('SELECT name FROM pantry_staples ORDER BY name COLLATE NOCASE').all().map((s) => s.name));
});
