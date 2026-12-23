import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Scale, AlertTriangle, ArrowLeft, ChevronRight, CalendarClock, Check, Minus, PackageCheck, Pencil, Plus, Receipt, Search, ShoppingBag, Store, Trash2, Truck, WifiOff, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ShowcasePopup } from '../components/ShowcasePopup';
import { track, useTrackPage } from '../lib/track';
import { Logo } from '../components/order-bits';
import { BackToTop } from '../components/BackToTop';
import { ChangeOrderButtons, ChangeOrderLink } from '../components/ChangeOrder';
import { QuantityInput } from '../components/quantity-input';
import { Button, Card, cx, Field, Input, Segmented, Sheet, Spinner, Textarea } from '../components/ui';
import { api, ApiError, newKey } from '../lib/api';
import { addDays, dateTime, formatMoney, formatQty, friendlyDate, longDate } from '../lib/format';
import { useOnline } from '../lib/realtime';
import { deviceOrders, REORDER_KEY, rememberOrder } from '../lib/customer';
import { CommunityCard, DeviceOrders, GoogleReviewCard, InstagramCard } from '../components/Social';
import type { Qty, QuantityType } from '../lib/types';
import { priceLine, withSurcharge, type OrderMethod, type Pricing, type WeightRange } from '../../../shared/pricing';
import { validMobile } from '../../../shared/text';
import { SiteFooter, SiteHeader } from '../components/SiteChrome';
import { APPROX_NOTE, APPROX_TITLE } from '../../../shared/wording';

/**
 * The customer order form. Products, sizes and prices come from the one central catalogue; the
 * server re-checks and re-prices everything when the order is sent, so what the customer sees on
 * "Check & send" is exactly what the farm receives.
 */

interface SaleOpt { id: string; label: string; kind: 'pack' | 'piece'; grams: number | null; price_cents: number | null; pricing: Pricing }
export interface CatProduct {
  id: string;
  name: string;
  category: string;
  description: string | null;
  image: string | null;
  out_of_stock?: boolean;
  unavailable_reason?: string | null;
  quantity_type: QuantityType;
  allows_portions: boolean;
  piece_noun: string;
  typical_piece_g: number | null;
  pack_size: number | null;
  min_qty: number | null;
  max_qty: number | null;
  variant_of: string | null;
  variant_label: string | null;
  price_cents: number | null;
  price_unit: 'kg' | 'each' | null;
  sale_options: SaleOpt[];
  options: { group: string; options: { name: string; is_default: boolean; surcharge_pct: number }[] }[];
  /** How this product is ordered: packs, counted items with a preferred weight, by weight, whole… */
  order_method: OrderMethod;
  weight_ranges: WeightRange[];
  /** A parent that's only a heading for its variations (e.g. Brisket → Whole / Smoked). */
  group_only: boolean;
}
interface Line { key: string; product_id: string; sale_option?: string | null; qty: Qty; preparation: Record<string, string>; special_instructions: string; /** Preferred weight per piece, e.g. '300-400' or 'other'. */ weight_pref?: string | null }
interface InvoiceForm { wanted: boolean; billing_name: string; company: string; billing_email: string; billing_address: string; vat_number: string; instructions: string }
interface State {
  step: 0 | 1 | 2 | 3;
  lines: Line[];
  name: string;
  phone: string;
  email: string;
  fulfilment: 'collection' | 'delivery';
  date: string;
  address: string;
  /** Directions, gate code, where to leave it. */
  instructions?: string;
  notes: string;
  client_ref: string;
  accepted?: boolean;
  special?: string;
  invoice?: InvoiceForm;
  reminders?: boolean;
  storage?: 'fresh' | 'frozen' | '';
}
interface QuoteLine { index: number; ok: boolean; problem: string | null; product_id: string; label?: string; pricing: Pricing | null; cents: number | null; unit_price_cents?: number | null; price_unit?: 'kg' | 'each' | null }
interface Quote { lines: QuoteLine[]; total: { estimate_cents: number | null; exact: boolean; pending_lines: number }; delivery?: { method: string; fee_cents: number | null; area: string; policy: string } }

const KEY = 'terram:customer-order';
/** The customer's own details, kept on their device after an order so they don't retype them next time. */
const ME_KEY = 'terram:customer-me';
type Me = { name: string; phone: string; email: string; address: string; instructions?: string };
const BLANK_INVOICE: InvoiceForm = { wanted: false, billing_name: '', company: '', billing_email: '', billing_address: '', vat_number: '', instructions: '' };

function loadMe(): Me | null {
  try {
    const m = localStorage.getItem(ME_KEY);
    return m ? JSON.parse(m) : null;
  } catch {
    return null;
  }
}
/** "Beef – Steaks" → chip "Beef", section "Steaks" (matches the printed price lists). */
const topLevel = (category: string) => category.split(/\s+[–-]\s+/)[0];
const subLevel = (category: string) => category.split(/\s+[–-]\s+/).slice(1).join(' – ') || category;

function initial(): State {
  try {
    const s = localStorage.getItem(KEY);
    if (s) return { ...JSON.parse(s), invoice: { ...BLANK_INVOICE, ...(JSON.parse(s).invoice ?? {}) } };
  } catch {
    /* ignore */
  }
  const me = loadMe();
  return blankState(me);
}

function blankState(me: Me | null = loadMe()): State {
  return { step: 0, lines: [], name: me?.name ?? '', phone: me?.phone ?? '', email: me?.email ?? '', fulfilment: 'delivery', date: '', address: me?.address ?? '', instructions: me?.instructions ?? '', notes: '', client_ref: newKey(), invoice: BLANK_INVOICE, reminders: false };
}

/** Has the customer actually started an order worth keeping? */
const hasProgress = (x: State) => x.lines.length > 0 || !!x.special?.trim();

/** The weight per piece we price an estimate on: the chosen range's midpoint, else the usual piece weight. */
export function pieceGrams(p: CatProduct, weightPref?: string | null): number | null {
  const r = weightPref ? p.weight_ranges.find((w) => w.id === weightPref) : null;
  return r ? Math.round((r.min_g + r.max_g) / 2) : p.typical_piece_g;
}
const gramsText = (g: number) => (g >= 1000 ? `${(g / 1000).toLocaleString('en-ZA', { maximumFractionDigits: 2 })} kg` : `${g} g`);

/** Same arithmetic as the server (shared/pricing.ts), for instant feedback while choosing. */
export function lineQuote(l: Line, p: CatProduct | undefined): { pricing: Pricing; cents: number | null; label: string } {
  if (!p) return { pricing: 'unpriced', cents: null, label: '' };
  const opt = l.sale_option ? p.sale_options.find((o) => o.id === l.sale_option) : null;
  const surcharge = p.options.reduce((t, g) => t + (g.options.find((o) => o.name === l.preparation[g.group])?.surcharge_pct ?? 0), 0);
  const unit = p.price_cents == null ? null : withSurcharge(p.price_cents, surcharge);
  const q = priceLine({ qty: l.qty, unitPriceCents: unit, priceUnit: p.price_unit, saleKind: opt?.kind ?? null, pieceGrams: opt ? opt.grams : pieceGrams(p, l.weight_pref) });
  const range = l.weight_pref ? p.weight_ranges.find((w) => w.id === l.weight_pref) : null;
  const label = opt && opt.kind === 'piece' ? `${l.qty.count} × ${opt.label}` : opt && opt.kind === 'pack' && opt.grams ? `${l.qty.count} × ${gramsText(opt.grams)}` : `${formatQty(l.qty, p.piece_noun)}${range ? ` (${range.label} each)` : l.weight_pref === 'other' ? ' (special size)' : ''}`;
  return { ...q, label };
}

function priceText(pricing: Pricing | null, cents: number | null, p?: CatProduct | null, currency = 'ZAR'): string | null {
  if (pricing === 'exact' && cents != null) return formatMoney(cents, currency);
  if (pricing === 'estimate' && cents != null) return `≈ ${formatMoney(cents, currency)}`;
  if (pricing === 'by_weight' && p?.price_cents != null) return `${formatMoney(p.price_cents, currency)}/kg, priced when weighed`;
  return null;
}

/** True while someone is typing in a text box on a touch screen (the on-screen keyboard is up). */
function useTypingOnTouch() {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const coarse = window.matchMedia?.('(pointer: coarse)').matches;
    if (!coarse) return;
    const isText = (el: EventTarget | null) => el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'file', 'range'].includes(el.type));
    const on = (e: FocusEvent) => isText(e.target) && setTyping(true);
    const off = () => setTimeout(() => setTyping(isText(document.activeElement)), 50);
    document.addEventListener('focusin', on);
    document.addEventListener('focusout', off);
    return () => {
      document.removeEventListener('focusin', on);
      document.removeEventListener('focusout', off);
    };
  }, []);
  return typing;
}

export default function PublicOrder() {
  const online = useOnline();
  const qc = useQueryClient();
  const { data: info, error: infoErr } = useQuery({ queryKey: ['public-info'], queryFn: () => api.get<any>('/api/public/info') });
  const { data: cat } = useQuery({ queryKey: ['catalogue'], queryFn: () => api.get<{ products: CatProduct[] }>('/api/public/catalogue') });
  const [s, setS] = useState<State>(initial);
  const [adding, setAdding] = useState<{ p: CatProduct; line?: Line } | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  useTrackPage('order');
  // The first product added in a visit counts as "started an order"
  useEffect(() => {
    if (!s.lines.length) return;
    try {
      if (sessionStorage.getItem('terram:started')) return;
      sessionStorage.setItem('terram:started', '1');
    } catch {
      /* ignore */
    }
    track('order', true);
  }, [s.lines.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const [cartOpen, setCartOpen] = useState(false);
  const [laterOpen, setLaterOpen] = useState(false);
  const [q, setQ] = useState('');
  const [cat_, setCat] = useState('All');
  const [done, setDone] = useState<{ number: number | null; message: string; url: string | null; email: string; returning: boolean; collection: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What's still missing on the step the customer tried to leave (shown beside the button, never a silent disabled button). */
  const [hint, setHint] = useState<string | null>(null);
  /** An order placed from this device in the last two days, so a customer who comes back to this page still sees that it went through. */
  const [recent] = useState(() => deviceOrders().find((o) => Date.now() - new Date(o.at).getTime() < 2 * 86400_000) ?? null);
  const termsRef = useRef<HTMLDivElement>(null);
  const doneHeading = useRef<HTMLHeadingElement>(null);
  const [notice, setNotice] = useState<ReactNode | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  /** An unfinished order saved on the server for this device (offered when this browser has nothing). */
  const [found, setFound] = useState<{ draft: State; saved_at: string } | null>(null);
  const draftChecked = useRef(false);
  const typing = useTypingOnTouch();
  const [touch] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches);
  const [searching, setSearching] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  // Focus inside the tap itself: phones only open the keyboard for a focus that comes straight from a tap
  const openSearch = () => {
    setSearching(true);
    searchInput.current?.focus({ preventScroll: true });
  };
  const closeSearch = () => {
    searchInput.current?.blur();
    setSearching(false);
  };
  useEffect(() => {
    try {
      if (!done) localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      /* ignore */
    }
  }, [s, done]);
  useEffect(() => {
    document.title = info ? `Order · ${info.business.name}` : 'Order';
  }, [info]);
  // Unfinished orders are also kept privately on the server for this device for 14 days, so a cleared
  // browser or an app that reloads doesn't lose them. Offered back, never applied without asking.
  useEffect(() => {
    if (draftChecked.current) return;
    draftChecked.current = true;
    if (hasProgress(s)) return;
    api.get<{ draft: State | null; saved_at?: string }>('/api/public/draft').then((r) => {
      if (r.draft && Array.isArray(r.draft.lines) && (r.draft.lines.length || r.draft.special)) setFound({ draft: r.draft, saved_at: r.saved_at ?? '' });
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (done || !hasProgress(s)) return;
    const t = setTimeout(() => {
      const { accepted: _a, ...keep } = s;
      api.put('/api/public/draft', { draft: { ...keep, invoice: s.invoice } }).catch(() => undefined);
    }, 1200);
    return () => clearTimeout(t);
  }, [s, done]);
  const startNew = () => {
    api.del('/api/public/draft').catch(() => undefined);
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
    setFound(null);
    setNotice(null);
    setQuote(null);
    setS(blankState());
  };
  useEffect(() => {
    window.scrollTo({ top: 0 });
    setHint(null);
  }, [s.step]);
  useEffect(() => {
    setHint(null);
  }, [s.name, s.phone, s.email, s.address, s.instructions, s.date]);
  // The confirmation is the most important screen: bring it into view (the page was scrolled to the bottom of a long review) and tell screen readers
  useEffect(() => {
    if (!done) return;
    window.scrollTo({ top: 0 });
    doneHeading.current?.focus({ preventScroll: true });
  }, [done]);
  const set = (p: Partial<State>) => setS((x) => ({ ...x, ...p }));
  const products = cat?.products ?? [];
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  /** Variations (e.g. Rib-Eye on the bone) appear inside their main product's card. */
  const variantsOf = useMemo(() => {
    const m = new Map<string, CatProduct[]>();
    for (const p of products) if (p.variant_of && byId.has(p.variant_of)) (m.get(p.variant_of) ?? m.set(p.variant_of, []).get(p.variant_of)!).push(p);
    return m;
  }, [products, byId]);
  // "Order now" on a product ad (or a shared link, /order?add=<product>) opens that product ready to add
  useEffect(() => {
    const want = searchParams.get('add');
    if (!want || !products.length) return;
    const p = byId.get(want);
    if (p) setAdding({ p: [p, ...(variantsOf.get(p.id) ?? [])].find((f) => !f.out_of_stock) ?? p });
    const next = new URLSearchParams(searchParams);
    next.delete('add');
    next.delete('opt');
    setSearchParams(next, { replace: true });
  }, [products.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const mains = products.filter((p) => !p.variant_of || !byId.has(p.variant_of));
  const cats = ['All', ...new Set(mains.map((p) => topLevel(p.category)))];

  // A saved basket from an earlier visit may hold something that has since run out: take it out and say so
  useEffect(() => {
    if (!cat) return;
    const gone = s.lines.filter((l) => {
      const p = byId.get(l.product_id);
      return !p || p.out_of_stock || (p.sale_options.length > 0 && !p.sale_options.some((o) => o.id === l.sale_option));
    });
    if (!gone.length) return;
    const names = [...new Set(gone.map((l) => byId.get(l.product_id)?.name).filter(Boolean))];
    setS((x) => ({ ...x, lines: x.lines.filter((l) => !gone.some((g) => g.key === l.key)) }));
    setNotice(`${names.length ? names.join(', ') : 'Something in your saved order'} ${names.length > 1 ? 'aren’t' : 'isn’t'} available as you chose it any more, so we took ${names.length > 1 ? 'them' : 'it'} out of your order.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cat]);

  // "Reorder" from a past order: load it as a new draft basket to review — nothing is sent automatically
  useEffect(() => {
    if (!cat) return;
    let draft: any = null;
    try {
      draft = JSON.parse(localStorage.getItem(REORDER_KEY) ?? 'null');
      localStorage.removeItem(REORDER_KEY);
    } catch {
      /* ignore */
    }
    if (!draft?.lines) return;
    const usable = draft.lines.filter((l: any) => !l.problem && byId.get(l.product_id));
    const lines: Line[] = usable.map((l: any) => ({ key: newKey(), product_id: l.product_id, sale_option: l.sale_option, qty: l.qty, preparation: l.preparation ?? {}, special_instructions: l.special_instructions ?? '' }));
    const changed = usable.filter((l: any) => l.previous_unit_price_cents != null && l.current_unit_price_cents != null && l.previous_unit_price_cents !== l.current_unit_price_cents);
    const problems = draft.lines.filter((l: any) => l.problem).map((l: any) => l.problem as string);
    setS((x) => ({ ...x, step: 0, lines, client_ref: newKey(), accepted: false }));
    setNotice(
      <>
        <b>We’ve copied order #{draft.from_order} into a new order.</b> Check the quantities and today’s prices, then send it when you’re ready.
        {changed.length > 0 && <span className="mt-1 block">Price changes since then: {changed.map((l: any) => `${l.name} now ${formatMoney(l.current_unit_price_cents)}/${byId.get(l.product_id)?.price_unit ?? 'kg'} (was ${formatMoney(l.previous_unit_price_cents)})`).join('; ')}.</span>}
        {problems.length > 0 && <span className="mt-1 block">Not added: {problems.join(' ')}</span>}
      </>,
    );
    setCartOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cat]);

  // Search: every word must appear in the product's name, section, description, sizes or variations
  const words = q.toLowerCase().replace(/[^a-z0-9: ]+/g, ' ').split(' ').filter(Boolean);
  const matches = (p: CatProduct) => {
    if (!words.length) return true;
    const extra = [...(variantsOf.get(p.id) ?? []).map((v) => `${v.name} ${v.variant_label ?? ''}`), ...p.sale_options.map((o) => o.label), p.variant_label ?? ''].join(' ');
    const hay = `${p.name} ${p.category} ${p.description ?? ''} ${extra}`.toLowerCase().replace(/[^a-z0-9: ]+/g, ' ');
    return words.every((w) => hay.includes(w) || hay.replace(/ /g, '').includes(w));
  };
  const visible = mains.filter((p) => (words.length || cat_ === 'All' || topLevel(p.category) === cat_) && matches(p));
  const sections = [...new Set(visible.map((p) => p.category))];
  const local = s.lines.map((l) => lineQuote(l, byId.get(l.product_id)));
  const localTotal = local.reduce((t, l) => t + (l.cents ?? 0), 0);
  const localExact = local.length > 0 && local.every((l) => l.pricing === 'exact');

  const payload = () => ({
    customer: { name: s.name.trim(), phone: s.phone, email: s.email.trim() },
    items: s.lines.map((l) => ({ product_id: l.product_id, sale_option: l.sale_option ?? null, qty: l.qty, preparation: l.preparation, special_instructions: l.special_instructions || null, weight_pref: l.weight_pref ?? null })),
    fulfilment_type: info?.fulfilment?.customerChooses ? s.fulfilment : null,
    requested_date: s.date || null,
    delivery_address: !info?.fulfilment?.customerChooses || s.fulfilment === 'delivery' ? s.address : null,
    delivery_instructions: !info?.fulfilment?.customerChooses || s.fulfilment === 'delivery' ? s.instructions?.trim() || null : null,
    notes: s.notes || null,
    special_request: s.special?.trim() || null,
    invoice: s.invoice?.wanted
      ? { billing_name: s.invoice.billing_name, company: s.invoice.company || null, billing_email: s.invoice.billing_email, billing_address: s.invoice.billing_address || null, vat_number: s.invoice.vat_number || null, instructions: s.invoice.instructions || null }
      : null,
    marketing_consent: !!s.reminders,
    seen_total_cents: quote?.total.estimate_cents ?? null,
    client_ref: s.client_ref,
  });

  // On "Check & send", price the basket on the server with today's catalogue
  const priceCheck = useMutation({
    mutationFn: () => api.post<Quote>('/api/public/quote', { items: payload().items }),
    onSuccess: (r) => setQuote(r),
  });
  useEffect(() => {
    if (s.step === 3 && s.lines.length) priceCheck.mutate();
    else if (s.step !== 3) setQuote(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.step]);

  const submit = useMutation({
    mutationFn: () => api.post<{ order_number: number | null; message: string; order_url?: string; returning_customer?: boolean }>('/api/public/orders', payload()),
    onSuccess: (r) => {
      setDone({ number: r.order_number, message: r.message, url: r.order_url ?? null, email: s.email, returning: !!r.returning_customer, collection: !!info?.fulfilment?.customerChooses && s.fulfilment === 'collection' });
      if (r.order_number && r.order_url) rememberOrder({ number: r.order_number, url: r.order_url, at: new Date().toISOString() });
      try {
        localStorage.removeItem(KEY);
        localStorage.setItem(ME_KEY, JSON.stringify({ name: s.name, phone: s.phone, email: s.email, address: s.address || loadMe()?.address || '', instructions: s.instructions || loadMe()?.instructions || '' }));
      } catch {
        /* ignore */
      }
    },
    onError: (e) => {
      // Prices or availability changed since the page loaded: show the new quote, keep the basket
      const details = e instanceof ApiError ? (e.details as any) : null;
      if (details?.quote) {
        setQuote(details.quote);
        qc.invalidateQueries({ queryKey: ['catalogue'] });
      }
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Please try again. Your order is still here.');
    },
  });

  if (infoErr) return <Shell><p className="py-20 text-center text-ink-2">We can’t load the order form right now. Please try again in a moment.</p></Shell>;
  if (!info || !cat) return <Shell><div className="flex justify-center py-24"><Spinner className="size-6" /></div></Shell>;
  if (!info.form.enabled) return <Shell business={info.business}><Card className="mx-auto mt-10 max-w-md p-8 text-center"><h1 className="font-display text-2xl font-semibold">Online ordering is paused</h1><p className="mt-2 text-ink-2">Please contact us directly{info.business.phone ? ` on ${info.business.phone}` : ''}.</p></Card></Shell>;

  if (done)
    return (
      <Shell business={info.business}>
        <div className="mx-auto max-w-md animate-rise py-10 text-center">
          <span className="mx-auto flex size-16 items-center justify-center rounded-full bg-field text-white"><Check className="size-8 animate-pop" strokeWidth={3} /></span>
          <h1 ref={doneHeading} tabIndex={-1} className="mt-6 font-display text-3xl font-semibold outline-none">Order received</h1>
          {done.number && <p className="mt-1 text-[15px] text-ink-3">Reference #{done.number}</p>}
          <p className="mt-4 text-[16px] leading-relaxed text-ink-2">{done.message}</p>
          <ApproxNote className="mt-5 text-left" />
          <div className="mt-5 rounded-2xl bg-surface-2 p-4 text-left text-[14.5px] text-ink-2">
            <p><b className="text-ink">What happens next:</b> we check the products, quantities and availability, then confirm your order with an expected date.</p>
            <p className="mt-2">{info.form.leadTime}</p>
          </div>
          <div className="mt-3 rounded-2xl border border-line bg-surface p-4 text-left text-[14.5px] text-ink-2">
            {done.email && <p>{info.form.receivedEmail ? 'A copy is on its way to' : 'We’ll email you once we’ve confirmed your order, at'} <b className="break-all text-ink">{done.email}</b>. If you can’t find it, check your spam folder.</p>}
            {info.form.emailNote && <p className="mt-2">{info.form.emailNote}</p>}
            {info.form.deliveryDayNote && !done.collection && <p className="mt-2">{info.form.deliveryDayNote}</p>}
          </div>
          {done.url && (
            <Link to={done.url} className="mt-6 inline-flex h-12 items-center gap-2 rounded-xl bg-brand px-6 text-[16px] font-semibold text-brand-ink shadow-float">
              Track my order
            </Link>
          )}
          <div className="mt-8 space-y-3">
            {done.returning && <GoogleReviewCard url={info.business.googleReviewUrl} name={info.business.name} lead={`Thanks for coming back to ${info.business.name}!`} />}
            <CommunityCard note={info.content?.communityNote} phone={info.business.phone} name={info.business.name} reference={done.number} instagramUrl={info.business.instagramUrl} />
            <InstagramCard url={info.business.instagramUrl} name={info.business.name} />
            <DeviceOrders exclude={done.number} />
            <Link to={`/account${done.email ? `?email=${encodeURIComponent(done.email)}` : ''}`} className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-4 text-left hover:shadow-card">
              <span><span className="block font-semibold">See all your past orders</span><span className="block text-[13.5px] text-ink-2">{done.email ? 'We’ll email you a quick code to open them.' : 'Sign in with your email address.'} You can reorder from there too.</span></span>
              <ChevronRight className="size-4 shrink-0 text-ink-3" />
            </Link>
          </div>
          <div className="mt-3 rounded-2xl border border-line bg-surface p-4 text-left">
            <div className="font-semibold">Need to change something?</div>
            <p className="mt-1 text-[14px] text-ink-2">Message or call us with your reference number and we’ll update your order.</p>
            <div className="mt-3"><ChangeOrderButtons phone={info.business.phone} email={info.business.email} reference={done.number} name={s.name.split(' ')[0]} /></div>
          </div>
          <div className="mt-8 flex flex-wrap justify-center gap-2">
            <Button variant="ghost" onClick={() => { setDone(null); setS(blankState()); }}>Place another order</Button>
            <Link to="/" className="inline-flex h-11 items-center rounded-xl px-4 text-[15px] font-semibold text-ink-2 hover:bg-sunken">Back to home</Link>
          </div>
        </div>
      </Shell>
    );

  // Address-only mode (the family arranges collection/delivery) vs customers choosing
  const chooses: boolean = !!info.fulfilment.customerChooses;
  const allowedDays: number[] = !chooses ? [...new Set<number>([...info.fulfilment.collectionDays, ...info.fulfilment.deliveryDays])] : s.fulfilment === 'delivery' ? info.fulfilment.deliveryDays : info.fulfilment.collectionDays;
  const dates = Array.from({ length: 45 }, (_, i) => addDays(info.earliest_date, i)).filter((d) => allowedDays.includes(new Date(d + 'T00:00:00Z').getUTCDay())).slice(0, 12);
  const deliveryFee: number | null = info.delivery?.fee_cents ?? null;
  const isDelivery = !chooses || s.fulfilment === 'delivery';
  const feeForOrder: number | null = isDelivery ? deliveryFee : 0;
  const deliveryWording = 'We deliver within our regular local delivery area. Other locations can be arranged separately. We will contact you to confirm the delivery arrangements.';
  const terms: string[] = (info.form.terms ?? '').split('\n').map((t: string) => t.trim()).filter(Boolean);
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.email.trim());
  const phoneOk = !!validMobile(s.phone);
  const detailsOk = s.name.trim().length >= 2 && phoneOk && emailOk;
  const inv = s.invoice ?? BLANK_INVOICE;
  const invoiceOk = !inv.wanted || (inv.billing_name.trim().length >= 2 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inv.billing_email));
  const needsAddress = !chooses || s.fulfilment === 'delivery';
  const dateOk = !s.date || (s.date >= info.earliest_date && s.date <= addDays(info.today, 90) && allowedDays.includes(new Date(s.date + 'T00:00:00Z').getUTCDay()));
  const addressOk = s.address.trim().length >= 8;
  const whenOk = dateOk && addressOk && (!needsAddress || (s.instructions ?? '').trim().length >= 3);
  const detailBlockers = [s.name.trim().length < 2 && 'your full name', !phoneOk && 'a valid mobile number', !emailOk && 'your email address', !invoiceOk && 'the invoice details'].filter(Boolean) as string[];
  const whenBlockers = [!addressOk && (needsAddress ? 'your full delivery address' : 'your address'), needsAddress && (s.instructions ?? '').trim().length < 3 && 'delivery instructions', !dateOk && 'a valid preferred date (or choose “No preference”)'].filter(Boolean) as string[];
  const steps = ['Choose', 'Your details', chooses ? 'Collection or delivery' : 'Delivery', 'Check & send'];
  const quoteProblems = quote?.lines.filter((l) => !l.ok) ?? [];
  const productsTotal = quote?.total.estimate_cents ?? (local.length ? localTotal : null);
  const shownTotal = productsTotal != null ? productsTotal + (feeForOrder ?? 0) : null;
  const shownExact = quote ? quote.total.exact : localExact;
  const pricedOnWeight = quote ? quote.lines.some((l) => l.pricing === 'estimate' || l.pricing === 'by_weight') : local.some((l) => l.pricing === 'estimate' || l.pricing === 'by_weight');
  const cartCount = s.lines.length + (s.special?.trim() ? 1 : 0);
  const hideBar = typing && s.step === 0; // keyboard up while searching: give the search box and results the room

  const totalBlock = shownTotal != null && shownTotal > 0 && (
    <div className="space-y-1">
      {feeForOrder != null && feeForOrder > 0 && (
        <>
          <div className="flex items-baseline justify-between gap-3 text-[14.5px] text-ink-2"><span>Products</span><span className="tabular">{shownExact ? '' : '≈ '}{formatMoney(productsTotal ?? 0, info.currency)}</span></div>
          <div className="flex items-baseline justify-between gap-3 text-[14.5px] text-ink-2"><span>Delivery fee</span><span className="tabular">{formatMoney(feeForOrder, info.currency)}</span></div>
        </>
      )}
      <div className="flex items-baseline justify-between gap-3 text-[15px]">
        <span className="text-ink-2">{shownExact ? 'Total' : 'Estimated total'}</span>
        <span className="font-semibold tabular">{formatMoney(shownTotal, info.currency)}</span>
      </div>
      {isDelivery && feeForOrder == null && <p className="text-[13px] text-ink-3">We’ll confirm the delivery fee with you.</p>}
    </div>
  );
  const priceNote = (
    <p className="text-[12.5px] leading-relaxed text-ink-3">
      <b className="text-ink-2">{APPROX_TITLE}</b> and are finalised at final weighing. You only pay once your order is packed and the final amount is known. {info.form.packagingNote}
    </p>
  );

  return (
    <Shell business={info.business} cartCount={cartCount} onCart={() => setCartOpen(true)} barHidden={hideBar}>
      {!online && <div className="mb-4 flex items-center gap-2 rounded-xl bg-danger-soft px-4 py-3 text-[14px] text-danger-soft-ink"><WifiOff className="size-4" /> You’re offline. Your order is saved on this device — send it when you’re back online.</div>}
      <ol className="mb-6 flex gap-1.5" aria-label="Progress">
        {steps.map((t, i) => (
          <li key={t} className="flex-1" aria-current={i === s.step ? 'step' : undefined}>
            <div className={cx('h-1.5 rounded-full', i <= s.step ? 'bg-brand' : 'bg-line')} />
            <div className={cx('mt-1.5 hidden text-[12px] font-medium sm:block', i === s.step ? 'text-ink' : 'text-ink-3')}>{t}</div>
          </li>
        ))}
      </ol>

      {notice && (
        <div className="mb-5 flex items-start gap-3 rounded-xl bg-ochre-soft px-4 py-3 text-[14px] leading-relaxed text-ochre-soft-ink" role="status">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="shrink-0 rounded-lg p-1 hover:bg-black/5" aria-label="Dismiss"><X className="size-4" /></button>
        </div>
      )}

      {found && (
        <div className="mb-5 rounded-2xl border border-brand/30 bg-brand-soft p-4 text-[14.5px] text-brand-soft-ink" role="status">
          <b>You have an unfinished order</b> with {found.draft.lines.length} item{found.draft.lines.length === 1 ? '' : 's'}{found.saved_at ? `, saved ${dateTime(found.saved_at)}` : ''}.
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => { setS({ ...blankState(), ...found.draft, step: 0, accepted: false, invoice: { ...BLANK_INVOICE, ...(found.draft.invoice ?? {}) } }); setFound(null); }}>Continue that order</Button>
            <Button onClick={startNew}>Start a new order</Button>
          </div>
        </div>
      )}

      {recent && s.step === 0 && !hasProgress(s) && (
        <div className="mb-5 flex items-start gap-3 rounded-2xl border border-field/30 bg-field-soft p-4 text-[14.5px] text-field-soft-ink" role="status">
          <Check className="mt-0.5 size-5 shrink-0" />
          <div className="min-w-0 flex-1"><b>Your order #{recent.number} was received.</b> {info.form.receivedEmail ? 'We’ve emailed you a copy.' : 'We’ll email you once we’ve confirmed it.'} <Link to={recent.url} className="font-semibold underline">View my order</Link></div>
        </div>
      )}

      {s.step === 0 && <ShowcasePopup ad={info.showcase} surface="order" currency={info.currency} delayMs={2500} onOrder={(ad) => { const p = byId.get(ad.id); if (p) setAdding({ p: [p, ...(variantsOf.get(p.id) ?? [])].find((f) => !f.out_of_stock) ?? p }); }} />}

      {s.step === 0 && (
        <div className="animate-rise">
          <h1 className="font-display text-[30px] font-semibold leading-tight">What would you like?</h1>
          {hasProgress(s) && (
            <button type="button" onClick={() => { if (window.confirm('Clear this order and start again?')) startNew(); }} className="mt-1 text-[13.5px] font-medium text-ink-3 underline underline-offset-2 hover:text-ink">
              Clear and start a new order
            </button>
          )}
          <p className="mt-2 max-w-2xl text-[15.5px] text-ink-2">{info.form.intro}</p>
          <p className="mt-2 flex max-w-2xl items-start gap-2 text-[14px] text-ink-2"><CalendarClock className="mt-0.5 size-4 shrink-0 text-ink-3" />{info.form.leadTime}</p>
          <ApproxNote className="mt-4 max-w-2xl" />
          <ChangeOrderLink phone={info.business.phone} email={info.business.email} className="mt-3 text-[14px] font-medium text-brand underline-offset-2 hover:underline" />
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[14px]">
            <Link to="/account" className="font-medium text-brand underline-offset-2 hover:underline">See your past orders</Link>
            <Link to="/help" className="font-medium text-brand underline-offset-2 hover:underline">How ordering & payment work</Link>
          </div>

          {/* Search: on phones a full-screen panel pinned above the keyboard; on computers an inline box */}
          <div className="sticky top-0 z-20 -mx-5 mt-5 bg-bg/95 px-5 pb-2 pt-2 backdrop-blur sm:-mx-8 sm:px-8">
            {touch ? (
              <button
                type="button"
                onClick={openSearch}
                className="flex h-12 w-full items-center gap-2.5 rounded-[10px] border border-line-strong bg-surface px-3.5 text-left text-[16px] shadow-[inset_0_1px_1px_rgb(0_0_0/0.03)]"
                aria-label={q ? `Search products: ${q}` : 'Search products'}
              >
                <Search className="size-[18px] shrink-0 text-ink-3" aria-hidden />
                <span className={cx('min-w-0 flex-1 truncate', q ? 'text-ink' : 'text-ink-3')}>{q || 'Search — e.g. mince, rump, wors'}</span>
                {q && (
                  <span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); setQ(''); }} className="-mr-2 flex size-10 items-center justify-center rounded-lg text-ink-3" aria-label="Clear search"><X className="size-4" /></span>
                )}
              </button>
            ) : (
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
                <Input
                  type="search"
                  enterKeyHint="search"
                  autoComplete="off"
                  spellCheck={false}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
                  placeholder="Search — e.g. mince, rump, wors"
                  className="h-12 bg-surface pl-10 pr-11 text-[16px] text-ink [&::-webkit-search-cancel-button]:hidden"
                  aria-label="Search products"
                />
                {q && <button type="button" onClick={() => setQ('')} className="absolute right-1.5 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-lg text-ink-3 hover:bg-sunken" aria-label="Clear search"><X className="size-4" /></button>}
              </div>
            )}
            {!words.length ? (
              <div className="-mx-5 mt-2 flex gap-2 overflow-x-auto px-5 pb-1 scrollbar-none sm:-mx-8 sm:px-8">
                {cats.map((c) => (
                  <button key={c} onClick={() => setCat(c)} className={cx('h-10 shrink-0 rounded-full border px-4 text-[14px] font-medium', cat_ === c ? 'border-ink bg-ink text-bg' : 'border-line-strong bg-surface text-ink-2')}>{c}</button>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-[13.5px] text-ink-3" aria-live="polite">{visible.length ? `${visible.length} product${visible.length === 1 ? '' : 's'} match “${q.trim()}”` : `Nothing matches “${q.trim()}”`}</p>
            )}
          </div>

          {words.length > 0 && !visible.length && (
            <div className="mt-4 rounded-2xl bg-surface-2 p-4 text-[14.5px] text-ink-2">
              Nothing on our price list matches “{q.trim()}”. Check the spelling, <button className="font-semibold text-brand underline" onClick={() => setQ('')}>see everything</button>, or ask for it under <b>Special requests</b> below.
            </div>
          )}
          {sections.map((group) => (
            <section key={group} className="mt-6">
              <h2 className="mb-2.5 flex items-baseline gap-2 font-display text-[20px] font-bold">
                {subLevel(group) !== group && <span className="text-[15px] font-semibold text-ink-3">{topLevel(group)} ·</span>}
                {subLevel(group)}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {visible.filter((p) => p.category === group).map((p) => {
                  const family = [p, ...(variantsOf.get(p.id) ?? [])];
                  const inCart = s.lines.filter((l) => family.some((f) => f.id === l.product_id));
                  const available = family.filter((f) => !f.out_of_stock);
                  if (!available.length)
                    return (
                      <div key={p.id} className="flex items-start gap-3 rounded-2xl border border-dashed border-line-strong bg-surface-2 p-4" aria-disabled="true">
                        <div className="min-w-0 flex-1">
                          <div className="text-[16px] font-semibold text-ink-2">{p.name}</div>
                          {p.description && <div className="mt-0.5 text-[13.5px] text-ink-3">{p.description}</div>}
                          {p.price_cents != null && <div className="mt-1.5 text-[13px] text-ink-3">{formatMoney(p.price_cents, info.currency)}/{p.price_unit}</div>}
                          <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-ochre-soft px-2.5 py-1 text-[12.5px] font-semibold text-ochre-soft-ink">Out of stock</div>
                          <div className="mt-1.5 text-[13px] text-ink-3">{p.unavailable_reason || 'Not available to order right now. Check back soon, or ask us under Special requests.'}</div>
                        </div>
                      </div>
                    );
                  const first = available[0];
                  return (
                    <button key={p.id} onClick={() => setAdding({ p: first })} className={cx('flex items-start gap-3 rounded-2xl border bg-surface p-4 text-left shadow-card transition hover:shadow-float active:scale-[0.99]', inCart.length ? 'border-brand/50' : 'border-line')}>
                      {p.image && <img src={p.image} alt="" className="size-16 shrink-0 rounded-xl object-cover" />}
                      <div className="min-w-0 flex-1">
                        <div className="text-[16px] font-semibold">{p.name}</div>
                        {p.description && <div className="mt-0.5 line-clamp-2 text-[13.5px] text-ink-2">{p.description}</div>}
                        <div className="mt-1.5 text-[13px] text-ink-3">
                          {p.price_cents != null && <span className="font-medium text-ink-2">{formatMoney(p.price_cents, info.currency)}/{p.price_unit}</span>}
                          {p.price_cents != null && ' · '}
                          {p.sale_options.length ? p.sale_options.map((o) => o.label).join(', ') : p.weight_ranges?.length && (p.order_method === 'items_weighed' || p.order_method === 'items') ? `per ${p.piece_noun} · ${p.weight_ranges.map((w) => w.label).join(', ')}` : p.order_method === 'by_weight' || p.quantity_type === 'weight' ? 'by weight' : p.quantity_type === 'count' ? `per ${p.piece_noun}` : `by weight or per ${p.piece_noun}`}
                        </div>
                        {family.length > 1 && <div className="mt-1 text-[13px] text-ink-3">{family.filter((f) => !f.group_only).map((f) => f.variant_label ?? f.name).join(' or ')}</div>}
                        {inCart.length > 0 && <div className="mt-2 text-[13px] font-semibold text-brand">In your order: {inCart.map((l) => lineQuote(l, byId.get(l.product_id)).label).join(', ')}</div>}
                      </div>
                      <span className={cx('flex size-10 shrink-0 items-center justify-center rounded-xl', inCart.length ? 'bg-brand text-brand-ink' : 'bg-sunken text-ink-2')} aria-hidden>{inCart.length ? <Check className="size-4" /> : <Plus className="size-4" />}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
          {(cat_ === 'All' || words.length > 0) && (
            <section className="mt-9" id="special-requests">
              <h2 className="mb-1 font-display text-[20px] font-bold">Special requests</h2>
              <p className="mb-3 max-w-xl text-[14.5px] text-ink-2">Looking for something that isn’t on our price list, like venison or a specific cut? Tell us what you’d like and roughly how much. We’ll confirm availability and price with you before anything is prepared.</p>
              <Textarea rows={4} className="max-w-2xl" value={s.special ?? ''} onChange={(e) => set({ special: e.target.value })} maxLength={1500} placeholder="e.g. 2kg venison steaks, or a picanha roast of about 1.5kg" aria-label="Special requests" />
            </section>
          )}
          <p className="mt-8 flex max-w-2xl items-start gap-2 text-[13.5px] text-ink-3"><PackageCheck className="mt-0.5 size-4 shrink-0" />{info.form.packagingNote}</p>
        </div>
      )}

      {s.step === 1 && (
        <div className="mx-auto max-w-lg animate-rise pb-28">
          <h1 className="font-display text-[28px] font-semibold">Your details</h1>
          <p className="mt-1 text-ink-2">So we can confirm your order and let you know when it’s ready. We’ll remember these on this device for next time.</p>
          {loadMe() && (
            <button type="button" className="mt-2 text-[13.5px] font-medium text-brand underline-offset-2 hover:underline" onClick={() => { try { localStorage.removeItem(ME_KEY); } catch { /* ignore */ } set({ name: '', phone: '', email: '', address: '' }); }}>
              Not you? Clear these details
            </button>
          )}
          <div className="mt-6 space-y-4">
            <Field label="Full name"><Input big autoComplete="name" value={s.name} onChange={(e) => set({ name: e.target.value })} /></Field>
            <Field label="Mobile number" hint="We’ll call or WhatsApp you if we need to check anything." error={s.phone.replace(/\D/g, '').length >= 9 && !phoneOk ? 'Please enter a valid mobile number, e.g. 071 234 5678.' : undefined}>
              <Input big type="tel" inputMode="tel" autoComplete="tel" value={s.phone} onChange={(e) => set({ phone: e.target.value })} placeholder="e.g. 071 234 5678" />
            </Field>
            <Field label="Email address (needed)" hint={info.form.emailNote || 'For your order confirmation, payment details and updates.'} error={s.email && !emailOk ? 'Please enter a valid email address.' : undefined}>
              <Input big type="email" autoComplete="email" value={s.email} onChange={(e) => set({ email: e.target.value })} />
            </Field>

            <fieldset className="rounded-2xl border border-line bg-surface p-4">
              <legend className="px-1 text-[14.5px] font-semibold">Do you require an invoice?</legend>
              <div className="mt-1 grid gap-2 sm:grid-cols-2">
                {[false, true].map((v) => (
                  <label key={String(v)} className={cx('flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-3 text-[14.5px]', inv.wanted === v ? 'border-brand bg-brand-soft text-brand-soft-ink' : 'border-line-strong')}>
                    <input type="radio" name="invoice" checked={inv.wanted === v} onChange={() => set({ invoice: { ...inv, wanted: v, billing_email: v && !inv.billing_email ? s.email : inv.billing_email, billing_name: v && !inv.billing_name ? s.name : inv.billing_name } })} className="size-4 accent-[var(--brand)]" />
                    {v ? 'Yes, please provide an invoice' : 'No, thank you'}
                  </label>
                ))}
              </div>
              {inv.wanted && (
                <div className="mt-4 space-y-3">
                  <Field label="Name on the invoice"><Input value={inv.billing_name} onChange={(e) => set({ invoice: { ...inv, billing_name: e.target.value } })} autoComplete="name" /></Field>
                  <Field label="Company" optional><Input value={inv.company} onChange={(e) => set({ invoice: { ...inv, company: e.target.value } })} autoComplete="organization" /></Field>
                  <Field label="Email for the invoice" error={inv.billing_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inv.billing_email) ? 'That email address doesn’t look right.' : undefined}><Input type="email" value={inv.billing_email} onChange={(e) => set({ invoice: { ...inv, billing_email: e.target.value } })} /></Field>
                  <Field label="Billing address" optional><Textarea rows={2} value={inv.billing_address} onChange={(e) => set({ invoice: { ...inv, billing_address: e.target.value } })} /></Field>
                  <Field label="VAT number" optional hint="Only if your business needs it on the invoice."><Input value={inv.vat_number} onChange={(e) => set({ invoice: { ...inv, vat_number: e.target.value } })} /></Field>
                  <Field label="Anything else for the invoice?" optional><Input value={inv.instructions} onChange={(e) => set({ invoice: { ...inv, instructions: e.target.value } })} placeholder="e.g. purchase order number" /></Field>
                </div>
              )}
            </fieldset>

            {emailOk && (
              <label className="flex items-start gap-3 rounded-2xl border border-line bg-surface p-4 text-[14.5px]">
                <input type="checkbox" checked={!!s.reminders} onChange={(e) => set({ reminders: e.target.checked })} className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" />
                <span>Send me an occasional reminder when it’s time to stock up again. <span className="text-ink-3">Optional. You can stop them any time.</span></span>
              </label>
            )}
            <p className="text-[13px] text-ink-3">We only use your details for your orders and to contact you about them. <a href="/privacy" target="_blank" rel="noreferrer" className="font-medium text-brand underline underline-offset-2">Privacy notice</a></p>
          </div>
        </div>
      )}

      {s.step === 2 && (
        <div className="mx-auto max-w-lg animate-rise pb-28">
          {chooses ? (
            <>
              <h1 className="font-display text-[28px] font-semibold">Collection or delivery?</h1>
              <div className="mt-5">
                {info.fulfilment.deliveryEnabled ? (
                  <Segmented full size="lg" value={s.fulfilment} onChange={(v) => set({ fulfilment: v, date: '' })} options={[{ value: 'collection', label: <><Store className="size-4" />Collect</> }, { value: 'delivery', label: <><Truck className="size-4" />Delivery</> }]} />
                ) : (
                  <p className="text-ink-2">Orders are for collection from {info.fulfilment.collectionPlace ?? 'our shop'}.</p>
                )}
                <p className="mt-2 text-[13.5px] text-ink-3">{s.fulfilment === 'collection' ? [`Collect from ${info.fulfilment.collectionPlace ?? 'our shop'}${info.fulfilment.collectionAddress ? `, ${info.fulfilment.collectionAddress}` : ''}`, info.fulfilment.collectionHours && `Hours: ${info.fulfilment.collectionHours}`].filter(Boolean).join(' · ') : null}</p>
              </div>
            </>
          ) : (
            <>
              <h1 className="font-display text-[28px] font-semibold">Delivery</h1>
            </>
          )}
          {isDelivery && (
            <div className="mt-4 rounded-2xl border border-line bg-surface p-4 text-[14.5px]" id="delivery-info">
              <p className="text-ink-2">{deliveryWording}</p>
              {info.delivery?.area && <p className="mt-2 text-[13.5px] text-ink-3">{info.delivery.area}</p>}
              {info.form.deliveryDayNote && <p className="mt-2 rounded-xl bg-brand-soft px-3 py-2 text-[14px] font-medium text-brand-soft-ink">{info.form.deliveryDayNote}</p>}
              <p className="mt-3 font-semibold">{deliveryFee != null ? `Delivery fee: ${formatMoney(deliveryFee, info.currency)}` : 'We’ll confirm the delivery fee with you.'}</p>
            </div>
          )}
          <Field label={needsAddress ? 'Delivery address' : 'Your address'} hint={needsAddress ? 'Street address, estate or farm name and town.' : 'We ask for your address on every order, even when you collect. Street address, estate or farm name and town.'} className="mt-5" error={s.address.trim().length > 0 && s.address.trim().length < 8 ? 'Please enter your full address, including the area or town.' : undefined}>
            <Textarea rows={3} value={s.address} onChange={(e) => set({ address: e.target.value })} autoComplete="street-address" />
          </Field>
          {needsAddress && (
            <>
              <Field label="Delivery instructions" hint="Directions, gate code, or where to leave your order." className="mt-4">
                <Textarea rows={2} value={s.instructions ?? ''} onChange={(e) => set({ instructions: e.target.value })} maxLength={800} placeholder="e.g. Gate code 1234, second house on the left" />
              </Field>
            </>
          )}
          <div className="mt-6 flex gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2.5 text-[13.5px] text-ink-2"><CalendarClock className="mt-0.5 size-4 shrink-0 text-ink-3" /><span>{info.form.leadTime} We’ll confirm the expected date when we confirm your order.</span></div>
          <Field label="Preferred date" optional className="mt-5" hint="Tell us if you need it by a particular day, e.g. for an event.">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <button type="button" onClick={() => set({ date: '' })} className={cx('rounded-xl border px-3 py-3 text-left text-[14px] font-semibold transition', !s.date ? 'border-brand bg-brand text-brand-ink' : 'border-line-strong bg-surface hover:border-ink-3')}>No preference</button>
              {dates.map((d) => (
                <button type="button" key={d} onClick={() => set({ date: d })} className={cx('rounded-xl border px-3 py-3 text-left transition', s.date === d ? 'border-brand bg-brand text-brand-ink' : 'border-line-strong bg-surface hover:border-ink-3')}>
                  <div className="text-[14px] font-semibold">{friendlyDate(d, info.today)}</div>
                  {['Today', 'Tomorrow'].includes(friendlyDate(d, info.today)) && <div className="text-[12px] opacity-80">{longDate(d).split(' ').slice(0, 3).join(' ')}</div>}
                </button>
              ))}
            </div>
            <div className="mt-3">
              {!laterOpen && !(s.date && !dates.includes(s.date)) ? (
                <button type="button" onClick={() => setLaterOpen(true)} className="inline-flex items-center gap-1.5 text-[14.5px] font-semibold text-brand underline-offset-2 hover:underline">
                  <CalendarClock className="size-4" /> Pick a later date
                </button>
              ) : (
                <div className="rounded-xl border border-line bg-surface p-3">
                  <label htmlFor="later-date" className="text-[14px] font-medium">A later date (up to 3 months ahead)</label>
                  <Input id="later-date" type="date" className="mt-2 w-48" min={info.earliest_date} max={addDays(info.today, 90)} value={s.date && !dates.includes(s.date) ? s.date : ''} onChange={(e) => set({ date: e.target.value })} />
                  {s.date && !dates.includes(s.date) && !allowedDays.includes(new Date(s.date + 'T00:00:00Z').getUTCDay()) && (
                    <p className="mt-2 text-[13px] font-medium text-danger">We’re not {s.fulfilment === 'delivery' && chooses ? 'delivering' : 'open'} on that day of the week. Please choose another day.</p>
                  )}
                  {s.date && !dates.includes(s.date) && allowedDays.includes(new Date(s.date + 'T00:00:00Z').getUTCDay()) && <p className="mt-2 text-[13px] text-ink-2">{longDate(s.date)}</p>}
                </div>
              )}
            </div>
          </Field>
          <Field label="Anything we should know?" optional className="mt-5"><Textarea rows={2} value={s.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="e.g. it’s for a braai for 10 people" /></Field>
        </div>
      )}

      {s.step === 3 && (
        <div className="mx-auto max-w-lg animate-rise pb-28">
          <h1 className="font-display text-[28px] font-semibold">Check your order</h1>
          <ApproxNote className="mt-4" />
          {priceCheck.isPending && <p className="mt-2 flex items-center gap-2 text-[13.5px] text-ink-3"><Spinner className="size-4" />Checking today’s prices and availability…</p>}
          {quoteProblems.length > 0 && (
            <div className="mt-4 flex gap-3 rounded-xl bg-danger-soft px-4 py-3 text-[14px] text-danger-soft-ink" role="alert">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <div>Some items can’t be ordered as they are. Please remove or change them below.</div>
            </div>
          )}
          <Card className={cx('mt-5 divide-y divide-line', !s.lines.length && 'hidden')}>
            {s.lines.map((l, i) => {
              const p = byId.get(l.product_id);
              const ql = quote?.lines.find((x) => x.index === i);
              const lq = lineQuote(l, p);
              const prep = Object.values(l.preparation).filter((v) => !p?.options.some((g) => g.options.some((o) => o.name === v && o.is_default)));
              const price = ql ? (ql.ok ? priceText(ql.pricing, ql.cents, p, info.currency) : null) : priceText(lq.pricing, lq.cents, p, info.currency);
              return (
                <div key={l.key} className={cx('px-4 py-3', ql && !ql.ok && 'bg-danger-soft/40')}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-semibold">{lq.label} {p?.name ?? 'Unavailable product'}</div>
                      {(prep.length > 0 || l.special_instructions) && <div className="text-[13.5px] text-ink-2">{[prep.join(', '), l.special_instructions].filter(Boolean).join(' · ')}</div>}
                    </div>
                    {price && <div className="shrink-0 text-right text-[14px] font-semibold tabular">{price}</div>}
                  </div>
                  {ql && !ql.ok && (
                    <div className="mt-2 flex items-center justify-between gap-3 text-[13.5px] font-medium text-danger">
                      <span>{ql.problem}</span>
                      <button type="button" className="shrink-0 underline" onClick={() => { set({ lines: s.lines.filter((x) => x.key !== l.key) }); setQuote(null); setTimeout(() => priceCheck.mutate(), 0); }}>Remove</button>
                    </div>
                  )}
                </div>
              );
            })}
            <div className="space-y-2 px-4 py-3">
              {totalBlock}
              {priceNote}
            </div>
          </Card>
          {s.special?.trim() && (
            <Card className="mt-3 p-4 text-[14.5px]">
              <div className="text-[13.5px] font-semibold text-ink-3">Special request</div>
              <p className="mt-1 whitespace-pre-line">{s.special.trim()}</p>
              <p className="mt-2 text-[13px] text-ink-3">We’ll confirm availability and price with you.</p>
            </Card>
          )}
          <Card className="mt-3 space-y-1 p-4 text-[14.5px]">
            <div className="break-words"><b>{s.name}</b> · {validMobile(s.phone) ?? s.phone} · {s.email}</div>
            <div>{isDelivery ? `Delivery to ${s.address}` : 'Collection'}</div>
            {!isDelivery && <div className="text-ink-2">Your address: {s.address}</div>}
            {isDelivery && s.instructions?.trim() && <div className="text-ink-2">Instructions: {s.instructions.trim()}</div>}
            {isDelivery && <div className="text-ink-2">{deliveryFee != null ? `Delivery fee ${formatMoney(deliveryFee, info.currency)}` : 'Delivery fee to be confirmed'}</div>}
            <div className="text-ink-2">{s.date ? `Preferred date: ${longDate(s.date)}` : 'No preferred date'}</div>
            <div className="text-ink-2">Frozen · vacuum-packed</div>
            {isDelivery && <div className="text-[13.5px] text-ink-3">We will contact you to confirm the delivery arrangements.</div>}
            {s.notes && <div className="text-ink-2">“{s.notes}”</div>}
            {inv.wanted && <div className="flex items-center gap-1.5 text-ink-2"><Receipt className="size-4 text-ink-3" />Invoice to {inv.billing_name}{inv.company ? ` (${inv.company})` : ''}, {inv.billing_email}</div>}
            <button type="button" onClick={() => set({ step: 1 })} className="pt-1 text-[13.5px] font-medium text-brand underline-offset-2 hover:underline">Change details</button>
          </Card>
          <div className="mt-4 rounded-2xl bg-surface-2 p-4 text-[14px] text-ink-2">
            <p><b className="text-ink">What happens next:</b> we review your order and confirm it with an expected date. {info.form.leadTime}</p>
          </div>
          {terms.length > 0 && (
            <Card ref={termsRef} className={cx('mt-4 p-4', error && terms.length > 0 && !s.accepted && 'ring-2 ring-danger')}>
              <h2 className="text-[13.5px] font-semibold text-ink-3">Order terms</h2>
              <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[14px] text-ink-2">{terms.map((t) => <li key={t}>{t}</li>)}</ul>
              <label className="mt-4 flex items-start gap-3 text-[14.5px]">
                <input type="checkbox" checked={!!s.accepted} onChange={(e) => { set({ accepted: e.target.checked }); setError(null); }} className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" />
                <span>I confirm this order is correct. I understand that all amounts are approximate and are finalised at final weighing, and that my order is only confirmed once {info.business.name} accepts it.</span>
              </label>
            </Card>
          )}
        </div>
      )}

      {/* Sticky action bar (tucked away while the on-screen keyboard is up) */}
      <div className={cx('safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 backdrop-blur transition-transform duration-150', hideBar && 'pointer-events-none translate-y-full')} aria-hidden={hideBar || undefined}>
        {(error || hint) && (
          <div className="mx-auto max-w-5xl px-5 pt-3 sm:px-8">
            <p className={cx('rounded-xl px-3.5 py-2.5 text-[14px] leading-snug', error ? 'bg-danger-soft text-danger-soft-ink' : 'bg-ochre-soft text-ochre-soft-ink')} role="alert">{error ?? hint}</p>
          </div>
        )}
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-5 py-3 sm:px-8">
          {s.step > 0 && <Button size="lg" variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={() => { setError(null); set({ step: (s.step - 1) as State['step'] }); }}>Back</Button>}
          {s.step === 0 && (
            <div className="min-w-0 flex-1 text-[14px]">
              <div className="font-semibold">{s.lines.length ? `${s.lines.length} item${s.lines.length === 1 ? '' : 's'}${s.special?.trim() ? ' + special request' : ''}` : s.special?.trim() ? 'Special request' : 'Nothing chosen yet'}</div>
              {localTotal > 0 && <div className="text-ink-3">{localExact ? '' : '≈ '}{formatMoney(localTotal, info.currency)}</div>}
            </div>
          )}
          <div className={cx('flex', s.step > 0 && 'flex-1 justify-end')}>
            {s.step < 3 ? (
              s.step === 0 ? (
                <Button variant="primary" size="lg" icon={<ShoppingBag className="size-4" />} disabled={!cartCount} onClick={() => setCartOpen(true)}>View order</Button>
              ) : (
                <Button variant="primary" size="lg" onClick={() => {
                  const missing = s.step === 1 ? detailBlockers : whenBlockers;
                  if (missing.length) {
                    setHint(`Please add ${missing.join(', ')}.`);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                    return;
                  }
                  set({ step: (s.step + 1) as State['step'] });
                }}>Continue</Button>
              )
            ) : (
              <Button variant="primary" size="lg" loading={submit.isPending} onClick={() => {
                setError(null);
                if (!online) return setError('You’re offline. Your order is saved on this device. Send it when you’re back online.');
                if (priceCheck.isPending) return setError('One moment: we’re still checking today’s prices.');
                if (quoteProblems.length) return setError('Some items can’t be ordered as they are. Please remove or change the items marked in red above.');
                if (terms.length > 0 && !s.accepted) {
                  setError('Please tick the box to confirm your order is correct, then tap “Send order”.');
                  termsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  return;
                }
                submit.mutate();
              }}>Send order</Button>
            )}
          </div>
        </div>
      </div>

      {touch && s.step === 0 && (
        <SearchPanel
          open={searching}
          inputRef={searchInput}
          q={q}
          setQ={setQ}
          results={words.length ? visible : []}
          variantsOf={variantsOf}
          inCart={(p) => s.lines.some((l) => l.product_id === p.id || byId.get(l.product_id)?.variant_of === p.id)}
          currency={info.currency}
          categories={cats.filter((c) => c !== 'All')}
          onCategory={(c) => { setCat(c); setQ(''); closeSearch(); }}
          onPick={(p) => { closeSearch(); setAdding({ p: [p, ...(variantsOf.get(p.id) ?? [])].find((f) => !f.out_of_stock) ?? p }); }}
          onSpecial={() => { closeSearch(); setTimeout(() => document.getElementById('special-requests')?.scrollIntoView({ behavior: 'smooth' }), 50); }}
          onClose={closeSearch}
        />
      )}

      {adding && (
        <AddSheet
          family={[byId.get(adding.p.variant_of ?? '') ?? adding.p, ...(variantsOf.get(adding.p.variant_of ?? adding.p.id) ?? [])].filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i)}
          start={adding.p}
          line={adding.line}
          existing={adding.line ? [] : s.lines.filter((l) => l.product_id === adding.p.id)}
          currency={info.currency}
          onClose={() => setAdding(null)}
          onRemove={(key) => set({ lines: s.lines.filter((l) => l.key !== key) })}
          onAdd={(l) => {
            // Editing replaces the line in place; adding appends
            set({ lines: adding.line ? s.lines.map((x) => (x.key === adding.line!.key ? { ...l, key: x.key } : x)) : [...s.lines, l] });
            setAdding(null);
          }}
        />
      )}

      <Sheet
        open={cartOpen && !adding}
        onClose={() => setCartOpen(false)}
        title="Your order"
        subtitle={s.lines.length ? `${s.lines.length} item${s.lines.length === 1 ? '' : 's'}${localTotal > 0 ? ` · ${localExact ? '' : '≈ '}${formatMoney(localTotal, info.currency)}` : ''}` : undefined}
        footer={
          <div className="flex gap-2">
            <Button size="lg" variant="ghost" onClick={() => setCartOpen(false)}>Add more</Button>
            <Button size="lg" variant="primary" full disabled={!cartCount} onClick={() => { setCartOpen(false); set({ step: 1 }); }}>Checkout</Button>
          </div>
        }
      >
        {!cartCount ? (
          <p className="py-6 text-center text-ink-2">Nothing in your order yet.</p>
        ) : (
          <div className="space-y-2">
            {s.lines.map((l) => {
              const p = byId.get(l.product_id);
              if (!p) return null;
              const lq = lineQuote(l, p);
              const prep = Object.values(l.preparation).filter((v) => !p.options.some((g) => g.options.some((o) => o.name === v && o.is_default)));
              const price = priceText(lq.pricing, lq.cents, p, info.currency);
              return (
                <div key={l.key} className="flex items-center gap-3 rounded-2xl border border-line bg-surface p-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">{p.name}</div>
                    <div className="text-[13.5px] text-ink-2">{[lq.label, ...prep, l.special_instructions].filter(Boolean).join(' · ')}</div>
                    {price && <div className="text-[13px] text-ink-3">{price}</div>}
                  </div>
                  <button type="button" onClick={() => setAdding({ p, line: l })} className="flex size-11 items-center justify-center rounded-xl text-ink-2 hover:bg-sunken" aria-label={`Change ${p.name}`}><Pencil className="size-4" /></button>
                  <button type="button" onClick={() => set({ lines: s.lines.filter((x) => x.key !== l.key) })} className="flex size-11 items-center justify-center rounded-xl text-danger hover:bg-danger-soft" aria-label={`Remove ${p.name}`}><Trash2 className="size-4" /></button>
                </div>
              );
            })}
            {s.special?.trim() && (
              <div className="flex items-start gap-3 rounded-2xl border border-ochre/40 bg-ochre-soft p-3 text-ochre-soft-ink">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">Special request</div>
                  <div className="whitespace-pre-line text-[13.5px]">{s.special.trim()}</div>
                </div>
                <button type="button" onClick={() => set({ special: '' })} className="flex size-11 items-center justify-center rounded-xl hover:bg-white/40" aria-label="Remove special request"><Trash2 className="size-4" /></button>
              </div>
            )}
            <div className="space-y-2 pt-2">
              {localTotal > 0 && (
                <div className="flex items-baseline justify-between text-[15px]"><span className="text-ink-2">{localExact ? 'Total' : 'Estimated total'}</span><b className="tabular">{formatMoney(localTotal, info.currency)}</b></div>
              )}
              {priceNote}
            </div>
          </div>
        )}
      </Sheet>
    </Shell>
  );
}

function Stepper({ value, onChange, min = 1, max = 99, label }: { value: number; onChange: (n: number) => void; min?: number; max?: number; label: string }) {
  return (
    <div className="inline-flex items-center rounded-xl border border-line-strong bg-surface" role="group" aria-label={label}>
      <button type="button" className="flex size-12 items-center justify-center rounded-l-xl text-ink-2 hover:bg-sunken disabled:opacity-40" onClick={() => onChange(Math.max(min, value - 1))} disabled={value <= min} aria-label={`Fewer`}><Minus className="size-4" /></button>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Math.min(max, Math.max(min, Math.round(Number(e.target.value) || min))))}
        className="h-12 w-14 border-x border-line-strong bg-surface text-center text-[17px] font-semibold tabular [appearance:textfield] focus:outline-none [&::-webkit-inner-spin-button]:appearance-none"
        aria-label={label}
      />
      <button type="button" className="flex size-12 items-center justify-center rounded-r-xl text-ink-2 hover:bg-sunken disabled:opacity-40" onClick={() => onChange(Math.min(max, value + 1))} disabled={value >= max} aria-label={`More`}><Plus className="size-4" /></button>
    </div>
  );
}

/** The one thing nobody may miss before ordering: amounts are approximate until final weighing. */
function ApproxNote({ className }: { className?: string }) {
  return (
    <div className={cx('flex items-start gap-3 rounded-2xl border border-ochre/40 bg-ochre-soft px-4 py-3 text-[14px] leading-relaxed text-ochre-soft-ink', className)} role="note">
      <Scale className="mt-0.5 size-5 shrink-0" />
      <p><b>{APPROX_TITLE}.</b> {APPROX_NOTE}</p>
    </div>
  );
}

function AddSheet({ family: allFamily, start, line, existing, onAdd, onRemove, onClose, currency }: { family: CatProduct[]; start: CatProduct; line?: Line; existing: Line[]; onAdd: (l: Line) => void; onRemove: (key: string) => void; onClose: () => void; currency: string }) {
  // A heading-only parent (e.g. Brisket) isn't orderable itself: the customer picks one of its variations
  const family = allFamily.filter((f) => !(f.group_only && allFamily.length > 1));
  const firstChoice = family.find((f) => f.id === (line?.product_id ?? start.id) && !f.out_of_stock) ?? family.find((f) => !f.out_of_stock) ?? family[0] ?? start;
  const [pid, setPid] = useState(firstChoice.id);
  const p = family.find((f) => f.id === pid) ?? firstChoice;
  const defaults = (prod: CatProduct) => Object.fromEntries(prod.options.map((g) => [g.group, g.options.find((o) => o.is_default)?.name ?? g.options[0]?.name]).filter(([, v]) => v));
  const [qty, setQty] = useState<Qty | null>(line?.qty ?? null);
  const [option, setOption] = useState<string | null>(line?.sale_option ?? p.sale_options[0]?.id ?? null);
  const [count, setCount] = useState<number>(line?.qty.count ?? Math.max(1, p.min_qty ?? 1));
  const [weightPref, setWeightPref] = useState<string | null>(line?.weight_pref ?? null);
  const [prep, setPrep] = useState<Record<string, string>>(() => line?.preparation ?? defaults(p));
  const [note, setNote] = useState(line?.special_instructions ?? '');
  const firstPid = useRef(pid);
  useEffect(() => {
    // Only when the customer switches to another variation, not on opening
    if (pid === firstPid.current) return;
    firstPid.current = pid;
    setOption(p.sale_options[0]?.id ?? null);
    setPrep(defaults(p));
    setQty(null);
    setWeightPref(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pid]);
  const method = p.order_method;
  const usesOptions = p.sale_options.length > 0;
  const counted = !usesOptions && (method === 'items' || method === 'items_weighed');
  const ranges = counted ? p.weight_ranges : [];
  const opt = usesOptions ? p.sale_options.find((o) => o.id === option) ?? null : null;
  const finalQty: Qty | null = usesOptions
    ? opt ? (opt.kind === 'pack' ? { kind: 'portions', count, weight_g: opt.grams } : { kind: 'count', count, weight_g: null }) : null
    : counted ? { kind: 'count', count, weight_g: null } : qty;
  const draft: Line | null = finalQty && method !== 'custom' ? { key: line?.key ?? newKey(), product_id: p.id, sale_option: usesOptions ? option : null, qty: finalQty, preparation: prep, special_instructions: note.trim(), weight_pref: ranges.length ? weightPref : null } : null;
  const lq = draft ? lineQuote(draft, p) : null;
  const invalidPack = !usesOptions && !counted && !!p.pack_size && (!qty || (qty.count ?? 0) % p.pack_size !== 0);
  const needsRange = ranges.length > 0 && !weightPref;
  const needsNote = weightPref === 'other' && note.trim().length < 3;
  const priceLabel = lq ? priceText(lq.pricing, lq.cents, p, currency) : null;
  const perPiece = ranges.length && weightPref && weightPref !== 'other' ? pieceGrams(p, weightPref) : null;
  return (
    <Sheet
      open
      onClose={onClose}
      title={allFamily.length > 1 ? allFamily[0].name : p.name}
      subtitle={(allFamily.length > 1 ? allFamily[0].description : p.description) ?? undefined}
      footer={
        method === 'custom' ? (
          <Button size="lg" full onClick={() => { onClose(); setTimeout(() => document.getElementById('special-requests')?.scrollIntoView({ behavior: 'smooth' }), 50); }}>Ask for it under Special requests</Button>
        ) : (
          <Button variant="primary" size="lg" full disabled={!draft || invalidPack || needsRange || needsNote || p.out_of_stock} onClick={() => draft && onAdd(draft)} icon={<ShoppingBag className="size-4" />}>
            {line ? 'Update' : 'Add to order'}
            {priceLabel && lq?.pricing !== 'by_weight' ? ` · ${priceLabel}` : ''}
          </Button>
        )
      }
    >
      <div className="space-y-6">
        {existing.length > 0 && (
          <div className="space-y-2">
            {existing.map((l) => (
              <div key={l.key} className="flex items-center justify-between gap-2 rounded-xl bg-brand-soft px-3 py-2 text-[14px] text-brand-soft-ink">
                <span className="min-w-0">Already added: <b>{lineQuote(l, p).label}</b></span>
                <button onClick={() => onRemove(l.key)} className="flex size-10 shrink-0 items-center justify-center rounded-lg hover:bg-white/40" aria-label="Remove"><Trash2 className="size-4" /></button>
              </div>
            ))}
          </div>
        )}
        {family.length > 1 && (
          <Field label="Choose an option">
            <div className="grid gap-2 sm:grid-cols-2">
              {family.map((f) => (
                <button key={f.id} type="button" disabled={f.out_of_stock} onClick={() => setPid(f.id)} aria-pressed={pid === f.id} className={cx('min-h-12 rounded-xl border px-4 py-2 text-left text-[14.5px] font-medium disabled:opacity-50', pid === f.id ? 'border-brand bg-brand-soft text-brand-soft-ink' : 'border-line-strong bg-surface text-ink-2')}>
                  {f.variant_label ?? f.name}
                  {f.price_cents != null && <span className="block text-[12.5px] font-normal">{formatMoney(f.price_cents, currency)}/{f.price_unit}{f.out_of_stock ? ' · out of stock' : ''}</span>}
                  {f.variant_label && f.description && f.description !== allFamily[0]?.description && <span className="mt-0.5 block text-[12.5px] font-normal opacity-80">{f.description}</span>}
                </button>
              ))}
            </div>
          </Field>
        )}
        {method !== 'custom' && <p className="flex items-start gap-2 text-[13.5px] text-ochre"><Scale className="mt-0.5 size-4 shrink-0" />Approximate amount. Your final weight and price are set at final weighing.</p>}
        {method === 'custom' ? (
          <p className="rounded-xl bg-surface-2 px-4 py-3 text-[14.5px] text-ink-2">This is made to order. Tell us what you’d like under <b>Special requests</b> and we’ll confirm the details and price with you.</p>
        ) : usesOptions ? (
          <>
            <Field label={opt?.kind === 'pack' || p.sale_options.every((o) => o.kind === 'pack') ? 'Pack size' : 'Size'}>
              {p.sale_options.length === 1 && opt ? (
                <p className="text-[15px] font-semibold">{opt.label}{opt.price_cents != null ? <span className="font-normal text-ink-2"> · {priceText(opt.pricing, opt.price_cents, p, currency)}{opt.pricing === 'by_weight' ? '' : ' each'}</span> : null}</p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {p.sale_options.map((o) => {
                    const each = priceText(o.pricing, o.price_cents, p, currency);
                    return (
                      <button key={o.id} type="button" onClick={() => setOption(o.id)} aria-pressed={option === o.id} className={cx('rounded-xl border px-4 py-3 text-left', option === o.id ? 'border-brand bg-brand-soft text-brand-soft-ink' : 'border-line-strong bg-surface')}>
                        <div className="text-[15px] font-semibold">{o.label}</div>
                        {each && <div className="text-[13px] opacity-80">{o.pricing === 'by_weight' ? each : `${each} each`}</div>}
                      </button>
                    );
                  })}
                </div>
              )}
              {opt?.kind === 'piece' && <p className="mt-2 text-[13px] text-ink-3">Priced on the actual weight once cut{opt.grams ? `; about ${gramsText(opt.grams)} each` : ''}.</p>}
            </Field>
            <Field label={opt?.kind === 'pack' ? 'How many packets?' : 'How many?'}>
              <Stepper value={count} onChange={setCount} min={Math.max(1, p.min_qty ?? 1)} max={p.max_qty ?? 50} label="Quantity" />
              {opt?.kind === 'pack' && opt.grams && (
                <>
                  <p className="mt-2 text-[14px] font-medium text-ink" aria-live="polite">{count} × {gramsText(opt.grams)} packet{count === 1 ? '' : 's'} = {gramsText(count * opt.grams)} estimated total</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
                    <span>Quick pick:</span>
                    {[1000, 2000, 3000, 5000].filter((t) => t % opt.grams! === 0 && t / opt.grams! >= Math.max(1, p.min_qty ?? 1) && t / opt.grams! <= (p.max_qty ?? 50)).map((t) => (
                      <button key={t} type="button" onClick={() => setCount(t / opt.grams!)} className={cx('h-9 rounded-full border px-3 font-medium', count * opt.grams! === t ? 'border-brand bg-brand-soft text-brand-soft-ink' : 'border-line-strong bg-surface text-ink-2')}>{t / 1000} kg</button>
                    ))}
                  </div>
                </>
              )}
            </Field>
          </>
        ) : counted ? (
          <>
            <Field label={`How many ${p.piece_noun}s?`}>
              <Stepper value={count} onChange={setCount} min={Math.max(1, p.min_qty ?? 1)} max={p.max_qty ?? 50} label={`Number of ${p.piece_noun}s`} />
            </Field>
            {ranges.length > 0 && (
              <Field label={`Preferred weight per ${p.piece_noun}`} hint="A preference, not an exact weight: every cut is a little different, and you pay for the actual weight.">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label={`Preferred weight per ${p.piece_noun}`}>
                  {[...ranges.map((r) => ({ id: r.id, label: r.label })), { id: 'other', label: 'Other / special request' }].map((r) => (
                    <button key={r.id} type="button" role="radio" aria-checked={weightPref === r.id} onClick={() => setWeightPref(r.id)} className={cx('min-h-12 rounded-xl border px-3 py-2 text-left text-[14.5px] font-semibold', weightPref === r.id ? 'border-brand bg-brand-soft text-brand-soft-ink' : 'border-line-strong bg-surface text-ink-2')}>
                      {r.label}
                    </button>
                  ))}
                </div>
                {perPiece != null && <p className="mt-2 text-[14px] font-medium text-ink" aria-live="polite">{count} × about {gramsText(perPiece)} ≈ {gramsText(count * perPiece)} estimated total</p>}
                {weightPref === 'other' && <p className="mt-2 text-[13.5px] font-medium text-ink-2">Tell us the size you’d like in the note below.</p>}
              </Field>
            )}
            {!ranges.length && p.typical_piece_g && p.price_unit === 'kg' && <p className="text-[13px] text-ink-3">One {p.piece_noun} is about {gramsText(p.typical_piece_g)}; priced on its actual weight.</p>}
          </>
        ) : (
          <Field label="How much?">
            <QuantityInput value={qty} onChange={setQty} quantityType={method === 'by_weight' ? 'weight' : p.quantity_type} allowsPortions={method === 'by_weight' ? false : p.allows_portions} pieceNoun={p.piece_noun} packSize={p.pack_size ?? undefined} />
            {p.pack_size && (
              <p className={cx('mt-2 text-[13px]', qty && (qty.count ?? 0) % p.pack_size !== 0 ? 'font-medium text-danger' : 'text-ink-3')}>
                {qty && (qty.count ?? 0) % p.pack_size === 0 && (qty.count ?? 0) > 0 ? `${(qty.count ?? 0) / p.pack_size} × ${p.pack_size} ${p.piece_noun}s` : `Sold in lots of ${p.pack_size}: ${p.pack_size}, ${p.pack_size * 2}, ${p.pack_size * 3}…`}
              </p>
            )}
            {p.typical_piece_g && p.quantity_type !== 'weight' && method !== 'by_weight' && <p className="mt-2 text-[13px] text-ink-3">One {p.piece_noun} is about {gramsText(p.typical_piece_g)}.</p>}
          </Field>
        )}
        {method !== 'custom' && p.options.map((g) => (
          <Field key={g.group} label={g.group}>
            <div className="flex flex-wrap gap-2">
              {g.options.map((o) => (
                <button key={o.name} type="button" onClick={() => setPrep((x) => ({ ...x, [g.group]: o.name }))} aria-pressed={prep[g.group] === o.name} className={cx('min-h-11 rounded-xl border px-4 text-[14.5px] font-medium', prep[g.group] === o.name ? 'border-brand bg-brand-soft text-brand-soft-ink' : 'border-line-strong bg-surface text-ink-2')}>
                  {o.name}
                  {o.surcharge_pct > 0 && <span className="ml-1 text-[12.5px] font-semibold">+{o.surcharge_pct}%</span>}
                </button>
              ))}
            </div>
            {g.options.some((o) => o.surcharge_pct > 0 && prep[g.group] === o.name) && p.price_cents != null && (
              <p className="mt-2 text-[13px] text-ink-2">
                {formatMoney(withSurcharge(p.price_cents, g.options.find((o) => o.name === prep[g.group])!.surcharge_pct), currency)}/{p.price_unit} instead of {formatMoney(p.price_cents, currency)}/{p.price_unit}. Confirmed by the farm before it’s prepared.
              </p>
            )}
          </Field>
        ))}
        {priceLabel && <p className="rounded-xl bg-surface-2 px-3 py-2 text-[14px] text-ink-2">{lq?.pricing === 'exact' ? 'Price' : 'Estimated price'}: <b className="text-ink">{priceLabel}</b>{lq?.pricing !== 'exact' ? ' · final price on the actual weight' : ''}</p>}
        {method !== 'custom' && (
          <Field label={weightPref === 'other' ? 'What size would you like?' : 'Notes for this item'} optional={weightPref !== 'other'} error={needsNote && note.length > 0 ? 'Please tell us the size you’d like.' : undefined}>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={weightPref === 'other' ? 'e.g. about 700 g each, or 2 cm thick' : counted ? 'e.g. extra thick, 2 per pack' : 'Anything we should know'} />
          </Field>
        )}
      </div>
    </Sheet>
  );
}

function Shell({ children, business, cartCount, onCart, barHidden }: { children: ReactNode; business?: any; cartCount?: number; onCart?: () => void; barHidden?: boolean }) {
  void business;
  return (
    <div className="min-h-dvh bg-bg">
      <SiteHeader
        subtitle="Order form"
        right={!!cartCount && <button onClick={onCart} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-white/15 px-3.5 text-[13.5px] font-semibold" aria-label={`Your order: ${cartCount} item${cartCount === 1 ? '' : 's'}`}><ShoppingBag className="size-4" />{cartCount}</button>}
      />
      <main className="mx-auto max-w-5xl px-5 py-7 sm:px-8 sm:py-10">{children}</main>
      {!barHidden && <BackToTop className="bottom-[calc(96px+env(safe-area-inset-bottom))]" />}
      <SiteFooter extraBottom />
    </div>
  );
}

/** Where the visible part of the screen is (it shrinks and can shift when the phone keyboard opens). */
function useVisibleArea(active: boolean) {
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    if (!active) return;
    const vv = window.visualViewport;
    const update = () => setBox(vv ? { top: vv.offsetTop, height: vv.height } : { top: 0, height: window.innerHeight });
    update();
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    // Keep the page behind still while the panel is open
    const html = document.documentElement;
    const prev = html.style.overflow;
    html.style.overflow = 'hidden';
    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      html.style.overflow = prev;
    };
  }, [active]);
  return box;
}

/**
 * Phone search. The panel always covers exactly the part of the screen the keyboard leaves free,
 * with the search box at the bottom (right above the keyboard, where the thumb is) and the results
 * stacked above it, so what the customer types and what matches are always in view. It stays mounted (invisible) so a tap can focus it directly.
 */
function SearchPanel({ open, inputRef, q, setQ, results, variantsOf, inCart, currency, categories, onCategory, onPick, onSpecial, onClose }: {
  open: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  q: string;
  setQ: (v: string) => void;
  results: CatProduct[];
  variantsOf: Map<string, CatProduct[]>;
  inCart: (p: CatProduct) => boolean;
  currency: string;
  categories: string[];
  onCategory: (c: string) => void;
  onPick: (p: CatProduct) => void;
  onSpecial: () => void;
  onClose: () => void;
}) {
  const box = useVisibleArea(open);
  const listRef = useRef<HTMLDivElement>(null);
  // Results sit just above the search box (which is just above the keyboard): keep the best matches in view
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [q, results.length, open]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open, onClose]);
  return (
    <div
      className={cx('fixed inset-x-0 z-[60] flex flex-col bg-bg transition-opacity duration-100', open ? 'opacity-100' : 'pointer-events-none opacity-0')}
      style={{ top: open && box ? box.top : 0, height: open && box ? box.height : '100dvh' }}
      role="dialog"
      aria-modal={open || undefined}
      aria-hidden={!open || undefined}
      aria-label="Search products"
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" ref={listRef}>
        <div className="flex min-h-full flex-col justify-end">
        {!q.trim() ? (
          <div className="p-4">
            <p className="text-[14px] text-ink-3">Type what you’re looking for, or choose a section:</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {categories.map((c) => (
                <button key={c} type="button" tabIndex={open ? 0 : -1} onClick={() => onCategory(c)} className="h-10 rounded-full border border-line-strong bg-surface px-4 text-[14px] font-medium text-ink-2">{c}</button>
              ))}
            </div>
          </div>
        ) : results.length ? (
          <>
            <p className="px-4 pb-1 pt-3 text-[13px] text-ink-3" aria-live="polite">{results.length} product{results.length === 1 ? '' : 's'} match “{q.trim()}”</p>
            <ul className="divide-y divide-line">
              {results.map((p) => {
                const family = [p, ...(variantsOf.get(p.id) ?? [])];
                const out = family.every((f) => f.out_of_stock);
                return (
                  <li key={p.id}>
                    <button type="button" tabIndex={open ? 0 : -1} disabled={out} onClick={() => onPick(p)} className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-sunken disabled:opacity-60">
                      <div className="min-w-0 flex-1">
                        <div className="text-[16px] font-semibold">{p.name}</div>
                        <div className="truncate text-[13px] text-ink-3">
                          {out ? 'Out of stock' : [p.price_cents != null ? `${formatMoney(p.price_cents, currency)}/${p.price_unit}` : null, p.sale_options.length ? p.sale_options.map((o) => o.label).join(', ') : null, family.length > 1 ? family.map((f) => f.variant_label ?? f.name).join(' or ') : null].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      {!out && <span className={cx('flex size-10 shrink-0 items-center justify-center rounded-xl', inCart(p) ? 'bg-brand text-brand-ink' : 'bg-sunken text-ink-2')} aria-hidden>{inCart(p) ? <Check className="size-4" /> : <Plus className="size-4" />}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <div className="p-4 text-[14.5px] text-ink-2" aria-live="polite">
            Nothing on our price list matches “{q.trim()}”. Check the spelling, or{' '}
            <button type="button" tabIndex={open ? 0 : -1} onClick={onSpecial} className="font-semibold text-brand underline">ask for it as a special request</button>.
          </div>
        )}
      </div>
        </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-3 py-2.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            ref={inputRef}
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            tabIndex={open ? 0 : -1}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
            placeholder="Search — e.g. mince, rump, wors"
            className="h-12 w-full rounded-[10px] border border-brand bg-surface pl-10 pr-10 text-[16px] text-ink caret-[var(--brand)] outline-none ring-3 ring-brand/15 [&::-webkit-search-cancel-button]:hidden"
            aria-label="Search products"
          />
          {q && <button type="button" tabIndex={open ? 0 : -1} onClick={() => { setQ(''); inputRef.current?.focus(); }} className="absolute right-1 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-lg text-ink-3" aria-label="Clear search"><X className="size-4" /></button>}
        </div>
        <button type="button" tabIndex={open ? 0 : -1} onClick={onClose} className="h-12 shrink-0 rounded-xl px-3 text-[15px] font-semibold text-brand">Done</button>
      </div>
    </div>
  );
}
