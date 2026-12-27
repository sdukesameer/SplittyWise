import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { HandCoins, Receipt } from 'lucide-react'
import { cn } from '@/lib/cn'
import { useAppData } from '@/lib/app-data'
import { myDeltaOn, peopleOn } from '@/domain/balances'
import { monthLabel } from '@/domain/dates'
import { toPaise } from '@/domain/money'
import type { Expense } from '@/domain/types'
import { Money } from './ui'

/** What a payment shows where an expense shows its emoji. */
export const PaymentIcon = () => <HandCoins className="size-4.5 text-ink-2" />

/** One dated line: day, icon, what it was, and what it did to you. */
export function LedgerRow({
  date,
  icon,
  title,
  sub,
  tone,
  label,
  value,
  to,
  action,
  pending,
}: {
  date: string
  icon: ReactNode
  title: ReactNode
  sub: ReactNode
  tone: 'owed' | 'owe' | 'flat'
  label?: string
  value: ReactNode
  to?: string
  action?: ReactNode
  pending?: boolean
}) {
  const d = new Date(date + 'T00:00:00')
  const body = (
    <>
      <span className="w-9 shrink-0 text-center leading-tight">
        <span className="num block text-base font-medium">{d.getDate()}</span>
        <span className="block text-xs text-ink-3">{d.toLocaleDateString('en-IN', { month: 'short' })}</span>
      </span>
      <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-lg bg-surface-2 text-lg">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 font-medium break-words">{title}</span>
        {/* Wraps rather than ends in "…": it ends with an amount. */}
        <span className="line-clamp-2 text-xs text-ink-3">
          {pending && <span className="mr-1.5 rounded bg-warn/10 px-1.5 py-0.5 text-warn">not synced</span>}
          {sub}
        </span>
        {/* Under the text: beside it, a phone has no room left for the name. */}
        {action && <span className="mt-2 block">{action}</span>}
      </span>
      <span className={cn('shrink-0 text-right leading-tight', tone === 'owed' ? 'text-good' : tone === 'owe' ? 'text-bad' : 'text-ink-2')}>
        {label && <span className="block text-xs">{label}</span>}
        <span className="text-sm font-medium">{value}</span>
      </span>
    </>
  )
  const cls = 'flex items-center gap-3 px-4 py-3'
  return to ? (
    <Link to={to} className={cn(cls, 'transition-colors hover:bg-surface-2')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  )
}

export function ExpenseRow({ e, showGroup }: { e: Expense; showGroup?: boolean }) {
  const { L, me, person } = useAppData()
  const delta = myDeltaOn(e, me)
  const mine = peopleOn(e).includes(me)
  const group = e.group_id ? L.groups[e.group_id] : null
  const payers = (e.expense_payers ?? []).filter((p) => toPaise(p.amount) > 0)
  const who = payers.length > 1 ? `${payers.length} people paid` : e.payer_id === me ? 'You paid' : `${person(e.payer_id).full_name} paid`
  return (
    <LedgerRow
      date={e.expense_date}
      icon={e.emoji || <Receipt className="size-4.5 text-ink-2" />}
      title={e.description}
      sub={
        <>
          {who} <Money paise={toPaise(e.amount)} />
          {showGroup && group ? ` · ${group.name}` : ''}
        </>
      }
      tone={delta > 0 ? 'owed' : delta < 0 ? 'owe' : 'flat'}
      label={delta > 0 ? 'you lent' : delta < 0 ? 'you owe' : mine ? 'no change' : 'not you'}
      value={delta ? <Money paise={delta} /> : '—'}
      to={e.pending ? undefined : `/expense/${e.id}`}
      pending={e.pending}
    />
  )
}

/** Rows under month headings, in the order given. */
export function ByMonth<T extends { id: string }>({ rows, date, render }: { rows: T[]; date: (row: T) => string; render: (row: T) => ReactNode }) {
  const months: { label: string; rows: T[] }[] = []
  for (const r of rows) {
    const label = monthLabel(date(r))
    if (months[months.length - 1]?.label !== label) months.push({ label, rows: [] })
    months[months.length - 1].rows.push(r)
  }
  return (
    <div className="space-y-5">
      {months.map((m) => (
        <section key={m.label}>
          <h3 className="mb-2 px-1 text-sm text-ink-3">{m.label}</h3>
          <div className="card divide-y divide-line overflow-hidden">
            {m.rows.map((r) => (
              <Fragment key={r.id}>{render(r)}</Fragment>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

/** "Everything before this has been settled up", and its toggle. */
export function SettledFold({ hidden, open, onToggle }: { hidden: number; open: boolean; onToggle: () => void }) {
  if (hidden <= 0) return null
  const noun = hidden === 1 ? 'entry' : 'entries'
  return (
    <button type="button" onClick={onToggle} className="mt-4 w-full rounded-lg border border-dashed border-line-strong px-4 py-3 text-center text-sm text-ink-3 hover:text-ink-2">
      {open ? `Hide ${hidden} settled ${noun}` : `Everything before this has been settled up. Show ${hidden} settled ${noun}`}
    </button>
  )
}
