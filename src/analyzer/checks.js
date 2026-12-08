'use strict';
// Logic view and rule checks for one method.
//   extract(): the method's branches, loops, try/catch, returns and side effects as a compact tree
//   findings: likely bugs found on that tree (rules) and by the condition solver (solver.js)
const logic = require('./logic');
const solver = require('./solver');
const { lineAt } = require('./effects');

const WRITE_METHOD = /^(save|saveAll|saveAndFlush|insert|insertMany|insertOne|update|updateOne|updateMany|upsert|delete|deleteById|deleteAll|deleteMany|remove|removeRange|persist|merge|add|addRange|addAll|create|createMany|bulkCreate|destroy|put|store|flush|commit|execute|executeUpdate|SaveChanges|SaveChangesAsync|Add|AddAsync|AddRange|Update|Remove|bulk_create|bulk_update|add_all)$/;
const WRITE_SQL = /^(INSERT|UPDATE|DELETE|UPSERT|MERGE|SQL|INSERT\/UPDATE)\b/i;
const LOGGING = /^(log|logger|LOG|LOGGER|_log|_logger|console|Console|logging|print|System\.(out|err)|Debug|Trace|e\.printStackTrace|ex\.printStackTrace|printStackTrace)\b|\b(log|logger)\.(error|warn|warning|info|debug|trace|exception|Log\w*)\(/;
const QUANTITY = /stock|balance|quantity|qty|amount|available|inventory|credit|remaining|seats|capacity|count|units|points|limit/i;
// long-running worker loops (one pass per tick / message) are not per-item loops
const POLLING = /^\s*(true|1)\s*$|tick|cancellation|stopping|sleep|poll|delay|running|shutdown|isAlive|!\s*\w*(stop|cancel)/i;
// calls that only read: they do not change the object they are called on
const PURE_CALL = /^(get|is|has|can|should|contains|equals|size|length|count|to[A-Z]|as[A-Z]|find|lookup|peek|keys|values|items|startswith|endswith|format|strip|lower|upper|trim|stream|map|filter|orElse|of|valueOf|hashCode|compare|matches|debug|info|warn|warning|error|trace|log)/i;
const TX_BODY = /\bBeginTransaction(Async)?\b|\bTransactionScope\b|\$transaction\s*\(|transaction\.atomic|\bstartTransaction\s*\(|\bsession\.begin\s*\(|\bwithTransaction\s*\(|\bTransactionTemplate\b|\btransactionTemplate\.execute/;

function isTransactional(u, m) {
  const anns = [].concat(m.annotations || [], u.annotations || []).map(a => a.name);
  if (anns.some(a => /^(Transactional|TransactionAttribute|transaction\.atomic|atomic)$/.test(a))) return true;
  return TX_BODY.test(m.body || '');
}
function afterCommitAware(u, m) {
  const anns = [].concat(m.annotations || []).map(a => a.name);
  return anns.includes('TransactionalEventListener') || /afterCommit|registerSynchronization|on_commit\s*\(|outbox/i.test(m.body || '');
}

// Effects caused by one event, following helper calls (bounded).
function makeEffectsOf(units) {
  const byName = new Map();
  for (const u of units) if (u.kind !== 'module') { if (!byName.has(u.name)) byName.set(u.name, u); }
  const memo = new Map();
  function effectsOfMethod(u, m, depth, seen) {
    const key = `${u.file}#${u.name}#${m.name}`;
    if (memo.has(key)) return memo.get(key);
    if (seen.has(key) || depth > 4) return [];
    seen.add(key);
    const out = [];
    for (const ev of m.events || []) out.push(...effectsOfEvent(u, ev, depth + 1, seen));
    memo.set(key, out);
    return out;
  }
  function effectsOfEvent(u, ev, depth = 0, seen = new Set()) {
    if (ev.kind === 'effect') {
      const text = ev.type === 'http' || ev.type === 'rpc' ? `${ev.ext.verb} ${ev.ext.path}` : (ev.text || ev.type);
      return [{ type: ev.type, write: ev.type === 'sql' ? WRITE_SQL.test(text) : ev.type !== 'http' || ev.ext.verb !== 'GET', text, direct: depth <= 1 }];
    }
    if (ev.kind === 'celery') return [{ type: 'msg', write: true, text: `enqueue ${ev.task}`, direct: depth <= 1 }];
    let t = null, meth = null;
    if (ev.kind === 'self') { t = u; meth = ev.method; }
    else if (ev.kind === 'call' && ev.target) { t = ev.target; meth = ev.targetMethod || ev.method; }
    if (!t) return [];
    const via = `${t === u ? 'this' : t.name}.${String(meth || '').split('.').pop()}()`;
    if (t.role && t.role.kind === 'repository' && t !== u) {
      const name = String(meth || '').split('.').pop();
      const deep = (t.methods.find(x => x.name === name) || {}).events;
      if (!deep || !deep.length) return [{ type: 'sql', write: WRITE_METHOD.test(name) || /^(save|insert|update|delete|remove|create|add|persist|upsert|bulk)/i.test(name), text: via, via }];
    }
    const tm = t.methods.find(x => x.name === String(meth || '').split('.').pop());
    if (!tm) return [];
    return effectsOfMethod(t, tm, depth, seen).map(e => Object.assign({}, e, { via: e.via || via }));
  }
  return { effectsOfEvent, effectsOfMethod, byName };
}

const TYPE_ORDER = { msg: 3, http: 2, rpc: 2, sql: 1, mail: 3 };

// ---------------------------------------------------------------- per method
function analyzeMethod(u, m, ctx) {
  const tree = logic.parse(m.body || '', u.lang);
  const findings = [];
  const line = pos => lineAt(m, pos);
  const add = (rule, severity, title, message, pos, extra) => {
    const ln = typeof pos === 'number' ? line(pos) : m.line;
    if (findings.some(f => f.rule === rule && f.line === ln)) return;
    findings.push(Object.assign({ rule, severity, title, message, line: ln, method: m.name }, extra || {}));
  };

  // events with their effects, in source order
  const events = (m.events || []).filter(ev => ev.pos >= 0 && ev.kind !== 'ignored').map(ev => ({ ev, fx: ctx.fx.effectsOfEvent(u, ev) })).sort((a, b) => a.ev.pos - b.ev.pos);
  const placed = events.map(e => ({ ...e, path: logic.locate(tree, e.ev.pos) }));

  // ---- rule: database writes / remote calls inside loops
  for (const e of placed) {
    const loop = e.path.find(nd => nd.t === 'loop' && e.ev.pos >= (nd.bodyStart != null ? nd.bodyStart : nd.headEnd) && !POLLING.test(nd.head || ''));
    if (!loop) continue;
    const sqlW = e.fx.find(f => f.type === 'sql' && f.write), sqlR = e.fx.find(f => f.type === 'sql' && !f.write);
    const http = e.fx.find(f => f.type === 'http' || f.type === 'rpc');
    const msg = e.fx.find(f => f.type === 'msg');
    if (sqlW) add('write-in-loop', 'warn', 'Database write inside a loop', `${sqlW.via || sqlW.text} runs once per item of “${short(loop.head, 50)}”. Each pass is a round trip, and a failure halfway leaves part of the data saved. Collect the items and save them in one batch.`, e.ev.pos);
    else if (sqlR) add('query-in-loop', 'info', 'Query inside a loop (N+1)', `${sqlR.via || sqlR.text} runs once per item of “${short(loop.head, 50)}”. Load the data for all items with one query.`, e.ev.pos);
    if (http) add('remote-call-in-loop', 'info', 'Remote call inside a loop', `${http.via || http.text} is called once per item of “${short(loop.head, 50)}”. Slow and fragile for long lists: batch it or call it in parallel with a limit.`, e.ev.pos);
    if (msg && !sqlW) add('publish-in-loop', 'info', 'Message published inside a loop', `${msg.via || msg.text} sends one message per item of “${short(loop.head, 50)}”.`, e.ev.pos);
  }

  // ---- rule: publish before commit / remote call inside a transaction
  const tx = isTransactional(u, m);
  const writes = placed.filter(e => e.fx.some(f => f.type === 'sql' && f.write));
  const pubs = placed.filter(e => e.fx.some(f => f.type === 'msg' || f.type === 'mail'));
  const remotes = placed.filter(e => e.fx.some(f => f.type === 'http' || f.type === 'rpc'));
  if (writes.length && pubs.length && !afterCommitAware(u, m)) {
    const lastWrite = writes[writes.length - 1].ev.pos;
    const early = pubs.find(p => writes.some(w => w.ev.pos > p.ev.pos && !exitsBefore(p, w.ev.pos)));
    const pf = p => p.fx.find(f => f.type === 'msg' || f.type === 'mail');
    if (early) add('publish-before-save', 'error', 'Message sent before the data is saved', `${pf(early).via || pf(early).text} goes out before ${writes[writes.length - 1].fx.find(f => f.type === 'sql').via || 'the database write'}. If the write fails, consumers have already acted on data that does not exist.`, early.ev.pos);
    else if (tx) add('publish-in-transaction', 'warn', 'Message sent before the transaction commits', `${pf(pubs[0]).via || pf(pubs[0]).text} runs inside the transaction of ${m.name}(). The message leaves before the commit: if the commit fails, consumers act on data that was never saved, and they may look for the row before it is visible. Publish after commit (@TransactionalEventListener, an outbox table, or on_commit).`, pubs[0].ev.pos);
  }
  if (tx && remotes.length) {
    const r = remotes[0]; const f = r.fx.find(x => x.type === 'http' || x.type === 'rpc');
    add('remote-call-in-transaction', 'warn', 'Remote call inside a database transaction', `${f.via || f.text} is called while the transaction of ${m.name}() is open. The connection and row locks are held for as long as the remote service takes, and if the transaction rolls back afterwards the remote side effect (e.g. a payment) is not undone.`, r.ev.pos);
  }

  // ---- rule: HTTP without timeout / retry (direct calls in this method)
  for (const e of placed) {
    if (e.ev.kind !== 'effect' || (e.ev.type !== 'http')) continue;
    const stmt = e.path.length ? e.path[e.path.length - 1] : null;
    const stmtText = stmt ? (m.body || '').slice(stmt.start, stmt.end) : '';
    const pyRequests = u.lang === 'python' && /\brequests\.(get|post|put|patch|delete|request|head)\s*\(/.test(stmtText);
    const hasTimeout = /timeout|\bhttpx\./i.test(stmtText) || (!pyRequests && ctx.resilient(u));
    if (pyRequests && !/timeout\s*=/.test(stmtText)) add('http-no-timeout', 'warn', 'HTTP call without a timeout', `requests waits forever by default. Pass timeout=… so a slow ${e.ev.ext.host || 'server'} cannot hang this worker.`, e.ev.pos);
    else if (!hasTimeout) add('http-no-timeout', 'info', 'No timeout or retry found', `${e.ev.ext.verb} ${e.ev.ext.path} to ${e.ev.ext.host || 'a remote service'}: no timeout, retry or circuit breaker was found for this client in its file or the config. If none is set elsewhere, a slow or failing server blocks the caller.`, e.ev.pos);
  }

  // ---- rule: swallowed exceptions
  logic.walk(tree, nd => {
    if (nd.t !== 'try') return;
    for (const c of nd.catches) {
      const hasEffect = placed.some(e => e.ev.pos >= c.start && e.ev.pos < c.end && e.ev.kind !== 'self');
      const broad = !c.param || /^\(?\s*(Exception|Throwable|BaseException|Error|RuntimeException|\w+\s*:\s*any|e|err|error|ex|_)\b(\s+\w+)?\s*\)?$/.test(c.param.trim());
      if (c.empty && !broad) add('swallowed-exception', 'info', 'Exception ignored', `catch (${short(c.param, 40)}) is empty. Fine if this error is expected here; otherwise log it or handle it.`, c.start);
      else if (c.empty) add('swallowed-exception', 'warn', 'Exception swallowed', `catch (${short(c.param, 40) || 'all'}) is empty: the error disappears and the code carries on as if it worked.`, c.start);
      else if (!hasEffect && c.kids.length && c.kids.every(k => k.t === 'stmt' && LOGGING.test(k.text || ''))) add('swallowed-exception', 'info', 'Exception only logged', `catch (${short(c.param, 40) || 'all'}) logs the error and carries on: the caller never learns that it failed.`, c.start);
    }
  });

  // ---- rule: unreachable statements after return / throw
  const term = nodes => {
    if (!nodes || !nodes.length) return false;
    const last = nodes[nodes.length - 1];
    if (last.t === 'return' || last.t === 'throw') return true;
    if (last.t === 'block') return !last.lambda && term(last.kids);
    if (last.t === 'if') return !!last.else && term(last.then) && term(last.else);
    if (last.t === 'try') return !last.fin && term(last.kids) && last.catches.length > 0 && last.catches.every(c => term(c.kids));
    return false;
  };
  const checkBlock = nodes => {
    for (let i = 0; i < nodes.length - 1; i++) {
      const nx = nodes[i + 1];
      if (nx.t === 'break' || nx.def || /^(async\s+)?function\b|^(export\s+)?(class|interface|type|enum)\b/.test(nx.text || '')) continue;
      if (term([nodes[i]])) { add('unreachable-code', 'warn', 'Unreachable code', `This never runs: every path before it ends in return or throw.`, nodes[i + 1].start); break; }
    }
  };
  checkBlock(tree);
  logic.walk(tree, nd => { for (const list of logic.childLists(nd)) checkBlock(list); });

  // ---- rule: duplicate switch labels
  logic.walk(tree, nd => {
    if (nd.t !== 'switch') return;
    const seen = new Map();
    for (const c of nd.cases) {
      const labels = c.label.replace(/^case\s+/, '').split(/\s*,\s*/).map(s => s.trim()).filter(s => s && s !== 'default' && s !== 'else' && s !== '_');
      for (const l of labels) {
        if (seen.has(l)) add('duplicate-case', 'warn', 'Duplicate case', `${l} is handled twice in the switch on ${short(nd.subject, 30)}: the second branch never runs.`, c.start);
        seen.set(l, true);
      }
    }
  });

  // ---- solver: dead branches, shadowed else-ifs, values that can go negative
  ctx.stats.conditions += solve(tree, m, add, ctx);

  // ---- rule (Spring): self-invocation of @Transactional / @Async bypasses the proxy
  if (u.lang === 'java' || u.lang === 'kotlin') {
    for (const e of placed) {
      if (e.ev.kind !== 'self') continue;
      const tm = u.methods.find(x => x.name === e.ev.method);
      const ann = tm && (tm.annotations || []).map(a => a.name).find(a => /^(Transactional|Async|Cacheable|Retryable)$/.test(a));
      if (ann && !(m.annotations || []).some(a => a.name === ann)) add('self-invocation', 'warn', `@${ann} ignored on self-call`, `${m.name}() calls this.${tm.name}() directly. Spring applies @${ann} through a proxy, so the annotation has no effect on this call.`, e.ev.pos);
    }
  }

  return { tree: serialize(tree, placed, m, line), findings };
}

// ---------------------------------------------------------------- solver pass
function solve(tree, m, add, ctx) {
  let count = 0;
  const parsed = new Map();
  const cond = text => { if (!parsed.has(text)) parsed.set(text, solver.parseCondition(text)); return parsed.get(text); };
  const body = m.body || '';

  function assigned(stmtText) {
    const out = new Set();
    const re = /([A-Za-z_$][\w$.]*)\s*(?:[+\-*/]?=(?!=)|\+\+|--)/g; let x;
    while ((x = re.exec(stmtText))) out.add(solver.normTerm(x[1]));
    const re2 = /\.set([A-Z]\w*)\s*\(/g; while ((x = re2.exec(stmtText))) out.add(x[1][0].toLowerCase() + x[1].slice(1));
    const re3 = /([A-Za-z_$][\w$.]*)\.([A-Za-z_]\w*)\s*\(/g; while ((x = re3.exec(stmtText))) if (!PURE_CALL.test(x[2])) out.add(solver.normTerm(x[1]));
    return out;
  }
  const forget = (path, names) => path.filter(f => { const ts = solver.termsOf(f); for (const t of ts) for (const n of names) if (t === n || t.startsWith(n + '.') || (n.startsWith('this.') && (t === n.slice(5) || t.startsWith(n.slice(5) + '.')))) return false; return true; });

  function block(nodes, path) {
    for (const nd of nodes) {
      if (nd.t === 'if') {
        const c = cond(nd.cond); count++;
        const f = c.f;
        const canTrue = solver.satisfiable(path.concat([f]));
        const canFalse = solver.satisfiable(path.concat([solver.not(f)]));
        if (canTrue === false) add('dead-branch', 'error', 'Condition can never be true', `“${short(nd.cond, 70)}” is always false here${path.length ? ' given the checks before it' : ''}, so this branch never runs.`, nd.start, { solver: true });
        else if (canFalse === false && nd.else && nd.else.length) add('dead-else', 'warn', 'Else branch can never run', `“${short(nd.cond, 70)}” is always true here${path.length ? ' given the checks before it' : ''}, so the else part is dead.`, nd.start, { solver: true });
        else if (canFalse === false && path.length) add('redundant-check', 'info', 'Check is always true', `“${short(nd.cond, 70)}” is already guaranteed by the checks before it.`, nd.start, { solver: true });
        if (canTrue !== false) block(nd.then || [], path.concat([f]));
        if (nd.else && canFalse !== false) block(nd.else, path.concat([solver.not(f)]));
        // early exit: what follows runs only when the branch that ended did not run
        // values assigned inside a branch are unknown afterwards
        const thenEnds = endsFlow(nd.then), elseEnds = nd.else ? endsFlow(nd.else) : false;
        const span = list => list && list.length ? body.slice(list[0].start, list[list.length - 1].end) : '';
        const asThen = assigned(span(nd.then)), asElse = assigned(span(nd.else));
        const touches = (g, names) => forget([g], names).length === 0;
        if (thenEnds && !elseEnds) { path = forget(path, asElse); if (!touches(f, asElse)) path = path.concat([solver.not(f)]); }
        else if (elseEnds && !thenEnds) { path = forget(path, asThen); if (!touches(f, asThen)) path = path.concat([f]); }
        else path = forget(forget(path, asThen), asElse);
        continue;
      }
      if (nd.t === 'stmt' || nd.t === 'return') {
        const text = body.slice(nd.start, nd.end);
        negative(nd, text, path);
        const as = assigned(text);
        if (as.size) path = forget(path, as);
        if (nd.kids) block(nd.kids, path);
        continue;
      }
      if (nd.t === 'loop') { const as = assigned(body.slice(nd.start, nd.end)); block(nd.kids || [], forget(path, as)); path = forget(path, as); continue; }
      if (nd.t === 'try') { block(nd.kids, path); for (const c of nd.catches) block(c.kids, []); if (nd.fin) block(nd.fin, []); path = forget(path, assigned(body.slice(nd.start, nd.end))); continue; }
      if (nd.t === 'switch') { for (const c of nd.cases) block(c.kids, path); path = forget(path, assigned(body.slice(nd.start, nd.end))); continue; }
      if (nd.t === 'block') { block(nd.kids || [], path); continue; }
    }
  }
  // a quantity reduced by another value without a guard that keeps it >= 0
  function negative(nd, text, path) {
    const pats = [
      /\.set([A-Z]\w*)\s*\(\s*([\w$.]+)\.get\1\s*\(\s*\)\s*-\s*([\w$.()]+?)\s*\)/,          // o.setStock(o.getStock() - q)
      /([A-Za-z_$][\w$.]*)\s*-=\s*([\w$.()]+)/,                                               // x -= q
      /([A-Za-z_$][\w$.]*)\s*=\s*\1\s*-\s*([\w$.()]+)/                                         // x = x - q
    ];
    let target = null, minus = null, m1;
    if ((m1 = pats[0].exec(text))) { target = `${m1[2]}.${m1[1][0].toLowerCase()}${m1[1].slice(1)}`; minus = m1[3]; }
    else if ((m1 = pats[1].exec(text)) || (m1 = pats[2].exec(text))) { target = m1[1]; minus = m1[2]; }
    if (!target || !QUANTITY.test(target)) return;
    const t = solver.normTerm(target), q = /^\d+(\.\d+)?$/.test(minus) ? null : solver.normTerm(minus);
    const qNum = q ? null : Number(minus);
    // can (t - q) < 0 under the current path?
    const goesNeg = q ? solver.parseCondition(`${t} - ${q} < 0`).f : solver.parseCondition(`${t} < ${qNum}`).f;
    const r = solver.satisfiable(path.concat([goesNeg]));
    count++;
    if (r === true) add('can-go-negative', 'warn', 'Value can go negative', `${short(target, 40)} is reduced by ${short(minus, 30)} with no check that it stays at or above zero${path.length ? ' (the checks before it do not rule this out)' : ''}. Guard it, e.g. if (${short(target, 30)} < ${short(minus, 20)}) throw …`, nd.start, { solver: true });
  }
  block(tree, []);
  return count;
}
// true when the event sits in an if-branch that returns/throws before reaching pos
function exitsBefore(e, pos) {
  for (const a of e.path) {
    if (a.t !== 'if' || (pos >= a.start && pos < a.end)) continue;
    const inThen = (a.then || []).some(k => e.ev.pos >= k.start && e.ev.pos < k.end);
    if (endsFlow(inThen ? a.then : a.else)) return true;
  }
  return false;
}
function endsFlow(nodes) {
  if (!nodes || !nodes.length) return false;
  const last = nodes[nodes.length - 1];
  if (['return', 'throw', 'break', 'continue'].includes(last.t)) return true;
  if (last.t === 'block') return !last.lambda && endsFlow(last.kids);
  if (last.t === 'if') return !!last.else && endsFlow(last.then) && endsFlow(last.else);
  return false;
}

// ---------------------------------------------------------------- compact tree for the viewer
// node: {t, l(line), c(cond/head/text), k(kids), e(else), x(catches), f(finally), s(cases), fx(effects)}
function serialize(tree, placed, m, line) {
  let budget = 220;
  const fxIn = (a, b) => placed.filter(e => e.ev.pos >= a && e.ev.pos < b);
  const fxList = list => list.map(e => {
    const f = e.fx[0];
    const kind = e.ev.kind === 'self' ? 'self' : e.ev.kind === 'call' ? 'call' : 'effect';
    const target = e.ev.target && e.ev.target.role ? e.ev.target.name : null;
    const text = e.ev.kind === 'effect' ? (f ? f.text : e.ev.type) : e.ev.kind === 'self' ? `this.${e.ev.method}()` : e.ev.kind === 'celery' ? `enqueue ${e.ev.task}` : `${(e.ev.recv ? e.ev.recv.replace(/^_+/, '') + '.' : '')}${String(e.ev.method || e.ev.fn || '').split('.').pop()}()`;
    const types = Array.from(new Set(e.fx.map(x => x.type)));
    return { k: kind, t: e.ev.kind === 'effect' ? e.ev.type : (types.sort((a, b) => (TYPE_ORDER[b] || 0) - (TYPE_ORDER[a] || 0))[0] || 'call'), x: text, to: target, l: line(e.ev.pos), w: e.fx.some(x => x.type === 'sql' && x.write) || undefined };
  });
  const used = new Set();
  function conv(nodes) {
    const out = [];
    for (const nd of nodes) {
      if (budget-- <= 0) break;
      if (nd.t === 'block' && !nd.text) { out.push(...conv(nd.kids || [])); continue; }
      const childStart = [nd.then, nd.else, nd.kids, ...(nd.catches || []).map(c => c.kids), nd.fin, ...(nd.cases || []).map(c => c.kids)].filter(Boolean).flat().reduce((a, k) => Math.min(a, k.start), Infinity);
      const own = fxIn(nd.start, Math.min(nd.end, nd.headEnd || nd.end, childStart)).filter(e => !used.has(e)); own.forEach(e => used.add(e));
      const o = { t: nd.t, l: line(nd.start) };
      if (nd.t === 'if') { o.c = nd.cond; o.k = conv(nd.then || []); if (nd.else) o.e = conv(nd.else); }
      else if (nd.t === 'loop') { o.c = nd.head; o.n = nd.kind; o.k = conv(nd.kids || []); }
      else if (nd.t === 'try') { o.k = conv(nd.kids || []); o.x = nd.catches.map(c => ({ c: c.param, l: line(c.start), empty: c.empty || undefined, k: conv(c.kids) })); if (nd.fin) o.f = conv(nd.fin); }
      else if (nd.t === 'switch') { o.c = nd.subject; o.s = nd.cases.map(c => ({ c: c.label, l: line(c.start), k: conv(c.kids) })); }
      else { o.c = short(nd.text || '', 120); if (nd.kids) o.k = conv(nd.kids); }
      const rest = fxIn(nd.start, nd.end).filter(e => !used.has(e));
      if (nd.t === 'stmt' || nd.t === 'return' || nd.t === 'throw' || nd.t === 'block') { rest.forEach(e => used.add(e)); own.push(...rest); }
      if (own.length) o.fx = fxList(own);
      // keep plain statements only when they matter
      if (nd.t === 'stmt' && !o.fx && !(o.k && o.k.length)) { budget++; continue; }
      if (nd.t === 'block' && !o.fx && !(o.k && o.k.length)) { budget++; continue; }
      if (o.k && !o.k.length) delete o.k;
      out.push(o);
    }
    return out;
  }
  const out = conv(tree);
  const loose = placed.filter(e => !used.has(e));
  if (loose.length) out.push({ t: 'stmt', l: line(loose[0].ev.pos), c: '', fx: fxList(loose) });
  return out;
}

function short(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

module.exports = { analyzeMethod, makeEffectsOf, isTransactional };
