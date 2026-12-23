import { Hono } from 'hono';
import { z } from 'zod';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, now } from '../db/db.js';
import { ROLES } from '../../shared/permissions.js';
import { badRequest } from '../lib/errors.js';
import { audit } from '../services/audit.js';
import { emailAudit } from '../domain/email-audit.js';
import { analytics } from '../domain/analytics.js';
import { publish } from '../services/realtime.js';
import { getSettings, updateSettings, type BusinessSettings } from '../services/settings.js';
import { exportDataset, report } from '../domain/reports.js';
import { createUser, listUsers, updateUser } from '../domain/users.js';
import { familyCodeSet, familyPeople, setFamilyCode } from '../auth/family.js';
import { destroyAllSessionsExcept, listSessions, SESSION_COOKIE } from '../auth/sessions.js';
import { getCookie } from 'hono/cookie';
import { listBackups, runBackup } from '../services/jobs.js';
import { loadSampleData, removeSampleData, sampleDataStatus } from '../seed/sample.js';
import { actorOf, requirePerm, type Env } from '../http/context.js';
import { body, ymdParam } from '../http/schemas.js';
import { localDate, addDays } from '../lib/time.js';
import { businessTz } from '../services/settings.js';
import { emailConfigured, emailFrom, emailSetup, explainEmailError, sendEmail } from '../services/email.js';
import { rateLimit } from '../http/security.js';
import { can } from '../../shared/permissions.js';
import { roleOf } from '../http/context.js';
import { eftMissing, maskAccount, payfastStatus } from '../services/payment-config.js';

const r = new Hono<Env>();

// ── Settings ────────────────────────────────────────────────
/** Managers see that banking details exist; only admins (who can change them) see the full account number. */
function viewSettings(c: any) {
  const s = getSettings();
  if (can(roleOf(c), 'settings.write')) return s;
  return { ...s, payments: { ...s.payments, accountNumber: maskAccount(s.payments.accountNumber) } };
}

const SectionSchemas: Record<keyof BusinessSettings, z.ZodTypeAny> = {
  business: z.object({
    name: z.string().trim().min(1).max(120),
    tagline: z.string().max(200),
    phone: z.string().max(40),
    email: z.string().max(200),
    address: z.string().max(300),
    timezone: z.string().max(60).refine((tz) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, 'Unknown timezone'),
    currency: z.string().length(3),
    siteUrl: z
      .string()
      .trim()
      .max(200)
      .regex(/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/[^\s]*)?$/i, 'Enter the full web address, starting with https://')
      .refine((u) => !/localhost|127\.0\.0\.1|\.local\b/i.test(u), 'Use the public web address, not a local one.')
      .transform((u) => u.replace(/\/+$/, '')),
    instagramUrl: z.string().trim().max(300).regex(/^(https:\/\/(www\.)?instagram\.com\/[^\s]+)?$/i, 'Paste your Instagram profile link, e.g. https://www.instagram.com/terramfarm'),
    facebookUrl: z.string().trim().max(300).regex(/^(https:\/\/(www\.|m\.)?facebook\.com\/[^\s]+)?$/i, 'Paste your Facebook page link, e.g. https://www.facebook.com/terramfarm'),
    googleReviewUrl: z.string().trim().max(500).regex(/^(https:\/\/(g\.page|maps\.app\.goo\.gl|search\.google\.com|www\.google\.[a-z.]+|google\.[a-z.]+|maps\.google\.[a-z.]+|g\.co)\/[^\s]*)?$/i, 'Paste the “Ask for reviews” link from your Google Business Profile (it starts with https://g.page/ or https://search.google.com/).'),
  }).partial(),
  orders: z.object({
    leadTimeText: z.string().trim().min(1).max(300),
    formOrdersRequireReview: z.boolean(),
    autoReadyAfterPacking: z.boolean(),
    leadTimeDays: z.number().int().min(0).max(30),
    duplicateWindowHours: z.number().int().min(1).max(24 * 30),
    stalledHours: z.number().int().min(1).max(24 * 30),
  }).partial(),
  fulfilment: z.object({
    collectionDays: z.array(z.number().int().min(0).max(6)).max(7),
    deliveryDays: z.array(z.number().int().min(0).max(6)).max(7),
    deliveryEnabled: z.boolean(),
    collectionHours: z.string().max(100),
    collectionPlace: z.string().trim().min(1).max(80),
    collectionAddress: z.string().max(200),
    deliveryNotes: z.string().max(500),
    deliveryDayNote: z.string().trim().max(300),
    freeDeliveryKm: z.number().min(0).max(1000),
    customerChooses: z.boolean(),
    showDeliveryFees: z.boolean(),
    deliveryRatePerKmCents: z.number().int().min(0).max(100000),
    freshMaxHours: z.number().min(0.5).max(24),
    deliveryPricing: z.enum(['flat', 'per_km']),
    flatDeliveryFeeCents: z.number().int().min(0).max(1_000_000),
    deliveryAreaText: z.string().trim().max(600),
    deliveryPolicyText: z.string().trim().max(600),
  }).partial(),
  ai: z.object({
    enabled: z.boolean(),
    model: z.string().regex(/^claude-[a-z0-9.-]+$/, 'Unknown model').max(60),
    effort: z.enum(['low', 'medium', 'high']),
    learningThreshold: z.number().int().min(1).max(20),
  }).partial(),
  printing: z.object({ showPrices: z.boolean(), paper: z.enum(['A4', 'Letter']) }).partial(),
  stock: z.object({ seeded: z.boolean() }).partial(),
  payments: z
    .object({
      trigger: z.enum(['ready', 'manual']),
      eftEnabled: z.boolean(),
      onlineEnabled: z.boolean(),
      accountHolder: z.string().trim().max(120),
      bankName: z.string().trim().max(80),
      accountType: z.string().trim().max(60),
      accountNumber: z.string().trim().max(30).regex(/^[0-9 ]*$/, 'The account number can only contain numbers.'),
      branchCode: z.string().trim().max(20).regex(/^[0-9 ]*$/, 'The branch code can only contain numbers.'),
      swift: z.string().trim().max(11).regex(/^([A-Za-z0-9]{8}|[A-Za-z0-9]{11})?$/, 'A SWIFT/BIC code is 8 or 11 letters and numbers.'),
      referenceInstructions: z.string().trim().max(300),
      eftInstructions: z.string().trim().max(1000),
      paymentContact: z.string().trim().max(200),
      guidance: z.string().trim().max(500),
      requirePaymentBeforeRelease: z.boolean(),
      allowUnpaidRelease: z.boolean(),
      linkDays: z.number().int().min(1).max(90),
      reminderDays: z.number().int().min(0).max(60),
    })
    .partial(),
  festive: z.object({ enabled: z.boolean(), until: z.string().datetime().nullable() }).refine((v) => !v.enabled || !!v.until, { message: 'Choose when the festive look ends.' }),
  showcase: z
    .object({
      enabled: z.boolean(),
      product_id: z.string().max(64).nullable(),
      sale_option: z.string().max(40).nullable(),
      badge: z.string().trim().max(40),
      headline: z.string().trim().max(90),
      blurb: z.string().trim().max(400),
      image: z.string().max(600_000).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'Use a PNG, JPG or WebP image.').nullable(),
      starts: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
      ends: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
      surfaces: z.object({ home: z.boolean(), order: z.boolean() }),
    })
    .refine((v) => !v.starts || !v.ends || v.ends >= v.starts, { message: 'The end date must be on or after the start date.' })
    .transform((v) => ({ ...v, version: Date.now() })),
  blocklist: z.object({ entries: z.array(z.object({ id: z.string().trim().min(1).max(60), label: z.string().trim().min(1).max(120), phones: z.array(z.string().trim().min(1).max(40)).max(10), emails: z.array(z.string().trim().email('Check the email addresses — one looks wrong.')).max(10), businesses: z.array(z.string().trim().min(2).max(120)).max(10), addresses: z.array(z.string().trim().min(5).max(160)).max(10), note: z.string().trim().max(300), added_at: z.string().max(40) })).max(200) }),
  help: z.object({ faq: z.array(z.object({ q: z.string().trim().min(3).max(200), a: z.string().trim().min(3).max(2000), category: z.string().trim().max(40).optional() })).max(60) }),
  content: z.object({ announcement: z.object({ enabled: z.boolean(), title: z.string().trim().max(120), body: z.string().trim().max(600) }), socialPopup: z.boolean(), communityNote: z.string().trim().max(800), aboutIntro: z.string().trim().max(1500), aboutSections: z.array(z.object({ title: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(3000) })).max(12) }).partial(),
  retention: z.object({ remindersEnabled: z.boolean(), reminderDays: z.number().int().min(3).max(120), feedbackEnabled: z.boolean() }).partial(),
  notifications: z.object({ autoKinds: z.array(z.enum(['order_received', 'order_confirmed'])).max(2), staffEmails: z.array(z.string().trim().email('Check the email addresses — one looks wrong.')).max(10), notifyPreparation: z.boolean(), invoiceReadyEmail: z.boolean(), paymentReviewEmails: z.array(z.string().trim().email('Check the email addresses — one looks wrong.')).max(10) }).partial(),
  customerForm: z.object({ enabled: z.boolean(), intro: z.string().max(600), confirmationMessage: z.string().max(600), showPrices: z.boolean(), terms: z.string().max(3000), noticeNote: z.string().max(400), notifyEmails: z.array(z.string().trim().email('Check the email addresses — one looks wrong.')).max(10), emailCustomer: z.boolean(), emailNote: z.string().trim().max(500) }).partial(),
  brand: z
    .object({
      logo: z.string().max(1_000_000).regex(/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/, 'Upload a PNG, JPG, WebP or SVG image.').nullable(),
      icon192: z.string().max(200_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).nullable(),
      icon512: z.string().max(700_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).nullable(),
      primary: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Choose a colour.'),
      showName: z.boolean(),
    })
    .partial()
    .transform((b) => ({ ...b, version: Date.now() })),
};

r.get('/settings', requirePerm('settings.read'), (c) =>
  c.json({ settings: viewSettings(c), environment: { payfast: payfastStatus(), app_url_env: !!process.env.APP_URL, ai_key: !!process.env.ANTHROPIC_API_KEY, whatsapp: !!process.env.WHATSAPP_VERIFY_TOKEN, whatsapp_secret: !!process.env.WHATSAPP_APP_SECRET, email_inbound: !!process.env.EMAIL_INBOUND_TOKEN, email_outbound: emailConfigured(), email_from: emailConfigured() ? emailFrom() : null, email_server: emailConfigured() ? `${emailSetup().host}:${emailSetup().port} as ${emailSetup().user}` : null } }),
);

r.put('/settings/:section', requirePerm('settings.write'), async (c) => {
  const section = c.req.param('section') as keyof BusinessSettings;
  const schema = SectionSchemas[section];
  if (!schema) throw badRequest('Unknown settings section.');
  const value = await body(c, schema);
  const before = getSettings()[section];
  if (section === 'payments') {
    const next = { ...getSettings().payments, ...(value as object) } as BusinessSettings['payments'];
    const missing = eftMissing(next);
    if (next.eftEnabled && missing.length) throw badRequest(`To switch on EFT, fill in: ${missing.join(', ')}.`);
    if (next.onlineEnabled && !payfastStatus().configured) throw badRequest('Online payment can’t be switched on until the PayFast details are added on the server (see the setup guide).');
  }
  const settings = updateSettings(section, value, c.get('user')!.id);
  // Banking details never go into the audit log in full
  const safe = (v: any) => (section === 'payments' && v ? { ...v, accountNumber: maskAccount(v.accountNumber) } : v);
  audit(actorOf(c), 'settings.updated', 'settings', section, `Updated ${section} settings`, { before: safe(before), after: safe(settings[section]) });
  publish(['settings']);
  return c.json({ settings: viewSettings(c) });
});

r.post('/test-email', requirePerm('settings.write'), rateLimit('test-email', 5, 10 * 60_000), async (c) => {
  const to = getSettings().customerForm.notifyEmails;
  if (!to.length) throw badRequest('Add at least one email address first, then save.');
  if (!emailConfigured()) throw badRequest('Email isn’t set up on the server yet. Add the SMTP settings in Render → Environment (see the guide).');
  try {
    await sendEmail({ to, subject: 'Terram test email', text: 'This is a test from Terram Butchery OS. New online orders will be emailed to this address.', html: '<p>This is a test from Terram Butchery OS. New online orders will be emailed to this address.</p>' });
  } catch (e: any) {
    throw badRequest(explainEmailError(e));
  }
  audit(actorOf(c), 'settings.test_email', 'settings', 'customerForm', `Sent a test email to ${to.join(', ')}`);
  return c.json({ ok: true, to });
});

// ── Users ──────────────────────────────────────────────────
r.get('/users', requirePerm('users.manage'), (c) => c.json({ users: listUsers() }));
r.post('/users', requirePerm('users.manage'), async (c) => {
  const input = await body(c, z.object({ name: z.string().max(120), email: z.string().max(200).optional().nullable(), role: z.enum(ROLES), password: z.string().max(200).optional().nullable(), family_login: z.boolean().optional() }));
  return c.json({ user: createUser(input, actorOf(c)) });
});
r.patch('/users/:id', requirePerm('users.manage'), async (c) => {
  const input = await body(c, z.object({ name: z.string().max(120).optional(), role: z.enum(ROLES).optional(), active: z.boolean().optional(), password: z.string().max(200).optional(), family_login: z.boolean().optional() }));
  if (c.req.param('id') === c.get('user')!.id && (input.active === false || (input.role && input.role !== 'admin'))) throw badRequest('You cannot remove your own admin access.');
  return c.json({ user: updateUser(c.req.param('id'), input, actorOf(c)) });
});

// ── Family code & devices ──────────────────────────────────
r.get('/family-code', requirePerm('users.manage'), (c) => c.json({ set: familyCodeSet(), people: familyPeople().length }));
r.put('/family-code', requirePerm('users.manage'), async (c) => {
  const { code } = await body(c, z.object({ code: z.string().trim().min(6, 'Use at least 6 characters — a short phrase works well, e.g. “terram mince 2026”.').max(100) }));
  setFamilyCode(code, c.get('user')!.id);
  audit(actorOf(c), 'auth.family_code_changed', 'settings', 'family_code', 'Family code changed');
  return c.json({ set: true });
});
r.delete('/family-code', requirePerm('users.manage'), (c) => {
  setFamilyCode(null, c.get('user')!.id);
  audit(actorOf(c), 'auth.family_code_removed', 'settings', 'family_code', 'Family code turned off');
  return c.json({ set: false });
});
r.get('/sessions', requirePerm('users.manage'), (c) => c.json({ sessions: listSessions() }));
r.post('/sessions/sign-out-others', requirePerm('users.manage'), (c) => {
  destroyAllSessionsExcept(getCookie(c, SESSION_COOKIE));
  audit(actorOf(c), 'auth.signed_out_all', 'settings', null, 'Signed out every other device');
  return c.json({ ok: true });
});

// ── Reports & exports ──────────────────────────────────────
r.get('/analytics', requirePerm('payments.write'), (c) => c.json(analytics()));
r.get('/reports', requirePerm('reports.read'), (c) => {
  const today = localDate(new Date(), businessTz());
  const from = ymdParam(c.req.query('from')) ?? addDays(today, -30);
  const to = ymdParam(c.req.query('to')) ?? addDays(today, 7);
  return c.json(report(from, to));
});

r.get('/export/:kind', requirePerm('reports.read'), (c) => {
  const kind = c.req.param('kind').replace(/\.csv$/, '');
  const sensitive = ['customers', 'messages', 'audit'];
  if (sensitive.includes(kind) && !c.get('user') ) throw badRequest('Not allowed.');
  if (sensitive.includes(kind)) {
    const u = c.get('user')!;
    if (u.role !== 'admin') throw badRequest('Only an admin can export this data.');
  }
  const { filename, csv } = exportDataset(kind, ymdParam(c.req.query('from')) ?? undefined, ymdParam(c.req.query('to')) ?? undefined);
  audit(actorOf(c), 'data.exported', 'export', kind, `Exported ${kind}`);
  return c.body('﻿' + csv, 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` });
});

/** Full JSON export — everything Terram owns, in an open format. */
r.get('/export-all', requirePerm('data.export'), (c) => {
  const tables = ['customers', 'products', 'product_aliases', 'product_preparations', 'orders', 'order_items', 'order_events', 'messages', 'interpretations', 'exceptions', 'import_batches', 'import_drafts', 'suggestions', 'audit_log', 'settings'];
  const out: Record<string, unknown[]> = {};
  for (const t of tables) out[t] = db().prepare(`SELECT * FROM ${t}`).all();
  out.users = db().prepare('SELECT id, name, email, role, active, created_at FROM users').all();
  audit(actorOf(c), 'data.exported', 'export', 'all', 'Full data export');
  return c.body(JSON.stringify({ exported_at: now(), version: 1, data: out }, null, 1), 200, {
    'Content-Type': 'application/json',
    'Content-Disposition': `attachment; filename="terram-export-${now().slice(0, 10)}.json"`,
  });
});

/** Consistent point-in-time SQLite backup (safe while the app is running). */
r.get('/backup', requirePerm('data.export'), async (c) => {
  const file = path.join(os.tmpdir(), `terram-backup-${Date.now()}.db`);
  await db().backup(file);
  const buf = fs.readFileSync(file);
  fs.unlinkSync(file);
  audit(actorOf(c), 'data.backup', 'export', 'sqlite', 'Downloaded database backup');
  return c.body(buf, 200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="terram-${now().slice(0, 10)}.db"` });
});

r.get('/backups', requirePerm('data.export'), (c) => c.json({ backups: listBackups() }));
r.post('/backups', requirePerm('data.export'), async (c) => {
  const file = await runBackup('manual');
  audit(actorOf(c), 'data.backup', 'export', 'server', 'Made a backup on the server');
  return c.json({ file: path.basename(file), backups: listBackups() });
});

r.get('/email-audit', requirePerm('settings.read'), (c) => c.json(emailAudit(Math.min(180, Math.max(7, Number(c.req.query('days')) || 60)))));
r.get('/audit', requirePerm('settings.read'), (c) => {
  const rows = db()
    .prepare('SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.created_at DESC LIMIT 200')
    .all();
  return c.json({ entries: rows });
});

// ── Test mode / sample data ────────────────────────────────
r.get('/sample-data', requirePerm('settings.write'), (c) => c.json(sampleDataStatus()));
r.post('/sample-data', requirePerm('settings.write'), async (c) => {
  const { action } = await body(c, z.object({ action: z.enum(['load', 'remove']) }));
  if (action === 'load') await loadSampleData(actorOf(c));
  else removeSampleData(actorOf(c));
  publish(['orders', 'customers', 'exceptions', 'imports']);
  return c.json(sampleDataStatus());
});

export default r;
