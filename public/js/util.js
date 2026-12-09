'use strict';
// Shared helpers, constants and the global namespace.
window.AL = window.AL || {};
(function (AL) {
  const SVGNS = 'http://www.w3.org/2000/svg';
  AL.SVGNS = SVGNS;
  // Embedded in another app (index.html?embed=1): no server, the model arrives by postMessage.
  AL.embed = new URLSearchParams(location.search).get('embed') === '1' || !!window.ARCHLENS_EMBED;
  AL.offline = !!window.ARCHLENS_OFFLINE || AL.embed;

  AL.$ = (sel, root) => (root || document).querySelector(sel);
  AL.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  // el('div', {class:'x', onclick:fn, text:'hi'}, [children])
  AL.el = function (tag, attrs, children) {
    const e = document.createElement(tag);
    applyAttrs(e, attrs);
    appendKids(e, children);
    return e;
  };
  AL.svg = function (tag, attrs, children) {
    const e = document.createElementNS(SVGNS, tag);
    applyAttrs(e, attrs);
    appendKids(e, children);
    return e;
  };
  function applyAttrs(e, attrs) {
    if (!attrs) return;
    for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'text') e.textContent = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k === 'class') e.setAttribute('class', v);
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(e.dataset, v);
      else e.setAttribute(k, v === true ? '' : v);
    }
  }
  function appendKids(e, kids) {
    if (kids == null) return;
    for (const c of [].concat(kids)) {
      if (c == null || c === false) continue;
      e.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
  }

  AL.esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  AL.clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  AL.plural = (n, w, pl) => `${n} ${n === 1 ? w : (pl || w + 's')}`;
  AL.uniq = arr => Array.from(new Set(arr));

  // ---------- storage (never throws) ----------
  AL.store = {
    get(k, d) { try { const v = localStorage.getItem('archlens.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('archlens.' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  };

  // ---------- API ----------
  AL.api = async function (path, opts) {
    if (AL.offline) throw new Error('This is an offline export: the ArchLens server is not available');
    const o = Object.assign({}, opts || {});
    if (o.body && typeof o.body !== 'string') { o.body = JSON.stringify(o.body); o.headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {}); }
    const r = await fetch(path, o);
    const type = r.headers.get('content-type') || '';
    const data = type.includes('json') ? await r.json() : await r.text();
    if (!r.ok) throw new Error((data && data.error) || `HTTP ${r.status}`);
    return data;
  };

  // ---------- toasts ----------
  AL.toast = function (text, kind, ms) {
    const box = AL.$('#toasts');
    const t = AL.el('div', { class: 'toast' + (kind ? ' ' + kind : ''), text });
    box.appendChild(t);
    setTimeout(() => { t.style.transition = 'opacity .3s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 320); }, ms || (kind === 'error' ? 5200 : 3200));
  };

  // ---------- tooltip ----------
  let ttTimer = null;
  AL.tip = {
    show(html, ev) {
      const t = AL.$('#tooltip');
      t.innerHTML = html;
      t.classList.remove('hidden');
      AL.tip.move(ev);
    },
    move(ev) {
      if (!ev) return;
      const t = AL.$('#tooltip');
      const w = t.offsetWidth, h = t.offsetHeight;
      let x = ev.clientX + 14, y = ev.clientY + 16;
      if (x + w > innerWidth - 8) x = ev.clientX - w - 12;
      if (y + h > innerHeight - 8) y = ev.clientY - h - 12;
      t.style.left = Math.max(4, x) + 'px'; t.style.top = Math.max(4, y) + 'px';
    },
    hide() { clearTimeout(ttTimer); AL.$('#tooltip').classList.add('hidden'); },
    // attach a lazy tooltip to an element
    bind(elm, fn) {
      elm.addEventListener('mouseenter', ev => { const h = fn(); if (h) AL.tip.show(h, ev); });
      elm.addEventListener('mousemove', ev => AL.tip.move(ev));
      elm.addEventListener('mouseleave', () => AL.tip.hide());
    }
  };

  // ---------- text wrapping ----------
  // Splits a long identifier on . - _ / (keeping the separator at the end of a line) into at most maxLines lines.
  AL.wrapName = function (text, maxChars, maxLines) {
    text = String(text || '');
    maxLines = maxLines || 3;
    if (text.length <= maxChars) return { lines: [text], clipped: false };
    const parts = text.split(/(?<=[.\-_/ ])/);
    const lines = [];
    let cur = '';
    for (let p of parts) {
      while (p.length > maxChars) { // a single piece longer than a line: hard split
        if (cur) { lines.push(cur); cur = ''; }
        lines.push(p.slice(0, maxChars)); p = p.slice(maxChars);
      }
      if ((cur + p).length > maxChars && cur) { lines.push(cur); cur = p; } else cur += p;
    }
    if (cur) lines.push(cur);
    let clipped = false;
    if (lines.length > maxLines) {
      clipped = true;
      lines.length = maxLines;
      const last = lines[maxLines - 1];
      lines[maxLines - 1] = (last.length >= maxChars ? last.slice(0, maxChars - 1) : last) + '…';
    }
    return { lines, clipped };
  };
  // plain word wrap for summaries
  AL.wrapWords = function (text, maxChars, maxLines) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    const lines = []; let cur = '';
    for (const w of words) {
      if ((cur + ' ' + w).trim().length > maxChars && cur) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
    }
    if (cur) lines.push(cur);
    if (lines.length > maxLines) { lines.length = maxLines; const l = lines[maxLines - 1]; lines[maxLines - 1] = (l.length > maxChars - 1 ? l.slice(0, maxChars - 1) : l) + '…'; }
    return lines.map(l => l.length > maxChars ? l.slice(0, maxChars - 1) + '…' : l);
  };
  AL.short = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

  // ---------- link types ----------
  AL.TYPES = {
    http: { name: 'HTTP', color: '#60a5fa', dash: '', dur: 3.2, anim: 'Request travels to the server, the response comes back' },
    rpc: { name: 'RPC / gRPC', color: '#a78bfa', dash: '7 3 2 3', dur: 1.4, anim: 'Fast ping there and back' },
    msg: { name: 'Message', color: '#fbbf24', dash: '8 5', dur: 6.4, anim: 'Envelopes drift to the topic or queue (asynchronous)' },
    sql: { name: 'Database', color: '#34d399', dash: '', dur: 3.0, anim: 'A query goes out and rows come back' },
    call: { name: 'Internal call', color: '#94a3b8', dash: '', dur: 2.0, anim: 'A dot moves along the in-process call' },
    schedule: { name: 'Schedule', color: '#f472b6', dash: '2 4', dur: 3.0, anim: 'Clock ticks trigger the job' },
    auth: { name: 'Auth', color: '#2dd4bf', dash: '4 2 1 2', dur: 2.8, anim: 'A token is checked with the identity provider' },
    mail: { name: 'Mail', color: '#f87171', dash: '10 4 2 4', dur: 5.6, anim: 'A letter is delivered, with rings on arrival' }
  };
  AL.TYPE_ORDER = ['http', 'rpc', 'msg', 'sql', 'call', 'schedule', 'auth', 'mail'];

  AL.KINDS = {
    controller: '#3b82f6', listener: '#f59e0b', scheduler: '#ec4899', startup: '#8b5cf6', health: '#22c55e',
    service: '#64748b', processor: '#06b6d4', repository: '#10b981', client: '#6366f1', sender: '#f97316',
    database: '#34d399', queue: '#fbbf24', external: '#94a3b8', mail: '#f87171', idp: '#2dd4bf', actor: '#60a5fa', system: '#3d5a80'
  };
  AL.KIND_NAMES = {
    controller: 'Controller', listener: 'Listener', scheduler: 'Scheduler', startup: 'Startup', health: 'Health',
    service: 'Service', processor: 'Processor', repository: 'Repository', client: 'Client', sender: 'Sender'
  };
  AL.ENTRY_KINDS = new Set(['controller', 'listener', 'scheduler', 'startup', 'health']);
  AL.EXTERNAL_KIND_NAMES = { database: 'Databases', queue: 'Topics & queues', external: 'External systems', mail: 'Mail servers', idp: 'Identity providers' };
  AL.FLOW_KIND_NAMES = { e2e: 'End-to-end', http: 'HTTP endpoints', rpc: 'RPC operations', consumer: 'Message consumers', scheduled: 'Scheduled tasks', startup: 'Startup' };
  AL.FLOW_KIND_ORDER = ['e2e', 'http', 'rpc', 'consumer', 'scheduled', 'startup'];

  AL.kindColor = n => AL.KINDS[n.kind] || AL.KINDS[n.category] || '#64748b';

  // ---------- downloads ----------
  AL.download = function (name, data, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: type || 'application/octet-stream' });
    const a = AL.el('a', { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
  AL.fileSafe = s => String(s || 'archlens').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'archlens';

  // ---------- open in IDE ----------
  AL.serviceRoot = function (svcId) {
    const m = AL.state && AL.state.model; if (!m) return '';
    const s = m.services.find(x => x.id === svcId) || m.services[0];
    return s ? s.root : (m.meta.root || '');
  };
  // a service scanned from GitHub: its files open on github.com at the scanned commit
  AL.serviceGithub = function (svcId) {
    const m = AL.state && AL.state.model; if (!m) return null;
    const s = m.services.find(x => x.id === svcId) || m.services[0];
    return s && s.github ? s.github : null;
  };
  AL.githubUrl = function (svcId, file, line) {
    const g = AL.serviceGithub(svcId); if (!g || !file) return null;
    const p = [g.base, file].filter(Boolean).join('/').split('/').map(encodeURIComponent).join('/');
    return `https://github.com/${g.repo}/blob/${g.sha}/${p}${line ? '#L' + line : ''}`;
  };
  AL.openSource = async function (svcId, file, line) {
    if (!file) return;
    const gh = AL.githubUrl(svcId, file, line);
    if (gh) { window.open(gh, '_blank', 'noopener'); return; }
    if (AL.embed) { AL.app.postToHost({ type: 'archlens:open', service: svc, file, line: line || null }); return; }
    if (AL.offline) { AL.toast(`${file}:${line || 1} (open in IDE needs the ArchLens server)`); return; }
    try {
      const r = await AL.api(`/api/open?${new URLSearchParams({ root: AL.serviceRoot(svcId), file, line: line || 1 })}`);
      AL.toast(r.message || 'Opened');
    } catch (e) { AL.toast(e.message, 'error'); }
  };

  AL.isTyping = ev => { const t = ev.target; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable); };
})(window.AL);
