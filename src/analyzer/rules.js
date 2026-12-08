'use strict';
// Framework rules: entry points declared through annotations/decorators/base types,
// and component classification.
const { splitTop, unquote, parseArgs } = require('./text');
const { evalExpr } = require('./resolve');
const schedule = require('./schedule');

const STEREO = new Set(['Service', 'Component', 'Injectable', 'Singleton', 'ApplicationScoped', 'RequestScoped', 'Dependent', 'Stateless', 'Stateful', 'Named', 'Prototype', 'Context', 'Scope', 'Transactional', 'Bean', 'Controller', 'RestController', 'Repository', 'Default', 'Startup', 'Unremovable']);
const DATA_NAME = /(Dto|DTO|Request|Response|Entity|Exception|Error|Event|Command|Query|Message|Payload|Configuration|Config|Properties|Options|Settings|Constants?|Utils?|Helpers?|Application|Program|Startup|Module|Main|Tests?|Spec|Schema|Record|Enum|Status|Exceptions|Extensions|Attribute|Filter|Interceptor|Middleware|Advice|Aspect|Initializer|Migration|Migrations|Seeder|Seed|Fixture|Factory)$/;
const VERB_ANN = { GetMapping: 'GET', PostMapping: 'POST', PutMapping: 'PUT', DeleteMapping: 'DELETE', PatchMapping: 'PATCH', HttpGet: 'GET', HttpPost: 'POST', HttpPut: 'PUT', HttpDelete: 'DELETE', HttpPatch: 'PATCH', HttpHead: 'HEAD', HttpOptions: 'OPTIONS' };
const JAXRS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);
const MN_VERB = { Get: 'GET', Post: 'POST', Put: 'PUT', Delete: 'DELETE', Patch: 'PATCH', Head: 'HEAD', Options: 'OPTIONS', All: 'ANY' };
const SECURED = /^(PreAuthorize|PostAuthorize|Secured|RolesAllowed|Authenticated|Authorize|UseGuards|Roles|PermitAll|login_required|permission_required|jwt_required|requires_auth|RequiresPermissions|RequiresRoles)$/;

function annNames(list) { return new Set((list || []).map(a => a.name)); }
function findAnn(list, ...names) { return (list || []).find(a => names.includes(a.name)); }

function joinPath(...parts) {
  let p = parts.filter(x => x != null && x !== '').map(String).join('/');
  p = '/' + p.replace(/\/+/g, '/').replace(/^\/+/, '');
  p = p.replace(/:(\w+)/g, '{$1}').replace(/<(?:\w+:)?(\w+)>/g, '{$1}').replace(/\{(\w+):[^}]*\}/g, '{$1}');
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p;
}

// First value of an annotation argument: value/path/positional, resolving constants & placeholders.
function annValues(ann, ctx, keys = ['value', 'path']) {
  if (!ann || !ann.args) return [];
  const a = parseArgs(ann.args);
  let raw = null;
  for (const k of keys) if (a[k] != null) { raw = a[k]; break; }
  if (raw == null && a._pos.length) raw = a._pos[0];
  if (raw == null) return [];
  raw = raw.trim();
  let items;
  if (/^[{\[]/.test(raw) || /^(arrayOf|listOf|new\s+\w+\[\])\s*\(/.test(raw)) items = splitTop(raw.replace(/^(arrayOf|listOf)\s*\(|^\{|^\[|\}$|\]$|\)$/g, ''));
  else items = [raw];
  return items.map(i => evalExpr(i, ctx)).filter(x => x !== '');
}

function argVal(ann, key, ctx) {
  if (!ann) return null;
  const a = parseArgs(ann.args);
  if (a[key] == null) return null;
  const v = a[key].trim();
  if (/^[{\[]/.test(v)) return splitTop(v.slice(1, -1)).map(i => evalExpr(i, ctx));
  return evalExpr(v, ctx);
}

function scheduleEntry(expr, kind, framework, extra = {}) {
  const human = schedule.describe(expr, kind);
  return { kind: 'scheduled', expr: String(expr), exprKind: kind, human, framework, ...extra };
}

// ---- entries for class units ----
function classEntries(unit, svc) {
  const ctx = { unit, svc };
  const names = annNames(unit.annotations);
  const sup = new Set(unit.superNames);
  const isClientIface = names.has('FeignClient') || names.has('RegisterRestClient') || names.has('HttpExchange') || (names.has('Client') && unit.keyword === 'interface') || names.has('KafkaClient') || names.has('RabbitClient');
  unit.isClientIface = isClientIface;
  if (isClientIface) return;
  // class-level prefixes
  let prefix = '';
  const rm = findAnn(unit.annotations, 'RequestMapping', 'Path', 'Route', 'Controller', 'RoutePrefix');
  if (rm && rm.args) prefix = annValues(rm, ctx, ['value', 'path', 'template'])[0] || '';
  const ctlName = unit.name.replace(/Controller$/, '');
  prefix = prefix.replace(/\[controller\]/gi, ctlName.toLowerCase()).replace(/\[action\]/gi, '');
  const isGrpc = names.has('GrpcService') || unit.superNames.some(s => /ImplBase$/.test(s)) || (unit.lang === 'cs' && unit.supers.some(s => /\.\w+Base$/.test(s) && /Grpc|Greeter|Service/.test(s)));
  const isSoap = names.has('WebService') || names.has('WebServiceProvider');
  const classSecured = unit.annotations.some(a => SECURED.test(a.name));
  const isNestCtl = unit.lang === 'ts' || unit.lang === 'js';

  // Micronaut / Spring class-level KafkaListener with method-level @Topic
  const classKafka = findAnn(unit.annotations, 'KafkaListener', 'RabbitListener');
  const mdb = findAnn(unit.annotations, 'MessageDriven');
  const quartz = sup.has('Job') || sup.has('QuartzJobBean') || sup.has('IJob');
  const hosted = sup.has('BackgroundService') || sup.has('IHostedService');
  const masstransit = unit.supers.find(s => /^IConsumer\s*</.test(s));

  for (const m of unit.methods) {
    m.entries = m.entries || [];
    const an = annNames(m.annotations);
    const secured = classSecured || m.annotations.some(a => SECURED.test(a.name));
    // ---- HTTP ----
    let verb = null, paths = null;
    for (const a of m.annotations) {
      if (VERB_ANN[a.name]) { verb = VERB_ANN[a.name]; paths = annValues(a, ctx, ['value', 'path', 'template']); if (!paths.length) paths = ['']; }
      else if (a.name === 'RequestMapping' && m.annotations.length) {
        const mm = /method\s*=\s*\{?\s*(?:RequestMethod\.)?(\w+)/.exec(a.args || '');
        verb = mm ? mm[1].toUpperCase() : 'ANY'; paths = annValues(a, ctx); if (!paths.length) paths = [''];
      } else if (JAXRS.has(a.name) && !a.args) { verb = a.name; }
      else if (MN_VERB[a.name] && (unit.lang === 'ts' || unit.lang === 'js' || names.has('Controller'))) { verb = MN_VERB[a.name]; paths = annValues(a, ctx, ['value', 'uri', 'path']); if (!paths.length) paths = ['']; }
    }
    if (verb && !paths) { const pa = findAnn(m.annotations, 'Path', 'Route'); paths = pa ? annValues(pa, ctx, ['value', 'template']) : ['']; }
    if (verb && unit.lang === 'cs') { const ra = findAnn(m.annotations, 'Route'); if (ra && paths.length === 1 && !paths[0]) paths = annValues(ra, ctx, ['template', 'value']); }
    if (verb) {
      for (const p of paths) {
        const full = /^~\//.test(p) ? joinPath(p.slice(1)) : joinPath(prefix, p.replace(/\[action\]/gi, m.name));
        m.entries.push({ kind: 'http', verb, path: full, secured, framework: frameworkOf(unit, svc) });
      }
      continue;
    }
    // ---- gRPC / SOAP ----
    if (isGrpc && !m.isCtor && /override|public/.test(m.modifiers || 'public') && !/^(bindService|toString|equals|hashCode)$/.test(m.name)) {
      const svcName = (unit.supers[0] || unit.name).replace(/Grpc\.\w+ImplBase$|ImplBase$|Base$/, '').split('.').filter(Boolean).pop() || unit.name;
      m.entries.push({ kind: 'rpc', verb: 'gRPC', path: `${svcName}/${m.name}`, secured, framework: 'gRPC' });
      continue;
    }
    if (isSoap && !m.isCtor && (an.has('WebMethod') || /public/.test(m.modifiers || '')) && !/static/.test(m.modifiers || '')) {
      const wm = findAnn(m.annotations, 'WebMethod');
      const op = (wm && argVal(wm, 'operationName', ctx)) || m.name;
      m.entries.push({ kind: 'http', verb: 'SOAP', path: `${unit.name}#${op}`, secured, framework: 'JAX-WS' });
      continue;
    }
    // ---- messaging ----
    const kl = findAnn(m.annotations, 'KafkaListener');
    if (kl) {
      let topics = argVal(kl, 'topics', ctx) || argVal(kl, 'topicPattern', ctx) || argVal(kl, 'value', ctx);
      if (!topics) { const t = findAnn(m.annotations, 'Topic', 'Topics'); topics = t ? annValues(t, ctx) : ['?']; }
      for (const t of [].concat(topics)) m.entries.push({ kind: 'consumer', broker: 'Kafka', topic: t, framework: 'Spring Kafka' });
      continue;
    }
    if (classKafka && findAnn(m.annotations, 'Topic', 'Queue')) {
      const t = findAnn(m.annotations, 'Topic', 'Queue');
      const broker = classKafka.name === 'RabbitListener' ? 'RabbitMQ' : 'Kafka';
      for (const x of annValues(t, ctx)) m.entries.push({ kind: 'consumer', broker, topic: x, framework: 'Micronaut' });
      continue;
    }
    const rl = findAnn(m.annotations, 'RabbitListener');
    if (rl) {
      let qs = argVal(rl, 'queues', ctx) || argVal(rl, 'value', ctx);
      if (!qs) { const qm = /@Queue\s*\(\s*(?:value\s*=\s*)?([^,)]+)/.exec(rl.args); qs = qm ? [evalExpr(qm[1], ctx)] : ['?']; }
      for (const q of [].concat(qs)) m.entries.push({ kind: 'consumer', broker: 'RabbitMQ', topic: q, framework: 'Spring AMQP' });
      continue;
    }
    const jl = findAnn(m.annotations, 'JmsListener', 'SqsListener');
    if (jl) {
      const d = argVal(jl, 'destination', ctx) || argVal(jl, 'value', ctx) || annValues(jl, ctx)[0] || '?';
      for (const q of [].concat(d)) m.entries.push({ kind: 'consumer', broker: jl.name === 'SqsListener' ? 'SQS' : 'JMS', topic: q, framework: jl.name === 'SqsListener' ? 'Spring Cloud AWS' : 'JMS' });
      continue;
    }
    const inc = findAnn(m.annotations, 'Incoming');
    if (inc) {
      const ch = annValues(inc, ctx)[0] || '?';
      const r = smallrye(svc, 'incoming', ch);
      m.entries.push({ kind: 'consumer', broker: r.broker, topic: r.topic, channel: ch, framework: 'SmallRye Reactive Messaging' });
      const out = findAnn(m.annotations, 'Outgoing');
      if (out) { const oc = annValues(out, ctx)[0]; m.outgoing = smallrye(svc, 'outgoing', oc); }
      continue;
    }
    const nest = findAnn(m.annotations, 'MessagePattern', 'EventPattern');
    if (nest) {
      const t = annValues(nest, ctx)[0] || '?';
      const broker = svc.cfg.deps.some(d => /kafkajs/.test(d)) ? 'Kafka' : svc.cfg.deps.some(d => /amqp/.test(d)) ? 'RabbitMQ' : 'Message broker';
      m.entries.push({ kind: 'consumer', broker, topic: t, framework: 'NestJS microservices' });
      continue;
    }
    if (mdb && m.name === 'onMessage') {
      const d = /propertyName\s*=\s*"destination(?:Lookup)?"\s*,\s*propertyValue\s*=\s*"([^"]+)"/.exec(mdb.args) || /mappedName\s*=\s*"([^"]+)"/.exec(mdb.args);
      m.entries.push({ kind: 'consumer', broker: 'JMS', topic: d ? d[1].split('/').pop() : unit.name, framework: 'EJB MDB' });
      continue;
    }
    if (masstransit && m.name === 'Consume') {
      const msg = /<\s*([\w.]+)\s*>/.exec(masstransit)[1].split('.').pop();
      const broker = svc.cfg.deps.some(d => /MassTransit\.RabbitMQ/i.test(d)) ? 'RabbitMQ' : svc.cfg.deps.some(d => /MassTransit\.(Kafka|Riders)/i.test(d)) ? 'Kafka' : svc.cfg.deps.some(d => /AzureServiceBus/i.test(d)) ? 'Azure Service Bus' : svc.cfg.deps.some(d => /AmazonSqs/i.test(d)) ? 'SQS' : 'MassTransit';
      m.entries.push({ kind: 'consumer', broker, topic: msg, messageType: true, framework: 'MassTransit' });
      continue;
    }
    // ---- schedules ----
    const sc = findAnn(m.annotations, 'Scheduled');
    if (sc) {
      const a = parseArgs(sc.args);
      const get = k => a[k] != null ? evalExpr(a[k], ctx) : null;
      let e;
      if (get('cron')) e = scheduleEntry(get('cron'), 'cron', 'Scheduled');
      else if (get('every')) e = scheduleEntry(get('every'), 'every', 'Quarkus Scheduler');
      else if (get('fixedRate') || get('fixedRateString')) e = scheduleEntry(get('fixedRate') || get('fixedRateString'), 'fixedRate', 'Spring Scheduling');
      else if (get('fixedDelay') || get('fixedDelayString')) e = scheduleEntry(get('fixedDelay') || get('fixedDelayString'), 'fixedDelay', 'Spring Scheduling');
      else if (a._pos.length) e = scheduleEntry(evalExpr(a._pos[0], ctx), 'cron', 'Scheduled');
      else e = scheduleEntry('', 'cron', 'Scheduled');
      const unitArg = a.timeUnit ? / (SECONDS|MINUTES|HOURS|DAYS)/.exec(' ' + a.timeUnit.replace(/.*\./, '')) : null;
      if (unitArg && /^\d+$/.test(e.expr)) { const mult = { SECONDS: 1000, MINUTES: 60000, HOURS: 3600000, DAYS: 86400000 }[unitArg[1]]; e.expr = String(+e.expr * mult); e.human = schedule.describe(e.expr, e.exprKind); }
      if (unit.lang === 'kotlin' || unit.lang === 'java') e.framework = svc.stackHas('Quarkus') ? 'Quarkus Scheduler' : svc.stackHas('Micronaut') ? 'Micronaut Scheduling' : 'Spring Scheduling';
      m.entries.push(e);
      continue;
    }
    const ejb = findAnn(m.annotations, 'Schedule');
    if (ejb) {
      const a = parseArgs(ejb.args);
      const g = (k, d) => a[k] != null ? unquote(a[k]).replace(/\s/g, '') : d;
      const expr = [g('second', '0'), g('minute', '0'), g('hour', '0'), g('dayOfMonth', '*'), g('month', '*'), g('dayOfWeek', '*').toUpperCase()].join(' ');
      m.entries.push(scheduleEntry(expr, 'cron', 'EJB Timer'));
      continue;
    }
    const cron = findAnn(m.annotations, 'Cron');
    if (cron) {
      let expr = annValues(cron, ctx)[0] || '';
      const ce = /CronExpression\.(\w+)/.exec(cron.args);
      if (ce) expr = nestCron(ce[1]);
      m.entries.push(scheduleEntry(expr, 'cron', 'NestJS Schedule'));
      continue;
    }
    const iv = findAnn(m.annotations, 'Interval');
    if (iv) { const vals = splitTop(iv.args); m.entries.push(scheduleEntry(evalExpr(vals[vals.length - 1], ctx), 'fixedRate', 'NestJS Schedule')); continue; }
    // ---- startup ----
    const el = findAnn(m.annotations, 'EventListener');
    const observesStartup = m.params.some(p => (p.annotations || []).some(a => a.name === 'Observes') && /StartupEvent/.test(p.type || ''));
    if ((el && /ApplicationReadyEvent|ContextRefreshedEvent|ApplicationStartedEvent|StartupEvent|ServerStartupEvent/.test(el.args + ' ' + m.params.map(p => p.type).join(' '))) || observesStartup) {
      m.entries.push({ kind: 'startup', framework: 'lifecycle event' }); continue;
    }
    if (an.has('PostConstruct') && (names.has('Startup') || names.has('Singleton') && names.has('Startup'))) { m.entries.push({ kind: 'startup', framework: 'EJB @Startup' }); continue; }
    if ((sup.has('CommandLineRunner') || sup.has('ApplicationRunner')) && m.name === 'run') { m.entries.push({ kind: 'startup', framework: 'Spring Boot runner' }); continue; }
    if ((sup.has('OnModuleInit') && m.name === 'onModuleInit') || (sup.has('OnApplicationBootstrap') && m.name === 'onApplicationBootstrap')) { m.entries.push({ kind: 'startup', framework: 'NestJS lifecycle' }); continue; }
    if (quartz && (m.name === 'execute' || m.name === 'executeInternal' || m.name === 'Execute')) {
      const c = svc.quartzCron[unit.name];
      m.entries.push(c ? scheduleEntry(c, 'cron', 'Quartz') : { kind: 'scheduled', expr: '', exprKind: 'cron', human: 'on a Quartz trigger', framework: 'Quartz' });
      continue;
    }
    if (svc.hangfire[unit.name] && svc.hangfire[unit.name][m.name]) { m.entries.push(scheduleEntry(svc.hangfire[unit.name][m.name], 'cron', 'Hangfire')); continue; }
    if (hosted && (m.name === 'ExecuteAsync' || m.name === 'StartAsync')) {
      const body = m.body;
      let t = /PeriodicTimer\s*\(\s*TimeSpan\.From(\w+)\(\s*([\d.]+)/.exec(body) || /Task\.Delay\(\s*TimeSpan\.From(\w+)\(\s*([\d.]+)/.exec(body);
      const sub = /\.Subscribe\(\s*([^)]+)\)/.exec(body);
      if (sub && /Consume\(/.test(body)) {
        const topics = splitTop(sub[1].replace(/^new\s*\[\]\s*\{|\}$/g, '')).map(x => evalExpr(x, { unit, svc, method: m }));
        for (const tp of topics) m.entries.push({ kind: 'consumer', broker: 'Kafka', topic: tp, framework: 'Confluent.Kafka' });
      } else if (t) {
        const mult = { Milliseconds: 1, Seconds: 1000, Minutes: 60000, Hours: 3600000, Days: 86400000 }[t[1]] || 1000;
        m.entries.push(scheduleEntry(String(+t[2] * mult), 'fixedRate', 'BackgroundService'));
      } else if ((t = /Task\.Delay\(\s*(\d+)/.exec(body))) m.entries.push(scheduleEntry(t[1], 'fixedRate', 'BackgroundService'));
      else if (m.name === 'ExecuteAsync' || !unit.methods.some(x => x.name === 'ExecuteAsync')) m.entries.push({ kind: 'startup', framework: 'Hosted service' });
      continue;
    }
    // ---- health ----
    if ((sup.has('HealthIndicator') || sup.has('AbstractHealthIndicator') || sup.has('ReactiveHealthIndicator')) && /^(health|doHealthCheck)$/.test(m.name)) { m.entries.push({ kind: 'http', verb: 'GET', path: '/actuator/health', health: true, framework: 'Spring Actuator' }); continue; }
    if (sup.has('HealthCheck') && m.name === 'call') { m.entries.push({ kind: 'http', verb: 'GET', path: names.has('Liveness') ? '/q/health/live' : '/q/health/ready', health: true, framework: 'MicroProfile Health' }); continue; }
    if (sup.has('IHealthCheck') && m.name === 'CheckHealthAsync') { m.entries.push({ kind: 'http', verb: 'GET', path: svc.healthPath || '/health', health: true, framework: 'ASP.NET Health Checks' }); continue; }
    // ---- outgoing-only reactive messaging (@Outgoing producer method acts as a scheduled-ish generator) ----
    const og = findAnn(m.annotations, 'Outgoing');
    if (og) m.outgoing = smallrye(svc, 'outgoing', annValues(og, ctx)[0]);
    void isNestCtl;
  }
}

function nestCron(name) {
  const map = {
    EVERY_SECOND: '* * * * * *', EVERY_5_SECONDS: '*/5 * * * * *', EVERY_10_SECONDS: '*/10 * * * * *', EVERY_30_SECONDS: '*/30 * * * * *',
    EVERY_MINUTE: '0 * * * * *', EVERY_5_MINUTES: '0 */5 * * * *', EVERY_10_MINUTES: '0 */10 * * * *', EVERY_30_MINUTES: '0 */30 * * * *',
    EVERY_HOUR: '0 0 * * * *', EVERY_DAY_AT_MIDNIGHT: '0 0 0 * * *', EVERY_DAY_AT_1AM: '0 0 1 * * *', EVERY_WEEKDAY: '0 0 0 * * 1-5', EVERY_WEEKEND: '0 0 0 * * 6,0', EVERY_WEEK: '0 0 0 * * 0', MONDAY_TO_FRIDAY_AT_9AM: '0 0 9 * * 1-5'
  };
  return map[name] || name.toLowerCase().replace(/_/g, ' ');
}

function smallrye(svc, dir, ch) {
  const base = `mp.messaging.${dir}.${ch}`;
  const g = k => svc.cfg.get(`${base}.${k}`) ?? svc.cfg.get(`mp.messaging.${dir}."${ch}".${k}`);
  const connector = String(g('connector') || '');
  const broker = /rabbit/.test(connector) ? 'RabbitMQ' : /amqp/.test(connector) ? 'AMQP' : /jms/.test(connector) ? 'JMS' : /kafka/.test(connector) || svc.stackHas('Kafka') ? 'Kafka' : 'Message broker';
  const topic = g('topic') || g('address') || g('queue.name') || g('exchange.name') || ch;
  return { broker, topic: svc.cfg.resolve(String(topic)) };
}

function frameworkOf(unit, svc) {
  if (unit.lang === 'cs') return 'ASP.NET Core';
  if (unit.lang === 'ts' || unit.lang === 'js') return 'NestJS';
  if (svc.stackHas('Spring Boot')) return 'Spring MVC';
  if (svc.stackHas('Quarkus')) return 'Quarkus REST';
  if (svc.stackHas('Micronaut')) return 'Micronaut';
  return 'JAX-RS';
}

const REPO_SUPER = /^((Crud|Jpa|PagingAndSorting|ListCrud|ListPagingAndSorting|Mongo|Reactive\w*|R2dbc|Coroutine\w*|Elasticsearch|Neo4j|Cassandra|Redis|Kotlin\w*|Page\w*)Repository|PanacheRepository(Base)?|PanacheMongoRepository(Base)?|DbContext|IdentityDbContext|Repository|PrismaClient|GenericRepository|BaseRepository|EntityRepository)$/;

function isExcluded(unit) {
  const names = annNames(unit.annotations);
  if (names.has('Entity') || names.has('Table') || names.has('Document') || names.has('Embeddable') || names.has('MappedSuperclass') || names.has('Configuration') || names.has('ConfigurationProperties') || names.has('SpringBootApplication') || names.has('QuarkusMain') || names.has('Module') || names.has('dataclass') || names.has('Schema') || names.has('ObjectType') || names.has('InputType')) return true;
  if (unit.keyword === 'enum' || unit.keyword === 'record' || unit.keyword === 'struct' || unit.keyword === 'object' && !names.size && !unit.methods.length) return true;
  if (unit.lang === 'python' && unit.superNames.some(s => /^(BaseModel|Base|Model|DeclarativeBase|Schema|TypedDict|Enum|IntEnum|StrEnum|Exception|BaseSettings|AppConfig|TestCase|Serializer|ModelSerializer|Form|ModelForm|Migration)$/.test(s))) return true;
  if (unit.lang === 'python' && unit.annotations.some(a => a.name === 'dataclass')) return true;
  if (/^(data\s+)?class$/.test(unit.keyword) && /\bdata\b/.test(unit.modifiers || '')) return true;
  return false;
}

module.exports = { classEntries, joinPath, annValues, argVal, findAnn, annNames, isExcluded, scheduleEntry, smallrye, STEREO, DATA_NAME, REPO_SUPER, SECURED, VERB_ANN, JAXRS, MN_VERB };
