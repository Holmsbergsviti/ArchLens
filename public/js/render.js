'use strict';
// Draws the laid-out graph into the SVG and manages highlight classes and particle animations.
(function (AL) {
  const R = AL.render = { nodeEls: new Map(), edgeEls: new Map(), contEls: new Map(), animated: new Map(), layout: null };
  const S = AL.svg;

  R.defs = function () {
    const defs = AL.$('#defs');
    defs.innerHTML = '';
    for (const t of AL.TYPE_ORDER) {
      defs.appendChild(S('marker', { id: 'arrow-' + t, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 9, markerHeight: 9, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' },
        [S('path', { d: 'M0,0 L10,5 L0,10 z', fill: AL.TYPES[t].color })]));
    }
  };

  // ---------- icons ----------
  function icon(kind, x, y) {
    const g = S('g', { class: 'icon', transform: `translate(${x},${y})` });
    const p = d => g.appendChild(S('path', { d }));
    switch (kind) {
      case 'database': g.appendChild(S('ellipse', { cx: 7, cy: 3, rx: 7, ry: 2.6 })); p('M0,3 v9 c0,3.4 14,3.4 14,0 v-9'); p('M0,7.5 c0,3.4 14,3.4 14,0'); break;
      case 'queue': p('M0,2 h14 M0,7 h14 M0,12 h14'); p('M11,-1 l3,3 l-3,3'); break;
      case 'mail': g.appendChild(S('rect', { x: 0, y: 1, width: 15, height: 11, rx: 1.5 })); p('M0,2 l7.5,6 l7.5,-6'); break;
      case 'idp': p('M7,0 l7,3 v4 c0,4 -3,6.5 -7,8 c-4,-1.5 -7,-4 -7,-8 v-4 z'); p('M4.5,7.5 l2,2 l3.5,-4'); break;
      case 'external': g.appendChild(S('circle', { cx: 7, cy: 7, r: 7 })); p('M0,7 h14 M7,0 c-3.5,4 -3.5,10 0,14 M7,0 c3.5,4 3.5,10 0,14'); break;
      case 'actor': g.appendChild(S('circle', { cx: 7, cy: 3.5, r: 3.3 })); p('M0.5,14 c0,-4.5 3,-6.5 6.5,-6.5 c3.5,0 6.5,2 6.5,6.5'); break;
      case 'clock': g.appendChild(S('circle', { cx: 7, cy: 7, r: 7 })); p('M7,3 v4 l3,2'); break;
      default: return null;
    }
    return g;
  }

  // ---------- nodes ----------
  function drawNode(ln) {
    const vn = ln.vn, n = vn.data;
    const cls = ['node'];
    let color, iconKind = null;
    if (vn.type === 'service') { cls.push('service-collapsed'); color = AL.KINDS.system; }
    else {
      color = AL.kindColor(n);
      cls.push('k-' + n.kind);
      if (n.unused) cls.push('unused');
      if (n.category === 'external') { cls.push('external'); iconKind = n.kind; }
      if (n.shared) cls.push('shared');
      if (n.category === 'actor') { cls.push('actor'); iconKind = n.actor === 'clock' ? 'clock' : 'actor'; }
    }
    const g = S('g', { class: cls.join(' '), transform: `translate(${ln.x},${ln.y})`, 'data-id': ln.id });
    g.appendChild(S('rect', { class: 'box', width: ln.w, height: ln.h, rx: 9 }));
    g.appendChild(S('path', { class: 'accent', fill: n && n.shared ? '#fb923c' : color, d: `M5,0.94 A9,9 0 0 0 0,9 V${ln.h - 9} A9,9 0 0 0 5,${ln.h - 0.94} Z` }));
    if (vn.type === 'service') {
      const s = vn.svc;
      g.appendChild(S('text', { class: 'tag', x: 16, y: 21, text: 'SERVICE' }));
      vn.nameLines.forEach((l, i) => g.appendChild(S('text', { class: 'name', x: 16, y: 42 + i * 19, text: l })));
      const y0 = 42 + vn.nameLines.length * 19;
      g.appendChild(S('text', { class: 'summary', x: 16, y: y0 + 1, text: vn.stack }));
      g.appendChild(S('text', { class: 'summary', x: 16, y: y0 + 17, text: vn.countsLine }));
      const ic = S('g', { class: 'icon', transform: `translate(${ln.w - 26},12)`, style: 'color:#7aa2d6' }, [S('rect', { x: 0, y: 0, width: 14, height: 14, rx: 3 }), S('path', { d: 'M3,5 h8 M3,9 h8' })]);
      g.appendChild(ic);
      void s;
    } else {
      g.appendChild(S('text', { class: 'tag', x: 14, y: 19, text: vn.tag }));
      vn.nameLines.forEach((l, i) => g.appendChild(S('text', { class: 'name', x: 14, y: 37 + i * 16, text: l })));
      const y0 = 37 + (vn.nameLines.length - 1) * 16 + 4;
      vn.sumLines.forEach((l, i) => g.appendChild(S('text', { class: 'summary', x: 14, y: y0 + 14 + i * 14, text: l })));
      if (iconKind) { const ic = icon(iconKind, ln.w - 24, 9); if (ic) { ic.setAttribute('style', `color:${n.shared ? '#fb923c' : color}`); g.appendChild(ic); } }
      if (n.category === 'component' && n.entry) g.appendChild(S('circle', { cx: ln.w - 12, cy: 14, r: 3.5, fill: color, opacity: .9 }));
    }
    badge(g, ln, vn.type === 'service' ? (AL.state.model.findings || []).filter(f => f.service === vn.svc.id) : (n.findings || []));
    return g;
  }
  // counts of errors and warnings on the top-right corner (notes are not shown on the map):
  // logic findings in red/amber, security findings (kind: 'security', added by a host) in a purple badge beside them
  function badge(g, ln, fs) {
    const bad = fs.filter(f => f.severity !== 'info');
    const sec = bad.filter(f => f.kind === 'security'), logic = bad.filter(f => f.kind !== 'security');
    let right = ln.w - 2;
    for (const [list, cls, icon] of [[logic, '', ''], [sec, ' security', '🛡 ']]) {
      if (!list.length) continue;
      const sev = list.some(f => f.severity === 'error') ? 'error' : 'warn';
      const txt = icon + list.length;
      const w = Math.max(18, 8 + String(list.length).length * 7 + (icon ? 14 : 0));
      const b = S('g', { class: `fbadge sev-${sev}${cls}`, transform: `translate(${right - w / 2},-7)` }, [
        S('title', { text: list.map(f => `${f.severity === 'error' ? '⛔' : '⚠'} ${f.method ? f.method + '(): ' : ''}${f.title}`).slice(0, 12).join('\n') }),
        S('rect', { x: -w / 2, y: -9, width: w, height: 18, rx: 9 }),
        S('text', { x: 0, y: 4, text: txt })
      ]);
      g.appendChild(b);
      right -= w + 4;
    }
  }

  function drawContainer(lc) {
    const c = lc.c;
    const g = S('g', { class: `container ${c.type}`, 'data-id': lc.id });
    g.appendChild(S('rect', { class: 'cbox', x: lc.x, y: lc.y, width: lc.w, height: lc.h, rx: c.type === 'service' ? 16 : 11 }));
    if (c.type === 'service') {
      const s = c.svc;
      const maxChars = Math.max(10, Math.floor((lc.w - 40) / 8.6));
      g.appendChild(S('text', { class: 'ctitle', x: lc.x + 20, y: lc.y + 31, text: AL.short(s.name, maxChars) }));
      const sub = (s.stack || []).join(' · ');
      g.appendChild(S('text', { class: 'csub', x: lc.x + 20, y: lc.y + 51, text: AL.short(sub, Math.floor((lc.w - 40) / 6.1)) }));
    } else {
      const maxChars = Math.max(8, Math.floor((lc.w - 28) / 7.2));
      g.appendChild(S('text', { class: 'ctitle', x: lc.x + 14, y: lc.y + 25, text: AL.short(c.group.label || c.group.name, maxChars) }));
    }
    return g;
  }

  function drawEdge(le) {
    const ve = le.ve;
    const g = S('g', { class: `edge t-${ve.type}${ve.async ? ' async' : ''}${ve.cross ? ' cross' : ''}`, 'data-id': le.id });
    const d = AL.graph.pathD(le.points);
    le.d = d;
    g.appendChild(S('path', { class: 'hit', d }));
    g.appendChild(S('path', { class: 'line', d, 'marker-end': `url(#arrow-${ve.type})` }));
    return g;
  }

  function drawLabel(le) {
    if (!le.label || !le.label.text) return null;
    const L = le.label;
    const g = S('g', { class: 'edge elabel-g', 'data-for': le.id });
    g.appendChild(S('rect', { class: 'elabel-bg', x: L.x - 1, y: L.y, width: L.w, height: L.h, rx: 3 }));
    g.appendChild(S('text', { class: 'elabel', x: L.x + 4, y: L.y + 11, text: L.text }));
    return g;
  }

  // ---------- draw ----------
  R.draw = function (layout) {
    R.layout = layout;
    AL.$('#canvas').classList.toggle('hide-badges', AL.state.toggles.findings === false);
    const scene = AL.$('#scene');
    scene.innerHTML = '';
    R.clearParticles();
    R.nodeEls.clear(); R.edgeEls.clear(); R.contEls.clear(); R.labelEls = new Map();
    const lc = S('g', { class: 'layer-containers' }), le = S('g', { class: 'layer-edges' }), ll = S('g', { class: 'layer-labels' }), lnod = S('g', { class: 'layer-nodes' });
    const conts = Array.from(layout.containers.values()).sort((a, b) => (a.c.type === 'service' ? 0 : 1) - (b.c.type === 'service' ? 0 : 1));
    for (const c of conts) { const e = drawContainer(c); R.contEls.set(c.id, e); lc.appendChild(e); }
    for (const e of layout.edges.values()) {
      const el = drawEdge(e); R.edgeEls.set(e.id, el); le.appendChild(el);
      const lab = drawLabel(e); if (lab) { R.labelEls.set(e.id, lab); ll.appendChild(lab); }
    }
    for (const n of layout.nodes.values()) { const el = drawNode(n); R.nodeEls.set(n.id, el); lnod.appendChild(el); }
    scene.append(lc, le, lnod, ll);
    R.applyCallsToggle();
  };

  // Calls toggle hides component→component call edges, except the ones currently forced visible.
  R.forced = new Set();
  R.applyCallsToggle = function () {
    const show = AL.state.toggles.calls;
    for (const [id, el] of R.edgeEls) {
      const le = R.layout.edges.get(id);
      const hide = le.ve.type === 'call' && !show && !R.forced.has(id);
      el.classList.toggle('hidden', hide);
      const lab = R.labelEls.get(id); if (lab) lab.classList.toggle('hidden', hide);
    }
  };

  // ---------- highlight ----------
  // st: { mode: 'none'|'focus', lit:Set, litEdges:Set, cur:Set, curEdges:Set, trail:Set, trailEdges:Set, sel:id, selEdge:id }
  R.setHighlight = function (st) {
    st = st || { mode: 'none' };
    const focus = st.mode === 'focus';
    const has = (s, id) => !!(s && s.has(id));
    for (const [id, el] of R.nodeEls) {
      const lit = has(st.lit, id) || has(st.cur, id);
      const trail = !lit && has(st.trail, id);
      el.classList.toggle('faded', focus && !lit && !trail);
      el.classList.toggle('trail-node', focus && trail);
      el.classList.toggle('current', has(st.cur, id));
      el.classList.toggle('selected', st.sel === id);
    }
    for (const [id, el] of R.edgeEls) {
      const lit = has(st.litEdges, id) || has(st.curEdges, id);
      const trail = !lit && has(st.trailEdges, id);
      el.classList.toggle('faded', focus && !lit && !trail);
      el.classList.toggle('trail', focus && trail);
      el.classList.toggle('current', has(st.curEdges, id));
      el.classList.toggle('sel', st.selEdge === id || has(st.curEdges, id));
      const lab = R.labelEls.get(id); if (lab) lab.classList.toggle('faded', focus && !lit && !trail);
      if (has(st.curEdges, id)) el.style.color = AL.TYPES[R.layout.edges.get(id).ve.type].color; else el.style.color = '';
    }
    R.forced = new Set([...(st.litEdges || []), ...(st.curEdges || []), ...(st.trailEdges || [])]);
    R.applyCallsToggle();
    for (const [id, el] of R.contEls) el.classList.toggle('selected', st.sel === id);
  };

  // ---------- particles ----------
  R.clearParticles = function () { AL.$('#particles').innerHTML = ''; R.animated.clear(); };

  function mover(shape, o) {
    shape.setAttribute('opacity', '0');
    const am = S('animateMotion', { dur: o.dur + 's', begin: o.begin.toFixed(3) + 's', repeatCount: 'indefinite', path: o.d, calcMode: 'linear', keyPoints: o.kp || '0;1', keyTimes: o.kt || '0;1', fill: 'freeze' });
    if (o.rotate) am.setAttribute('rotate', o.rotate);
    shape.appendChild(am);
    shape.appendChild(S('animate', { attributeName: 'opacity', dur: o.dur + 's', begin: o.begin.toFixed(3) + 's', repeatCount: 'indefinite', values: o.op || '1;1', keyTimes: o.opT || '0;1', calcMode: 'linear' }));
    return shape;
  }
  const envelope = (w, h, cls) => S('g', { class: 'particle ' + cls }, [S('rect', { x: -w / 2, y: -h / 2, width: w, height: h, rx: 1.2 }), S('path', { d: `M${-w / 2},${-h / 2} L0,${h / 8} L${w / 2},${-h / 2}`, fill: 'none', stroke: 'rgba(0,0,0,.45)', 'stroke-width': .9 })]);

  function particles(type, d, end, t0) {
    const g = S('g', { class: 'pgroup' });
    const T = AL.TYPES[type] || AL.TYPES.call;
    const dur = T.dur;
    switch (type) {
      case 'http':
        g.appendChild(mover(S('circle', { class: 'particle p-http', r: 4.2 }), { d, dur, begin: t0, kp: '0;1;1', kt: '0;0.42;1', op: '1;1;0;0', opT: '0;0.42;0.43;1' }));
        g.appendChild(mover(S('circle', { class: 'particle p-http-resp', r: 3.3 }), { d, dur, begin: t0, kp: '1;1;0;0', kt: '0;0.5;0.92;1', op: '0;0;1;1;0;0', opT: '0;0.49;0.5;0.92;0.93;1' }));
        break;
      case 'rpc':
        g.appendChild(mover(S('rect', { class: 'particle p-rpc', x: -3.2, y: -3.2, width: 6.4, height: 6.4, transform: 'rotate(45)' }), { d, dur, begin: t0, kp: '0;1;0', kt: '0;0.5;1' }));
        break;
      case 'msg':
        for (const off of [0, dur / 2]) g.appendChild(mover(envelope(12, 8.5, 'p-msg'), { d, dur, begin: t0 + off, op: '0;1;1;0', opT: '0;0.04;0.94;1' }));
        break;
      case 'sql': {
        g.appendChild(mover(S('circle', { class: 'particle p-sql', r: 3.8 }), { d, dur, begin: t0, kp: '0;1;1', kt: '0;0.38;1', op: '1;1;0;0', opT: '0;0.38;0.39;1' }));
        const rows = S('g', { class: 'particle p-sql-rows' }, [0, 1, 2].map(i => S('rect', { x: -4.5, y: -5 + i * 3.4, width: 9, height: 2.4, rx: .6 })));
        g.appendChild(mover(rows, { d, dur, begin: t0, kp: '1;1;0;0', kt: '0;0.48;0.9;1', op: '0;0;1;1;0;0', opT: '0;0.47;0.48;0.9;0.91;1' }));
        break;
      }
      case 'call':
        g.appendChild(mover(S('circle', { class: 'particle p-call', r: 3.2 }), { d, dur, begin: t0, op: '0;1;1;0', opT: '0;0.06;0.92;1' }));
        break;
      case 'schedule':
        for (const off of [0, 1, 2]) g.appendChild(mover(S('rect', { class: 'particle p-schedule', x: -1.2, y: -5, width: 2.4, height: 10, rx: 1 }), { d, dur, begin: t0 + off, rotate: 'auto', op: '0;1;1;0', opT: '0;0.05;0.9;1' }));
        break;
      case 'auth': {
        const tok = S('g', { class: 'particle p-auth' }, [S('circle', { cx: -2.5, cy: 0, r: 3.4 }), S('rect', { x: 0, y: -1.2, width: 7, height: 2.4, rx: .8 }), S('rect', { x: 4.2, y: 0, width: 1.6, height: 3.2 })]);
        g.appendChild(mover(tok, { d, dur, begin: t0, kp: '0;1;0', kt: '0;0.5;1' }));
        break;
      }
      case 'mail': {
        g.appendChild(mover(envelope(15, 10.5, 'p-mail'), { d, dur, begin: t0, kp: '0;1;1', kt: '0;0.78;1', op: '0;1;1;0;0', opT: '0;0.04;0.78;0.79;1' }));
        for (const [a, b] of [[0.78, 1], [0.86, 1]]) {
          const ring = S('circle', { class: 'ring', cx: end.x, cy: end.y, r: 2, opacity: 0 });
          ring.appendChild(S('animate', { attributeName: 'r', dur: dur + 's', begin: t0.toFixed(3) + 's', repeatCount: 'indefinite', values: '2;2;18', keyTimes: `0;${a};${b}` }));
          ring.appendChild(S('animate', { attributeName: 'opacity', dur: dur + 's', begin: t0.toFixed(3) + 's', repeatCount: 'indefinite', values: '0;0;0.95;0', keyTimes: `0;${a};${a + 0.01};${b}` }));
          g.appendChild(ring);
        }
        break;
      }
      default:
        g.appendChild(mover(S('circle', { class: 'particle p-call', r: 3 }), { d, dur, begin: t0 }));
    }
    return g;
  }

  // Animates exactly the given edge ids (adds missing, removes the rest). Particles start at the sender.
  R.animate = function (ids) {
    const want = new Set(ids || []);
    for (const [id, g] of R.animated) if (!want.has(id)) { g.remove(); R.animated.delete(id); }
    const svg = AL.$('#canvas');
    const t0 = svg.getCurrentTime ? svg.getCurrentTime() : 0;
    const box = AL.$('#particles');
    for (const id of want) {
      if (R.animated.has(id)) continue;
      const le = R.layout && R.layout.edges.get(id);
      if (!le || !le.points.length) continue;
      const g = particles(le.ve.type, le.d, le.points[le.points.length - 1], t0 + 0.02);
      g.setAttribute('data-for', id);
      box.appendChild(g);
      R.animated.set(id, g);
    }
  };
  // restart particles of these edges (so they start again at the sender)
  R.restart = function (ids) { for (const id of ids) { const g = R.animated.get(id); if (g) { g.remove(); R.animated.delete(id); } } R.animate([...R.animated.keys(), ...ids]); };

  R.visibleEdgeIds = function () {
    return Array.from(R.edgeEls.entries()).filter(([, el]) => !el.classList.contains('hidden')).map(([id]) => id);
  };

  // ---------- geometry helpers ----------
  R.boxOf = function (ids) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const id of ids) {
      const n = R.layout.nodes.get(id) || R.layout.containers.get(id);
      if (n) { x1 = Math.min(x1, n.x); y1 = Math.min(y1, n.y); x2 = Math.max(x2, n.x + n.w); y2 = Math.max(y2, n.y + n.h); continue; }
      const e = R.layout.edges.get(id);
      if (e) for (const p of e.points) { x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x); y2 = Math.max(y2, p.y); }
    }
    if (!isFinite(x1)) return null;
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  };
})(window.AL);
