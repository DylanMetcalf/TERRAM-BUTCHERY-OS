/**
 * The festive look: a row of warm lights and a short greeting under the header. No religious symbols. The server
 * decides when it's on (Settings → About page); customers are never shown when it ends.
 */
const BULBS = ['#e9b44c', '#c8553d', '#8fb98a', '#f3e3b3'];

export function FestiveStrip() {
  return (
    <div className="relative overflow-hidden bg-[#2f4a2c] text-[#f7efd9] print:hidden" role="note" aria-label="Festive greeting">
      <svg aria-hidden className="block h-7 w-full" preserveAspectRatio="xMidYMin slice" viewBox="0 0 1200 28">
        <path d={Array.from({ length: 12 }, (_, i) => `${i ? '' : 'M0 2'} q50 22 100 0`).join(' ')} fill="none" stroke="#1c2e1a" strokeWidth="2" />
        {Array.from({ length: 36 }, (_, i) => {
          const x = i * 33.3 + 16, t = (x % 100) / 100;
          return <circle key={i} cx={x} cy={2 + 44 * t * (1 - t) + 5} r="4.5" fill={BULBS[i % 4]} className="festive-bulb" style={{ animationDelay: `${(i % 5) * 0.45}s` }} />;
        })}
      </svg>
      <div className="mx-auto flex max-w-5xl flex-wrap items-baseline justify-center gap-x-3 px-5 pb-2 text-center text-[14px] leading-snug sm:px-8">
        <b className="text-balance font-display text-[15.5px]">Happy festive season from our family to yours</b>
      </div>
    </div>
  );
}
