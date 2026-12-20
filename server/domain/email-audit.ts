import { db } from '../db/db.js';
import { STALE_ORDER_DAYS } from './lifecycle.js';

/**
 * "Why did a customer get this twice, or about an old order?" Everything here is read-only, from the
 * record of what the system queued and sent: repeats of the same email to the same person for the same
 * order, and customer emails sent about orders that were already old.
 */
export function emailAudit(days = 60) {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const repeats = db()
    .prepare(
      `SELECT n.kind, n.recipient, n.order_id, o.order_number, COUNT(*) AS times, MIN(COALESCE(n.sent_at, n.created_at)) AS first_at, MAX(COALESCE(n.sent_at, n.created_at)) AS last_at
       FROM notifications n LEFT JOIN orders o ON o.id = n.order_id
       WHERE n.audience = 'customer' AND n.channel = 'email' AND n.status IN ('sent','queued') AND n.created_at >= ? AND n.order_id IS NOT NULL AND n.kind NOT IN ('payment_reminder')
       GROUP BY n.kind, n.recipient, n.order_id HAVING COUNT(*) > 1 ORDER BY last_at DESC LIMIT 100`,
    )
    .all(since);
  const about_old_orders = db()
    .prepare(
      `SELECT n.kind, n.recipient, o.order_number, o.created_at AS order_created_at, COALESCE(n.sent_at, n.created_at) AS at,
              CAST((julianday(COALESCE(n.sent_at, n.created_at)) - julianday(o.created_at)) AS INTEGER) AS order_age_days
       FROM notifications n JOIN orders o ON o.id = n.order_id
       WHERE n.audience = 'customer' AND n.channel = 'email' AND n.status IN ('sent','queued') AND n.created_at >= ?
         AND julianday(n.created_at) - julianday(o.created_at) > ? AND n.kind NOT IN ('signin_code','payment_requested','payment_reminder','payment_verified','invoice_ready','declaration_rejected','proof_rejected','payment_withdrawn','amendment_proposed')
       ORDER BY at DESC LIMIT 100`,
    )
    .all(since, STALE_ORDER_DAYS);
  const by_kind = db()
    .prepare("SELECT kind, COUNT(*) AS n FROM notifications WHERE audience = 'customer' AND channel = 'email' AND status IN ('sent','queued') AND created_at >= ? GROUP BY kind ORDER BY n DESC")
    .all(since);
  const suppressed = (db().prepare("SELECT COUNT(*) n FROM order_events WHERE type = 'email_suppressed' AND created_at >= ?").get(since) as { n: number }).n;
  return { days, stale_after_days: STALE_ORDER_DAYS, repeats, about_old_orders, by_kind, suppressed };
}
