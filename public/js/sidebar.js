'use strict';
// Left sidebar: Flows / Components / External tabs with foldable groups and search.
(function (AL) {
  const SB = AL.sidebar = { tab: AL.store.get('tab', 'flows'), folded: new Set(AL.store.get('folded', [])), query: '' };
  const el = AL.el;

  function flowLabel(f) {
    if (f.http) return { verb: f.http.verb, text: f.http.path };
    const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY|RPC|SOAP|WS)\s+(.*)$/.exec(f.name || '');
    if (m) return { verb: m[1], text: m[2] };
    return { verb: null, text: f.name };
  }

  function flowItem(f) {
    const fl = flowLabel(f);
    const origin = f.kind === 'e2e' ? f.origin : f.kind;
    const color = { http: AL.TYPES.http.color, rpc: AL.TYPES.rpc.color, consumer: AL.TYPES.msg.color, scheduled: AL.TYPES.schedule.color, startup: AL.KINDS.startup }[origin] || '#94a3b8';
    return {
      type: 'flow', id: f.id, verb: fl.verb, label: fl.text, color, title: f.name,
      badge: f.kind === 'e2e' ? AL.plural(f.services.length, 'svc', 'svcs') : null,
      text: `${f.name} ${f.service || ''} ${f.topic || ''}`.toLowerCase()
    };
  }
  function nodeItem(n, withSvc) {
    return {
      type: 'node', id: n.id, label: n.label || n.name, color: n.shared ? '#fb923c' : AL.kindColor(n), unused: !!n.unused, title: `${n.tag || ''} ${n.name}`,
      badge: n.shared ? 'shared' : withSvc && n.service ? n.service : (n.category === 'component' ? (AL.KIND_NAMES[n.kind] || n.kind) : null),
      text: `${n.name} ${n.label || ''} ${n.tag || ''} ${n.kind} ${n.service || ''} ${n.file || ''}`.toLowerCase()
    };
  }

  const SEV_COLOR = { error: '#ef4444', warn: '#f59e0b', info: '#60a5fa' };
  function findingItem(f, sys) {
    return {
      type: 'finding', id: f.id, node: f.node, label: f.method ? `${f.component}.${f.method}()` : (f.component || f.file || f.service || ''), color: SEV_COLOR[f.severity], title: `${f.title}: ${f.message}`,
      badge: `${sys && f.service ? f.service + ' ' : ''}${f.line ? ':' + f.line : ''}`,
      text: `${f.title} ${f.message} ${f.component} ${f.method} ${f.file} ${f.service || ''} ${f.rule}`.toLowerCase()
    };
  }

  // returns [{key,label,depth,items,children}]
  function tree() {
    const m = AL.state.model, sys = m.meta.mode === 'system';
    const out = [];
    if (SB.tab === 'flows') {
      const byKind = (flows, prefix, depth) => AL.FLOW_KIND_ORDER.filter(k => k !== 'e2e').map(k => {
        const fs = flows.filter(f => f.kind === k);
        return fs.length ? { key: `${prefix}|${k}`, label: AL.FLOW_KIND_NAMES[k] || k, depth, items: fs.map(flowItem), children: [] } : null;
      }).filter(Boolean);
      if (sys) {
        const e2e = m.flows.filter(f => f.kind === 'e2e');
        if (e2e.length) out.push({ key: 'f|e2e', label: 'End-to-end flows', depth: 0, items: e2e.map(flowItem), children: [] });
        for (const s of m.services) {
          const fs = m.flows.filter(f => f.kind !== 'e2e' && f.service === s.id);
          if (fs.length) out.push({ key: 'f|svc|' + s.id, label: s.name, depth: 0, items: [], children: byKind(fs, 'f|svc|' + s.id, 1) });
        }
      } else out.push(...byKind(m.flows, 'f', 0));
    } else if (SB.tab === 'components') {
      const comps = m.nodes.filter(n => n.category === 'component');
      const byGroup = (list, prefix, depth) => {
        const groups = new Map();
        for (const n of list) { const g = n.group || '_'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(n); }
        return Array.from(groups.entries()).map(([g, ns]) => {
          const gr = AL.idx.groups.get(g);
          ns.sort((a, b) => (a.unused - b.unused) || (b.entry - a.entry) || a.name.localeCompare(b.name));
          return { key: `${prefix}|${g}`, label: gr ? gr.label || gr.name : 'other', depth, items: ns.map(n => nodeItem(n)), children: [] };
        }).sort((a, b) => a.label.localeCompare(b.label));
      };
      if (sys) for (const s of m.services) { const list = comps.filter(n => n.service === s.id); if (list.length) out.push({ key: 'c|' + s.id, label: s.name, depth: 0, items: [], children: byGroup(list, 'c|' + s.id, 1) }); }
      else out.push(...byGroup(comps, 'c', 0));
    } else if (SB.tab === 'findings') {
      const all = (m.findings || []).filter(f => f.node);
      const SEV = [['error', 'Errors'], ['warn', 'Warnings'], ['info', 'Notes']];
      const bySeverity = (fs, prefix, depth) => {
        const groups = [];
        for (const [s, label] of SEV) {
          const list = fs.filter(f => f.severity === s);
          if (!list.length) continue;
          const byRule = new Map();
          for (const f of list) { if (!byRule.has(f.title)) byRule.set(f.title, []); byRule.get(f.title).push(f); }
          groups.push({ key: `${prefix}|${s}`, label, depth, items: [], children: Array.from(byRule.entries()).map(([t, l]) => ({ key: `${prefix}|${s}|${t}`, label: t, depth: depth + 1, items: l.map(f => findingItem(f, sys)), children: [] })) });
        }
        return groups;
      };
      // security findings come from a host (kind: 'security'); with any present, split the tab in two
      const sec = all.filter(f => f.kind === 'security'), logic = all.filter(f => f.kind !== 'security');
      if (sec.length) {
        out.push({ key: 'f!sec', label: 'Security', depth: 0, items: [], children: bySeverity(sec, 'f!sec', 1) });
        if (logic.length) out.push({ key: 'f!logic', label: 'Logic', depth: 0, items: [], children: bySeverity(logic, 'f!logic', 1) });
      } else out.push(...bySeverity(logic, 'f!', 0));
    } else {
      const ext = m.nodes.filter(n => n.category === 'external');
      const shared = ext.filter(n => n.shared);
      if (shared.length) out.push({ key: 'x|shared', label: 'Shared topics & queues', depth: 0, items: shared.map(n => nodeItem(n)), children: [] });
      for (const k of Object.keys(AL.EXTERNAL_KIND_NAMES)) {
        const list = ext.filter(n => !n.shared && n.kind === k).sort((a, b) => a.name.localeCompare(b.name));
        if (list.length) out.push({ key: 'x|' + k, label: AL.EXTERNAL_KIND_NAMES[k], depth: 0, items: list.map(n => nodeItem(n, sys)), children: [] });
      }
    }
    return out;
  }

  function count(g) { return g.items.length + g.children.reduce((a, c) => a + count(c), 0); }
  function filter(g, q) {
    const items = g.items.filter(i => i.text.includes(q) || i.label.toLowerCase().includes(q));
    const children = g.children.map(c => filter(c, q)).filter(Boolean);
    return items.length || children.length ? Object.assign({}, g, { items, children }) : null;
  }
  function isSel(it) { if (it.type === 'finding') return AL.state.finding === it.id; const s = AL.state.sel; return !!s && s.type === it.type && s.id === it.id; }
  function containsSel(g) { return g.items.some(isSel) || g.children.some(containsSel); }

  function itemEl(it) {
    const e = el('div', { class: `item${it.unused ? ' unused' : ''}${isSel(it) ? ' selected' : ''}`, 'data-type': it.type, 'data-id': it.id, title: it.title || it.label }, [
      it.verb ? el('span', { class: 'verb', text: it.verb }) : el('span', { class: 'dot', style: `background:${it.color}` }),
      it.type === 'finding' ? el('span', { class: 'label' }, it.label.split(/(?<=\.)/).flatMap((p, i) => i ? [el('wbr'), p] : [p])) : el('span', { class: 'label', text: it.label }),
      it.badge ? el('span', { class: 'badge', text: it.badge }) : null
    ]);
    if (it.type === 'finding') e.addEventListener('click', () => AL.app.select({ type: 'node', id: it.node }, { center: true, from: 'sidebar', finding: it.id }));
    else e.addEventListener('click', () => AL.app.select({ type: it.type === 'flow' ? 'flow' : 'node', id: it.id }, { center: true, from: 'sidebar' }));
    e.addEventListener('dblclick', () => { if (it.type === 'flow') AL.player.play(); });
    return e;
  }

  function groupEl(g, searching) {
    const folded = !searching && SB.folded.has(g.key);
    const head = el('div', { class: 'sgroup-head' }, [el('span', { class: 'chev', text: '▾' }), el('span', { class: 't', text: g.label, title: g.label }), el('span', { class: 'n', text: String(count(g)) })]);
    const body = el('div', { class: 'sgroup-body' });
    const wrap = el('div', { class: `sgroup depth${g.depth}${folded ? ' folded' : ''}`, 'data-key': g.key }, [head, body]);
    head.addEventListener('click', () => { if (SB.folded.has(g.key)) SB.folded.delete(g.key); else SB.folded.add(g.key); AL.store.set('folded', Array.from(SB.folded)); SB.render(); });
    if (folded) {
      // keep the selected item visible even when its group is folded
      const sel = [];
      const collect = x => { for (const i of x.items) if (isSel(i)) sel.push(i); x.children.forEach(collect); };
      collect(g);
      sel.forEach(i => body.appendChild(itemEl(i)));
    } else {
      for (const c of g.children) body.appendChild(groupEl(c, searching));
      for (const i of g.items) body.appendChild(itemEl(i));
    }
    return wrap;
  }

  SB.render = function () {
    const list = AL.$('#side-list');
    const m = AL.state.model;
    AL.$$('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === SB.tab));
    if (!m) { list.innerHTML = ''; return; }
    AL.$('#count-flows').textContent = m.flows.length;
    AL.$('#count-components').textContent = m.nodes.filter(n => n.category === 'component').length;
    AL.$('#count-external').textContent = m.nodes.filter(n => n.category === 'external').length;
    const fs = m.findings || [], bad = fs.filter(f => f.severity !== 'info').length;
    const fc = AL.$('#count-findings'); fc.textContent = fs.length; fc.classList.toggle('alert', fs.some(f => f.severity === 'error'));
    fc.title = `${bad} errors and warnings, ${fs.length - bad} notes`;
    const scroll = list.scrollTop;
    list.innerHTML = '';
    const q = SB.query.trim().toLowerCase();
    let groups = tree();
    if (q) groups = groups.map(g => filter(g, q)).filter(Boolean);
    if (!groups.length) list.appendChild(el('div', { class: 'empty-note', text: q ? 'Nothing matches.' : SB.tab === 'findings' ? 'No likely bugs found by the logic checks.' : 'Nothing here.' }));
    for (const g of groups) list.appendChild(groupEl(g, !!q));
    list.scrollTop = scroll;
    SB.renderWarnings();
  };

  SB.renderWarnings = function () {
    const box = AL.$('#warnings'); box.innerHTML = '';
    const ws = (AL.state.model && AL.state.model.warnings) || [];
    for (const w of ws) {
      const e = el('div', { class: `warn-item${w.level === 'warn' ? '' : ' info'}`, text: (w.level === 'warn' ? '⚠ ' : 'ℹ ') + w.text });
      if (w.node) e.addEventListener('click', () => AL.app.select({ type: 'node', id: w.node }, { center: true }));
      box.appendChild(e);
    }
  };

  // scroll the selected item into view (after a canvas selection)
  SB.reveal = function () {
    const s = AL.$('#side-list .item.selected');
    if (s) s.scrollIntoView({ block: 'nearest' });
  };

  SB.setTab = function (t) { SB.tab = t; AL.store.set('tab', t); SB.render(); SB.reveal(); };
  SB.collapseAll = function () {
    const keys = []; const walk = g => { keys.push(g.key); g.children.forEach(walk); };
    tree().forEach(walk); keys.forEach(k => SB.folded.add(k)); AL.store.set('folded', Array.from(SB.folded)); SB.render();
  };
  SB.expandAll = function () {
    const walk = g => { SB.folded.delete(g.key); g.children.forEach(walk); };
    tree().forEach(walk); AL.store.set('folded', Array.from(SB.folded)); SB.render();
  };

  SB.init = function () {
    AL.$$('.tab').forEach(b => b.addEventListener('click', () => SB.setTab(b.dataset.tab)));
    const s = AL.$('#search');
    s.addEventListener('input', () => { SB.query = s.value; SB.render(); });
    s.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') { s.value = ''; SB.query = ''; SB.render(); s.blur(); ev.stopPropagation(); }
      if (ev.key === 'Enter') { const first = AL.$('#side-list .item'); if (first) first.click(); }
    });
    AL.$('#btn-collapse-all').addEventListener('click', SB.collapseAll);
    AL.$('#btn-expand-all').addEventListener('click', SB.expandAll);
  };
})(window.AL);
