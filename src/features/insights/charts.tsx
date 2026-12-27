import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { cn } from '@/lib/cn'
import { monthLabel } from '@/domain/dates'
import { monthsWithSpending, periodTotals, spendByCategory, spendByMonth, type MonthBucket, type Scope } from '@/domain/insights'
import { money } from '@/domain/money'
import { IconButton, Money } from '@/components/ui'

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
        <div className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface-2 p-1">
          <IconButton label="Earlier month" className="size-8" disabled={at + 1 >= months.length} onClick={() => setPicked(months[at + 1])}>
            <ChevronLeft className="size-4" />
          </IconButton>
          <span className="min-w-28 text-center text-sm font-medium">{period ? monthLabel(period + '-01') : 'All time'}</span>
          <IconButton label="Later month" className="size-8" disabled={at <= 0} onClick={() => setPicked(months[at - 1])}>
            <ChevronRight className="size-4" />
          </IconButton>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Stat label={totalLabel} value={<Money paise={totals.total} />} note={`${totals.count} ${totals.count === 1 ? 'expense' : 'expenses'}`} />
        <Stat label="Your share" value={<Money paise={totals.mine} />} note={totals.pct === null ? 'nothing recorded' : `${totals.pct}% of ${ofLabel}`} />
      </div>

      <section className="card card-pad">
        <h3>Month by month</h3>
        <p className="mt-0.5 text-sm text-ink-3">Your share, last six months</p>
        <Bars buckets={buckets} />
      </section>
      <section className="card card-pad">
        <h3>Where it goes</h3>
        <p className="mt-0.5 text-sm text-ink-3">Your share by category{period ? ` in ${monthLabel(period + '-01')}` : ', all time'}</p>
        <Ranked slices={slices} />
      </section>
    </div>
  )
}

export function Stat({ label, value, note, className }: { label: string; value: React.ReactNode; note: string; className?: string }) {
  return (
    <div className={cn('card p-4', className)}>
      <p className="text-xs text-ink-3">{label}</p>
      <p className="mt-1 truncate text-xl font-medium">{value}</p>
      <p className="mt-0.5 truncate text-xs text-ink-3">{note}</p>
    </div>
  )
}

/** Largest first, each bar measured against the largest. */
function Ranked({ slices }: { slices: { label: string; paise: number }[] }) {
  const total = slices.reduce((t, s) => t + s.paise, 0)
  if (!total) return <p className="py-10 text-center text-sm text-ink-3">Nothing recorded yet.</p>
  const top = Math.max(...slices.map((s) => s.paise))
  return (
    <ul className="mt-4 space-y-4 text-sm">
      {slices.map((s) => (
        <li key={s.label}>
          <span className="flex items-baseline gap-3">
            <span className="min-w-0 flex-1 truncate">{s.label}</span>
            <span className="num text-ink-3">{Math.round((s.paise / total) * 100)}%</span>
            <Money paise={s.paise} className="min-w-24 text-right" />
          </span>
          <span aria-hidden className="mt-2 block h-1 rounded-full bg-surface-3">
            <span className="block h-full rounded-full bg-ink-3" style={{ width: `${Math.max(1, (s.paise / top) * 100)}%` }} />
          </span>
        </li>
      ))}
    </ul>
  )
}

function Bars({ buckets }: { buckets: MonthBucket[] }) {
  const [open, setOpen] = useState<string | null>(null)
  const peak = Math.max(...buckets.map((b) => b.paise), 0)
  if (!peak) return <p className="py-10 text-center text-sm text-ink-3">No spending in the last six months.</p>
  const shown = buckets.find((b) => b.key === open) ?? buckets[buckets.length - 1]
  return (
    <div className="mt-4">
      <div className="flex h-56 items-end gap-2 sm:h-72 sm:gap-4">
        {buckets.map((b, i) => (
          <button
            key={b.key}
            type="button"
            aria-label={`${b.label} ${b.year}: ${money(b.paise)}`}
            aria-pressed={b === shown}
            className="flex h-full min-w-0 flex-1 flex-col rounded-md"
            onClick={() => setOpen(b.key)}
            onPointerEnter={() => setOpen(b.key)}
          >
            {/* The label's height is kept out of the bar's share, or the tallest
                bars are squeezed to the same height. */}
            <span className="flex min-h-0 flex-1 flex-col justify-end pt-5">
              <span className="relative mx-auto w-full max-w-16" style={{ height: `${Math.max(b.paise ? 2 : 0, (b.paise / peak) * 100)}%` }}>
                <span className="money num absolute inset-x-0 bottom-full mb-1 text-center text-xs whitespace-nowrap text-ink-3">{b.paise ? short(b.paise) : ''}</span>
                <span
                  data-bar={b.paise}
                  className={cn('block h-full rounded-t-md transition-colors', b === shown ? 'bg-brand' : i === buckets.length - 1 ? 'bg-ink-3' : 'bg-ink-3/40')}
                />
              </span>
            </span>
            <span className="border-t border-line pt-1 text-xs text-ink-3">{b.label}</span>
          </button>
        ))}
      </div>
      <p className="mt-3 text-center text-sm text-ink-2" aria-live="polite">
        {shown.label} {shown.year}: <Money paise={shown.paise} className="font-medium text-ink" />
      </p>
    </div>
  )
}
