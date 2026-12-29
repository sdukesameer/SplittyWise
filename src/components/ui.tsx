import { useEffect, useId, useRef, type ButtonHTMLAttributes, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, Check, CheckCircle2, ChevronLeft, ChevronRight, Info, Loader2, X, XCircle } from 'lucide-react'
import { cn } from '@/lib/cn'
import { closes, shiftOf, speedometer } from '@/lib/drag'
import { dismissToast, useToasts } from '@/lib/toast'
import { settleConfirm, useConfirmRequest } from '@/lib/confirm'
import { money } from '@/domain/money'
import { monthLabel } from '@/domain/dates'

/* ------------------------------- buttons --------------------------------- */

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'soft'
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-brand text-on-brand hover:bg-brand/90',
  secondary: 'border border-line-strong bg-surface-2 text-ink hover:bg-surface-3',
  ghost: 'text-ink-2 hover:bg-surface-2 hover:text-ink',
  danger: 'bg-bad/10 text-bad hover:bg-bad/15',
  soft: 'bg-surface-2 text-ink hover:bg-surface-3',
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading,
  icon,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; loading?: boolean; icon?: ReactNode }) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || loading}
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:opacity-50',
        size === 'sm' && 'h-9 px-3 text-sm',
        size === 'md' && 'h-11 px-4 text-sm',
        size === 'lg' && 'h-13 px-5 text-base',
        VARIANTS[variant],
        className,
      )}
    >
      {loading ? <Loader2 className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  )
}

export function IconButton({ label, className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={cn('inline-flex size-10 items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-40', className)}
    >
      {children}
    </button>
  )
}

/* ------------------------------- inputs ---------------------------------- */

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("relative h-7 w-12 shrink-0 rounded-full transition-colors after:absolute after:-inset-2 after:content-[''] disabled:opacity-40", checked ? 'bg-brand' : 'bg-surface-3')}
    >
      <span className={cn('absolute top-1 left-1 size-5 rounded-full bg-white shadow transition-transform ', checked && 'translate-x-5')} />
    </button>
  )
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
  size = 'md',
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: ReactNode }[]
  className?: string
  size?: 'sm' | 'md'
}) {
  return (
    <div role="radiogroup" className={cn('inline-flex rounded-lg border border-line bg-surface-2 p-1', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'flex-1 rounded-md font-medium whitespace-nowrap transition-colors',
            size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-sm',
            value === o.value ? 'bg-surface text-ink ring-1 ring-line' : 'text-ink-3 hover:text-ink-2',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Field({ label, hint, error, children, className }: { label?: string; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <label className={cn('block', className)}>
      {label && <span className="label">{label}</span>}
      {children}
      {error ? <span className="mt-1.5 block text-xs text-bad">{error}</span> : hint ? <span className="mt-1.5 block text-xs text-ink-3">{hint}</span> : null}
    </label>
  )
}

/* ------------------------------ feedback --------------------------------- */

export function Progress({ value, tone, className, height = 'h-2' }: { value: number; tone?: string; className?: string; height?: string }) {
  const v = Math.max(0, Math.min(1, value))
  const color = tone ?? (value >= 1 ? 'bg-bad' : value >= 0.85 ? 'bg-warn' : 'bg-good')
  return (
    <div className={cn('overflow-hidden rounded-full bg-surface-3', height, className)} role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn('h-full rounded-full transition-[width] ', color)} style={{ width: `${v * 100}%` }} />
    </div>
  )
}

/** A circular gauge. */
export function Ring({ value, size = 120, stroke = 12, children, color, track = 'rgb(255 255 255 / 0.14)' }: { value: number; size?: number; stroke?: number; children?: ReactNode; color?: string; track?: string }) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const v = Math.max(0, Math.min(1, value))
  const tone = color ?? (value >= 1 ? '#fb7185' : value >= 0.85 ? '#fbbf24' : '#34d399')
  return (
    <div className="relative inline-grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={tone}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - v)}
          style={{ transition: 'stroke-dashoffset 1s var(--ease-out)' }}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">{children}</div>
    </div>
  )
}

export function Spinner({ className }: { className?: string }) {
  // A colour of its own replaces the grey: with both, stylesheet order decides.
  return <Loader2 className={cn('size-5 animate-spin', !className?.includes('text-') && 'text-ink-3', className)} />
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      {icon && <div className="mb-3 grid size-14 place-items-center rounded-xl bg-surface-2 text-2xl text-ink-3">{icon}</div>}
      <h3 className="text-base font-medium">{title}</h3>
      {children && <p className="mt-1 max-w-sm text-sm text-ink-3">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function Notice({ tone = 'info', children, className }: { tone?: 'info' | 'warn' | 'bad' | 'good'; children: ReactNode; className?: string }) {
  const tones = { info: 'border-info/30 bg-info/10 text-info', warn: 'border-warn/30 bg-warn/10 text-warn', bad: 'border-bad/30 bg-bad/10 text-bad', good: 'border-good/30 bg-good/10 text-good' }
  const Icon = { info: Info, warn: AlertTriangle, bad: XCircle, good: CheckCircle2 }[tone]
  return (
    <div className={cn('flex gap-2.5 rounded-lg border px-3.5 py-3 text-sm', tones[tone], className)}>
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 text-ink-2 [&_strong]:text-ink">{children}</div>
    </div>
  )
}

/* -------------------------------- money ---------------------------------- */

/** An amount that privacy mode can blur. Signs are said in words, not shown. */
export function Money({ paise, className }: { paise: number; className?: string }) {
  return <span className={cn('money num', className)}>{money(paise)}</span>
}

/** The figure on a tile: words, or an amount in paise. An amount is sized to
 *  fit half a phone, because one with its end cut off is a wrong one. */
export function Figure({ value, className }: { value: number | string; className?: string }) {
  const amount = typeof value === 'number'
  return (
    <div className="@container mt-1 flex h-7 items-center">
      <p className={cn('truncate text-xl font-medium', className)} style={amount ? { fontSize: `clamp(0.7rem, ${(166 / money(value).length).toFixed(1)}cqw, 1.25rem)` } : undefined}>
        {amount ? <Money paise={value} /> : value}
      </p>
    </div>
  )
}

/** A balance from my side: words as well as colour, since colour alone is not
 *  a signal everyone can read. */
export function Balance({ net, owed = 'owes you', owe = 'you owe', className }: { net: number; owed?: string; owe?: string; className?: string }) {
  if (net === 0) return <span className={cn('text-sm text-ink-3', className)}>settled up</span>
  return (
    <span className={cn('flex shrink-0 flex-col items-end leading-tight', net > 0 ? 'text-good' : 'text-bad', className)}>
      <span className="text-xs">{net > 0 ? owed : owe}</span>
      <Money paise={net} className="font-medium" />
    </span>
  )
}

/** Steps through months written as 'YYYY-MM'. */
export function MonthNav({ value, onChange, max, className }: { value: string; onChange: (v: string) => void; max?: string; className?: string }) {
  const go = (by: number) => {
    const [y, m] = value.split('-').map(Number)
    const d = new Date(y, m - 1 + by, 1)
    onChange(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  return (
    <div className={cn('inline-flex items-center gap-1 rounded-lg border border-line bg-surface-2 p-1', className)}>
      <IconButton label="Previous month" className="size-8" onClick={() => go(-1)}>
        <ChevronLeft className="size-4" />
      </IconButton>
      <span className="min-w-28 text-center text-sm font-medium">{monthLabel(value + '-01')}</span>
      <IconButton label="Next month" className="size-8" disabled={!!max && value >= max} onClick={() => go(1)}>
        <ChevronRight className="size-4" />
      </IconButton>
    </div>
  )
}

/** One choice from a list, each a full-width row with a tick. */
export function OptionList<T extends string>({ value, options, onPick }: { value: T; options: { value: T; label: ReactNode; hint?: ReactNode }[]; onPick: (v: T) => void }) {
  return (
    <div role="radiogroup" className="divide-y divide-line overflow-hidden rounded-lg border border-line">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onPick(o.value)}
          className={cn('flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2', o.value === value && 'bg-brand/10')}
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{o.label}</span>
            {o.hint && <span className="mt-0.5 block text-xs text-ink-3">{o.hint}</span>}
          </span>
          {o.value === value && <Check className="size-4 text-brand-ink" />}
        </button>
      ))}
    </div>
  )
}

/** A form row that opens a picker. */
export function PickerRow({ label, value, empty, onClick, icon }: { label: string; value: ReactNode; empty?: boolean; onClick: () => void; icon?: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm transition-colors hover:bg-surface-2">
      {icon && <span className="text-ink-3">{icon}</span>}
      <span className="shrink-0 text-ink-2">{label}</span>
      <span className={cn('ml-auto min-w-0 truncate font-medium', empty && 'text-ink-3')}>{value}</span>
      <ChevronRight className="size-4 shrink-0 text-ink-3" />
    </button>
  )
}

/* -------------------------------- sheet ---------------------------------- */

/**
 * Pulling a phone's sheet down by its top closes it. The sheet and the shade
 * behind it follow the finger directly, without a render for every move.
 */
function useSheetDrag(open: boolean, onClose: () => void) {
  const panel = useRef<HTMLDivElement>(null)
  const shade = useRef<HTMLDivElement>(null)
  const held = useRef<{ id: number; from: number; y: number; meter: ReturnType<typeof speedometer> } | null>(null)
  const closing = useRef(0)
  // Closed some other way meanwhile: it must not be closed a second time, which
  // could answer the next question that opens in it.
  useEffect(() => () => clearTimeout(closing.current), [open])

  const place = (y: number, ms: number) => {
    if (!panel.current || !shade.current) return
    const ease = 'cubic-bezier(0.32, 0.72, 0, 1)'
    panel.current.style.transition = ms ? `transform ${ms}ms ${ease}` : 'none'
    panel.current.style.pointerEvents = shade.current.style.pointerEvents = ''
    panel.current.style.transform = y ? `translateY(${y}px)` : ''
    shade.current.style.transition = ms ? `opacity ${ms}ms ${ease}` : 'none'
    shade.current.style.opacity = String(1 - y / panel.current.offsetHeight)
  }
  const letGo = (e: ReactPointerEvent, cancelled: boolean) => {
    const d = held.current
    if (!d || !panel.current || e.pointerId !== d.id) return
    held.current = null
    const height = panel.current.offsetHeight
    const speed = d.meter.speed(e.timeStamp)
    if (cancelled || !closes(d.y, height, speed)) return place(0, 250)
    // A faster flick finishes sooner.
    const ms = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : Math.round(Math.min(280, Math.max(140, (height - d.y) / Math.max(speed, 0.1))))
    place(height, ms)
    // On its way out: nothing in it can be pressed any more.
    if (shade.current) panel.current.style.pointerEvents = shade.current.style.pointerEvents = 'none'
    closing.current = window.setTimeout(() => {
      onClose()
      // Closing may lead to another step in this same sheet: bring it back.
      requestAnimationFrame(() => place(0, 250))
    }, ms)
  }
  const drag = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      const el = panel.current
      // The first finger always starts afresh: an earlier one may have lifted
      // after its sheet was gone.
      if (!e.isPrimary || !el || !shade.current || e.button || !matchMedia('(max-width: 639.98px)').matches) return
      if ((e.target as Element).closest('button, a, input')) return
      // Caught where it is now, even while still sliding in. The entrance
      // has to go first, because an animation wins over a style.
      const y = Math.max(0, shiftOf(el, 'y'))
      el.style.animation = shade.current.style.animation = 'none'
      e.currentTarget.setPointerCapture(e.pointerId)
      held.current = { id: e.pointerId, from: e.clientY - y, y, meter: speedometer(e.clientY, e.timeStamp) }
      place(y, 0)
    },
    onPointerMove: (e: ReactPointerEvent) => {
      const d = held.current
      if (!d || e.pointerId !== d.id) return
      d.meter.move(e.clientY, e.timeStamp)
      // It stops at the top: pulled higher, it would leave a gap below.
      d.y = Math.max(0, e.clientY - d.from)
      place(d.y, 0)
    },
    onPointerUp: (e: ReactPointerEvent) => letGo(e, false),
    onPointerCancel: (e: ReactPointerEvent) => letGo(e, true),
  }
  return { panel, shade, drag }
}

const openSheets: number[] = []
let sheetSeq = 0

/**
 * A dialog: a bottom sheet on phones, a centred panel on larger screens.
 * Escape, the backdrop and pulling its top down close it; the page behind
 * stops scrolling.
 */
export function Sheet({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  size = 'md',
  dismissable = true,
}: {
  open: boolean
  onClose: () => void
  title?: ReactNode
  subtitle?: ReactNode
  children: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl'
  dismissable?: boolean
}) {
  const id = useRef(++sheetSeq)
  const titleId = useId()
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })
  const { panel, shade, drag } = useSheetDrag(open, onClose)

  useEffect(() => {
    if (!open) return
    const me = id.current
    openSheets.push(me)
    const previous = document.activeElement as HTMLElement | null
    document.documentElement.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissable && openSheets[openSheets.length - 1] === me) {
        e.stopPropagation()
        closeRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    requestAnimationFrame(() => {
      // Somebody quick is already typing in it: do not take the cursor away.
      if (panel.current?.contains(document.activeElement)) return
      const target = panel.current?.querySelector<HTMLElement>('[autofocus], [data-autofocus]')
      ;(target ?? panel.current)?.focus({ preventScroll: true })
    })
    return () => {
      window.removeEventListener('keydown', onKey)
      openSheets.splice(openSheets.indexOf(me), 1)
      if (!openSheets.length) document.documentElement.style.overflow = ''
      previous?.focus?.({ preventScroll: true })
    }
  }, [open, dismissable, panel])

  if (!open) return null
  const widths = { sm: 'sm:max-w-md', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl', xl: 'sm:max-w-4xl' }
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6" role="presentation">
      <div ref={shade} className="absolute inset-0 animate-fade-in bg-black/60" onClick={() => dismissable && onClose()} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className={cn(
          'relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-line-strong bg-surface shadow-xl outline-none',
          'animate-sheet sm:animate-rise sm:rounded-2xl',
          widths[size],
        )}
      >
        <div data-sheet-top className={cn('shrink-0', dismissable && 'max-sm:touch-none')} {...(dismissable && drag)}>
          {dismissable && <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-line-strong sm:hidden" aria-hidden />}
          {(title || dismissable) && (
            <div className="flex items-start gap-3 px-5 pt-3 pb-2 sm:pt-5">
              <div className="min-w-0 flex-1">
                {title && (
                  <h2 id={titleId} className="text-xl font-medium">
                    {title}
                  </h2>
                )}
                {subtitle && <p className="mt-0.5 text-sm text-ink-3">{subtitle}</p>}
              </div>
              {dismissable && (
                <IconButton label="Close" onClick={onClose} className="-mr-2 size-9">
                  <X className="size-5" />
                </IconButton>
              )}
            </div>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">{children}</div>
        {footer && <div className="pb-safe border-t border-line bg-surface px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

/* ------------------------------ app hosts -------------------------------- */

export function Toaster() {
  const toasts = useToasts()
  const icon = { success: CheckCircle2, error: XCircle, info: Info, warning: AlertTriangle }
  const tone = { success: 'text-good', error: 'text-bad', info: 'text-info', warning: 'text-warn' }
  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[60] flex flex-col items-center gap-2 px-4 md:bottom-6 [body:has([role=dialog])_&]:top-[max(env(safe-area-inset-top),12px)] [body:has([role=dialog])_&]:bottom-auto" aria-live="polite">
      {toasts.map((t) => {
        const Icon = icon[t.kind]
        return (
          <div key={t.id} className="pointer-events-auto flex w-full max-w-md animate-rise items-center gap-3 rounded-lg border border-line-strong bg-surface-2 px-4 py-3 shadow-lg">
            <Icon className={cn('size-5 shrink-0', tone[t.kind])} />
            <p className="min-w-0 flex-1 text-sm">{t.message}</p>
            {t.action && (
              <button
                type="button"
                className="shrink-0 rounded-md px-2.5 py-1 text-sm font-medium text-brand-ink hover:bg-brand/15"
                onClick={() => {
                  t.action!.onClick()
                  dismissToast(t.id)
                }}
              >
                {t.action.label}
              </button>
            )}
            <button type="button" aria-label="Dismiss" className="shrink-0 text-ink-3 hover:text-ink" onClick={() => dismissToast(t.id)}>
              <X className="size-4" />
            </button>
          </div>
        )
      })}
    </div>,
    document.body,
  )
}

export function ConfirmHost() {
  const req = useConfirmRequest()
  return (
    <Sheet open={!!req} onClose={() => settleConfirm(false)} title={req?.title} size="sm">
      {req?.message && <p className="text-sm whitespace-pre-line text-ink-2">{req.message}</p>}
      <div className="mt-5 flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={() => settleConfirm(false)}>
          {req?.cancelLabel ?? 'Cancel'}
        </Button>
        <Button variant={req?.danger ? 'danger' : 'primary'} className="flex-1" data-autofocus onClick={() => settleConfirm(true)}>
          {req?.confirmLabel ?? 'OK'}
        </Button>
      </div>
    </Sheet>
  )
}

export function SectionTitle({ children, action, className }: { children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-3 flex items-center justify-between gap-3', className)}>
      <h2 className="text-base font-medium text-ink">{children}</h2>
      {action}
    </div>
  )
}
