import { FAQ_ORDER } from './Help';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Database, Download, FlaskConical, KeyRound, Link2, Plus, ShieldCheck } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ShowcaseAd } from '../components/ShowcasePopup';
import { Badge, Button, Callout, Card, cx, ErrorState, Field, Input, LoadingBlock, PageHeader, SectionTitle, Segmented, Select, Sheet, Switch, Textarea, useConfirm, useToast } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useCan, useMe } from '../lib/auth';
import { dateTime, timeAgo } from '../lib/format';
import { ROLES, ROLE_DESCRIPTION, ROLE_LABEL, type Role } from '../../../shared/permissions';
import { BrandKit } from '../components/BrandKit';
import QRCode from 'qrcode';
import { NotificationList } from '../components/OrderPlatform';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function Settings() {
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const tabs = [
    { value: 'business', label: 'Business' },
    { value: 'brand', label: 'Branding' },
    { value: 'orders', label: 'Orders & fulfilment' },
    { value: 'form', label: 'Customer form' },
    { value: 'payments', label: 'Payments & banking' },
    { value: 'help', label: 'FAQs' },
    { value: 'website', label: 'About page' },
    ...(can('system.health') ? [{ value: 'messages', label: 'Emails & reminders' }] : []),
    ...(can('settings.write') ? [{ value: 'showcase', label: 'Product showcase' }] : []),
    ...(can('settings.write') ? [{ value: 'blocked', label: 'Blocked customers' }] : []),
    { value: 'assistant', label: 'Assistant' },
    ...(can('users.manage') ? [{ value: 'team', label: 'Team' }] : []),
    ...(can('data.export') ? [{ value: 'data', label: 'Data & backup' }] : []),
    ...(can('settings.write') ? [{ value: 'test', label: 'Test mode' }] : []),
    { value: 'integrations', label: 'Integrations' },
    { value: 'audit', label: 'Audit log' },
  ];
  const tab = params.get('tab') ?? 'business';
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['settings'], queryFn: () => api.get<{ settings: any; environment: any }>('/api/admin/settings') });
  return (
    <div className="animate-rise">
      <PageHeader title="Settings" subtitle={can('settings.write') ? 'Changes apply to everyone and are recorded in the audit log.' : 'Only admins can change settings.'} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <nav className="-mx-4 flex gap-1 overflow-x-auto px-4 scrollbar-none lg:mx-0 lg:flex-col lg:px-0" aria-label="Settings sections">
          {tabs.map((t) => (
            <button key={t.value} onClick={() => setParams({ tab: t.value })} className={cx('shrink-0 rounded-xl px-3.5 py-2.5 text-left text-[14.5px] font-medium transition', tab === t.value ? 'bg-surface text-ink shadow-card' : 'text-ink-2 hover:bg-surface/60')}>
              {t.label}
            </button>
          ))}
        </nav>
        <div className="min-w-0">
          {error ? <ErrorState error={error} retry={refetch} /> : isLoading || !data ? <LoadingBlock /> : (
            <>
              {tab === 'business' && <Business s={data.settings} />}
              {tab === 'brand' && <BrandKit initial={{ logo: data.settings.brand.logo, icon192: data.settings.brand.icon192, icon512: data.settings.brand.icon512, primary: data.settings.brand.primary, showName: data.settings.brand.showName }} />}
              {tab === 'orders' && <OrdersSettings s={data.settings} />}
              {tab === 'form' && <FormSettings s={data.settings} env={data.environment} />}
              {tab === 'payments' && <PaymentsSettings s={data.settings} env={data.environment} />}
              {tab === 'help' && <HelpSettings s={data.settings} />}
              {tab === 'website' && <WebsiteSettings s={data.settings} />}
              {tab === 'messages' && <MessagesSettings s={data.settings} />}
              {tab === 'blocked' && <BlockedSettings s={data.settings} />}
              {tab === 'showcase' && <ShowcaseSettings s={data.settings} />}
              {tab === 'assistant' && <Assistant s={data.settings} env={data.environment} />}
              {tab === 'team' && <Team />}
              {tab === 'data' && <DataBackup />}
              {tab === 'test' && <TestMode />}
              {tab === 'integrations' && <Integrations env={data.environment} />}
              {tab === 'audit' && <Audit />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function useSave(section: string) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (v: any) => api.put(`/api/admin/settings/${section}`, v),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['me'] });
      toast({ tone: 'success', title: 'Settings saved' });
    },
    onError: (e) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'Could not save.' }),
  });
}

function Panel({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) {
  const can = useCan();
  return (
    <Card>
      <div className="border-b border-line px-5 py-4"><h2 className="font-display text-xl font-semibold">{title}</h2></div>
      <fieldset disabled={!can('settings.write')} className="min-w-0 space-y-5 p-5">{children}</fieldset>
      {footer && can('settings.write') && <div className="flex justify-end border-t border-line bg-surface-2 px-5 py-3">{footer}</div>}
    </Card>
  );
}

function Business({ s }: { s: any }) {
  const [v, setV] = useState(s.business);
  const save = useSave('business');
  return (
    <Panel title="Business details" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate(v)}>Save</Button>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Business name"><Input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
        <Field label="Tagline"><Input value={v.tagline} onChange={(e) => setV({ ...v, tagline: e.target.value })} /></Field>
        <Field label="Phone"><Input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></Field>
        <Field label="Email"><Input value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
      </div>
      <Field label="Address"><Textarea rows={2} value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Instagram profile link" optional hint="Shown to customers after they order, and in emails."><Input value={v.instagramUrl ?? ''} onChange={(e) => setV({ ...v, instagramUrl: e.target.value })} placeholder="https://www.instagram.com/…" /></Field>
        <Field label="Google review link" optional hint="Google Business Profile → “Ask for reviews” → copy the link. Shown on the home page (“Ordered from us? Leave us a review”), the thank-you page and to returning customers."><Input value={v.googleReviewUrl ?? ''} onChange={(e) => setV({ ...v, googleReviewUrl: e.target.value })} placeholder="https://g.page/r/…/review" /></Field>
        <Field label="Facebook page link" optional hint="Shown on the home page and in the footer. Leave empty to hide."><Input value={v.facebookUrl ?? ''} onChange={(e) => setV({ ...v, facebookUrl: e.target.value })} placeholder="https://www.facebook.com/…" /></Field>
      </div>
      <Field label="Public web address" hint="Used for every link in customer emails (order pages, payments). Must be the live https address, e.g. https://www.terramfarm.co.za."><Input value={v.siteUrl ?? ''} onChange={(e) => setV({ ...v, siteUrl: e.target.value })} placeholder="https://www.terramfarm.co.za" /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Time zone" hint="Decides what “today” and “Saturday” mean."><Input value={v.timezone} onChange={(e) => setV({ ...v, timezone: e.target.value })} /></Field>
        <Field label="Currency"><Select value={v.currency} onChange={(e) => setV({ ...v, currency: e.target.value })}><option value="ZAR">South African Rand (R)</option><option value="GBP">Pound (£)</option><option value="EUR">Euro (€)</option><option value="USD">Dollar ($)</option></Select></Field>
      </div>
    </Panel>
  );
}

function DayPicker({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {DAYS.map((d, i) => (
        <button type="button" key={d} onClick={() => onChange(value.includes(i) ? value.filter((x) => x !== i) : [...value, i].sort())} className={cx('h-10 w-12 rounded-xl border text-[14px] font-medium transition', value.includes(i) ? 'border-brand bg-brand text-brand-ink' : 'border-line-strong bg-surface text-ink-2')}>
          {d}
        </button>
      ))}
    </div>
  );
}

function OrdersSettings({ s }: { s: any }) {
  const [o, setO] = useState(s.orders);
  const [f, setF] = useState(s.fulfilment);
  const saveO = useSave('orders');
  const saveF = useSave('fulfilment');
  const [feeText, setFeeText] = useState(((s.fulfilment.flatDeliveryFeeCents ?? 15000) / 100).toFixed(2));
  return (
    <div className="space-y-6">
      <Panel title="Order rules" footer={<Button variant="primary" loading={saveO.isPending} onClick={() => saveO.mutate(o)}>Save</Button>}>
        <Field label="Lead time shown to customers" hint="On the order form and in emails."><Textarea rows={2} value={o.leadTimeText ?? ''} onChange={(e) => setO({ ...o, leadTimeText: e.target.value })} /></Field>
        <Switch checked={o.formOrdersRequireReview} onChange={(x) => setO({ ...o, formOrdersRequireReview: x })} label="Online orders need review" description="Customer form orders arrive as “To review” before they are confirmed." />
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Minimum notice (days)" hint="For the customer form."><Input type="number" min={0} value={o.leadTimeDays} onChange={(e) => setO({ ...o, leadTimeDays: Number(e.target.value) })} /></Field>
          <Field label="Duplicate window (hours)"><Input type="number" min={1} value={o.duplicateWindowHours} onChange={(e) => setO({ ...o, duplicateWindowHours: Number(e.target.value) })} /></Field>
          <Field label="Flag stalled after (hours)"><Input type="number" min={1} value={o.stalledHours} onChange={(e) => setO({ ...o, stalledHours: Number(e.target.value) })} /></Field>
        </div>
      </Panel>
      <Panel title="Collection & delivery" footer={<Button variant="primary" loading={saveF.isPending} onClick={() => saveF.mutate(f)}>Save</Button>}>
        <Field label="Collection days"><DayPicker value={f.collectionDays} onChange={(v) => setF({ ...f, collectionDays: v })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Customers collect from" hint="Finishes the sentence “Collect from …”, e.g. our shop."><Input value={f.collectionPlace} onChange={(e) => setF({ ...f, collectionPlace: e.target.value })} /></Field>
          <Field label="Collection hours"><Input value={f.collectionHours} onChange={(e) => setF({ ...f, collectionHours: e.target.value })} /></Field>
        </div>
        <Field label="Collection address" optional hint="Shown to customers who choose collection."><Input value={f.collectionAddress} onChange={(e) => setF({ ...f, collectionAddress: e.target.value })} /></Field>
        <Switch checked={!!f.customerChooses} onChange={(x) => setF({ ...f, customerChooses: x })} label="Customers choose collection or delivery" description="Off: the order form just asks for their address, and you contact them to arrange it. On: they pick collection or delivery themselves." />
        <Switch checked={f.deliveryEnabled} onChange={(x) => setF({ ...f, deliveryEnabled: x })} label="Offer delivery" />
        {f.deliveryEnabled && (
          <>
            <Field label="Delivery days"><DayPicker value={f.deliveryDays} onChange={(v) => setF({ ...f, deliveryDays: v })} /></Field>
            <Field label="Usual delivery days (shown to customers)" hint="e.g. we usually deliver Hoedspruit orders on a Monday or Tuesday, and will be in touch if that changes. Shown at checkout, in order emails and on the order page."><Textarea rows={2} value={f.deliveryDayNote ?? ''} onChange={(e) => setF({ ...f, deliveryDayNote: e.target.value })} /></Field>
            <Field label="Delivery note for customers" hint="Shown on the order form. You don’t have to mention the distance or price here."><Input value={f.deliveryNotes} onChange={(e) => setF({ ...f, deliveryNotes: e.target.value })} /></Field>
            <Field label="Delivery pricing">
              <Segmented value={f.deliveryPricing ?? 'flat'} onChange={(x) => setF({ ...f, deliveryPricing: x })} options={[{ value: 'flat', label: 'Flat fee per order' }, { value: 'per_km', label: 'Set per order by staff' }]} />
            </Field>
            {(f.deliveryPricing ?? 'flat') === 'flat' && (
              <Field label="Standard delivery fee (R)" hint="Added to every new standard delivery and shown at checkout. Changing it never changes orders already placed.">
                <Input inputMode="decimal" value={feeText} onChange={(e) => { setFeeText(e.target.value); const c = Math.round(Number(e.target.value.replace(',', '.')) * 100); if (Number.isFinite(c) && c >= 0) setF({ ...f, flatDeliveryFeeCents: c }); }} className="w-32" />
              </Field>
            )}
            <Field label="Delivery area (shown to customers)" hint="Say where you deliver. Never promise delivery outside your regular area: those are arranged separately."><Textarea rows={3} value={f.deliveryAreaText ?? ''} onChange={(e) => setF({ ...f, deliveryAreaText: e.target.value })} /></Field>
            <Field label="Delivery policy (shown to customers)"><Textarea rows={2} value={f.deliveryPolicyText ?? ''} onChange={(e) => setF({ ...f, deliveryPolicyText: e.target.value })} /></Field>
            <p className="text-[13px] text-ink-3">Outside the regular area, set a custom fee or mark the delivery as arranged separately on the order (Delivery fee → Change).</p>
          </>
        )}
      </Panel>
    </div>
  );
}

/** QR code + share buttons for the customer order form (print it on price lists, post it on WhatsApp). */
function OrderFormShare({ url }: { url: string }) {
  const [qr, setQr] = useState('');
  const toast = useToast();
  useEffect(() => {
    QRCode.toDataURL(url, { margin: 2, width: 1024, color: { dark: '#303030', light: '#ffffff' } }).then(setQr).catch(() => setQr(''));
  }, [url]);
  const message = `Order from Terram Farm here: ${url}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast({ tone: 'success', title: 'Link copied' });
    } catch {
      toast({ tone: 'error', title: 'Couldn’t copy — press and hold the link above instead.' });
    }
  };
  return (
    <div className="flex flex-col items-center gap-4 rounded-2xl border border-line bg-surface-2 p-4 sm:flex-row sm:items-start">
      {qr ? <img src={qr} alt="QR code for the order form" className="size-36 shrink-0 rounded-xl border border-line bg-white p-1" /> : <div className="size-36 shrink-0 rounded-xl bg-sunken" />}
      <div className="min-w-0 flex-1 space-y-3 text-center sm:text-left">
        <p className="text-[14px] text-ink-2">Customers scan this with their phone camera to open the order form. Print it on your price lists or at the farm, or send the link on WhatsApp.</p>
        <div className="flex flex-wrap justify-center gap-2 sm:justify-start">
          {qr && <a href={qr} download="terram-order-form-qr.png"><Button size="sm" icon={<Download className="size-4" />}>Download QR code</Button></a>}
          <Button size="sm" onClick={copy}>Copy link</Button>
          <a href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer"><Button size="sm">Share on WhatsApp</Button></a>
        </div>
      </div>
    </div>
  );
}

function FormSettings({ s, env }: { s: any; env: any }) {
  const [v, setV] = useState(s.customerForm);
  const [emails, setEmails] = useState<string>((s.customerForm.notifyEmails ?? []).join('\n'));
  const save = useSave('customerForm');
  const toast = useToast();
  const parsedEmails = emails.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  const test = useMutation({
    mutationFn: () => api.post<{ to: string[] }>('/api/admin/test-email', {}),
    onSuccess: (r) => toast({ tone: 'success', title: 'Test email sent', body: `Check ${r.to.join(' and ')} (and the spam folder).` }),
    onError: (e) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'Could not send.' }),
  });
  const url = `${window.location.origin}/order`;
  return (
    <Panel title="Customer order form" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate({ ...v, notifyEmails: parsedEmails })}>Save</Button>}>
      <Callout tone="slate" icon={<Link2 className="size-5" />} action={<a href="/order" target="_blank" rel="noreferrer"><Button size="sm">Open form</Button></a>}>
        Share this link with customers: <b className="break-all">{url}</b>
      </Callout>
      <OrderFormShare url={url} />
      <Switch checked={v.enabled} onChange={(x) => setV({ ...v, enabled: x })} label="Accept online orders" description="Turn off to pause the form (e.g. over holidays)." />
      <Switch checked={v.showPrices} onChange={(x) => setV({ ...v, showPrices: x })} label="Show prices" description="Shown as estimates — final price depends on weight." />
      <Field label="Welcome text"><Textarea rows={3} value={v.intro} onChange={(e) => setV({ ...v, intro: e.target.value })} /></Field>
      <Field label="Message after ordering" hint="Don’t promise the order is confirmed if you still review it."><Textarea rows={2} value={v.confirmationMessage} onChange={(e) => setV({ ...v, confirmationMessage: e.target.value })} /></Field>
      <Field label="Email and WhatsApp note" hint="Shown beside the email field, on the confirmation screen and in the order emails. Say that order updates come by email and delivery is arranged on WhatsApp."><Textarea rows={3} value={v.emailNote ?? ''} onChange={(e) => setV({ ...v, emailNote: e.target.value })} /></Field>
      <Field label="Notice note" hint="Shown when customers choose a date."><Textarea rows={2} value={v.noticeNote ?? ''} onChange={(e) => setV({ ...v, noticeNote: e.target.value })} /></Field>
      <Field label="Order terms" hint="One per line. Customers tick to accept these before sending. Leave empty to skip."><Textarea rows={6} value={v.terms} onChange={(e) => setV({ ...v, terms: e.target.value })} /></Field>
      <Field label="Email every online order to" hint="One address per line. Each new order arrives with the items, date, contact details and a link to open it.">
        <Textarea rows={3} value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="name@example.com" />
      </Field>
      <Callout
        tone={env?.email_outbound ? 'field' : 'ochre'}
        action={env?.email_outbound && <Button size="sm" loading={test.isPending} onClick={() => test.mutate()}>Send test email</Button>}
      >
        {env?.email_outbound
          ? <>Email is set up. Orders are sent from <b>{env.email_from}</b> (server {env.email_server}). Save first, then send a test.</>
          : <>Email isn’t switched on yet. Add your mailbox’s SMTP details on the server (Render → Environment: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS). Orders still arrive in the app either way.</>}
      </Callout>
    </Panel>
  );
}

function Assistant({ s, env }: { s: any; env: any }) {
  const [v, setV] = useState(s.ai);
  const save = useSave('ai');
  return (
    <Panel title="Message assistant" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate(v)}>Save</Button>}>
      <Callout tone={env.ai_key ? 'field' : 'ochre'} icon={<KeyRound className="size-5" />}>
        {env.ai_key ? 'An assistant key is configured on the server.' : 'No assistant key is configured. Set ANTHROPIC_API_KEY on the server to enable it. Everything else keeps working with the rules engine.'}
      </Callout>
      <p className="text-[14px] text-ink-2">The rules engine reads clear messages instantly and for free. The assistant is only asked about messages the rules can’t fully understand — and its answers are always checked against your product list before anything is saved.</p>
      <Switch checked={v.enabled} onChange={(x) => setV({ ...v, enabled: x })} label="Use the assistant for messy messages" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Model"><Select value={v.model} onChange={(e) => setV({ ...v, model: e.target.value })}><option value="claude-opus-5">Claude Opus 5 (most accurate)</option><option value="claude-sonnet-5">Claude Sonnet 5 (balanced)</option><option value="claude-haiku-4-5">Claude Haiku 4.5 (fastest, cheapest)</option></Select></Field>
        <Field label="Effort" hint="Low is usually enough for order messages."><Segmented full value={v.effort} onChange={(x) => setV({ ...v, effort: x })} options={[{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]} /></Field>
      </div>
      <Field label="Suggest a new product name after this many matching corrections" hint="The learning loop never changes products without approval.">
        <Input type="number" min={1} max={20} value={v.learningThreshold} onChange={(e) => setV({ ...v, learningThreshold: Number(e.target.value) })} className="w-28" />
      </Field>
    </Panel>
  );
}

function Team() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const { ask, node } = useConfirm();
  const { data } = useQuery({ queryKey: ['users'], queryFn: () => api.get<{ users: any[] }>('/api/admin/users') });
  const { data: fam } = useQuery({ queryKey: ['family-code'], queryFn: () => api.get<{ set: boolean; people: number }>('/api/admin/family-code') });
  const { data: sessions } = useQuery({ queryKey: ['sessions'], queryFn: () => api.get<{ sessions: any[] }>('/api/admin/sessions') });
  const [editing, setEditing] = useState<any>(null);
  const [codeOpen, setCodeOpen] = useState(false);
  const [code, setCode] = useState('');
  const [form, setForm] = useState({ name: '', email: '', role: 'staff' as Role, password: '', active: true, family_login: true });
  useEffect(() => {
    if (editing) setForm({ name: editing.name ?? '', email: editing.email ?? '', role: editing.role ?? 'staff', password: '', active: editing.active !== 0, family_login: editing.id ? !!editing.family_login : true });
  }, [editing]);
  const err = (e: unknown) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'Could not save.' });
  const save = useMutation({
    mutationFn: () =>
      editing?.id
        ? api.patch(`/api/admin/users/${editing.id}`, { name: form.name, role: form.role, active: form.active, family_login: form.family_login, password: form.password || undefined })
        : api.post('/api/admin/users', { name: form.name, email: form.email || null, role: form.role, password: form.password || null, family_login: form.family_login }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['users'] });
      qc.invalidateQueries({ queryKey: ['family-code'] });
      toast({ tone: 'success', title: 'Saved' });
      setEditing(null);
    },
    onError: err,
  });
  const setFamily = useMutation({
    mutationFn: () => api.put('/api/admin/family-code', { code }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['family-code'] });
      toast({ tone: 'success', title: 'Family code saved', body: 'Share it with the family in person or by message.' });
      setCodeOpen(false);
      setCode('');
    },
    onError: err,
  });
  const signOutOthers = useMutation({
    mutationFn: () => api.post('/api/admin/sessions/sign-out-others'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sessions'] });
      toast({ tone: 'success', title: 'Every other device has been signed out' });
    },
    onError: err,
  });
  const device = (ua: string | null) => {
    const u = ua ?? '';
    const os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac OS X/.test(u) ? 'Mac' : 'Device';
    const br = /Edg\//.test(u) ? 'Edge' : /Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : /Firefox\//.test(u) ? 'Firefox' : '';
    return br ? `${os} · ${br}` : os;
  };
  return (
    <div className="space-y-6">
      {node}
      <Card className="p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-brand-soft text-brand"><KeyRound className="size-5" /></span>
          <div className="flex-1">
            <h2 className="font-display text-xl font-semibold">Family code</h2>
            <p className="mt-1 text-[14.5px] text-ink-2">
              One code for everyone. On a new phone or laptop, open Terram, type the code, tap your name — and that device stays signed in for months.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {fam?.set ? <Badge tone="field" dot>On · {fam.people} {fam.people === 1 ? 'person' : 'people'} can use it</Badge> : <Badge tone="ochre" dot>Not set yet</Badge>}
            </div>
          </div>
          <div className="flex gap-2">
            <Button variant={fam?.set ? 'secondary' : 'primary'} onClick={() => setCodeOpen(true)}>{fam?.set ? 'Change code' : 'Set a family code'}</Button>
            {fam?.set && <Button variant="ghost" onClick={async () => { if (await ask({ title: 'Turn off the family code?', body: 'Devices already signed in stay signed in. New devices will need email and password.', confirm: 'Turn off' })) api.del('/api/admin/family-code').then(() => qc.invalidateQueries({ queryKey: ['family-code'] })); }}>Turn off</Button>}
          </div>
        </div>
      </Card>

      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-display text-xl font-semibold">People</h2>
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing({})}>Add person</Button>
        </div>
        <Card className="divide-y divide-line">
          {data?.users.map((u) => (
            <button key={u.id} onClick={() => setEditing(u)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{u.name} {u.id === me.user!.id && <span className="text-ink-3">(you)</span>}</div>
                <div className="text-[13px] text-ink-3">{[u.email || null, u.family_login ? 'uses the family code' : null, u.last_login_at ? `last seen ${timeAgo(u.last_login_at)}` : 'not signed in yet'].filter(Boolean).join(' · ')}</div>
              </div>
              <Badge tone={u.role === 'admin' ? 'brand' : u.role === 'manager' ? 'slate' : 'neutral'}>{ROLE_LABEL[u.role as Role]}</Badge>
              {!u.active && <Badge tone="danger">Disabled</Badge>}
            </button>
          ))}
        </Card>
      </div>

      <Card className="p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-semibold">Signed-in devices · {sessions?.sessions.length ?? 0}</h2>
            <p className="text-[13.5px] text-ink-2">Lost a phone? Sign out every device except this one, then sign back in on the others.</p>
          </div>
          <Button variant="danger" loading={signOutOthers.isPending} onClick={async () => { if (await ask({ title: 'Sign out every other device?', body: 'Everyone will need the family code (or their password) again.', confirm: 'Sign out others', tone: 'danger' })) signOutOthers.mutate(); }}>Sign out other devices</Button>
        </div>
        <ul className="mt-4 divide-y divide-line text-[13.5px]">
          {sessions?.sessions.slice(0, 12).map((s, i) => (
            <li key={i} className="flex items-center justify-between gap-3 py-2">
              <span><b>{s.name}</b> · {device(s.user_agent)}{s.via === 'family' ? ' · family code' : ''}</span>
              <span className="text-ink-3">since {timeAgo(s.created_at)}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card className="p-4">
        <SectionTitle>What each role can do</SectionTitle>
        <ul className="space-y-1.5 text-[14px]">{ROLES.map((r) => <li key={r}><b>{ROLE_LABEL[r]}</b> — {ROLE_DESCRIPTION[r]}</li>)}</ul>
        <p className="mt-3 flex items-center gap-1.5 text-[12.5px] text-ink-3"><ShieldCheck className="size-3.5" /> Permissions are checked on the server for every action.</p>
      </Card>

      <Sheet open={codeOpen} onClose={() => setCodeOpen(false)} title={fam?.set ? 'Change the family code' : 'Set a family code'} footer={<Button variant="primary" size="lg" full disabled={code.trim().length < 6} loading={setFamily.isPending} onClick={() => setFamily.mutate()}>Save code</Button>}>
        <div className="space-y-4">
          <Field label="Family code" hint="At least 6 characters. A short phrase is easy to type and hard to guess — e.g. “red barn mince”. Capitals and spacing don’t matter.">
            <Input big value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </Field>
          <Callout tone="slate">The code isn’t shown again after saving, so write it down. Changing it doesn’t sign anyone out.</Callout>
        </div>
      </Sheet>

      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? editing.name : 'Add a person'} footer={<Button variant="primary" size="lg" full loading={save.isPending} disabled={!form.name.trim()} onClick={() => save.mutate()}>Save</Button>}>
        <div className="space-y-4">
          <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Mom" /></Field>
          <Switch checked={form.family_login} onChange={(x) => setForm({ ...form, family_login: x })} label="Can sign in with the family code" description="Their name appears after the code is typed on a new device." />
          <Field label="Role">
            <div className="space-y-2">
              {ROLES.map((r) => (
                <button key={r} type="button" onClick={() => setForm({ ...form, role: r })} className={cx('flex w-full items-start gap-3 rounded-xl border px-3.5 py-2.5 text-left', form.role === r ? 'border-brand bg-brand-soft' : 'border-line')}>
                  <span className={cx('mt-1 flex size-4 items-center justify-center rounded-full border-2', form.role === r ? 'border-brand bg-brand' : 'border-line-strong')}>{form.role === r && <Check className="size-2.5 text-white" strokeWidth={4} />}</span>
                  <span><span className="block font-medium">{ROLE_LABEL[r]}</span><span className="text-[13px] text-ink-2">{ROLE_DESCRIPTION[r]}</span></span>
                </button>
              ))}
            </div>
          </Field>
          {!editing?.id && <Field label="Email" optional hint="Only needed for signing in with a password."><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>}
          <Field label={editing?.id ? 'New password' : 'Password'} optional hint={form.family_login ? 'Optional when they use the family code.' : 'At least 8 characters.'}><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" /></Field>
          {editing?.id && <Switch checked={form.active} onChange={(x) => setForm({ ...form, active: x })} label="Can sign in" />}
        </div>
      </Sheet>
    </div>
  );
}

function DataBackup() {
  const exports = [
    ['orders', 'Orders'],
    ['items', 'Order items'],
    ['customers', 'Customers'],
    ['products', 'Products & aliases'],
    ['messages', 'Original messages'],
    ['audit', 'Audit log'],
  ];
  return (
    <div className="space-y-6">
      <Panel title="Your data">
        <p className="text-[14.5px] text-ink-2">Terram owns all of its data. Download it at any time in open formats.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {exports.map(([k, l]) => (
            <a key={k} href={`/api/admin/export/${k}.csv`} className="flex items-center justify-between rounded-xl border border-line px-4 py-3 hover:bg-surface-2">
              <span className="font-medium">{l}</span><span className="inline-flex items-center gap-1 text-[13px] text-ink-3"><Download className="size-3.5" />CSV</span>
            </a>
          ))}
        </div>
        <div className="flex flex-wrap gap-2 pt-2">
          <a href="/api/admin/export-all"><Button icon={<Download className="size-4" />}>Everything (JSON)</Button></a>
          <a href="/api/admin/backup"><Button variant="primary" icon={<Database className="size-4" />}>Download full backup</Button></a>
        </div>
      </Panel>
      <ServerBackups />
      <Card className="p-5 text-[14px] text-ink-2">
        <h3 className="font-semibold text-ink">Backups</h3>
        <p className="mt-1">The backup file is a complete copy of the database, taken safely while the system is running. To restore, stop the server and replace the database file with the backup (see the README). Automated nightly backups can be scheduled on the server with <code className="rounded bg-sunken px-1">npm run backup</code>.</p>
      </Card>
    </div>
  );
}

function ServerBackups() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data } = useQuery({ queryKey: ['backups'], queryFn: () => api.get<{ backups: { file: string; bytes: number; created_at: string }[] }>('/api/admin/backups') });
  const run = useMutation({
    mutationFn: () => api.post('/api/admin/backups'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['backups'] });
      toast({ tone: 'success', title: 'Backup saved on the server' });
    },
    onError: (e) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'Backup failed.' }),
  });
  const latest = data?.backups[0];
  return (
    <Card className="p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="font-semibold">Automatic nightly backups</h3>
          <p className="text-[14px] text-ink-2">{latest ? `Last one ${timeAgo(latest.created_at)} · ${data!.backups.length} kept on the server (newest 14).` : 'The first one runs after 2am tonight.'} Download a copy to your own computer every week too.</p>
        </div>
        <Button loading={run.isPending} onClick={() => run.mutate()}>Back up now</Button>
      </div>
    </Card>
  );
}

function TestMode() {
  const qc = useQueryClient();
  const toast = useToast();
  const { ask, node } = useConfirm();
  const { data } = useQuery({ queryKey: ['sample-data'], queryFn: () => api.get<any>('/api/admin/sample-data') });
  const run = useMutation({
    mutationFn: (action: 'load' | 'remove') => api.post<any>('/api/admin/sample-data', { action }),
    onSuccess: (_r, action) => {
      qc.invalidateQueries();
      toast({ tone: 'success', title: action === 'load' ? 'Sample data loaded' : 'Sample data removed' });
    },
    onError: (e) => toast({ tone: 'error', title: e instanceof ApiError ? e.message : 'Failed.' }),
  });
  return (
    <Panel title="Test mode">
      {node}
      <Callout tone="slate" icon={<FlaskConical className="size-5" />}>
        Load realistic sample customers and orders to try everything — WhatsApp imports, amendments, unknown products, cutting, packing and fulfilment. Sample records are marked and can be removed without touching real orders.
      </Callout>
      <div className="flex flex-wrap items-center gap-3">
        {data?.loaded ? (
          <>
            <Badge tone="ochre">Sample data loaded · {data.orders} orders</Badge>
            <Button variant="danger" loading={run.isPending} onClick={async () => { if (await ask({ title: 'Remove sample data?', body: 'Only sample customers and orders are removed.', confirm: 'Remove', tone: 'danger' })) run.mutate('remove'); }}>Remove sample data</Button>
          </>
        ) : (
          <Button variant="primary" loading={run.isPending} onClick={() => run.mutate('load')}>Load sample data</Button>
        )}
      </div>
      <p className="text-[13.5px] text-ink-3">Try a single WhatsApp message end-to-end in Intelligence → Try a message.</p>
    </Panel>
  );
}

function Integrations({ env }: { env: any }) {
  const origin = window.location.origin;
  const rows = [
    { name: 'WhatsApp Business (Cloud API)', ok: env.whatsapp && env.whatsapp_secret, detail: env.whatsapp ? `Webhook URL: ${origin}/api/integrations/whatsapp/webhook` : 'Not connected. Set WHATSAPP_VERIFY_TOKEN and WHATSAPP_APP_SECRET on the server, then point the Meta webhook at the URL below.', url: `${origin}/api/integrations/whatsapp/webhook` },
    { name: 'Inbound email', ok: env.email_inbound, detail: env.email_inbound ? 'Forward order emails to your provider’s inbound webhook.' : 'Not connected. Set EMAIL_INBOUND_TOKEN on the server.', url: `${origin}/api/integrations/email/inbound` },
    { name: 'Customer order form', ok: true, detail: 'Live — orders flow straight into the order engine.', url: `${origin}/order` },
    { name: 'Accounting (Xero)', ok: false, detail: 'Payment status and accounting references are stored per order, ready for a future Xero connection.' },
    { name: 'Label printer & barcodes', ok: false, detail: 'Print layouts are ready; scanner support can be added later.' },
  ];
  return (
    <div className="space-y-3">
      {rows.map((r) => (
        <Card key={r.name} className="p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="font-semibold">{r.name}</span>
            <Badge tone={r.ok ? 'field' : 'neutral'} dot>{r.ok ? 'Connected' : 'Not connected'}</Badge>
          </div>
          <p className="mt-1 text-[13.5px] text-ink-2">{r.detail}</p>
          {r.url && <code className="mt-2 block break-all rounded-lg bg-sunken px-2.5 py-1.5 text-[12px] text-ink-2">{r.url}</code>}
        </Card>
      ))}
      <p className="text-[13px] text-ink-3">Every channel feeds the same order engine. Personal WhatsApp accounts are never scraped.</p>
    </div>
  );
}

function Audit() {
  const { data, isLoading } = useQuery({ queryKey: ['audit'], queryFn: () => api.get<{ entries: any[] }>('/api/admin/audit') });
  if (isLoading || !data) return <LoadingBlock />;
  return (
    <Card className="divide-y divide-line">
      {data.entries.map((e) => (
        <div key={e.id} className="flex items-start gap-3 px-4 py-2.5 text-[14px]">
          <span className="w-28 shrink-0 text-[12.5px] text-ink-3">{dateTime(e.created_at)}</span>
          <span className="w-28 shrink-0 truncate font-medium">{e.user_name ?? (e.actor_kind === 'customer' ? 'Customer' : 'System')}</span>
          <span className="min-w-0 flex-1">{e.summary ?? e.action}</span>
        </div>
      ))}
      {!data.entries.length && <p className="px-4 py-8 text-center text-ink-3">Nothing recorded yet.</p>}
    </Card>
  );
}

/** Banking details for EFT and the online payment switch. Nothing here is invented: blanks stay blank and EFT stays off until complete. */
function PaymentsSettings({ s, env }: { s: any; env: any }) {
  const can = useCan();
  const [v, setV] = useState(s.payments);
  const save = useSave('payments');
  const set = (k: string) => (e: any) => setV({ ...v, [k]: e.target.value });
  const required: [string, string][] = [['accountHolder', 'Account holder'], ['bankName', 'Bank'], ['accountNumber', 'Account number'], ['branchCode', 'Branch code']];
  const missing = required.filter(([k]) => !String(v[k] ?? '').trim()).map(([, l]) => l);
  const pf = env.payfast ?? {};
  return (
    <div className="space-y-6">
      <Panel title="How customers pay" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate(v)}>Save</Button>}>
        <p className="text-[13.5px] text-ink-2">After packing, staff do the final weighing and finalize the order, then send the payment request (email, or WhatsApp by hand). Customers pay by EFT on their secure payment page and upload proof or tell you they’ve paid; staff confirm once the money has reflected.</p>
        <Switch checked={!!v.requirePaymentBeforeRelease} onChange={(x) => setV({ ...v, requirePaymentBeforeRelease: x })} label="Release orders only once paid" description="An order can’t be marked ready for delivery or collection until its payment is confirmed." />
        {v.requirePaymentBeforeRelease && <p className="-mt-2 text-[13px] text-ink-3">Managers can still send an unpaid order out for an agreed exception: they confirm a warning and give a reason, which is recorded with their name. The payment status doesn’t change.</p>}
        <Field label="Remind us to follow up on payment after (days)" hint="A week after a payment request goes out with no payment, the order shows under “Payment reminders due” so you can tap “Remind for payment”. Nothing is sent automatically. 0 switches this off."><Input type="number" min={0} max={60} value={v.reminderDays ?? 7} onChange={(e) => setV({ ...v, reminderDays: Number(e.target.value) })} className="w-28" /></Field>
        <Field label="Payment links stay valid for (days)" hint="Links in payment emails. Customers can always reach the current one from their order page."><Input type="number" min={1} max={90} value={v.linkDays ?? 30} onChange={(e) => setV({ ...v, linkDays: Number(e.target.value) })} className="w-28" /></Field>
        <Switch checked={!!v.eftEnabled} onChange={(x) => setV({ ...v, eftEnabled: x })} label="Accept EFT (bank transfer)" description={missing.length ? `Needs: ${missing.join(', ')}.` : 'Customers see the banking details below on their order page and upload proof. Staff verify it against the bank.'} />
        {pf.configured && <Switch checked={!!v.onlineEnabled} onChange={(x) => setV({ ...v, onlineEnabled: x })} disabled={!pf.configured} label="Accept online payment (PayFast)" description={pf.configured ? `PayFast is set up on the server (${pf.mode === 'live' ? 'LIVE' : 'sandbox / test'}${pf.passphrase ? ', with passphrase' : ', no passphrase'}). Paid status comes only from PayFast’s server notice.` : 'Not available yet: the PayFast merchant details must be added to the server environment (PAYFAST_MERCHANT_ID, PAYFAST_MERCHANT_KEY, PAYFAST_PASSPHRASE, PAYFAST_MODE).'} />}
        <Field label="Payment guidance for customers" optional><Textarea rows={2} value={v.guidance ?? ''} onChange={set('guidance')} placeholder="e.g. Please pay before collection." /></Field>
      </Panel>
      <Panel title="Banking details for EFT" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate(v)}>Save</Button>}>
        {!can('settings.write') && <Callout tone="slate">Only an admin can see the full account number or change these details.</Callout>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Account holder"><Input value={v.accountHolder ?? ''} onChange={set('accountHolder')} autoComplete="off" /></Field>
          <Field label="Bank"><Input value={v.bankName ?? ''} onChange={set('bankName')} autoComplete="off" /></Field>
          <Field label="Account type" optional><Input value={v.accountType ?? ''} onChange={set('accountType')} placeholder="e.g. Cheque / Current" autoComplete="off" /></Field>
          <Field label="Account number"><Input value={v.accountNumber ?? ''} onChange={set('accountNumber')} inputMode="numeric" autoComplete="off" /></Field>
          <Field label="Branch code"><Input value={v.branchCode ?? ''} onChange={set('branchCode')} inputMode="numeric" autoComplete="off" /></Field>
          <Field label="SWIFT / BIC" optional hint="Only for payments from abroad."><Input value={v.swift ?? ''} onChange={set('swift')} autoComplete="off" /></Field>
        </div>
        <Field label="Payment reference instructions" hint="The order number is always given as the reference."><Input value={v.referenceInstructions ?? ''} onChange={set('referenceInstructions')} placeholder="Use your order number as the payment reference." /></Field>
        <Field label="Extra EFT instructions" optional><Textarea rows={2} value={v.eftInstructions ?? ''} onChange={set('eftInstructions')} /></Field>
        <Field label="Payment queries contact" optional><Input value={v.paymentContact ?? ''} onChange={set('paymentContact')} /></Field>
        <div className="rounded-xl border border-line bg-surface-2 p-4 text-[14px]">
          <div className="mb-2 text-[12.5px] font-semibold uppercase tracking-wide text-ink-3">What the customer sees</div>
          {missing.length ? <p className="text-ink-3">Fill in {missing.join(', ')} to preview.</p> : (
            <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1">
              {([['Account holder', v.accountHolder], ['Bank', v.bankName], ['Account type', v.accountType], ['Account number', v.accountNumber], ['Branch code', v.branchCode], ['SWIFT', v.swift], ['Reference', 'Order number, e.g. 1042']] as [string, string][]).filter(([, x]) => x).map(([k, x]) => (
                <div key={k} className="contents"><dt className="text-ink-3">{k}</dt><dd className="break-all font-semibold">{x}</dd></div>
              ))}
            </dl>
          )}
        </div>
      </Panel>
    </div>
  );
}

function MessagesSettings({ s }: { s: any }) {
  const [n, setN] = useState({ ...s.notifications, staffEmails: (s.notifications.staffEmails ?? []).join(', '), paymentReviewEmails: (s.notifications.paymentReviewEmails ?? []).join(', ') });
  const [r, setR] = useState(s.retention);
  const setAuto = (k: string, on: boolean) => setN({ ...n, autoKinds: on ? [...new Set([...n.autoKinds, k])] : n.autoKinds.filter((x: string) => x !== k) });
  const saveN = useSave('notifications');
  const saveR = useSave('retention');
  const [filter, setFilter] = useState<'problems' | 'all'>('problems');
  const { data } = useQuery({ queryKey: ['notifications', filter], queryFn: () => api.get<{ notifications: any[]; problems: number }>(`/api/notifications${filter === 'problems' ? '?status=problems' : ''}`) });
  return (
    <div className="space-y-6">
      <EmailAudit />
      <Panel title="Automatic emails to customers" footer={<Button variant="primary" loading={saveN.isPending} onClick={() => saveN.mutate({ autoKinds: n.autoKinds })}>Save</Button>}>
        <p className="text-[13.5px] text-ink-2">These are the only emails a customer can get without someone here choosing to send it. Everything else (final amount and payment link, packed, out for delivery and so on) is sent with <b>Notify customer</b> on the order: by email, WhatsApp, both, or not at all.</p>
        <Switch checked={n.autoKinds.includes('order_confirmed')} onChange={(x) => setAuto('order_confirmed', x)} label="Order confirmed" description="When you confirm an order." />
        <Switch checked={n.autoKinds.includes('order_received')} onChange={(x) => setAuto('order_received', x)} label="Order received" description="A copy as soon as they order on the website, before you confirm it. They always see “Order received” on screen." />
      </Panel>
      <Panel title="Staff emails" footer={<Button variant="primary" loading={saveN.isPending} onClick={() => saveN.mutate({ ...n, staffEmails: n.staffEmails.split(/[\s,;]+/).filter(Boolean), paymentReviewEmails: n.paymentReviewEmails.split(/[\s,;]+/).filter(Boolean) })}>Save</Button>}>
        <Field label="Who gets staff alerts" hint="New orders, proofs of payment, declined changes. Separate addresses with commas. If empty, the order-form notification addresses are used."><Input value={n.staffEmails} onChange={(e) => setN({ ...n, staffEmails: e.target.value })} placeholder="orders@terramfarm.co.za" /></Field>
        <Field label="Who checks the bank when a customer says they’ve paid" hint="Gets “Payment Verification Required” when a customer taps “Already paid?” or uploads proof. Separate addresses with commas. If empty, the staff alert addresses are used."><Input value={n.paymentReviewEmails} onChange={(e) => setN({ ...n, paymentReviewEmails: e.target.value })} placeholder="accounts@…" /></Field>
        <p className="text-[13px] text-ink-3">Invoice emails are only sent when someone chooses “Save and notify” or “Notify customer” on the order.</p>
      </Panel>
      <Panel title="Feedback" footer={<Button variant="primary" loading={saveR.isPending} onClick={() => saveR.mutate(r)}>Save</Button>}>
        <Switch checked={!!r.feedbackEnabled} onChange={(x) => setR({ ...r, feedbackEnabled: x })} label="Ask for feedback after completion" description="Optional for the customer, on their order page." />
      </Panel>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 className="font-display text-xl font-semibold">Message log</h2>
          <Segmented size="sm" value={filter} onChange={setFilter} options={[{ value: 'problems', label: 'Problems', count: data?.problems }, { value: 'all', label: 'All' }]} />
        </div>
        {data ? <NotificationList rows={data.notifications} canRetry /> : <LoadingBlock rows={3} />}
      </Card>
    </div>
  );
}

/** The FAQ page questions, grouped by topic. Plain text; placeholders are filled in from the settings. */
function HelpSettings({ s }: { s: any }) {
  const [faq, setFaq] = useState<{ q: string; a: string; category?: string }[]>(s.help?.faq ?? []);
  const save = useSave('help');
  const set = (i: number, k: 'q' | 'a' | 'category', v: string) => setFaq(faq.map((f, j) => (j === i ? { ...f, [k]: v } : f)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= faq.length) return;
    const next = [...faq];
    [next[i], next[j]] = [next[j], next[i]];
    setFaq(next);
  };
  return (
    <Panel title="Help & FAQ" footer={<Button variant="primary" loading={save.isPending} disabled={faq.some((f) => f.q.trim().length < 3 || f.a.trim().length < 3)} onClick={() => save.mutate({ faq })}>Save</Button>}>
      <p className="text-[13.5px] text-ink-2">Shown on <a href="/faq" target="_blank" rel="noreferrer" className="font-medium text-brand underline">/faq</a> (grouped by topic) and previewed on the home page. Only state what’s true for the farm. Write <code>{'{{leadTime}}'}</code>, <code>{'{{deliveryArea}}'}</code> or <code>{'{{deliveryFee}}'}</code> to insert those settings.</p>
      <datalist id="faq-categories">{FAQ_ORDER.map((c) => <option key={c} value={c} />)}</datalist>
      <div className="space-y-3">
        {faq.map((f, i) => (
          <Card key={i} className="space-y-2 p-3">
            <div className="flex items-center gap-2">
              <Input value={f.q} onChange={(e) => set(i, 'q', e.target.value)} placeholder="Question" className="font-semibold" aria-label={`Question ${i + 1}`} />
              <Button type="button" size="sm" variant="ghost" onClick={() => move(i, -1)} aria-label="Move up" disabled={i === 0}>↑</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => move(i, 1)} aria-label="Move down" disabled={i === faq.length - 1}>↓</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setFaq(faq.filter((_, j) => j !== i))} aria-label="Remove question">✕</Button>
            </div>
            <Input list="faq-categories" value={f.category ?? ''} onChange={(e) => set(i, 'category', e.target.value)} placeholder="Topic, e.g. Delivery" className="h-9 sm:w-72" aria-label={`Topic for question ${i + 1}`} />
            <Textarea rows={3} value={f.a} onChange={(e) => set(i, 'a', e.target.value)} placeholder="Answer" aria-label={`Answer ${i + 1}`} />
          </Card>
        ))}
      </div>
      <Button type="button" icon={<Plus className="size-4" />} onClick={() => setFaq([...faq, { q: '', a: '', category: 'Ordering' }])}>Add a question</Button>
    </Panel>
  );
}

/** The About Us page and home-page intro: the farm's own words. Avoid claims you can't back up. */
function WebsiteSettings({ s }: { s: any }) {
  const [c, setC] = useState<{ aboutIntro: string; aboutSections: { title: string; body: string }[]; communityNote?: string; announcement?: { enabled: boolean; title: string; body: string }; socialPopup?: boolean }>(s.content ?? { aboutIntro: '', aboutSections: [] });
  const save = useSave('content');
  return (
    <Panel title="About page" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate(c)}>Save</Button>}>
      <p className="text-[13.5px] text-ink-2">Shown on <a href="/about" target="_blank" rel="noreferrer" className="font-medium text-brand underline">/about</a>; the introduction also appears on the home page. Describe the beef and lamb as farm-raised; don’t add claims (like grass-fed) unless they are true and you can back them up.</p>
      <Field label="Introduction"><Textarea rows={3} value={c.aboutIntro} onChange={(e) => setC({ ...c, aboutIntro: e.target.value })} /></Field>
      <div className="space-y-3">
        {c.aboutSections.map((x, i) => (
          <Card key={i} className="space-y-2 p-3">
            <div className="flex gap-2">
              <Input value={x.title} onChange={(e) => setC({ ...c, aboutSections: c.aboutSections.map((y, j) => (j === i ? { ...y, title: e.target.value } : y)) })} placeholder="Heading" className="font-semibold" aria-label={`Heading ${i + 1}`} />
              <Button type="button" size="sm" variant="ghost" onClick={() => setC({ ...c, aboutSections: c.aboutSections.filter((_, j) => j !== i) })} aria-label="Remove section">✕</Button>
            </div>
            <Textarea rows={3} value={x.body} onChange={(e) => setC({ ...c, aboutSections: c.aboutSections.map((y, j) => (j === i ? { ...y, body: e.target.value } : y)) })} placeholder="Text" aria-label={`Text ${i + 1}`} />
          </Card>
        ))}
      </div>
      {c.aboutSections.length < 8 && <Button type="button" icon={<Plus className="size-4" />} onClick={() => setC({ ...c, aboutSections: [...c.aboutSections, { title: '', body: '' }] })}>Add a section</Button>}
      <Card className="space-y-3 p-3">
        <Switch checked={!!c.announcement?.enabled} onChange={(x) => setC({ ...c, announcement: { enabled: x, title: c.announcement?.title ?? '', body: c.announcement?.body ?? '' } })} label="Show a news banner on the home page" description="A short announcement at the very top, e.g. a new shop opening. It only shows while this is on and the headline is filled in." />
        <Field label="Headline"><Input value={c.announcement?.title ?? ''} maxLength={120} onChange={(e) => setC({ ...c, announcement: { enabled: !!c.announcement?.enabled, title: e.target.value, body: c.announcement?.body ?? '' } })} placeholder="e.g. We’re now open in …" /></Field>
        <Field label="Details" hint="Where, when and how to find you. Only say what is true."><Textarea rows={2} value={c.announcement?.body ?? ''} maxLength={600} onChange={(e) => setC({ ...c, announcement: { enabled: !!c.announcement?.enabled, title: c.announcement?.title ?? '', body: e.target.value } })} /></Field>
      </Card>
      <FestiveSetting s={s} />
      <Switch checked={c.socialPopup !== false} onChange={(x) => setC({ ...c, socialPopup: x })} label="Show the “follow us on Instagram” pop-up" description="A friendly, easy-to-close pop-up on the home page (once every three weeks per visitor) asking people to follow you, leave a Google review and share photos. Uses the Instagram and Google review links in Business settings." />
      <Field label="“Share the love” note" hint="Shown on the order confirmation, the customer’s order page, About and FAQs, with a button that opens WhatsApp so they can send photos. Leave empty to hide it."><Textarea rows={4} value={c.communityNote ?? ''} onChange={(e) => setC({ ...c, communityNote: e.target.value })} /></Field>
    </Panel>
  );
}

/** People who can't order or sign in on the website. Matches on any phone, email, business name or street address. */
type BlockRow = { id: string; label: string; phones: string[]; emails: string[]; businesses: string[]; addresses: string[]; note: string; added_at: string };
function BlockedSettings({ s }: { s: any }) {
  const [rows, setRows] = useState<BlockRow[]>(s.blocklist?.entries ?? []);
  const save = useSave('blocklist');
  const lines = (t: string) => t.split('\n').map((x) => x.trim()).filter(Boolean);
  const set = (i: number, p: Partial<BlockRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <Panel title="Blocked customers" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate({ entries: rows.filter((r) => r.label.trim()) })}>Save</Button>}>
      <p className="text-[13.5px] text-ink-2">Anyone matching an entry can’t place an order, get an order-history code or sign in on the website, however they type their details. A first name on its own is never enough. Existing orders stay as they are; staff can still add orders by hand. Remove an entry to lift the block.</p>
      <div className="space-y-3">
        {rows.map((r, i) => (
          <Card key={r.id} className="space-y-3 p-3">
            <div className="flex gap-2">
              <Input value={r.label} onChange={(e) => set(i, { label: e.target.value })} placeholder="Who (for your reference)" className="font-semibold" aria-label="Who" />
              <Button type="button" size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove this block">Remove</Button>
            </div>
            <Field label="Phone numbers" hint="One per line, written any way."><Textarea rows={2} value={r.phones.join('\n')} onChange={(e) => set(i, { phones: lines(e.target.value) })} /></Field>
            <Field label="Email addresses" hint="One per line."><Textarea rows={2} value={r.emails.join('\n')} onChange={(e) => set(i, { emails: lines(e.target.value) })} /></Field>
            <Field label="Business names" hint="Blocked if this appears in the name, invoice details or address."><Textarea rows={2} value={r.businesses.join('\n')} onChange={(e) => set(i, { businesses: lines(e.target.value) })} /></Field>
            <Field label="Street addresses" hint="e.g. 12 Main Road. Blocked if it appears in a delivery or billing address."><Textarea rows={2} value={r.addresses.join('\n')} onChange={(e) => set(i, { addresses: lines(e.target.value) })} /></Field>
            <Field label="Note"><Input value={r.note} onChange={(e) => set(i, { note: e.target.value })} /></Field>
          </Card>
        ))}
        {!rows.length && <p className="text-[14px] text-ink-3">No one is blocked.</p>}
      </div>
      <Button type="button" icon={<Plus className="size-4" />} onClick={() => setRows([...rows, { id: `blk_${Date.now().toString(36)}`, label: '', phones: [], emails: [], businesses: [], addresses: [], note: '', added_at: new Date().toISOString() }])}>Block someone</Button>
    </Panel>
  );
}

const KIND: Record<string, string> = { order_received: 'Order received', order_confirmed: 'Order confirmed', order_ready: 'Order ready', order_completed: 'Order complete', order_cancelled: 'Order cancelled', order_out_for_delivery: 'Out for delivery', order_cutting: 'Preparation started', reorder_reminder: 'Reorder reminder', payment_requested: 'Payment request', payment_reminder: 'Payment reminder', payment_verified: 'Payment received', invoice_ready: 'Invoice', timeframe_changed: 'Timeframe changed', signin_code: 'Sign-in code' };
/** "Why did a customer get this twice, or about an old order?": read-only, from the record of what was sent. */
function EmailAudit() {
  const { data } = useQuery({ queryKey: ['email-audit'], queryFn: () => api.get<any>('/api/admin/email-audit?days=60') });
  if (!data) return null;
  const k = (x: string) => KIND[x] ?? x;
  const when = (x: string) => new Date(x).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
  const clean = !data.repeats.length && !data.about_old_orders.length;
  return (
    <Panel title="Email check: repeats and old orders">
      <p className="text-[13.5px] text-ink-2">Looks back {data.days} days at customer emails. Orders older than {data.stale_after_days} days are never emailed automatically (e.g. when you tidy them up by marking them completed); {data.suppressed ? `${data.suppressed} such email${data.suppressed === 1 ? ' was' : 's were'} held back.` : 'none have needed holding back.'}</p>
      {clean && <p className="rounded-xl bg-field-soft px-3 py-2 text-[14px] text-field-soft-ink">No repeated emails and nothing sent about old orders in this period.</p>}
      {data.repeats.length > 0 && (
        <div>
          <div className="text-[13.5px] font-semibold">Sent more than once to the same person for the same order</div>
          <ul className="mt-1 divide-y divide-line rounded-xl border border-line text-[13.5px]">{data.repeats.map((r: any, i: number) => <li key={i} className="px-3 py-2"><b>#{r.order_number}</b> · {k(r.kind)} · {r.times}× to {r.recipient}<span className="block text-ink-3">{when(r.first_at)} → {when(r.last_at)}</span></li>)}</ul>
        </div>
      )}
      {data.about_old_orders.length > 0 && (
        <div>
          <div className="text-[13.5px] font-semibold">Sent about an order that was already old</div>
          <ul className="mt-1 divide-y divide-line rounded-xl border border-line text-[13.5px]">{data.about_old_orders.map((r: any, i: number) => <li key={i} className="px-3 py-2"><b>#{r.order_number}</b> · {k(r.kind)} to {r.recipient}<span className="block text-ink-3">Sent {when(r.at)}, order was {r.order_age_days} days old</span></li>)}</ul>
        </div>
      )}
      {data.by_kind.length > 0 && <p className="text-[12.5px] text-ink-3">Customer emails by type: {data.by_kind.map((b: any) => `${k(b.kind)} ${b.n}`).join(' · ')}</p>}
    </Panel>
  );
}

/** Resize a showcase photo in the browser (max 900px, JPEG) so the pop-up stays quick on phones. */
async function shrinkPhoto(file: File): Promise<string | null> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return null;
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 900 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.8);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

type ShowcaseForm = { enabled: boolean; product_id: string | null; sale_option: string | null; badge: string; headline: string; blurb: string; image: string | null; starts: string | null; ends: string | null; surfaces: { home: boolean; order: boolean } };

/** One product advertised as a pop-up on the website and the order page. Pick, write a line, set the dates: the template does the rest. */
function ShowcaseSettings({ s }: { s: any }) {
  const toast = useToast();
  const [v, setV] = useState<ShowcaseForm>({ enabled: false, product_id: null, sale_option: null, badge: 'Product of the week', headline: '', blurb: '', image: null, starts: null, ends: null, surfaces: { home: true, order: true }, ...(s.showcase ?? {}) });
  const [preview, setPreview] = useState(false);
  const save = useSave('showcase');
  const { data: prods } = useQuery({ queryKey: ['products'], queryFn: () => api.get<{ products: any[] }>('/api/products'), staleTime: 60_000 });
  const { data: cat } = useQuery({ queryKey: ['catalogue'], queryFn: () => api.get<{ products: any[] }>('/api/public/catalogue') });
  const list = (prods?.products ?? []).filter((p: any) => p.active && p.customer_visible && !p.group_only).sort((a: any, b: any) => a.customer_name.localeCompare(b.customer_name));
  const pub = cat?.products.find((p: any) => p.id === v.product_id);
  const option = pub?.sale_options?.find((o: any) => o.id === v.sale_option) ?? null;
  const price = option ? { cents: option.price_cents, label: option.label } : pub ? { cents: pub.price_cents, label: pub.price_unit === 'kg' ? 'per kg' : pub.price_unit === 'each' ? 'each' : '' } : null;
  const ad = v.product_id && pub ? { id: pub.id, version: 0, badge: v.badge || 'Featured', headline: v.headline || pub.name, blurb: v.blurb || pub.description || '', image: v.image || pub.image || null, name: pub.name, price, option: v.sale_option, ends: v.ends, on_home: true, on_order: true } : null;
  const set = (p: Partial<ShowcaseForm>) => setV({ ...v, ...p });
  return (
    <Panel title="Product showcase" footer={<div className="flex gap-2"><Button disabled={!ad} onClick={() => setPreview(true)}>Preview</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate(v)}>Save</Button></div>}>
      <p className="text-[13.5px] text-ink-2">Advertise one product as a rounded pop-up on the website home page and the order page. Choose the product and price point, write a headline, add a photo if you like and set the dates. The price always comes live from your product list, and the pop-up switches itself off after the end date. Visitors see it once a day.</p>
      <Switch checked={v.enabled} onChange={(x) => set({ enabled: x })} label="Show the showcase" description="Off until you switch it on. You can set it up and preview it first." />
      <Field label="Product">
        <Select value={v.product_id ?? ''} onChange={(e) => set({ product_id: e.target.value || null, sale_option: null })}>
          <option value="">Choose a product…</option>
          {list.map((p: any) => <option key={p.id} value={p.id}>{p.customer_name}</option>)}
        </Select>
      </Field>
      {pub && (
        <Field label="Price point" hint="Which pack or size the pop-up shows the price for.">
          <Select value={v.sale_option ?? ''} onChange={(e) => set({ sale_option: e.target.value || null })}>
            <option value="">{pub.price_unit === 'kg' ? 'Per kg' : pub.price_unit === 'each' ? 'Each' : 'Standard price'}</option>
            {(pub.sale_options ?? []).map((o: any) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </Select>
        </Field>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Badge" hint="e.g. Product of the week"><Input value={v.badge} maxLength={40} onChange={(e) => set({ badge: e.target.value })} /></Field>
        <Field label="Headline" hint="Leave empty to use the product name."><Input value={v.headline} maxLength={90} onChange={(e) => set({ headline: e.target.value })} /></Field>
      </div>
      <Field label="A few words" hint="What makes it special. Only say what is true."><Textarea rows={3} maxLength={400} value={v.blurb} onChange={(e) => set({ blurb: e.target.value })} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="First day" hint="Empty = starts straight away."><Input type="date" value={v.starts ?? ''} onChange={(e) => set({ starts: e.target.value || null })} /></Field>
        <Field label="Last day" hint="Empty = keeps showing until you switch it off."><Input type="date" value={v.ends ?? ''} onChange={(e) => set({ ends: e.target.value || null })} /></Field>
      </div>
      <Field label="Photo" hint="Optional. Uses the product's photo if you don't add one. Landscape works best.">
        <div className="flex items-center gap-3">
          {(v.image || pub?.image) ? <img src={v.image || pub?.image} alt="" className="h-20 w-32 rounded-xl object-cover" /> : <span className="flex h-20 w-32 items-center justify-center rounded-xl bg-sunken text-[12px] text-ink-3">No photo</span>}
          <label className="cursor-pointer rounded-xl border border-line-strong bg-surface px-3 py-2 text-[14px] font-semibold hover:bg-sunken">
            Choose photo
            <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; const d = await shrinkPhoto(f); if (d) set({ image: d }); else toast({ tone: 'error', title: 'Use a PNG, JPG or WebP photo.' }); }} />
          </label>
          {v.image && <Button size="sm" variant="ghost" onClick={() => set({ image: null })}>Remove</Button>}
        </div>
      </Field>
      <fieldset className="space-y-1">
        <legend className="text-[14px] font-semibold">Where it shows</legend>
        <Switch checked={v.surfaces.home} onChange={(x) => set({ surfaces: { ...v.surfaces, home: x } })} label="Website home page" />
        <Switch checked={v.surfaces.order} onChange={(x) => set({ surfaces: { ...v.surfaces, order: x } })} label="Order page" description="“Order now” opens the product, ready to add." />
      </fieldset>
      {preview && ad && <ShowcaseAd ad={ad as any} currency={s.business?.currency} preview onClose={() => setPreview(false)} />}
    </Panel>
  );
}

/** The festive look on the public pages. It ends by itself at the time you set. */
function FestiveSetting({ s }: { s: any }) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const local = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const [on, setOn] = useState<boolean>(!!s.festive?.enabled);
  const [until, setUntil] = useState(local(s.festive?.until ?? null));
  const save = useSave('festive');
  const mins = s.festive?.enabled && s.festive.until ? Math.floor((Date.parse(s.festive.until) - Date.now()) / 60_000) : 0;
  const time = mins >= 1440 ? `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
  return (
    <Card className="space-y-3 p-3">
      <Switch checked={on} onChange={setOn} label="Festive look" description="Lights and a greeting at the top of the website. It switches off by itself at the time below. Customers don’t see when it ends." />
      <p className="text-[13.5px] font-medium text-ink-2">{mins > 0 ? `On the website now, ends in ${time}` : 'Not showing on the website'}</p>
      <Field label="Ends"><Input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} className="max-w-64" /></Field>
      <Button type="button" size="sm" loading={save.isPending} disabled={on && !until} onClick={() => save.mutate({ enabled: on, until: until ? new Date(until).toISOString() : null })}>Save festive look</Button>
    </Card>
  );
}
