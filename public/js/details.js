'use strict';
// Right-hand details panel for system / service / node / edge / flow.
(function (AL) {
  const D = AL.details = {};
  const el = AL.el;

  const nameOf = id => { const n = AL.idx.nodes.get(id); if (n) return n.label || n.name; if (id && id.startsWith('svc:')) { const s = AL.idx.services.get(id.slice(4)); return s ? s.name : id; } return id; };
  const svcOf = id => { const n = AL.idx.nodes.get(id); return n ? n.service : null; };

  function sec(title, kids) { return el('div', { class: 'd-sec' }, [el('h3', { text: title }), ...[].concat(kids)]); }
  function kv(pairs) {
    const dl = el('dl', { class: 'd-kv' });
    for (const [k, v] of pairs) { if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue; dl.append(el('dt', { text: k }), el('dd', {}, v instanceof Node ? v : String(v))); }
    return dl;
  }
  function src(svc, file, line) {
    if (!file) return null;
    return el('span', { class: 'src-link', title: 'Open in IDE', text: `${file}${line ? ':' + line : ''}`, onclick: () => AL.openSource(svc, file, line) });
  }
  function head(kicker, title, desc, focusFn) {
    const h2 = el('h2', { text: title, title: 'Centre on the map' });
    h2.addEventListener('click', focusFn);
    return [
      el('div', { class: 'd-kicker', text: kicker }),
      el('div', { class: 'd-title' }, [h2, el('button', { class: 'target', title: 'Centre and zoom on the map', text: '◎', onclick: focusFn })]),
      desc ? el('p', { class: 'd-desc', text: desc }) : null
    ];
  }
  // id of a node finding in the flat model list
  function fidOf(n, f) { const g = (AL.state.model.findings || []).find(x => x.node === n.id && x.rule === f.rule && x.line === f.line && x.method === f.method); return g ? g.id : null; }
  const nodeLink = (id, label) => el('span', { class: 'clk', text: label || nameOf(id), onclick: () => AL.app.select({ type: 'node', id }, { center: true }) });
  function flowList(flows) {
    if (!flows.length) return el('div', { class: 'empty-note', text: 'None' });
    const ul = el('ul', { class: 'd-list' });
    for (const f of flows) ul.appendChild(el('li', {}, [el('span', { class: 'clk', text: f.name, onclick: () => AL.app.select({ type: 'flow', id: f.id }, { center: true }) })]));
    return ul;
  }
  function linkList(links, dir) {
    if (!links.length) return el('div', { class: 'empty-note', text: 'None' });
    const ul = el('ul', { class: 'd-list' });
    for (const l of links) {
      const other = dir === 'out' ? l.to : l.from;
      const t = AL.TYPES[l.type] || { color: '#999', name: l.type };
      const calls = (l.calls || []).slice(0, 4).map(c => c.text).filter(Boolean).join(', ');
      ul.appendChild(el('li', {}, [
        el('span', { class: 'chip', style: `color:${t.color};border-color:${t.color}55`, text: l.type }),
        el('span', {}, [nodeLink(other), l.async ? el('span', { class: 'chip', text: 'async' }) : null, calls ? el('span', { class: 'msub', text: AL.short(calls, 120) }) : null])
      ]));
    }
    return ul;
  }

  // ---------- findings & logic ----------
  const SEV_ICON = { error: '⛔', warn: '⚠', info: 'ℹ' };
  const SEV_NAME = { error: 'Error', warn: 'Warning', info: 'Note' };
  D.SEV_ICON = SEV_ICON; D.SEV_NAME = SEV_NAME;
  function findingEl(f, svc, file, withComp) {
    const cur = AL.state.finding === f.id;
    return el('div', { class: `finding sev-${f.severity}${f.kind === 'security' ? ' kind-security' : ''}${cur ? ' cur' : ''}`, 'data-fid': f.id || '' }, [
      el('div', { class: 'f-head' }, [
        el('span', { class: 'f-ico', title: SEV_NAME[f.severity], text: SEV_ICON[f.severity] }),
        el('span', { class: 'f-title', text: f.title }),
        f.solver ? el('span', { class: 'chip solver', title: 'Proved by the built-in condition solver', text: 'solver' }) : null,
        f.kind === 'security' ? el('span', { class: 'chip security', title: f.source ? `Security finding from ${f.source}` : 'Security finding', text: f.category || 'security' }) : null
      ]),
      el('div', { class: 'f-where' }, [
        withComp && f.node ? nodeLink(f.node, f.component || nameOf(f.node)) : null, withComp ? ' · ' : null,
        f.method ? el('span', { class: 'mname', text: `${f.method}()` }) : null, f.method ? ' ' : null,
        f.line ? el('span', { class: 'src-link', title: 'Open the source', text: `line ${f.line}`, onclick: () => AL.openSource(svc, f.file || file, f.line) }) : (f.file ? el('span', { class: 'mname', text: f.file }) : null)
      ]),
      el('div', { class: 'f-msg', text: f.message })
    ]);
  }
  D.findingEl = findingEl;

  // compact logic tree: {t, l, c, k, e, x, f, s, n, fx}
  function logicTree(nodes, ctx) {
    const box = el('div', { class: 'lg-list' });
    for (const nd of nodes || []) box.appendChild(logicNode(nd, ctx));
    return box;
  }
  function lrow(ctx, line, kw, text, extra) {
    const hit = ctx.lines.get(line);
    const chips = (extra || []).filter(x => x && x.classList && x.classList.contains('fx'));
    extra = (extra || []).filter(x => !chips.includes(x));
    if (chips.length) extra.push(el('div', { class: 'lg-fx' }, chips));
    return el('div', { class: `lg-row${hit ? ' sev-' + hit.severity : ''}`, title: hit ? `${SEV_NAME[hit.severity]}: ${hit.title}` : '' }, [
      el('span', { class: 'ln', text: line ? String(line) : '', onclick: () => AL.openSource(ctx.svc, ctx.file, line) }),
      kw ? el('span', { class: `lg-kw lg-${kw.replace(/\W+/g, '')}`, text: kw }) : null,
      text ? el('span', { class: 'lg-code', text: AL.short(text, 140) }) : null,
      ...(extra || []),
      hit ? el('span', { class: 'lg-flag', text: SEV_ICON[hit.severity] }) : null
    ]);
  }
  function fxChips(fx, ctx) {
    return (fx || []).map(e => {
      const t = AL.TYPES[e.t] || AL.TYPES.call;
      const target = e.to && AL.idx.nodes.get(`${ctx.service}:${e.to}`);
      const chip = el('span', { class: 'chip fx', style: `color:${t.color};border-color:${t.color}66`, title: `${t.name}${e.w ? ' (write)' : ''}${e.to ? ' · ' + e.to : ''}`, text: `${e.w ? '✎ ' : ''}${AL.short(e.x, 60)}` });
      if (target) { chip.classList.add('clk'); chip.addEventListener('click', ev => { ev.stopPropagation(); AL.app.select({ type: 'node', id: target.id }, { center: true }); }); }
      return chip;
    });
  }
  function logicNode(nd, ctx) {
    const wrap = el('div', { class: `lg lg-t-${nd.t}` });
    const kids = (list) => { const b = logicTree(list, ctx); b.classList.add('lg-kids'); return b; };
    if (nd.t === 'if') {
      wrap.appendChild(lrow(ctx, nd.l, 'if', nd.c, fxChips(nd.fx, ctx)));
      if (nd.k) wrap.appendChild(kids(nd.k));
      if (nd.e) {
        if (nd.e.length === 1 && nd.e[0].t === 'if') { const sub = logicNode(nd.e[0], ctx); const kw = sub.querySelector('.lg-kw'); if (kw) kw.textContent = 'else if'; wrap.appendChild(sub); }
        else { wrap.appendChild(lrow(ctx, null, 'else', '')); wrap.appendChild(kids(nd.e)); }
      }
    } else if (nd.t === 'loop') {
      wrap.appendChild(lrow(ctx, nd.l, nd.n === 'comprehension' ? 'each' : (nd.n || 'loop'), nd.c, [el('span', { class: 'lg-loop', title: 'Repeats', text: '↻' }), ...fxChips(nd.fx, ctx)]));
      if (nd.k) wrap.appendChild(kids(nd.k));
    } else if (nd.t === 'try') {
      wrap.appendChild(lrow(ctx, nd.l, 'try', '', fxChips(nd.fx, ctx)));
      if (nd.k) wrap.appendChild(kids(nd.k));
      for (const c of nd.x || []) {
        wrap.appendChild(lrow(ctx, c.l, 'catch', c.c || '', c.empty ? [el('span', { class: 'chip warnchip', text: 'empty' })] : []));
        if (c.k && c.k.length) wrap.appendChild(kids(c.k));
      }
      if (nd.f) { wrap.appendChild(lrow(ctx, null, 'finally', '')); wrap.appendChild(kids(nd.f)); }
    } else if (nd.t === 'switch') {
      wrap.appendChild(lrow(ctx, nd.l, 'switch', nd.c, fxChips(nd.fx, ctx)));
      const b = el('div', { class: 'lg-kids' });
      for (const c of nd.s || []) { b.appendChild(lrow(ctx, c.l, '', c.c)); if (c.k && c.k.length) b.appendChild(kids(c.k)); }
      wrap.appendChild(b);
    } else if (nd.t === 'return' || nd.t === 'throw' || nd.t === 'break' || nd.t === 'continue') {
      wrap.appendChild(lrow(ctx, nd.l, nd.t, nd.t === 'break' || nd.t === 'continue' ? '' : nd.c, fxChips(nd.fx, ctx)));
    } else {
      wrap.appendChild(lrow(ctx, nd.l, '', nd.c, fxChips(nd.fx, ctx)));
      if (nd.k) wrap.appendChild(kids(nd.k));
    }
    return wrap;
  }
  function methodsSection(n) {
    const ul = el('ul', { class: 'd-list' });
    const fs = n.findings || [];
    const open = AL.details.openLogic || (AL.details.openLogic = new Set());
    for (const mt of n.methods) {
      const mf = fs.filter(f => f.method === mt.name);
      const worst = mf.find(f => f.severity === 'error') || mf.find(f => f.severity === 'warn') || mf[0];
      const key = `${n.id}#${mt.name}#${mt.line}`;
      const li = el('li', { class: 'mrow' });
      const toggle = mt.logic ? el('button', { class: `lg-toggle${open.has(key) ? ' on' : ''}`, title: 'Show the logic of this method', text: open.has(key) ? '▾ logic' : '▸ logic' }) : null;
      const body = el('span', { class: 'mbody' }, [
        el('span', { class: 'mname', text: mt.signature || mt.name }),
        worst ? el('span', { class: `f-mini sev-${worst.severity}`, title: mf.map(f => f.title).join('\n'), text: `${SEV_ICON[worst.severity]} ${mf.length}` }) : null,
        toggle,
        ...(mt.entries || []).map(e => el('span', { class: 'chip entry', text: e })),
        mt.doc ? el('span', { class: 'msub', text: mt.doc }) : null
      ]);
      li.append(el('span', { class: 'ln', title: 'Open in IDE', text: mt.line ? ':' + mt.line : '', onclick: () => AL.openSource(n.service, n.file, mt.line) }), body);
      ul.appendChild(li);
      if (mt.logic) {
        const ctx = { svc: n.service, service: n.service, file: n.file, lines: new Map(mf.map(f => [f.line, f])) };
        let tree = null;
        const show = () => { tree = el('li', { class: 'lg-wrap' }, [logicTree(mt.logic, ctx)]); li.after(tree); };
        if (open.has(key)) show();
        toggle.addEventListener('click', () => {
          if (open.has(key)) { open.delete(key); if (tree) tree.remove(); tree = null; toggle.textContent = '▸ logic'; toggle.classList.remove('on'); }
          else { open.add(key); show(); toggle.textContent = '▾ logic'; toggle.classList.add('on'); }
        });
      }
    }
    return sec(`Methods (${n.methods.length})`, ul);
  }
  function findingsSummary(list, scopeText) {
    if (!list.length) return null;
    const c = s => list.filter(f => f.severity === s).length;
    const parts = [['error', c('error')], ['warn', c('warn')], ['info', c('info')]].filter(x => x[1]);
    const sec_ = list.filter(f => f.kind === 'security').length;
    return sec(sec_ ? 'Findings' : 'Logic checks', el('div', { class: 'f-summary' }, [
      sec_ ? el('span', { class: 'f-mini security', text: `🛡 ${sec_} security` }) : null,
      ...parts.map(([s, k]) => el('span', { class: `f-mini sev-${s}`, text: `${SEV_ICON[s]} ${k} ${SEV_NAME[s].toLowerCase()}${k === 1 ? '' : 's'}` })),
      el('button', { class: 'link', text: 'Show in the Findings tab', onclick: () => AL.sidebar.setTab('findings') }),
      AL.offline ? null : el('button', { class: 'link', text: 'Download PDF report', onclick: () => AL.app.downloadReport() }),
      scopeText ? el('div', { class: 'msub', text: scopeText }) : null
    ]));
  }

  // "Getting started" card on the overview: one-click entry points to the main features
  function tipsCard(m) {
    if (AL.store.get('tipsHidden', false)) return null;
    const fs = m.findings || [];
    const tip = (ico, title, text, label, fn) => el('li', {}, [
      el('span', { class: 'tip-ico' }, [ico]),
      el('span', { class: 'tip-body' }, [el('b', { text: title }), el('span', { class: 'msub', text })]),
      label ? el('button', { class: 'small', text: label, onclick: fn }) : null
    ]);
    const list = el('ul', { class: 'tips-list' }, [
      m.flows.length ? tip('▶', 'Play a flow', 'Watch a request travel through the map step by step.', 'Play', () => AL.app.playFirstFlow()) : null,
      tip('⚠', `Findings (${fs.length})`, 'Likely bugs from the logic checks, with the line and a fix.', 'Show', () => AL.app.showFindings()),
      AL.offline ? null : tip('⇩', 'PDF report', 'All findings in one file to share. More formats under Export.', 'Download', () => AL.app.downloadReport()),
      AL.offline ? null : tip(AL.$('#btn-github .ico').cloneNode(true), 'Scan a GitHub repo', 'Sign in and map any repository you can access.', 'GitHub', async () => { await AL.picker.open(); AL.picker.setTab('github'); }),
      tip('⌨', 'Shortcuts', 'Press 1 2 3 for the levels, / to search, ? for all keys.', 'Help', () => AL.app.toggleHelp(true))
    ]);
    const close = el('button', { class: 'close tips-x', title: 'Hide these tips (they come back from the Help window)', text: '×', onclick: () => { AL.store.set('tipsHidden', true); D.render(); } });
    return el('div', { class: 'tips' }, [el('div', { class: 'tips-head' }, [el('span', { text: 'Getting started' }), close]), list]);
  }

  // ---------- views ----------
  function systemView(m) {
    const out = head(m.meta.mode === 'system' ? 'System' : 'Service', m.meta.name, null, () => AL.camera.fit(true));
    const comps = m.nodes.filter(n => n.category === 'component');
    out.push(el('p', { class: 'd-desc', text: `${AL.plural(m.services.length, 'service')} with ${AL.plural(comps.length, 'component')}, ${AL.plural(m.nodes.filter(n => n.category === 'external').length, 'external dependency', 'external dependencies')} and ${AL.plural(m.flows.length, 'flow')}.` }));
    if (m.meta.github) out.push(ghLine(m.meta.github));
    const ul = el('ul', { class: 'd-list' });
    for (const s of m.services) ul.appendChild(el('li', {}, [el('span', {}, [el('span', { class: 'clk', text: s.name, onclick: () => AL.app.select({ type: 'service', id: s.id }, { center: true }) }), el('span', { class: 'msub', text: (s.stack || []).join(' · ') })])]));
    out.push(sec('Services', ul));
    const shared = m.nodes.filter(n => n.shared);
    if (shared.length) { const u = el('ul', { class: 'd-list' }); shared.forEach(n => u.appendChild(el('li', {}, [nodeLink(n.id), el('span', { class: 'msub', text: n.summary })]))); out.push(sec('Shared topics & queues', u)); }
    const e2e = m.flows.filter(f => f.kind === 'e2e');
    if (e2e.length) out.push(sec('End-to-end flows', flowList(e2e)));
    out.push(findingsSummary(m.findings || [], checksText(m.services)));
    if ((m.warnings || []).length) out.push(sec('Warnings', m.warnings.map(w => el('div', { class: 'warn-box', text: w.text }))));
    out.push(el('p', { class: 'd-desc', style: 'margin-top:16px;color:var(--muted);font-size:12px', text: 'Click a component, an arrow or a flow to see details. Double-click a service to expand it.' }));
    return out;
  }

  function ghLine(g) {
    return el('p', { class: 'd-desc' }, ['Scanned from ', el('a', { class: 'src-link', href: `https://github.com/${g.repo}/tree/${g.sha}`, target: '_blank', rel: 'noopener', text: `github.com/${g.repo}` }), ` · ${g.ref} @ ${g.sha.slice(0, 7)}${g.private ? ' · private' : ''}`]);
  }
  function checksText(services) {
    const t = services.reduce((a, s) => ({ methods: a.methods + ((s.checks || {}).methods || 0), conditions: a.conditions + ((s.checks || {}).conditions || 0) }), { methods: 0, conditions: 0 });
    return t.methods ? `${AL.plural(t.methods, 'method')} checked; ${AL.plural(t.conditions, 'condition')} checked by the built-in condition solver.` : '';
  }
  function serviceView(s) {
    const m = AL.state.model;
    const out = head('Service', s.name, s.description, () => AL.app.focusService(s.id));
    const g = s.github, gm = AL.state.model.meta.github;
    out.push(kv([['Stack', (s.stack || []).join(', ')], g ? ['GitHub', el('a', { class: 'src-link', href: `https://github.com/${g.repo}/tree/${g.sha}/${g.base || ''}`, target: '_blank', rel: 'noopener', text: `${g.repo}${g.base ? '/' + g.base : ''} @ ${(gm && gm.ref) || g.sha.slice(0, 7)}` })] : ['Folder', s.root], ['Components', s.counts && s.counts.components], ['Entry points', s.counts && s.counts.entries]]));
    if (AL.state.model.meta.mode === 'system') out.push(el('div', { class: 'd-actions' }, [el('button', { text: AL.state.level === 1 && AL.state.expanded === s.id ? 'Collapse' : 'Expand on the map', onclick: () => AL.app.toggleExpand(s.id) })]));
    out.push(findingsSummary((m.findings || []).filter(f => f.service === s.id), checksText([s])));
    if ((s.config || []).length) out.push(sec('Configuration', el('ul', { class: 'd-list' }, s.config.map(f => el('li', {}, [src(s.id, f)])))));
    const kinds = {};
    m.nodes.filter(n => n.service === s.id && n.category === 'component').forEach(n => { kinds[n.kind] = (kinds[n.kind] || 0) + 1; });
    out.push(sec('Components', el('div', {}, Object.entries(kinds).map(([k, n]) => el('span', { class: 'chip', text: `${AL.KIND_NAMES[k] || k} ${n}` })))));
    const ext = m.nodes.filter(n => n.service === s.id && n.category === 'external');
    if (ext.length) out.push(sec('Depends on', el('ul', { class: 'd-list' }, ext.map(n => el('li', {}, [el('span', { class: 'chip', text: n.tag }), nodeLink(n.id)])))));
    out.push(sec('Flows', flowList(m.flows.filter(f => f.service === s.id && f.kind !== 'e2e'))));
    return out;
  }

  function nodeView(n) {
    const out = head(n.tag || n.kind, n.label || n.name, n.description || n.summary, () => AL.app.focusNode(n.id));
    if (n.description && n.summary && n.summary !== n.description) out.push(el('p', { class: 'd-desc', style: 'color:var(--muted)', text: n.summary }));
    if (n.unused) out.push(el('div', { class: 'warn-box', text: 'Unused: not reachable from any entry point (HTTP endpoint, consumer, scheduled task or startup hook).' }));
    const svc = n.service ? AL.idx.services.get(n.service) : null;
    const group = n.group ? AL.idx.groups.get(n.group) : null;
    const pairs = [];
    if (n.category === 'component') pairs.push(['Role', AL.KIND_NAMES[n.kind] || n.kind]);
    if (n.name !== (n.label || n.name)) pairs.push(['Full name', n.name]);
    if (svc) pairs.push(['Service', svc.name]);
    if (group) pairs.push(['Module', group.label || group.name]);
    if (n.pkg) pairs.push(['Package', n.pkg]);
    if (n.entity) pairs.push(['Entity', n.entity]);
    if (n.engine) pairs.push(['Engine', n.engine]);
    if (n.broker) pairs.push(['Broker', n.broker]);
    if (n.url) pairs.push(['URL', n.url]);
    if (n.configKey) pairs.push(['Config key', n.configKey]);
    if (n.baseUrls) pairs.push(['Base URL', n.baseUrls.join(', ')]);
    if (n.operations) pairs.push(['Operations', n.operations.join(', ')]);
    if (n.services && n.shared) pairs.push(['Services', n.services.join(', ')]);
    if (n.file) pairs.push(['Source', src(n.service, n.file, n.line)]);
    out.push(kv(pairs));
    if ((n.findings || []).length) out.push(sec(`Findings (${n.findings.length})`, n.findings.map(f => findingEl(Object.assign({ id: fidOf(n, f) }, f), n.service, n.file))));
    if (n.shared) {
      out.push(sec('Producers', el('ul', { class: 'd-list' }, (n.producers || []).map(id => el('li', {}, [nodeLink(id), el('span', { class: 'msub', text: svcOf(id) || '' })])))));
      out.push(sec('Consumers', (n.consumers || []).length ? el('ul', { class: 'd-list' }, n.consumers.map(id => el('li', {}, [nodeLink(id), el('span', { class: 'msub', text: svcOf(id) || '' })]))) : el('div', { class: 'warn-box', text: 'No consumer in the selected services.' })));
    }
    if ((n.methods || []).length) out.push(methodsSection(n));
    out.push(sec('Incoming', linkList(AL.idx.inc.get(n.id) || [], 'in')));
    out.push(sec('Outgoing', linkList(AL.idx.out.get(n.id) || [], 'out')));
    out.push(sec('Related flows', flowList(AL.idx.flowsByNode.get(n.id) || [])));
    return out;
  }

  function edgeView(ve) {
    const t = AL.TYPES[ve.type] || { name: ve.type };
    const out = head(`${t.name}${ve.async ? ' · async' : ''}${ve.cross ? ' · cross-service' : ''}`, `${nameOf(ve.from)} → ${nameOf(ve.to)}`, null, () => AL.app.focusEdge(ve.id));
    const calls = [];
    for (const l of ve.links) for (const c of l.calls || []) calls.push({ l, c });
    out.push(kv([['From', nodeLink(ve.from.startsWith('svc:') ? ve.links[0].from : ve.from, nameOf(ve.from))], ['To', nodeLink(ve.to.startsWith('svc:') ? ve.links[0].to : ve.to, nameOf(ve.to))], ['Calls', calls.length || ve.links.length]]));
    if (ve.type === 'schedule') {
      const fl = AL.state.model.flows.filter(f => f.schedule && ve.links.some(l => l.to === f.entry));
      if (fl.length) out.push(sec('Schedule', el('ul', { class: 'd-list' }, fl.map(f => el('li', {}, [el('span', {}, [el('span', { text: f.schedule.human }), el('span', { class: 'msub', text: `${f.schedule.raw}${f.schedule.framework ? ' · ' + f.schedule.framework : ''}` })])])))));
    }
    const ul = el('ul', { class: 'd-list' });
    for (const { l, c } of calls) {
      const svc = svcOf(l.from) || svcOf(l.to);
      ul.appendChild(el('li', {}, [
        el('span', { class: 'ln', text: c.line ? ':' + c.line : '', title: c.file, onclick: () => AL.openSource(svc, c.file, c.line) }),
        el('span', {}, [el('span', { class: 'mname', text: c.text || l.type }), el('span', { class: 'msub', text: `${nameOf(l.from)} → ${nameOf(l.to)}${c.file ? ' · ' + c.file : ''}` })])
      ]));
    }
    if (calls.length) out.push(sec('Call sites', ul));
    const ids = new Set(ve.links.map(l => l.id));
    out.push(sec('Related flows', flowList(AL.state.model.flows.filter(f => f.steps.some(s => ids.has(s.link))))));
    return out;
  }

  function flowView(f) {
    const kindName = f.kind === 'e2e' ? 'End-to-end flow' : (AL.FLOW_KIND_NAMES[f.kind] || f.kind).replace(/s$/, '');
    const out = head(kindName, f.name, null, () => AL.player.focusFlow());
    const pairs = [];
    if (f.services && f.services.length) pairs.push(['Services', f.services.join(' → ')]);
    else if (f.service && AL.state.model.meta.mode === 'system') pairs.push(['Service', f.service]);
    if (f.trigger) pairs.push(['Trigger', nodeLink(f.trigger)]);
    if (f.entry) pairs.push(['Entry', nodeLink(f.entry)]);
    if (f.schedule) { pairs.push(['Schedule', f.schedule.human]); pairs.push(['Expression', f.schedule.raw]); }
    if (f.topic) pairs.push(['Topic', f.topic]);
    if (f.file) pairs.push(['Source', src(f.service, f.file, f.line)]);
    pairs.push(['Steps', f.steps.length]);
    out.push(kv(pairs));
    out.push(el('div', { class: 'd-actions' }, [
      el('button', { class: 'primary', text: '▶ Play flow', onclick: () => AL.player.play(true) }),
      el('button', { text: 'Show whole flow', onclick: () => AL.player.focusFlow() })
    ]));
    const box = el('div', { class: 'd-sec' }, [el('h3', { text: 'Steps' })]);
    let ol = null, lastSvc = undefined;
    f.steps.forEach((s, i) => {
      if (f.kind === 'e2e' && s.service !== lastSvc) { box.appendChild(el('div', { class: 'step-svc', text: s.service || 'system' })); lastSvc = s.service; ol = null; }
      if (!ol) { ol = el('ol', { class: 'steps', style: `counter-reset: s ${i}` }); box.appendChild(ol); }
      const t = AL.TYPES[s.type] || { color: '#999' };
      const li = el('li', { 'data-step': i }, [
        el('span', { class: 'st-type', style: `color:${t.color};border:1px solid ${t.color}66`, text: s.type }),
        el('span', { text: s.text || s.type }),
        el('span', { class: 'st-sub' }, [`${nameOf(s.from)} → ${nameOf(s.to)}`, s.file ? ' · ' : '', s.file ? el('span', { class: 'src-link', style: 'font-size:11px', text: `${s.file.split('/').pop()}:${s.line}`, onclick: ev => { ev.stopPropagation(); AL.openSource(s.service || f.service, s.file, s.line); } }) : null])
      ]);
      li.addEventListener('click', () => AL.player.jump(i));
      ol.appendChild(li);
    });
    if (!f.steps.length) box.appendChild(el('div', { class: 'empty-note', text: 'This entry point does not call anything the analyser could follow.' }));
    out.push(box);
    return out;
  }

  D.render = function () {
    const body = AL.$('#details-body');
    const det = AL.$('#details');
    body.innerHTML = '';
    const m = AL.state.model;
    if (!m) { det.classList.add('empty-details'); return; }
    const sel = AL.state.sel;
    let kids;
    if (!sel) kids = m.meta.mode === 'system' ? systemView(m) : serviceView(m.services[0]);
    else if (sel.type === 'service') kids = serviceView(AL.idx.services.get(sel.id));
    else if (sel.type === 'node' && sel.id.startsWith('svc:')) kids = serviceView(AL.idx.services.get(sel.id.slice(4)));
    else if (sel.type === 'node') kids = nodeView(AL.idx.nodes.get(sel.id));
    else if (sel.type === 'edge') { const le = AL.render.layout && AL.render.layout.edges.get(sel.id); kids = le ? edgeView(le.ve) : systemView(m); }
    else if (sel.type === 'flow') kids = flowView(AL.idx.flows.get(sel.id));
    det.classList.toggle('empty-details', !sel);
    if (!sel) { const t = tipsCard(m); if (t) body.appendChild(t); }
    for (const k of kids || []) if (k) body.appendChild(k);
    body.scrollTop = 0;
    const cur = AL.state.finding && body.querySelector('.finding.cur');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
    D.updateSteps();
  };

  D.updateSteps = function () {
    const p = AL.player;
    AL.$$('#details-body .steps li').forEach(li => {
      const i = +li.dataset.step;
      li.classList.toggle('cur', p.flow && i === p.idx);
      li.classList.toggle('done', p.flow && p.idx >= 0 && i < p.idx);
    });
    const cur = AL.$('#details-body .steps li.cur');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  };
})(window.AL);
