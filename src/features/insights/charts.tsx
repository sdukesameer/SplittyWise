import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { cn } from '@/lib/cn'
import { monthLabel } from '@/domain/dates'
import { CATEGORIES } from '@/domain/emoji'
import { monthsWithSpending, periodTotals, spendByCategory, spendByMonth, type MonthBucket, type Scope } from '@/domain/insights'
import { money } from '@/domain/money'
import { IconButton, Money } from '@/components/ui'

/** A category keeps its colour everywhere. Beyond the palette is grey, not a
 *  repeat: two slices of one colour would read as one thing. */
const PALETTE = ['#7c6cff', '#2fb489', '#e2982e', '#e4617f', '#3d9fd8', '#b65fd8', '#8a9a2f', '#d9713c']
const colourOf = (label: string) => PALETTE[CATEGORIES.indexOf(label)] ?? '#8088a5'

/** ₹1,240 as 1.2k, so labels never collide. The full figure is one tap away. */
function short(paise: number): string {
  const r = paise / 100
  const trim = (n: number, unit: string) => `₹${n.toFixed(1).replace(/\.0$/, '')}${unit}`
  if (r >= 100000) return trim(r / 100000, 'L')
  if (r >= 1000) return trim(r / 1000, 'k')
  return `₹${Math.round(r)}`
}

/** Totals, categories and months for everything, one group or one friend. */
export function ChartBlock({ scope, totalLabel = 'Total spent', ofLabel = 'the total' }: { scope: Scope; totalLabel?: string; ofLabel?: string }) {
  const { L } = useAppData()
  const months = monthsWithSpending(L, scope) // newest first
  const [picked, setPicked] = useState<string | null>(null)
  const period = picked && months.includes(picked) ? picked : null
  const at = period ? months.indexOf(period) : -1

  const scoped = { ...scope, month: period }
  const totals = periodTotals(L, scoped)
  const slices = spendByCategory(L, scoped)
  const buckets = spendByMonth(L, { ...scope, months: 6 })

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <button type="button" aria-pressed={!period} className={cn('chip', !period && 'chip-on')} onClick={() => setPicked(null)}>
          All time
        </button>
        <div className="inline-flex items-center gap-1 rounded-2xl border border-line bg-surface-2 p-1">
          <IconButton label="Earlier month" className="size-8" disabled={at + 1 >= months.length} onClick={() => setPicked(months[at + 1])}>
            <ChevronLeft className="size-4" />
          </IconButton>
          <span className="min-w-28 text-center text-sm font-semibold">{period ? monthLabel(period + '-01') : 'All time'}</span>
          <IconButton label="Later month" className="size-8" disabled={at <= 0} onClick={() => setPicked(months[at - 1])}>
            <ChevronRight className="size-4" />
          </IconButton>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Stat label={totalLabel} value={<Money paise={totals.total} />} note={`${totals.count} ${totals.count === 1 ? 'expense' : 'expenses'}`} />
        <Stat label="Your share" value={<Money paise={totals.mine} />} note={totals.pct === null ? 'nothing recorded' : `${totals.pct}% of ${ofLabel}`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card card-pad">
          <h3 className="font-semibold">Where it goes</h3>
          <p className="text-xs text-ink-3">Your share by category{period ? ` in ${monthLabel(period + '-01')}` : ', all time'}</p>
          <Donut slices={slices} />
        </section>
        <section className="card card-pad">
          <h3 className="font-semibold">Month by month</h3>
          <p className="text-xs text-ink-3">Your share, last six months</p>
          <Bars buckets={buckets} />
        </section>
      </div>
    </div>
  )
}

export function Stat({ label, value, note }: { label: string; value: React.ReactNode; note: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-ink-3">{label}</p>
      <p className="mt-1 truncate font-display text-xl font-semibold">{value}</p>
      <p className="mt-0.5 truncate text-xs text-ink-3">{note}</p>
    </div>
  )
}

function Donut({ slices }: { slices: { label: string; paise: number }[] }) {
  const total = slices.reduce((t, s) => t + s.paise, 0)
  if (!total) return <p className="py-10 text-center text-sm text-ink-3">Nothing recorded yet.</p>
  const R = 52
  const around = 2 * Math.PI * R
  let offset = 0
  return (
    <div className="mt-4 flex flex-col items-center gap-5 sm:flex-row">
      <div className="relative shrink-0">
        <svg viewBox="0 0 132 132" className="size-40 -rotate-90" role="img" aria-label={`Spending by category, ${money(total)} in all`}>
          {slices.map((s) => {
            const length = (s.paise / total) * around
            // A hairline of background between slices, so neighbours of a
            // similar colour still read as two.
            const arc = <circle key={s.label} cx="66" cy="66" r={R} fill="none" stroke={colourOf(s.label)} strokeWidth="16" strokeDasharray={`${Math.max(1, length - 2)} ${around}`} strokeDashoffset={-offset} />
            offset += length
            return arc
          })}
        </svg>
        <span className="absolute inset-0 grid place-items-center text-center">
          <Money paise={total} className="font-display text-sm font-semibold" />
        </span>
      </div>
      <ul className="w-full min-w-0 space-y-2 text-sm">
        {slices.map((s) => (
          <li key={s.label} className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: colourOf(s.label) }} />
            <span className="min-w-0 flex-1 truncate">{s.label}</span>
            <span className="num text-xs text-ink-3">{Math.round((s.paise / total) * 100)}%</span>
            <Money paise={s.paise} className="font-medium" />
          </li>
        ))}
      </ul>
    </div>
  )
}

function Bars({ buckets }: { buckets: MonthBucket[] }) {
  const [open, setOpen] = useState<string | null>(null)
  const peak = Math.max(...buckets.map((b) => b.paise), 0)
  if (!peak) return <p className="py-10 text-center text-sm text-ink-3">No spending in the last six months.</p>
  const shown = buckets.find((b) => b.key === open) ?? buckets[buckets.length - 1]
  return (
    <div className="mt-4">
      <div className="flex h-40 items-end gap-2">
        {buckets.map((b, i) => (
          <button
            key={b.key}
            type="button"
            aria-label={`${b.label} ${b.year}: ${money(b.paise)}`}
            aria-pressed={b === shown}
            className="group flex h-full flex-1 flex-col justify-end rounded-xl"
            onClick={() => setOpen(b.key)}
            onPointerEnter={() => setOpen(b.key)}
          >
            <span className="money num mb-1 text-[11px] text-ink-3">{b.paise ? short(b.paise) : ''}</span>
            <span
              className={cn('mx-auto w-full max-w-9 rounded-t-lg transition-colors', i === buckets.length - 1 ? 'bg-brand' : 'bg-brand/40', b === shown && 'ring-2 ring-brand/40')}
              style={{ height: `${Math.max(b.paise ? 2 : 0, (b.paise / peak) * 100)}%` }}
            />
            <span className="mt-1.5 border-t border-line pt-1 text-xs text-ink-3">{b.label}</span>
          </button>
        ))}
      </div>
      <p className="mt-3 text-center text-sm text-ink-2" aria-live="polite">
        {shown.label} {shown.year}: <Money paise={shown.paise} className="font-semibold text-ink" />
      </p>
    </div>
  )
}
