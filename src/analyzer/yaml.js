'use strict';
// Minimal YAML reader: block maps, block lists, flow lists/maps, scalars and
// block scalars. Good enough for application.yml and docker-compose files.

function scalar(v) {
  v = v.trim();
  if (v === '' || v === '~' || v === 'null') return v === '' ? '' : null;
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  if (v.startsWith('[') && v.endsWith(']')) return splitFlow(v.slice(1, -1)).map(scalar);
  if (v.startsWith('{') && v.endsWith('}')) {
    const o = {};
    for (const part of splitFlow(v.slice(1, -1))) {
      const i = part.indexOf(':');
      if (i > 0) o[part.slice(0, i).trim().replace(/^["']|["']$/g, '')] = scalar(part.slice(i + 1));
    }
    return o;
  }
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(v) && v.length < 16) return Number(v);
  return v;
}

function splitFlow(s) {
  const out = []; let depth = 0, start = 0, q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) { out.push(s.slice(start, i).trim()); start = i + 1; }
  }
  if (s.slice(start).trim()) out.push(s.slice(start).trim());
  return out;
}

function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { if (i === 0 || /[\s:\[{,-]/.test(line[i - 1])) q = c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

function parseDocs(text) {
  const docs = String(text).replace(/\r/g, '').split(/^---.*$/m);
  return docs.map(parseOne).filter(d => d && typeof d === 'object');
}

function parse(text) {
  const docs = parseDocs(text);
  if (docs.length <= 1) return docs[0] || {};
  // merge documents (Spring profiles): first doc wins for duplicates
  const merged = {};
  for (const d of docs.slice().reverse()) deepMerge(merged, d);
  return merged;
}

function deepMerge(a, b) {
  for (const k of Object.keys(b)) {
    if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) deepMerge(a[k], b[k]);
    else a[k] = b[k];
  }
  return a;
}

function parseOne(text) {
  const raw = text.split('\n');
  const lines = [];
  for (let i = 0; i < raw.length; i++) {
    const l = stripComment(raw[i]);
    if (!l.trim()) continue;
    lines.push({ ind: l.match(/^ */)[0].length, text: l.trim(), idx: i, raw: raw[i] });
  }
  let pos = 0;

  function blockScalar(parentInd, style) {
    const parts = [];
    while (pos < lines.length && lines[pos].ind > parentInd) { parts.push(lines[pos].text); pos++; }
    return style.startsWith('|') ? parts.join('\n') : parts.join(' ');
  }

  function parseBlock(ind) {
    if (pos >= lines.length) return null;
    const first = lines[pos];
    if (first.text.startsWith('- ') || first.text === '-') return parseList(first.ind);
    return parseMap(first.ind);
  }

  function parseList(ind) {
    const arr = [];
    while (pos < lines.length && lines[pos].ind === ind && (lines[pos].text.startsWith('- ') || lines[pos].text === '-')) {
      const line = lines[pos];
      const rest = line.text.slice(1).trim();
      pos++;
      if (!rest) { arr.push(pos < lines.length && lines[pos].ind > ind ? parseBlock(lines[pos].ind) : null); continue; }
      const kv = /^([^\s:'"][^:]*?|"[^"]*"|'[^']*'):(\s+|$)(.*)$/.exec(rest);
      if (kv && !rest.startsWith('{') && !rest.startsWith('[')) {
        // map inside list item; its keys are indented at ind + 2
        const childInd = ind + 2;
        lines.splice(pos, 0, { ind: childInd, text: rest, idx: line.idx });
        arr.push(parseMap(childInd));
      } else arr.push(scalar(rest));
    }
    return arr;
  }

  function parseMap(ind) {
    const obj = {};
    while (pos < lines.length && lines[pos].ind === ind) {
      const line = lines[pos];
      if (line.text.startsWith('- ')) break;
      const kv = /^("[^"]*"|'[^']*'|[^:]+?):(?:\s+|$)(.*)$/.exec(line.text);
      pos++;
      if (!kv) continue;
      const key = kv[1].replace(/^["']|["']$/g, '').trim();
      const val = kv[2];
      if (val === '' ) {
        if (pos < lines.length && (lines[pos].ind > ind || (lines[pos].ind === ind && lines[pos].text.startsWith('- ')))) obj[key] = parseBlock(lines[pos].ind);
        else obj[key] = null;
      } else if (/^[|>][-+]?\d*$/.test(val.trim())) obj[key] = blockScalar(ind, val.trim());
      else obj[key] = scalar(val);
    }
    return obj;
  }

  try { return parseBlock(0) || {}; } catch (e) { return {}; }
}

// Flattens nested objects to dotted keys ("spring.datasource.url").
function flatten(obj, prefix = '', out = {}, sep = '.') {
  if (obj == null) return out;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => {
      if (v && typeof v === 'object') flatten(v, `${prefix}[${i}]`, out, sep);
      else out[`${prefix}[${i}]`] = v;
    });
    if (obj.every(v => v == null || typeof v !== 'object')) out[prefix] = obj.join(',');
    return out;
  }
  if (typeof obj !== 'object') { out[prefix] = obj; return out; }
  for (const k of Object.keys(obj)) {
    const key = prefix ? prefix + sep + k : k;
    const v = obj[k];
    if (v && typeof v === 'object') flatten(v, key, out, sep);
    else out[key] = v;
  }
  return out;
}

module.exports = { parse, parseDocs, flatten };
