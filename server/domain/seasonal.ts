import { db, now } from '../db/db.js';
import { addDays, localDate } from '../lib/time.js';
import { businessTz, getSettings, updateSettings } from '../services/settings.js';
import { listProducts } from './products.js';

/** The festive look, while it is on and its end time hasn't passed. It switches itself off. */
export function activeFestive(at = new Date()): { until: string } | null {
  const f = getSettings().festive;
  return f.enabled && f.until && Date.parse(f.until) > at.getTime() ? { until: f.until } : null;
}

const DONE = 'setup_festive_2026';
/**
 * Runs once, the first time this version starts: the festive look for three days (never past 31 December
 * 2026), and Rib-Eye on the Bone as product of the month, unless the farm already set up a showcase itself.
 */
export function seasonalSetup(at = new Date()) {
  if (db().prepare('SELECT 1 FROM settings WHERE key = ?').get(DONE)) return;
  const end = Math.min(at.getTime() + 3 * 86400_000, Date.parse('2026-12-31T21:59:59.000Z'));
  if (end > at.getTime()) updateSettings('festive', { enabled: true, until: new Date(end).toISOString() }, null);
  const rib = listProducts().find((p) => p.slug === 'beef_ribeye_bone' && p.active && p.customer_visible);
  if (rib && !getSettings().showcase.product_id) {
    const today = localDate(at, businessTz());
    updateSettings('showcase', { enabled: true, product_id: rib.id, sale_option: null, badge: 'Product of the month', headline: 'Rib-Eye on the Bone', blurb: 'Our own farm-raised beef, cut to order with the bone left in. Made for the braai.', starts: today, ends: addDays(today, 31), version: at.getTime() }, null);
  }
  db().prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(DONE, 'true', now());
}
