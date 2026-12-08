'use strict';
// GitHub: sign-in (device flow, GitHub CLI login, or a token), repository listing,
// and repository snapshots (tarball download + extraction) that the analyser can read.
// The token is kept in ~/.archlens/github.json (mode 600) and never sent to the browser.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Readable } = require('stream');
const { spawnSync } = require('child_process');
const state = require('./state');

const API = 'https://api.github.com';
const UA = 'ArchLens';
const authFile = () => path.join(state.DIR, 'github.json');
const reposDir = () => path.join(state.DIR, 'repos');

// ---------------------------------------------------------------- auth storage
function loadAuth() {
  try { const a = JSON.parse(fs.readFileSync(authFile(), 'utf8')); return a && a.token ? a : null; } catch (e) { return null; }
}
function saveAuth(a) {
  fs.mkdirSync(state.DIR, { recursive: true });
  const tmp = authFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(a, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, authFile());
  try { fs.chmodSync(authFile(), 0o600); } catch (e) { /* windows */ }
  repoCache = null;
  return a;
}
function logout() { try { fs.unlinkSync(authFile()); } catch (e) { /* none */ } repoCache = null; return status(); }

function envToken() { return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null; }
function clientId() { return process.env.ARCHLENS_GITHUB_CLIENT_ID || state.settings().githubClientId || null; }

// GitHub CLI: `gh auth token` prints the token of the logged-in account.
const GH_CANDIDATES = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh', 'C:\\Program Files\\GitHub CLI\\gh.exe'];
let ghPath;
function findGh() {
  if (ghPath !== undefined) return ghPath;
  ghPath = null;
  for (const c of GH_CANDIDATES) {
    try { const r = spawnSync(c, ['--version'], { encoding: 'utf8', timeout: 4000, windowsHide: true }); if (r.status === 0) { ghPath = c; break; } } catch (e) { /* next */ }
  }
  return ghPath;
}
function ghCliToken() {
  const gh = findGh();
  if (!gh) throw new Error('The GitHub CLI (gh) is not installed. Install it from https://cli.github.com, or use another way to sign in.');
  const r = spawnSync(gh, ['auth', 'token'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
  const t = (r.stdout || '').trim();
  if (r.status !== 0 || !t) throw new Error('The GitHub CLI is not signed in. Run “gh auth login” in a terminal, then try again.');
  return t;
}

// The token used for API calls: the saved sign-in, else GITHUB_TOKEN / GH_TOKEN.
function token() { const a = loadAuth(); return a ? a.token : envToken(); }

// ---------------------------------------------------------------- API
async function api(p, opts = {}) {
  const t = opts.token !== undefined ? opts.token : token();
  const headers = { 'User-Agent': UA, Accept: opts.accept || 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (t) headers.Authorization = `Bearer ${t}`;
  let r;
  try { r = await fetch(p.startsWith('http') ? p : API + p, { headers, signal: opts.signal, redirect: 'follow' }); } catch (e) { throw new Error(`Cannot reach GitHub: ${e.cause ? e.cause.code || e.cause.message : e.message}`); }
  if (r.status === 401) {
    if (opts.token === undefined && loadAuth()) throw new Error('Your GitHub sign-in is no longer valid. Sign in again.');
    throw new Error('GitHub refused the token (401). Check that it is correct and not expired.');
  }
  if (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0') throw new Error(`GitHub rate limit reached${t ? '' : ' (sign in to raise it)'}. Try again after ${new Date(Number(r.headers.get('x-ratelimit-reset')) * 1000).toLocaleTimeString()}.`);
  if (r.status === 404) throw new Error(opts.notFound || 'Not found on GitHub. If it is a private repository, sign in with an account that can see it.');
  if (!r.ok) { let msg = ''; try { msg = (await r.json()).message; } catch (e) { /* none */ } throw new Error(`GitHub error ${r.status}${msg ? ': ' + msg : ''}`); }
  if (opts.raw) return r;
  return opts.text ? r.text() : r.json();
}

async function whoAmI(t) {
  const r = await api('/user', { token: t, raw: true });
  const u = await r.json();
  return { login: u.login, name: u.name || u.login, avatar: u.avatar_url, scopes: (r.headers.get('x-oauth-scopes') || '').split(',').map(s => s.trim()).filter(Boolean) };
}

async function signInWithToken(t, source) {
  t = String(t || '').trim();
  if (!/^[\w-]{20,255}$/.test(t)) throw new Error('That does not look like a GitHub token.');
  const u = await whoAmI(t);
  saveAuth({ token: t, source: source || 'token', ...u, at: new Date().toISOString() });
  return status();
}
async function signInWithGhCli() { return signInWithToken(ghCliToken(), 'gh'); }

function status() {
  const a = loadAuth();
  return {
    signedIn: !!a, login: a ? a.login : null, name: a ? a.name : null, avatar: a ? a.avatar : null, source: a ? a.source : null, scopes: a ? a.scopes : [],
    envToken: !a && !!envToken(), deviceFlow: !!clientId(), clientId: clientId(), ghCli: !!findGh()
  };
}

// ---------------------------------------------------------------- device flow
// https://docs.github.com/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow
const flows = new Map();
async function postForm(url, body) {
  let r;
  try { r = await fetch(url, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': UA }, body: JSON.stringify(body) }); } catch (e) { throw new Error(`Cannot reach GitHub: ${e.cause ? e.cause.code || e.cause.message : e.message}`); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok && !j.error) throw new Error(`GitHub error ${r.status}`);
  return j;
}
async function deviceStart() {
  const id = clientId();
  if (!id) throw new Error('Device sign-in needs the Client ID of a GitHub OAuth App. Add it under “Set up GitHub sign-in”.');
  const j = await postForm('https://github.com/login/device/code', { client_id: id, scope: 'repo read:org' });
  if (j.error) throw new Error(j.error === 'device_flow_disabled' ? 'Device flow is turned off for this OAuth App. Tick “Enable Device Flow” in its settings on GitHub.' : (j.error_description || j.error));
  const flow = { id: Math.random().toString(36).slice(2, 12), device: j.device_code, interval: j.interval || 5, expires: Date.now() + (j.expires_in || 900) * 1000, last: 0 };
  flows.set(flow.id, flow);
  return { id: flow.id, userCode: j.user_code, verificationUri: j.verification_uri, interval: flow.interval, expiresIn: j.expires_in };
}
async function devicePoll(id) {
  const f = flows.get(id);
  if (!f) return { status: 'expired' };
  if (Date.now() > f.expires) { flows.delete(id); return { status: 'expired' }; }
  if (Date.now() - f.last < f.interval * 1000) return { status: 'pending' };
  f.last = Date.now();
  const j = await postForm('https://github.com/login/oauth/access_token', { client_id: clientId(), device_code: f.device, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
  if (j.access_token) { flows.delete(id); await signInWithToken(j.access_token, 'device'); return { status: 'ok', ...status() }; }
  if (j.error === 'authorization_pending') return { status: 'pending' };
  if (j.error === 'slow_down') { f.interval = (j.interval || f.interval + 5); return { status: 'pending' }; }
  flows.delete(id);
  if (j.error === 'access_denied') return { status: 'denied' };
  if (j.error === 'expired_token') return { status: 'expired' };
  throw new Error(j.error_description || j.error || 'Sign-in failed');
}

// ---------------------------------------------------------------- repos
let repoCache = null;
async function repos(force) {
  if (!token()) throw new Error('Sign in to GitHub to list your repositories.');
  if (!force && repoCache && Date.now() - repoCache.at < 60000) return repoCache.list;
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const list = await api(`/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`);
    for (const r of list) out.push({ fullName: r.full_name, owner: r.owner.login, name: r.name, private: r.private, fork: r.fork, archived: r.archived, description: r.description || '', language: r.language, defaultBranch: r.default_branch, pushedAt: r.pushed_at, sizeKb: r.size, url: r.html_url });
    if (list.length < 100) break;
  }
  repoCache = { at: Date.now(), list: out };
  return out;
}

// "owner/repo", "github:owner/repo@ref", "https://github.com/owner/repo/tree/ref" -> {repo, ref}
function parseRepoRef(s) {
  s = String(s || '').trim().replace(/\.git$/, '').replace(/\/+$/, '');
  let m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)(?:\/tree\/(.+))?$/i.exec(s);
  if (m) return { repo: `${m[1]}/${m[2]}`, ref: m[3] || null };
  m = /^git@github\.com:([\w.-]+)\/([\w.-]+)$/i.exec(s);
  if (m) return { repo: `${m[1]}/${m[2]}`, ref: null };
  m = /^(?:github:|gh:)?([\w.-]+)\/([\w.-]+)(?:@(.+))?$/i.exec(s);
  if (m) return { repo: `${m[1]}/${m[2]}`, ref: m[3] || null };
  return null;
}
function checkRepo(repo) { if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '') || /(^|\/)\.\.?($|\/)/.test(repo)) throw new Error('Give a repository as owner/name'); return repo; }

async function repoInfo(repo) {
  checkRepo(repo);
  const r = await api(`/repos/${repo}`, { notFound: `Repository ${repo} not found. If it is private, sign in with an account that can see it.` });
  return { fullName: r.full_name, name: r.name, owner: r.owner.login, private: r.private, defaultBranch: r.default_branch, sizeKb: r.size, url: r.html_url, description: r.description || '' };
}
async function branches(repo) {
  checkRepo(repo);
  const list = await api(`/repos/${repo}/branches?per_page=100`);
  return list.map(b => b.name);
}

// ---------------------------------------------------------------- snapshots
// Downloads the repository at ref into ~/.archlens/repos/<owner>/<sha12>/<name>/ (reused when present).
async function snapshot(repo, ref, opts = {}) {
  const report = opts.onProgress || (() => {});
  const info = await repoInfo(repo);
  ref = ref || info.defaultBranch;
  report({ phase: 'resolve', message: `Finding ${ref} of ${info.fullName}`, percent: 2 });
  const sha = (await api(`/repos/${info.fullName}/commits/${encodeURIComponent(ref)}`, { accept: 'application/vnd.github.sha', text: true, notFound: `Branch, tag or commit “${ref}” not found in ${info.fullName}` })).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('GitHub did not return a commit for that ref');
  const base = path.join(reposDir(), info.owner, info.name);
  const dir = path.join(base, sha.slice(0, 12), info.name);
  const meta = { repo: info.fullName, ref, sha, private: info.private, url: info.url, dir };
  if (fs.existsSync(path.join(dir, '..', '.complete'))) { report({ phase: 'download', message: 'Using the downloaded copy', percent: 100 }); return meta; }

  const tmp = path.join(base, `.tmp-${process.pid}-${Date.now()}`);
  fs.mkdirSync(tmp, { recursive: true });
  try {
    report({ phase: 'download', message: `Downloading ${info.fullName}`, detail: `${ref} @ ${sha.slice(0, 7)}`, percent: 4 });
    const res = await api(`/repos/${info.fullName}/tarball/${sha}`, { raw: true, accept: 'application/vnd.github+json', signal: opts.signal });
    const total = Number(res.headers.get('content-length')) || (info.sizeKb ? info.sizeKb * 1024 * 0.6 : 0);
    let got = 0, lastReport = 0;
    const ex = new TarExtractor(path.join(tmp, info.name), opts.limits);
    await new Promise((resolve, reject) => {
      const src = Readable.fromWeb(res.body);
      const gunzip = zlib.createGunzip();
      src.on('data', c => {
        got += c.length;
        if (Date.now() - lastReport > 250) { lastReport = Date.now(); report({ phase: 'download', message: `Downloading ${info.fullName}`, detail: `${(got / 1048576).toFixed(1)} MB · ${ex.files} files`, percent: total ? Math.min(95, 4 + 91 * got / total) : null }); }
      });
      src.on('error', reject); gunzip.on('error', reject);
      gunzip.on('data', c => { try { ex.write(c); } catch (e) { src.destroy(); reject(e); } });
      gunzip.on('end', resolve);
      if (opts.signal) opts.signal.addEventListener('abort', () => { src.destroy(); reject(new Error('Download cancelled')); });
      src.pipe(gunzip);
    });
    ex.end();
    fs.writeFileSync(path.join(tmp, '.complete'), JSON.stringify({ ...meta, at: new Date().toISOString(), files: ex.files, skipped: ex.skipped }));
    const final = path.dirname(dir);
    fs.rmSync(final, { recursive: true, force: true });
    fs.renameSync(tmp, final);
    // keep only this snapshot of the repository
    for (const e of fs.readdirSync(base)) if (e !== path.basename(final) && !e.startsWith('.tmp-')) fs.rmSync(path.join(base, e), { recursive: true, force: true });
    report({ phase: 'download', message: `Downloaded ${ex.files} files`, percent: 100 });
    return { ...meta, skipped: ex.skipped };
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

// Minimal streaming tar reader (ustar, pax and GNU long names). Regular files only;
// the top folder GitHub adds (owner-repo-sha/) is dropped. Paths are checked to stay inside root.
const SKIP_DIR = /(^|\/)(\.git|node_modules|bower_components|\.venv|venv|__pycache__|\.gradle|\.idea|target|bin\/Debug|bin\/Release|obj)(\/|$)/;
class TarExtractor {
  constructor(root, limits = {}) {
    this.root = path.resolve(root);
    this.buf = Buffer.alloc(0);
    this.cur = null; // {name, size, left, chunks, keep, pad}
    this.longName = null; this.pax = null;
    this.files = 0; this.bytes = 0; this.skipped = 0;
    this.maxFile = limits.maxFile || 4 * 1024 * 1024;
    this.maxTotal = limits.maxTotal || 1024 * 1024 * 1024;
    this.maxFiles = limits.maxFiles || 300000;
    this.done = false;
    fs.mkdirSync(this.root, { recursive: true });
  }
  write(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (!this.done) {
      if (this.cur) {
        if (this.cur.left > 0) {
          if (!this.buf.length) return;
          const n = Math.min(this.cur.left, this.buf.length);
          if (this.cur.keep) this.cur.chunks.push(this.buf.subarray(0, n));
          this.buf = this.buf.subarray(n); this.cur.left -= n;
          if (this.cur.left > 0) return;
        }
        if (this.buf.length < this.cur.pad) return;
        this.buf = this.buf.subarray(this.cur.pad);
        this.finish(this.cur); this.cur = null;
        continue;
      }
      if (this.buf.length < 512) return;
      const h = this.buf.subarray(0, 512);
      this.buf = this.buf.subarray(512);
      if (h.every(b => b === 0)) { continue; }
      const str = (a, b) => { const s = h.subarray(a, b); const z = s.indexOf(0); return s.subarray(0, z < 0 ? s.length : z).toString('utf8'); };
      const size = parseInt(str(124, 136).trim() || '0', 8) || 0;
      const type = String.fromCharCode(h[156] || 48);
      let name = str(0, 100);
      if (str(257, 262) === 'ustar') { const prefix = str(345, 500); if (prefix) name = prefix + '/' + name; }
      const pad = (512 - (size % 512)) % 512;
      const keepMeta = type === 'x' || type === 'L' || type === 'g';
      if (this.longName && !keepMeta) { name = this.longName; this.longName = null; }
      if (this.pax && !keepMeta) { if (this.pax.path) name = this.pax.path; this.pax = null; }
      const rel = name.split('/').slice(1).join('/');
      let keep = false, target = null;
      if (type === '0' || type === '\0' || type === '7') {
        if (rel && !SKIP_DIR.test(rel)) {
          target = path.resolve(this.root, rel);
          if (!target.startsWith(this.root + path.sep)) target = null;
        }
        if (target && size <= this.maxFile) keep = true; else if (target) this.skipped++;
      }
      this.cur = { type, name, rel, size, left: size, pad, chunks: [], keep: keep || keepMeta, target };
    }
  }
  finish(c) {
    if (c.type === 'L') { this.longName = Buffer.concat(c.chunks).toString('utf8').replace(/\0+$/, ''); return; }
    if (c.type === 'x') { this.pax = parsePax(Buffer.concat(c.chunks).toString('utf8')); return; }
    if (!c.keep || !c.target) return;
    if (++this.files > this.maxFiles) throw new Error(`The repository has more than ${this.maxFiles} files; too large to scan.`);
    this.bytes += c.size;
    if (this.bytes > this.maxTotal) throw new Error('The repository is too large to scan (over 1 GB of files).');
    fs.mkdirSync(path.dirname(c.target), { recursive: true });
    fs.writeFileSync(c.target, Buffer.concat(c.chunks));
  }
  end() { this.done = true; }
}
function parsePax(s) {
  const out = {}; let i = 0;
  while (i < s.length) {
    const sp = s.indexOf(' ', i); if (sp < 0) break;
    const len = parseInt(s.slice(i, sp), 10); if (!len) break;
    const rec = s.slice(sp + 1, i + len - 1); const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

// Adds where each service lives on GitHub, so the viewer can link files there.
function annotate(model, snap) {
  const root = path.resolve(snap.dir);
  const sub = p => path.relative(root, path.resolve(p)).split(path.sep).join('/');
  model.meta.github = { repo: snap.repo, ref: snap.ref, sha: snap.sha, url: snap.url, private: snap.private };
  for (const s of model.services) if (s.root) s.github = { repo: snap.repo, sha: snap.sha, ref: snap.ref, base: sub(s.root) };
  if (snap.skipped) model.warnings.push({ level: 'info', text: `${snap.skipped} large or vendored files of ${snap.repo} were not downloaded.` });
  return model;
}

module.exports = { status, logout, signInWithToken, signInWithGhCli, deviceStart, devicePoll, repos, branches, repoInfo, snapshot, annotate, parseRepoRef, token, TarExtractor, findGh };
