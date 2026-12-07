import { validMobile } from '../../shared/text.js';
import { z } from 'zod';
import type { Context } from 'hono';
import { badRequest } from '../lib/errors.js';

export const QtySchema = z.object({
  kind: z.enum(['weight', 'count', 'portions']),
  count: z.number().int().positive().max(100000).nullable().optional().transform((v) => v ?? null),
  weight_g: z.number().positive().max(1_000_000).nullable().optional().transform((v) => (v == null ? null : Math.round(v))),
});

export const PrepSchema = z.record(z.string().max(60), z.string().max(80)).optional();

export const ItemSchema = z.object({
  product_id: z.string().min(1).max(64),
  sale_option: z.string().max(40).nullable().optional(),
  qty: QtySchema,
  preparation: PrepSchema,
  special_instructions: z.string().max(500).nullable().optional(),
  weight_pref: z.string().max(40).nullable().optional(),
});

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date');
const optStr = (max: number) => z.string().max(max).nullable().optional();

export const CustomerSchema = z.object({
  name: z.string().trim().min(1, 'Enter the customer name').max(120),
  phone: optStr(40),
  email: z.string().trim().max(200).email('Enter a valid email').nullable().optional().or(z.literal('')),
  address: optStr(300),
  notes: optStr(2000),
  preferred_fulfilment: z.enum(['collection', 'delivery']).nullable().optional(),
});

export const CreateOrderSchema = z.object({
  customer_id: z.string().max(64).optional(),
  customer: CustomerSchema.optional(),
  source: z.enum(['phone', 'manual', 'whatsapp', 'email']).default('manual'),
  items: z.array(ItemSchema).min(1, 'Add at least one product').max(100),
  status: z.enum(['review', 'confirmed']).default('confirmed'),
  fulfilment_type: z.enum(['collection', 'delivery']).nullable().optional(),
  requested_date: ymd.nullable().optional(),
  time_window: optStr(100),
  delivery_address: optStr(300),
  delivery_notes: optStr(500),
  contact_phone: optStr(40),
  notes: optStr(2000),
  payment_status: z.enum(['unpaid', 'pending', 'paid']).optional(),
  /** Staff saw the "blocked customer" warning and are creating the order anyway. */
  acknowledge_blocked: z.boolean().optional(),
});

export const OrderPatchSchema = z.object({
  fulfilment_type: z.enum(['collection', 'delivery']).nullable().optional(),
  requested_date: ymd.nullable().optional(),
  time_window: optStr(100),
  delivery_address: optStr(300),
  delivery_notes: optStr(500),
  delivery_km: z.number().min(0).max(2000).nullable().optional(),
  contact_phone: optStr(40),
  notes: optStr(2000),
  payment_status: z.enum(['unpaid', 'pending', 'paid']).optional(),
  accounting_ref: optStr(100),
  customer_id: z.string().max(64).optional(),
  customer_email: z.string().trim().max(200).email('Enter a valid email').nullable().optional().or(z.literal('').transform(() => null)),
  storage: z.enum(['fresh', 'frozen']).nullable().optional(),
});

export const PublicOrderSchema = z.object({
  customer: z.object({
    name: z.string().trim().min(2, 'Please enter your name').max(120),
    phone: z.string().trim().max(40).refine((v) => !!validMobile(v), 'Please enter a valid mobile number, e.g. 082 123 4567.'),
    email: z.string().trim().max(200).email('Please enter a valid email address.'),
  }),
  items: z.array(ItemSchema.omit({ special_instructions: true }).extend({ special_instructions: z.string().max(300).nullable().optional() })).max(40),
  /** Directions, gate/access codes, anything that helps us deliver. */
  delivery_instructions: z.string().trim().max(800).nullable().optional(),
  special_request: optStr(1500),
  fulfilment_type: z.enum(['collection', 'delivery']).nullable().optional(),
  /** The customer's preferred date (optional: lead time counts from confirmation). */
  requested_date: ymd.nullable().optional(),
  delivery_address: optStr(300),
  notes: optStr(1000),
  invoice: z
    .object({
      billing_name: z.string().trim().min(2, 'Enter the name for the invoice').max(120),
      company: optStr(120),
      billing_email: z.string().trim().max(200).email('Enter the email the invoice should go to'),
      billing_address: optStr(300),
      vat_number: optStr(40),
      instructions: optStr(500),
    })
    .nullable()
    .optional(),
  /** Optional, unticked by default: occasional reorder reminders. Ordering never depends on it. */
  marketing_consent: z.boolean().optional(),
  /** Ignored: products are frozen. Accepted so older pages still submit. */
  storage: z.enum(['fresh', 'frozen']).optional(),
  /** The total the customer was shown; if prices changed since, they're asked to look again. */
  seen_total_cents: z.number().int().min(0).nullable().optional(),
  website: z.string().max(0).optional(), // honeypot — must stay empty
  client_ref: z.string().min(8).max(80),
});

export async function body<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw badRequest('The request was not valid.');
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues[0];
    const path = first?.path?.join('.') ?? '';
    // Plain words for the fields people actually fill in (never a code like "customer.email" on screen)
    const FRIENDLY: [RegExp, string][] = [
      [/^customer\.name/, 'Please enter your name.'],
      [/^customer\.email/, 'Please enter a valid email address.'],
      [/^customer\.phone/, 'Please enter a valid mobile number, e.g. 082 123 4567.'],
      [/^items/, 'Something in your order needs another look. Please go back to “Choose”, check your products and quantities, and try again.'],
      [/^delivery_address/, 'Please enter your full delivery address.'],
      [/^delivery_instructions/, 'Please add delivery instructions (directions, gate code or where to leave it).'],
      [/^requested_date/, 'Please check the date you chose.'],
      [/^invoice/, 'Please check the invoice details.'],
    ];
    const friendly = FRIENDLY.find(([re]) => re.test(path))?.[1];
    const own = first?.message && !first.message.startsWith('Invalid') && !first.message.startsWith('Expected') ? first.message : null;
    throw badRequest(own ?? friendly ?? `Please check the details${path ? ` (${path})` : ''}.`, r.error.issues);
  }
  return r.data;
}

export function ymdParam(v: string | undefined): string | null {
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}
