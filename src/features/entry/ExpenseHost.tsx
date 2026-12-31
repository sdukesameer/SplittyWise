import { useMemo, useRef, useState } from 'react'
import { BellRing, CalendarDays, Mic, Repeat, ScanLine, StickyNote, Tag, UserRound, UserPlus, Users } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { useAuth } from '@/lib/auth'
import { useSendId } from '@/lib/once'
import { queue } from '@/lib/outbox'
import { errorMessage, isOfflineError, supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { today } from '@/lib/today'
import { closeAdd, closeEdit, useUi, type AddPrefill } from '@/lib/ui-store'
import { formatDate } from '@/domain/dates'
import { money, rupees, toPaise } from '@/domain/money'
import { formShows } from '@/domain/people'
import { firstRepeat } from '@/domain/recurring'
import { findDuplicate, frequentExpenses, pastDescriptions } from '@/domain/templates'
import type { Expense, Ledger } from '@/domain/types'
import { AmountInput, parseAmount } from '@/components/AmountInput'
import { Button, Empty, Notice, PickerRow, Sheet, Spinner } from '@/components/ui'
import { AddFriendSheet } from '@/features/friends/AddFriendSheet'
import { InviteSheet } from '@/features/invite/InviteSheet'
import { blankForm, categoryNow, fromBill, fromExpense, repeatText, toArgs, withDescription, withFriends, withGroup, withSuggestion, withTemplate, type Args, type FormState } from './form'
import { askNames } from '@/features/recurring/rule'
import { AskSheet, CategorySheet, EmojiSheet, NoteSheet, PayerSheet, RepeatSheet, TargetSheet } from './pickers'
import { Scanner } from './Scanner'
import { SplitEditor } from './SplitEditor'
import { listen, voiceAvailable } from './voice'

/** The add and edit forms, opened from anywhere through ui-store. */
export function ExpenseHost() {
  const { add, edit } = useUi()
  const { L, me } = useAppData()
  const editing = edit ? L.expenses.find((e) => e.id === edit) : undefined
  if (add) {
    // A bill may be somebody's own, and has its people already.
    if (!add.bill && !L.friendIds.length && !Object.keys(L.groups).length) return <NobodyYet />
    return <ExpenseSheet key={add.bill?.id ?? 'add'} initial={openWith(add, L)} scanFirst={add.scan} onClose={closeAdd} />
  }
  if (editing) return <ExpenseSheet key={editing.id} initial={fromExpense(editing, me)} onClose={closeEdit} />
  return null
}

function openWith(add: AddPrefill, L: Ledger): FormState {
  if (add.bill) return fromBill(add.bill, L)
  const f = blankForm(L.me, today())
  if (add.groupId && L.groups[add.groupId]) return withGroup(f, L, add.groupId)
  if (add.friendId) return withFriends(f, L, [add.friendId])
  return f
}

function NobodyYet() {
  const [step, setStep] = useState<'ask' | 'friend' | 'invite'>('ask')
  if (step === 'friend') return <AddFriendSheet open onClose={closeAdd} onInvite={() => setStep('invite')} />
  if (step === 'invite') return <InviteSheet open onClose={closeAdd} />
  return (
    <Sheet open onClose={closeAdd} size="sm">
      <Empty
        icon={<UserPlus className="size-6" />}
        title="Nobody to split with yet"
        action={
          <div className="flex flex-col gap-2">
            <Button onClick={() => setStep('friend')}>Add a friend</Button>
            <Button variant="ghost" onClick={() => setStep('invite')}>
              Invite with a link
            </Button>
          </div>
        }
      >
        Add a friend first, then you can split an expense with them.
      </Empty>
    </Sheet>
  )
}

type Picker = 'target' | 'payer' | 'emoji' | 'category' | 'repeat' | 'ask' | 'note' | 'scan'

function ExpenseSheet({ initial, scanFirst, onClose }: { initial: FormState; scanFirst?: boolean; onClose: () => void }) {
  const { L, me, person, firstName, refresh } = useAppData()
  const { profile } = useAuth()
  const [f, setF] = useState(initial)
  const [picker, setPicker] = useState<Picker | null>(scanFirst ? 'scan' : null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** The expense already asked about: pressing save again adds it anyway. */
  const [accepted, setAccepted] = useState('')
  const amountRef = useRef<HTMLInputElement>(null)
  const sendId = useSendId()

  const templates = useMemo(() => (initial.id || initial.bill ? [] : frequentExpenses(L, 5)), [L, initial.id, initial.bill])
  const past = useMemo(() => pastDescriptions(L, 200), [L])
  const shows = (key: string) => formShows(profile, key)
  const set = (next: FormState) => {
    setF(next)
    setError(null)
  }
  const close = () => setPicker(null)

  const shape = [f.amountPaise, f.date, f.groupId ?? '', [...f.people].sort().join()].join('|')
  const asking = !f.id && accepted === shape

  const suggest = () => {
    // A bill's amount is what is being asked for: last time's is not it.
    if (f.id || f.bill) return
    const typed = f.description.trim().toLowerCase()
    const hit = typed && past.find((t) => t.description.toLowerCase() === typed)
    if (hit) set(withSuggestion(f, L, hit))
  }

  const save = async () => {
    if (busy) return
    const sent = toArgs(f, L)
    if ('problem' in sent) return setError(sent.problem)
    // Whoever was to be asked has been taken off it: say so, rather than
    // repeat this amount every month.
    if (!f.id && f.repeat && f.ask && !f.ask.some((id) => f.people.includes(id))) return setError('Choose who to remind for the next amount.')
    const args: Args = f.id ? sent.args : { ...sent.args, p_id: f.bill ?? sendId(sent.args) }

    // The same amount on the same day between the same people is usually one
    // bill entered twice, often by two people. Asked once.
    if (!f.id && !asking) {
      const twin = findDuplicate(L, { amountPaise: f.amountPaise, date: f.date, groupId: f.groupId, people: f.people })
      if (twin) {
        setAccepted(shape)
        const by = twin.pending ? 'waiting to sync' : `added by ${twin.created_by === me ? 'you' : firstName(twin.created_by)}`
        return setError(`Already added? ${money(f.amountPaise)} for "${twin.description}" on the same day with the same people, ${by}. Add it anyway if this is a second one.`)
      }
    }

    setBusy(true)
    setError(null)
    let problem: unknown = null
    try {
      problem = (await supabase.rpc(f.id ? 'update_expense' : 'create_expense', args)).error
    } catch (thrown) {
      problem = thrown
    }
    if (problem) {
      // Edits are not queued: merging two offline edits of one row is a
      // problem worth not having.
      if (!f.id && isOfflineError(problem)) {
        try {
          await queue('create_expense', args, optimistic(f, args, me))
          onClose()
          void refresh()
          toast('Saved on this device. It will sync when you reconnect', 'info')
          return
        } catch {
          /* storage is blocked here: say it failed rather than lose it */
        }
      }
      setBusy(false)
      return setError(errorMessage(problem))
    }

    // Filled in earlier from another device: the first amount stands.
    const stands = f.bill ? (await supabase.from('expenses').select('amount').eq('id', f.bill).maybeSingle()).data : null
    const next = !f.id && f.repeat ? await createRepeat(f, args, me) : null
    onClose()
    void refresh()
    if (stands && toPaise(stands.amount as string) !== f.amountPaise) toast(`You had already added this as ${money(toPaise(stands.amount as string))}. Edit that expense if it is wrong.`, 'warning')
    else if (next && 'problem' in next) toast(`Saved, but the repeat was not: ${next.problem}`, 'error')
    else toast(f.id ? 'Expense updated' : next ? `Added. Next: ${next.description}, ${formatDate(next.next_run)}` : 'Expense added')
  }

  const others = f.people.filter((id) => id !== me)
  const targetText = f.groupId
    ? `Everyone in ${L.groups[f.groupId]?.name ?? 'the group'}`
    : !others.length
      ? 'Just you'
      : others.length <= 2
        ? others.map((id) => person(id).full_name.split(' ')[0]).join(' and ')
        : `${others.length} people`

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title={f.id ? 'Edit expense' : f.bill ? 'Add the amount' : 'Add an expense'}
        footer={
          <div>
            {error && (
              <Notice tone={asking ? 'warn' : 'bad'} className="mb-3">
                <span role="alert">{error}</span>
              </Notice>
            )}
            <Button size="lg" className="w-full" loading={busy} onClick={save}>
              {f.id ? 'Save changes' : asking ? 'Add it anyway' : 'Add expense'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {templates.length > 0 && (
            <div className="rail -mx-5 px-5" aria-label="Enter again">
              {templates.map((t) => (
                <button key={`${t.description}|${t.groupId}|${t.amountPaise}`} type="button" className="chip" onClick={() => set(withTemplate(f, L, t))}>
                  {t.emoji} {t.description} · {money(t.amountPaise)}
                </button>
              ))}
            </div>
          )}

          {/* What it was for, then how much: the order people say it in. */}
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Change the icon" className="grid size-12 shrink-0 place-items-center rounded-lg border border-line bg-surface-2 text-2xl transition-colors hover:bg-surface-3" onClick={() => setPicker('emoji')}>
              {f.emoji}
            </button>
            <input
              className="field h-12"
              maxLength={80}
              enterKeyHint="next"
              autoComplete="off"
              list="past-descriptions"
              placeholder="What was it for?"
              aria-label="Description"
              value={f.description}
              data-autofocus={initial.id || initial.bill || scanFirst ? undefined : true}
              onChange={(e) => set(withDescription(f, e.target.value))}
              onBlur={suggest}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                amountRef.current?.focus()
              }}
            />
            <datalist id="past-descriptions">
              {past.map((t) => (
                <option key={t.description} value={t.description} />
              ))}
            </datalist>
            {voiceAvailable && (
              <MicButton
                onHeard={(h) => {
                  let next = h.description ? withDescription(f, h.description) : f
                  if (h.amountPaise) next = { ...next, amountPaise: h.amountPaise, amountText: rupees(h.amountPaise) }
                  set(next)
                  toast(`Heard "${h.said}"${h.amountPaise ? '' : ', with no amount in it'}`, h.amountPaise ? 'success' : 'info')
                }}
              />
            )}
          </div>

          <AmountInput autoFocus={!!initial.bill} inputRef={amountRef} text={f.amountText} onText={(text) => set({ ...f, amountText: text, amountPaise: parseAmount(text) })} onEnter={save} />

          <div className="divide-y divide-line overflow-hidden rounded-lg border border-line">
            <PickerRow icon={<Users className="size-4" />} label="Split with" value={targetText} empty={f.people.length < 2} onClick={() => setPicker('target')} />
            <PickerRow
              icon={<UserRound className="size-4" />}
              label="Paid by"
              value={f.payers ? `${Object.values(f.payers).filter((v) => v > 0).length} people` : f.payerId === me ? 'You' : person(f.payerId).full_name}
              onClick={() => (f.people.length < 2 ? setPicker('target') : setPicker('payer'))}
            />
            <label className="flex items-center gap-3 px-4 py-2 text-sm">
              <CalendarDays className="size-4 text-ink-3" />
              <span className="text-ink-2">Date</span>
              <input type="date" className="ml-auto bg-transparent py-1 text-right font-medium outline-none" max={today()} value={f.date} onChange={(e) => set({ ...f, date: e.target.value || today() })} />
            </label>
          </div>

          <SplitEditor f={f} set={set} />

          {(shows('category') || shows('repeat') || shows('note') || shows('scan') || !!f.items?.length) && (
            <div className="divide-y divide-line overflow-hidden rounded-lg border border-line">
              {shows('category') && <PickerRow icon={<Tag className="size-4" />} label="Category" value={categoryNow(f)} onClick={() => setPicker('category')} />}
              {shows('repeat') && !f.id && !f.bill && <PickerRow icon={<Repeat className="size-4" />} label="Repeats" value={repeatText(f)} empty={!f.repeat} onClick={() => setPicker('repeat')} />}
              {f.repeat && (
                <PickerRow icon={<BellRing className="size-4" />} label="Next amount" value={f.ask ? `Ask ${askNames(f.ask, me, firstName, true)}` : 'The same'} empty={!f.ask} onClick={() => setPicker('ask')} />
              )}
              {/* Hidden in Account, but never for one already itemised. */}
              {(shows('scan') || !!f.items?.length) && (
                <PickerRow icon={<ScanLine className="size-4" />} label="Receipt" value={f.items?.length ? `${f.items.length} ${f.items.length === 1 ? 'item' : 'items'}` : 'Scan to itemise'} empty={!f.items?.length} onClick={() => setPicker('scan')} />
              )}
              {shows('note') && <PickerRow icon={<StickyNote className="size-4" />} label="Note" value={f.note || 'Add a note'} empty={!f.note} onClick={() => setPicker('note')} />}
            </div>
          )}
        </div>
      </Sheet>

      {picker === 'target' && <TargetSheet f={f} set={set} onClose={close} />}
      {picker === 'payer' && <PayerSheet f={f} set={set} onClose={close} />}
      {picker === 'emoji' && <EmojiSheet value={f.emoji} onPick={(emoji) => set({ ...f, emoji, emojiManual: true })} onClose={close} />}
      {picker === 'category' && <CategorySheet f={f} set={set} onClose={close} />}
      {picker === 'repeat' && <RepeatSheet f={f} set={set} onClose={close} />}
      {picker === 'ask' && <AskSheet f={f} set={set} onClose={close} />}
      {picker === 'note' && <NoteSheet f={f} set={set} onClose={close} />}
      {picker === 'scan' && (
        <Scanner
          people={f.people}
          items={f.items}
          onClose={close}
          onApply={(r) => {
            const named = f.description.trim() ? f : withDescription(f, `Order · ${r.items.length} ${r.items.length === 1 ? 'item' : 'items'}`)
            set({ ...named, amountPaise: r.grandTotal, amountText: rupees(r.grandTotal), mode: 'exact', exact: r.totals, included: {}, percent: {}, shares: {}, adjust: {}, autofilled: null, note: r.note, items: r.items })
            close()
            toast('Itemised. Shares filled in')
          }}
        />
      )}
    </>
  )
}

function MicButton({ onHeard }: { onHeard: (h: NonNullable<Awaited<ReturnType<typeof listen>['heard']>>) => void }) {
  const [stop, setStop] = useState<(() => void) | null>(null)
  const start = async () => {
    const session = listen()
    setStop(() => session.stop)
    try {
      const heard = await session.heard
      if (heard) onHeard(heard)
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setStop(null)
    }
  }
  return (
    <button
      type="button"
      aria-label={stop ? 'Stop listening' : 'Say it instead'}
      title={stop ? 'Listening. Try "chai forty rupees"' : 'Say it instead'}
      className={`grid size-12 shrink-0 place-items-center rounded-lg border border-line transition-colors ${stop ? 'animate-pulse-ring bg-bad text-bg' : 'bg-surface-2 text-ink-2 hover:bg-surface-3'}`}
      onClick={() => (stop ? stop() : void start())}
    >
      {stop ? <Spinner className="text-bg" /> : <Mic className="size-4.5" />}
    </button>
  )
}

/** The row to show until the real one exists. */
function optimistic(f: FormState, args: Args, me: string): Expense {
  return {
    id: '',
    group_id: f.groupId,
    payer_id: f.payerId,
    amount: args.p_amount,
    description: args.p_description,
    emoji: f.emoji,
    category: args.p_category,
    split_mode: f.mode,
    notes: f.note || null,
    items: f.items ?? null,
    expense_date: f.date,
    created_at: new Date().toISOString(),
    created_by: me,
    expense_splits: args.p_splits,
    expense_payers: args.p_payers ?? [{ user_id: f.payerId, amount: args.p_amount }],
    pending: true,
    ...(f.bill && { fills: f.bill }),
  }
}

/** The rule posts the next one; today's has just been added. */
async function createRepeat(f: FormState, args: Args, me: string) {
  const first = firstRepeat(f.date, f.repeat!, f.repeat === 'monthly' ? f.repeatAnchor : null, args.p_description)
  const ask = f.ask?.filter((id) => f.people.includes(id))
  const { error } = await supabase.from('recurring_expenses').insert({
    group_id: f.groupId,
    payer_id: f.payerId,
    amount: args.p_amount,
    description: first.description,
    emoji: f.emoji,
    category: args.p_category,
    split_mode: f.mode,
    splits: args.p_splits,
    payers: ask?.length ? null : args.p_payers,
    // Left out for an ordinary one.
    ...(ask?.length && { ask }),
    notes: f.note || null,
    cadence: f.repeat,
    day_of_month: first.day_of_month,
    next_run: first.next_run,
    created_by: me,
  })
  return error ? { problem: error.message } : first
}
