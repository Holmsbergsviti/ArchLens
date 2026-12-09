'use strict';
// Application state, header, canvas interaction, hotkeys, legend, help, full screen, export and loading.
(function (AL) {
  // captured before anything changes the DOM: used for the offline HTML export of an offline viewer
  AL.initialHTML = '<!doctype html>\n' + document.documentElement.outerHTML;

  const A = AL.app = {};
  AL.state = {
    model: null, level: 3, expanded: null, sel: null, source: null,
    toggles: Object.assign({ calls: true, unused: true, labels: false, findings: true }, AL.store.get('toggles', {}))
  };
  let layoutSeq = 0;

  // ---------- loading ----------
  // Loading overlay with a progress bar, elapsed time, current step and a Cancel button.
  const L = AL.loader = { job: null, timer: null, t0: 0, lastKey: '', lastChange: 0, onCancel: null };
  const PHASES = { start: 'Starting', discover: 'Looking for projects', scan: 'Scanning folders', config: 'Reading configuration', parse: 'Reading source files', link: 'Finding entry points and calls', flows: 'Building components and flows', merge: 'Connecting services', cache: 'Using the earlier analysis', layout: 'Laying out the map', draw: 'Drawing' };
  const fmtTime = ms => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const leftCut = (s, n) => { s = String(s || ''); return s.length > n ? '…' + s.slice(s.length - n + 1) : s; };
  L.show = function (title, onCancel) {
    L.t0 = Date.now(); L.lastKey = ''; L.lastChange = Date.now(); L.onCancel = onCancel || null;
    AL.$('#loading').classList.remove('hidden');
    AL.$('#loading-text').textContent = title;
    AL.$('#load-cancel').classList.toggle('hidden', !onCancel);
    AL.$('#load-hint').classList.add('hidden');
    L.update({ phase: 'start', percent: null });
    clearInterval(L.tick);
    L.tick = setInterval(() => { AL.$('#load-time').textContent = fmtTime(Date.now() - L.t0); L.checkStall(); }, 500);
    AL.$('#load-time').textContent = '0:00';
  };
  L.update = function (p) {
    const bar = AL.$('#load-bar');
    const pct = p.percent == null ? null : AL.clamp(p.percent, 0, 100);
    bar.classList.toggle('indeterminate', pct == null);
    if (pct != null) bar.style.width = pct + '%';
    AL.$('#load-pct').textContent = pct == null ? '' : `${Math.floor(pct)}%`;
    let phase = p.message || PHASES[p.phase] || p.phase || '';
    if (p.serviceCount > 1 && p.service) phase += ` · ${p.service} (${p.serviceIndex + 1} of ${p.serviceCount})`;
    if (p.phase === 'parse' && p.total) phase += ` · ${p.done} of ${p.total}`;
    else if (p.phase === 'scan' && p.dirs) phase += ` · ${p.dirs} folders, ${p.files || 0} files`;
    else if (p.phase === 'discover' && p.found != null) phase += ` · ${p.found} found`;
    AL.$('#load-phase').textContent = phase;
    AL.$('#load-detail').textContent = leftCut(p.detail || '', 78);
    AL.$('#load-detail').title = p.detail || '';
    const key = `${p.phase}|${p.detail}|${p.done}|${p.dirs}|${p.service}`;
    if (key !== L.lastKey) { L.lastKey = key; L.lastChange = Date.now(); L.last = p; AL.$('#load-hint').classList.add('hidden'); }
  };
  L.checkStall = function () {
    const hint = AL.$('#load-hint'), p = L.last || {};
    const still = Date.now() - L.lastChange, total = Date.now() - L.t0;
    let text = '';
    if (still > 15000 && (p.phase === 'parse' || p.phase === 'scan' || p.phase === 'discover')) text = `No progress for ${Math.round(still / 1000)} s while reading “${leftCut(p.detail, 60)}”. If this folder is in iCloud Drive (Documents or Desktop on a Mac), files that are only in the cloud are downloaded first, which can be slow. A very large folder can also take a while: open a single project folder for a faster map.`;
    else if (still > 15000 && p.phase === 'layout') text = 'The map is large, so laying it out takes a while. Next time, try level 1 or 2 for a lighter view.';
    else if (total > 60000 && (p.phase === 'scan' || p.phase === 'discover')) text = 'This folder is very large. Open a single project folder (or a folder with a few services) for a faster map.';
    hint.textContent = text;
    hint.classList.toggle('hidden', !text);
  };
  L.hide = function () { clearInterval(L.tick); clearInterval(L.poll); L.poll = null; L.job = null; L.last = null; AL.$('#loading').classList.add('hidden'); };
  // polls the server for the progress of an analysis job
  L.watch = function (job) {
    L.job = job;
    clearInterval(L.poll);
    L.poll = setInterval(async () => {
      if (L.job !== job) return;
      try { const p = await AL.api(`/api/progress?job=${encodeURIComponent(job)}`); if (L.job === job && p.known && !p.done) L.update(p); } catch (e) { /* server busy */ }
    }, 300);
  };
  function loading(on, text) { if (on) L.show(text); else L.hide(); }
  const newJob = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  let loadSeq = 0;
  async function runAnalysis(title, url, src, force) {
    const seq = ++loadSeq;
    const job = newJob();
    let cancelled = false;
    L.show(title, () => { cancelled = true; loadSeq++; AL.api(`/api/cancel?job=${job}`).catch(() => {}); L.hide(); AL.toast('Analysis cancelled'); if (!AL.state.model) showEmpty(true); });
    L.watch(job);
    try {
      const m = await AL.api(`${url}&job=${job}`);
      if (cancelled || seq !== loadSeq) return;
      clearInterval(L.poll);
      AL.state.source = src;
      setUrl(src);
      await A.setModel(m, { keep: force });
    } catch (e) {
      if (cancelled || seq !== loadSeq) return;
      AL.toast(e.message, 'error'); if (!AL.state.model) showEmpty(true);
    }
    if (seq === loadSeq) L.hide();
  }
  function setUrl(src) {
    if (AL.offline || !src) return;
    const q = new URLSearchParams();
    if (src.kind === 'github') { q.set('github', src.repo); if (src.ref) q.set('ref', src.ref); }
    else if (src.kind === 'system') { q.set('system', '1'); src.paths.forEach(p => q.append('path', p)); if (src.name) q.set('name', src.name); }
    else q.set('path', src.path);
    history.replaceState(null, '', '?' + q.toString());
  }
  A.loadProject = function (p, force) {
    return runAnalysis(`Analysing ${p.split(/[\\/]/).filter(Boolean).pop() || p}`, `/api/analyze?path=${encodeURIComponent(p)}${force ? '&force=1' : ''}`, { kind: 'project', path: p }, force);
  };
  A.loadSystem = function (paths, name, force) {
    const q = new URLSearchParams(); paths.forEach(p => q.append('path', p)); if (name) q.set('name', name); if (force) q.set('force', '1');
    const title = paths.length === 1 ? `Analysing ${paths[0].split(/[\\/]/).filter(Boolean).pop()}` : `Analysing ${AL.plural(paths.length, 'service')}`;
    return runAnalysis(title, `/api/system?${q}`, { kind: 'system', paths, name }, force);
  };
  A.loadGithub = function (repo, ref, force) {
    const q = new URLSearchParams({ repo }); if (ref) q.set('ref', ref); if (force) q.set('force', '1');
    return runAnalysis(`Scanning ${repo}${ref ? ' @ ' + ref : ''}`, `/api/github/analyze?${q}`, { kind: 'github', repo, ref: ref || null }, force);
  };
  A.reanalyse = function () {
    const s = AL.state.source;
    if (AL.offline || !s) { AL.toast(AL.offline ? 'Re-analysing needs the ArchLens server' : 'Open a folder first'); return; }
    if (s.kind === 'github') A.loadGithub(s.repo, s.ref, true);
    else s.kind === 'system' ? A.loadSystem(s.paths, s.name, true) : A.loadProject(s.path, true);
  };
  function showEmpty(on) { AL.$('#empty').classList.toggle('hidden', !on); }

  // node.findings is rebuilt from the flat model.findings, so a host can add findings
  // (for example security findings with kind: 'security') or drop some, by editing one list.
  const SEV_RANK = { error: 0, warn: 1, info: 2 };
  function syncFindings(m) {
    if (!Array.isArray(m.findings)) return;
    const byId = new Map(m.nodes.map(n => [n.id, n]));
    for (const n of m.nodes) delete n.findings;
    m.findings.forEach((f, i) => {
      if (!f.id) f.id = `f${i + 1}`;
      const n = f.node && byId.get(f.node);
      if (!n) return;
      if (!f.service) f.service = n.service;
      if (!f.component && n.category === 'component') f.component = n.label;
      (n.findings || (n.findings = [])).push(f);
    });
    for (const n of m.nodes) if (n.findings) n.findings.sort((a, b) => (SEV_RANK[a.severity] - SEV_RANK[b.severity]) || ((a.line || 0) - (b.line || 0)));
  }

  A.setModel = async function (m, opts) {
    opts = opts || {};
    syncFindings(m);
    const prev = AL.state;
    const keep = opts.keep && prev.model && prev.model.meta.mode === m.meta.mode;
    AL.state.model = m;
    AL.idx = AL.graph.index(m);
    if (!keep) { AL.state.level = m.meta.mode === 'system' ? 1 : (m.nodes.filter(n => n.category === 'component').length > 150 ? 2 : 3); AL.state.expanded = null; AL.state.sel = null; }
    else if (AL.state.sel && !selExists(AL.state.sel)) AL.state.sel = null;
    AL.player.unload();
    if (AL.state.sel && AL.state.sel.type === 'flow') AL.player.load(AL.idx.flows.get(AL.state.sel.id));
    showEmpty(false);
    header();
    AL.sidebar.render();
    AL.details.render();
    await A.relayout({ fit: !keep });
    if (keep && !opts.quiet) AL.toast('Re-analysed');
  };
  function selExists(sel) {
    if (sel.type === 'flow') return AL.idx.flows.has(sel.id);
    if (sel.type === 'service') return AL.idx.services.has(sel.id);
    if (sel.type === 'node') return AL.idx.nodes.has(sel.id) || sel.id.startsWith('svc:');
    return false;
  }

  function header() {
    const m = AL.state.model;
    AL.$('#model-name').textContent = m ? m.meta.name : 'No project loaded';
    AL.$('#model-name').title = m ? (m.meta.root || (m.meta.roots || []).join('\n')) : '';
    let stack = '';
    if (m) {
      if (m.meta.mode === 'system') stack = `${AL.plural(m.services.length, 'service')} · ${AL.uniq(m.services.flatMap(s => (s.stack || []).slice(0, 2))).slice(0, 5).join(' · ')}`;
      else stack = (m.services[0].stack || []).join(' · ');
    }
    AL.$('#model-stack').textContent = stack;
    document.title = m ? `${m.meta.name} — ArchLens` : 'ArchLens';
    AL.$('#app').classList.toggle('no-model', !m);
    AL.$$('.level, .toggle, #btn-export, #btn-reanalyse').forEach(b => { b.disabled = !m; });
    const fb = AL.$('#btn-findings');
    const fs = (m && m.findings) || [];
    fb.classList.toggle('hidden', !m);
    if (m) {
      const errs = fs.filter(f => f.severity === 'error').length, warns = fs.filter(f => f.severity === 'warn').length;
      fb.className = `hbtn findings-btn${errs ? ' sev-error' : warns ? ' sev-warn' : fs.length ? ' sev-info' : ' sev-none'}`;
      fb.innerHTML = '';
      fb.append(AL.el('span', { class: 'fb-ico', text: fs.length ? '⚠' : '✓' }), AL.el('span', { class: 'fb-n', text: String(fs.length) }), AL.el('span', { class: 'hl', text: fs.length === 1 ? ' finding' : ' findings' }));
      fb.title = fs.length ? `${AL.plural(errs, 'error')}, ${AL.plural(warns, 'warning')}, ${AL.plural(fs.length - errs - warns, 'note')} from the logic checks. Click to list them.` : 'The logic checks found nothing suspicious';
    }
    A.syncPlayHint();
    AL.$$('.level').forEach(b => b.classList.toggle('active', +b.dataset.level === AL.state.level));
    AL.$$('.toggle').forEach(b => b.classList.toggle('active', !!AL.state.toggles[b.dataset.toggle]));
    const bc = AL.$('#breadcrumb');
    const exp = m && AL.state.level === 1 && AL.state.expanded;
    bc.classList.toggle('hidden', !exp);
    if (exp) {
      const s = AL.idx.services.get(AL.state.expanded);
      bc.innerHTML = '';
      bc.append(AL.el('a', { text: m.meta.mode === 'system' ? m.meta.name : 'Landscape', onclick: () => A.collapse() }), ' › ', AL.el('b', { text: s ? s.name : '' }), AL.el('span', { style: 'color:var(--dim);margin-left:8px', text: 'Esc to go back' }));
    }
  }

  // the "Play a flow" button shows while a project with flows is open and nothing is playing
  A.syncPlayHint = function () {
    const m = AL.state.model;
    AL.$('#btn-play-hint').classList.toggle('hidden', !m || !m.flows.length || !!AL.player.flow);
  };

  // ---------- layout ----------
  A.relayout = async function (opts) {
    opts = opts || {};
    const m = AL.state.model; if (!m) return;
    const seq = ++layoutSeq;
    const view = AL.graph.build();
    const loaderOpen = !AL.$('#loading').classList.contains('hidden');
    const what = `${AL.plural(view.vnodes.size, 'box', 'boxes')} and ${AL.plural(view.vedges.size, 'arrow')}`;
    const cancelLayout = () => { layoutSeq++; AL.graph.resetElk(); L.hide(); AL.toast('Layout cancelled. Press 1 or 2 for a lighter view.'); };
    let ownLoader = false;
    const showTimer = loaderOpen ? null : setTimeout(() => { ownLoader = true; L.show('Laying out the map', cancelLayout); L.update({ phase: 'layout', percent: null, detail: what }); }, 400);
    if (loaderOpen) { L.onCancel = cancelLayout; AL.$('#load-cancel').classList.remove('hidden'); L.update({ phase: 'layout', percent: null, detail: what }); }
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    let layout;
    try { layout = await AL.graph.layout(view); }
    catch (e) { clearTimeout(showTimer); if (seq === layoutSeq) { console.error(e); AL.toast('Layout failed: ' + e.message, 'error'); if (ownLoader) L.hide(); } return; }
    clearTimeout(showTimer);
    if (seq !== layoutSeq) return;
    if (loaderOpen || ownLoader) { L.update({ phase: 'draw', percent: 100, detail: what }); await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0))); }
    AL.render.draw(layout);
    if (ownLoader) L.hide();
    header();
    const P = AL.player;
    // selection may point to something no longer drawn
    if (AL.state.sel && AL.state.sel.type === 'edge' && !layout.edges.has(AL.state.sel.id)) { AL.state.sel = null; AL.details.render(); }
    if (P.flow && P.idx >= 0) { AL.camera.fit(false); P.showStep(P.idx); }
    else { if (opts.fit) AL.camera.fit(false); else AL.camera.updateMinimap(); A.refreshHighlight(); }
    if (opts.after) opts.after();
  };

  A.animateEdges = function (ids) {
    const want = Array.from(ids || []).filter(id => { const el = AL.render.edgeEls.get(id); return el && !el.classList.contains('hidden'); });
    AL.render.animate(want);
  };

  // computes lit / faded state from the selection (or the player)
  A.refreshHighlight = function () {
    const R = AL.render; if (!R.layout) return;
    const P = AL.player, sel = AL.state.sel;
    if (P.flow && P.idx >= 0) return P.showStep(P.idx, { noCamera: true });
    if (P.flow) return P.showWhole();
    if (!sel) {
      R.setHighlight({ mode: 'none' });
      const vis = R.visibleEdgeIds();
      A.animateEdges(vis.length <= 120 ? vis : []);
      return;
    }
    const lit = new Set(), litEdges = new Set();
    let selId = null, selEdge = null;
    if (sel.type === 'node') {
      const v = AL.graph.vis(sel.id);
      if (v) {
        selId = v; lit.add(v);
        for (const [id, le] of R.layout.edges) if (le.ve.from === v || le.ve.to === v) { litEdges.add(id); lit.add(le.ve.from); lit.add(le.ve.to); }
      }
    } else if (sel.type === 'edge') {
      const le = R.layout.edges.get(sel.id);
      if (le) { selEdge = sel.id; litEdges.add(sel.id); lit.add(le.ve.from); lit.add(le.ve.to); }
    } else if (sel.type === 'service') {
      selId = 'svc:' + sel.id;
      for (const n of AL.state.model.nodes) if (n.service === sel.id) { const v = AL.graph.vis(n.id); if (v) lit.add(v); }
      lit.add(selId);
      for (const [id, le] of R.layout.edges) if (lit.has(le.ve.from) && lit.has(le.ve.to)) litEdges.add(id);
    }
    R.setHighlight({ mode: 'focus', lit, litEdges, sel: selId, selEdge });
    A.animateEdges(litEdges);
  };

  // ---------- selection ----------
  A.select = async function (sel, opts) {
    opts = opts || {};
    const st = AL.state;
    st.finding = opts.finding || null;
    // make sure the target is visible: expand a collapsed service / show unused
    if (sel && (sel.type === 'node' || sel.type === 'flow')) {
      let need = null;
      if (sel.type === 'node' && !sel.id.startsWith('svc:')) {
        const n = AL.idx.nodes.get(sel.id);
        if (n && n.category === 'component' && n.unused && !st.toggles.unused) { st.toggles.unused = true; AL.store.set('toggles', st.toggles); need = 'relayout'; }
        if (n && n.service && st.level === 1 && G().collapsed(n.service) && (n.category === 'component' || G().isSystem())) { st.expanded = n.service; need = 'relayout'; }
      } else if (sel.type === 'flow') {
        const f = AL.idx.flows.get(sel.id);
        if (f && f.kind !== 'e2e' && st.level === 1 && G().isSystem() && G().collapsed(f.service)) { st.expanded = f.service; need = 'relayout'; }
      }
      st.sel = sel;
      if (sel.type === 'flow') AL.player.load(AL.idx.flows.get(sel.id)); else AL.player.unload();
      if (need) await A.relayout();
    } else {
      st.sel = sel;
      AL.player.unload();
    }
    A.postToHost({ type: 'archlens:selected', node: sel && sel.type === 'node' ? sel.id : null });
    AL.sidebar.render();
    if (opts.from !== 'sidebar') AL.sidebar.reveal();
    AL.details.render();
    A.refreshHighlight();
    if (opts.center && sel) {
      if (sel.type === 'node') A.focusNode(sel.id);
      else if (sel.type === 'edge') A.focusEdge(sel.id);
      else if (sel.type === 'flow') AL.player.focusFlow();
      else if (sel.type === 'service') A.focusService(sel.id);
    }
    if (opts.play) AL.player.play(true);
  };
  const G = () => AL.graph;

  A.focusNode = function (id) {
    const v = id.startsWith('svc:') ? id : AL.graph.vis(id);
    const b = v && AL.render.boxOf([v]);
    if (!b) return;
    AL.camera.focus({ x: b.x - 160, y: b.y - 110, w: b.w + 320, h: b.h + 220 }, { maxK: 1.3, pad: 20 });
  };
  A.focusEdge = function (id) { const b = AL.render.boxOf([id]); if (b) AL.camera.focus(b, { maxK: 1.3, pad: 120 }); };
  A.focusService = function (svc) {
    const b = AL.render.boxOf(['svc:' + svc]);
    if (b) AL.camera.focus(b, { maxK: 1.3, pad: 50 }); else AL.camera.fit(true);
  };

  // ---------- levels / expansion ----------
  A.setLevel = async function (l) {
    if (!AL.state.model) return;
    AL.state.level = l; AL.state.expanded = null;
    header();
    await A.relayout({ fit: true });
  };
  A.toggleExpand = async function (svc) {
    const st = AL.state;
    if (!G().isSystem()) { if (st.level === 1) return A.setLevel(3); return; }
    if (st.level !== 1) { st.level = 1; st.expanded = svc; }
    else st.expanded = st.expanded === svc ? null : svc;
    await A.relayout({ after: () => st.expanded ? A.focusService(st.expanded) : AL.camera.fit(true) });
  };
  A.collapse = async function () {
    if (!AL.state.expanded) return false;
    AL.state.expanded = null;
    await A.relayout({ fit: true });
    return true;
  };

  A.setToggle = async function (name, val) {
    const st = AL.state;
    st.toggles[name] = val == null ? !st.toggles[name] : val;
    AL.store.set('toggles', st.toggles);
    header();
    if (!st.model) return;
    if (name === 'calls') { AL.render.applyCallsToggle(); A.refreshHighlight(); }
    else if (name === 'findings') AL.$('#canvas').classList.toggle('hide-badges', !st.toggles.findings);
    else await A.relayout({ fit: true });
    AL.toast(`${{ calls: 'Internal calls', unused: 'Unused components', labels: 'Edge labels', findings: 'Bug badges' }[name]}: ${st.toggles[name] ? 'shown' : 'hidden'}`, null, 1400);
  };

  // ---------- full screen ----------
  A.toggleFullscreen = function (on, opts = {}) {
    const app = AL.$('#app');
    // Embedded, full screen is the host's: it takes the frame to real full
    // screen and the panels stay, so nothing is hidden. Standalone, the
    // button hides the panels to give the map the window.
    if (AL.embed) {
      const v = on == null ? !A.hostFullscreen : on;
      A.hostFullscreen = v;
      if (!opts.fromHost) A.postToHost({ type: 'archlens:fullscreen', on: v });
      requestAnimationFrame(() => { AL.camera.updateMinimap(); });
      return v;
    }
    const v = on == null ? !app.classList.contains('fullscreen') : on;
    app.classList.toggle('fullscreen', v);
    AL.store.set('fullscreen', v);
    requestAnimationFrame(() => AL.camera.updateMinimap());
    return v;
  };
  A.isFullscreen = () => (AL.embed ? !!A.hostFullscreen : AL.$('#app').classList.contains('fullscreen'));

  // ---------- canvas events ----------
  function nodeTip(id) {
    if (id.startsWith('svc:')) {
      const s = AL.idx.services.get(id.slice(4));
      return `<b>${AL.esc(s.name)}</b>\n${AL.esc((s.stack || []).join(' · '))}\n${AL.esc(s.description || '')}\n<span class="tt-sub">${G().isSystem() ? 'Double-click to expand' : 'Double-click for details'}</span>`;
    }
    const n = AL.idx.nodes.get(id); if (!n) return '';
    const lines = [`<span class="tt-sub">${AL.esc(n.tag || n.kind)}</span>`, `<b>${AL.esc(n.name)}</b>`];
    if (n.summary) lines.push(AL.esc(n.summary));
    if (n.unused) lines.push('<span style="color:#fbbf24">Unused: not reachable from any entry point</span>');
    if (n.file) lines.push(`<span class="tt-sub">${AL.esc(n.file)}${n.line ? ':' + n.line : ''}</span>`);
    return lines.join('\n');
  }
  function edgeTip(id) {
    const le = AL.render.layout.edges.get(id); if (!le) return '';
    const ve = le.ve, t = AL.TYPES[ve.type] || { name: ve.type };
    const nm = x => { const n = AL.idx.nodes.get(x); return n ? n.label || n.name : (x.startsWith('svc:') ? x.slice(4) : x); };
    const lines = [`<span class="tt-sub">${AL.esc(t.name)}${ve.async ? ' · async' : ''}${ve.cross ? ' · cross-service' : ''}</span>`, `<b>${AL.esc(nm(ve.from))} → ${AL.esc(nm(ve.to))}</b>`];
    const calls = ve.links.flatMap(l => (l.calls || []).map(c => c.text)).filter(Boolean);
    AL.uniq(calls).slice(0, 6).forEach(c => lines.push(AL.esc(c)));
    if (calls.length > 6) lines.push(`… ${calls.length - 6} more`);
    if (ve.type === 'schedule') {
      for (const f of AL.state.model.flows) if (f.schedule && ve.links.some(l => l.to === f.entry)) lines.push(`<span class="tt-sub">${AL.esc(f.schedule.raw)}${f.schedule.framework ? ' (' + AL.esc(f.schedule.framework) + ')' : ''}</span>`);
    }
    return lines.join('\n');
  }

  function initCanvas() {
    const scene = AL.$('#scene'), svg = AL.$('#canvas');
    svg.addEventListener('click', ev => {
      if (AL.camera.justDragged) return;
      const node = ev.target.closest('.node'), edge = ev.target.closest('.edge'), title = ev.target.closest('.ctitle');
      if (node) { const id = node.dataset.id; A.select(id.startsWith('svc:') ? { type: 'service', id: id.slice(4) } : { type: 'node', id }); }
      else if (edge && edge.dataset.id) A.select({ type: 'edge', id: edge.dataset.id });
      else if (title) {
        const c = title.closest('.container'); const id = c.dataset.id;
        if (id.startsWith('svc:')) A.select({ type: 'service', id: id.slice(4) });
      } else if (AL.state.sel) A.select(null);
    });
    svg.addEventListener('dblclick', ev => {
      const node = ev.target.closest('.node'), title = ev.target.closest('.ctitle');
      if (node && node.dataset.id.startsWith('svc:')) A.toggleExpand(node.dataset.id.slice(4));
      else if (node) A.focusNode(node.dataset.id);
      else if (title) { const id = title.closest('.container').dataset.id; if (id.startsWith('svc:') && AL.state.level === 1) A.toggleExpand(id.slice(4)); }
    });
    let hoverEl = null;
    scene.addEventListener('mouseover', ev => {
      const t = ev.target.closest('.node') || ev.target.closest('.edge[data-id]');
      if (t === hoverEl) return;
      hoverEl = t;
      if (!t) { AL.tip.hide(); return; }
      const html = t.classList.contains('node') ? nodeTip(t.dataset.id) : edgeTip(t.dataset.id);
      if (html) AL.tip.show(html, ev);
    });
    scene.addEventListener('mousemove', ev => { if (hoverEl) AL.tip.move(ev); });
    scene.addEventListener('mouseleave', () => { hoverEl = null; AL.tip.hide(); });
  }

  // ---------- legend ----------
  function legend() {
    const box = AL.$('#legend');
    // collapsed by default when embedded and on small screens, where the open legend would cover the map
    const small = AL.embed || window.innerHeight < 820 || window.innerWidth < 1280;
    const pref = Object.assign({ orient: 'vertical', collapsed: small }, AL.store.get('legend', {}));
    const apply = () => {
      box.className = `legend ${pref.orient}${pref.collapsed ? ' collapsed' : ''}`;
      AL.store.set('legend', pref);
      orientBtn.textContent = pref.orient === 'vertical' ? '⇔' : '⇕';
      orientBtn.title = pref.orient === 'vertical' ? 'Show as a bar along the bottom' : 'Show as a panel on the left';
      orientBtn.classList.toggle('hidden', pref.collapsed);
      colBtn.textContent = pref.collapsed ? '▴' : '▾';
      colBtn.title = pref.collapsed ? 'Show what the colours and arrows mean' : 'Hide the legend';
      title.title = colBtn.title;
    };
    const orientBtn = AL.el('button', { onclick: () => { pref.orient = pref.orient === 'vertical' ? 'horizontal' : 'vertical'; apply(); } });
    const flip = () => { pref.collapsed = !pref.collapsed; apply(); };
    const colBtn = AL.el('button', { onclick: ev => { ev.stopPropagation(); flip(); } });
    const title = AL.el('span', { class: 'lg-title', text: 'Legend', onclick: flip });
    box.innerHTML = '';
    box.appendChild(AL.el('div', { class: 'legend-head' }, [title, AL.el('span', { class: 'grow' }), orientBtn, colBtn]));
    const rows = AL.el('div', { class: 'legend-rows' });
    for (const k of AL.TYPE_ORDER) {
      const t = AL.TYPES[k];
      const sv = AL.svg('svg', { viewBox: '0 0 38 10' }, [
        AL.svg('line', { x1: 1, y1: 5, x2: 31, y2: 5, stroke: t.color, 'stroke-width': 2, 'stroke-dasharray': t.dash || null, 'stroke-linecap': k === 'schedule' ? 'round' : null }),
        AL.svg('path', { d: 'M30,1 L37,5 L30,9 z', fill: t.color })
      ]);
      const row = AL.el('div', { class: 'legend-row' }, [sv, AL.el('span', { text: t.name })]);
      AL.tip.bind(row, () => `<b>${AL.esc(t.name)}</b>\nAnimation: ${AL.esc(t.anim)} (${t.dur}s)`);
      rows.appendChild(row);
    }
    box.appendChild(rows);
    const kinds = AL.el('div', { class: 'kinds' });
    for (const k of ['controller', 'listener', 'scheduler', 'startup', 'service', 'repository', 'client', 'sender']) kinds.appendChild(AL.el('span', {}, [AL.el('i', { style: `background:${AL.KINDS[k]}` }), AL.KIND_NAMES[k]]));
    kinds.appendChild(AL.el('span', {}, [AL.el('i', { style: 'background:none;border:2px solid #fb923c' }), 'Shared']));
    kinds.appendChild(AL.el('span', {}, [AL.el('i', { style: 'background:none;border:1.5px dashed #94a3b8' }), 'Unused']));
    box.appendChild(kinds);
    apply();
  }

  // ---------- help ----------
  const HOTKEYS = [
    ['1 2 3', 'Landscape / Components / Details'], ['/', 'Search'], ['[  ]', 'Previous / next flow'], ['Space', 'Play / pause the flow'],
    ['← →', 'Previous / next step'], ['F', 'Fit the map'], ['Z', 'Full screen'], ['+  −', 'Zoom in / out'],
    ['L', 'Edge labels'], ['B', 'Bug badges'], ['C', 'Internal calls'], ['D', 'Unused components'], ['O', 'Open folder'], ['R', 'Re-analyse'], ['?', 'Help'],
    ['Esc', 'Close help › exit full screen › stop playing › clear selection › back to the landscape']
  ];
  function help() {
    const b = AL.$('#help-body');
    const kb = s => s.split(/\s+/).filter(Boolean).map(k => `<kbd>${AL.esc(k)}</kbd>`).join(' ');
    const types = AL.TYPE_ORDER.map(k => `<tr><td><span style="color:${AL.TYPES[k].color}">━━</span> ${AL.TYPES[k].name}</td><td>${AL.esc(AL.TYPES[k].anim)}</td></tr>`).join('');
    b.innerHTML = `
      <p class="help-top">New here? <button class="link" id="help-tips">Show the Getting started tips</button> in the right-hand panel.</p>
      <h3>Where things are</h3>
      <p><b>Top bar:</b> <b>View</b> switches the level of detail, <b>Show</b> turns internal calls, unused components, arrow labels and bug badges on or off. The <b>findings</b> button lists likely bugs, <b>Export</b> downloads a PDF report, an offline HTML viewer, an SVG or JSON, <b>GitHub</b> scans a repository and <b>Open folder</b> maps a folder on this computer.</p>
      <p><b>Left:</b> search and the Flows, Components, External and Findings lists. <b>Right:</b> details of whatever is selected. <b>Map:</b> Play a flow at the top, the legend bottom left, zoom and the minimap bottom right.</p>
      <h3>What you see</h3>
      <p>ArchLens reads the source and configuration of a project and draws its architecture: entry points (HTTP endpoints, message consumers, scheduled tasks, startup hooks), the components behind them, and the databases, topics, external systems, mail servers and identity providers they use.</p>
      <p>Components are grouped by module or package inside their service. Dashed boxes are <b>unused</b>: nothing reachable from an entry point calls them. Orange borders mark topics and queues <b>shared</b> by several services.</p>
      <h3>Levels</h3>
      <p><b>1 Landscape</b> shows services as single boxes with the shared topics between them. Double-click a service to expand it, Esc to go back. <b>2 Components</b> shows every component. <b>3 Details</b> adds module groups and one-line summaries.</p>
      <h3>Selecting</h3>
      <p>Click a box, an arrow or a list item: related items light up and the rest fades. The details panel shows the description, methods with line numbers (click to open in your IDE), incoming and outgoing links and related flows. Click the title or ◎ to centre on it.</p>
      <h3>Flows</h3>
      <p>Every entry point has a flow: the ordered steps it triggers. Pick one in the Flows tab and press Play. The current step is bright, earlier steps stay as a dimmed trail, and the camera follows. In a system, end-to-end flows follow requests and messages across services.</p>
      <h3>Hotkeys</h3>
      <table>${HOTKEYS.map(([k, d]) => `<tr><td>${kb(k)}</td><td>${AL.esc(d)}</td></tr>`).join('')}</table>
      <h3>Link types</h3>
      <table>${types}</table>
      <h3>Logic checks</h3>
      <p>ArchLens also reads the logic inside every method: branches, loops, try/catch, returns, and the side effects each line causes (database writes, HTTP calls, published messages, mail). Click <b>▸ logic</b> next to a method to see it as a tree; lines with a finding are highlighted.</p>
      <p>On that tree it looks for likely bugs: a message sent before the data is saved or before the transaction commits, a remote call inside a transaction, database writes or queries inside loops, HTTP calls without a timeout, empty or log-only catch blocks, unreachable code and duplicate cases. A small built-in condition solver (an SMT-style checker for linear and boolean conditions) proves branches that can never run, else-parts that are dead, checks that are always true, and quantities such as stock or balance that can go negative.</p>
      <p>Red and amber badges on the map count errors and warnings (<kbd>B</kbd> hides them); a purple 🛡 badge counts security findings added by the app ArchLens is embedded in. The <b>Findings</b> tab lists everything, notes included. These are hints from static analysis, not proofs about your whole program: the solver only answers “never” when it is sure, but rules can still flag code that is fine in context.</p>
      <h3>Open in IDE</h3>
      <p>Line numbers open the file in a running IntelliJ IDEA (in the open project that contains it), otherwise in VS Code, otherwise in the default app. For a repository scanned from GitHub they open the file on github.com at the scanned commit.</p>
      <h3>GitHub</h3>
      <p>In <b>Open folder › GitHub</b>, sign in with GitHub (a one-time code you approve on github.com), reuse your GitHub CLI login, or paste a personal access token. ArchLens then lists your repositories, private ones included; pick one and a branch and press <b>Scan repository</b>. It downloads a snapshot of that commit (no git needed) to ~/.archlens/repos and maps it like a local folder. Public repositories can be scanned by name without signing in. The token stays on this computer in ~/.archlens/github.json and is never sent to the page.</p>`;
    const mode = AL.store.get('helpMode', 'normal');
    setHelpMode(mode);
    AL.$$('[data-helpmode]').forEach(x => x.addEventListener('click', () => setHelpMode(x.dataset.helpmode)));
  }
  function setHelpMode(m) {
    AL.store.set('helpMode', m);
    AL.$('#help').classList.toggle('overlay', m === 'overlay');
    AL.$$('[data-helpmode]').forEach(x => x.classList.toggle('active', x.dataset.helpmode === m));
  }
  A.toggleHelp = function (on) {
    const h = AL.$('#help'); const v = on == null ? h.classList.contains('hidden') : on;
    h.classList.toggle('hidden', !v);
  };
  const helpOpen = () => !AL.$('#help').classList.contains('hidden');

  // ---------- export ----------
  function cssText() {
    let out = '';
    for (const sh of Array.from(document.styleSheets)) { try { for (const r of Array.from(sh.cssRules)) out += r.cssText + '\n'; } catch (e) { /* cross-origin */ } }
    return out;
  }
  function exportSvg() {
    const L = AL.render.layout; if (!L) return;
    const pad = 24;
    const svg = AL.svg('svg', { xmlns: AL.SVGNS, viewBox: `${-pad} ${-pad} ${L.bbox.w + pad * 2} ${L.bbox.h + pad * 2}`, width: Math.round(L.bbox.w + pad * 2), height: Math.round(L.bbox.h + pad * 2) });
    svg.appendChild(AL.svg('style', { text: cssText() }));
    svg.appendChild(AL.$('#defs').cloneNode(true));
    svg.appendChild(AL.svg('rect', { x: -pad, y: -pad, width: L.bbox.w + pad * 2, height: L.bbox.h + pad * 2, fill: '#0d1117' }));
    const scene = AL.$('#scene').cloneNode(true);
    scene.removeAttribute('id');
    svg.appendChild(scene);
    const text = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(svg);
    AL.download(`${AL.fileSafe(AL.state.model.meta.name)}.svg`, text, 'image/svg+xml');
  }
  async function exportHtml() {
    const name = `${AL.fileSafe(AL.state.model.meta.name)}-archlens.html`;
    if (AL.offline) { AL.download(name, AL.initialHTML, 'text/html'); return; }
    try {
      loading(true, 'Building offline viewer…');
      const html = await AL.api('/api/export/html', { method: 'POST', body: AL.state.model });
      AL.download(name, html, 'text/html');
    } catch (e) { AL.toast(e.message, 'error'); }
    loading(false);
  }
  // findings report: built by the server (summary, explanations, code excerpts)
  A.downloadReport = async function () {
    const m = AL.state.model;
    if (!m) { AL.toast('Nothing to export yet'); return; }
    if (AL.offline) { AL.toast('The PDF report needs the ArchLens server. Run archlens with --pdf report.pdf instead.', 'error', 5000); return; }
    try {
      loading(true, 'Building the PDF report…');
      const r = await fetch('/api/report/pdf', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(m) });
      if (!r.ok) { let msg = `HTTP ${r.status}`; try { msg = (await r.json()).error || msg; } catch (e) { /* not JSON */ } throw new Error(msg); }
      AL.download(`${AL.fileSafe(m.meta.name)}-findings.pdf`, await r.blob());
      AL.toast(`PDF report downloaded (${(m.findings || []).length} findings)`, null, 2500);
    } catch (e) { AL.toast(`Could not build the report: ${e.message}`, 'error'); }
    loading(false);
  };
  A.export = function (kind) {
    AL.$('#export-menu').classList.add('hidden');
    if (!AL.state.model) { AL.toast('Nothing to export yet'); return; }
    if (kind === 'json') AL.download(`${AL.fileSafe(AL.state.model.meta.name)}.archlens.json`, JSON.stringify(AL.state.model, null, 2), 'application/json');
    else if (kind === 'svg') exportSvg();
    else if (kind === 'html') exportHtml();
    else if (kind === 'pdf') A.downloadReport();
  };

  // shortcuts used by the header, the tips card and the help
  A.showFindings = function () {
    if (!AL.embed && A.isFullscreen()) A.toggleFullscreen(false);
    AL.sidebar.setTab('findings');
    if (!AL.state.toggles.findings) A.setToggle('findings', true);
  };
  A.playFirstFlow = function () {
    const list = flowOrder(); if (!list.length) return;
    const sel = AL.state.sel;
    const f = sel && sel.type === 'flow' ? AL.idx.flows.get(sel.id) : list[0];
    if (AL.sidebar.tab !== 'flows') AL.sidebar.setTab('flows');
    if (!sel || sel.id !== f.id) A.select({ type: 'flow', id: f.id }, { center: true });
    setTimeout(() => { if (AL.player.flow && !AL.player.playing) AL.player.toggle(); }, 350);
  };

  // ---------- hotkeys ----------
  function flowOrder() {
    // sidebar order: e2e first, then per service / kind
    const m = AL.state.model; if (!m) return [];
    const kindIdx = k => AL.FLOW_KIND_ORDER.indexOf(k);
    const svcIdx = s => m.services.findIndex(x => x.id === s);
    return m.flows.slice().sort((a, b) => (a.kind === 'e2e' ? -1 : 0) - (b.kind === 'e2e' ? -1 : 0) || svcIdx(a.service) - svcIdx(b.service) || kindIdx(a.kind) - kindIdx(b.kind));
  }
  function stepFlow(d) {
    const list = flowOrder(); if (!list.length) return;
    const sel = AL.state.sel;
    let i = sel && sel.type === 'flow' ? list.findIndex(f => f.id === sel.id) : -1;
    i = i < 0 ? (d > 0 ? 0 : list.length - 1) : (i + d + list.length) % list.length;
    if (AL.sidebar.tab !== 'flows') AL.sidebar.setTab('flows');
    A.select({ type: 'flow', id: list[i].id }, { center: true });
  }

  async function onEsc() {
    if (!AL.$('#loading').classList.contains('hidden') && L.onCancel) { L.onCancel(); return; }
    if (!AL.$('#export-menu').classList.contains('hidden')) { AL.$('#export-menu').classList.add('hidden'); return; }
    if (AL.picker.isOpen()) { AL.picker.close(); return; }
    if (helpOpen()) { A.toggleHelp(false); return; }
    if (A.isFullscreen()) { A.toggleFullscreen(false); return; }
    if (AL.player.isActive()) { AL.player.stop(); AL.player.focusFlow(); return; }
    if (AL.state.sel) { A.select(null); return; }
    if (await A.collapse()) return;
  }

  function onKey(ev) {
    if (ev.key === 'Escape') { if (AL.isTyping(ev) && ev.target.id !== 'pk-sysname') return; ev.preventDefault(); onEsc(); return; }
    if (AL.isTyping(ev) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (AL.picker.isOpen()) return;
    const k = ev.key;
    const has = !!AL.state.model;
    const handled = () => ev.preventDefault();
    if (k === '?') { handled(); A.toggleHelp(); return; }
    if (k === 'o' || k === 'O') { handled(); AL.picker.open(); return; }
    if (k === 'z' || k === 'Z') { handled(); A.toggleFullscreen(); return; }
    if (!has) return;
    if (k === '1' || k === '2' || k === '3') { handled(); A.setLevel(+k); }
    else if (k === '/') { handled(); if (!AL.embed && A.isFullscreen()) A.toggleFullscreen(false); AL.$('#search').focus(); AL.$('#search').select(); }
    else if (k === '[') { handled(); stepFlow(-1); }
    else if (k === ']') { handled(); stepFlow(1); }
    else if (k === ' ') { handled(); if (AL.player.flow) AL.player.toggle(); else stepFlow(1); }
    else if (k === 'ArrowRight') { if (AL.player.flow) { handled(); AL.player.next(); } }
    else if (k === 'ArrowLeft') { if (AL.player.flow) { handled(); AL.player.prev(); } }
    else if (k === 'f' || k === 'F') { handled(); AL.camera.fit(true); }
    else if (k === '+' || k === '=') { handled(); AL.camera.zoomBy(1.25); }
    else if (k === '-' || k === '_') { handled(); AL.camera.zoomBy(0.8); }
    else if (k === 'l' || k === 'L') { handled(); A.setToggle('labels'); }
    else if (k === 'b' || k === 'B') { handled(); A.setToggle('findings'); }
    else if (k === 'c' || k === 'C') { handled(); A.setToggle('calls'); }
    else if (k === 'd' || k === 'D') { handled(); A.setToggle('unused'); }
    else if (k === 'r' || k === 'R') { handled(); A.reanalyse(); }
  }

  // ---------- init ----------
  function initHeader() {
    AL.$$('.level').forEach(b => b.addEventListener('click', () => A.setLevel(+b.dataset.level)));
    AL.$$('.toggle').forEach(b => b.addEventListener('click', () => A.setToggle(b.dataset.toggle)));
    AL.$('#btn-export').addEventListener('click', ev => { ev.stopPropagation(); AL.$('#export-menu').classList.toggle('hidden'); });
    AL.$$('#export-menu [data-export]').forEach(b => b.addEventListener('click', () => A.export(b.dataset.export)));
    document.addEventListener('click', ev => { if (!ev.target.closest('.menu-wrap')) AL.$('#export-menu').classList.add('hidden'); });
    AL.$('#btn-reanalyse').addEventListener('click', A.reanalyse);
    AL.$('#load-cancel').addEventListener('click', () => { if (L.onCancel) L.onCancel(); });
    AL.$('#btn-open').addEventListener('click', async () => { await AL.picker.open(); AL.picker.setTab('folders'); });
    AL.$('#btn-github').addEventListener('click', async () => { await AL.picker.open(); AL.picker.setTab('github'); });
    AL.$('#btn-findings').addEventListener('click', () => A.showFindings());
    AL.$('#btn-play-hint').addEventListener('click', () => A.playFirstFlow());
    AL.$('#btn-empty-open').addEventListener('click', () => AL.picker.open());
    AL.$('#btn-empty-github').addEventListener('click', async () => { await AL.picker.open(); AL.picker.setTab('github'); });
    AL.$('#btn-fullscreen').addEventListener('click', () => A.toggleFullscreen());
    AL.$('#btn-exit-fs').addEventListener('click', () => A.toggleFullscreen(false));
    AL.$('#btn-help').addEventListener('click', () => A.toggleHelp());
    AL.$$('[data-close]').forEach(b => b.addEventListener('click', () => { const id = b.dataset.close; if (id === 'help') A.toggleHelp(false); else AL.$('#' + id).classList.add('hidden'); }));
    AL.$('#help').addEventListener('mousedown', ev => { if (ev.target.id === 'help') A.toggleHelp(false); });
    if (AL.offline) {
      document.body.classList.add('offline');
      ['#btn-reanalyse', '#btn-open', '#btn-github', '#btn-empty-open', '#btn-empty-github'].forEach(s => AL.$(s).classList.add('online-only'));
    }
  }

  // ---------- embedding ----------
  // A host page on the same origin loads index.html?embed=1 in an iframe and talks to it with postMessage:
  //   viewer -> host  {type: 'archlens:ready'}                      once, when it can take a model
  //   host -> viewer  {type: 'archlens:model', model}              show this model (again to refresh)
  //   host -> viewer  {type: 'archlens:select', node}              select and centre a node
  //   viewer -> host  {type: 'archlens:open', service, file, line} a line number was clicked
  //   viewer -> host  {type: 'archlens:selected', node}            the user selected a node (null: cleared)
  // Messages from any other window or origin are ignored. In a sandboxed iframe without
  // allow-same-origin (recommended: the viewer then cannot read the host's storage) the viewer's
  // origin is opaque, so only the source window is checked; the host should check ev.source.
  const SANDBOXED = location.origin === 'null';
  A.postToHost = function (msg) {
    if (AL.embed && window.parent !== window) window.parent.postMessage(msg, SANDBOXED ? '*' : location.origin);
  };
  function initEmbed() {
    document.body.classList.add('embed');
    window.addEventListener('message', async ev => {
      if (ev.source !== window.parent || (!SANDBOXED && ev.origin !== location.origin)) return;
      const d = ev.data || {};
      if (d.type === 'archlens:model' && d.model && Array.isArray(d.model.nodes)) await A.setModel(d.model, { keep: !!AL.state.model, quiet: true });
      else if (d.type === 'archlens:select' && d.node && AL.idx && AL.idx.nodes.get(d.node)) A.select({ type: 'node', id: d.node }, { center: true });
      else if (d.type === 'archlens:fullscreen' && !!d.on !== A.isFullscreen()) { A.toggleFullscreen(!!d.on, { fromHost: true }); }
    });
    A.postToHost({ type: 'archlens:ready' });
  }

  A.init = async function () {
    AL.render.defs();
    AL.camera.init();
    AL.sidebar.init();
    AL.player.init();
    AL.picker.init();
    initHeader();
    initCanvas();
    legend();
    help();
    AL.$('#help-tips').addEventListener('click', () => { AL.store.set('tipsHidden', false); A.toggleHelp(false); A.select(null); AL.details.render(); });
    document.addEventListener('keydown', onKey);
    header();
    AL.sidebar.render();
    AL.details.render();
    if (!AL.embed && AL.store.get('fullscreen', false)) A.toggleFullscreen(true);
    if (AL.embed) { initEmbed(); return; }
    if (AL.offline && window.ARCHLENS_MODEL) { await A.setModel(window.ARCHLENS_MODEL); return; }
    const q = new URLSearchParams(location.search);
    const paths = q.getAll('path').filter(Boolean);
    if (q.get('github')) await A.loadGithub(q.get('github'), q.get('ref') || null);
    else if (paths.length && (q.get('system') === '1' || paths.length > 1)) await A.loadSystem(paths, q.get('name') || '');
    else if (paths.length) await A.loadProject(paths[0]);
    else showEmpty(true);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => A.init());
  else A.init();
})(window.AL);
