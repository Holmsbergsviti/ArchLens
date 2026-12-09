'use strict';
// Expression evaluation: turns string expressions found in code (literals, constants,
// @Value fields, env lookups, template strings) into concrete text using the config.
const { splitTop, unquote, isStringLiteral } = require('./text');

function evalExpr(expr, ctx, depth = 0) {
  if (expr == null) return '';
  expr = String(expr).trim().replace(/^\(|\)$/g, m => (expr.startsWith('(') && expr.endsWith(')') ? '' : m));
  if (depth > 5) return expr;
  const parts = splitTop(expr, '+');
  if (parts.length === 0) return '';
  const out = parts.map(part => evalPart(part.trim(), ctx, depth)).join('');
  return ctx.svc && ctx.svc.cfg ? ctx.svc.cfg.resolve(out) : out;
}

function interpolate(s, ctx, depth, style) {
  const res = x => { const v = evalIdent(x.trim(), ctx, depth + 1); return v == null ? `{${x.trim()}}` : v; };
  if (style === 'js') return s.replace(/\$\{([^}]+)\}/g, (a, x) => res(x));
  if (style === 'kotlin') return s.replace(/\$\{([^}]+)\}|\$([A-Za-z_]\w*)/g, (a, x, y) => res(x || y));
  if (style === 'cs' || style === 'py') return s.replace(/\{([^{}:]+)(?::[^{}]*)?\}/g, (a, x) => res(x));
  return s;
}

function evalPart(part, ctx, depth) {
  const lang = ctx.unit ? ctx.unit.lang : '';
  if (/^`[\s\S]*`$/.test(part)) return interpolate(part.slice(1, -1), ctx, depth, 'js');
  if (/^\$@?"[\s\S]*"$|^@\$"[\s\S]*"$/.test(part)) return interpolate(part.replace(/^[@$]+"|"$/g, ''), ctx, depth, 'cs');
  if (/^[fF][rR]?["'][\s\S]*["']$|^[rR][fF]["'][\s\S]*["']$/.test(part)) return interpolate(part.replace(/^[fFrR]+["']|["']$/g, ''), ctx, depth, 'py');
  if (isStringLiteral(part)) {
    const s = unquote(part);
    if (lang === 'kotlin') return interpolate(s.replace(/\\\$/g, '\u0000'), ctx, depth, 'kotlin').replace(/\u0000/g, '$');
    return s.replace(/\\\$/g, '$');
  }
  // String.format / f-string helpers: take the first string argument
  let m = /^(?:String\.format|string\.Format|format)\(\s*([\s\S]+)\)$/.exec(part);
  if (m) { const a = splitTop(m[1]); return evalPart(a[0], ctx, depth).replace(/%[sd]|\{\d+\}/g, '{}'); }
  m = /^([\s\S]+)\.format\(/.exec(part);
  if (m && isStringLiteral(m[1])) return unquote(m[1]).replace(/\{[^}]*\}/g, '{}');
  if (/^[\d_]+[lL]?$/.test(part)) return part.replace(/[_lL]/g, '');
  const v = evalIdent(part, ctx, depth);
  return v == null ? `{${part.replace(/^(this|self)\./, '').slice(0, 40)}}` : v;
}

function envLookup(ctx, name, def) {
  const cfg = ctx.svc && ctx.svc.cfg;
  const v = cfg ? cfg.get(name) : undefined;
  if (v !== undefined && v !== null && v !== '') return cfg.resolve(String(v));
  if (def != null) return def;
  return `\${${name}}`;
}

function evalIdent(x, ctx, depth = 0) {
  if (depth > 6) return null;
  x = String(x).trim();
  const cfg = ctx.svc && ctx.svc.cfg;
  let m;
  if ((m = /^process\.env\.(\w+)(?:\s*(?:\|\||\?\?)\s*([\s\S]+))?$/.exec(x)) || (m = /^process\.env\[\s*['"](\w+)['"]\s*\](?:\s*(?:\|\||\?\?)\s*([\s\S]+))?$/.exec(x))) {
    return envLookup(ctx, m[1], m[2] ? evalExpr(m[2], ctx, depth + 1) : null);
  }
  if ((m = /^os\.(?:getenv|environ\.get)\(\s*['"](\w+)['"](?:\s*,\s*([\s\S]+))?\)$/.exec(x))) return envLookup(ctx, m[1], m[2] ? evalExpr(m[2], ctx, depth + 1) : null);
  if ((m = /^os\.environ\[\s*['"](\w+)['"]\s*\]$/.exec(x))) return envLookup(ctx, m[1]);
  if ((m = /^(?:settings|config|app\.config|current_app\.config|Config)\s*(?:\.|\[\s*['"])(\w+)/.exec(x))) {
    const v = cfg && (cfg.get(m[1]) ?? cfg.get(m[1].toUpperCase()));
    if (v != null) return cfg.resolve(String(v));
    return `\${${m[1]}}`;
  }
  if ((m = /\[\s*"([^"]+)"\s*\]$/.exec(x)) && /config|configuration/i.test(x)) { const v = cfg && cfg.get(m[1]); return v != null ? cfg.resolve(String(v)) : `\${${m[1]}}`; }
  if ((m = /(?:GetValue<[^>]*>|GetConnectionString|getProperty|getRequiredProperty|getValue|get)\s*\(\s*"([^"]+)"/.exec(x)) && /config|environment|env/i.test(x)) { const v = cfg && cfg.get(m[1]); return v != null ? cfg.resolve(String(v)) : `\${${m[1]}}`; }
  if ((m = /(?:configService|config|this\.config)\.get(?:OrThrow)?(?:<[^>]*>)?\(\s*['"]([^'"]+)['"]/.exec(x))) return envLookup(ctx, m[1]);
  if ((m = /(?:Environment\.GetEnvironmentVariable|System\.getenv|getenv)\(\s*"(\w+)"\s*\)/.exec(x))) return envLookup(ctx, m[1]);
  if ((m = /^URI\.create\(([\s\S]+)\)$|^new\s+URI?\(([\s\S]+)\)$|^Uri\.parse\(([\s\S]+)\)$|^URL\(([\s\S]+)\)$/.exec(x))) return evalExpr(m[1] || m[2] || m[3] || m[4], ctx, depth + 1);
  const name = x.replace(/^(this|self)\s*\.\s*/, '').replace(/!!$/, '');
  if (!/^[\w$.]+$/.test(name)) return null;
  const unit = ctx.unit;
  if (unit) {
    // local variable in the current method: val url = "..."
    if (ctx.method && ctx.method.body && !name.includes('.')) {
      const re = new RegExp(`(?:\\bval|\\bvar|\\blet|\\bconst|\\bString|\\bstring|\\bfinal\\s+String|^|\\n)\\s*${name.replace(/\$/g, '\\$')}\\s*(?::\\s*[\\w?]+)?\\s*=\\s*([^;\\n]+)`);
      const lm = re.exec(ctx.method.body);
      if (lm && depth < 4) return evalExpr(lm[1], ctx, depth + 1);
    }
    const f = unit.fields && unit.fields[name];
    if (f) {
      const va = (f.annotations || []).find(a => a.name === 'Value' || a.name === 'ConfigProperty' || a.name === 'Property');
      if (va) {
        const pa = /name\s*=\s*"([^"]+)"/.exec(va.args);
        if (pa) { const v = cfg && cfg.get(pa[1]); const d = /defaultValue\s*=\s*"([^"]*)"/.exec(va.args); return v != null ? cfg.resolve(String(v)) : d ? d[1] : `\${${pa[1]}}`; }
        const s = unquote(splitTop(va.args)[0] || '').replace(/\\\$/g, '$');
        return cfg ? cfg.resolve(s) : s;
      }
      if (f.init && depth < 4) return evalExpr(f.init, ctx, depth + 1);
    }
    if (unit.consts && unit.consts[name] != null) return cfg ? cfg.resolve(unit.consts[name]) : unit.consts[name];
    if (unit.vars && unit.vars[name] != null && depth < 4) return evalExpr(unit.vars[name], ctx, depth + 1);
  }
  // Class.CONST across the project
  if (ctx.svc && ctx.svc.consts) {
    const parts = name.split('.');
    if (parts.length >= 2) {
      const cls = parts[parts.length - 2], c = parts[parts.length - 1];
      const table = ctx.svc.constsByClass[cls];
      if (table && table[c] != null) return cfg ? cfg.resolve(table[c]) : table[c];
    }
    const last = parts[parts.length - 1];
    if (ctx.svc.consts[last] != null) return cfg ? cfg.resolve(ctx.svc.consts[last]) : ctx.svc.consts[last];
  }
  return null;
}

// Name for an external system from a URL / variable / key
function externalName(url, fallback) {
  const s = String(url || '');
  let m = /^[a-z][\w+.-]*:\/\/(?:[^@/]*@)?([^/:?#]+)/i.exec(s);
  if (m && !/^\{|\$\{/.test(m[1])) return cleanHost(m[1]);
  // ${KEY}: configuration (environment, settings), named after its key.
  m = /^\$\{([^}:]+)/.exec(s);
  if (m) return nameFromKey(m[1]);
  // {expr}: a value only known at runtime. Its name says which service it is
  // only when it is named like one (PAYMENT_API, paymentUrl, self.billing_host);
  // a local `url`, `base`, `request` or `args["url"]` names nothing.
  m = /^\{([^}]+)\}/.exec(s);
  if (m && serviceLikeKey(m[1])) return nameFromKey(m[1]);
  return fallback || null;
}

function serviceLikeKey(k) {
  const key = String(k).trim();
  if (!/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(key)) return false;   // no calls, subscripts, operators
  const last = key.split('.').pop();
  if (/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(last)) return true;                // PAYMENT_API, BILLING_URL
  return /.(Url|URL|Uri|URI|Host|Endpoint|_url|_uri|_host|_endpoint)$/.test(last) && !!nameFromKey(key);
}

function cleanHost(h) {
  h = h.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0') return 'localhost';
  return h;
}

function nameFromKey(k) {
  let s = String(k).replace(/^(this|self)\./, '').replace(/^process\.env\./, '');
  // spring keys: clients.payment.base-url -> payment ; PAYMENT_SERVICE_URL -> payment-service
  if (/[.:]/.test(s)) {
    const parts = s.split(/[.:]/).filter(p => !/^(url|uri|base-?url|baseurl|base_url|host|endpoint|address|api|clients?|services?|rest-client|mp-rest|http|config|settings|app|external|integrations?)$/i.test(p));
    s = parts[parts.length - 1] || s;
  }
  s = s.replace(/(_|-)?(BASE_?URL|URL|URI|HOST|ENDPOINT|ADDRESS|API_URL)$/i, '').replace(/(Base)?Url$|Uri$|Host$|Endpoint$/, '');
  s = s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/_/g, '-').toLowerCase().replace(/^-+|-+$/g, '');
  return s || null;
}

function stripSuffix(n) { return String(n || '').toLowerCase().replace(/[-_. ]?(service|svc|api|server|app|client|gateway)$/g, '').replace(/[^a-z0-9]/g, ''); }

module.exports = { evalExpr, evalIdent, externalName, nameFromKey, stripSuffix };
