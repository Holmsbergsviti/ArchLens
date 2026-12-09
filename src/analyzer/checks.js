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
// marks a statement that may change what a call returns (see solve/assigned)
const CALLS = '\u0000calls';
const CALL_KEYWORDS = /^(if|for|while|switch|catch|return|throw|new|typeof|await|yield|super|this|function|elif|not|and|or|in|is|print|len|int|float|str|bool|abs|min|max|round|Math|Number|String|Boolean|parseInt|parseFloat)$/;
// a term whose value comes from a call (not a getter the parser already turned into a field)
const isCallTerm = t => /\(/.test(String(t)) || /^await/.test(String(t));
function mutatingCall(text) {
  const code = String(text).replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
  const re = /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*\(/g; let x;
  while ((x = re.exec(code))) if (!CALL_KEYWORDS.test(x[1]) && !PURE_CALL.test(x[1])) return true;
  const re2 = /\.([A-Za-z_]\w*)\s*\(/g;
  while ((x = re2.exec(code))) if (!PURE_CALL.test(x[1])) return true;
  return false;
}
const PURE_CALL = /^(get|is|has|can|should|contains|equals|size|length|count|to[A-Z]|as[A-Z]|find|lookup|peek|keys|values|items|startswith|endswith|format|strip|lower|upper|trim|stream|map|filter|orElse|of|valueOf|hashCode|compare|matches|debug|info|warn|warning|error|trace|log)/i;
const SEEDISH = /seed|demo|fixture|sample_data|populate|migrat|faker|load_?data|bootstrap_?data/i;
const TX_BODY =/\bBeginTransaction(Async)?\b|\bTransactionScope\b|\$transaction\s*\(|transaction\.atomic|\bstartTransaction\s*\(|\bsession\.begin\s*\(|\bwithTransaction\s*\(|\bTransactionTemplate\b|\btransactionTemplate\.execute/;

function isTransactional(u, m) {
  const anns = [].concat(m.annotations || [], u.annotations || []).map(a => a.name);
  if (anns.some(a => /^(Transactional|TransactionAttribute|transaction\.atomic|atomic)$/.test(a))) return true;
  return TX_BODY.test(m.body || '');
}
// A SQLAlchemy Session (sync or async) begins a transaction on first use and
// holds it until commit: the writes a method makes through a session it was
// handed land together, unless the method commits on its own.
function ormSessionTx(u, m) {
  if (u.lang !== 'python') return false;
  return (m.params || []).some(p => /^(Async)?Session$/.test(String(p.type || '').split('.').pop()));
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
      return [{ type: ev.type, write: ev.type === 'sql' ? WRITE_SQL.test(text) : ev.type !== 'http' || ev.ext.verb !== 'GET', text, direct: depth <= 1, ...(ev.queued ? { queued: true } : {}) }];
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
  // seed, demo and fixture code fills a database once: batching and guards do not matter there
  const scratch = SEEDISH.test(m.name) || SEEDISH.test(u.file || '');
  ctx = Object.assign({}, ctx, { scratch });

  // ---- rule: database writes / remote calls inside loops
  // For loop writes a SQLAlchemy session counts as the transaction too: it
  // decides whether a failure halfway leaves part of the data saved.
  const txLoop = isTransactional(u, m) || ormSessionTx(u, m);
  for (const e of placed) {
    if (scratch) break;
    const loop = e.path.find(nd => nd.t === 'loop' && e.ev.pos >= (nd.bodyStart != null ? nd.bodyStart : nd.headEnd) && !POLLING.test(nd.head || ''));
    if (!loop) continue;
    // Staged session changes (session.add/delete) cost no round trip in the loop.
    const sqlW = e.fx.find(f => f.type === 'sql' && f.write && !f.queued), sqlR = e.fx.find(f => f.type === 'sql' && !f.write);
    // A commit inside the loop ends the session's transaction on every pass.
    const commitsInLoop = /\.commit\s*\(/.test((m.body || '').slice(loop.start, loop.end));
    const http = e.fx.find(f => f.type === 'http' || f.type === 'rpc');
    const msg = e.fx.find(f => f.type === 'msg');
    if (sqlW && txLoop && !(commitsInLoop && ormSessionTx(u, m))) add('write-in-loop', 'info', 'Database write inside a loop', `${sqlW.via || sqlW.text} runs once per item of “${short(loop.head, 50)}”. The method runs in a transaction, so a failure rolls everything back; the cost is one round trip per item. Fine for short lists; batch it if the list can be long.`, e.ev.pos);
    else if (sqlW) add('write-in-loop', 'warn', 'Database write inside a loop', `${sqlW.via || sqlW.text} runs once per item of “${short(loop.head, 50)}”, with no transaction around it. Each pass is a round trip, and a failure halfway leaves part of the data saved. Wrap it in a transaction, or collect the items and save them in one batch.`, e.ev.pos);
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

  // ---- money truncated to cents instead of rounded
  moneyTruncation(u, m, add);

  // ---- day counts that leave out the last day
  dayCount(u, m, tree, add, ctx);

  // ---- 32-bit truncation of money or counts (x | 0, toInt(x * y))
  overflow32(u, m, add, ctx);

  // ---- date and time strings without a time zone, in a project that stores time zones
  localDate(u, m, add, ctx);

  // ---- discounts applied once per user-supplied code, with duplicates allowed
  stacking(u, m, tree, add, ctx);

  // ---- Java: Long == Long compares references
  boxedEquality(u, m, add, ctx);

  // ---- moving an amount between two records that may be the same one
  selfTransfer(u, m, add, ctx);

  // ---- a guard on the raw field when a derived one (available = onHand - reserved) exists
  derivedGuard(u, m, add, ctx);

  // ---- cases added where units are counted
  unitMismatch(u, m, add, ctx);

  // ---- a field written without the check another method makes before writing it
  invariantGap(u, m, add, ctx);

  // ---- read, check, then write the read value back (lost update / TOCTOU)
  readCheckWrite(u, m, tree, add, tx);

  // ---- solver: dead branches, shadowed else-ifs, values that can go negative, inputs without a lower bound
  ctx.stats.conditions += solve(tree, m, add, ctx, u);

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
function solve(tree, m, add, ctx, u) {
  let count = 0;
  const parsed = new Map();
  const consts = u ? moduleConsts(u) : {};
  const subst = text => Object.keys(consts).length ? String(text).replace(/(^|[^.\w$])([A-Z][A-Z0-9_]+)\b(?!\s*\()/g, (all, pre, name) => name in consts ? pre + consts[name] : all) : text;
  const cond = text => { if (!parsed.has(text)) parsed.set(text, solver.parseCondition(subst(text))); return parsed.get(text); };
  const body = m.body || '';
  // values that come straight from the request: {name -> {pos, checks: [if nodes], uses: [{nd, path}]}}
  const inputs = inputVars(m, body);
  for (const [v, inp] of Array.from(inputs)) {
    const call = /^\s*(?:await\s+)?(?:[\w$]+\.)*([\w$]+)\s*\(/.exec(inp.rhs || '');
    if (!call) continue;
    if (/positive|natural|unsigned|non_?neg/i.test(call[1])) { inputs.delete(v); continue; }
    const sum = ctx.summary && ctx.summary(call[1]);
    if (sum && sum.positive) inputs.delete(v);
  }

  function assigned(stmtText) {
    const out = new Set();
    const re = /([A-Za-z_$][\w$.]*)\s*(?:[+\-*/]?=(?!=)|\+\+|--)/g; let x;
    while ((x = re.exec(stmtText))) out.add(solver.normTerm(x[1]));
    const re2 = /\.set([A-Z]\w*)\s*\(/g; while ((x = re2.exec(stmtText))) out.add(x[1][0].toLowerCase() + x[1].slice(1));
    const re3 = /([A-Za-z_$][\w$.]*)\.([A-Za-z_]\w*)\s*\(/g; while ((x = re3.exec(stmtText))) if (!PURE_CALL.test(x[2])) out.add(solver.normTerm(x[1]));
    // any call that may change state (or an await, which lets other code run) makes earlier
    // facts about call results stale: f() may return something else the next time it is asked
    if (/\bawait\b|\byield\b/.test(stmtText) || mutatingCall(stmtText)) out.add(CALLS);
    return out;
  }
  const forget = (path, names) => path.filter(f => { const ts = solver.termsOf(f);
    if (names.has && names.has(CALLS) && Array.from(ts).some(isCallTerm)) return false; for (const t of ts) for (const n of names) if (t === n || t.startsWith(n + '.') || (n.startsWith('this.') && (t === n.slice(5) || t.startsWith(n.slice(5) + '.')))) return false; return true; });

  function block(nodes, path) {
    for (const nd of nodes) {
      if (nd.t === 'if') {
        const c = cond(nd.cond); count++;
        const f = c.f;
        for (const [v, inp] of inputs) if (nd.start > inp.pos && wordIn(v, nd.cond)) inp.checks.push({ nd, exact: c.exact, numeric: solver.termsOf(f).has(solver.normTerm(v)) && /[<>]/.test(subst(nd.cond)) });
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
        // a condition that awaits is read afresh each time it is asked; remember nothing about it
        const touches = (g, names) => /\bawait\b/.test(nd.cond) || forget([g], names).length === 0;
        if (thenEnds && !elseEnds) { path = forget(path, asElse); if (!touches(f, asElse)) path = path.concat([solver.not(f)]); }
        else if (elseEnds && !thenEnds) { path = forget(path, asThen); if (!touches(f, asThen)) path = path.concat([f]); }
        else path = forget(forget(path, asThen), asElse);
        continue;
      }
      if (nd.t === 'stmt' || nd.t === 'return') {
        const text = body.slice(nd.start, nd.end);
        if (!ctx.scratch) negative(nd, text, path);
        if (nd.t === 'return' && ctx.onReturn) ctx.onReturn(text, path);
        if (!ctx.scratch && ctx.facts) transition(nd, text, path);
        const code = text.replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
        if (!REPORTING.test(code)) for (const [v, inp] of inputs) if (nd.start > inp.end && wordIn(v, code)) inp.uses.push({ nd, path, text: code });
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
  // UPDATE t SET status = 'X' after checks that only rule out some states (a deny-list):
  // a record in a final state such as 'refunded' or 'cancelled' still gets through
  function transition(nd, text, path) {
    const x = /\bUPDATE\s+["`[]?(\w+)["`\]]?\s+SET\s+(\w+)\s*=\s*'(\w+)'/i.exec(text);
    if (!x || !path.length) return;
    const table = x[1].toLowerCase(), col = x[2], target = x[3];
    const states = ctx.facts.states(table, col);
    const guards = new Set();
    for (const f of path) for (const t of solver.termsOf(f)) if (t === col || t.endsWith('.' + col) || t.endsWith(`["${col}"]`) || t.endsWith(`['${col}']`)) guards.add(t);
    if (!guards.size) return;
    const term = Array.from(guards)[0];
    count++;
    const bad = states.filter(k => k !== target && FINAL_STATE.test(k) && solver.satisfiable(path.concat([solver.parseCondition(`${term} == "${k}"`).f])) === true);
    if (!bad.length) return;
    const allowed = states.filter(k => k !== target && !bad.includes(k) && solver.satisfiable(path.concat([solver.parseCondition(`${term} == "${k}"`).f])) === true);
    add('state-bypass', 'warn', 'State check lets a finished record through', `This sets ${table}.${col} to '${target}', but the checks before it only rule out some states. A record in state ${bad.map(k => `'${k}'`).join(' or ')} passes them too, so it can move from ${bad.map(k => `'${k}'`).join('/')} to '${target}' (for example a refunded ticket that is still checked in, or a cancelled order that is still shipped). Check for the states that are allowed${allowed.length ? ` (${term} == '${allowed[0]}')` : ''} instead of the ones that are not, ideally in the UPDATE itself: … WHERE id = ? AND ${col} = '${allowed[0] || '…'}'.`, nd.start, { solver: true });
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

  // a number from the request that is checked from above (or used in a price) but never from below:
  // a negative value passes every check
  for (const [v, inp] of inputs) {
    if (!inp.uses.length) continue;
    if (inp.checks.some(c => !c.exact)) continue;            // a check we cannot read: do not guess
    const upper = inp.checks.find(c => c.numeric);
    const arith = inp.uses.find(x => new RegExp(`(^|[^\\w.$])${esc(v)}\\s*[*]|[*-]\\s*${esc(v)}\\b`).test(x.text));
    if (!upper && !arith) continue;
    const neg = solver.parseCondition(`${solver.normTerm(v)} < 0`).f;
    const bad = inp.uses.find(x => solver.satisfiable(x.path.concat([neg])) === true);
    count++;
    if (!bad) continue;
    const ex = /qty|quantity|count|units|seats|tickets|days|nights/i.test(v) ? '-3' : '-100';
    if (upper) add('missing-lower-bound', 'warn', 'Input has no lower bound', `${v} comes from the request and is checked with “${short(upper.nd.cond, 60)}”, but nothing stops it from being zero or negative (e.g. ${v} = ${ex}). A negative ${v} passes every check and turns totals, prices or stock changes around. Add a check such as ${v} < 1 → reject.`, upper.nd.start, { solver: true });
    else add('missing-lower-bound', 'warn', 'Input used in arithmetic without a range check', `${v} comes from the request and is used in “${short(arith.text, 60)}” with no check that it is positive (e.g. ${v} = ${ex}). A negative value turns the result around. Reject values below 1 (or 0) first.`, arith.nd.start, { solver: true });
  }
  return count;
}

// numbers named in the file: Python MAX_DAYS = 30, Java static final int MAX = 5, JS const MAX = 5
function moduleConsts(u) {
  if (u._consts) return u._consts;
  const text = u.fileText || u.text || '';
  const out = {}, dup = new Set();
  const put = (k, v) => { if (k in out && out[k] !== v) dup.add(k); out[k] = v; };
  let x;
  const py = /^([A-Z][A-Z0-9_]+)\s*(?::\s*\w+\s*)?=\s*(-?\d+(?:\.\d+)?)\s*(?:#.*)?$/gm;
  while ((x = py.exec(text))) put(x[1], x[2]);
  const cl = /\b(?:const|final|val|readonly|static)\s+(?:[\w<>[\]]+\s+)*?([A-Z][A-Z0-9_]+)\s*(?::\s*\w+\s*)?=\s*(-?\d+(?:\.\d+)?)[lLfFdDmM]?\s*[;\n,]/g;
  while ((x = cl.exec(text))) put(x[1], x[2]);
  for (const k of dup) delete out[k];
  u._consts = out;
  return out;
}

// variables assigned straight from request input, with a name that suggests an amount
const INPUT_SRC = /\brequest\.(form|args|values|json|get_json|data|query_params|POST|GET|params|body|query|getParameter)\b|(^|[^\w.])(form|payload|params|args|body|query|data)\s*(\.get\s*\(|\[)|\breq\.(body|query|params)\b|\bctx\.(request\.body|query|params)\b|\bRequest\.(Form|Query)\b/;
const AMOUNT_NAME = /stock|balance|quantity|qty|amount|price|cost|cents|total|count|units|seats|tickets|points|credit|days|nights|hours|limit|num_|number|deposit|fee|discount/i;
function inputVars(m, body) {
  const out = new Map();
  const lines = /(^|\n)[ \t]*(?:(?:const|let|var|final|val|int|long|double|float|decimal|var)[ \t]+)?([A-Za-z_$][\w$]*)[ \t]*(?::[ \t]*[\w.[\]]+[ \t]*)?=(?![=>])[ \t]*([^\n;]*)/g;
  const count = new Map();
  let x;
  while ((x = lines.exec(body))) {
    const name = x[2];
    count.set(name, (count.get(name) || 0) + 1);
    if (!INPUT_SRC.test(x[3]) || !AMOUNT_NAME.test(name)) continue;
    if (!out.has(name)) out.set(name, { pos: x.index + x[1].length, end: x.index + x[0].length, rhs: x[3], checks: [], uses: [] });
  }
  // const { qty, price } = req.body
  const dz = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(req\.(?:body|query|params)|request\.(?:body|json))/g;
  while ((x = dz.exec(body))) for (const p of x[1].split(',')) {
    const name = p.split(':').pop().split('=')[0].trim();
    if (/^[A-Za-z_$][\w$]*$/.test(name) && AMOUNT_NAME.test(name) && !out.has(name)) { out.set(name, { pos: x.index, end: x.index + x[0].length, checks: [], uses: [] }); count.set(name, 1); }
  }
  // reassigned later (clamped, converted, defaulted): too hard to follow, skip
  for (const k of Array.from(out.keys())) if (count.get(k) > 1 || new RegExp(`\\b(max|abs|clamp|Math\\.max|Math\\.abs|coerceAtLeast)\\s*\\([^)]*\\b${esc(k)}\\b`).test(body)) out.delete(k);
  return out;
}
const REPORTING = /^\s*(?:return\s+)?(?:flash|print|log\w*|logger\.\w+|logging\.\w+|console\.\w+|abort|raise|throw|redirect|render_template|res\.(?:status|send|json)|messages\.\w+)\b/;
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordIn = (v, text) => new RegExp(`(^|[^\\w.$])${esc(v)}\\b`).test(text);

// int(amount * 100): float to cents by cutting off the fraction (19.99 -> 1998)
const TRUNC = [
  /\bint\s*\(\s*([^()\n]*?(?:\([^()\n]*\)[^()\n]*?)?)\s*\*\s*100(?:\.0)?\s*\)/g,
  /\bint\s*\(\s*100(?:\.0)?\s*\*\s*([^()\n]+?)\s*\)/g,
  /\bMath\.(?:floor|trunc)\s*\(\s*([^()\n]+?)\s*\*\s*100\s*\)/g,
  /\bMath\.(?:floor|trunc)\s*\(\s*100\s*\*\s*([^()\n]+?)\s*\)/g,
  /\bparseInt\s*\(\s*([^()\n]+?)\s*\*\s*100\s*\)/g,
  /\(\s*(?:int|long|Int32|Int64)\s*\)\s*\(\s*([^()\n]+?)\s*\*\s*100(?:\.0)?[dDfFmM]?\s*\)/g,
  /\(\s*([^()\n]+?)\s*\*\s*100(?:\.0)?\s*\)\s*\.(?:toInt|toLong|intValue|longValue)\s*\(\s*\)/g,
  /\(\s*([^()\n]+?)\s*\*\s*100(?:\.0)?\s*\)\s*\|\s*0\b/g
];
const MONEY = /money|cent|price|amount|cost|rate|total|fee|balance|pay|charge|dollar|euro|usd|eur|wallet|tax|discount|refund|deposit/i;
function moneyTruncation(u, m, add) {
  const body = m.body || '';
  if (!/100/.test(body)) return;
  const fix = { python: 'round(x * 100) or Decimal(x).quantize(…)', java: 'Math.round(x * 100) or BigDecimal.setScale(2, RoundingMode.HALF_UP)', kotlin: '(x * 100).roundToLong() or BigDecimal', cs: 'Math.Round(x * 100) or decimal', js: 'Math.round(x * 100)', ts: 'Math.round(x * 100)' }[u.lang] || 'rounding';
  for (const re of TRUNC) {
    re.lastIndex = 0; let x;
    while ((x = re.exec(body))) {
      const what = x[1] || '';
      if (/round/i.test(what)) continue;
      const lineText = body.slice(body.lastIndexOf('\n', x.index) + 1, body.indexOf('\n', x.index) >>> 0);
      if (!MONEY.test(what) && !MONEY.test(m.name) && !MONEY.test(lineText) && !/float|double|parseFloat|Number\(/i.test(body)) continue;
      add('money-truncation', 'warn', 'Money truncated instead of rounded', `${short(x[0], 50)} cuts the fraction off. Floating point stores 19.99 as 19.98999…, so it becomes 1998 cents: amounts lose a cent. Round instead: ${fix}.`, x.index);
    }
  }
}

// (end - start).days counts the nights between two dates, not the days of an inclusive range
const DAYS_DIFF = /\(\s*([\w.$[\]"']+)\s*-\s*([\w.$[\]"']+)\s*\)\s*\.\s*(days|Days|TotalDays)\b|\bChronoUnit\.DAYS\.between\s*\(|\bDAYS\.between\s*\(|\bdifferenceIn(?:Calendar)?Days\s*\(|\bPeriod\.between\s*\([^)]*\)\.(?:getDays\(\)|days)|\)\s*\/\s*(?:86400000|864e5|86_400_000|\(\s*1000\s*\*\s*60\s*\*\s*60\s*\*\s*24\s*\)|\(\s*24\s*\*\s*60\s*\*\s*60\s*\*\s*1000\s*\))|\.Subtract\([^)]*\)\.(?:Days|TotalDays)\b/;
const BILLING = /bill|charge|rental|rent|price|cost|fee|invoice|pay|total|inclusive|first and last|each day|per day|daily/i;
function dayCount(u, m, tree, add, ctx) {
  const body = m.body || '';
  if (!DAYS_DIFF.test(body)) return;
  const context = `${m.name} ${m.doc || ''} ${body.slice(0, 400)}`;
  logic.walk(tree, nd => {
    if (nd.t !== 'return' && nd.t !== 'stmt') return;
    const text = body.slice(nd.start, nd.end);
    const d = DAYS_DIFF.exec(text);
    if (!d) return;
    if (/[<>]=?|==|!=/.test(text.replace(/=>|->/g, ''))) return;               // a comparison, not a count
    if (/\+\s*1\b|1\s*\+/.test(text)) return;                                    // already inclusive
    let target = m.name;
    if (nd.t === 'stmt') { const a = /^\s*(?:(?:const|let|var|val|int|long)\s+)?([\w$.]+)\s*=(?!=)/.exec(text); if (!a) return; target = a[1]; }
    const name = `${target} ${m.name}`;
    if (!/day/i.test(name) || /night/i.test(name + ' ' + (m.doc || ''))) return;
    const callers = (ctx.callers && ctx.callers(u, m)) || [];
    const usedBy = callers.length ? ` Used by ${callers.slice(0, 3).map(c => `${c.unit}.${c.method}() (${c.file.split('/').pop()}:${c.line})`).join(', ')}.` : '';
    const billed = BILLING.test(context) || callers.some(c => /\*/.test(c.text || ''));
    add('day-off-by-one', billed ? 'warn' : 'info', 'Day count leaves out the last day', `${short(d[0], 40)} counts the days between the two dates, not the days from the first to the last one: the same day gives 0 and a 3-day range gives 2. If both the first and the last day count (rentals, bookings, per-day billing), add 1.${usedBy}`, nd.start);
  });
}

// SELECT balance … if balance < x … UPDATE … SET balance = ? (with the value read earlier)
function readCheckWrite(u, m, tree, add, tx) {
  const body = m.body || '';
  if (!/\bUPDATE\b/i.test(body) || !/\bSELECT\b/i.test(body)) return;
  if (/FOR\s+(NO\s+KEY\s+)?UPDATE|select_for_update|with_for_update|\bUPDLOCK\b|LockModeType|SERIALIZABLE|\bforUpdate\s*\(|lockForUpdate/i.test(body)) return;
  if ((m.annotations || []).some(a => /^Lock$/.test(a.name))) return;
  const reads = [];
  const sel = /\bSELECT\s+([\s\S]{1,200}?)\s+FROM\s+["`[]?(\w+)/gi; let x;
  while ((x = sel.exec(body))) reads.push({ pos: x.index, table: x[2].toLowerCase(), cols: x[1].split(',').map(c => c.trim().split(/\s+/)[0].split('.').pop().toLowerCase()) });
  const upd = /\bUPDATE\s+["`[]?(\w+)["`\]]?\s+SET\s+([^"'`;]{1,300})/gi;
  while ((x = upd.exec(body))) {
    const table = x[1].toLowerCase(), pos = x.index;
    for (const a of x[2].split(/\bWHERE\b/i)[0].split(',')) {
      const s = /^\s*(\w+)\s*=\s*(\?|%s|%\(\w+\)s|:\w+|\$\d+|@\w+)\s*$/.exec(a);
      if (!s) continue;
      const col = s[1].toLowerCase();
      const r = reads.filter(rd => rd.pos < pos && rd.table === table && (rd.cols.includes(col) || rd.cols.includes('*'))).pop();
      if (!r) continue;
      const stmt = logic.locate(tree, pos).filter(nd => nd.t === 'stmt' || nd.t === 'return').pop();
      const callText = stmt ? body.slice(stmt.start, stmt.end) : body.slice(pos, pos + 300);
      const fromRead = new RegExp(`${esc(s[1])}\\W{0,4}\\s*[-+]|[-+]\\s*\\w*\\W{0,3}${esc(s[1])}`, 'i').test(callText.slice(callText.indexOf(x[0].slice(0, 20)) + x[0].length));
      let checked = null;
      logic.walk(tree, nd => { if (!checked && nd.t === 'if' && nd.start > r.pos && nd.start < pos && new RegExp(`\\b${esc(s[1])}\\b`, 'i').test(nd.cond)) checked = nd; });
      if (!fromRead && !checked && !QUANTITY.test(col)) continue;
      const between = body.slice(r.pos, pos);
      const txAfterRead = /\bwith\s+[\w.]*(?:transaction|atomic|begin)\w*\s*\(|\bBEGIN\b|\.begin\s*\(|\$transaction|TransactionScope|BeginTransaction|startTransaction|transaction\.atomic|\.transaction\s*\(/i.test(between);
      const where = txAfterRead ? ' The read happens before the transaction starts, so the transaction does not protect it.' : tx ? ' A transaction alone does not lock the row that was read.' : '';
      const sev = fromRead || checked ? 'warn' : 'info';
      add('lost-update', sev, checked ? 'Check-then-write race on a balance' : 'Lost update: value written back from an earlier read',
        `${table}.${s[1]} is read (line ${lineAt(m, r.pos)})${checked ? `, checked with “${short(checked.cond, 50)}”` : ''}, and then overwritten with a value computed from that read. Two requests at the same time both read the same old value and both pass the check: the second write wipes out the first (money or stock is created or lost).${where} Do it in one statement: UPDATE ${table} SET ${s[1]} = ${s[1]} - ? WHERE … AND ${s[1]} >= ?, then check the affected row count (or SELECT … FOR UPDATE).`,
        pos);
    }
  }
}

const FINAL_STATE = /^(refunded|cancell?ed|void(ed)?|deleted|expired|revoked|rejected|failed|closed|archived|returned|charged_?back|disputed|banned|used|redeemed|checked_?in|completed|fulfilled|delivered|shipped|paid_?out|settled|withdrawn)$/i;

// facts about the whole service: known states of status-like columns, helpers that truncate to 32 bits, time zones
function makeFacts(units) {
  const states = new Map(), truncators = new Set(), zoneHelpers = new Set();
  const put = (k, v) => { if (!states.has(k)) states.set(k, new Set()); states.get(k).add(v); };
  let tzField = false;
  const seen = new Set();
  for (const u of units) {
    const text = u.fileText || u.text || '';
    if (seen.has(text)) continue; seen.add(text);
    if (u.lang === 'java' || u.lang === 'kotlin' || u.lang === 'cs') u._typedText = true;
    let x;
    const upd = /\bUPDATE\s+["`[]?(\w+)["`\]]?\s+SET\s+(\w+)\s*=\s*'(\w+)'/gi;
    while ((x = upd.exec(text))) { put(`${x[1].toLowerCase()}.${x[2]}`, x[3]); put(x[2], x[3]); }
    const inl = /\b(\w+)\s+(?:NOT\s+)?IN\s*\(\s*('\w+'(?:\s*,\s*'\w+')*)\s*\)/gi;
    while ((x = inl.exec(text))) for (const v of x[2].match(/'(\w+)'/g)) put(x[1], v.slice(1, -1));
    const cmp = /\.(status|state|phase|stage)\s*(?:[!=]==?|is not|is)\s*['"](\w+)['"]/g;
    while ((x = cmp.exec(text))) put(x[1], x[2]);
    const tr = /function\s+([\w$]+)\s*\(\s*([\w$]+)\s*\)\s*\{\s*return\s+(?:\2\s*(?:\|\s*0|>>>?\s*0)|~~\s*\2)\s*;?\s*\}|(?:const|let|var)\s+([\w$]+)\s*=\s*\(?\s*([\w$]+)\s*\)?\s*=>\s*\(?\s*(?:\4\s*(?:\|\s*0|>>>?\s*0)|~~\s*\4)\s*\)?\s*[;\n]/g;
    while ((x = tr.exec(text))) truncators.add(x[1] || x[3]);
    if (/\b(time_?zone|tz_?name)\b/i.test(text)) tzField = true;
    const zh = /(?:function\s+|(?:const|let|var|def)\s+)([\w$]*(?:[Zz]oned|[Tt]o[Uu]tc|[Ff]rom[Zz]one|[Ii]n[Zz]one|tz_?localize|make_aware|localize)[\w$]*)/g;
    while ((x = zh.exec(text))) zoneHelpers.add(x[1]);
  }
  // Java/Kotlin records and classes: component types and derived quantities (available() { return onHand - reserved; })
  const types = new Map(), derived = [], conversions = [], invariants = [];
  for (const text of seen) {
    let x;
    const rec = /\brecord\s+([A-Z]\w*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/g;
    while ((x = rec.exec(text))) {
      const comps = {};
      for (const part of x[2].split(',')) { const t = /([\w.<>[\]?]+)\s+(\w+)\s*$/.exec(part.replace(/@\w+(\([^)]*\))?/g, '').trim()); if (t) comps[t[2]] = t[1]; }
      types.set(x[1], comps);
    }
    const cls = /\bclass\s+([A-Z]\w*)[^{]*\{([\s\S]*?)\n\}/g;
    while ((x = cls.exec(text))) {
      const comps = types.get(x[1]) || {};
      const fld = /^\s*(?:private|protected|public)?\s*(?:final\s+)?([A-Z][\w.<>]*)\s+(\w+)\s*[;=]/gm; let y;
      while ((y = fld.exec(x[2]))) comps[y[2]] = y[1];
      types.set(x[1], comps);
    }
    // derived quantities: available() { return onHand - reserved; }, get available() { … }, def available(self): return self.on_hand - self.reserved
    const dv = /\b(?:get\s+|def\s+|fun\s+)?([A-Za-z_]\w*)\s*\(\s*(?:self)?\s*\)\s*(?::\s*\w+\s*)?(?:->\s*\w+\s*)?(?:\{\s*return\s+|=\s*|:\s*\n?\s*return\s+)(?:this\.|self\.)?(?:get)?([A-Za-z_]\w*)(?:\(\))?\s*-\s*(?:this\.|self\.)?(?:get)?([A-Za-z_]\w*)(?:\(\))?\s*;?/g;
    while ((x = dv.exec(text))) if (!/^(if|for|while|return|new|elif)$/.test(x[1]) && x[2] !== x[3]) derived.push({ name: x[1].replace(/^get(?=[A-Z])/, ''), plus: x[2], minus: x[3] });
    // pack-size conversions: unitsPerCase, units_per_case, caseSize, pack_size, unitsInBox, conversionFactor
    const cv = /\b([A-Za-z]+?)(?:Per|_per_|In|_in_)(Case|Pack|Box|Carton|Pallet|Crate|Bundle|Dozen|Package|Bag|Roll|case|pack|box|carton|pallet|crate|bundle|dozen|package|bag|roll)s?\b|\b(case|pack|box|carton|pallet|crate|bundle|package|bag|roll)_?(?:[Ss]ize|[Qq]ty|[Qq]uantity|[Cc]ount|[Ff]actor)\b/g;
    while ((x = cv.exec(text))) {
      const from = (x[2] || x[3]).toLowerCase();
      if (!conversions.some(c => c.name === x[0])) conversions.push({ name: x[0], to: x[1] ? x[1].replace(/s$/, '').toLowerCase() : 'unit', from });
    }
  }
  // invariants from guards: if (next < current.reserved()) throw …; … withOnHand(next)  ->  onHand >= reserved
  for (const u of units) for (const m of u.methods || []) {
    const body = m.body || '';
    let x;
    const g = /\bif\s*\(\s*(\w+)\s*(<|<=)\s*(\w+)\.(?:get)?([A-Za-z]\w*)\s*\(\s*\)\s*\)\s*\{?\s*(?:throw|return)/g;
    while ((x = g.exec(body))) {
      const after = body.slice(x.index);
      const w = new RegExp(`\\b(?:with|set)([A-Z]\\w*)\\s*\\((?:[^;()]*,\\s*)*${x[1]}\\s*\\)`).exec(after);
      if (w) invariants.push({ field: w[1][0].toLowerCase() + w[1].slice(1), other: x[4][0].toLowerCase() + x[4].slice(1), where: `${u.name}.${m.name}()`, method: m });
    }
  }
  return {
    types, derived, conversions, invariants,
    states: (table, col) => Array.from(new Set([...(states.get(`${table}.${col}`) || []), ...(states.get(col) || [])])),
    truncators, tzField, zoneHelpers
  };
}

// what a helper guarantees about its result, from its return statements (solver-checked)
//   positive: every return is either "nothing" (null, undefined, 0, false) or a number proved > 0
function summarize(u, m, ctx) {
  const tree = logic.parse(m.body || '', u.lang);
  const rets = [];
  solve(tree, m, () => {}, Object.assign({}, ctx, { scratch: true, facts: null, summary: null, stats: { conditions: 0 }, onReturn: (text, path) => rets.push({ text, path }) }), u);
  if (!rets.length) return { positive: false };
  const NOTHING = /^(null|None|undefined|nil|false|False|0|NaN|''|"")$/;
  const pos = (v, facts) => /^[A-Za-z_$][\w$.]*$/.test(v) && solver.satisfiable(facts.concat([solver.parseCondition(`${solver.normTerm(v)} <= 0`).f])) === false;
  let some = false;
  for (const r of rets) {
    const e = r.text.replace(/^\s*return\b\s*/, '').replace(/;\s*$/, '').trim();
    if (NOTHING.test(e)) continue;
    let ok = false, t;
    if ((t = /^(.+?)\s*\?(?!\.)\s*([\w$.]+)\s*:\s*(.+)$/.exec(e))) {
      const c = solver.parseCondition(t[1]).f;
      if (NOTHING.test(t[3].trim())) ok = pos(t[2], r.path.concat([c]));
      else if (NOTHING.test(t[2].trim())) { const t2 = /^\s*([\w$.]+)\s*$/.exec(t[3]); ok = !!t2 && pos(t2[1], r.path.concat([solver.not(c)])); }
    } else if ((t = /^([\w.]+)\s+if\s+(.+?)\s+else\s+(.+)$/.exec(e))) {
      ok = NOTHING.test(t[3].trim()) && pos(t[1], r.path.concat([solver.parseCondition(t[2]).f]));
    } else ok = pos(e, r.path);
    if (!ok) return { positive: false };
    some = true;
  }
  return { positive: some };
}

// money or counts squeezed into 32 bits: (a * b) | 0, toInt(a * b) where toInt is n => n | 0
const WRAP_AT = 2147483647;
function overflow32(u, m, add, ctx) {
  const body = m.body || '';
  if (u.lang !== 'js' && u.lang !== 'ts') return;
  const facts = ctx.facts || { truncators: new Set() };
  const hits = [];
  let x;
  const direct = /(\(\s*[^()\n]*\*[^()\n]*\)|[\w$.[\]'"]+\s*\*\s*[\w$.[\]'"]+)\s*(\|\s*0|>>\s*0)\b|~~\s*(\([^()\n]*\*[^()\n]*\))/g;
  while ((x = direct.exec(body))) hits.push({ pos: x.index, expr: x[0], prod: x[1] || x[3] });
  for (const name of facts.truncators) {
    const re = new RegExp(`(?:^|[^\\w$.])(${esc(name)})\\s*\\(([^()\\n]*(?:\\([^()\\n]*\\)[^()\\n]*)*)\\)`, 'g');
    while ((x = re.exec(body))) if (/\*/.test(x[2])) hits.push({ pos: x.index + x[0].indexOf(x[1]), expr: `${x[1]}(${x[2]})`, prod: x[2], via: x[1] });
  }
  for (const h of hits) {
    if (!MONEY.test(h.prod) && !QUANTITY.test(h.prod) && !MONEY.test(body.slice(Math.max(0, body.lastIndexOf('\n', h.pos)), h.pos))) continue;
    add('int32-overflow', 'warn', 'Total wraps around above 2,147,483,647', `${short(h.expr, 50)} keeps only 32 bits${h.via ? ` (${h.via}() is n | 0)` : ''}: a product above ${WRAP_AT.toLocaleString('en-US')} wraps to a small or negative number. For example 5000 × 500000 = 2,500,000,000 becomes -1,794,967,296, so a huge order costs less than nothing. Use Math.trunc / Math.round (numbers are exact up to 2^53), check Number.isSafeInteger(total), or use BigInt for money.`, h.pos);
  }
}

// new Date(`${event.sales_end}T23:59:59`): no zone, so it is read in the server's time zone
function localDate(u, m, add, ctx) {
  const body = m.body || '';
  if (u.lang !== 'js' && u.lang !== 'ts') return;
  const facts = ctx.facts || {};
  let x;
  const re = /\bnew\s+Date\s*\(\s*(`[^`]*`|[^()\n]*?\+\s*['"][^'"]*['"][^()\n]*?|['"][^'"]*['"]\s*\+[^()\n]*?)\s*\)|\bDate\.parse\s*\(\s*(`[^`]*`)\s*\)/g;
  while ((x = re.exec(body))) {
    const arg = x[1] || x[2];
    if (!/T\s*\d{2}:\d{2}|T\$\{|['"`]T['"`]|\s\d{2}:\d{2}(:\d{2})?/.test(arg)) continue;          // has a time of day
    if (/Z['"`]|Z\s*$|[+-]\d{2}:?\d{2}['"`]|\$\{[^}]*(?:offset|zone|tz)[^}]*\}\s*[`'"]?$/i.test(arg)) continue;   // has a zone or offset
    const obj = /\$\{\s*([\w$]+)\./.exec(arg) || /([\w$]+)\.[\w$]+\s*\+/.exec(arg);
    const helper = facts.zoneHelpers && facts.zoneHelpers.size ? Array.from(facts.zoneHelpers).sort((p, q) => /utc/i.test(q) - /utc/i.test(p))[0] : null;
    add('date-without-zone', facts.tzField ? 'warn' : 'info', 'Date and time read without a time zone', `${short(x[0], 60)} has no time zone, so JavaScript reads it in the time zone of the server, not ${obj ? `the one of ${obj[1]}` : 'the one the date was meant in'}.${facts.tzField ? ` This project stores a time zone per record${obj ? ` (${obj[1]}.timezone)` : ''}: with the server on UTC, a deadline in Los Angeles closes 8 hours early, one in Belgrade 1 hour late.` : ''} Convert from the record's own time zone${helper ? ` (this project already has ${helper}())` : ''}, or store the instant in UTC.`, x.index);
  }
}

// for (code of codes) total = applyDiscount(total, …) where codes come from the request and may repeat
function stacking(u, m, tree, add, ctx) {
  const body = m.body || '';
  logic.walk(tree, nd => {
    if (nd.t !== 'loop') return;
    const h = /^(?:(?:const|let|var)\s+)?([\w$]+)\s+(?:of|in)\s+([\w$.]+)\s*$/.exec((nd.head || '').trim());
    if (!h) return;
    const coll = h[2], item = h[1];
    const as = new RegExp(`(?:^|\\n)[ \\t]*(?:(?:const|let|var)\\s+)?${esc(coll)}\\s*=(?!=)\\s*([^\\n;]*)`).exec(body.slice(0, nd.start));
    if (!as) return;
    const rhs = as[1];
    const call = /^\s*(?:await\s+)?([\w$]+)\s*\(/.exec(rhs);
    const helperBody = call && ctx.fnBody ? ctx.fnBody(call[1]) : '';
    if (!INPUT_SRC.test(rhs) && !/\b(req|request)\b/.test(rhs)) return;
    if (/new\s+Set|\bset\s*\(|uniq|distinct|dedup|unique|\.has\s*\(/i.test(rhs + helperBody)) return;
    const inner = body.slice(nd.headEnd || nd.start, nd.end);
    if (/\.has\s*\(|\bnot\s+in\b|\bin\s+seen\b|includes\s*\(/.test(inner)) return;
    const red = new RegExp(`\\b([\\w$]+)\\s*(?:=\\s*[\\w$.]*\\s*\\(\\s*\\1\\b|=\\s*\\1\\s*[-*]|-=|\\*=)`).exec(inner);
    if (!red || !MONEY.test(red[1])) return;
    add('discount-stacking', 'warn', 'Discount codes can be repeated and stacked', `The loop takes a discount off ${red[1]} once for every ${item} in ${coll}, which comes from the request (${short(rhs, 40)}) and is not de-duplicated. Sending the same code several times (A,A,A,A,A) applies it again each time, and different codes compound, so the price can drop close to zero. Remove duplicates (new Set(${coll})), and decide whether codes may stack at all (usually one per order, or a cap on the total discount).`, nd.start);
  });
}

// types of the names used in a Java method: parameters, locals, for-each variables
function localTypes(m) {
  const t = {};
  for (const p of m.params || []) if (p.name && p.type) t[p.name] = String(p.type).replace(/^final\s+/, '').trim();
  const body = m.body || '';
  let x;
  const decl = /(?:^|[;{(\s])(?:final\s+)?([A-Z]\w*)(?:<[^<>]*(?:<[^<>]*>[^<>]*)*>)?\s+(\w+)\s*(?:=|:|;)/g;
  while ((x = decl.exec(body))) if (!/^(return|new|throw)$/.test(x[2])) t[x[2]] = x[1];
  return t;
}
const BOXED = /^(Long|Integer|Short|Byte|Character|Double|Float|Boolean|String|BigDecimal|BigInteger|UUID)$/;
function boxedEquality(u, m, add, ctx) {
  if (u.lang !== 'java' || !ctx.facts) return;
  const body = m.body || '';
  if (!/[=!]=/.test(body)) return;
  const local = localTypes(m);
  const typeOf = expr => {
    const a = /^(\w+)\.(?:get)?(\w+)\(\)$/.exec(expr);
    if (a) { const owner = local[a[1]] || (a[1] === 'this' ? u.name : null); const comps = owner && ctx.facts.types.get(owner); if (!comps) return null; const k = a[2][0].toLowerCase() + a[2].slice(1); return comps[k] || comps[a[2]] || null; }
    if (/^\w+$/.test(expr)) return local[expr] || null;
    return null;
  };
  let x;
  const re = /([\w$]+(?:\.[\w$]+\(\))?)\s*(==|!=)\s*([\w$]+(?:\.[\w$]+\(\))?)/g;
  while ((x = re.exec(body))) {
    if (/^(null|true|false|\d+[lL]?)$/.test(x[1]) || /^(null|true|false|\d+[lL]?)$/.test(x[3])) continue;
    const ta = typeOf(x[1]), tb = typeOf(x[3]);
    if (!ta || !tb || !BOXED.test(ta) || !BOXED.test(tb)) continue;
    const str = ta === 'String' || tb === 'String';
    add('boxed-equality', 'error', `${ta} compared with ${x[2]}`, `${x[1]} and ${x[3]} are both ${ta === tb ? ta : `${ta}/${tb}`} objects, so ${x[2]} compares references, not values. ${str ? 'Two equal strings are often different objects, so the check fails at random.' : `Java caches ${ta} values from -128 to 127 only: for small ids the check works in tests, for larger ones equal values compare as different${x[2] === '==' ? ' and the check never fires (here: a guard that is silently skipped)' : ''}.`} Use ${x[2] === '!=' ? '!' : ''}Objects.equals(${x[1]}, ${x[3]}) or compare primitives.`, x.index, { solver: false });
  }
}

// transfer(a, b, qty): two records loaded the same way that differ in one argument, one gets an amount taken off
// and the other gets it added. When a == b both loads return the same row, and the second save (made from a stale
// copy) wins: the amount is created out of nothing. Found from the code's shape, not from parameter names.
const norm = n => String(n).replace(/_/g, '').toLowerCase();
function selfTransfer(u, m, add, ctx) {
  const body = m.body || '';
  const loads = [];
  let x;
  const re = /(?:^|[;{\n(])\s*(?:(?:final\s+|const\s+|let\s+|var\s+|val\s+)?(?:[A-Z][\w<>.]*\s+)?)([A-Za-z_$][\w$]*)\s*(?::\s*[\w.<>]+\s*)?=(?!=)\s*(?:await\s+)?([\w$.]+)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g;
  while ((x = re.exec(body))) loads.push({ v: x[1], fn: x[2], args: x[3].split(',').map(a => a.trim()), pos: x.index });
  for (let i = 0; i < loads.length; i++) for (let j = i + 1; j < loads.length; j++) {
    const A = loads[i], B = loads[j];
    if (A.fn !== B.fn || A.args.length !== B.args.length || A.v === B.v) continue;
    const diff = A.args.map((a, k) => a !== B.args[k] ? k : -1).filter(k => k >= 0);
    if (diff.length !== 1) continue;
    const p = A.args[diff[0]], q = B.args[diff[0]];
    if (!/^[A-Za-z_$][\w$.]*(\(\))?$/.test(p) || !/^[A-Za-z_$][\w$.]*(\(\))?$/.test(q)) continue;
    // a minus on one record and a plus on the other
    const side = (v, op) => new RegExp(`\\b${esc(v)}\\.(?:get)?[\\w$]+(?:\\(\\))?\\s*\\${op}(?!\\${op})|\\b${esc(v)}\\.[\\w$]+\\s*\\${op}=|\\b${esc(v)}\\[[^\\]]+\\]\\s*\\${op}=`).test(body);
    if (!((side(A.v, '-') && side(B.v, '+')) || (side(A.v, '+') && side(B.v, '-')))) continue;
    // is p == q ruled out anywhere?
    const ps = esc(p), qs = esc(q);
    const either = `(?:${ps}|${qs})`;
    if (new RegExp(`${either}\\s*(?:==|!=|===|!==|is\\s+not|is)\\s*${either}|${either}\\s*\\.\\s*equals\\s*\\(\\s*${either}|equals\\s*\\(\\s*${either}\\s*,\\s*${either}|${either}\\s*\\.compareTo\\s*\\(\\s*${either}`).test(body)) continue;
    add('self-transfer', 'warn', 'Source and target can be the same', `${A.v} and ${B.v} are loaded with ${A.fn}(…) from ${p} and ${q}, and one gets an amount taken off while the other gets it added. Nothing stops ${p} and ${q} from being equal: then both are the same record, the second save is made from a stale copy, and the total grows by the amount moved. Reject ${p} == ${q} first (or make both updates relative in SQL: SET qty = qty - ? / qty + ?).`, B.pos + (body[B.pos] === '\n' ? 1 : 0));
    return;
  }
}

// guard on the raw field when a derived one exists (available = onHand - reserved), before taking or reserving more
function derivedGuard(u, m, add, ctx) {
  if (!ctx.facts || !ctx.facts.derived.length) return;
  const body = m.body || '';
  let x;
  const re = /\b([A-Za-z_$][\w$]*)\.(?:get)?([A-Za-z_]\w*)(\(\))?\s*(<|<=|>=|>)\s*([\w$.()]+)/g;
  while ((x = re.exec(body))) {
    if (x[1] === 'this' || x[1] === 'self') continue;
    const d = ctx.facts.derived.find(dv => norm(dv.plus) === norm(x[2]));
    if (!d) continue;
    const v = esc(x[1]), after = body.slice(x.index);
    const fld = f => `(?:get)?${f.split('').map(c => /[A-Za-z]/.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : '_?').join('').replace(/_\?_\?/g, '_?')}_?`;
    const minusF = fld(d.minus), plusF = fld(d.plus);
    const grows = new RegExp(`(?:with|set)_?${minusF}\\s*\\(\\s*${v}\\.${minusF}(?:\\(\\))?\\s*\\+|${v}\\.${minusF}\\s*\\+=|${v}\\.${minusF}\\s*=\\s*${v}\\.${minusF}\\s*\\+`).test(after);
    const shrinks = new RegExp(`(?:with|set)_?${plusF}\\s*\\(\\s*${v}\\.${plusF}(?:\\(\\))?\\s*-|${v}\\.${plusF}\\s*-=|${v}\\.${plusF}\\s*=\\s*${v}\\.${plusF}\\s*-`).test(after);
    if (!grows && !shrinks) continue;
    add('wrong-quantity-guard', 'warn', `Checks ${d.plus}, but ${d.name} is what is free`, `The guard compares ${x[1]}.${x[2]}${x[3] || ''} with ${short(x[5], 30)}, but this code then ${grows ? `adds to ${d.minus}` : `takes from ${d.plus}`}. What is already in ${d.minus} is counted as free, so the same amount can be promised twice (${d.name} = ${d.plus} - ${d.minus}). Compare ${d.name} instead.`, x.index, { solver: false });
  }
}

// a count in packs (cases, boxes, cartons…) added where single units are counted, when the project has a pack size
const BASE_QTY = /on_?hand|stock|quantity|qty|units|inventory|balance|count|level|available/i;
function unitMismatch(u, m, add, ctx) {
  if (!ctx.facts || !ctx.facts.conversions.length) return;
  const body = m.body || '';
  const packs = Array.from(new Set(ctx.facts.conversions.map(c => c.from)));
  const conv = ctx.facts.conversions.map(c => esc(c.name)).join('|');
  const packWord = `(?:${packs.join('|')})(?:e?s)?`;
  const hits = [];
  let x;
  // calls: stock.addOnHand(id, r.cases()), inventory.add_stock(sku, delivery.boxes)
  const call = /\b([\w$.]*?)([A-Za-z_]\w*)\s*\(([^;()]*(?:\([^()]*\)[^;()]*)*)\)/g;
  while ((x = call.exec(body))) {
    if (!BASE_QTY.test(x[2]) || new RegExp(packWord, 'i').test(x[2])) continue;
    const args = x[3].split(',');
    for (const a of args) {
      const t = a.trim();
      if (!t || /\*/.test(t) || (conv && new RegExp(conv, 'i').test(t))) continue;
      if (!new RegExp(`(^|[._])(${packs.join('|')})(e?s)?(_\\w+)?(\\(\\))?$|[a-z](${packs.map(p => p[0].toUpperCase() + p.slice(1)).join('|')})(e?s)?\\w*(\\(\\))?$|^(${packs.join('|')})(e?s)?\\w*(\\(\\))?$`).test(t)) continue;
      hits.push({ pos: x.index, val: t, target: x[2] });
    }
  }
  // assignments: item.on_hand += delivery.cases, stock.units = stock.units + r.boxes
  const asg = /\b([\w$.]*?([A-Za-z_]\w*))\s*(\+=|-=|=)\s*([^;\n]+)/g;
  while ((x = asg.exec(body))) {
    if (!BASE_QTY.test(x[2]) || new RegExp(packWord, 'i').test(x[2]) || /\*/.test(x[4]) || (conv && new RegExp(conv, 'i').test(x[4]))) continue;
    const t = x[4].split(/[+\-]/).map(z => z.trim()).find(z => new RegExp(`(^|[._])(${packs.join('|')})(e?s)?(_\\w+)?(\\(\\))?$|[a-z](${packs.map(p => p[0].toUpperCase() + p.slice(1)).join('|')})(e?s)?\\w*(\\(\\))?$`).test(z));
    if (t && x[3] !== '=' || (t && new RegExp(`\\b${esc(x[1])}\\b`).test(x[4]))) hits.push({ pos: x.index, val: t, target: x[1] });
  }
  for (const h of hits) {
    const unit = (/(case|pack|box|carton|pallet|crate|bundle|dozen|package|bag|roll)/i.exec(h.val) || [])[1].toLowerCase();
    const c = ctx.facts.conversions.find(cc => cc.from === unit) || ctx.facts.conversions[0];
    add('unit-mismatch', 'warn', `${unit[0].toUpperCase() + unit.slice(1)}s used as single ${c.to}s`, `${short(h.val, 30)} is a number of ${unit}s, but ${h.target.split('.').pop()} counts single ${c.to}s. The project converts with ${c.name}, which is not applied here: 2 ${unit}s of 12 add 2 instead of 24. Multiply by ${c.name}.`, h.pos);
  }
}

// adjust() refuses to set onHand below reserved; cycleCount() sets onHand with no such check
function invariantGap(u, m, add, ctx) {
  if (!ctx.facts || !ctx.facts.invariants.length) return;
  const body = m.body || '';
  for (const inv of ctx.facts.invariants) {
    if (inv.method === m) continue;
    const F = inv.field[0].toUpperCase() + inv.field.slice(1);
    const re = new RegExp(`\\b(?:set|with)${F}\\s*\\(([^;]*)\\)`, 'g');
    let x;
    while ((x = re.exec(body))) {
      if (new RegExp(`\\b${inv.field}\\s*\\(\\)\\s*[-+]|\\b${inv.other}\\b|available`, 'i').test(x[1] + body.slice(0, x.index))) continue;
      add('invariant-gap', 'warn', `${inv.field} can drop below ${inv.other}`, `${inv.where} refuses to set ${inv.field} below ${inv.other}, but this writes ${inv.field} with no such check. A value under ${inv.other} leaves the reserved amount uncovered (available goes negative) and later steps fail or oversell. Apply the same check here (or put it in one place both use).`, x.index);
      return;
    }
  }
}

// callers of each method, for messages such as "used by bookings.create() at line 47"
function makeCallers(units) {
  const map = new Map();
  for (const u of units) for (const m of u.methods || []) for (const ev of m.events || []) {
    let t = null, name = null;
    if (ev.kind === 'call' && ev.target) { t = ev.target; name = String(ev.targetMethod || ev.method || '').split('.').pop(); }
    else if (ev.kind === 'self') { t = u; name = ev.method; }
    if (!t || !name) continue;
    const k = `${t.file}#${t.name}#${name}`;
    if (!map.has(k)) map.set(k, []);
    const ln = ev.pos >= 0 ? lineAt(m, ev.pos) : m.line;
    const body = m.body || '';
    const text = ev.pos >= 0 ? body.slice(body.lastIndexOf('\n', ev.pos) + 1, (body.indexOf('\n', ev.pos) + 1 || body.length + 1) - 1) : '';
    map.get(k).push({ unit: u.name, method: m.name, file: u.file, line: ln, text });
  }
  return (u, m) => map.get(`${u.file}#${u.name}#${m.name}`) || [];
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

module.exports = { analyzeMethod, makeEffectsOf, makeCallers, makeFacts, summarize, isTransactional };
