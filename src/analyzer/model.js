'use strict';
// Builds the architecture model for one service folder.
const path = require('path');
const { walk, read } = require('./walk');
const progress = require('./progress');
const cfgmod = require('./config');
const { prep, lineOf, matchBrace, splitTop, unquote, norm, camelWords } = require('./text');
const braces = require('./lang/braces');
const jsLang = require('./lang/js');
const pyLang = require('./lang/python');
const rules = require('./rules');
const eff = require('./effects');
const checks = require('./checks');
const schedule = require('./schedule');
const { evalExpr, nameFromKey } = require('./resolve');

const TAGS = {
  controller: 'REST CONTROLLER', listener: 'MESSAGE LISTENER', scheduler: 'SCHEDULED TASK', startup: 'STARTUP TASK', health: 'HEALTH CHECK',
  service: 'SERVICE', processor: 'PROCESSOR', repository: 'REPOSITORY', client: 'HTTP CLIENT', sender: 'MESSAGE SENDER'
};
const ENTRY_KINDS = new Set(['controller', 'listener', 'scheduler', 'startup', 'health']);

function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'service'; }

function parseUnits(files, ctx) {
  const units = [];
  const todo = files.filter(f => f.lang && !f.test);
  let done = 0;
  for (const f of files) {
    if (!f.lang || f.test) continue;
    progress.report({ phase: 'parse', message: 'Reading source files', done, total: todo.length, detail: f.rel, local: 0.1 + 0.75 * (done / Math.max(1, todo.length)) });
    done++;
    const t0 = Date.now();
    const text = read(f.full);
    if (!text) continue;
    try {
      if (f.lang === 'java' || f.lang === 'kotlin' || f.lang === 'cs') {
        const p = prep(text, f.lang);
        const r = braces.parseFile(p, f);
        for (const u of r.units) { u.fileText = p.src; units.push(u); }
        if (f.lang === 'kotlin') {
          const top = braces.topLevel(p, f, r.classRanges, path.basename(f.rel).replace(/\.kts?$/, ''));
          top.pkg = r.pkg; top.consts = r.consts; top.text = p.src; top.fileText = p.src;
          ktorRoutes(p, top);
          if (top.methods.length) units.push(top);
        }
        if (f.lang === 'cs' && /WebApplication\.CreateBuilder|\bapp\.Map(Get|Post|Put|Delete|Patch|Group)\b|Host\.CreateDefaultBuilder|AddHttpClient/.test(text)) {
          const prog = minimalApi(p, f, r.classRanges);
          prog.pkg = r.pkg; prog.fileText = p.src;
          if (prog.methods.length) units.push(prog);
          ctx.programs.push({ p, file: f, unit: prog });
        }
        ctx.texts.push({ file: f, text: p.src, lang: f.lang });
      } else if (f.lang === 'js' || f.lang === 'ts') {
        for (const u of jsLang.parse(f, text, ctx)) { u.fileText = text; units.push(u); }
      } else if (f.lang === 'python') {
        for (const u of pyLang.parse(f, text, ctx)) { u.fileText = text; units.push(u); }
      }
    } catch (e) {
      ctx.warnings.push({ level: 'info', text: `Could not parse ${f.rel}: ${e.message}` });
    }
    const ms = Date.now() - t0;
    if (ms > 3000) ctx.warnings.push({ level: 'info', text: `${f.rel} took ${(ms / 1000).toFixed(1)} s to read and parse` });
  }
  return units;
}

// Ktor: routing { route("/orders") { get("/{id}") { ... } } }
function ktorRoutes(p, unit) {
  const { code, src } = p;
  if (!/\brouting\s*\{|\bfun\s+Route\.|\broute\s*\(/.test(code)) return;
  const verbs = ['get', 'post', 'put', 'delete', 'patch', 'head', 'options'];
  function scan(a, b, prefix) {
    const re = /\b(route|get|post|put|delete|patch|head|options)\s*(\(\s*("[^"]*")?[^)]*\))?\s*\{/g;
    re.lastIndex = a;
    let m;
    while ((m = re.exec(code)) && m.index < b) {
      const open = m.index + m[0].length - 1;
      const close = matchBrace(code, open);
      const pth = m[3] ? unquote(src.slice(m.index + m[0].indexOf('"'), m.index + m[0].indexOf('"') + m[3].length)) : '';
      if (m[1] === 'route') { scan(open + 1, close, rules.joinPath(prefix, pth)); }
      else if (verbs.includes(m[1])) {
        const full = rules.joinPath(prefix, pth);
        unit.methods.push({ name: `${m[1].toUpperCase()} ${full}`, line: lineOf(p, m.index), endLine: lineOf(p, close), annotations: [], params: [], bodyStart: open + 1, bodyEnd: close, body: src.slice(open + 1, close), signature: src.slice(m.index, open).trim(), doc: '', entries: [{ kind: 'http', verb: m[1].toUpperCase(), path: full, framework: 'Ktor' }], ktor: true });
      }
      re.lastIndex = close + 1;
    }
  }
  // routes declared in extension functions keep their parameters (services) in scope
  const fnRe = /fun\s+(?:Route|Routing|Application)\.(\w+)\s*\(([^)]*)\)/g; let f;
  const params = [];
  while ((f = fnRe.exec(src))) params.push(...braces.parseParams(f[2], 'kotlin'));
  scan(0, code.length, '');
  for (const m of unit.methods) if (m.ktor) m.params = params.concat(m.params);
  // val service by inject<OrderService>()
  const inj = /val\s+(\w+)\s*(?::\s*(\w+))?\s*by\s*inject\s*<\s*(\w+)\s*>/g; let i;
  while ((i = inj.exec(src))) braces.addField(unit, i[1], i[3], []);
}

// ASP.NET Core minimal APIs and DI registrations in Program.cs
function minimalApi(p, f, classRanges) {
  const unit = braces.topLevel(p, f, classRanges, path.basename(f.rel, '.cs'));
  unit.kind = 'module';
  const { code, src } = p;
  const groups = {};
  let m;
  const reG = /(?:var|IEndpointRouteBuilder|RouteGroupBuilder)\s+(\w+)\s*=\s*(\w+)\.MapGroup\(\s*"([^"]*)"\s*\)/g;
  while ((m = reG.exec(src))) groups[m[1]] = rules.joinPath(groups[m[2]] || '', m[3]);
  const re = /(\w+)\.Map(Get|Post|Put|Delete|Patch|Methods)\(\s*"([^"]*)"\s*,\s*/g;
  while ((m = re.exec(src))) {
    const verb = m[2] === 'Methods' ? 'ANY' : m[2].toUpperCase();
    const full = rules.joinPath(groups[m[1]] || '', m[3]);
    const start = m.index + m[0].length;
    const open = code.lastIndexOf('(', start);
    const close = matchBrace(code, open, '(', ')');
    const handler = src.slice(start, close);
    let paramsText = '', bodyStart = start, bodyEnd = close;
    const lam = /^(?:async\s*)?\(([^)]*)\)\s*=>\s*/.exec(handler);
    if (lam) {
      paramsText = lam[1];
      const bs = start + lam[0].length;
      if (code[bs] === '{') { bodyStart = bs + 1; bodyEnd = matchBrace(code, bs); } else bodyStart = bs;
    }
    unit.methods.push({ name: `${verb} ${full}`, line: lineOf(p, m.index), endLine: lineOf(p, close), annotations: [], params: braces.parseParams(paramsText, 'cs'), bodyStart, bodyEnd, body: src.slice(bodyStart, bodyEnd), handlerRef: lam ? null : handler.trim(), signature: src.slice(m.index, start).trim(), doc: '', entries: [{ kind: 'http', verb, path: full, framework: 'ASP.NET Minimal API', secured: /RequireAuthorization/.test(src.slice(close, close + 120)) }] });
  }
  return unit;
}

function precompute(svc, units, ctx) {
  for (const u of units) {
    if (u.consts) for (const [k, v] of Object.entries(u.consts)) { if (svc.consts[k] === undefined) svc.consts[k] = v; }
    if (u.kind !== 'module' && u.consts) {
      // constants declared inside the class body
      const own = {};
      const re = /(?:static\s+final|const\s+val|const)\s+(?:String\s+|string\s+)?(\w+)\s*(?::\s*String\s*)?=\s*"((?:\\.|[^"\\])*)"/g; let m;
      while ((m = re.exec(u.text || ''))) own[m[1]] = m[2];
      svc.constsByClass[u.name] = Object.assign(svc.constsByClass[u.name] || {}, own);
    }
  }
  for (const t of ctx.texts) {
    const src = t.text; let m;
    // AddHttpClient<IFoo, Foo>(c => c.BaseAddress = new Uri(...)) / AddHttpClient("name", ...)
    const re = /AddHttpClient(?:<\s*(\w+)\s*(?:,\s*(\w+))?\s*>)?\(\s*(?:"([^"]+)"\s*,?\s*)?([\s\S]{0,400}?)\)\s*;/g;
    while ((m = re.exec(src))) {
      const b = /BaseAddress\s*=\s*new\s+Uri\(\s*([^;]+?)\)\s*(?:[;})]|$)/.exec(m[4]);
      if (!b) continue;
      const prog = ctx.programs.find(pr => pr.file.rel === t.file.rel);
      const val = evalExpr(b[1], { unit: prog ? prog.unit : { fields: {}, consts: {} }, svc });
      for (const n of [m[1], m[2], m[3]].filter(Boolean)) svc.httpClientBases[n] = val;
    }
    // Quartz: newJob(X.class) ... cronSchedule("...")
    const q = /newJob\(\s*(\w+)(?:::class\.java|\.class)[\s\S]{0,800}?cronSchedule\(\s*"([^"]+)"/g;
    while ((m = q.exec(src))) svc.quartzCron[m[1]] = m[2];
    const q2 = /cronSchedule\(\s*"([^"]+)"[\s\S]{0,800}?(?:forJob|ofType)\(\s*(\w+)(?:::class\.java|\.class)/g;
    while ((m = q2.exec(src))) svc.quartzCron[m[2]] = svc.quartzCron[m[2]] || m[1];
    // Hangfire
    const h = /RecurringJob\.AddOrUpdate<\s*(\w+)\s*>\(\s*(?:"[^"]*"\s*,\s*)?\w+\s*=>\s*\w+\.(\w+)\([^)]*\)\s*,\s*([^)]*\)?)/g;
    while ((m = h.exec(src))) {
      const c = m[3].trim(); let expr;
      const cm = /Cron\.(\w+)\(\s*([\d,\s]*)\)/.exec(c);
      if (cm) { const a = cm[2].split(',').map(x => x.trim()).filter(Boolean); expr = { Minutely: '* * * * *', Hourly: `${a[0] || 0} * * * *`, Daily: `${a[1] || 0} ${a[0] || 0} * * *`, Weekly: '0 0 * * 0', Monthly: '0 0 1 * *', Yearly: '0 0 1 1 *' }[cm[1]] || c; }
      else expr = unquote(c.replace(/\)$/, ''));
      (svc.hangfire[m[1]] = svc.hangfire[m[1]] || {})[m[2]] = expr;
    }
    const hc = /MapHealthChecks\(\s*"([^"]+)"/.exec(src);
    if (hc) svc.healthPath = hc[1];
    // DI: services.AddScoped<IOrderService, OrderService>()
    const di = /Add(?:Scoped|Transient|Singleton|HostedService)<\s*(\w+)\s*(?:,\s*(\w+))?\s*>/g;
    while ((m = di.exec(src))) { svc.diRegistered.add(m[1]); if (m[2]) { svc.diRegistered.add(m[2]); svc.diMap[m[1]] = m[2]; } }
  }
}

function applyMounts(svc, units, ctx) {
  const byFile = groupBy(units, u => u.file);
  // JS: app.use('/prefix', router)
  const prefixes = {};
  for (let pass = 0; pass < 3; pass++) {
    for (const u of units) {
      if (u.kind !== 'module' || !u.mounts) continue;
      for (const mt of u.mounts) {
        const imp = u.imports && u.imports[mt.local];
        if (!imp || !imp.file) continue;
        prefixes[imp.file] = rules.joinPath(prefixes[u.file] || '', mt.prefix);
      }
    }
  }
  for (const u of units) {
    if (u.kind !== 'module') continue;
    const pre = rules.joinPath(prefixes[u.file] || '', u.routerPrefix || '');
    for (const m of u.methods) for (const e of m.entries || []) {
      if (e.kind === 'http' && e.framework === 'router') { e.path = rules.joinPath(pre, e.path); e.framework = svc.jsFramework; m.name = `${e.verb} ${e.path}`; }
    }
  }
  // Python: include_router / register_blueprint
  const pyPrefix = {};
  for (const mt of ctx.mounts) {
    const head = mt.ref.split('.')[0];
    const imp = mt.imports[head];
    let file = imp && imp.file;
    if (!file) continue;
    pyPrefix[file] = rules.joinPath(pyPrefix[mt.file] || '', mt.prefix);
  }
  for (const u of units) {
    if (u.lang !== 'python') continue;
    const mod = u.moduleUnit || u;
    for (const m of u.methods) for (const e of m.entries || []) {
      if (e.kind !== 'http' || !e.router) continue;
      const r = (mod.routers || {})[e.router];
      e.path = rules.joinPath(pyPrefix[u.file] || '', r ? r.prefix : '', e.path);
      e.router = null;
    }
  }
  // Django urls
  const urlPrefix = {};
  for (let pass = 0; pass < 3; pass++) {
    for (const d of ctx.djangoUrls) {
      const inc = /include\(\s*['"]([\w.]+)['"]/.exec(d.target);
      if (!inc) continue;
      const file = pyLang.resolveModule(d.file, inc[1], ctx.fileSet, ctx.fileList);
      if (file) urlPrefix[file] = rules.joinPath(urlPrefix[d.file] || '', d.route);
    }
  }
  const unitByName = groupBy(units, u => u.name);
  for (const d of ctx.djangoUrls) {
    if (/include\(/.test(d.target)) continue;
    const route = rules.joinPath(urlPrefix[d.file] || '', d.route);
    const ref = d.target.replace(/\.as_view\([^)]*\)$/, '');
    const parts = ref.split('.');
    let target = null, fnName = null;
    if (parts.length >= 2) {
      const imp = d.imports[parts[0]];
      const file = imp && imp.file;
      const cands = file ? (byFile[file] || []) : [];
      target = cands.find(u => u.name === parts[1]) || cands.find(u => u.kind === 'module');
      fnName = parts[1];
    } else {
      const imp = d.imports[parts[0]];
      const file = imp && imp.file;
      target = (file && (byFile[file] || []).find(u => u.name === parts[0])) || (unitByName[parts[0]] || [])[0];
      if (!target && file) { target = (byFile[file] || []).find(u => u.kind === 'module'); fnName = parts[0]; }
    }
    if (!target) continue;
    if (target.kind === 'class') {
      if (d.viewset) {
        const map = { list: ['GET', ''], create: ['POST', ''], retrieve: ['GET', '{pk}'], update: ['PUT', '{pk}'], partial_update: ['PATCH', '{pk}'], destroy: ['DELETE', '{pk}'] };
        for (const m of target.methods) if (map[m.name]) m.entries.push({ kind: 'http', verb: map[m.name][0], path: rules.joinPath(route, map[m.name][1]), framework: 'Django REST' });
        if (!target.methods.some(m => map[m.name])) target.viewsetRoute = route;
      } else {
        for (const m of target.methods) if (/^(get|post|put|patch|delete)$/.test(m.name)) m.entries.push({ kind: 'http', verb: m.name.toUpperCase(), path: route, framework: 'Django' });
      }
    } else {
      const m = target.methods.find(x => x.name === fnName);
      if (m) for (const v of m.djangoVerbs || ['ANY']) m.entries.push({ kind: 'http', verb: v, path: route, framework: 'Django' });
    }
  }
  // Celery beat
  for (const b of ctx.celeryBeat) {
    const last = b.task.split('.').pop();
    for (const u of units) for (const m of u.methods) {
      if (m.celeryTask === last || m.celeryTask === b.task || (m.celeryTask && m.name === last)) {
        const s = pyLang.celerySchedule(b.schedule);
        m.entries.push(rules.scheduleEntry(s.expr, s.exprKind, 'Celery beat', { raw: b.schedule }));
      }
    }
  }
  for (const ps of ctx.pendingSchedules) {
    const head = ps.fn.split('.')[0];
    const imp = ps.imports[head];
    if (!imp || !imp.file) continue;
    const name = imp.member && imp.member !== '*' ? imp.member : ps.fn.split('.').pop();
    for (const u of byFile[imp.file] || []) { const m = u.methods.find(x => x.name === name); if (m) m.entries.push(ps.entry); }
  }
}

function groupBy(arr, fn) { const o = {}; for (const x of arr) { const k = fn(x); (o[k] = o[k] || []).push(x); } return o; }

// ----------------------------------------------------------------------------
function analyzeService(root, opts = {}) {
  root = path.resolve(root);
  progress.report({ phase: 'scan', message: 'Scanning folders', detail: root, local: 0 }, true);
  const files = walk(root);
  progress.report({ phase: 'config', message: 'Reading configuration', files: files.length, local: 0.1 }, true);
  const cfg = cfgmod.loadConfig(root, files);
  const langs = {};
  for (const f of files) if (f.lang && !f.test) langs[f.lang] = (langs[f.lang] || 0) + 1;
  const stack = cfgmod.detectStack(cfg, langs);
  const name = opts.name || cfgmod.serviceName(cfg, root);
  const svcId = opts.id || slug(name);
  const svc = {
    id: svcId, name, root, cfg, stack, consts: {}, constsByClass: {}, httpClientBases: {}, quartzCron: {}, hangfire: {}, healthPath: null,
    diRegistered: new Set(), diMap: {}, jsFramework: 'Express',
    stackHas: l => stack.includes(l)
  };
  svc.jsFramework = svc.stackHas('Fastify') ? 'Fastify' : svc.stackHas('Koa') ? 'Koa' : svc.stackHas('Hono') ? 'Hono' : svc.stackHas('Express') ? 'Express' : 'Node HTTP';
  const fileList = files.map(f => f.rel);
  const ctx = {
    fileSet: new Set(fileList), fileList, readRel: rel => read(path.join(root, rel)), warnings: [], texts: [], programs: [],
    pendingSchedules: [], celeryBeat: [], djangoUrls: [], mounts: []
  };
  const units = parseUnits(files, ctx);
  if (files.truncated) ctx.warnings.push({ level: 'warn', text: `The folder is very large: scanning ${files.truncated}. Open a single project folder for a complete map.` });
  progress.report({ phase: 'link', message: 'Finding entry points and calls', units: units.length, local: 0.86 }, true);
  precompute(svc, units, ctx);
  applyMounts(svc, units, ctx);

  const unitsByName = groupBy(units.filter(u => u.kind !== 'module'), u => u.name);
  const unitsByFile = groupBy(units, u => u.file);
  const implementers = {};
  for (const u of units) for (const s of u.superNames || []) (implementers[s] = implementers[s] || []).push(u);
  for (const [iface, impl] of Object.entries(svc.diMap)) if (unitsByName[impl]) (implementers[iface] = implementers[iface] || []).push(...unitsByName[impl]);

  // ---- entries ----
  for (const u of units) {
    for (const m of u.methods) m.entries = m.entries || [];
    if (u.kind === 'class' && u.lang !== 'python') rules.classEntries(u, svc);
    for (const m of u.methods) for (const e of m.entries) {
      if (e.kind === 'consumer' && e.topic == null) e.topic = evalExpr(e.topicExpr || '?', { unit: u, method: m, svc });
      if (e.kind === 'scheduled' && !e.human) e.human = schedule.describe(e.expr, e.exprKind) || 'on a schedule';
    }
  }
  // client interfaces (Feign, MicroProfile Rest Client, Micronaut @Client, @HttpExchange, Micronaut @KafkaClient)
  for (const u of units) if (u.isClientIface) clientInterface(u, svc);

  // ---- classification pass 1 ----
  for (const u of units) {
    u.role = classify1(u, svc);
    if (u.role && u.role.kind === 'health') for (const m of u.methods) for (const e of m.entries || []) if (e.kind === 'http') e.health = true;
  }

  // ---- events ----
  for (const u of units) {
    if (rules.isExcluded(u) && !u.role) continue;
    for (const m of u.methods) {
      if (m.isCtor) { m.events = []; continue; }
      m.events = (m.events || []).concat(eff.methodEvents(u, m, svc));
      if (m.handlerRef) m.events.unshift(...handlerRefEvents(u, m));
      if (m.middlewares) for (const mw of m.middlewares) { const id = /^([\w$]+)(?:\.([\w$]+))?/.exec(mw); if (id && u.imports && u.imports[id[1]]) m.events.unshift({ kind: 'call', recv: id[2] ? id[1] : null, fn: id[2] ? null : id[1], method: id[2] || (u.imports[id[1]].member !== '*' ? u.imports[id[1]].member : id[1]), import: u.imports[id[1]], pos: -1, line: m.line, middleware: true }); }
    }
  }

  // ---- call resolution ----
  const resolver = makeResolver(svc, units, unitsByName, unitsByFile, implementers);
  for (const u of units) for (const m of u.methods) for (const ev of m.events || []) {
    if (ev.kind === 'call') { const t = resolver(u, ev, m); if (t) { ev.target = t.unit; ev.targetMethod = t.method; } }
    if (ev.kind === 'celery') {
      const t = resolver(u, { kind: 'call', fn: ev.task, recv: null, method: ev.task, import: u.imports && u.imports[ev.task] }, m);
      let task = t && t.unit.methods.find(x => x.name === (t.method || ev.task) && x.celeryTask);
      if (!task) for (const x of units) { const mm = x.methods.find(y => y.celeryTask && (y.name === ev.task || y.celeryTask === ev.task)); if (mm) { task = mm; ev.taskUnit = x; break; } }
      else ev.taskUnit = t.unit;
      if (task) { ev.taskMethod = task; ev.queue = (task.entries.find(e => e.kind === 'consumer') || {}).topic || 'celery'; }
      else { ev.kind = 'ignored'; }
    }
  }

  // ---- classification pass 2 (effects, names, references) ----
  for (const u of units) if (!u.role) u.role = classify2(u, svc);
  for (let iter = 0; iter < 4; iter++) {
    let changed = false;
    for (const u of units) for (const m of u.methods) for (const ev of m.events || []) {
      if (ev.kind !== 'call' || !ev.target || !u.role) continue;
      const t = ev.target;
      if (!t.role && !rules.isExcluded(t) && t.methods.length && !rules.DATA_NAME.test(t.name) && (t.kind === 'module' || t.methods.some(x => (x.events || []).length) || t.keyword === 'interface')) {
        t.role = { kind: 'service', tag: 'COMPONENT' }; changed = true;
      }
    }
    if (!changed) break;
  }
  // modules that drive components are components themselves (and may turn out unused)
  for (const u of units) {
    if (u.role || u.empty || u.kind !== 'module') continue;
    if (u.methods.some(m => (m.events || []).some(ev => ev.kind === 'call' && ev.target && ev.target.role && ev.target !== u))) u.role = { kind: 'service', tag: 'MODULE' };
  }
  // interface components: keep only if no implementation is a component
  for (const u of units) {
    if (u.role && u.keyword === 'interface' && !u.isClientIface && u.role.kind !== 'repository') {
      const impls = (implementers[u.name] || []).filter(x => x.role);
      if (impls.length) u.role = null;
    }
  }

  // ---- logic and checks ----
  progress.report({ phase: 'logic', message: 'Checking logic', units: units.length, local: 0.9 }, true);
  runChecks(svc, units, ctx);

  progress.report({ phase: 'flows', message: 'Building components and flows', units: units.length, local: 0.95 }, true);
  return assemble(svc, units, { unitsByName, implementers, warnings: ctx.warnings, files });
}

const RESILIENT = /timeout|retry|Retryable|CircuitBreaker|resilience|Polly|AddStandardResilienceHandler|AddPolicyHandler|backoff|tenacity/i;
// a few lines of source around each finding, for the details panel and the PDF report
function addSnippets(findings, text) {
  if (!text) return;
  const lines = text.split(/\r?\n/);
  for (const f of findings) {
    if (!(f.line > 0) || f.line > lines.length || f.snippet) continue;
    const from = Math.max(1, f.line - 3), to = Math.min(lines.length, f.line + 3);
    f.snippet = { from, lines: lines.slice(from - 1, to).map(l => l.length > 160 ? l.slice(0, 159) + '…' : l) };
  }
}

function runChecks(svc, units, ctx) {
  const fx = checks.makeEffectsOf(units);
  const cfgResilient = Object.keys(svc.cfg.props).some(k => RESILIENT.test(k));
  const memo = new Map();
  const resilient = u => {
    if (cfgResilient) return true;
    const key = u.file;
    if (!memo.has(key)) memo.set(key, RESILIENT.test(u.fileText || u.text || ''));
    return memo.get(key);
  };
  const cctx = { fx, resilient, callers: checks.makeCallers(units), facts: checks.makeFacts(units), stats: { conditions: 0 } };
  // helpers by name, for following a call into another file (one definition only: no guessing)
  const fnByName = new Map();
  for (const u of units) for (const m of u.methods || []) if (m.body && !m.isCtor) { if (!fnByName.has(m.name)) fnByName.set(m.name, []); fnByName.get(m.name).push({ u, m }); }
  const one = name => { const l = fnByName.get(name) || []; return l.length === 1 ? l[0] : null; };
  const sums = new Map();
  cctx.summary = name => {
    if (sums.has(name)) return sums.get(name);
    sums.set(name, null);
    const f = one(name);
    let r = null;
    try { r = f ? checks.summarize(f.u, f.m, cctx) : null; } catch (e) { r = null; }
    sums.set(name, r);
    return r;
  };
  cctx.fnBody = name => { const f = one(name); return f ? f.m.body : ''; };
  let methods = 0;
  const t0 = Date.now();
  for (const u of units) {
    if (!u.role) continue;
    for (const m of u.methods) {
      if (m.isCtor || !m.body) continue;
      try {
        const r = checks.analyzeMethod(u, m, cctx);
        m.logic = r.tree; m.findings = r.findings; methods++;
      } catch (e) {
        if (process.env.ARCHLENS_DEBUG) console.error(`logic: ${u.file} ${m.name}:`, e);
      }
      if (Date.now() - t0 > 60000) { ctx.warnings.push({ level: 'warn', text: 'Logic checks stopped after 60 s; some methods were not checked.' }); return; }
    }
  }
  svc.checkStats = { methods, conditions: cctx.stats.conditions };
}

function handlerRefEvents(u, m) {
  // route registered with a reference: router.get('/x', controller.list) / app.MapGet("/x", Handlers.List)
  const ref = m.handlerRef.replace(/\.bind\([^)]*\)$/, '').trim();
  const mm = /^([\w$]+)\.([\w$]+)$/.exec(ref);
  if (mm) return [{ kind: 'call', recv: mm[1], method: mm[2], import: u.imports ? u.imports[mm[1]] : null, scope: null, pos: -1, line: m.line, handler: true }];
  const fn = /^([\w$]+)$/.exec(ref);
  if (fn) {
    if (u.imports && u.imports[fn[1]]) return [{ kind: 'call', recv: null, fn: fn[1], method: u.imports[fn[1]].member === 'default' || u.imports[fn[1]].member === '*' ? fn[1] : u.imports[fn[1]].member, import: u.imports[fn[1]], pos: -1, line: m.line, handler: true }];
    if (u.methods.some(x => x.name === fn[1])) return [{ kind: 'self', method: fn[1], pos: -1, line: m.line }];
  }
  return [];
}

function clientInterface(u, svc) {
  const names = rules.annNames(u.annotations);
  const ctx = { unit: u, svc };
  let base = null, id = null;
  const fc = rules.findAnn(u.annotations, 'FeignClient');
  if (fc) { id = rules.argVal(fc, 'name', ctx) || rules.argVal(fc, 'value', ctx) || rules.annValues(fc, ctx)[0]; base = rules.argVal(fc, 'url', ctx); const pth = rules.argVal(fc, 'path', ctx); if (pth) base = (base || `\${${id}}`) + pth; }
  const rc = rules.findAnn(u.annotations, 'RegisterRestClient');
  if (rc) {
    id = rules.argVal(rc, 'configKey', ctx) || u.name;
    base = rules.argVal(rc, 'baseUri', ctx) || svc.cfg.get(`quarkus.rest-client.${id}.url`) || svc.cfg.get(`quarkus.rest-client."${id}".url`) || svc.cfg.get(`${id}/mp-rest/url`) || null;
    if (base) base = svc.cfg.resolve(String(base));
  }
  const mc = rules.findAnn(u.annotations, 'Client');
  if (mc && names.has('Client')) {
    const v = rules.argVal(mc, 'id', ctx) || rules.argVal(mc, 'value', ctx) || rules.annValues(mc, ctx)[0];
    if (v && /^https?:/.test(v)) base = v; else { id = v; base = svc.cfg.get(`micronaut.http.services.${v}.url`) || svc.cfg.get(`micronaut.http.services.${v}.urls[0]`) || null; }
    const pth = rules.argVal(mc, 'path', ctx); if (pth) base = (base || '') + pth;
  }
  const hx = rules.findAnn(u.annotations, 'HttpExchange');
  if (hx) base = rules.argVal(hx, 'url', ctx) || rules.annValues(hx, ctx)[0] || null;
  const pa = rules.findAnn(u.annotations, 'Path', 'RequestMapping');
  const prefix = pa ? rules.annValues(pa, ctx)[0] || '' : '';
  u.clientId = id || u.name;
  const kc = names.has('KafkaClient') || names.has('RabbitClient');
  for (const m of u.methods) {
    m.events = [];
    if (kc) {
      const t = rules.findAnn(m.annotations, 'Topic', 'Binding');
      const topic = t ? rules.annValues(t, ctx)[0] : m.name;
      m.events.push({ kind: 'effect', type: 'msg', ext: eff.topicExt(names.has('RabbitClient') ? 'RabbitMQ' : 'Kafka', topic), text: m.name, pos: 0, line: m.line, async: true });
      continue;
    }
    let verb = null, p = '';
    for (const a of m.annotations) {
      if (rules.VERB_ANN[a.name]) { verb = rules.VERB_ANN[a.name]; p = rules.annValues(a, ctx)[0] || ''; }
      else if (rules.JAXRS.has(a.name) && !a.args) verb = a.name;
      else if (rules.MN_VERB[a.name]) { verb = rules.MN_VERB[a.name]; p = rules.annValues(a, ctx)[0] || ''; }
      else if (/^(Get|Post|Put|Delete|Patch)Exchange$/.test(a.name)) { verb = a.name.replace('Exchange', '').toUpperCase(); p = rules.annValues(a, ctx)[0] || ''; }
      else if (a.name === 'RequestMapping') { const mm = /method\s*=\s*\{?\s*(?:RequestMethod\.)?(\w+)/.exec(a.args || ''); verb = mm ? mm[1] : 'GET'; p = rules.annValues(a, ctx)[0] || ''; }
    }
    if (!verb) continue;
    if (rules.JAXRS.has(verb) && !p) { const pp = rules.findAnn(m.annotations, 'Path'); p = pp ? rules.annValues(pp, ctx)[0] || '' : ''; }
    const fullPath = rules.joinPath(prefix, p);
    const url = base ? eff.joinUrl(base, fullPath) : `\${${u.clientId}}${fullPath}`;
    const ext = eff.httpExt(u, svc, url, verb, { clientName: nameFromKey(u.clientId) || u.clientId });
    ext.path = fullPath.replace(/\{[^}]*\}/g, '{}');
    m.events.push({ kind: 'effect', type: 'http', ext, text: `${verb} ${fullPath}`, pos: 0, line: m.line });
  }
}

function hasEntries(u, kind) { return u.methods.some(m => (m.entries || []).some(e => !kind || e.kind === kind)); }

function classify1(u, svc) {
  if (u.empty) return null;
  const names = rules.annNames(u.annotations);
  if (u.isClientIface) {
    if (names.has('KafkaClient') || names.has('RabbitClient')) return { kind: 'sender', tag: names.has('KafkaClient') ? 'KAFKA PRODUCER' : 'RABBITMQ PRODUCER' };
    return { kind: 'client', tag: names.has('FeignClient') ? 'FEIGN CLIENT' : names.has('RegisterRestClient') ? 'REST CLIENT' : 'HTTP CLIENT' };
  }
  const entries = [].concat(...u.methods.map(m => m.entries || []));
  const supers = u.superNames || [];
  if (supers.some(s => rules.REPO_SUPER.test(s)) || names.has('Repository') && u.keyword === 'interface' || names.has('JdbcRepository') || names.has('MongoRepository') || names.has('R2dbcRepository') || names.has('RepositoryDefinition') || (names.has('Mapper') && u.keyword === 'interface')) {
    const dbctx = supers.some(s => /DbContext$/.test(s));
    return { kind: 'repository', tag: dbctx ? 'DB CONTEXT' : supers.some(s => /^Panache/.test(s)) ? 'PANACHE REPOSITORY' : names.has('Mapper') ? 'MYBATIS MAPPER' : 'REPOSITORY' };
  }
  if (u.kind === 'module' && /mongoose\.model\(|sequelize\.define\(|extends\s+Model\b|new\s+Schema\(|\bmodel\s*\(\s*['"]/.test(u.text || '') && !entries.length) return { kind: 'repository', tag: 'DATA MODEL' };
  if (u.lang === 'ts' && supers.includes('PrismaClient')) return { kind: 'repository', tag: 'PRISMA CLIENT' };
  if (entries.length) {
    const http = entries.filter(e => e.kind === 'http' || e.kind === 'rpc');
    if (http.length) {
      if (http.every(e => e.health || /health|actuator|liveness|readiness|\/ping$|\/live$|\/ready$/i.test(e.path))) return { kind: 'health', tag: 'HEALTH CHECK' };
      const rpc = http.some(e => e.kind === 'rpc');
      const soap = http.some(e => e.verb === 'SOAP');
      return { kind: 'controller', tag: rpc ? 'GRPC SERVICE' : soap ? 'SOAP ENDPOINT' : u.kind === 'module' ? (http[0].framework === 'Next.js' ? 'API ROUTE' : u.lang === 'python' ? (http[0].framework === 'Django' || http[0].framework === 'Django REST' ? 'DJANGO VIEW' : 'API ROUTER') : u.lang === 'kotlin' ? 'KTOR ROUTES' : u.lang === 'cs' ? 'MINIMAL API' : `${(http[0].framework || 'HTTP').toUpperCase()} ROUTER`) : 'REST CONTROLLER' };
    }
    const cons = entries.filter(e => e.kind === 'consumer');
    if (cons.length) {
      const b = cons[0].broker;
      const tag = cons[0].framework === 'Celery' ? 'CELERY TASK' : b === 'Kafka' ? 'KAFKA LISTENER' : b === 'RabbitMQ' ? 'RABBITMQ LISTENER' : b === 'JMS' ? 'JMS LISTENER' : b === 'SQS' ? 'SQS LISTENER' : b === 'BullMQ' ? 'BULLMQ WORKER' : cons[0].framework === 'MassTransit' ? 'MASSTRANSIT CONSUMER' : 'MESSAGE LISTENER';
      return { kind: 'listener', tag };
    }
    if (entries.some(e => e.kind === 'scheduled')) return { kind: 'scheduler', tag: 'SCHEDULED TASK' };
    if (entries.some(e => e.kind === 'startup')) return { kind: 'startup', tag: supers.includes('BackgroundService') || supers.includes('IHostedService') ? 'HOSTED SERVICE' : 'STARTUP TASK' };
  }
  if (supers.some(s => /^(HealthIndicator|AbstractHealthIndicator|HealthCheck|IHealthCheck)$/.test(s))) return { kind: 'health', tag: 'HEALTH CHECK' };
  return null;
}

function effectTypes(u) {
  const s = new Set();
  for (const m of u.methods) for (const e of m.events || []) if (e.kind === 'effect') s.add(e.type); else if (e.kind === 'celery') s.add('msg');
  return s;
}

function classify2(u, svc) {
  if (u.empty) return null;
  const names = rules.annNames(u.annotations);
  const n = u.name;
  const fx = effectTypes(u);
  const excluded = rules.isExcluded(u);
  if (excluded) return null;
  const modName = u.kind === 'module' ? u.file.toLowerCase() : '';
  const stereo = [...names].some(x => rules.STEREO.has(x)) || svc.diRegistered.has(n);
  if ((fx.has('http') || fx.has('rpc')) && (/(Client|Gateway|Adapter|Proxy|Connector|Api|ApiService|Integration)$/.test(n) || /client|gateway|api\b|integration|adapter/.test(modName))) return { kind: 'client', tag: fx.has('rpc') && !fx.has('http') ? 'GRPC CLIENT' : 'HTTP CLIENT' };
  if (fx.has('mail') && (/(Mail|Email|Mailer|Notif|Smtp)/i.test(n) || /mail|notif/.test(modName))) return { kind: 'sender', tag: 'MAIL SENDER' };
  if (fx.has('msg') && (/(Producer|Publisher|Sender|Emitter|Notifier|Dispatcher|EventBus|Outbox\w*|Messaging|Broker|Bus)$/i.test(n) || /producer|publisher|sender|emitter|queue|outbox/.test(modName))) {
    const t = [...u.methods].flatMap(m => (m.events || []).filter(e => e.type === 'msg' && e.ext)).map(e => e.ext.broker)[0];
    return { kind: 'sender', tag: t === 'Kafka' ? 'KAFKA PRODUCER' : t === 'RabbitMQ' ? 'RABBITMQ PUBLISHER' : t === 'BullMQ' ? 'QUEUE PRODUCER' : 'MESSAGE PUBLISHER' };
  }
  if (/(Repository|Repo|Dao|DAO|Store|Storage|Persistence)$/.test(n) || /(repositor|repo\b|dao|\/models?\/|\.model\.|\/db\/|store)/.test(modName) && fx.has('sql') || (fx.has('sql') && /(Db|Database)$/.test(n))) return { kind: 'repository', tag: fx.has('sql') || /Repository$/.test(n) ? 'REPOSITORY' : 'DATA ACCESS' };
  if (fx.has('mail')) return { kind: 'sender', tag: 'MAIL SENDER' };
  if (/(Processor|Handler|Converter|Validator|Calculator|Transformer|Enricher|Aggregator|Strategy|Engine|Policy|Rules?|Evaluator|Resolver|Parser|Generator|Mapper|Assembler|Formatter|Pricer|Scorer|Matcher|Splitter|Router|Pipeline|Step)$/.test(n) && (stereo || u.kind === 'module' || u.lang === 'python')) return { kind: 'processor', tag: 'PROCESSOR' };
  if (stereo || /(Service|Manager|Facade|UseCase|Interactor|Orchestrator|Coordinator|Saga|Workflow|Logic|Commands|Queries|Domain)$/.test(n) || (u.kind === 'module' && /service|usecase|domain|logic|manager/.test(modName))) {
    if (u.keyword === 'interface' && !stereo) return null;
    return { kind: 'service', tag: names.has('Component') || names.has('Bean') ? 'COMPONENT' : 'SERVICE' };
  }
  if ((fx.has('http') || fx.has('rpc')) && u.methods.length) return { kind: 'client', tag: 'HTTP CLIENT' };
  if (fx.has('msg')) return { kind: 'sender', tag: 'MESSAGE PUBLISHER' };
  if (fx.has('sql') && u.kind !== 'module') return { kind: 'repository', tag: 'DATA ACCESS' };
  return null;
}

function makeResolver(svc, units, unitsByName, unitsByFile, implementers) {
  const all = units;
  const normIndex = {};
  for (const u of all) {
    if (u.empty) continue;
    const keys = [norm(u.name), norm(u.name.replace(/Impl$/, '')), norm(path.basename(u.file).replace(/\.[^.]+$/, ''))];
    for (const k of keys) (normIndex[k] = normIndex[k] || []).push(u);
  }
  function pickImpl(u) {
    if (!u) return null;
    if (u.keyword === 'interface' && !u.isClientIface && !(u.role && u.role.kind === 'repository')) {
      const impls = (implementers[u.name] || []).filter(x => x.keyword !== 'interface');
      if (impls.length) return impls.find(x => x.role) || impls[0];
    }
    return u;
  }
  function byType(t) {
    if (!t) return null;
    const c = unitsByName[t];
    if (c && c.length) return pickImpl(c.find(x => x.keyword !== 'interface' || x.isClientIface || x.role) || c[0]);
    if (implementers[t] && implementers[t].length) return implementers[t].find(x => x.keyword !== 'interface') || implementers[t][0];
    return null;
  }
  function fromImport(imp, member) {
    if (!imp || !imp.file) return null;
    const cands = (unitsByFile[imp.file] || []).filter(x => !x.empty || x.kind !== 'module');
    if (!cands.length) {
      const mod = (unitsByFile[imp.file] || [])[0];
      if (mod && mod.exportsInstanceOf) return byType(mod.exportsInstanceOf);
      return null;
    }
    const mem = member || imp.member;
    if (mem && mem !== '*' && mem !== 'default') {
      const cls = cands.find(x => x.name === mem);
      if (cls) return cls;
      const mod = cands.find(x => x.kind === 'module');
      if (mod) {
        // python: order_service = OrderService()
        const init = mod.vars && mod.vars[mem];
        const t = init && /^([A-Z]\w*)\s*\(/.exec(init);
        if (t) return byType(t[1]) || mod;
        return mod;
      }
      return cands.find(x => x.methods.some(m => m.name === mem)) || cands[0];
    }
    const mod = cands.find(x => x.kind === 'module');
    const modRaw = (unitsByFile[imp.file] || []).find(x => x.kind === 'module');
    if (modRaw && modRaw.exportsInstanceOf) return byType(modRaw.exportsInstanceOf) || mod;
    const classes = cands.filter(x => x.kind === 'class' && x.keyword === 'class');
    if (mem === 'default' && classes.length === 1 && (!mod || !mod.methods.length)) return classes[0];
    return mod || classes[0] || cands[0];
  }
  return function resolve(u, ev, m) {
    let target = null, meth = ev.method;
    if (ev.fn && ev.import && ev.ctor) { target = fromImport(ev.import, ev.import.member); meth = ev.method; }
    else if (ev.fn && ev.import) { target = fromImport(ev.import, ev.import.member); meth = ev.import.member && ev.import.member !== '*' && ev.import.member !== 'default' ? (target && target.name === ev.import.member ? ev.method : ev.import.member) : ev.fn; if (target && target.kind === 'class' && target.name === ev.import.member) meth = null; }
    else if (ev.scope) {
      const s = ev.scope;
      if (s.alias && u.imports && u.imports[s.alias]) target = fromImport(u.imports[s.alias]);
      if (!target && s.type) target = byType(s.type);
      if (!target && s.init) { const t = /^(?:new\s+)?([A-Z][\w]*)\s*\(/.exec(s.init); if (t) target = byType(t[1]); if (!target && u.imports) { const head = /^([\w$]+)/.exec(s.init); if (head && u.imports[head[1]]) target = fromImport(u.imports[head[1]]); } }
      if (!target && s.depends) {
        const fnUnit = all.find(x => x.methods.some(mm => mm.name === s.depends && /return\s+([A-Z]\w*)\(/.test(mm.body)));
        if (fnUnit) { const mm = fnUnit.methods.find(x => x.name === s.depends); const t = /return\s+([A-Z]\w*)\(/.exec(mm.body); target = byType(t[1]); }
      }
      // generic types (TypeORM Repository<Order>, Model<Order>)
      if (!target && s.generics && s.generics.length && /^(Repository|Model|MongoRepository|EntityRepository|Collection)$/.test(s.type)) target = virtualRepo(u, s, svc);
    } else if (ev.import) target = fromImport(ev.import);
    if (!target && ev.recv) {
      const k = norm(ev.recv.replace(/^_+/, ''));
      const c = (normIndex[k] || []).filter(x => x !== u);
      if (c.length) target = pickImpl(c.find(x => x.kind === 'class') || c[0]);
    }
    if (!target) return null;
    return { unit: target, method: meth };
  };
  function virtualRepo(u, s, svc2) {
    const ent = s.generics[0];
    const key = `${ent}Repository`;
    let v = (unitsByName[key] || [])[0];
    if (!v) {
      v = { kind: 'class', keyword: 'class', lang: u.lang, file: u.file, name: s.type === 'Model' ? `${ent}Model` : key, line: u.line, annotations: [], supers: [], superNames: [], fields: {}, methods: [], consts: {}, virtual: true, entity: ent, role: { kind: 'repository', tag: s.type === 'Model' ? 'MONGOOSE MODEL' : 'TYPEORM REPOSITORY' }, store: s.type === 'Model' ? 'MongoDB' : null, pkg: u.pkg };
      units.push(v); unitsByName[v.name] = [v];
    }
    void svc2;
    return v;
  }
}

// ----------------------------------------------------------------------------
function assemble(svc, units, extra) {
  const nodes = new Map();
  const links = new Map();
  const flows = [];
  const warnings = extra.warnings.slice();
  const comps = units.filter(u => u.role);
  // unique ids
  const idOf = new Map();
  const used = new Set();
  for (const u of comps) {
    let id = `${svc.id}:${u.name}`;
    if (used.has(id)) id = `${svc.id}:${u.name}@${u.file}`;
    used.add(id); idOf.set(u, id);
  }
  const nid = u => idOf.get(u);

  // ---- infrastructure from config ----
  const dbs = cfgmod.detectDatabases(svc.cfg);
  const mailCfg = cfgmod.detectMail(svc.cfg);
  const idpCfg = cfgmod.detectIdp(svc.cfg);
  const engineFromDeps = cfgmod.detectEngineFromDeps(svc.cfg);
  const relational = dbs.find(d => !/MongoDB|Redis/.test(d.engine));

  function addNode(n) { if (!nodes.has(n.id)) nodes.set(n.id, n); return nodes.get(n.id); }
  function dbNode(store) {
    let d = null;
    if (store === 'Redis') d = dbs.find(x => x.engine === 'Redis') || { engine: 'Redis' };
    else if (store === 'MongoDB') d = dbs.find(x => x.engine === 'MongoDB') || { engine: 'MongoDB' };
    else d = relational || dbs.find(x => x.engine !== 'Redis') || { engine: engineFromDeps || 'Database' };
    const label = d.db ? `${d.engine} · ${d.db}` : d.engine;
    const id = `${svc.id}:db:${slug(label)}`;
    return addNode({
      id, service: svc.id, category: 'external', kind: 'database', name: label, label, tag: d.engine === 'Redis' ? 'CACHE' : 'DATABASE',
      summary: d.url ? `${d.engine}${d.host ? ' at ' + d.host : ''}` : `${d.engine} used by ${svc.name}`, description: d.url ? `Connection: ${d.url}${d.key ? ` (from ${d.key})` : ''}` : `Detected from ${d.engine === engineFromDeps ? 'build dependencies' : 'repository usage'}.`,
      engine: d.engine, url: d.url || null, configKey: d.key || null
    });
  }
  function topicNode(ext) {
    const name = String(ext.name || '?');
    const id = `${svc.id}:topic:${slug(ext.broker)}:${name}`;
    const isQueue = ext.queue || ['JMS', 'SQS', 'BullMQ', 'Celery'].includes(ext.broker);
    const tag = `${String(ext.broker).toUpperCase()} ${ext.messageType ? 'MESSAGE' : ext.exchange ? 'EXCHANGE' : isQueue ? 'QUEUE' : 'TOPIC'}`;
    return addNode({ id, service: svc.id, category: 'external', kind: 'queue', subkind: isQueue ? 'queue' : 'topic', name, label: name, tag, broker: ext.broker, summary: `${ext.broker} ${isQueue ? 'queue' : ext.exchange ? 'exchange' : 'topic'}`, description: '', producers: [], consumers: [] });
  }
  function extNode(ext) {
    const name = ext.name || 'external-api';
    const id = `${svc.id}:ext:${slug(name)}`;
    const n = addNode({ id, service: svc.id, category: 'external', kind: 'external', name, label: name, tag: ext.rpc ? 'GRPC SERVICE' : 'EXTERNAL SYSTEM', summary: '', description: '', hosts: [], varKeys: [], clientNames: [], operations: [], baseUrls: [] });
    if (ext.host && !n.hosts.includes(ext.host)) n.hosts.push(ext.host);
    if (ext.varKey && !n.varKeys.includes(ext.varKey)) n.varKeys.push(ext.varKey);
    if (ext.clientName && !n.clientNames.includes(ext.clientName)) n.clientNames.push(ext.clientName);
    const op = `${ext.verb} ${ext.path}`;
    if (!n.operations.includes(op)) n.operations.push(op);
    const base = /^[a-z][\w+.-]*:\/\/[^/]+/i.exec(ext.url || '');
    if (base && !n.baseUrls.includes(base[0])) n.baseUrls.push(base[0]);
    n.summary = ext.rpc ? `gRPC · ${n.operations.length} call${n.operations.length === 1 ? '' : 's'}` : `HTTP · ${n.baseUrls[0] || (n.varKeys[0] ? '${' + n.varKeys[0] + '}' : 'external API')}`;
    return n;
  }
  function mailNode() {
    const host = mailCfg && mailCfg.host && !/\$\{/.test(mailCfg.host) ? mailCfg.host : null;
    return addNode({ id: `${svc.id}:mail`, service: svc.id, category: 'external', kind: 'mail', name: host || 'Mail server', label: host || 'Mail server', tag: 'MAIL SERVER', summary: 'SMTP', description: mailCfg ? `Configured by ${mailCfg.key}` : 'Detected from mail API usage.' });
  }
  function idpNode() {
    return addNode({ id: `${svc.id}:idp`, service: svc.id, category: 'external', kind: 'idp', name: idpCfg.name, label: idpCfg.name, tag: 'IDENTITY PROVIDER', summary: 'OAuth2 / OpenID Connect', description: `Issuer: ${idpCfg.url} (from ${idpCfg.key})`, url: idpCfg.url });
  }
  const ACTORS = {
    http: { label: 'API client', tag: 'CALLER', summary: 'Browsers, apps and other services calling the HTTP API' },
    rpc: { label: 'gRPC client', tag: 'CALLER', summary: 'Callers of the gRPC API' },
    clock: { label: 'Scheduler', tag: 'CLOCK', summary: 'Triggers scheduled tasks' },
    startup: { label: 'App startup', tag: 'LIFECYCLE', summary: 'Runs once when the application starts' },
    monitor: { label: 'Monitoring', tag: 'PROBE', summary: 'Health probes (Kubernetes, load balancer, monitoring)' }
  };
  function actorNode(k) { const a = ACTORS[k]; return addNode({ id: `actor:${k}`, service: null, category: 'actor', kind: 'actor', actor: k, name: a.label, label: a.label, tag: a.tag, summary: a.summary, description: a.summary }); }

  function addLink(from, to, type, opts = {}) {
    const id = `${from}->${to}:${type}`;
    let l = links.get(id);
    if (!l) { l = { id, from, to, type, async: !!opts.async, label: opts.label || '', count: 0, calls: [] }; links.set(id, l); }
    l.count++;
    if (opts.text && l.calls.length < 30 && !l.calls.some(c => c.text === opts.text && c.line === opts.line)) l.calls.push({ text: opts.text, file: opts.file || null, line: opts.line || null });
    if (opts.async) l.async = true;
    if (!l.label && opts.label) l.label = opts.label;
    return l;
  }

  // ---- component nodes ----
  for (const u of comps) {
    const id = nid(u);
    const methods = u.methods.filter(m => !m.isCtor).slice(0, 60).map(m => ({
      name: m.name, line: m.line, signature: m.signature || '', doc: m.doc || '',
      entries: (m.entries || []).map(entryLabel),
      logic: m.logic && m.logic.length ? m.logic : undefined
    }));
    const findings = [].concat(...u.methods.map(m => m.findings || []));
    if (findings.length) addSnippets(findings, u.fileText || u.text || '');
    findings.sort((a, b) => SEV[a.severity] - SEV[b.severity] || a.line - b.line);
    addNode({
      id, service: svc.id, category: 'component', kind: u.role.kind, tag: u.role.tag || TAGS[u.role.kind], name: u.name, label: u.name,
      summary: '', description: u.doc || '', file: u.file, line: u.line || 1, endLine: u.endLine || null, methods, lang: u.lang, pkg: u.pkg || '', virtual: !!u.virtual,
      findings: findings.length ? findings : undefined
    });
  }

  // ---- events -> links ----
  const secureAll = idpCfg && !units.some(u => u.methods.some(m => (m.entries || []).some(e => e.secured))) && units.some(u => /oauth2ResourceServer|AddJwtBearer|AddAuthentication|UseAuthentication|quarkus\.oidc|passport\.authenticate|expressjwt|jwtCheck|OAuth2PasswordBearer|HTTPBearer/.test(u.text || u.fileText || ''));
  function effectTarget(u, ev) {
    if (ev.type === 'msg') { const n = topicNode(ev.ext); if (!n.producers.includes(nid(u))) n.producers.push(nid(u)); return n; }
    if (ev.type === 'sql') return dbNode(ev.ext.store || (u.store || null));
    if (ev.type === 'http' || ev.type === 'rpc') return extNode(ev.ext);
    if (ev.type === 'mail') return mailNode();
    return null;
  }
  for (const u of comps) {
    const id = nid(u);
    for (const m of u.methods) {
      for (const ev of collectEvents(u, m, 0, new Set())) {
        if (ev.kind === 'call' && ev.target && ev.target.role && ev.target !== u) addLink(id, nid(ev.target), 'call', { text: `${shortCall(ev)}()`, file: u.file, line: ev.line });
        else if (ev.kind === 'effect') { const t = effectTarget(u, ev); if (t) addLink(id, t.id, ev.type, { text: ev.text || effectText(ev), file: u.file, line: ev.line, async: ev.type === 'msg' || ev.type === 'mail' && false }); }
        else if (ev.kind === 'celery') { const t = topicNode(eff.topicExt('Celery', ev.queue, { queue: true })); if (!t.producers.includes(id)) t.producers.push(id); addLink(id, t.id, 'msg', { text: ev.text, file: u.file, line: ev.line, async: true }); }
      }
      // entries
      for (const e of m.entries || []) {
        if (e.kind === 'http') { const a = actorNode(e.health ? 'monitor' : 'http'); addLink(a.id, id, 'http', { text: `${e.verb} ${e.path}`, file: u.file, line: m.line }); }
        else if (e.kind === 'rpc') { const a = actorNode('rpc'); addLink(a.id, id, 'rpc', { text: e.path, file: u.file, line: m.line }); }
        else if (e.kind === 'consumer') { const t = topicNode({ broker: e.broker, name: e.topic, queue: ['RabbitMQ', 'JMS', 'SQS', 'BullMQ', 'Celery'].includes(e.broker) && !e.messageType, messageType: e.messageType }); if (!t.consumers.includes(id)) t.consumers.push(id); addLink(t.id, id, 'msg', { text: `consume ${e.topic}`, file: u.file, line: m.line, async: true }); }
        else if (e.kind === 'scheduled') { const a = actorNode('clock'); addLink(a.id, id, 'schedule', { text: e.human, file: u.file, line: m.line, label: e.human }); }
        else if (e.kind === 'startup') { const a = actorNode('startup'); addLink(a.id, id, 'call', { text: 'on startup', file: u.file, line: m.line }); }
        if (idpCfg && (e.kind === 'http' || e.kind === 'rpc') && !e.health && (e.secured || secureAll)) addLink(id, idpNode().id, 'auth', { text: 'validate access token', file: u.file, line: m.line });
      }
    }
    if (u.role.kind === 'repository' && !u.methods.some(m => (m.events || []).some(e => e.kind === 'effect' && e.type === 'sql'))) {
      const store = u.store || storeOf(u);
      addLink(id, dbNode(store).id, 'sql', { text: u.entity ? `${u.entity}` : 'queries', file: u.file, line: u.line });
    }
  }

  // ---- flows ----
  for (const u of comps) {
    for (const m of u.methods) {
      for (const e of m.entries || []) {
        const steps = [];
        const id = nid(u);
        let trigger, kind = e.kind, name;
        if (e.kind === 'http') { const a = actorNode(e.health ? 'monitor' : 'http'); trigger = a.id; name = `${e.verb} ${e.path}`; steps.push(step(a.id, id, 'http', `${e.verb} ${e.path}`, u, m.line)); if (idpCfg && !e.health && (e.secured || secureAll)) steps.push(step(id, idpNode().id, 'auth', 'validate access token', u, m.line)); }
        else if (e.kind === 'rpc') { trigger = 'actor:rpc'; name = `gRPC ${e.path}`; steps.push(step('actor:rpc', id, 'rpc', e.path, u, m.line)); if (idpCfg && (e.secured || secureAll)) steps.push(step(id, idpNode().id, 'auth', 'validate access token', u, m.line)); }
        else if (e.kind === 'consumer') { const t = topicNode({ broker: e.broker, name: e.topic, queue: ['RabbitMQ', 'JMS', 'SQS', 'BullMQ', 'Celery'].includes(e.broker) && !e.messageType, messageType: e.messageType }); trigger = t.id; name = e.framework === 'Celery' ? `Celery task ${e.taskName || m.name}` : `Consume ${e.topic}`; steps.push(step(t.id, id, 'msg', `deliver ${e.topic}`, u, m.line, true)); }
        else if (e.kind === 'scheduled') { trigger = 'actor:clock'; name = `${u.name}.${m.name} — ${e.human}`; steps.push(step('actor:clock', id, 'schedule', e.human, u, m.line)); }
        else if (e.kind === 'startup') { trigger = 'actor:startup'; name = `Startup: ${u.name}.${m.name}`; steps.push(step('actor:startup', id, 'call', 'on startup', u, m.line)); }
        else continue;
        walkFlow(u, m, steps, 0, new Set([`${id}#${m.name}`]));
        flows.push({
          id: `${svc.id}:flow:${flows.length}`, service: svc.id, kind, name, entry: id, method: m.name, file: u.file, line: m.line, trigger,
          schedule: e.kind === 'scheduled' ? { raw: e.expr, human: e.human, kind: e.exprKind, framework: e.framework } : null,
          topic: e.kind === 'consumer' ? e.topic : null, http: e.kind === 'http' ? { verb: e.verb, path: e.path } : null,
          steps: steps.slice(0, 80)
        });
      }
    }
  }

  function step(from, to, type, text, u, line, async) {
    const l = links.get(`${from}->${to}:${type}`) || addLink(from, to, type, { text, file: u && u.file, line });
    return { from, to, type, text: text || '', link: l.id, file: u ? u.file : null, line: line || null, async: !!async || type === 'msg' };
  }
  function walkFlow(u, m, steps, depth, seen) {
    if (depth > 9 || steps.length > 80) return;
    const id = nid(u);
    for (const ev of m.events || []) {
      if (steps.length > 80) return;
      if (ev.kind === 'self') {
        const t = u.methods.find(x => x.name === ev.method && x !== m);
        const key = `${u.name}#${ev.method}`;
        if (t && !seen.has(key)) { seen.add(key); walkFlow(u, t, steps, depth + 1, seen); }
        continue;
      }
      if (ev.kind === 'call' && ev.target) {
        const t = ev.target;
        const tm = t.methods.find(x => x.name === (ev.targetMethod || ev.method)) || (ev.handler ? null : null);
        if (t.role && t !== u && nid(t)) {
          steps.push(step(id, nid(t), 'call', `${shortCall(ev)}()`, u, ev.line));
          const key = `${nid(t)}#${tm ? tm.name : ev.method}`;
          if (tm && !seen.has(key)) { seen.add(key); walkFlow(t, tm, steps, depth + 1, seen); }
          if (t.role.kind === 'repository' && (!tm || !(tm.events || []).some(x => x.kind === 'effect' && x.type === 'sql'))) {
            const parts = String(ev.method).split('.');
            const ent = parts.length > 1 ? parts[0] : (t.entity || entityOf(t) || '');
            steps.push(step(nid(t), dbNode(t.store || storeOf(t)).id, 'sql', `${eff.sqlVerbFromMethod(tm ? tm.name : parts[parts.length - 1])}${ent ? ' ' + ent : ''}`, t, tm ? tm.line : t.line));
          }
        } else if (!t.role && tm) {
          const key = `${t.name}#${tm.name}`;
          if (!seen.has(key)) { seen.add(key); walkFlow(Object.assign(Object.create(t), { __host: u }), tm, steps, depth + 1, seen); }
        }
        continue;
      }
      if (ev.kind === 'effect') {
        const host = u.__host || u;
        const t = effectTarget(host, ev);
        if (t) steps.push(step(nid(host), t.id, ev.type, ev.text || effectText(ev), host, ev.line, ev.type === 'msg'));
        continue;
      }
      if (ev.kind === 'celery') {
        const host = u.__host || u;
        const t = topicNode(eff.topicExt('Celery', ev.queue, { queue: true }));
        steps.push(step(nid(host), t.id, 'msg', ev.text, host, ev.line, true));
      }
    }
  }
  function collectEvents(u, m, depth, seen) {
    // events of a method plus inlined helper (non-component) calls
    const out = [];
    for (const ev of m.events || []) {
      if (ev.kind === 'call' && ev.target && !ev.target.role && depth < 4) {
        const tm = ev.target.methods.find(x => x.name === (ev.targetMethod || ev.method));
        const key = `${ev.target.name}#${tm && tm.name}`;
        if (tm && !seen.has(key)) { seen.add(key); out.push(...collectEvents(ev.target, tm, depth + 1, seen).filter(x => x.kind !== 'call' || (x.target && x.target.role))); }
        continue;
      }
      out.push(ev);
    }
    return out;
  }

  // ---- summaries ----
  const nodeList = [...nodes.values()];
  const linkList = [...links.values()];
  const outOf = id => linkList.filter(l => l.from === id);
  const inOf = id => linkList.filter(l => l.to === id);
  for (const u of comps) {
    const n = nodes.get(nid(u));
    const entries = [].concat(...u.methods.map(m => m.entries || []));
    n.summary = summaryFor(u, n, entries, outOf(n.id), inOf(n.id), nodes);
    if (!n.description) n.description = n.summary;
    n.entity = u.entity || entityOf(u);
  }
  for (const n of nodeList) if (n.kind === 'queue') {
    n.summary = `${n.broker} ${n.subkind}` + (n.producers.length || n.consumers.length ? ` · ${n.producers.length} producer${n.producers.length === 1 ? '' : 's'}, ${n.consumers.length} consumer${n.consumers.length === 1 ? '' : 's'}` : '');
    n.description = `${n.broker} ${n.subkind} “${n.name}”.`;
  }
  for (const n of nodeList) if (n.kind === 'external') n.description = `${n.tag === 'GRPC SERVICE' ? 'gRPC service' : 'External HTTP system'} called by ${svc.name}.` + (n.baseUrls.length ? ` Base URL: ${n.baseUrls.join(', ')}.` : '') + (n.varKeys.length ? ` Configured via ${n.varKeys.join(', ')}.` : '') + (n.operations.length ? ` Operations: ${n.operations.slice(0, 8).join(', ')}.` : '');

  // ---- unused components ----
  const entryIds = new Set(comps.filter(u => ENTRY_KINDS.has(u.role.kind) || u.methods.some(m => (m.entries || []).length)).map(nid));
  const adj = {};
  for (const l of linkList) if (l.type === 'call' || l.type === 'http' || l.type === 'rpc') (adj[l.from] = adj[l.from] || []).push(l.to);
  const reach = new Set(entryIds);
  const queue = [...entryIds];
  while (queue.length) { const x = queue.shift(); for (const y of adj[x] || []) if (!reach.has(y)) { reach.add(y); queue.push(y); } }
  for (const u of comps) { const n = nodes.get(nid(u)); n.unused = !reach.has(n.id); n.entry = entryIds.has(n.id); }

  // ---- groups ----
  const groups = makeGroups(svc, comps.map(u => nodes.get(nid(u))));

  // ---- warnings ----
  for (const n of nodeList) if (n.kind === 'queue' && n.name === '?') warnings.push({ level: 'warn', text: `Could not resolve a ${n.broker} destination name`, node: n.id });

  const service = {
    id: svc.id, name: svc.name, root: svc.root, stack: svc.stack,
    description: describeService(svc, comps, nodeList, flows),
    counts: { components: comps.length, entries: flows.length, externals: nodeList.filter(n => n.category === 'external').length, findings: nodeList.reduce((a, n) => a + (n.findings ? n.findings.length : 0), 0) },
    checks: svc.checkStats || null,
    config: svc.cfg.sources, databases: dbs.map(d => `${d.engine}${d.db ? ' · ' + d.db : ''}`)
  };
  return { services: [service], groups, nodes: nodeList, links: linkList, flows, warnings };
}

const SEV = { error: 0, warn: 1, info: 2 };

function storeOf(u) {
  const s = (u.superNames || []).join(' ');
  if (/Mongo/.test(s) || /mongoose|MongoClient|IMongo/.test(u.text || '')) return 'MongoDB';
  if (/Redis/.test(s)) return 'Redis';
  return null;
}
function entityOf(u) {
  if (u.entity) return u.entity;
  for (const g of u.superGenerics || []) if (g && g.length) return g[0];
  const m = /DbSet<\s*(\w+)\s*>/.exec(u.text || '');
  if (m) return m[1];
  return null;
}
function shortCall(ev) {
  const recv = ev.recv ? ev.recv.replace(/^_+/, '') : null;
  const meth = String(ev.method || ev.fn || '').split('.').pop();
  return recv ? `${recv}.${meth}` : meth;
}
function effectText(ev) {
  if (ev.type === 'http' || ev.type === 'rpc') return `${ev.ext.verb} ${ev.ext.path}`;
  return ev.text || ev.type;
}
function entryLabel(e) {
  if (e.kind === 'http' || e.kind === 'rpc') return `${e.verb} ${e.path}`;
  if (e.kind === 'consumer') return `consumes ${e.topic} (${e.broker})`;
  if (e.kind === 'scheduled') return `${e.human}${e.expr ? ` [${e.expr}]` : ''}`;
  if (e.kind === 'startup') return 'on startup';
  return e.kind;
}

function commonPrefix(paths) {
  if (!paths.length) return '';
  const split = paths.map(p => p.split('/'));
  const out = [];
  for (let i = 0; i < split[0].length; i++) { const s = split[0][i]; if (split.every(x => x[i] === s) && !/^\{/.test(s)) out.push(s); else break; }
  const r = out.join('/');
  return r.length > 1 ? r : '';
}

function summaryFor(u, n, entries, outs, ins, nodes) {
  const k = u.role.kind;
  const pl = (x, w) => `${x} ${w}${x === 1 ? '' : 's'}`;
  const targetNames = (type) => [...new Set(outs.filter(l => l.type === type).map(l => (nodes.get(l.to) || {}).label).filter(Boolean))];
  if (k === 'controller') {
    const http = entries.filter(e => e.kind === 'http' || e.kind === 'rpc');
    if (http.some(e => e.kind === 'rpc')) return `Serves ${pl(http.length, 'gRPC method')}`;
    if (http.some(e => e.verb === 'SOAP')) return `Exposes ${pl(http.length, 'SOAP operation')}`;
    const pre = commonPrefix(http.map(e => e.path));
    return `Handles ${pl(http.length, 'HTTP endpoint')}${pre ? ` under ${pre}` : ''}`;
  }
  if (k === 'health') { const e = entries.find(x => x.kind === 'http'); return `Reports health${e ? ` at ${e.path}` : ''}`; }
  if (k === 'listener') { const c = entries.filter(e => e.kind === 'consumer'); const t = [...new Set(c.map(e => e.topic))]; return `Consumes ${t.slice(0, 3).join(', ')}${t.length > 3 ? ` +${t.length - 3}` : ''} from ${c[0] ? c[0].broker : 'a broker'}`; }
  if (k === 'scheduler') { const s = entries.filter(e => e.kind === 'scheduled'); return `Runs ${s[0] ? s[0].human : 'on a schedule'}${s.length > 1 ? ` (+${s.length - 1} more)` : ''}`; }
  if (k === 'startup') return u.superNames.includes('BackgroundService') ? 'Long-running background worker' : 'Runs once on application startup';
  if (k === 'repository') { const db = targetNames('sql')[0]; const ent = u.entity || entityOf(u); return `${ent ? `Reads and writes ${ent}` : 'Data access'}${db ? ` in ${db}` : ''}`; }
  if (k === 'client') { const t = targetNames('http').concat(targetNames('rpc')); const ops = outs.filter(l => l.type === 'http' || l.type === 'rpc').reduce((a, l) => a + l.calls.length, 0); return `Calls ${t.join(', ') || 'an external API'}${outs.some(l => l.type === 'rpc') ? ' over gRPC' : ' over HTTP'}${ops ? ` (${pl(ops, 'operation')})` : ''}`; }
  if (k === 'sender') { const m = targetNames('mail'); if (m.length && !targetNames('msg').length) return `Sends e-mail via ${m[0]}`; const t = targetNames('msg'); return `Publishes to ${t.slice(0, 3).join(', ') || 'a message broker'}`; }
  const deps = [...new Set(outs.filter(l => l.type === 'call').map(l => (nodes.get(l.to) || {}).label))].filter(Boolean);
  const callers = [...new Set(ins.filter(l => l.type === 'call').map(l => (nodes.get(l.from) || {}).label))].filter(Boolean);
  if (k === 'processor') return callers.length ? `Used by ${callers.slice(0, 2).join(', ')}` : `Processing logic (${pl(u.methods.length, 'method')})`;
  if (deps.length) return `Business logic; uses ${deps.slice(0, 3).join(', ')}${deps.length > 3 ? ` +${deps.length - 3}` : ''}`;
  return `${camelWords(u.name)} (${pl(u.methods.filter(m => !m.isCtor).length, 'method')})`;
}

function makeGroups(svc, compNodes) {
  const keyOf = n => {
    if (n.lang === 'java' || n.lang === 'kotlin' || n.lang === 'cs') return n.pkg || '';
    return (n.file || '').split('/').slice(0, -1).join('/');
  };
  const keys = compNodes.map(keyOf);
  let groups = {};
  const sep = s => s.includes('/') ? '/' : '.';
  // common prefix
  const split = keys.map(k => k.split(/[./]/).filter(Boolean));
  const nonEmpty = split.filter(s => s.length);
  let cp = 0;
  if (nonEmpty.length > 1) { while (nonEmpty.every(s => s[cp] !== undefined && s[cp] === nonEmpty[0][cp]) && nonEmpty.some(s => s.length > cp + 1)) cp++; }
  for (let i = 0; i < compNodes.length; i++) {
    const rest = split[i].slice(cp);
    const label = rest.length ? rest.slice(0, 2).join(sep(keys[i])) : (split[i].slice(-1)[0] || 'app');
    (groups[label] = groups[label] || []).push(compNodes[i]);
  }
  if (Object.keys(groups).length < 2 && compNodes.length > 1) {
    const LAYER = { controller: 'api', health: 'api', listener: 'messaging', sender: 'messaging', scheduler: 'jobs', startup: 'jobs', service: 'domain', processor: 'domain', repository: 'data', client: 'integration' };
    groups = {};
    for (const n of compNodes) (groups[LAYER[n.kind] || 'domain'] = groups[LAYER[n.kind] || 'domain'] || []).push(n);
    if (Object.keys(groups).length < 2) {
      // split by entry vs internal
      groups = {};
      for (const n of compNodes) { const g = ENTRY_KINDS.has(n.kind) ? 'entry points' : 'internals'; (groups[g] = groups[g] || []).push(n); }
    }
  }
  const out = [];
  const ORDER = ['api', 'messaging', 'jobs', 'domain', 'integration', 'data'];
  const labels = Object.keys(groups).sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
  for (const label of labels) {
    const id = `${svc.id}:g:${label}`;
    out.push({ id, service: svc.id, name: label, label });
    for (const n of groups[label]) n.group = id;
  }
  return out;
}

function describeService(svc, comps, nodes, flows) {
  const c = k => comps.filter(u => u.role.kind === k).length;
  const parts = [];
  const http = flows.filter(f => f.kind === 'http').length;
  if (http) parts.push(`${http} HTTP endpoint${http === 1 ? '' : 's'}`);
  const rpc = flows.filter(f => f.kind === 'rpc').length; if (rpc) parts.push(`${rpc} gRPC method${rpc === 1 ? '' : 's'}`);
  const cons = flows.filter(f => f.kind === 'consumer').length; if (cons) parts.push(`${cons} message consumer${cons === 1 ? '' : 's'}`);
  const sch = flows.filter(f => f.kind === 'scheduled').length; if (sch) parts.push(`${sch} scheduled task${sch === 1 ? '' : 's'}`);
  const dbs = nodes.filter(n => n.kind === 'database').map(n => n.label);
  const ext = nodes.filter(n => n.kind === 'external').map(n => n.label);
  let s = `${svc.name} (${svc.stack.slice(0, 3).join(', ') || 'unknown stack'}) exposes ${parts.join(', ') || 'no detected entry points'}.`;
  if (dbs.length) s += ` Stores data in ${dbs.join(', ')}.`;
  if (ext.length) s += ` Calls ${ext.slice(0, 4).join(', ')}${ext.length > 4 ? ' and more' : ''}.`;
  s += ` ${comps.length} components (${c('service')} services, ${c('repository')} repositories).`;
  return s;
}

module.exports = { analyzeService, slug, entryLabel };
