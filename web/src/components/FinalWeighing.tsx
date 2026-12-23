import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, FileText, Lock, Snowflake, Thermometer, Unlock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge, Button, Card, cx, Field, Input, SectionTitle, Sheet, Spinner, Textarea, useToast } from './ui';
import { api, ApiError } from '../lib/api';
import { dateTime, formatMoney } from '../lib/format';
import type { OrderItem, OrderSummary } from '../lib/types';

/**
 * Final weighing → finalize → payment request. Weights are entered only here, once the order is
 * packed. Finalizing locks the order at its weighed amount; the payment request (and the customer's
 * payment page) always uses that locked amount.
 */

export function StorageBadge({ storage, size = 'md' }: { storage: 'fresh' | 'frozen' | null | undefined; size?: 'sm' | 'md' }) {
  if (!storage) return <Badge tone="ochre" size={size}>Fresh/frozen not set</Badge>;
  return (
    <Badge tone={storage === 'frozen' ? 'slate' : 'field'} size={size}>
      {storage === 'frozen' ? <Snowflake className="size-3.5" /> : <Thermometer className="size-3.5" />}
      {storage === 'frozen' ? 'Frozen' : 'Fresh'}
    </Badge>
  );
}

export function invalidate(qc: ReturnType<typeof useQueryClient>, orderId: string) {
  qc.invalidateQueries({ queryKey: ['order', orderId] });
  qc.invalidateQueries({ queryKey: ['orders'] });
  qc.invalidateQueries({ queryKey: ['dashboard'] });
  qc.invalidateQueries({ queryKey: ['packing'] });
}

export const needsWeight = (i: OrderItem) => i.pricing === 'by_weight' || i.pricing === 'estimate';
const kgText = (g: number | null | undefined) => (g ? String(g / 1000) : '');

/** One line on the weighing bench: weight input for weighed lines, a summary for fixed packs. */
export function WeighLine({ item, onSaved }: { item: OrderItem; onSaved: () => void }) {
  const toast = useToast();
  const [kg, setKg] = useState(kgText(item.packed_weight_g));
  useEffect(() => setKg(kgText(item.packed_weight_g)), [item.packed_weight_g]);
  const save = useMutation({
    mutationFn: (g: number | null) => api.post(`/api/items/${item.id}/weight`, { weight_g: g }),
    onSuccess: onSaved,
    onError: (e) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'Could not save the weight.' }),
  });
  const n = Number(kg.replace(',', '.'));
  const valid = kg === '' || (n > 0 && n < 500);
  const rate = item.unit_price_cents ?? item.price_cents;
  const live = n > 0 && rate != null && item.price_unit === 'kg' ? Math.round(rate * n) : item.final_cents ?? null;
  const commit = () => {
    if (!valid) return;
    const g = kg === '' ? null : Math.round(n * 1000);
    if (g !== (item.packed_weight_g ?? null)) save.mutate(g);
  };
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-3">
      <div className="min-w-0">
        <div className="break-words font-semibold">{item.qty_label} {item.product_name}</div>
        <div className="text-[13px] text-ink-3">{[item.preparation_label, rate != null ? `${formatMoney(rate)}/${item.price_unit}` : 'No price'].filter(Boolean).join(' · ')}</div>
        {!valid && <div className="text-[12.5px] font-medium text-danger">Enter the weight in kg, e.g. 1.25</div>}
      </div>
      <div className="flex min-w-0 items-center justify-between gap-2 sm:justify-end">
        <div className="relative w-32 shrink-0">
          <Input inputMode="decimal" aria-label={`Packed weight of ${item.product_name} in kg`} value={kg} onChange={(e) => setKg(e.target.value.replace(/[^\d.,]/g, ''))} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} placeholder="0.000" className={cx('h-11 w-full pr-8 text-right text-[16px] tabular', !item.packed_weight_g && 'border-ochre')} />
          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[13px] text-ink-3">kg</span>
        </div>
        <div className="min-w-[5.5rem] whitespace-nowrap text-right text-[14px] font-semibold tabular">{save.isPending ? <Spinner className="ml-auto size-4" /> : live != null ? formatMoney(live) : '—'}</div>
      </div>
    </div>
  );
}

/** The locked final amount on the order page, with its history and the manager's "reopen". */
export function FinalizationCard({ order, finalization, history, canReopen, onOpenInvoice }: { order: OrderSummary; finalization: any; history: any[]; canReopen: boolean; onOpenInvoice?: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState('');
  const reopen = useMutation({
    mutationFn: () => api.post(`/api/orders/${order.id}/reopen-final`, { reason }),
    onSuccess: () => {
      invalidate(qc, order.id);
      setReopening(false);
      setReason('');
      toast({ tone: 'success', title: 'Reopened for changes', body: 'Make the changes, then finalize again.' });
    },
    onError: (e) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'Could not reopen.' }),
  });
  if (!finalization && !history.length) return null;
  return (
    <section>
      <SectionTitle>Final amount</SectionTitle>
      <Card className="space-y-2 p-4 text-[14px]">
        {finalization ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold"><Lock className="size-4 text-field" />{formatMoney(finalization.total_cents)}</span>
              <Badge size="sm" tone="field">Finalized{finalization.version > 1 ? ` · v${finalization.version}` : ''}</Badge>
            </div>
            <div className="text-[12.5px] text-ink-3">{finalization.created_by_name ? `${finalization.created_by_name} · ` : ''}{dateTime(finalization.created_at)}</div>
            {onOpenInvoice && <Button size="sm" full icon={<FileText className="size-3.5" />} onClick={onOpenInvoice}>Open or edit the invoice</Button>}
            {canReopen && !['ready', 'out_for_delivery', 'completed', 'cancelled'].includes(order.status) && (order.amount_paid_cents ?? 0) === 0 && (
              <Button size="sm" variant="ghost" icon={<Unlock className="size-3.5" />} onClick={() => setReopening(true)}>Change the items…</Button>
            )}
          </>
        ) : (
          <p className="text-ink-3">Reopened for changes. Finalize again after final weighing.</p>
        )}
        {history.filter((h) => h.superseded_at).length > 0 && (
          <details className="text-[12.5px] text-ink-3">
            <summary className="cursor-pointer">Earlier versions</summary>
            <ul className="mt-1 space-y-1">{history.filter((h) => h.superseded_at).map((h) => <li key={h.id}>v{h.version}: {formatMoney(h.total_cents)} · reopened {dateTime(h.superseded_at)}{h.superseded_reason ? ` — ${h.superseded_reason}` : ''}</li>)}</ul>
          </details>
        )}
      </Card>
      <Sheet open={reopening} onClose={() => setReopening(false)} title="Reopen the final amount?" footer={<Button full size="lg" variant="danger" disabled={reason.trim().length < 3} loading={reopen.isPending} onClick={() => reopen.mutate()}>Reopen for changes</Button>}>
        <div className="space-y-4 text-[14.5px]">
          <p className="text-ink-2">The current version is kept in the history. Any open payment request is withdrawn so the old amount can’t be paid. The customer isn’t told automatically: send them the new amount when you’re done.</p>
          <Field label="Reason"><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Brisket was weighed with the tray" /></Field>
        </div>
      </Sheet>
    </section>
  );
}

/** "I've made payment" messages from the customer, for a manager to check against the bank. */
export function DeclarationsList({ orderId, declarations, due, canPay }: { orderId: string; declarations: any[]; due: number | null; canPay: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [checking, setChecking] = useState<any | null>(null);
  const [amount, setAmount] = useState('');
  const [checked, setChecked] = useState(false);
  const [reason, setReason] = useState('');
  const review = useMutation({
    mutationFn: (accept: boolean) => api.post(`/api/declarations/${checking.id}/review`, accept ? { accept: true, amount_cents: Math.round(Number(amount.replace(',', '.')) * 100) } : { accept: false, reason }),
    onSuccess: (_r, accept) => {
      invalidate(qc, orderId);
      setChecking(null);
      toast({ tone: 'success', title: accept ? 'Payment confirmed' : 'Customer asked for more information' });
    },
    onError: (e) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'That did not work.' }),
  });
  const open = declarations.filter((d) => d.status === 'submitted');
  const done = declarations.filter((d) => d.status !== 'submitted');
  if (!declarations.length) return null;
  return (
    <div className="space-y-2">
      {open.map((d) => (
        <div key={d.id} className="rounded-xl border-2 border-ochre/50 bg-ochre-soft/40 p-3 text-[14px]">
          <div className="font-semibold">Customer says they’ve paid</div>
          <div className="text-ink-2">{[d.amount_cents ? formatMoney(d.amount_cents) : null, d.paid_on ? `on ${d.paid_on}` : null, dateTime(d.created_at)].filter(Boolean).join(' · ')}</div>
          {d.payer_reference && <div className="text-ink-2">Shows on the statement as: <b>{d.payer_reference}</b></div>}
          {d.note && <div className="text-ink-2">“{d.note}”</div>}
          {canPay && <Button size="sm" className="mt-2" variant="primary" onClick={() => { setChecking(d); setAmount(((d.amount_cents ?? due ?? 0) / 100).toFixed(2)); setChecked(false); setReason(''); }}>Check & confirm…</Button>}
        </div>
      ))}
      {done.length > 0 && (
        <ul className="text-[12.5px] text-ink-3">
          {done.map((d) => <li key={d.id}>“I’ve paid” {dateTime(d.created_at)} — {d.status === 'accepted' ? 'confirmed' : `not found${d.review_note ? `: ${d.review_note}` : ''}`}{d.reviewed_by_name ? ` by ${d.reviewed_by_name}` : ''}{d.reviewed_at ? ` · ${dateTime(d.reviewed_at)}` : ''}</li>)}
        </ul>
      )}
      <Sheet open={!!checking} onClose={() => setChecking(null)} title="Check the payment">
        <div className="space-y-5 text-[14.5px]">
          <p className="rounded-xl bg-surface-2 px-3 py-2 text-ink-2">Only confirm once the money has <b>reflected in the bank account</b>.</p>
          <div className="space-y-3 rounded-xl border border-line p-3">
            <Field label="Amount that reflected (R)"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-40" /></Field>
            <label className="flex items-start gap-2"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="mt-0.5 size-5 accent-[var(--brand)]" />I’ve checked the bank and this money has been received.</label>
            <Button full variant="success" icon={<Check className="size-4" />} disabled={!checked || !(Number(amount.replace(',', '.')) > 0)} loading={review.isPending && review.variables} onClick={() => review.mutate(true)}>Confirm payment received</Button>
          </div>
          <div className="space-y-3 rounded-xl border border-line p-3">
            <Field label="Or ask for more information" hint="The customer sees this."><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. We can’t see the payment yet — please send proof" /></Field>
            <Button full variant="danger" disabled={!reason.trim()} loading={review.isPending && !review.variables} onClick={() => review.mutate(false)}>Not found yet</Button>
          </div>
        </div>
      </Sheet>
    </div>
  );
}
