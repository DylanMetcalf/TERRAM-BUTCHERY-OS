import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client, freshDb, productId, signedIn, STAFF } from './helpers';
import { buildApp } from '../server/app';
import { db } from '../server/db/db';
import { outbox } from '../server/services/email';
import { processOutbox } from '../server/services/notify';
import { getSettings, updateSettings } from '../server/services/settings';
import { completePacking, createOrder, getItems, requireOrder, setItemPacked, setItemsCut, setItemWeight, transition } from '../server/domain/orders';
import { latestFinalization } from '../server/domain/finalize';
import { orderToken } from '../server/services/links';

/** The live defaults: one automatic customer email, everything else by hand; and editing one order's invoice. */
beforeEach(() => {
  freshDb('terram', { defaults: true });
  outbox.length = 0;
  process.env.EMAIL_TRANSPORT = 'memory';
  updateSettings('payments', { eftEnabled: true, accountHolder: 'Terram', bankName: 'FNB', accountNumber: '62000000001', branchCode: '250655' }, null);
});
afterEach(() => { delete process.env.EMAIL_TRANSPORT; });
const flush = async () => { for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 10)); await processOutbox(); } };
const toCustomer = () => outbox.filter((m) => m.to.includes('zanele@example.com'));
const mince = { sale_option: '500g', qty: { kind: 'count', count: 2 } };
const lines = () => [
  { product_id: productId('beef_ribeye_bone'), qty: { kind: 'weight', count: null, weight_g: 1000 } },
  { ...mince, product_id: productId('beef_mince_lean') },
];

/** Packed order: rib-eye on the bone weighed at 1.2 kg, plus 2 fixed mince packs. */
function packed(extra: any = {}) {
  const o = createOrder({ customer: { new: { name: 'Zanele Test', email: 'zanele@example.com', phone: '0825550123' } }, source: 'phone', status: 'confirmed', customer_email: 'zanele@example.com', fulfilment_type: 'delivery', delivery_address: '3 Bush Rd, Hoedspruit', items: lines() as any, ...extra }, STAFF);
  setItemsCut(getItems(o.id).map((i) => i.id), true, STAFF);
  for (const i of getItems(o.id)) setItemPacked(i.id, true, STAFF);
  completePacking(o.id, STAFF);
  setItemWeight(getItems(o.id)[0].id, 1200, STAFF);
  return o.id;
}
const edit = (id: string, over: any = {}, line0: any = {}) => {
  const [rib, m] = getItems(id);
  const o = requireOrder(id);
  return { lines: [{ item_id: rib.id, weight_g: rib.packed_weight_g, unit_price_cents: rib.price_cents, line_cents: null, ...line0 }, { item_id: m.id, line_cents: null }], delivery_fee_cents: o.delivery_fee_cents ?? 0, adjustment_cents: 0, adjustment_label: '', ...over };
};

describe('only "order confirmed" is automatic', () => {
  it('a whole order, from the website to delivered, sends exactly one email by itself', async () => {
    expect(getSettings().notifications.autoKinds).toEqual(['order_confirmed']);
    const c = new Client(buildApp());
    const r = await c.post('/api/public/orders', { customer: { name: 'Zanele Test', phone: '082 555 0123', email: 'zanele@example.com' }, items: [{ ...mince, product_id: productId('beef_mince_lean') }], delivery_address: '3 Bush Road, Hoedspruit', delivery_instructions: 'gate 1', client_ref: 'inv-notify-1' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await flush();
    expect(toCustomer()).toHaveLength(0); // on-screen confirmation only
    const id = (db().prepare('SELECT id FROM orders').get() as any).id as string;
    const m = await signedIn('manager');
    expect((await m.post(`/api/orders/${id}/confirm`, { expected_from: '2027-01-04', expected_to: null })).status).toBe(200);
    await flush();
    expect(toCustomer().map((x) => x.subject)).toEqual([expect.stringMatching(/confirmed/)]);
    setItemsCut(getItems(id).map((i) => i.id), true, STAFF);
    for (const i of getItems(id)) setItemPacked(i.id, true, STAFF);
    completePacking(id, STAFF);
    expect((await m.post(`/api/orders/${id}/finalize`, { packs_confirmed: true })).status).toBe(200);
    await m.get(`/api/orders/${id}/notify`); // looking at the step sends nothing and asks for nothing
    expect(requireOrder(id).payment_state).toBe('not_requested');
    const due = requireOrder(id).final_total_cents!;
    expect((await m.post(`/api/orders/${id}/payments`, { method: 'eft', amount_cents: due, confirmed_received: true, reference: 'x' })).status).toBeLessThan(500);
    if (requireOrder(id).payment_state !== 'paid') (await import('../server/domain/payments')).recordVerifiedPayment(id, { method: 'eft', amount_cents: due }, STAFF, 'staff');
    transition(id, 'out_for_delivery', STAFF, 'manager');
    transition(id, 'completed', STAFF, 'manager');
    const { runReorderReminders } = await import('../server/domain/retention');
    db().prepare('UPDATE customers SET marketing_consent = 1').run();
    runReorderReminders(new Date(Date.now() + 15 * 86400_000));
    await flush();
    expect(toCustomer()).toHaveLength(1);
  });

  it('a sign-in code the customer asks for still arrives, and "order received" can be switched on', async () => {
    updateSettings('notifications', { autoKinds: ['order_received', 'order_confirmed'] }, null);
    const c = new Client(buildApp());
    await c.post('/api/public/orders', { customer: { name: 'Zanele Test', phone: '082 555 0123', email: 'zanele@example.com' }, items: [{ ...mince, product_id: productId('beef_mince_lean') }], delivery_address: '3 Bush Road, Hoedspruit', delivery_instructions: 'gate 1', client_ref: 'inv-notify-2' });
    await flush();
    expect(toCustomer()).toHaveLength(1);
    await c.post('/api/public/account/code', { email: 'zanele@example.com' });
    await flush();
    expect(toCustomer()).toHaveLength(2);
  });
});

describe('notify customer: email, WhatsApp, both or nobody', () => {
  const ready = async () => {
    const id = packed();
    const m = await signedIn('manager');
    await m.post(`/api/orders/${id}/finalize`, { packs_confirmed: true });
    await flush();
    outbox.length = 0;
    const opts = (await m.get(`/api/orders/${id}/notify`)).body;
    return { id, m, opts, pay: opts.messages[0] };
  };
  it('suggests the payment message with every line and the exact amount; "both" emails once and returns a WhatsApp link', async () => {
    const { id, m, opts, pay } = await ready();
    expect(pay.kind).toBe('payment');
    const due = requireOrder(id).final_total_cents!;
    expect(opts).toMatchObject({ email: 'zanele@example.com', whatsapp: true });
    const r = await m.post(`/api/orders/${id}/notify`, { kind: 'payment', email: true, whatsapp: true, text: pay.text });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.emailed_to).toBe('zanele@example.com');
    const wa = decodeURIComponent(r.body.whatsapp_url);
    expect(wa).toMatch(/^https:\/\/wa\.me\/27825550123\?text=Hi Zanele/);
    await flush();
    expect(toCustomer()).toHaveLength(1);
    for (const t of [wa, toCustomer()[0].text]) { expect(t).toMatch(/1[,.]2 kg/); expect(t).toMatch(/\/pay\//); }
    const req = db().prepare("SELECT amount_cents FROM payment_requests WHERE order_id = ? AND status = 'open'").all(id) as any[];
    expect(req).toEqual([{ amount_cents: due }]);
    expect(requireOrder(id).payment_state).toBe('requested');
  });
  it('WhatsApp only and "don’t notify" send no email; the choice is recorded', async () => {
    const { id, m, pay } = await ready();
    const none = await m.post(`/api/orders/${id}/notify`, { kind: 'payment', email: false, whatsapp: false });
    expect(none.body).toEqual({ emailed_to: null, whatsapp_url: null });
    expect(requireOrder(id).payment_state).toBe('not_requested');
    const wa = await m.post(`/api/orders/${id}/notify`, { kind: 'payment', email: false, whatsapp: true, text: pay.text });
    expect(wa.body.whatsapp_url).toMatch(/wa\.me/);
    await flush();
    expect(toCustomer()).toHaveLength(0);
    const types = (db().prepare('SELECT type FROM order_events WHERE order_id = ?').all(id) as any[]).map((e) => e.type);
    expect(types).toContain('customer_not_notified');
    expect(types).toContain('payment_request_whatsapp');
  });
  it('refuses an empty message, a message that no longer fits, and someone without permission; edited text is escaped', async () => {
    const { id, m } = await ready();
    expect((await m.post(`/api/orders/${id}/notify`, { kind: 'payment', email: true, whatsapp: false, text: '  ' })).status).toBe(400);
    expect((await m.post(`/api/orders/${id}/notify`, { kind: 'delivered', email: true, whatsapp: false, text: 'x' })).status).toBe(409);
    expect((await (await signedIn('viewer')).post(`/api/orders/${id}/notify`, { kind: 'custom', email: true, whatsapp: false, text: 'x' })).status).toBe(403);
    await m.post(`/api/orders/${id}/notify`, { kind: 'custom', email: true, whatsapp: false, text: '<img src=x onerror=1>' });
    await flush();
    expect(toCustomer()[0].html).not.toContain('<img src=x');
  });
});

describe('editing the invoice after weighing', () => {
  const setup = async () => { const id = packed(); return { id, m: await signedIn('manager') }; };
  const save = (m: Client, id: string, b: any) => m.req('PUT', `/api/orders/${id}/invoice-edit`, b);

  it('price per kg, weight, line total, delivery and a discount all add up, and the price list is untouched', async () => {
    const { id, m } = await setup();
    const list = (db().prepare('SELECT price_cents FROM products WHERE id = ?').get(productId('beef_ribeye_bone')) as any).price_cents;
    const fixed = getItems(id)[1].final_cents!;
    expect((await save(m, id, edit(id, { delivery_fee_cents: 10000, adjustment_cents: -2500, adjustment_label: 'Loyal customer' }, { weight_g: 1250, unit_price_cents: 20000 }))).status).toBe(200);
    expect(requireOrder(id).final_total_cents).toBe(25000 + fixed + 10000 - 2500);
    expect(getItems(id)[0]).toMatchObject({ price_cents: 20000, original_unit_price_cents: list, packed_weight_g: 1250 });
    expect((db().prepare('SELECT price_cents FROM products WHERE id = ?').get(productId('beef_ribeye_bone')) as any).price_cents).toBe(list);
    // a total typed by hand wins, until the weight is changed again
    await save(m, id, edit(id, {}, { line_cents: 19999 }));
    expect(getItems(id)[0]).toMatchObject({ final_cents: 19999, line_override_cents: 19999 });
    setItemWeight(getItems(id)[0].id, 1000, STAFF);
    expect(getItems(id)[0]).toMatchObject({ final_cents: 20000, line_override_cents: null });
  });

  it('after finalizing: a new version, the old payment link stops, the new request and customer pages show the new amount', async () => {
    const { id, m } = await setup();
    await m.post(`/api/orders/${id}/finalize`, { packs_confirmed: true });
    const first = requireOrder(id).final_total_cents!;
    const one = await m.post(`/api/orders/${id}/notify`, { kind: 'payment', email: true, whatsapp: false, text: 'pay' });
    expect(one.status).toBe(200);
    await flush();
    const oldTok = toCustomer().pop()!.text.match(/\/pay\/(\S+)/)![1];
    expect((await save(m, id, edit(id, { adjustment_cents: -5000, adjustment_label: 'Discount' }))).status).toBe(200);
    expect(latestFinalization(id)).toMatchObject({ version: 2, total_cents: first - 5000 });
    const oldPage = await new Client(buildApp()).get(`/api/public/pay/${oldTok}`);
    expect(oldPage.body.pay?.amount_due_cents ?? null).toBeNull();
    const opts = (await m.get(`/api/orders/${id}/notify`)).body;
    expect(opts.messages[0].text).toMatch(/replaces the earlier amount/);
    expect(opts.messages[0].text).toMatch(/Discount/);
    await m.post(`/api/orders/${id}/notify`, { kind: 'payment', email: true, whatsapp: false, text: opts.messages[0].text });
    await flush();
    const tok = toCustomer().pop()!.text.match(/\/pay\/(\S+)/)![1];
    const pay = (await new Client(buildApp()).get(`/api/public/pay/${tok}`)).body.pay;
    expect(pay).toMatchObject({ amount_due_cents: first - 5000, total_cents: first - 5000, adjustment: { label: 'Discount', cents: -5000 } });
    expect(pay.lines.reduce((t: number, l: any) => t + l.line_cents, 0) + pay.delivery_fee_cents + pay.adjustment.cents).toBe(pay.total_cents);
    const page = (await new Client(buildApp()).get(`/api/public/o/${orderToken(id)}`)).body.order;
    expect(page.money).toMatchObject({ due_cents: first - 5000, adjustment_cents: -5000, adjustment_label: 'Discount' });
    expect((db().prepare("SELECT COUNT(*) n FROM payment_requests WHERE order_id = ? AND status = 'open'").get(id) as any).n).toBe(1);
  });

  it('is refused once money is involved, before packing, for staff without the right, and for nonsense', async () => {
    const { id, m } = await setup();
    const bad = async (b: any) => { const before = requireOrder(id).final_total_cents; const r = await save(m, id, b); expect(r.status, JSON.stringify(r.body)).toBe(400); expect(requireOrder(id).final_total_cents).toBe(before); };
    await bad(edit(id, { adjustment_cents: -99_999_999 }));
    await bad(edit(id, {}, { weight_g: -5 }));
    await bad(edit(id, {}, { weight_g: null }));
    await bad(edit(id, {}, { unit_price_cents: -1 }));
    await bad({ ...edit(id), lines: edit(id).lines.slice(0, 1) }); // a line missing
    await bad({ ...edit(id), lines: [edit(id).lines[0], edit(id).lines[0]] }); // the same line twice
    const other = packed({ customer: { new: { name: 'Other', email: null, phone: '0825550999' } }, customer_email: null });
    await bad({ ...edit(id), lines: [edit(id).lines[0], { item_id: getItems(other)[1].id, line_cents: 1 }] }); // another order's line
    expect((await save(await signedIn('staff'), id, edit(id))).status).toBe(403);
    await m.post(`/api/orders/${id}/finalize`, { packs_confirmed: true });
    await m.post(`/api/orders/${id}/notify`, { kind: 'payment', email: true, whatsapp: false, text: 'pay' });
    await flush();
    const tok = toCustomer().pop()!.text.match(/\/pay\/(\S+)/)![1];
    await new Client(buildApp()).post(`/api/public/pay/${tok}/declare`, { confirm: true, payer_reference: 'Z' });
    expect((await save(m, id, edit(id, { adjustment_cents: -100 }))).status).toBe(409); // customer says they've paid
    expect((await m.post(`/api/orders/${id}/notify`, { kind: 'payment', email: true, whatsapp: false, text: 'pay' })).status).toBe(409); // and isn't asked again
    (await import('../server/domain/payments')).recordVerifiedPayment(id, { method: 'eft', amount_cents: requireOrder(id).final_total_cents! }, STAFF, 'staff');
    expect((await save(m, id, edit(id, { adjustment_cents: -100 }))).status).toBe(409); // paid
    const early = createOrder({ customer: { new: { name: 'Early', email: null, phone: '0825550777' } }, source: 'phone', status: 'confirmed', fulfilment_type: 'collection', items: lines() as any }, STAFF);
    expect((await save(m, early.id, edit(early.id, {}, { weight_g: 900 }))).status).toBe(409);
  });
});

describe('festive look and product of the month', () => {
  it('starts once for three days, ends by itself, and never overrides what the farm set up', async () => {
    const { activeFestive, seasonalSetup } = await import('../server/domain/seasonal');
    const start = new Date('2026-12-23T10:00:00Z');
    seasonalSetup(start);
    expect(activeFestive(start)).toEqual({ until: '2026-12-26T10:00:00.000Z' });
    expect(activeFestive(new Date('2026-12-26T10:00:01Z'))).toBeNull();
    expect(getSettings().showcase).toMatchObject({ enabled: true, product_id: productId('beef_ribeye_bone'), badge: 'Product of the month', starts: '2026-12-23', ends: '2027-01-23' });
    updateSettings('festive', { enabled: false }, null);
    updateSettings('showcase', { enabled: false }, null);
    seasonalSetup(new Date('2026-12-24T10:00:00Z')); // a restart doesn't bring them back
    expect(activeFestive(start)).toBeNull();
    expect(getSettings().showcase.enabled).toBe(false);
  });
  it('never runs into January, and leaves an existing showcase alone', async () => {
    const { activeFestive, seasonalSetup } = await import('../server/domain/seasonal');
    updateSettings('showcase', { enabled: false, product_id: productId('beef_mince_lean') }, null);
    seasonalSetup(new Date('2026-12-30T10:00:00Z'));
    expect(activeFestive(new Date('2026-12-31T20:00:00Z'))).not.toBeNull();
    expect(activeFestive(new Date('2026-12-31T22:00:00Z'))).toBeNull(); // midnight in South Africa
    expect(getSettings().showcase.product_id).toBe(productId('beef_mince_lean'));
  });
  it('the confirmation email says amounts are approximate', async () => {
    packed();
    await flush();
    expect(toCustomer()[0].text).toMatch(/All amounts are approximate.*300 g may come out at 350 g/s);
  });
});
