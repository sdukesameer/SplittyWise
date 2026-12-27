import { useState, type FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Pencil, Receipt, Repeat2, Send, Trash2, X } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { timeAgo } from '@/lib/today'
import { openEdit } from '@/lib/ui-store'
import { myDeltaOn, owedMap, paidMap } from '@/domain/balances'
import { formatDate } from '@/domain/dates'
import { money, toPaise } from '@/domain/money'
import type { Expense as ExpenseRow, Uuid } from '@/domain/types'
import { Avatar } from '@/components/Avatar'
import { Bill } from '@/components/Bill'
import { BackBar } from '@/components/BackBar'
import { Button, Empty, IconButton, Money, Spinner } from '@/components/ui'

/** Moves an expense to Trash or back. Null when it worked. */
export async function setDeleted(id: Uuid, deleted: boolean): Promise<string | null> {
  const { error } = await supabase.rpc('set_expense_deleted', { p_expense_id: id, p_deleted: deleted })
  return error?.message ?? null
}

export default function Expense() {
  const { id = '' } = useParams()
  const { L } = useAppData()
  const e = L.expenses.find((x) => x.id === id)
  if (!e)
    return (
      <div className="mx-auto max-w-2xl">
        <BackBar to="/" label="Home" />
        <div className="card">
          <Empty icon={<Receipt className="size-6" />} title="This expense is gone">
            It was deleted, or you are no longer part of it. Deleted expenses wait in Trash for thirty days.
          </Empty>
        </div>
      </div>
    )
  return <Detail key={id} e={e} />
}

function Detail({ e }: { e: ExpenseRow }) {
  const { L, me, person, firstName, refresh } = useAppData()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const paid = paidMap(e)
  const owed = owedMap(e)
  const payers = Object.keys(paid).filter((id) => paid[id] > 0)
  const people = [...new Set([...Object.keys(owed), ...payers])].sort((a, b) => (owed[b] ?? 0) - (owed[a] ?? 0))
  const delta = myDeltaOn(e, me)
  const group = e.group_id ? L.groups[e.group_id] : null
  const items = Array.isArray(e.items) ? e.items : []
  const mine = people.includes(me)

  const remove = async () => {
    setBusy(true)
    const problem = await setDeleted(e.id, true)
    if (problem) {
      setBusy(false)
      return toast(problem, 'error')
    }
    navigate(group ? `/groups/${group.id}` : '/', { replace: true })
    void refresh()
    toast(`Deleted "${e.description}"`, 'success', {
      action: {
        label: 'Undo',
        onClick: () =>
          void setDeleted(e.id, false).then(async (undoProblem) => {
            if (undoProblem) return toast(undoProblem, 'error')
            await refresh()
            toast('Restored')
          }),
      },
    })
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <BackBar to={group ? `/groups/${group.id}` : '/'} label={group?.name ?? 'Home'}>
        <IconButton label="Edit" onClick={() => openEdit(e.id)}>
          <Pencil className="size-4.5" />
        </IconButton>
        <IconButton label="Delete" className="hover:text-bad" disabled={busy} onClick={remove}>
          <Trash2 className="size-4.5" />
        </IconButton>
      </BackBar>

      <Bill
        stub={
          <p className="font-medium">
            {!mine ? (
              'You are not in this one'
            ) : delta === 0 ? (
              'This changed nothing between you'
            ) : (
              <span className="bill-line">
                <span>{delta > 0 ? 'You lent' : payers.length === 1 ? `You owe ${firstName(e.payer_id)}` : 'You owe'}</span>
                <Money paise={delta} className={delta > 0 ? 'text-good' : 'text-bad'} />
              </span>
            )}
          </p>
        }
      >
        <div className="flex items-start gap-3">
          <span aria-hidden className="text-2xl leading-7">
            {e.emoji || <Receipt className="mt-0.5 size-6" />}
          </span>
          <h1 className="min-w-0 text-lg break-words">{e.description}</h1>
        </div>
        <Money paise={toPaise(e.amount)} className="mt-3 block text-4xl font-medium tracking-tight" />
        <p className="mt-2 text-sm text-ink-2">
          {payers.length > 1 ? `${payers.length} people paid` : e.payer_id === me ? 'You paid' : `${person(e.payer_id).full_name} paid`} · {formatDate(e.expense_date)}
          {group && ` · ${group.name}`}
        </p>
      </Bill>

      <section className="card divide-y divide-line overflow-hidden">
        {people.map((id) => (
          <div key={id} className="flex items-center gap-3 px-4 py-3">
            <Avatar id={id} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{person(id).full_name}</span>
              {paid[id] > 0 && <span className="block text-xs text-ink-3">paid <Money paise={paid[id]} /></span>}
            </span>
            <span className="text-right text-sm">
              <span className="block text-[11px] text-ink-3">share</span>
              <Money paise={owed[id] ?? 0} className="font-medium" />
            </span>
          </div>
        ))}
      </section>

      {items.length > 0 && (
        <section>
          <h2 className="mb-2 px-1 text-sm font-medium text-ink-2">What was in it</h2>
          <div className="card divide-y divide-line overflow-hidden">
            {items.map((r, i) => (
              <div key={i} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {r.name}
                    {r.qty > 1 && ` ×${r.qty}`}
                  </span>
                  <span className="block truncate text-xs text-ink-3">{r.kind === 'fee' ? 'shared by what each person ordered' : r.who?.length ? r.who.map(firstName).join(', ') : 'nobody'}</span>
                </span>
                <Money paise={r.totalPaise} className="font-medium" />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* The scanner's note only repeats the list above. */}
      {e.notes && !(items.length && e.notes.startsWith('Itemised')) && <p className="card card-pad text-sm whitespace-pre-wrap text-ink-2">{e.notes}</p>}

      <Comments expenseId={e.id} />
      <History expenseId={e.id} />
      <p className="px-1 text-center text-xs text-ink-3">
        Added by {e.created_by === me ? 'you' : person(e.created_by).full_name}
        {e.created_at && ` on ${new Date(e.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}`}
      </p>
    </div>
  )
}

/* ------------------------------- comments -------------------------------- */

function Comments({ expenseId }: { expenseId: Uuid }) {
  const { me, person } = useAppData()
  const qc = useQueryClient()
  const key = ['comments', expenseId]
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const { data, error } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await supabase.from('expense_comments').select('id, author_id, body, created_at').eq('expense_id', expenseId).order('created_at', { ascending: true })
      if (error) throw error
      return data as { id: Uuid; author_id: Uuid; body: string; created_at: string }[]
    },
  })

  const post = async (ev: FormEvent) => {
    ev.preventDefault()
    const body = text.trim()
    if (!body || busy) return
    setBusy(true)
    const { error } = await supabase.from('expense_comments').insert({ expense_id: expenseId, author_id: me, body })
    setBusy(false)
    if (error) return toast(error.message, 'error')
    setText('')
    void qc.invalidateQueries({ queryKey: key })
  }
  const drop = async (id: Uuid) => {
    const { error } = await supabase.from('expense_comments').delete().eq('id', id)
    if (error) return toast(error.message, 'error')
    void qc.invalidateQueries({ queryKey: key })
  }

  return (
    <section>
      <h2 className="mb-2 px-1 text-sm font-medium text-ink-2">Comments</h2>
      <div className="card card-pad space-y-4">
        {error ? (
          <p className="text-sm text-ink-3">Could not load the comments.</p>
        ) : !data ? (
          <Spinner />
        ) : (
          !data.length && <p className="text-sm text-ink-3">None yet. Useful for saying what a share actually covered.</p>
        )}
        {data?.map((c) => (
          <div key={c.id} className="flex gap-3">
            <Avatar id={c.author_id} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="text-xs text-ink-3">
                <span className="font-medium text-ink-2">{person(c.author_id).full_name}</span> · {timeAgo(c.created_at)}
              </p>
              <p className="text-sm break-words whitespace-pre-wrap">{c.body}</p>
            </div>
            {c.author_id === me && (
              <IconButton label="Delete this comment" className="size-8" onClick={() => drop(c.id)}>
                <X className="size-4" />
              </IconButton>
            )}
          </div>
        ))}
        <form onSubmit={post} className="flex gap-2">
          <input className="field" maxLength={500} placeholder="Say something about this" aria-label="Comment" value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" aria-label="Send" loading={busy} disabled={!text.trim()} icon={<Send className="size-4" />} />
        </form>
      </div>
    </section>
  )
}

/* ------------------------------ what changed ----------------------------- */

const LABELS: Record<string, string> = { amount: 'Amount', description: 'Description', payer: 'Paid by', group: 'Group', date: 'Date', split: 'Split' }

function History({ expenseId }: { expenseId: Uuid }) {
  const { L, person } = useAppData()
  const { data } = useQuery({
    queryKey: ['history', expenseId],
    queryFn: async () => {
      const { data } = await supabase.from('expense_history').select('id, actor_id, changed_at, changes').eq('expense_id', expenseId).order('changed_at', { ascending: false }).limit(20)
      return (data ?? []) as { id: Uuid; actor_id: Uuid; changed_at: string; changes: Record<string, { from: unknown; to: unknown }> }[]
    },
  })
  if (!data?.length) return null

  const show = (field: string, v: unknown): string => {
    if (field === 'amount') return money(toPaise(String(v ?? 0)))
    if (field === 'payer') return person(String(v)).full_name
    if (field === 'group') return v ? (L.groups[String(v)]?.name ?? 'a group') : 'no group'
    if (field === 'date' && v) return formatDate(String(v))
    return typeof v === 'object' && v ? 'changed' : String(v ?? 'nothing')
  }
  return (
    <section>
      <h2 className="mb-2 px-1 text-sm font-medium text-ink-2">What changed</h2>
      <div className="card divide-y divide-line overflow-hidden">
        {data.map((h) => (
          <div key={h.id} className="flex gap-3 px-4 py-3 text-sm">
            <Repeat2 className="mt-0.5 size-4 shrink-0 text-ink-3" />
            <div className="min-w-0 flex-1">
              <p className="text-xs text-ink-3">
                {person(h.actor_id).full_name} · {timeAgo(h.changed_at)}
              </p>
              {Object.entries(h.changes ?? {}).map(([field, c]) => (
                <p key={field} className="break-words">
                  <span className="text-ink-2">{LABELS[field] ?? field}: </span>
                  <span className="text-ink-3 line-through">{show(field, c.from)}</span> <ArrowRight className="inline size-3.5 text-ink-3" aria-label="to" /> {show(field, c.to)}
                </p>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
