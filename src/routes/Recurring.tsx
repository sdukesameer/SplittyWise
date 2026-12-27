import { useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Pause, Play, Repeat } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { cn } from '@/lib/cn'
import { confirmDialog } from '@/lib/confirm'
import { errorMessage, supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { today } from '@/lib/today'
import { openAdd } from '@/lib/ui-store'
import { formatDate } from '@/domain/dates'
import { money, toPaise } from '@/domain/money'
import { CADENCES, monthAnchor, repeatLabel, ruleSplitPeople, shiftMonthWords } from '@/domain/recurring'
import type { RecurringRule } from '@/domain/types'
import { catchUp, draftOf, draftSplit, issueFor, patchOf, payerIds, previewOf, touched, withAmount, withAnchor, withCadence, withDate, type RuleDraft } from '@/features/recurring/rule'
import { runDueRecurring } from '@/features/recurring/run'
import { Tick } from '@/features/groups/GroupForms'
import { AmountInput, MoneyField, parseAmount } from '@/components/AmountInput'
import { Avatar } from '@/components/Avatar'
import { BackBar } from '@/components/BackBar'
import { Button, Empty, Field, IconButton, Money, Notice, Segmented, Sheet, Spinner, Switch } from '@/components/ui'

const COLUMNS = 'id, group_id, payer_id, amount, description, emoji, category, notes, cadence, day_of_month, next_run, last_run, runs, active, splits, payers, split_mode, created_by, last_error'

export default function Recurring() {
  const { me } = useAppData()
  const qc = useQueryClient()
  const key = ['recurring', me]
  const [editing, setEditing] = useState<RecurringRule | null>(null)
  const { data, error } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await supabase.from('recurring_expenses').select(COLUMNS).order('next_run', { ascending: true })
      if (error) throw error
      return data as unknown as RecurringRule[]
    },
  })
  const reload = () => qc.invalidateQueries({ queryKey: key })

  return (
    <div className="mx-auto max-w-2xl">
      <BackBar to="/account" label="Account" />
      <p className="mb-4 px-1 text-sm text-ink-3">Added on their own just after midnight on the day, whether or not anybody has the app open. A month in the name moves with it.</p>
      {error ? (
        <div className="card">
          <Empty title="Could not load these">{errorMessage(error)}</Empty>
        </div>
      ) : !data ? (
        <div className="grid h-40 place-items-center">
          <Spinner />
        </div>
      ) : !data.length ? (
        <div className="card">
          <Empty icon={<Repeat className="size-6" />} title="Nothing repeats yet" action={<Button onClick={() => openAdd()}>Add an expense</Button>}>
            Rent, wifi, the cook. Add it once and choose Repeats.
          </Empty>
        </div>
      ) : (
        <div className="card divide-y divide-line overflow-hidden">
          {data.map((r) => (
            <RuleRow key={r.id} rule={r} onEdit={() => setEditing(r)} reload={reload} />
          ))}
        </div>
      )}
      {editing && <RuleSheet key={editing.id} rule={editing} reload={reload} onClose={() => setEditing(null)} />}
    </div>
  )
}

/** Writes to a rule. RLS returns no row for one that is somebody else's. */
async function updateRule(id: string, patch: Partial<RecurringRule>): Promise<string | null> {
  const { data, error } = await supabase.from('recurring_expenses').update(patch).eq('id', id).select('id')
  if (error) return error.message
  return data?.length ? null : 'Only the person who set this up can change it.'
}

function RuleRow({ rule, onEdit, reload }: { rule: RecurringRule; onEdit: () => void; reload: () => Promise<unknown> }) {
  const { L, me, person, firstName, refresh } = useAppData()
  const [busy, setBusy] = useState(false)
  const mine = rule.created_by === me
  const group = rule.group_id ? L.groups[rule.group_id] : null
  const n = rule.splits?.length ?? 0
  const issue = !mine
    ? ''
    : issueFor(L, rule.group_id, (rule.splits ?? []).map((s) => s.user_id), payerIds(rule), firstName) || (rule.last_error ? `The last try failed: ${rule.last_error}` : '')

  const toggle = async () => {
    setBusy(true)
    const active = !rule.active
    const next = catchUp(rule, today())
    // A fresh start: whatever failed last time is tried again.
    const problem = await updateRule(rule.id, active ? { active, last_error: null, ...next } : { active, last_error: null })
    if (problem) toast(problem, 'error')
    else {
      toast(active ? 'Resumed' : 'Paused')
      if (active && next.next_run <= today()) await runDueRecurring(refresh)
      await reload()
    }
    setBusy(false)
  }

  const face = (
    <>
      <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-lg bg-surface-2 text-xl">
        {rule.emoji || '🔁'}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 font-medium">{rule.description}</span>
        <span className="block text-xs text-ink-3">
          {repeatLabel(rule.cadence, rule.day_of_month)} · {rule.active ? `next on ${formatDate(rule.next_run)}` : 'paused'}
        </span>
        <span className="line-clamp-2 text-xs text-ink-3">
          {rule.payer_id === me ? 'You pay' : `${person(rule.payer_id).full_name} pays`}
          {group && ` · ${group.name}`} · {n} {n === 1 ? 'person' : 'people'}
          {shiftMonthWords(rule.description, 1) !== rule.description && ' · the month moves each time'}
          {!mine && ` · set up by ${firstName(rule.created_by)}`}
        </span>
        {/* Beside the text there is no room left for it on a phone. */}
        <Money paise={toPaise(rule.amount)} className="mt-1 block text-sm font-medium sm:hidden" />
        {issue && <span className="mt-1 block text-xs font-medium text-bad">{issue}</span>}
      </span>
      <Money paise={toPaise(rule.amount)} className="hidden text-sm font-medium sm:block" />
    </>
  )
  return (
    <div className={cn('flex items-center', !rule.active && 'opacity-60')}>
      {mine ? (
        <>
          <button type="button" aria-label={`Change ${rule.description}`} className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left hover:bg-surface-2" onClick={onEdit}>
            {face}
          </button>
          <IconButton label={rule.active ? 'Pause' : 'Resume'} className="mx-1.5" disabled={busy} onClick={toggle}>
            {rule.active ? <Pause className="size-4" /> : <Play className="size-4" />}
          </IconButton>
        </>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3">{face}</div>
      )}
    </div>
  )
}

const MODE_WORDS: Partial<Record<RecurringRule['split_mode'], string>> = { percent: 'percentages', shares: 'shares', adjust: 'adjustments' }

function RuleSheet({ rule, reload, onClose }: { rule: RecurringRule; reload: () => Promise<unknown>; onClose: () => void }) {
  const { L, me, person, firstName, refresh } = useAppData()
  const now = today()
  const [d, setD] = useState(() => draftOf(rule, now))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const date = useRef<HTMLInputElement>(null)

  const { ids: people, gone } = useMemo(() => ruleSplitPeople(L, rule.group_id, (rule.splits ?? []).map((s) => s.user_id)), [L, rule])
  const set = (next: RuleDraft) => {
    setD(next)
    setError(null)
  }
  const result = draftSplit(rule, d, people, L)
  const inIt = people.filter((id) => (result.byUser[id] ?? 0) > 0)
  const issue = issueFor(L, rule.group_id, inIt, payerIds(rule), firstName)

  const setMode = (mode: RuleDraft['mode']) => {
    const t = touched(rule, d, people, L)
    const shares = result.byUser
    if (mode === 'exact') return set({ ...t, mode, exact: { ...shares } })
    const anyone = people.some((id) => shares[id] > 0)
    set({ ...t, mode, included: Object.fromEntries(people.map((id) => [id, anyone ? (shares[id] ?? 0) > 0 : !gone.includes(id)])) })
  }

  const save = async () => {
    const out = patchOf(rule, d, people, L, now, firstName)
    if ('problem' in out) return setError(out.problem)
    setBusy(true)
    const problem = await updateRule(rule.id, out.patch)
    if (problem) {
      setBusy(false)
      return setError(problem)
    }
    onClose()
    toast('Saved')
    // One moved to today is added now, not at the next tick.
    if (d.active && d.date <= now) await runDueRecurring(refresh)
    await reload()
  }

  const stop = async () => {
    const ok = await confirmDialog({
      title: `Stop repeating "${rule.description}"?`,
      message: 'What it has already added stays exactly as it is. Only the rule goes.',
      confirmLabel: 'Stop repeating',
      danger: true,
    })
    if (!ok) return
    const { data, error } = await supabase.from('recurring_expenses').delete().eq('id', rule.id).select('id')
    if (error || !data?.length) return setError(error?.message ?? 'Only the person who set this up can stop it.')
    onClose()
    toast('Stopped')
    await reload()
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="Change repeating expense"
      footer={
        <div>
          {error && (
            <Notice tone="bad" className="mb-3">
              <span role="alert">{error}</span>
            </Notice>
          )}
          <div className="flex gap-2">
            <Button variant="danger" onClick={stop}>
              Stop
            </Button>
            <Button className="flex-1" loading={busy} onClick={save}>
              Save changes
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-5">
        <Field label="What it is for">
          <input className="field" maxLength={80} value={d.name} onChange={(e) => set({ ...d, name: e.target.value })} />
        </Field>
        <div>
          <span className="label">Amount</span>
          <AmountInput text={d.amountText} onText={(t) => set(withAmount(d, parseAmount(t), t))} />
        </div>

        <div>
          <span className="label">Repeats</span>
          <Segmented className="flex w-full" value={d.cadence} onChange={(c) => set(withCadence(d, c))} options={CADENCES.map((c) => ({ value: c.key, label: c.label }))} />
        </div>
        {d.cadence === 'monthly' && (
          <div>
            <span className="label">Day of the month</span>
            <Segmented
              className="flex w-full"
              value={d.pickingDay ? 'day' : monthAnchor(d.day)}
              onChange={(a) => {
                const next = withAnchor(d, a, now)
                set(next)
                if (next.pickingDay) date.current?.focus()
              }}
              options={[
                { value: 'start', label: 'Start' },
                { value: 'end', label: 'End' },
                { value: 'day', label: 'Another day' },
              ]}
            />
          </div>
        )}
        <Field label="Next one on" hint={d.pickingDay ? 'Pick the day it should land on.' : undefined}>
          <input
            ref={date}
            type="date"
            className="field"
            min={now}
            value={d.date}
            onChange={(e) => {
              if (!e.target.value) return
              const next = withDate(d, e.target.value, now)
              if ('problem' in next) setError(next.problem)
              else set(next)
            }}
          />
        </Field>

        <div>
          <span className="label">Split between</span>
          <div className="overflow-hidden rounded-lg border border-line">
            <div className="flex flex-wrap items-center gap-3 border-b border-line p-2.5">
              <Segmented size="sm" value={d.mode} onChange={setMode} options={[{ value: 'equal', label: 'Equally' }, { value: 'exact', label: 'Exact amounts' }]} />
            </div>
            {!d.touched && MODE_WORDS[rule.split_mode] && (
              <p className="px-4 pt-3 text-xs text-ink-3">Split by {MODE_WORDS[rule.split_mode]}, shown here as amounts. It stays that way unless you change who is in or what they owe.</p>
            )}
            <div className="divide-y divide-line">
              {people.map((id) => {
                const share = result.byUser[id] ?? 0
                const on = d.touched ? d.included[id] !== false : share > 0
                const label = (
                  <>
                    <Avatar id={id} size="sm" />
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="block truncate font-medium">
                        {person(id).full_name}
                        {id === rule.payer_id && <span className="font-normal text-ink-3"> · {id === me ? 'pay' : 'pays'}</span>}
                      </span>
                      {gone.includes(id) && <span className="block text-xs text-bad">{rule.group_id ? 'No longer in the group' : 'No longer a friend'}</span>}
                    </span>
                  </>
                )
                return d.mode === 'equal' ? (
                  <button
                    key={id}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    className={cn('flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-2', !on && 'opacity-55')}
                    onClick={() => {
                      const t = touched(rule, d, people, L)
                      set({ ...t, included: { ...t.included, [id]: !on } })
                    }}
                  >
                    {label}
                    <span className="text-sm">{on ? <Money paise={share} /> : '—'}</span>
                    <Tick on={on} />
                  </button>
                ) : (
                  <div key={id} className="flex items-center gap-3 px-4 py-2.5">
                    {label}
                    <MoneyField
                      paise={share}
                      label={`Amount for ${person(id).full_name}`}
                      onPaise={(v) => {
                        const t = touched(rule, d, people, L)
                        set({ ...t, exact: { ...t.exact, [id]: v } })
                      }}
                    />
                  </div>
                )
              })}
            </div>
            <p className={cn('border-t border-line bg-surface-2/60 px-4 py-2.5 text-sm font-medium', result.valid && !issue ? 'text-good' : 'text-warn')} aria-live="polite">
              {issue ? 'Cannot be added yet' : result.message}
              <span className="num float-right font-normal text-ink-3">{result.hint || `${money(result.assigned)} of ${money(d.amountPaise)}`}</span>
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-4">
          <span>
            <span className="block font-medium">Paused</span>
            <span className="text-sm text-ink-3">Nothing is added while it is paused</span>
          </span>
          <Switch label="Paused" checked={!d.active} onChange={(paused) => set({ ...d, active: !paused })} />
        </div>
        <p className="text-sm text-ink-2" aria-live="polite">
          {previewOf(d, now)} {issue}
        </p>
      </div>
    </Sheet>
  )
}
