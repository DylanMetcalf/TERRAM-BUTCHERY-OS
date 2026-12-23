import { db, now, tx } from '../db/db.js';
import { badRequest, conflict } from '../lib/errors.js';
import { audit, type Actor } from '../services/audit.js';
import { publish } from '../services/realtime.js';
import { money } from '../services/templates.js';
import { finalLine } from '../../shared/pricing.js';
import { addEvent, getItems, recomputeTotals, requireOrder, type OrderItem } from './orders.js';
import { refreshFinalization } from './finalize.js';
import { pendingPaymentClaims } from './payments.js';

/**
 * INVOICE EDITING, after the final weights are in. A manager can change, for this order only: a line's weight,
 * its price per kg, a line's total, the delivery fee, and add one labelled adjustment (a discount or an extra).
 * The catalogue is never touched. Everything flows through the same totals as weighing, so the customer's
 * order page, payment page and payment request always show the edited amount. If the order was already
 * finalized a new version is written and any request for the old amount stops being payable.
 */
export interface InvoiceLineEdit {
  item_id: string;
  weight_g?: number | null;
  unit_price_cents?: number | null;
  /** A set line total; null = worked out from the weight and price. */
  line_cents?: number | null;
}
export interface InvoiceEdit {
  lines: InvoiceLineEdit[];
  delivery_fee_cents: number;
  adjustment_cents: number;
  adjustment_label: string;
}

export const isWeighed = (i: Pick<OrderItem, 'pricing'>) => i.pricing === 'by_weight' || i.pricing === 'estimate';
const kg = (g: number) => `${(g / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} kg`;

/** Why the invoice can't be edited right now, or null. */
export function invoiceEditBlocker(orderId: string): string | null {
  const o = requireOrder(orderId);
  if (!['packed', 'ready', 'out_for_delivery'].includes(o.status)) return 'The invoice can be edited once the order is packed.';
  if ((o.amount_paid_cents ?? 0) > 0) return 'A payment has already been recorded on this order. Reverse it first, then edit the invoice.';
  if (o.payment_state === 'waived') return 'Payment was waived on this order.';
  const claims = pendingPaymentClaims(orderId);
  if (claims.declarations.length || claims.proofs.length) return 'The customer says they’ve paid. Check the bank first, then edit the invoice if you still need to.';
  if (['issued', 'sent'].includes(o.invoice_status)) return 'An invoice file has already been uploaded for this order. Remove it first, so the two can’t disagree.';
  return null;
}

export function saveInvoiceEdit(orderId: string, input: InvoiceEdit, actor: Actor) {
  const blocker = invoiceEditBlocker(orderId);
  if (blocker) throw conflict(blocker);
  const o = requireOrder(orderId);
  const items = new Map(getItems(orderId).map((i) => [i.id, i]));
  const changes: string[] = [];
  const writes: { id: string; weight: number | null; unit: number | null; override: number | null; original: number | null }[] = [];
  const seen = new Set<string>();
  for (const l of input.lines) {
    const it = items.get(l.item_id);
    if (!it || seen.has(l.item_id)) throw badRequest('The order changed while you were editing. Close this and try again.');
    seen.add(l.item_id);
    const name = it.name_snapshot;
    const weighed = isWeighed(it);
    const weight = weighed && l.weight_g !== undefined ? l.weight_g : it.packed_weight_g;
    const unit = weighed && l.unit_price_cents !== undefined ? l.unit_price_cents : it.price_cents;
    if (weighed && (!weight || weight <= 0 || weight > 500_000)) throw badRequest(`Enter the weight of ${name}.`);
    if (weighed && unit == null) throw badRequest(`Enter the price of ${name}.`);
    const calc = finalLine({ pricing: it.pricing, est_cents: it.est_cents, unit_price_cents: unit, price_unit: it.price_unit, packed_weight_g: weight });
    const override = l.line_cents != null && l.line_cents !== calc ? l.line_cents : null;
    if (calc == null && override == null) throw badRequest(`Enter a total for ${name}.`);
    if (weight !== it.packed_weight_g) changes.push(`${name} weight ${it.packed_weight_g ? kg(it.packed_weight_g) : 'none'} → ${kg(weight!)}`);
    if (unit !== it.price_cents) changes.push(`${name} price ${money(it.price_cents)} → ${money(unit)} per ${it.price_unit}`);
    if (override !== (it.line_override_cents ?? null)) changes.push(override != null ? `${name} total set to ${money(override)}${it.final_cents != null ? ` (was ${money(it.final_cents)})` : ''}` : `${name} total back to weight × price`);
    writes.push({ id: it.id, weight, unit, override, original: unit !== it.price_cents ? (it.original_unit_price_cents ?? it.price_cents) : (it.original_unit_price_cents ?? null) });
  }
  if (seen.size !== items.size) throw badRequest('The order changed while you were editing. Close this and try again.');
  const label = input.adjustment_cents ? input.adjustment_label.trim().slice(0, 60) || (input.adjustment_cents < 0 ? 'Discount' : 'Adjustment') : null;
  const adj = input.adjustment_cents || 0;
  const wasAdj = o.price_adjustment_cents ?? 0;
  if (input.delivery_fee_cents !== (o.delivery_fee_cents ?? 0)) changes.push(`Delivery ${money(o.delivery_fee_cents ?? 0)} → ${money(input.delivery_fee_cents)}`);
  if (adj !== wasAdj || (adj && label !== o.price_adjustment_label)) changes.push(adj ? `${label} ${money(adj)}` : 'Adjustment removed');
  if (!changes.length) return requireOrder(orderId);
  tx(() => {
    const ts = now();
    for (const w of writes) db().prepare('UPDATE order_items SET packed_weight_g = ?, unit_price_cents = ?, line_override_cents = ?, original_unit_price_cents = ?, updated_at = ? WHERE id = ?').run(w.weight, w.unit, w.override, w.original === w.unit ? null : w.original, ts, w.id);
    db().prepare('UPDATE orders SET delivery_fee_cents = ?, price_adjustment_cents = ?, price_adjustment_label = ?, updated_at = ? WHERE id = ?').run(input.delivery_fee_cents, adj || null, label, ts, orderId);
    recomputeTotals(orderId);
    const after = requireOrder(orderId);
    if (after.final_total_cents == null) throw badRequest('Some lines still need a weight or a price.');
    if (after.final_total_cents < 0) throw badRequest('The discount is more than the order total.');
    const summary = changes.join('; ');
    addEvent(orderId, 'invoice_edited', `Invoice edited: ${summary}. Total ${money(after.final_total_cents)}`, actor, { changes, before_cents: o.final_total_cents, after_cents: after.final_total_cents });
    audit(actor, 'invoice.edited', 'order', orderId, `#${o.order_number}: ${summary}`.slice(0, 900), { before_cents: o.final_total_cents, after_cents: after.final_total_cents });
    if (o.finalized_at) refreshFinalization(orderId, actor, `invoice edited: ${summary}`, true);
  });
  publish(['orders'], { orderId });
  return requireOrder(orderId);
}
