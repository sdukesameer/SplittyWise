import { useEffect, useRef, useState } from 'react'
import { ClipboardPaste, ImagePlus, ListPlus, PlugZap, Plus, ReceiptText, ScanLine, Timer, X } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { cn } from '@/lib/cn'
import { toast } from '@/lib/toast'
import { money } from '@/domain/money'
import { itemisedNote, itemisedSplit, parseReceipt, type ReceiptRow } from '@/domain/receipt'
import type { Item, Paise, Uuid } from '@/domain/types'
import { MoneyField } from '@/components/AmountInput'
import { Button, Empty, IconButton, Money, Notice, Sheet, Spinner } from '@/components/ui'
import { MAX_SHOTS, readerReady, readImages, type ScanResult } from './scan-client'

export interface Itemised {
  grandTotal: Paise
  totals: Record<Uuid, Paise>
  note: string
  items: Item[]
}

type Row = Item & { key: number }
type Stage =
  | { at: 'pick' }
  | { at: 'paste' }
  | { at: 'reading'; many: boolean; hint: string }
  | { at: 'failed'; message: string }
  | { at: 'unconfigured' }
  | { at: 'busy'; result: Extract<ScanResult, { kind: 'busy' }>; files: File[]; append: boolean }
  | { at: 'items'; warnings: string[]; by?: string }

let keys = 0
const newRow = (who: Uuid[]): Row => ({ key: ++keys, name: '', qty: 1, totalPaise: 0, kind: 'item', who })

/** Reads a receipt into lines, each shared by whoever had it. Opened with
 *  saved items, it goes straight to them: an egg bought for one person can be
 *  shared out weeks later without scanning anything again. */
export function Scanner({ people, items, onApply, onClose }: { people: Uuid[]; items?: Item[]; onApply: (r: Itemised) => void; onClose: () => void }) {
  const { firstName } = useAppData()
  // Whoever has since left the expense must not keep a share of the egg.
  const [rows, setRows] = useState<Row[]>(() => (items ?? []).map((r) => ({ ...r, key: ++keys, who: (r.who ?? []).filter((id) => people.includes(id)) })))
  const [stage, setStage] = useState<Stage>(items?.length ? { at: 'items', warnings: [] } : { at: 'pick' })
  const picker = useRef<HTMLInputElement>(null)
  const appending = useRef(false)
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])

  const choose = (append: boolean) => {
    appending.current = append
    picker.current?.click()
  }
  const byHand = () => {
    setRows([newRow([...people])])
    setStage({ at: 'items', warnings: [] })
  }
  const toRows = (found: ReceiptRow[]): Row[] =>
    // An item starts as everybody's, which is right more often than not.
    found.map((r) => ({ ...r, key: ++keys, who: r.kind === 'fee' ? [] : [...people] }))

  const read = async (files: File[], append: boolean) => {
    const many = files.length > 1
    setStage({ at: 'reading', many, hint: 'Picking out item names and prices.' })
    let result: ScanResult
    try {
      result = await readImages(files, (hint) => open.current && setStage({ at: 'reading', many, hint }))
    } catch (err) {
      if (open.current) setStage({ at: 'failed', message: (err as Error).message })
      return
    }
    if (!open.current) return
    if (result.kind === 'unconfigured') return setStage({ at: 'unconfigured' })
    if (result.kind === 'busy') return setStage({ at: 'busy', result, files, append })

    const warnings = result.ocr ? ['Read by text recognition, not AI. Check every name and price.'] : []
    let fresh = toRows(result.rows)
    if (append) {
      // Two pictures of one order overlap: the same line at the same price
      // is the same line.
      const seen = new Set(rows.map((r) => `${r.name.toLowerCase()}|${r.totalPaise}`))
      fresh = fresh.filter((r) => {
        const key = `${r.name.toLowerCase()}|${r.totalPaise}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      warnings.push(fresh.length ? `Added ${fresh.length} more ${fresh.length === 1 ? 'line' : 'lines'}.` : 'Nothing new in those. Every line was already on the list.')
    }
    setRows(append ? [...rows, ...fresh] : fresh)
    setStage({ at: 'items', warnings, by: result.by })
  }

  const split = itemisedSplit(rows, people)
  const apply = () => {
    const usable = rows.filter((r) => r.totalPaise > 0 && r.name.trim())
    if (!usable.length) return toast('Add at least one line with a name and a price', 'error')
    const s = itemisedSplit(usable, people)
    if (s.grandTotal <= 0) return toast('Nothing is assigned to anyone yet', 'error')
    onApply({
      grandTotal: s.grandTotal,
      totals: s.totals,
      note: itemisedNote(usable, firstName),
      items: usable.map(({ name, qty, totalPaise, kind, who }) => ({ name: name.trim(), qty, totalPaise, kind, who })),
    })
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={items?.length ? 'Edit the items' : 'Scan a receipt'}
      subtitle={stage.at === 'items' ? `Tick who is in on each line${stage.by ? ` · read by ${stage.by}` : ''}` : undefined}
      size={stage.at === 'items' ? 'lg' : 'md'}
      footer={
        stage.at === 'items' && (
          <div>
            <Totals rows={rows} people={people} split={split} />
            <Button className="mt-3 w-full" onClick={apply}>
              Use this split · {money(split.grandTotal)}
            </Button>
          </div>
        )
      }
    >
      <input
        ref={picker}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])].slice(0, MAX_SHOTS)
          e.target.value = ''
          if (files.length) void read(files, appending.current)
        }}
      />
      {stage.at === 'pick' && <Pick onPick={() => choose(false)} onPaste={() => setStage({ at: 'paste' })} onHand={byHand} />}
      {stage.at === 'paste' && (
        <Paste
          onBack={() => setStage({ at: 'pick' })}
          onText={(text) => {
            const parsed = parseReceipt(text)
            if (!parsed.rows.length) return 'No priced lines in that. Each line needs a name and an amount.'
            const warnings: string[] = []
            if (parsed.merged) warnings.push(`Folded away ${parsed.merged} repeated ${parsed.merged === 1 ? 'line' : 'lines'}. Add it back if it was a real second one.`)
            if (parsed.glyph) warnings.push(`Every ₹ had turned into "${parsed.glyph}", which has been undone. Glance down the amounts.`)
            setRows(toRows(parsed.rows))
            setStage({ at: 'items', warnings })
            return null
          }}
        />
      )}
      {stage.at === 'reading' && (
        <div className="flex flex-col items-center py-14 text-center" aria-live="polite">
          <Spinner className="size-9 text-brand-ink" />
          <h3 className="mt-4 font-semibold">Reading {stage.many ? 'the pictures' : 'the receipt'}</h3>
          <p className="mt-1 text-sm text-ink-3">{stage.hint}</p>
        </div>
      )}
      {stage.at === 'failed' && (
        <Empty icon={<ScanLine className="size-6" />} title="Could not read that" action={<Fallbacks onRetry={() => setStage({ at: 'pick' })} retry="Try other pictures" onPaste={() => setStage({ at: 'paste' })} onHand={byHand} />}>
          {stage.message}
        </Empty>
      )}
      {stage.at === 'unconfigured' && (
        <Empty icon={<PlugZap className="size-6" />} title="No reader is set up" action={<Fallbacks onPaste={() => setStage({ at: 'paste' })} onHand={byHand} />}>
          This site cannot read pictures yet. Pasting the order text needs nothing and is read exactly.
        </Empty>
      )}
      {stage.at === 'busy' && <Busy {...stage} onRetry={() => void read(stage.files, stage.append)} onPaste={() => setStage({ at: 'paste' })} onHand={byHand} />}
      {stage.at === 'items' && (
        <div className="space-y-3">
          {stage.warnings.map((w) => (
            <Notice key={w} tone="warn">
              {w}
            </Notice>
          ))}
          {rows.map((r) => (
            <RowEditor key={r.key} row={r} people={people} onChange={(next) => setRows(rows.map((x) => (x.key === r.key ? next : x)))} onRemove={() => setRows(rows.filter((x) => x.key !== r.key))} />
          ))}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" icon={<Plus className="size-4" />} onClick={() => setRows([...rows, newRow([...people])])}>
              Add a line
            </Button>
            <Button variant="secondary" icon={<ImagePlus className="size-4" />} onClick={() => choose(true)}>
              More pictures
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  )
}

/* -------------------------------- stages --------------------------------- */

function Pick({ onPick, onPaste, onHand }: { onPick: () => void; onPaste: () => void; onHand: () => void }) {
  const [ready, setReady] = useState<boolean | null>(null)
  useEffect(() => {
    let alive = true
    void readerReady().then((r) => alive && setReady(r))
    return () => {
      alive = false
    }
  }, [])
  return (
    <div className="flex flex-col items-center py-4 text-center">
      <span className="grid size-16 place-items-center rounded-3xl bg-gradient-to-br from-brand to-brand-2 text-white shadow-lg shadow-brand/30">
        <ReceiptText className="size-8" />
      </span>
      <h3 className="mt-4 font-semibold">Pick your screenshots</h3>
      <p className="mt-1 max-w-sm text-sm text-ink-3">An order screen from Zepto, Blinkit, Instamart, BigBasket or Swiggy, or a photo of a bill. Up to {MAX_SHOTS}, read together as one order.</p>
      <div className="mt-5 w-full max-w-xs space-y-2">
        <Button className="w-full" icon={<ScanLine className="size-4" />} disabled={ready === false} onClick={onPick}>
          Read pictures
        </Button>
        <Button variant="secondary" className="w-full" icon={<ClipboardPaste className="size-4" />} onClick={onPaste}>
          Paste the order text
        </Button>
        <Button variant="ghost" className="w-full" icon={<ListPlus className="size-4" />} onClick={onHand}>
          Type the items in
        </Button>
      </div>
      <p className="mt-4 max-w-xs text-xs text-ink-3">
        {ready === false
          ? 'No reader is set up on this site, so pictures cannot be read. Pasting works without one.'
          : ready
            ? 'Pictures are sent to be read and are not stored. Pasted text stays on this device.'
            : 'Pasted text is read exactly, so reach for it if a scan comes out wrong.'}
      </p>
    </div>
  )
}

function Paste({ onText, onBack }: { onText: (text: string) => string | null; onBack: () => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  return (
    <div>
      <p className="mb-3 text-sm text-ink-3">Long-press the item list in the app or the email, choose Copy, and paste it here.</p>
      <textarea className="field min-h-52 font-mono text-sm leading-relaxed" placeholder={'Onion 1 kg  ₹42\nAmul Butter 500 g  ₹265\nHandling Fee  ₹12'} value={text} data-autofocus autoFocus onChange={(e) => setText(e.target.value)} />
      {error && <p className="mt-2 text-sm text-bad">{error}</p>}
      <div className="mt-3 flex gap-2">
        <Button variant="secondary" onClick={onBack}>
          Back
        </Button>
        <Button className="flex-1" onClick={() => setError(text.trim() ? onText(text) : 'Paste the order first.')}>
          Read it
        </Button>
      </div>
    </div>
  )
}

function Fallbacks({ onRetry, retry, onPaste, onHand }: { onRetry?: () => void; retry?: string; onPaste: () => void; onHand: () => void }) {
  return (
    <div className="flex flex-col gap-2">
      {onRetry && <Button onClick={onRetry}>{retry}</Button>}
      <Button variant={onRetry ? 'secondary' : 'primary'} onClick={onPaste}>
        Paste the order text
      </Button>
      <Button variant="ghost" onClick={onHand}>
        Type the items in
      </Button>
    </div>
  )
}

function Busy({ result, onRetry, onPaste, onHand }: { result: Extract<ScanResult, { kind: 'busy' }>; onRetry: () => void; onPaste: () => void; onHand: () => void }) {
  const [left, setLeft] = useState(Math.ceil(result.retryInMs / 1000))
  useEffect(() => {
    if (left <= 0) return
    const t = setTimeout(() => setLeft(left - 1), 1000)
    return () => clearTimeout(t)
  }, [left])
  return (
    <div className="flex flex-col items-center py-6 text-center">
      <span className="grid size-14 place-items-center rounded-3xl bg-surface-2 text-ink-3">
        <Timer className="size-6" />
      </span>
      <h3 className="mt-3 font-semibold">{result.message}</h3>
      <ul className="mt-2 max-w-sm space-y-0.5 text-xs text-ink-3">
        {result.tried.map((t, i) => (
          <li key={i}>
            {t.label || t.id}: {t.error || 'failed'}
          </li>
        ))}
      </ul>
      <div className="mt-5 flex w-full max-w-xs flex-col gap-2">
        <Button disabled={left > 0} onClick={onRetry}>
          {left > 0 ? `Try again in ${left}s` : 'Try again'}
        </Button>
        <Button variant="secondary" onClick={onPaste}>
          Paste the order text
        </Button>
        <Button variant="ghost" onClick={onHand}>
          Type the items in
        </Button>
      </div>
    </div>
  )
}

/* --------------------------------- lines --------------------------------- */

function RowEditor({ row, people, onChange, onRemove }: { row: Row; people: Uuid[]; onChange: (r: Row) => void; onRemove: () => void }) {
  const { firstName } = useAppData()
  const orphan = row.kind === 'item' && !row.who.length
  const all = row.who.length === people.length
  return (
    <div className={cn('rounded-2xl border p-3', orphan ? 'border-bad/40 bg-bad/5' : 'border-line bg-surface-2/50')}>
      <div className="flex items-center gap-2">
        <input className="min-w-0 flex-1 bg-transparent font-medium outline-none placeholder:text-ink-3 focus-visible:outline-none" placeholder="What is it?" aria-label="Item name" value={row.name} onChange={(e) => onChange({ ...row, name: e.target.value })} />
        <input
          className="num w-10 rounded-lg bg-transparent text-center text-sm text-ink-3 outline-none focus-visible:outline-none"
          inputMode="numeric"
          aria-label="Quantity"
          placeholder="×1"
          value={row.qty > 1 ? `×${row.qty}` : ''}
          onChange={(e) => {
            const q = parseInt(e.target.value.replace(/\D/g, ''), 10)
            onChange({ ...row, qty: q >= 1 && q <= 99 ? q : 1 })
          }}
        />
        <MoneyField paise={row.totalPaise} label="Price" onPaise={(v) => onChange({ ...row, totalPaise: v })} />
        <IconButton label="Remove this line" className="size-8" onClick={onRemove}>
          <X className="size-4" />
        </IconButton>
      </div>
      {row.kind === 'fee' ? (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-ink-3">
          Shared by what each person ordered
          <button type="button" className="font-semibold text-brand-ink hover:underline" onClick={() => onChange({ ...row, kind: 'item', who: [...people] })}>
            Assign it myself
          </button>
        </p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {people.map((id) => {
            const on = row.who.includes(id)
            return (
              <button key={id} type="button" aria-pressed={on} className={cn('chip px-2.5 py-1 text-xs', on && 'chip-on')} onClick={() => onChange({ ...row, who: on ? row.who.filter((x) => x !== id) : [...row.who, id] })}>
                {firstName(id)}
              </button>
            )
          })}
          {people.length > 1 && (
            <button type="button" className="px-2 text-xs font-semibold text-brand-ink" onClick={() => onChange({ ...row, who: all ? [] : [...people] })}>
              {all ? 'None' : 'All'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function Totals({ rows, people, split }: { rows: Row[]; people: Uuid[]; split: ReturnType<typeof itemisedSplit> }) {
  const { firstName } = useAppData()
  const orphans = rows.filter((r) => r.kind === 'item' && r.totalPaise > 0 && !r.who.length).length
  return (
    <div className="space-y-1.5 text-sm">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {people.map((id) => (
          <span key={id} className="text-ink-2">
            {firstName(id)} <Money paise={split.totals[id] ?? 0} className="font-semibold text-ink" />
          </span>
        ))}
      </div>
      <p className="text-xs text-ink-3">
        Items {money(split.itemsTotal)}
        {split.feesTotal > 0 && ` · fees ${money(split.feesTotal)}, shared by order size`}
        {orphans > 0 && (
          <span className="text-bad">
            {' '}
            · {orphans} {orphans === 1 ? 'line has' : 'lines have'} nobody ticked and {orphans === 1 ? 'is' : 'are'} left out
          </span>
        )}
      </p>
    </div>
  )
}
