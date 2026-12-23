import html2pdf from 'html2pdf.js';
import { counted } from './format.js';

const OPTIONS = {
  margin: [14, 12, 14, 12],
  image: { type: 'jpeg', quality: 0.95 },
  html2canvas: { scale: 1.6, useCORS: true, backgroundColor: '#ffffff' },
  jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
  pagebreak: { mode: ['css', 'legacy'], avoid: ['img', 'tr', 'pre', 'blockquote', 'h1', 'h2', 'h3'] },
};

const escape = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Stored rich text goes into the live page for rendering, so it passes an inert document first:
// no scripts, frames or event handlers, no javascript: links. The editor never produces those, but the
// export must not run them if they ever end up in the database.
const DROP = 'script, iframe, frame, frameset, object, embed, applet, link, meta, base, form, style, svg, math, template, noscript';
const URL_ATTR = /^(href|src|xlink:href|action|formaction|poster|background|srcset)$/i;
function clean(html) {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html || ''}`, 'text/html');
  doc.body.querySelectorAll(DROP).forEach((n) => n.remove());
  for (const el of doc.body.querySelectorAll('*')) {
    for (const { name, value } of [...el.attributes]) {
      // browsers ignore tabs and line breaks inside a URL scheme ("java&#9;script:")
      const url = value.replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();
      if (/^on/i.test(name) || (URL_ATTR.test(name) && /^(javascript|vbscript):|^data:(?!image\/(png|jpe?g|gif|webp)[;,])/.test(url))) el.removeAttribute(name);
    }
  }
  return doc.body.innerHTML;
}

function docElement(doc) {
  const el = document.createElement('div');
  el.className = 'pdf-doc';
  const updated = doc.updated_at ? new Date(doc.updated_at).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  el.innerHTML = `
    <div class="pdf-head">
      <h1>${escape(doc.title)}</h1>
      <div>${doc.folder ? `${escape(doc.folder)} · ` : ''}Stand: ${updated}</div>
    </div>
    <div class="prose">${clean(doc.content)}</div>`;
  return el;
}

function tocElement(docs) {
  const el = document.createElement('div');
  el.className = 'pdf-doc pdf-toc';
  el.innerHTML = `
    <h1>Nexus-Dokumentation</h1>
    <div style="color:#666;margin-bottom:18px">Exportiert am ${new Date().toLocaleString('de-DE', { dateStyle: 'long', timeStyle: 'short' })} · ${counted(docs.length, 'Dokument', 'Dokumente')}</div>
    <ol>${docs.map((d) => `<li>${d.folder ? `<span style="color:#888">${escape(d.folder)} / </span>` : ''}${escape(d.title)}</li>`).join('')}</ol>`;
  return el;
}

async function waitForImages(root) {
  await Promise.all([...root.querySelectorAll('img')].map((img) => (img.complete ? null : new Promise((r) => { img.onload = r; img.onerror = r; }))));
}

const fileSafe = (s) => String(s).replace(/[^\wäöüÄÖÜß\- ]/g, '').trim() || 'dokument';

// Each document is rendered separately so long collections never exceed the browser's canvas size limit.
export async function exportDocsPdf(docs, filename) {
  const root = document.createElement('div');
  root.className = 'pdf-root';
  document.body.appendChild(root);
  try {
    const parts = docs.length > 1 ? [tocElement(docs), ...docs.map(docElement)] : docs.map(docElement);
    parts.forEach((p) => root.appendChild(p));
    await waitForImages(root);

    let worker = html2pdf().set(OPTIONS).from(parts[0]).toPdf();
    for (const part of parts.slice(1)) {
      worker = worker.get('pdf').then((pdf) => pdf.addPage()).from(part).toContainer().toCanvas().toPdf();
    }
    await worker.get('pdf').then((pdf) => {
      const total = pdf.internal.getNumberOfPages();
      for (let i = 1; i <= total; i++) {
        pdf.setPage(i);
        pdf.setFontSize(8);
        pdf.setTextColor(140);
        pdf.text(`Seite ${i} von ${total}`, pdf.internal.pageSize.getWidth() - 12, pdf.internal.pageSize.getHeight() - 7, { align: 'right' });
      }
    }).save(`${fileSafe(filename || docs[0]?.title)}.pdf`);
  } finally {
    root.remove();
  }
}

// ---------- Work report from the diary (only the work sections, never the private part) ----------

const longDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shortDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
export const hoursText = (min) => (min == null ? '–' : `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')} h`);

function workDay(d) {
  const times = [d.start && d.end ? `${d.start} – ${d.end} Uhr` : null, d.break ? `${d.break} Min. Pause` : null, d.minutes != null ? hoursText(d.minutes) : null].filter(Boolean).join(' · ');
  return `
    <div class="pdf-work-day">
      <h2>${escape(longDay(d.date))}</h2>
      ${times ? `<div class="pdf-work-times">${escape(times)}</div>` : ''}
      <div class="prose">${d.content ? clean(d.content) : '<p><em>Kein Text</em></p>'}</div>
    </div>`;
}

export async function exportWorkPdf(days, { from, to, title = 'Arbeitsbericht' }) {
  const root = document.createElement('div');
  root.className = 'pdf-root';
  document.body.appendChild(root);
  try {
    const total = days.reduce((a, d) => a + (d.minutes || 0), 0);
    const period = from === to ? longDay(from) : `${shortDay(from)} – ${shortDay(to)}`;
    const head = `
      <div class="pdf-head">
        <h1>${escape(title)}</h1>
        <div>${escape(period)} · ${days.length} ${days.length === 1 ? 'Arbeitstag' : 'Arbeitstage'}${total ? ` · ${hoursText(total)} gesamt` : ''} · erstellt am ${new Date().toLocaleDateString('de-DE')}</div>
      </div>`;
    const table = days.length > 1 ? `
      <table class="pdf-work-table">
        <thead><tr><th>Datum</th><th>Beginn</th><th>Ende</th><th>Pause</th><th>Stunden</th></tr></thead>
        <tbody>${days.map((d) => `<tr><td>${escape(shortDay(d.date))}</td><td>${escape(d.start || '–')}</td><td>${escape(d.end || '–')}</td><td>${d.break ? `${d.break} Min.` : '–'}</td><td>${hoursText(d.minutes)}</td></tr>`).join('')}</tbody>
        ${total ? `<tfoot><tr><td colspan="4">Summe</td><td>${hoursText(total)}</td></tr></tfoot>` : ''}
      </table>` : '';

    // a few days per rendered part keeps each canvas below the browser's size limit
    const chunks = [];
    for (let i = 0; i < days.length; i += 6) chunks.push(days.slice(i, i + 6));
    const parts = (chunks.length ? chunks : [[]]).map((chunk, i) => {
      const el = document.createElement('div');
      el.className = 'pdf-doc';
      el.innerHTML = (i === 0 ? head + table : '') + chunk.map(workDay).join('');
      root.appendChild(el);
      return el;
    });
    await waitForImages(root);

    let worker = html2pdf().set(OPTIONS).from(parts[0]).toPdf();
    for (const part of parts.slice(1)) {
      worker = worker.get('pdf').then((pdf) => pdf.addPage()).from(part).toContainer().toCanvas().toPdf();
    }
    await worker.get('pdf').then((pdf) => {
      const pages = pdf.internal.getNumberOfPages();
      for (let i = 1; i <= pages; i++) {
        pdf.setPage(i);
        pdf.setFontSize(8);
        pdf.setTextColor(140);
        pdf.text(`Seite ${i} von ${pages}`, pdf.internal.pageSize.getWidth() - 12, pdf.internal.pageSize.getHeight() - 7, { align: 'right' });
      }
    }).save(`${fileSafe(`${title} ${from === to ? from : `${from} bis ${to}`}`)}.pdf`);
  } finally {
    root.remove();
  }
}
