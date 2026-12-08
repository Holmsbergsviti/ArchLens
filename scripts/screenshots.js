'use strict';
// Headless check of the viewer: loads every fixture, exercises the main interactions,
// fails on any page error and writes screenshots to out/screenshots/.
//   node scripts/screenshots.js [--quick]
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.ARCHLENS_HOME = process.env.ARCHLENS_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-shots-'));
process.env.ARCHLENS_NO_IDE = '1';
// never use real GitHub credentials here: the GitHub screens run against a stub (see stubGithub)
delete process.env.GITHUB_TOKEN; delete process.env.GH_TOKEN; delete process.env.ARCHLENS_GITHUB_CLIENT_ID;

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'screenshots');
const FIX = path.join(ROOT, 'fixtures');

// Fake GitHub API for the sign-in and repository screens: an account with a few repositories,
// one of which is the multi-service fixture.
function stubGithub() {
  const { execFileSync } = require('child_process');
  const tgz = execFileSync('tar', ['czf', '-', '-C', FIX, 'multi-service']);
  const SHA = 'c0ffee0000000000000000000000000000c0ffee';
  const real = global.fetch;
  const json = (b, h) => new Response(JSON.stringify(b), { status: 200, headers: Object.assign({ 'content-type': 'application/json' }, h || {}) });
  const repo = (name, extra) => Object.assign({ full_name: `octo-shop/${name}`, name, owner: { login: 'octo-shop' }, private: false, fork: false, archived: false, description: '', language: 'Java', default_branch: 'main', pushed_at: new Date(Date.now() - 3600e3 * 5).toISOString(), size: 840, html_url: `https://github.com/octo-shop/${name}` }, extra);
  const repos = [
    repo('shop-platform', { private: true, description: 'Orders, payments and notifications services', pushed_at: new Date(Date.now() - 600e3).toISOString() }),
    repo('catalog-api', { language: 'TypeScript', description: 'Product catalogue (Express + Prisma)' }),
    repo('booking-service', { private: true, language: 'Python', description: 'Room bookings on FastAPI and Celery' }),
    repo('inventory', { private: true, language: 'C#', description: 'Stock levels and restocking (ASP.NET Core)' }),
    repo('design-system', { language: 'TypeScript', description: 'Shared UI components', archived: true })
  ];
  global.fetch = async (url, o) => {
    const u = String(url);
    if (u.startsWith('https://github.com/login/device/code')) return json({ device_code: 'dev', user_code: 'WDJB-MJHT', verification_uri: 'https://github.com/login/device', interval: 1, expires_in: 900 });
    if (u.startsWith('https://github.com/login/oauth/access_token')) return json({ access_token: 'gho_' + 'x'.repeat(36) });
    if (!u.startsWith('https://api.github.com/')) return real(url, o);
    const p = u.slice('https://api.github.com'.length);
    if (p === '/user') return json({ login: 'octo-dev', name: 'Octo Dev', avatar_url: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 26 26"><circle cx="13" cy="13" r="13" fill="#6366f1"/><text x="13" y="18" font-size="13" text-anchor="middle" fill="white" font-family="sans-serif">O</text></svg>') }, { 'x-oauth-scopes': 'repo, read:org' });
    if (p.startsWith('/user/repos')) return json(/page=1\b/.test(p) ? repos : []);
    const m = /^\/repos\/octo-shop\/([\w.-]+)(\/.*)?$/.exec(p.split('?')[0]);
    const r = m && repos.find(x => x.name === m[1]);
    if (r && !m[2]) return json(r);
    if (r && m[2] === '/branches') return json([{ name: 'main' }, { name: 'develop' }, { name: 'feature/outbox' }]);
    if (r && m[2].startsWith('/commits/')) return new Response(SHA, { status: 200 });
    if (r && m[2].startsWith('/tarball/')) return new Response(tgz, { status: 200 });
    return new Response('{"message":"Not Found"}', { status: 404 });
  };
}

async function main() {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch (e) { console.error('Playwright is not installed: npm i -D playwright (or install it globally)'); process.exit(2); }
  fs.mkdirSync(OUT, { recursive: true });
  const { listen } = require('../src/server');
  const { server, url } = await listen(4300);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });

  const shot = async name => { await page.waitForTimeout(350); await page.screenshot({ path: path.join(OUT, name + '.png') }); console.log('  ' + name + '.png'); };
  const ready = async () => { await page.waitForSelector('#scene .node', { timeout: 20000 }); await page.waitForTimeout(500); };

  try {
    // empty state + picker
    await page.goto(url);
    await page.waitForTimeout(300);
    await shot('00-empty');
    await page.keyboard.press('o');
    await page.waitForSelector('#pk-list .pk-row, #pk-list .empty-note', { timeout: 5000 });
    await page.evaluate(p => AL.picker.go(p), FIX);
    await page.waitForTimeout(300);
    await shot('01-picker');
    await page.keyboard.press('Escape');

    for (const name of ['express', 'nest', 'fastapi', 'aspnet', 'kotlin', 'ktor']) {
      await page.goto(`${url}?path=${encodeURIComponent(path.join(FIX, name))}`);
      await ready();
      await shot(`10-${name}-details`);
    }

    // single service interactions (express)
    await page.goto(`${url}?path=${encodeURIComponent(path.join(FIX, 'express'))}`);
    await ready();
    await page.keyboard.press('1'); await ready(); await shot('11-express-landscape');
    await page.keyboard.press('2'); await ready(); await shot('12-express-components');
    await page.keyboard.press('3'); await ready();
    await page.click('#scene .node.k-service');
    await shot('13-express-select-node');
    await page.keyboard.press('Escape');
    await page.keyboard.press('l'); await ready(); await shot('14-express-labels'); await page.keyboard.press('l'); await ready();
    await page.keyboard.press(']');
    await page.waitForTimeout(400);
    await shot('15-express-flow-selected');
    await page.keyboard.press(' ');
    await page.waitForTimeout(1200);
    await shot('16-express-flow-step1');
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(900);
    await shot('17-express-flow-step3');
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    await page.keyboard.press('?'); await shot('18-help');
    await page.click('[data-helpmode=overlay]'); await shot('19-help-overlay');
    await page.click('[data-helpmode=normal]'); await page.keyboard.press('Escape');
    await page.keyboard.press('z'); await page.click('#scene .node.k-controller'); await shot('20-fullscreen'); await page.keyboard.press('Escape');
    await page.click('#legend .legend-head button'); await shot('21-legend-horizontal'); await page.click('#legend .legend-head button');

    // system mode
    await page.goto(`${url}?system=1&path=${encodeURIComponent(path.join(FIX, 'multi-service'))}`);
    await ready();
    await shot('30-system-landscape');
    await page.dblclick('#scene .node.service-collapsed');
    await ready(); await shot('31-system-expanded');
    await page.keyboard.press('Escape'); await ready();
    await page.keyboard.press('2'); await ready(); await shot('32-system-components');
    await page.keyboard.press('3'); await ready(); await shot('33-system-details');
    await page.keyboard.press('1'); await ready();
    await page.keyboard.press(']'); await page.waitForTimeout(400); await shot('34-system-e2e-flow');
    await page.keyboard.press(' ');
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(900); await shot('35-system-e2e-step');
    await page.keyboard.press('3'); await ready(); await page.waitForTimeout(500); await shot('36-system-e2e-step-details');
    await page.click('.tab[data-tab=external]'); await shot('37-system-external');
    await page.evaluate(() => AL.app.select({ type: 'node', id: 'shared:topic:orders.created' }, { center: true }));
    await page.waitForTimeout(800); await shot('38-system-shared-topic');

    // logic checks
    await page.keyboard.press('Escape'); await page.keyboard.press('2'); await ready();
    await page.click('.tab[data-tab=findings]'); await shot('40-system-findings');
    await page.click('#side-list .item[data-type=finding]'); await page.waitForTimeout(900); await shot('41-finding-selected');
    await page.evaluate(() => AL.app.select({ type: 'node', id: 'order-service:OrderService' }, { center: true }));
    await page.waitForTimeout(700);
    await page.click('#details-body .lg-toggle'); await shot('42-method-logic');
    await page.goto(`${url}?path=${encodeURIComponent(path.join(FIX, 'fastapi'))}`); await ready();
    await page.evaluate(() => AL.app.select({ type: 'node', id: 'fastapi:BookingService' }, { center: true }));
    await page.waitForTimeout(700);
    for (const b of await page.$$('#details-body .lg-toggle')) await b.click();
    await page.evaluate(() => { const e = document.querySelector('#details-body .lg-row.sev-error'); if (e) e.scrollIntoView({ block: 'center' }); });
    await shot('43-solver-dead-branch');

    // GitHub: sign in, pick a repository, scan it
    stubGithub();
    await page.context().route('https://github.com/**', r => r.abort());
    await page.goto(url); await page.waitForTimeout(300);
    await page.click('#btn-empty-github'); await page.waitForSelector('.gh-signin');
    await shot('50-github-signin');
    process.env.ARCHLENS_GITHUB_CLIENT_ID = 'Ov23liDemoClient';
    await page.click('.pk-tab[data-pktab=folders]'); await page.click('.pk-tab[data-pktab=github]'); await page.waitForSelector('.gh-signin');
    await page.click('.gh-opt button.primary');
    await page.waitForSelector('.gh-code'); await shot('51-github-device-code');
    await page.waitForSelector('.gh-row', { timeout: 10000 }); await page.waitForTimeout(300);
    await page.click('.gh-row'); await page.waitForTimeout(400);
    await shot('52-github-repos');
    await page.click('#gh-scan'); await ready(); await page.waitForTimeout(400);
    await shot('53-github-scanned');
    delete process.env.ARCHLENS_GITHUB_CLIENT_ID;
  } finally {
    await browser.close();
    server.close();
  }
  if (errors.length) { console.error('\nPage errors:\n' + errors.join('\n')); process.exit(1); }
  console.log(`\nNo page errors. Screenshots in ${OUT}`);
}

main().catch(e => { console.error(e); process.exit(1); });
