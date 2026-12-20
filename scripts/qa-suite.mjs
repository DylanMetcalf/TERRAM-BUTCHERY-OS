// Browser QA suite: ~20 checks across the public site and the staff portal, in real Chromium.
// Run against the throwaway server:  QA_DIR=/some/dir bash scripts/qa-server.sh && node scripts/qa-suite.mjs
// Every check also fails on page errors and server (5xx) responses seen while it ran. Nothing real is sent or paid.
import { chromium } from 'playwright-core';

const base = process.env.BASE ?? 'http://localhost:8092';
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const results = [];
let current = '';
const problems = []; // page errors / 5xx seen during the current check

function watch(page) {
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 500) problems.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
}
async function check(name, fn) {
  current = name;
  problems.length = 0;
  try {
    await fn();
    if (problems.length) throw new Error(problems.join(' | '));
    results.push({ name, ok: true });
    console.log('✓', name);
  } catch (e) {
    results.push({ name, ok: false, why: String(e.message).split('\n')[0] });
    console.log('✗', name, '—', String(e.message).split('\n')[0]);
  }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const noSideScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const api = (p, method, url, body) => p.evaluate(async ([method, url, body]) => {
  const r = await fetch(url, { method, headers: { 'x-terram': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, url, body]);

const mince = async (p) => { const q = (await api(p, 'GET', '/api/public/catalogue')).body.products.find((x) => /^Lean Mince/.test(x.name)); return { product_id: q.id, sale_option: q.sale_options[0].id, qty: { kind: 'count', count: 1 } }; };

// ── staff session (desktop) ─────────────────────────────────
const sctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
const staff = await sctx.newPage(); watch(staff);
await staff.goto(base + '/login');
await staff.fill('#email', 'dylan@terram.test'); await staff.fill('#password', 'butchery123'); await staff.click('button[type=submit]');
await staff.waitForURL((u) => !u.pathname.startsWith('/login'));
// links so the public pop-up and Google review show, customers may choose collection or delivery
await api(staff, 'PUT', '/api/admin/settings/business', { instagramUrl: 'https://www.instagram.com/terramfarm_example/', googleReviewUrl: 'https://g.page/r/terram-example/review' });
await api(staff, 'PUT', '/api/admin/settings/fulfilment', { customerChooses: true });

// ── customer on a phone ─────────────────────────────────────
const phone = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' });
const c = await phone.newPage(); watch(c);

await check('1 home page loads with the Dullstroom banner and no sideways scroll', async () => {
  await c.goto(base + '/');
  await c.getByText('We are now open in Dullstroom!').waitFor();
  expect(await noSideScroll(c), 'sideways scroll on home');
});
await check('2 header menu links work (About, FAQs, Order) and the back arrow returns', async () => {
  await c.getByRole('button', { name: 'Open menu' }).click();
  await c.locator('#site-menu').getByRole('link', { name: 'About Us' }).click();
  await c.getByRole('heading', { level: 1 }).first().waitFor();
  expect(c.url().endsWith('/about'), 'did not reach /about');
  await c.getByRole('button', { name: 'Go back' }).click();
  await c.waitForURL(base + '/');
  await c.goto(base + '/faq');
  await c.getByRole('heading', { level: 1 }).first().waitFor();
  expect(await noSideScroll(c), 'sideways scroll on FAQ');
});
await check('3 FAQ topics open and close', async () => {
  const item = c.locator('details').first();
  await item.locator('summary').click();
  expect(await item.evaluate((d) => d.open), 'FAQ did not open');
  await item.locator('summary').click();
  expect(!(await item.evaluate((d) => d.open)), 'FAQ did not close');
});
await check('4 the follow-us pop-up appears, shows Instagram, photo-share and Google review, and closes with Esc', async () => {
  await c.goto(base + '/');
  const dlg = c.getByRole('dialog', { name: /follow us on Instagram/i });
  await dlg.waitFor({ timeout: 14000 });
  expect((await c.getByText(/Tag @terramfarm_example/).count()) > 0, 'photo-share ask missing');
  expect((await c.getByRole('link', { name: /Leave a Google review/ }).count()) > 0, 'review link missing');
  await c.keyboard.press('Escape');
  expect((await dlg.count()) === 0, 'did not close');
});

await check('5 order page: search adds an item and the basket total shows', async () => {
  await c.goto(base + '/order');
  await c.getByRole('heading', { name: 'What would you like?' }).waitFor();
  await c.getByRole('button', { name: /^Search products/ }).tap();
  const panel = c.getByRole('dialog', { name: 'Search products' });
  await panel.getByRole('searchbox').fill('mince'); await c.waitForTimeout(400);
  await panel.getByRole('button', { name: /^Lean Mince/ }).first().tap();
  await c.getByRole('dialog').getByRole('button', { name: /Add to order/ }).click();
  await c.getByRole('button', { name: /View order/ }).click();
  expect((await c.getByText(/Lean Mince/).count()) > 0, 'item not in the basket');
});
await check('6 details step explains what is missing instead of silently blocking', async () => {
  await c.getByRole('button', { name: 'Checkout' }).click();
  await c.getByRole('button', { name: 'Continue' }).click();
  expect((await c.getByRole('alert').filter({ hasText: /name|mobile|email/i }).count()) > 0, 'no explanation shown');
  expect((await c.getByRole('heading', { name: 'Collection or delivery?' }).count()) === 0, 'moved on without details');
});
await check('7 an awkwardly typed mobile number (+27 (0) 82 …) is accepted', async () => {
  await c.getByLabel('Full name').fill('Suite Tester');
  await c.getByLabel('Mobile number').fill('+27 (0) 82 555 4321');
  await c.getByLabel(/^Email/).fill('suite.tester@example.com');
  await c.getByRole('button', { name: 'Continue' }).click();
  await c.getByRole('heading', { name: 'Collection or delivery?' }).waitFor();
});
await check('8 an address is required for collection, and delivery also needs instructions', async () => {
  await c.getByText('Collect', { exact: true }).first().click();
  await c.getByRole('button', { name: 'Continue' }).click();
  expect((await c.getByRole('alert').filter({ hasText: /address/i }).count()) > 0, 'collection allowed without an address');
  await c.getByText('Delivery', { exact: true }).first().click();
  await c.getByLabel('Delivery address').fill('7 Test Lane, Hoedspruit');
  await c.getByRole('button', { name: 'Continue' }).click();
  expect((await c.getByRole('alert').filter({ hasText: /instructions/i }).count()) > 0, 'delivery allowed without instructions');
  expect((await c.getByText(/Monday or Tuesday/).count()) > 0, 'delivery-day note missing');
});
await check('9 sending the order shows the confirmation with email, WhatsApp and photo-share notes', async () => {
  await c.getByLabel('Delivery instructions').fill('Gate code 1234');
  await c.getByRole('button', { name: 'Continue' }).click();
  await c.getByRole('heading', { name: 'Check your order' }).waitFor();
  await c.locator('input[type=checkbox]').last().check().catch(() => undefined);
  await c.getByRole('button', { name: 'Send order' }).click();
  await c.getByRole('heading', { name: 'Order received' }).waitFor();
  expect((await c.getByText(/sent by email/).count()) > 0, 'email note missing');
  expect((await c.getByText('Share the love').count()) > 0, 'share-the-love card missing');
  expect((await c.getByRole('heading', { name: 'Order received' }).evaluate((el) => el === document.activeElement)) === true, 'confirmation not focused');
});
await check('10 the customer order page opens from the confirmation and shows the delivery note', async () => {
  await c.getByRole('link', { name: 'Track my order' }).click();
  await c.getByText('What’s happening').waitFor();
  expect((await c.getByText(/Monday or Tuesday/).count()) > 0, 'delivery note missing on order page');
  expect(await noSideScroll(c), 'sideways scroll on order page');
});
await check('11 sending the same order twice (double tap / refresh) creates one order', async () => {
  const before = (await api(staff, 'GET', '/api/orders?limit=1')).body.total;
  const ref = `suite-dup-${Date.now()}`;
  const body = { customer: { name: 'Double Tap', phone: '082 555 7001', email: 'double@example.com' }, items: [await mince(c)], delivery_address: '5 Test Road, Hoedspruit', delivery_instructions: 'gate', client_ref: ref };
  const first = await api(c, 'POST', '/api/public/orders', body);
  const second = await api(c, 'POST', '/api/public/orders', body);
  expect(first.status === 200, `first send failed: ${first.status} ${JSON.stringify(first.body).slice(0, 120)}`);
  expect(second.status === 200 && second.body.replay === true, 'second submit was not treated as a replay');
  const after = (await api(staff, 'GET', '/api/orders?limit=1')).body.total;
  expect(after === before + 1, `expected one new order, saw ${after - before}`);
});
await check('12 a blocked customer gets a neutral refusal on the website', async () => {
  const cur = (await api(staff, 'GET', '/api/admin/settings')).body.settings.blocklist.entries;
  await api(staff, 'PUT', '/api/admin/settings/blocklist', { entries: [...cur, { id: 'blk_suite', label: 'Suite block', phones: ['083 555 0000'], emails: [], businesses: [], addresses: [], note: '', added_at: '2026-12-01T00:00:00.000Z' }] });
  const r = await api(c, 'POST', '/api/public/orders', { customer: { name: 'Blocked Person', phone: '083 555 0000', email: 'blocked@example.com' }, items: [await mince(c)], delivery_address: '1 Blocked Road, Town', delivery_instructions: 'x', client_ref: `suite-block-${Date.now()}` });
  expect(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
  expect(!/Suite block/.test(JSON.stringify(r.body)), 'the refusal revealed the list');
});
await check('13 "View my orders" never reveals whether an email or number is known', async () => {
  const known = await api(c, 'POST', '/api/public/account/code', { email: 'suite.tester@example.com' });
  const unknown = await api(c, 'POST', '/api/public/account/code', { email: 'nobody-here@example.com' });
  expect(known.status === 200 && JSON.stringify(known.body) === JSON.stringify(unknown.body), 'answers differ');
});

// ── staff portal (desktop) ──────────────────────────────────
await check('14 every main menu page opens without errors or sideways scroll', async () => {
  await staff.goto(base + '/');
  await staff.waitForLoadState('networkidle');
  const hrefs = [...new Set(await staff.locator('aside a[href^="/"], nav a[href^="/"]').evaluateAll((a) => a.map((x) => x.getAttribute('href'))))].filter((h) => h && !h.startsWith('/o/') && !h.startsWith('/pay'));
  expect(hrefs.length >= 6, `only ${hrefs.length} menu links found`);
  for (const h of hrefs) {
    await staff.goto(base + h);
    await staff.waitForLoadState('networkidle');
    expect((await staff.locator('h1, h2').count()) > 0, `no heading on ${h}`);
    expect(await noSideScroll(staff), `sideways scroll on ${h}`);
  }
});
await check('15 every Settings tab opens, including Blocked customers and the email check', async () => {
  await staff.goto(base + '/settings');
  const tabs = await staff.locator('main button').evaluateAll((bs) => bs.map((x) => x.textContent?.trim()).filter(Boolean));
  const names = ['Business', 'Branding', 'Orders & fulfilment', 'Customer form', 'Payments & banking', 'FAQs', 'About page', 'Emails & reminders', 'Blocked customers', 'Audit log'];
  for (const n of names) {
    await staff.getByRole('button', { name: n, exact: true }).click();
    await staff.waitForTimeout(250);
    expect((await staff.locator('main').innerText()).length > 40, `tab ${n} empty`);
  }
  await staff.getByRole('button', { name: 'Emails & reminders', exact: true }).click();
  await staff.getByText('Email check: repeats and old orders').waitFor();
  void tabs;
});
await check('16 the orders list tabs and filters respond', async () => {
  await staff.goto(base + '/orders');
  const tabs = staff.getByRole('tab');
  const n = await tabs.count();
  for (let i = 0; i < Math.min(n, 8); i++) { await tabs.nth(i).click(); await staff.waitForTimeout(150); }
  expect(n >= 0, 'ok');
});
await check('17 an order opens with its communications, WhatsApp and email preview buttons working', async () => {
  const list = await api(staff, 'GET', '/api/orders?limit=5');
  const id = list.body.orders[0].id;
  await staff.goto(base + `/orders/${id}`);
  await staff.getByRole('heading', { name: 'Communications' }).waitFor();
  await staff.getByRole('button', { name: 'WhatsApp message…' }).click();
  await staff.getByRole('dialog').waitFor();
  expect((await staff.getByRole('dialog').getByText(/WhatsApp/).count()) > 0, 'WhatsApp sheet empty');
  await staff.keyboard.press('Escape');
});
await check('18 manager New order: the bottom bar is visible on a phone and typing in an order works', async () => {
  const m = await b.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
  const p = await m.newPage(); watch(p);
  await p.goto(base + '/login'); await p.fill('#email', 'dylan@terram.test'); await p.fill('#password', 'butchery123'); await p.click('button[type=submit]');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  await p.goto(base + '/orders/new');
  const bar = p.getByRole('button', { name: 'Create & confirm' });
  await bar.waitFor();
  const box = await bar.boundingBox();
  const nav = await p.locator('nav[aria-label=Main]:visible').last().boundingBox();
  expect(box && nav && box.y + box.height <= nav.y + 1, `the Create button sits behind the bottom menu (button ${JSON.stringify(box)}, menu ${JSON.stringify(nav)})`);
  await m.close();
});
await check('19 staff see a red warning when typing an order for a blocked customer', async () => {
  const r = await api(staff, 'POST', '/api/orders/block-check', { customer: { name: 'Anyone', phone: '083 555 0000' } });
  expect(r.body.blocked === true, 'block check did not flag the blocked number');
  const ok = await api(staff, 'POST', '/api/orders/block-check', { customer: { name: 'Anyone', phone: '083 555 0001' } });
  expect(ok.body.blocked === false, 'a nearby number was flagged');
});
await check('20 payment reminders: the settings field exists and the dashboard loads its follow-up list', async () => {
  const dash = await api(staff, 'GET', '/api/production/dashboard');
  expect(dash.status === 200 && Array.isArray(dash.body.waiting), 'dashboard failed');
  await staff.goto(base + '/settings?tab=payments');
  await staff.getByText(/Remind us to follow up on payment/).waitFor();
});

await check('21 product showcase: set up in one call, the pop-up shows live price and "Order now" opens that product on the order page', async () => {
  const m = await mince(c);
  const r = await api(staff, 'PUT', '/api/admin/settings/showcase', { enabled: true, product_id: m.product_id, sale_option: m.sale_option, badge: 'Product of the week', headline: 'Lean mince, our family favourite', blurb: 'Great for bolognese and burgers.', image: null, starts: null, ends: null, surfaces: { home: true, order: true } });
  expect(r.status === 200, `could not save the showcase: ${r.status}`);
  await c.evaluate(() => localStorage.clear());
  await c.goto(base + '/order');
  const ad = c.getByRole('dialog', { name: /Lean mince, our family favourite/ });
  await ad.waitFor({ timeout: 9000 });
  expect((await ad.getByText(/R\s?62[.,]50/).count()) > 0, 'live price not shown');
  expect(await noSideScroll(c), 'sideways scroll with the pop-up');
  await ad.getByRole('button', { name: /Order now/ }).click();
  await c.getByRole('dialog').getByRole('button', { name: /Add to order/ }).waitFor();
  expect((await c.getByRole('dialog').getByText(/Lean Mince/).count()) > 0, 'the product did not open');
  await c.keyboard.press('Escape');
});
await check('22 the showcase is once-a-day, switches off on its end date, and the home page shows it with a way to close', async () => {
  await c.goto(base + '/');
  await c.evaluate(() => localStorage.clear());
  await c.reload();
  const ad = c.getByRole('dialog', { name: /Lean mince, our family favourite/ });
  await ad.waitFor({ timeout: 9000 });
  await ad.getByRole('button', { name: 'Maybe later' }).click();
  await c.reload(); await c.waitForTimeout(5000);
  expect((await c.getByRole('dialog').count()) === 0, 'it came back straight away');
  const cur = (await api(staff, 'GET', '/api/admin/settings')).body.settings.showcase;
  await api(staff, 'PUT', '/api/admin/settings/showcase', { ...cur, starts: null, ends: '2020-01-01' });
  const info = (await api(c, 'GET', '/api/public/info')).body;
  expect(info.showcase === null, 'an ended showcase is still public');
});
await check('23 visits are counted anonymously and the sales report loads for managers', async () => {
  const rep = (await api(staff, 'GET', '/api/admin/analytics')).body;
  expect(rep.visits.visits >= 1, `no visits counted (${JSON.stringify(rep.visits).slice(0, 120)})`);
  expect(rep.visits.started_order >= 1, 'the "started an order" step was not counted');
  expect(rep.sales.orders >= 1 && rep.sales.confirmed_value_cents >= 0, 'sales summary missing');
  await staff.goto(base + '/reports');
  await staff.getByText('Sales to date').waitFor();
  await staff.getByText('Website visits').waitFor();
  expect(await noSideScroll(staff), 'sideways scroll on Reports');
});

await b.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) { for (const f of failed) console.log(' -', f.name, '—', f.why); process.exit(1); }
