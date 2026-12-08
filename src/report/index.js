'use strict';
// Findings report as a PDF: summary, findings grouped by severity and rule, what each rule means,
// how to fix it, and the code around every finding.
const { PDF, wrap } = require('./pdf');
const RULES = require('./rules');

const SEV = { error: { name: 'Error', plural: 'Errors', color: '#cf222e', soft: '#ffebe9' }, warn: { name: 'Warning', plural: 'Warnings', color: '#b35900', soft: '#fff4e0' }, info: { name: 'Note', plural: 'Notes', color: '#0969da', soft: '#ddf4ff' } };
const ORDER = ['error', 'warn', 'info'];
const INK = '#1f2328', MUTED = '#59636e', LINE = '#d1d9e0', PANEL = '#f6f8fa', DARK = '#0d1b2a';

function ruleInfo(rule, sample) {
  return RULES[rule] || { name: (sample && sample.title) || rule, cwe: null, why: '', fix: '' };
}

function sourceOf(model) {
  const gh = model.meta && model.meta.github;
  if (gh) return `GitHub ${gh.repo}${gh.ref ? ' @ ' + gh.ref : ''}${gh.sha ? ' (' + String(gh.sha).slice(0, 7) + ')' : ''}`;
  const roots = (model.meta && (model.meta.roots || (model.meta.root ? [model.meta.root] : []))) || [];
  return roots.length ? roots.join(', ') : '';
}

function dedent(lines) {
  const ind = lines.filter(l => l.trim()).reduce((a, l) => Math.min(a, l.match(/^[ \t]*/)[0].replace(/\t/g, '    ').length), Infinity);
  return lines.map(l => l.replace(/\t/g, '    ').slice(Number.isFinite(ind) ? ind : 0));
}

function buildFindingsPdf(model, opts = {}) {
  const level = opts.level || 'info';
  const all = (model.findings || []).filter(f => ORDER.indexOf(f.severity) <= ORDER.indexOf(level));
  const name = (model.meta && model.meta.name) || 'Project';
  const generated = new Date(opts.now || Date.now());
  const stamp = generated.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const multi = (model.services || []).length > 1;

  const pdf = new PDF({
    info: { title: `ArchLens findings report: ${name}` },
    onPage: (p, i, total) => {
      const y = p.H - 34;
      p.line(p.margin.left, y - 12, p.W - p.margin.right, y - 12, LINE, 0.5);
      p.text(p.margin.left, y, `ArchLens findings report  ·  ${name}`, { size: 8, color: MUTED, maxWidth: 380 });
      p.text(p.W - p.margin.right, y, `Page ${i + 1} of ${total}`, { size: 8, color: MUTED, align: 'right' });
    }
  });
  const L = pdf.margin.left, CW = pdf.contentWidth, R = L + CW;

  // ---------------------------------------------------------------- cover band
  pdf.rect(0, 0, pdf.W, 150, DARK);
  pdf.text(L, 44, 'ARCHLENS', { font: 'bold', size: 9, color: '#8fb3d9' });
  pdf.text(L, 78, 'Findings report', { font: 'bold', size: 26, color: '#ffffff' });
  pdf.text(L, 104, name, { size: 14, color: '#d6e2ee', maxWidth: CW });
  const src = sourceOf(model);
  pdf.text(L, 126, `${src ? src + '  ·  ' : ''}${stamp}`, { size: 8.5, color: '#8fb3d9', maxWidth: CW });
  pdf.anchor('summary', 'Summary', 0);
  pdf.y = 176;

  // ---------------------------------------------------------------- summary tiles
  const count = s => all.filter(f => f.severity === s).length;
  const methods = (model.services || []).reduce((a, s) => a + ((s.checks && s.checks.methods) || 0), 0);
  const conditions = (model.services || []).reduce((a, s) => a + ((s.checks && s.checks.conditions) || 0), 0);
  const tiles = [
    { label: 'Errors', value: count('error'), color: SEV.error.color, soft: SEV.error.soft },
    { label: 'Warnings', value: count('warn'), color: SEV.warn.color, soft: SEV.warn.soft },
    { label: 'Notes', value: count('info'), color: SEV.info.color, soft: SEV.info.soft },
    { label: 'Methods checked', value: methods, color: INK, soft: PANEL }
  ];
  const tw = (CW - 3 * 10) / 4;
  tiles.forEach((t, i) => {
    const x = L + i * (tw + 10);
    pdf.rect(x, pdf.y, tw, 58, t.soft);
    pdf.rect(x, pdf.y, 3, 58, t.color);
    pdf.text(x + 14, pdf.y + 30, String(t.value), { font: 'bold', size: 22, color: t.color });
    pdf.text(x + 14, pdf.y + 47, t.label, { size: 9, color: MUTED });
  });
  pdf.y += 76;

  const verdict = !all.length
    ? 'The logic checks found nothing to report. That does not prove the code is correct: see "About these checks" at the end.'
    : `ArchLens checked ${methods} method${methods === 1 ? '' : 's'} and ${conditions} branch condition${conditions === 1 ? '' : 's'} and found ${all.length} likely problem${all.length === 1 ? '' : 's'}` +
      `${count('error') ? `, ${count('error')} of them serious enough to be wrong on every run that reaches them` : ''}. ` +
      'Each finding below explains what is wrong, why it matters and how to fix it, with the code it refers to. Start with the errors, then the warnings; notes are worth a look but are often fine in context.';
  pdf.para(verdict, { size: 10.5, lineHeight: 15.5, color: INK });
  pdf.y += 10;

  // ---------------------------------------------------------------- findings by rule
  const groups = [];
  for (const s of ORDER) {
    const rules = new Map();
    for (const f of all.filter(x => x.severity === s)) { if (!rules.has(f.rule)) rules.set(f.rule, []); rules.get(f.rule).push(f); }
    for (const [rule, list] of rules) groups.push({ sev: s, rule, list, info: ruleInfo(rule, list[0]) });
  }
  let n = 0;
  for (const g of groups) for (const f of g.list) f._n = ++n;

  if (groups.length) {
    heading(pdf, 'Findings by rule');
    const cols = [L + 8, L + 70, R - 150, R - 8];
    pdf.rect(L, pdf.y, CW, 20, PANEL);
    pdf.text(cols[0], pdf.y + 13.5, 'SEVERITY', { font: 'bold', size: 7.5, color: MUTED });
    pdf.text(cols[1], pdf.y + 13.5, 'RULE', { font: 'bold', size: 7.5, color: MUTED });
    pdf.text(cols[2], pdf.y + 13.5, 'STANDARD', { font: 'bold', size: 7.5, color: MUTED });
    pdf.text(cols[3], pdf.y + 13.5, 'COUNT', { font: 'bold', size: 7.5, color: MUTED, align: 'right' });
    pdf.y += 20;
    for (const g of groups) {
      pdf.ensure(20);
      pill(pdf, cols[0], pdf.y + 5, g.sev);
      const w = pdf.text(cols[1], pdf.y + 13.5, g.info.name, { size: 9.5, color: '#0550ae', maxWidth: cols[2] - cols[1] - 10 });
      pdf.link(cols[1], pdf.y + 3, w, 14, `rule:${g.sev}:${g.rule}`);
      pdf.text(cols[2], pdf.y + 13.5, g.info.cwe ? g.info.cwe.split(':')[0].split(' /')[0] : '–', { size: 8.5, color: MUTED });
      pdf.text(cols[3], pdf.y + 13.5, String(g.list.length), { font: 'bold', size: 9.5, align: 'right' });
      pdf.y += 20;
      pdf.line(L, pdf.y, R, pdf.y, LINE, 0.4);
    }
    pdf.y += 14;

    // where: files with the most findings
    const byFile = new Map();
    for (const f of all) { const k = multi ? `${f.service}: ${f.file}` : f.file; byFile.set(k, (byFile.get(k) || []).concat(f)); }
    const files = Array.from(byFile.entries()).sort((a, b) => b[1].length - a[1].length).slice(0, 8);
    pdf.ensure(60);
    heading(pdf, 'Where they are');
    for (const [file, list] of files) {
      pdf.ensure(16);
      pdf.text(L + 8, pdf.y + 11, file || '(unknown file)', { font: 'mono', size: 8.5, maxWidth: CW - 150 });
      const parts = ORDER.map(s => [s, list.filter(f => f.severity === s).length]).filter(x => x[1]);
      let x = R - 8;
      for (const [s, c] of parts.reverse()) { x -= pdf.text(x, pdf.y + 11, `${c} ${c === 1 ? SEV[s].name.toLowerCase() : SEV[s].plural.toLowerCase()}`, { size: 8.5, color: SEV[s].color, align: 'right' }) + 12; }
      pdf.y += 16;
    }
    pdf.y += 8;

    // every finding in one list, linked to its card
    pdf.ensure(80);
    heading(pdf, 'All findings');
    for (const g of groups) for (const f of g.list) {
      pdf.ensure(17);
      pdf.rect(pdf.margin.left + 8, pdf.y + 4.5, 6, 6, SEV[f.severity].color);
      pdf.text(pdf.margin.left + 22, pdf.y + 11, `#${f._n}`, { font: 'bold', size: 8.5, color: MUTED });
      const tw2 = pdf.text(pdf.margin.left + 46, pdf.y + 11, f.title, { size: 9, color: '#0550ae', maxWidth: CW * 0.48 });
      pdf.link(pdf.margin.left + 46, pdf.y + 1, tw2, 14, `f:${f._n}`);
      pdf.text(R - 8, pdf.y + 11, `${multi && f.service ? f.service + ' \u00b7 ' : ''}${f.file || ''}${f.line ? ':' + f.line : ''}`, { font: 'mono', size: 7.5, color: MUTED, align: 'right', maxWidth: CW * 0.42 });
      pdf.y += 17;
    }
    pdf.y += 8;
  }

  // ---------------------------------------------------------------- findings
  for (const s of ORDER) {
    const gs = groups.filter(g => g.sev === s);
    if (!gs.length) continue;
    pdf.newPage();
    pdf.anchor(`sev:${s}`, `${SEV[s].plural} (${gs.reduce((a, g) => a + g.list.length, 0)})`, 0);
    pdf.rect(L, pdf.y, 4, 26, SEV[s].color);
    pdf.text(L + 14, pdf.y + 19, SEV[s].plural, { font: 'bold', size: 20 });
    pdf.text(R, pdf.y + 19, `${gs.reduce((a, g) => a + g.list.length, 0)} finding(s)`, { size: 9.5, color: MUTED, align: 'right' });
    pdf.y += 40;
    for (const g of gs) {
      ruleSection(pdf, g);
      for (const f of g.list) findingCard(pdf, f, multi);
      pdf.y += 8;
    }
  }

  // ---------------------------------------------------------------- about
  pdf.newPage();
  pdf.anchor('about', 'About these checks', 0);
  heading(pdf, 'About these checks', 16);
  const about = [
    'ArchLens reads the source code without running it. For every method of a component it builds a tree of branches, loops, try/catch blocks and side effects (database, HTTP, messages), and runs two kinds of checks on it.',
    'Rules look for patterns that are usually wrong: writes in loops, messages sent before the data is saved, money truncated to cents, read-check-write races, and so on.',
    'The condition solver turns branch conditions into logic formulas and checks each one against the checks before it on the same path, including early returns and throws. It proves when a condition can never be true, when a value can go below zero, and when an input that was checked from above can still be negative. It understands comparisons, null checks, string and enum constants, Python chained comparisons and numeric constants defined in the same file. Anything it does not understand becomes an unknown fact, so it only says "never" when that follows from what it parsed.',
    'Findings marked "proved by the solver" come from that solver. All other findings are heuristics: they can flag code that is fine in its context (for example a loop that is known to be short), and passing every check does not prove the program correct. Treat the report as a review checklist, not as a verdict.',
    'Seed, demo, fixture and migration code is not checked for loops or negative values, because it runs once to fill a database.'
  ];
  for (const p of about) { pdf.para(p, { size: 10, lineHeight: 14.5, color: INK }); pdf.y += 8; }
  pdf.y += 6;
  heading(pdf, 'What was scanned', 12);
  for (const svc of model.services || []) {
    pdf.ensure(30);
    const nameW = pdf.text(L + 8, pdf.y + 11, svc.name, { font: 'bold', size: 10, maxWidth: CW * 0.4 });
    const c = svc.checks || {};
    const stat = `${c.methods || 0} methods, ${c.conditions || 0} conditions`;
    const statW = pdf.text(R - 8, pdf.y + 11, stat, { size: 9, color: MUTED, align: 'right' });
    pdf.text(L + 18 + nameW, pdf.y + 11, (svc.stack || []).join(', '), { size: 9, color: MUTED, maxWidth: CW - nameW - statW - 40 });
    pdf.y += 15;
    const where = svc.github ? `github.com/${svc.github.repo}${svc.github.base ? '/' + svc.github.base : ''}` : svc.root || '';
    if (where) { pdf.text(L + 8, pdf.y + 9, where, { font: 'mono', size: 7.5, color: MUTED, maxWidth: CW - 16 }); pdf.y += 15; }
  }
  pdf.y += 10;
  pdf.para(`Generated by ArchLens ${(model.meta && model.meta.version) || ''} on ${stamp}.`, { size: 8.5, color: MUTED });
  return pdf.build();
}

function heading(pdf, text, size) {
  pdf.ensure(40);
  pdf.text(pdf.margin.left, pdf.y + (size || 13), text, { font: 'bold', size: size || 13 });
  pdf.y += (size || 13) + 12;
}

function pill(pdf, x, y, sev) {
  const label = SEV[sev].name.toUpperCase();
  const w = pdf.width(label, 'bold', 6.5) + 10;
  pdf.rect(x, y, w, 11, SEV[sev].soft);
  pdf.text(x + 5, y + 8, label, { font: 'bold', size: 6.5, color: SEV[sev].color });
  return w;
}

function ruleSection(pdf, g) {
  const L = pdf.margin.left, CW = pdf.contentWidth;
  const info = g.info;
  const textW = CW - 28;
  const hWhy = info.why ? pdf.measure(info.why, { size: 9.5, lineHeight: 13.5, width: textW }) : 0;
  const hFix = info.fix ? pdf.measure(info.fix, { size: 9.5, lineHeight: 13.5, width: textW }) : 0;
  const h = 30 + (hWhy ? hWhy + 20 : 0) + (hFix ? hFix + 20 : 0) + (info.cwe ? 16 : 0) + 6;
  pdf.ensure(Math.min(h + 12 + cardLayout(pdf, g.list[0]).h, 700));
  pdf.anchor(`rule:${g.sev}:${g.rule}`, `${info.name} (${g.list.length})`, 1);
  const top = pdf.y;
  pdf.rect(L, top, CW, h, PANEL);
  pdf.rect(L, top, 3, h, SEV[g.sev].color);
  pdf.text(L + 14, top + 20, info.name, { font: 'bold', size: 13, maxWidth: CW - 110 });
  pdf.text(L + CW - 12, top + 20, `${g.list.length} finding${g.list.length === 1 ? '' : 's'}`, { size: 9, color: MUTED, align: 'right' });
  pdf.y = top + 30;
  const block = (label, text) => {
    pdf.text(L + 14, pdf.y + 10, label, { font: 'bold', size: 8, color: MUTED });
    pdf.y += 15;
    pdf.para(text, { x: L + 14, width: textW, size: 9.5, lineHeight: 13.5, color: INK });
    pdf.y += 5;
  };
  if (info.why) block('WHY IT MATTERS', info.why);
  if (info.fix) block('HOW TO FIX', info.fix);
  if (info.cwe) { pdf.text(L + 14, pdf.y + 9, `Reference: ${info.cwe}`, { size: 8, color: MUTED, maxWidth: textW }); pdf.y += 16; }
  pdf.y = top + h + 12;
}

function cardLayout(pdf, f) {
  const pad = 14, inner = pdf.contentWidth - pad * 2;
  const msgH = pdf.measure(f.message || '', { size: 9.5, lineHeight: 13.5, width: inner });
  const snip = f.snippet && f.snippet.lines && f.snippet.lines.length ? f.snippet : null;
  const snipLines = snip ? dedent(snip.lines) : [];
  let a = 0, b = snipLines.length;
  while (a < b && !snipLines[a].trim()) a++;
  while (b > a && !snipLines[b - 1].trim()) b--;
  const code = snipLines.slice(a, b).map((t, i) => ({ n: snip.from + a + i, t }));
  const codeH = code.length ? code.length * 11 + 12 : 0;
  return { pad, inner, msgH, code, codeH, h: 44 + msgH + (codeH ? 6 + codeH : 0) + 12 };
}

function findingCard(pdf, f, multi) {
  const L = pdf.margin.left, CW = pdf.contentWidth;
  const { pad, inner, code, codeH, h } = cardLayout(pdf, f);
  const where = `${multi && f.service ? f.service + ' · ' : ''}${f.file || ''}${f.line ? ':' + f.line : ''}`;
  const who = `${f.component ? f.component + '.' : ''}${f.method || ''}()`;
  pdf.ensure(Math.min(h, 520));
  pdf.anchor(`f:${f._n}`);
  const top = pdf.y;
  pdf.rect(L, top, CW, h, null, LINE, 0.6);
  pdf.rect(L, top, 3, h, SEV[f.severity].color);
  // head
  const nW = pdf.text(L + pad, top + 18, `#${f._n}`, { font: 'bold', size: 10.5, color: MUTED });
  let x = L + pad + nW + 8;
  x += pdf.text(x, top + 18, f.title, { font: 'bold', size: 10.5, maxWidth: CW - 200 }) + 8;
  x += pill(pdf, x, top + 9.5, f.severity) + 5;
  if (f.solver) { const w = pdf.width('PROVED BY THE SOLVER', 'bold', 6.5) + 10; pdf.rect(x, top + 9.5, w, 11, '#eef1f4'); pdf.text(x + 5, top + 17.5, 'PROVED BY THE SOLVER', { font: 'bold', size: 6.5, color: '#3d4b5c' }); }
  // location
  const wW = pdf.text(L + pad, top + 34, where, { font: 'mono', size: 8.5, color: '#0550ae', maxWidth: inner * 0.6 });
  pdf.text(L + pad + wW + 10, top + 34, who, { size: 8.5, color: MUTED, maxWidth: inner - wW - 10 });
  pdf.y = top + 44;
  pdf.para(f.message || '', { x: L + pad, width: inner, size: 9.5, lineHeight: 13.5, color: INK });
  if (code.length) {
    pdf.y += 6;
    const cy = pdf.y;
    pdf.rect(L + pad, cy, inner, codeH, PANEL);
    const numW = String(code[code.length - 1].n).length * 4.8 + 8;
    code.forEach((c, i) => {
      const ly = cy + 6 + i * 11;
      const hit = c.n === f.line;
      if (hit) pdf.rect(L + pad, ly, inner, 11, SEV[f.severity].soft);
      if (hit) pdf.rect(L + pad, ly, 2, 11, SEV[f.severity].color);
      pdf.text(L + pad + 6, ly + 8.3, String(c.n).padStart(String(code[code.length - 1].n).length, ' '), { font: 'mono', size: 8, color: '#8c959f' });
      pdf.text(L + pad + 6 + numW, ly + 8.3, c.t, { font: hit ? 'monobold' : 'mono', size: 8, color: INK, maxWidth: inner - numW - 14 });
    });
    pdf.y = cy + codeH;
  }
  pdf.y = top + h + 10;
}

module.exports = { buildFindingsPdf, wrap };
