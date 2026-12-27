import { useState } from 'react'
import { BookmarkPlus } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { cn } from '@/lib/cn'
import { supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { money } from '@/domain/money'
import { SPLIT_MODES } from '@/domain/splits'
import type { Uuid } from '@/domain/types'
import { Avatar } from '@/components/Avatar'
import { MoneyField } from '@/components/AmountInput'
import { Button, Field, Money, Sheet } from '@/components/ui'
import { Tick } from '@/features/groups/GroupForms'
import { splitOf, withFigure, withMode, withPreset, type FormState } from './form'

export function SplitEditor({ f, set }: { f: FormState; set: (next: FormState) => void }) {
  const { L, me, person } = useAppData()
  const [naming, setNaming] = useState(false)
  const result = splitOf(f, L)
  const mode = SPLIT_MODES.find((m) => m.key === f.mode) ?? SPLIT_MODES[0]
  const rupee = !!f.groupId && L.groups[f.groupId]?.rounding === 'rupee'
  const presets = L.presets.filter((p) => (p.group_id ?? null) === f.groupId)
  const canSave = f.mode !== 'equal' && f.amountPaise > 0

  return (
    <section className="overflow-hidden rounded-lg border border-line">
      <div className="rail border-b border-line p-2" role="radiogroup" aria-label="How to split">
        {SPLIT_MODES.map((m) => (
          <button key={m.key} type="button" role="radio" aria-checked={m.key === f.mode} className={cn('chip', m.key === f.mode && 'chip-on')} onClick={() => set(withMode(f, L, m.key))}>
            {m.label}
          </button>
        ))}
      </div>
      <p className="px-4 pt-3 text-xs text-ink-3">{mode.blurb}</p>
      <div className="divide-y divide-line">
        {f.people.map((id) => (
          <PersonRow key={id} id={id} f={f} set={set} amount={result.byUser[id] ?? 0} name={id === me ? 'You' : person(id).full_name} />
        ))}
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-line bg-surface-2/60 px-4 py-2.5 text-sm" aria-live="polite">
        <span className={cn('font-medium', result.valid ? 'text-good' : 'text-warn')}>
          {result.message}
          {rupee && ' · whole rupees'}
        </span>
        <span className="num text-ink-3">{result.hint || `${money(result.assigned)} of ${money(f.amountPaise)}`}</span>
      </div>
      {(presets.length > 0 || canSave) && (
        <div className="rail border-t border-line p-2" aria-label="Saved splits">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              className="chip"
              onClick={() => {
                set(withPreset(f, p))
                toast(`Applied "${p.name}"`)
              }}
            >
              {p.name}
            </button>
          ))}
          {canSave && (
            <button type="button" className="chip border-dashed" onClick={() => setNaming(true)}>
              <BookmarkPlus className="size-4" /> Save this split
            </button>
          )}
        </div>
      )}
      {naming && <SavePresetSheet f={f} onClose={() => setNaming(false)} />}
    </section>
  )
}

function PersonRow({ id, f, set, amount, name }: { id: Uuid; f: FormState; set: (next: FormState) => void; amount: number; name: string }) {
  const label = (
    <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium">
      {name}
      {!f.payers && id === f.payerId && <span className="font-normal text-ink-3"> · paid</span>}
      {!!f.payers?.[id] && <span className="font-normal text-ink-3"> · paid {money(f.payers[id])}</span>}
    </span>
  )
  const row = 'flex w-full items-center gap-3 px-4 py-2.5 text-left'

  if (f.mode === 'equal') {
    const on = f.included[id] !== false
    return (
      <button
        type="button"
        role="checkbox"
        aria-checked={on}
        className={cn(row, 'transition-colors hover:bg-surface-2', !on && 'opacity-55')}
        onClick={() => set({ ...f, included: { ...f.included, [id]: !on } })}
      >
        <Avatar id={id} size="sm" />
        {label}
        <span className="text-sm">{on ? <Money paise={amount} /> : '—'}</span>
        <Tick on={on} />
      </button>
    )
  }
  return (
    <div className={row}>
      <Avatar id={id} size="sm" />
      {/* Under the name: beside it, a small phone has no room left for either. */}
      <span className="flex min-w-0 flex-1 flex-col">
        {label}
        {f.mode !== 'exact' && <Money paise={amount} className="text-xs text-ink-3" />}
      </span>
      {f.mode === 'exact' && <MoneyField paise={f.exact[id] ?? 0} label={`Amount for ${name}`} onPaise={(v, blank) => set(withFigure(f, id, v, blank))} />}
      {f.mode === 'adjust' && <MoneyField prefix="+₹" paise={f.adjust[id] ?? 0} label={`Extra for ${name}`} onPaise={(v, blank) => set(withFigure(f, id, v, blank))} />}
      {f.mode === 'percent' && (
        <NumberField value={f.percent[id]} max={100} decimals suffix="%" label={`Percent for ${name}`} onValue={(v, blank) => set(withFigure(f, id, v, blank))} />
      )}
      {f.mode === 'shares' && <NumberField value={f.shares[id]} max={99} suffix="sh" label={`Shares for ${name}`} onValue={(v, blank) => set(withFigure(f, id, v, blank))} />}
    </div>
  )
}

function NumberField({ value, max, decimals, suffix, label, onValue }: { value: number | undefined; max: number; decimals?: boolean; suffix: string; label: string; onValue: (v: number, blank: boolean) => void }) {
  // While it is being typed in, "33." has to stay "33."
  const [typing, setTyping] = useState<string | null>(null)
  const read = (t: string) => Math.min(max, (decimals ? parseFloat(t) : parseInt(t, 10)) || 0)
  const shown = typing !== null && read(typing) === (value ?? 0) ? typing : value ? String(value) : ''
  return (
    <span className="flex w-24 shrink-0 items-center gap-1 rounded-md border border-line bg-surface-2 px-2.5 py-1.5 focus-within:border-brand/60">
      <input
        className="num w-full min-w-0 bg-transparent text-right outline-none focus-visible:outline-none"
        type="text"
        inputMode={decimals ? 'decimal' : 'numeric'}
        placeholder="0"
        aria-label={label}
        value={shown}
        onChange={(e) => {
          const text = e.target.value.replace(decimals ? /[^0-9.]/g : /[^0-9]/g, '')
          setTyping(text)
          onValue(read(text), !text)
        }}
        onBlur={() => setTyping(null)}
      />
      <span className="text-xs text-ink-3">{suffix}</span>
    </span>
  )
}

function SavePresetSheet({ f, onClose }: { f: FormState; onClose: () => void }) {
  const { L, me, refresh } = useAppData()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    const clean = name.trim()
    if (!clean) return setError('Give it a name.')
    setBusy(true)
    const { error } = await supabase.from('split_presets').insert({
      user_id: me,
      group_id: f.groupId,
      name: clean,
      mode: f.mode,
      config: { included: f.included, exact: f.exact, percent: f.percent, shares: f.shares, adjust: f.adjust },
    })
    setBusy(false)
    if (error) return setError(/duplicate|unique/i.test(error.message) ? 'You already have one with that name here.' : error.message)
    await refresh()
    toast(`Saved as "${clean}"`)
    onClose()
  }

  return (
    <Sheet open onClose={onClose} title="Save this split" size="sm" subtitle={`One tap next time, for ${f.groupId ? L.groups[f.groupId]?.name : 'expenses outside a group'}.`}>
      <Field label="Name" error={error}>
        <input
          className="field"
          maxLength={40}
          placeholder="Rent, Bills, Weekend"
          value={name}
          data-autofocus
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void save()}
        />
      </Field>
      <Button className="mt-4 w-full" loading={busy} onClick={save}>
        Save
      </Button>
    </Sheet>
  )
}
