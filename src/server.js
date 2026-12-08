'use strict';
// Local HTTP server: static viewer + JSON API. Binds to 127.0.0.1 only.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { spawn } = require('child_process');
const state = require('./state');
const { discover, isProjectDir } = require('./analyzer/walk');
const { openFile } = require('./ide');
const { buildOfflineHtml } = require('./export');
const github = require('./github');
const VERSION = require('../package.json').version;

const PUBLIC = path.join(__dirname, '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const DEFAULT_PORT = 4173;
const cache = new Map();

// Running analyses by job id (sent by the browser), so it can poll progress and cancel.
const jobs = new Map();

function runWorker(data, job, timeoutMs = 10 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'worker.js'), { workerData: data });
    const started = Date.now();
    const entry = job ? { worker: w, started, progress: { phase: 'start', message: 'Starting analysis', percent: 0 }, cancel: null } : null;
    if (job) { jobs.set(job, entry); entry.cancel = () => { finish(); w.terminate(); reject(new Error('Analysis cancelled')); }; }
    const finish = () => { clearTimeout(t); if (job) setTimeout(() => { if (jobs.get(job) === entry) jobs.delete(job); }, 30000); if (entry) entry.done = true; };
    const t = setTimeout(() => { finish(); w.terminate(); reject(new Error(`Analysis timed out after ${Math.round(timeoutMs / 60000)} minutes`)); }, timeoutMs);
    w.on('message', msg => {
      if (msg.progress) { if (entry) entry.progress = msg.progress; return; }
      finish(); w.terminate();
      msg.ok ? resolve(msg.model) : reject(new Error(msg.error));
    });
    w.once('error', e => { finish(); reject(e); });
  });
}

async function cached(key, force, fn, job) {
  if (!force && cache.has(key)) {
    if (job) jobs.set(job, { started: Date.now(), progress: { phase: 'cache', message: 'Using the earlier analysis', percent: 100 }, cancel: null });
    return cache.get(key);
  }
  const p = fn();
  cache.set(key, p);
  try { return await p; } catch (e) { cache.delete(key); throw e; }
}

function send(res, status, body, type) {
  const isObj = typeof body !== 'string' && !Buffer.isBuffer(body);
  const data = isObj ? JSON.stringify(body) : body;
  res.writeHead(status, { 'Content-Type': type || (isObj ? MIME['.json'] : 'text/plain; charset=utf-8'), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 64 * 1024 * 1024) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { const s = Buffer.concat(chunks).toString('utf8'); try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}

function drives() {
  if (process.platform !== 'win32') return ['/'];
  const out = [];
  for (let c = 67; c <= 90; c++) { const d = String.fromCharCode(c) + ':\\'; try { fs.accessSync(d); out.push(d); } catch (e) { /* none */ } }
  if (fs.existsSync('A:\\')) out.unshift('A:\\');
  return out;
}

function homeFolder() { const s = state.settings(); return s.home && fs.existsSync(s.home) ? s.home : os.homedir(); }

function listDir(p) {
  if (!p) return { path: '', parent: null, drives: drives(), home: homeFolder(), userHome: os.homedir(), entries: drives().map(d => ({ name: d, path: d, project: false, drive: true })) };
  const abs = path.resolve(p);
  const entries = [];
  let list = [];
  try { list = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { throw new Error(`Cannot read ${abs}: ${e.code || e.message}`); }
  for (const e of list) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules' || e.name === '$RECYCLE.BIN' || e.name === 'System Volume Information') continue;
    const full = path.join(abs, e.name);
    entries.push({ name: e.name, path: full, project: isProjectDir(full) });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  const parent = path.dirname(abs) === abs ? '' : path.dirname(abs);
  return { path: abs, parent, drives: drives(), home: homeFolder(), userHome: os.homedir(), project: isProjectDir(abs), entries };
}

function pickFolder() {
  return new Promise(resolve => {
    let cmd, args;
    if (process.platform === 'win32') {
      cmd = 'powershell.exe';
      args = ['-NoProfile', '-STA', '-Command', "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = 'Select a project folder for ArchLens'; $f.ShowNewFolderButton = $false; $w = New-Object System.Windows.Forms.Form; $w.TopMost = $true; if ($f.ShowDialog($w) -eq 'OK') { [Console]::Out.Write($f.SelectedPath) }"];
    } else if (process.platform === 'darwin') {
      cmd = 'osascript'; args = ['-e', 'POSIX path of (choose folder with prompt "Select a project folder for ArchLens")'];
    } else {
      cmd = 'zenity'; args = ['--file-selection', '--directory', '--title=Select a project folder for ArchLens'];
    }
    let out = '';
    const child = spawn(cmd, args, { windowsHide: false });
    child.stdout.on('data', d => { out += d; });
    child.on('error', () => {
      if (cmd === 'zenity') {
        const k = spawn('kdialog', ['--getexistingdirectory', os.homedir()]);
        let o2 = ''; k.stdout.on('data', d => { o2 += d; });
        k.on('error', () => resolve({ path: null, error: 'No native folder dialog available (install zenity or kdialog)' }));
        k.on('close', () => resolve({ path: o2.trim() || null }));
      } else resolve({ path: null, error: `Could not start ${cmd}` });
    });
    child.on('close', () => { if (cmd !== 'zenity' || out) resolve({ path: out.trim().replace(/\/$/, '') || null }); });
  });
}

async function handleApi(req, res, url) {
  const q = url.searchParams;
  const route = url.pathname;
  const job = (q.get('job') || '').slice(0, 64) || null;
  try {
    if (route === '/api/progress') {
      const j = jobs.get(job);
      if (!j) return send(res, 200, { known: false });
      return send(res, 200, { known: true, done: !!j.done, elapsed: Date.now() - j.started, ...j.progress });
    }
    if (route === '/api/cancel') {
      const j = jobs.get(job);
      if (j && j.cancel && !j.done) { j.cancel(); return send(res, 200, { ok: true, cancelled: true }); }
      return send(res, 200, { ok: true, cancelled: false });
    }
    if (route === '/api/health') return send(res, 200, { ok: true, name: 'archlens', version: VERSION, pid: process.pid, uptime: process.uptime(), node: process.version, stateDir: state.DIR });
    if (route === '/api/fs/list') return send(res, 200, listDir(q.get('path') || ''));
    if (route === '/api/pick') return send(res, 200, await pickFolder());
    if (route === '/api/discover') { const p = q.get('path'); if (!p) throw new Error('path is required'); return send(res, 200, { path: path.resolve(p), projects: discover(path.resolve(p)) }); }
    if (route === '/api/analyze') {
      const p = q.get('path'); if (!p) throw new Error('path is required');
      const abs = path.resolve(p);
      if (!fs.existsSync(abs)) throw new Error(`Folder not found: ${abs}`);
      const model = await cached(`single:${abs}`, q.get('force') === '1', () => runWorker({ kind: 'single', path: abs }, job), job);
      state.addRecent({ kind: 'project', key: abs, name: model.meta.name, path: abs, stack: model.services[0].stack.slice(0, 3) });
      return send(res, 200, model);
    }
    if (route === '/api/system') {
      const paths = q.getAll('path').filter(Boolean).map(p => path.resolve(p));
      if (!paths.length) throw new Error('at least one path is required');
      const name = q.get('name') || '';
      let model;
      if (paths.length === 1 && !isProjectDir(paths[0])) model = await cached(`parent:${paths[0]}:${name}`, q.get('force') === '1', () => runWorker({ kind: 'parent', path: paths[0], name: name || undefined }, job), job);
      else model = await cached(`system:${paths.join('|')}:${name}`, q.get('force') === '1', () => runWorker({ kind: 'system', paths, name: name || undefined }, job), job);
      const sysName = name || model.meta.name;
      state.addRecent({ kind: 'system', key: `system:${paths.join('|')}`, name: sysName, paths });
      return send(res, 200, model);
    }
    if (route.startsWith('/api/github/')) return await handleGithub(req, res, route, q, job);
    if (route === '/api/open') {
      const root = q.get('root'); const file = q.get('file'); const line = q.get('line');
      if (!file) throw new Error('file is required');
      return send(res, 200, openFile(root, file, line));
    }
    if (route === '/api/recent') {
      if (req.method === 'DELETE') return send(res, 200, state.removeRecent(q.get('key') || ''));
      return send(res, 200, state.recent().filter(r => r.kind === 'github' || (r.paths || [r.path]).every(p => p && fs.existsSync(p))));
    }
    if (route === '/api/settings') {
      if (req.method === 'POST') {
        const body = await readBody(req);
        const patch = {};
        if ('home' in body) { if (body.home && !fs.existsSync(body.home)) throw new Error('Home folder does not exist'); patch.home = body.home || null; }
        if ('theme' in body) patch.theme = body.theme;
        if ('githubClientId' in body) { const v = String(body.githubClientId || '').trim(); if (v && !/^[\w.-]{8,64}$/.test(v)) throw new Error('That does not look like an OAuth App Client ID'); patch.githubClientId = v || null; }
        const s = state.saveSettings(patch);
        return send(res, 200, { ...s, effectiveHome: homeFolder(), userHome: os.homedir() });
      }
      return send(res, 200, { ...state.settings(), effectiveHome: homeFolder(), userHome: os.homedir() });
    }
    if (route === '/api/systems') {
      if (req.method === 'POST') { const b = await readBody(req); if (!b.name || !Array.isArray(b.paths) || !b.paths.length) throw new Error('name and paths are required'); return send(res, 200, state.saveSystem({ name: String(b.name).slice(0, 120), paths: b.paths.map(p => path.resolve(p)) })); }
      if (req.method === 'DELETE') return send(res, 200, state.deleteSystem(q.get('name') || ''));
      return send(res, 200, state.systems());
    }
    if (route === '/api/report/pdf') {
      if (req.method !== 'POST') throw new Error('POST a model to build the report');
      const model = await readBody(req);
      const level = ['error', 'warn', 'info'].includes(q.get('level')) ? q.get('level') : 'info';
      return send(res, 200, require('./report').buildFindingsPdf(model, { level }), 'application/pdf');
    }
    if (route === '/api/export/html') {
      if (req.method !== 'POST') throw new Error('POST a model to export');
      const model = await readBody(req);
      return send(res, 200, buildOfflineHtml(model), MIME['.html']);
    }
    return send(res, 404, { error: 'Unknown API route' });
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
}

// ---- GitHub: sign-in, repositories, scanning a repository snapshot
async function handleGithub(req, res, route, q, job) {
  const post = req.method === 'POST';
  const needPost = () => { if (!post) throw new Error('Use POST'); };
  if (route === '/api/github/status') return send(res, 200, github.status());
  if (route === '/api/github/token') { needPost(); const b = await readBody(req); return send(res, 200, await github.signInWithToken(b.token, 'token')); }
  if (route === '/api/github/gh-cli') { needPost(); return send(res, 200, await github.signInWithGhCli()); }
  if (route === '/api/github/device/start') { needPost(); return send(res, 200, await github.deviceStart()); }
  if (route === '/api/github/device/poll') { needPost(); return send(res, 200, await github.devicePoll(q.get('id') || '')); }
  if (route === '/api/github/logout') { needPost(); return send(res, 200, github.logout()); }
  if (route === '/api/github/repos') return send(res, 200, await github.repos(q.get('force') === '1'));
  if (route === '/api/github/branches') return send(res, 200, await github.branches(q.get('repo')));
  if (route === '/api/github/resolve') { const r = github.parseRepoRef(q.get('q')); if (!r) throw new Error('Give a repository as owner/name or a github.com URL'); return send(res, 200, { ...(await github.repoInfo(r.repo)), ref: r.ref }); }
  if (route === '/api/github/analyze') {
    const repo = q.get('repo'); const ref = q.get('ref') || null; const force = q.get('force') === '1';
    const ctl = new AbortController();
    const entry = { started: Date.now(), progress: { phase: 'resolve', message: `Contacting GitHub`, percent: 0 }, cancel: () => ctl.abort() };
    if (job) jobs.set(job, entry);
    let snap;
    try { snap = await github.snapshot(repo, ref, { signal: ctl.signal, onProgress: p => { entry.progress = p; } }); } finally { entry.done = true; }
    if (ctl.signal.aborted) throw new Error('Analysis cancelled');
    const name = snap.repo.split('/')[1];
    const kind = isProjectDir(snap.dir) ? 'single' : 'parent';
    let model = await cached(`github:${snap.repo}@${snap.sha}`, force, () => runWorker(kind === 'single' ? { kind, path: snap.dir } : { kind, path: snap.dir, name }, job).then(m => github.annotate(m, snap)), job);
    state.addRecent({ kind: 'github', key: `github:${snap.repo}`, name: snap.repo, repo: snap.repo, ref: q.get('ref') || null, path: `github.com/${snap.repo}`, private: snap.private });
    return send(res, 200, model);
  }
  return send(res, 404, { error: 'Unknown API route' });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const abs = path.normalize(path.join(PUBLIC, rel));
  if (!abs.startsWith(PUBLIC)) return send(res, 403, 'Forbidden');
  const vendor = /^\/vendor\/(elk\.bundled\.js|elk-worker\.min\.js)$/.exec(rel);
  if (vendor && !fs.existsSync(abs)) {
    try { return send(res, 200, fs.readFileSync(require.resolve('elkjs/lib/' + vendor[1])), MIME['.js']); } catch (e) { return send(res, 404, 'elkjs is not installed; run npm install'); }
  }
  fs.readFile(abs, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(abs)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    // Only same-origin browser requests may use the API (protects against other sites calling localhost).
    const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    if (host && !['127.0.0.1', 'localhost', '[::1]'].includes(host)) return send(res, 403, { error: 'Unexpected Host header' });
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(res, 403, { error: 'Cross-origin requests are not allowed' });
    if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
    return serveStatic(req, res, url);
  });
}

function listen(port = DEFAULT_PORT, host = '127.0.0.1', attempts = 20) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    const tryPort = (p, left) => {
      server.once('error', e => {
        if (e.code === 'EADDRINUSE' && left > 0) tryPort(p + 1, left - 1);
        else reject(e);
      });
      server.listen(p, host, () => resolve({ server, port: server.address().port, url: `http://${host}:${server.address().port}/` }));
    };
    tryPort(port, attempts);
  });
}

module.exports = { listen, createServer, listDir, DEFAULT_PORT };

if (require.main === module) {
  const port = parseInt(process.env.PORT || process.argv[2] || DEFAULT_PORT, 10);
  listen(port).then(({ url }) => console.log(`ArchLens listening on ${url}`)).catch(e => { console.error(e.message); process.exit(1); });
}
