'use strict';
// A small PDF writer with no dependencies: A4 pages, the standard Helvetica and Courier fonts
// (WinAnsi encoding), filled rectangles, lines, text with word wrap, page outlines (bookmarks)
// and internal links. Enough for a clean text report; not a general layout engine.
const zlib = require('zlib');

// glyph widths (1/1000 em) for characters 32..126
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const HELVB = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
// WinAnsi code points above 126 that the report uses
const WIN = { '“': [0x93, 333, 500], '”': [0x94, 333, 500], '‘': [0x91, 222, 278], '’': [0x92, 222, 278], '…': [0x85, 1000, 1000], '–': [0x96, 556, 556], '—': [0x97, 1000, 1000], '•': [0x95, 350, 350], '·': [0xb7, 278, 278], ' ': [0xa0, 278, 278], '×': [0xd7, 584, 584], '©': [0xa9, 737, 737] };
const SUBST = { '→': '->', '←': '<-', '≥': '>=', '≤': '<=', '≠': '!=', '✓': 'v', '⚠': '!', '⛔': 'x', 'ℹ': 'i', '▸': '>', '│': '|', '\t': '    ' };

const FONTS = { regular: 'F1', bold: 'F2', mono: 'F3', italic: 'F4', monobold: 'F5' };

// text -> WinAnsi-safe string (characters the fonts cannot show become '?')
function clean(s) {
  let out = '';
  for (const ch of String(s == null ? '' : s)) {
    if (SUBST[ch]) { out += SUBST[ch]; continue; }
    const c = ch.codePointAt(0);
    if ((c >= 32 && c <= 126) || WIN[ch] || (c >= 0xa1 && c <= 0xff)) out += ch;
    else if (c === 10) out += '\n';
    else if (c < 32) out += ' ';
    else out += ch.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e]/g, '?');
  }
  return out;
}

function charWidth(ch, font) {
  if (font === 'mono' || font === 'monobold') return 600;
  const c = ch.charCodeAt(0);
  const bold = font === 'bold';
  if (c >= 32 && c <= 126) return (bold ? HELVB : HELV)[c - 32];
  if (WIN[ch]) return WIN[ch][bold ? 2 : 1];
  return 556;
}
function textWidth(s, font, size) {
  let w = 0;
  for (const ch of s) w += charWidth(ch, font);
  return w * size / 1000;
}

function encode(s) {
  let out = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (ch === '(' || ch === ')' || ch === '\\') out += '\\' + ch;
    else if (c >= 32 && c <= 126) out += ch;
    else if (WIN[ch]) out += '\\' + WIN[ch][0].toString(8).padStart(3, '0');
    else if (c >= 0xa1 && c <= 0xff) out += '\\' + c.toString(8).padStart(3, '0');
    else out += '?';
  }
  return out;
}

// word wrap; long words (paths, code) are broken where needed
function wrap(text, font, size, width) {
  const lines = [];
  for (const para of clean(text).split('\n')) {
    let line = '';
    const words = para.split(/(\s+)/);
    for (let w of words) {
      if (!w) continue;
      const attempt = line + w;
      if (textWidth(attempt, font, size) <= width || !line.trim()) {
        if (textWidth(attempt, font, size) <= width) { line = attempt; continue; }
        // a single word longer than the line
        let part = line;
        for (const ch of w) { if (textWidth(part + ch, font, size) > width && part) { lines.push(part); part = ''; } part += ch; }
        line = part; continue;
      }
      lines.push(line.replace(/\s+$/, ''));
      line = /^\s+$/.test(w) ? '' : w;
      if (textWidth(line, font, size) > width) { let part = ''; for (const ch of line) { if (textWidth(part + ch, font, size) > width && part) { lines.push(part); part = ''; } part += ch; } line = part; }
    }
    lines.push(line.replace(/\s+$/, ''));
  }
  return lines;
}

const rgb = hex => { const n = parseInt(hex.replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255].map(v => +v.toFixed(3)).join(' '); };

class PDF {
  constructor(opts = {}) {
    this.W = 595.28; this.H = 841.89;
    this.margin = opts.margin || { top: 56, bottom: 60, left: 50, right: 50 };
    this.pages = [];
    this.outline = [];
    this.links = [];
    this.anchors = {};
    this.info = opts.info || {};
    this.onPage = opts.onPage || null;  // (pdf, pageIndex, total) -> draws header/footer at the end
    this.newPage();
  }
  get contentWidth() { return this.W - this.margin.left - this.margin.right; }
  newPage() {
    this.page = { ops: [], annots: [] };
    this.pages.push(this.page);
    this.y = this.margin.top;
    return this;
  }
  // y is measured from the top of the page; PDF space is from the bottom
  py(y) { return +(this.H - y).toFixed(2); }
  ensure(h) { if (this.y + h > this.H - this.margin.bottom) this.newPage(); return this; }
  room() { return this.H - this.margin.bottom - this.y; }

  rect(x, y, w, h, fill, stroke, lw) {
    const o = this.page.ops;
    o.push('q');
    if (fill) o.push(`${rgb(fill)} rg`);
    if (stroke) o.push(`${rgb(stroke)} RG ${lw || 0.6} w`);
    o.push(`${x.toFixed(2)} ${(this.py(y + h)).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${fill && stroke ? 'B' : fill ? 'f' : 'S'}`);
    o.push('Q');
    return this;
  }
  line(x1, y1, x2, y2, color, lw) {
    this.page.ops.push(`q ${rgb(color || '#cccccc')} RG ${lw || 0.6} w ${x1.toFixed(2)} ${this.py(y1)} m ${x2.toFixed(2)} ${this.py(y2)} l S Q`);
    return this;
  }
  // one line of text with its baseline at y (from the top)
  text(x, y, s, o = {}) {
    const font = o.font || 'regular', size = o.size || 10;
    let str = clean(s);
    if (o.maxWidth && textWidth(str, font, size) > o.maxWidth) { while (str.length > 1 && textWidth(str + '…', font, size) > o.maxWidth) str = str.slice(0, -1); str += '…'; }
    if (o.align === 'right') x -= textWidth(str, font, size);
    else if (o.align === 'center') x -= textWidth(str, font, size) / 2;
    this.page.ops.push(`BT /${FONTS[font]} ${size} Tf ${rgb(o.color || '#1f2328')} rg ${x.toFixed(2)} ${this.py(y)} Td (${encode(str)}) Tj ET`);
    return textWidth(str, font, size);
  }
  // wrapped paragraph at the cursor; returns its height
  para(s, o = {}) {
    const font = o.font || 'regular', size = o.size || 10, lh = o.lineHeight || size * 1.4;
    const x = o.x != null ? o.x : this.margin.left, width = o.width || this.contentWidth - (x - this.margin.left);
    const lines = wrap(s, font, size, width);
    for (const ln of lines) {
      this.ensure(lh);
      this.text(x, this.y + size, ln, { font, size, color: o.color });
      this.y += lh;
    }
    return lines.length * lh;
  }
  width(s, font, size) { return textWidth(clean(s), font || 'regular', size || 10); }
  measure(s, o = {}) {
    const size = o.size || 10, lh = o.lineHeight || size * 1.4;
    return wrap(s, o.font || 'regular', size, o.width || this.contentWidth).length * lh;
  }
  // bookmarks and link targets
  anchor(name, title, level) {
    const at = { page: this.pages.length - 1, y: this.y };
    this.anchors[name] = at;
    if (title) this.outline.push({ title: clean(title), level: level || 0, ...at });
  }
  link(x, y, w, h, name) { this.page.annots.push({ x, y, w, h, name }); }

  build() {
    if (this.onPage) {
      const total = this.pages.length;
      const keep = this.page;
      this.pages.forEach((p, i) => { this.page = p; this.onPage(this, i, total); });
      this.page = keep;
    }
    const objs = [];
    const add = s => { objs.push(s); return objs.length; };
    const catalogId = add(null), pagesId = add(null);
    const fontIds = {
      F1: add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
      F2: add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'),
      F3: add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'),
      F4: add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>'),
      F5: add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>')
    };
    const fontRes = Object.entries(fontIds).map(([k, v]) => `/${k} ${v} 0 R`).join(' ');
    const pageIds = this.pages.map(() => add(null));
    const dest = a => `[${pageIds[a.page]} 0 R /XYZ 0 ${Math.min(this.H, this.py(a.y) + 14)} null]`;
    this.pages.forEach((p, i) => {
      const data = zlib.deflateSync(Buffer.from(p.ops.join('\n'), 'latin1'));
      const contentId = add({ stream: data, dict: `/Filter /FlateDecode /Length ${data.length}` });
      const annots = p.annots.filter(a => this.anchors[a.name]).map(a => add(`<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${a.x.toFixed(2)} ${this.py(a.y + a.h)} ${(a.x + a.w).toFixed(2)} ${this.py(a.y)}] /Dest ${dest(this.anchors[a.name])} >>`));
      objs[pageIds[i] - 1] = `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${this.W} ${this.H}] /Resources << /Font << ${fontRes} >> >> /Contents ${contentId} 0 R${annots.length ? ` /Annots [${annots.map(a => a + ' 0 R').join(' ')}]` : ''} >>`;
    });
    objs[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => id + ' 0 R').join(' ')}] /Count ${pageIds.length} >>`;
    // outline: two levels
    let outlinesRef = '';
    if (this.outline.length) {
      const rootId = add(null);
      const items = this.outline.map(o => ({ ...o, id: add(null), kids: [] }));
      const top = [];
      for (const it of items) { if (it.level === 0 || !top.length) top.push(it); else top[top.length - 1].kids.push(it); }
      const fill = (list, parent) => list.forEach((it, i) => {
        const prev = list[i - 1], nxt = list[i + 1];
        objs[it.id - 1] = `<< /Title (${encode(it.title)}) /Parent ${parent} 0 R /Dest ${dest(it)}${prev ? ` /Prev ${prev.id} 0 R` : ''}${nxt ? ` /Next ${nxt.id} 0 R` : ''}${it.kids.length ? ` /First ${it.kids[0].id} 0 R /Last ${it.kids[it.kids.length - 1].id} 0 R /Count -${it.kids.length}` : ''} >>`;
        fill(it.kids, it.id);
      });
      fill(top, rootId);
      objs[rootId - 1] = `<< /Type /Outlines /First ${top[0].id} 0 R /Last ${top[top.length - 1].id} 0 R /Count ${top.length} >>`;
      outlinesRef = ` /Outlines ${rootId} 0 R /PageMode /UseOutlines`;
    }
    objs[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R${outlinesRef} >>`;
    const pdfDate = d => `D:${d.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;
    const infoId = add(`<< /Title (${encode(clean(this.info.title || 'Report'))}) /Producer (ArchLens) /Creator (ArchLens) /CreationDate (${pdfDate(new Date())}) >>`);

    const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
    let size = chunks[0].length;
    const offsets = [];
    objs.forEach((o, i) => {
      offsets.push(size);
      let b;
      if (o && o.stream) b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n<< ${o.dict} >>\nstream\n`, 'latin1'), o.stream, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
      else b = Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1');
      chunks.push(b); size += b.length;
    });
    const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`, ...offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
    chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${size}\n%%EOF\n`, 'latin1'));
    return Buffer.concat(chunks);
  }
}

module.exports = { PDF, wrap, textWidth, clean };
