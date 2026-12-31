import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { BarChart3, BellRing, CalendarClock, Download, HandCoins, NotebookPen, Plus, Receipt, Settings, UserPlus } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { cn } from '@/lib/cn'
import { useSignedUrls } from '@/lib/ledger'
import { downloadCsv } from '@/lib/share'
import { openAdd, openSettle } from '@/lib/ui-store'
import { groupSummary, myDeltaOn, myGroupPairs, NO_GROUP, type GroupSummary } from '@/domain/balances'
import { groupSettlements, settledCutoff, undoableSettlement, type GroupSettlementItem } from '@/domain/history'
import { ordinalDay } from '@/domain/recurring'
import type { Expense, Uuid } from '@/domain/types'
import { AddMembersSheet, SettleDaySheet, WhiteboardSheet } from '@/features/groups/GroupForms'
import { InviteSheet } from '@/features/invite/InviteSheet'
import { groupPaybacks } from '@/domain/payments'
import { nudge, undoSettlement } from '@/features/settle/actions'
import { WaitingBills } from '@/features/recurring/WaitingBills'
import { WaitingPayments } from '@/features/settle/WaitingPayments'
import { Avatar } from '@/components/Avatar'
import { BackBar } from '@/components/BackBar'
import { ByMonth, ExpenseRow, LedgerRow, PaymentIcon, SettledFold } from '@/components/rows'
import { Balance, Button, Empty, Money, Notice, Progress, Segmented, Sheet, SectionTitle } from '@/components/ui'

type Pane = 'expenses' | 'balances' | 'totals'
type Item = { kind: 'expense'; id: Uuid; e: Expense; date: string; sortKey: string; delta: number } | GroupSettlementItem

export default function Group() {
  const { id = '' } = useParams()
  return <GroupPage key={id} routeId={id} />
}

function GroupPage({ routeId }: { routeId: string }) {
  const { L, me } = useAppData()
  const gid = routeId === NO_GROUP ? null : routeId
  const g = gid ? L.groups[gid] : null
  const [pane, setPane] = useState<Pane>('expenses')
  const [sheet, setSheet] = useState<'people' | 'invite' | 'day' | 'board' | null>(null)

  const summary = useMemo(() => groupSummary(L, gid), [L, gid])
  const cover = useSignedUrls('covers', [g?.cover_path])

  if (gid && !g)
    return (
      <div className="mx-auto max-w-3xl">
        <BackBar to="/groups" label="Groups" />
        <Empty title="This group is gone">It was deleted, or you are no longer in it.</Empty>
      </div>
    )

  const memberIds = gid ? (L.members[gid] ?? summary.memberIds) : summary.memberIds
  const net = summary.myNet
  const name = g?.name ?? 'Non-group expenses'
  const coverUrl = g?.cover_path ? cover[g.cover_path] : undefined
  const quiet = coverUrl ? 'text-white/80' : 'text-ink-2'
  const close = () => setSheet(null)

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <BackBar to="/groups" label="Groups">
        {gid && (
          <Link to={`/groups/${gid}/settings`} className="chip">
            <Settings className="size-4" /> Settings
          </Link>
        )}
      </BackBar>

      {/* Over a cover photo the text is white; on a plain card it is ink. */}
      <section className={cn('card relative isolate overflow-hidden p-5 sm:p-6', coverUrl && 'text-white')}>
        {coverUrl && (
          <>
            <img src={coverUrl} alt="" className="absolute inset-0 -z-1 size-full object-cover" />
            {/* Kept dark enough that white text on top stays readable. */}
            <span aria-hidden className="absolute inset-0 -z-1 bg-gradient-to-t from-black/85 via-black/60 to-black/45" />
          </>
        )}
        <div className="flex items-center gap-4">
          <span aria-hidden className={cn('grid size-12 shrink-0 place-items-center rounded-lg text-2xl', coverUrl ? 'bg-black/40' : 'bg-surface-2')}>
            {g?.emoji ?? <Receipt className="size-5" />}
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="line-clamp-3 text-xl">{name}</h1>
            {gid && (
              <p className={cn('text-sm', quiet)}>
                {memberIds.length} {memberIds.length === 1 ? 'person' : 'people'}
                {g?.settle_up_day ? ` · settle up on the ${ordinalDay(g.settle_up_day)}` : ''}
              </p>
            )}
          </div>
        </div>
        <p className={cn('mt-5 text-sm', quiet)}>{net === 0 ? 'You are all settled up here' : net > 0 ? 'Overall, you are owed' : 'Overall, you owe'}</p>
        {net !== 0 && <Money paise={net} className={cn('text-3xl font-medium tracking-tight', !coverUrl && (net > 0 ? 'text-good' : 'text-bad'))} />}
        <div className="mt-5 flex flex-wrap gap-2">
          <Button icon={<HandCoins className="size-4" />} onClick={() => openSettle({ kind: 'group', groupId: gid })}>
            Settle up
          </Button>
          <Button variant="secondary" icon={<Plus className="size-4" />} onClick={() => openAdd(gid ? { groupId: gid } : {})}>
            Add expense
          </Button>
        </div>
      </section>

      <div className="rail">
        {gid && (
          <>
            <button type="button" className="chip" onClick={() => setSheet('people')}>
              <UserPlus className="size-4" /> Add people
            </button>
            <button type="button" className="chip" onClick={() => setSheet('board')}>
              <NotebookPen className="size-4" /> Whiteboard
            </button>
            <button type="button" className="chip" onClick={() => setSheet('day')}>
              <CalendarClock className="size-4" /> {g?.settle_up_day ? `The ${ordinalDay(g.settle_up_day)}` : 'Settle-up day'}
            </button>
          </>
        )}
        <Link to={`/insights?group=${gid ?? NO_GROUP}`} className="chip">
          <BarChart3 className="size-4" /> Charts
        </Link>
        <button type="button" className="chip" onClick={() => downloadCsv(L, { groupId: gid }, name)}>
          <Download className="size-4" /> Export
        </button>
      </div>

      {gid && memberIds.length < 2 && (
        <Notice>
          <strong>It is just you in here.</strong> Add somebody to split with.{' '}
          <button type="button" className="font-medium text-brand-ink hover:underline" onClick={() => setSheet('people')}>
            Add people
          </button>
        </Notice>
      )}

      <Segmented
        className="flex w-full"
        value={pane}
        onChange={setPane}
        options={[
          { value: 'expenses', label: 'Expenses' },
          { value: 'balances', label: 'Balances' },
          { value: 'totals', label: 'Totals' },
        ]}
      />

      <WaitingPayments groupId={gid} />
      <WaitingBills groupId={gid} />

      {pane === 'expenses' && <ExpensesPane gid={gid} />}
      {pane === 'balances' && <BalancesPane gid={gid} summary={summary} me={me} />}
      {pane === 'totals' && <TotalsPane summary={summary} memberIds={memberIds} />}

      {g && sheet === 'people' && <AddMembersSheet group={g} onClose={close} onInvite={() => setSheet('invite')} />}
      {g && sheet === 'day' && <SettleDaySheet group={g} onClose={close} />}
      {g && sheet === 'board' && <WhiteboardSheet group={g} onClose={close} />}
      <InviteSheet open={!!g && sheet === 'invite'} onClose={close} group={g ?? undefined} />
    </div>
  )
}

function ExpensesPane({ gid }: { gid: Uuid | null }) {
  const { L, me, person, refresh } = useAppData()
  const [unfolded, setUnfolded] = useState(false)

  // Expenses and payments in one list, so squaring up leaves its trace on
  // the very screen where the group's balance is read.
  const items = useMemo<Item[]>(() => {
    const expenses: Item[] = L.expenses
      .filter((e) => (e.group_id ?? null) === gid)
      .map((e) => ({ kind: 'expense', id: e.id, e, date: e.expense_date, sortKey: `${e.expense_date}T${e.created_at ?? ''}`, delta: myDeltaOn(e, me) }))
    return [...expenses, ...groupSettlements(L, gid)].sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0))
  }, [L, gid, me])
  const undoable = useMemo(() => undoableSettlement(L, { groupId: gid }), [L, gid])

  if (!items.length)
    return (
      <div className="card">
        <Empty icon={<Receipt className="size-6" />} title="No expenses yet">
          Add the first one and everyone’s balance appears.
        </Empty>
      </div>
    )

  const cutoff = settledCutoff(items)
  const hidden = items.length - cutoff
  const payment = (it: GroupSettlementItem) => {
    const to = it.toUser === me ? 'you' : person(it.toUser).full_name
    return (
      <LedgerRow
        date={it.date}
        icon={<PaymentIcon />}
        title={it.fromUser === me ? `You paid ${to}` : `${person(it.fromUser).full_name} paid ${to}`}
        sub={it.note || 'Settled up'}
        tone="flat"
        label="payment"
        value={<Money paise={it.amount} />}
        pending={it.id.startsWith('local-')}
        action={
          undoable?.id === it.id && (
            <button type="button" className="chip" onClick={() => undoSettlement([it.id], it.amount, refresh)}>
              Undo
            </button>
          )
        }
      />
    )
  }
  return (
    <div>
      <ByMonth rows={unfolded ? items : items.slice(0, cutoff)} date={(it) => it.date} render={(it) => (it.kind === 'expense' ? <ExpenseRow e={it.e} /> : payment(it))} />
      <SettledFold hidden={hidden} open={unfolded} onToggle={() => setUnfolded(!unfolded)} />
    </div>
  )
}

function BalancesPane({ gid, summary, me }: { gid: Uuid | null; summary: GroupSummary; me: Uuid }) {
  const { L, person } = useAppData()
  const paybacks = useMemo(() => groupPaybacks(L, gid), [L, gid])
  const [picked, setPicked] = useState<Uuid | null>(null)
  const ids = Object.keys(summary.nets).sort((a, b) => summary.nets[b] - summary.nets[a])
  return (
    <>
      <div className="card divide-y divide-line overflow-hidden">
        {ids.map((id) => {
          const v = summary.nets[id]
          const body = (
            <>
              <Avatar id={id} />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 font-medium">{person(id).full_name}</span>
                {id !== me && v !== 0 && <span className="block text-xs text-ink-3">Tap to settle or remind</span>}
              </span>
              <Balance net={v} owed={id === me ? 'are owed' : 'is owed'} owe={id === me ? 'owe' : 'owes'} />
            </>
          )
          // Nothing to do about your own row, or one already square.
          return id === me || v === 0 ? (
            <div key={id} className="flex items-center gap-3 px-4 py-3">
              {body}
            </div>
          ) : (
            <button key={id} type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2" onClick={() => setPicked(id)}>
              {body}
            </button>
          )
        })}
      </div>
      {paybacks.length > 0 && (
        <section className="mt-6">
          <SectionTitle>Paid back here so far</SectionTitle>
          <div className="card divide-y divide-line overflow-hidden">
            {paybacks.map((p) => (
              <div key={`${p.from}|${p.to}`} className="flex items-center gap-3 px-4 py-3">
                <Avatar id={p.from} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 font-medium">
                    {person(p.from).full_name} paid {p.to === me ? 'you' : person(p.to).full_name}
                  </span>
                  {p.count > 1 && <span className="block text-xs text-ink-3">{p.count} payments</span>}
                </span>
                <Money paise={p.paise} className="font-medium" />
              </div>
            ))}
          </div>
        </section>
      )}
      {picked && <MemberSheet gid={gid} id={picked} onClose={() => setPicked(null)} />}
    </>
  )
}

function MemberSheet({ gid, id, onClose }: { gid: Uuid | null; id: Uuid; onClose: () => void }) {
  const { L, person } = useAppData()
  const [busy, setBusy] = useState(false)
  const between = myGroupPairs(L, gid).find((pr) => pr.id === id)?.amount ?? 0
  const name = person(id).full_name

  const remind = async () => {
    setBusy(true)
    await nudge(id, gid, between, name)
    onClose()
  }
  return (
    <Sheet open onClose={onClose} title={name} size="sm">
      <p className="text-sm text-ink-2">
        {between === 0 ? (
          'Nothing is outstanding between the two of you here, even though they have a balance with others.'
        ) : (
          <>
            {between > 0 ? `${name} owes you ` : `You owe ${name} `}
            <Money paise={between} className={between > 0 ? 'font-medium text-good' : 'font-medium text-bad'} /> here.
          </>
        )}
      </p>
      <div className="mt-5 space-y-2">
        <Button
          className="w-full"
          icon={<HandCoins className="size-4" />}
          onClick={() => {
            onClose()
            openSettle({ kind: 'payment', friendId: id, groupId: gid, amountPaise: Math.abs(between), iPay: between < 0 })
          }}
        >
          Record a payment
        </Button>
        {between > 0 && (
          <Button variant="soft" className="w-full" icon={<BellRing className="size-4" />} loading={busy} onClick={remind}>
            Send a reminder
          </Button>
        )}
      </div>
    </Sheet>
  )
}

function TotalsPane({ summary, memberIds }: { summary: GroupSummary; memberIds: Uuid[] }) {
  return (
    <div className="space-y-4">
      <div className="card card-pad text-center">
        <p className="text-sm text-ink-3">Spent in total</p>
        <Money paise={summary.total} className="text-3xl font-medium" />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TotalsColumn title="Who paid" map={summary.paid} ids={memberIds} />
        <TotalsColumn title="Whose share" map={summary.owed} ids={memberIds} />
      </div>
    </div>
  )
}

function TotalsColumn({ title, map, ids }: { title: string; map: Record<Uuid, number>; ids: Uuid[] }) {
  const { person } = useAppData()
  const sorted = [...ids].sort((a, b) => (map[b] ?? 0) - (map[a] ?? 0))
  const top = Math.max(1, ...sorted.map((id) => map[id] ?? 0))
  return (
    <section className="card card-pad">
      <h2 className="mb-3 font-medium">{title}</h2>
      <div className="space-y-3">
        {sorted.map((id) => (
          <div key={id}>
            <div className="mb-1 flex justify-between gap-3 text-sm">
              <span className="truncate text-ink-2">{person(id).full_name}</span>
              <Money paise={map[id] ?? 0} className="font-medium" />
            </div>
            <Progress value={(map[id] ?? 0) / top} tone="bg-ink-3" />
          </div>
        ))}
      </div>
    </section>
  )
}
