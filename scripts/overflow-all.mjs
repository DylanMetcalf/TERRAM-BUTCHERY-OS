// Checks every screen at phone, tablet and desktop widths for anything running off the right edge.
import { chromium } from 'playwright-core';
const base = process.env.BASE ?? 'http://localhost:8092';
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const widths = (process.env.WIDTHS ?? '390,768,1024,1280,1440').split(',').map(Number);
const login = async (p) => { await p.goto(base + '/login'); await p.fill('#email', 'dylan@terram.test'); await p.fill('#password', 'butchery123'); await p.click('button[type=submit]'); await p.waitForTimeout(1000); };
let paths = ['/', '/orders', '/cutting', '/packing', '/fulfilment', '/customers', '/products', '/stock', '/stock?tab=plan', '/stock?tab=items', '/stock?tab=purchases', '/stock?tab=suppliers', '/exceptions', '/intelligence', '/reports', '/settings', '/devices', '/orders/new', '/import', '/invoices', '/settings?tab=payments', '/settings?tab=messages', '/orders?view=awaiting_payment', '/order', '/account', '/help', '/orders?view=weighing', '/settings?tab=help', '/about', '/faq', '/orders?view=stage_new', '/orders?view=unpaid_released', '/settings?tab=website', '/settings?tab=orders', '/products?review=1', '/fulfilment?tab=history', '/orders?view=stage_processing'];
let problems = 0;
await Promise.all(widths.map(async (w) => {
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, isMobile: w < 500 });
  const p = await ctx.newPage();
  await login(p);
  // add a customer page and an order page
  const extra = await p.evaluate(async () => {
    const c = await (await fetch('/api/customers?limit=5')).json();
    const o = await (await fetch('/api/orders?limit=3')).json();
    const links = await Promise.all((o.orders ?? []).slice(0, 2).map(async (x) => (await (await fetch(`/api/orders/${x.id}/link`)).json()).url));
    return [...c.customers.slice(0, 2).map((x) => `/customers/${x.id}`), ...(o.orders ?? []).slice(0, 2).map((x) => `/orders/${x.id}`), ...links.filter(Boolean).map((u) => new URL(u).pathname)];
  });
  for (const path of [...paths, ...extra]) {
    await p.goto(base + path); await p.waitForTimeout(700);
    const r = await p.evaluate((w) => {
      const out = [];
      for (const el of document.querySelectorAll('main *, aside *')) {
        const bx = el.getBoundingClientRect();
        if (bx.width === 0) continue;
        // ignore things inside horizontal scrollers
        let s = el.parentElement, scrolled = false;
        // inside a horizontal scroller, or clipped on purpose (e.g. a truncated line with an ellipsis): not an overflow
        while (s) { const cs = getComputedStyle(s); if ((/(auto|scroll)/.test(cs.overflowX) && s.scrollWidth > s.clientWidth - 1) || (/(hidden|clip)/.test(cs.overflowX) && s.getBoundingClientRect().right <= w + 1)) { scrolled = true; break; } s = s.parentElement; }
        if (!scrolled && bx.right > w + 1) out.push(`${el.tagName}.${(el.className?.toString?.() ?? '').slice(0, 60)} right=${Math.round(bx.right)}`);
      }
      return { sw: document.documentElement.scrollWidth, out: out.slice(0, 4) };
    }, w);
    if (r.sw > w || r.out.length) { problems++; console.log(`✗ ${w}px ${path} scrollWidth=${r.sw}\n  ${r.out.join('\n  ')}`); }
  }
  await ctx.close();
}));
console.log(problems ? `${problems} problems` : 'No overflow at any width');
await b.close();
