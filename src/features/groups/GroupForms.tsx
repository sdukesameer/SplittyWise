import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, Link2 } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { cn } from '@/lib/cn'
import { isEmail } from '@/domain/people'
import { ordinalDay } from '@/domain/recurring'
import type { Group, Uuid } from '@/domain/types'
import { supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { Avatar } from '@/components/Avatar'
import { Button, Field, Notice, Sheet } from '@/components/ui'

export const GROUP_TYPES = [
  { value: 'trip', label: 'Trip', emoji: '🧳' },
  { value: 'home', label: 'Flat or home', emoji: '🏠' },
  { value: 'couple', label: 'Couple', emoji: '❤️' },
  { value: 'event', label: 'Event', emoji: '🎉' },
  { value: 'other', label: 'Other', emoji: '👥' },
]

function TypePicker({ value, onPick }: { value: string; onPick: (v: string) => void }) {
  return (
    <div>
      <span className="label">What kind</span>
      <div role="radiogroup" aria-label="What kind of group" className="flex flex-wrap gap-2">
        {GROUP_TYPES.map((t) => (
          <button key={t.value} type="button" role="radio" aria-checked={t.value === value} className={cn('chip', t.value === value && 'chip-on')} onClick={() => onPick(t.value)}>
            <span aria-hidden>{t.emoji}</span> {t.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/* ------------------------------- create ---------------------------------- */

export function CreateGroupSheet({ onClose }: { onClose: () => void }) {
  const { refresh } = useAppData()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [type, setType] = useState('other')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const clean = name.trim()
    if (!clean) return setError('Give the group a name.')
    setBusy(true)
    const { data, error } = await supabase.rpc('create_group', {
      p_name: clean,
      p_group_type: type,
      p_emoji: GROUP_TYPES.find((t) => t.value === type)?.emoji ?? '👥',
    })
    if (error) {
      setBusy(false)
      return setError(error.message)
    }
    await refresh()
    onClose()
    navigate(`/groups/${data}`)
    toast(`${clean} created`)
  }

  return (
    <Sheet open onClose={onClose} title="Start a group" size="sm" subtitle="You can add people once it exists.">
      <form onSubmit={submit} className="space-y-4 pt-1">
        <Field label="Group name" error={error}>
          <input className="field" maxLength={50} placeholder="Flatmates, Goa trip, JioFiber" value={name} data-autofocus onChange={(e) => setName(e.target.value)} />
        </Field>
        <TypePicker value={type} onPick={setType} />
        <Button type="submit" className="w-full" loading={busy}>
          Create group
        </Button>
      </form>
    </Sheet>
  )
}

/* ------------------------------- people ---------------------------------- */

export function AddMembersSheet({ group, onClose, onInvite }: { group: Group; onClose: () => void; onInvite: () => void }) {
  const { L, person, refresh } = useAppData()
  const members = L.members[group.id] ?? []
  const candidates = L.friendIds.filter((id) => !members.includes(id)).sort((a, b) => person(a).full_name.localeCompare(person(b).full_name))
  const [chosen, setChosen] = useState<Uuid[]>([])
  const [byEmail, setByEmail] = useState(!candidates.length)
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const address = byEmail ? email.trim().toLowerCase() : ''
    if (!chosen.length && !address) return setError('Pick a friend, or type an email address.')
    // Checked before anything is written, so a typo cannot leave it half done.
    if (address && !isEmail(address)) return setError('That does not look like an email address.')
    setBusy(true)
    setError(null)

    const problem = await add(address)
    if (problem) {
      setBusy(false)
      return setError(problem)
    }
    await refresh()
    const n = chosen.length + (address ? 1 : 0)
    toast(n === 1 ? 'Added to the group' : `${n} people added`)
    onClose()
  }

  const add = async (address: string): Promise<string | null> => {
    if (address) {
      const { data, error } = await supabase.rpc('add_group_member_by_email', { p_group_id: group.id, p_email: address })
      if (error) return error.message
      if (!data?.ok) return data?.error === 'already' ? 'They are already in this group.' : 'No SplittyWise account uses that email yet. Send them a link instead.'
    }
    if (chosen.length) {
      const { data, error } = await supabase.rpc('add_group_members', { p_group_id: group.id, p_user_ids: chosen })
      if (error) return error.message
      if (data?.added === 0) return 'Nobody was added.'
    }
    return null
  }

  return (
    <Sheet open onClose={onClose} title="Add people" subtitle={`To ${group.name}`} size="sm">
      <form onSubmit={submit} className="space-y-4 pt-1" noValidate>
        {candidates.length > 0 ? (
          <div className="max-h-72 divide-y divide-line overflow-y-auto rounded-2xl border border-line">
            {candidates.map((id) => {
              const on = chosen.includes(id)
              return (
                <button
                  key={id}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-2"
                  onClick={() => setChosen(on ? chosen.filter((x) => x !== id) : [...chosen, id])}
                >
                  <Avatar id={id} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{person(id).full_name}</span>
                    <span className="block truncate text-xs text-ink-3">{person(id).email}</span>
                  </span>
                  <Tick on={on} />
                </button>
              )
            })}
          </div>
        ) : (
          <Notice>{members.length > 1 ? 'All of your friends are already in this group.' : 'You have no friends to add yet.'}</Notice>
        )}
        {byEmail ? (
          <Field label="By email" hint="They need a SplittyWise account already.">
            <input className="field" type="email" autoComplete="off" autoCapitalize="off" placeholder="friend@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        ) : (
          <button type="button" className="text-sm font-medium text-brand-ink hover:underline" onClick={() => setByEmail(true)}>
            Add by email instead
          </button>
        )}
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" className="w-full" loading={busy}>
          Add to group
        </Button>
        <Button variant="ghost" className="w-full" icon={<Link2 className="size-4" />} onClick={onInvite}>
          Invite with a link
        </Button>
      </form>
    </Sheet>
  )
}

export function Tick({ on }: { on: boolean }) {
  return (
    <span aria-hidden className={cn('grid size-6 shrink-0 place-items-center rounded-full border transition', on ? 'border-brand bg-brand text-white' : 'border-line-strong text-transparent')}>
      <Check className="size-3.5" strokeWidth={3} />
    </span>
  )
}

/* -------------------------- name, day, whiteboard ------------------------- */

/** Saves a change to the group row. Null when it worked. */
export async function saveGroup(id: Uuid, patch: Partial<Group>, refresh: () => Promise<unknown>): Promise<string | null> {
  const { error } = await supabase.from('groups').update(patch).eq('id', id)
  if (error) return error.message
  await refresh()
  return null
}

export function NameSheet({ group, onClose }: { group: Group; onClose: () => void }) {
  const { refresh } = useAppData()
  const [name, setName] = useState(group.name)
  const [type, setType] = useState(group.group_type ?? 'other')
  const [emoji, setEmoji] = useState(group.emoji ?? '👥')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return setError('The group needs a name.')
    setBusy(true)
    const problem = await saveGroup(group.id, { name: name.trim(), group_type: type, emoji: emoji.trim() || '👥' }, refresh)
    setBusy(false)
    if (problem) return setError(problem)
    toast('Group updated')
    onClose()
  }

  return (
    <Sheet open onClose={onClose} title="Name and icon" size="sm">
      <form onSubmit={submit} className="space-y-4 pt-1">
        <div className="grid grid-cols-[5rem_1fr] gap-3">
          <Field label="Icon">
            <input className="field text-center text-2xl!" maxLength={8} value={emoji} onChange={(e) => setEmoji(e.target.value)} />
          </Field>
          <Field label="Group name" error={error}>
            <input className="field h-[54px]" maxLength={50} value={name} data-autofocus onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        <TypePicker value={type} onPick={setType} />
        <Button type="submit" className="w-full" loading={busy}>
          Save
        </Button>
      </form>
    </Sheet>
  )
}

export function SettleDaySheet({ group, onClose }: { group: Group; onClose: () => void }) {
  const { refresh } = useAppData()
  const [day, setDay] = useState(group.settle_up_day ?? 1)
  const [busy, setBusy] = useState(false)

  const save = async (value: number | null) => {
    setBusy(true)
    const problem = await saveGroup(group.id, { settle_up_day: value }, refresh)
    setBusy(false)
    if (problem) return toast(problem, 'error')
    toast(value ? `Reminder set for the ${ordinalDay(value)}` : 'Reminder removed')
    onClose()
  }

  return (
    <Sheet open onClose={onClose} title="Settle-up day" size="sm" subtitle="Everyone in the group gets a reminder on this day, every month.">
      <div className="space-y-4 pt-1">
        <div role="radiogroup" aria-label="Day of the month" className="grid grid-cols-7 gap-1.5">
          {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
            <button
              key={d}
              type="button"
              role="radio"
              aria-checked={d === day}
              aria-label={`The ${ordinalDay(d)}`}
              onClick={() => setDay(d)}
              className={cn('num grid h-10 place-items-center rounded-xl text-sm font-medium', d === day ? 'bg-brand text-white' : 'bg-surface-2 text-ink-2 hover:bg-surface-3')}
            >
              {d}
            </button>
          ))}
        </div>
        {day > 28 && <p className="text-xs text-ink-3">Short months remind you on their last day instead of skipping.</p>}
        <Button className="w-full" loading={busy} onClick={() => save(day)}>
          Remind us on the {ordinalDay(day)}
        </Button>
        {group.settle_up_day && (
          <Button variant="danger" className="w-full" disabled={busy} onClick={() => save(null)}>
            Turn the reminder off
          </Button>
        )}
      </div>
    </Sheet>
  )
}

export function WhiteboardSheet({ group, onClose }: { group: Group; onClose: () => void }) {
  const { refresh } = useAppData()
  const [text, setText] = useState(group.whiteboard ?? '')
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    const problem = await saveGroup(group.id, { whiteboard: text.trim() || null }, refresh)
    setBusy(false)
    if (problem) return toast(problem, 'error')
    toast('Whiteboard saved')
    onClose()
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="Whiteboard"
      subtitle={`Shared notes for ${group.name}`}
      footer={
        <Button className="w-full" loading={busy} onClick={save}>
          Save
        </Button>
      }
    >
      <textarea
        className="field mt-1 min-h-52 leading-relaxed"
        maxLength={2000}
        placeholder="The landlord’s number, the bin days, who is bringing what…"
        value={text}
        data-autofocus
        onChange={(e) => setText(e.target.value)}
      />
      <p className="mt-2 text-xs text-ink-3">Everyone in this group can read and change this. Do not put passwords or bank details here.</p>
    </Sheet>
  )
}
