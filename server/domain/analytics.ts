import { db, now } from '../db/db.js';
import { localDate } from '../lib/time.js';
import { businessTz } from '../services/settings.js';
import { visitorKey } from '../services/links.js';

/**
 * WEBSITE & SALES ANALYTICS. Visits are counted without cookies or personal data: one anonymous, daily-changing
 * key per visitor (see visitorKey). Sales are read from the real orders and payments, so they cover everything since launch.
 */
export const HIT_PAGES = ['home', 'order', 'about', 'faq', 'account', 'privacy', 'order_page', 'pay'] as const;
export type HitPage = (typeof HIT_PAGES)[number];
const BOT = /bot|crawl|spider|slurp|preview|monitor|uptime|headless|curl|wget|python-requests|lighthouse|pingdom|facebookexternalhit/i;

export function recordHit(h: { page: HitPage; started?: boolean; ip: string; ua: string; dnt?: boolean }) {
  if (h.dnt || !h.ua || BOT.test(h.ua)) return false;
  const day = localDate(new Date(), businessTz());
  const key = visitorKey(day, h.ip || 'unknown', h.ua.slice(0, 200));
  const seeOrder = h.page === 'order' ? 1 : 0;
  const started = h.started ? 1 : 0;
  db().prepare('INSERT INTO site_visits (day, visitor, pages, saw_order, started, first_seen) VALUES (?,?,?,?,?,?) ON CONFLICT(day, visitor) DO UPDATE SET pages = pages + ?, saw_order = MAX(saw_order, ?), started = MAX(started, ?)').run(day, key, h.started ? 0 : 1, seeOrder, started, now(), h.started ? 0 : 1, seeOrder, started);
  if (!h.started) db().prepare('INSERT INTO site_page_hits (day, page, hits) VALUES (?,?,1) ON CONFLICT(day, page) DO UPDATE SET hits = hits + 1').run(day, h.page);
  return true;
}

const cents = (n: unknown) => Number(n ?? 0);

export function analytics() {
  const tz = businessTz();
  const today = localDate(new Date(), tz);
  const one = (sql: string, ...a: unknown[]) => db().prepare(sql).get(...a) as any;
  // ── Sales to date (real orders; sample/test data and cancelled orders excluded) ──
  const live = 'is_sample = 0 AND status != \'cancelled\'';
  const value = 'COALESCE(final_total_cents, confirmed_total_cents, estimated_total_cents, 0)';
  const first = one(`SELECT MIN(created_at) AS d FROM orders WHERE ${live}`).d as string | null;
  const totals = one(`SELECT COUNT(*) AS orders, SUM(source = 'form') AS online, SUM(confirmed_at IS NOT NULL) AS confirmed, SUM(status = 'completed') AS completed, SUM(CASE WHEN confirmed_at IS NOT NULL THEN ${value} ELSE 0 END) AS confirmed_value, SUM(CASE WHEN status = 'completed' THEN ${value} ELSE 0 END) AS completed_value, SUM(CASE WHEN confirmed_at IS NOT NULL THEN ${value} ELSE 0 END) AS value FROM orders WHERE ${live}`);
  const paid = one("SELECT COALESCE(SUM(p.amount_cents),0) AS paid, COUNT(DISTINCT p.order_id) AS orders FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.status = 'verified' AND o.is_sample = 0 AND o.status != 'cancelled'");
  const cancelled = one("SELECT COUNT(*) AS n FROM orders WHERE is_sample = 0 AND status = 'cancelled'").n;
  const customers = one(`SELECT COUNT(*) AS n, SUM(k > 1) AS repeat FROM (SELECT customer_id, COUNT(*) AS k FROM orders WHERE ${live} GROUP BY customer_id)`);
  const months = db().prepare(`SELECT substr(created_at,1,7) AS month, COUNT(*) AS orders, SUM(CASE WHEN confirmed_at IS NOT NULL THEN ${value} ELSE 0 END) AS value FROM orders WHERE ${live} GROUP BY 1 ORDER BY 1`).all() as any[];
  const paidByMonth = new Map((db().prepare("SELECT substr(p.created_at,1,7) AS month, SUM(p.amount_cents) AS paid FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.status = 'verified' AND o.is_sample = 0 AND o.status != 'cancelled' GROUP BY 1").all() as any[]).map((r) => [r.month, r.paid]));
  const topProducts = db().prepare(`SELECT COALESCE(i.product_name_snap, p.customer_name) AS name, COUNT(DISTINCT i.order_id) AS orders FROM order_items i JOIN orders o ON o.id = i.order_id JOIN products p ON p.id = i.product_id WHERE o.is_sample = 0 AND o.status != 'cancelled' AND i.status = 'active' GROUP BY 1 ORDER BY orders DESC LIMIT 8`).all();
  // ── Visits (from the day counting began) ──
  const since = one('SELECT MIN(day) AS d FROM site_visits').d as string | null;
  const v = one('SELECT COUNT(*) AS visits, COALESCE(SUM(saw_order),0) AS saw_order, COALESCE(SUM(started),0) AS started, COALESCE(SUM(pages),0) AS pages FROM site_visits');
  const onlineSince = since ? one("SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN confirmed_at IS NOT NULL THEN COALESCE(final_total_cents, confirmed_total_cents, estimated_total_cents, 0) ELSE 0 END),0) AS value FROM orders WHERE is_sample = 0 AND source = 'form' AND status != 'cancelled' AND substr(created_at,1,10) >= ?", since) : { n: 0, value: 0 };
  const byPage = db().prepare('SELECT page, SUM(hits) AS hits FROM site_page_hits GROUP BY page ORDER BY hits DESC').all();
  const daily = db().prepare("SELECT day, COUNT(*) AS visits FROM site_visits WHERE day >= date(?, '-29 days') GROUP BY day ORDER BY day").all(today);
  const rate = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
  return {
    today,
    sales: {
      since: first,
      orders: cents(totals.orders), online_orders: cents(totals.online), confirmed_orders: cents(totals.confirmed), completed_orders: cents(totals.completed), cancelled_orders: cents(cancelled),
      confirmed_value_cents: cents(totals.confirmed_value), completed_value_cents: cents(totals.completed_value), paid_cents: cents(paid.paid), paid_orders: cents(paid.orders),
      average_order_cents: totals.confirmed ? Math.round(cents(totals.confirmed_value) / cents(totals.confirmed)) : 0,
      customers: cents(customers.n), repeat_customers: cents(customers.repeat),
      by_month: months.map((m) => ({ month: m.month, orders: m.orders, value_cents: cents(m.value), paid_cents: cents(paidByMonth.get(m.month)) })),
      top_products: topProducts,
    },
    visits: {
      tracking_since: since,
      visits: cents(v.visits), page_views: cents(v.pages), saw_order_page: cents(v.saw_order), started_order: cents(v.started),
      online_orders_in_period: cents(onlineSince.n), online_value_in_period_cents: cents(onlineSince.value),
      visit_to_order_pct: rate(cents(onlineSince.n), cents(v.visits)), started_to_order_pct: rate(cents(onlineSince.n), cents(v.started)),
      by_page: byPage, daily,
    },
  };
}
