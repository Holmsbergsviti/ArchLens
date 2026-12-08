'use strict';
// Text helpers shared by every language plugin. All transformations keep string
// offsets stable so positions can be mapped back to line numbers.

function regexAllowed(text, i) {
  let k = i - 1;
  while (k >= 0 && (text[k] === ' ' || text[k] === '\t' || text[k] === '\n' || text[k] === '\r')) k--;
  if (k < 0) return true;
  const ch = text[k];
  if ('(,=:[!&|?{};+-*%<>~^'.includes(ch)) return true;
  const w = /([A-Za-z_$]+)$/.exec(text.slice(Math.max(0, k - 10), k + 1));
  return !!w && /^(return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/.test(w[1]);
}

function prep(text, lang) {
  const py = lang === 'python';
  const n = text.length;
  const src = text.split('');
  const code = text.split('');
  const docs = [];
  const blank = (arr, a, b) => { for (let k = a; k < b && k < n; k++) if (arr[k] !== '\n') arr[k] = ' '; };
  let i = 0;
  while (i < n) {
    const c = text[i];
    const d = text[i + 1];
    if (!py && c === '/' && d === '/') {
      let j = text.indexOf('\n', i); if (j < 0) j = n;
      if (text[i + 2] === '/') docs.push({ start: i, end: j, text: text.slice(i + 3, j) });
      blank(src, i, j); blank(code, i, j); i = j; continue;
    }
    if (!py && c === '/' && d === '*') {
      let j = text.indexOf('*/', i + 2); j = j < 0 ? n : j + 2;
      if (text[i + 2] === '*') docs.push({ start: i, end: j, text: text.slice(i + 3, j - 2) });
      blank(src, i, j); blank(code, i, j); i = j; continue;
    }
    // JS/TS regex literal: /.../flags where a value is expected (not after a value: that is division)
    if ((lang === 'js' || lang === 'ts') && c === '/' && d !== '/' && d !== '*' && regexAllowed(text, i)) {
      let j = i + 1, cls = false, ok = false;
      while (j < n && text[j] !== '\n') {
        const ch = text[j];
        if (ch === '\\') { j += 2; continue; }
        if (ch === '[') cls = true; else if (ch === ']') cls = false;
        else if (ch === '/' && !cls) { ok = true; break; }
        j++;
      }
      if (ok) { blank(code, i + 1, j); j++; while (j < n && /[a-z]/i.test(text[j])) j++; i = j; continue; }
    }
    if (py && c === '#') {
      let j = text.indexOf('\n', i); if (j < 0) j = n;
      blank(src, i, j); blank(code, i, j); i = j; continue;
    }
    if (c === '"' || c === "'" || (!py && c === '`')) {
      // a quote that is part of an identifier (Kotlin/Rust style) is rare; treat all as strings
      if (c === "'" && (lang === 'kotlin' || lang === 'java' || lang === 'cs')) {
        // char literal: 'x' or '\n'
        const m = /^'(\\.|[^'\\])'/.exec(text.slice(i, i + 4));
        if (m) { blank(code, i + 1, i + m[0].length - 1); i += m[0].length; continue; }
      }
      const verbatim = lang === 'cs' && (text[i - 1] === '@' || (text[i - 1] === '$' && text[i - 2] === '@'));
      const triple = c !== '`' && text.startsWith(c + c + c, i) && (py || lang === 'kotlin' || lang === 'java' || lang === 'cs');
      let j = i + (triple ? 3 : 1);
      while (j < n) {
        const ch = text[j];
        if (ch === '\\' && !verbatim) { j += 2; continue; }
        if (triple) { if (text.startsWith(c + c + c, j)) { j += 3; break; } }
        else {
          if (ch === c) { if (verbatim && text[j + 1] === c) { j += 2; continue; } j++; break; }
          if (ch === '\n' && c !== '`' && !verbatim) break;
        }
        j++;
      }
      const q = triple ? 3 : 1;
      blank(code, i + q, Math.max(i + q, j - q));
      if (py && triple) docs.push({ start: i, end: j, text: text.slice(i + 3, Math.max(i + 3, j - 3)), py: true });
      i = j; continue;
    }
    i++;
  }
  const lines = [0];
  for (let k = 0; k < n; k++) if (text[k] === '\n') lines.push(k + 1);
  return { text, src: src.join(''), code: code.join(''), docs, lines, lang };
}

function lineOf(p, idx) {
  const L = p.lines; let lo = 0, hi = L.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (L[mid] <= idx) lo = mid; else hi = mid - 1; }
  return lo + 1;
}

function matchBrace(code, open, o = '{', c = '}') {
  let depth = 0;
  for (let k = open; k < code.length; k++) {
    const ch = code[k];
    if (ch === o) depth++;
    else if (ch === c) { depth--; if (depth === 0) return k; }
  }
  return code.length - 1;
}

// Splits on commas at nesting depth 0 (parens, brackets, braces, generics).
function splitTop(s, sep = ',') {
  const out = []; let depth = 0, start = 0, q = null;
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (q) { if (ch === '\\') { k++; continue; } if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
    if ('([{<'.includes(ch)) depth++;
    else if (')]}>'.includes(ch)) depth = Math.max(0, depth - 1);
    else if (ch === sep && depth === 0) { out.push(s.slice(start, k)); start = k + 1; }
  }
  const last = s.slice(start);
  if (last.trim() || out.length) out.push(last);
  return out.map(x => x.trim()).filter(Boolean);
}

function unquote(s) {
  if (s == null) return s;
  s = String(s).trim();
  const m = /^(?:[fFrRbBuU@$]{0,2})(["'`])([\s\S]*)\1$/.exec(s);
  if (m) return m[2];
  if (/^"""[\s\S]*"""$/.test(s)) return s.slice(3, -3);
  return s;
}

function isStringLiteral(s) {
  return /^(?:[fFrRbBuU@$]{0,2})(["'`])[\s\S]*\1$/.test(String(s).trim());
}

function stringsIn(s) {
  const out = []; const re = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g; let m;
  while ((m = re.exec(s))) out.push(m[2]);
  return out;
}

// Parse annotation argument list "value = "x", topics = {"a","b"}" into {key: rawValue}
function parseArgs(args) {
  const out = { _pos: [] };
  if (!args) return out;
  let a = args.trim();
  if (a.startsWith('(') && a.endsWith(')')) a = a.slice(1, -1);
  for (const part of splitTop(a)) {
    const m = /^([A-Za-z_]\w*)\s*(?:=(?!=)|:(?!:))\s*([\s\S]+)$/.exec(part);
    if (m && !/^["'`]/.test(part)) out[m[1]] = m[2].trim();
    else out._pos.push(part);
  }
  return out;
}

function firstSentence(doc) {
  if (!doc) return '';
  let t = doc.replace(/^\s*\*+/gm, '').replace(/<\/?[a-z][^>]*>/gi, '').replace(/\{@\w+\s+([^}]*)\}/g, '$1');
  t = t.split(/\n\s*@\w+/)[0];
  t = t.replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  return (m ? m[1] : t).slice(0, 240);
}

// Returns doc comment that ends right before idx (only whitespace/annotations between).
function docBefore(p, idx) {
  let best = null;
  for (const d of p.docs) {
    if (d.end <= idx && !d.py) {
      const between = p.code.slice(d.end, idx);
      if (/^[\s]*(?:(?:@[\w.]+(?:\s*\([^]*?\))?|\[[^\]]*\])\s*)*[\s\w<>,.?]*$/.test(between) && between.length < 600) best = d;
    }
  }
  return best ? best.text : '';
}

function camelWords(name) {
  return String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').trim();
}

function norm(name) { return String(name || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

module.exports = { prep, lineOf, matchBrace, splitTop, unquote, isStringLiteral, stringsIn, parseArgs, firstSentence, docBefore, camelWords, norm };
