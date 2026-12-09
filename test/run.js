'use strict';
// Test suite: node test/run.js  (uses node:test, no extra dependencies)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.ARCHLENS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-test-'));
process.env.ARCHLENS_NO_IDE = '1';

const analyzer = require('../src/analyzer');
const { describe: describeSchedule } = require('../src/analyzer/schedule');
const FIX = path.join(__dirname, '..', 'fixtures');

const cache = {};
const model = name => cache[name] || (cache[name] = analyzer.analyze(path.join(FIX, name)));
const comp = (m, name) => m.nodes.find(n => n.category === 'component' && n.name === name);
const types = m => new Set(m.links.map(l => l.type));
const flowNames = m => m.flows.map(f => f.name);

function checkInvariants(m) {
  const ids = new Set(m.nodes.map(n => n.id));
  for (const l of m.links) { assert.ok(ids.has(l.from), `link from ${l.from}`); assert.ok(ids.has(l.to), `link to ${l.to}`); }
  for (const f of m.flows) for (const s of f.steps) { assert.ok(ids.has(s.from), `step from ${s.from}`); assert.ok(ids.has(s.to), `step to ${s.to}`); assert.ok(s.type && s.text != null); }
  const groups = new Set(m.groups.map(g => g.id));
  for (const n of m.nodes.filter(n => n.category === 'component')) {
    assert.ok(groups.has(n.group), `${n.name} has a group`);
    assert.ok(n.tag && n.summary, `${n.name} has tag and summary`);
    for (const mt of n.methods || []) assert.ok(mt.line > 0, `${n.name}.${mt.name} has a line`);
  }
  assert.ok(m.groups.length >= 2, 'at least two groups');
}

test('schedules in plain English', () => {
  assert.equal(describeSchedule('*/5 * * * * MON-FRI', 'cron'), 'every 5 seconds on weekdays');
  assert.equal(describeSchedule('0 0 9-17 * * MON-FRI', 'cron'), 'every hour from 09:00 to 17:00 on weekdays');
  assert.match(describeSchedule('0 0 10 ? * 6#3 *', 'cron'), /third Friday/);
  assert.equal(describeSchedule('60000', 'fixedDelay'), '1 minute after the previous run finishes');
  assert.match(describeSchedule('@daily', 'cron'), /every day/);
  assert.match(describeSchedule('PT5M', 'every'), /5 minutes/);
  assert.match(describeSchedule('0 */2 * * *', 'cron'), /every 2 hours/);
});

test('express fixture', () => {
  const m = model('express');
  checkInvariants(m);
  assert.equal(m.meta.name, 'catalog-api');
  assert.equal(comp(m, 'products').kind, 'controller');
  assert.equal(comp(m, 'productRepository').kind, 'repository');
  assert.equal(comp(m, 'stock-consumer').kind, 'listener');
  assert.equal(comp(m, 'reindex').kind, 'scheduler');
  assert.ok(comp(m, 'legacyAudit').unused, 'legacyAudit is unused');
  assert.ok(!comp(m, 'productService').unused);
  for (const t of ['http', 'msg', 'sql', 'mail', 'schedule', 'call']) assert.ok(types(m).has(t), t);
  assert.ok(flowNames(m).includes('POST /api/products'));
  assert.ok(m.nodes.some(n => n.kind === 'database' && /PostgreSQL/.test(n.name)));
  const db = m.nodes.find(n => n.kind === 'database');
  assert.ok(!/secret/.test(JSON.stringify(db)), 'database password is masked');
  const post = m.flows.find(f => f.name === 'POST /api/products');
  assert.ok(post.steps.length >= 3);
  assert.equal(post.steps[0].type, 'http');
});

test('nest fixture', () => {
  const m = model('nest');
  checkInvariants(m);
  assert.equal(comp(m, 'OrdersController').kind, 'controller');
  assert.equal(comp(m, 'ShipmentListener').kind, 'listener');
  assert.equal(comp(m, 'OrderExpiryScheduler').kind, 'scheduler');
  assert.ok(m.nodes.some(n => n.kind === 'queue' && n.name === 'orders.created'));
  assert.ok(flowNames(m).some(n => /every 30 minutes/.test(n)));
});

test('fastapi fixture', () => {
  const m = model('fastapi');
  checkInvariants(m);
  assert.equal(comp(m, 'bookings').kind, 'controller');
  assert.equal(comp(m, 'BookingRepository').kind, 'repository');
  assert.ok(m.nodes.some(n => n.kind === 'idp'));
  assert.ok(types(m).has('auth'));
  assert.ok(m.flows.some(f => f.kind === 'startup'));
  assert.ok(flowNames(m).some(n => /every day at 03:00/.test(n)));
});

test('aspnet fixture', () => {
  const m = model('aspnet/Inventory.Api');
  checkInvariants(m);
  assert.equal(comp(m, 'ProductsController').kind, 'controller');
  assert.equal(comp(m, 'StockLowConsumer').kind, 'listener');
  assert.equal(comp(m, 'RestockWorker').kind, 'scheduler');
  assert.equal(comp(m, 'DatabaseHealthCheck').kind, 'health');
  assert.ok(m.nodes.some(n => n.kind === 'mail'));
  assert.ok(flowNames(m).includes('GET /api/stock/{sku}'), 'minimal API route');
  assert.ok(!/Password=(?!\*)/.test(JSON.stringify(m)), 'connection string password is masked');
});

test('kotlin fixture', () => {
  const m = model('kotlin');
  checkInvariants(m);
  assert.equal(comp(m, 'ShipmentController').kind, 'controller');
  assert.equal(comp(m, 'OrderPaidListener').kind, 'listener');
  assert.ok(m.nodes.some(n => n.kind === 'queue' && n.name === 'orders.paid'), '${...} placeholder resolved');
  assert.ok(flowNames(m).some(n => /1 minute after the previous run finishes/.test(n)));
});

test('ktor fixture', () => {
  const m = model('ktor');
  checkInvariants(m);
  assert.ok(flowNames(m).includes('POST /reviews'));
  assert.ok(types(m).has('sql'));
});

test('multi-service system', () => {
  const m = analyzer.analyzeParent(path.join(FIX, 'multi-service'), {});
  checkInvariants(m);
  assert.equal(m.meta.mode, 'system');
  assert.equal(m.services.length, 3);
  const shared = m.nodes.filter(n => n.shared).map(n => n.name).sort();
  assert.deepEqual(shared, ['orders.created', 'payments.completed']);
  const cross = m.links.find(l => l.cross);
  assert.ok(cross, 'cross-service link');
  assert.equal(cross.from, 'order-service:PaymentClient');
  assert.equal(cross.to, 'payment-service:PaymentController');
  const e2e = m.flows.filter(f => f.kind === 'e2e');
  assert.ok(e2e.length >= 1);
  assert.ok(e2e.some(f => f.services.length === 3), 'an end-to-end flow spans all three services');
  assert.ok(m.warnings.some(w => /notifications\.audit/.test(w.text)), 'topic without consumer warning');
  assert.ok(comp(m, 'LegacyExportService').unused);
  assert.ok(m.nodes.some(n => n.kind === 'database' && n.service === 'order-service'));
  assert.ok(m.nodes.some(n => n.kind === 'database' && n.service === 'payment-service'), 'databases stay per service');
});

test('discover finds the projects below a parent', () => {
  const found = analyzer.discover(path.join(FIX, 'multi-service')).map(p => path.basename(p.path)).sort();
  assert.deepEqual(found, ['notification-service', 'order-service', 'payment-service']);
});

test('cli argument parsing', () => {
  const { parseArgs } = require('../src/cli');
  const o = parseArgs(['a', 'b', '--name', 'Shop', '-o', 'm.json', '--html=x.html', '-p', '5000', '--no-open']);
  assert.deepEqual(o.dirs, ['a', 'b']);
  assert.equal(o.name, 'Shop'); assert.equal(o.out, 'm.json'); assert.equal(o.html, 'x.html'); assert.equal(o.port, 5000); assert.equal(o.open, false);
  assert.equal(parseArgs(['--system', 'p']).system, 'p');
  assert.throws(() => parseArgs(['--bogus']));
});

test('offline html export is self-contained', () => {
  const { buildOfflineHtml } = require('../src/export');
  const m = model('ktor');
  const html = buildOfflineHtml(m);
  assert.ok(html.includes('window.ARCHLENS_OFFLINE = true'));
  assert.ok(html.includes('"reviews-service"'));
  assert.ok(!/<script src=/.test(html), 'no external scripts');
  assert.ok(!/<link rel="stylesheet"/.test(html), 'no external stylesheets');
});

test('open in IDE refuses files outside the root', () => {
  const { openFile } = require('../src/ide');
  const { walk } = require('../src/analyzer/walk');
  const root = path.join(FIX, 'ktor');
  const file = walk(root).find(f => f.lang).rel;
  const r = openFile(root, file, 3);
  assert.equal(r.ok, true);
  assert.equal(r.line, 3);
  assert.throws(() => openFile(root, '../../package.json', 1), /outside/);
});

test('http server API', async () => {
  const { listen } = require('../src/server');
  const { server, url } = await listen(4500);
  try {
    const get = async (p, opts) => { const r = await fetch(url + p.replace(/^\//, ''), opts); return { status: r.status, body: await r.json() }; };
    const h = await get('/api/health');
    assert.equal(h.body.name, 'archlens');
    const ls = await get(`/api/fs/list?path=${encodeURIComponent(FIX)}`);
    assert.ok(ls.body.entries.some(e => e.name === 'express' && e.project));
    const a = await get(`/api/analyze?path=${encodeURIComponent(path.join(FIX, 'ktor'))}`);
    assert.equal(a.status, 200); assert.equal(a.body.meta.name, 'reviews-service');
    const s = await get(`/api/system?path=${encodeURIComponent(path.join(FIX, 'multi-service'))}&name=Shop`);
    assert.equal(s.body.meta.mode, 'system');
    const d = await get(`/api/discover?path=${encodeURIComponent(path.join(FIX, 'multi-service'))}`);
    assert.equal(d.body.projects.length, 3);
    const rec = await get('/api/recent');
    assert.ok(rec.body.length >= 2, 'recent projects recorded');
    const sv = await get('/api/systems', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Shop', paths: [path.join(FIX, 'express')] }) });
    assert.equal(sv.status, 200);
    assert.ok((await get('/api/systems')).body.some(x => x.name === 'Shop'));
    const st = await get('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ home: FIX }) });
    assert.equal(st.body.effectiveHome, FIX);
    const bad = await get('/api/analyze?path=/definitely/not/here');
    assert.equal(bad.status, 400);
    const cors = await fetch(url + 'api/health', { headers: { Origin: 'https://evil.example' } });
    assert.equal(cors.status, 403);
    const page = await fetch(url);
    assert.match(await page.text(), /ArchLens/);
    const trav = await fetch(url + '..%2f..%2fpackage.json');
    assert.notEqual(trav.status, 200);
  } finally { server.close(); }
});

// ---------------------------------------------------------------- logic checks
test('logic tree: branches, loops, try/catch, switch', () => {
  const logic = require('../src/analyzer/logic');
  const js = logic.parse(`
    if (a > 1) { x(); } else if (b) { y(); } else { return z; }
    for (const i of items) { save(i); }
    try { call(); } catch (e) { }
    switch (k) { case 1: one(); break; default: other(); }
    list.forEach(i => { touch(i); });`, 'js');
  assert.deepEqual(js.map(n => n.t), ['if', 'loop', 'try', 'switch', 'loop']);
  assert.equal(js[0].cond, 'a > 1');
  assert.equal(js[0].else[0].t, 'if');
  assert.equal(js[2].catches[0].empty, true);
  assert.equal(js[3].cases.length, 2);
  const py = logic.parse(`
if a:
    x()
elif b:
    y()
for i in items:
    save(i)
else:
    done()
try:
    call()
except ValueError:
    pass
def helper():
    return 1
z = 2`, 'python');
  assert.deepEqual(py.map(n => n.t), ['if', 'loop', 'try', 'stmt', 'stmt']);
  assert.equal(py[2].catches[0].empty, true);
  assert.ok(py[3].def, 'nested def is opaque');
});

test('condition solver', () => {
  const s = require('../src/analyzer/solver');
  const P = t => s.parseCondition(t).f;
  const sat = (...fs) => s.satisfiable(fs.map(P));
  assert.equal(sat('x > 5', 'x < 3'), false);
  assert.equal(sat('x > 0.5', 'x < 0.6'), true, 'reals, not integers');
  assert.equal(sat('a - b >= 10', 'a < b'), false);
  assert.equal(sat('status == "PAID"', 'status == "NEW"'), false);
  assert.equal(sat('o != null && o.total > 0', 'o == null'), false);
  assert.equal(sat('!(n <= 7)', 'n <= 7'), false);
  assert.equal(sat('nights <= 7', 'nights > 14'), false);
  assert.equal(sat('foo(x) && y', '!foo(x)'), false, 'opaque atoms');
  assert.equal(sat('not host in names', 'host'), true, 'membership is opaque, not a contradiction');
  assert.equal(sat('a ? b : c', '!b'), true, 'unparsed conditions never prove anything');
});

test('logic checks find the demo bugs in the fixtures', () => {
  const m = analyzer.analyzeParent(FIX, {});
  const has = (rule, comp, method) => m.findings.some(f => f.rule === rule && f.component === comp && f.method === method);
  assert.ok(has('publish-before-save', 'productService', 'restock'));
  assert.ok(has('write-in-loop', 'productService', 'importAll'));
  assert.ok(has('duplicate-case', 'productService', 'categoryLabel'));
  assert.ok(has('dead-branch', 'BookingService', 'price'));
  assert.ok(has('swallowed-exception', 'BookingService', 'cancel'));
  assert.ok(has('http-no-timeout', 'InventoryClient', 'availability'));
  assert.ok(has('can-go-negative', 'StockService', 'Ship'));
  assert.ok(has('remote-call-in-transaction', 'OrderService', 'placeOrder'));
  assert.ok(has('publish-in-transaction', 'OrderService', 'placeOrder'));
  assert.ok(has('swallowed-exception', 'PaymentService', 'charge'));
  assert.ok(has('unreachable-code', 'PaymentService', 'currencyFor'));
  // guarded code is not flagged
  assert.ok(!has('can-go-negative', 'StockService', 'Reserve'), 'Reserve checks the quantity first');
  assert.ok(!has('publish-before-save', 'StockService', 'Reserve'), 'the early-return branch does not reach the save');
  assert.ok(!m.findings.some(f => f.component === 'RestockWorker'), 'timer loops are not per-item loops');
  // the logic tree is in the model
  const os = comp(m, 'OrderService');
  const lg = os.methods.find(x => x.name === 'placeOrder').logic;
  assert.ok(lg.some(n => (n.fx || []).some(e => e.t === 'http')), 'effects are typed');
  assert.ok(m.findings.every(f => f.id && f.node && f.line > 0));
});

test('business-logic rules: rounding, day counts, races, lower bounds, seed code', () => {
  const s = require('../src/analyzer/solver');
  assert.equal(s.satisfiable([s.parseCondition('5 <= x <= 10').f, s.parseCondition('x < 0').f]), false, 'chained comparison');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-logic-'));
  fs.writeFileSync(path.join(dir, 'requirements.txt'), 'flask\n');
  const app = `from flask import Blueprint, request, g\nfrom .db import get_db, transaction\nbp = Blueprint("shop", __name__)\nMIN_TOPUP = 500\nMAX_TOPUP = 50000\n\n`;
  fs.writeFileSync(path.join(dir, 'bad.py'), app + [
    'def to_cents(value):', '    amount = float(value)', '    return int(amount * 100)', '',
    'def billable_days(start, end):', '    return (end - start).days', '',
    '@bp.route("/book", methods=("POST",))', 'def book():', '    qty = int(request.form.get("qty", "1"))', '    if qty > 10:', '        return "too many"', '    return str(qty * billable_days(None, None))', '',
    '@bp.route("/send", methods=("POST",))', 'def send():', '    db = get_db()', '    amount = to_cents(request.form.get("amount"))', '    if amount is None or amount <= 0:', '        return "no"',
    '    row = db.execute("SELECT balance FROM accounts WHERE id = ?", (g.uid,)).fetchone()', '    if row["balance"] < amount:', '        return "low"',
    '    with transaction(db):', '        db.execute("UPDATE accounts SET balance = ? WHERE id = ?", (row["balance"] - amount, g.uid))', '    return "ok"', ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'good.py'), app + [
    'def to_cents_ok(value):', '    amount = float(value)', '    return int(round(amount * 100))', '',
    'def nights(start, end):', '    return (end - start).days', '',
    'def rental_days_ok(start, end):', '    return (end - start).days + 1', '',
    '@bp.route("/book2", methods=("POST",))', 'def book2():', '    qty = int(request.form.get("qty", "1"))', '    if qty < 1 or qty > 10:', '        return "bad"', '    return str(qty * 3)', '',
    '@bp.route("/topup", methods=("POST",))', 'def topup():', '    amount = to_cents_ok(request.form.get("amount"))', '    if amount is None or not MIN_TOPUP <= amount <= MAX_TOPUP:', '        return "bad"', '    return str(amount * 2)', '',
    '@bp.route("/send2", methods=("POST",))', 'def send2():', '    db = get_db()', '    amount = to_cents_ok(request.form.get("amount"))', '    if amount is None or amount <= 0:', '        return "no"',
    '    with transaction(db):', '        cur = db.execute("UPDATE accounts SET balance = balance - ? WHERE id = ? AND balance >= ?", (amount, g.uid, amount))', '    return "ok"', ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'db.py'), [
    'import sqlite3', 'from contextlib import contextmanager', 'def get_db():', '    return sqlite3.connect("x.db")', '',
    '@contextmanager', 'def transaction(db):', '    db.execute("BEGIN IMMEDIATE")', '    yield', '    db.execute("COMMIT")', '',
    'def seed_demo(db):', '    for name in ["a", "b"]:', '        db.execute("INSERT INTO accounts (name) VALUES (?)", (name,))', '    balance = 100', '    balance -= 5000', ''].join('\n'));
  const m = analyzer.analyze(dir);
  const got = rule => m.findings.filter(f => f.rule === rule).map(f => `${f.file}:${f.method}`);
  assert.deepEqual(got('money-truncation'), ['bad.py:to_cents']);
  assert.deepEqual(got('day-off-by-one'), ['bad.py:billable_days']);
  assert.match(m.findings.find(f => f.rule === 'day-off-by-one').message, /Used by .*book\(\)/);
  assert.deepEqual(got('lost-update'), ['bad.py:send']);
  assert.deepEqual(got('missing-lower-bound'), ['bad.py:book']);
  assert.ok(!m.findings.some(f => f.file === 'db.py'), 'seed code is not flagged');
});

test('business-logic rules (JS): state bypass, 32-bit totals, zone-less dates, stacked codes, cross-file helpers', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-logic-js-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'shop', dependencies: { express: '4' } }));
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib', 'util.js'), [
    'const toInt = (n) => n | 0;',
    'function parseCount(value) {', '  const n = Number(value);', '  return Number.isSafeInteger(n) && n > 0 ? n : null;', '}',
    'function parseLoose(value) {', '  return Number(value);', '}',
    'function salesOpen(event, now = new Date()) {', '  return now <= new Date(`${event.sales_end}T23:59:59`);', '}',
    'function salesOpenUtc(event, now = new Date()) {', '  return now <= new Date(`${event.sales_end}T23:59:59Z`);', '}',
    'function codesOf(raw) {', "  return String(raw || '').split(',');", '}',
    'function uniqueCodesOf(raw) {', "  return Array.from(new Set(String(raw || '').split(',')));", '}',
    'module.exports = { toInt, parseCount, parseLoose, salesOpen, salesOpenUtc, codesOf, uniqueCodesOf };', ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'app.js'), [
    "const express = require('express');", "const { db } = require('./db');",
    "const { toInt, parseCount, parseLoose, codesOf, uniqueCodesOf } = require('./lib/util');",
    'const app = express();', 'const timezone = "UTC";',
    "app.post('/buy', (req, res) => {",
    '  const qty = parseCount(req.body.qty);', "  if (!qty) return res.status(400).end();", '  if (qty > 10) return res.status(400).end();',
    '  let total = toInt(req.body.price_cents * qty);',
    '  const codes = codesOf(req.body.promo);', '  for (const code of codes) {', '    total = applyPercent(total, 10);', '  }',
    '  res.json({ total });', '});',
    "app.post('/buy2', (req, res) => {",
    '  const qty = parseLoose(req.body.qty);', '  if (qty > 10) return res.status(400).end();',
    '  let total = Math.round(req.body.price_cents * qty);',
    '  const codes = uniqueCodesOf(req.body.promo);', '  for (const code of codes) {', '    total = applyPercent(total, 10);', '  }',
    '  res.json({ total });', '});',
    "app.post('/tickets/:id/checkin', (req, res) => {",
    "  const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(req.params.id);",
    "  if (!ticket) return res.status(404).end();",
    "  if (ticket.status === 'checked_in') return res.status(409).end();",
    "  db.prepare(\"UPDATE tickets SET status = 'checked_in' WHERE id = ?\").run(ticket.id);", '  res.end();', '});',
    "app.post('/tickets/:id/refund', (req, res) => {",
    "  const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(req.params.id);",
    "  if (!ticket) return res.status(404).end();",
    "  if (ticket.status !== 'paid') return res.status(409).end();",
    "  db.prepare(\"UPDATE tickets SET status = 'refunded' WHERE id = ?\").run(ticket.id);", '  res.end();', '});',
    'module.exports = app;', ''].join('\n'));
  const m = analyzer.analyze(dir);
  const got = rule => m.findings.filter(f => f.rule === rule).map(f => `${f.file}:${f.line}`);
  assert.deepEqual(got('state-bypass'), ['app.js:31'], 'check-in lets refunded tickets through; refund only accepts paid ones');
  assert.deepEqual(got('int32-overflow'), ['app.js:10']);
  assert.deepEqual(got('date-without-zone'), ['lib/util.js:10']);
  assert.deepEqual(got('discount-stacking'), ['app.js:12']);
  assert.deepEqual(got('missing-lower-bound'), ['app.js:19'], 'parseCount() returns only positive numbers; parseLoose() does not');
});

test('business-logic rules (Java): boxed ==, self-transfer, raw-quantity guard, units, invariants, @Transactional loops', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-logic-java-'));
  const pkg = path.join(dir, 'src', 'main', 'java', 'com', 'shop');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pom.xml'), '<project><artifactId>shop</artifactId><dependencies><dependency><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>');
  const w = (name, text) => fs.writeFileSync(path.join(pkg, name), 'package com.shop;\n' + text);
  w('Stock.java', 'public record Stock(long productId, int onHand, int reserved) {\n    public int available() {\n        return onHand - reserved;\n    }\n    public Stock withOnHand(int v) { return new Stock(productId, v, reserved); }\n    public Stock withReserved(int v) { return new Stock(productId, onHand, v); }\n}\n');
  w('Order.java', 'public record Order(Long id, Long createdBy, String status) {\n}\n');
  w('Product.java', 'public record Product(Long id, int unitsPerCase) {\n}\n');
  w('StockService.java', [
    'import org.springframework.stereotype.Service;', 'import org.springframework.transaction.annotation.Transactional;', 'import java.util.List;',
    '@Service', 'public class StockService {',
    '    private final StockRepository stock;', '    private final OrderRepository orders;',
    '    public StockService(StockRepository stock, OrderRepository orders) { this.stock = stock; this.orders = orders; }',
    '    @Transactional', '    public void approve(Long meId, long orderId) {', '        Order o = orders.find(orderId);',
    '        if (o.createdBy() == meId) {', '            throw new IllegalStateException("own order");', '        }', '        orders.approve(orderId);', '    }',
    '    @Transactional', '    public void approveOk(Long meId, long orderId) {', '        Order o = orders.find(orderId);',
    '        if (java.util.Objects.equals(o.createdBy(), meId)) {', '            throw new IllegalStateException("own order");', '        }', '        orders.approve(orderId);', '    }',
    '    @Transactional', '    public void reserve(long productId, int qty) {', '        Stock current = stock.lock(productId);',
    '        if (current.onHand() < qty) {', '            throw new IllegalStateException("short");', '        }', '        stock.save(current.withReserved(current.reserved() + qty));', '    }',
    '    @Transactional', '    public void reserveOk(long productId, int qty) {', '        Stock current = stock.lock(productId);',
    '        if (current.available() < qty) {', '            throw new IllegalStateException("short");', '        }', '        stock.save(current.withReserved(current.reserved() + qty));', '    }',
    '    @Transactional', '    public void transfer(long productId, long fromWarehouse, long toWarehouse, int qty) {',
    '        Stock source = stock.lock(productId, fromWarehouse);', '        Stock target = stock.lock(productId, toWarehouse);',
    '        stock.save(source.withOnHand(source.onHand() - qty));', '        stock.save(target.withOnHand(target.onHand() + qty));', '    }',
    '    @Transactional', '    public void transferOk(long productId, long fromWarehouse, long toWarehouse, int qty) {',
    '        if (fromWarehouse == toWarehouse) {', '            throw new IllegalArgumentException("same");', '        }',
    '        Stock source = stock.lock(productId, fromWarehouse);', '        Stock target = stock.lock(productId, toWarehouse);',
    '        stock.save(source.withOnHand(source.onHand() - qty));', '        stock.save(target.withOnHand(target.onHand() + qty));', '    }',
    '    @Transactional', '    public void receive(long productId, int cases) {', '        stock.addOnHand(productId, cases);', '    }',
    '    @Transactional', '    public void receiveOk(long productId, int cases, Product p) {', '        stock.addOnHand(productId, cases * p.unitsPerCase());', '    }',
    '    @Transactional', '    public void adjust(long productId, int delta) {', '        Stock current = stock.lock(productId);', '        int next = current.onHand() + delta;',
    '        if (next < current.reserved()) {', '            throw new IllegalStateException("uncovered");', '        }', '        stock.save(current.withOnHand(next));', '    }',
    '    @Transactional', '    public void count(long productId, int counted) {', '        Stock current = stock.lock(productId);', '        stock.save(current.withOnHand(counted));', '    }',
    '    @Transactional', '    public void saveAll(List<Stock> rows) {', '        for (Stock r : rows) {', '            stock.save(r);', '        }', '    }',
    '}', ''].join('\n'));
  w('StockRepository.java', 'import org.springframework.stereotype.Repository;\n@Repository\npublic class StockRepository {\n    public Stock lock(long p) { return null; }\n    public Stock lock(long p, long w) { return null; }\n    public void save(Stock s) { }\n    public void addOnHand(long p, int units) { }\n}\n');
  w('OrderRepository.java', 'import org.springframework.stereotype.Repository;\n@Repository\npublic class OrderRepository {\n    public Order find(long id) { return null; }\n    public void approve(long id) { }\n}\n');
  const m = analyzer.analyze(dir);
  const got = rule => m.findings.filter(f => f.rule === rule).map(f => f.method).sort();
  assert.deepEqual(got('boxed-equality'), ['approve']);
  assert.deepEqual(got('wrong-quantity-guard'), ['reserve']);
  assert.deepEqual(got('self-transfer'), ['transfer']);
  assert.deepEqual(got('unit-mismatch'), ['receive']);
  assert.deepEqual(got('invariant-gap'), ['count']);
  const loop = m.findings.find(f => f.rule === 'write-in-loop' && f.method === 'saveAll');
  assert.ok(loop && loop.severity === 'info' && !/partial/.test(loop.message), 'a loop inside @Transactional is a note, not a partial-save warning');
});

test('logic rules are general: same bugs with other names, in Python and JS', () => {
  // Python: wallets (balance/held), cartons with carton_size, move between accounts a/b
  const py = fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-general-py-'));
  fs.writeFileSync(path.join(py, 'requirements.txt'), 'flask\n');
  fs.writeFileSync(path.join(py, 'models.py'), [
    'class Wallet:', '    def __init__(self, balance, held):', '        self.balance = balance', '        self.held = held', '',
    '    @property', '    def spendable(self):', '        return self.balance - self.held', '',
    'class Sku:', '    carton_size = 24', ''].join('\n'));
  fs.writeFileSync(path.join(py, 'service.py'), [
    'from flask import Blueprint', 'from .repo import repo', 'bp = Blueprint("w", __name__)', '',
    '@bp.route("/hold", methods=("POST",))', 'def hold(wallet_id, amount):', '    w = repo.load(wallet_id)', '    if w.balance < amount:', '        raise ValueError("low")', '    w.held += amount', '    repo.store(w)', '',
    '@bp.route("/hold2", methods=("POST",))', 'def hold_ok(wallet_id, amount):', '    w = repo.load(wallet_id)', '    if w.spendable < amount:', '        raise ValueError("low")', '    w.held += amount', '    repo.store(w)', '',
    '@bp.route("/move", methods=("POST",))', 'def move(a, b, amount):', '    first = repo.load(a)', '    second = repo.load(b)', '    first.balance -= amount', '    second.balance += amount', '    repo.store(first)', '    repo.store(second)', '',
    '@bp.route("/move2", methods=("POST",))', 'def move_ok(a, b, amount):', '    if a == b:', '        raise ValueError("same")', '    first = repo.load(a)', '    second = repo.load(b)', '    first.balance -= amount', '    second.balance += amount', '',
    '@bp.route("/receive", methods=("POST",))', 'def receive(item, delivery):', '    item.stock_level += delivery.cartons', '    repo.store(item)', '',
    '@bp.route("/receive2", methods=("POST",))', 'def receive_ok(item, delivery, sku):', '    item.stock_level += delivery.cartons * sku.carton_size', '    repo.store(item)', ''].join('\n'));
  fs.writeFileSync(path.join(py, 'repo.py'), 'class Repo:\n    def load(self, i):\n        return None\n    def store(self, x):\n        pass\nrepo = Repo()\n');
  const m1 = analyzer.analyze(py);
  const got1 = rule => m1.findings.filter(f => f.rule === rule).map(f => f.method).sort();
  assert.deepEqual(got1('wrong-quantity-guard'), ['hold'], 'Python property spendable = balance - held');
  assert.deepEqual(got1('self-transfer'), ['move'], 'found from the loads, not from parameter names');
  assert.deepEqual(got1('unit-mismatch'), ['receive'], 'cartons with carton_size');

  // JS: seats (capacity/booked getter), boxes with unitsInBox, moving points between two members
  const js = fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-general-js-'));
  fs.writeFileSync(path.join(js, 'package.json'), JSON.stringify({ name: 'club', dependencies: { express: '4' } }));
  fs.writeFileSync(path.join(js, 'models.js'), 'class Slot {\n  get free() { return this.capacity - this.booked; }\n}\nconst unitsInBox = 6;\nmodule.exports = { Slot, unitsInBox };\n');
  fs.writeFileSync(path.join(js, 'app.js'), [
    "const express = require('express');", "const repo = require('./repo');", 'const app = express();',
    "app.post('/book', async (req, res) => {", '  const slot = await repo.get(req.body.slot);', '  if (slot.capacity < req.body.n) return res.status(409).end();', '  slot.booked += req.body.n;', '  await repo.put(slot);', '  res.end();', '});',
    "app.post('/gift', async (req, res) => {", '  const giver = await repo.member(req.body.giver);', '  const taker = await repo.member(req.body.taker);', '  giver.points -= req.body.points;', '  taker.points += req.body.points;', '  await repo.put(giver); await repo.put(taker);', '  res.end();', '});',
    "app.post('/restock', async (req, res) => {", '  const item = await repo.get(req.body.sku);', '  item.quantity += req.body.boxes;', '  await repo.put(item);', '  res.end();', '});',
    'module.exports = app;', ''].join('\n'));
  fs.writeFileSync(path.join(js, 'repo.js'), 'module.exports = { get: async () => ({}), member: async () => ({}), put: async () => {} };\n');
  const m2 = analyzer.analyze(js);
  const got2 = rule => m2.findings.filter(f => f.rule === rule).length;
  assert.equal(got2('wrong-quantity-guard'), 1, 'JS getter free = capacity - booked');
  assert.equal(got2('self-transfer'), 1, 'giver/taker are not "from"/"to" names');
  assert.equal(got2('unit-mismatch'), 1, 'boxes with unitsInBox');
});

test('findings report is a valid PDF with explanations and code', async () => {
  const { buildFindingsPdf } = require('../src/report');
  const m = analyzer.analyzeParent(FIX, {});
  assert.ok(m.findings.every(f => f.snippet && f.snippet.lines.length), 'findings carry a code excerpt');
  const check = buf => {
    const s = buf.toString('latin1');
    assert.ok(s.startsWith('%PDF-1.4') && s.trimEnd().endsWith('%%EOF'));
    // every xref offset points at its object
    const start = Number(/startxref\n(\d+)/.exec(s)[1]);
    assert.equal(s.slice(start, start + 4), 'xref');
    const rows = s.slice(start).split('\n').slice(3).filter(l => / n $/.test(l));
    rows.forEach((r, i) => assert.equal(s.slice(Number(r.slice(0, 10))).split('\n')[0], `${i + 1} 0 obj`));
    return s;
  };
  const s = check(buildFindingsPdf(m));
  assert.match(s, /\/Outlines \d+ 0 R/);
  assert.ok((s.match(/\/Type \/Page /g) || []).length >= 4, 'several pages');
  const text = require('zlib').inflateSync(Buffer.from(/stream\n([\s\S]*?)\nendstream/.exec(s.slice(s.indexOf('/FlateDecode') - 40))[1], 'latin1')).toString('latin1');
  assert.match(text, /Findings report/);
  // no findings, odd characters
  check(buildFindingsPdf({ meta: { name: 'Пример → café' }, services: [], findings: [] }));
  // the server builds it too
  const { listen } = require('../src/server');
  const { server, url } = await listen(4530);
  try {
    const r = await fetch(`${url}api/report/pdf?level=warn`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(m) });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    check(Buffer.from(await r.arrayBuffer()));
  } finally { server.close(); }
});

test('cli --check exits 1 on errors', () => {
  const { execFileSync } = require('child_process');
  const bin = path.join(__dirname, '..', 'bin', 'archlens.js');
  let code = 0, out = '';
  try { out = execFileSync(process.execPath, [bin, path.join(FIX, 'fastapi'), '--check'], { encoding: 'utf8' }); } catch (e) { code = e.status; out = e.stdout; }
  assert.equal(code, 1);
  assert.match(out, /Condition can never be true/);
  const ok = execFileSync(process.execPath, [bin, path.join(FIX, 'ktor'), '--check', 'error'], { encoding: 'utf8' });
  assert.match(ok, /0 error\(s\)/);
});

// ---------------------------------------------------------------- GitHub
function tarGz(files) {
  const zlib = require('zlib');
  const blocks = [];
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const h = Buffer.alloc(512);
    h.write(name, 0, 100); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136);
    h.write('        ', 148); h.write('0', 156); h.write('ustar\0', 257); h.write('00', 263);
    let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

test('github: repository references', () => {
  const { parseRepoRef } = require('../src/github');
  assert.deepEqual(parseRepoRef('https://github.com/acme/shop/tree/dev'), { repo: 'acme/shop', ref: 'dev' });
  assert.deepEqual(parseRepoRef('github:acme/shop@v2'), { repo: 'acme/shop', ref: 'v2' });
  assert.deepEqual(parseRepoRef('git@github.com:acme/shop.git'), { repo: 'acme/shop', ref: null });
  assert.equal(parseRepoRef('not a repo'), null);
});

test('github: snapshot download, safe extraction and analysis', async () => {
  const github = require('../src/github');
  const src = fs.readFileSync(path.join(FIX, 'express', 'src', 'services', 'productService.js'), 'utf8');
  const tgz = tarGz({
    'acme-shop-1234567/package.json': fs.readFileSync(path.join(FIX, 'express', 'package.json'), 'utf8'),
    'acme-shop-1234567/src/services/productService.js': src,
    'acme-shop-1234567/../../escape.txt': 'no',
    'acme-shop-1234567/node_modules/dep/index.js': 'skip'
  });
  const SHA = '1234567890abcdef1234567890abcdef12345678';
  const realFetch = global.fetch;
  const seen = [];
  global.fetch = async (url, o) => {
    const u = String(url); seen.push({ u, auth: o && o.headers && o.headers.Authorization });
    const json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.endsWith('/repos/acme/shop')) return json({ full_name: 'acme/shop', name: 'shop', owner: { login: 'acme' }, private: true, default_branch: 'main', size: 4, html_url: 'https://github.com/acme/shop' });
    if (u.includes('/commits/main')) return new Response(SHA, { status: 200 });
    if (u.includes(`/tarball/${SHA}`)) return new Response(tgz, { status: 200 });
    return new Response('{"message":"Not Found"}', { status: 404 });
  };
  const env = { a: process.env.GITHUB_TOKEN, b: process.env.GH_TOKEN };
  delete process.env.GITHUB_TOKEN; delete process.env.GH_TOKEN;
  try {
    const snap = await github.snapshot('acme/shop', null, {});
    assert.equal(snap.sha, SHA);
    assert.ok(fs.existsSync(path.join(snap.dir, 'src', 'services', 'productService.js')));
    assert.ok(!fs.existsSync(path.join(snap.dir, 'node_modules')), 'vendored folders are skipped');
    assert.ok(!fs.existsSync(path.join(process.env.ARCHLENS_HOME, 'escape.txt')) && !fs.existsSync(path.join(snap.dir, '..', '..', 'escape.txt')), 'no path traversal');
    assert.equal(path.basename(snap.dir), 'shop', 'the folder is named after the repository');
    const m = github.annotate(analyzer.analyze(snap.dir), snap);
    assert.equal(m.meta.github.repo, 'acme/shop');
    assert.equal(m.services[0].github.sha, SHA);
    assert.ok(m.findings.some(f => f.rule === 'duplicate-case'), 'logic checks run on scanned repositories');
    const n = seen.length;
    await github.snapshot('acme/shop', 'main', {});
    assert.ok(!seen.slice(n).some(x => x.u.includes('/tarball/')), 'the downloaded copy is reused');
  } finally {
    global.fetch = realFetch;
    if (env.a) process.env.GITHUB_TOKEN = env.a; if (env.b) process.env.GH_TOKEN = env.b;
  }
});

test('github: sign-in API keeps the token on the server', async () => {
  const { listen } = require('../src/server');
  const github = require('../src/github');
  const { server, url } = await listen(4600);
  const realFetch = global.fetch;
  try {
    const call = (p, opts) => realFetch(url + p.replace(/^\//, ''), opts).then(async r => ({ status: r.status, body: await r.json() }));
    const st = await call('/api/github/status');
    assert.equal(st.status, 200); assert.equal(st.body.signedIn, false);
    assert.equal((await call('/api/github/logout')).status, 400, 'state changes need POST');
    assert.equal((await call('/api/github/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"token":"x"}' })).status, 400);
    // a valid-looking token, checked against a stubbed GitHub
    global.fetch = async u => String(u).endsWith('/user') ? new Response(JSON.stringify({ login: 'octo', name: 'Octo', avatar_url: 'https://x/a.png' }), { status: 200, headers: { 'x-oauth-scopes': 'repo, read:org' } }) : realFetch(u);
    const s = await github.signInWithToken('ghp_' + 'a'.repeat(36));
    global.fetch = realFetch;
    assert.equal(s.login, 'octo');
    const st2 = await call('/api/github/status');
    assert.equal(st2.body.signedIn, true);
    assert.ok(!JSON.stringify(st2.body).includes('ghp_'), 'token never reaches the browser');
    const file = path.join(process.env.ARCHLENS_HOME, 'github.json');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal((await call('/api/github/logout', { method: 'POST' })).body.signedIn, false);
    assert.ok(!fs.existsSync(file));
    const rebind = await new Promise(resolve => require('http').get({ host: '127.0.0.1', port: server.address().port, path: '/api/health', headers: { Host: 'evil.example:4600' } }, r => resolve(r.statusCode)));
    assert.equal(rebind, 403, 'DNS rebinding guard');
  } finally { global.fetch = realFetch; server.close(); }
});

test('solver: a call is asked again after work that may change its answer', () => {
  const py = fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-recheck-py-'));
  fs.writeFileSync(path.join(py, 'requirements.txt'), 'fastapi\n');
  fs.writeFileSync(path.join(py, 'jobs_service.py'), [
    'class JobService:',
    '    async def run(self, db, job):', '        if await was_cancelled(db, job):', '            return', '        result = await engine.run(job)',
    '        if await was_cancelled(db, job):', '            return', '        save(result)', '',
    '    def sync_run(self, job):', '        if is_stopped(job):', '            return', '        process(job)', '        if is_stopped(job):', '            return', '',
    '    def price(self, nights, rate):', '        if nights > 7:', '            return rate * 0.9', '        log_it(nights)', '        if nights > 14:', '            return rate * 0.8', '        return rate', ''].join('\n'));
  const m = analyzer.analyze(py);
  const dead = m.findings.filter(f => f.rule === 'dead-branch').map(f => f.method);
  assert.ok(!dead.includes('run'), 'awaited check repeated after other awaits is not dead');
  assert.ok(!dead.includes('sync_run'), 'call result rechecked after a call that may change it is not dead');
  assert.ok(dead.includes('price'), 'plain values still carry their facts across calls');

  const js = fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-recheck-js-'));
  fs.writeFileSync(path.join(js, 'package.json'), JSON.stringify({ name: 'w', dependencies: { express: '4' } }));
  fs.mkdirSync(path.join(js, 'src'));
  fs.writeFileSync(path.join(js, 'src', 'jobService.js'), [
    'class JobService {', '  async tick(job) {', '    if (await isCancelled(job)) return;', '    await step(job);', '    if (await isCancelled(job)) return;', '    done(job);', '  }', '}', 'module.exports = { JobService };', ''].join('\n'));
  const mj = analyzer.analyze(js);
  assert.ok(!mj.findings.some(f => f.rule === 'dead-branch'), 'JS: awaited re-check is not dead');
});

test('write-in-loop: SQLAlchemy session unit of work and its transaction', () => {
  const py = fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-uow-'));
  fs.writeFileSync(path.join(py, 'requirements.txt'), 'fastapi\nsqlalchemy\n');
  fs.writeFileSync(path.join(py, 'invite_service.py'), [
    'from sqlalchemy import select, update', 'from sqlalchemy.ext.asyncio import AsyncSession', '',
    'async def replace_invites(db: AsyncSession, email):', '    rows = await db.execute(select(Invite).where(Invite.email == email))',
    '    for old in rows.scalars():', '        await db.delete(old)', '    db.add(Invite(email=email))', '    await db.flush()', '',
    'async def _revoke(db: AsyncSession, key):', '    await db.execute(update(Key).where(Key.id == key.id).values(revoked=True))', '',
    'async def revoke_all(db: AsyncSession, keys):', '    for key in keys:', '        await _revoke(db, key)', '',
    'async def record(db: AsyncSession, n):', '    db.add(Usage(n=n))', '',
    'async def record_all(db: AsyncSession, usage):', '    for u in usage:', '        await record(db=db, n=u)', '',
    'async def commit_each(db: AsyncSession, items):', '    for it in items:', '        await db.execute(update(Key).values(x=it))', '        await db.commit()', ''].join('\n'));
  const m = analyzer.analyze(py);
  const got = Object.fromEntries(m.findings.filter(f => f.rule === 'write-in-loop').map(f => [f.method, f.severity]));
  assert.ok(!('replace_invites' in got), 'session.delete in a loop is staged, not a round trip');
  assert.ok(!('record_all' in got), 'session.add through a helper is staged too');
  assert.equal(got.revoke_all, 'info', 'UPDATE per item runs inside the session transaction');
  assert.equal(got.commit_each, 'warn', 'a commit per item has no transaction around the loop');
});

test('externals: runtime URLs and local names are not services', () => {
  const py = fs.mkdtempSync(path.join(os.tmpdir(), 'archlens-ext-'));
  fs.writeFileSync(path.join(py, 'requirements.txt'), 'fastapi\nhttpx\n');
  fs.writeFileSync(path.join(py, 'probe_service.py'), [
    'import httpx', '', 'async def check(fetch, base):', '    """Calls `requests.get(url, timeout=5)` on each path."""', '    return await fetch(base + "/")', '',
    'async def run(url):', '    async def fetch(url: str):', '        return url', '    return await fetch(url)', '',
    'client = httpx.AsyncClient()', '',
    'async def send(method, url):', '    return await client.request(method, url)', '',
    'async def osv(q):', '    return await client.post("https://api.osv.dev/v1/query", json=q)', ''].join('\n'));
  fs.mkdirSync(path.join(py, 'fixtures'));
  fs.writeFileSync(path.join(py, 'fixtures', 'sample.py'), 'import requests\ndef go():\n    return requests.get("https://fixture.example.com/x")\n');
  const m = analyzer.analyze(py);
  const names = m.nodes.filter(n => n.category === 'external' && n.kind === 'external').map(n => n.name).sort();
  assert.deepEqual(names, ['api.osv.dev', 'external-api']);
  const r = require('../src/analyzer/resolve');
  assert.equal(r.externalName('{base}/x'), null);
  assert.equal(r.externalName('{args["url"]}'), null);
  assert.equal(r.externalName('{paymentUrl}/charge'), 'payment');
  assert.equal(r.externalName('{BILLING_API}/x'), 'billing-api');
  assert.equal(r.externalName('${PAYMENT_SERVICE_URL}/x'), 'payment-service');
});
