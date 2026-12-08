'use strict';
// Hides passwords in connection strings so they never reach the model or exported viewers.
function maskSecret(u) {
  return String(u).replace(/(\/\/[^:/@\s]+:)[^@/\s]+@/, '$1****@').replace(/((?:password|pwd)\s*=\s*)[^;&\s]+/gi, '$1****');
}

const path = require('path');
const yaml = require('./yaml');
const { read } = require('./walk');

function parseProperties(text) {
  const out = {};
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i].trim();
    if (!l || l.startsWith('#') || l.startsWith('!')) continue;
    while (l.endsWith('\\') && i + 1 < lines.length) l = l.slice(0, -1) + lines[++i].trim();
    const m = /^([^=:\s]+)\s*[=:]\s*(.*)$/.exec(l);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

function parseEnv(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][\w.]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1); else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

function parseJsonLoose(text) {
  try { return JSON.parse(text); } catch (e) { /* fall through */ }
  try {
    const cleaned = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"])\/\/.*$/gm, '$1').replace(/,(\s*[}\]])/g, '$1');
    return JSON.parse(cleaned);
  } catch (e) { return null; }
}

function parsePythonSettings(text) {
  // NAME = "value" / NAME = os.getenv("X", "default") at module level
  const out = {};
  const re = /^([A-Z][A-Z0-9_]*)\s*(?::\s*\w+\s*)?=\s*(.+)$/gm; let m;
  while ((m = re.exec(text))) {
    const v = m[2].trim();
    let s = /^[rbfu]?(["'])(.*)\1$/.exec(v);
    if (s) { out[m[1]] = s[2]; continue; }
    s = /(?:os\.getenv|os\.environ\.get|env|config)\(\s*["']([\w.]+)["']\s*(?:,\s*(?:default\s*=\s*)?["']([^"']*)["'])?/.exec(v);
    if (s) out[m[1]] = s[2] != null ? `\${${s[1]}:${s[2]}}` : `\${${s[1]}}`;
  }
  // pydantic BaseSettings fields:  database_url: str = "postgresql://..."
  const re2 = /^\s+([a-z_][a-z0-9_]*)\s*:\s*\w+\s*=\s*["']([^"']+)["']/gm;
  while ((m = re2.exec(text))) out[m[1].toUpperCase()] = out[m[1].toUpperCase()] || m[2];
  // Django DATABASES
  const db = /DATABASES\s*=\s*\{[\s\S]*?['"]ENGINE['"]\s*:\s*['"]([^'"]+)['"][\s\S]*?(?:['"]NAME['"]\s*:\s*([^,\n]+))?/m.exec(text);
  if (db) { out['django.db.engine'] = db[1]; if (db[2]) out['django.db.name'] = db[2].trim().replace(/^["']|["']$/g, ''); }
  const cel = /broker_url\s*=\s*["']([^"']+)["']|BROKER_URL\s*=\s*["']([^"']+)["']/.exec(text);
  if (cel) out['celery.broker_url'] = cel[1] || cel[2];
  return out;
}

function depNames(rel, text) {
  const deps = [];
  const base = path.basename(rel).toLowerCase();
  if (base === 'pom.xml') {
    const re = /<groupId>([^<]+)<\/groupId>\s*<artifactId>([^<]+)<\/artifactId>/g; let m;
    while ((m = re.exec(text))) deps.push(`${m[1].trim()}:${m[2].trim()}`);
    const re2 = /<artifactId>([^<]+)<\/artifactId>/g;
    while ((m = re2.exec(text))) deps.push(m[1].trim());
  } else if (base.startsWith('build.gradle')) {
    const re = /["']([\w.\-]+:[\w.\-]+)(?::[^"']*)?["']/g; let m;
    while ((m = re.exec(text))) deps.push(m[1]);
    const re2 = /id\s*\(?\s*["']([\w.\-]+)["']/g;
    while ((m = re2.exec(text))) deps.push(m[1]);
  } else if (base === 'package.json') {
    const j = parseJsonLoose(text) || {};
    for (const k of ['dependencies', 'devDependencies', 'peerDependencies']) deps.push(...Object.keys(j[k] || {}));
  } else if (base.endsWith('.csproj')) {
    const re = /<PackageReference\s+Include="([^"]+)"/gi; let m;
    while ((m = re.exec(text))) deps.push(m[1]);
    const sdk = /<Project\s+Sdk="([^"]+)"/i.exec(text); if (sdk) deps.push(sdk[1]);
  } else if (base.startsWith('requirements') || base === 'pipfile') {
    for (const l of text.split('\n')) { const m = /^\s*([A-Za-z0-9_.\-\[\]]+)/.exec(l); if (m && !l.trim().startsWith('#') && !l.trim().startsWith('[')) deps.push(m[1].replace(/\[.*\]/, '').toLowerCase()); }
  } else if (base === 'pyproject.toml' || base === 'setup.py') {
    const re = /["']([A-Za-z0-9_.\-]+)(?:\[[^\]]*\])?\s*(?:[<>=~!^]=?[^"']*)?["']/g; let m;
    while ((m = re.exec(text))) deps.push(m[1].toLowerCase());
    const re2 = /^([A-Za-z0-9_.\-]+)\s*=\s*["{]/gm;
    while ((m = re2.exec(text))) deps.push(m[1].toLowerCase());
  }
  return deps;
}

function projectName(rel, text) {
  const base = path.basename(rel).toLowerCase();
  let m;
  if (base === 'pom.xml') {
    const noParent = text.replace(/<parent>[\s\S]*?<\/parent>/, '').replace(/<dependencies>[\s\S]*<\/dependencies>/, '').replace(/<build>[\s\S]*<\/build>/, '');
    if ((m = /<artifactId>([^<]+)<\/artifactId>/.exec(noParent))) return m[1].trim();
  }
  if (base.startsWith('settings.gradle') && (m = /rootProject\.name\s*=\s*["']([^"']+)["']/.exec(text))) return m[1];
  if (base === 'package.json') { const j = parseJsonLoose(text); if (j && j.name) return String(j.name).replace(/^@[^/]+\//, ''); }
  if (base.endsWith('.csproj')) return path.basename(rel).replace(/\.csproj$/i, '');
  if (base === 'pyproject.toml' && (m = /^name\s*=\s*["']([^"']+)["']/m.exec(text))) return m[1];
  return null;
}

const STACK_RULES = [
  [/spring-boot|org\.springframework\.boot/, 'Spring Boot'], [/^io\.quarkus|quarkus-/, 'Quarkus'], [/micronaut/, 'Micronaut'],
  [/ktor/, 'Ktor'], [/jakarta\.ws\.rs|javax\.ws\.rs|jersey|resteasy/, 'JAX-RS'], [/jaxws|jakarta\.xml\.ws|cxf/, 'JAX-WS'],
  [/grpc/, 'gRPC'], [/kafka/, 'Kafka'], [/amqp|rabbit/, 'RabbitMQ'], [/jms|activemq|artemis/, 'JMS'],
  [/postgres|npgsql|psycopg|^pg$/, 'PostgreSQL'], [/mysql|mariadb/, 'MySQL'], [/mongo/, 'MongoDB'], [/redis/, 'Redis'],
  [/^Microsoft\.NET\.Sdk\.Web$|AspNetCore/, 'ASP.NET Core'], [/MassTransit/, 'MassTransit'], [/EntityFrameworkCore/, 'EF Core'],
  [/^express$/, 'Express'], [/^fastify$/, 'Fastify'], [/^koa$/, 'Koa'], [/^hono$/, 'Hono'], [/^@nestjs\/core$/, 'NestJS'], [/^next$/, 'Next.js'],
  [/^prisma$|^@prisma\/client$/, 'Prisma'], [/^typeorm$|@nestjs\/typeorm/, 'TypeORM'], [/^sequelize$/, 'Sequelize'], [/^mongoose$/, 'Mongoose'], [/^knex$/, 'Knex'],
  [/^kafkajs$/, 'Kafka'], [/^amqplib$/, 'RabbitMQ'], [/^bullmq$|^bull$/, 'BullMQ'],
  [/^fastapi$/, 'FastAPI'], [/^flask$/, 'Flask'], [/^django$/, 'Django'], [/^celery$/, 'Celery'], [/^sqlalchemy$/, 'SQLAlchemy'],
  [/hibernate|spring-boot-starter-data-jpa|jpa/, 'JPA'], [/mail|nodemailer|MailKit/i, 'Mail']
];

function loadConfig(root, files) {
  const props = {}, env = {}, deps = [], names = {};
  const compose = { services: {} };
  const sources = [];
  const javaVersion = [];
  // lowest precedence first; files deeper in resources override nothing special
  const ordered = files.filter(f => f.config && !f.test).sort((a, b) => {
    const rank = f => /\.env/.test(f.name) ? 0 : /compose/.test(f.name) ? 1 : /application|bootstrap|appsettings|settings\.py|config\.py/.test(f.name) ? 3 : 2;
    const prof = f => /application-|appsettings\.\w+\.json|\.env\./.test(f.name) ? 1 : 0;
    return rank(a) - rank(b) || prof(b) - prof(a) || a.rel.length - b.rel.length;
  });
  for (const f of ordered) {
    const text = read(f.full);
    const n = f.name.toLowerCase();
    try {
      if (/^(application|bootstrap).*\.ya?ml$/.test(n)) { Object.assign(props, yaml.flatten(yaml.parse(text))); sources.push(f.rel); }
      else if (/^(application|bootstrap).*\.properties$/.test(n)) {
        const p = parseProperties(text);
        for (const k of Object.keys(p)) { if (/^%[\w-]+\./.test(k)) { const base = k.replace(/^%[\w-]+\./, ''); if (!(base in p) && !(base in props)) props[base] = p[k]; } else props[k] = p[k]; }
        sources.push(f.rel);
      } else if (/^appsettings.*\.json$/.test(n) || n === 'launchsettings.json') {
        const j = parseJsonLoose(text) || {};
        const flat = yaml.flatten(j, '', {}, ':');
        for (const k of Object.keys(flat)) { if (props[k] === undefined || /^appsettings\.json$/.test(n)) props[k] = flat[k]; }
        if (n === 'launchsettings.json') {
          for (const k of Object.keys(flat)) { const m = /environmentVariables:(\w+)$/.exec(k); if (m) env[m[1]] = env[m[1]] ?? flat[k]; }
        }
        sources.push(f.rel);
      } else if (/^\.env/.test(n)) { Object.assign(env, parseEnv(text)); sources.push(f.rel); }
      else if (/compose.*\.ya?ml$/.test(n)) {
        const c = yaml.parse(text);
        const svcs = (c && c.services) || {};
        for (const [name, s] of Object.entries(svcs)) {
          if (!s || typeof s !== 'object') continue;
          let environment = s.environment || {};
          if (Array.isArray(environment)) { const o = {}; for (const e of environment) { const m = /^([^=]+)=(.*)$/.exec(String(e)); if (m) o[m[1]] = m[2]; } environment = o; }
          const build = typeof s.build === 'string' ? s.build : s.build && s.build.context;
          compose.services[name] = { name, image: s.image || '', environment, build: build || null, ports: s.ports || [], file: f.rel, dir: path.dirname(f.rel) };
        }
        sources.push(f.rel);
      } else if (/^(settings|config|celeryconfig)\.py$/.test(n)) { Object.assign(props, parsePythonSettings(text)); sources.push(f.rel); }
      else {
        deps.push(...depNames(f.rel, text));
        const pn = projectName(f.rel, text);
        if (pn) names[n] = names[n] || pn;
        const jv = /<(?:java\.version|maven\.compiler\.release|maven\.compiler\.source)>([^<]+)</.exec(text) || /(?:JavaVersion\.VERSION_|jvmToolchain\(|languageVersion\.set\(JavaLanguageVersion\.of\()(\d+)/.exec(text);
        if (jv) javaVersion.push(jv[1].replace('_', '.'));
        const tf = /<TargetFramework>([^<]+)</.exec(text); if (tf) javaVersion.push(tf[1]);
      }
    } catch (e) { /* ignore broken config */ }
  }

  // compose services that build this folder contribute their environment
  for (const s of Object.values(compose.services)) {
    if (s.build && (s.build === '.' || s.build === './')) {
      for (const [k, v] of Object.entries(s.environment)) if (env[k] === undefined) env[k] = String(v);
    }
  }

  const cfg = { root, props, env, deps: Array.from(new Set(deps)), compose, sources, names, javaVersion: javaVersion[0] || null };
  cfg.get = key => lookup(cfg, key);
  cfg.resolve = (s, depth) => resolve(cfg, s, depth);
  return cfg;
}

function relaxed(key) { return String(key).toUpperCase().replace(/[.\-:\[\]]/g, '_').replace(/__+/g, '_'); }

function lookup(cfg, key) {
  if (key == null) return undefined;
  if (cfg.props[key] !== undefined) return cfg.props[key];
  if (cfg.env[key] !== undefined) return cfg.env[key];
  const r = relaxed(key);
  if (cfg.env[r] !== undefined) return cfg.env[r];
  if (cfg.props[r] !== undefined) return cfg.props[r];
  // ASP.NET: "Services:Payment" <-> "Services__Payment"
  const dn = String(key).replace(/__/g, ':');
  if (cfg.props[dn] !== undefined) return cfg.props[dn];
  const lower = String(key).toLowerCase();
  for (const k of Object.keys(cfg.props)) if (k.toLowerCase() === lower) return cfg.props[k];
  return undefined;
}

// Resolves ${key}, ${key:default}, ${KEY:-default}, $KEY in a string.
function resolve(cfg, s, depth = 0) {
  if (s == null) return s;
  s = String(s);
  if (depth > 8) return s;
  const out = s.replace(/\$\{([^}:]+?)(?::-?([^}]*))?\}/g, (all, key, def) => {
    const v = lookup(cfg, key.trim());
    if (v !== undefined && v !== null && v !== '') return resolve(cfg, String(v), depth + 1);
    if (def !== undefined) return resolve(cfg, def, depth + 1);
    return all;
  });
  return out;
}

// ---------- extraction of infrastructure from config ----------

function engineFromUrl(url) {
  const u = String(url).toLowerCase();
  if (/postgres|npgsql/.test(u)) return 'PostgreSQL';
  if (/mariadb/.test(u)) return 'MariaDB';
  if (/mysql/.test(u)) return 'MySQL';
  if (/sqlserver|mssql/.test(u)) return 'SQL Server';
  if (/oracle/.test(u)) return 'Oracle';
  if (/h2:/.test(u)) return 'H2';
  if (/sqlite/.test(u)) return 'SQLite';
  if (/mongodb/.test(u)) return 'MongoDB';
  if (/redis/.test(u)) return 'Redis';
  if (/db2/.test(u)) return 'DB2';
  return null;
}

function parseDbUrl(url) {
  url = String(url);
  let m = /^(?:jdbc:)?([\w+]+):(?:\/\/)?(?:[^@/]*@)?([^/:;?]+)?(?::(\d+))?(?:[/;:]([^?;]+))?/.exec(url.replace(/^jdbc:/, ''));
  const kv = {};
  if (/[;=]/.test(url) && !/^\w+:\/\//.test(url)) {
    for (const part of url.split(';')) { const i = part.indexOf('='); if (i > 0) kv[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim(); }
  }
  if (Object.keys(kv).length) {
    return { host: kv.host || kv.server || kv['data source'] || null, db: kv.database || kv['initial catalog'] || null };
  }
  if (!m) return { host: null, db: null };
  let db = m[4] || null;
  if (db) db = db.split('/').pop();
  return { host: m[2] || null, db };
}

function detectDatabases(cfg) {
  const out = [];
  const seen = new Set();
  const add = (engine, url, key) => {
    if (!engine) return;
    const p = url ? parseDbUrl(cfg.resolve(url)) : { host: null, db: null };
    const id = `${engine}|${p.db || ''}`;
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ engine, host: p.host, db: p.db && !/\$\{/.test(p.db) ? p.db : null, url: url ? maskSecret(cfg.resolve(url)) : null, key });
  };
  const urlKeys = Object.keys(cfg.props).filter(k => /(datasource.*\.(url|jdbc-url|jdbc\.url)|r2dbc\.url|mongodb\.uri|mongodb\.url|redis\.url|connectionstrings:|sqlalchemy_database_ur[il]|database_url|db_url|^datasources\.\w+\.url$|mongo.*uri)/i.test(k));
  for (const k of urlKeys) {
    const v = cfg.resolve(cfg.props[k]);
    if (typeof v !== 'string' || !v) continue;
    let engine = engineFromUrl(v);
    if (!engine && /connectionstrings:/i.test(k)) {
      engine = depHas(cfg, /npgsql/i) ? 'PostgreSQL' : depHas(cfg, /SqlServer|SqlClient/i) ? 'SQL Server' : depHas(cfg, /MySql|Pomelo/i) ? 'MySQL' : depHas(cfg, /Sqlite/i) ? 'SQLite' : depHas(cfg, /Mongo/i) ? 'MongoDB' : 'Database';
      if (/redis/i.test(k)) engine = 'Redis';
    }
    add(engine, v, k);
  }
  for (const [k, v] of Object.entries(cfg.env)) {
    if (/^(DATABASE_URL|DB_URL|POSTGRES_URL|MYSQL_URL|MONGO(DB)?_(URI|URL)|REDIS_URL|SQLALCHEMY_DATABASE_URI|DATABASE_URI)$/i.test(k)) add(engineFromUrl(v) || 'Database', v, k);
  }
  const kind = cfg.get('quarkus.datasource.db-kind');
  if (kind && !out.length) add(engineFromUrl(kind + ':') || String(kind), cfg.get('quarkus.datasource.jdbc.url'), 'quarkus.datasource.db-kind');
  if (cfg.props['django.db.engine']) add(engineFromUrl(cfg.props['django.db.engine']) || 'Database', `x://localhost/${cfg.props['django.db.name'] || ''}`, 'DATABASES');
  return out;
}

function depHas(cfg, re) { return cfg.deps.some(d => re.test(d)); }

function detectEngineFromDeps(cfg) {
  if (depHas(cfg, /postgres|npgsql|psycopg|^pg$|asyncpg/i)) return 'PostgreSQL';
  if (depHas(cfg, /mysql|mariadb|pymysql/i)) return 'MySQL';
  if (depHas(cfg, /mssql|sqlserver|SqlClient/i)) return 'SQL Server';
  if (depHas(cfg, /oracle|ojdbc/i)) return 'Oracle';
  if (depHas(cfg, /mongo/i)) return 'MongoDB';
  if (depHas(cfg, /sqlite/i)) return 'SQLite';
  if (depHas(cfg, /^com\.h2database|^h2$/i)) return 'H2';
  return null;
}

function detectMail(cfg) {
  const keys = ['spring.mail.host', 'quarkus.mailer.host', 'micronaut.email.host', 'mail.smtp.host', 'Smtp:Host', 'Mail:Host', 'Email:Host', 'EmailSettings:Host', 'SmtpSettings:Host', 'SMTP_HOST', 'MAIL_HOST', 'EMAIL_HOST', 'MAIL_SERVER'];
  for (const k of keys) { const v = cfg.get(k); if (v) return { host: cfg.resolve(v), key: k }; }
  return null;
}

function detectIdp(cfg) {
  const keys = Object.keys(cfg.props).concat(Object.keys(cfg.env));
  const re = /(issuer-uri|issuer_uri|jwk-set-uri|auth-server-url|mp\.jwt\.verify\.issuer|:Authority$|^Authority$|OIDC_ISSUER|AUTH0_DOMAIN|AUTH0_ISSUER|KEYCLOAK_URL|JWT_ISSUER|ISSUER_URL|OAUTH_ISSUER|JWKS_URI|openid-configuration)/i;
  for (const k of keys) {
    if (!re.test(k)) continue;
    const v = cfg.resolve(cfg.get(k));
    if (!v || typeof v !== 'string') continue;
    return { url: v, key: k, name: idpName(v) };
  }
  return null;
}

function idpName(url) {
  const u = String(url).toLowerCase();
  if (/\/realms\/|keycloak/.test(u)) { const r = /\/realms\/([^/]+)/.exec(url); return 'Keycloak' + (r ? ` (${r[1]})` : ''); }
  if (/auth0\.com/.test(u)) return 'Auth0';
  if (/okta/.test(u)) return 'Okta';
  if (/microsoftonline|b2clogin/.test(u)) return 'Azure AD';
  if (/cognito/.test(u)) return 'Amazon Cognito';
  if (/accounts\.google/.test(u)) return 'Google Identity';
  try { return new URL(u.startsWith('http') ? u : 'https://' + u).hostname; } catch (e) { return 'Identity provider'; }
}

function detectStack(cfg, langs) {
  const stack = [];
  const langLabel = { java: 'Java', kotlin: 'Kotlin', cs: 'C#', js: 'JavaScript', ts: 'TypeScript', python: 'Python' };
  const top = Object.entries(langs).sort((a, b) => b[1] - a[1]).filter(([, n]) => n > 0).map(([l]) => l);
  for (const l of top.slice(0, 2)) stack.push(langLabel[l] + (l === 'java' && cfg.javaVersion ? ' ' + cfg.javaVersion : l === 'cs' && cfg.javaVersion ? ` (${cfg.javaVersion})` : ''));
  const seen = new Set();
  for (const d of cfg.deps) for (const [re, label] of STACK_RULES) if (re.test(d) && !seen.has(label)) { seen.add(label); stack.push(label); }
  return stack;
}

function serviceName(cfg, root) {
  const n = cfg.get('spring.application.name') || cfg.get('quarkus.application.name') || cfg.get('micronaut.application.name')
    || cfg.names['package.json'] || cfg.names['settings.gradle.kts'] || cfg.names['settings.gradle'] || cfg.names['pom.xml']
    || Object.entries(cfg.names).filter(([k]) => k.endsWith('.csproj')).map(([, v]) => v)[0] || cfg.names['pyproject.toml'];
  const r = n ? cfg.resolve(String(n)) : null;
  return r && !/\$\{/.test(r) ? r : path.basename(path.resolve(root));
}

module.exports = { loadConfig, resolve, lookup, detectDatabases, detectEngineFromDeps, detectMail, detectIdp, detectStack, serviceName, engineFromUrl, parseDbUrl, idpName, parseProperties, parseEnv, depHas };
