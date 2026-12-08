'use strict';
// Python: FastAPI, Flask, Django, Celery, APScheduler, kafka-python/aiokafka, pika, SQLAlchemy.
const path = require('path');
const { prep, lineOf, matchBrace, splitTop, unquote, firstSentence } = require('../text');

function indentOf(line) { return line.match(/^[ \t]*/)[0].replace(/\t/g, '    ').length; }

// End offset of an indented block that starts after the line containing `idx`.
function blockEnd(p, headerEnd, baseIndent) {
  const { code } = p;
  let pos = code.indexOf('\n', headerEnd);
  if (pos < 0) return code.length;
  let lastContent = pos;
  while (pos < code.length) {
    const next = code.indexOf('\n', pos + 1);
    const line = code.slice(pos + 1, next < 0 ? code.length : next);
    if (line.trim()) {
      if (indentOf(line) <= baseIndent) return lastContent;
      lastContent = next < 0 ? code.length : next;
    }
    if (next < 0) return code.length;
    pos = next;
  }
  return code.length;
}

function parseParamsPy(text) {
  const out = [];
  for (const part of splitTop(text)) {
    const m = /^\*{0,2}([A-Za-z_]\w*)\s*(?::\s*([^=]+?))?\s*(?:=\s*([\s\S]+))?$/.exec(part.trim());
    if (!m || m[1] === 'self' || m[1] === 'cls') continue;
    let type = m[2] ? m[2].trim() : null;
    let def = m[3] ? m[3].trim() : null;
    // FastAPI: Annotated[OrderService, Depends(...)]
    const ann = type && /^Annotated\[\s*([\w.]+)/.exec(type);
    if (ann) type = ann[1];
    const dep = def && /^Depends\(\s*([\w.]*)/.exec(def);
    out.push({ name: m[1], type: type ? type.replace(/^Optional\[|\]$/g, '') : null, def, depends: dep ? dep[1] : null, annotations: [] });
  }
  return out;
}

function parseDecorators(p, defLineStart) {
  // collect consecutive decorator lines above the def
  const decs = [];
  const { code, src } = p;
  let k = defLineStart;
  const lines = [];
  while (k > 0) {
    const prevEnd = k - 1;
    const prevStart = code.lastIndexOf('\n', prevEnd - 1) + 1;
    const line = code.slice(prevStart, prevEnd);
    if (!line.trim()) { k = prevStart; continue; }
    if (/^\s*@/.test(line) || (lines.length && /^\s*[)\]},]/.test(line)) || /^\s+[\w"'].*[,(]\s*$/.test(line)) { lines.unshift([prevStart, prevEnd]); k = prevStart; continue; }
    break;
  }
  if (!lines.length) return decs;
  const a = lines[0][0], b = defLineStart;
  const re = /@([\w.]+)/g; re.lastIndex = a; let m;
  while ((m = re.exec(code)) && m.index < b) {
    let args = '', k2 = m.index + m[0].length;
    if (code[k2] === '(') { const end = matchBrace(code, k2, '(', ')'); args = src.slice(k2 + 1, end); re.lastIndex = end + 1; }
    const full = m[1];
    out(decs, full, args, m.index);
  }
  return decs;
}
function out(decs, full, args, pos) { decs.push({ name: full.split('.').pop(), full, obj: full.includes('.') ? full.split('.').slice(0, -1).join('.') : null, args: args.trim(), pos }); }

function resolveModule(fromRel, spec, fileSet, files) {
  // relative: from .x import y / from ..pkg import z
  let base;
  const dots = /^(\.+)(.*)$/.exec(spec);
  if (dots) {
    let dir = path.posix.dirname(fromRel);
    for (let i = 1; i < dots[1].length; i++) dir = path.posix.dirname(dir);
    base = dots[2] ? path.posix.join(dir, dots[2].replace(/\./g, '/')) : dir;
    for (const c of [base + '.py', base + '/__init__.py']) if (fileSet.has(c)) return c;
    return base;
  }
  const rel = spec.replace(/\./g, '/');
  for (const c of [rel + '.py', rel + '/__init__.py']) if (fileSet.has(c)) return c;
  // search by suffix (project may live in src/ or a package folder)
  const cands = files.filter(f => f.endsWith('/' + rel + '.py') || f.endsWith('/' + rel + '/__init__.py'));
  if (cands.length) return cands.sort((x, y) => x.length - y.length)[0];
  // maybe a package directory
  if (files.some(f => f.startsWith(rel + '/') || f.includes('/' + rel + '/'))) return rel;
  return null;
}

function parseImports(p, rel, ctx) {
  const imports = {};
  const { src } = p;
  let m;
  const reFrom = /^[ \t]*from\s+([\w.]+)\s+import\s+(\([^)]*\)|[^\n]+)/gm;
  while ((m = reFrom.exec(src))) {
    const spec = m[1];
    const mod = resolveModule(rel, spec, ctx.fileSet, ctx.fileList);
    for (const part of m[2].replace(/[()]/g, '').split(',')) {
      const x = /^\s*([\w]+)(?:\s+as\s+(\w+))?\s*$/.exec(part.replace(/#.*$/, ''));
      if (!x) continue;
      // `from pkg import module` -> module file
      let file = mod && mod.endsWith('.py') ? mod : null, member = x[1];
      const sub = mod ? resolveModule(rel, (spec.startsWith('.') ? spec + (spec.endsWith('.') ? '' : '.') : spec + '.') + x[1], ctx.fileSet, ctx.fileList) : null;
      if (sub && sub.endsWith('.py') && !(file && new RegExp(`^(def|class|async def)\\s+${x[1]}\\b|^${x[1]}\\s*=`, 'm').test(ctx.readRel(file)))) { file = sub; member = '*'; }
      imports[x[2] || x[1]] = { spec, file, member, pkg: file ? null : spec };
    }
  }
  const reImp = /^[ \t]*import\s+([\w.]+)(?:\s+as\s+(\w+))?/gm;
  while ((m = reImp.exec(src))) {
    const file = resolveModule(rel, m[1], ctx.fileSet, ctx.fileList);
    imports[m[2] || m[1].split('.')[0]] = { spec: m[1], file: file && file.endsWith('.py') ? file : null, member: '*', pkg: m[1] };
  }
  return imports;
}

function parse(file, text, ctx) {
  const p = prep(text, 'python');
  const { code, src } = p;
  const imports = parseImports(p, file.rel, ctx);
  const stem = path.posix.basename(file.rel, '.py');
  const modName = stem === '__init__' ? path.posix.basename(path.posix.dirname(file.rel)) : stem;
  const unit = {
    kind: 'module', keyword: 'module', lang: 'python', file: file.rel, full: file.full, name: modName, line: 1,
    annotations: [], supers: [], superNames: [], superGenerics: [], fields: {}, methods: [], consts: {}, imports, vars: {}, doc: '', pkg: path.posix.dirname(file.rel), text: src
  };
  const moduleDoc = p.docs.find(d => d.py && /^\s*$/.test(code.slice(0, d.start)));
  if (moduleDoc) unit.doc = firstSentence(moduleDoc.text);
  let m;
  const reVar = /^([A-Za-z_]\w*)\s*(?::\s*[^=\n]+)?=\s*([^\n]+)/gm;
  while ((m = reVar.exec(src))) {
    unit.vars[m[1]] = m[2].trim();
    const s = /^[rbfu]?["']([^"']*)["']\s*$/.exec(m[2].trim());
    if (s) unit.consts[m[1]] = s[1];
  }

  const classes = [];
  const reClass = /^([ \t]*)class\s+(\w+)\s*(?:\(([^)]*)\))?\s*:/gm;
  while ((m = reClass.exec(code))) {
    const ind = indentOf(m[1]);
    const end = blockEnd(p, m.index + m[0].length, ind);
    const decs = parseDecorators(p, m.index);
    const supers = m[3] ? splitTop(src.slice(m.index + m[0].indexOf('(') + 1, m.index + m[0].lastIndexOf(')'))) : [];
    const doc = p.docs.find(d => d.py && d.start > m.index + m[0].length && /^\s*$/.test(code.slice(m.index + m[0].length, d.start)));
    classes.push({
      kind: 'class', keyword: 'class', lang: 'python', file: file.rel, full: file.full, name: m[2], line: lineOf(p, m.index), endLine: lineOf(p, end),
      annotations: decs, supers, superNames: supers.map(s => s.split('.').pop().replace(/\[.*$/, '')), superGenerics: [], fields: {}, methods: [], consts: unit.consts,
      imports, vars: unit.vars, doc: doc ? firstSentence(doc.text) : '', pkg: unit.pkg, start: m.index, end, indent: ind, text: src.slice(m.index, end)
    });
  }

  const reDef = /^([ \t]*)(async\s+)?def\s+(\w+)\s*\(/gm;
  while ((m = reDef.exec(code))) {
    const ind = indentOf(m[1]);
    const open = m.index + m[0].length - 1;
    const close = matchBrace(code, open, '(', ')');
    const colon = code.indexOf(':', close + 1);
    const end = blockEnd(p, colon + 1, ind);
    const owner = classes.filter(c => m.index > c.start && m.index < c.end && ind > c.indent).sort((a, b) => b.indent - a.indent)[0];
    // skip functions nested inside other functions
    const host = owner || unit;
    if (!owner && ind > 0) continue;
    if (owner && ind > owner.indent + 4 && owner.methods.some(x => m.index > x.bodyStart && m.index < x.bodyEnd)) continue;
    const decs = parseDecorators(p, m.index);
    const doc = p.docs.find(d => d.py && d.start > colon && /^\s*$/.test(code.slice(colon + 1, d.start)));
    const meth = {
      name: m[3], line: lineOf(p, m.index + m[1].length), endLine: lineOf(p, end), annotations: decs, params: parseParamsPy(src.slice(open + 1, close)),
      bodyStart: colon + 1, bodyEnd: end, body: src.slice(colon + 1, end), signature: src.slice(m.index, colon).replace(/\s+/g, ' ').trim().slice(0, 160),
      doc: doc ? firstSentence(doc.text) : '', entries: [], async: !!m[2]
    };
    host.methods.push(meth);
    if (owner && meth.name === '__init__') {
      const re = /self\.(\w+)\s*(?::\s*([\w.\[\]]+))?\s*=\s*([^\n]+)/g; let a;
      while ((a = re.exec(meth.body))) {
        const rhs = a[3].trim();
        const prm = meth.params.find(x => x.name === rhs);
        let type = a[2] || (prm && prm.type) || (/^([A-Z]\w*)\s*\(/.exec(rhs) || [])[1] || null;
        const alias = imports[rhs] ? rhs : (prm && prm.def && /^([A-Z]\w*)\(/.exec(prm.def) ? null : null);
        owner.fields[a[1]] = { name: a[1], type, base: type ? type.split('.').pop() : null, generics: [], annotations: [], init: rhs, alias: alias || (imports[rhs.split('.')[0]] ? rhs.split('.')[0] : null) };
      }
    }
  }
  // class-level typed attributes (dataclass-style injection)
  for (const c of classes) {
    const re = /^[ \t]+(\w+)\s*:\s*([A-Z][\w.]*)\s*(?:=|$)/gm; let a;
    while ((a = re.exec(c.text))) if (!c.fields[a[1]]) c.fields[a[1]] = { name: a[1], type: a[2], base: a[2].split('.').pop(), generics: [], annotations: [], init: null };
  }

  // ---- entries from decorators ----
  const routers = {};
  for (const [name, init] of Object.entries(unit.vars)) {
    let r;
    if ((r = /^(?:fastapi\.)?(FastAPI|APIRouter)\s*\(([\s\S]*)\)?/.exec(init))) routers[name] = { type: r[1], prefix: (/prefix\s*=\s*["']([^"']*)["']/.exec(init) || [])[1] || '' };
    else if ((r = /^(?:flask\.)?(Flask|Blueprint)\s*\(([\s\S]*)/.exec(init))) routers[name] = { type: r[1], prefix: (/url_prefix\s*=\s*["']([^"']*)["']/.exec(init) || [])[1] || '' };
    else if (/^(?:celery\.)?Celery\s*\(/.test(init)) routers[name] = { type: 'Celery' };
    else if (/Scheduler\s*\(/.test(init)) routers[name] = { type: 'Scheduler' };
    else if (/^(?:faust\.)?App\s*\(/.test(init)) routers[name] = { type: 'Faust' };
  }
  unit.routers = routers;
  const allMethods = unit.methods.concat(...classes.map(c => c.methods.map(x => Object.assign(x, { owner: c.name }))));
  for (const meth of allMethods) {
    for (const d of meth.annotations) {
      const r = d.obj && (routers[d.obj] || (/^(app|router|api|bp|blueprint)$/.test(d.obj) ? { type: 'Router', prefix: '' } : null));
      const verbs = ['get', 'post', 'put', 'delete', 'patch', 'head', 'options'];
      if (r && verbs.includes(d.name)) {
        const pth = unquote(splitTop(d.args)[0] || "''");
        meth.entries.push({ kind: 'http', verb: d.name.toUpperCase(), path: pth, router: d.obj, framework: r.type === 'Flask' || r.type === 'Blueprint' ? 'Flask' : 'FastAPI', secured: meth.params.some(p => p.depends && /user|auth|token|verify|secur|principal/i.test(p.depends)) || meth.annotations.some(a => /login_required|jwt_required|requires_auth|auth_required/.test(a.name)) });
      } else if (r && (d.name === 'route' || d.name === 'api_route')) {
        const args = splitTop(d.args);
        const pth = unquote(args[0] || "'/'");
        const ms = /methods\s*=\s*\[([^\]]*)\]/.exec(d.args);
        const vs = ms ? ms[1].split(',').map(x => unquote(x.trim()).toUpperCase()).filter(Boolean) : ['GET'];
        for (const v of vs) meth.entries.push({ kind: 'http', verb: v, path: pth, router: d.obj, framework: 'Flask' });
      } else if (d.name === 'on_event' && /startup/.test(d.args)) {
        meth.entries.push({ kind: 'startup', framework: 'FastAPI' });
      } else if (d.name === 'task' || d.name === 'shared_task') {
        const q = /queue\s*=\s*["']([^"']+)["']/.exec(d.args);
        const nm = /name\s*=\s*["']([^"']+)["']/.exec(d.args);
        meth.entries.push({ kind: 'consumer', broker: 'Celery', topic: q ? q[1] : 'celery', taskName: nm ? nm[1] : meth.name, framework: 'Celery' });
        meth.celeryTask = nm ? nm[1] : meth.name;
      } else if (d.name === 'scheduled_job') {
        const a = splitTop(d.args);
        const kind = unquote(a[0] || "'interval'");
        meth.entries.push({ kind: 'scheduled', ...pyScheduleArgs(kind, a.slice(1)), framework: 'APScheduler' });
      } else if (d.name === 'agent' && d.obj && routers[d.obj] && routers[d.obj].type === 'Faust') {
        meth.entries.push({ kind: 'consumer', broker: 'Kafka', topicExpr: d.args, framework: 'Faust' });
      } else if (d.name === 'api_view') {
        meth.djangoVerbs = (d.args.match(/["'](\w+)["']/g) || ["'GET'"]).map(x => unquote(x).toUpperCase());
      }
    }
    // Kafka consumer loop / pika callback
    const kc = /KafkaConsumer\(\s*([^,)]+)|AIOKafkaConsumer\(\s*([^,)]+)/.exec(meth.body);
    if (kc) meth.entries.push({ kind: 'consumer', broker: 'Kafka', topicExpr: (kc[1] || kc[2]).trim(), framework: 'kafka-python' });
  }
  // pika basic_consume(queue='x', on_message_callback=cb)
  const rePika = /basic_consume\(([^)]*)\)/g;
  while ((m = rePika.exec(src))) {
    const q = /queue\s*=\s*([^,)]+)/.exec(m[1]); const cb = /on_message_callback\s*=\s*([\w.]+)/.exec(m[1]);
    const meth = cb && allMethods.find(x => x.name === cb[1].split('.').pop());
    if (meth && q) meth.entries.push({ kind: 'consumer', broker: 'RabbitMQ', topicExpr: q[1].trim(), framework: 'pika' });
  }
  // APScheduler add_job(func, 'interval', minutes=5) / schedule.every(10).minutes.do(job)
  const reJob = /\.add_job\(\s*([\w.]+)\s*,\s*["'](\w+)["']\s*,?([^)]*)\)/g;
  while ((m = reJob.exec(src))) {
    const meth = allMethods.find(x => x.name === m[1].split('.').pop());
    const target = meth || { external: m[1] };
    if (meth) meth.entries.push({ kind: 'scheduled', ...pyScheduleArgs(m[2], splitTop(m[3])), framework: 'APScheduler' });
    else ctx.pendingSchedules.push({ fn: m[1], file: file.rel, imports, entry: { kind: 'scheduled', ...pyScheduleArgs(m[2], splitTop(m[3])), framework: 'APScheduler' }, target });
  }
  const reEvery = /schedule\.every\(\s*(\d*)\s*\)\.(\w+)(?:\.at\(\s*["']([^"']+)["']\s*\))?\.do\(\s*([\w.]+)/g;
  while ((m = reEvery.exec(src))) {
    const meth = allMethods.find(x => x.name === m[4].split('.').pop());
    const n = m[1] || '1';
    const expr = m[3] ? `every ${m[2]} at ${m[3]}` : `every ${n}${m[2][0] === 'm' && m[2].startsWith('mi') ? 'm' : m[2][0]}`;
    if (meth) meth.entries.push({ kind: 'scheduled', expr, exprKind: 'every', framework: 'schedule', human: m[3] ? `every ${m[2].replace(/s$/, '')} at ${m[3]}` : null });
  }
  // Celery beat schedule
  const beat = /beat_schedule\s*=\s*\{([\s\S]*?)\n\}/.exec(src) || /beat_schedule\s*=\s*\{([\s\S]*?)\}\s*\}/.exec(src);
  if (beat) {
    const reB = /["']task["']\s*:\s*["']([\w.]+)["']\s*,\s*["']schedule["']\s*:\s*(crontab\([^)]*\)|timedelta\([^)]*\)|[\d.]+|[\w.]+)/g; let b;
    while ((b = reB.exec(beat[0]))) ctx.celeryBeat.push({ task: b[1], schedule: b[2].trim(), file: file.rel, line: lineOf(p, beat.index + b.index) });
  }
  // Django urls.py
  if (/urlpatterns\s*=/.test(src)) {
    const reP = /(?:re_)?path\(\s*r?["']([^"']*)["']\s*,\s*([^,)]+(?:\([^)]*\))?)/g;
    while ((m = reP.exec(src))) ctx.djangoUrls.push({ file: file.rel, route: m[1], target: m[2].trim(), imports });
    const reR = /router\.register\(\s*r?["']([^"']*)["']\s*,\s*([\w.]+)/g;
    while ((m = reR.exec(src))) ctx.djangoUrls.push({ file: file.rel, route: m[1], target: m[2].trim(), imports, viewset: true });
  }
  // include_router / register_blueprint prefixes
  const reInc = /\.include_router\(\s*([\w.]+)\s*(?:,\s*prefix\s*=\s*["']([^"']*)["'])?/g;
  while ((m = reInc.exec(src))) ctx.mounts.push({ file: file.rel, ref: m[1], prefix: m[2] || '', imports });
  const reBp = /\.register_blueprint\(\s*([\w.]+)\s*(?:,\s*url_prefix\s*=\s*["']([^"']*)["'])?/g;
  while ((m = reBp.exec(src))) ctx.mounts.push({ file: file.rel, ref: m[1], prefix: m[2] || '', imports });

  const units = classes.slice();
  for (const c of units) c.moduleUnit = unit;
  unit.moduleUnit = unit;
  if (unit.methods.length || !classes.length) units.push(unit);
  else unit.empty = true;
  unit.classes = classes;
  return units;
}

function pyScheduleArgs(kind, args) {
  const kv = {};
  for (const a of args) { const m = /^(\w+)\s*=\s*(.+)$/.exec(a.trim()); if (m) kv[m[1]] = unquote(m[2].trim()); }
  if (kind === 'interval') {
    const ms = (+kv.weeks || 0) * 604800000 + (+kv.days || 0) * 86400000 + (+kv.hours || 0) * 3600000 + (+kv.minutes || 0) * 60000 + (+kv.seconds || 0) * 1000;
    return { expr: String(ms), exprKind: 'fixedRate', raw: args.join(', ') };
  }
  if (kind === 'cron') {
    const f = k => kv[k] != null ? String(kv[k]) : null;
    const expr = [f('second') || '0', f('minute') || (f('hour') ? '0' : '*'), f('hour') || '*', f('day') || '*', f('month') || '*', (f('day_of_week') || '*').toUpperCase()].join(' ');
    return { expr, exprKind: 'cron', raw: args.join(', ') };
  }
  return { expr: args.join(', '), exprKind: 'every' };
}

// crontab(minute='*/15', hour='*') / timedelta(minutes=5) / 30.0
function celerySchedule(s) {
  let m;
  if ((m = /crontab\(([^)]*)\)/.exec(s))) {
    const kv = {}; for (const a of splitTop(m[1])) { const x = /^(\w+)\s*=\s*(.+)$/.exec(a); if (x) kv[x[1]] = unquote(x[2].trim()); }
    return { expr: [kv.minute || '*', kv.hour || '*', kv.day_of_month || '*', kv.month_of_year || '*', (kv.day_of_week || '*').toUpperCase()].join(' '), exprKind: 'cron' };
  }
  if ((m = /timedelta\(([^)]*)\)/.exec(s))) {
    const kv = {}; for (const a of splitTop(m[1])) { const x = /^(\w+)\s*=\s*([\d.]+)/.exec(a); if (x) kv[x[1]] = +x[2]; }
    const ms = (kv.days || 0) * 86400000 + (kv.hours || 0) * 3600000 + (kv.minutes || 0) * 60000 + (kv.seconds || 0) * 1000;
    return { expr: String(ms), exprKind: 'fixedRate' };
  }
  if ((m = /^([\d.]+)/.exec(s))) return { expr: String(Math.round(+m[1] * 1000)), exprKind: 'fixedRate' };
  return { expr: s, exprKind: 'every' };
}

module.exports = { parse, celerySchedule, resolveModule };
