'use strict';
// GitHub pane of the picker: sign in (device flow, GitHub CLI, token), pick a repository and branch, scan it.
(function (AL) {
  const GH = AL.github = { status: null, repos: null, selected: null, branches: {}, query: '', flow: null };
  const el = AL.el;
  const box = () => AL.$('#pk-github');

  GH.show = async function () {
    box().innerHTML = '';
    box().appendChild(el('div', { class: 'empty-note', text: 'Checking GitHub sign-in…' }));
    try { GH.status = await AL.api('/api/github/status'); } catch (e) { box().innerHTML = ''; box().appendChild(el('div', { class: 'pk-err', text: e.message })); return; }
    render();
  };

  function render() {
    stopFlow();
    const s = GH.status;
    box().innerHTML = '';
    if (s.signedIn || s.envToken) return renderRepos();
    renderSignIn();
  }

  // ---------------------------------------------------------------- sign in
  function renderSignIn(err) {
    const s = GH.status;
    const wrap = el('div', { class: 'gh-signin' });
    if (err) wrap.appendChild(el('div', { class: 'pk-err', text: err }));

    // 1. device flow
    const dev = el('div', { class: 'gh-opt' }, [
      el('h4', {}, ['Sign in with GitHub', s.deviceFlow ? el('span', { class: 'rec', text: 'recommended' }) : null]),
      el('p', { text: 'You get a short code, approve it on github.com, and ArchLens can list and scan your repositories, private ones included.' })
    ]);
    if (s.deviceFlow) {
      dev.appendChild(el('div', { class: 'row' }, [el('button', { class: 'primary', text: 'Sign in with GitHub', onclick: startFlow }), el('span', { class: 'gh-note', text: `OAuth App ${s.clientId}` }), el('button', { class: 'link', text: 'change', onclick: () => setupApp(dev) })]));
    } else {
      dev.appendChild(el('button', { text: 'Set up GitHub sign-in (once, about a minute)', onclick: () => setupApp(dev) }));
    }
    wrap.appendChild(dev);

    // 2. GitHub CLI
    wrap.appendChild(el('div', { class: 'gh-opt' }, [
      el('h4', {}, ['Use your GitHub CLI login', s.ghCli && !s.deviceFlow ? el('span', { class: 'rec', text: 'quickest' }) : null]),
      el('p', { text: s.ghCli ? 'The GitHub CLI (gh) is installed. ArchLens can reuse the account you signed in with there.' : 'Not available: the GitHub CLI (gh) is not installed. With Homebrew: brew install gh, then gh auth login.' }),
      s.ghCli ? el('button', { text: 'Use GitHub CLI login', onclick: ev => run(ev.target, () => AL.api('/api/github/gh-cli', { method: 'POST' })) }) : null
    ]));

    // 3. token
    const tok = el('input', { type: 'password', placeholder: 'ghp_… or github_pat_…', autocomplete: 'off', spellcheck: 'false' });
    const save = ev => run(ev.target, () => AL.api('/api/github/token', { method: 'POST', body: { token: tok.value } }));
    tok.addEventListener('keydown', ev => { if (ev.key === 'Enter') save(ev); });
    wrap.appendChild(el('div', { class: 'gh-opt' }, [
      el('h4', { text: 'Paste a personal access token' }),
      el('p', {}, ['Create one on GitHub with read access to your repositories (', el('a', { href: 'https://github.com/settings/tokens/new?scopes=repo,read:org&description=ArchLens', target: '_blank', rel: 'noopener', text: 'classic token with repo scope' }), ', or a ', el('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener', text: 'fine-grained token' }), ' with read-only Contents and Metadata). It is stored only on this computer, in ~/.archlens/github.json.']),
      el('div', { class: 'row' }, [tok, el('button', { class: 'primary', text: 'Save token', onclick: save })])
    ]));

    // public repo without signing in
    wrap.appendChild(publicBox());
    box().appendChild(wrap);
  }

  function setupApp(card) {
    const id = el('input', { placeholder: 'Client ID, e.g. Ov23li…', value: GH.status.clientId || '', spellcheck: 'false' });
    const save = async ev => {
      try { await AL.api('/api/settings', { method: 'POST', body: { githubClientId: id.value.trim() } }); GH.status = await AL.api('/api/github/status'); render(); if (GH.status.deviceFlow) AL.toast('GitHub sign-in is set up'); }
      catch (e) { AL.toast(e.message, 'error'); }
    };
    card.querySelectorAll('.setup').forEach(x => x.remove());
    card.appendChild(el('div', { class: 'setup' }, [
      el('ol', {}, [
        el('li', {}, ['Open ', el('a', { href: 'https://github.com/settings/applications/new', target: '_blank', rel: 'noopener', text: 'New OAuth App' }), ' on GitHub.']),
        el('li', { text: 'Name: ArchLens. Homepage URL and callback URL: http://127.0.0.1:4173 (not used, but required).' }),
        el('li', { text: 'Tick “Enable Device Flow” and register the app.' }),
        el('li', { text: 'Copy the Client ID here. No client secret is needed.' })
      ]),
      el('div', { class: 'row' }, [id, el('button', { class: 'primary', text: 'Save', onclick: save })])
    ]));
    id.focus();
  }

  async function run(btn, fn) {
    btn.disabled = true;
    try { GH.status = await fn(); GH.repos = null; render(); AL.toast(`Signed in to GitHub as ${GH.status.login}`); }
    catch (e) { btn.disabled = false; renderSignIn(e.message); }
  }

  async function startFlow() {
    let f;
    try { f = await AL.api('/api/github/device/start', { method: 'POST' }); } catch (e) { renderSignIn(e.message); return; }
    GH.flow = f;
    box().innerHTML = '';
    const copy = () => { navigator.clipboard && navigator.clipboard.writeText(f.userCode).then(() => AL.toast('Code copied'), () => {}); };
    box().appendChild(el('div', { class: 'gh-signin' }, [el('div', { class: 'gh-opt' }, [
      el('h4', { text: 'Approve ArchLens on GitHub' }),
      el('p', { text: 'Enter this code on the GitHub page that just opened (it is copied to your clipboard):' }),
      el('div', { class: 'gh-code', text: f.userCode }),
      el('p', {}, ['Page did not open? Go to ', el('a', { href: f.verificationUri, target: '_blank', rel: 'noopener', text: f.verificationUri }), '.']),
      el('div', { class: 'row' }, [el('span', { class: 'gh-note', id: 'gh-wait', text: 'Waiting for approval…' }), el('button', { text: 'Cancel', onclick: () => { stopFlow(); renderSignIn(); } })])
    ])]));
    copy();
    window.open(f.verificationUri, '_blank', 'noopener');
    const started = Date.now();
    GH.flowTimer = setInterval(async () => {
      if (!GH.flow || GH.flow.id !== f.id) return;
      try {
        const r = await AL.api(`/api/github/device/poll?id=${encodeURIComponent(f.id)}`, { method: 'POST' });
        if (r.status === 'ok') { stopFlow(); GH.status = r; GH.repos = null; render(); AL.toast(`Signed in to GitHub as ${r.login}`); }
        else if (r.status === 'denied') { stopFlow(); renderSignIn('Sign-in was declined on GitHub.'); }
        else if (r.status === 'expired') { stopFlow(); renderSignIn('The code expired. Try again.'); }
        else { const w = AL.$('#gh-wait'); if (w) w.textContent = `Waiting for approval… ${Math.round((Date.now() - started) / 1000)} s`; }
      } catch (e) { stopFlow(); renderSignIn(e.message); }
    }, Math.max(2, f.interval) * 1000);
  }
  function stopFlow() { clearInterval(GH.flowTimer); GH.flowTimer = null; GH.flow = null; }

  // ---------------------------------------------------------------- any repository by name / URL
  function publicBox() {
    const inp = el('input', { placeholder: 'owner/repo or https://github.com/owner/repo', spellcheck: 'false' });
    const go = async () => {
      const v = inp.value.trim(); if (!v) { inp.focus(); return; }
      try { const r = await AL.api(`/api/github/resolve?q=${encodeURIComponent(v)}`); AL.picker.close(); AL.app.loadGithub(r.fullName, r.ref); }
      catch (e) { AL.toast(e.message, 'error'); }
    };
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') go(); });
    return el('div', { class: 'gh-opt' }, [
      el('h4', { text: 'Scan a repository by name' }),
      el('p', { text: GH.status && (GH.status.signedIn || GH.status.envToken) ? 'Any repository you can see, including ones that are not yours.' : 'Public repositories work without signing in.' }),
      el('div', { class: 'row' }, [inp, el('button', { class: 'primary', text: 'Scan', onclick: go })])
    ]);
  }

  // ---------------------------------------------------------------- repositories
  async function renderRepos() {
    const s = GH.status;
    const b = box();
    b.innerHTML = '';
    b.appendChild(el('div', { class: 'gh-user' }, [
      s.avatar ? el('img', { src: s.avatar, alt: '' }) : null,
      el('span', { class: 'who' }, [el('b', { text: s.login ? `Signed in as ${s.login}` : 'Using GITHUB_TOKEN from the environment' }), el('small', { text: { device: 'via GitHub sign-in', gh: 'via the GitHub CLI', token: 'with a personal access token' }[s.source] || '' })]),
      el('button', { text: '⟳', title: 'Reload the list', onclick: () => loadRepos(true) }),
      s.signedIn ? el('button', { text: 'Sign out', onclick: logout }) : null
    ]));
    const search = el('input', { type: 'search', placeholder: 'Filter repositories', value: GH.query, spellcheck: 'false' });
    search.addEventListener('input', () => { GH.query = search.value; renderList(); });
    search.addEventListener('keydown', ev => { if (ev.key === 'Enter') { const first = AL.$('#gh-list .gh-row'); if (first) first.click(); } });
    b.appendChild(el('div', { class: 'gh-search' }, [search]));
    b.appendChild(el('div', { id: 'gh-list', class: 'pk-list' }, [el('div', { class: 'empty-note', text: 'Loading your repositories…' })]));
    const branch = el('select', { id: 'gh-branch', title: 'Branch' });
    b.appendChild(el('div', { class: 'gh-actions' }, [
      el('span', { class: 'grow', id: 'gh-sel', text: 'Pick a repository. Double-click scans its default branch.' }),
      branch,
      el('button', { class: 'primary', id: 'gh-scan', text: 'Scan repository', disabled: true, onclick: scan })
    ]));
    b.appendChild(publicBox());
    setTimeout(() => search.focus(), 30);
    await loadRepos(false);
  }

  async function loadRepos(force) {
    const list = AL.$('#gh-list'); if (!list) return;
    if (!GH.repos || force) {
      list.innerHTML = ''; list.appendChild(el('div', { class: 'empty-note', text: 'Loading your repositories…' }));
      try { GH.repos = await AL.api(`/api/github/repos${force ? '?force=1' : ''}`); }
      catch (e) {
        list.innerHTML = ''; list.appendChild(el('div', { class: 'pk-err', text: e.message }));
        if (/no longer valid/.test(e.message)) { GH.status = await AL.api('/api/github/status'); }
        return;
      }
    }
    renderList();
  }

  const ago = iso => { const d = (Date.now() - new Date(iso)) / 1000; if (d < 3600) return `${Math.max(1, Math.round(d / 60))} min ago`; if (d < 86400) return `${Math.round(d / 3600)} h ago`; if (d < 86400 * 60) return `${Math.round(d / 86400)} days ago`; return new Date(iso).toLocaleDateString(); };
  function renderList() {
    const list = AL.$('#gh-list'); if (!list || !GH.repos) return;
    list.innerHTML = '';
    const q = GH.query.trim().toLowerCase();
    const items = GH.repos.filter(r => !q || `${r.fullName} ${r.description} ${r.language || ''}`.toLowerCase().includes(q));
    if (!items.length) list.appendChild(el('div', { class: 'empty-note', text: GH.repos.length ? 'No repository matches.' : 'This account has no repositories yet.' }));
    for (const r of items.slice(0, 400)) {
      const row = el('div', { class: `gh-row${GH.selected && GH.selected.fullName === r.fullName ? ' sel' : ''}`, title: r.url }, [
        el('span', { class: 'nm' }, [
          el('b', { text: r.fullName }), r.private ? el('span', { class: 'badge-priv', text: 'private' }) : null, r.archived ? el('span', { class: 'badge-arch', text: 'archived' }) : null, r.fork ? el('span', { class: 'badge-arch', text: 'fork' }) : null,
          r.description ? el('small', { text: r.description }) : null
        ]),
        el('span', { class: 'meta', text: [r.language, r.pushedAt ? ago(r.pushedAt) : ''].filter(Boolean).join(' · ') })
      ]);
      row.addEventListener('click', () => select(r));
      row.addEventListener('dblclick', () => { select(r); scan(); });
      list.appendChild(row);
    }
    if (items.length > 400) list.appendChild(el('div', { class: 'empty-note', text: `${items.length - 400} more: type to filter.` }));
  }

  async function select(r) {
    GH.selected = r;
    AL.$$('#gh-list .gh-row').forEach(x => x.classList.toggle('sel', x.title === r.url));
    AL.$('#gh-sel').textContent = `${r.fullName}${r.sizeKb ? ` · ${r.sizeKb > 1024 ? (r.sizeKb / 1024).toFixed(1) + ' MB' : r.sizeKb + ' KB'}` : ''}`;
    AL.$('#gh-scan').disabled = false;
    const sel = AL.$('#gh-branch');
    sel.innerHTML = ''; sel.appendChild(el('option', { value: '', text: r.defaultBranch }));
    try {
      const list = GH.branches[r.fullName] || (GH.branches[r.fullName] = await AL.api(`/api/github/branches?repo=${encodeURIComponent(r.fullName)}`));
      if (GH.selected !== r) return;
      sel.innerHTML = '';
      for (const b of [r.defaultBranch].concat(list.filter(x => x !== r.defaultBranch))) sel.appendChild(el('option', { value: b === r.defaultBranch ? '' : b, text: b }));
    } catch (e) { /* keep the default branch */ }
  }

  function scan() {
    const r = GH.selected; if (!r) return;
    const ref = AL.$('#gh-branch').value || null;
    AL.picker.close();
    AL.app.loadGithub(r.fullName, ref);
  }

  async function logout() {
    try { GH.status = await AL.api('/api/github/logout', { method: 'POST' }); GH.repos = null; GH.selected = null; render(); AL.toast('Signed out of GitHub'); }
    catch (e) { AL.toast(e.message, 'error'); }
  }
})(window.AL);
