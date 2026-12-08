'use strict';
// archlens [dir...] [--system parent] [--name n] [-o model.json] [--html out.html] [--pdf report.pdf] [-p port] [--no-open]
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const HELP = `ArchLens — interactive architecture maps from source code

Usage:
  archlens [dir...] [options]

  archlens                          start the viewer and pick a folder in the browser
  archlens ./my-service             analyse one service and open the map
  archlens ./svc-a ./svc-b          analyse several services as one system
  archlens --system ./platform      analyse every project below a parent folder as a system
  archlens github:owner/repo[@ref]  scan a GitHub repository (also https://github.com/owner/repo)
  archlens ./svc -o model.json      write the JSON model and exit
  archlens ./svc --html map.html    write a self-contained offline viewer and exit
  archlens ./svc --pdf report.pdf   write the findings report as a PDF and exit
  archlens ./svc --check            print the logic-check findings; exit code 1 if any error

Options:
  --system <parent>   treat every project below <parent> as one system
  --name <n>          system name
  -o, --out <file>    write the model as JSON
  --html <file>       write a self-contained offline HTML viewer
  --pdf <file>        write the findings report (summary, explanations, code) as a PDF
  --check [level]     print findings (level: error, warn or info; default warn) and exit 1 on errors
  -p, --port <n>      server port (default 4173, next free port if busy)
  --no-open           do not open a browser
  -v, --version       print the version

GitHub: private repositories use the account you signed in with in the viewer
(GitHub tab of “Open folder”), else GITHUB_TOKEN / GH_TOKEN, else the GitHub CLI login.
  -h, --help          show this help
`;

function parseArgs(argv) {
  const o = { dirs: [], system: null, name: null, out: null, html: null, port: null, open: true, check: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { const v = argv[++i]; if (v == null) throw new Error(`${a} needs a value`); return v; };
    if (a === '--system') o.system = next();
    else if (a.startsWith('--system=')) o.system = a.slice(9);
    else if (a === '--name') o.name = next();
    else if (a.startsWith('--name=')) o.name = a.slice(7);
    else if (a === '-o' || a === '--out') o.out = next();
    else if (a === '--html') o.html = next();
    else if (a === '--pdf') o.pdf = next();
    else if (a.startsWith('--pdf=')) o.pdf = a.slice(6);
    else if (a.startsWith('--html=')) o.html = a.slice(7);
    else if (a === '-p' || a === '--port') o.port = parseInt(next(), 10);
    else if (a === '--check') o.check = /^(error|warn|info)$/.test(argv[i + 1] || '') ? argv[++i] : 'warn';
    else if (a.startsWith('--check=')) o.check = a.slice(8);
    else if (a === '--no-open') o.open = false;
    else if (a === '-h' || a === '--help') o.help = true;
    else if (a === '-v' || a === '--version') o.version = true;
    else if (a.startsWith('-')) throw new Error(`Unknown option ${a}`);
    else o.dirs.push(a);
  }
  return o;
}

function printFindings(model, level) {
  const RANK = { error: 0, warn: 1, info: 2 };
  const max = RANK[level] != null ? RANK[level] : 1;
  const all = model.findings || [];
  const list = all.filter(f => RANK[f.severity] <= max);
  const color = process.stdout.isTTY && !process.env.NO_COLOR;
  const c = (code, s) => color ? `\x1b[${code}m${s}\x1b[0m` : s;
  const tag = { error: c('31;1', 'error'), warn: c('33;1', 'warn '), info: c('36', 'info ') };
  const sys = model.meta.mode === 'system';
  for (const f of list) {
    const svc = sys ? model.services.find(s => s.id === f.service) : null;
    const file = svc ? path.join(path.relative(process.cwd(), svc.root) || '.', f.file) : f.file;
    console.log(`${tag[f.severity]} ${file}:${f.line}  ${f.component}.${f.method}()  ${c('1', f.title)}${f.solver ? c('35', ' [solver]') : ''}`);
    console.log(`      ${f.message}`);
  }
  const n = s => all.filter(f => f.severity === s).length;
  const checked = model.services.reduce((a, s) => a + ((s.checks || {}).methods || 0), 0);
  const conds = model.services.reduce((a, s) => a + ((s.checks || {}).conditions || 0), 0);
  console.log(`\n${n('error')} error(s), ${n('warn')} warning(s), ${n('info')} note(s) in ${checked} methods (${conds} conditions checked by the solver)${list.length < all.length ? `; use --check info to see all` : ''}`);
  if (n('error')) process.exitCode = 1;
}

// Without a saved sign-in or GITHUB_TOKEN, borrow the GitHub CLI login for this run (not saved).
async function withGithubToken() {
  const github = require('./github');
  if (github.token()) return;
  try {
    const { spawnSync } = require('child_process');
    const gh = github.findGh();
    if (!gh) return;
    const t = (spawnSync(gh, ['auth', 'token'], { encoding: 'utf8', timeout: 8000 }).stdout || '').trim();
    if (t) process.env.GH_TOKEN = t;
  } catch (e) { /* public repositories still work */ }
}
async function scanGithub(r, analyzer) {
  const github = require('./github');
  const tty = process.stderr.isTTY;
  let last = '';
  const snap = await github.snapshot(r.repo, r.ref, {
    onProgress: p => {
      const line = `${p.message}${p.detail ? ' · ' + p.detail : ''}`;
      if (tty && line !== last) { process.stderr.write(`\r${line.slice(0, 100).padEnd(100)}`); last = line; }
    }
  });
  if (tty) process.stderr.write('\r' + ' '.repeat(100) + '\r');
  const { isProjectDir } = require('./analyzer/walk');
  const model = isProjectDir(snap.dir) ? analyzer.analyze(snap.dir) : analyzer.analyzeParent(snap.dir, { name: snap.repo.split('/')[1] });
  return github.annotate(model, snap);
}

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '""', url] : [url];
  try { const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }); c.on('error', () => {}); c.unref(); } catch (e) { /* ignore */ }
}

async function main(argv) {
  let o;
  try { o = parseArgs(argv); } catch (e) { console.error(e.message + '\n'); console.error(HELP); process.exitCode = 2; return; }
  if (o.help) { console.log(HELP); return; }
  if (o.version) { console.log(require('../package.json').version); return; }
  const GH_ARG = /^(github:|gh:|https?:\/\/(www\.)?github\.com\/|git@github\.com:)/i;
  const ghArgs = o.dirs.filter(d => GH_ARG.test(d));
  if (ghArgs.length) {
    const github = require('./github');
    const r = ghArgs.length === 1 && o.dirs.length === 1 && !o.system ? github.parseRepoRef(ghArgs[0]) : null;
    if (!r) { console.error('Give one GitHub repository on its own, e.g. archlens github:owner/repo'); process.exitCode = 2; return; }
    o.github = r; o.dirs = [];
  }
  for (const d of o.dirs.concat(o.system ? [o.system] : [])) {
    if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) { console.error(`Not a folder: ${d}`); process.exitCode = 2; return; }
  }

  if (o.github && (o.out || o.html || o.pdf || o.check)) await withGithubToken();
  if (o.out || o.html || o.pdf || o.check) {
    const analyzer = require('./analyzer');
    let model;
    try {
    if (o.github) model = await scanGithub(o.github, analyzer);
    else if (o.system) model = analyzer.analyzeParent(o.system, { name: o.name });
    else if (o.dirs.length > 1) model = analyzer.analyzeSystem(o.dirs, { name: o.name });
    else if (o.dirs.length === 1) model = analyzer.analyze(o.dirs[0]);
    else { console.error('Give a folder to analyse.'); process.exitCode = 2; return; }
    } catch (e) { console.error(e.message); process.exitCode = 1; return; }
    const st = `${model.services.length} service(s), ${model.nodes.filter(n => n.category === 'component').length} components, ${model.flows.length} flows`;
    if (o.out) { fs.writeFileSync(o.out, JSON.stringify(model, null, 2)); console.log(`Model written to ${path.resolve(o.out)} (${st})`); }
    if (o.pdf) { fs.writeFileSync(o.pdf, require('./report').buildFindingsPdf(model, { level: o.check || 'info' })); console.log(`Findings report written to ${path.resolve(o.pdf)} (${(model.findings || []).length} findings)`); }
    if (o.html) { fs.writeFileSync(o.html, require('./export').buildOfflineHtml(model)); console.log(`Offline viewer written to ${path.resolve(o.html)} (${st})`); }
    for (const w of model.warnings.filter(x => x.level === 'warn')) console.log(`warning: ${w.text}`);
    if (o.check) printFindings(model, o.check);
    return;
  }

  const { listen, DEFAULT_PORT } = require('./server');
  const { url } = await listen(o.port || parseInt(process.env.ARCHLENS_PORT || '', 10) || DEFAULT_PORT);
  const q = new URLSearchParams();
  if (o.github) { q.set('github', o.github.repo); if (o.github.ref) q.set('ref', o.github.ref); }
  else if (o.system) { q.set('system', '1'); q.append('path', path.resolve(o.system)); }
  else if (o.dirs.length > 1) { q.set('system', '1'); for (const d of o.dirs) q.append('path', path.resolve(d)); }
  else if (o.dirs.length === 1) q.set('path', path.resolve(o.dirs[0]));
  if (o.name) q.set('name', o.name);
  const full = url + (q.toString() ? `?${q}` : '');
  console.log(`ArchLens running at ${url}`);
  if (q.toString()) console.log(`Opening ${full}`);
  if (o.open) openBrowser(full);
}

module.exports = { main, parseArgs };

if (require.main === module) main(process.argv.slice(2));
