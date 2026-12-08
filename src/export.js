'use strict';
// Builds a self-contained offline viewer: every script, stylesheet and the model inline.
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');

function readPublic(rel) {
  const p = path.join(PUBLIC, rel);
  if (rel === 'vendor/elk.bundled.js' && !fs.existsSync(p)) return fs.readFileSync(require.resolve('elkjs/lib/elk.bundled.js'), 'utf8');
  return fs.readFileSync(p, 'utf8');
}

function safeScript(s) { return String(s).replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--'); }

function buildOfflineHtml(model) {
  let html = readPublic('index.html');
  html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (all, href) => `<style>\n${readPublic(href)}\n</style>`);
  html = html.replace(/<script src="([^"]+)"><\/script>/g, (all, src) => `<script>\n${safeScript(readPublic(src))}\n</script>`);
  const json = JSON.stringify(model).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const boot = `<script>window.ARCHLENS_OFFLINE = true; window.ARCHLENS_MODEL = ${json};</script>`;
  html = html.replace('<!--ARCHLENS_BOOT-->', () => boot);
  const title = (model.meta && model.meta.name) || (model.services && model.services[0] && model.services[0].name) || 'ArchLens';
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)} · ArchLens</title>`);
  return html;
}

function escapeHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

module.exports = { buildOfflineHtml };
