'use strict';
// A small SMT-style checker for branch conditions.
//
// Conditions are parsed into boolean formulas over three kinds of atoms:
//   * opaque boolean atoms (method calls, flags):           isActive(), order.paid
//   * equalities with constants (strings, null, enums):     status == "PAID", x != null
//   * linear comparisons of at most two numeric terms:      stock < qty, amount > 0, a - b >= 10
// A formula is turned into disjunctive normal form (capped), and each conjunction is decided
// exactly: booleans by consistency, constants by value sets, numbers with difference logic over
// the reals (Bellman-Ford negative-cycle check, strict bounds tracked separately). Anything the parser does not understand
// becomes an opaque atom, so "unsatisfiable" answers are sound; "satisfiable" may be optimistic.

// ------------------------------------------------------------------ terms
function normTerm(s) {
  return String(s).replace(/\s+/g, '')
    .replace(/^self\./, 'this.')
    .replace(/\.get([A-Z])(\w*)\(\)/g, (m, a, b) => '.' + a.toLowerCase() + b)
    .replace(/^get([A-Z])(\w*)\(\)$/, (m, a, b) => a.toLowerCase() + b)
    .replace(/\?\./g, '.')
    .replace(/!!/g, '')
    .replace(/\.(Count|Length|length|size\(\)|count\(\))$/, '.size');
}

// ------------------------------------------------------------------ tokenizer
function tokenize(s) {
  const out = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)[lLfFdDmM]?|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(===|!==|==|!=|<=|>=|&&|\|\||<|>|!|\(|\)|\+|-|\*|\/|%)|\b(and|or|not|is|in)\b|([A-Za-z_$][\w$]*(?:\s*(?:\.|\?\.|!!\.)\s*[A-Za-z_$][\w$]*|\s*\((?:[^()]|\([^()]*\))*\)|\s*\[[^\]]*\])*)|(\S))/gy;
  let m;
  while (re.lastIndex < s.length && (m = re.exec(s))) {
    if (m[0].trim() === '') break;
    if (m[1] != null) out.push({ k: 'num', v: Number(m[1]) });
    else if (m[2] != null) out.push({ k: 'str', v: m[2].slice(1, -1) });
    else if (m[3] != null) out.push({ k: 'op', v: m[3] });
    else if (m[4] != null) out.push({ k: 'op', v: { and: '&&', or: '||', not: '!', is: 'is', in: 'in' }[m[4]] });
    else if (m[5] != null) out.push({ k: 'id', v: m[5].replace(/\s+/g, '') });
    else out.push({ k: 'bad', v: m[6] });
  }
  return out;
}

const CONSTS = { null: null, None: null, nil: null, undefined: null };
const BOOLS = { true: true, false: false, True: true, False: false };

// ------------------------------------------------------------------ parser -> formula
// formula: {op:'and'|'or', a, b} | {op:'not', a} | {op:'atom', atom} | {op:'const', v}
// atom: {k:'bool', t} | {k:'eq', t, v, neg} | {k:'lin', terms:{t:coef}, c, rel:'<='|'<'|'=='|'!='}  meaning sum(coef*t) rel c
function parseCondition(text) {
  const toks = tokenize(String(text || ''));
  let i = 0, ok = true;
  const peek = () => toks[i], next = () => toks[i++];
  const isOp = v => toks[i] && toks[i].k === 'op' && toks[i].v === v;

  function orE() { let a = andE(); while (isOp('||')) { next(); a = { op: 'or', a, b: andE() }; } return a; }
  function andE() { let a = notE(); while (isOp('&&')) { next(); a = { op: 'and', a, b: notE() }; } return a; }
  function notE() { if (isOp('!')) { next(); return { op: 'not', a: notE() }; } return cmpE(); }
  function cmpE() {
    const start = i;
    const l = sumE();
    // membership tests (x in y, x not in y): one unknown fact
    if (isOp('in') || (isOp('!') && toks[i + 1] && toks[i + 1].v === 'in')) {
      const neg = isOp('!'); if (neg) next(); next(); sumE(); ok = false;
      const a = { op: 'atom', atom: { k: 'bool', t: toks.slice(start, i).filter(x => !(x.k === 'op' && x.v === '!')).map(x => x.v).join(' ') } };
      return neg ? { op: 'not', a } : a;
    }
    const t = peek();
    if (t && t.k === 'op' && ['==', '!=', '===', '!==', '<', '<=', '>', '>=', 'is'].includes(t.v)) {
      next();
      let rel = t.v === '===' ? '==' : t.v === '!==' ? '!=' : t.v;
      if (rel === 'is') { if (isOp('!')) { next(); rel = '!='; } else rel = '=='; }
      let r = sumE();
      let f = compare(l, rel, r, start);
      // chained comparisons (Python): a <= b <= c  means  a <= b and b <= c
      while (peek() && peek().k === 'op' && ['<', '<=', '>', '>=', '==', '!='].includes(peek().v)) {
        const rel2 = next().v, mid = i;
        const r2 = sumE();
        f = { op: 'and', a: f, b: compare(r, rel2, r2, mid) };
        r = r2;
      }
      return f;
    }
    if (l.kind === 'group') return l.f;
    if (l.kind === 'lin' && Object.keys(l.terms).length === 1 && l.c === 0) {
      const [term] = Object.keys(l.terms);
      if (l.terms[term] === 1) return { op: 'atom', atom: { k: 'bool', t: term } };
    }
    if (l.kind === 'const' && typeof l.v === 'boolean') return { op: 'const', v: l.v };
    ok = false;
    return { op: 'atom', atom: { k: 'bool', t: toks.slice(start, i).map(x => x.v).join(' ') } };
  }
  // value: {kind:'lin', terms, c} | {kind:'const', v} | {kind:'group', f}
  function sumE() {
    let a = mulE();
    while (isOp('+') || isOp('-')) {
      const op = next().v; const b = mulE();
      if (a.kind === 'lin' && b.kind === 'lin') a = addLin(a, b, op === '-' ? -1 : 1);
      else { ok = false; a = { kind: 'lin', terms: { [`(${show(a)}${op}${show(b)})`]: 1 }, c: 0 }; }
    }
    return a;
  }
  function mulE() {
    let a = unary();
    while (isOp('*') || isOp('/') || isOp('%')) {
      const op = next().v; const b = unary();
      if (op === '*' && a.kind === 'lin' && b.kind === 'lin' && isConst(b)) a = scale(a, b.c);
      else if (op === '*' && a.kind === 'lin' && b.kind === 'lin' && isConst(a)) a = scale(b, a.c);
      else a = { kind: 'lin', terms: { [`(${show(a)}${op}${show(b)})`]: 1 }, c: 0 };
    }
    return a;
  }
  function unary() {
    if (isOp('-')) { next(); const v = unary(); return v.kind === 'lin' ? scale(v, -1) : v; }
    if (isOp('!')) { next(); const v = unary(); if (v.kind === 'group') return { kind: 'group', f: { op: 'not', a: v.f } }; if (v.kind === 'lin') { const t = Object.keys(v.terms)[0]; return { kind: 'group', f: { op: 'not', a: { op: 'atom', atom: { k: 'bool', t } } } }; } return v; }
    return primary();
  }
  function primary() {
    const t = next();
    if (!t) { ok = false; return { kind: 'const', v: undefined }; }
    if (t.k === 'num') return { kind: 'lin', terms: {}, c: t.v };
    if (t.k === 'str') return { kind: 'const', v: 's:' + t.v };
    if (t.k === 'op' && t.v === '(') { const f = orE(); if (isOp(')')) next(); else ok = false; return { kind: 'group', f }; }
    if (t.k === 'id') {
      if (t.v in CONSTS) return { kind: 'const', v: null };
      if (t.v in BOOLS) return { kind: 'const', v: BOOLS[t.v] };
      if (/^[A-Z][\w]*\.[A-Z][A-Z0-9_]*$/.test(t.v) || /^[A-Z][A-Z0-9_]{2,}$/.test(t.v)) return { kind: 'const', v: 'e:' + t.v.split('.').pop() };
      return { kind: 'lin', terms: { [normTerm(t.v)]: 1 }, c: 0 };
    }
    ok = false;
    return { kind: 'lin', terms: { [`?${t.v}`]: 1 }, c: 0 };
  }
  function compare(l, rel, r, start) {
    if (l.kind === 'group' || r.kind === 'group') { ok = false; return { op: 'atom', atom: { k: 'bool', t: toks.slice(start, i).map(x => x.v).join(' ') } }; }
    if (l.kind === 'const' || r.kind === 'const') {
      const c = l.kind === 'const' ? l : r, o = l.kind === 'const' ? r : l;
      if (o.kind === 'const') return { op: 'const', v: rel === '==' ? o.v === c.v : rel === '!=' ? o.v !== c.v : false };
      const term = Object.keys(o.terms).length === 1 && o.c === 0 && o.terms[Object.keys(o.terms)[0]] === 1 ? Object.keys(o.terms)[0] : `(${show(o)})`;
      if (typeof c.v === 'boolean' && (rel === '==' || rel === '!=')) {
        const f = { op: 'atom', atom: { k: 'bool', t: term } };
        return (rel === '==') === c.v ? f : { op: 'not', a: f };
      }
      if (rel === '==' || rel === '!=') return { op: 'atom', atom: { k: 'eq', t: term, v: c.v, neg: rel === '!=' } };
      ok = false;
      return { op: 'atom', atom: { k: 'bool', t: toks.slice(start, i).map(x => x.v).join(' ') } };
    }
    // linear: l - r rel 0  ->  terms rel c
    const d = addLin(l, r, -1);
    const terms = d.terms; const c = -d.c;
    for (const k of Object.keys(terms)) if (terms[k] === 0) delete terms[k];
    if (!Object.keys(terms).length) { const v = 0; return { op: 'const', v: rel === '<' ? v < c : rel === '<=' ? v <= c : rel === '>' ? v > c : rel === '>=' ? v >= c : rel === '==' ? v === c : v !== c }; }
    if (rel === '>') return { op: 'atom', atom: { k: 'lin', terms: negT(terms), c: -c, rel: '<' } };
    if (rel === '>=') return { op: 'atom', atom: { k: 'lin', terms: negT(terms), c: -c, rel: '<=' } };
    return { op: 'atom', atom: { k: 'lin', terms, c, rel } };
  }
  const isConst = v => v.kind === 'lin' && !Object.keys(v.terms).length;
  const show = v => v.kind === 'lin' ? Object.entries(v.terms).map(([t, k]) => (k === 1 ? '' : k + '*') + t).join('+') + (v.c ? '+' + v.c : '') : String(v.v);
  function addLin(a, b, sign) { const terms = Object.assign({}, a.terms); for (const [t, k] of Object.entries(b.terms)) terms[t] = (terms[t] || 0) + sign * k; return { kind: 'lin', terms, c: a.c + sign * b.c }; }
  function scale(a, k) { const terms = {}; for (const [t, v] of Object.entries(a.terms)) terms[t] = v * k; return { kind: 'lin', terms, c: a.c * k }; }
  function negT(t) { const o = {}; for (const [k, v] of Object.entries(t)) o[k] = -v; return o; }

  let f;
  const whole = () => ({ f: { op: 'atom', atom: { k: 'bool', t: normTerm(String(text)) } }, exact: false });
  try { f = orE(); } catch (e) { return whole(); }
  // anything left over or not understood: the whole condition is one unknown fact (keeps UNSAT answers sound)
  if (i < toks.length || toks.some(t => t.k === 'bad')) return whole();
  return { f, exact: ok };
}

// ------------------------------------------------------------------ NNF / DNF
function nnf(f, neg) {
  if (f.op === 'not') return nnf(f.a, !neg);
  if (f.op === 'const') return { op: 'const', v: neg ? !f.v : f.v };
  if (f.op === 'atom') return { op: 'lit', atom: f.atom, neg: !!neg };
  const op = (f.op === 'and') !== !!neg ? 'and' : 'or';
  return { op, a: nnf(f.a, neg), b: nnf(f.b, neg) };
}
const CAP = 256;
function dnf(f) {
  if (f.op === 'const') return f.v ? [[]] : [];
  if (f.op === 'lit') return [[f]];
  const a = dnf(f.a), b = dnf(f.b);
  if (a === null || b === null) return null;
  if (f.op === 'or') return a.length + b.length > CAP ? null : a.concat(b);
  if (a.length * b.length > CAP) return null;
  const out = [];
  for (const x of a) for (const y of b) out.push(x.concat(y));
  return out;
}

// ------------------------------------------------------------------ conjunction decision
function litToConstraints(l) {
  const a = l.atom;
  if (a.k === 'bool') return { bool: [[a.t, !l.neg]] };
  if (a.k === 'eq') return { eq: [[a.t, a.v, l.neg ? !a.neg : a.neg]] }; // [term, value, isNotEqual]
  // linear
  let rel = a.rel, terms = a.terms, c = a.c;
  if (l.neg) {
    if (rel === '<') { rel = '<='; terms = neg(terms); c = -c; } // !(x < c)  ->  -x <= -c
    else if (rel === '<=') { rel = '<'; terms = neg(terms); c = -c; }
    else if (rel === '==') rel = '!=';
    else if (rel === '!=') rel = '==';
  }
  return { lin: [{ terms, c, rel }] };
}
function neg(t) { const o = {}; for (const [k, v] of Object.entries(t)) o[k] = -v; return o; }

// difference constraints over the reals: edge [u, v, w] means v - u <= w (strict when w.s is 1).
// Weights are pairs {c, s}: s counts strict edges, so a cycle of total c = 0 with any strict edge
// is a contradiction (x < y < x). This is sound whether the values are integers or decimals.
const W = (c, strict) => ({ c, s: strict ? 1 : 0 });
const wAdd = (a, b) => ({ c: a.c + b.c, s: a.s + b.s });
const wLess = (a, b) => a.c < b.c - 1e-12 || (Math.abs(a.c - b.c) <= 1e-12 && a.s > b.s);
const ZERO = W(0, false);

function satConj(lits) {
  const bools = new Map();
  const eqs = new Map();
  const edges = [];
  const nums = new Set(['0']);
  const neqNum = [];
  let unknown = false;
  for (const l of lits) {
    const c = litToConstraints(l);
    for (const [t, v] of c.bool || []) { if (bools.has(t) && bools.get(t) !== v) return { sat: false }; bools.set(t, v); }
    for (const [t, v, isNot] of c.eq || []) {
      const e = eqs.get(t) || { is: undefined, has: false, not: new Set() };
      if (isNot) { if (e.has && e.is === v) return { sat: false }; e.not.add(v); }
      else { if (e.has && e.is !== v) return { sat: false }; if (e.not.has(v)) return { sat: false }; e.is = v; e.has = true; }
      eqs.set(t, e);
    }
    for (const L of c.lin || []) {
      const ts = Object.entries(L.terms).filter(([, k]) => k !== 0);
      let x, y, cc = L.c;
      if (ts.length === 1) {
        const [v, k] = ts[0];
        cc = L.c / Math.abs(k);
        if (k > 0) { x = v; y = '0'; } else { x = '0'; y = v; }
      } else if (ts.length === 2 && ts[0][1] === -ts[1][1]) {
        const k = Math.abs(ts[0][1]); cc = L.c / k;
        if (ts[0][1] > 0) { x = ts[0][0]; y = ts[1][0]; } else { x = ts[1][0]; y = ts[0][0]; }
      } else { unknown = true; continue; }
      nums.add(x); nums.add(y);
      // x - y rel cc
      if (L.rel === '<=') edges.push([y, x, W(cc, false)]);
      else if (L.rel === '<') edges.push([y, x, W(cc, true)]);
      else if (L.rel === '==') { edges.push([y, x, W(cc, false)]); edges.push([x, y, W(-cc, false)]); }
      else if (L.rel === '!=') neqNum.push([x, y, cc]);
    }
  }
  const vars = Array.from(nums);
  const dist = new Map(vars.map(v => [v, ZERO]));
  for (let it = 0; it <= vars.length; it++) {
    let changed = false;
    for (const [u, v, w] of edges) { const nd = wAdd(dist.get(u), w); if (wLess(nd, dist.get(v))) { dist.set(v, nd); changed = true; } }
    if (!changed) break;
    if (it === vars.length) return { sat: false };
  }
  // x - y != c fails only when the bounds pin x - y to exactly c
  for (const [x, y, c] of neqNum) {
    const hi = shortest(vars, edges, y, x), lo = shortest(vars, edges, x, y);
    if (hi && lo && !hi.s && !lo.s && Math.abs(hi.c - c) < 1e-12 && Math.abs(-lo.c - c) < 1e-12) return { sat: false };
  }
  return { sat: true, unknown };
}
function shortest(vars, edges, s, t) {
  const d = new Map(vars.map(v => [v, null])); d.set(s, ZERO);
  for (let it = 0; it < vars.length; it++) for (const [u, v, w] of edges) { const du = d.get(u); if (!du) continue; const nd = wAdd(du, w); if (!d.get(v) || wLess(nd, d.get(v))) d.set(v, nd); }
  return d.get(t);
}

// ------------------------------------------------------------------ API
// sat(formulas[]) -> true | false | null (unknown: too large)
function satisfiable(formulas) {
  let f = { op: 'const', v: true };
  for (const g of formulas) f = { op: 'and', a: f, b: g };
  const d = dnf(nnf(f, false));
  if (d === null) return null;
  for (const conj of d) if (satConj(conj).sat) return true;
  return false;
}
const not = f => ({ op: 'not', a: f });
const and = (a, b) => ({ op: 'and', a, b });

// term names used by a formula (to forget facts when a variable is reassigned)
function termsOf(f, out = new Set()) {
  if (!f) return out;
  const add = t => { out.add(t); const ids = String(t).match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g) || []; ids.forEach(x => { out.add(x); if (x.startsWith('this.')) out.add(x.slice(5)); }); };
  if (f.op === 'atom') { const a = f.atom; if (a.terms) Object.keys(a.terms).forEach(add); else add(a.t); }
  if (f.a) termsOf(f.a, out); if (f.b) termsOf(f.b, out);
  return out;
}

module.exports = { parseCondition, satisfiable, not, and, termsOf, normTerm };
