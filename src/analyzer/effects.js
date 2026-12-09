'use strict';
// Finds, in order, what a method does: calls to other components and side effects on
// infrastructure (HTTP, messaging, SQL, mail, gRPC).
const { splitTop, unquote, matchBrace } = require('./text');
const { evalExpr, externalName, nameFromKey } = require('./resolve');

const INFRA_TYPES = [
  [/^(KafkaTemplate|ReactiveKafkaProducerTemplate|KafkaProducer|Producer|IProducer|KafkaSender)$/, 'kafka'],
  [/^(RabbitTemplate|AmqpTemplate|RabbitMessagingTemplate|AmqpAdmin)$/, 'rabbit'],
  [/^(JmsTemplate|JMSContext|JmsMessagingTemplate)$/, 'jms'],
  [/^(SqsTemplate|SqsAsyncClient|AmazonSQS|SnsTemplate)$/, 'sqs'],
  [/^StreamBridge$/, 'stream'],
  [/^(Emitter|MutinyEmitter)$/, 'emitter'],
  [/^(IPublishEndpoint|IBus|ISendEndpointProvider|IPublisher|ITopicProducer)$/, 'masstransit'],
  [/^(ClientProxy|ClientKafka|ClientRMQ|ClientNats|ClientRedis)$/, 'nestclient'],
  [/^Queue$/, 'bull'],
  [/^(RestTemplate|WebClient|RestClient|HttpClient|OkHttpClient|CloseableHttpClient|HttpService|AxiosInstance|IHttpClientFactory|RestOperations|TestRestTemplate|AsyncClient|Client)$/, 'http'],
  [/^(JdbcTemplate|NamedParameterJdbcTemplate|JdbcClient|EntityManager|DataSource|DSLContext|MongoTemplate|ReactiveMongoTemplate|R2dbcEntityTemplate|DatabaseClient|SqlConnection|IDbConnection|NpgsqlConnection|NpgsqlDataSource|Pool|PoolClient|Knex|PrismaClient|PrismaService|Session|AsyncSession|Connection|Jdbi|Handle|Sql2o|PgPool|SqlClient|IMongoDatabase|IMongoCollection|Db|Collection|DataSourceLike|Sequelize|DataSource|EntityManagerFactory|SessionFactory|Mutiny\.Session)$/, 'db'],
  [/^(RedisTemplate|StringRedisTemplate|ReactiveRedisTemplate|ReactiveStringRedisTemplate|IDistributedCache|IConnectionMultiplexer|IDatabase|Redis|RedisClient|RedisClientType|Jedis|JedisPool|RedisCommands|Cluster|CacheManager|Cache)$/, 'redis'],
  [/^(JavaMailSender|MailSender|Mailer|ReactiveMailer|SmtpClient|ISmtpClient|IEmailSender|Transporter|MailService|IFluentEmail|SendGridClient|ISendGridClient)$/, 'mail'],
  [/(BlockingStub|FutureStub|Stub|GrpcClient)$/, 'grpc']
];

const INIT_PATTERNS = [
  [/nodemailer\.createTransport|createTransport\(|smtplib\.SMTP|SMTP_SSL\(|new\s+SmtpClient|new\s+MailService/, 'mail'],
  [/\.producer\(|new\s+Kafka\b|KafkaProducer\(|AIOKafkaProducer\(|Producer\(\{|new\s+ProducerBuilder/, 'kafka'],
  [/new\s+Queue\s*\(/, 'bull'],
  [/axios\.create\(|httpx\.(Async)?Client\(|requests\.Session\(|aiohttp\.ClientSession\(|WebClient\.(create|builder)|RestClient\.(create|builder)|new\s+RestTemplate|HttpClient(\.newHttpClient|\(|\.create)|got\.extend\(|ky\.create\(|ofetch\.create\(/, 'http'],
  [/new\s+(Pool|Client)\s*\(|new\s+PrismaClient|knex\(|create_engine\(|create_async_engine\(|sessionmaker\(|SessionLocal\(|mysql\.createPool|createPool\(|new\s+Sequelize|mongoose\.connect|MongoClient\(|new\s+MongoClient|psycopg2?\.connect|sqlite3\.connect|asyncpg\.create_pool|pg\.Pool|\.getDatabase\(/, 'db'],
  [/new\s+Redis\(|createClient\(|redis\.Redis\(|Redis\.from_url|redis\.from_url|StrictRedis\(|IORedis/, 'redis'],
  [/Stub\(|\.newBlockingStub\(|\.newStub\(|\.newFutureStub\(/, 'grpc']
];

// ORM session calls that only stage a change (SQLAlchemy unit of work).
const UOW_METHODS = /^(add|add_all|delete|merge|expunge)$/;

function infraOfType(type) {
  if (!type) return null;
  for (const [re, k] of INFRA_TYPES) if (re.test(type)) return k;
  return null;
}
function infraOfInit(init) {
  if (!init) return null;
  for (const [re, k] of INIT_PATTERNS) if (re.test(init)) return k;
  return null;
}

const HTTP_METHODS = {
  getForObject: 'GET', getForEntity: 'GET', postForObject: 'POST', postForEntity: 'POST', postForLocation: 'POST', put: 'PUT', delete: 'DELETE', patchForObject: 'PATCH', exchange: null,
  get: 'GET', post: 'POST', patch: 'PATCH', head: 'HEAD', options: 'OPTIONS', request: null, send: null, fetch: 'GET',
  GetAsync: 'GET', PostAsync: 'POST', PutAsync: 'PUT', DeleteAsync: 'DELETE', PatchAsync: 'PATCH', GetFromJsonAsync: 'GET', PostAsJsonAsync: 'POST', PutAsJsonAsync: 'PUT', PatchAsJsonAsync: 'PATCH', GetStringAsync: 'GET', GetStreamAsync: 'GET', GetByteArrayAsync: 'GET', SendAsync: null
};

function sqlSummary(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  const m = /\b(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO|UPSERT)\b[\s\S]*?(?:\bFROM\s+|\bINTO\s+|^UPDATE\s+|\bUPDATE\s+)?([\w."]+)/i.exec(s);
  if (!m) return null;
  const verb = m[1].split(/\s+/)[0].toUpperCase();
  let table = m[2];
  if (verb === 'SELECT') { const f = /\bFROM\s+([\w."]+)/i.exec(s); table = f ? f[1] : table; }
  if (verb === 'UPDATE') { const f = /\bUPDATE\s+([\w."]+)/i.exec(s); table = f ? f[1] : table; }
  return `${verb} ${String(table).replace(/"/g, '')}`;
}

function sqlVerbFromMethod(name) {
  const n = String(name).replace(/Async$/, '').toLowerCase();
  if (/^(find|get|read|load|query|select|search|list|fetch|exists|count|all|filter|first|single|retrieve|lookup|by|where|tolist|any|sum|max|min|aggregate|include|asnotracking|stream|page)/i.test(n)) return 'SELECT';
  if (/^(save|insert|create|add|persist|store|put|register|upsert)/i.test(n)) return /upsert/i.test(n) ? 'UPSERT' : n.startsWith('save') ? 'INSERT/UPDATE' : 'INSERT';
  if (/^(update|merge|set|modify|patch|mark|increment|decrement)/i.test(n)) return 'UPDATE';
  if (/^(delete|remove|purge|clear|truncate|drop)/i.test(n)) return 'DELETE';
  return 'SQL';
}

function lineAt(method, pos) {
  const body = method.body || '';
  const before = body.slice(0, pos);
  const total = (body.match(/\n/g) || []).length;
  const bodyLine = (method.endLine || method.line) - total;
  return Math.max(method.line, bodyLine + (before.match(/\n/g) || []).length);
}

// Receivers known in this scope: name -> { type, infra, unitName, alias, init }
function scopeOf(unit, method) {
  const scope = {};
  for (const [n, f] of Object.entries(unit.fields || {})) {
    const ann = (f.annotations || []).map(a => a.name);
    let infra = infraOfType(f.base) || infraOfInit(f.init);
    if (ann.includes('Channel')) infra = 'emitter';
    if (ann.includes('GrpcClient')) infra = 'grpc';
    if (ann.includes('RestClient') && !infra) infra = null;
    scope[n] = { name: n, type: f.base, generics: f.generics || [], infra, init: f.init, annotations: f.annotations || [], alias: f.alias };
  }
  for (const p of method.params || []) {
    const base = p.type ? String(p.type).replace(/^.*\./, '').replace(/[<\[?].*$/, '') : null;
    scope[p.name] = { name: p.name, type: base, generics: [], infra: infraOfType(base), param: true, depends: p.depends };
  }
  for (const [n, init] of Object.entries(unit.vars || {})) {
    if (scope[n]) continue;
    const t = /^(?:new\s+)?([A-Z][\w.]*)\s*\(/.exec(init);
    scope[n] = { name: n, type: t ? t[1].split('.').pop() : null, generics: [], infra: infraOfInit(init) || (t ? infraOfType(t[1]) : null), init, moduleVar: true };
  }
  // locals inside the method: const producer = kafka.producer(); var client = _factory.CreateClient("x")
  const re = /(?:\b(?:const|let|var|val|final|auto)\s+|^\s*|\n\s*)([A-Za-z_$][\w$]*)\s*(?::\s*[\w<>?, .]+)?\s*=\s*(?:await\s+)?([^;\n]+)/g; let m;
  while ((m = re.exec(method.body || ''))) {
    if (scope[m[1]] && !scope[m[1]].param) continue;
    const init = m[2];
    let infra = infraOfInit(init);
    const fac = /CreateClient\(\s*"([^"]+)"/.exec(init);
    if (fac) infra = 'http';
    const nw = /^new\s+([A-Z][\w.]*)/.exec(init) || /^([A-Z]\w*)\(/.exec(init);
    if (infra || (nw && !scope[m[1]])) scope[m[1]] = { name: m[1], type: nw ? nw[1].split('.').pop() : null, generics: [], infra: infra || (nw ? infraOfType(nw[1]) : null), init, local: true, clientName: fac ? fac[1] : null };
  }
  return scope;
}

function clientBase(unit, svc, recv) {
  const text = unit.text || '';
  let m;
  if (recv && recv.init) {
    if ((m = /baseUrl\(\s*([^)]+)\)|rootUri\(\s*([^)]+)\)|WebClient\.create\(\s*([^)]+)\)|baseURL\s*:\s*([^,}\n]+)|base_url\s*=\s*([^,)\n]+)|prefixUrl\s*:\s*([^,}\n]+)/.exec(recv.init))) return evalExpr(m.slice(1).find(Boolean), { unit, svc });
  }
  if (recv && recv.clientName && svc.httpClientBases[recv.clientName]) return svc.httpClientBases[recv.clientName];
  if ((m = /\.baseUrl\(\s*([^)]+)\)|\.rootUri\(\s*([^)]+)\)|WebClient\.create\(\s*([^)]+)\)|BaseAddress\s*=\s*new\s+Uri\(\s*([^)]+)\)|baseURL\s*:\s*([^,}\n]+)|base_url\s*=\s*([^,)\n]+)|defaultRequest\s*\{[^}]*url\(\s*([^)]+)\)/.exec(text))) {
    return evalExpr(m.slice(1).find(Boolean), { unit, svc });
  }
  if (svc.httpClientBases[unit.name]) return svc.httpClientBases[unit.name];
  return null;
}

function joinUrl(base, p) {
  if (!base) return p;
  if (!p) return base;
  if (/^[a-z][\w+.-]*:\/\//i.test(p) || /^\$\{|^\{/.test(p)) return p;
  return base.replace(/\/+$/, '') + '/' + String(p).replace(/^\/+/, '');
}

function httpExt(unit, svc, url, verb, opts = {}) {
  const u = String(url || '');
  let name = externalName(u, null);
  const hostless = !name || name === 'localhost';
  // A unit named as a client of one service (PaymentClient, billing_api) names
  // the service it calls; any other module calling a runtime URL does not.
  if (hostless) name = opts.clientName || (CLIENT_UNIT.test(String(unit.clientId || unit.name || '')) ? clientNameOf(unit) : null) || 'external-api';
  let pathPart = u.replace(/^[a-z][\w+.-]*:\/\/[^/]+/i, '').replace(/^\$\{[^}]+\}|^\{[^}]+\}/, '');
  if (!pathPart.startsWith('/')) pathPart = pathPart ? '/' + pathPart : '';
  pathPart = pathPart.replace(/\{[^}]*\}|\$\{[^}]*\}/g, '{}').replace(/\?.*$/, '');
  const varKey = (/^\$\{([^}:]+)/.exec(u) || /^\{([^}]+)\}/.exec(u) || [])[1] || opts.key || null;
  return { kind: 'external', name, url: u, verb: verb || 'GET', path: pathPart || '/', host: (/^[a-z][\w+.-]*:\/\/(?:[^@/]*@)?([^/:?#]+)/i.exec(u) || [])[1] || null, varKey, clientName: opts.clientName || clientNameOf(unit), rpc: !!opts.rpc };
}

const CLIENT_UNIT = /(Client|Gateway|Adapter|Api|API|Proxy|Connector|_client|_api|_gateway|-client|-api)$/;

function clientNameOf(unit) {
  const n = unit.clientId || unit.name;
  const s = String(n).replace(/(Http)?(Client|Gateway|Adapter|Api|Proxy|Connector|RestClient|Service)$/i, '');
  return nameFromKey(s) || null;
}

function topicExt(broker, name, extra = {}) {
  return { kind: 'queue', broker, name: String(name || '?'), ...extra };
}

function docstringRanges(body) {
  const out = []; const re = /("""|''')/g; let m;
  while ((m = re.exec(body))) {
    const end = body.indexOf(m[1], m.index + 3);
    if (end < 0) break;
    out.push([m.index, end + 3]); re.lastIndex = end + 3;
  }
  return out;
}

function firstArgs(body, openIdx) {
  const close = matchBrace(body, openIdx, '(', ')');
  return { args: splitTop(body.slice(openIdx + 1, close)), close };
}

// ------------------------------------------------------------------
function methodEvents(unit, method, svc) {
  const events = [];
  const body = method.body || '';
  const scope = scopeOf(unit, method);
  const ctx = { unit, method, svc };
  const push = (pos, ev) => { ev.pos = pos; ev.line = lineAt(method, pos); events.push(ev); };
  const used = new Set();

  // receiver.method( ... )
  const re = /(?:\b(?:this|self)\s*\.\s*)?\b([A-Za-z_$][\w$]*)\s*[?!]{0,2}\s*\.\s*((?:[A-Za-z_$][\w$]*\s*\.\s*)*[A-Za-z_$][\w$]*)\s*(?:<[^<>()]*(?:<[^<>()]*>)?[^<>()]*>)?\s*\(/g;
  let m;
  while ((m = re.exec(body))) {
    const recvName = m[1];
    const chain = m[2].replace(/\s+/g, '');
    const methName = chain.split('.').pop();
    const pos = m.index;
    const open = m.index + m[0].length - 1;
    if (recvName === 'this' || recvName === 'self') {
      push(pos, { kind: 'self', method: chain.split('.')[0] });
      continue;
    }
    const r = scope[recvName];
    if (r && r.infra) {
      const ev = infraEffect(r, recvName, chain, methName, body, open, ctx);
      if (ev) { push(pos, ev); used.add(pos); }
      continue;
    }
    const imp = unit.imports && unit.imports[recvName];
    if (imp && !imp.file && (!r || r.moduleVar)) continue;
    if (/^(delay|apply_async|s|si|signature)$/.test(methName) && unit.lang === 'python') continue;
    if (r || imp) {
      push(pos, { kind: 'call', recv: recvName, method: chain.split('.')[0] === methName ? methName : chain, rawMethod: methName, scope: r || null, import: unit.imports ? unit.imports[recvName] : null });
      continue;
    }
    // unknown receivers handled by global patterns below
  }
  // direct function calls: imported functions / same-module functions / class instantiation
  const reFn = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g;
  while ((m = reFn.exec(body))) {
    const n = m[1];
    if (/^(if|for|while|switch|catch|return|function|await|typeof|new|super|print|len|str|int|dict|list|set|tuple|isinstance|range|require|console|setTimeout|Promise|Error|Object|Array|JSON|String|Number|Boolean|Math|Date|Optional|List|Map|Set|of|assert|println|log|format|sorted|map|filter|any|all|sum|min|max|open|bool|float|getattr|setattr|hasattr|super|enumerate|zip|async|lambda|not|and|or|in|is)$/.test(n)) continue;
    const pre = body.slice(Math.max(0, m.index - 4), m.index);
    if (/new\s*$/.test(pre)) continue;
    if (unit.imports && unit.imports[n] && unit.imports[n].member && unit.imports[n].member !== '*') {
      if (/^[A-Z]/.test(n)) {
        // constructor: only interesting when a method is chained: Repo().find_all()
        const close = matchBrace(body, m.index + m[0].length - 1, '(', ')');
        const ch = /^\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/.exec(body.slice(close + 1, close + 80));
        if (ch) push(m.index, { kind: 'call', recv: null, fn: n, method: ch[1], import: unit.imports[n], ctor: true });
        continue;
      }
      push(m.index, { kind: 'call', recv: null, fn: n, method: unit.imports[n].member, import: unit.imports[n] }); continue;
    }
    if (unit.methods && unit.methods.some(x => x.name === n && x !== method) && (unit.kind === 'module' || unit.lang === 'kotlin' || unit.lang === 'python')) push(m.index, { kind: 'self', method: n });
  }

  // ---------- global patterns (no typed receiver) ----------
  // Python docstrings are prose; `requests.get(url, ...)` written in one is not a call.
  const docs = unit.lang === 'python' ? docstringRanges(body) : [];
  const inDoc = i => docs.some(([a, b]) => i >= a && i < b);
  const G = (regex, fn) => { regex.lastIndex = 0; let g; while ((g = regex.exec(body))) { if (inDoc(g.index)) continue; if (used.has(g.index) || [...used].some(u => u < g.index && g.index - u < 50 && !/[;\n]/.test(body.slice(u, g.index)))) continue; const ev = fn(g); if (ev) { push(g.index, ev); used.add(g.index); } } };
  // fetch / axios / requests / httpx / got
  // fetch() is the browser/Node API; in Python, or where it is being defined
  // (`def fetch(`, `function fetch(`), it is just a name.
  G(/(?<![\w.$])fetch\s*\(/g, g => {
    if (unit.lang === 'python' || /\b(def|function)\s+$/.test(body.slice(Math.max(0, g.index - 12), g.index))) return null;
    const { args } = firstArgs(body, g.index + g[0].length - 1);
    const vm = args[1] && /method\s*:\s*['"`](\w+)['"`]/.exec(args[1]);
    return { kind: 'effect', type: 'http', ext: httpExt(unit, svc, evalExpr(args[0] || "''", ctx), vm ? vm[1].toUpperCase() : 'GET'), text: '' };
  });
  G(/(?<![\w.$])(axios|requests|httpx|got|superagent|ky|ofetch|\$fetch|needle|urllib3|aiohttp)\s*\.\s*(get|post|put|delete|patch|head|request)\s*\(/g, g => {
    if (scope[g[1]] && !scope[g[1]].moduleVar && !scope[g[1]].local) return null;
    const { args } = firstArgs(body, g.index + g[0].length - 1);
    let verb = g[2].toUpperCase(); let urlExpr = args[0];
    if (verb === 'REQUEST') { const o = args[0] || ''; const um = /url\s*:\s*([^,}]+)/.exec(o); const mm = /method\s*:\s*['"](\w+)['"]/.exec(o); urlExpr = um ? um[1] : o; verb = mm ? mm[1].toUpperCase() : 'GET'; }
    return { kind: 'effect', type: 'http', ext: httpExt(unit, svc, evalExpr(urlExpr || "''", ctx), verb), text: '' };
  });
  G(/(?<![\w.$])axios\s*\(\s*\{/g, g => {
    const o = body.slice(g.index, g.index + 300);
    const um = /url\s*:\s*([^,}\n]+)/.exec(o), mm = /method\s*:\s*['"](\w+)['"]/.exec(o);
    return { kind: 'effect', type: 'http', ext: httpExt(unit, svc, evalExpr(um ? um[1] : "''", ctx), mm ? mm[1].toUpperCase() : 'GET'), text: '' };
  });
  // Java 11 HttpClient: HttpRequest.newBuilder(URI.create(...)) / .uri(URI.create(...))
  G(/HttpRequest\.newBuilder\(\s*(?:URI\.create\()?/g, g => {
    const seg = body.slice(g.index, g.index + 400);
    const um = /URI\.create\(\s*([^)]+)\)/.exec(seg);
    const vm = /\.(GET|POST|PUT|DELETE)\s*\(/.exec(seg) || /\.method\(\s*"(\w+)"/.exec(seg);
    return { kind: 'effect', type: 'http', ext: httpExt(unit, svc, um ? evalExpr(um[1], ctx) : '', vm ? vm[1] : 'GET'), text: '' };
  });
  // HTTP via IHttpClientFactory: _factory.CreateClient("payment").GetAsync(...)
  G(/CreateClient\(\s*"([^"]+)"\s*\)\s*\.\s*(\w+)\s*(?:<[^>]*>)?\(/g, g => {
    const { args } = firstArgs(body, g.index + g[0].length - 1);
    const base = svc.httpClientBases[g[1]] || `\${${g[1]}}`;
    return { kind: 'effect', type: 'http', ext: httpExt(unit, svc, joinUrl(base, evalExpr(args[0] || "''", ctx)), HTTP_METHODS[g[2]] || 'GET', { clientName: g[1] }), text: '' };
  });
  // Django ORM / SQLAlchemy session / DB-API cursors / Prisma / knex / mongoose-like models
  G(/\b([A-Z]\w*)\.objects\.(\w+)\s*\(/g, g => ({ kind: 'effect', type: 'sql', ext: { kind: 'database' }, text: `${sqlVerbFromMethod(g[2])} ${g[1]}` }));
  G(/\b(?:db\.session|session|db|self\.session|self\.db|cursor|conn|connection|cur)\s*\.\s*(query|add|add_all|commit|execute|executemany|scalars|scalar|get|delete|merge|flush|refresh|fetchall|fetchone)\s*\(/g, g => {
    const recv = /^\s*(?:self\.)?(\w+)/.exec(g[0])[1];
    if (scope[recv] && !scope[recv].infra && scope[recv].type && !/Session|Connection|Cursor/.test(scope[recv].type)) return null;
    if (/^(get|delete|add)$/.test(g[1]) && !/session|cursor|conn/.test(g[0])) return null;
    const { args } = firstArgs(body, g.index + g[0].length - 1);
    const sql = args[0] ? sqlSummary(unquote(args[0])) : null;
    if (g[1] === 'commit' || g[1] === 'flush' || g[1] === 'refresh') return null;
    const queued = /session/.test(g[0]) && UOW_METHODS.test(g[1]);
    return { kind: 'effect', type: 'sql', ext: { kind: 'database' }, text: sql || `${g[1] === 'query' || g[1] === 'scalars' || /^fetch/.test(g[1]) ? 'SELECT' : g[1] === 'add' || g[1] === 'add_all' ? 'INSERT' : g[1] === 'delete' ? 'DELETE' : 'SQL'} ${args[0] && /^[A-Z]\w*$/.test(args[0]) ? args[0] : ''}`.trim(), ...(queued ? { queued } : {}) };
  });
  G(/\bprisma\s*\.\s*(\w+)\s*\.\s*(\w+)\s*\(/g, g => scope.prisma && scope.prisma.infra ? null : ({ kind: 'effect', type: 'sql', ext: { kind: 'database' }, text: `${sqlVerbFromMethod(g[2])} ${g[1]}` }));
  G(/(?<![\w.$])knex\s*\(\s*['"]([\w.]+)['"]\s*\)(?:\s*\.\s*(\w+))?/g, g => ({ kind: 'effect', type: 'sql', ext: { kind: 'database' }, text: `${g[2] ? sqlVerbFromMethod(g[2]) : 'SQL'} ${g[1]}` }));
  // JavaMail Transport.send / Django send_mail / Flask-Mail
  G(/\bTransport\.send\s*\(|(?<![\w.])send_mail\s*\(|(?<![\w.])send_mass_mail\s*\(|\bmail\.send\s*\(|EmailMessage\([^)]*\)\.send\(|\.send_message\s*\(|\.sendmail\s*\(/g, g => ({ kind: 'effect', type: 'mail', ext: { kind: 'mail' }, text: 'send e-mail' }));
  // amqplib / pika / kafkajs / python kafka
  G(/\.\s*sendToQueue\s*\(\s*([^,)]+)/g, g => ({ kind: 'effect', type: 'msg', ext: topicExt('RabbitMQ', evalExpr(g[1], ctx), { queue: true }), text: 'sendToQueue' }));
  G(/\bchannel\s*\.\s*publish\s*\(\s*([^,)]+)\s*,\s*([^,)]+)/g, g => { const ex = evalExpr(g[1], ctx); const rk = evalExpr(g[2], ctx); return { kind: 'effect', type: 'msg', ext: topicExt('RabbitMQ', ex || rk, { exchange: !!ex, routingKey: rk }), text: `publish ${rk}` }; });
  G(/basic_publish\s*\(([^)]*)\)/g, g => { const rk = /routing_key\s*=\s*([^,)]+)/.exec(g[1]); const ex = /exchange\s*=\s*([^,)]+)/.exec(g[1]); const exv = ex ? evalExpr(ex[1], ctx) : ''; const rkv = rk ? evalExpr(rk[1], ctx) : '?'; return { kind: 'effect', type: 'msg', ext: topicExt('RabbitMQ', exv || rkv, { queue: !exv }), text: `publish ${rkv}` }; });
  G(/\.\s*send\s*\(\s*\{\s*topic\s*:\s*([^,}]+)/g, g => ({ kind: 'effect', type: 'msg', ext: topicExt('Kafka', evalExpr(g[1], ctx)), text: 'send' }));
  G(/\bproducer\s*\.\s*(send|produce|send_and_wait)\s*\(\s*([^{,)][^,)]*)/g, g => ({ kind: 'effect', type: 'msg', ext: topicExt('Kafka', evalExpr(g[2], ctx)), text: g[1] }));
  // Celery: task.delay() / task.apply_async() / send_task('name')
  G(/\b([A-Za-z_]\w*)\s*\.\s*(delay|apply_async|s|si)\s*\(/g, g => {
    if (g[2] === 's' || g[2] === 'si') return null;
    return { kind: 'celery', task: g[1], text: `${g[1]}.${g[2]}()` };
  });
  G(/\bsend_task\s*\(\s*['"]([\w.]+)['"]/g, g => ({ kind: 'celery', task: g[1].split('.').pop(), text: `send_task ${g[1]}` }));
  // Kotlin/Ktor HttpClient calls on an unknown receiver named client/httpClient
  G(/\b(httpClient|client)\s*\.\s*(get|post|put|delete|patch)\s*\(\s*([^,){]+)/g, g => {
    if (scope[g[1]]) return null;
    if (!/ktor|HttpClient/.test(unit.text || '')) return null;
    return { kind: 'effect', type: 'http', ext: httpExt(unit, svc, joinUrl(clientBase(unit, svc, null), evalExpr(g[3], ctx)), g[2].toUpperCase()), text: '' };
  });

  // annotation-driven outputs
  const sendTo = (method.annotations || []).find(a => a.name === 'SendTo');
  if (sendTo) { const t = evalExpr(splitTop(sendTo.args)[0] || '?', ctx); push(body.length, { kind: 'effect', type: 'msg', ext: topicExt(svc.stackHas('Kafka') ? 'Kafka' : 'RabbitMQ', t), text: 'reply (@SendTo)' }); }
  if (method.outgoing) push(body.length, { kind: 'effect', type: 'msg', ext: topicExt(method.outgoing.broker, method.outgoing.topic), text: 'emit (@Outgoing)' });

  events.sort((a, b) => a.pos - b.pos);
  return events;
}

function infraEffect(r, recvName, chain, methName, body, open, ctx) {
  const { unit, svc } = ctx;
  const { args, close } = firstArgs(body, open);
  const a0 = args[0];
  const ev = (type, ext, text, extra = {}) => ({ kind: 'effect', type, ext, text, ...extra });
  switch (r.infra) {
    case 'kafka': {
      if (!/^(send|sendDefault|produce|ProduceAsync|Produce|send_and_wait|sendAndForget)$/.test(methName)) return null;
      let t = a0;
      const pr = /new\s+ProducerRecord\s*(?:<[^>]*>)?\(\s*([^,)]+)/.exec(a0 || '');
      if (pr) t = pr[1];
      const ob = /topic\s*:\s*([^,}]+)/.exec(a0 || ''); if (ob) t = ob[1];
      if (methName === 'sendDefault') t = svc.cfg.get('spring.kafka.template.default-topic') || 'default-topic';
      return ev('msg', topicExt('Kafka', evalExpr(t || '?', ctx)), methName, { async: true });
    }
    case 'rabbit': {
      if (!/^(convertAndSend|send|convertSendAndReceive|sendAndReceive)$/.test(methName)) return null;
      let ex = null, rk = null;
      if (args.length >= 3) { ex = evalExpr(a0, ctx); rk = evalExpr(args[1], ctx); }
      else rk = evalExpr(a0 || '?', ctx);
      return ev('msg', topicExt('RabbitMQ', ex || rk, { exchange: !!ex, routingKey: rk, queue: !ex }), ex ? `${methName} → ${rk}` : methName, { async: true });
    }
    case 'jms': if (!/^(convertAndSend|send|sendAndReceive)$/.test(methName)) return null; return ev('msg', topicExt('JMS', evalExpr(a0 || '?', ctx), { queue: true }), methName, { async: true });
    case 'sqs': if (!/^(send|convertAndSend|sendMessage|publish)$/.test(methName)) return null; return ev('msg', topicExt('SQS', evalExpr(a0 || '?', ctx), { queue: true }), methName, { async: true });
    case 'stream': {
      if (methName !== 'send') return null;
      const binding = evalExpr(a0 || '?', ctx);
      const dest = svc.cfg.get(`spring.cloud.stream.bindings.${binding}.destination`) || binding.replace(/-out-\d+$/, '');
      return ev('msg', topicExt(svc.stackHas('RabbitMQ') && !svc.stackHas('Kafka') ? 'RabbitMQ' : 'Kafka', svc.cfg.resolve(String(dest))), 'StreamBridge.send', { async: true });
    }
    case 'emitter': {
      if (!/^send/.test(methName)) return null;
      const f = unit.fields[recvName];
      const ch = f && (f.annotations || []).find(a => a.name === 'Channel');
      const chName = ch ? evalExpr(splitTop(ch.args)[0] || '?', ctx) : recvName;
      const rules = require('./rules');
      const r2 = rules.smallrye(svc, 'outgoing', chName);
      return ev('msg', topicExt(r2.broker, r2.topic), methName, { async: true });
    }
    case 'masstransit': {
      if (!/^(Publish|Send|Produce)$/.test(methName)) return null;
      let type = (/<\s*([\w.]+)\s*>/.exec(chain + body.slice(open - 40, open)) || [])[1];
      const nw = /new\s+([\w.]+)/.exec(a0 || '');
      if (nw) type = nw[1];
      if (!type && a0) {
        const v = new RegExp(`\\b(?:var|[A-Z]\\w*)\\s+${a0.trim()}\\s*=\\s*new\\s+([\\w.]+)`).exec(ctx.method.body);
        if (v) type = v[1];
        const prm = ctx.method.params.find(p => p.name === a0.trim());
        if (!type && prm) type = prm.type;
      }
      const broker = svc.cfg.deps.some(d => /MassTransit\.RabbitMQ/i.test(d)) ? 'RabbitMQ' : svc.cfg.deps.some(d => /MassTransit\.(Kafka|Riders)/i.test(d)) ? 'Kafka' : 'MassTransit';
      return ev('msg', topicExt(broker, (type || 'message').split('.').pop(), { messageType: true }), methName, { async: true });
    }
    case 'nestclient': if (!/^(emit|send|dispatchEvent)$/.test(methName)) return null; return ev('msg', topicExt(svc.stackHas('Kafka') ? 'Kafka' : svc.stackHas('RabbitMQ') ? 'RabbitMQ' : 'Message broker', evalExpr(a0 || '?', ctx)), methName, { async: methName === 'emit' });
    case 'bull': {
      if (methName !== 'add' && methName !== 'addBulk') return null;
      const qn = /new\s+Queue\s*(?:<[^>]*>)?\(\s*([^,)]+)/.exec(r.init || '');
      return ev('msg', topicExt('BullMQ', qn ? evalExpr(qn[1], ctx) : recvName, { queue: true }), `add ${a0 ? unquote(a0) : ''}`.trim(), { async: true });
    }
    case 'http': {
      let verb = HTTP_METHODS[methName];
      if (verb === undefined && !/^(exchange|request|send|SendAsync|execute|newCall|retrieve)$/.test(methName)) return null;
      let urlExpr = a0;
      // WebClient / RestClient fluent: .get().uri("...")
      if (/^(get|post|put|delete|patch|method)$/.test(methName) && (!a0 || /HttpMethod\./.test(a0 || ''))) {
        const after = body.slice(close, close + 300);
        const um = /^\s*\)?\s*\.\s*uri\s*\(\s*([^,)]+)/.exec(after) || /\.\s*uri\s*\(\s*([^,)]+)/.exec(after);
        urlExpr = um ? um[1] : '';
        if (methName === 'method') { const hm = /HttpMethod\.(\w+)/.exec(a0 || ''); verb = hm ? hm[1] : 'GET'; }
      }
      if (methName === 'exchange') { const hm = /HttpMethod\.(\w+)/.exec(args[1] || ''); verb = hm ? hm[1] : 'GET'; }
      if (methName === 'request' || methName === 'send' || methName === 'SendAsync') {
        const hm = /HttpMethod\.(\w+)|method\s*[:=]\s*['"](\w+)['"]/.exec(body.slice(Math.max(0, open - 300), close)); verb = hm ? (hm[1] || hm[2]).toUpperCase() : 'GET';
        if (methName === 'SendAsync') { const um = /new\s+HttpRequestMessage\([^,]+,\s*([^)]+)\)/.exec(body); urlExpr = um ? um[1] : ''; }
        if (methName === 'request') {
          const um = /url\s*:\s*([^,}]+)/.exec(a0 || '');
          if (um) urlExpr = um[1];
          // request(method, url): httpx, requests, aiohttp, urllib3
          else if (args[1] && /^(['"]\w+['"]|method|verb|http_method|httpMethod)$/.test(String(a0 || '').trim())) {
            urlExpr = args[1];
            const lit = /^['"](\w+)['"]$/.exec(String(a0).trim());
            if (lit) verb = lit[1].toUpperCase();
          }
        }
      }
      const base = clientBase(unit, svc, r);
      const url = joinUrl(base, evalExpr(urlExpr || "''", ctx));
      return ev('http', httpExt(unit, svc, url, (verb || 'GET').toUpperCase(), { clientName: r.clientName || (unit.clientId || null) }), '');
    }
    case 'db': {
      if (/^(close|getConnection|connect|begin|beginTransaction|commit|rollback|flush|refresh|clear|detach|unwrap|getTransaction|setAutoCommit|release|end|\$connect|\$disconnect|\$transaction|transaction|sync|authenticate|isOpen)$/.test(methName)) return null;
      const sql = a0 ? sqlSummary(unquote(a0)) : null;
      const prismaModel = /^(\w+)\.(\w+)$/.exec(chain);
      let text = sql;
      if (!text && prismaModel && !/^(query|execute)/.test(prismaModel[1])) text = `${sqlVerbFromMethod(prismaModel[2])} ${prismaModel[1]}`;
      if (!text) text = `${sqlVerbFromMethod(methName)}${/^(persist|merge|remove|find|save|insert|update|delete)$/.test(methName) && a0 && /^[A-Z]/.test(a0) ? ' ' + a0.replace(/\.class$/, '') : ''}`;
      // SQLAlchemy's Session queues add/delete/merge in its unit of work: no
      // round trip until the next flush or commit.
      const queued = unit.lang === 'python' && /^(Async)?Session$/.test(r.type || '') && UOW_METHODS.test(methName);
      return ev('sql', { kind: 'database', store: /Mongo/.test(r.type || '') || /MongoClient|mongoose/.test(r.init || '') ? 'MongoDB' : null }, text, queued ? { queued } : {});
    }
    case 'redis': {
      if (/^(close|quit|disconnect|connect|on)$/.test(methName)) return null;
      return ev('sql', { kind: 'database', store: 'Redis' }, `${methName.replace(/^opsFor\w+$/, 'ops')} ${a0 ? unquote(a0).slice(0, 30) : ''}`.trim());
    }
    case 'mail': {
      if (!/^(send|sendMail|SendMailAsync|SendAsync|Send|send_message|sendmail|sendEmail|SendEmailAsync|sendAndForget|createMimeMessage)$/.test(methName) || methName === 'createMimeMessage') return null;
      return ev('mail', { kind: 'mail' }, 'send e-mail');
    }
    case 'grpc': {
      if (/^(with\w+|getChannel|close)$/.test(methName)) return null;
      const f = unit.fields[recvName];
      const ga = f && (f.annotations || []).find(a => a.name === 'GrpcClient');
      let target = ga ? unquote(splitTop(ga.args)[0] || '') : (r.type || recvName).replace(/(Grpc)?(Blocking|Future)?Stub$|Client$|Grpc\..*$/, '');
      target = nameFromKey(target) || target;
      return ev('rpc', httpExt(unit, svc, `grpc://${target}`, 'gRPC', { rpc: true, clientName: target }), `${methName}()`);
    }
  }
  return null;
}

module.exports = { methodEvents, infraOfType, infraOfInit, httpExt, topicExt, sqlVerbFromMethod, sqlSummary, joinUrl, clientBase, clientNameOf, scopeOf, lineAt };
