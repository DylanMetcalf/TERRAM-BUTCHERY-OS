import { db, now } from '../db/db.js';
import { badRequest, conflict } from '../lib/errors.js';
import { normalisePhone } from '../../shared/text.js';
import { audit, type Actor } from '../services/audit.js';
import { notify } from '../services/notify.js';
import { emailConfigured } from '../services/email.js';
import { publish } from '../services/realtime.js';
import { orderUrl } from '../services/links.js';
import { getSettings } from '../services/settings.js';
import { formatTimeframe, layout, money, signOff } from '../services/templates.js';
import { addEvent, orderMoney, requireOrder } from './orders.js';
import { customerContact } from './lifecycle.js';
import { latestFinalization } from './finalize.js';
import { createPaymentRequest, openRequest, paymentBlocker, pendingPaymentClaims, paymentRequestMessage } from './payments.js';

/**
 * "NOTIFY CUSTOMER": the one place staff tell a customer something about an order. Nothing here happens by
 * itself: a person picks the message, can edit it, and chooses Email, WhatsApp, both, or not to notify.
 * The only automatic customer email is "order confirmed" (see services/notify.ts).
 */
export type MessageKind = 'payment' | 'change' | 'preparing' | 'packed' | 'out' | 'delivered' | 'payment_received' | 'timeframe' | 'cancelled' | 'custom';

const LABEL: Record<MessageKind, string> = {
  payment: 'Final amount and payment link',
  change: 'A change that needs their OK',
  preparing: 'Being prepared',
  packed: 'Packed and ready',
  out: 'Out for delivery',
  delivered: 'Delivered / collected',
  payment_received: 'Payment received',
  timeframe: 'Expected date',
  cancelled: 'Order cancelled',
  custom: 'Write your own message',
};

/** Which messages make sense for this order now; the first is the suggested one. */
export function messageKinds(orderId: string): MessageKind[] {
  const o = requireOrder(orderId);
  const pendingChange = !!db().prepare("SELECT 1 FROM order_amendments WHERE order_id = ? AND status = 'proposed' AND requires_approval = 1").get(orderId);
  const paid = ['paid', 'waived'].includes(o.payment_state ?? '');
  const out: MessageKind[] = [];
  if (o.status === 'cancelled') return ['cancelled', 'custom'];
  if (pendingChange) out.push('change');
  if (o.status === 'completed') out.push('delivered');
  if (o.status === 'out_for_delivery') out.push('out');
  // Never ask for money again while the customer's "I've paid" is waiting to be checked
  const claims = pendingPaymentClaims(orderId);
  if (o.finalized_at && !paid && !claims.declarations.length && !claims.proofs.length && !paymentBlocker(orderId)) out.push('payment');
  if (o.payment_state === 'paid') out.push('payment_received');
  if (['packed', 'ready'].includes(o.status)) out.push('packed');
  if (['cutting', 'cut', 'packing'].includes(o.status)) out.push('preparing');
  if (o.expected_from && !['completed', 'out_for_delivery'].includes(o.status)) out.push('timeframe');
  return [...out, 'custom'];
}

/** The final invoice as plain lines, for the message (the same numbers as the payment page). */
function invoiceLines(orderId: string): string[] {
  const s = latestFinalization(orderId)?.snapshot;
  if (!s) return [];
  const w = (g: number) => `${(g / 1000).toLocaleString('en-ZA', { maximumFractionDigits: 3 })} kg`;
  return [
    ...s.lines.map((l) => `${l.name}${l.weight_g ? ` (${w(l.weight_g)})` : ` (${l.qty_label})`}: ${money(l.line_cents)}`),
    ...(s.delivery_fee_cents ? [`Delivery: ${money(s.delivery_fee_cents)}`] : []),
    ...(s.adjustment_cents ? [`${s.adjustment_label ?? 'Adjustment'}: ${money(s.adjustment_cents)}`] : []),
  ];
}

function draft(orderId: string, kind: MessageKind): { subject: string; text: string } {
  const o = requireOrder(orderId);
  const s = getSettings();
  const n = `#${o.order_number}`;
  const collect = o.fulfilment_type === 'collection';
  const f = s.fulfilment;
  const place = [f.collectionPlace, f.collectionAddress].filter(Boolean).join(', ');
  const when = formatTimeframe(o.expected_from, o.expected_to);
  switch (kind) {
    case 'payment': {
      const due = orderMoney(orderId).balance_cents;
      const old = db().prepare("SELECT r.amount_cents FROM payment_requests r WHERE r.order_id = ? AND r.status = 'superseded' AND EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = r.order_id AND e.type IN ('payment_request_sent','payment_request_whatsapp') AND json_extract(e.data, '$.request_id') = r.id) ORDER BY r.created_at DESC LIMIT 1").get(orderId) as { amount_cents: number } | undefined;
      const replaces = old && old.amount_cents !== due ? `\n\nThis replaces the earlier amount of ${money(old.amount_cents)}. Please don’t pay that one.` : '';
      return {
        subject: `Your final amount for order ${n}: ${money(due)}`,
        text: `Your order ${n} has been packed and weighed, so your final amount is ready.\n\n${invoiceLines(orderId).join('\n')}\nFinal amount: ${money(due)}${replaces}\n\nPlease pay by EFT with ${o.order_number} as your reference. Our banking details are on your payment page. Once you’ve paid, tap “Already paid?” there. Your order is released for ${collect ? 'collection' : 'delivery'} once the payment reflects.`,
      };
    }
    case 'change': return { subject: `Please check a change to your order ${n}`, text: `We need your OK on a change to your order ${n}. Please open your order to see it and accept or decline.` };
    case 'preparing': return { subject: `We’ve started preparing your order ${n}`, text: `Our butchery team is preparing your order ${n}.${when ? ` We expect it to be ready ${when}.` : ''}` };
    case 'packed': return { subject: `Your order ${n} is packed`, text: collect ? `Your order ${n} is packed and ready for collection${place ? ` from ${place}` : ''}${f.collectionHours ? ` (${f.collectionHours})` : ''}.` : `Your order ${n} is packed and ready. We’ll be in touch on WhatsApp to arrange your delivery.` };
    case 'out': return { subject: `Your order ${n} is on its way`, text: `Your order ${n} is out for delivery${o.delivery_address ? ` to ${o.delivery_address}` : ''}.` };
    case 'delivered': return { subject: `Thank you for your order ${n}`, text: `Your order ${n} has been ${collect ? 'collected' : 'delivered'}. Thank you for supporting ${s.business.name}! We hope you enjoy it.` };
    case 'payment_received': return { subject: `Payment received for order ${n}`, text: `We’ve received your payment of ${money(o.amount_paid_cents)} for order ${n}. Thank you!` };
    case 'timeframe': return { subject: `Expected date for your order ${n}`, text: `We expect your order ${n} to be ready ${when ?? 'soon'}. We’ll be in touch if anything changes.` };
    case 'cancelled': return { subject: `Your order ${n} has been cancelled`, text: `Your order ${n} has been cancelled. If you didn’t expect this, please get in touch and we’ll help.` };
    case 'custom': return { subject: `About your order ${n}`, text: '' };
  }
}

function link(orderId: string, kind: MessageKind): { label: string; url: string } {
  if (kind === 'payment') return { label: 'Open my payment page', url: paymentRequestMessage(orderId, openRequest(orderId)).url };
  if (kind === 'change') return { label: 'See the change', url: orderUrl(orderId, '#changes') };
  return { label: 'View my order', url: orderUrl(orderId) };
}

const waNumber = (raw: string | null | undefined) => (normalisePhone(raw) ?? '').replace(/\D/g, '') || null;

/** Everything the "Notify customer" step shows. Read-only: creates and sends nothing. */
export function notifyOptions(orderId: string) {
  const o = requireOrder(orderId);
  const c = customerContact(orderId);
  const phone = o.contact_phone ?? o.customer_phone ?? null;
  const last = db().prepare("SELECT type, summary, created_at FROM order_events WHERE order_id = ? AND type IN ('customer_notified','customer_not_notified','payment_request_sent','payment_request_whatsapp','whatsapp_opened') ORDER BY created_at DESC, rowid DESC LIMIT 1").get(orderId) as any;
  return {
    greeting: `Hi ${c.firstName},`,
    email: c.email,
    phone,
    email_ready: emailConfigured(),
    whatsapp: !!waNumber(phone),
    last: last ? { summary: last.summary, at: last.created_at } : null,
    payment_blocker: o.finalized_at && !['paid', 'waived'].includes(o.payment_state ?? '') ? paymentBlocker(orderId) : null,
    messages: messageKinds(orderId).map((k) => ({ kind: k, label: LABEL[k], ...draft(orderId, k) })),
  };
}

export interface NotifyChoice {
  kind: MessageKind;
  email: boolean;
  whatsapp: boolean;
  text: string;
}

/**
 * Sends what staff chose. Email goes from here; WhatsApp comes back as a ready link that staff open and send
 * from their own phone (recorded as opened, never as delivered). With neither, "not notified" is recorded.
 */
export function notifyCustomer(orderId: string, input: NotifyChoice, actor: Actor): { emailed_to: string | null; whatsapp_url: string | null } {
  const o = requireOrder(orderId);
  const c = customerContact(orderId);
  if (!input.email && !input.whatsapp) {
    addEvent(orderId, 'customer_not_notified', `Customer not notified (${LABEL[input.kind].toLowerCase()})`, actor, { kind: input.kind });
    publish(['orders'], { orderId });
    return { emailed_to: null, whatsapp_url: null };
  }
  if (!messageKinds(orderId).includes(input.kind)) throw conflict('The order has moved on since you opened this. Close it and try again.');
  const text = input.text.trim();
  if (!text) throw badRequest('Write the message first.');
  const wa = waNumber(o.contact_phone ?? o.customer_phone);
  if (input.email && !c.email) throw badRequest('This order has no email address. Add one, or use WhatsApp.');
  if (input.whatsapp && !wa) throw badRequest('This order has no mobile number for WhatsApp.');
  const req = input.kind === 'payment' ? (openRequest(orderId) ?? createPaymentRequest(orderId, actor).request) : null;
  if (req && req.amount_cents !== orderMoney(orderId).balance_cents) throw conflict('The amount has changed. Close this and try again.');
  const to = link(orderId, input.kind);
  const s = getSettings();
  let emailed: string | null = null;
  if (input.email) {
    const { subject } = draft(orderId, input.kind);
    const e = layout({
      subject,
      preheader: text.split('\n')[0].slice(0, 120),
      greeting: `Hi ${c.firstName},`,
      intro: text.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean),
      ...(req ? { blocks: [{ facts: [['Amount due', money(req.amount_cents)], ['Payment reference', `${o.order_number}`]] as [string, string][] }] } : {}),
      cta: to,
      closing: signOff(),
    });
    const n = (db().prepare("SELECT COUNT(*) n FROM notifications WHERE order_id = ? AND event_key LIKE 'manual:%'").get(orderId) as { n: number }).n + 1;
    const r = notify({ key: `manual:${orderId}:${n}`, kind: req ? 'payment_requested' : 'order_update', audience: 'customer', manual: true, to: [c.email!], ...e, replyTo: s.business.email || null, orderId, customerId: c.customerId });
    if ((db().prepare('SELECT status FROM notifications WHERE id = ?').get(r.id) as { status: string } | undefined)?.status === 'skipped') throw badRequest('That email address couldn’t be used, so nothing was sent.');
    emailed = c.email;
    addEvent(orderId, req ? 'payment_request_sent' : 'customer_notified', `${LABEL[input.kind]}: emailed to ${c.email}${req ? ` (${money(req.amount_cents)})` : ''}`, actor, { kind: input.kind, channel: 'email', request_id: req?.id ?? null });
  }
  let url: string | null = null;
  if (input.whatsapp) {
    url = `https://wa.me/${wa}?text=${encodeURIComponent(`Hi ${c.firstName},\n\n${text}\n\n${to.label}: ${to.url}`)}`;
    addEvent(orderId, req ? 'payment_request_whatsapp' : 'whatsapp_opened', `${LABEL[input.kind]}: opened in WhatsApp to send by hand${req ? ` (${money(req.amount_cents)})` : ''}`, actor, { kind: input.kind, channel: 'whatsapp', request_id: req?.id ?? null });
  }
  if (input.kind === 'packed') db().prepare('UPDATE orders SET customer_notified_at = COALESCE(customer_notified_at, ?) WHERE id = ?').run(now(), orderId);
  audit(actor, 'order.customer_notified', 'order', orderId, `#${o.order_number}: ${LABEL[input.kind]} (${[emailed && 'email', url && 'WhatsApp'].filter(Boolean).join(' + ')})`);
  publish(['orders'], { orderId });
  return { emailed_to: emailed, whatsapp_url: url };
}
