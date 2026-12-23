import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  CircleDot,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Phone,
  Plus,
  Printer,
  Scale,
  Scissors,
  Package,
  Trash2,
  User,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { primaryNextStep, SOURCE_LABEL, STATUS_LABEL, type OrderStatus } from '../../../shared/workflow';
import { ExceptionCard } from '../components/ExceptionCard';
import { AmendmentsPanel, ConfirmSheet, CustomerLinkCard, ExpectedRow, InvoiceNotifySheet, InvoicePanel, NotificationList, PaymentPanel, TimeframeSheet } from '../components/OrderPlatform';
import { CommunicationsPanel } from '../components/Communications';
import { FinalizationCard, StorageBadge } from '../components/FinalWeighing';
import { FinalStepsSheet, NotifySheet, type FinalStep } from '../components/InvoiceFlow';
import { ItemEditor, type ItemDraft } from '../components/ItemEditor';
import { FulfilmentLabel, SourceIcon, StageTrack, StatusPill } from '../components/order-bits';
import { Badge, Button, Card, cx, ErrorState, Field, Input, KeyValue, LoadingBlock, SectionTitle, Segmented, Sheet, Textarea, useConfirm, useToast } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useCan } from '../lib/auth';
import { dateTime, estimateLinePrice, formatMoney, friendlyDate, longDate, timeAgo, todayYmd, waLink } from '../lib/format';
import type { ExceptionRow, OrderEvent, OrderItem, OrderSummary } from '../lib/types';

interface Detail {
  order: OrderSummary;
  items: OrderItem[];
  events: OrderEvent[];
  messages: any[];
  interpretations: any[];
  exceptions: ExceptionRow[];
  transitions: OrderStatus[];
  customer: { id: string; name: string; phone: string | null; email: string | null; address: string | null; notes: string | null };
  replies: { id: string; body: string; created_at: string }[];
  money: any;
  payment: any;
  amendments: any[];
  invoice: any;
  notifications: any[];
  confirmation_problems: string[];
  feedback: { rating: number | null; comment: string | null; created_at: string } | null;
  finalization: any;
  finalization_history: any[];
  finalization_problems: string[];
  declarations: any[];
  release: { require_payment: boolean; allow_unpaid: boolean; released_unpaid_at: string | null; released_unpaid_reason: string | null };
  delivery: { method: string; fee_cents: number | null; area: string; policy: string };
}

const SECONDARY_LABEL: Partial<Record<OrderStatus, string>> = {
  on_hold: 'Put on hold',
  needs_clarification: 'Needs clarification',
  review: 'Back to review',
  confirmed: 'Back to confirmed',
  cutting: 'Back to cutting',
  cut: 'Back to cut',
  packing: 'Back to packing',
  packed: 'Back to packed',
  ready: 'Back to ready',
  cancelled: 'Cancel order',
};

export default function OrderDetail() {
  const { id } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const navigate = useNavigate();
  const location = useLocation();
  const { ask, node: confirmNode } = useConfirm();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['order', id], queryFn: () => api.get<Detail>(`/api/orders/${id}`) });
  const [editing, setEditing] = useState<OrderItem | null>(null);
  const [adding, setAdding] = useState(false);
  const [fulfilOpen, setFulfilOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [note, setNote] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [timeframe, setTimeframe] = useState(false);
  const [finalStep, setFinalStep] = useState<FinalStep | null>(null);
  const [notifying, setNotifying] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [weighItem, setWeighItem] = useState<OrderItem | null>(null);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [invoiceNotify, setInvoiceNotify] = useState(false);
  const [forCustomer, setForCustomer] = useState(false);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['order', id] });
    qc.invalidateQueries({ queryKey: ['orders'] });
    qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
  const onErr = (e: unknown) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'That did not work.' });
  const move = useMutation({
    mutationFn: (v: { to: OrderStatus; note?: string }) => api.post(`/api/orders/${id}/transition`, v),
    onSuccess: (_r, v) => {
      invalidate();
      toast({ tone: 'success', title: v.to === 'confirmed' ? 'Order confirmed' : v.to === 'completed' ? 'Order completed' : `Moved to ${STATUS_LABEL[v.to].toLowerCase()}` });
    },
    onError: onErr,
  });
  const saveItem = useMutation({
    mutationFn: (v: { itemId?: string; d: ItemDraft }) => (v.itemId ? api.patch(`/api/items/${v.itemId}`, v.d) : api.post(`/api/orders/${id}/items`, v.d)),
    onSuccess: (_r, v) => {
      setEditing(null);
      setAdding(false);
      invalidate();
      toast({ tone: 'success', title: v.itemId ? 'Item updated' : 'Item added', body: 'The change is recorded in the order history.' });
    },
    onError: onErr,
  });
  const removeItem = useMutation({
    mutationFn: (itemId: string) => api.del(`/api/items/${itemId}`),
    onSuccess: () => {
      invalidate();
      toast({ tone: 'success', title: 'Item removed' });
    },
    onError: onErr,
  });
  const patch = useMutation({
    mutationFn: (body: any) => api.patch(`/api/orders/${id}`, body),
    onSuccess: () => {
      setFulfilOpen(false);
      invalidate();
      toast({ tone: 'success', title: 'Saved' });
    },
    onError: onErr,
  });
  const addNote = useMutation({
    mutationFn: (v: { text: string; customer: boolean }) => (v.customer ? api.post(`/api/orders/${id}/customer-update`, { text: v.text }) : api.post(`/api/orders/${id}/notes`, { text: v.text })),
    onSuccess: (_r, v) => {
      setNote('');
      invalidate();
      if (v.customer) toast({ tone: 'success', title: 'Update added', body: 'The customer sees it on their order page.' });
    },
    onError: onErr,
  });
  const notified = useMutation({
    mutationFn: (v: boolean) => api.post(`/api/orders/${id}/notified`, { notified: v }),
    onSuccess: () => invalidate(),
    onError: onErr,
  });

  // Links like /orders/:id#payment-check (from the dashboard) land on that part of the page
  const hash = location.hash;
  const loaded = !!data;
  useEffect(() => {
    if (!loaded || !hash) return;
    const t = setTimeout(() => {
      document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 150);
    return () => clearTimeout(t);
  }, [loaded, hash]);
  if (error) return <ErrorState error={error} retry={refetch} />;
  if (isLoading || !data) return <LoadingBlock rows={5} />;
  const { order: o, items, events, messages, exceptions } = data;
  const active = items.filter((i) => i.status === 'active');
  const removed = items.filter((i) => i.status === 'removed');
  const openEx = exceptions.filter((e) => e.status === 'open');
  const next = primaryNextStep(o.status, o.fulfilment_type);
  const canWrite = can('orders.write');
  const canProduce = can('production.write');
  const nextAllowed = next && data.transitions.includes(next.to) && (['review', 'confirmed'].includes(next.to) ? canWrite : canProduce);
  const blocked = openEx.some((e) => e.severity === 'blocking');
  const secondary = data.transitions.filter((t) => t !== next?.to);
  const today = todayYmd();
  /** The customer says they've paid (or sent proof): the next step is checking the bank, not asking again. */
  const awaitingCheck = !['paid', 'waived'].includes(data.order.payment_state ?? '') && ((data.declarations ?? []).some((d: any) => d.status === 'submitted') || (data.payment?.proofs ?? []).some((p: any) => p.status === 'submitted'));
  const total: number | null = data.money?.final_cents != null ? data.money.final_cents - (data.money.delivery_fee_cents ?? 0) - (data.money.adjustment_cents ?? 0) : active.reduce<number | null>((sum, i) => {
    const p = i.final_cents ?? i.est_cents ?? estimateLinePrice(i.qty, i.price_cents, i.price_unit);
    return sum == null || p == null ? null : sum + p;
  }, 0);

  const doDelete = async () => {
    setMoreOpen(false);
    const ok = await ask({
      title: `Delete order #${o.order_number} for ${o.customer_name}?`,
      body: 'It will be removed completely: items, history and questions. This can’t be undone. (To keep a record instead, use Cancel.)',
      confirm: 'Delete for good',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.del(`/api/orders/${o.id}`);
      qc.invalidateQueries();
      toast({ tone: 'success', title: `Order #${o.order_number} deleted` });
      navigate('/orders', { replace: true });
    } catch (e) {
      onErr(e);
    }
  };

  const doMove = async (to: OrderStatus) => {
    setMoreOpen(false);
    if (to === 'confirmed' && !o.confirmed_at) {
      setConfirming(true);
      return;
    }
    if (to === 'cancelled') {
      const ok = await ask({ title: `Cancel order #${o.order_number}?`, body: 'The order will be removed from cutting and packing. It stays in the history and can be reopened by a manager.', confirm: 'Cancel order', tone: 'danger' });
      if (!ok) return;
    }
    move.mutate({ to });
  };

  return (
    <div className="animate-rise">
      {confirmNode}
      <button onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/orders'))} className="mb-4 inline-flex items-center gap-1.5 text-[14px] font-medium text-ink-2 hover:text-ink">
        <ArrowLeft className="size-4" /> Back
      </button>

      {/* Header */}
      <div className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-[14px] text-ink-3">
            <span className="font-semibold tabular text-ink-2">Order #{o.order_number}</span>
            <span>·</span>
            <span className="inline-flex items-center gap-1"><SourceIcon source={o.source} className="size-3.5" /> {SOURCE_LABEL[o.source]}</span>
            <span>·</span>
            <span>{timeAgo(o.created_at)}</span>
          </div>
          <h1 className="mt-1 font-display text-[30px] font-semibold leading-tight sm:text-[36px]">
            <Link to={`/customers/${o.customer_id}`} className="hover:underline decoration-line-strong underline-offset-4">{o.customer_name}</Link>
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2.5">
            <StatusPill status={o.status} />
            <FulfilmentLabel type={o.fulfilment_type} date={o.requested_date} time={o.time_window} today={today} className="text-[14px]" />
            {o.fulfilment_type && o.status !== 'completed' && o.customer_notified_at && <Badge tone="field" size="sm">Customer told it’s ready</Badge>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link to={`/print/order/${o.id}`} target="_blank"><Button icon={<Printer className="size-4" />}>Print</Button></Link>
          {(secondary.length > 0 && (canWrite || canProduce)) || can('orders.cancel') ? (
            <div className="relative">
              <Button icon={<MoreHorizontal className="size-4" />} onClick={() => setMoreOpen((v) => !v)} aria-expanded={moreOpen}>More</Button>
              {moreOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setMoreOpen(false)} />
                  <div className="absolute left-0 z-20 mt-2 w-[min(15rem,calc(100vw-2.5rem))] animate-rise overflow-hidden rounded-2xl border border-line bg-surface p-1.5 shadow-float sm:left-auto sm:right-0">
                    {(canWrite || canProduce) && secondary.map((t) => (
                      <button key={t} onClick={() => doMove(t)} className={cx('flex w-full items-center rounded-xl px-3 py-2.5 text-left text-[14px] font-medium hover:bg-sunken', t === 'cancelled' ? 'text-danger' : 'text-ink')}>
                        {SECONDARY_LABEL[t] ?? STATUS_LABEL[t]}
                      </button>
                    ))}
                    {can('payments.write') && ['packed', 'ready'].includes(o.status) && o.finalized_at && !['paid', 'waived'].includes(o.payment_state ?? '') && !o.released_unpaid_at && (
                      <button onClick={() => { setMoreOpen(false); setReleasing(true); }} className="flex w-full items-center rounded-xl px-3 py-2.5 text-left text-[14px] font-medium text-ochre-soft-ink hover:bg-sunken">{o.fulfilment_type === 'collection' ? 'Release for collection unpaid…' : 'Send out for delivery unpaid…'}</button>
                    )}
                    {can('orders.cancel') && (
                      <>
                      {(canWrite || canProduce) && secondary.length > 0 && <div className="mx-2 my-1 h-px bg-line" />}
                      <button onClick={doDelete} className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[14px] font-medium text-danger hover:bg-danger-soft">
                        <Trash2 className="size-4" /> Delete order…
                      </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {o.status !== 'cancelled' && o.status !== 'on_hold' && (
        <Card className="mb-5 p-4 sm:p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <div className="flex-1"><StageTrack status={o.status} /></div>
            {o.status === 'packed' && (canWrite || canProduce) ? (
              !o.finalized_at ? (
                <Button variant="primary" size="lg" icon={<Check className="size-5" />} className="sm:min-w-52" onClick={() => setFinalStep('weigh')}>Final weighing</Button>
              ) : awaitingCheck ? (
                <Button variant="primary" size="lg" icon={<Check className="size-5" />} className="sm:min-w-52" onClick={() => document.getElementById('payment-check')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Check payment</Button>
              ) : o.payment_state === 'not_requested' || o.payment_state === 'failed' ? (
                <Button variant="primary" size="lg" icon={<Check className="size-5" />} className="sm:min-w-52" onClick={() => setFinalStep('invoice')}>Check invoice & send</Button>
              ) : null
            ) : next && nextAllowed && (
              <Button variant={o.status === 'ready' || o.status === 'out_for_delivery' ? 'success' : 'primary'} size="lg" loading={move.isPending} disabled={blocked && ['confirmed', 'cutting'].includes(next.to)} onClick={() => (o.status === 'packing' || o.status === 'cut' ? navigate('/packing') : next.to === 'confirmed' && !o.confirmed_at ? setConfirming(true) : move.mutate({ to: next.to }))} icon={<Check className="size-5" />} className="sm:min-w-52">
                {o.status === 'packing' || o.status === 'cut' ? 'Go to packing' : next.label}
              </Button>
            )}
          </div>
          {canWrite && o.confirmed_at && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-[13.5px] text-ink-2">
              <span>Customers aren’t told about changes automatically.</span>
              <Button size="sm" onClick={() => setNotifying(true)}>Notify customer…</Button>
            </div>
          )}
          {blocked && <p className="mt-3 text-[13.5px] text-brand">Answer the question{openEx.length > 1 ? 's' : ''} below before this order can be confirmed or cut.</p>}
          {o.status === 'needs_clarification' && !blocked && <p className="mt-3 text-[13.5px] text-ink-2">All questions are answered. Move it back to review when ready.</p>}
          {o.status === 'packed' && !o.finalized_at && <p className="mt-3 text-[13.5px] text-ink-2">Packed. Next: enter the final weights, check the invoice, then choose how to tell the customer.</p>}
          {o.status === 'packed' && o.finalized_at && o.payment_state !== 'paid' && <p className="mt-3 text-[13.5px] text-ink-2">{awaitingCheck ? 'The customer says they’ve paid — check the bank, then use Confirm payment or Payment not received below.' : 'Finalized. The order is released for ' + (o.fulfilment_type === 'collection' ? 'collection' : 'delivery') + ' once payment is confirmed.'}</p>}
        </Card>
      )}
      {o.status === 'on_hold' && <Card className="mb-5 bg-sunken p-4 text-[14.5px] text-ink-2">This order is on hold. Use “More” to put it back into the workflow.</Card>}
      {o.released_unpaid_at && !['paid', 'waived'].includes(o.payment_state ?? '') && o.status !== 'cancelled' && (
        <Card className="mb-5 border-ochre/50 bg-ochre-soft p-4 text-[14.5px] text-ochre-soft-ink" role="status">
          <b>Released before payment</b> {dateTime(o.released_unpaid_at)}{o.released_unpaid_reason ? ` — “${o.released_unpaid_reason}”` : ''}. Payment is still outstanding.
        </Card>
      )}

      {openEx.length > 0 && (
        <section className="mb-6">
          <SectionTitle>Needs a decision</SectionTitle>
          <div className="space-y-3">
            {openEx.map((e) => (
              <ExceptionCard key={e.id} e={e} compact />
            ))}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          {/* Items */}
          <section>
            <SectionTitle action={canWrite && !['completed', 'cancelled'].includes(o.status) && <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add item</Button>}>
              Items · {active.length}
            </SectionTitle>
            <Card className="overflow-hidden">
              {active.length === 0 && <p className="px-5 py-8 text-center text-ink-3">No items yet.</p>}
              {active.map((i) => (
                <div key={i.id} className="flex items-start gap-3 border-b border-line px-4 py-3.5 last:border-b-0 sm:px-5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-[16px] font-semibold text-ink">{i.product_name}</span>
                      {i.preparation_label && <span className="text-[14px] font-medium text-brand">{i.preparation_label}</span>}
                    </div>
                    {i.special_instructions && <p className="mt-0.5 text-[14px] text-ink-2">“{i.special_instructions}”</p>}
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-ink-3">
                      {i.weight_pref && <span>Preferred {i.weight_pref.label}{i.weight_pref.min_g ? ' each' : ''}</span>}
                      {i.expected_g ? <span>Estimated {(i.expected_g / 1000).toLocaleString('en-ZA', { maximumFractionDigits: 2 })} kg</span> : null}
                      {i.packed_weight_g ? <span className="font-semibold text-ink-2">Final {(i.packed_weight_g / 1000).toLocaleString('en-ZA', { maximumFractionDigits: 3 })} kg</span> : null}
                      {i.price_cents != null && <span>{formatMoney(i.price_cents)}/{i.price_unit === 'kg' ? 'kg' : 'each'}</span>}
                      {i.cut_at && <span className="inline-flex items-center gap-1 text-field"><Scissors className="size-3" /> Cut</span>}
                      {i.packed_at && <span className="inline-flex items-center gap-1 text-field"><Package className="size-3" /> Packed</span>}
                      {i.source_text && i.source_text !== 'Order form' && <span className="truncate">from “{i.source_text}”</span>}
                    </div>
                    {canProduce && WEIGHABLE.includes(o.status) && i.price_unit === 'kg' && (
                      <button type="button" onClick={() => setWeighItem(i)} className="mt-2 inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong px-3 text-[13px] font-semibold text-ink-2 hover:bg-sunken">
                        <Scale className="size-3.5" />{i.packed_weight_g ? 'Change final weight' : 'Enter final weight'}
                      </button>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-display text-[20px] font-semibold tabular">{i.qty_label}</div>
                    {i.final_cents != null ? (
                      <div className="text-[12px] font-semibold text-ink-2">{formatMoney(i.final_cents)}{i.pricing !== 'exact' && i.packed_weight_g ? ' final' : ''}</div>
                    ) : (i.est_cents ?? estimateLinePrice(i.qty, i.price_cents, i.price_unit)) != null ? (
                      <div className="text-[12px] text-ink-3">{i.pricing === 'exact' ? '' : '≈ '}{formatMoney((i.est_cents ?? estimateLinePrice(i.qty, i.price_cents, i.price_unit))!)}</div>
                    ) : null}
                  </div>
                  {canWrite && !['completed', 'cancelled'].includes(o.status) && (
                    <div className="flex shrink-0 flex-col gap-1 sm:flex-row">
                      <button onClick={() => setEditing(i)} className="rounded-lg p-2 text-ink-3 hover:bg-sunken hover:text-ink" aria-label={`Edit ${i.product_name}`}><Pencil className="size-4" /></button>
                      <button
                        onClick={async () => {
                          if (await ask({ title: `Remove ${i.product_name}?`, body: 'This is recorded in the order history.', confirm: 'Remove', tone: 'danger' })) removeItem.mutate(i.id);
                        }}
                        className="rounded-lg p-2 text-ink-3 hover:bg-danger-soft hover:text-danger"
                        aria-label={`Remove ${i.product_name}`}
                      >
                        <Trash2 className="size-4" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
              {removed.length > 0 && (
                <div className="border-t border-line bg-surface-2 px-5 py-2.5 text-[13px] text-ink-3">
                  Removed: {removed.map((r) => `${r.product_name} (${r.qty_label})`).join(', ')}
                </div>
              )}
              {total != null && total > 0 && (
                <div className="flex items-center justify-between border-t border-line bg-surface-2 px-5 py-3 text-[14px]">
                  <span className="text-ink-3">{data.money?.final_cents != null ? 'Final value' : data.money?.estimate_is_exact ? 'Value' : 'Estimated value'}</span>
                  <span className="font-semibold tabular">{formatMoney(total)}</span>
                </div>
              )}
              {total != null && total > 0 && (!!o.delivery_fee_cents || !!o.price_adjustment_cents) && (
                <>
                  <div className="flex items-center justify-between border-t border-line bg-surface-2 px-5 py-2 text-[14px]">
                    <span className="text-ink-3">Delivery fee</span>
                    <span className="tabular">{formatMoney(o.delivery_fee_cents ?? 0)}</span>
                  </div>
                  {!!o.price_adjustment_cents && data.money?.final_cents != null && (
                    <div className="flex items-center justify-between gap-3 border-t border-line bg-surface-2 px-5 py-2 text-[14px]">
                      <span className="min-w-0 break-words text-ink-3">{o.price_adjustment_label}</span>
                      <span className="tabular">{formatMoney(o.price_adjustment_cents)}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between border-t border-line bg-surface-2 px-5 py-3 text-[14px]">
                    <span className="text-ink-3">Total</span>
                    <span className="font-semibold tabular">{formatMoney(data.money?.final_cents ?? total + (o.delivery_fee_cents ?? 0))}</span>
                  </div>
                </>
              )}
              {data.money?.balance_cents != null && data.money.paid_cents > 0 && (
                <div className="flex items-center justify-between border-t border-line bg-surface-2 px-5 py-2 text-[14px]">
                  <span className="text-ink-3">Paid {formatMoney(data.money.paid_cents)} · balance</span>
                  <span className="font-semibold tabular">{formatMoney(data.money.balance_cents)}</span>
                </div>
              )}
            </Card>
          </section>

          <AmendmentsPanel order={o} amendments={data.amendments ?? []} items={items} canWrite={canWrite} />

          {/* History */}
          <section>
            <SectionTitle>History</SectionTitle>
            <Card className="p-4 sm:p-5">
              <ol className="relative space-y-4 before:absolute before:bottom-2 before:left-[11px] before:top-2 before:w-px before:bg-line">
                {events.map((e) => (
                  <EventItem key={e.id} e={e} />
                ))}
              </ol>
              {canWrite && (
                <form
                  className="mt-5 flex gap-2"
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    if (note.trim()) addNote.mutate({ text: note.trim(), customer: forCustomer });
                  }}
                >
                  <div className="min-w-0 flex-1 space-y-2">
                    <Segmented size="sm" value={forCustomer ? 'customer' : 'internal'} onChange={(v) => setForCustomer(v === 'customer')} options={[{ value: 'internal', label: 'Internal note' }, { value: 'customer', label: 'Update for the customer' }]} />
                    <Input value={note} onChange={(ev) => setNote(ev.target.value)} placeholder={forCustomer ? 'Shown on the customer’s order page (not emailed)…' : 'Only staff see this…'} aria-label={forCustomer ? 'Update for the customer' : 'Add an internal note'} />
                  </div>
                  <Button type="submit" className="self-end" disabled={!note.trim()} loading={addNote.isPending}>Add</Button>
                </form>
              )}
            </Card>
          </section>

          <CommunicationsPanel orderId={o.id} canWrite={canWrite} canPay={can('payments.write')} hasInvoice={!!data.invoice?.file} invoiceSent={!!data.invoice?.sent_at} awaitingCheck={awaitingCheck} onInvoiceNotify={() => setInvoiceNotify(true)} />

          {can('system.health') && (data.notifications ?? []).length > 0 && (
            <details className="group">
              <summary className="cursor-pointer list-none text-[13.5px] font-semibold text-ink-2 [&::-webkit-details-marker]:hidden">All emails for this order, including to staff <ChevronDown className="inline size-3.5 transition group-open:rotate-180" /></summary>
              <Card className="mt-2 overflow-hidden">
                <NotificationList rows={data.notifications ?? []} canRetry compact />
              </Card>
            </details>
          )}
        </div>

        <aside className="space-y-6">
          <section>
            <SectionTitle action={canWrite && !['completed', 'cancelled'].includes(o.status) && <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setFulfilOpen(true)}>Edit</Button>}>
              {o.fulfilment_type === 'delivery' ? 'Delivery' : o.fulfilment_type === 'collection' ? 'Collection' : 'Collection or delivery'}
            </SectionTitle>
            <Card className="px-4 py-1.5">
              <dl className="divide-y divide-line">
                {o.storage === 'fresh' && <KeyValue label="Packaging"><StorageBadge storage={o.storage} size="sm" /> <span className="text-[12.5px] text-ink-3">(older order; everything is frozen now)</span></KeyValue>}
                <KeyValue label="Type">{o.fulfilment_type === 'delivery' ? 'Delivery' : o.fulfilment_type === 'collection' ? 'Collection' : <span className="text-ochre">Not set</span>}</KeyValue>
                <KeyValue label={o.confirmed_at ? 'Date' : 'Preferred date'}>{o.requested_date ? longDate(o.requested_date) : <span className={o.confirmed_at ? 'text-ochre' : 'text-ink-3'}>{o.confirmed_at ? 'Not set' : 'No preference'}</span>}</KeyValue>
                <ExpectedRow order={o} canWrite={canWrite} onChange={() => setTimeframe(true)} />
                {o.time_window && <KeyValue label="Time">{o.time_window}</KeyValue>}
                {o.fulfilment_type === 'delivery' && <KeyValue label="Address">{o.delivery_address ?? <span className="text-danger">Missing</span>}</KeyValue>}
                {!o.fulfilment_type && o.delivery_address && <KeyValue label="Customer’s address">{o.delivery_address}</KeyValue>}
                {o.fulfilment_type !== 'collection' && (
                  <KeyValue label="Delivery fee">
                    <span className="inline-flex flex-wrap items-center gap-x-2">
                      <span>{o.delivery_arrangement === 'separate' ? 'Arranged separately' : o.delivery_fee_cents != null ? formatMoney(o.delivery_fee_cents) : <span className="text-ochre">Not set</span>}</span>
                      {o.delivery_arrangement === 'custom' && <span className="text-[12.5px] text-ink-3">custom</span>}
                      {canWrite && !['completed', 'cancelled'].includes(o.status) && <button type="button" className="text-[12.5px] font-medium text-brand hover:underline" onClick={() => setDeliveryOpen(true)}>Change</button>}
                    </span>
                  </KeyValue>
                )}
                {o.delivery_notes && <KeyValue label={o.fulfilment_type === 'collection' ? 'Notes' : 'Instructions'}>{o.delivery_notes}</KeyValue>}
              </dl>
              {['ready', 'out_for_delivery'].includes(o.status) && canProduce && (
                <div className="border-t border-line py-3">
                  <Button full variant={o.customer_notified_at ? 'ghost' : 'secondary'} icon={<MessageCircle className="size-4" />} onClick={() => notified.mutate(!o.customer_notified_at)} loading={notified.isPending}>
                    {o.customer_notified_at ? `Customer notified ${timeAgo(o.customer_notified_at)}` : 'Mark customer notified'}
                  </Button>
                </div>
              )}
            </Card>
          </section>

          {data.replies?.length > 0 && !['completed', 'cancelled'].includes(o.status) && (
            <section>
              <SectionTitle>Suggested reply</SectionTitle>
              <Card className="p-4">
                <p className="rounded-2xl bg-field-soft px-3.5 py-2.5 text-[14.5px] text-field-soft-ink">{data.replies[0].body}</p>
                <div className="mt-3 flex gap-2">
                  {waLink(o.contact_phone ?? data.customer.phone, data.replies[0].body) && (
                    <a className="flex-1" href={waLink(o.contact_phone ?? data.customer.phone, data.replies[0].body)!} target="_blank" rel="noreferrer"><Button full size="sm" icon={<MessageCircle className="size-3.5" />}>Send on WhatsApp</Button></a>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => { navigator.clipboard?.writeText(data.replies[0].body).catch(() => undefined); toast({ tone: 'success', title: 'Copied' }); }}>Copy</Button>
                </div>
                <p className="mt-2 text-[12px] text-ink-3">Nothing is sent automatically — you decide.</p>
              </Card>
            </section>
          )}

          <section>
            <SectionTitle>Customer</SectionTitle>
            <Card className="p-4">
              <Link to={`/customers/${o.customer_id}`} className="flex items-center gap-2 font-semibold hover:underline"><User className="size-4 text-ink-3" />{data.customer.name}</Link>
              {(o.contact_phone || data.customer.phone) && (
                <div className="mt-3 flex gap-2">
                  <a href={`tel:${o.contact_phone ?? data.customer.phone}`} className="flex-1"><Button full size="sm" icon={<Phone className="size-3.5" />}>Call</Button></a>
                  <a href={waLink(o.contact_phone ?? data.customer.phone) ?? '#'} target="_blank" rel="noreferrer" className="flex-1"><Button full size="sm" icon={<MessageCircle className="size-3.5" />}>WhatsApp</Button></a>
                </div>
              )}
              {(o.customer_email || data.customer.email) && <p className="mt-2 break-all text-[13.5px] text-ink-2">{o.customer_email || data.customer.email}</p>}
              {data.customer.notes && <p className="mt-3 rounded-xl bg-ochre-soft px-3 py-2 text-[13.5px] text-ochre-soft-ink">{data.customer.notes}</p>}
              {canWrite && <div className="mt-3 border-t border-line pt-3"><CustomerLinkCard orderId={o.id} /></div>}
            </Card>
          </section>

          {o.special_request && (
            <section>
              <SectionTitle>Special request</SectionTitle>
              <Card className="whitespace-pre-line border-ochre/40 bg-ochre-soft p-4 text-[14.5px] text-ochre-soft-ink">{o.special_request}</Card>
            </section>
          )}

          {o.notes && (
            <section>
              <SectionTitle>Order notes</SectionTitle>
              <Card className="whitespace-pre-line p-4 text-[14.5px]">{o.notes}</Card>
            </section>
          )}

          <FinalizationCard order={o} finalization={data.finalization} history={data.finalization_history ?? []} canReopen={can('payments.write')} onOpenInvoice={canWrite && data.finalization && ['packed', 'ready', 'out_for_delivery'].includes(o.status) ? () => setFinalStep('invoice') : undefined} />
          <PaymentPanel orderId={o.id} payment={data.payment} declarations={data.declarations ?? []} finalized={!!o.finalized_at} canWrite={canWrite} canPay={can('payments.write')} />
          <InvoicePanel orderId={o.id} invoice={data.invoice} canWrite={canWrite} canPay={can('payments.write')} />
          {can('payments.write') && (
            <Card className="p-4">
              <AccountingRef value={o.accounting_ref} onSave={(v) => patch.mutate({ accounting_ref: v })} />
            </Card>
          )}
          {data.feedback && (
            <section>
              <SectionTitle>Customer feedback</SectionTitle>
              <Card className="p-4 text-[14.5px]">
                {data.feedback.rating && <div className="font-semibold">{'★'.repeat(data.feedback.rating)}{'☆'.repeat(5 - data.feedback.rating)} <span className="text-ink-3">{data.feedback.rating}/5</span></div>}
                {data.feedback.comment && <p className="mt-1 whitespace-pre-line text-ink-2">“{data.feedback.comment}”</p>}
              </Card>
            </section>
          )}

          {(messages.length > 0 || data.interpretations.length > 0) && (
            <section>
              <SectionTitle>Original message{messages.length === 1 ? '' : 's'}</SectionTitle>
              <Card className="p-4">
                <div className="space-y-2.5">
                  {messages.map((m) => (
                    <div key={m.id} className={cx('rounded-2xl px-3.5 py-2.5 text-[14px]', m.direction === 'out' ? 'ml-6 bg-field-soft text-field-soft-ink' : 'mr-6 bg-sunken text-ink')}>
                      <div className="mb-0.5 text-[11.5px] font-semibold opacity-70">{m.direction === 'out' ? 'Terram' : m.sender_name ?? 'Customer'} · {m.channel} · {dateTime(m.sent_at ?? m.received_at)}</div>
                      <div className="whitespace-pre-line [overflow-wrap:anywhere]">{m.channel === 'form' ? m.body.split('\n\n{')[0] : m.body}</div>
                    </div>
                  ))}
                </div>
                {data.interpretations.length > 0 && (
                  <button onClick={() => setShowRaw((v) => !v)} className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-medium text-ink-2 hover:text-ink">
                    <Bot className="size-4" /> How this was understood <ChevronDown className={cx('size-3.5 transition', showRaw && 'rotate-180')} />
                  </button>
                )}
                {showRaw && (
                  <div className="mt-2 space-y-2">
                    {data.interpretations.map((i: any) => (
                      <div key={i.id} className="rounded-xl border border-line p-3 text-[12.5px]">
                        <div className="mb-1 flex flex-wrap gap-2">
                          <Badge size="sm" tone={i.engine === 'claude' ? 'ochre' : 'slate'}>{i.engine === 'claude' ? `Assistant (${i.model})` : 'Rules engine'}</Badge>
                          <Badge size="sm" tone={i.confidence === 'high' ? 'field' : i.confidence === 'medium' ? 'ochre' : 'danger'}>{i.confidence} confidence</Badge>
                          {i.intent && <Badge size="sm">{i.intent.replace('_', ' ')}</Badge>}
                        </div>
                        {i.error && <p className="text-danger">{i.error}</p>}
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11.5px] text-ink-2">{JSON.stringify(i.output, null, 1)}</pre>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </section>
          )}
        </aside>
      </div>

      <ItemEditor open={!!editing} onClose={() => setEditing(null)} initial={editing ? { product_id: editing.product_id, qty: editing.qty, preparation: editing.preparation, special_instructions: editing.special_instructions } : null} saving={saveItem.isPending} onSave={(d) => editing && saveItem.mutate({ itemId: editing.id, d })} title={editing?.product_name} />
      <ItemEditor open={adding} onClose={() => setAdding(false)} saving={saveItem.isPending} onSave={(d) => saveItem.mutate({ d })} title="Add item" />
      {finalStep && <FinalStepsSheet orderId={o.id} start={finalStep} onClose={() => setFinalStep(null)} />}
      {notifying && <NotifySheet orderId={o.id} onClose={() => setNotifying(false)} />}
      {releasing && <ReleaseUnpaidSheet order={o} balance={data.money?.balance_cents ?? null} onClose={() => setReleasing(false)} />}
      {weighItem && <WeightSheet item={weighItem} order={o} onClose={() => setWeighItem(null)} onSaved={invalidate} />}
      {deliveryOpen && <DeliverySheet order={o} standardFee={data.delivery?.fee_cents ?? null} onClose={() => setDeliveryOpen(false)} onSaved={invalidate} />}
      {invoiceNotify && <InvoiceNotifySheet orderId={o.id} again={!!data.invoice?.sent_at} onClose={() => { setInvoiceNotify(false); invalidate(); qc.invalidateQueries({ queryKey: ['order-comms', o.id] }); }} />}
      {confirming && <ConfirmSheet order={o} problems={data.confirmation_problems ?? []} open onClose={() => setConfirming(false)} />}
      {timeframe && <TimeframeSheet order={o} open onClose={() => setTimeframe(false)} />}
      <FulfilmentSheet open={fulfilOpen} onClose={() => setFulfilOpen(false)} order={o} saving={patch.isPending} onSave={(v) => patch.mutate(v)} />
    </div>
  );
}

function AccountingRef({ value, onSave }: { value: string | null; onSave: (v: string | null) => void }) {
  const [v, setV] = useState(value ?? '');
  return (
    <Field label="Accounting reference" optional>
      <Input value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== (value ?? '') && onSave(v || null)} placeholder="e.g. INV-2041" />
    </Field>
  );
}

/** The message behind a change, kept short: the first lines, with “Show more” for the rest. */
function MessageBubble({ text, sender }: { text: string; sender?: string | null }) {
  const [open, setOpen] = useState(false);
  // Online-form submissions carry a raw technical copy after a blank line; people don't need it here
  const clean = text.split(/\n\s*\n\{/)[0].trim();
  const long = clean.length > 140 || clean.split('\n').length > 3;
  return (
    <div className="mt-1 max-w-full rounded-xl bg-sunken px-3 py-1.5 text-[13px] text-ink-2">
      <p className={cx('whitespace-pre-line break-words [overflow-wrap:anywhere]', !open && long && 'line-clamp-3')}>“{clean}”{sender ? ` — ${sender}` : ''}</p>
      {long && <button type="button" onClick={() => setOpen((v) => !v)} className="mt-0.5 text-[12.5px] font-semibold text-brand">{open ? 'Show less' : 'Show more'}</button>}
    </div>
  );
}

function EventItem({ e }: { e: OrderEvent }) {
  const icon =
    e.type === 'created' ? <CircleDot className="size-3" /> : e.type.startsWith('item') || e.type === 'amendment_applied' ? <Pencil className="size-3" /> : e.type === 'status_changed' ? <Check className="size-3" /> : e.type === 'note' ? <MessageCircle className="size-3" /> : <CircleDot className="size-3" />;
  const amended = e.type === 'item_amended' || e.type === 'amendment_applied';
  return (
    <li className="relative flex gap-3 pl-0">
      <span className={cx('relative z-[1] mt-0.5 flex size-[23px] shrink-0 items-center justify-center rounded-full border-2 border-surface', amended ? 'bg-ochre text-white' : e.type === 'status_changed' ? 'bg-field text-white' : e.type.startsWith('exception') ? 'bg-brand text-white' : 'bg-line-strong text-ink-2')}>
        {icon}
      </span>
      <div className="min-w-0 flex-1 pb-0.5">
        <p className={cx('break-words text-[14px] leading-snug', amended ? 'font-semibold text-ink' : 'text-ink')}>{e.summary}</p>
        {e.data?.before && e.data?.after && e.data.before.qty_label !== e.data.after.qty_label && (
          <p className="mt-1 inline-flex items-center gap-2 rounded-lg bg-sunken px-2 py-1 text-[13px]">
            <span className="text-ink-3 line-through">{e.data.before.qty_label}</span> → <span className="font-semibold">{e.data.after.qty_label}</span>
          </p>
        )}
        {e.data?.warning && <p className="mt-1 text-[12.5px] font-medium text-ochre">{e.data.warning}</p>}
        {e.message_body && <MessageBubble text={e.message_body} sender={e.message_sender} />}
        <p className="mt-0.5 text-[12px] text-ink-3">
          {e.actor_name ?? (e.actor_kind === 'customer' ? 'Customer' : 'Terram OS')} · {dateTime(e.created_at)}
        </p>
      </div>
    </li>
  );
}

function FulfilmentSheet({ open, onClose, order, onSave, saving }: { open: boolean; onClose: () => void; order: OrderSummary; onSave: (v: any) => void; saving: boolean }) {
  const [type, setType] = useState(order.fulfilment_type ?? 'delivery');
  const [date, setDate] = useState(order.requested_date ?? '');
  const [time, setTime] = useState(order.time_window ?? '');
  const [address, setAddress] = useState(order.delivery_address ?? '');
  const [notes, setNotes] = useState(order.delivery_notes ?? '');
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Collection or delivery"
      footer={<Button variant="primary" size="lg" full loading={saving} onClick={() => onSave({ fulfilment_type: type, requested_date: date || null, time_window: time || null, delivery_address: type === 'delivery' ? address || null : order.delivery_address, delivery_notes: notes || null })}>Save</Button>}
    >
      <div className="space-y-5">
        <Segmented full size="lg" value={type} onChange={setType} options={[{ value: 'delivery', label: 'Delivery' }, { value: 'collection', label: 'Collection' }]} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Time" optional><Input value={time} onChange={(e) => setTime(e.target.value)} placeholder="e.g. after 2pm" /></Field>
        </div>
        {date && <p className="-mt-2 text-[13px] text-ink-3">{friendlyDate(date, todayYmd(), { long: true })}</p>}
        {type === 'delivery' && (
          <>
            <Field label="Delivery address"><Textarea rows={2} value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
            <Field label="Delivery instructions" optional><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Gate code, call on arrival…" /></Field>
            <p className="text-[13px] text-ink-3">Change the delivery fee with “Change” next to Delivery fee.</p>
          </>
        )}
        {type === 'collection' && <Field label="Notes" optional><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>}
        {type !== (order.fulfilment_type ?? 'delivery') && <p className="rounded-xl bg-surface-2 px-3 py-2 text-[13px] text-ink-2">{type === 'collection' ? 'Switching to collection removes the delivery fee.' : 'Switching to delivery adds the standard delivery fee.'}</p>}
      </div>
    </Sheet>
  );
}

const WEIGHABLE = ['cutting', 'cut', 'packing', 'packed', 'ready'];

/** Enter or correct a final weight at any production stage. The order stays where it is; totals follow. */
function WeightSheet({ item, order, onClose, onSaved }: { item: OrderItem; order: OrderSummary; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [kg, setKg] = useState(item.packed_weight_g ? String(item.packed_weight_g / 1000).replace('.', ',') : '');
  const grams = Math.round(Number(kg.replace(',', '.')) * 1000);
  const ok = Number.isFinite(grams) && grams > 0 && grams <= 200_000;
  const save = useMutation({
    mutationFn: () => api.post(`/api/items/${item.id}/weight`, { weight_g: grams }),
    onSuccess: () => { toast({ tone: 'success', title: 'Weight saved', body: order.finalized_at ? 'The finalized amount was updated (new version).' : 'Totals updated. The order stays at this stage.' }); onSaved(); onClose(); },
    onError: (e) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'That did not work.' }),
  });
  const off = ok && item.expected_g ? Math.abs(grams - item.expected_g) / item.expected_g : 0;
  return (
    <Sheet open onClose={onClose} title={`Final weight · ${item.product_name}`} subtitle={`${item.qty_label}${item.weight_pref ? ` · preferred ${item.weight_pref.label}` : ''}`} footer={<Button full size="lg" variant="primary" disabled={!ok} loading={save.isPending} onClick={() => save.mutate()}>Save weight</Button>}>
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-3 text-[14px]">
          <div className="rounded-xl bg-surface-2 p-3"><dt className="text-[12px] text-ink-3">Estimated</dt><dd className="font-semibold">{item.expected_g ? `${(item.expected_g / 1000).toLocaleString('en-ZA', { maximumFractionDigits: 2 })} kg` : '—'}</dd></div>
          <div className="rounded-xl bg-surface-2 p-3"><dt className="text-[12px] text-ink-3">Price</dt><dd className="font-semibold">{item.price_cents != null ? `${formatMoney(item.price_cents)}/kg` : '—'}</dd></div>
        </dl>
        <Field label="Actual weight (kg)">
          <Input big inputMode="decimal" autoFocus value={kg} onChange={(e) => setKg(e.target.value)} placeholder="e.g. 1,85" className="w-full max-w-[12rem]" />
        </Field>
        {ok && item.price_cents != null && <p className="text-[14.5px]">Line total: <b className="tabular">{formatMoney(Math.round((grams / 1000) * item.price_cents))}</b></p>}
        {off > 0.35 && <p className="rounded-xl bg-ochre-soft px-3 py-2 text-[13.5px] text-ochre-soft-ink">That’s quite different from the estimate — please double-check. It will be flagged for a second look.</p>}
        {order.finalized_at && <p className="rounded-xl bg-surface-2 px-3 py-2 text-[13px] text-ink-2">This order is already finalized: saving writes a new finalized version{order.payment_state !== 'not_requested' ? ' and the payment request is updated to the new amount' : ''}. The change is recorded in the history.</p>}
      </div>
    </Sheet>
  );
}

/** Delivery fee for this order: the standard fee, a custom fee, arranged separately, or collection. */
function DeliverySheet({ order, standardFee, onClose, onSaved }: { order: OrderSummary; standardFee: number | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [arr, setArr] = useState<'standard' | 'custom' | 'separate' | 'collection'>((order.delivery_arrangement as any) ?? (order.fulfilment_type === 'collection' ? 'collection' : 'standard'));
  const [fee, setFee] = useState(order.delivery_fee_cents != null && order.delivery_arrangement === 'custom' ? (order.delivery_fee_cents / 100).toFixed(2) : '');
  const [note, setNote] = useState('');
  const cents = Math.round(Number(fee.replace(/[^\d.,]/g, '').replace(',', '.')) * 100);
  const ok = arr !== 'custom' || (Number.isFinite(cents) && cents >= 0 && fee.trim() !== '');
  const save = useMutation({
    mutationFn: () => api.patch(`/api/orders/${order.id}/delivery`, { arrangement: arr, fee_cents: arr === 'custom' ? cents : null, note: note.trim() || null }),
    onSuccess: () => { toast({ tone: 'success', title: 'Delivery updated', body: 'Totals were recalculated.' }); onSaved(); onClose(); },
    onError: (e) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'That did not work.' }),
  });
  const opts = [
    { v: 'standard' as const, t: 'Standard local delivery', d: standardFee != null ? formatMoney(standardFee) : 'Set the fee in Settings' },
    { v: 'custom' as const, t: 'Custom fee', d: 'Outside the regular area, agreed with the customer' },
    { v: 'separate' as const, t: 'Arranged separately', d: 'No delivery fee on this order' },
    { v: 'collection' as const, t: 'Collection', d: 'No delivery' },
  ];
  return (
    <Sheet open onClose={onClose} title="Delivery fee" subtitle={`Order #${order.order_number}`} footer={<Button full size="lg" variant="primary" disabled={!ok} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}>
      <div className="space-y-4">
        <div className="grid gap-2" role="radiogroup" aria-label="Delivery arrangement">
          {opts.map((x) => (
            <button key={x.v} type="button" role="radio" aria-checked={arr === x.v} onClick={() => setArr(x.v)} className={cx('rounded-xl border px-4 py-3 text-left', arr === x.v ? 'border-brand bg-brand-soft text-brand-soft-ink' : 'border-line-strong bg-surface')}>
              <div className="text-[15px] font-semibold">{x.t}</div>
              <div className="text-[13px] opacity-80">{x.d}</div>
            </button>
          ))}
        </div>
        {arr === 'custom' && <Field label="Delivery fee for this order (R)"><Input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} className="w-40" autoFocus /></Field>}
        <Field label="Note" optional hint="e.g. where it’s going or what was agreed. Added to the delivery instructions."><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {order.finalized_at && <p className="rounded-xl bg-surface-2 px-3 py-2 text-[13px] text-ink-2">The order is finalized: a changed fee writes a new finalized version and updates any open payment request.</p>}
      </div>
    </Sheet>
  );
}

/** A manager can send an unpaid order out with a warning, a confirmation and a recorded reason. Payment stays as it is. */
function ReleaseUnpaidSheet({ order, balance, onClose }: { order: OrderSummary; balance: number | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [sure, setSure] = useState(false);
  const to = order.fulfilment_type === 'collection' ? 'ready' : 'out_for_delivery';
  const go = useMutation({
    mutationFn: () => api.post(`/api/orders/${order.id}/transition`, { to, unpaid_reason: reason }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['order', order.id] });
      qc.invalidateQueries({ queryKey: ['orders'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast({ tone: 'success', title: to === 'ready' ? 'Released for collection — still unpaid' : 'Out for delivery — still unpaid', body: 'Your name, the time and the reason are in the history.' });
      onClose();
    },
    onError: (e) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'That did not work.' }),
  });
  return (
    <Sheet open onClose={onClose} title={to === 'ready' ? 'Release for collection before payment?' : 'Send out for delivery before payment?'} footer={<Button full size="lg" variant="danger" disabled={reason.trim().length < 3 || !sure} loading={go.isPending} onClick={() => go.mutate()}>{to === 'ready' ? 'Release unpaid' : 'Send out unpaid'}</Button>}>
      <div className="space-y-4 text-[14.5px]">
        <p className="rounded-xl bg-ochre-soft px-3 py-2.5 text-ochre-soft-ink"><b>Payment for #{order.order_number} hasn’t been confirmed{balance ? ` (${formatMoney(balance)} outstanding)` : ''}.</b> The order will move on, but its payment status won’t change: it stays on the dashboard as money owed until it’s paid or waived.</p>
        <Field label="Reason (kept in the history)"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Regular customer, pays on delivery" autoFocus /></Field>
        <label className="flex items-start gap-3"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" /><span>I understand this order is going out without confirmed payment.</span></label>
      </div>
    </Sheet>
  );
}
