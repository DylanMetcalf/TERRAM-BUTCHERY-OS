import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client, freshDb, productId, signedIn } from './helpers';
import { buildApp } from '../server/app';
import { db } from '../server/db/db';
import { outbox } from '../server/services/email';
import { processOutbox } from '../server/services/notify';
import { orderFromToken, orderToken } from '../server/services/links';
import { createOrder } from '../server/domain/orders';

/**
 * Security audit, run as tests so it stays true. Covers: nothing staff-only answers without a login, roles
 * can't step up, cross-site requests are refused, tokens can't be forged, hostile input can't break pages or
 * emails, files can't be traversed or smuggled, secrets never reach the public API, and guessing is rate limited.
 */
const STAFF = { userId: null, kind: 'user' as const, name: 'Test staff' };
let ip = 0;
beforeEach(() => {
  freshDb('terram');
  outbox.length = 0;
  process.env.EMAIL_TRANSPORT = 'memory';
});
afterEach(() => {
  delete process.env.EMAIL_TRANSPORT;
});
const from = () => ({ 'x-forwarded-for': `198.51.100.${++ip % 250}-${ip}` });

describe('security audit', () => {
  it('every staff API route refuses a visitor who is not signed in', async () => {
    const app = buildApp();
    const open = (p: string) => p.startsWith('/api/public') || p.startsWith('/api/auth/') || p === '/api/health' || p.startsWith('/api/integrations/') || p === '/api/auth' ;
    const routes = (app as any).routes.filter((r: any) => r.path.startsWith('/api/') && !open(r.path) && r.method !== 'ALL');
    expect(routes.length).toBeGreaterThan(100);
    const bad: string[] = [];
    for (const r of routes) {
      const path = r.path.replace(/:[A-Za-z_]+(\{[^}]*\})?\??/g, 'x');
      const res = await app.request(path, { method: r.method, headers: { 'x-terram': '1', 'content-type': 'application/json', ...from() }, body: ['GET', 'HEAD'].includes(r.method) ? undefined : '{}' });
      if (![401, 403].includes(res.status)) bad.push(`${r.method} ${r.path} → ${res.status}`);
    }
    expect(bad, bad.join('\n')).toEqual([]);
  });

  it('roles cannot step up: staff and viewers are refused on settings, users, exports and writes', async () => {
    const staff = await signedIn('staff');
    const viewer = await signedIn('viewer');
    for (const c of [staff, viewer]) {
      expect((await c.req('PUT', '/api/admin/settings/business', { name: 'Hacked' })).status).toBe(403);
      expect((await c.req('PUT', '/api/admin/settings/blocklist', { entries: [] })).status).toBe(403);
      expect((await c.post('/api/admin/users', { name: 'x', email: 'x@y.co', role: 'admin', password: 'password123' })).status).toBe(403);
    }
    expect((await viewer.post('/api/orders', { customer: { name: 'V', phone: '0825550001' }, items: [{ product_id: productId('beef_mince_lean'), sale_option: '500g', qty: { kind: 'count', count: 1 } }] })).status).toBe(403);
    expect((await staff.get('/api/admin/email-audit')).status).toBe(403);
  });

  it('cross-site and header-less state changes are refused; hardening headers are on', async () => {
    const app = buildApp();
    const m = await signedIn('manager', app);
    const noHeader = await app.request('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json', cookie: (m as any).cookie }, body: '{}' });
    expect(noHeader.status).toBe(403);
    const cross = await app.request('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json', 'x-terram': '1', origin: 'https://evil.example', host: 'terramfarm.co.za', cookie: (m as any).cookie }, body: '{}' });
    expect(cross.status).toBe(403);
    const home = await app.request('/', { headers: { host: 'terramfarm.co.za' } });
    expect(home.headers.get('x-content-type-options')).toBe('nosniff');
    expect(home.headers.get('x-frame-options')).toBe('DENY');
    expect(home.headers.get('referrer-policy')).toBeTruthy();
    expect(home.headers.get('content-security-policy') ?? '').toMatch(/default-src 'self'/);
    expect(home.headers.get('content-security-policy') ?? '').toMatch(/frame-ancestors 'none'/);
  });

  it('the session cookie is HttpOnly and SameSite', async () => {
    const app = buildApp();
    const email = `cookie-${Math.random().toString(36).slice(2, 7)}@terram.test`;
    const { createUser } = await import('../server/domain/users');
    createUser({ name: 'Cookie', email, role: 'staff', password: 'password123' }, { userId: null, kind: 'system' });
    const res = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-terram': '1', ...from() }, body: JSON.stringify({ email, password: 'password123' }) });
    const set = res.headers.get('set-cookie') ?? '';
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=(Lax|Strict)/i);
  });

  it('guessing passwords is rate limited', async () => {
    const app = buildApp();
    const h = { 'content-type': 'application/json', 'x-terram': '1', 'x-forwarded-for': '203.0.113.201' };
    let last = 0;
    for (let i = 0; i < 14; i++) last = (await app.request('/api/auth/login', { method: 'POST', headers: h, body: JSON.stringify({ email: 'nobody@terram.test', password: `wrong-${i}` }) })).status;
    expect(last).toBe(429);
  });

  it('forged or altered order and payment links reveal nothing', async () => {
    const app = buildApp();
    const o = createOrder({ customer: { new: { name: 'Link Check', email: 'link@example.com', phone: '0825550888' } }, source: 'phone', status: 'confirmed', customer_email: 'link@example.com', fulfilment_type: 'collection', items: [{ product_id: productId('beef_mince_lean'), sale_option: '500g', qty: { kind: 'count', count: 1 } } as any] }, STAFF);
    const good = orderToken(o.id);
    expect(orderFromToken(good)).toBe(o.id);
    const flip = good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A');
    for (const t of [flip, good + 'x', o.id, `${o.id}.`, `${o.id}.${'A'.repeat(32)}`, '../../etc/passwd', 'x'.repeat(500)]) {
      const r = await app.request(`/api/public/o/${encodeURIComponent(t)}`, { headers: { 'x-terram': '1', ...from() } });
      expect([400, 404, 410], t.slice(0, 20)).toContain(r.status);
      expect(await r.text()).not.toMatch(/Link Check|link@example\.com/);
    }
    const pay = await app.request('/api/public/pay/not-a-real-token', { headers: { 'x-terram': '1', ...from() } });
    expect([400, 404, 410]).toContain(pay.status);
    // one customer's link never opens another customer's order
    const o2 = createOrder({ customer: { new: { name: 'Other Person', email: 'other@example.com', phone: '0825550889' } }, source: 'phone', status: 'confirmed', fulfilment_type: 'collection', items: [{ product_id: productId('beef_mince_lean'), sale_option: '500g', qty: { kind: 'count', count: 1 } } as any] }, STAFF);
    const mixed = `${o2.id}.${good.split('.')[1]}`;
    expect(orderFromToken(mixed)).toBeNull();
  });

  it('hostile text in an order is stored as plain text and escaped in emails', async () => {
    const app = buildApp();
    const c = new Client(app);
    const xss = `<img src=x onerror=alert(1)><script>alert('x')</script>`;
    const r = await c.req('POST', '/api/public/orders', {
      customer: { name: xss, phone: '082 555 0999', email: 'xss@example.com' },
      items: [{ product_id: productId('beef_mince_lean'), sale_option: '500g', qty: { kind: 'count', count: 1 } }],
      delivery_address: `12 Kerk Street ${xss}`, delivery_instructions: xss, notes: xss, client_ref: `sec-xss-${Date.now()}`,
    }, from());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    outbox.length = 0;
    for (let i = 0; i < 4; i++) { await new Promise((x) => setTimeout(x, 15)); await processOutbox(); }
    for (const m of outbox) expect(m.html).not.toMatch(/<img src=x|<script>alert/);
    const m = await signedIn('manager');
    const detail = (await m.get(`/api/orders?search=Kerk`)).body;
    expect(JSON.stringify(detail)).toContain('<img src=x'); // kept as plain data; the web app only ever renders it as text (React escapes it)
  });

  it('SQL-injection style input cannot break search, sign-in or the order form', async () => {
    const app = buildApp();
    const m = await signedIn('manager', app);
    for (const evil of [`' OR 1=1 --`, `"; DROP TABLE orders; --`, `%' UNION SELECT password_hash FROM users --`, '\u0000', 'a'.repeat(5000)]) {
      for (const path of [`/api/orders?search=${encodeURIComponent(evil)}`, `/api/customers?q=${encodeURIComponent(evil)}`, `/api/search?q=${encodeURIComponent(evil)}`]) {
        const res = await m.get(path);
        expect(res.status, path.slice(0, 60)).toBeLessThan(500);
      }
      const code = await app.request('/api/public/account/code', { method: 'POST', headers: { 'content-type': 'application/json', 'x-terram': '1', ...from() }, body: JSON.stringify({ email: evil }) });
      expect(code.status).toBeLessThan(500);
    }
    expect((db().prepare('SELECT COUNT(*) n FROM users').get() as any).n).toBeGreaterThan(0); // tables still there
  });

  it('files cannot be fetched outside the app, and bad uploads are refused', async () => {
    const app = buildApp();
    for (const p of ['/..%2f..%2fetc%2fpasswd', '/%2e%2e/%2e%2e/etc/passwd', '/api/../../etc/passwd', '/assets/..%2f..%2fpackage.json', '/server/db/schema.ts', '/.env', '/data/terram.db']) {
      const res = await app.request(p, { headers: { host: 'terramfarm.co.za' } });
      const body = await res.text();
      expect(body, p).not.toMatch(/root:x:0|CREATE TABLE|SMTP_PASS|"dependencies"/);
    }
    const o = createOrder({ customer: { new: { name: 'Upload Check', email: 'up@example.com', phone: '0825550890' } }, source: 'phone', status: 'confirmed', fulfilment_type: 'collection', items: [{ product_id: productId('beef_mince_lean'), sale_option: '500g', qty: { kind: 'count', count: 1 } } as any] }, STAFF);
    const c = new Client(app);
    for (const f of [{ name: 'proof.html', type: 'text/html', bytes: Buffer.from('<script>alert(1)</script>') }, { name: 'proof.exe', type: 'application/x-msdownload', bytes: Buffer.from('MZ') }, { name: 'proof.svg', type: 'image/svg+xml', bytes: Buffer.from('<svg onload=alert(1)/>') }]) {
      const res = await c.upload(`/api/public/o/${orderToken(o.id)}/proof`, f);
      expect(res.status, f.name).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
  });

  it('malformed requests get tidy errors with no stack traces, and the public API never leaks secrets', async () => {
    const app = buildApp();
    const bad = await app.request('/api/public/orders', { method: 'POST', headers: { 'content-type': 'application/json', 'x-terram': '1', ...from() }, body: '{not json' });
    expect(bad.status).toBeLessThan(500);
    expect(await bad.text()).not.toMatch(/at .*\.(ts|js):\d+|node_modules/);
    const info = JSON.stringify((await app.request('/api/public/info', { headers: from() }).then((r) => r.json())));
    for (const secret of ['accountNumber', 'branchCode', 'SMTP', 'password', 'app_secret', 'staffEmails', 'notifyEmails', 'paymentReviewEmails', 'blocklist']) expect(info, secret).not.toContain(secret);
    const catalogue = await app.request('/api/public/catalogue', { headers: from() }).then((r) => r.text());
    expect(catalogue).not.toMatch(/cost_cents|supplier|margin/i);
  });

  it('a blocked customer gets the same neutral answer however they try', async () => {
    const { updateSettings } = await import('../server/services/settings');
    updateSettings('blocklist', { entries: [{ id: 'b1', label: 'Test block', phones: ['0825550123'], emails: [], businesses: [], addresses: [], note: '', added_at: '2026-01-01T00:00:00.000Z' }] }, null);
    const c = new Client(buildApp());
    const r = await c.req('POST', '/api/public/orders', { customer: { name: 'Anyone', phone: '+27 (0)82 555 0123', email: 'a@b.co' }, items: [{ product_id: productId('beef_mince_lean'), sale_option: '500g', qty: { kind: 'count', count: 1 } }], delivery_address: '1 Long Street, Town', delivery_instructions: 'gate', client_ref: `sec-block-${Date.now()}` }, from());
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toMatch(/Test block|blocklist/i); // never reveals why, or who is on the list
  });
});
