'use strict';
// System mode: merges several service models, shares topics, links HTTP clients to the
// controllers of other services and stitches end-to-end flows.
const { stripSuffix, nameFromKey } = require('./resolve');

function pathMatches(pattern, actual) {
  const norm = p => String(p || '').replace(/\?.*$/, '').replace(/\/+$/, '').split('/').filter(Boolean);
  const a = norm(pattern), b = norm(actual);
  if (a.length !== b.length) return false;
  return a.every((seg, i) => seg === b[i] || /^\{.*\}$/.test(seg) || /^\{.*\}$/.test(b[i]) || seg === '*' || b[i] === '*');
}

function mergeModels(models, opts = {}) {
  // unique service ids
  const seen = {};
  for (const m of models) {
    const s = m.services[0];
    if (seen[s.id]) { const old = s.id; s.id = `${s.id}-${++seen[old]}`; renameService(m, old, s.id); }
    else seen[s.id] = 1;
  }
  const nodes = new Map();
  const links = new Map();
  const flows = [];
  const groups = [];
  const services = [];
  const warnings = [];
  for (const m of models) {
    services.push(...m.services);
    groups.push(...m.groups);
    for (const n of m.nodes) { if (!nodes.has(n.id)) nodes.set(n.id, JSON.parse(JSON.stringify(n))); }
    for (const l of m.links) { const ex = links.get(l.id); if (ex) { ex.count += l.count; ex.calls.push(...l.calls); } else links.set(l.id, JSON.parse(JSON.stringify(l))); }
    flows.push(...m.flows.map(f => JSON.parse(JSON.stringify(f))));
    warnings.push(...m.warnings.map(w => ({ ...w, service: m.services[0].id })));
  }
  const redirect = new Map(); // old node id -> new node id
  const svcName = id => (services.find(s => s.id === id) || {}).name || id;

  // ---- shared topics ----
  const byTopic = {};
  for (const n of nodes.values()) if (n.kind === 'queue') (byTopic[n.name.toLowerCase()] = byTopic[n.name.toLowerCase()] || []).push(n);
  for (const [key, list] of Object.entries(byTopic)) {
    const svcs = [...new Set(list.map(n => n.service))];
    if (svcs.length < 2) continue;
    const first = list[0];
    const id = `shared:topic:${key}`;
    const shared = {
      ...first, id, service: null, shared: true, services: svcs,
      producers: [...new Set([].concat(...list.map(n => n.producers || [])))],
      consumers: [...new Set([].concat(...list.map(n => n.consumers || [])))],
      tag: first.tag.replace(/^(\S+)/, '$1') + '',
      brokers: [...new Set(list.map(n => n.broker))]
    };
    shared.summary = `Shared ${shared.broker} ${shared.subkind} · ${shared.producers.length} producer${shared.producers.length === 1 ? '' : 's'} → ${shared.consumers.length} consumer${shared.consumers.length === 1 ? '' : 's'}`;
    shared.description = `Shared by ${svcs.map(svcName).join(', ')}. Producers: ${shared.producers.map(p => (nodes.get(p) || {}).label || p).join(', ') || 'none'}. Consumers: ${shared.consumers.map(p => (nodes.get(p) || {}).label || p).join(', ') || 'none'}.`;
    for (const n of list) { redirect.set(n.id, id); nodes.delete(n.id); }
    nodes.set(id, shared);
  }

  // ---- HTTP clients -> other services ----
  const svcKeys = services.map(s => ({ id: s.id, keys: new Set([stripSuffix(s.name), stripSuffix(s.id), String(s.name).toLowerCase().replace(/[^a-z0-9]/g, '')]) }));
  const httpEntries = {}; // service -> [{verb, path, node, flow}]
  for (const f of flows) if (f.kind === 'http' || f.kind === 'rpc') (httpEntries[f.service] = httpEntries[f.service] || []).push({ verb: f.http ? f.http.verb : 'gRPC', path: f.http ? f.http.path : (f.name || '').replace(/^gRPC /, ''), node: f.entry, flow: f });
  const extTarget = new Map(); // ext node id -> service id
  for (const n of [...nodes.values()]) {
    if (n.kind !== 'external') continue;
    const cand = new Set();
    const names = [n.name, ...(n.hosts || []), ...(n.varKeys || []).map(nameFromKey), ...(n.clientNames || [])].filter(Boolean).map(stripSuffix);
    for (const s of svcKeys) if (s.id !== n.service && names.some(x => x && s.keys.has(x))) cand.add(s.id);
    if (!cand.size) {
      // fallback: endpoint paths
      const ops = (n.operations || []).map(o => { const [verb, ...p] = o.split(' '); return { verb, path: p.join(' ') }; });
      const hits = {};
      for (const [sid, list] of Object.entries(httpEntries)) {
        if (sid === n.service) continue;
        const c = ops.filter(op => list.some(e => (e.verb === op.verb || e.verb === 'ANY') && pathMatches(e.path, op.path) && op.path !== '/')).length;
        if (c) hits[sid] = c;
      }
      const best = Object.entries(hits).sort((a, b) => b[1] - a[1]);
      if (best.length && (best.length === 1 || best[0][1] > best[1][1])) cand.add(best[0][0]);
    }
    if (cand.size === 1) extTarget.set(n.id, [...cand][0]);
  }
  const findEntry = (sid, verb, p) => {
    const list = httpEntries[sid] || [];
    return list.find(e => e.verb === verb && pathMatches(e.path, p)) || list.find(e => pathMatches(e.path, p)) || list.find(e => p && e.path && p.endsWith(e.path) && e.path.length > 1) || null;
  };
  const defaultController = sid => {
    const counts = {};
    for (const e of httpEntries[sid] || []) counts[e.node] = (counts[e.node] || 0) + 1;
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(x => x[0])[0] || null;
  };
  const crossLinks = [];
  for (const [extId, sid] of extTarget) {
    const ext = nodes.get(extId);
    const incoming = [...links.values()].filter(l => l.to === extId);
    let allMoved = true;
    for (const l of incoming) {
      for (const call of l.calls.length ? l.calls : [{ text: '' }]) {
        const [verb, ...rest] = String(call.text || '').split(' ');
        const e = findEntry(sid, verb, rest.join(' '));
        const target = e ? e.node : defaultController(sid);
        if (!target) { allMoved = false; continue; }
        const id = `${l.from}->${target}:${l.type}`;
        let nl = links.get(id);
        if (!nl) { nl = { id, from: l.from, to: target, type: l.type, async: false, label: '', count: 0, calls: [], cross: true, fromService: ext.service, toService: sid }; links.set(id, nl); crossLinks.push(nl); }
        nl.count++;
        nl.calls.push({ ...call, targetFlow: e ? e.flow.id : null });
      }
      links.delete(l.id);
    }
    if (allMoved) { nodes.delete(extId); redirect.set(extId, `service:${sid}`); }
    ext.matchedService = sid;
  }

  // ---- re-point links and flows to shared topics ----
  const linkMap = new Map();
  for (const l of links.values()) {
    const from = redirect.get(l.from) && !String(redirect.get(l.from)).startsWith('service:') ? redirect.get(l.from) : l.from;
    const to = redirect.get(l.to) && !String(redirect.get(l.to)).startsWith('service:') ? redirect.get(l.to) : l.to;
    const id = `${from}->${to}:${l.type}`;
    const ex = linkMap.get(id);
    if (ex) { ex.count += l.count; ex.calls.push(...l.calls); }
    else linkMap.set(id, { ...l, id, from, to });
  }
  for (const f of flows) {
    if (f.trigger && redirect.has(f.trigger)) f.trigger = redirect.get(f.trigger);
    for (const s of f.steps) {
      s.service = s.service || f.service;
      if (redirect.has(s.from) && !redirect.get(s.from).startsWith('service:')) s.from = redirect.get(s.from);
      if (redirect.has(s.to) && !redirect.get(s.to).startsWith('service:')) s.to = redirect.get(s.to);
      if (extTarget.has(s.to)) {
        const sid = extTarget.get(s.to);
        const [verb, ...rest] = String(s.text || '').split(' ');
        const e = findEntry(sid, verb, rest.join(' '));
        const target = e ? e.node : defaultController(sid);
        if (target) { s.to = target; s.cross = true; s.targetFlow = e ? e.flow.id : null; s.toService = sid; }
      }
      s.link = `${s.from}->${s.to}:${s.type}`;
      if (!linkMap.has(s.link)) linkMap.set(s.link, { id: s.link, from: s.from, to: s.to, type: s.type, async: !!s.async, label: '', count: 1, calls: [{ text: s.text, file: s.file, line: s.line }] });
    }
  }

  // ---- end-to-end flows ----
  const flowById = new Map(flows.map(f => [f.id, f]));
  const consumerFlows = {};
  for (const f of flows) if (f.kind === 'consumer' && f.steps[0]) (consumerFlows[f.steps[0].from] = consumerFlows[f.steps[0].from] || []).push(f);
  function stitch(f, visited, depth) {
    const out = [];
    for (const s of f.steps) {
      out.push({ ...s, service: s.service || f.service });
      if (depth > 6 || out.length > 160) continue;
      if (s.cross && s.targetFlow && !visited.has(s.targetFlow)) {
        const t = flowById.get(s.targetFlow);
        if (t) { visited.add(t.id); out.push(...stitch(t, visited, depth + 1).slice(1)); }
      }
      if (s.type === 'msg' && String(s.to).startsWith('shared:topic:')) {
        for (const c of consumerFlows[s.to] || []) {
          if (visited.has(c.id) || c.service === f.service && false) continue;
          visited.add(c.id);
          out.push(...stitch(c, visited, depth + 1));
        }
      }
    }
    return out;
  }
  const e2e = [];
  for (const f of flows) {
    if (f.kind === 'consumer' && String(f.trigger).startsWith('shared:topic:')) {
      const topic = nodes.get(f.trigger);
      if (topic && topic.producers && topic.producers.some(p => !String(p).startsWith(f.service + ':'))) continue;
    }
    const isCalled = [...linkMap.values()].some(l => l.cross && l.to === f.entry && l.calls.some(c => c.targetFlow === f.id));
    if (isCalled) continue;
    const steps = stitch(f, new Set([f.id]), 0);
    const svcs = [...new Set(steps.map(s => s.service).filter(Boolean))];
    if (svcs.length < 2) continue;
    e2e.push({
      id: `e2e:${e2e.length}`, service: f.service, kind: 'e2e', e2e: true, origin: f.kind, name: `${f.name}`,
      services: svcs, entry: f.entry, trigger: f.trigger, file: f.file, line: f.line, steps,
      schedule: f.schedule, http: f.http, topic: f.topic
    });
  }

  // ---- warnings ----
  for (const n of nodes.values()) {
    if (n.kind !== 'queue') continue;
    if ((n.producers || []).length && !(n.consumers || []).length) warnings.push({ level: 'warn', text: `${n.broker} ${n.subkind} “${n.name}” has producers but no consumer in the selected services`, node: n.id });
    if (n.shared && !(n.producers || []).length) warnings.push({ level: 'info', text: `Shared ${n.subkind} “${n.name}” has no producer in the selected services`, node: n.id });
  }
  for (const [extId, sid] of extTarget) void extId, void sid;

  const name = opts.name || services.map(s => s.name).join(' + ');
  return {
    meta: { mode: 'system', name, generatedAt: new Date().toISOString(), version: 1 },
    services, groups, nodes: [...nodes.values()], links: [...linkMap.values()], flows: e2e.concat(flows), warnings
  };
}

function renameService(m, oldId, newId) {
  const r = s => typeof s === 'string' && s.startsWith(oldId + ':') ? newId + s.slice(oldId.length) : s;
  for (const g of m.groups) { g.id = r(g.id); g.service = newId; }
  for (const n of m.nodes) { n.id = r(n.id); if (n.service === oldId) n.service = newId; n.group = r(n.group); if (n.producers) n.producers = n.producers.map(r); if (n.consumers) n.consumers = n.consumers.map(r); }
  for (const l of m.links) { l.from = r(l.from); l.to = r(l.to); l.id = `${l.from}->${l.to}:${l.type}`; }
  for (const f of m.flows) { f.id = r(f.id); f.service = newId; f.entry = r(f.entry); f.trigger = r(f.trigger); for (const s of f.steps) { s.from = r(s.from); s.to = r(s.to); s.link = `${s.from}->${s.to}:${s.type}`; } }
}

module.exports = { mergeModels, pathMatches };
