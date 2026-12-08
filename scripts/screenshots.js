'use strict';
// Headless check of the viewer: loads every fixture, exercises the main interactions,
// fails on any page error and writes screenshots to out/screenshots/.
//   node scripts/screenshots.js [--quick]
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.ARCHLENS_HOME = process.env.ARCHLENS_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-shots-'));
process.env.ARCHLENS_NO_IDE = '1';

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'screenshots');
const FIX = path.join(ROOT, 'fixtures');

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
  } finally {
    await browser.close();
    server.close();
  }
  if (errors.length) { console.error('\nPage errors:\n' + errors.join('\n')); process.exit(1); }
  console.log(`\nNo page errors. Screenshots in ${OUT}`);
}

main().catch(e => { console.error(e); process.exit(1); });
