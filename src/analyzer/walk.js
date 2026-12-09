'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const progress = require('./progress');

const SKIP_DIRS = new Set(['node_modules', 'build', '.git', '.svn', '.hg', 'target', 'dist', 'out', 'bin', 'obj',
  '.idea', '.vscode', '.gradle', '.mvn', 'venv', '.venv', 'env', '__pycache__', '.next', '.nuxt', 'coverage',
  '.pytest_cache', '.mypy_cache', '.tox', 'vendor', '.archlens', '.terraform', 'site-packages', 'bower_components']);

const SOURCE_EXT = {
  '.java': 'java', '.kt': 'kotlin', '.kts': 'kotlin', '.cs': 'cs',
  '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'js', '.ts': 'ts', '.tsx': 'ts', '.mts': 'ts', '.cts': 'ts',
  '.py': 'python'
};

const CONFIG_RE = /^(application.*\.(ya?ml|properties)|bootstrap.*\.(ya?ml|properties)|appsettings.*\.json|\.env(\..*)?|docker-compose.*\.ya?ml|compose\.ya?ml|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|package\.json|.*\.csproj|requirements.*\.txt|pyproject\.toml|setup\.py|Pipfile|settings\.py|config\.py|celeryconfig\.py|launchSettings\.json)$/i;

function isTestPath(rel) {
  const r = rel.replace(/\\/g, '/');
  return /(^|\/)(src\/test|src\/it|test|tests|__tests__|spec|specs|e2e|testdata|fixtures?|__fixtures__|corpus|Tests?\.[\w.]+|[\w.]+\.Tests?)(\/|$)/.test(r)
    || /\.(spec|test)\.[jt]sx?$/.test(r) || /(^|\/)test_[^/]*\.py$/.test(r) || /_test\.py$/.test(r)
    || /(Test|Tests|IT)\.(java|kt|cs)$/.test(r);
}

// Folders directly below the user's home that never hold source code but can hold millions of files.
const HOME_SKIP = new Set(['Library', 'Applications', 'Pictures', 'Movies', 'Music', 'Photos', 'AppData', 'OneDrive', 'Dropbox', 'Google Drive', 'iCloud Drive (Archive)', 'Yandex.Disk.localized', 'UnrealEngine', 'Games']);
const HOME = os.homedir();
function skipDir(parent, name) {
  if (SKIP_DIRS.has(name) || name.startsWith('.')) return true;
  return parent === HOME && HOME_SKIP.has(name);
}

function walk(root, opts = {}) {
  const maxFiles = opts.maxFiles || 25000;
  const maxDirs = opts.maxDirs || 40000;
  const files = [];
  const stack = [root];
  let dirs = 0;
  while (stack.length) {
    const dir = stack.pop();
    if (++dirs > maxDirs) { files.truncated = `stopped after ${maxDirs} folders`; break; }
    progress.report({ phase: 'scan', message: 'Scanning folders', dirs, files: files.length, detail: path.relative(root, dir) || '.', local: Math.min(0.1, dirs / 20000) });
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skipDir(dir, e.name)) continue;
        stack.push(full);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        const rel = path.relative(root, full);
        const lang = SOURCE_EXT[ext];
        const isConfig = CONFIG_RE.test(e.name);
        if (!lang && !isConfig) continue;
        let size = 0;
        try { size = fs.statSync(full).size; } catch (err) { continue; }
        if (size > 1.5 * 1024 * 1024) continue;
        if (lang && /\.d\.ts$|\.min\.js$/.test(e.name)) continue;
        files.push({ full, rel: rel.replace(/\\/g, '/'), name: e.name, lang: lang || null, config: isConfig, test: isTestPath(rel), size });
        if (files.length >= maxFiles) { files.truncated = `stopped after ${maxFiles} files`; stack.length = 0; break; }
      }
    }
  }
  const truncated = files.truncated;
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  files.truncated = truncated;
  return files;
}

function read(file) {
  try { return fs.readFileSync(file, 'utf8').replace(/^﻿/, '').replace(/\r\n?/g, '\n'); } catch (e) { return ''; }
}

const PROJECT_MARKERS = ['pom.xml', 'build.gradle', 'build.gradle.kts', 'package.json', 'pyproject.toml', 'requirements.txt', 'setup.py', 'manage.py', 'go.mod'];

function isProjectDir(dir) {
  let entries;
  try { entries = fs.readdirSync(dir); } catch (e) { return false; }
  return entries.some(n => PROJECT_MARKERS.includes(n) || /\.csproj$/i.test(n) || /\.sln$/i.test(n));
}

// Finds service projects below a folder (used by system mode and the picker).
function discover(root, maxDepth = 3) {
  const out = [];
  function rec(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    const names = entries.map(e => e.name);
    const hasMarker = names.some(n => PROJECT_MARKERS.includes(n) || /\.csproj$/i.test(n));
    if (hasMarker && dir !== root) {
      // A JS workspace root or a Maven parent with modules is not a service itself.
      let isAggregator = false;
      if (names.includes('pom.xml')) { const pom = read(path.join(dir, 'pom.xml')); isAggregator = /<modules>/.test(pom) && /<packaging>\s*pom\s*<\/packaging>/.test(pom); }
      if (names.includes('package.json')) { try { const pj = JSON.parse(read(path.join(dir, 'package.json'))); isAggregator = !!pj.workspaces; } catch (e) { /* ignore */ } }
      if (!isAggregator) { out.push({ path: dir, name: path.basename(dir) }); return; }
    }
    progress.report({ phase: 'discover', message: 'Looking for projects', detail: dir, found: out.length });
    for (const e of entries) {
      if (e.isDirectory() && !skipDir(dir, e.name)) rec(path.join(dir, e.name), depth + 1);
    }
  }
  rec(root, 0);
  return out;
}

module.exports = { walk, read, discover, isProjectDir, SKIP_DIRS, isTestPath };
