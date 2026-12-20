import { addDays, localDate } from '../lib/time.js';
import { businessTz, getSettings } from '../services/settings.js';
import { listProducts } from './products.js';

/**
 * PRODUCT SHOWCASE: one product at a time, advertised as a rounded pop-up on the home page and the order
 * page. The farm picks the product and the price point (sale option), writes a headline and a line or two,
 * optionally adds a photo, and sets the dates. The price always comes live from the catalogue, so the ad can
 * never show a stale price. Hidden automatically outside its dates, when switched off, or if the product is
 * no longer orderable.
 */
export function activeShowcase(publicProductOf: (p: any, show: boolean) => any) {
  const s = getSettings();
  const sc = s.showcase;
  if (!sc?.enabled || !sc.product_id) return null;
  const today = localDate(new Date(), businessTz());
  if (sc.starts && today < sc.starts) return null;
  if (sc.ends && today > sc.ends) return null;
  const p = listProducts().find((x) => x.id === sc.product_id && x.customer_visible && x.active);
  if (!p) return null;
  const pub = publicProductOf(p, s.customerForm.showPrices);
  const option = pub.sale_options?.find((o: any) => o.id === sc.sale_option) ?? null;
  const price = s.customerForm.showPrices ? (option ? { cents: option.price_cents ?? null, label: option.label } : { cents: pub.price_cents ?? null, label: pub.price_unit === 'kg' ? 'per kg' : pub.price_unit === 'each' ? 'each' : '' }) : null;
  return {
    id: p.id,
    version: sc.version,
    badge: sc.badge || 'Featured',
    headline: sc.headline || p.customer_name,
    blurb: sc.blurb || p.description || '',
    image: sc.image || p.image || null,
    name: p.customer_name,
    price,
    option: option ? option.id : null,
    ends: sc.ends,
    on_home: sc.surfaces.home,
    on_order: sc.surfaces.order,
  };
}

export const SHOWCASE_MAX_DAYS = 120;
export function showcaseDefaultDates() {
  const today = localDate(new Date(), businessTz());
  return { starts: today, ends: addDays(today, 7) };
}
