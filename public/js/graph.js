'use strict';
// Builds the visible graph for the current level / expansion and lays it out with ELK.
(function (AL) {
  const G = AL.graph = {};

  // ---------- model index ----------
  G.index = function (model) {
    const idx = { nodes: new Map(), links: new Map(), flows: new Map(), groups: new Map(), services: new Map(), out: new Map(), inc: new Map(), flowsByNode: new Map() };
    for (const s of model.services) idx.services.set(s.id, s);
    for (const g of model.groups || []) idx.groups.set(g.id, g);
    for (const n of model.nodes) { idx.nodes.set(n.id, n); idx.out.set(n.id, []); idx.inc.set(n.id, []); }
    for (const l of model.links) {
      idx.links.set(l.id, l);
      if (idx.out.has(l.from)) idx.out.get(l.from).push(l);
      if (idx.inc.has(l.to)) idx.inc.get(l.to).push(l);
    }
    for (const f of model.flows) {
      idx.flows.set(f.id, f);
      const ids = new Set([f.entry, f.trigger]);
      for (const s of f.steps) { ids.add(s.from); ids.add(s.to); }
      for (const id of ids) { if (!id) continue; if (!idx.flowsByNode.has(id)) idx.flowsByNode.set(id, []); idx.flowsByNode.get(id).push(f); }
    }
    return idx;
  };

  // ---------- visibility ----------
  G.isSystem = () => AL.state.model && AL.state.model.meta.mode === 'system';
  G.collapsed = function (svc) {
    const st = AL.state;
    if (st.level !== 1) return false;
    if (G.isSystem()) return st.expanded !== svc;
    return st.expanded !== svc;
  };
  G.showGroups = function (svc) { const st = AL.state; return st.level === 3 || (st.level === 1 && st.expanded === svc); };

  // Maps a model node id to the visible node id (or null when hidden).
  G.vis = function (id) {
    const st = AL.state, n = AL.idx.nodes.get(id);
    if (!n) return null;
    if (n.category === 'actor') return n.id;
    if (n.shared || !n.service) return n.id;
    if (n.category === 'component' && n.unused && !st.toggles.unused) return null;
    if (G.collapsed(n.service)) {
      if (n.category === 'component') return 'svc:' + n.service;
      return G.isSystem() ? null : n.id;
    }
    return n.id;
  };

  // ---------- sizes ----------
  function measure(vn, level) {
    const n = vn.data;
    if (vn.type === 'service') {
      const s = vn.svc;
      const nameW = AL.wrapName(s.name, 24, 2);
      vn.nameLines = nameW.lines; vn.clipped = nameW.clipped;
      vn.stack = AL.short((s.stack || []).join(' · '), 40);
      const c = s.counts || {};
      vn.countsLine = `${AL.plural(c.components || 0, 'component')} · ${AL.plural(c.entries || 0, 'entry', 'entries')}`;
      const longest = Math.max(...vn.nameLines.map(l => l.length * 8.6), vn.stack.length * 6.1, vn.countsLine.length * 6.1);
      vn.w = AL.clamp(longest + 40, 200, 300);
      vn.h = 30 + vn.nameLines.length * 19 + 40;
      return;
    }
    const isActor = n.category === 'actor';
    const nm = AL.wrapName(n.label || n.name, 26, 3);
    vn.nameLines = nm.lines; vn.clipped = nm.clipped;
    vn.tag = n.tag || (n.kind || '').toUpperCase();
    const withSummary = level >= 3 || isActor || n.category === 'external' || n.category === 'system';
    vn.sumLines = withSummary && n.summary ? AL.wrapWords(n.summary, 34, 2) : [];
    const longest = Math.max(...vn.nameLines.map(l => l.length * 7.5), ...vn.sumLines.map(l => l.length * 6.1), vn.tag.length * 6.9 + (n.category === 'external' ? 22 : 0));
    vn.w = Math.round(AL.clamp(longest + 36, isActor ? 150 : 160, 260));
    vn.h = Math.round(31 + vn.nameLines.length * 16 + (vn.sumLines.length ? 4 + vn.sumLines.length * 14 : 0) + 9);
  }

  function labelText(ve) {
    const ls = ve.links;
    if (!ls.length) return '';
    const l = ls[0];
    let t = l.label || (l.calls && l.calls[0] && l.calls[0].text) || '';
    if (ve.type === 'call') t = '';
    if (!t && ve.type !== 'call') t = AL.TYPES[ve.type] ? AL.TYPES[ve.type].name : ve.type;
    const total = ls.reduce((a, x) => a + Math.max(1, (x.calls || []).length), 0);
    t = AL.short(t, 34);
    if (total > 1 && t) t += `  +${total - 1}`;
    return t;
  }

  // ---------- build visible graph ----------
  G.build = function () {
    const st = AL.state, m = st.model, idx = AL.idx, sys = G.isSystem();
    const vnodes = new Map(), containers = new Map(), vedges = new Map();
    const ensureService = svcId => {
      const cid = 'svc:' + svcId;
      if (!containers.has(cid)) containers.set(cid, { id: cid, type: 'service', svc: idx.services.get(svcId), parent: null, children: [] });
      return cid;
    };
    const ensureGroup = (svcId, gid) => {
      const sc = ensureService(svcId);
      if (!gid || !idx.groups.has(gid)) return sc;
      if (!containers.has(gid)) containers.set(gid, { id: gid, type: 'group', group: idx.groups.get(gid), svc: idx.services.get(svcId), parent: sc, children: [] });
      return gid;
    };

    for (const n of m.nodes) {
      const v = G.vis(n.id);
      if (!v || vnodes.has(v)) continue;
      if (v.startsWith('svc:')) {
        vnodes.set(v, { id: v, type: 'service', svc: idx.services.get(n.service), data: null, parent: null, members: [] });
        continue;
      }
      let parent = null;
      if (n.category === 'component') parent = G.showGroups(n.service) ? ensureGroup(n.service, n.group) : ensureService(n.service);
      else if (n.category === 'external' && n.service && !n.shared && sys) parent = ensureService(n.service);
      vnodes.set(v, { id: v, type: 'node', data: n, parent });
    }
    for (const n of m.nodes) { const v = G.vis(n.id); if (v && vnodes.get(v).type === 'service') vnodes.get(v).members.push(n.id); }

    for (const l of m.links) {
      const a = G.vis(l.from), b = G.vis(l.to);
      if (!a || !b || a === b) continue;
      const id = `${a}->${b}:${l.type}`;
      if (!vedges.has(id)) vedges.set(id, { id, from: a, to: b, type: l.type, links: [], async: false, cross: false });
      const ve = vedges.get(id);
      ve.links.push(l); ve.async = ve.async || !!l.async; ve.cross = ve.cross || !!l.cross;
    }
    // drop actors without visible edges
    const touched = new Set();
    for (const e of vedges.values()) { touched.add(e.from); touched.add(e.to); }
    for (const [id, vn] of vnodes) if (vn.data && vn.data.category === 'actor' && !touched.has(id)) vnodes.delete(id);

    for (const vn of vnodes.values()) { measure(vn, st.level); if (vn.parent) containers.get(vn.parent).children.push(vn.id); }
    for (const c of containers.values()) if (c.parent) containers.get(c.parent).children.push(c.id);
    for (const e of vedges.values()) e.label = st.toggles.labels ? labelText(e) : '';
    return { vnodes, containers, vedges };
  };

  // ---------- ELK ----------
  const SPACING = {
    'elk.layered.spacing.nodeNodeBetweenLayers': '96',
    'elk.layered.spacing.edgeNodeBetweenLayers': '34',
    'elk.spacing.nodeNode': '22',
    'elk.layered.spacing.edgeEdgeBetweenLayers': '12',
    'elk.spacing.edgeNode': '20',
    'elk.spacing.edgeLabel': '4'
  };
  const ROOT_OPTS = Object.assign({
    'elk.algorithm': 'layered',
    'elk.direction': 'RIGHT',
    'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
    'elk.edgeRouting': 'ORTHOGONAL',
    'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
    'elk.layered.crossingMinimization.forceNodeModelOrder': 'false',
    'elk.aspectRatio': '1.8',
    'elk.json.edgeCoords': 'ROOT',
    'elk.json.shapeCoords': 'ROOT',
    'elk.edgeLabels.placement': 'CENTER',
    'elk.padding': '[top=30,left=30,bottom=30,right=30]'
  }, SPACING);

  function order(vn) {
    const n = vn.data;
    if (!n) return 2;
    if (n.category === 'actor') return 0;
    if (n.category === 'component') return AL.ENTRY_KINDS.has(n.kind) ? 1 : (n.kind === 'repository' || n.kind === 'client' || n.kind === 'sender' ? 3 : 2);
    return n.shared ? 2.5 : 4;
  }

  G.layout = async function (view) {
    const sys = G.isSystem();
    const { vnodes, containers, vedges } = view;
    const parentOf = id => (vnodes.get(id) || containers.get(id) || {}).parent || null;
    const chain = id => { const out = []; let p = parentOf(id); while (p) { out.unshift(p); p = parentOf(p); } return out; };

    // sibling callers: entry kinds are pinned FIRST unless called by a sibling in the same container
    const calledBySibling = new Set();
    for (const e of vedges.values()) { const a = vnodes.get(e.from), b = vnodes.get(e.to); if (a && b && a.parent && a.parent === b.parent) calledBySibling.add(b.id); }

    const elkNodes = new Map();
    const mkNode = vn => {
      const o = { id: vn.id, width: vn.w, height: vn.h, layoutOptions: {} };
      const n = vn.data;
      if (n && n.category === 'actor') o.layoutOptions['elk.layered.layering.layerConstraint'] = 'FIRST';
      else if (!sys && n && n.category === 'external') {
        // callers (e.g. a consumed topic) go first, dependencies last
        const outE = Array.from(vedges.values()).some(e => e.from === vn.id), inE = Array.from(vedges.values()).some(e => e.to === vn.id);
        if (outE && !inE) o.layoutOptions['elk.layered.layering.layerConstraint'] = 'FIRST';
        else if (inE && !outE) o.layoutOptions['elk.layered.layering.layerConstraint'] = 'LAST';
      }
      else if (n && n.category === 'component' && AL.ENTRY_KINDS.has(n.kind) && vn.parent && !calledBySibling.has(vn.id)) o.layoutOptions['elk.layered.layering.layerConstraint'] = 'FIRST';
      return o;
    };
    const mkContainer = c => ({
      id: c.id, children: [], edges: [],
      layoutOptions: Object.assign({
        'elk.padding': c.type === 'service' ? '[top=78,left=22,bottom=22,right=22]' : '[top=42,left=16,bottom=16,right=16]',
        'elk.direction': 'RIGHT',
        'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
        'elk.aspectRatio': '1.8'
      }, SPACING)
    });
    const root = { id: 'root', layoutOptions: ROOT_OPTS, children: [], edges: [] };
    elkNodes.set('root', root);
    for (const c of containers.values()) elkNodes.set(c.id, mkContainer(c));
    for (const vn of vnodes.values()) elkNodes.set(vn.id, mkNode(vn));

    // model order: actors, entries, internals, dependencies, externals
    const sortedNodes = Array.from(vnodes.values()).sort((a, b) => order(a) - order(b) || String(a.data ? a.data.label : a.id).localeCompare(String(b.data ? b.data.label : b.id)));
    const sortedContainers = Array.from(containers.values()).sort((a, b) => {
      if (a.type !== b.type) return a.type === 'service' ? -1 : 1;
      const ea = a.children.some(id => vnodes.get(id) && vnodes.get(id).data && vnodes.get(id).data.entry) ? 0 : 1;
      const eb = b.children.some(id => vnodes.get(id) && vnodes.get(id).data && vnodes.get(id).data.entry) ? 0 : 1;
      return ea - eb || a.id.localeCompare(b.id);
    });
    // actors first at root, then containers, then other root nodes
    for (const vn of sortedNodes.filter(v => order(v) === 0)) root.children.push(elkNodes.get(vn.id));
    for (const c of sortedContainers) (c.parent ? elkNodes.get(c.parent) : root).children.push(elkNodes.get(c.id));
    for (const vn of sortedNodes) {
      if (order(vn) === 0) continue;
      (vn.parent ? elkNodes.get(vn.parent) : root).children.push(elkNodes.get(vn.id));
    }
    // drop empty containers
    const prune = node => { if (!node.children) return; node.children = node.children.filter(ch => !ch.edges || ch.children.length); node.children.forEach(prune); };
    prune(root);

    for (const e of vedges.values()) {
      const ca = chain(e.from), cb = chain(e.to);
      let lca = 'root';
      for (let i = 0; i < Math.min(ca.length, cb.length); i++) { if (ca[i] === cb[i]) lca = ca[i]; else break; }
      const ed = { id: e.id, sources: [e.from], targets: [e.to] };
      if (e.label) ed.labels = [{ text: e.label, width: Math.round(e.label.length * 6.5 + 10), height: 15 }];
      elkNodes.get(lca).edges.push(ed);
    }

    const elk = G.makeElk();
    const res = await elk.layout(root);

    const out = { nodes: new Map(), containers: new Map(), edges: new Map(), bbox: { x: 0, y: 0, w: res.width || 0, h: res.height || 0 } };
    const walk = node => {
      for (const ch of node.children || []) {
        if (containers.has(ch.id)) out.containers.set(ch.id, { id: ch.id, x: ch.x, y: ch.y, w: ch.width, h: ch.height, c: containers.get(ch.id) });
        else if (vnodes.has(ch.id)) out.nodes.set(ch.id, { id: ch.id, x: ch.x, y: ch.y, w: ch.width, h: ch.height, vn: vnodes.get(ch.id) });
        walk(ch);
      }
      for (const ed of node.edges || []) {
        const pts = [];
        for (const s of ed.sections || []) {
          if (!pts.length || pts[pts.length - 1].x !== s.startPoint.x || pts[pts.length - 1].y !== s.startPoint.y) pts.push(s.startPoint);
          for (const b of s.bendPoints || []) pts.push(b);
          pts.push(s.endPoint);
        }
        const lab = ed.labels && ed.labels[0];
        out.edges.set(ed.id, { id: ed.id, points: pts, label: lab ? { x: lab.x, y: lab.y, w: lab.width, h: lab.height, text: lab.text } : null, ve: vedges.get(ed.id) });
      }
    };
    walk(res);
    return out;
  };

  // ELK runs in a web worker when the server is there, so the page (and its progress bar) stays responsive.
  G.makeElk = function () {
    if (G.elk) return G.elk;
    let elk = null;
    if (!AL.offline && window.Worker) { try { elk = new window.ELK({ workerUrl: 'vendor/elk-worker.min.js' }); } catch (e) { elk = null; } }
    G.elk = elk || new window.ELK();
    return G.elk;
  };
  G.resetElk = function () { try { if (G.elk && G.elk.terminateWorker) G.elk.terminateWorker(); } catch (e) { /* ignore */ } G.elk = null; };

  // smooth orthogonal path with rounded corners
  G.pathD = function (pts, r) {
    r = r == null ? 8 : r;
    if (!pts.length) return '';
    let d = `M${pts[0].x},${pts[0].y}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const p0 = pts[i - 1], p = pts[i], p1 = pts[i + 1];
      const d0 = Math.hypot(p.x - p0.x, p.y - p0.y), d1 = Math.hypot(p1.x - p.x, p1.y - p.y);
      const rr = Math.min(r, d0 / 2, d1 / 2);
      if (rr < 0.5) { d += `L${p.x},${p.y}`; continue; }
      const a = { x: p.x - (p.x - p0.x) / d0 * rr, y: p.y - (p.y - p0.y) / d0 * rr };
      const b = { x: p.x + (p1.x - p.x) / d1 * rr, y: p.y + (p1.y - p.y) / d1 * rr };
      d += `L${a.x},${a.y}Q${p.x},${p.y} ${b.x},${b.y}`;
    }
    const last = pts[pts.length - 1];
    return d + `L${last.x},${last.y}`;
  };
})(window.AL);
