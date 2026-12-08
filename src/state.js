'use strict';
// Small JSON state files in ~/.archlens (settings, recent projects, saved systems).
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = process.env.ARCHLENS_HOME || path.join(os.homedir(), '.archlens');

function file(name) { return path.join(DIR, `${name}.json`); }

function load(name, def) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch (e) { return def; }
}

function save(name, data) {
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = file(name) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file(name));
  return data;
}

function settings() { return Object.assign({ home: null, theme: 'auto' }, load('settings', {})); }
function saveSettings(patch) { return save('settings', Object.assign(settings(), patch)); }

function recent() { return load('recent', []); }
function addRecent(entry) {
  const list = recent().filter(r => !(r.kind === entry.kind && r.key === entry.key));
  list.unshift({ ...entry, at: new Date().toISOString() });
  return save('recent', list.slice(0, 25));
}
function removeRecent(key) { return save('recent', recent().filter(r => r.key !== key)); }

function systems() { return load('systems', []); }
function saveSystem(sys) {
  const list = systems().filter(s => s.name !== sys.name);
  list.unshift({ name: sys.name, paths: sys.paths, at: new Date().toISOString() });
  return save('systems', list);
}
function deleteSystem(name) { return save('systems', systems().filter(s => s.name !== name)); }

module.exports = { DIR, settings, saveSettings, recent, addRecent, removeRecent, systems, saveSystem, deleteSystem };
