'use strict';
// Folder picker modal: drive/folder browser, Home star, recent projects, saved systems, service selection.
(function (AL) {
  const PK = AL.picker = { path: null, data: null, selected: [], settings: null };
  const el = AL.el;

  PK.open = async function () {
    if (AL.offline) { AL.toast('Opening folders needs the ArchLens server (this is an offline export)'); return; }
    AL.$('#picker').classList.remove('hidden');
    try { PK.settings = await AL.api('/api/settings'); } catch (e) { PK.settings = null; }
    PK.setTab(AL.store.get('pickerTab', 'folders'));
    const start = AL.store.get('pickerPath', null) || (PK.settings && PK.settings.effectiveHome) || '';
    await PK.go(start);
    PK.loadSide();
  };
  PK.setTab = function (t) {
    AL.store.set('pickerTab', t);
    AL.$$('.pk-tab').forEach(b => b.classList.toggle('active', b.dataset.pktab === t));
    AL.$('#pk-folders').classList.toggle('hidden', t !== 'folders');
    AL.$('#pk-github').classList.toggle('hidden', t !== 'github');
    if (t === 'github') AL.github.show();
  };
  PK.close = function () { AL.$('#picker').classList.add('hidden'); };
  PK.isOpen = () => !AL.$('#picker').classList.contains('hidden');

  PK.go = async function (p) {
    const list = AL.$('#pk-list');
    try {
      const d = await AL.api(`/api/fs/list?path=${encodeURIComponent(p || '')}`);
      PK.data = d; PK.path = d.path;
      if (d.path) AL.store.set('pickerPath', d.path);
      renderPath(); renderList(); list.scrollTop = 0;
    } catch (e) {
      if (p) { AL.toast(e.message, 'error'); if (!PK.data) return PK.go(''); }
      else list.innerHTML = `<div class="pk-err">${AL.esc(e.message)}</div>`;
    }
  };

  function sepOf(p) { return p.includes('\\') && !p.startsWith('/') ? '\\' : '/'; }
  function renderPath() {
    const d = PK.data, crumbs = AL.$('#pk-crumbs');
    crumbs.innerHTML = '';
    if (!d.path) { crumbs.appendChild(el('span', { text: 'Computer' })); }
    else {
      const sep = sepOf(d.path);
      const parts = d.path.split(/[\\/]/).filter(Boolean);
      const unix = d.path.startsWith('/');
      if (unix) crumbs.appendChild(el('a', { text: '/', onclick: () => PK.go('/') }));
      parts.forEach((part, i) => {
        const target = unix ? '/' + parts.slice(0, i + 1).join('/') : (i === 0 ? part + sep : parts.slice(0, i + 1).join(sep));
        if (i > 0) crumbs.appendChild(el('span', { class: 'sep', text: sep }));
        crumbs.appendChild(el('a', { text: part, onclick: () => PK.go(target) }));
      });
    }
    AL.$('#pk-up').disabled = d.parent == null;
    const star = AL.$('#pk-home');
    const isHome = PK.settings && PK.settings.home && d.path && samePath(PK.settings.home, d.path);
    star.classList.toggle('on', !!isHome);
    star.title = isHome ? 'This folder is Home. Click to reset Home to your user folder' : 'Mark this folder as Home';
    star.disabled = !d.path;
    const drives = AL.$('#pk-drives'); drives.innerHTML = '';
    if ((d.drives || []).length > 1) for (const dr of d.drives) drives.appendChild(el('button', { text: dr, onclick: () => PK.go(dr) }));
    AL.$('#pk-open').disabled = !d.path;
    AL.$('#pk-open').textContent = d.project ? 'Open this project' : 'Open this folder';
  }
  const samePath = (a, b) => String(a).replace(/[\\/]+$/, '').toLowerCase() === String(b).replace(/[\\/]+$/, '').toLowerCase();
  const isSelected = p => PK.selected.some(x => samePath(x, p));

  function renderList() {
    const list = AL.$('#pk-list');
    list.innerHTML = '';
    const d = PK.data;
    if (!d.entries.length) { list.appendChild(el('div', { class: 'empty-note', text: 'No sub-folders.' })); return; }
    for (const e of d.entries) {
      const row = el('div', { class: 'pk-row', title: e.path });
      if (e.project) {
        const cb = el('input', { type: 'checkbox', title: 'Select for a system' });
        cb.checked = isSelected(e.path);
        // toggling a checkbox only updates the selection, never re-renders the list (keeps the scroll position)
        cb.addEventListener('click', ev => { ev.stopPropagation(); toggleSel(e.path, cb.checked); });
        row.appendChild(cb);
      } else row.appendChild(el('span', { class: 'chk-ph' }));
      row.appendChild(el('span', { class: 'nm', text: (e.drive ? '💽 ' : '📁 ') + e.name }));
      if (e.project) row.appendChild(el('span', { class: 'proj', text: 'project' }));
      row.addEventListener('click', () => PK.go(e.path));
      list.appendChild(row);
    }
  }

  function toggleSel(p, on) {
    if (on && !isSelected(p)) PK.selected.push(p);
    if (!on) PK.selected = PK.selected.filter(x => !samePath(x, p));
    renderSelected();
  }
  function renderSelected() {
    const box = AL.$('#pk-selected'); box.innerHTML = '';
    if (!PK.selected.length) box.appendChild(el('div', { text: 'Tick project folders to combine them into a system.' }));
    for (const p of PK.selected) box.appendChild(el('div', { title: p, text: '• ' + p.split(/[\\/]/).filter(Boolean).pop() }));
    const btn = AL.$('#pk-system');
    btn.textContent = `Open as system (${PK.selected.length})`;
    btn.disabled = !PK.selected.length;
    AL.$('#pk-save').disabled = !PK.selected.length;
    // sync visible checkboxes without rebuilding rows
    AL.$$('#pk-list .pk-row').forEach(r => { const cb = r.querySelector('input[type=checkbox]'); if (cb) cb.checked = isSelected(r.title); });
  }

  PK.loadSide = async function () {
    renderSelected();
    const rec = AL.$('#pk-recent'), sys = AL.$('#pk-systems');
    try {
      const items = await AL.api('/api/recent');
      rec.innerHTML = '';
      if (!items.length) rec.appendChild(el('div', { class: 'empty-note', text: 'Nothing yet.' }));
      for (const r of items) {
        const sub = r.kind === 'system' ? `${r.paths.length} services` : r.kind === 'github' ? `GitHub${r.private ? ' · private' : ''}${r.ref ? ' · ' + r.ref : ''}` : r.path;
        const row = el('div', { class: 'r', title: (r.paths || [r.path]).join('\n') }, [
          el('span', { text: r.kind === 'system' ? '🧩' : r.kind === 'github' ? '🐙' : '📁' }),
          el('span', { class: 't' }, [el('b', { text: r.name }), el('small', { text: sub })]),
          el('button', { class: 'x', title: 'Remove from recent', text: '×', onclick: async ev => { ev.stopPropagation(); await AL.api(`/api/recent?key=${encodeURIComponent(r.key)}`, { method: 'DELETE' }); PK.loadSide(); } })
        ]);
        row.addEventListener('click', () => { PK.close(); if (r.kind === 'github') AL.app.loadGithub(r.repo, r.ref); else r.kind === 'system' ? AL.app.loadSystem(r.paths, r.name) : AL.app.loadProject(r.path); });
        rec.appendChild(row);
      }
    } catch (e) { rec.innerHTML = `<div class="pk-err">${AL.esc(e.message)}</div>`; }
    try {
      const items = await AL.api('/api/systems');
      sys.innerHTML = '';
      if (!items.length) sys.appendChild(el('div', { class: 'empty-note', text: 'Select services and use “Save system”.' }));
      for (const s of items) {
        const row = el('div', { class: 'r', title: s.paths.join('\n') }, [
          el('span', { text: '🧩' }),
          el('span', { class: 't' }, [el('b', { text: s.name }), el('small', { text: `${s.paths.length} services` })]),
          el('button', { class: 'x', title: 'Delete saved system', text: '×', onclick: async ev => { ev.stopPropagation(); await AL.api(`/api/systems?name=${encodeURIComponent(s.name)}`, { method: 'DELETE' }); PK.loadSide(); } })
        ]);
        row.addEventListener('click', () => { PK.close(); AL.app.loadSystem(s.paths, s.name); });
        sys.appendChild(row);
      }
    } catch (e) { sys.innerHTML = `<div class="pk-err">${AL.esc(e.message)}</div>`; }
  };

  async function toggleHome() {
    const d = PK.data; if (!d || !d.path) return;
    const isHome = PK.settings && PK.settings.home && samePath(PK.settings.home, d.path);
    try {
      PK.settings = await AL.api('/api/settings', { method: 'POST', body: { home: isHome ? null : d.path } });
      AL.toast(isHome ? `Home reset to ${PK.settings.userHome}` : `Home set to ${d.path}`);
      renderPath();
    } catch (e) { AL.toast(e.message, 'error'); }
  }

  async function openCurrent() {
    const d = PK.data; if (!d || !d.path) return;
    PK.close();
    if (d.project) AL.app.loadProject(d.path);
    else AL.app.loadSystem([d.path], '');
  }

  async function addAll() {
    const d = PK.data; if (!d || !d.path) return;
    try {
      const r = await AL.api(`/api/discover?path=${encodeURIComponent(d.path)}`);
      if (!r.projects.length) { AL.toast('No projects found below this folder'); return; }
      for (const p of r.projects) toggleSel(p.path || p, true);
      if (!AL.$('#pk-sysname').value) AL.$('#pk-sysname').value = d.path.split(/[\\/]/).filter(Boolean).pop() || '';
      AL.toast(`Selected ${AL.plural(r.projects.length, 'project')}`);
    } catch (e) { AL.toast(e.message, 'error'); }
  }

  async function saveSystem() {
    const name = AL.$('#pk-sysname').value.trim();
    if (!name) { AL.$('#pk-sysname').focus(); AL.toast('Give the system a name'); return; }
    try { await AL.api('/api/systems', { method: 'POST', body: { name, paths: PK.selected } }); AL.toast(`Saved system “${name}”`); PK.loadSide(); } catch (e) { AL.toast(e.message, 'error'); }
  }

  async function native() {
    const btn = AL.$('#pk-native'); btn.disabled = true;
    try {
      const r = await AL.api('/api/pick');
      if (r.path) await PK.go(r.path);
      else if (r.error) AL.toast(r.error, 'error');
    } catch (e) { AL.toast(e.message, 'error'); }
    btn.disabled = false;
  }

  PK.init = function () {
    AL.$$('.pk-tab').forEach(b => b.addEventListener('click', () => PK.setTab(b.dataset.pktab)));
    AL.$('#pk-up').addEventListener('click', () => { if (PK.data && PK.data.parent != null) PK.go(PK.data.parent); });
    AL.$('#pk-home').addEventListener('click', toggleHome);
    AL.$('#pk-native').addEventListener('click', native);
    AL.$('#pk-open').addEventListener('click', openCurrent);
    AL.$('#pk-addall').addEventListener('click', addAll);
    AL.$('#pk-save').addEventListener('click', saveSystem);
    AL.$('#pk-system').addEventListener('click', () => { if (!PK.selected.length) return; PK.close(); AL.app.loadSystem(PK.selected.slice(), AL.$('#pk-sysname').value.trim()); });
    AL.$('#picker').addEventListener('mousedown', ev => { if (ev.target.id === 'picker') PK.close(); });
  };
})(window.AL);
