import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { BarChart3, Download, X } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { downloadCsv } from '@/lib/share'
import { today } from '@/lib/today'
import { NO_GROUP } from '@/domain/balances'
import { budgetStatus } from '@/domain/budgets'
import { myShareOf, spendByCategory, spendByMonth, type Scope } from '@/domain/insights'
import { money } from '@/domain/money'
import { ChartBlock, Stat } from '@/features/insights/charts'
import { BudgetLines } from '@/features/categories/BudgetLines'
import { BackBar } from '@/components/BackBar'
import { Button, Empty, Money } from '@/components/ui'

/** Everything, or `?group=` / `?friend=` for one of them. */
export default function Insights() {
  const { L, me, person } = useAppData()
  const [params] = useSearchParams()
  const group = params.get('group')
  const friend = params.get('friend')

  if (group || friend) {
    const scope: Scope = friend ? { withFriend: friend } : { groupId: group === NO_GROUP ? null : group }
    const name = friend ? person(friend).full_name : group === NO_GROUP ? 'Non-group expenses' : (L.groups[group!]?.name ?? 'This group')
    return (
      <div className="mx-auto max-w-4xl">
        <BackBar to={friend ? `/friends/${friend}` : `/groups/${group}`} label={name}>
          <button type="button" className="chip" onClick={() => downloadCsv(L, scope, name)}>
            <Download className="size-4" /> Export
          </button>
          <Link to="/insights" className="chip">
            <X className="size-4" /> Show everything
          </Link>
        </BackBar>
        <h1 className="mb-4 text-2xl font-medium">{friend ? `With ${name}` : name}</h1>
        <ChartBlock scope={scope} totalLabel={friend ? 'Spent together' : 'Group spending'} ofLabel={friend ? 'what you spent together' : 'what the group spent'} />
      </div>
    )
  }

  if (!L.expenses.some((e) => myShareOf(e, me) > 0))
    return (
      <div className="card mx-auto max-w-2xl">
        <Empty icon={<BarChart3 className="size-6" />} title="Nothing to show yet">
          Once you are part of an expense, this is where your money goes.
        </Empty>
      </div>
    )
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <Headline />
      <Budgets />
      <ChartBlock scope={{}} ofLabel="everything recorded" />
      <div className="text-center">
        <Button variant="secondary" icon={<Download className="size-4" />} onClick={() => downloadCsv(L, {}, 'all')}>
          Export everything as CSV
        </Button>
      </div>
    </div>
  )
}

/** How this month compares: the answer people come for. */
function Headline() {
  const { L } = useAppData()
  const now = new Date()
  const day = now.getDate()
  const inMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  const months = useMemo(() => spendByMonth(L, { months: 13 }), [L])
  const current = months[months.length - 1].paise
  const last = months[months.length - 2]
  const started = months.filter((m) => m.paise > 0)
  const average = started.length ? Math.round(started.reduce((t, m) => t + m.paise, 0) / started.length) : 0
  const top = spendByCategory(L, { month: today().slice(0, 7) })[0]

  // A part month against a whole one always reads as a fall, so compare what
  // this one is on course for.
  const pace = Math.round(current * (inMonth / day))
  const change = last.paise ? Math.round((Math.abs(pace - last.paise) / last.paise) * 100) : 0
  const line = !current && !last.paise
    ? 'Nothing yet this month'
    : !last.paise
      ? `Nothing in ${last.label} to compare with`
      : change < 5
        ? `About level with ${last.label}`
        : `On course to be ${change}% ${pace > last.paise ? 'above' : 'below'} ${last.label}`

  return (
    <>
      <section className="card p-5 sm:p-6">
        <p className="text-sm text-ink-2">Your share in {now.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</p>
        <Money paise={current} className="mt-1 block text-4xl font-medium tracking-tight" />
        <p className="mt-2 text-sm text-ink-2">
          {line}
          {last.paise > 0 && change >= 5 && (
            <>
              {' '}
              · <Money paise={pace} /> at this rate
            </>
          )}
        </p>
      </section>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {top && <Stat className="col-span-2 sm:col-span-1" label="Most of it" value={top.label} note={`${money(top.paise)} · ${Math.round((top.paise / Math.max(1, current)) * 100)}% of the month`} />}
        <Stat label="Monthly average" value={<Money paise={average} />} note={`over ${started.length} ${started.length === 1 ? 'month' : 'months'}`} />
        <Stat label="A day, so far" value={<Money paise={Math.round(current / day)} />} note={`over ${day} ${day === 1 ? 'day' : 'days'}`} />
      </div>
    </>
  )
}

function Budgets() {
  const { L } = useAppData()
  const lines = budgetStatus(L, today().slice(0, 7))
  if (!lines.length) return null
  return (
    <section className="card card-pad">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="font-medium">Budgets this month</h3>
        <Link to="/categories" className="text-sm font-medium text-brand-ink hover:underline">
          Change
        </Link>
      </div>
      <BudgetLines lines={lines} />
    </section>
  )
}
