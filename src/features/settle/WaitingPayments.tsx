import { useState } from 'react'
import { Check, Hourglass } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { waitingPayments, type PaymentBatch } from '@/domain/payments'
import { toPaise } from '@/domain/money'
import type { Uuid } from '@/domain/types'
import { Button, Money, SectionTitle } from '@/components/ui'
import { cancelPayment, respondToPayment } from './actions'
import { GroupParts } from './GroupParts'

/** Payments that do not count yet, and what can be done about each. */
export function WaitingPayments({ friendId, groupId, incomingOnly }: { friendId?: Uuid; groupId?: Uuid | null; incomingOnly?: boolean }) {
  const { L, me } = useAppData()
  const scope = friendId ? { friendId } : groupId !== undefined ? { groupId } : {}
  const batches = waitingPayments(L, scope).filter((b) => !incomingOnly || b.to === me)
  if (!batches.length) return null
  return (
    <section>
      <SectionTitle>{incomingOnly ? 'Did you get these payments?' : 'Waiting to be confirmed'}</SectionTitle>
      <div className="card divide-y divide-line overflow-hidden">
        {batches.map((b) => (
          <Waiting key={b.key} b={b} showGroups={groupId === undefined} />
        ))}
      </div>
    </section>
  )
}

function Waiting({ b, showGroups }: { b: PaymentBatch; showGroups: boolean }) {
  const { me, person, firstName, refresh } = useAppData()
  const [busy, setBusy] = useState(false)
  const ids = b.rows.map((s) => s.id)
  const queued = b.rows.some((s) => s.pending)
  const incoming = b.to === me
  const outgoing = b.from === me
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true)
    await work()
    setBusy(false)
  }
  return (
    <div className="px-4 py-3">
      <div className="flex items-center gap-3">
        <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-lg bg-warn/15 text-warn">
          <Hourglass className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">
            {incoming ? `${person(b.from).full_name} says they paid you` : `${outgoing ? 'You' : person(b.from).full_name} paid ${person(b.to).full_name}`}{' '}
            <Money paise={b.total} className="whitespace-nowrap" />
          </span>
          <span className="block text-xs text-ink-3">
            {incoming ? 'It counts once you confirm it' : queued ? 'Not synced yet' : `Counts once ${firstName(b.to)} confirms`}
          </span>
        </span>
      </div>
      {showGroups && <GroupParts className="mt-2 pl-13" parts={b.rows.map((s) => ({ groupId: s.group_id, paise: toPaise(s.amount) }))} />}
      {incoming && (
        <div className="mt-3 flex gap-2 pl-13">
          <Button size="sm" icon={<Check className="size-4" />} disabled={busy} onClick={() => act(() => respondToPayment(ids, true, refresh))}>
            I got it
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => act(() => respondToPayment(ids, false, refresh, firstName(b.from)))}>
            I did not
          </Button>
        </div>
      )}
      {outgoing && !queued && (
        <div className="mt-3 pl-13">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => act(() => cancelPayment(ids, refresh))}>
            Take it back
          </Button>
        </div>
      )}
    </div>
  )
}
