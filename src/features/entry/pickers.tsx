import { useState } from 'react'
import { Plus, Search, Users } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { cn } from '@/lib/cn'
import { categoryForEmoji, EMOJI_GROUPS } from '@/domain/emoji'
import { categoryList } from '@/domain/budgets'
import { money } from '@/domain/money'
import { ordinalDay } from '@/domain/recurring'
import type { Paise, Uuid } from '@/domain/types'
import { Avatar } from '@/components/Avatar'
import { MoneyField } from '@/components/AmountInput'
import { Button, Empty, OptionList, Sheet } from '@/components/ui'
import { NewCategorySheet } from '@/features/categories/CategorySheets'
import { Tick } from '@/features/groups/GroupForms'
import { AskPicker } from '@/features/recurring/AskPicker'
import { withFriends, withGroup, withPayers, type FormState } from './form'

interface PickerProps {
  f: FormState
  set: (next: FormState) => void
  onClose: () => void
}

function PickRow({ on, onClick, face, title, sub }: { on: boolean; onClick: () => void; face: React.ReactNode; title: string; sub?: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} onClick={onClick} className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-2">
      {face}
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 font-medium">{title}</span>
        {sub && <span className="block truncate text-xs text-ink-3">{sub}</span>}
      </span>
      <Tick on={on} />
    </button>
  )
}

/* ------------------------------ split with ------------------------------- */

export function TargetSheet({ f, set, onClose }: PickerProps) {
  const { L, me, person } = useAppData()
  const [query, setQuery] = useState('')
  const [groupId, setGroupId] = useState(f.groupId)
  const [chosen, setChosen] = useState<Uuid[]>(f.groupId ? [] : f.people.filter((id) => id !== me))

  const q = query.trim().toLowerCase()
  const has = (...texts: (string | null | undefined)[]) => !q || texts.some((t) => t?.toLowerCase().includes(q))
  const groups = Object.values(L.groups)
    .filter((g) => has(g.name))
    .sort((a, b) => a.name.localeCompare(b.name))
  const friends = L.friendIds.filter((id) => has(person(id).full_name, person(id).email)).sort((a, b) => person(a).full_name.localeCompare(person(b).full_name))

  const done = () => {
    // Coming back to the same choice keeps the split as it stood.
    const same = groupId ? groupId === f.groupId : !f.groupId && chosen.length === f.people.length - 1 && chosen.every((id) => f.people.includes(id))
    if (!same) set(groupId ? withGroup(f, L, groupId) : withFriends({ ...f, mode: f.groupId ? 'equal' : f.mode }, L, chosen))
    onClose()
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="Split with"
      footer={
        <Button className="w-full" onClick={done}>
          <span className="truncate">{groupId ? `Everyone in ${L.groups[groupId]?.name}` : chosen.length ? `You and ${chosen.length} ${chosen.length === 1 ? 'other' : 'others'}` : 'Just you'}</span>
        </Button>
      }
    >
      <label className="field sticky top-0 z-10 mb-3 flex items-center gap-2">
        <Search className="size-4 shrink-0 text-ink-3" />
        <input className="w-full min-w-0 bg-transparent outline-none focus-visible:outline-none" type="search" autoComplete="off" placeholder="Search friends and groups" aria-label="Search people" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {groups.length > 0 && (
        <>
          <h3 className="label mt-2">Groups</h3>
          <div className="mb-4 divide-y divide-line overflow-hidden rounded-lg border border-line">
            {groups.map((g) => {
              const n = L.members[g.id]?.length ?? 0
              return (
                <PickRow
                  key={g.id}
                  on={groupId === g.id}
                  face={<span aria-hidden className="grid size-10 place-items-center rounded-lg bg-surface-3 text-xl">{g.emoji}</span>}
                  title={g.name}
                  sub={`${n} ${n === 1 ? 'person' : 'people'}`}
                  // An expense is either in a group or it is not.
                  onClick={() => {
                    setGroupId(groupId === g.id ? null : g.id)
                    setChosen([])
                  }}
                />
              )
            })}
          </div>
        </>
      )}
      {friends.length > 0 && (
        <>
          <h3 className="label">Friends</h3>
          <div className="divide-y divide-line overflow-hidden rounded-lg border border-line">
            {friends.map((id) => (
              <PickRow
                key={id}
                on={chosen.includes(id)}
                face={<Avatar id={id} />}
                title={person(id).full_name}
                sub={person(id).email}
                onClick={() => {
                  setGroupId(null)
                  setChosen(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id])
                }}
              />
            ))}
          </div>
        </>
      )}
      {!groups.length && !friends.length && <Empty title="Nothing matches that" />}
    </Sheet>
  )
}

/* ------------------------------- who paid -------------------------------- */

export function PayerSheet({ f, set, onClose }: PickerProps) {
  const { me, person } = useAppData()
  const [many, setMany] = useState(!!f.payers)
  const [amounts, setAmounts] = useState<Record<Uuid, Paise>>(f.payers ?? { [f.payerId]: f.amountPaise })
  const total = Object.values(amounts).reduce((t, v) => t + v, 0)
  const left = f.amountPaise - total
  const name = (id: Uuid) => (id === me ? 'You' : person(id).full_name)

  if (!many)
    return (
      <Sheet open onClose={onClose} title="Who paid" size="sm">
        <div className="divide-y divide-line overflow-hidden rounded-lg border border-line">
          {f.people.map((id) => (
            <PickRow
              key={id}
              on={!f.payers && id === f.payerId}
              face={<Avatar id={id} />}
              title={name(id)}
              onClick={() => {
                set({ ...f, payerId: id, payers: null })
                onClose()
              }}
            />
          ))}
        </div>
        <Button variant="soft" className="mt-3 w-full" icon={<Users className="size-4" />} onClick={() => setMany(true)}>
          More than one person paid
        </Button>
      </Sheet>
    )
  return (
    <Sheet open onClose={onClose} title="Who paid" size="sm" subtitle="What each person actually put in.">
      <div className="divide-y divide-line overflow-hidden rounded-lg border border-line">
        {f.people.map((id) => (
          <div key={id} className="flex items-center gap-3 px-4 py-2.5">
            <Avatar id={id} size="sm" />
            <span className="line-clamp-2 min-w-0 flex-1 font-medium">{name(id)}</span>
            <MoneyField paise={amounts[id] ?? 0} label={`Paid by ${name(id)}`} onPaise={(v) => setAmounts({ ...amounts, [id]: v })} />
          </div>
        ))}
      </div>
      <p className={cn('mt-3 text-sm font-medium', left === 0 && total > 0 ? 'text-good' : 'text-warn')} aria-live="polite">
        {f.amountPaise === 0 ? 'Enter the amount first' : left === 0 ? 'Adds up' : left > 0 ? `${money(left)} left` : `${money(left)} over`}
      </p>
      <div className="mt-4 flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={() => setMany(false)}>
          One payer
        </Button>
        <Button
          className="flex-1"
          disabled={left !== 0 || total === 0}
          onClick={() => {
            set(withPayers(f, amounts))
            onClose()
          }}
        >
          Done
        </Button>
      </div>
    </Sheet>
  )
}

/* ---------------------------- icon, category ----------------------------- */

export function EmojiSheet({ value, onPick, onClose }: { value: string; onPick: (emoji: string) => void; onClose: () => void }) {
  return (
    <Sheet open onClose={onClose} title="Pick an icon">
      {EMOJI_GROUPS.map((g) => (
        <section key={g.label} className="mb-4">
          <h3 className="label">{g.label}</h3>
          <div className="grid grid-cols-7 gap-1.5 sm:grid-cols-9">
            {g.items.map((e) => (
              <button
                key={e}
                type="button"
                aria-label={e}
                aria-pressed={e === value}
                className={cn('grid aspect-square place-items-center rounded-lg text-2xl transition-colors hover:bg-surface-3', e === value ? 'bg-brand/10 ring-2 ring-brand' : 'bg-surface-2')}
                onClick={() => {
                  onPick(e)
                  onClose()
                }}
              >
                {e}
              </button>
            ))}
          </div>
        </section>
      ))}
    </Sheet>
  )
}

export function CategorySheet({ f, set, onClose }: PickerProps) {
  const { L } = useAppData()
  const [adding, setAdding] = useState(false)
  const derived = categoryForEmoji(f.emoji)
  // Matching the icon's own category needs no override.
  const pick = (name: string) => {
    set({ ...f, category: name === derived ? null : name })
    onClose()
  }
  if (adding) return <NewCategorySheet onClose={() => setAdding(false)} onAdded={pick} />
  return (
    <Sheet open onClose={onClose} title="Category" subtitle="Used by the charts and your monthly caps. Left alone, it follows the icon." size="sm">
      <OptionList
        value={f.category ?? derived}
        onPick={pick}
        options={categoryList(L).map((c) => ({
          value: c.name,
          label: c.name,
          hint: [c.name === derived && 'from the icon', c.budget && `capped at ${money(c.budget)}`].filter(Boolean).join(' · ') || undefined,
        }))}
      />
      <Button variant="soft" className="mt-3 w-full" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
        New category
      </Button>
    </Sheet>
  )
}

/* ------------------------------ repeats, note ---------------------------- */

export function RepeatSheet({ f, set, onClose }: PickerProps) {
  const value = !f.repeat ? 'never' : f.repeat === 'monthly' && f.repeatAnchor ? `monthly:${f.repeatAnchor}` : f.repeat
  return (
    <Sheet open onClose={onClose} title="Repeats" size="sm" subtitle="Added again on schedule, with the same people and split. A month in its name moves with it.">
      <OptionList
        value={value}
        onPick={(v) => {
          const [cadence, anchor] = v.split(':')
          set({ ...f, repeat: cadence === 'never' ? null : (cadence as FormState['repeat']), repeatAnchor: (anchor as FormState['repeatAnchor']) ?? null })
          onClose()
        }}
        options={[
          { value: 'never', label: 'Never' },
          { value: 'weekly', label: 'Every week' },
          { value: 'monthly', label: `Every month on the ${ordinalDay(Number(f.date.slice(8, 10)))}` },
          { value: 'monthly:start', label: 'Start of every month', hint: 'The 1st' },
          { value: 'monthly:end', label: 'End of every month', hint: 'The last day, however long the month' },
          { value: 'yearly', label: 'Every year' },
        ]}
      />
    </Sheet>
  )
}

/** Electricity is never the same twice: ask for the figure instead of repeating it. */
export function AskSheet({ f, set, onClose }: PickerProps) {
  const { me } = useAppData()
  const ask = (f.ask ?? []).filter((id) => f.people.includes(id))
  return (
    <Sheet
      open
      onClose={onClose}
      title="Next amount"
      size="sm"
      footer={
        <Button className="w-full" disabled={!!f.ask && !ask.length} onClick={onClose}>
          Done
        </Button>
      }
    >
      <OptionList
        value={f.ask ? 'ask' : 'same'}
        onPick={(v) => set({ ...f, ask: v === 'same' ? null : ask.length ? ask : [me] })}
        options={[
          { value: 'same', label: 'The same every time', hint: 'Added on its own, like rent' },
          { value: 'ask', label: 'It changes each time', hint: 'A blank bill waits for its amount, like electricity' },
        ]}
      />
      {f.ask && (
        <div className="mt-5">
          <h3 className="label">Remind every morning until it is filled in</h3>
          <AskPicker people={f.people} value={ask} onChange={(next) => set({ ...f, ask: next })} />
        </div>
      )}
    </Sheet>
  )
}

export function NoteSheet({ f, set, onClose }: PickerProps) {
  const [text, setText] = useState(f.note)
  return (
    <Sheet open onClose={onClose} title="Note" size="sm">
      <textarea className="field min-h-36 leading-relaxed" maxLength={2000} placeholder="Anything worth remembering about this one" value={text} data-autofocus onChange={(e) => setText(e.target.value)} />
      <Button
        className="mt-3 w-full"
        onClick={() => {
          set({ ...f, note: text.trim() })
          onClose()
        }}
      >
        Save
      </Button>
    </Sheet>
  )
}
