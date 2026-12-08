'use strict';
// Opens a source file at a line: running IntelliJ IDEA first, then VS Code, then the OS default app.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

function jetbrainsDirs() {
  const home = os.homedir();
  if (IS_WIN) {
    return {
      system: [process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')].map(d => path.join(d, 'JetBrains')),
      config: [process.env.APPDATA || path.join(home, 'AppData', 'Roaming')].map(d => path.join(d, 'JetBrains'))
    };
  }
  if (IS_MAC) return { system: [path.join(home, 'Library', 'Caches', 'JetBrains')], config: [path.join(home, 'Library', 'Application Support', 'JetBrains')] };
  return { system: [path.join(home, '.cache', 'JetBrains'), path.join(home, '.local', 'share', 'JetBrains')], config: [path.join(home, '.config', 'JetBrains')] };
}

function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function readText(p) { try { return fs.readFileSync(p, 'utf8').trim(); } catch (e) { return null; } }

function launcherFor(installDir) {
  const info = readText(path.join(installDir, 'product-info.json')) || (IS_MAC ? readText(path.join(installDir, 'Resources', 'product-info.json')) : null);
  if (info) {
    try {
      const j = JSON.parse(info);
      const want = IS_WIN ? 'Windows' : IS_MAC ? 'macOS' : 'Linux';
      const l = (j.launch || []).find(x => x.os === want) || (j.launch || [])[0];
      if (l && l.launcherPath) {
        const base = IS_MAC && fs.existsSync(path.join(installDir, 'Contents')) ? path.join(installDir, 'Contents') : installDir;
        const p = path.join(base, l.launcherPath);
        return { launcher: p, name: j.name || 'IntelliJ IDEA', version: j.version || '' };
      }
    } catch (e) { /* ignore */ }
  }
  const guess = path.join(installDir, 'bin', IS_WIN ? 'idea64.exe' : 'idea.sh');
  return fs.existsSync(guess) ? { launcher: guess, name: 'IntelliJ IDEA', version: '' } : null;
}

// Finds IntelliJ installs; marks the ones with a live process.
function findIntellij() {
  const { system, config } = jetbrainsDirs();
  const out = [];
  for (const base of system) {
    let entries = [];
    try { entries = fs.readdirSync(base); } catch (e) { continue; }
    for (const name of entries) {
      if (!/^(IntelliJIdea|IdeaIC|IntelliJIdeaCE)/i.test(name)) continue;
      const dir = path.join(base, name);
      const homeFile = readText(path.join(dir, '.home'));
      const pid = parseInt(readText(path.join(dir, '.pid')) || '', 10);
      if (!homeFile) continue;
      const l = launcherFor(homeFile);
      if (!l) continue;
      const cfgDir = config.map(c => path.join(c, name)).find(p => fs.existsSync(p)) || null;
      out.push({ key: name, install: homeFile, launcher: l.launcher, name: l.name, version: l.version, running: isAlive(pid), pid: pid || null, configDir: cfgDir });
    }
  }
  out.sort((a, b) => (b.running - a.running) || b.key.localeCompare(a.key, undefined, { numeric: true }));
  return out;
}

function recentProjects(configDir) {
  if (!configDir) return [];
  const xml = readText(path.join(configDir, 'options', 'recentProjects.xml'));
  if (!xml) return [];
  const out = [];
  const re = /<entry key="([^"]+)">([\s\S]*?)<\/entry>/g; let m;
  while ((m = re.exec(xml))) {
    const p = m[1].replace(/\$USER_HOME\$/g, os.homedir()).replace(/\\/g, '/');
    const opened = /opened="true"/.test(m[2]);
    const ts = parseInt((/projectOpenTimestamp="(\d+)"/.exec(m[2]) || [])[1] || '0', 10);
    out.push({ path: path.normalize(p), opened, ts });
  }
  return out;
}

function within(file, dir) {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) || path.resolve(file) === path.resolve(dir);
}
function sameCase(a, b) { return IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b; }
function withinCI(file, dir) { return IS_WIN ? within(file.toLowerCase(), dir.toLowerCase()) : within(file, dir); }

function choose(projects, file) {
  const containing = projects.filter(p => withinCI(file, p.path));
  containing.sort((a, b) => b.path.length - a.path.length);
  return containing[0] || null;
}

function onPath(cmd) {
  const r = spawnSync(IS_WIN ? 'where' : 'which', [cmd], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? (r.stdout || '').split(/\r?\n/)[0].trim() : null;
}

function launch(cmd, args) {
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, shell: IS_WIN && /\.(cmd|bat)$/i.test(cmd) });
  child.on('error', () => {});
  child.unref();
}

function openFile(root, file, line) {
  line = Math.max(1, parseInt(line, 10) || 1);
  const abs = path.resolve(root || '.', file);
  if (root && !within(abs, root)) throw new Error('File is outside the analysed folder');
  if (!fs.existsSync(abs)) throw new Error(`File not found: ${abs}`);
  const shortName = `${path.basename(abs)}:${line}`;

  const ideas = process.env.ARCHLENS_NO_IDE ? [] : findIntellij();
  const running = ideas.filter(i => i.running);
  const idea = running[0] || null;
  if (idea) {
    const projects = recentProjects(idea.configDir);
    const proj = choose(projects.filter(p => p.opened), abs) || choose(projects, abs) || { path: path.resolve(root || path.dirname(abs)) };
    launch(idea.launcher, [proj.path, '--line', String(line), abs]);
    const ideName = `${idea.name}${idea.version ? ' ' + idea.version : ''}`;
    return { ok: true, ide: ideName, project: path.basename(proj.path), projectPath: proj.path, file: abs, line, message: `Opened ${shortName} in ${ideName} · ${path.basename(proj.path)}` };
  }
  const code = process.env.ARCHLENS_NO_IDE ? null : onPath('code');
  if (code) {
    launch(code, ['-g', `${abs}:${line}`]);
    return { ok: true, ide: 'VS Code', project: path.basename(root || ''), file: abs, line, message: `Opened ${shortName} in VS Code · ${path.basename(root || path.dirname(abs))}` };
  }
  if (process.env.ARCHLENS_NO_IDE) return { ok: true, ide: 'none', file: abs, line, message: `Would open ${shortName}` };
  if (IS_WIN) launch('cmd', ['/c', 'start', '""', abs]);
  else if (IS_MAC) launch('open', [abs]);
  else launch('xdg-open', [abs]);
  return { ok: true, ide: 'default app', file: abs, line, message: `Opened ${shortName} in the default app` };
}

module.exports = { openFile, findIntellij, recentProjects, choose, within };
