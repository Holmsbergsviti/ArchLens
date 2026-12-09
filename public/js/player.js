'use strict';
// Flow player: steps through a flow with camera moves, a lit trail and per-type animations.
(function (AL) {
  const P = AL.player = { flow: null, idx: -1, playing: false, done: false, timer: null };

  const stepDur = s => AL.clamp((AL.TYPES[s.type] || AL.TYPES.call).dur, 2.6, 5.2) * 1000;

  // visual edge id for a step (or null when both ends collapse into one node)
  P.edgeFor = function (s) {
    const L = AL.render.layout; if (!L) return null;
    const a = AL.graph.vis(s.from), b = AL.graph.vis(s.to);
    if (!a || !b || a === b) return null;
    const id = `${a}->${b}:${s.type}`;
    if (L.edges.has(id)) return id;
    for (const [eid, le] of L.edges) if (le.ve.links.some(l => l.id === s.link)) return eid;
    for (const [eid, le] of L.edges) if (le.ve.from === a && le.ve.to === b) return eid;
    return null;
  };
  P.nodesFor = function (s) { return [AL.graph.vis(s.from), AL.graph.vis(s.to)].filter(id => id && AL.render.layout.nodes.has(id)); };

  P.flowParts = function (f) {
    const nodes = new Set(), edges = new Set();
    if (f.trigger) { const v = AL.graph.vis(f.trigger); if (v) nodes.add(v); }
    if (f.entry) { const v = AL.graph.vis(f.entry); if (v) nodes.add(v); }
    for (const s of f.steps) { P.nodesFor(s).forEach(n => nodes.add(n)); const e = P.edgeFor(s); if (e) edges.add(e); }
    for (const n of Array.from(nodes)) if (!AL.render.layout.nodes.has(n)) nodes.delete(n);
    return { nodes, edges };
  };

  function ui() {
    const bar = AL.$('#player');
    bar.classList.toggle('hidden', !P.flow);
    if (AL.app && AL.app.syncPlayHint) AL.app.syncPlayHint();
    if (!P.flow) return;
    const n = P.flow.steps.length;
    AL.$('#pl-status').textContent = `Step ${Math.max(0, P.idx + 1)} / ${n}`;
    const s = P.idx >= 0 ? P.flow.steps[P.idx] : null;
    AL.$('#pl-text').textContent = s ? (s.text || s.type) : P.flow.name;
    AL.$('#pl-text').title = AL.$('#pl-text').textContent;
    AL.$('#pl-play').textContent = P.playing ? 'Pause' : P.done ? 'Replay' : P.idx >= 0 ? 'Resume' : 'Play';
    AL.$('#pl-prev').disabled = P.idx <= 0;
    AL.$('#pl-next').disabled = P.idx >= n - 1;
    AL.$('#pl-play').disabled = !n;
    AL.details.updateSteps();
  }

  P.load = function (f) {
    clearTimeout(P.timer);
    P.flow = f; P.idx = -1; P.playing = false; P.done = false;
    ui();
  };
  P.unload = function () { clearTimeout(P.timer); P.flow = null; P.idx = -1; P.playing = false; P.done = false; ui(); };

  // whole flow lit, nothing current (idle state)
  P.showWhole = function () {
    const { nodes, edges } = P.flowParts(P.flow);
    AL.render.setHighlight({ mode: 'focus', lit: nodes, litEdges: edges });
    AL.app.animateEdges(edges);
  };
  P.focusFlow = function () {
    if (!P.flow) return;
    const { nodes, edges } = P.flowParts(P.flow);
    AL.camera.focus(AL.render.boxOf([...nodes, ...edges]), { maxK: 1.3, pad: 60 });
  };

  P.showStep = function (i, opts) {
    opts = opts || {};
    const f = P.flow; if (!f || !f.steps.length) return;
    P.idx = AL.clamp(i, 0, f.steps.length - 1);
    const cur = f.steps[P.idx];
    const curNodes = new Set(P.nodesFor(cur));
    const ce = P.edgeFor(cur);
    const curEdges = new Set(ce ? [ce] : []);
    const trail = new Set(), trailEdges = new Set();
    for (let k = 0; k < P.idx; k++) {
      const s = f.steps[k];
      P.nodesFor(s).forEach(n => { if (!curNodes.has(n)) trail.add(n); });
      const e = P.edgeFor(s); if (e && !curEdges.has(e)) trailEdges.add(e);
    }
    if (f.trigger) { const v = AL.graph.vis(f.trigger); if (v && !curNodes.has(v) && P.idx > 0) trail.add(v); }
    AL.render.setHighlight({ mode: 'focus', cur: curNodes, curEdges, trail, trailEdges });
    AL.app.animateEdges(new Set([...curEdges, ...trailEdges]));
    if (ce) AL.render.restart([ce]);
    if (!opts.noCamera) {
      const box = AL.render.boxOf([...curNodes, ...curEdges]);
      if (box) AL.camera.focus(box, { maxK: 1.3, pad: 90, dur: 650 });
    }
    ui();
  };

  function schedule() {
    clearTimeout(P.timer);
    if (!P.playing) return;
    const s = P.flow.steps[P.idx];
    P.timer = setTimeout(() => {
      if (!P.playing) return;
      if (P.idx < P.flow.steps.length - 1) { P.showStep(P.idx + 1); schedule(); }
      else finish();
    }, stepDur(s));
  }

  function finish() {
    P.playing = false; P.done = true;
    clearTimeout(P.timer);
    // keep the last step bright and the trail dimmed, zoom out to the whole flow
    P.showStep(P.flow.steps.length - 1, { noCamera: true });
    P.done = true;
    P.focusFlow();
    ui();
  }

  P.play = function (restart) {
    if (!P.flow) { const sel = AL.state.sel; if (sel && sel.type === 'flow') P.load(AL.idx.flows.get(sel.id)); else return; }
    if (!P.flow.steps.length) { AL.toast('This flow has no steps to play'); return; }
    if (restart || P.done || P.idx < 0) { P.done = false; P.playing = true; P.showStep(0); }
    else { P.playing = true; P.showStep(P.idx); }
    schedule();
    ui();
  };
  P.pause = function () { P.playing = false; clearTimeout(P.timer); ui(); };
  P.toggle = function () { if (!P.flow) return P.play(); P.playing ? P.pause() : P.play(); };
  P.stop = function () {
    clearTimeout(P.timer);
    const was = P.playing || P.idx >= 0;
    P.playing = false; P.done = false; P.idx = -1;
    if (P.flow) { P.showWhole(); ui(); }
    return was;
  };
  P.next = function () { if (!P.flow) return; P.pause(); P.done = false; P.showStep(P.idx + 1); ui(); };
  P.prev = function () { if (!P.flow) return; P.pause(); P.done = false; P.showStep(Math.max(0, P.idx - 1)); ui(); };
  P.jump = function (i) {
    if (!P.flow) return;
    P.done = false;
    P.showStep(i);
    if (P.playing) schedule();
  };
  P.isActive = () => !!P.flow && (P.playing || P.idx >= 0);

  P.init = function () {
    AL.$('#pl-play').addEventListener('click', () => P.toggle());
    AL.$('#pl-next').addEventListener('click', () => P.next());
    AL.$('#pl-prev').addEventListener('click', () => P.prev());
    AL.$('#pl-stop').addEventListener('click', () => { P.stop(); P.focusFlow(); });
  };
})(window.AL);
