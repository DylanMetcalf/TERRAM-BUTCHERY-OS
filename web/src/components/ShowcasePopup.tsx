import { Beef, ExternalLink, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatMoney } from '../lib/format';

/**
 * The standard "Product showcase" ad: a rounded pop-up in the farm's colours with a photo (or a branded
 * panel), a badge such as "Product of the week", a headline, a few words, the live price point and an
 * "Order now" button that opens that product on the order form. The farm only chooses the product, the
 * price point, the words, the photo and the dates (Settings → Product showcase).
 */
export interface Showcase {
  id: string;
  version: number;
  badge: string;
  headline: string;
  blurb: string;
  image: string | null;
  name: string;
  price: { cents: number | null; label: string } | null;
  option: string | null;
  ends: string | null;
  on_home: boolean;
  on_order: boolean;
}

const KEY = 'terram:showcase-seen';
const DAY = 86400_000;

export function ShowcaseAd({ ad, currency = 'ZAR', onClose, onOrder, preview }: { ad: Showcase; currency?: string; onClose: () => void; onOrder?: () => void; preview?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      prev?.focus?.();
    };
  }, [onClose]);
  const price = ad.price?.cents != null ? `${formatMoney(ad.price.cents, currency)}${ad.price.label ? ` · ${ad.price.label}` : ''}` : null;
  return (
    <div className={`fixed inset-0 z-[75] flex items-end justify-center bg-charcoal/60 p-4 backdrop-blur-[2px] sm:items-center print:hidden`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="showcase-title" className="relative max-h-[calc(100dvh-2rem)] w-full max-w-md animate-rise overflow-y-auto rounded-3xl bg-surface shadow-float outline-none">
        <button type="button" onClick={onClose} className="absolute right-3 top-3 z-10 flex size-10 items-center justify-center rounded-full bg-white/85 text-ink-2 shadow hover:bg-white hover:text-ink" aria-label="Close">
          <X className="size-5" />
        </button>
        <div className="relative aspect-[16/10] overflow-hidden rounded-t-3xl bg-brand text-brand-ink">
          {ad.image ? (
            <img src={ad.image} alt="" className="size-full object-cover" />
          ) : (
            <div className="flex size-full items-center justify-center bg-[radial-gradient(90%_120%_at_0%_100%,var(--brand-hover)_0%,transparent_70%)]"><span className="flex size-28 items-center justify-center rounded-full border border-brand-ink/25 bg-brand-ink/10"><Beef className="size-14" strokeWidth={1.5} aria-hidden /></span></div>
          )}
          <span className="absolute left-4 top-4 rounded-full bg-ochre px-3 py-1 text-[13px] font-bold text-white shadow">{ad.badge}</span>
        </div>
        <div className="space-y-3 px-6 pb-6 pt-5">
          <h2 id="showcase-title" className="font-display text-[26px] font-bold leading-tight text-ink">{ad.headline}</h2>
          {ad.blurb && <p className="whitespace-pre-line text-[15.5px] leading-relaxed text-ink-2">{ad.blurb}</p>}
          {price && <p className="inline-block rounded-xl bg-brand-soft px-3 py-1.5 text-[16px] font-bold text-brand-soft-ink">{price}</p>}
          {ad.ends && <p className="text-[13px] text-ink-3">Until {new Date(ad.ends + 'T12:00:00').toLocaleDateString('en-ZA', { day: 'numeric', month: 'long' })}</p>}
          {preview ? (
            <button type="button" onClick={onClose} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand text-[16px] font-semibold text-brand-ink">Order now (preview)</button>
          ) : onOrder ? (
            <button type="button" onClick={onOrder} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand text-[16px] font-semibold text-brand-ink transition hover:bg-brand-hover">Order now <ExternalLink className="size-4" /></button>
          ) : (
            <Link to={`/order?add=${ad.id}${ad.option ? `&opt=${encodeURIComponent(ad.option)}` : ''}`} onClick={onClose} className="flex h-12 w-full items-center justify-center rounded-xl bg-brand text-[16px] font-semibold text-brand-ink transition hover:bg-brand-hover">Order now</Link>
          )}
          <button type="button" onClick={onClose} className="h-11 w-full rounded-xl text-[15px] font-semibold text-ink-3 hover:bg-sunken hover:text-ink">Maybe later</button>
        </div>
      </div>
    </div>
  );
}

/** Shows the active showcase once a day per visitor (and again whenever the farm changes it). */
export function ShowcasePopup({ ad, surface, currency, delayMs = 3500, onOrder }: { ad: Showcase | null | undefined; surface: 'home' | 'order'; currency?: string; delayMs?: number; onOrder?: (ad: Showcase) => void }) {
  const [open, setOpen] = useState(false);
  const wanted = !!ad && (surface === 'home' ? ad.on_home : ad.on_order);
  const stamp = ad ? `${ad.id}:${ad.version}` : '';
  useEffect(() => {
    if (!wanted) return;
    try {
      const seen = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      if (seen.stamp === stamp && Date.now() - Number(seen.at) < DAY) return;
    } catch {
      /* private mode: just show it */
    }
    const t = setTimeout(() => setOpen(true), delayMs);
    return () => clearTimeout(t);
  }, [wanted, stamp, delayMs]);
  if (!open || !ad) return null;
  const close = () => {
    setOpen(false);
    try {
      localStorage.setItem(KEY, JSON.stringify({ stamp, at: Date.now() }));
    } catch {
      /* ignore */
    }
  };
  return <ShowcaseAd ad={ad} currency={currency} onClose={close} onOrder={onOrder ? () => { close(); onOrder(ad); } : undefined} />;
}
