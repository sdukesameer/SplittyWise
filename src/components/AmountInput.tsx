import { useRef, useState, type RefObject } from 'react'
import { cn } from '@/lib/cn'
import { cleanAmountText, evalAmount, isExpression } from '@/domain/calc'
import { money, rupees, toPaise } from '@/domain/money'
import type { Paise } from '@/domain/types'

/** "1,200", "₹1200", "1200." or "240+80*2": anything a person might type. */
export function parseAmount(text: string): Paise {
  if (isExpression(text)) return evalAmount(text) ?? 0
  const cleaned = text.replace(/[^0-9.]/g, '')
  if (!cleaned || cleaned === '.') return 0
  const [whole, ...rest] = cleaned.split('.')
  return toPaise(rest.length ? `${whole || '0'}.${rest.join('').slice(0, 2)}` : whole)
}

/* A phone's number pad has no + − × ÷, and a letter keyboard lets letters in.
   So the field asks for the number pad and these four keys sit under it. */
const SIGNS = [
  { sign: '+', face: '+', name: 'plus' },
  { sign: '-', face: '−', name: 'minus' },
  { sign: '*', face: '×', name: 'times' },
  { sign: '/', face: '÷', name: 'divided by' },
]

/** The big amount field: digits and signs only, and it does sums. */
export function AmountInput({
  text,
  onText,
  onEnter,
  inputRef,
  autoFocus,
  label = 'Amount, or a sum like 240+80*2',
}: {
  text: string
  onText: (text: string) => void
  onEnter?: () => void
  inputRef?: RefObject<HTMLInputElement | null>
  autoFocus?: boolean
  label?: string
}) {
  const own = useRef<HTMLInputElement>(null)
  const ref = inputRef ?? own
  const sum = isExpression(text)
  const total = sum ? evalAmount(text) : null

  const press = (sign: string) => {
    const el = ref.current
    const start = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? text.length
    onText(cleanAmountText(text.slice(0, start) + sign + text.slice(end)))
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + 1, start + 1)
    })
  }

  return (
    <div>
      <div className="flex items-baseline gap-2 rounded-lg border border-line bg-surface-2 px-4 py-2.5 transition-colors focus-within:border-brand/60 focus-within:ring-4 focus-within:ring-brand/15">
        <span className="text-2xl text-ink-3">₹</span>
        <input
          ref={ref}
          className="num w-full min-w-0 bg-transparent text-3xl! font-medium outline-none placeholder:text-ink-3 focus-visible:outline-none"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="0.00"
          aria-label={label}
          value={text}
          autoFocus={autoFocus}
          onChange={(e) => {
            const el = e.target
            const clean = cleanAmountText(el.value)
            if (clean !== el.value) {
              // Keep the caret where the person left it.
              const at = cleanAmountText(el.value.slice(0, el.selectionStart ?? el.value.length)).length
              requestAnimationFrame(() => el.setSelectionRange(at, at))
            }
            onText(clean)
          }}
          // Leaving the field settles a sum into what it came to.
          onBlur={() => {
            if (total !== null && total > 0) onText(rupees(total))
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            onEnter?.()
          }}
        />
      </div>
      <div className="mt-2 flex items-center gap-1.5">
        <span role="group" aria-label="Add a sign" className="flex gap-1.5">
          {SIGNS.map((s) => (
            <button
              key={s.sign}
              type="button"
              aria-label={s.name}
              className="h-8 w-10 rounded-md border border-line bg-surface-2 font-medium text-ink-2 hover:text-ink"
              // Keeps the focus, and the keyboard, on the field: no blur, so a
              // sum still being typed is not settled early.
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => press(s.sign)}
            >
              {s.face}
            </button>
          ))}
        </span>
        {sum && (
          <span className={cn('num ml-auto text-sm font-medium', total === null ? 'text-warn' : 'text-good')} aria-live="polite">
            {total === null ? 'That does not add up yet' : `= ${money(total)}`}
          </span>
        )}
      </div>
    </div>
  )
}

/** A small money field for one person's share. */
export function MoneyField({
  paise,
  onPaise,
  label,
  prefix = '₹',
}: {
  paise: Paise
  /** `blank` is true when the field was emptied rather than set to zero. */
  onPaise: (paise: Paise, blank: boolean) => void
  label: string
  prefix?: string
}) {
  // While it is being typed in, show the typing: "12." is not yet "12.00".
  const [typing, setTyping] = useState<string | null>(null)
  const shown = typing !== null && parseAmount(typing) === paise ? typing : paise ? rupees(paise) : ''
  return (
    // In lakhs a figure needs more room: its end must not slide out of sight.
    <span className={cn('flex shrink-0 items-center gap-1 rounded-md', paise >= 100_000_00 ? 'w-34' : 'w-28', 'border border-line bg-surface-2 px-2.5 py-1.5 focus-within:border-brand/60')}>
      <span className="text-sm text-ink-3">{prefix}</span>
      <input
        className="num w-full min-w-0 bg-transparent text-right outline-none focus-visible:outline-none"
        type="text"
        inputMode="decimal"
        placeholder="0.00"
        aria-label={label}
        value={shown}
        onChange={(e) => {
          const text = e.target.value.replace(/[^0-9.]/g, '')
          setTyping(text)
          onPaise(parseAmount(text), !text.trim())
        }}
        onBlur={() => setTyping(null)}
      />
    </span>
  )
}
