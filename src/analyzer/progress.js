'use strict';
// Progress reporting for long analyses. The worker installs a sink; the analyzer calls report().
// Overall percent: each service owns an equal slice; inside a service, scanning is 0-10%,
// parsing 10-85% and linking/flows 85-100%.
let sink = null;
let slice = { index: 0, count: 1, name: '' };
let last = 0;

function setSink(fn) { sink = fn; last = 0; }
function setService(index, count, name) { slice = { index, count, name }; }

function report(evt, force) {
  if (!sink) return;
  const now = Date.now();
  if (!force && now - last < 120) return;
  last = now;
  const local = evt.local == null ? null : Math.max(0, Math.min(1, evt.local));
  const percent = local == null ? null : Math.round(((slice.index + local) / slice.count) * 1000) / 10;
  try { sink(Object.assign({ service: slice.name, serviceIndex: slice.index, serviceCount: slice.count, percent }, evt)); } catch (e) { /* ignore */ }
}

module.exports = { setSink, setService, report };
