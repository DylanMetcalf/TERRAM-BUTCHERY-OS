import { db } from '../db/db.js';
import { audit } from '../services/audit.js';
import { getSettings } from '../services/settings.js';

/**
 * BLOCKED CUSTOMERS. People the business has decided not to trade with online. An entry matches on ANY of:
 *   • a phone number (compared by its last 9 digits, so every way of writing a number matches, landlines too)
 *   • an email address
 *   • a business name appearing in the customer's name, the invoice name/company or the order's address
 *   • a street address appearing in the delivery or billing address
 * A person's first name on its own is never enough. Blocked people can't place or quote orders, ask for an
 * order-history code, or sign in on the website. Staff manage the list in Settings → Blocked customers.
 */
export interface BlockEntry {
  id: string;
  label: string;
  phones: string[];
  emails: string[];
  businesses: string[];
  addresses: string[];
  note: string;
  added_at: string;
}

export interface Identity {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  businesses?: (string | null | undefined)[];
  addresses?: (string | null | undefined)[];
}

const squash = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Last nine digits of a phone number (a South African number without its 0 or +27). */
export function phoneKey(raw: string | null | undefined): string | null {
  const d = (raw ?? '').replace(/\(\s*0\s*\)/g, '').replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : null;
}

export function blockedEntry(who: Identity): BlockEntry | null {
  const entries = getSettings().blocklist?.entries ?? [];
  if (!entries.length) return null;
  const key = phoneKey(who.phone);
  const email = (who.email ?? '').trim().toLowerCase();
  const text = [who.name, ...(who.businesses ?? [])].map(squash).filter(Boolean);
  const addr = [who.address, ...(who.addresses ?? [])].map(squash).filter(Boolean);
  for (const e of entries) {
    if (key && e.phones.some((p) => phoneKey(p) === key)) return e;
    if (email && e.emails.some((x) => x.trim().toLowerCase() === email)) return e;
    if (e.businesses.some((b) => squash(b) && [...text, ...addr].some((t) => (` ${t} `).includes(` ${squash(b)} `)))) return e;
    if (e.addresses.some((a) => squash(a) && addr.some((t) => t.includes(squash(a))))) return e;
  }
  return null;
}

/** True if this phone or email belongs to a blocked entry, directly or via a customer record that has it. */
export function contactBlocked(contact: { phone?: string | null; email?: string | null }): boolean {
  if (blockedEntry(contact)) return true;
  const rows = [] as { name: string; phone: string | null; email: string | null; address: string | null }[];
  const key = phoneKey(contact.phone);
  const email = (contact.email ?? '').trim().toLowerCase();
  if (email) rows.push(...(db().prepare('SELECT name, phone, email, address FROM customers WHERE lower(email) = ?').all(email) as any[]));
  if (key) rows.push(...(db().prepare("SELECT name, phone, email, address FROM customers WHERE phone IS NOT NULL AND substr(replace(replace(replace(replace(phone,' ',''),'+',''),'-',''),'(',''), -9) = ?").all(key) as any[]));
  return rows.some((r) => blockedEntry({ name: r.name, phone: r.phone, email: r.email, address: r.address }));
}

/** Records that a blocked person tried (so staff can see it) without keeping what they typed. */
export function recordBlockedAttempt(entry: BlockEntry, what: string) {
  audit({ userId: null, kind: 'system' } as any, 'blocklist.attempt', 'blocklist', entry.id, `Blocked customer “${entry.label}” tried to ${what}`);
}

export const BLOCKED_MESSAGE = 'We’re not able to take this order online. Please contact us directly.';

/** For orders staff type in: is this customer (or the address/phone on the order) on the blocklist? */
export function blockedForStaff(x: { customer_id?: string | null; customer?: { name?: string | null; phone?: string | null; email?: string | null; address?: string | null } | null; delivery_address?: string | null; contact_phone?: string | null }): BlockEntry | null {
  const c = x.customer_id ? (db().prepare('SELECT name, phone, email, address FROM customers WHERE id = ?').get(x.customer_id) as any) : x.customer;
  const who: Identity = { name: c?.name, phone: c?.phone, email: c?.email, address: x.delivery_address ?? c?.address };
  return blockedEntry(who) ?? (x.contact_phone ? blockedEntry({ phone: x.contact_phone }) : null) ?? (contactBlocked({ phone: c?.phone, email: c?.email }) ? blockedEntry({ phone: c?.phone, email: c?.email }) : null);
}
