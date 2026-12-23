// The whole customer journey in a real browser (spec §33): order on a phone → received →
// staff confirm with a timeframe → a suggested change the customer accepts → weighing → ready →
// payment request → EFT proof → staff verify → receipt → invoice → completed → feedback → reorder.
// Runs against the throwaway QA server (scripts/qa-server.sh). Email is not configured there, so
// messages are recorded as "Not sent" — that is checked too. Nothing real is paid.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const base = process.env.BASE ?? 'http://localhost:8092';
const out = process.env.OUT ?? '/tmp/terram-journey';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const errors = [];
const step = (m) => console.log('✓', m);
const fail = (m) => { errors.push(m); console.log('✗', m); };
const shot = (p, name) => p.screenshot({ path: `${out}/${name}.png`, fullPage: true });
const api = (p, method, url, body) => p.evaluate(async ([method, url, body]) => {
  const r = await fetch(url, { method, headers: { 'x-terram': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, url, body]);

// ── 1. Customer on a phone ──────────────────────────────────
const cctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ['clipboard-read', 'clipboard-write'] });
const c = await cctx.newPage();
c.on('pageerror', (e) => fail('customer page error: ' + e.message));
await c.goto(base + '/order');
await c.getByRole('heading', { name: 'What would you like?' }).waitFor();

// Mobile search: a full-screen panel with the box at the top and results under it, above the keyboard
const panel = c.getByRole('dialog', { name: 'Search products' });
const openSearch = () => c.getByRole('button', { name: /^Search products/ }).tap();
const pick = async (term, name) => {
  await openSearch();
  await panel.getByRole('searchbox').fill(term);
  await panel.getByRole('button', { name }).first().tap();
  await c.getByRole('dialog').getByRole('button', { name: /Add to order/ }).waitFor();
};
await openSearch();
await c.setViewportSize({ width: 390, height: 420 }); // the keyboard takes the bottom half
await panel.getByRole('searchbox').pressSequentially('mince', { delay: 30 });
await c.waitForTimeout(400);
const s = await c.evaluate(() => {
  const dlg = document.querySelector('[role=dialog][aria-label="Search products"]');
  const i = dlg.querySelector('input').getBoundingClientRect();
  const first = [...dlg.querySelectorAll('li button')].find((x) => /Mince/.test(x.textContent))?.getBoundingClientRect();
  return { input: [i.top, i.bottom], first: first ? [first.top, first.bottom] : null, h: innerHeight, value: dlg.querySelector('input').value, focused: document.activeElement === dlg.querySelector('input') };
});
if (s.value !== 'mince') fail(`search box shows "${s.value}"`);
if (!s.focused) fail('search box did not get the keyboard focus from the tap');
if (s.input[0] < 0 || s.input[1] > s.h) fail(`search box off screen: ${JSON.stringify(s)}`);
if (!s.first || s.first[1] > s.h) fail(`first result not visible above the keyboard: ${JSON.stringify(s)}`);
await shot(c, '01-mobile-search-keyboard');
step(`mobile search panel: box at ${Math.round(s.input[0])}–${Math.round(s.input[1])}, first result ends at ${Math.round(s.first?.[1])}, visible height ${s.h}`);
await c.setViewportSize({ width: 390, height: 844 });

// Lean mince (picked straight from the search panel): 500 g packets only; 4 × 500 g = 2 kg, exact price
await panel.getByRole('button', { name: /^Lean Mince/ }).first().tap();
for (let i = 0; i < 3; i++) await c.getByRole('dialog').getByRole('button', { name: 'More' }).click();
if (!(await c.getByText(/4 × 500 g packets = 2 kg estimated total/).count())) fail('mince packet total line missing');
const addLabel = await c.getByRole('dialog').getByRole('button', { name: /Add to order/ }).textContent();
if (!/R\s?250/.test(addLabel.replace(/\u00a0/g, ' '))) fail(`mince 4 × 500 g price on button: ${addLabel}`);
await c.getByRole('dialog').getByRole('button', { name: /Add to order/ }).click();
// Rib-eye on the bone is an option inside the rib-eye card
await pick('rib eye', /^Rib-Eye/);
await c.getByRole('dialog').getByRole('button', { name: /On the bone/ }).click();
const ribRange = c.getByRole('dialog').getByRole('radio', { name: '500–600 g' });
if (await ribRange.count()) await ribRange.click();
await c.getByRole('dialog').getByRole('button', { name: /Add to order/ }).click();
// Dry-aged rump: steaks are counted with a preferred weight each; surcharge shown
await pick('rump', /^Rump/);
if (await c.getByRole('dialog').getByRole('button', { name: /Add to order/ }).isEnabled()) fail('a steak could be added without a preferred weight');
await c.getByRole('dialog').getByRole('button', { name: 'More' }).click();
await c.getByRole('dialog').getByRole('radio', { name: '400–500 g' }).click();
if (!(await c.getByText(/2 × about 450 g ≈ 900 g estimated total/).count())) fail('steak estimated total missing');
await c.getByRole('dialog').getByRole('button', { name: /Dry-aged/ }).click();
if (!(await c.getByText(/instead of/).count())) fail('dry-aged surcharge price not shown');
await shot(c, '02a-steak-weights');
await c.getByRole('dialog').getByRole('button', { name: /Add to order/ }).click();
await c.getByRole('button', { name: 'Clear search' }).first().tap().catch(() => undefined);
if (await c.getByText('Packing', { exact: true }).count()) fail('packaging is still offered as a customer choice');
await shot(c, '02-catalogue');
await c.getByRole('button', { name: /View order/ }).click();
await c.getByRole('button', { name: 'Checkout' }).click();
// Email is required now
await c.getByLabel('Full name').fill('Thandi Journey-Test');
await c.getByLabel('Mobile number').fill('082 444 9917');
await c.getByLabel(/^Email/).fill('thandi.journey@example.com');
await c.getByText('Yes, please provide an invoice').click();
await c.getByLabel('Company · optional').fill('Zulu Catering');
await c.getByText(/occasional reminder/).click();
await shot(c, '03-details-invoice');
await c.getByRole('button', { name: 'Continue' }).click();
// Delivery: the wording, the flat fee, an address and instructions (no fresh/frozen choice any more)
if (!(await c.getByText(/We deliver within our regular local delivery area/).count())) fail('delivery wording missing');
if (!(await c.getByText(/Delivery fee: R\s?150/).count())) fail('delivery fee not shown at checkout');
if (await c.getByRole('radio', { name: /^Fresh/ }).count()) fail('fresh/frozen choice still shown');
await c.getByLabel('Delivery address').fill('12 Kerk Street, Hoedspruit');
// The button is always tappable now: without instructions it must stay on this step and say exactly what is missing
await c.getByRole('button', { name: 'Continue' }).click();
if (!(await c.getByRole('alert').filter({ hasText: /delivery instructions/i }).count())) fail('no explanation shown when delivery instructions are missing');
if (await c.getByRole('heading', { name: 'Check your order' }).count()) fail('could continue without delivery instructions');
if (!(await c.getByText(/Monday or Tuesday/).count())) fail('Hoedspruit delivery-day note not shown at checkout');
await c.getByLabel('Delivery instructions').fill('Gate code 4411, green gate');
await shot(c, '03b-delivery');
await c.getByRole('button', { name: 'Continue' }).click();
await c.getByText(/Checking today’s prices/).waitFor({ state: 'detached' }).catch(() => undefined);
await c.waitForTimeout(400);
const terms = c.getByRole('checkbox');
if (await terms.count()) await terms.check();
await shot(c, '04-review');
if (!(await c.getByText('Delivery fee').count())) fail('delivery fee not in the order total');
await c.getByRole('button', { name: 'Send order' }).click();
await c.getByRole('heading', { name: 'Order received' }).waitFor();
if (await c.getByText(/order (is|has been) confirmed/i).count()) fail('success screen says confirmed');
await shot(c, '05-received');
if (!(await c.getByText(/sent by email/).count())) fail('success screen does not say updates come by email');
if (!(await c.getByText(/WhatsApp about your delivery/).count())) fail('success screen does not say delivery is arranged on WhatsApp');
if (!(await c.getByText(/Monday or Tuesday/).count())) fail('success screen has no delivery-day note');
if (!(await c.getByText('Share the love').count())) fail('success screen has no community note');
if (!(await c.locator('a[href^="https://wa.me/"]').filter({ hasText: /photo on WhatsApp/ }).count())) fail('no photo-by-WhatsApp button');
if ((await c.getByRole('heading', { name: 'Order received' }).evaluate((el) => el === document.activeElement)) !== true) fail('confirmation heading is not focused/scrolled into view');
step('order sent from a phone: "Order received", not confirmed');
await c.getByRole('link', { name: 'Track my order' }).click();
await c.getByText('What’s happening').waitFor();
const orderUrl = c.url();
await shot(c, '06-order-page-received');
step('customer order page opens from the link: ' + orderUrl.replace(base, ''));

// ── 2. Staff ─────────────────────────────────────────────────
const sctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
const p = await sctx.newPage();
p.on('pageerror', (e) => fail('staff page error: ' + e.message));
await p.goto(base + '/login');
await p.fill('#email', 'dylan@terram.test');
await p.fill('#password', 'butchery123');
await p.click('button[type=submit]');
await p.getByText(/Good (morning|afternoon|evening)/).waitFor();

// Banking details (admin) so EFT can be offered
await p.goto(base + '/settings?tab=payments');
await p.getByRole('textbox', { name: 'Account holder' }).fill('Terram Farm (Pty) Ltd');
await p.getByRole('textbox', { name: 'Bank', exact: true }).fill('Test Bank');
await p.getByRole('textbox', { name: 'Account number' }).fill('62000000001');
await p.getByRole('textbox', { name: 'Branch code' }).fill('250655');
await p.getByRole('switch', { name: 'Accept EFT (bank transfer)' }).click();
await p.getByRole('button', { name: 'Save' }).first().click();
await p.getByText('Settings saved').first().waitFor();
await shot(p, '07-settings-banking');
step('admin entered banking details and switched EFT on');
const links = await api(p, 'PUT', '/api/admin/settings/business', { instagramUrl: 'https://www.instagram.com/terramfarm_example', googleReviewUrl: 'https://g.page/r/terram-example/review' });
if (links.status !== 200) fail('saving social links: ' + JSON.stringify(links.body));

const list = await api(p, 'GET', '/api/orders?view=review');
const order = list.body.orders.find((o) => o.customer_name === 'Thandi Journey-Test');
if (!order) throw new Error('order not in review list');
await p.goto(base + `/orders/${order.id}`);
await p.getByRole('button', { name: /Confirm order/ }).first().click();
if (await p.getByRole('dialog').getByRole('button', { name: 'Delivery', exact: true }).count()) {
  await p.getByRole('dialog').getByRole('button', { name: 'Delivery', exact: true }).click();
  await p.getByText('Choose collection or delivery.').waitFor({ state: 'detached' });
}
await p.getByRole('button', { name: '1–2 weeks' }).click();
await shot(p, '08-confirm-sheet');
await p.getByRole('dialog').getByRole('button', { name: 'Confirm order' }).click();
await p.getByText(/Order confirmed/).first().waitFor();
const again = await api(p, 'POST', `/api/orders/${order.id}/confirm`, { expected_from: '2030-01-01' });
if (!again.body?.already) fail('second confirm was not idempotent: ' + JSON.stringify(again.body));
step('staff confirmed with a 1–2 week timeframe (repeat confirm is a no-op)');

// Suggest a change: not enough rib-eye on the bone → remove it
await p.getByRole('button', { name: 'Suggest a change' }).click();
await p.getByLabel('What change?').selectOption('remove_item');
const opts = await p.getByLabel('Item').locator('option').allTextContents();
const rib = opts.findIndex((t) => /Rib-Eye/i.test(t));
if (rib >= 0) await p.getByLabel('Item').selectOption({ index: rib });
await p.getByLabel(/^Reason/).fill('We have no rib-eye on the bone this week');
await p.getByRole('button', { name: 'Send to the customer' }).click();
await p.getByText('Sent to the customer').first().waitFor();
step('staff suggested a change');

await c.reload();
await c.getByText('We’ve suggested a change').first().waitFor();
await shot(c, '09-customer-amendment');
await c.getByRole('button', { name: 'Accept change' }).click();
await c.getByText(/You accepted a change/).waitFor();
step('customer accepted the change on their order page');

// Production: cut and pack (no weights here)
for (const to of ['cutting', 'cut']) {
  const r = await api(p, 'POST', `/api/orders/${order.id}/transition`, { to });
  if (r.status !== 200) fail(`transition ${to}: ${JSON.stringify(r.body)}`);
}
const its = (await api(p, 'GET', `/api/orders/${order.id}`)).body.items.filter((i) => i.status === 'active');
for (const i of its) await api(p, 'POST', `/api/items/${i.id}/packed`, { packed: true });
const packedR = await api(p, 'POST', `/api/orders/${order.id}/packed`);
if (packedR.body?.order?.status !== 'packed' && packedR.status !== 200) fail('packing: ' + JSON.stringify(packedR.body));
const early = await api(p, 'POST', `/api/orders/${order.id}/transition`, { to: 'ready' });
if (early.status !== 409) fail('an unweighed, unpaid order could be released');
step('packed — not releasable before final weighing and payment');

// Final weighing on the order page → finalize → payment request preview → send
await p.goto(base + `/orders/${order.id}`);
await p.getByRole('button', { name: 'Final weighing' }).click();
const weighInputs = p.getByRole('dialog').getByLabel(/^Packed weight of/);
const nWeigh = await weighInputs.count();
for (let i = 0; i < nWeigh; i++) {
  await weighInputs.nth(i).fill(i === 0 ? '2.135' : '1.05');
  await weighInputs.nth(i).press('Enter');
  await p.waitForTimeout(500);
}
const packsBox = p.getByRole('dialog').getByText(/pack quantities above match/);
if (await packsBox.count()) await packsBox.click();
await shot(p, '09b-final-weighing');
await p.getByRole('button', { name: /Next: check invoice/ }).click();
await p.getByText('Invoice preview').waitFor();
await shot(p, '09c-invoice-preview');
await p.getByRole('button', { name: /Next: send to customer/ }).click();
await p.getByRole('radio', { name: 'Email', exact: true }).click();
await shot(p, '09d-notify-customer');
await p.getByRole('button', { name: 'Send email', exact: true }).click();
await p.getByText('Email on its way').first().waitFor();
const preview = await api(p, 'GET', `/api/orders/${order.id}/payment-request/preview`);
const payLink = preview.body.url;
if (!/\/pay\//.test(payLink)) fail('no payment link in preview');
await p.waitForTimeout(1500);
const hist = (await api(p, 'GET', `/api/orders/${order.id}/payment-request/preview`)).body.history;
if (!hist.length) fail('send not recorded');
if (hist.some((h) => h.status === 'sent')) fail('email marked sent although email is not configured on the QA server');
step(`finalized at R${preview.body.request.amount_cents / 100} (${nWeigh} weight(s) entered at final weighing); request recorded as “${hist[0].status}” (email not configured here)`);
await p.keyboard.press('Escape');

// The printed docket shows the final weights, rates and the same total
const dk = await sctx.newPage();
await dk.goto(base + `/print/order/${order.id}`);
await dk.getByText('Final total').waitFor();
const dkText = (await dk.locator('article').first().innerText()).replace(/\u00a0/g, ' ');
const fmt = (c) => (c / 100).toLocaleString('en-ZA', { minimumFractionDigits: 2 });
if (!dkText.includes(fmt(preview.body.request.amount_cents))) fail('docket total does not match the payment amount');
if (!/FROZEN/i.test(dkText)) fail('docket does not show frozen');
await dk.screenshot({ path: `${out}/09d-final-docket.png`, fullPage: true });
await dk.close();
step('final docket shows weights, rates and the same total');

// Customer: order page → secure payment page → copy details → "I've made payment" → proof
await c.goto(orderUrl);
await c.getByRole('link', { name: 'Open payment page' }).click();
await c.getByText('Amount due').waitFor();
if (!(await c.getByText('62000000001').count())) fail('EFT account number not shown on the payment page');
await c.getByRole('button', { name: 'Copy all payment details' }).click();
await c.getByText('Copied').first().waitFor();
const clip = await c.evaluate(() => navigator.clipboard.readText()).catch(() => '');
if (!clip.includes('62000000001') || !clip.includes(`Reference: ${order.order_number}`)) fail('copied details incomplete: ' + clip);
await shot(c, '10-customer-pay');
// In the portal: "Already paid?" opens the I've-paid form — no proof needed
await c.getByRole('button', { name: 'Already paid? Tap here' }).click();
await c.getByLabel(/Name or reference the payment came from/).fill('ZULU CATERING');
await c.getByText(/I’ve paid Terram Farm using reference/).click();
await shot(c, '10a-ive-paid');
await c.getByRole('button', { name: 'Send — I’ve paid' }).click();
await c.getByRole('heading', { name: 'Thank you!' }).waitFor();
await shot(c, '10t-thank-you');
if (!(await c.getByRole('link', { name: 'Home' }).count())) fail('thank-you page has no way home');
await c.getByRole('button', { name: 'Back to my payment page' }).click();
await c.getByRole('heading', { name: 'Payment awaiting verification' }).waitFor();
if (await c.getByRole('button', { name: /Already paid/ }).count()) fail('“Already paid?” offered again after declaring');
const pdf = `${out}/proof.pdf`;
fs.writeFileSync(pdf, '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
await c.getByLabel('Proof of payment file').setInputFiles(pdf);
await c.getByRole('button', { name: 'Send proof' }).click();
await c.getByRole('heading', { name: 'Thank you!' }).waitFor();
await c.getByRole('button', { name: 'Back to my payment page' }).click();
await c.getByText(/being checked/).first().waitFor();
await c.reload();
if (await c.getByRole('heading', { name: 'Thank you!' }).count()) fail('thank-you page shown again on a return visit');
const st = await api(c, 'GET', `/api/public${new URL(orderUrl).pathname}`);
if (st.body.order.payment.state === 'paid') fail('declaration/proof marked the order paid');
await shot(c, '10b-awaiting-verification');
step('customer copied the details, declared payment and uploaded proof — awaiting verification, not paid');

// The admin's next step is checking the bank — not requesting payment again
const sentRequests = (await api(p, 'GET', `/api/orders/${order.id}/payment-request/preview`)).body.history.filter((h) => h.channel === 'email').length;
await p.goto(base + '/');
await p.getByRole('heading', { name: /Payments to check/ }).waitFor();
await p.getByRole('link', { name: /Thandi Journey-Test/ }).filter({ hasText: /check the bank/ }).first().click();
await p.getByRole('button', { name: 'Check payment' }).waitFor();
if (await p.getByRole('button', { name: /^Send (payment request|final amount)|^Check invoice & send/ }).count()) fail('a prominent “Send payment request” is shown while a payment is waiting to be checked');
await shot(p, '10c-staff-check-payment');
await p.getByRole('button', { name: 'Confirm payment…' }).click();
await p.getByText(/I’ve checked the bank account/).click();
await p.getByRole('dialog').getByRole('button', { name: 'Confirm payment', exact: true }).click();
await p.getByText('Payment confirmed').first().waitFor();
const sentAfter = (await api(p, 'GET', `/api/orders/${order.id}`)).body.notifications.filter((n) => n.kind === 'payment_requested').length;
if (sentAfter !== sentRequests) fail(`payment request emails changed from ${sentRequests} to ${sentAfter} during “I’ve paid” and confirmation`);
const after = (await api(p, 'GET', `/api/orders/${order.id}`)).body;
if (after.order.status !== 'ready' || after.order.payment_state !== 'paid') fail(`after verification: ${after.order.status}/${after.order.payment_state}`);
if (!after.declarations.every((d) => d.status === 'accepted')) fail('declaration not closed');
step('manager verified the payment → order paid and released as ready');
await c.goto(base + new URL(payLink).pathname);
await c.getByRole('heading', { name: 'Payment received' }).waitFor();
step('payment page now shows payment received (no bank details)');
await c.goto(orderUrl);

await c.reload();
await c.getByRole('button', { name: 'Receipt' }).first().click();
await c.getByText(/^R\d+$/).first().waitFor();
await shot(c, '11-receipt');
await c.keyboard.press('Escape');
step('customer sees the receipt');

// Invoice: uploaded on the order, customer notified only because staff chose to
await p.reload();
await p.getByRole('button', { name: 'Upload invoice (PDF)' }).click();
await p.getByRole('dialog').getByLabel('Invoice number · optional').fill('INV-0042');
await p.getByRole('dialog').locator('input[type=file]').setInputFiles(pdf);
await shot(p, '11b-invoice-upload');
await p.getByRole('button', { name: 'Save and notify customer' }).click();
await p.getByText(/Invoice saved and the customer is being emailed/).first().waitFor();
step('staff uploaded the invoice and chose to notify the customer');
// Communications panel: confirmation preview, editable WhatsApp (never changes payment)
await p.getByRole('button', { name: 'Send order confirmation…' }).click();
await p.getByRole('dialog').getByText(/Subject:/).waitFor();
await p.keyboard.press('Escape');
await p.getByRole('button', { name: 'Notify customer…' }).first().click();
await p.getByRole('radio', { name: 'WhatsApp', exact: true }).click();
if (!(await p.getByLabel('Message to the customer').inputValue()).trim()) fail('no message suggested for WhatsApp');
await shot(p, '11c-whatsapp');
await p.keyboard.press('Escape');
step('communications: confirmation preview and editable WhatsApp message');

const done = await api(p, 'POST', `/api/orders/${order.id}/transition`, { to: 'completed' });
if (done.status !== 200) fail('complete: ' + JSON.stringify(done.body));
await p.reload();
await shot(p, '12-staff-order');

await c.reload();
await c.getByText('How was your order?').waitFor();
if (!(await c.getByRole('link', { name: 'Download' }).count())) fail('invoice download not offered');
await c.getByRole('radio', { name: '5 stars' }).click();
await c.getByPlaceholder(/Anything you’d like/).fill('Lovely meat, thank you');
await c.getByRole('button', { name: 'Send feedback' }).click();
await c.getByText('Thank you for your feedback.').waitFor();
await shot(c, '13-customer-completed');
step('completed; customer left feedback and can download the invoice');

await c.getByRole('button', { name: 'Reorder' }).click();
await c.waitForURL(/\/order$/);
await c.getByText(/copied order #/).waitFor();
await shot(c, '14-reorder-draft');
const drafts = await api(p, 'GET', '/api/orders?view=review');
if (drafts.body.orders.some((o) => o.customer_name === 'Thandi Journey-Test')) fail('reorder created an order by itself');
step('reorder loaded a draft basket (nothing sent)');

// Send the reorder: a returning customer is invited to review on Google and follow on Instagram
await c.getByRole('button', { name: 'Checkout' }).click();
await c.getByRole('button', { name: 'Continue' }).click();
await c.getByRole('button', { name: 'Continue' }).click();
await c.getByText(/Checking today’s prices/).waitFor({ state: 'detached' }).catch(() => undefined);
if (await c.getByRole('checkbox').count()) await c.getByRole('checkbox').check();
await c.getByRole('button', { name: 'Send order' }).click();
await c.getByRole('heading', { name: 'Order received' }).waitFor();
if (!(await c.getByRole('link', { name: /Leave a Google review/ }).count())) fail('returning customer not invited to review');
if (!(await c.getByRole('link', { name: /Instagram/ }).count())) fail('Instagram link missing');
if (!(await c.getByText('Orders from this device').count())) fail('device orders not listed');
await shot(c, '16-returning-done');
step('returning customer: Google review + Instagram + past orders on the thank-you screen');

// Messages were recorded honestly (email isn't configured on the QA server)
const notes = (await api(p, 'GET', `/api/orders/${order.id}`)).body.notifications;
if (notes.some((n) => n.status === 'sent')) fail('a message was marked sent although email is not configured');
if (!notes.length) fail('no messages were recorded for the order');
step(`${notes.length} messages recorded for the order, none falsely marked sent`);

// Home page: sections, View my orders (mobile number → one-time code), About and FAQ pages
const home = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const h = await home.newPage();
h.on('pageerror', (e) => fail('home page error: ' + e.message));
await h.goto(base + '/');
await h.getByRole('heading', { name: /Farm-raised Beef/ }).waitFor();
for (const name of ['What we offer', 'How ordering works', 'Delivery', 'Already ordered?']) if (!(await h.getByRole('heading', { name }).count())) fail(`home section missing: ${name}`);
if (!(await h.getByRole('link', { name: /Leave a Google review/ }).count())) fail('home page review link missing');
await h.getByLabel('Mobile number').fill('082 444 9917');
await h.getByRole('button', { name: 'Send me a code' }).click();
await h.getByText(/we’ve emailed a 6-digit code/).waitFor();
await shot(h, '17-home-view-my-orders');
await h.getByRole('button', { name: 'Open menu' }).click();
await h.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'About Us' }).click();
await h.getByRole('heading', { name: /Farm-raised Beef/ }).waitFor();
if (/grass[- ]fed|grain[- ]fed/i.test(await h.locator('main').innerText())) fail('About page makes a grass/grain-fed claim');
await shot(h, '18-about');
await h.goto(base + '/faq');
await h.getByRole('heading', { name: 'Delivery' }).first().waitFor();
await shot(h, '19-faq');
step('home page sections, View my orders by mobile, About and FAQ (by topic) pages');
await home.close();

// Dashboard: new orders first, then confirmed, processing, packed & ready, out for delivery; delivered lives in History
await p.goto(base + '/');
await p.getByRole('heading', { name: /New orders · needs review/ }).waitFor();
const headings = (await p.locator('main h2').allInnerTexts()).map((t) => t.trim().toUpperCase());
const cards = (await p.getByRole('navigation', { name: 'Where things are' }).innerText()).replace(/\s+/g, ' ');
for (const label of ['New / Needs review', 'Confirmed', 'Processing', 'Packed & Ready', 'Out for Delivery', 'Payments to check']) if (!cards.includes(label)) fail(`dashboard count missing: ${label} (${cards})`);
for (const gone of ['CUTTING', 'PACKING', 'DELIVERED']) if (headings.some((h) => h.startsWith(gone))) fail(`dashboard still has a “${gone}” section: ${headings.join(' | ')}`);
if (/\b0 received today/.test(await p.locator('main').innerText())) fail('“received today” count is 0 although orders were received today');
await shot(p, '15-dashboard');
await p.goto(base + '/fulfilment?tab=history');
await p.getByLabel('Search delivered orders').fill('Thandi');
await p.getByText('Thandi Journey-Test').first().waitFor();
await shot(p, '15b-history');
step('dashboard sections in the new order; delivered order found in Fulfilment → History');
await b.close();
console.log(errors.length ? `\n${errors.length} problem(s):\n- ${errors.join('\n- ')}` : '\nJourney passed');
process.exit(errors.length ? 1 : 0);
