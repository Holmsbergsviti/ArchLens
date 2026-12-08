'use strict';
// JavaScript / TypeScript: module units (Express, Fastify, Koa, Hono, Next.js, kafkajs,
// amqplib, BullMQ, node-cron) plus class units (NestJS and plain classes).
const path = require('path');
const { prep, lineOf, matchBrace, unquote, firstSentence, docBefore } = require('../text');
const braces = require('./braces');

const HTTP_VERBS = ['get', 'post', 'put', 'delete', 'patch', 'all', 'options', 'head'];

function rangesTop(code, a, b) {
  const out = []; let depth = 0, start = a;
  for (let k = a; k < b; k++) {
    const ch = code[k];
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) { out.push([start, k]); start = k + 1; }
  }
  if (code.slice(start, b).trim()) out.push([start, b]);
  return out.map(([s, e]) => { while (s < e && /\s/.test(code[s])) s++; while (e > s && /\s/.test(code[e - 1])) e--; return [s, e]; });
}

// Given a function expression at [a,b) return body range and params text
function fnBody(p, a, b) {
  const { code, src } = p;
  const t = code.slice(a, b);
  let m = /^(?:async\s+)?function\s*\*?\s*[\w$]*\s*\(/.exec(t) || /^(?:async\s*)?\(/.exec(t) || /^(?:async\s+)?([\w$]+)\s*=>/.exec(t);
  if (!m) return null;
  let paramsText = '', after;
  if (m[0].endsWith('(')) {
    const open = a + m[0].length - 1;
    const close = matchBrace(code, open, '(', ')');
    paramsText = src.slice(open + 1, close);
    after = close + 1;
  } else { paramsText = m[1]; after = a + m[0].length - 2; }
  let k = after;
  while (k < b && code[k] !== '{' && !(code[k] === '=' && code[k + 1] === '>')) k++;
  if (code[k] === '=' && code[k + 1] === '>') {
    k += 2; while (k < b && /\s/.test(code[k])) k++;
    if (code[k] === '{') { const end = matchBrace(code, k); return { start: k + 1, end, paramsText }; }
    return { start: k, end: exprEnd(code, k, b), paramsText };
  }
  if (code[k] === '{') { const end = matchBrace(code, k); return { start: k + 1, end, paramsText }; }
  return null;
}

// end of an expression body (x => a + b): first ; or , at depth 0, a closing bracket, or a line break that does not continue it
function exprEnd(code, k, b) {
  let depth = 0;
  for (let i = k; i < b; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return i; depth--; }
    else if (depth === 0 && (c === ';' || c === ',')) return i;
    else if (depth === 0 && c === '\n') {
      const rest = code.slice(i + 1, i + 120).replace(/^\s+/, '');
      const prev = code.slice(k, i).replace(/\s+$/, '');
      if (!/^[.?:+\-*\/%&|=<>]/.test(rest) && !/[=+\-*\/%&|<>?:,(]$/.test(prev)) return i;
    }
  }
  return b;
}

function resolveImport(fromRel, spec, fileSet) {
  if (!spec.startsWith('.') && !spec.startsWith('/') && !spec.startsWith('@/') && !spec.startsWith('~/') && !spec.startsWith('src/')) return null;
  let base;
  if (spec.startsWith('@/') || spec.startsWith('~/')) base = 'src/' + spec.slice(2);
  else if (spec.startsWith('src/')) base = spec;
  else base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  const exts = ['', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '/index.ts', '/index.js', '/index.tsx'];
  const noExt = base.replace(/\.(js|mjs|cjs)$/, '');
  for (const cand of [base, noExt]) for (const e of exts) if (fileSet.has(cand + e)) return cand + e;
  if (spec.startsWith('@/') || spec.startsWith('~/')) { for (const e of exts) if (fileSet.has(spec.slice(2) + e)) return spec.slice(2) + e; }
  return null;
}

function parseImports(p, rel, fileSet) {
  const imports = {};
  const src = p.src;
  let m;
  const add = (local, spec, member) => {
    const file = resolveImport(rel, spec, fileSet);
    imports[local] = { spec, file, member, pkg: file ? null : spec };
  };
  const reImp = /import\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = reImp.exec(src))) {
    if (m[1]) continue;
    const clause = m[2].trim(); const spec = m[3];
    const def = /^([\w$]+)\s*(?:,|$)/.exec(clause); if (def) add(def[1], spec, 'default');
    const ns = /\*\s+as\s+([\w$]+)/.exec(clause); if (ns) add(ns[1], spec, '*');
    const named = /\{([\s\S]*)\}/.exec(clause);
    if (named) for (const part of named[1].split(',')) { const x = /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part); if (x) add(x[2] || x[1], spec, x[1]); }
  }
  const reReq = /(?:const|let|var)\s+([\w$]+|\{[^}]*\})\s*=\s*(?:await\s+)?require\(\s*['"]([^'"]+)['"]\s*\)(\.[\w$]+)?/g;
  while ((m = reReq.exec(src))) {
    const spec = m[2];
    if (m[1].startsWith('{')) for (const part of m[1].slice(1, -1).split(',')) { const x = /^\s*([\w$]+)(?:\s*:\s*([\w$]+))?\s*$/.exec(part); if (x) add(x[2] || x[1], spec, x[1]); }
    else add(m[1], spec, m[3] ? m[3].slice(1) : '*');
  }
  const reTsReq = /import\s+([\w$]+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = reTsReq.exec(src))) add(m[1], m[2], '*');
  return imports;
}

function moduleName(rel) {
  const parts = rel.split('/');
  let stem = parts[parts.length - 1].replace(/\.[^.]+$/, '');
  if (/^(index|route|page|main|handler)$/.test(stem) && parts.length > 1) {
    const dir = parts.slice(0, -1).filter(x => !/^\(.*\)$|^\[.*\]$/.test(x) || true);
    stem = (dir[dir.length - 1] || stem) + (stem === 'route' ? ' route' : '');
    if (/^\[.*\]$/.test(dir[dir.length - 1]) && dir.length > 1) stem = dir[dir.length - 2] + '/' + dir[dir.length - 1] + (rel.endsWith('route.ts') || rel.endsWith('route.js') ? ' route' : '');
  }
  return stem;
}

function nextRoutePath(rel) {
  let m = /(?:^|\/)pages\/(api\/.*)\.(?:[jt]sx?)$/.exec(rel);
  if (m) return '/' + m[1].replace(/\/index$/, '').replace(/\[\.\.\.(\w+)\]/g, '*').replace(/\[(\w+)\]/g, '{$1}');
  m = /(?:^|\/)app\/(.*)\/route\.(?:[jt]sx?)$/.exec(rel);
  if (m) return '/' + m[1].split('/').filter(s => !/^\(.*\)$/.test(s)).join('/').replace(/\[\.\.\.(\w+)\]/g, '*').replace(/\[(\w+)\]/g, '{$1}');
  return null;
}

function parse(file, text, ctx) {
  const lang = /\.tsx?$|\.mts$|\.cts$/.test(file.rel) ? 'ts' : 'js';
  const p = prep(text, lang);
  const { code, src } = p;
  const imports = parseImports(p, file.rel, ctx.fileSet);
  const parsed = braces.parseFile(p, file);
  const classUnits = parsed.units.filter(u => u.keyword === 'class');
  const interfaces = parsed.units.filter(u => u.keyword === 'interface');
  const classRanges = parsed.classRanges;
  const inClass = idx => classRanges.some(([a, b]) => idx > a && idx < b);

  const unit = {
    kind: 'module', keyword: 'module', lang, file: file.rel, full: file.full, name: moduleName(file.rel), line: 1,
    annotations: [], supers: [], superNames: [], superGenerics: [], fields: {}, methods: [], consts: Object.assign({}, parsed.consts),
    imports, vars: {}, routerVars: new Set(), mounts: [], doc: '', pkg: path.posix.dirname(file.rel), text: src
  };
  const firstDoc = p.docs.find(d => d.start < 200);
  if (firstDoc) unit.doc = firstSentence(firstDoc.text);

  // module-level variables
  let m;
  const reVar = /(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::\s*[^=\n]+)?=\s*([^\n;]+)/g;
  while ((m = reVar.exec(src))) {
    if (inClass(m.index)) continue;
    const init = m[2].trim();
    unit.vars[m[1]] = init;
    if (/^(?:express\s*\(\s*\)|express\.Router\s*\(|Router\s*\(|new\s+Router\s*\(|(?:new\s+)?Koa\b|Fastify\s*\(|fastify\s*\(|new\s+Hono\b|new\s+OpenAPIHono\b|createRouter\s*\()/.test(init)) unit.routerVars.add(m[1]);
    const pre = /new\s+Router\s*\(\s*\{\s*prefix\s*:\s*['"]([^'"]+)['"]/.exec(init);
    if (pre) unit.routerPrefix = pre[1];
  }
  for (const k of ['app', 'router', 'server', 'fastify', 'instance', 'api', 'routes', 'r']) unit.routerVars.add(k);
  for (const n of Object.keys(imports)) if (/^(axios|http|https|fetch|got|request|superagent|client|config)$/i.test(n)) unit.routerVars.delete(n);

  // mounts: app.use('/api/orders', ordersRouter) / app.route('/x', sub) / fastify.register(plugin, { prefix })
  const reUse = /([\w$]+)\.(use|route)\(\s*(['"`])([^'"`]*)\3\s*,\s*([^)]*)\)/g;
  while ((m = reUse.exec(src))) {
    const args = m[5].split(',').map(s => s.trim());
    const target = args[args.length - 1].replace(/\(\)$/, '').split('.')[0];
    unit.mounts.push({ prefix: m[4], local: target });
  }
  const reReg = /\.register\(\s*([\w$.]+)\s*,\s*\{[^}]*prefix\s*:\s*['"`]([^'"`]+)['"`]/g;
  while ((m = reReg.exec(src))) unit.mounts.push({ prefix: m[2], local: m[1].split('.')[0] });

  // ---- top-level functions ----
  const addFn = (name, nameIdx, a, b, paramsText, extra = {}) => {
    if (inClass(nameIdx) && !extra.force) return null;
    const meth = {
      name, line: lineOf(p, nameIdx), endLine: lineOf(p, Math.max(a, b - 1)), annotations: [], params: braces.parseParams(paramsText || '', lang),
      bodyStart: a, bodyEnd: b, body: src.slice(a, b), signature: src.slice(nameIdx, a).replace(/\s+/g, ' ').replace(/[{]\s*$/, '').trim().slice(0, 160),
      doc: firstSentence(docBefore(p, nameIdx - 30 > 0 ? src.lastIndexOf('\n', nameIdx) + 1 : 0)), entries: [], ...extra
    };
    // functions declared inside another function belong to it
    if (!extra.force && unit.methods.some(o => nameIdx > o.bodyStart && nameIdx < o.bodyEnd)) return null;
    for (let i = unit.methods.length - 1; i >= 0; i--) { const o = unit.methods[i]; if (o._at > a && o._at < b && !o.entries.length) unit.methods.splice(i, 1); }
    Object.defineProperty(meth, '_at', { value: nameIdx, enumerable: false });
    unit.methods.push(meth);
    return meth;
  };
  const reFn = /(?:^|\n)[ \t]*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([\w$]+)\s*\(/g;
  while ((m = reFn.exec(code))) {
    const nameIdx = m.index + m[0].indexOf(m[1], m[0].indexOf('function'));
    const open = m.index + m[0].length - 1;
    const close = matchBrace(code, open, '(', ')');
    let k = close + 1; while (k < code.length && code[k] !== '{' && code[k] !== ';') k++;
    if (code[k] !== '{') continue;
    const end = matchBrace(code, k);
    addFn(m[1], nameIdx, k + 1, end, src.slice(open + 1, close));
  }
  const reArrow = /(?:^|\n)[ \t]*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::[^=\n]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::\s*[^=]+)?=>|[\w$]+\s*=>)/g;
  while ((m = reArrow.exec(code))) {
    const nameIdx = m.index + m[0].indexOf(m[1]);
    const exprStart = code.indexOf('=', nameIdx + m[1].length) + 1;
    let s = exprStart; while (/\s/.test(code[s])) s++;
    const fb = fnBody(p, s, code.length);
    if (!fb) continue;
    addFn(m[1], nameIdx, fb.start, fb.end, fb.paramsText);
  }
  const reExp = /(?:module\.)?exports\.([\w$]+)\s*=\s*(?:async\s+)?(?:function\b|\(|[\w$]+\s*=>)/g;
  while ((m = reExp.exec(code))) {
    const nameIdx = m.index + m[0].indexOf(m[1]);
    let s = code.indexOf('=', nameIdx) + 1; while (/\s/.test(code[s])) s++;
    const fb = fnBody(p, s, code.length);
    if (fb) addFn(m[1], nameIdx, fb.start, fb.end, fb.paramsText);
  }
  // object literal methods: module.exports = { async create(req, res) {...}, list: async () => {...} }
  const reObj = /(?:module\.exports|export\s+default|(?:const|let|var)\s+[\w$]+)\s*=?\s*\{/g;
  while ((m = reObj.exec(code))) {
    if (inClass(m.index)) continue;
    const open = m.index + m[0].length - 1;
    const close = matchBrace(code, open);
    for (const [a, b] of rangesTop(code, open + 1, close)) {
      const t = code.slice(a, b);
      let mm = /^(?:async\s+)?\*?\s*([\w$]+)\s*\(/.exec(t);
      if (mm && !/^(if|for|while|switch|function)$/.test(mm[1])) {
        const po = a + mm[0].length - 1; const pc = matchBrace(code, po, '(', ')');
        let k = pc + 1; while (k < b && code[k] !== '{') k++;
        if (code[k] === '{') addFn(mm[1], a + mm[0].indexOf(mm[1]), k + 1, matchBrace(code, k), src.slice(po + 1, pc));
        continue;
      }
      mm = /^([\w$]+)\s*:\s*/.exec(t);
      if (mm) { const fb = fnBody(p, a + mm[0].length, b); if (fb) addFn(mm[1], a, fb.start, fb.end, fb.paramsText); }
    }
  }

  // ---- routes ----
  const reRoute = new RegExp(`([\\w$]+)\\s*\\.\\s*(${HTTP_VERBS.join('|')})\\s*\\(\\s*(['"\`])([^'"\`]*)\\3`, 'gi');
  while ((m = reRoute.exec(src))) {
    const recv = m[1];
    if (!unit.routerVars.has(recv)) continue;
    const pathStr = m[4];
    if (pathStr && !pathStr.startsWith('/') && pathStr !== '*') continue;
    if (/^https?:/.test(pathStr)) continue;
    const open = code.indexOf('(', m.index + m[1].length);
    const close = matchBrace(code, open, '(', ')');
    const args = rangesTop(code, open + 1, close);
    if (args.length < 2) continue;
    const verb = m[2].toUpperCase() === 'ALL' ? 'ANY' : m[2].toUpperCase();
    addRoute(unit, p, verb, pathStr, args.slice(1), m.index, recv);
  }
  // router.route('/x').get(h).post(h)
  const reChain = /([\w$]+)\.route\(\s*(['"`])([^'"`]+)\2\s*\)((?:\s*\.\s*(?:get|post|put|delete|patch)\s*\([^;]*?\))+)/g;
  while ((m = reChain.exec(src))) {
    const chainStart = m.index + m[0].length - m[4].length;
    const reV = /\.\s*(get|post|put|delete|patch)\s*\(/g; let v;
    const chain = code.slice(chainStart, m.index + m[0].length);
    while ((v = reV.exec(chain))) {
      const open = chainStart + v.index + v[0].length - 1;
      const close = matchBrace(code, open, '(', ')');
      addRoute(unit, p, v[1].toUpperCase(), m[3], rangesTop(code, open + 1, close), chainStart + v.index, m[1]);
    }
  }
  // fastify.route({ method: 'GET', url: '/x', handler })
  const reFr = /([\w$]+)\.route\(\s*\{/g;
  while ((m = reFr.exec(code))) {
    const open = m.index + m[0].length - 1; const close = matchBrace(code, open);
    const obj = src.slice(open, close + 1);
    const meth = /method\s*:\s*\[?\s*['"](\w+)['"]/.exec(obj), url = /url\s*:\s*['"]([^'"]+)['"]/.exec(obj);
    if (!meth || !url) continue;
    const h = /handler\s*(?::\s*|\()/.exec(code.slice(open, close));
    let args = [];
    if (h) { const hs = open + h.index + h[0].length - (h[0].endsWith('(') ? h[0].length - 'handler'.length : 0); args = [[h[0].endsWith('(') ? open + h.index + 'handler'.length : hs, close]]; }
    addRoute(unit, p, meth[1].toUpperCase(), url[1], args, m.index, m[1]);
  }

  // ---- Next.js API routes ----
  const nextPath = nextRoutePath(file.rel);
  if (nextPath) {
    for (const meth of unit.methods) {
      if (HTTP_VERBS.includes(meth.name.toLowerCase()) && meth.name === meth.name.toUpperCase()) meth.entries.push({ kind: 'http', verb: meth.name, path: nextPath, framework: 'Next.js' });
    }
    const def = /export\s+default\s+(?:async\s+)?function\s*([\w$]*)\s*\(/.exec(code);
    if (def && /\/pages\/api\/|^pages\/api\//.test(file.rel)) {
      const meth = unit.methods.find(x => x.name === def[1]) || unit.methods[0];
      if (meth) meth.entries.push({ kind: 'http', verb: 'ANY', path: nextPath, framework: 'Next.js' });
    }
    unit.nextRoute = true;
  }

  // ---- consumers ----
  // kafkajs
  const subs = [];
  const reSub = /\.subscribe\(\s*\{([^}]*)\}/g;
  while ((m = reSub.exec(src))) {
    const t = /topics?\s*:\s*(\[[^\]]*\]|[^,}\n]+)/.exec(m[1]);
    if (t) subs.push(...t[1].replace(/^\[|\]$/g, '').split(',').map(s => s.trim()).filter(Boolean));
  }
  const reRun = /\.run\(\s*\{\s*(eachMessage|eachBatch)\s*:\s*/g;
  while ((m = reRun.exec(code))) {
    const fb = fnBody(p, m.index + m[0].length, code.length);
    if (!fb) continue;
    const meth = addFn(m[1], m.index + 1, fb.start, fb.end, fb.paramsText, { force: true });
    if (meth) for (const t of subs.length ? subs : ["'?'"]) meth.entries.push({ kind: 'consumer', broker: 'Kafka', topicExpr: t, framework: 'kafkajs' });
  }
  // amqplib
  const reCons = /([\w$]+)\.consume\(\s*([^,]+),\s*/g;
  while ((m = reCons.exec(code))) {
    const s = m.index + m[0].length;
    const fb = fnBody(p, s, code.length);
    let meth;
    const qx = m[2].trim();
    if (fb) meth = addFn('consume ' + unquote(qx), m.index, fb.start, fb.end, fb.paramsText, { force: true });
    else { const id = /^([\w$.]+)/.exec(src.slice(s, s + 80)); meth = id && unit.methods.find(x => x.name === id[1].split('.').pop()); }
    if (meth) meth.entries.push({ kind: 'consumer', broker: 'RabbitMQ', topicExpr: qx, framework: 'amqplib' });
  }
  // BullMQ worker
  const reWorker = /new\s+Worker\s*(?:<[^>]*>)?\(\s*([^,]+),\s*/g;
  while ((m = reWorker.exec(code))) {
    const s = m.index + m[0].length;
    const fb = fnBody(p, s, code.length);
    const qExpr = src.slice(m.index, s).replace(/^new\s+Worker\s*(?:<[^>]*>)?\(\s*/, '').replace(/,\s*$/, '');
    let meth;
    if (fb) meth = addFn('process ' + unquote(qExpr), m.index, fb.start, fb.end, fb.paramsText, { force: true });
    else { const id = /^([\w$.]+)/.exec(src.slice(s, s + 80)); meth = id && unit.methods.find(x => x.name === id[1].split('.').pop()); }
    if (meth) meth.entries.push({ kind: 'consumer', broker: 'BullMQ', topicExpr: qExpr, framework: 'BullMQ' });
  }
  // ---- schedules ----
  const reCron = /(?:cron\.schedule|schedule\.scheduleJob|scheduleJob|new\s+CronJob|CronJob\.from)\(\s*(?:\{\s*cronTime\s*:\s*)?(['"`])([^'"`]+)\1\s*,\s*(?:onTick\s*:\s*)?/g;
  while ((m = reCron.exec(src))) {
    const s = m.index + m[0].length;
    const fb = fnBody(p, s, code.length);
    let meth;
    if (fb) meth = addFn('cron ' + m[2], m.index, fb.start, fb.end, fb.paramsText, { force: true });
    else { const id = /^([\w$.]+)/.exec(src.slice(s, s + 80)); meth = id && unit.methods.find(x => x.name === id[1].split('.').pop()); }
    if (meth) meth.entries.push({ kind: 'scheduled', expr: m[2], exprKind: 'cron', framework: 'node-cron' });
  }
  const reInt = /setInterval\(\s*/g;
  while ((m = reInt.exec(code))) {
    const s = m.index + m[0].length;
    const fb = fnBody(p, s, code.length);
    let meth, after;
    if (fb) { after = fb.end + 1; meth = addFn('interval', m.index, fb.start, fb.end, fb.paramsText, { force: true }); }
    else { const id = /^([\w$.]+)/.exec(src.slice(s, s + 80)); if (id) { meth = unit.methods.find(x => x.name === id[1].split('.').pop()); after = s + id[0].length; } }
    const ms = /^\s*\)?\s*,\s*([\d_*\s]+)/.exec(src.slice(after || s, (after || s) + 60));
    if (meth && ms) { let v; try { v = Function('"use strict";return (' + ms[1].replace(/_/g, '') + ')')(); } catch (e) { v = null; } meth.entries.push({ kind: 'scheduled', expr: String(v || ms[1]), exprKind: 'fixedRate', framework: 'setInterval' }); }
  }
  // BullMQ repeatable jobs: queue.add('name', data, { repeat: { pattern: '...' } })
  const reRep = /([\w$]+)\.add\(\s*(['"`])([^'"`]+)\2[\s\S]{0,200}?repeat\s*:\s*\{\s*(pattern|cron|every)\s*:\s*(['"`]?)([^,'"`}]+)\5/g;
  while ((m = reRep.exec(src))) {
    const meth = addFn(`repeat ${m[3]}`, m.index, m.index, m.index + m[0].length, '', { force: true });
    if (meth) meth.entries.push({ kind: 'scheduled', expr: m[6].trim(), exprKind: m[4] === 'every' ? 'fixedRate' : 'cron', framework: 'BullMQ' });
  }

  // ---- class units (NestJS / plain classes) ----
  const outUnits = [];
  for (const cu of classUnits) {
    cu.imports = imports; cu.vars = unit.vars; cu.pkg = path.posix.dirname(file.rel);
    const isNest = cu.annotations.length > 0;
    // plain JS class: this.x = importedThing
    for (const meth of cu.methods) {
      if (meth.isCtor) {
        const re = /this\.([\w$]+)\s*=\s*([\w$]+)/g; let a;
        while ((a = re.exec(meth.body))) if (imports[a[2]] && !cu.fields[a[1]]) cu.fields[a[1]] = { name: a[1], type: null, base: null, generics: [], annotations: [], alias: a[2] };
      }
      meth.entries = meth.entries || [];
    }
    cu.isNest = isNest;
    outUnits.push(cu);
  }
  for (const iu of interfaces) { iu.imports = imports; iu.pkg = path.posix.dirname(file.rel); outUnits.push(iu); }
  // `module.exports = new OrderService()` makes the class the module's identity
  const expNew = /(?:module\.exports|export\s+default)\s*=?\s*new\s+([\w$]+)/.exec(src);
  if (expNew) unit.exportsInstanceOf = expNew[1];
  const hasContent = unit.methods.length > 0;
  if (hasContent || !outUnits.length) outUnits.push(unit);
  else unit.empty = true;
  for (const u of outUnits) u.moduleUnit = unit;
  return outUnits;
}

function addRoute(unit, p, verb, routePath, argRanges, idx, recv) {
  const { code, src } = p;
  const last = argRanges[argRanges.length - 1];
  const middlewares = argRanges.slice(0, -1).map(([a, b]) => src.slice(a, b).trim());
  const name = `${verb} ${routePath || '/'}`;
  const entry = { kind: 'http', verb, path: routePath, router: recv, framework: 'router', secured: middlewares.some(x => /auth|jwt|guard|passport|protect|verify|login|session/i.test(x)) };
  if (!last) return;
  const fb = fnBody(p, last[0], last[1]);
  let meth;
  if (fb) {
    meth = { name, line: lineOf(p, idx), endLine: lineOf(p, fb.end), annotations: [], params: braces.parseParams(fb.paramsText, p.lang), bodyStart: fb.start, bodyEnd: fb.end, body: src.slice(fb.start, fb.end), signature: src.slice(idx, last[0]).replace(/\s+/g, ' ').slice(0, 160), doc: '', entries: [entry] };
  } else {
    const ref = src.slice(last[0], last[1]).trim();
    meth = { name, line: lineOf(p, idx), endLine: lineOf(p, idx), annotations: [], params: [], bodyStart: last[0], bodyEnd: last[1], body: '', handlerRef: ref, signature: src.slice(idx, last[1]).replace(/\s+/g, ' ').slice(0, 160), doc: '', entries: [entry] };
  }
  // middleware references become calls before the handler
  meth.middlewares = middlewares;
  unit.methods.push(meth);
}

module.exports = { parse, resolveImport };
