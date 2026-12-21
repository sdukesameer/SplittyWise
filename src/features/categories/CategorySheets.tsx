import { useState, type FormEvent } from 'react'
import { useAppData } from '@/lib/app-data'
import { supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { budgetStatus, type CategoryEntry } from '@/domain/budgets'
import { CATEGORIES, EMOJI_GROUPS } from '@/domain/emoji'
import { money } from '@/domain/money'
import { MoneyField } from '@/components/AmountInput'
import { Button, Field, Sheet } from '@/components/ui'

/** A built-in category has no icon of its own: borrow the first of its group. */
export const categoryEmoji = (c: { name: string; emoji: string | null }) => c.emoji || EMOJI_GROUPS.find((g) => g.label === c.name)?.items[0] || '🏷️'

const taken = (message: string) => (/duplicate|unique/i.test(message) ? 'You already have a category with that name.' : message)

/** Used from the Categories page and from the expense form, so one can be
 *  made at the moment it turns out to be missing. */
export function NewCategorySheet({ onClose, onAdded }: { onClose: () => void; onAdded?: (name: string) => void }) {
  const { me, refresh } = useAppData()
  const [name, setName] = useState('')
  const [emoji, setEmoji] = useState('🏷️')
  const [cap, setCap] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const clean = name.trim()
    if (!clean) return setError('Give it a name.')
    if (CATEGORIES.includes(clean)) return setError('That is already a built-in category. Set its cap on the Categories page.')
    setBusy(true)
    const { error } = await supabase.from('user_categories').insert({ user_id: me, name: clean, emoji: emoji.trim() || '🏷️', budget_paise: cap || null, is_custom: true })
    setBusy(false)
    if (error) return setError(taken(error.message))
    await refresh()
    toast(`${clean} added`)
    onClose()
    onAdded?.(clean)
  }

  return (
    <Sheet open onClose={onClose} title="New category" size="sm">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-[5rem_1fr] gap-3">
          <Field label="Icon">
            <input className="field text-center text-2xl!" maxLength={8} value={emoji} onChange={(e) => setEmoji(e.target.value)} />
          </Field>
          <Field label="Name" error={error}>
            <input className="field h-[54px]" maxLength={40} placeholder="Bike, Tuition" value={name} data-autofocus onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        <Cap paise={cap} onPaise={setCap} />
        <Button type="submit" className="w-full" loading={busy}>
          Add category
        </Button>
      </form>
    </Sheet>
  )
}

function Cap({ paise, onPaise }: { paise: number; onPaise: (v: number) => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span>
        <span className="block font-medium">Monthly cap</span>
        <span className="text-xs text-ink-3">Leave it empty for none. Only you see it.</span>
      </span>
      <MoneyField paise={paise} label="Monthly cap" onPaise={onPaise} />
    </div>
  )
}

export function EditCategorySheet({ entry, onClose }: { entry: CategoryEntry; onClose: () => void }) {
  const { L, me, refresh } = useAppData()
  const [name, setName] = useState(entry.name)
  const [emoji, setEmoji] = useState(categoryEmoji(entry))
  const [cap, setCap] = useState(entry.budget ?? 0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'save' | 'drop' | null>(null)
  const spent = budgetStatus(L).find((s) => s.name === entry.name)?.spent ?? 0

  /** What to tell the person, or why it failed. */
  const write = async (clean: string): Promise<{ said: string } | { problem: string }> => {
    const said = cap ? `Cap set to ${money(cap)}` : 'Cap removed'
    if (!entry.id) {
      if (!cap) return { said }
      const { error } = await supabase.from('user_categories').insert({ user_id: me, name: entry.name, emoji, budget_paise: cap, is_custom: false })
      return error ? { problem: taken(error.message) } : { said }
    }
    // A built-in with no cap has nothing left to remember.
    if (!cap && !entry.custom) {
      const { error } = await supabase.from('user_categories').delete().eq('id', entry.id)
      return error ? { problem: error.message } : { said }
    }
    let moved = 0
    // The RPC also moves your existing expenses, so the history stays whole.
    if (clean !== entry.name) {
      const { data, error } = await supabase.rpc('rename_category', { p_old: entry.name, p_new: clean })
      if (error) return { problem: taken(error.message) }
      moved = data?.expenses ?? 0
    }
    const { error } = await supabase.from('user_categories').update({ emoji: emoji.trim() || '🏷️', budget_paise: cap || null }).eq('id', entry.id)
    if (error) return { problem: taken(error.message) }
    if (clean === entry.name) return { said: 'Category saved' }
    return { said: `Renamed to ${clean}${moved ? ` · ${moved} ${moved === 1 ? 'expense' : 'expenses'} moved` : ''}` }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const clean = name.trim()
    if (!clean) return setError('A category needs a name.')
    setBusy('save')
    const out = await write(clean)
    if ('problem' in out) {
      setBusy(null)
      return setError(out.problem)
    }
    await refresh()
    toast(out.said)
    onClose()
  }

  const drop = async () => {
    setBusy('drop')
    const { error } = await supabase.from('user_categories').delete().eq('id', entry.id)
    if (error) {
      setBusy(null)
      return setError(error.message)
    }
    await refresh()
    toast(`${entry.name} deleted`)
    onClose()
  }

  return (
    <Sheet open onClose={onClose} title={entry.name} size="sm" subtitle={spent ? `${money(spent)} spent this month` : undefined}>
      <form onSubmit={submit} className="space-y-4">
        {entry.custom && (
          <div className="grid grid-cols-[5rem_1fr] gap-3">
            <Field label="Icon">
              <input className="field text-center text-2xl!" maxLength={8} value={emoji} onChange={(e) => setEmoji(e.target.value)} />
            </Field>
            <Field label="Name" hint="Your own expenses move with it.">
              <input className="field h-[54px]" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          </div>
        )}
        <Cap paise={cap} onPaise={setCap} />
        {error && <p className="text-sm text-bad">{error}</p>}
        <Button type="submit" className="w-full" loading={busy === 'save'}>
          Save
        </Button>
        {entry.custom && (
          <Button variant="danger" className="w-full" loading={busy === 'drop'} onClick={drop}>
            Delete this category
          </Button>
        )}
      </form>
    </Sheet>
  )
}
