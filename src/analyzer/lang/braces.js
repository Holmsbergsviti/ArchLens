'use strict';
// Structural parser for brace languages (Java, Kotlin, C#, TypeScript/JavaScript classes).
// Produces "units" (classes) with annotations, supertypes, typed fields and methods.
const { lineOf, matchBrace, splitTop, docBefore, firstSentence } = require('../text');

const CONTROL = new Set(['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'return', 'new', 'else', 'do', 'try', 'finally', 'using', 'lock', 'foreach', 'when', 'throw', 'function', 'await', 'typeof', 'sizeof', 'nameof', 'super', 'this', 'base', 'init', 'get', 'set', 'static', 'checked', 'unchecked', 'fixed', 'yield']);

const CLASS_RE = {
  java: /(?<![.@\w])(class|interface|enum|record)\s+([A-Z_$][\w$]*)/g,
  kotlin: /(?<![.@\w])(class|interface|object)\s+([A-Z_]\w*)/g,
  cs: /(?<![.@\w])(class|interface|record|struct)\s+([A-Z_]\w*)/g,
  ts: /(?<![.@\w$])(class|interface)\s+([A-Za-z_$][\w$]*)/g,
  js: /(?<![.@\w$])(class)\s+([A-Za-z_$][\w$]*)/g
};

function annotationsIn(p, a, b) {
  const out = [];
  const { code, src, lang } = p;
  if (lang === 'cs') {
    for (let k = a; k < b; k++) {
      if (code[k] !== '[') continue;
      // attribute lists only at statement start positions
      const prev = code.slice(Math.max(a, k - 40), k).replace(/\s+$/, '');
      if (prev && !/[\]\s;{}(,]$/.test(prev) && prev.length) { /* allow */ }
      const end = matchBrace(code, k, '[', ']');
      if (end >= b) break;
      const inner = src.slice(k + 1, end).replace(/^\s*(?:return|method|field|param|assembly|type|property)\s*:\s*/, '');
      for (const part of splitTop(inner)) {
        const m = /^([\w.]+)\s*(?:\(([\s\S]*)\))?\s*$/.exec(part);
        if (m) out.push({ name: m[1].split('.').pop().replace(/Attribute$/, ''), args: (m[2] || '').trim(), pos: k });
      }
      k = end;
    }
    return out;
  }
  const re = /@([A-Za-z_][\w.]*)/g;
  re.lastIndex = a;
  let m;
  while ((m = re.exec(code)) && m.index < b) {
    if (m.index > 0 && /[\w$]/.test(code[m.index - 1])) continue;
    let args = '';
    let k = m.index + m[0].length;
    while (k < b && /[ \t]/.test(code[k])) k++;
    if (code[k] === '(') {
      const end = matchBrace(code, k, '(', ')');
      args = src.slice(k + 1, end).trim();
      re.lastIndex = end + 1;
    }
    out.push({ name: m[1].split('.').pop(), full: m[1], args, pos: m.index });
  }
  return out;
}

// Remove annotations from a code segment (used to find the declaration itself)
function stripAnnotations(seg, lang, srcSeg) {
  // Blanks annotations; when srcSeg is given the same ranges are blanked in it and it is returned.
  const ranges = [];
  if (lang === 'cs') {
    let k = 0;
    while (k < seg.length) {
      const m = /^\s*\[/.exec(seg.slice(k));
      if (!m) break;
      const open = k + m[0].length - 1;
      const end = matchBrace(seg, open, '[', ']');
      ranges.push([open, end + 1]); k = end + 1;
    }
  } else {
    for (let k = 0; k < seg.length; k++) {
      if (seg[k] === '@' && (k === 0 || !/[\w$]/.test(seg[k - 1]))) {
        let j = k + 1;
        while (j < seg.length && /[\w.]/.test(seg[j])) j++;
        let t = j; while (t < seg.length && /[ \t]/.test(seg[t])) t++;
        if (seg[t] === '(') j = matchBrace(seg, t, '(', ')') + 1;
        ranges.push([k, j]); k = j - 1;
      }
    }
  }
  const base = srcSeg != null ? srcSeg : seg;
  const arr = base.split('');
  for (const [a, b] of ranges) for (let k = a; k < b && k < arr.length; k++) if (arr[k] !== '\n') arr[k] = ' ';
  return arr.join('');
}

function parseParams(text, lang) {
  const params = [];
  for (let part of splitTop(text)) {
    const anns = [];
    part = part.replace(/@([\w.]+)(\s*\((?:[^()]|\([^()]*\))*\))?/g, (all, n, a) => { anns.push({ name: n.split('.').pop(), args: (a || '').trim().replace(/^\(|\)$/g, '') }); return ' '; })
      .replace(/\[([\w.]+)(\((?:[^()]|\([^()]*\))*\))?\]/g, (all, n, a) => { anns.push({ name: n.split('.').pop(), args: (a || '').replace(/^\(|\)$/g, '') }); return ' '; })
      .trim();
    let m;
    if (lang === 'kotlin' || lang === 'ts' || lang === 'js') {
      m = /^(?:(?:private|public|protected|internal|readonly|override|val|var|vararg|crossinline|noinline)\s+)*\.{0,3}([A-Za-z_$][\w$]*)\s*[?!]?\s*:\s*([^=]+?)\s*(?:=\s*([\s\S]*))?$/.exec(part);
      if (m) { params.push({ name: m[1], type: m[2].trim(), def: m[3], annotations: anns, prop: /^(private|public|protected|readonly|val|var)\b/.test(part) }); continue; }
      m = /^([A-Za-z_$][\w$]*)\s*(?:=\s*([\s\S]*))?$/.exec(part);
      if (m) { params.push({ name: m[1], type: null, def: m[2], annotations: anns }); continue; }
    } else {
      part = part.replace(/^(?:(?:final|params|ref|out|in|this|scoped)\s+)+/, '');
      m = /^([\w.$]+(?:\s*<[\s\S]*>)?(?:\[\])*\??(?:\.\.\.)?)\s+([A-Za-z_$][\w$]*)\s*(?:=\s*([\s\S]*))?$/.exec(part);
      if (m) { params.push({ name: m[2], type: m[1].replace(/\s+/g, ''), def: m[3], annotations: anns }); continue; }
    }
    if (part) params.push({ name: part.split(/\s+/).pop(), type: null, annotations: anns });
  }
  return params;
}

function baseType(t) {
  if (!t) return null;
  let s = String(t).trim().replace(/[?!]$/, '');
  s = s.replace(/^(?:readonly\s+)/, '');
  const m = /^([\w.$]+)/.exec(s);
  if (!m) return null;
  return m[1].split('.').pop();
}
function genericArgs(t) {
  const m = /<([\s\S]*)>/.exec(t || '');
  return m ? splitTop(m[1]).map(x => baseType(x)).filter(Boolean) : [];
}

function parseFieldSegment(seg, rawSeg, lang, unit, p, segStart) {
  const anns = annotationsIn(p, segStart, segStart + rawSeg.length);
  const srcSeg = p.src.slice(segStart, segStart + seg.length);
  const s = stripAnnotations(seg, lang, srcSeg).replace(/\s+/g, ' ').trim();
  if (!s) return;
  let m;
  if (lang === 'kotlin' || lang === 'ts' || lang === 'js') {
    const re = /(?:^|\s)(?:(?:private|public|protected|internal|readonly|static|override|lateinit|declare|abstract)\s+)*(?:(?:val|var)\s+)?([A-Za-z_$][\w$]*)\s*[?!]?\s*:\s*([A-Za-z_$][\w$.]*(?:<[^=]*?>)?(?:\[\])?\??)\s*(?:(?:=|by)\s*(.*))?$/;
    m = re.exec(s);
    if (m && !/\(/.test(m[1])) { addField(unit, m[1], m[2], anns, m[3]); return; }
    m = /(?:^|\s)(?:(?:private|public|protected|internal|readonly|static|override)\s+)*(?:val|var)?\s*([A-Za-z_$][\w$]*)\s*(?:=|by)\s*(.+)$/.exec(s);
    if (m) addField(unit, m[1], inferType(m[2]), anns, m[2]);
    return;
  }
  m = /^(?:(?:private|protected|public|internal|static|final|readonly|volatile|transient|required|const|new)\s+)*([A-Za-z_$][\w.$]*(?:\s*<[^=]*>)?(?:\[\])*\??)\s+([A-Za-z_$][\w$]*)\s*(?:=\s*([\s\S]*))?$/.exec(s);
  if (m && !CONTROL.has(m[1]) && m[1] !== 'return' && m[1] !== 'package' && m[1] !== 'import') {
    addField(unit, m[2], m[1], anns, m[3]);
    if (/\bstatic\b|\bconst\b/.test(s) && m[3]) {
      const v = /^\s*"((?:\\.|[^"\\])*)"\s*$/.exec(m[3]);
      if (v) unit.consts[m[2]] = v[1];
    }
  }
}

function inferType(expr) {
  const m = /^\s*(?:new\s+)?([A-Z][\w.]*)\s*[(<{]/.exec(expr || '');
  if (m) return m[1];
  const k = /inject\s*<\s*([\w.]+)\s*>|get\s*<\s*([\w.]+)\s*>/.exec(expr || '');
  return k ? (k[1] || k[2]) : null;
}

function addField(unit, name, type, anns, init) {
  if (!name || CONTROL.has(name)) return;
  unit.fields[name] = { name, type: type ? String(type).replace(/\s+/g, '') : null, base: baseType(type), generics: genericArgs(type), annotations: anns || [], init: init ? String(init).trim() : null };
}

function findDeclEnd(code, from, lang) {
  // returns { brace: index of '{' | -1, end: index where header ends }
  let paren = 0, angle = 0;
  for (let k = from; k < code.length; k++) {
    const ch = code[k];
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (paren === 0) {
      if (ch === '{') return { brace: k, end: k };
      if (ch === ';') return { brace: -1, end: k };
      if (ch === '}') return { brace: -1, end: k };
      if (ch === '\n' && (lang === 'kotlin' || lang === 'ts' || lang === 'js')) {
        const rest = code.slice(k, k + 200);
        const nextLine = (/^\n\s*([^\n]*)/.exec(rest) || [])[1] || '';
        const head = code.slice(from, k).trim();
        if (!/[,:(<=]$/.test(head) && !/^[{:,.]/.test(nextLine) && !/^(extends|implements|where)\b/.test(nextLine)) {
          if (lang === 'kotlin') return { brace: -1, end: k };
        }
      }
    }
    void angle;
  }
  return { brace: -1, end: code.length };
}

function parseSupers(header, lang) {
  const out = [];
  let h = header.replace(/\s+/g, ' ');
  if (lang === 'java' || lang === 'ts' || lang === 'js') {
    const ext = /\bextends\s+(.+?)(?=\bimplements\b|$)/.exec(h);
    const imp = /\bimplements\s+(.+)$/.exec(h);
    if (ext) out.push(...splitTop(ext[1]));
    if (imp) out.push(...splitTop(imp[1]));
  } else {
    // kotlin / cs:  class X(...) : A(), B<C>  /  class X : Base, IFoo where T : ...
    let depth = 0, idx = -1;
    for (let k = 0; k < h.length; k++) {
      const ch = h[k];
      if ('(<'.includes(ch)) depth++; else if (')>'.includes(ch)) depth--;
      else if (ch === ':' && depth === 0) { idx = k; break; }
    }
    if (idx >= 0) out.push(...splitTop(h.slice(idx + 1).replace(/\bwhere\b[\s\S]*$/, '')));
  }
  return out.map(s => s.replace(/\(.*\)$/, '').replace(/\bby\b.*$/, '').trim()).filter(Boolean);
}

function makeUnit(p, file, name, keyword, line) {
  return { kind: 'class', keyword, lang: p.lang, file: file.rel, full: file.full, name, line, annotations: [], supers: [], superNames: [], superGenerics: [], fields: {}, methods: [], consts: {}, doc: '', pkg: null };
}

function scanMembers(p, unit, bodyStart, bodyEnd, opts = {}) {
  const { code, src, lang } = p;
  let segStart = bodyStart, paren = 0;
  for (let k = bodyStart; k < bodyEnd; k++) {
    const ch = code[k];
    if (ch === '(') { paren++; continue; }
    if (ch === ')') { paren--; continue; }
    if (paren > 0) continue;
    if (ch === ';' || (ch === '\n' && (lang === 'kotlin' || lang === 'ts' || lang === 'js') && endsStatement(code, segStart, k))) {
      const seg = code.slice(segStart, k);
      if (seg.trim()) {
        handleKotlinExprFuns(p, unit, segStart, k);
        if (!abstractMethod(p, unit, segStart, k, seg)) parseFieldSegment(seg, seg, lang, unit, p, segStart);
      }
      segStart = k + 1;
      continue;
    }
    if (ch === '{') {
      const end = matchBrace(code, k);
      const seg = code.slice(segStart, k);
      handleMember(p, unit, segStart, k, end, seg, opts);
      segStart = end + 1;
      k = end;
    }
  }
}

function endsStatement(code, segStart, k) {
  const seg = code.slice(segStart, k).trim();
  if (!seg) return false;
  if (/[,(=:+\-*/.&|?]$|=>$|->$/.test(seg)) return false;
  const after = (/^\n\s*(\S)/.exec(code.slice(k, k + 100)) || [])[1];
  if (after && /[.{:?=)]/.test(after)) return false;
  // decorators / annotations on their own line belong to the next declaration
  if (/^(@[\w.]+(\s*\((?:[^()]|\([^()]*\))*\))?\s*)+$/.test(seg)) return false;
  // a member signature line that continues with a block on the next line
  if (/\)\s*(:\s*[\w<>\[\]?, .|]+)?$/.test(seg) && after === '{') return false;
  return true;
}

function abstractMethod(p, unit, segStart, end, seg) {
  const lang = p.lang;
  const stripped = stripAnnotations(seg, lang);
  if (/=/.test(stripped.replace(/=>/g, '')) && lang !== 'kotlin') return false;
  let m;
  if (lang === 'kotlin') {
    m = /\bfun\s+(?:<[^>]*>\s*)?(\w+)\s*\(/.exec(stripped);
    if (m) { const o = segStart + m.index + m[0].length - 1; const c = matchBrace(p.code, o, '(', ')'); if (/^\s*(?::\s*[\w<>?, .]+?)?\s*=/.test(p.code.slice(c + 1, end))) return true; }
  }
  else m = /(?:^|[\s>\]])([A-Za-z_$][\w$]*)\s*\(/.exec(stripped);
  if (!m || CONTROL.has(m[1]) || /\b(new|return|throw)\b/.test(stripped.slice(0, m.index + 1))) return false;
  if (lang !== 'kotlin' && !/^\s*(?:(?:public|private|protected|internal|abstract|default|static|async|override|virtual|Task|ValueTask)\s+)*[\w<>\[\],.? ]+\s+[A-Za-z_$][\w$]*\s*\(/.test(stripped) && !((lang === 'ts' || lang === 'js') && /^\s*[A-Za-z_$][\w$]*\s*\(/.test(stripped))) return false;
  const nameIdx = segStart + m.index + m[0].length - 1 - m[1].length;
  const open = segStart + m.index + m[0].length - 1;
  const close = matchBrace(p.code, open, '(', ')');
  if (close > end) return false;
  const lead = seg.length - seg.trimStart().length;
  const arrow = /^[^=]*?=>\s*/.exec(p.code.slice(close + 1, end));
  const bStart = arrow ? close + 1 + arrow[0].length : end;
  const meth = makeMethod(p, m[1], nameIdx, segStart + lead, nameIdx, p.src.slice(open + 1, close), bStart, end);
  meth.annotations = annotationsIn(p, segStart, nameIdx);
  meth.abstract = !arrow;
  unit.methods.push(meth);
  return true;
}

function handleKotlinExprFuns(p, unit, a, b) {
  if (p.lang !== 'kotlin') return;
  const seg = p.code.slice(a, b);
  const re = /\bfun\s+(?:<[^>]*>\s*)?(?:[\w.<>]+\.)?(\w+)\s*\(/g; let m;
  while ((m = re.exec(seg))) {
    const open = a + m.index + m[0].length - 1;
    const close = matchBrace(p.code, open, '(', ')');
    const after = p.code.slice(close + 1, b);
    const eq = /^\s*(?::\s*[\w<>?, .]+?)?\s*=\s*/.exec(after);
    if (!eq) continue;
    const bodyStart = close + 1 + eq[0].length;
    const prevFun = seg.lastIndexOf('fun ', m.index - 1);
    const segStartIdx = prevFun > 0 ? a + Math.max(0, seg.indexOf('\n', prevFun)) : a;
    const meth = makeMethod(p, m[1], a + m.index + 4, segStartIdx, a + m.index, p.src.slice(open + 1, close), bodyStart, b);
    meth.annotations = annotationsIn(p, segStartIdx, a + m.index);
    unit.methods.push(meth);
  }
}

function makeMethod(p, name, nameIdx, annStart, sigStart, paramsText, bodyStart, bodyEnd) {
  return {
    name,
    line: lineOf(p, nameIdx),
    endLine: lineOf(p, Math.max(bodyStart, bodyEnd - 1)),
    annotations: annotationsIn(p, annStart, sigStart + 1),
    params: parseParams(p.src.slice(nameIdx, nameIdx).length ? paramsText : paramsText, p.lang),
    bodyStart, bodyEnd,
    body: p.src.slice(bodyStart, bodyEnd),
    signature: p.src.slice(sigStart, bodyStart).replace(/\s+/g, ' ').replace(/[{=]\s*$/, '').trim().slice(0, 200),
    doc: firstSentence(docBefore(p, annStart + (p.code.slice(annStart, sigStart).length - p.code.slice(annStart, sigStart).trimStart().length)))
  };
}

function handleMember(p, unit, segStart, braceIdx, endIdx, seg, opts) {
  const { code, lang } = p;
  if (lang === 'kotlin') handleKotlinExprFuns(p, unit, segStart, braceIdx);
  const stripped = stripAnnotations(seg, lang);
  // nested types are parsed separately
  if (/(?<![.\w])(class|interface|enum|record|struct|object)\s+[A-Za-z_]/.test(stripped)) return;
  if (/\bcompanion\s+object\b|\binit\s*$/.test(stripped)) {
    if (/\bcompanion\s+object\b/.test(stripped)) scanMembers(p, unit, braceIdx + 1, endIdx, opts);
    return;
  }
  let nameIdx = -1, name = null, parenOpen = -1;
  if (lang === 'kotlin') {
    const re = /\bfun\s+(?:<[^>]*>\s*)?(?:[\w.<>]+\.)?(\w+)\s*\(/g; let m, last = null;
    while ((m = re.exec(stripped))) last = m;
    if (last) { name = last[1]; nameIdx = segStart + last.index + last[0].length - 1 - last[1].length; parenOpen = segStart + last.index + last[0].length - 1; }
    else {
      const c = /\bconstructor\s*\(/.exec(stripped);
      if (c) { name = 'constructor'; parenOpen = segStart + c.index + c[0].length - 1; nameIdx = segStart + c.index; }
    }
  } else {
    // first identifier followed by '(' at paren depth 0
    const re = /([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*(?:<[^<>()]*>[^<>()]*)*>)?\s*\(/g; let m;
    while ((m = re.exec(stripped))) {
      const before = stripped.slice(0, m.index);
      if (/=\s*$/.test(before) && (lang === 'ts' || lang === 'js')) {
        // property = (args) => {  OR  property = async (args) => {
      }
      if (CONTROL.has(m[1]) && m[1] !== 'get' && m[1] !== 'set') { name = null; break; }
      if (/=(?!>)/.test(before.replace(/=>/g, '')) && !(lang === 'ts' || lang === 'js')) { name = null; break; }
      if (lang === 'ts' || lang === 'js') {
        const pm = /([A-Za-z_$][\w$]*)\s*[?!]?\s*(?::[^=]*)?=\s*(?:async\s*)?$/.exec(before);
        if (pm) { name = pm[1]; nameIdx = segStart + pm.index; parenOpen = segStart + m.index + m[0].length - 1; break; }
        if (m[1] === 'async' || m[1] === 'function') continue;
      }
      name = m[1]; nameIdx = segStart + m.index; parenOpen = segStart + m.index + m[0].length - 1; break;
    }
  }
  if (!name) {
    // C# property with accessor bodies or initializer blocks: maybe a typed property
    if (lang === 'cs') parseFieldSegment(seg, seg, lang, unit, p, segStart);
    return;
  }
  const parenClose = matchBrace(code, parenOpen, '(', ')');
  const paramsText = p.src.slice(parenOpen + 1, parenClose);
  // annotation region: from segment start
  const leading = seg.length - seg.trimStart().length;
  const m = makeMethod(p, name, nameIdx, segStart + leading, nameIdx, paramsText, braceIdx + 1, endIdx);
  m.annotations = annotationsIn(p, segStart, nameIdx);
  m.modifiers = stripped.slice(0, nameIdx - segStart).replace(/\s+/g, ' ').trim();
  m.isCtor = name === unit.name || name === 'constructor';
  if (m.isCtor) {
    for (const prm of m.params) if (prm.type) addField(unit, prm.name, prm.type, prm.annotations);
    // C#/Java: this._x = x
    const assignRe = /(?:this\.)?(_?\w+)\s*=\s*(\w+)\s*(?:\?\?[^;]*)?;/g; let a;
    while ((a = assignRe.exec(m.body))) {
      const prm = m.params.find(x => x.name === a[2]);
      if (prm && prm.type && !unit.fields[a[1]]) addField(unit, a[1], prm.type, prm.annotations);
    }
    // TS: this.x = new Foo()
    const tsNew = /this\.(\w+)\s*=\s*new\s+([A-Z][\w.]*)/g;
    while ((a = tsNew.exec(m.body))) if (!unit.fields[a[1]]) addField(unit, a[1], a[2], [], `new ${a[2]}`);
  }
  if (lang === 'cs' && /=>\s*$/.test(seg)) return;
  unit.methods.push(m);
}

function parseFile(p, file, opts = {}) {
  const { code, src, lang } = p;
  const units = [];
  let pkg = null;
  const pm = /^\s*(?:package|namespace)\s+([\w.]+)/m.exec(code);
  if (pm) pkg = pm[1];
  const consts = {};
  const cre = /(?:static\s+final|const\s+val|const)\s+(?:String\s+|string\s+)?(\w+)\s*(?::\s*String\s*)?=\s*"((?:\\.|[^"\\])*)"/g; let cm;
  while ((cm = cre.exec(src))) consts[cm[1]] = cm[2];
  const tsConst = /(?:^|\n)\s*(?:export\s+)?const\s+([A-Z_][A-Z0-9_]*)\s*=\s*['"`]([^'"`]*)['"`]/g;
  while ((cm = tsConst.exec(src))) consts[cm[1]] = cm[2];

  const re = new RegExp(CLASS_RE[lang].source, 'g');
  let m;
  const classRanges = [];
  while ((m = re.exec(code))) {
    const keyword = m[1], name = m[2];
    // ignore "class" used as a word in Kotlin/TS generics etc.
    const declStart = m.index;
    const hdr = findDeclEnd(code, declStart + m[0].length, lang);
    const header = src.slice(declStart + m[0].length, hdr.end);
    // backwards to find annotations
    let k = declStart - 1, depth = 0;
    while (k >= 0) {
      const ch = code[k];
      if (ch === ')' || ch === ']') depth++;
      else if (ch === '(' || ch === '[') depth--;
      else if (depth === 0 && (ch === ';' || ch === '{' || ch === '}')) break;
      k--;
    }
    // TS without semicolons: stop at last import/export line
    let annStart = k + 1;
    if (lang === 'ts' || lang === 'js') {
      const pre = code.slice(annStart, declStart);
      const lastImport = Math.max(pre.lastIndexOf('import '), pre.lastIndexOf('require('));
      if (lastImport >= 0) { const nl = pre.indexOf('\n', lastImport); annStart += nl >= 0 ? nl : pre.length; }
    }
    const unit = makeUnit(p, file, name, keyword, lineOf(p, declStart));
    unit.pkg = pkg;
    unit.consts = Object.assign({}, consts);
    unit.annotations = annotationsIn(p, annStart, declStart);
    unit.modifiers = code.slice(annStart, declStart).replace(/@[\w.]+(\s*\((?:[^()]|\([^()]*\))*\))?/g, '').replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
    unit.doc = firstSentence(docBefore(p, annStart + (code.slice(annStart, declStart).length - code.slice(annStart, declStart).trimStart().length)));
    // primary constructor (Kotlin, C# 12 records/classes)
    const hm = /^\s*(?:<[^>]*>)?\s*(?:(?:private|public|internal|protected)?\s*(?:@\w+\s*)*constructor\s*)?\(/.exec(header);
    let supersText = header;
    if (hm && (lang === 'kotlin' || lang === 'cs')) {
      const open = declStart + m[0].length + hm[0].length - 1;
      const close = matchBrace(code, open, '(', ')');
      const params = parseParams(src.slice(open + 1, close), lang === 'cs' ? 'cs' : 'kotlin');
      for (const prm of params) if (prm.type) addField(unit, prm.name, prm.type, prm.annotations);
      unit.primaryParams = params;
      supersText = src.slice(close + 1, hdr.end);
    }
    unit.supers = parseSupers(supersText.replace(/<[^<>]*(?:<[^<>]*>[^<>]*)*>/g, g => g), lang);
    unit.superNames = unit.supers.map(baseType).filter(Boolean);
    unit.superGenerics = unit.supers.map(genericArgs);
    if (hdr.brace >= 0) {
      const end = matchBrace(code, hdr.brace);
      unit.bodyStart = hdr.brace + 1; unit.bodyEnd = end;
      unit.endLine = lineOf(p, end);
      scanMembers(p, unit, hdr.brace + 1, end);
      classRanges.push([declStart, end]);
    } else { unit.bodyStart = unit.bodyEnd = hdr.end; unit.endLine = unit.line; classRanges.push([declStart, hdr.end]); }
    unit.text = src.slice(declStart, unit.bodyEnd);
    units.push(unit);
  }
  return { units, pkg, consts, classRanges };
}

// Top-level functions outside classes (Kotlin Ktor modules, C# top-level statements).
function topLevel(p, file, classRanges, name) {
  const unit = makeUnit(p, file, name, 'module', 1);
  unit.kind = 'module';
  const { code } = p;
  let k = 0;
  const inClass = idx => classRanges.some(([a, b]) => idx >= a && idx <= b);
  let segStart = 0;
  for (k = 0; k < code.length; k++) {
    if (inClass(k)) { const r = classRanges.find(([a, b]) => k >= a && k <= b); k = r[1]; segStart = k + 1; continue; }
    const ch = code[k];
    if (ch === ';') { segStart = k + 1; continue; }
    if (ch === '{') {
      const end = matchBrace(code, k);
      if (p.lang === 'kotlin') handleMember(p, unit, segStart, k, end, code.slice(segStart, k), {});
      segStart = end + 1; k = end;
    }
  }
  if (p.lang === 'kotlin') {
    handleKotlinExprFuns(p, unit, 0, code.length);
    unit.methods = unit.methods.filter(m => !inClass(m.bodyStart));
  }
  return unit;
}

module.exports = { parseFile, topLevel, annotationsIn, parseParams, baseType, genericArgs, stripAnnotations, addField, makeMethod };
