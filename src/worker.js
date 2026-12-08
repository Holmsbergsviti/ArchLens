'use strict';
// Runs one analysis off the server's main thread.
const { parentPort, workerData } = require('worker_threads');
const analyzer = require('./analyzer');
const progress = require('./analyzer/progress');

progress.setSink(p => parentPort.postMessage({ progress: p }));

try {
  let model;
  if (workerData.kind === 'system') model = analyzer.analyzeSystem(workerData.paths, { name: workerData.name });
  else if (workerData.kind === 'parent') model = analyzer.analyzeParent(workerData.path, { name: workerData.name });
  else model = analyzer.analyze(workerData.path);
  parentPort.postMessage({ ok: true, model });
} catch (e) {
  parentPort.postMessage({ ok: false, error: e.message, stack: e.stack });
}
