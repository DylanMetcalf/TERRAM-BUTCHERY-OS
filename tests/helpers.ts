import { openDatabase, setDb } from '../server/db/db';
import { invalidateProducts, listProducts, seedCatalogue } from '../server/domain/products';
import { clearSettingsCache, updateSettings } from '../server/services/settings';
import { resetLinkSecret } from '../server/services/links';
import { createUser } from '../server/domain/users';
import { buildApp } from '../server/app';
import type { Actor } from '../server/services/audit';
import type { Role } from '../shared/permissions';
import { TEST_CATALOGUE } from './fixtures/test-catalogue';

/** Fresh in-memory database with the generic test dictionary (or Terram's real one). */
const ALL_KINDS = ['order_received', 'order_confirmed', 'order_cutting', 'order_ready', 'order_out_for_delivery', 'order_completed', 'order_cancelled', 'timeframe_changed', 'payment_requested', 'payment_verified', 'proof_received', 'proof_rejected', 'declaration_rejected', 'payment_withdrawn', 'payment_declared', 'amendment_proposed', 'reorder_reminder', 'invoice_ready'];
export function freshDb(catalogue: 'test' | 'terram' = 'test', opts: { defaults?: boolean } = {}) {
  const db = openDatabase(':memory:');
  setDb(db);
  invalidateProducts();
  clearSettingsCache();
  resetLinkSecret();
  seedCatalogue(catalogue === 'test' ? TEST_CATALOGUE : undefined);
  // The live default sends one automatic customer email (order confirmed). Tests of the individual email
  // templates switch every kind on; `defaults` keeps the real default (see tests/invoice-notify.test.ts).
  if (!opts.defaults) updateSettings('notifications', { autoKinds: ALL_KINDS }, null);
  return db;
}

export const STAFF: Actor = { userId: null, kind: 'user', name: 'Test staff' };

export function productId(slug: string): string {
  const p = listProducts().find((x) => x.slug === slug);
  if (!p) throw new Error(`no product ${slug}`);
  return p.id;
}

/** HTTP client against the real Hono app, with a cookie jar per user. */
export class Client {
  cookie = '';
  constructor(public app = buildApp()) {}
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-terram': '1', ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, body: json, headers: res.headers };
  }
  get(path: string) {
    return this.req('GET', path);
  }
  /** multipart/form-data upload (proof of payment, invoice files). */
  async upload(path: string, file: { name: string; bytes: Buffer | Uint8Array; type?: string }, fields: Record<string, string> = {}) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    fd.set('file', new File([file.bytes], file.name, { type: file.type ?? 'application/octet-stream' }));
    const res = await this.app.request(path, { method: 'POST', headers: { 'x-terram': '1', ...(this.cookie ? { cookie: this.cookie } : {}) }, body: fd });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, body: json, headers: res.headers };
  }
  /** Raw response (for file downloads). */
  async raw(path: string) {
    return this.app.request(path, { headers: { 'x-terram': '1', ...(this.cookie ? { cookie: this.cookie } : {}) } });
  }
  post(path: string, body?: unknown, headers?: Record<string, string>) {
    return this.req('POST', path, body ?? {}, headers);
  }
  patch(path: string, body?: unknown) {
    return this.req('PATCH', path, body ?? {});
  }
}

export async function signedIn(role: Role, app = buildApp()) {
  const email = `${role}-${Math.random().toString(36).slice(2, 8)}@terram.test`;
  createUser({ name: `${role} user`, email, role, password: 'password123' }, { userId: null, kind: 'system' });
  const c = new Client(app);
  const r = await c.post('/api/auth/login', { email, password: 'password123' }, { 'x-forwarded-for': `192.0.2.${Math.floor(Math.random() * 250)}-${email}` });
  if (r.status !== 200) throw new Error('login failed');
  return c;
}

/**
 * Final weighing → finalize → staff-verified payment, as the business does it after packing.
 * Weighed lines get their ordered weight (or 1 kg) as the "actual" weight. The order ends up ready.
 */
export async function weighFinalizeAndPay(orderId: string, actor: Actor = { userId: null, kind: 'user', name: 'Test staff' }) {
  const { getItems, setItemWeight, orderMoney, requireOrder } = await import('../server/domain/orders');
  const { finalizeOrder } = await import('../server/domain/finalize');
  const { recordVerifiedPayment } = await import('../server/domain/payments');
  for (const it of getItems(orderId)) {
    if (it.pricing === 'by_weight' || it.pricing === 'estimate') setItemWeight(it.id, it.qty.weight_g ? it.qty.weight_g * (it.qty.kind === 'portions' ? it.qty.count ?? 1 : 1) : 1000, actor);
  }
  finalizeOrder(orderId, actor, { packsConfirmed: true });
  const due = orderMoney(orderId).balance_cents!;
  recordVerifiedPayment(orderId, { method: 'cash', amount_cents: due }, actor, 'staff');
  return requireOrder(orderId);
}
