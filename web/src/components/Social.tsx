import { Camera, ChevronRight, ExternalLink, MessageCircle, Recycle, Star, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { deviceOrders } from '../lib/customer';
import { normalisePhone } from '../../../shared/text';
import { dateTime } from '../lib/format';

/** Instagram's mark, drawn simply (brand icons aren't in the icon set). */
function InstagramMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="0.6" fill="currentColor" />
    </svg>
  );
}

export function InstagramCard({ url, name }: { url: string | null | undefined; name: string }) {
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="flex items-center gap-3 rounded-2xl border border-line bg-surface p-4 text-left transition hover:shadow-card">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-[linear-gradient(135deg,#f58529,#dd2a7b_50%,#8134af)] text-white"><InstagramMark className="size-6" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">Follow {name} on Instagram</span>
        <span className="block text-[13.5px] text-ink-2">Life on the farm, new stock and what’s coming next.</span>
      </span>
      <ExternalLink className="size-4 shrink-0 text-ink-3" />
    </a>
  );
}

/**
 * "Share the love": reuse our boxes for compost, and share photos (with the order, or while braaiing) over
 * WhatsApp, with a social handle if they'd like to be tagged. The text is the farm's own (Settings → About page).
 * The prefilled WhatsApp message carries the customer's own permission to share.
 */
export function CommunityCard({ note, phone, name, reference, instagramUrl }: { note: string | null | undefined; phone: string | null | undefined; name: string; reference?: number | null; instagramUrl?: string | null }) {
  const handle = instagramHandle(instagramUrl);
  if (!note) return null;
  const wa = (normalisePhone(phone) ?? '').replace(/\D/g, '');
  const text = `Hi ${name}! Here's a photo${reference ? ` from my order #${reference}` : ''}. I'm happy for you to share it on social media. My handle, if you'd like to tag me: @`;
  return (
    <div className="rounded-2xl border border-brand/25 bg-brand-soft p-4 text-left text-brand-soft-ink">
      <div className="flex items-center gap-2 font-semibold"><span className="flex size-9 items-center justify-center rounded-xl bg-brand text-brand-ink"><Recycle className="size-5" /></span>Share the love</div>
      <p className="mt-2 whitespace-pre-line text-[14.5px] leading-relaxed">{note}</p>
      {handle && instagramUrl && (
        <p className="mt-2 text-[14.5px] leading-relaxed">Tag <a href={instagramUrl} target="_blank" rel="noreferrer" className="font-semibold underline">@{handle}</a> in a post or story, or send us a DM on Instagram, and we’ll gladly repost it.</p>
      )}
      {wa.length >= 9 && (
        <a href={`https://wa.me/${wa}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" className="mt-3 inline-flex h-11 items-center gap-2 rounded-xl bg-brand px-4 text-[15px] font-semibold text-brand-ink transition hover:bg-brand-hover">
          <Camera className="size-4" /> Send us a photo on WhatsApp <MessageCircle className="size-4" />
        </a>
      )}
    </div>
  );
}

/** "https://www.instagram.com/terramfarm/" → "terramfarm" (null if the link isn't a profile link). */
export function instagramHandle(url: string | null | undefined): string | null {
  const m = (url ?? '').match(/instagram\.com\/([A-Za-z0-9._]{1,30})\/?(?:[?#].*)?$/);
  return m && !['p', 'reel', 'explore', 'stories'].includes(m[1].toLowerCase()) ? m[1] : null;
}

const POPUP_KEY = 'terram:social-popup';

/**
 * A friendly pop-up on the home page: follow us on Instagram, leave a Google review, share your photos and
 * tag us (or DM us) so the farm can repost. Rounded, in the brand colours, easy to close (button, Esc or a
 * tap outside), shown once every three weeks and never on order or payment pages.
 */
export function SocialPopup({ instagramUrl, reviewUrl, name }: { instagramUrl?: string | null; reviewUrl?: string | null; name: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const has = !!(instagramUrl || reviewUrl);
  useEffect(() => {
    if (!has) return;
    try {
      const t = Number(localStorage.getItem(POPUP_KEY) ?? 0);
      if (t && Date.now() - t < 21 * 86400_000) return;
    } catch {
      /* private mode: show it */
    }
    const timer = setTimeout(() => setOpen(true), 9000);
    return () => clearTimeout(timer);
  }, [has]);
  const close = () => {
    setOpen(false);
    try {
      localStorage.setItem(POPUP_KEY, String(Date.now()));
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      prev?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  const handle = instagramHandle(instagramUrl);
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-charcoal/60 p-4 backdrop-blur-[2px] sm:items-center print:hidden" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="social-popup-title" className="relative max-h-[calc(100dvh-2rem)] w-full max-w-md animate-rise overflow-y-auto rounded-3xl bg-surface shadow-float outline-none">
        <button type="button" onClick={close} className="absolute right-3 top-3 flex size-10 items-center justify-center rounded-full bg-white/80 text-ink-2 hover:bg-white hover:text-ink" aria-label="Close">
          <X className="size-5" />
        </button>
        <div className="rounded-t-3xl bg-brand-soft px-6 pb-5 pt-7 text-brand-soft-ink">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-[linear-gradient(135deg,#f58529,#dd2a7b_50%,#8134af)] text-white"><InstagramMark className="size-7" /></span>
          <h2 id="social-popup-title" className="mt-4 font-display text-[24px] font-bold leading-tight">{instagramUrl ? 'Do you follow us on Instagram?' : `Enjoyed ${name}?`}</h2>
          <p className="mt-2 text-[15px] leading-relaxed">{instagramUrl ? 'Come and see life on the farm, new stock and what’s coming next. Not following yet? Pop over and say hello.' : 'A quick Google review helps other families find a local farm they can trust.'}</p>
        </div>
        <div className="space-y-4 px-6 pb-6 pt-5">
          {instagramUrl && (
            <a href={instagramUrl} target="_blank" rel="noreferrer" onClick={close} className="flex h-12 items-center justify-center gap-2 rounded-xl bg-brand text-[16px] font-semibold text-brand-ink transition hover:bg-brand-hover">
              Follow us on Instagram <ExternalLink className="size-4" />
            </a>
          )}
          {instagramUrl && (
            <div className="rounded-2xl bg-surface-2 p-4 text-[14px] leading-relaxed text-ink-2">
              <div className="flex items-center gap-2 font-semibold text-ink"><Camera className="size-4" /> Share your photos with us</div>
              <p className="mt-1">Enjoying your order, or braaiing with it? Tag {handle ? <b>@{handle}</b> : 'us'} in a post or story, or send us a DM. We’ll gladly repost it on our page.</p>
            </div>
          )}
          {reviewUrl && (
            <a href={reviewUrl} target="_blank" rel="noreferrer" onClick={close} className="flex h-12 items-center justify-center gap-2 rounded-xl border-2 border-ochre/40 bg-ochre-soft/40 text-[15px] font-semibold text-ink transition hover:bg-ochre-soft">
              <span className="flex items-center gap-0.5 text-ochre" aria-hidden>{[0, 1, 2, 3, 4].map((i) => <Star key={i} className="size-3.5 fill-current" />)}</span> Leave a Google review
            </a>
          )}
          <button type="button" onClick={close} className="h-11 w-full rounded-xl text-[15px] font-semibold text-ink-3 hover:bg-sunken hover:text-ink">Maybe later</button>
        </div>
      </div>
    </div>
  );
}

/** Shown only to customers we know have had an order from us (decided by the server). */
export function GoogleReviewCard({ url, name, lead }: { url: string | null | undefined; name: string; lead?: string }) {
  if (!url) return null;
  return (
    <div className="rounded-2xl border-2 border-ochre/40 bg-ochre-soft/40 p-4 text-left">
      <div className="flex items-center gap-1 text-ochre" aria-hidden>{[0, 1, 2, 3, 4].map((i) => <Star key={i} className="size-5 fill-current" />)}</div>
      <div className="mt-2 font-semibold">{lead ?? `Enjoyed your last order from ${name}?`}</div>
      <p className="mt-1 text-[14px] text-ink-2">A quick Google review helps other families find a local farm they can trust. It takes less than a minute.</p>
      <a href={url} target="_blank" rel="noreferrer" className="mt-3 inline-flex h-11 items-center gap-2 rounded-xl bg-brand px-4 text-[15px] font-semibold text-brand-ink">
        Leave a Google review <ExternalLink className="size-4" />
      </a>
    </div>
  );
}

/** Orders placed from this phone or computer (their private links), newest first. */
export function DeviceOrders({ exclude, limit = 5 }: { exclude?: number | null; limit?: number }) {
  const list = deviceOrders().filter((o) => o.number !== exclude).slice(0, limit);
  if (!list.length) return null;
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface text-left">
      <div className="px-4 pb-1 pt-3 text-[13px] font-semibold text-ink-3">Orders from this device</div>
      <ul className="divide-y divide-line">
        {list.map((o) => (
          <li key={o.number}>
            <Link to={o.url} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-2">
              <span className="min-w-0 flex-1"><b>Order #{o.number}</b><span className="block text-[13px] text-ink-3">{dateTime(o.at)}</span></span>
              <ChevronRight className="size-4 text-ink-3" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

const BUBBLE_KEY = 'terram:review-bubble-hidden';

/** Google's "G", drawn simply (brand icons aren't in the icon set). */
function GoogleG({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.3a12 12 0 0 0 0 10.8l4-3.1z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z" />
    </svg>
  );
}

/**
 * A small, dismissible "Review us on Google" bubble for the website pages (bottom-left, so it never
 * covers the back-to-top button or an order form's action bar). Only shown when a review link is set
 * in Settings → Business; once closed it stays away for 30 days on that device.
 */
export function ReviewBubble({ url, name }: { url: string | null | undefined; name: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!url) return;
    let hidden = false;
    try {
      const t = Number(localStorage.getItem(BUBBLE_KEY) ?? 0);
      hidden = !!t && Date.now() - t < 30 * 86400_000;
    } catch {
      /* private mode: just show it */
    }
    if (hidden) return;
    const timer = setTimeout(() => setShow(true), 1200);
    return () => clearTimeout(timer);
  }, [url]);
  if (!url || !show) return null;
  const hide = () => {
    setShow(false);
    try {
      localStorage.setItem(BUBBLE_KEY, String(Date.now()));
    } catch {
      /* ignore */
    }
  };
  return (
    <div className="fixed bottom-[calc(1.5rem+env(safe-area-inset-bottom))] left-4 z-30 flex max-w-[calc(100vw-6rem)] animate-rise items-center rounded-full border border-line bg-surface shadow-float sm:left-6 print:hidden" role="complementary" aria-label="Google reviews">
      <a href={url} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-2.5 rounded-full py-2 pl-2.5 pr-1 transition hover:bg-surface-2">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white shadow-[inset_0_0_0_1px_rgb(0_0_0/0.06)]"><GoogleG className="size-5" /></span>
        <span className="min-w-0 leading-tight">
          <span className="flex items-center gap-0.5 text-ochre" aria-hidden>{[0, 1, 2, 3, 4].map((i) => <Star key={i} className="size-3 fill-current" />)}</span>
          <span className="block truncate text-[13.5px] font-semibold text-ink" title={`Review ${name} on Google`}>Review us on Google</span>
        </span>
      </a>
      <button type="button" onClick={hide} className="mr-1 flex size-9 shrink-0 items-center justify-center rounded-full text-ink-3 hover:bg-sunken hover:text-ink" aria-label="Hide the review invitation">
        <X className="size-4" />
      </button>
    </div>
  );
}
