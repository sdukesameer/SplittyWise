import { useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { BarChart3, BellRing, Download, HandCoins, Pencil, Plus, Receipt, Share2, UserMinus } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { confirmDialog } from '@/lib/confirm'
import { downloadCsv, shareText } from '@/lib/share'
import { supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { openAdd, openSettle } from '@/lib/ui-store'
import { sharedGroups } from '@/domain/balances'
import { pairLedger, settledCutoff, undoableSettlement, type PairItem } from '@/domain/history'
import { money } from '@/domain/money'
import { paidTo, type PaidTotal } from '@/domain/payments'
import { nudge, undoSettlement } from '@/features/settle/actions'
import { GroupParts } from '@/features/settle/GroupParts'
import { WaitingPayments } from '@/features/settle/WaitingPayments'
import { Avatar } from '@/components/Avatar'
import { BackBar } from '@/components/BackBar'
import { ByMonth, LedgerRow, PaymentIcon, SettledFold } from '@/components/rows'
import { Balance, Button, Empty, Field, Money, SectionTitle, Sheet } from '@/components/ui'

export default function Friend() {
  const { id = '' } = useParams()
  // Keyed, so the fold and the rename sheet start fresh for each person.
  return <FriendPage key={id} id={id} />
}

function FriendPage({ id }: { id: string }) {
  const { me, L, nets, person, firstName, refresh } = useAppData()
  const navigate = useNavigate()
  const [unfolded, setUnfolded] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [reminding, setReminding] = useState(false)

  const p = person(id)
  const first = firstName(id)
  const net = nets[id]?.net ?? 0
  const items = useMemo(() => pairLedger(L, id), [L, id])
  const groups = useMemo(() => sharedGroups(L, id), [L, id])
  const undoable = useMemo(() => undoableSettlement(L, { friendId: id }), [L, id])
  const theyPaid = useMemo(() => paidTo(L, id, me), [L, id, me])
  const iPaid = useMemo(() => paidTo(L, me, id), [L, id, me])

  if (!L.people[id] || id === me)
    return (
      <div className="mx-auto max-w-3xl">
        <BackBar to="/" label="Friends" />
        <Empty title="Nobody here">You are not connected to this person any more.</Empty>
      </div>
    )

  const cutoff = settledCutoff(items)
  const hidden = items.length - cutoff
  const visible = unfolded ? items : items.slice(0, cutoff)

  const share = () => {
    const lines = [net === 0 ? `You and ${p.full_name} are all settled up.` : net > 0 ? `${p.full_name} owes you ${money(net)}` : `You owe ${p.full_name} ${money(net)}`]
    for (const g of groups) if (g.net !== 0) lines.push(`· ${g.group.name}: ${g.net > 0 ? 'owes you' : 'you owe'} ${money(g.net)}`)
    void shareText([...lines, '', 'via SplittyWise'].join('\n'))
  }

  const remind = async () => {
    setReminding(true)
    await nudge(id, null, net, p.full_name)
    setReminding(false)
  }

  const remove = async () => {
    const ok = await confirmDialog({
      title: `Remove ${p.full_name}?`,
      message:
        net !== 0
          ? `${net > 0 ? 'They still owe you' : 'You still owe them'} ${money(net)}. Removing them does not clear that: the expenses stay on record, and the balance comes back if you add them again.`
          : 'You are settled up, so nothing is lost. Shared expenses stay on record and you can add them again any time.',
      confirmLabel: 'Remove friend',
      danger: true,
    })
    if (!ok) return
    const [a, b] = me < id ? [me, id] : [id, me]
    const { error } = await supabase.from('friendships').delete().eq('user_a', a).eq('user_b', b)
    if (error) return toast(error.message, 'error')
    navigate('/', { replace: true })
    await refresh()
    toast(`${p.full_name} removed`)
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <BackBar to="/" label="Friends" />

      <section className="card card-pad text-center">
        <Avatar id={id} size="lg" className="mx-auto" />
        <button type="button" className="group mt-3 inline-flex max-w-full items-center gap-2" onClick={() => setRenaming(true)} aria-label={`Change what you call ${p.full_name}`}>
          <h1 className="min-w-0 text-2xl font-medium">{p.full_name}</h1>
          <Pencil className="size-4 shrink-0 text-ink-3 group-hover:text-ink" />
        </button>
        {p.real_name && <p className="text-xs text-ink-3">Signed up as {p.real_name}</p>}
        <p className={`mt-2 text-lg font-medium ${net > 0 ? 'text-good' : net < 0 ? 'text-bad' : 'text-ink-3'}`}>
          {net === 0 ? 'You are all settled up' : net > 0 ? `${first} owes you ` : `You owe ${first} `}
          {net !== 0 && <Money paise={net} />}
        </p>
        {/* On a phone: Settle up across the top, the other two side by side. */}
        <div className="mt-5 grid grid-cols-2 gap-2 sm:flex sm:justify-center">
          <Button className={net > 0 ? 'col-span-2' : undefined} icon={<HandCoins className="size-4" />} onClick={() => openSettle({ kind: 'friend', friendId: id })}>
            Settle up
          </Button>
          {net > 0 && (
            <Button variant="soft" icon={<BellRing className="size-4" />} loading={reminding} onClick={remind}>
              Remind
            </Button>
          )}
          <Button variant="secondary" className="whitespace-nowrap" icon={<Plus className="size-4 max-[359px]:hidden" />} onClick={() => openAdd({ friendId: id })}>
            Add expense
          </Button>
        </div>
        <div className="rail mt-4 justify-start sm:justify-center">
          <Link to={`/insights?friend=${id}`} className="chip">
            <BarChart3 className="size-4" /> Charts
          </Link>
          <button type="button" className="chip" onClick={share}>
            <Share2 className="size-4" /> Share
          </button>
          <button type="button" className="chip" onClick={() => downloadCsv(L, { withFriend: id }, p.full_name)}>
            <Download className="size-4" /> Export
          </button>
          {L.friendIds.includes(id) && (
            <button type="button" className="chip" onClick={remove}>
              <UserMinus className="size-4" /> Remove
            </button>
          )}
        </div>
      </section>

      <WaitingPayments friendId={id} />

      {(theyPaid.count > 0 || iPaid.count > 0) && (
        <section>
          <SectionTitle>Paid so far</SectionTitle>
          <div className="card divide-y divide-line overflow-hidden">
            <PaidRow title={`${first} paid you`} paid={theyPaid} />
            <PaidRow title={`You paid ${first}`} paid={iPaid} />
          </div>
        </section>
      )}

      {groups.length > 0 && (
        <section>
          <SectionTitle>Groups you share</SectionTitle>
          <div className="card divide-y divide-line overflow-hidden">
            {groups.map((g) => (
              <Link key={g.id} to={`/groups/${g.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-2">
                <span aria-hidden className="grid size-10 place-items-center rounded-lg bg-surface-2 text-xl">
                  {g.group.emoji}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium">{g.group.name}</span>
                <Balance net={g.net} />
              </Link>
            ))}
          </div>
        </section>
      )}

      <section>
        {!items.length ? (
          <div className="card">
            <Empty icon={<Receipt className="size-6" />} title="Nothing between you yet">
              Add an expense with {first} and it shows up here.
            </Empty>
          </div>
        ) : (
          <>
            <ByMonth rows={visible} date={(it) => it.date} render={(it) => <PairRow it={it} name={p.full_name} canUndo={it.kind === 'settlement' && it.parts.some((x) => x.id === undoable?.id)} />} />
            <SettledFold hidden={hidden} open={unfolded} onToggle={() => setUnfolded(!unfolded)} />
          </>
        )}
      </section>

      {renaming && <RenameSheet id={id} onClose={() => setRenaming(false)} />}
    </div>
  )
}

/** One direction's total, and what of it went to each group. */
function PaidRow({ title, paid }: { title: string; paid: PaidTotal }) {
  if (!paid.count) return null
  return (
    <div className="px-4 py-3">
      <div className="flex justify-between gap-3 font-medium">
        <span className="min-w-0 truncate">{title}</span>
        <Money paise={paid.total} className="shrink-0 font-medium" />
      </div>
      <GroupParts className="mt-1.5" parts={paid.byGroup} />
    </div>
  )
}

function PairRow({ it, name, canUndo }: { it: PairItem; name: string; canUndo: boolean }) {
  const { L, me, refresh } = useAppData()
  const groupName = (gid: string | null) => (gid ? (L.groups[gid]?.name ?? 'A group you left') : 'Not in a group')
  const settled = it.clearsBalance && <p className="bg-good/10 px-4 py-1.5 text-center text-xs font-medium text-good">You fully settled up here</p>

  if (it.kind === 'settlement')
    return (
      <>
        <LedgerRow
          date={it.date}
          icon={<PaymentIcon />}
          title={it.delta > 0 ? `You paid ${name}` : `${name} paid you`}
          sub={it.parts.length > 1 ? `${it.parts.length} groups` : [groupName(it.parts[0].groupId), it.note].filter(Boolean).join(' · ')}
          tone="flat"
          label="payment"
          value={<Money paise={it.delta} />}
          pending={it.id.startsWith('local-')}
          action={
            canUndo && (
              <button type="button" className="chip" onClick={() => undoSettlement(it.parts.map((x) => x.id), Math.abs(it.delta), refresh)}>
                Undo
              </button>
            )
          }
        />
        {it.parts.length > 1 && <GroupParts className="px-4 pb-3 pl-28" parts={it.parts} />}
        {settled}
      </>
    )

  const group = it.groupId ? L.groups[it.groupId] : null
  const who = it.payerCount > 1 ? `${it.payerCount} people paid` : it.payerId === me ? 'You paid' : `${it.delta < 0 ? name : (L.people[it.payerId]?.full_name ?? 'Someone')} paid`
  const pending = it.id.startsWith('local-')
  return (
    <>
      <LedgerRow
        date={it.date}
        icon={it.emoji}
        title={it.title}
        sub={
          <>
            {who} <Money paise={it.total} />
            {group ? ` · ${group.name}` : ''}
          </>
        }
        tone={it.delta > 0 ? 'owed' : 'owe'}
        label={it.delta > 0 ? 'you lent' : 'you borrowed'}
        value={<Money paise={it.delta} />}
        to={pending ? undefined : `/expense/${it.id}`}
        pending={pending}
      />
      {settled}
    </>
  )
}

function RenameSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const { me, L, person, refresh } = useAppData()
  const p = person(id)
  const real = p.real_name ?? p.full_name
  const [name, setName] = useState(L.nicknames[id] ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async (value: string) => {
    setBusy(true)
    const { error } = value
      ? await supabase.from('nicknames').upsert({ user_id: me, other_id: id, nickname: value }, { onConflict: 'user_id,other_id' })
      : await supabase.from('nicknames').delete().eq('user_id', me).eq('other_id', id)
    if (error) {
      setBusy(false)
      return setError(error.message)
    }
    await refresh()
    toast(value ? `Now shown as ${value}` : 'Using their real name')
    onClose()
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void save(name.trim())
  }

  return (
    <Sheet open onClose={onClose} title="What to call them" size="sm" subtitle={`They signed up as ${real}. A name you set here is private: they are never told.`}>
      <form onSubmit={submit} className="space-y-4 pt-1">
        <Field label="Name" error={error}>
          <input className="field" maxLength={40} placeholder={real} value={name} data-autofocus onChange={(e) => setName(e.target.value)} />
        </Field>
        <Button type="submit" className="w-full" loading={busy}>
          Save
        </Button>
        {L.nicknames[id] && (
          <Button variant="ghost" className="w-full" onClick={() => save('')}>
            Use their real name
          </Button>
        )}
      </form>
    </Sheet>
  )
}
