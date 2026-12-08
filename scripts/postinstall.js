'use strict';
// Copies the ELK bundle (and its web worker) into public/vendor so the browser can load them without a bundler.
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'public', 'vendor');
for (const name of ['elk.bundled.js', 'elk-worker.min.js']) {
  try {
    const src = require.resolve('elkjs/lib/' + name);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(src, path.join(dir, name));
    console.log('archlens: copied ' + name + ' to public/vendor');
  } catch (e) {
    console.warn('archlens: could not copy ' + name + ' (' + e.message + ')');
  }
}
