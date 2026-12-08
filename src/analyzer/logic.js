'use strict';
// Logic extraction: turns a method body into a small tree of branches, loops, try/catch,
// returns/throws and the side effects found in it. Works on Java, Kotlin, C#, JS/TS (braces)
// and Python (indentation). Offsets are relative to the method body, like event positions.
const { prep, matchBrace } = require('./text');

const BRACE_LANGS = new Set(['java', 'kotlin', 'cs', 'js', 'ts']);
const LOOP_CALL = /\.\s*(forEach|forEachOrdered|map|flatMap|filter|each|parallelStream|ForEach|Select|for_each)\s*[({]/;

function isIdent(c) { return !!c && /[\w$]/.test(c); }

// ---------------------------------------------------------------- brace languages
function parseBraces(body, lang) {
  const p = prep(body, lang);
  const code = p.code, src = body, n = code.length;
  const semis = lang === 'java' || lang === 'cs';

  const kwAt = (i, kw) => code.startsWith(kw, i) && !isIdent(code[i - 1]) && code[i - 1] !== '.' && !isIdent(code[i + kw.length]);
  const skipWs = i => { while (i < n && /[\s;]/.test(code[i])) i++; return i; };
  const parenAfter = i => {
    while (i < n && /\s/.test(code[i])) i++;
    if (code[i] !== '(') return null;
    const e = matchBrace(code, i, '(', ')');
    return e < 0 ? null : { open: i, close: e };
  };

  // end of a simple statement starting at i
  function stmtEnd(i, limit) {
    let depth = 0;
    for (let k = i; k < limit; k++) {
      const c = code[k];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return k; depth--; }
      else if (c === ';' && depth === 0) return k + 1;
      else if (c === '\n' && depth === 0 && !semis) {
        // statement continues when the line ends with an operator or the next line starts with one
        const before = code.slice(i, k).trimEnd();
        const after = code.slice(k + 1, limit).trimStart();
        if (/[=+\-*/%&|^,(.?:<>!]$/.test(before) || /^(\.|\?\.|\?:|&&|\|\||[+\-*/%]|\?|:(?!:))/.test(after)) continue;
        if (before.length) return k;
      }
    }
    return limit;
  }

  function parseBody(i, limit) {
    i = skipWs(i);
    if (code[i] === '{') {
      const e = matchBrace(code, i, '{', '}');
      const end = e < 0 ? limit : e;
      return { nodes: parseBlock(i + 1, end), end: end + 1 };
    }
    const r = parseStmt(i, limit);
    return { nodes: r.node ? [r.node] : [], end: r.end };
  }

  function parseBlock(a, b) {
    const out = [];
    let i = a, guard = 0;
    while (i < b && guard++ < 5000) {
      i = skipWs(i);
      if (i >= b) break;
      const r = parseStmt(i, b);
      if (r.node) out.push(r.node);
      if (r.end <= i) i++; else i = r.end;
    }
    return out;
  }

  function parseStmt(i, limit) {
    const start = i;
    if (code[i] === '{') { const e = matchBrace(code, i, '{', '}'); const end = e < 0 ? limit : e; return { node: { t: 'block', start, end: end + 1, kids: parseBlock(i + 1, end) }, end: end + 1 }; }
    if (kwAt(i, 'if')) {
      const pr = parenAfter(i + 2); if (!pr) return simple(i, limit);
      const thenR = parseBody(pr.close + 1, limit);
      let j = skipWsOnly(thenR.end), els = null, end = thenR.end;
      if (kwAt(j, 'else')) {
        const k = skipWsOnly(j + 4);
        if (kwAt(k, 'if')) { const r = parseStmt(k, limit); els = r.node ? [r.node] : []; end = r.end; }
        else { const r = parseBody(j + 4, limit); els = r.nodes; end = r.end; }
      }
      return { node: { t: 'if', start, end, headEnd: pr.close + 1, cond: src.slice(pr.open + 1, pr.close).trim(), condStart: pr.open + 1, then: thenR.nodes, else: els }, end };
    }
    for (const kw of ['for', 'foreach', 'while']) {
      if (kwAt(i, kw)) {
        const pr = parenAfter(i + kw.length); if (!pr) break;
        const r = parseBody(pr.close + 1, limit);
        return { node: { t: 'loop', kind: kw, start, end: r.end, headEnd: pr.close + 1, head: src.slice(pr.open + 1, pr.close).trim(), kids: r.nodes }, end: r.end };
      }
    }
    if (kwAt(i, 'do')) {
      const r = parseBody(i + 2, limit);
      let j = skipWsOnly(r.end), end = r.end, head = '';
      if (kwAt(j, 'while')) { const pr = parenAfter(j + 5); if (pr) { head = src.slice(pr.open + 1, pr.close).trim(); end = pr.close + 1; } }
      return { node: { t: 'loop', kind: 'do', start, end, headEnd: i + 2, head, kids: r.nodes }, end };
    }
    if (kwAt(i, 'switch') || (lang === 'kotlin' && kwAt(i, 'when'))) return parseSwitch(i, limit, kwAt(i, 'when'));
    if (kwAt(i, 'try')) {
      let j = i + 3;
      // try-with-resources / C# using inside try is rare; skip a resource list
      const pr0 = parenAfter(j); if (pr0 && lang === 'java') j = pr0.close + 1;
      const body = parseBody(j, limit);
      const catches = []; let fin = null; let end = body.end;
      for (let guard = 0; guard < 20; guard++) {
        const k = skipWsOnly(end);
        if (kwAt(k, 'catch')) {
          const pr = parenAfter(k + 5);
          const r = parseBody(pr ? pr.close + 1 : k + 5, limit);
          const bodyText = code.slice(skipWsOnly(pr ? pr.close + 1 : k + 5), r.end);
          catches.push({ param: pr ? src.slice(pr.open + 1, pr.close).trim() : '', start: k, end: r.end, kids: r.nodes, empty: /^\{\s*\}$/.test(bodyText.trim()) });
          end = r.end;
        } else if (kwAt(k, 'finally')) { const r = parseBody(k + 7, limit); fin = r.nodes; end = r.end; }
        else break;
      }
      return { node: { t: 'try', start, end, kids: body.nodes, catches, fin }, end };
    }
    if (kwAt(i, 'return') || kwAt(i, 'throw')) {
      const kw = kwAt(i, 'return') ? 'return' : 'throw';
      const e = stmtEnd(i, limit);
      return { node: { t: kw, start, end: e, text: oneLine(src.slice(i + kw.length, e)) }, end: e };
    }
    if (kwAt(i, 'yield') || kwAt(i, 'break') || kwAt(i, 'continue')) {
      const e = stmtEnd(i, limit);
      return { node: { t: kwAt(i, 'yield') ? 'stmt' : code.slice(i, i + 5) === 'break' ? 'break' : 'continue', start, end: e, text: oneLine(src.slice(i, e)) }, end: e };
    }
    return simple(i, limit);
  }

  function skipWsOnly(i) { while (i < n && /\s/.test(code[i])) i++; return i; }

  function simple(i, limit) {
    const e = stmtEnd(i, limit);
    const end = Math.max(e, i + 1);
    const text = src.slice(i, end);
    const node = { t: 'stmt', start: i, end, text: oneLine(text) };
    // lambdas with blocks (forEach { ... }, ifPresent(o -> { ... })) may hold their own logic
    const inner = [];
    for (let k = i; k < end; k++) {
      if (code[k] === '{') {
        const e2 = matchBrace(code, k, '{', '}');
        if (e2 > k && e2 <= end) { inner.push({ t: 'block', start: k, end: e2 + 1, kids: parseBlock(k + 1, e2), lambda: true }); k = e2; }
      }
    }
    if (LOOP_CALL.test(code.slice(i, end))) {
      const m = LOOP_CALL.exec(code.slice(i, end));
      return { node: { t: 'loop', kind: m[1], start: i, end, headEnd: end, bodyStart: i + m.index, head: oneLine(text).slice(0, 80), kids: inner.length ? inner : [] , self: node }, end };
    }
    if (inner.length) node.kids = inner;
    return { node, end };
  }

  function parseSwitch(i, limit, isWhen) {
    const start = i;
    const kwLen = isWhen ? 4 : 6;
    const pr = parenAfter(i + kwLen);
    let j = skipWsOnly(pr ? pr.close + 1 : i + kwLen);
    if (code[j] !== '{') return simple(i, limit);
    const e = matchBrace(code, j, '{', '}');
    const end = e < 0 ? limit : e;
    const cases = [];
    if (isWhen) {
      let k = j + 1;
      for (let guard = 0; guard < 500 && k < end; guard++) {
        k = skipWs(k); if (k >= end) break;
        // label up to '->' at depth 0
        let depth = 0, arrow = -1;
        for (let q = k; q < end; q++) { const c = code[q]; if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) depth--; else if (c === '-' && code[q + 1] === '>' && depth === 0) { arrow = q; break; } }
        if (arrow < 0) break;
        const label = oneLine(src.slice(k, arrow));
        const r = parseBody(arrow + 2, end);
        cases.push({ label, start: k, line: k, kids: r.nodes });
        k = r.end;
      }
    } else {
      const re = /\b(case\b([^:\n]*?)(?::(?!:)|->)|default\s*(?::|->))/g;
      re.lastIndex = j + 1;
      const marks = []; let m;
      while ((m = re.exec(code)) && m.index < end) {
        // only labels at depth 1 of this switch
        let depth = 0; for (let q = j + 1; q < m.index; q++) { const c = code[q]; if (c === '{') depth++; else if (c === '}') depth--; }
        if (depth === 0) marks.push({ at: m.index, after: m.index + m[0].length, label: oneLine(src.slice(m.index, m.index + m[0].length).replace(/(:|->)$/, '')) });
      }
      marks.forEach((mk, x) => {
        const to = x + 1 < marks.length ? marks[x + 1].at : end;
        cases.push({ label: mk.label, start: mk.at, kids: parseBlock(mk.after, to) });
      });
    }
    return { node: { t: 'switch', start, end: end + 1, headEnd: j, subject: pr ? src.slice(pr.open + 1, pr.close).trim() : '', cases }, end: end + 1 };
  }

  return parseBlock(0, n);
}

// ---------------------------------------------------------------- python
function parsePython(body) {
  const p = prep(body, 'python');
  const code = p.code, src = body;
  // logical lines: join lines inside brackets and with trailing backslash
  const lines = [];
  let i = 0, depth = 0, start = 0;
  for (; i <= code.length; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1);
    if (c === '\n' || i === code.length) {
      if (depth > 0 || (code[i - 1] === '\\')) continue;
      const raw = code.slice(start, i);
      if (raw.trim()) {
        const indent = raw.length - raw.replace(/^[ \t]+/, '').length;
        lines.push({ start: start + indent, end: i, indent, code: raw.trim(), text: oneLine(src.slice(start + indent, i)) });
      }
      start = i + 1;
    }
  }
  let k = 0;
  function block(minIndent) {
    const out = [];
    const ind = k < lines.length ? lines[k].indent : 0;
    while (k < lines.length && lines[k].indent >= minIndent && lines[k].indent === ind) {
      const ln = lines[k];
      const head = /^(if|elif|else|for|async\s+for|while|try|except|finally|with|async\s+with|match|case)\b/.exec(ln.code);
      // nested def / class: opaque, its body does not run here
      if (/^(async\s+)?def\b|^class\b/.test(ln.code)) { k++; while (k < lines.length && lines[k].indent > ln.indent) k++; out.push({ t: 'stmt', start: ln.start, end: k > 0 ? lines[k - 1].end : ln.end, text: ln.text, code: ln.code, def: true }); continue; }
      // one-line compound statement: "if x: return y"
      const colon = topColon(ln.code);
      const inlineBody = colon >= 0 && ln.code.slice(colon + 1).trim();
      const kids = () => {
        k++;
        if (inlineBody) return [simpleNode({ start: ln.start + colon + 1, end: ln.end, code: inlineBody, text: oneLine(src.slice(ln.start + colon + 1, ln.end)) })];
        return k < lines.length && lines[k].indent > ln.indent ? block(lines[k].indent) : [];
      };
      if (!head) { out.push(simpleNode(ln)); k++; continue; }
      const kw = head[1].replace(/\s+/g, ' ');
      const headText = ln.code.slice(head[0].length, colon >= 0 ? colon : undefined).trim();
      if (kw === 'if') {
        const node = { t: 'if', start: ln.start, end: ln.end, headEnd: ln.end, cond: oneLine(src.slice(ln.start + 2, ln.start + (colon >= 0 ? colon : ln.code.length))).trim(), then: kids(), else: null };
        let cur = node;
        while (k < lines.length && lines[k].indent === ind && /^(elif|else)\b/.test(lines[k].code)) {
          const l2 = lines[k]; const c2 = topColon(l2.code);
          const il = c2 >= 0 && l2.code.slice(c2 + 1).trim();
          const sub = () => { k++; if (il) return [simpleNode({ start: l2.start + c2 + 1, end: l2.end, code: il, text: oneLine(src.slice(l2.start + c2 + 1, l2.end)) })]; return k < lines.length && lines[k].indent > l2.indent ? block(lines[k].indent) : []; };
          if (/^elif\b/.test(l2.code)) {
            const nx = { t: 'if', start: l2.start, end: l2.end, headEnd: l2.end, cond: oneLine(src.slice(l2.start + 4, l2.start + c2)).trim(), then: null, else: null };
            nx.then = sub(); cur.else = [nx]; cur = nx;
          } else { cur.else = sub(); break; }
        }
        node.end = k > 0 ? lines[k - 1].end : ln.end;
        out.push(node); continue;
      }
      if (kw === 'for' || kw === 'async for' || kw === 'while') {
        const node = { t: 'loop', kind: kw.replace('async ', ''), start: ln.start, headEnd: ln.end, head: headText, kids: kids() };
        // for/while ... else: runs when the loop ends without break
        if (k < lines.length && lines[k].indent === ind && /^else\s*:/.test(lines[k].code)) { const l2 = lines[k]; k++; const body2 = k < lines.length && lines[k].indent > l2.indent ? block(lines[k].indent) : []; node.kids = node.kids.concat([{ t: 'block', start: l2.start, end: k > 0 ? lines[k - 1].end : l2.end, kids: body2, text: 'else (no break):' }]); }
        node.end = lines[k - 1].end; out.push(node); continue;
      }
      if (kw === 'try') {
        const node = { t: 'try', start: ln.start, kids: kids(), catches: [], fin: null };
        while (k < lines.length && lines[k].indent === ind && /^(except|else|finally)\b/.test(lines[k].code)) {
          const l2 = lines[k]; const c2 = topColon(l2.code); const il = c2 >= 0 && l2.code.slice(c2 + 1).trim();
          k++;
          const body2 = il ? [simpleNode({ start: l2.start + c2 + 1, end: l2.end, code: il, text: il })] : (k < lines.length && lines[k].indent > l2.indent ? block(lines[k].indent) : []);
          if (/^except\b/.test(l2.code)) catches(node, l2, body2, c2);
          else if (/^finally\b/.test(l2.code)) node.fin = body2;
          else node.kids = node.kids.concat(body2);
        }
        node.end = lines[k - 1].end; out.push(node); continue;
      }
      if (kw === 'match') { const node = { t: 'switch', start: ln.start, headEnd: ln.end, subject: headText, cases: [] }; k++; const caseInd = k < lines.length ? lines[k].indent : 0; while (k < lines.length && lines[k].indent === caseInd && caseInd > ln.indent && /^case\b/.test(lines[k].code)) { const l2 = lines[k]; k++; node.cases.push({ label: l2.code.replace(/:$/, ''), start: l2.start, kids: k < lines.length && lines[k].indent > l2.indent ? block(lines[k].indent) : [] }); } node.end = lines[k - 1].end; out.push(node); continue; }
      // with / else / stray: transparent block
      const kk = kids();
      out.push({ t: 'block', start: ln.start, end: k > 0 ? lines[k - 1].end : ln.end, kids: kk, text: ln.text });
    }
    return out;
  }
  function catches(node, l2, body2, c2) {
    const param = l2.code.slice(6, c2 >= 0 ? c2 : undefined).trim();
    const onlyPass = body2.length === 0 || body2.every(x => x.t === 'stmt' && /^(pass|\.\.\.)$/.test(x.code || x.text));
    node.catches.push({ param, start: l2.start, end: body2.length ? body2[body2.length - 1].end : l2.end, kids: body2.filter(x => !(x.t === 'stmt' && /^pass$/.test(x.code || x.text))), empty: onlyPass });
  }
  function simpleNode(ln) {
    if (/^return\b/.test(ln.code)) return { t: 'return', start: ln.start, end: ln.end, text: ln.text.replace(/^return\b\s*/, '') };
    if (/^raise\b/.test(ln.code)) return { t: 'throw', start: ln.start, end: ln.end, text: ln.text.replace(/^raise\b\s*/, '') };
    if (/^(break|continue)$/.test(ln.code)) return { t: ln.code, start: ln.start, end: ln.end, text: ln.code };
    if (/\bfor\b.+\bin\b/.test(ln.code) && /^\s*[\w.]+\s*=\s*\[|^\[|\(\s*\w.*\bfor\b/.test(ln.code)) return { t: 'loop', kind: 'comprehension', start: ln.start, end: ln.end, headEnd: ln.end, bodyStart: ln.start, head: ln.text.slice(0, 80), kids: [], self: { t: 'stmt', start: ln.start, end: ln.end, text: ln.text } };
    return { t: 'stmt', start: ln.start, end: ln.end, text: ln.text, code: ln.code };
  }
  const out = [];
  while (k < lines.length) { const before = k; out.push(...block(lines[k].indent)); if (k === before) k++; }
  return out;
}
function topColon(s) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) depth--;
    else if (c === ':' && depth === 0 && !/lambda\b[^:]*$/.test(s.slice(0, i))) return i;
  }
  return -1;
}

function oneLine(s) { return String(s || '').replace(/\s+/g, ' ').trim().replace(/;$/, ''); }

// ---------------------------------------------------------------- public
function parse(body, lang) {
  if (!body || !body.trim()) return [];
  try {
    if (lang === 'python') return parsePython(body);
    if (BRACE_LANGS.has(lang)) return parseBraces(body, lang);
  } catch (e) { return []; }
  return [];
}

// every child list of a node
function childLists(nd) {
  const out = [];
  if (nd.then) out.push(nd.then);
  if (nd.else) out.push(nd.else);
  if (nd.kids) out.push(nd.kids);
  if (nd.catches) for (const c of nd.catches) out.push(c.kids);
  if (nd.fin) out.push(nd.fin);
  if (nd.cases) for (const c of nd.cases) out.push(c.kids);
  return out;
}

// Places each event in the innermost node that contains its position; returns the node path for it.
function locate(tree, pos) {
  let best = null;
  const visit = (nodes, path) => {
    for (const nd of nodes) {
      if (pos < nd.start || pos >= Math.max(nd.end, nd.start + 1)) continue;
      const p2 = path.concat([nd]);
      best = p2;
      for (const list of childLists(nd)) visit(list, p2);
    }
  };
  visit(tree, []);
  return best || [];
}

function walk(tree, fn, parents = []) {
  for (const nd of tree) {
    fn(nd, parents);
    for (const list of childLists(nd)) walk(list, fn, parents.concat([nd]));
  }
}

module.exports = { parse, locate, walk, childLists, oneLine };
