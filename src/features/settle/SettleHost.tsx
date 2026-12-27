import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { PartyPopper, Smartphone } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { celebrate } from '@/lib/celebrate'
import { cn } from '@/lib/cn'
import { ledgerKey } from '@/lib/ledger'
import { alreadySaved, newId, useSendId } from '@/lib/once'
import { queue } from '@/lib/outbox'
import { isOfflineError, supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { today } from '@/lib/today'
import { closeSettle, openSettle, useUi, type SettleTarget } from '@/lib/ui-store'
import { friendBalances, friendNet, groupSummary, myGroupPairs, NO_GROUP, simplifyDebts, type Edge } from '@/domain/balances'
import { money, rupees } from '@/domain/money'
import { assumeConfirmed } from '@/domain/payments'
import type { Ledger, Settlement, Uuid } from '@/domain/types'
import { upiUri } from '@/domain/upi'
import { AmountInput, parseAmount } from '@/components/AmountInput'
import { Avatar } from '@/components/Avatar'
import { Button, Empty, Field, Money, Notice, Segmented, Sheet } from '@/components/ui'

type Payment = Extract<SettleTarget, { kind: 'payment' }>

/** Settling up, from anywhere: one friend, a whole group, or one payment. */
export function SettleHost() {
  const { settle } = useUi()
  if (!settle) return null
  if (settle.kind === 'group') return <GroupPlan key={settle.groupId ?? NO_GROUP} groupId={settle.groupId} />
  if (settle.kind === 'friend') return <FriendSettle key={settle.friendId} friendId={settle.friendId} />
  return <PaymentSheet key={`${settle.friendId}|${settle.groupId}`} target={settle} />
}

function UpiButton({ friendId, paise, note, onEmpty }: { friendId: Uuid; paise: number; note: string; onEmpty?: () => void }) {
  const { person, firstName } = useAppData()
  const p = person(friendId)
  const first = firstName(friendId)
  const vpa = p.upi_id
  // A upi:// link needs the payee's address and there is no way to look one
  // up. Saying so beats showing nothing.
  if (!vpa) return <p className="text-xs text-ink-3">{first} has not added a UPI ID. Once they do, under Account, this becomes a one-tap payment.</p>
  return (
    <div>
      <Button
        variant="soft"
        className="w-full"
        icon={<Smartphone className="size-4" />}
        onClick={() => {
          if (paise <= 0) return onEmpty?.()
          window.location.href = upiUri({ vpa, name: p.real_name ?? p.full_name, amountPaise: paise, note })
        }}
      >
        Pay {first} by UPI
      </Button>
      <p className="mt-1.5 text-xs text-ink-3">
        Opens GPay, PhonePe, Paytm or whichever app you use, with the amount filled in. Come back and record it: we cannot see whether it went through.
      </p>
    </div>
  )
}

/* ------------------------------ one payment ------------------------------ */

function PaymentSheet({ target }: { target: Payment }) {
  const { me, L, firstName, refresh } = useAppData()
  const qc = useQueryClient()
  const { friendId, groupId } = target
  const first = firstName(friendId)
  const group = groupId ? L.groups[groupId] : null

  const [iPay, setIPay] = useState(target.iPay)
  const [text, setText] = useState(target.amountPaise ? rupees(target.amountPaise) : '')
  const [date, setDate] = useState(today())
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const paise = parseAmount(text)
  const sendId = useSendId()

  const save = async () => {
    if (busy) return
    if (paise <= 0) return setError('Enter an amount greater than zero.')
    setBusy(true)
    setError(null)
    const values = {
      group_id: groupId,
      from_user: iPay ? me : friendId,
      to_user: iPay ? friendId : me,
      amount: rupees(paise),
      note: note.trim() || null,
      settled_on: date || today(),
      created_by: me,
    }
    const row = { ...values, id: sendId(values) }
    const { error } = await supabase.from('settlements').insert(row)
    if (error && isOfflineError(error)) {
      const now = new Date().toISOString()
      const entry = await queue('settlement', row, { ...row, id: '', created_at: now, confirmed_at: iPay ? null : now })
      const held = entry.optimistic as Settlement
      qc.setQueryData<Ledger>(ledgerKey(me), (old) => old && { ...old, settlements: [held, ...old.settlements] })
      toast('Saved on this phone. It will sync when you reconnect')
      return closeSettle()
    }
    if (error && !alreadySaved(error)) {
      setBusy(false)
      return setError(error.message)
    }

    const friendBefore = friendNet(friendBalances(L), friendId)
    const groupBefore = groupId ? groupSummary(L, groupId).myNet : 0
    await refresh()
    const now = qc.getQueryData<Ledger>(ledgerKey(me)) ?? L
    closeSettle()
    if (iPay) return toast(`Recorded. It counts once ${first} confirms it`)
    if (group && groupBefore !== 0 && groupSummary(now, groupId).myNet === 0) celebrate(`All settled up in ${group.name}`)
    else if (friendBefore !== 0 && friendNet(friendBalances(now), friendId) === 0) celebrate(`All square with ${first}`)
    else toast('Payment recorded')
  }

  return (
    <Sheet
      open
      onClose={closeSettle}
      title="Record a payment"
      subtitle={group ? `In ${group.name}` : 'Outside any group'}
      size="sm"
      footer={
        <Button size="lg" className="w-full" loading={busy} onClick={save}>
          Record payment
        </Button>
      }
    >
      <div className="space-y-4 pt-1">
        <Segmented
          // A long first name wraps, or the second choice is pushed off a phone.
          className="flex w-full [&>button]:min-w-0 [&>button]:whitespace-normal"
          value={iPay ? 'out' : 'in'}
          onChange={(v) => setIPay(v === 'out')}
          options={[
            { value: 'out', label: `You paid ${first}` },
            { value: 'in', label: `${first} paid you` },
          ]}
        />
        {iPay && <p className="text-xs text-ink-3">{first} is asked to confirm it. The balance changes when they do.</p>}
        <AmountInput text={text} onText={setText} onEnter={save} autoFocus label="Amount" />
        <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
          <Field label="Date">
            <input className="field" type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Note">
            <input className="field" maxLength={60} placeholder="UPI, cash…" value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
        {iPay && (
          <UpiButton friendId={friendId} paise={paise} note={`${group ? group.name : 'SplittyWise'} settle up`} onEmpty={() => setError('Enter an amount first.')} />
        )}
        {error && <Notice tone="bad">{error}</Notice>}
      </div>
    </Sheet>
  )
}

/* ---------------------------- with one friend ---------------------------- */

function FriendSettle({ friendId }: { friendId: Uuid }) {
  const sendId = useSendId()
  const { me, L, person, firstName, refresh } = useAppData()
  const [busy, setBusy] = useState(false)
  // Fixed when the sheet opens, so a background refresh cannot swap one kind
  // of sheet for another under somebody's finger.
  const [parts] = useState(() => {
    // As if anything already waiting were confirmed, or it would be paid twice.
    const byGroup = friendBalances(assumeConfirmed(L))[friendId]?.byGroup ?? {}
    return Object.keys(byGroup)
      .filter((k) => byGroup[k] !== 0)
      .map((k) => ({
        groupId: k === NO_GROUP ? null : k,
        label: k === NO_GROUP ? 'Not in a group' : (L.groups[k]?.name ?? 'a group'),
        amount: byGroup[k],
      }))
      .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))
  })
  const p = person(friendId)

  if (parts.length === 1) {
    const [only] = parts
    return <PaymentSheet target={{ kind: 'payment', friendId, groupId: only.groupId, amountPaise: Math.abs(only.amount), iPay: only.amount < 0 }} />
  }

  if (!parts.length)
    return (
      <Sheet open onClose={closeSettle} title="Already settled" size="sm">
        <Empty
          icon={<PartyPopper className="size-6" />}
          title="Nothing outstanding"
          action={
            <Button variant="secondary" onClick={() => openSettle({ kind: 'payment', friendId, groupId: null, amountPaise: 0, iPay: true })}>
              Record a payment anyway
            </Button>
          }
        >
          You and {p.full_name} are square everywhere.
        </Empty>
      </Sheet>
    )

  const total = parts.reduce((t, x) => t + x.amount, 0)
  const mixed = parts.some((x) => x.amount > 0) && parts.some((x) => x.amount < 0)

  // One settlement per group: settling the total as a single payment outside
  // them all would leave every group's own balance untouched.
  const save = async () => {
    setBusy(true)
    const rows = parts.map((x) => ({
      group_id: x.groupId,
      from_user: x.amount > 0 ? friendId : me,
      to_user: x.amount > 0 ? me : friendId,
      amount: rupees(Math.abs(x.amount)),
      note: 'Settled up',
      settled_on: today(),
      created_by: me,
    }))
    // They are saved all together or not at all, so one known id marks the set.
    const [first, ...rest] = rows
    const { error } = await supabase.from('settlements').insert([{ ...first, id: sendId(rows) }, ...rest.map((r) => ({ ...r, id: newId() }))])
    if (error && !alreadySaved(error)) {
      setBusy(false)
      return toast(error.message, 'error')
    }
    await refresh()
    closeSettle()
    if (parts.some((x) => x.amount < 0)) toast(`Recorded. It counts once ${firstName(friendId)} confirms it`)
    else celebrate(`All square with ${firstName(friendId)}`)
  }

  return (
    <Sheet
      open
      onClose={closeSettle}
      title="Settle everything"
      size="sm"
      subtitle={
        mixed
          ? 'Some of these run each way, so each is recorded separately.'
          : total > 0
            ? `${p.full_name} pays you ${money(total)} in total.`
            : `You pay ${p.full_name} ${money(total)} in total.`
      }
      footer={
        <Button size="lg" className="w-full" loading={busy} onClick={save}>
          Record all {parts.length} payments
        </Button>
      }
    >
      <div className="mt-2 divide-y divide-line overflow-hidden rounded-lg border border-line">
        {parts.map((x) => (
          <button
            key={x.groupId ?? NO_GROUP}
            type="button"
            className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2"
            onClick={() => openSettle({ kind: 'payment', friendId, groupId: x.groupId, amountPaise: Math.abs(x.amount), iPay: x.amount < 0 })}
          >
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 font-medium">{x.label}</span>
              <span className="text-xs text-ink-3">{x.amount > 0 ? 'they pay you' : 'you pay them'} · tap for just this one</span>
            </span>
            <Money paise={x.amount} className={cn('font-medium', x.amount > 0 ? 'text-good' : 'text-bad')} />
          </button>
        ))}
      </div>
      {!mixed && total < 0 && (
        <div className="mt-4">
          <UpiButton friendId={friendId} paise={-total} note="SplittyWise settle up" />
        </div>
      )}
    </Sheet>
  )
}

/* ------------------------------ a whole group ---------------------------- */

function GroupPlan({ groupId }: { groupId: Uuid | null }) {
  const { me, L: ledger, person } = useAppData()
  // Payments already waiting are not asked for a second time.
  const L = assumeConfirmed(ledger)
  const group = groupId ? L.groups[groupId] : null
  const name = group?.name ?? 'Non-group expenses'
  const simplify = group?.simplify_debts !== false

  const transfers: Edge[] = simplify
    ? simplifyDebts(groupSummary(L, groupId).nets)
    : myGroupPairs(L, groupId).map((pr) => (pr.amount > 0 ? { from: pr.id, to: me, amount: pr.amount } : { from: me, to: pr.id, amount: -pr.amount }))
  const mine = transfers.filter((t) => t.from === me || t.to === me)
  const others = transfers.filter((t) => t.from !== me && t.to !== me)

  const sentence = (t: Edge) => {
    const to = t.to === me ? 'you' : person(t.to).full_name
    return t.from === me ? `You pay ${to}` : `${person(t.from).full_name} pays ${to}`
  }
  const subtitle = !transfers.length
    ? undefined
    : simplify
      ? `The fewest payments that clear the whole group: ${transfers.length}.`
      : 'Debt simplification is off, so these are your own balances, unnetted.'

  return (
    <Sheet open onClose={closeSettle} title={`Settle up ${name}`} size="sm" subtitle={subtitle}>
      {!transfers.length && (
        <Empty icon={<PartyPopper className="size-6" />} title="Nothing to settle">
          Everyone in {name} is square.
        </Empty>
      )}
      {mine.length > 0 && (
        <div className="mt-2 divide-y divide-line overflow-hidden rounded-lg border border-line">
          {mine.map((t) => {
            const other = t.from === me ? t.to : t.from
            return (
              <button
                key={`${t.from}|${t.to}`}
                type="button"
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2"
                onClick={() => openSettle({ kind: 'payment', friendId: other, groupId, amountPaise: t.amount, iPay: t.from === me })}
              >
                <Avatar id={other} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 font-medium">{sentence(t)}</span>
                  <span className="text-xs text-ink-3">Tap to record it</span>
                </span>
                <Money paise={t.amount} className={cn('font-medium', t.from === me ? 'text-bad' : 'text-good')} />
              </button>
            )
          })}
        </div>
      )}
      {others.length > 0 && (
        <>
          <h3 className="mt-5 mb-2 text-sm text-ink-3">Not involving you</h3>
          <div className="divide-y divide-line rounded-lg border border-line">
            {others.map((t) => (
              <div key={`${t.from}|${t.to}`} className="flex items-center gap-3 px-4 py-3 text-sm text-ink-2">
                <span className="line-clamp-2 min-w-0 flex-1">{sentence(t)}</span>
                <Money paise={t.amount} />
              </div>
            ))}
          </div>
        </>
      )}
    </Sheet>
  )
}
