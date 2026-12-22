// Reading web pages and the HTML of the editor. Everything here walks through the text once: a regular expression like
// /<[^>]+>/ or /<meta[^>]+content=/ looks at the same text again and again when a tag is never closed, and a prepared
// page of 100 KB could then block the whole portal for minutes.

// lower case without changing the length ("İ".toLowerCase() has two characters), so positions fit the original
export const lower = (s) => {
  const low = s.toLowerCase();
  return low.length === s.length ? low : s.replace(/[A-Z]+/g, (m) => m.toLowerCase()); // ten times slower, only for that letter
};

/** the text without its tags; an unfinished tag at the end stays */
export function stripTags(html, by = '') {
  const s = String(html ?? '');
  let out = '';
  let i = 0;
  for (;;) {
    const start = s.indexOf('<', i);
    const end = start < 0 ? -1 : s.indexOf('>', start + 1);
    if (end < 0) return out + s.slice(i);
    out += s.slice(i, start) + by;
    i = end + 1;
  }
}

const NAMED = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', ' '], ['shy', '']]);
// a broken entity like "&#99999999;" would make String.fromCodePoint throw
const codePoint = (n) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ');

/** &amp; &lt; &#39; &#x27; … decoded in one pass, so "&amp;lt;" becomes "&lt;" and not "<" */
export const decodeEntities = (s) => String(s ?? '').replace(/&(#\d{1,8}|#x[0-9a-f]{1,8}|[a-z]{2,8});/gi, (m, e) => {
  if (e[0] === '#') return codePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return NAMED.get(e.toLowerCase()) ?? m;
});

/** without <name>…</name> and what is in between */
export function dropElements(html, name) {
  const s = String(html ?? '');
  const low = lower(s);
  let out = '';
  let i = 0;
  for (;;) {
    const start = low.indexOf(`<${name}`, i);
    const end = start < 0 ? -1 : low.indexOf(`</${name}>`, start);
    if (end < 0) return out + s.slice(i);
    out += `${s.slice(i, start)} `;
    i = end + name.length + 3;
  }
}

// the end of a block becomes a space, so that two paragraphs do not grow together; „Nex<b>us</b>“ stays one word
const BLOCK_END = /<(?=(?:br|\/(?:p|li|h\d|blockquote|pre|div|t[dh]))\b)/gi;
/** what a document or a diary day says, in one line. Lists and the search do this with every entry, so it has to be fast. */
export const plainText = (html) => decodeEntities(stripTags(dropElements(dropElements(html, 'style'), 'script').replace(BLOCK_END, ' <')))
  // nearly every space is a single one; replacing those as well would take longer than everything else
  .replace(/\s{2,}|[^\S ]/g, ' ').trim();

const SPACE = new Set([' ', '\t', '\n', '\r', '\f']);

/** attributes of one tag */
export function attrs(tag) {
  const out = {};
  const s = tag.slice(0, 3000);
  const n = s.length;
  let i = 1;
  while (i < n && !SPACE.has(s[i]) && s[i] !== '>') i++;
  while (i < n) {
    while (i < n && (SPACE.has(s[i]) || s[i] === '/')) i++;
    let j = i;
    while (j < n && !SPACE.has(s[j]) && s[j] !== '=' && s[j] !== '>' && s[j] !== '/') j++;
    if (j === i) { i++; continue; }
    const name = s.slice(i, j).toLowerCase();
    i = j;
    while (i < n && SPACE.has(s[i])) i++;
    if (s[i] !== '=') { if (!(name in out)) out[name] = ''; continue; }
    i++;
    while (i < n && SPACE.has(s[i])) i++;
    let val;
    if (s[i] === '"' || s[i] === "'") {
      const close = s.indexOf(s[i], i + 1);
      const end = close < 0 ? n : close;
      val = s.slice(i + 1, end);
      i = end + 1;
    } else {
      let e = i;
      while (e < n && !SPACE.has(s[e]) && s[e] !== '>') e++;
      val = s.slice(i, e);
      i = e;
    }
    if (!(name in out)) out[name] = val;
  }
  return out;
}

/** <meta> values of a page by property, name or itemprop; `low` is lower(html) */
export function metaOf(html, low) {
  const out = {};
  let i = 0;
  for (let n = 0; n < 600; n++) {
    const start = low.indexOf('<meta', i);
    const end = start < 0 ? -1 : low.indexOf('>', start);
    if (end < 0) break;
    const a = attrs(html.slice(start, Math.min(end + 1, start + 3000)));
    const k = (a.property || a.name || a.itemprop || '').toLowerCase();
    if (k && a.content != null && !(k in out)) out[k] = a.content;
    i = end + 1;
  }
  return out;
}

/** the parsed JSON-LD blocks of a page; like in a browser, a script ends at the first </script */
export function ldBlocks(html, low) {
  const out = [];
  let i = 0;
  while (out.length < 30) {
    const start = low.indexOf('<script', i);
    const end = start < 0 ? -1 : low.indexOf('>', start);
    const close = end < 0 ? -1 : low.indexOf('</script', end);
    if (close < 0) break;
    if (low.slice(start, Math.min(end, start + 3000)).includes('ld+json')) {
      const raw = html.slice(end + 1, close).trim();
      try { out.push(JSON.parse(raw)); } catch { try { out.push(JSON.parse(raw.replace(/[\u0000-\u001f]+/g, ' '))); } catch {} }
    }
    i = close + 8;
  }
  return out;
}

/** is a JSON-LD object of one of these types? "Recipe" and "https://schema.org/Recipe" are the same */
export const typeIs = (o, ...types) => {
  const t = o?.['@type'];
  return (Array.isArray(t) ? t : [t]).slice(0, 20).some((x) => types.includes(String(x || '').slice(0, 200).replace(/^.*[/#]/, '')));
};
