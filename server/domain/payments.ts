import { db, id, nextCounter, now, tx } from '../db/db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { audit, type Actor } from '../services/audit.js';
import { publish } from '../services/realtime.js';
import { getSettings } from '../services/settings.js';
import { notify } from '../services/notify.js';
import { orderUrl, payUrl, siteUrl } from '../services/links.js';
import { formatTimeframe, layout, money, signOff } from '../services/templates.js';
import { paymentMethods } from '../services/payment-config.js';
import { raiseException, resolveOrderExceptions } from './exceptions.js';
import { addEvent, orderMoney, requireOrder, transition, type PaymentState } from './orders.js';
import { customerContact, staffEmails } from './lifecycle.js';

/**
 * PAYMENTS. One authoritative record per order:
 *   payment_requests — what we asked the customer to pay (one open at a time; superseded when the
 *                      amount changes, so an old amount can't settle a changed order);
 *   payments         — money actually received and VERIFIED (by PayFast's confirmed notification,
 *                      or by a staff member checking the bank), each with a receipt number;
 *   payment_proofs   — EFT proof the customer uploaded. A proof never marks an order paid on its own.
 * orders.payment_state is derived from these by recomputePayment(); fulfilment status is separate.
 */

export type PaymentMethod = 'online' | 'eft' | 'cash' | 'card' | 'other';
export const METHOD_LABEL: Record<PaymentMethod, string> = { online: 'Online (PayFast)', eft: 'EFT', cash: 'Cash', card: 'Card', other: 'Other' };
export const PAYMENT_STATE_LABEL: Record<PaymentState, string> = {
  not_requested: 'Not requested yet',
  requested: 'Payment requested',
  pending: 'Online payment in progress',
  proof_submitted: 'Awaiting verification',
  rejected: 'Payment not received',
  waived: 'Payment waived',
  partially_paid: 'Partly paid',
  paid: 'Paid',
  failed: 'Payment failed',
  refunded: 'Refunded',
};

export function openRequest(orderId: string) {
  return db().prepare("SELECT * FROM payment_requests WHERE order_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 1").get(orderId) as any | undefined;
}

/** Works out the payment state from verified payments, proofs and requests. The only writer of payment_state. */
export function recomputePayment(orderId: string): PaymentState {
  const o = db().prepare('SELECT payment_state, payment_status FROM orders WHERE id = ?').get(orderId) as any;
  if (!o) return 'not_requested';
  const paid = (db().prepare("SELECT COALESCE(SUM(amount_cents),0) s FROM payments WHERE order_id = ? AND status = 'verified'").get(orderId) as { s: number }).s;
  const m = orderMoney(orderId);
  const due = m.due_cents;
  const proofs =
    (db().prepare("SELECT COUNT(*) n FROM payment_proofs WHERE order_id = ? AND status = 'submitted'").get(orderId) as { n: number }).n +
    (db().prepare("SELECT COUNT(*) n FROM payment_declarations WHERE order_id = ? AND status = 'submitted'").get(orderId) as { n: number }).n;
  const req = openRequest(orderId);
  const lastFail = db().prepare("SELECT created_at FROM payments WHERE order_id = ? AND status = 'failed' ORDER BY created_at DESC LIMIT 1").get(orderId) as { created_at: string } | undefined;
  const manualPaid = paid === 0 && o.payment_status === 'paid' && o.payment_state === 'paid';
  const waived = (db().prepare('SELECT payment_waived_at FROM orders WHERE id = ?').get(orderId) as any)?.payment_waived_at;
  const lastRejected = db().prepare("SELECT MAX(reviewed_at) t FROM (SELECT reviewed_at FROM payment_proofs WHERE order_id = ? AND status = 'rejected' UNION ALL SELECT reviewed_at FROM payment_declarations WHERE order_id = ? AND status = 'rejected')").get(orderId, orderId) as { t: string | null };
  let state: PaymentState;
  if (manualPaid) state = 'paid';
  else if (waived && !(paid > 0 && due != null && paid >= due)) state = 'waived';
  else if (paid > 0 && (due == null ? false : paid >= due)) state = 'paid';
  else if (paid > 0) state = 'partially_paid';
  else if (proofs > 0) state = 'proof_submitted';
  else if (req && o.payment_state === 'pending') state = 'pending';
  else if (req && lastFail && lastFail.created_at > req.created_at) state = 'failed';
  else if (req && lastRejected?.t && lastRejected.t > req.created_at) state = 'rejected';
  else if (req) state = 'requested';
  else state = 'not_requested';
  const legacy = state === 'paid' || state === 'waived' ? 'paid' : ['partially_paid', 'proof_submitted', 'pending', 'requested', 'failed', 'rejected'].includes(state) ? 'pending' : 'unpaid';
  db().prepare('UPDATE orders SET amount_paid_cents = ?, payment_state = ?, payment_status = ?, updated_at = ? WHERE id = ?').run(paid, state, legacy, now(), orderId);
  if ((state === 'paid' || state === 'waived') && req) db().prepare("UPDATE payment_requests SET status = 'paid', closed_at = ?, closed_reason = ? WHERE id = ?").run(now(), state === 'waived' ? 'Waived' : 'Paid', req.id);
  // Nothing left to check about money on this order
  if (state === 'paid' || state === 'waived') resolveOrderExceptions(orderId, { keyPrefixes: ['proof:', 'declared:', 'pay-superseded:', 'pay-blocked:'] }, state);
  return state;
}

/** Why a payment request can't be sent yet, or null when it can. */
export function paymentBlocker(orderId: string): string | null {
  const o = requireOrder(orderId);
  if (o.status === 'cancelled') return 'The order is cancelled.';
  if (['review', 'needs_clarification'].includes(o.status) || !o.confirmed_at) return 'Confirm the order first.';
  const pending = (db().prepare("SELECT COUNT(*) n FROM order_amendments WHERE order_id = ? AND status = 'proposed' AND requires_approval = 1").get(orderId) as { n: number }).n;
  if (pending) return 'A proposed change is still waiting for the customer’s answer.';
  const blocking = (db().prepare("SELECT COUNT(*) n FROM exceptions WHERE order_id = ? AND status = 'open' AND severity = 'blocking'").get(orderId) as { n: number }).n;
  if (blocking) return 'There are open questions on this order.';
  if (!o.finalized_at) return 'Do the final weighing and finalize the order first.';
  const m = orderMoney(orderId);
  if (m.due_cents == null) return 'The final amount isn’t known yet.';
  if ((m.balance_cents ?? 0) <= 0) return 'Nothing is owed on this order.';
  const methods = paymentMethods();
  if (!methods.eft && !methods.online) return 'No payment method is set up yet (Settings → Payments).';
  return null;
}

/**
 * Creates the payment request for the balance owed. Any older open request is superseded, so
 * only the current amount can be paid. Returns the existing request if one for this exact amount is open.
 */
export function createPaymentRequest(orderId: string, actor: Actor, opts: { notify?: boolean } = {}) {
  const blocker = paymentBlocker(orderId);
  if (blocker) throw conflict(blocker);
  const m = orderMoney(orderId);
  const amount = m.balance_cents!;
  const existing = openRequest(orderId);
  if (existing && existing.amount_cents === amount) return { request: existing, created: false };
  const rid = id('prq_');
  const fin = db().prepare('SELECT id FROM order_finalizations WHERE order_id = ? AND superseded_at IS NULL ORDER BY version DESC LIMIT 1').get(orderId) as { id: string } | undefined;
  const expires = new Date(Date.now() + getSettings().payments.linkDays * 86400_000).toISOString();
  tx(() => {
    if (existing) db().prepare("UPDATE payment_requests SET status = 'superseded', closed_at = ?, closed_reason = ? WHERE id = ?").run(now(), `Replaced by a request for ${money(amount)}`, existing.id);
    db().prepare("INSERT INTO payment_requests (id, order_id, amount_cents, status, created_by_kind, created_by, created_at, expires_at, finalization_id) VALUES (?,?,?,'open',?,?,?,?,?)").run(rid, orderId, amount, actor.kind, actor.userId, now(), expires, fin?.id ?? null);
    addEvent(orderId, 'payment_requested', `Payment requested: ${money(amount)}${existing ? ` (replaces ${money(existing.amount_cents)})` : ''}`, actor, { request_id: rid, amount_cents: amount });
    resolveOrderExceptions(orderId, { keyPrefixes: ['pay-superseded:', 'pay-blocked:'] }, 'new request');
    audit(actor, 'payment.requested', 'order', orderId, `Payment of ${money(amount)} requested`, { request_id: rid });
    recomputePayment(orderId);
  });
  const request = db().prepare('SELECT * FROM payment_requests WHERE id = ?').get(rid) as any;
  if (opts.notify) sendPaymentRequestEmail(orderId, request);
  publish(['orders'], { orderId });
  return { request, created: true };
}

/** The payment request message (email and WhatsApp share the facts). */
export function paymentRequestMessage(orderId: string, request: any) {
  const o = requireOrder(orderId);
  const c = customerContact(orderId);
  const s = getSettings();
  const url = payUrl(request);
  const support = [s.business.phone ? `WhatsApp or call us on ${s.business.phone}` : null, s.business.email ? `email ${s.business.email}` : null].filter(Boolean).join(', or ');
  const whatsapp = [
    `Hi ${c.firstName}, your ${s.business.name} order #${o.order_number} has been packed and weighed.`,
    `Amount due: ${money(request.amount_cents)}`,
    `Pay by EFT using the banking details on your secure payment page: ${url}`,
    `Please use ${o.order_number} as your payment reference. Once you've paid, open the same link and tap “Already paid?” on your payment page — no proof of payment needed. We'll confirm as soon as it reflects; your order is released for ${o.fulfilment_type === 'collection' ? 'collection' : 'delivery'} once payment is confirmed.`,
    `Thank you!`,
  ].join('\n\n');
  const email = layout({
    subject: `Payment for your order #${o.order_number}: ${money(request.amount_cents)}`,
    preheader: `Your order is packed and weighed. Amount due ${money(request.amount_cents)}.`,
    greeting: `Hi ${c.firstName},`,
    intro: [`Your order #${o.order_number} has been packed and weighed, and the final amount is ready.`],
    blocks: [
      { facts: [['Amount due', money(request.amount_cents)], ['Payment reference', `${o.order_number}`]] },
      { heading: 'How to pay', paragraphs: ['Open your secure payment page for our banking details. Pay by EFT from your banking app using your order number as the reference.', 'Once you’ve paid, open your payment page again and tap “Already paid?” there. No proof of payment is needed (you can upload one if you have it).', `Payment must reflect in our account before your order is released for ${o.fulfilment_type === 'collection' ? 'collection' : 'delivery'}. We’ll let you know as soon as it has been verified.`] },
    ],
    cta: { label: 'Open my payment page', url },
    closing: [`Questions? ${support || 'Reply to this email'} with your order number #${o.order_number}.`, ...signOff()],
  });
  return { url, email, whatsapp, to: c.email, phone: o.contact_phone ?? o.customer_phone ?? null, firstName: c.firstName, customerId: c.customerId };
}

export function sendPaymentRequestEmail(orderId: string, request: any, resend = 0) {
  const m = paymentRequestMessage(orderId, request);
  if (!m.to) return null;
  const s = getSettings();
  return notify({ key: `payment_requested:${request.id}${resend ? `:resend${resend}` : ''}`, kind: 'payment_requested', audience: 'customer', manual: true, to: [m.to], ...m.email, replyTo: s.business.email || null, orderId, customerId: m.customerId });
}

/** Called whenever an order's lines or weights change: an open request for the wrong amount stops being payable. */
export function supersedeIfAmountChanged(orderId: string) {
  const req = openRequest(orderId);
  if (!req) return;
  const m = orderMoney(orderId);
  if (m.balance_cents === req.amount_cents) return;
  db().prepare("UPDATE payment_requests SET status = 'superseded', closed_at = ?, closed_reason = 'Order total changed' WHERE id = ?").run(now(), req.id);
  const o = requireOrder(orderId);
  addEvent(orderId, 'payment_request_superseded', `Payment request for ${money(req.amount_cents)} withdrawn because the order total changed`, { userId: null, kind: 'system' }, { request_id: req.id });
  raiseException({ type: 'payment_issue', severity: 'warning', title: `Send #${o.order_number} a new payment request`, detail: `The order total changed after ${money(req.amount_cents)} was requested. The old request can no longer be paid.`, order_id: orderId, dedupe_key: `pay-superseded:${orderId}` });
  recomputePayment(orderId);
}

export interface RecordPaymentInput {
  method: PaymentMethod;
  amount_cents: number;
  request_id?: string | null;
  provider?: string | null;
  provider_ref?: string | null;
  proof_id?: string | null;
  note?: string | null;
  /** When the money was paid (yyyy-mm-dd) and the bank reference, as recorded by staff. */
  paid_on?: string | null;
  reference?: string | null;
}

/** Records money that has been VERIFIED as received. Gives it a receipt number and tells the customer and staff. */
export function recordVerifiedPayment(orderId: string, input: RecordPaymentInput, actor: Actor, verifiedBy: 'staff' | 'provider') {
  if (!Number.isInteger(input.amount_cents) || input.amount_cents <= 0) throw badRequest('Enter the amount received.');
  const o = requireOrder(orderId);
  if (input.provider && input.provider_ref) {
    const dup = db().prepare('SELECT id FROM payments WHERE provider = ? AND provider_ref = ?').get(input.provider, input.provider_ref) as { id: string } | undefined;
    if (dup) return { payment: db().prepare('SELECT * FROM payments WHERE id = ?').get(dup.id) as any, duplicate: true };
  }
  const pid = id('pay_');
  let receipt = 0;
  tx(() => {
    receipt = nextCounter('receipt_number');
    db()
      .prepare("INSERT INTO payments (id, order_id, request_id, method, amount_cents, status, provider, provider_ref, receipt_number, verified_by, verified_by_kind, proof_id, note, paid_on, reference, created_at) VALUES (?,?,?,?,?,'verified',?,?,?,?,?,?,?,?,?,?)")
      .run(pid, orderId, input.request_id ?? null, input.method, input.amount_cents, input.provider ?? null, input.provider_ref ?? null, receipt, actor.userId, verifiedBy, input.proof_id ?? null, input.note?.trim().slice(0, 500) || null, input.paid_on ?? null, input.reference?.trim().slice(0, 80) || null, now());
    addEvent(orderId, 'payment_verified', `Payment verified: ${money(input.amount_cents)} by ${METHOD_LABEL[input.method]} (receipt R${receipt})`, actor, { payment_id: pid, amount_cents: input.amount_cents, method: input.method, verified_by: verifiedBy, provider_ref: input.provider_ref ?? null });
    audit(actor, 'payment.verified', 'order', orderId, `#${o.order_number}: ${money(input.amount_cents)} ${METHOD_LABEL[input.method]} verified (${verifiedBy})`, { payment_id: pid });
    const state = recomputePayment(orderId);
    const m = orderMoney(orderId);
    if (m.due_cents != null && m.paid_cents > m.due_cents)
      raiseException({ type: 'payment_issue', severity: 'warning', title: `#${o.order_number} has been overpaid`, detail: `Received ${money(m.paid_cents)} against ${money(m.due_cents)} due. Arrange a refund or credit with the customer.`, order_id: orderId, dedupe_key: `overpaid:${orderId}` });
    void state;
  });
  db().prepare("UPDATE payment_declarations SET status = 'accepted', reviewed_by = ?, reviewed_at = ? WHERE order_id = ? AND status = 'submitted'").run(actor.userId, now(), orderId);
  // Paid in full (however it was paid): any proof still waiting is settled too, so nobody is asked to confirm it again
  if (recomputePayment(orderId) === 'paid') {
    db().prepare("UPDATE payment_proofs SET status = 'accepted', reviewed_by = ?, reviewed_at = ? WHERE order_id = ? AND status = 'submitted'").run(actor.userId, now(), orderId);
    resolveOrderExceptions(orderId, { keyPrefixes: ['proof:', 'declared:'] }, 'paid');
  }
  recomputePayment(orderId);
  // Paid in full and already packed & finalized: it's ready to go out (one email covers both)
  let released = false;
  const cur = requireOrder(orderId);
  if (cur.payment_state === 'paid' && cur.status === 'packed' && cur.finalized_at) {
    transition(orderId, 'ready', actor, null, { system: true, silent: true, note: 'paid — ready for ' + (cur.fulfilment_type === 'collection' ? 'collection' : 'delivery') });
    released = true;
  }
  const c = customerContact(orderId);
  const s = getSettings();
  const after = requireOrder(orderId);
  if (c.email) {
    const f = s.fulfilment;
    // The customer's day: the expected date we confirmed (or their preferred date), if there is one
    const day = after.expected_from ? formatTimeframe(after.expected_from, after.expected_to) : after.requested_date ? formatTimeframe(after.requested_date, null) : null;
    const next = released
      ? after.fulfilment_type === 'collection'
        ? `Your order is now ready for collection from ${[f.collectionPlace, f.collectionAddress].filter(Boolean).join(', ')}${f.collectionHours ? ` (${f.collectionHours})` : ''}${day ? `, from ${day}` : ''}.`
        : day
          ? `Your order is confirmed for delivery and will be out for delivery on ${day}. We’ll be in touch if anything changes.`
          : 'Your order is now ready, and we’ll be in touch to arrange your delivery day.'
      : null;
    const e = layout({
      subject: released ? `Payment received — order #${o.order_number} is ready` : `Payment received for order #${o.order_number} — thank you`,
      preheader: `We've received ${money(input.amount_cents)}.`,
      greeting: `Hi ${c.firstName},`,
      intro: [`We've received and verified your payment of ${money(input.amount_cents)} for order #${o.order_number}. Thank you!`, ...(next ? [next] : [])],
      blocks: [{ facts: [['Receipt number', `R${receipt}`], ['Paid by', METHOD_LABEL[input.method]], ...(after.payment_state === 'partially_paid' ? [['Still to pay', money(orderMoney(orderId).balance_cents)] as [string, string]] : [])] }],
      cta: { label: 'View my receipt', url: orderUrl(orderId, `/receipt/${pid}`) },
      closing: signOff(),
    });
    notify({ key: `payment_verified:${pid}`, kind: 'payment_verified', audience: 'customer', to: [c.email], ...e, replyTo: s.business.email || null, orderId, customerId: c.customerId });
  }
  if (verifiedBy === 'provider') {
    const staff = staffEmails();
    const e = layout({ subject: `Paid online: #${o.order_number} — ${money(input.amount_cents)}`, preheader: `${o.customer_name} paid online.`, intro: [`${o.customer_name} paid ${money(input.amount_cents)} online for order #${o.order_number}. PayFast confirmed the payment.`], cta: { label: 'Open order', url: `${siteUrl()}/orders/${orderId}` } });
    notify({ key: `staff_paid_online:${pid}`, kind: 'staff_payment', audience: 'staff', to: staff, ...e, orderId });
  }
  publish(['orders'], { orderId });
  return { payment: db().prepare('SELECT * FROM payments WHERE id = ?').get(pid) as any, duplicate: false };
}

/** A payment attempt that didn't go through (cancelled or failed at the provider). Nothing is owed or paid by it. */
export function recordFailedPayment(orderId: string, input: { method: PaymentMethod; amount_cents: number; provider: string; provider_ref: string | null; request_id: string | null; note: string }) {
  if (input.provider_ref && db().prepare("SELECT 1 FROM payments WHERE provider = ? AND provider_ref = ?").get(input.provider, input.provider_ref)) return;
  db()
    .prepare("INSERT INTO payments (id, order_id, request_id, method, amount_cents, status, provider, provider_ref, verified_by_kind, note, created_at) VALUES (?,?,?,?,?,'failed',?,?,'provider',?,?)")
    .run(id('pay_'), orderId, input.request_id, input.method, input.amount_cents, input.provider, input.provider_ref, input.note, now());
  addEvent(orderId, 'payment_failed', `Online payment didn’t go through: ${input.note}`, { userId: null, kind: 'system', name: 'PayFast' }, { provider_ref: input.provider_ref });
  db().prepare("UPDATE orders SET payment_state = 'requested' WHERE id = ? AND payment_state = 'pending'").run(orderId);
  recomputePayment(orderId);
  publish(['orders'], { orderId });
}

/** Staff correction: a recorded payment was wrong (e.g. the EFT bounced). Kept in history, no longer counted. */
export function reversePayment(paymentId: string, reason: string, actor: Actor) {
  const p = db().prepare('SELECT * FROM payments WHERE id = ?').get(paymentId) as any;
  if (!p) throw notFound('That payment');
  if (p.status !== 'verified') throw conflict('Only a verified payment can be reversed.');
  if (!reason.trim()) throw badRequest('Say why the payment is being reversed.');
  tx(() => {
    db().prepare("UPDATE payments SET status = 'reversed', note = ? WHERE id = ?").run(`${p.note ? `${p.note} · ` : ''}Reversed: ${reason.trim()}`, paymentId);
    addEvent(p.order_id, 'payment_reversed', `Payment of ${money(p.amount_cents)} reversed: ${reason.trim()}`, actor, { payment_id: paymentId });
    audit(actor, 'payment.reversed', 'order', p.order_id, `Reversed payment R${p.receipt_number} (${money(p.amount_cents)}): ${reason.trim()}`);
    recomputePayment(p.order_id);
  });
  publish(['orders'], { orderId: p.order_id });
}

/** The customer-facing and staff summary of payments on one order. */
export function paymentSummary(orderId: string, opts: { forCustomer?: boolean } = {}) {
  const o = requireOrder(orderId);
  const m = orderMoney(orderId);
  const req = openRequest(orderId);
  const payments = db().prepare("SELECT p.id, p.method, p.amount_cents, p.status, p.receipt_number, p.provider_ref, p.note, p.verified_by_kind, p.paid_on, p.reference, u.name AS verified_by_name, p.created_at FROM payments p LEFT JOIN users u ON u.id = p.verified_by WHERE p.order_id = ? ORDER BY p.created_at").all(orderId) as any[];
  const proofs = db().prepare('SELECT p.id, p.file_id, p.amount_claimed_cents, p.note, p.status, p.review_note, p.created_at, f.filename, f.mime, f.size FROM payment_proofs p JOIN files f ON f.id = p.file_id WHERE p.order_id = ? ORDER BY p.created_at').all(orderId) as any[];
  const methods = paymentMethods();
  return {
    state: o.payment_state,
    state_label: PAYMENT_STATE_LABEL[o.payment_state],
    money: m,
    request: req ? { id: req.id, amount_cents: req.amount_cents, created_at: req.created_at } : null,
    methods: { eft: methods.eft, online: methods.online },
    method_problems: opts.forCustomer ? [] : methods.problems,
    blocker: opts.forCustomer ? null : paymentBlocker(orderId),
    payments: payments
      .filter((p) => !opts.forCustomer || p.status === 'verified')
      .map((p) => ({ ...p, note: opts.forCustomer ? null : p.note, verified_by_name: opts.forCustomer ? null : p.verified_by_name, method_label: METHOD_LABEL[p.method as PaymentMethod] })),
    proofs: proofs.map((p) => ({ ...p, file_id: opts.forCustomer ? undefined : p.file_id, review_note: p.status === 'rejected' || !opts.forCustomer ? p.review_note : null })),
  };
}

// ── EFT proof of payment ─────────────────────────────────────

/** The customer uploads proof of an EFT. This does NOT mark the order paid: staff check the bank first. */
export function submitProof(orderId: string, fileId: string, input: { amount_cents: number | null; note: string | null }) {
  const o = requireOrder(orderId);
  if (o.status === 'cancelled') throw conflict('This order was cancelled.');
  if (o.payment_state === 'paid') throw conflict('This order is already paid. Thank you!');
  const recent = (db().prepare("SELECT COUNT(*) n FROM payment_proofs WHERE order_id = ? AND created_at > ?").get(orderId, new Date(Date.now() - 3600_000).toISOString()) as { n: number }).n;
  if (recent >= 5) throw conflict('We’ve already received several files for this order. Please contact us if something is wrong.');
  const pid = id('pp_');
  const customer: Actor = { userId: null, kind: 'customer', name: o.customer_name };
  tx(() => {
    db().prepare("INSERT INTO payment_proofs (id, order_id, file_id, amount_claimed_cents, note, status, created_at) VALUES (?,?,?,?,?,'submitted',?)").run(pid, orderId, fileId, input.amount_cents, input.note?.trim().slice(0, 500) || null, now());
    addEvent(orderId, 'proof_received', `Proof of payment uploaded${input.amount_cents ? ` (${money(input.amount_cents)})` : ''} — waiting to be checked`, customer, { proof_id: pid });
    recomputePayment(orderId);
  });
  raiseException({ type: 'payment_issue', severity: 'info', title: `Check the EFT for #${o.order_number}`, detail: `${o.customer_name} uploaded proof of payment${input.amount_cents ? ` for ${money(input.amount_cents)}` : ''}. Check the bank, then verify or reject it on the order.`, order_id: orderId, dedupe_key: `proof:${pid}` });
  sendPaymentReviewEmail(orderId, { key: `staff_proof:${pid}`, amount_cents: input.amount_cents, reference: null, proofFileId: fileId, what: 'uploaded proof of payment' });
  const c = customerContact(orderId);
  if (c.email) {
    const ce = layout({ subject: `We've received your proof of payment for #${o.order_number}`, preheader: 'We’ll confirm once we’ve checked it.', greeting: `Hi ${c.firstName},`, intro: ['Thank you. We’ve received your proof of payment and will confirm once we’ve checked that the money has arrived in our account.'], cta: { label: 'View my order', url: orderUrl(orderId) }, closing: signOff() });
    notify({ key: `proof_received:${pid}`, kind: 'proof_received', audience: 'customer', to: [c.email], ...ce, orderId, customerId: c.customerId });
  }
  publish(['orders', 'exceptions'], { orderId });
  return pid;
}

/** Staff decision on a proof: verify the amount actually received, or reject it with a reason the customer sees. */
export function reviewProof(proofId: string, decision: { accept: true; amount_cents: number; note?: string | null } | { accept: false; reason: string }, actor: Actor) {
  const p = db().prepare('SELECT * FROM payment_proofs WHERE id = ?').get(proofId) as any;
  if (!p) throw notFound('That proof of payment');
  if (p.status !== 'submitted') throw conflict('This proof has already been reviewed.');
  const o = requireOrder(p.order_id);
  if (decision.accept) {
    const res = recordVerifiedPayment(p.order_id, { method: 'eft', amount_cents: decision.amount_cents, request_id: openRequest(p.order_id)?.id ?? null, proof_id: proofId, note: decision.note ?? null }, actor, 'staff');
    db().prepare("UPDATE payment_proofs SET status = 'accepted', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?").run(actor.userId, now(), decision.note?.trim() || null, proofId);
    recomputePayment(p.order_id);
    db().prepare("UPDATE exceptions SET status = 'resolved', resolution = 'verified', resolved_by = ?, resolved_at = ? WHERE dedupe_key = ? AND status = 'open'").run(actor.userId, now(), `proof:${proofId}`);
    publish(['orders', 'exceptions'], { orderId: p.order_id });
    return res.payment;
  }
  const reason = decision.reason?.trim();
  if (!reason) throw badRequest('Say why, so the customer knows what to do.');
  tx(() => {
    db().prepare("UPDATE payment_proofs SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?").run(actor.userId, now(), reason.slice(0, 500), proofId);
    addEvent(p.order_id, 'proof_rejected', `Proof of payment not accepted: ${reason}`, actor, { proof_id: proofId });
    audit(actor, 'payment.proof_rejected', 'order', p.order_id, `#${o.order_number}: proof rejected (${reason})`);
    db().prepare("UPDATE exceptions SET status = 'resolved', resolution = 'rejected', resolved_by = ?, resolved_at = ? WHERE dedupe_key = ? AND status = 'open'").run(actor.userId, now(), `proof:${proofId}`);
    recomputePayment(p.order_id);
  });
  const c = customerContact(p.order_id);
  if (c.email) {
    const e = layout({ subject: `About your payment for order #${o.order_number}`, preheader: 'We couldn’t confirm the payment yet.', greeting: `Hi ${c.firstName},`, intro: [`We couldn’t confirm the payment from the proof you sent for order #${o.order_number}.`], blocks: [{ facts: [['Reason', reason]] }], cta: { label: 'View my order', url: orderUrl(p.order_id, '#pay') }, closing: ['If you think this is a mistake, please reply to this email or call us.', ...signOff()] });
    notify({ key: `proof_rejected:${proofId}`, kind: 'proof_rejected', audience: 'customer', to: [c.email], ...e, orderId: p.order_id, customerId: c.customerId });
  }
  publish(['orders', 'exceptions'], { orderId: p.order_id });
  return null;
}

/** A manager settles an order's payment without money changing hands (e.g. a gift or an agreed write-off). Reversible. */
export function waivePayment(orderId: string, reason: string, actor: Actor, undo = false) {
  const o = requireOrder(orderId);
  const why = reason.trim();
  if (!undo && !why) throw badRequest('Say why the payment is being waived.');
  if (!undo && o.payment_state === 'paid') throw conflict('This order is already paid.');
  tx(() => {
    if (undo) db().prepare('UPDATE orders SET payment_waived_at = NULL, payment_waived_by = NULL, payment_waived_reason = NULL WHERE id = ?').run(orderId);
    else db().prepare('UPDATE orders SET payment_waived_at = ?, payment_waived_by = ?, payment_waived_reason = ? WHERE id = ?').run(now(), actor.userId, why.slice(0, 300), orderId);
    addEvent(orderId, undo ? 'payment_unwaived' : 'payment_waived', undo ? 'Payment waiver removed — payment is owed again' : `Payment waived: ${why}`, actor, { reason: why || null });
    audit(actor, undo ? 'payment.unwaived' : 'payment.waived', 'order', orderId, `#${o.order_number}: payment ${undo ? 'waiver removed' : `waived (${why})`}`);
    recomputePayment(orderId);
  });
  publish(['orders'], { orderId });
  return requireOrder(orderId);
}

/** Who is asked to check the bank when a customer says they've paid (Settings → Emails). */
export function paymentReviewRecipients(): string[] {
  const s = getSettings();
  return s.notifications.paymentReviewEmails?.length ? s.notifications.paymentReviewEmails : staffEmails();
}

/**
 * "Payment Verification Required": sent to whoever checks the bank (Sharon by default, Settings →
 * Emails). It never says the payment is verified — it asks for it to be checked. One email per
 * submission (dedupe key), so repeated taps don't spam, but a new proof or declaration does alert.
 */
export function sendPaymentReviewEmail(orderId: string, x: { key: string; amount_cents: number | null; reference: string | null; proofFileId: string | null; what: string }) {
  const o = requireOrder(orderId);
  const to = paymentReviewRecipients();
  if (!to.length) return;
  const due = orderMoney(orderId).balance_cents;
  const when = new Date().toLocaleString('en-ZA', { timeZone: getSettings().business.timezone, dateStyle: 'medium', timeStyle: 'short' });
  const e = layout({
    subject: `Payment Verification Required — ${getSettings().business.name} — #${o.order_number}`,
    preheader: `Please check the bank for ${o.customer_name}'s payment.`,
    intro: [`${o.customer_name} ${x.what} for order #${o.order_number}. Please check the bank account to see whether the money has reflected.`, 'This payment has NOT been verified yet. Only confirm it in Terram once you can see it in the account.'],
    blocks: [{ facts: [['Customer', o.customer_name], ['Order', `#${o.order_number}`], ['Amount they say they paid', x.amount_cents ? money(x.amount_cents) : 'Not given'], ['Amount due', due != null ? money(due) : '—'], ['Submitted', when], ['Payment reference', x.reference || `${o.order_number} (order number)`], ['Proof of payment', x.proofFileId ? 'Attached in Terram (open the order to view it)' : 'None — the customer says they have paid']] }],
    cta: { label: 'Review the payment', url: `${siteUrl()}/orders/${orderId}#payment` },
    links: x.proofFileId ? [{ label: 'Open the proof of payment (sign in required)', url: `${siteUrl()}/api/files/${x.proofFileId}?inline=1` }] : [],
  });
  notify({ key: x.key, kind: 'staff_payment_review', audience: 'staff', to, ...e, orderId });
}

// ── One payment check for everything the customer has sent ────

/** What the customer has told us and is waiting on our bank check (declarations and proofs). */
export function pendingPaymentClaims(orderId: string) {
  const declarations = db().prepare("SELECT id, amount_cents, paid_on, payer_reference, note, created_at FROM payment_declarations WHERE order_id = ? AND status = 'submitted' ORDER BY created_at").all(orderId) as any[];
  const proofs = db().prepare("SELECT p.id, p.file_id, p.amount_claimed_cents, p.note, p.created_at, f.filename FROM payment_proofs p JOIN files f ON f.id = p.file_id WHERE p.order_id = ? AND p.status = 'submitted' ORDER BY p.created_at").all(orderId) as any[];
  return { declarations, proofs };
}

/**
 * The admin has checked the bank for an order whose customer says they've paid.
 * - confirmed: one verified payment of the amount that arrived; every pending claim is closed.
 * - not_received: claims are kept as "not verified" with an internal note; the balance stays owed.
 *   The customer is only emailed if the admin chooses to; a new payment request is a separate, deliberate action.
 * Never sends a payment request.
 */
export function settlePaymentCheck(
  orderId: string,
  input: { result: 'confirmed'; amount_cents: number; paid_on?: string | null; reference?: string | null; note?: string | null } | { result: 'not_received'; note?: string | null; notify_customer?: boolean; message?: string | null },
  actor: Actor,
) {
  const o = requireOrder(orderId);
  if (o.status === 'cancelled') throw conflict('This order is cancelled.');
  if (input.result === 'confirmed' && ['paid', 'waived'].includes(o.payment_state)) throw conflict('This order is already settled. Record any extra money with “Record a payment”.');
  const { declarations, proofs } = pendingPaymentClaims(orderId);
  if (!declarations.length && !proofs.length) throw conflict('There is nothing waiting to be checked on this order.');
  const keys = [...declarations.map((d) => `declared:${d.id}`), ...proofs.map((p) => `proof:${p.id}`)];
  const closeExceptions = (resolution: string) => {
    for (const k of keys) db().prepare("UPDATE exceptions SET status = 'resolved', resolution = ?, resolved_by = ?, resolved_at = ? WHERE dedupe_key = ? AND status = 'open'").run(resolution, actor.userId, now(), k);
  };
  if (input.result === 'confirmed') {
    if (!Number.isInteger(input.amount_cents) || input.amount_cents <= 0 || input.amount_cents > 100_000_000) throw badRequest('Enter the amount that arrived in the bank.');
    if (input.paid_on && !/^\d{4}-\d{2}-\d{2}$/.test(input.paid_on)) throw badRequest('Check the date.');
    const note = input.note?.trim().slice(0, 500) || 'Checked in the bank';
    const res = tx(() => {
      const r = recordVerifiedPayment(orderId, { method: 'eft', amount_cents: input.amount_cents, request_id: openRequest(orderId)?.id ?? null, proof_id: proofs[0]?.id ?? null, note, paid_on: input.paid_on ?? null, reference: input.reference?.trim() || null }, actor, 'staff');
      db().prepare(`UPDATE payment_declarations SET status = 'accepted', reviewed_by = ?, reviewed_at = ? WHERE order_id = ? AND status = 'submitted'`).run(actor.userId, now(), orderId);
      db().prepare(`UPDATE payment_proofs SET status = 'accepted', reviewed_by = ?, reviewed_at = ? WHERE order_id = ? AND status = 'submitted'`).run(actor.userId, now(), orderId);
      closeExceptions('verified');
      recomputePayment(orderId);
      return r;
    });
    publish(['orders', 'exceptions'], { orderId });
    return res.payment;
  }
  const note = input.note?.trim().slice(0, 500) || 'Not found in the bank yet';
  if (input.notify_customer && !(input.message ?? '').trim()) throw badRequest('Write the message the customer will see.');
  tx(() => {
    db().prepare(`UPDATE payment_declarations SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE order_id = ? AND status = 'submitted'`).run(actor.userId, now(), input.notify_customer ? input.message!.trim().slice(0, 500) : null, orderId); // internal notes stay in the history, never on the customer's page
    db().prepare(`UPDATE payment_proofs SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE order_id = ? AND status = 'submitted'`).run(actor.userId, now(), input.notify_customer ? input.message!.trim().slice(0, 500) : null, orderId); // internal notes stay in the history, never on the customer's page
    addEvent(orderId, 'payment_not_received', `Payment not received yet (checked the bank): ${note}`, actor, { note, declarations: declarations.length, proofs: proofs.length, customer_told: !!input.notify_customer });
    audit(actor, 'payment.not_received', 'order', orderId, `#${o.order_number}: payment not found in the bank (${note})`);
    closeExceptions('not_received');
    recomputePayment(orderId);
  });
  const c = customerContact(orderId);
  if (input.notify_customer && c.email) {
    const req = openRequest(orderId);
    const n = (db().prepare("SELECT COUNT(*) n FROM order_events WHERE order_id = ? AND type = 'payment_not_received'").get(orderId) as { n: number }).n;
    const e = layout({ subject: `About your payment for order #${o.order_number}`, preheader: 'We couldn’t find the payment yet.', greeting: `Hi ${c.firstName},`, intro: [`We haven’t been able to find your payment for order #${o.order_number} in our bank account yet.`], blocks: [{ facts: [['From us', input.message!.trim().slice(0, 500)]] }], cta: req ? { label: 'Open my payment page', url: orderUrl(orderId, '#pay') } : undefined, closing: ['If you think this is a mistake, please reply to this email or call us.', ...signOff()] });
    notify({ key: `payment_not_received:${orderId}:${n}`, kind: 'declaration_rejected', audience: 'customer', manual: true, to: [c.email], ...e, orderId, customerId: c.customerId });
  }
  publish(['orders', 'exceptions'], { orderId });
  return null;
}
