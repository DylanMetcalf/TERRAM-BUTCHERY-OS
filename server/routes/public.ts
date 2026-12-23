import { deliveryInfo, standardDeliveryFeeCents } from '../domain/delivery.js';
import { deleteDraft } from './drafts.js';
import { validMobile } from '../../shared/text.js';
import { isReturningCustomer } from '../domain/customer-portal.js';
import { Hono } from 'hono';
import { db, id, now } from '../db/db.js';
import { formatQty } from '../../shared/quantity.js';
import { priceLine, totalOf, withSurcharge } from '../../shared/pricing.js';
import { normalisePhone } from '../../shared/text.js';
import { AppError, badRequest } from '../lib/errors.js';
import { addDays, localDate, weekdayOf } from '../lib/time.js';
import { CUSTOMER } from '../services/audit.js';
import { businessTz, getSettings } from '../services/settings.js';
import { orderToken } from '../services/links.js';
import { paymentMethods } from '../services/payment-config.js';
import { matchCustomer } from '../domain/customers.js';
import { findPossibleDuplicates } from '../domain/duplicates.js';
import { raiseException } from '../domain/exceptions.js';
import { createOrder, getItems, pieceGramsFor, quoteItem, recomputeTotals, requireOrder, validateItem, type ItemInput } from '../domain/orders.js';
import { onOrderReceived } from '../domain/lifecycle.js';
import { listProducts, prepGroups, requireProduct, type Product } from '../domain/products.js';
import { body, PublicOrderSchema } from '../http/schemas.js';
import { rateLimit } from '../http/security.js';
import { activeFestive } from '../domain/seasonal.js';
import { activeShowcase } from '../domain/showcase.js';
import { HIT_PAGES, recordHit } from '../domain/analytics.js';
import { BLOCKED_MESSAGE, blockedEntry, contactBlocked, recordBlockedAttempt } from '../domain/blocklist.js';
import { z } from 'zod';

/** Public customer ordering — feeds the same central order engine as everything else. */
const r = new Hono();

export const PACKAGING_NOTE = 'Our products are supplied frozen and vacuum-packed.';

r.get('/info', (c) => {
  const s = getSettings();
  const today = localDate(new Date(), businessTz());
  const pm = paymentMethods();
  return c.json({
    business: { name: s.business.name, tagline: s.business.tagline, phone: s.business.phone, email: s.business.email, address: s.business.address, instagramUrl: s.business.instagramUrl || null, googleReviewUrl: s.business.googleReviewUrl || null, facebookUrl: s.business.facebookUrl || null },
    delivery: deliveryInfo(),
    showcase: activeShowcase(publicProduct),
    festive: !!activeFestive(), // on or off only: the end time stays in Settings
    content: { aboutIntro: s.content.aboutIntro, aboutSections: s.content.aboutSections, communityNote: s.content.communityNote, socialPopup: s.content.socialPopup !== false, announcement: s.content.announcement?.enabled && s.content.announcement.title.trim() ? { title: s.content.announcement.title, body: s.content.announcement.body } : null },
    // Only what the order form needs — never the internal email recipients or banking details
    form: { enabled: s.customerForm.enabled, intro: s.customerForm.intro, confirmationMessage: s.customerForm.confirmationMessage, showPrices: s.customerForm.showPrices, terms: s.customerForm.terms, noticeNote: s.customerForm.noticeNote, receivedEmail: s.customerForm.emailCustomer && s.notifications.autoKinds.includes('order_received'), emailNote: s.customerForm.emailNote, deliveryDayNote: s.fulfilment.deliveryDayNote, leadTime: s.orders.leadTimeText, packagingNote: PACKAGING_NOTE, freshMaxHours: s.fulfilment.freshMaxHours },
    fulfilment: { collectionDays: s.fulfilment.collectionDays, deliveryDays: s.fulfilment.deliveryDays, deliveryEnabled: s.fulfilment.deliveryEnabled, collectionHours: s.fulfilment.collectionHours, collectionPlace: s.fulfilment.collectionPlace, collectionAddress: s.fulfilment.collectionAddress, deliveryNotes: s.fulfilment.deliveryNotes, deliveryDayNote: s.fulfilment.deliveryDayNote, freeDeliveryKm: s.fulfilment.freeDeliveryKm, deliveryRatePerKmCents: s.fulfilment.deliveryRatePerKmCents, customerChooses: s.fulfilment.customerChooses, showDeliveryFees: s.fulfilment.showDeliveryFees },
    payments: { online: pm.online, eft: pm.eft, guidance: s.payments.guidance },
    // Help page: the farm's own answers, with live values (lead time, fresh/frozen threshold) filled in
    help: {
      faq: s.help.faq.map((f) => {
        const fee = standardDeliveryFeeCents();
        const fill = (t: string) => t.replace(/\{\{leadTime\}\}/g, s.orders.leadTimeText).replace(/\{\{freshMaxHours\}\}/g, String(s.fulfilment.freshMaxHours)).replace(/\{\{deliveryArea\}\}/g, s.fulfilment.deliveryAreaText).replace(/\{\{deliveryFee\}\}/g, fee != null ? `R${(fee / 100).toFixed(2).replace('.', ',')}` : 'confirmed with you');
        return { q: fill(f.q), a: fill(f.a), category: (f as any).category ?? 'Ordering' };
      }),
      whatsapp: s.business.phone ? `https://wa.me/${s.business.phone.replace(/\D/g, '').replace(/^0/, '27')}` : null,
    },
    earliest_date: addDays(today, s.orders.leadTimeDays),
    today,
    currency: s.business.currency,
  });
});

/** Anonymous visit counting (no cookies, nothing personal stored, ignores "Do Not Track" and bots). */
r.post('/hit', rateLimit('site-hit', 240, 10 * 60_000), async (c) => {
  const input = await body(c, z.object({ page: z.enum(HIT_PAGES), started: z.boolean().optional() }));
  recordHit({ page: input.page, started: input.started, ip: c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local', ua: c.req.header('user-agent') ?? '', dnt: c.req.header('dnt') === '1' });
  return c.body(null, 204);
});

r.get('/brand', (c) => {
  const s = getSettings();
  return c.json({ name: s.business.name, tagline: s.business.tagline, primary: s.brand.primary, showName: s.brand.showName, hasLogo: !!s.brand.logo, version: s.brand.version });
});

/** What a customer may see about a product: prices (if shown), sizes, options and availability. */
export function publicProduct(p: Product, showPrices: boolean) {
  const unit = p.price_cents;
  return {
    id: p.id,
    // Products switched off but still "shown on the form" stay listed as out of stock, so customers see them
    out_of_stock: !p.active,
    unavailable_reason: !p.active ? p.unavailable_reason : null,
    name: p.customer_name,
    category: p.category,
    description: p.description,
    image: p.image,
    quantity_type: p.quantity_type,
    allows_portions: p.allows_portions,
    piece_noun: p.piece_noun,
    typical_piece_g: p.typical_piece_g,
    pack_size: p.pack_size,
    min_qty: p.min_qty,
    max_qty: p.max_qty,
    variant_of: p.variant_of,
    variant_label: p.variant_label,
    order_method: p.order_method,
    weight_ranges: p.weight_ranges,
    group_only: p.group_only,
    price_cents: showPrices ? unit : null,
    price_unit: showPrices ? p.price_unit : null,
    sale_options: p.sale_options.map((o) => {
      const q = priceLine({ qty: o.kind === 'pack' ? { kind: 'portions', count: 1, weight_g: o.grams } : { kind: 'count', count: 1, weight_g: null }, unitPriceCents: unit, priceUnit: p.price_unit, saleKind: o.kind, pieceGrams: o.grams });
      return { id: o.id, label: o.label, kind: o.kind, grams: o.grams, price_cents: showPrices ? q.cents : null, pricing: q.pricing };
    }),
    options: prepGroups(p, { customerOnly: true }).map((g) => ({ group: g.group, options: g.options.map((o) => ({ name: o.name, is_default: o.is_default, surcharge_pct: o.surcharge_pct || 0 })) })),
  };
}

r.get('/catalogue', (c) => {
  const show = getSettings().customerForm.showPrices;
  const products = listProducts()
    .filter((p) => p.customer_visible)
    .map((p) => publicProduct(p, show));
  return c.json({ products });
});

/**
 * Prices a basket exactly as the order will be priced, from today's catalogue. The form shows this
 * on the review step, so a customer always sees current prices and availability before sending.
 */
export function quoteBasket(items: ItemInput[]) {
  const show = getSettings().customerForm.showPrices;
  const lines = items.map((it, index) => {
    try {
      const p = requireProduct(it.product_id);
      if (!p.customer_visible) return { index, ok: false, problem: 'This product is no longer on our list.', product_id: it.product_id, pricing: null, cents: null };
      if (!p.active) return { index, ok: false, problem: `${p.customer_name} is out of stock at the moment.`, product_id: it.product_id, pricing: null, cents: null };
      const v = validateItem(it, { customer: true });
      for (const [g, val] of Object.entries(v.preparation)) {
        const opt = p.preparations.find((o) => o.group_name === g && o.name === val);
        if (opt && !opt.customer_visible && it.preparation?.[g]) return { index, ok: false, problem: `That option is not available for ${p.customer_name}.`, product_id: it.product_id, pricing: null, cents: null };
      }
      const q = quoteItem(v);
      return {
        index,
        ok: true,
        problem: null,
        product_id: p.id,
        label: v.sale_option && v.sale_option.kind === 'piece' ? `${v.qty.count} × ${v.sale_option.label}` : `${formatQty(v.qty, p.piece_noun)}${v.weight_pref ? ` (${v.weight_pref.label}${v.weight_pref.min_g ? ' each' : ''})` : ''}`,
        weight_pref: v.weight_pref,
        est_weight_g: v.qty.kind === 'weight' ? v.qty.weight_g : v.qty.kind === 'portions' ? (v.qty.count ?? 0) * (v.qty.weight_g ?? 0) : pieceGramsFor(v) ? (v.qty.count ?? 0) * pieceGramsFor(v)! : null,
        preparation_label: v.preparation_label,
        pricing: show ? q.pricing : 'unpriced',
        cents: show ? q.est_cents : null,
        unit_price_cents: show ? q.unit_price_cents : null,
        price_unit: q.price_unit,
        surcharge_pct: q.surcharge_pct,
      };
    } catch (e) {
      return { index, ok: false, problem: e instanceof AppError ? e.userMessage : 'This item can’t be ordered as chosen.', product_id: it.product_id, pricing: null, cents: null };
    }
  });
  const okLines = lines.filter((l) => l.ok);
  const total = totalOf(okLines.map((l) => ({ pricing: l.pricing as any, cents: l.cents })));
  // Delivery is quoted by the server too (the standard flat fee; other areas are arranged with the customer)
  return { lines, total: { estimate_cents: okLines.length ? total.estimateCents : null, exact: total.exact && okLines.length > 0, pending_lines: total.pendingLines }, delivery: deliveryInfo() };
}

const QuoteSchema = z.object({ items: PublicOrderSchema.shape.items });
r.post('/quote', rateLimit('public-quote', 120, 10 * 60_000), async (c) => {
  const input = await body(c, QuoteSchema);
  return c.json(quoteBasket(input.items as ItemInput[]));
});

void withSurcharge;

r.post('/orders', rateLimit('public-order', 8, 10 * 60_000), async (c) => {
  const s = getSettings();
  if (!s.customerForm.enabled) throw new AppError(503, 'Online ordering is paused at the moment. Please contact us directly.');
  const input = await body(c, PublicOrderSchema);
  if (input.website) return c.json({ ok: true, order_number: null }); // bot trap: pretend success
  // People the business has blocked can't order, however the details are typed (phone, email, business or address)
  const blocked =
    blockedEntry({ name: input.customer.name, phone: input.customer.phone, email: input.customer.email, address: input.delivery_address, businesses: [input.invoice?.billing_name, input.invoice?.company], addresses: [input.invoice?.billing_address] }) ??
    (input.invoice?.billing_email && contactBlocked({ email: input.invoice.billing_email }) ? blockedEntry({ email: input.invoice.billing_email }) : null) ??
    (contactBlocked({ phone: input.customer.phone, email: input.customer.email }) ? blockedEntry({ phone: input.customer.phone, email: input.customer.email }) ?? { id: 'linked', label: 'a blocked customer', phones: [], emails: [], businesses: [], addresses: [], note: '', added_at: '' } : null);
  if (blocked) {
    recordBlockedAttempt(blocked, 'place an online order');
    throw new AppError(403, BLOCKED_MESSAGE, 'blocked');
  }
  const idemKey = `form:${input.client_ref}`;
  const existing = db().prepare('SELECT id FROM orders WHERE idempotency_key = ?').get(idemKey) as any;
  if (existing) {
    const o = requireOrder(existing.id);
    return c.json({ ok: true, order_number: o.order_number, order_url: `/o/${orderToken(o.id)}`, message: s.customerForm.confirmationMessage, replay: true });
  }
  // Business rules the form must respect (never trust the browser)
  const today = localDate(new Date(), businessTz());
  const earliest = addDays(today, s.orders.leadTimeDays);
  const date = input.requested_date ?? null;
  if (date && date < earliest) throw badRequest('Please choose a later date.');
  if (date && date > addDays(today, 90)) throw badRequest('Please choose a date within the next three months.');
  const wd = date ? weekdayOf(date) : null;
  // "Address only" mode: the customer gives an address and the family arranges collection or delivery
  const chooses = s.fulfilment.customerChooses;
  const fulfilmentType = chooses ? (input.fulfilment_type ?? 'collection') : null;
  if (!chooses) {
    if (!input.delivery_address?.trim()) throw badRequest('Please enter your address so we can arrange your order.');
  } else if (fulfilmentType === 'delivery') {
    if (!s.fulfilment.deliveryEnabled) throw badRequest('Delivery is not available at the moment.');
    if (wd != null && !s.fulfilment.deliveryDays.includes(wd)) throw badRequest('We do not deliver on that day.');
    if (!input.delivery_address?.trim()) throw badRequest('Please enter your delivery address.');
  } else if (wd != null && !s.fulfilment.collectionDays.includes(wd)) throw badRequest('We are not open for collections on that day.');
  const special = input.special_request?.trim() || null;
  if (!input.items.length && !special) throw badRequest('Please choose at least one product, or describe what you need under Special requests.');
  // Every line is re-checked and re-priced on the server; the browser's view is never trusted
  const quote = quoteBasket(input.items as ItemInput[]);
  const bad = quote.lines.find((l) => !l.ok);
  if (bad) throw new AppError(400, bad.problem ?? 'Please review your order.', 'basket_problem', { quote });
  if (input.seen_total_cents != null && quote.total.estimate_cents != null && quote.total.estimate_cents !== input.seen_total_cents) {
    throw new AppError(409, 'Some prices have changed since you started your order. Please check the new total and send again.', 'prices_changed', { quote });
  }
  const phone = validMobile(input.customer.phone);
  if (!phone) throw badRequest('Please enter a valid mobile number, e.g. 082 123 4567.');
  // Every order needs an address (collection orders too), so we always know who and where the customer is
  if ((input.delivery_address?.trim().length ?? 0) < 8) throw badRequest(fulfilmentType === 'collection' ? 'Please enter your address, including the area or town.' : 'Please enter your full delivery address, including the area or town.');
  if (fulfilmentType !== 'collection' && (input.delivery_instructions?.trim().length ?? 0) < 3) throw badRequest('Please add delivery instructions (e.g. directions, gate code or where to leave it).');
  const match = matchCustomer({ phone, email: input.customer.email || null });
  const customer = match.status === 'matched' ? { id: match.customer.id } : { new: { name: input.customer.name, phone: input.customer.phone, email: input.customer.email || null, address: input.delivery_address ?? null } };
  const products = new Map(input.items.map((i) => [i.product_id, requireProduct(i.product_id)]));
  // Preserve the raw submission as a message, like any other channel
  const messageId = id('ms_');
  const summary = quote.lines.map((l, k) => `${(l as any).label} ${products.get(l.product_id)!.customer_name}${(l as any).preparation_label ? ` (${(l as any).preparation_label})` : ''}${input.items[k].special_instructions ? ` — ${input.items[k].special_instructions}` : ''}`).join('\n');
  db()
    .prepare("INSERT INTO messages (id, channel, external_id, direction, sender_name, sender_phone, body, received_at, classification, status, created_at) VALUES (?, 'form', ?, 'in', ?, ?, ?, ?, 'new_order', 'processed', ?)")
    .run(messageId, input.client_ref, input.customer.name, phone, `${summary}${special ? `\nSpecial request: ${special}` : ''}\n${fulfilmentType === 'delivery' ? 'Delivery' : fulfilmentType === 'collection' ? 'Collection' : 'Preferred date'} ${date ?? 'not given'}${!chooses && input.delivery_address ? `\nAddress: ${input.delivery_address}` : ''}${input.notes ? `\nNote: ${input.notes}` : ''}\n\n${JSON.stringify(input)}`, now(), now());
  const order = createOrder(
    {
      customer,
      source: 'form',
      items: input.items.map((i) => ({ product_id: i.product_id, sale_option: i.sale_option ?? null, weight_pref: i.weight_pref ?? null, qty: i.qty as any, preparation: i.preparation ?? {}, special_instructions: i.special_instructions ?? null, source_text: 'Order form' })),
      // Online orders always wait for a person at Terram to confirm them. A special request alone has nothing to cut yet.
      status: !input.items.length ? 'needs_clarification' : 'review',
      fulfilment_type: fulfilmentType,
      requested_date: date,
      customer_email: input.customer.email || null,
      invoice: input.invoice ? { billing_name: input.invoice.billing_name, company: input.invoice.company || null, billing_email: input.invoice.billing_email, billing_address: input.invoice.billing_address || null, vat_number: input.invoice.vat_number || null, instructions: input.invoice.instructions || null } : null,
      delivery_address: fulfilmentType === 'collection' ? null : input.delivery_address ?? null,
      contact_phone: phone,
      delivery_notes: fulfilmentType === 'collection' ? null : input.delivery_instructions?.trim() || null,
      notes: [input.notes, fulfilmentType === 'collection' ? `Customer address: ${input.delivery_address!.trim()}` : null].filter(Boolean).join('\n') || null,
      idempotency_key: idemKey,
      message_ids: [messageId],
      created_summary: 'Submitted through the online order form',
    },
    CUSTOMER,
  );
  db().prepare('UPDATE messages SET customer_id = ? WHERE id = ?').run(order.customer_id, messageId);
  // Reminders only with a clear yes; never taken away by ordering without ticking it
  if (input.marketing_consent) db().prepare('UPDATE customers SET marketing_consent = 1, marketing_consent_at = ? WHERE id = ?').run(now(), order.customer_id);
  // Keep the address on the customer's profile if they didn't have one
  db().prepare("UPDATE customers SET address = ? WHERE id = ? AND (address IS NULL OR TRIM(address) = '')").run(input.delivery_address!.trim(), order.customer_id);
  if (input.customer.email) db().prepare('UPDATE customers SET email = COALESCE(email, ?) WHERE id = ?').run(input.customer.email.toLowerCase(), order.customer_id);
  // Products are frozen. Delivery: the standard flat fee, stored on the order now (later fee changes never touch it)
  const std = standardDeliveryFeeCents();
  const arrangement = fulfilmentType === 'collection' ? 'collection' : 'standard';
  // An address with the delivery fee is a delivery (staff can still switch it to collection, which removes the fee)
  db().prepare("UPDATE orders SET storage = 'frozen', delivery_arrangement = ?, delivery_fee_cents = ?, fulfilment_type = COALESCE(fulfilment_type, ?) WHERE id = ?").run(arrangement, arrangement === 'collection' ? 0 : std, arrangement === 'collection' ? 'collection' : 'delivery', order.id);
  recomputeTotals(order.id);
  deleteDraft(c);
  if (special) {
    db().prepare('UPDATE orders SET special_request = ? WHERE id = ?').run(special, order.id);
    raiseException({
      type: 'special_request',
      severity: input.items.length ? 'warning' : 'blocking',
      title: `Special request on order #${order.order_number}`,
      detail: `${input.customer.name} asked: “${special}”. Confirm availability and price with them, then add it to the order.`,
      order_id: order.id,
      message_id: messageId,
      payload: { text: special },
    });
  }
  if (match.status !== 'matched' && match.status !== 'new') {
    raiseException({
      type: 'ambiguous_customer',
      severity: 'warning',
      title: `Is order #${order.order_number} from an existing customer?`,
      detail: `${input.customer.name} (${input.customer.phone}) ordered online as a new customer, but looks similar to an existing one.`,
      order_id: order.id,
      payload: { name: input.customer.name, phone: input.customer.phone, candidates: match.status === 'ambiguous' ? match.candidates.map((x) => ({ id: x.id, name: x.name, phone: x.phone })) : [{ id: match.customer.id, name: match.customer.name, phone: match.customer.phone }], placeholder_customer_id: order.customer_id },
    });
  }
  const dups = findPossibleDuplicates(order.customer_id, getItems(order.id).map((i) => ({ product_id: i.product_id, qty: i.qty })), { excludeOrderId: order.id, requestedDate: order.requested_date });
  if (dups.length)
    raiseException({ type: 'possible_duplicate', severity: 'warning', title: `Online order #${order.order_number} may duplicate #${dups[0].order_number}`, detail: dups[0].reasons.join(', '), order_id: order.id, payload: { duplicate_of: { order_id: dups[0].order_id, order_number: dups[0].order_number } } });
  onOrderReceived(order.id, { special, notes: input.notes ?? null });
  return c.json({ ok: true, order_number: order.order_number, order_url: `/o/${orderToken(order.id)}`, message: s.customerForm.confirmationMessage, returning_customer: isReturningCustomer(order.customer_id, order.id) });
});

export default r;
