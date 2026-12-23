import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, BellOff, Check, Mail, MessageCircle, Pencil, Send } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { invalidate, needsWeight, WeighLine } from './FinalWeighing';
import { Button, Card, cx, Field, Input, SectionTitle, Select, Sheet, Spinner, Textarea, useToast } from './ui';
import { api, ApiError, newKey } from '../lib/api';
import { useCan } from '../lib/auth';
import { dateTime, formatMoney } from '../lib/format';
import type { OrderItem, OrderSummary } from '../lib/types';

/**
 * After packing, in three plain steps: 1 Weigh → 2 Invoice (check it, edit it) → 3 Send (email, WhatsApp, both,
 * or don't notify). Staff can go back at any point before payment. Nothing reaches the customer until step 3.
 */
export type FinalStep = 'weigh' | 'invoice' | 'send';
const STEPS: [FinalStep, string][] = [['weigh', 'Weigh'], ['invoice', 'Invoice'], ['send', 'Send']];
const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'That did not work. Please try again.');

export function FinalStepsSheet({ orderId, start, onClose }: { orderId: string; start: FinalStep; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const [step, setStep] = useState<FinalStep>(start);
  const [packs, setPacks] = useState(false);
  const [edit, setEdit] = useState<Draft | null>(null);
  const { data } = useQuery({ queryKey: ['order', orderId], queryFn: () => api.get<any>(`/api/orders/${orderId}`) });
  const o: OrderSummary | undefined = data?.order;
  const items: OrderItem[] = (data?.items ?? []).filter((i: OrderItem) => i.status === 'active');
  const notify = useNotifyStep(orderId, step === 'send', onClose);
  const refresh = () => invalidate(qc, orderId);
  const finalize = useMutation({
    mutationFn: () => api.post(`/api/orders/${orderId}/finalize`, { packs_confirmed: true }),
    onSuccess: () => { refresh(); setStep('send'); },
    onError: (e) => toast({ tone: 'error', title: errText(e) }),
  });
  const save = useMutation({
    mutationFn: (d: Draft) => api.put(`/api/orders/${orderId}/invoice-edit`, toPayload(d, items)),
    onSuccess: async () => { refresh(); await qc.invalidateQueries({ queryKey: ['notify-options', orderId] }); setEdit(null); toast({ tone: 'success', title: 'Invoice updated' }); },
    onError: (e) => toast({ tone: 'error', title: errText(e) }),
  });

  let body: ReactNode = <Spinner />;
  let footer: ReactNode = null;
  if (o && step === 'weigh') {
    const weighed = items.filter(needsWeight);
    const fixed = items.filter((i) => !needsWeight(i));
    const missing = weighed.filter((i) => !i.packed_weight_g).length;
    const other: string[] = (data.finalization_problems ?? []).filter((p: string) => !/packed weight/.test(p));
    const ready = !missing && !other.length && (!fixed.length || packs || !!o.finalized_at);
    footer = (
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 text-[14px]">{o.final_total_cents != null ? <>Total <b className="tabular">{formatMoney(o.final_total_cents)}</b></> : <span className="text-ink-3">{missing} weight{missing === 1 ? '' : 's'} still to enter</span>}</div>
        <Button size="lg" variant="primary" disabled={!ready} onClick={() => setStep('invoice')}>Next: check invoice <ArrowRight className="size-4" /></Button>
      </div>
    );
    body = (
      <div className="space-y-5">
        {other.length > 0 && <div className="rounded-xl bg-danger-soft px-4 py-3 text-[14px] text-danger-soft-ink" role="alert"><ul className="list-disc pl-5">{other.map((p) => <li key={p}>{p}</li>)}</ul></div>}
        {weighed.length > 0 && (
          <section>
            <SectionTitle>Enter the final weights</SectionTitle>
            <Card className="divide-y divide-line">{weighed.map((i) => <WeighLine key={i.id} item={i} onSaved={refresh} />)}</Card>
          </section>
        )}
        {fixed.length > 0 && (
          <section>
            <SectionTitle>Fixed packs · no weighing needed</SectionTitle>
            <Card className="divide-y divide-line">
              {fixed.map((i) => (
                <div key={i.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0"><div className="font-semibold">{i.qty_label} {i.product_name}</div>{i.preparation_label && <div className="text-[13px] text-ink-3">{i.preparation_label}</div>}</div>
                  <div className="text-[14px] font-semibold tabular">{i.final_cents != null ? formatMoney(i.final_cents) : '—'}</div>
                </div>
              ))}
            </Card>
            {!o.finalized_at && (
              <label className="mt-3 flex items-start gap-3 text-[14.5px]">
                <input type="checkbox" checked={packs} onChange={(e) => setPacks(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" />
                <span>I’ve checked the pack quantities above match what’s packed.</span>
              </label>
            )}
          </section>
        )}
      </div>
    );
  } else if (o && step === 'invoice') {
    const blocker: string | null = data.invoice_edit_blocker ?? null;
    if (edit) {
      footer = (
        <div className="flex justify-between gap-2">
          <Button size="lg" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
          <Button size="lg" variant="primary" icon={<Check className="size-4" />} loading={save.isPending} disabled={draftTotal(edit, items) == null} onClick={() => save.mutate(edit)}>Save invoice</Button>
        </div>
      );
      body = <InvoiceEditor o={o} items={items} draft={edit} setDraft={setEdit} />;
    } else {
      footer = (
        <div className="flex justify-between gap-2">
          <Button size="lg" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={() => setStep('weigh')}>Back</Button>
          <Button size="lg" variant="primary" loading={finalize.isPending} disabled={o.final_total_cents == null} onClick={() => (o.finalized_at ? setStep('send') : finalize.mutate())}>Next: send to customer <ArrowRight className="size-4" /></Button>
        </div>
      );
      body = (
        <div className="space-y-4">
          <InvoicePaper o={o} items={items} />
          {can('payments.write') && !blocker ? (
            <Button full size="lg" icon={<Pencil className="size-4" />} onClick={() => setEdit(startDraft(o, items))}>Edit invoice</Button>
          ) : (
            <p className="rounded-xl bg-ochre-soft px-4 py-3 text-[14px] text-ochre-soft-ink">{blocker ?? 'Only a manager can edit prices.'}</p>
          )}
          <p className="text-[13px] text-ink-3">The customer hasn’t been told anything yet. You choose that in the next step.</p>
        </div>
      );
    }
  } else if (o) {
    body = notify.body;
    footer = notify.done ? notify.footer : (
      <div className="flex justify-between gap-2">
        <Button size="lg" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={() => setStep('invoice')}>Back</Button>
        {notify.footer}
      </div>
    );
  }
  const at = STEPS.findIndex(([k]) => k === step);
  return (
    <Sheet open onClose={onClose} width="lg" title={o ? `Order #${o.order_number}` : 'Order'} subtitle={o?.customer_name} footer={footer}>
      <ol className="mb-5 flex gap-2" aria-label="Steps">
        {STEPS.map(([k, label], i) => (
          <li key={k} aria-current={k === step ? 'step' : undefined} className={cx('flex min-w-0 flex-1 items-center gap-2 border-t-[3px] pt-2 text-[14px] font-semibold', i <= at ? 'border-brand text-ink' : 'border-line text-ink-3')}>
            {i < at ? <Check className="size-4 shrink-0 text-brand" /> : <span className="tabular">{i + 1}</span>}{label}
          </li>
        ))}
      </ol>
      {body}
    </Sheet>
  );
}

// ── The invoice, as the customer will see it ─────────────────
const kgLabel = (g: number) => `${(g / 1000).toLocaleString('en-ZA', { maximumFractionDigits: 3 })} kg`;

function InvoicePaper({ o, items }: { o: OrderSummary; items: OrderItem[] }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-line-strong bg-surface shadow-card">
      <div className="flex items-baseline justify-between gap-3 bg-brand-soft px-4 py-3 text-brand-soft-ink"><b className="font-display text-[18px]">Invoice preview</b><span className="text-[13.5px]">Order #{o.order_number}</span></div>
      <ul className="divide-y divide-line">
        {items.map((i) => (
          <li key={i.id} className="flex items-start justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <div className="font-semibold">{i.product_name}</div>
              <div className="text-[13.5px] text-ink-2">
                {needsWeight(i) ? (i.line_override_cents != null ? `${i.packed_weight_g ? kgLabel(i.packed_weight_g) : ''} · set price` : `${i.packed_weight_g ? kgLabel(i.packed_weight_g) : 'Not weighed'} × ${i.price_cents != null ? formatMoney(i.price_cents) : '—'}/kg`) : `${i.qty_label}${i.line_override_cents != null ? ' · set price' : ''}`}
                {i.original_unit_price_cents != null && <span className="text-ink-3"> (normally {formatMoney(i.original_unit_price_cents)})</span>}
              </div>
            </div>
            <span className="shrink-0 font-semibold tabular">{i.final_cents != null ? formatMoney(i.final_cents) : '—'}</span>
          </li>
        ))}
        {(o.delivery_fee_cents ?? 0) > 0 && <li className="flex justify-between px-4 py-3 text-[14.5px]"><span>Delivery</span><span className="tabular">{formatMoney(o.delivery_fee_cents!)}</span></li>}
        {!!o.price_adjustment_cents && <li className="flex justify-between gap-3 px-4 py-3 text-[14.5px]"><span className="min-w-0 break-words">{o.price_adjustment_label}</span><span className="tabular">{formatMoney(o.price_adjustment_cents)}</span></li>}
      </ul>
      <div className="flex items-baseline justify-between border-t-2 border-line-strong px-4 py-3"><span className="font-semibold">Total</span><b className="font-display text-[24px] tabular">{o.final_total_cents != null ? formatMoney(o.final_total_cents) : '—'}</b></div>
    </div>
  );
}

// ── Editing: weight, price per kg, line total, delivery, total ──
interface DraftLine { weight: string; price: string; total: string }
interface Draft { lines: Record<string, DraftLine>; delivery: string; adj: number; label: string; total: string | null }
const show = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2));
const num = (t: string) => { const n = Number(t.replace(/\s/g, '').replace(',', '.')); return t.trim() && Number.isFinite(n) && n >= 0 ? n : null; };
const toCents = (t: string) => { const n = num(t); return n == null ? null : Math.round(n * 100); };

function startDraft(o: OrderSummary, items: OrderItem[]): Draft {
  return {
    lines: Object.fromEntries(items.map((i) => [i.id, { weight: i.packed_weight_g ? String(i.packed_weight_g / 1000) : '', price: show(i.price_cents), total: i.line_override_cents != null ? show(i.line_override_cents) : '' }])),
    delivery: show(o.delivery_fee_cents ?? 0), adj: o.price_adjustment_cents ?? 0, label: o.price_adjustment_label ?? '', total: null,
  };
}
/** What a line comes to: the total typed in, or weight × price. */
function lineCents(i: OrderItem, l: DraftLine): number | null {
  if (l.total.trim()) return toCents(l.total);
  if (!needsWeight(i)) return i.est_cents ?? null;
  const w = num(l.weight); const p = toCents(l.price);
  return w && p != null ? Math.round((Math.round(w * 1000) * p) / 1000) : null;
}
function subTotal(d: Draft, items: OrderItem[]): number | null {
  const fee = toCents(d.delivery || '0');
  return items.reduce<number | null>((t, i) => { const c = lineCents(i, d.lines[i.id]); return t == null || c == null || (needsWeight(i) && !num(d.lines[i.id].weight)) ? null : t + c; }, fee);
}
function draftTotal(d: Draft, items: OrderItem[]): number | null {
  const s = subTotal(d, items);
  return s == null || s + d.adj < 0 ? null : s + d.adj;
}
function toPayload(d: Draft, items: OrderItem[]) {
  return {
    lines: items.map((i) => {
      const l = d.lines[i.id];
      return { item_id: i.id, ...(needsWeight(i) ? { weight_g: Math.round((num(l.weight) ?? 0) * 1000) || null, unit_price_cents: toCents(l.price) } : {}), line_cents: l.total.trim() ? toCents(l.total) : null };
    }),
    delivery_fee_cents: toCents(d.delivery || '0') ?? 0, adjustment_cents: d.adj, adjustment_label: d.label,
  };
}

function MoneyBox({ label, value, onChange, unit = 'R', placeholder, strong }: { label: string; value: string; onChange: (v: string) => void; unit?: 'R' | 'kg'; placeholder?: string; strong?: boolean }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-[12.5px] font-medium text-ink-3">{label.split('|')[0]}</span>
      <span className="relative block">
        {unit === 'R' && <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[14px] text-ink-3">R</span>}
        <Input inputMode="decimal" aria-label={label.replace('|', ' ')} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, ''))} className={cx('h-12 w-full text-right text-[16px] tabular', unit === 'R' ? 'pl-7' : 'pr-9', strong && 'font-bold')} />
        {unit === 'kg' && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[14px] text-ink-3">kg</span>}
      </span>
    </label>
  );
}

function InvoiceEditor({ o, items, draft: d, setDraft }: { o: OrderSummary; items: OrderItem[]; draft: Draft; setDraft: (d: Draft) => void }) {
  const line = (id: string, p: Partial<DraftLine>) => setDraft({ ...d, total: null, lines: { ...d.lines, [id]: { ...d.lines[id], ...p } } });
  const sub = subTotal(d, items);
  const total = draftTotal(d, items);
  return (
    <div className="space-y-4">
      <p className="text-[14px] text-ink-2">Changes here are for order #{o.order_number} only. Your price list stays the same.</p>
      {items.map((i) => {
        const l = d.lines[i.id];
        const c = lineCents(i, l);
        return (
          <Card key={i.id} className="p-4">
            <div className="mb-2 font-semibold">{i.product_name} <span className="font-normal text-ink-3">· {i.qty_label}</span></div>
            <div className={cx('grid gap-3', needsWeight(i) ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-1 sm:grid-cols-3')}>
              {needsWeight(i) && <MoneyBox label={`Weight|of ${i.product_name}`} unit="kg" value={l.weight} onChange={(weight) => line(i.id, { weight, total: '' })} />}
              {needsWeight(i) && <MoneyBox label={`Price per kg|of ${i.product_name}`} value={l.price} onChange={(price) => line(i.id, { price, total: '' })} />}
              <div className={cx(needsWeight(i) && 'col-span-2 sm:col-span-1')}><MoneyBox label={`Line total|of ${i.product_name}`} value={l.total || show(c)} onChange={(t) => line(i.id, { total: t })} strong /></div>
            </div>
          </Card>
        );
      })}
      <Card className="space-y-3 p-4">
        <div className="grid grid-cols-2 gap-3">
          <MoneyBox label="Delivery" value={d.delivery} onChange={(delivery) => setDraft({ ...d, total: null, delivery })} />
          <MoneyBox label="Order total" strong value={d.total ?? show(total)} onChange={(t) => { const c = toCents(t); setDraft({ ...d, total: t, adj: c == null || sub == null ? d.adj : c - sub }); }} />
        </div>
        {d.adj !== 0 && (
          <div className="flex flex-wrap items-end gap-3 rounded-xl bg-surface-2 p-3">
            <Field label={d.adj < 0 ? `Discount of ${formatMoney(-d.adj)}, shown as` : `Extra of ${formatMoney(d.adj)}, shown as`} className="min-w-0 flex-1"><Input value={d.label} maxLength={60} placeholder={d.adj < 0 ? 'Discount' : 'Adjustment'} onChange={(e) => setDraft({ ...d, label: e.target.value })} /></Field>
            <Button variant="ghost" onClick={() => setDraft({ ...d, adj: 0, label: '', total: null })}>Remove</Button>
          </div>
        )}
        <p className="text-[13px] text-ink-3">Type a new order total and the difference is shown to the customer as a discount or an extra.</p>
        {sub == null && <p className="text-[13.5px] font-medium text-danger" role="alert">Each line needs a weight and a price.</p>}
      </Card>
    </div>
  );
}

// ── Step 3, and "Notify customer" anywhere on an order ───────
type Channel = 'email' | 'whatsapp' | 'both' | 'none';
interface Options { email_ready: boolean; greeting: string; email: string | null; phone: string | null; whatsapp: boolean; last: { summary: string; at: string } | null; payment_blocker: string | null; messages: { kind: string; label: string; subject: string; text: string }[] }

function useNotifyStep(orderId: string, active: boolean, onClose: () => void) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data, error } = useQuery({ queryKey: ['notify-options', orderId], queryFn: () => api.get<Options>(`/api/orders/${orderId}/notify`), enabled: active, staleTime: 0, gcTime: 0 });
  const [kind, setKind] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [how, setHow] = useState<Channel | null>(null);
  const [key, setKey] = useState(newKey);
  const [done, setDone] = useState<{ emailed_to: string | null; whatsapp_url: string | null } | null>(null);
  const msg = data?.messages.find((m) => m.kind === kind) ?? data?.messages[0];
  const channel: Channel = how ?? (data?.email ? 'email' : data?.whatsapp ? 'whatsapp' : 'none');
  const value = text ?? msg?.text ?? '';
  const send = useMutation({
    // A blank tab is opened in the tap itself, or phones block it; it becomes WhatsApp once the message is ready
    mutationFn: async () => {
      const wa = channel === 'whatsapp' || channel === 'both';
      const tab = wa ? window.open('', '_blank') : null;
      try {
        const r = await api.post<{ emailed_to: string | null; whatsapp_url: string | null }>(`/api/orders/${orderId}/notify`, { kind: msg!.kind, email: channel === 'email' || channel === 'both', whatsapp: wa, text: value }, { idempotencyKey: key });
        if (tab && r.whatsapp_url) { tab.opener = null; tab.location.href = r.whatsapp_url; }
        return r;
      } catch (e) {
        tab?.close();
        throw e;
      }
    },
    onSuccess: (r) => {
      invalidate(qc, orderId);
      qc.invalidateQueries({ queryKey: ['order-comms', orderId] });
      if (channel === 'none') { toast({ tone: 'success', title: 'Saved. The customer wasn’t notified.' }); onClose(); }
      else if (!r.whatsapp_url) { toast({ tone: 'success', title: 'Email on its way', body: r.emailed_to ?? undefined }); onClose(); }
      else setDone(r);
    },
    onError: (e) => { setKey(newKey()); toast({ tone: 'error', title: errText(e) }); },
  });
  const options: { v: Channel; label: string; icon: ReactNode; off?: string | false }[] = [
    { v: 'email', label: 'Email', icon: <Mail className="size-4" />, off: !data?.email && 'No email address' },
    { v: 'whatsapp', label: 'WhatsApp', icon: <MessageCircle className="size-4" />, off: !data?.whatsapp && 'No mobile number' },
    { v: 'both', label: 'Both', icon: <Send className="size-4" />, off: (!data?.email || !data?.whatsapp) && 'Needs both' },
    { v: 'none', label: 'Don’t notify', icon: <BellOff className="size-4" /> },
  ];
  const body = error ? <p className="text-danger">{(error as Error).message}</p> : done ? (
    <div className="space-y-4 py-4 text-center">
      <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-field text-white"><Check className="size-7" /></span>
      <p className="text-[16px]">{done.emailed_to ? <>Emailed to <b className="break-all">{done.emailed_to}</b>. Now press send in WhatsApp.</> : 'Now press send in WhatsApp.'}</p>
      <a href={done.whatsapp_url!} target="_blank" rel="noreferrer" className="inline-flex h-12 items-center gap-2 rounded-xl border border-line-strong px-5 font-semibold"><MessageCircle className="size-4 text-[#1f9d55]" />WhatsApp didn’t open? Tap here</a>
    </div>
  ) : !data || !msg ? <Spinner /> : (
    <div className="space-y-5">
      {data.payment_blocker && <p className="rounded-xl bg-ochre-soft px-4 py-3 text-[14px] text-ochre-soft-ink">The payment link can’t be sent yet: {data.payment_blocker}</p>}
      <fieldset>
        <legend className="mb-2 font-semibold">How should we tell the customer?</legend>
        <div className="grid grid-cols-2 gap-2" role="radiogroup">
          {options.map((x) => (
            <button key={x.v} type="button" role="radio" aria-checked={channel === x.v} disabled={!!x.off} onClick={() => setHow(x.v)} className={cx('flex min-h-14 flex-col items-center justify-center rounded-xl border-2 px-3 py-2 text-[15px] font-semibold transition disabled:opacity-45', channel === x.v ? 'border-brand bg-brand-soft text-brand-soft-ink' : 'border-line bg-surface hover:border-line-strong')}>
              <span className="flex items-center gap-2">{x.icon}{x.label}</span>
              {x.off && <span className="text-[12px] font-normal">{x.off}</span>}
            </button>
          ))}
        </div>
      </fieldset>
      {channel !== 'none' && (
        <>
          {!data.email_ready && channel !== 'whatsapp' && <p className="rounded-xl bg-danger-soft px-4 py-3 text-[14px] text-danger-soft-ink" role="alert">Email isn’t set up on the server, so it won’t arrive. Use WhatsApp for now.</p>}
          {data.messages.length > 1 && (
            <Field label="Message"><Select value={msg.kind} onChange={(e) => { setKind(e.target.value); setText(null); }}>{data.messages.map((m) => <option key={m.kind} value={m.kind}>{m.label}</option>)}</Select></Field>
          )}
          <Field label={`${data.greeting}`} hint={msg.kind === 'payment' ? 'You can edit this. The payment link is added underneath.' : 'You can edit this. A link to their order is added underneath.'}>
            <Textarea rows={Math.min(14, Math.max(5, value.split('\n').length + 2))} value={value} onChange={(e) => setText(e.target.value)} maxLength={3000} aria-label="Message to the customer" />
          </Field>
          <p className="text-[13px] text-ink-3">{[channel !== 'whatsapp' && data.email && `Email: ${data.email}`, channel !== 'email' && data.phone && `WhatsApp: ${data.phone}`].filter(Boolean).join(' · ')}</p>
        </>
      )}
      {data.last && <p className="text-[13px] text-ink-3">Last: {data.last.summary} · {dateTime(data.last.at)}</p>}
    </div>
  );
  const footer = done ? <Button size="lg" full variant="primary" onClick={onClose}>Done</Button> : (
    <Button size="lg" variant="primary" disabled={!msg || (channel !== 'none' && !value.trim())} loading={send.isPending} onClick={() => send.mutate()}>
      {channel === 'none' ? 'Finish without notifying' : channel === 'email' ? 'Send email' : channel === 'whatsapp' ? 'Open WhatsApp' : 'Email & WhatsApp'}
    </Button>
  );
  return { body, footer, done: !!done };
}

/** "Notify customer…" on its own (order page, payment panel, communications, packing list). */
export function NotifySheet({ orderId, onClose }: { orderId: string; onClose: () => void }) {
  const n = useNotifyStep(orderId, true, onClose);
  return <Sheet open onClose={onClose} width="lg" title="Notify customer" subtitle="Nothing is sent until you choose" footer={<div className="flex justify-end">{n.footer}</div>}>{n.body}</Sheet>;
}
