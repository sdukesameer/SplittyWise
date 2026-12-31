import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useAppData } from '@/lib/app-data'
import { maySkip, useBills } from '@/lib/bills'
import { confirmDialog } from '@/lib/confirm'
import { supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { openAdd } from '@/lib/ui-store'
import { formatDate } from '@/domain/dates'
import type { Bill, Uuid } from '@/domain/types'
import { Button, SectionTitle, Spinner } from '@/components/ui'
import { askNames } from './rule'

/** Bills with no amount yet. A group shows all of its own; Home only the ones
 *  that are mine to deal with. */
export function WaitingBills({ groupId }: { groupId?: Uuid | null }) {
  const { me } = useAppData()
  const { bills } = useBills()
  const shown = bills.filter((b) => (groupId === undefined ? maySkip(b, me) : (b.group_id ?? null) === groupId))
  if (!shown.length) return null
  return (
    <section>
      <SectionTitle>Waiting for an amount</SectionTitle>
      <div className="card divide-y divide-line overflow-hidden">
        {shown.map((b) => (
          <Waiting key={b.id} b={b} showGroup={groupId === undefined} />
        ))}
      </div>
    </section>
  )
}

function Waiting({ b, showGroup }: { b: Bill; showGroup: boolean }) {
  const { L, me, firstName, refresh } = useAppData()
  const [busy, setBusy] = useState(false)

  const skip = async () => {
    const others = [...new Set([...b.ask, b.created_by])].filter((id) => id !== me)
    const sure = await confirmDialog({
      title: `Skip "${b.description}"?`,
      message: `Nothing is added this time and the reminders stop. The next one still comes.${others.length ? ` ${askNames(others, me, firstName)} ${others.length === 1 ? 'is' : 'are'} told.` : ''}`,
      confirmLabel: 'Skip this one',
    })
    if (!sure) return
    setBusy(true)
    const { data, error } = await supabase.rpc('skip_bill', { p_id: b.id })
    await refresh()
    setBusy(false)
    if (error) toast(error.message, 'error')
    else if (!data?.skipped) toast('Somebody dealt with that one first', 'info')
    else toast('Skipped')
  }

  return (
    <div className="px-4 py-3">
      <div className="flex items-start gap-3">
        <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-lg bg-surface-2 text-xl">
          {b.emoji || '🧾'}
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 font-medium">{b.description}</span>
          <span className="line-clamp-2 text-xs text-ink-3">
            Due {formatDate(b.due_on)}
            {showGroup && b.group_id && ` · ${L.groups[b.group_id]?.name ?? 'a group'}`}
          </span>
          <span className="block text-xs text-ink-3">{askNames(b.ask, me, firstName)} reminded every morning</span>
        </span>
      </div>
      <div className="mt-3 flex flex-wrap gap-2 pl-13">
        <Button size="sm" disabled={busy} onClick={() => openAdd({ bill: b })}>
          Add the amount
        </Button>
        {maySkip(b, me) && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={skip}>
            Skip
          </Button>
        )}
      </div>
    </div>
  )
}

/** Where a reminder leads: the form for that bill, or what became of it. */
export function OpenBill() {
  const { id = '' } = useParams()
  const { L } = useAppData()
  const { bills, loading, failed } = useBills()
  const navigate = useNavigate()
  const bill = bills.find((b) => b.id === id)
  const filled = L.expenses.some((e) => e.id === id)

  useEffect(() => {
    if (filled) return void navigate(`/expense/${id}`, { replace: true })
    // Not in a copy that is being refreshed proves nothing.
    if (loading && !bill) return
    navigate('/', { replace: true })
    if (bill) openAdd({ bill })
    else if (failed) toast('Could not load that bill. Try again when you have a signal', 'error')
    else toast('That bill is no longer waiting', 'info')
  }, [bill, failed, filled, id, loading, navigate])

  return (
    <div className="grid h-60 place-items-center">
      <Spinner />
    </div>
  )
}
