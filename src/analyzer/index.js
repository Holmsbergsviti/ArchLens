'use strict';
const fs = require('fs');
const path = require('path');
const { analyzeService } = require('./model');
const { mergeModels } = require('./system');
const os = require('os');
const { discover, isProjectDir } = require('./walk');
const progress = require('./progress');

const VERSION = require('../../package.json').version;

function analyze(dir, opts = {}) {
  const root = path.resolve(dir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`Not a folder: ${root}`);
  guardRoot(root);
  const t0 = Date.now();
  progress.setService(0, 1, path.basename(root));
  const m = analyzeService(root, opts);
  m.meta = { mode: 'single', name: m.services[0].name, root, generatedAt: new Date().toISOString(), version: VERSION, ms: Date.now() - t0 };
  return withFindings(m);
}

function analyzeSystem(dirs, opts = {}) {
  const t0 = Date.now();
  const models = dirs.map((d, i) => { progress.setService(i, dirs.length, path.basename(path.resolve(d))); return analyzeService(path.resolve(d)); });
  progress.setService(dirs.length - 1, dirs.length, '');
  progress.report({ phase: 'merge', message: 'Connecting services', local: 1 }, true);
  const m = mergeModels(models, opts);
  m.meta.roots = dirs.map(d => path.resolve(d));
  m.meta.ms = Date.now() - t0;
  m.meta.version = VERSION;
  return withFindings(m);
}

// A parent folder: analyse every project below it as one system.
function analyzeParent(parent, opts = {}) {
  guardRoot(path.resolve(parent));
  progress.report({ phase: 'discover', message: 'Looking for projects', detail: path.resolve(parent) }, true);
  const found = discover(path.resolve(parent));
  if (!found.length) return analyze(parent, opts);
  return analyzeSystem(found.map(f => f.path), { name: opts.name || path.basename(path.resolve(parent)) });
}

// Flat list of every finding, most severe first: {id, node, service, rule, severity, title, message, method, line, file}
const SEV = { error: 0, warn: 1, info: 2 };
function withFindings(m) {
  const out = [];
  for (const n of m.nodes) for (const f of n.findings || []) out.push({ ...f, node: n.id, service: n.service, file: n.file, component: n.label });
  out.sort((a, b) => SEV[a.severity] - SEV[b.severity] || String(a.node).localeCompare(String(b.node)) || a.line - b.line);
  out.forEach((f, i) => { f.id = `f${i + 1}`; });
  m.findings = out;
  return m;
}

// Refuses whole drives and the home folder: they hold far too much to map in one go.
function guardRoot(root) {
  const r = path.resolve(root);
  if (path.dirname(r) === r) throw new Error(`${r} is a whole drive. Pick a project folder, or a folder that holds a few projects.`);
  if (r === path.resolve(os.homedir())) throw new Error('That is your whole home folder. Pick a project folder, or a folder that holds a few projects.');
}

module.exports = { analyze, analyzeSystem, analyzeParent, discover, isProjectDir, VERSION };
