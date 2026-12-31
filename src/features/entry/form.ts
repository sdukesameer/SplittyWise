/* What the expense form holds, and every rule about how it changes. Pure, so
   the rules can be tested without a screen. */

import { categoryForEmoji, guessEmoji } from '@/domain/emoji'
import { money, rupees, toPaise } from '@/domain/money'
import { paidMap } from '@/domain/balances'
import { cadenceLabel, MONTH_END, MONTH_START, repeatLabel } from '@/domain/recurring'
import { computeSplit, deriveBlank, SPLIT_MODES, splitsPayload, type SplitResult } from '@/domain/splits'
import { usualPeopleFor, type ExpenseTemplate } from '@/domain/templates'
import type { Bill, Cadence, Expense, IsoDate, Item, Ledger, Paise, SplitMode, SplitPreset, Uuid } from '@/domain/types'

export interface FormState {
  /** Set when editing one that exists. */
  id: Uuid | null
  amountPaise: Paise
  amountText: string
  description: string
  emoji: string
  /** Chosen by hand, so typing must not change it. */
  emojiManual: boolean
  date: IsoDate
  /** Null means the expense is not in a group. */
  groupId: Uuid | null
  /** Everybody involved, always including me. */
  people: Uuid[]
  payerId: Uuid
  /** Who paid what, when more than one person did. */
  payers: Record<Uuid, Paise> | null
  mode: SplitMode
  /** Only `false` leaves somebody out of an equal split. */
  included: Record<Uuid, boolean>
  exact: Record<Uuid, Paise>
  percent: Record<Uuid, number>
  shares: Record<Uuid, number>
  adjust: Record<Uuid, Paise>
  /** The share filled in for the person, and so free to move again. */
  autofilled: Uuid | null
  /** Fields emptied or never typed in, which is not the same as zero. */
  note: string
  repeat: Cadence | null
  /** Monthly only: the first or last day, or null for the date's own day. */
  repeatAnchor: 'start' | 'end' | null
  /** Who to ask for the amount from next time, when it will not be the same. */
  ask: Uuid[] | null
  /** The waiting bill being given its amount. */
  bill: Uuid | null
  /** Null follows the icon. */
  category: string | null
  /** Undefined means untouched, and leaves whatever is stored alone. */
  items: Item[] | undefined
}

const NO_FIGURES = { included: {}, exact: {}, percent: {}, shares: {}, adjust: {}, autofilled: null }

export function blankForm(me: Uuid, date: IsoDate): FormState {
  return {
    id: null,
    amountPaise: 0,
    amountText: '',
    description: '',
    emoji: '🧾',
    emojiManual: false,
    date,
    groupId: null,
    people: [me],
    payerId: me,
    payers: null,
    mode: 'equal',
    ...NO_FIGURES,
    note: '',
    repeat: null,
    repeatAnchor: null,
    ask: null,
    bill: null,
    category: null,
    items: undefined,
  }
}

const isMode = (m: unknown): m is SplitMode => SPLIT_MODES.some((x) => x.key === m)

export function groupPeople(L: Ledger, gid: Uuid): Uuid[] {
  const members = L.members[gid] ?? []
  return members.includes(L.me) ? [...members] : [L.me, ...members]
}

/** Put the expense in a group: its people, my usual split there, and anybody
 *  it normally leaves out left out. */
export function withGroup(f: FormState, L: Ledger, gid: Uuid): FormState {
  const people = groupPeople(L, gid)
  const mine = L.memberRows.find((m) => m.group_id === gid && m.user_id === L.me)?.default_split_mode
  const usual = usualPeopleFor(L, gid)
  const included: Record<Uuid, boolean> = {}
  if (usual) for (const id of people) if (!usual.includes(id)) included[id] = false
  return {
    ...f,
    ...NO_FIGURES,
    included,
    groupId: gid,
    people,
    mode: isMode(mine) ? mine : 'equal',
    payers: null,
    payerId: people.includes(f.payerId) ? f.payerId : L.me,
  }
}

export function withFriends(f: FormState, L: Ledger, ids: Uuid[]): FormState {
  const people = [L.me, ...ids.filter((id) => id !== L.me)]
  return { ...f, ...NO_FIGURES, groupId: null, people, payers: null, payerId: people.includes(f.payerId) ? f.payerId : L.me }
}

/** Everybody an expense touches: me, whoever paid, whoever owes. */
function everyoneOn(e: Expense, me: Uuid): Uuid[] {
  return [...new Set([me, ...Object.keys(paidMap(e)), ...e.expense_splits.map((s) => s.user_id)])]
}

/** Shares as percentages that come to exactly 100. Rounded one by one, three
 *  equal shares are 33.33 each: 99.99, which cannot be saved. The odd
 *  hundredth goes to the largest. */
export function asPercent(shares: Record<Uuid, Paise>, total: Paise): Record<Uuid, number> {
  const ids = Object.keys(shares)
  if (!total || !ids.length) return {}
  const points = Object.fromEntries(ids.map((id) => [id, Math.round((shares[id] / total) * 10000)]))
  const largest = ids.reduce((a, b) => (shares[b] > shares[a] ? b : a))
  // Only the rounding: shares that never covered the total are left alone.
  if (ids.reduce((t, id) => t + shares[id], 0) === total) points[largest] += 10000 - ids.reduce((t, id) => t + points[id], 0)
  return Object.fromEntries(ids.map((id) => [id, points[id] / 100]))
}

export function fromExpense(e: Expense, me: Uuid): FormState {
  const total = toPaise(e.amount)
  const people = everyoneOn(e, me)
  const exact: Record<Uuid, Paise> = {}
  const included: Record<Uuid, boolean> = {}
  for (const s of e.expense_splits) {
    exact[s.user_id] = toPaise(s.amount)
  }
  // Absent counts as in, so whoever was left off is marked out: editing must
  // not quietly put them back and change everybody's share.
  for (const id of people) included[id] = id in exact
  const payerRows = e.expense_payers ?? []
  return {
    ...blankForm(me, e.expense_date),
    id: e.id,
    amountPaise: total,
    amountText: rupees(total),
    description: e.description,
    emoji: e.emoji || '🧾',
    emojiManual: true,
    groupId: e.group_id ?? null,
    people,
    payerId: e.payer_id,
    payers: payerRows.length > 1 ? Object.fromEntries(payerRows.map((r) => [r.user_id, toPaise(r.amount)])) : null,
    // Only amounts are stored. Shares and adjustments cannot be worked back
    // from them, so those open as the exact amounts they came to.
    mode: e.split_mode === 'shares' || e.split_mode === 'adjust' ? 'exact' : e.split_mode || 'equal',
    included,
    exact,
    percent: asPercent(exact, total),
    note: e.notes ?? '',
    category: e.category && e.category !== 'general' ? e.category : null,
    items: Array.isArray(e.items) ? e.items : undefined,
  }
}

/** A waiting bill, ready for its amount: the same people, in the same
 *  proportions. Anybody who has left since is simply not there. */
export function fromBill(b: Bill, L: Ledger): FormState {
  const inIt = b.splits.map((s) => s.user_id)
  const people = b.group_id ? groupPeople(L, b.group_id) : [...new Set([L.me, ...inIt, ...(b.payer_id ? [b.payer_id] : [])])]
  const last = Object.fromEntries(b.splits.filter((s) => people.includes(s.user_id) && toPaise(s.amount) > 0).map((s) => [s.user_id, toPaise(s.amount)]))
  const uneven = b.split_mode !== 'equal' && Object.keys(last).length > 0
  return {
    ...blankForm(L.me, b.due_on),
    bill: b.id,
    description: b.description,
    emoji: b.emoji || '🧾',
    emojiManual: true,
    groupId: b.group_id,
    people,
    payerId: b.payer_id && people.includes(b.payer_id) ? b.payer_id : L.me,
    mode: uneven ? 'percent' : 'equal',
    percent: uneven ? asPercent(last, Object.values(last).reduce((t, v) => t + v, 0)) : {},
    included: Object.fromEntries(people.map((id) => [id, inIt.includes(id)])),
    note: b.notes ?? '',
    category: b.category && b.category !== 'general' ? b.category : null,
  }
}

export function splitOf(f: FormState, L: Ledger): SplitResult {
  return computeSplit(f.mode, f.amountPaise, f.people, {
    included: f.included,
    exact: f.exact,
    percent: f.percent,
    shares: f.shares,
    adjust: f.adjust,
    rounding: (f.groupId && L.groups[f.groupId]?.rounding) || 'paise',
    payerId: f.payerId,
  })
}

/** Changing mode carries the figures across, so one can be tried without
 *  losing the work. */
export function withMode(f: FormState, L: Ledger, mode: SplitMode): FormState {
  if (mode === f.mode) return f
  const now = splitOf(f, L).byUser
  const next: FormState = { ...f, mode, autofilled: null }
  if (mode === 'exact') next.exact = Object.fromEntries(f.people.map((id) => [id, now[id] ?? 0]))
  // Percentages and shares typed earlier come back, unless somebody has been
  // left off or added since: they would be charged, or not, without a word.
  const isIn = (id: Uuid) => (f.amountPaise > 0 ? (now[id] ?? 0) > 0 : f.included[id] !== false)
  const fits = (figures: Record<Uuid, number>) => f.people.every((id) => (figures[id] ?? 0) > 0 === isIn(id))
  if (mode === 'percent' && f.amountPaise > 0 && !fits(f.percent))
    next.percent = asPercent(Object.fromEntries(f.people.map((id) => [id, now[id] ?? 0])), f.amountPaise)
  if (mode === 'shares' && !fits(f.shares)) next.shares = Object.fromEntries(f.people.map((id) => [id, isIn(id) ? 1 : 0]))
  return next
}

/**
 * One person's figure, typed. In exact and percent modes the last field left
 * blank follows from the others, so it is filled in; typing in a filled field
 * makes it the person's own again and it stops moving.
 */
export function withFigure(f: FormState, id: Uuid, value: number, blank: boolean): FormState {
  const key = f.mode as 'exact' | 'percent' | 'shares' | 'adjust'
  const figures = { ...f[key], [id]: value }
  if (blank) delete figures[id]
  const next: FormState = { ...f, [key]: figures, autofilled: f.autofilled === id ? null : f.autofilled }
  const total = key === 'exact' ? f.amountPaise : key === 'percent' ? 100 : 0
  if (!total) return next

  const answer = deriveBlank(
    total,
    f.people.map((p) => ({ id: p, value: figures[p] ?? 0, filled: p in figures && (figures[p] !== 0 || p === id), auto: p === next.autofilled })),
  )
  // Never the field being typed in: emptying it to type something else would
  // put the old figure straight back.
  if (!answer || answer.id === id) return next
  return { ...next, [key]: { ...figures, [answer.id]: answer.value }, autofilled: answer.id }
}

export function withDescription(f: FormState, description: string): FormState {
  return { ...f, description, emoji: f.emojiManual ? f.emoji : guessEmoji(description) }
}

/** The group or people from last time, and how it was split. */
function adoptTarget(f: FormState, L: Ledger, t: ExpenseTemplate): FormState {
  // A group since left has nobody to offer: leave the form as it was.
  if (t.groupId && !L.groups[t.groupId]) return f
  // Nobody comes back who is no longer reachable.
  const reachable = t.groupId ? groupPeople(L, t.groupId) : [L.me, ...L.friendIds]
  const people = [L.me, ...t.people.filter((id) => id !== L.me && reachable.includes(id))]
  return {
    ...f,
    ...NO_FIGURES,
    groupId: t.groupId,
    people,
    mode: isMode(t.splitMode) ? t.splitMode : 'equal',
    payers: null,
    payerId: people.includes(f.payerId) ? f.payerId : L.me,
  }
}

/** Entering something again in one tap. */
export function withTemplate(f: FormState, L: Ledger, t: ExpenseTemplate): FormState {
  return adoptTarget(
    { ...f, description: t.description, amountPaise: t.amountPaise, amountText: rupees(t.amountPaise), emoji: t.emoji, emojiManual: true },
    L,
    t,
  )
}

/** Picking a past description fills in only what is still empty. */
export function withSuggestion(f: FormState, L: Ledger, t: ExpenseTemplate): FormState {
  let next = f
  if (f.amountPaise <= 0 && t.amountPaise > 0) next = { ...next, amountPaise: t.amountPaise, amountText: rupees(t.amountPaise) }
  if (!f.emojiManual && t.emoji) next = { ...next, emoji: t.emoji }
  // Untouched is still just me, outside any group.
  if (!f.groupId && f.people.length <= 1) next = adoptTarget(next, L, t)
  return next
}

export function withPreset(f: FormState, preset: SplitPreset): FormState {
  const pick = <T,>(key: string) =>
    Object.fromEntries(Object.entries(preset.config?.[key] ?? {}).filter(([id]) => f.people.includes(id))) as Record<Uuid, T>
  return {
    ...f,
    mode: preset.mode,
    included: pick<boolean>('included'),
    exact: pick<Paise>('exact'),
    percent: pick<number>('percent'),
    shares: pick<number>('shares'),
    adjust: pick<Paise>('adjust'),
    autofilled: null,
  }
}

/** Who paid, settled into the simplest true form. */
export function withPayers(f: FormState, amounts: Record<Uuid, Paise>): FormState {
  const kept = Object.fromEntries(Object.entries(amounts).filter(([, v]) => v > 0))
  const ids = Object.keys(kept)
  if (ids.length < 2) return { ...f, payers: null, payerId: ids[0] ?? f.payerId }
  return { ...f, payers: kept, payerId: ids.reduce((a, b) => (kept[a] >= kept[b] ? a : b)) }
}

export const categoryNow = (f: FormState) => f.category ?? categoryForEmoji(f.emoji)

export function repeatText(f: FormState): string {
  if (!f.repeat) return 'Never'
  if (f.repeat !== 'monthly') return cadenceLabel(f.repeat)
  return repeatLabel('monthly', f.repeatAnchor === 'start' ? MONTH_START : f.repeatAnchor === 'end' ? MONTH_END : Number(f.date.slice(8, 10)))
}

export type Args = Record<string, unknown> & {
  p_amount: string
  p_description: string
  p_splits: { user_id: Uuid; amount: string }[]
  p_payers: { user_id: Uuid; amount: string }[] | null
  p_category: string
}

/** What to send, or why it cannot be sent yet. */
export function toArgs(f: FormState, L: Ledger): { args: Args } | { problem: string } {
  if (!f.description.trim()) return { problem: 'Add a short description.' }
  if (f.amountPaise <= 0) return { problem: 'Enter an amount greater than zero.' }
  const result = splitOf(f, L)
  if (!result.valid) return { problem: result.message + '.' }

  if (f.payers) {
    const diff = f.amountPaise - Object.values(f.payers).reduce((t, v) => t + Math.max(0, v), 0)
    if (diff > 0) return { problem: `${money(diff)} of the payments is unaccounted for.` }
    if (diff < 0) return { problem: `The payments add up to ${money(diff)} more than the total.` }
  }

  // Anybody on zero is not part of this expense, rather than owing nothing.
  const split = Object.fromEntries(f.people.filter((id) => (result.byUser[id] ?? 0) > 0).map((id) => [id, result.byUser[id]]))
  if (!Object.keys(split).length) return { problem: 'Nobody has been given a share yet.' }

  const args: Args = {
    p_amount: rupees(f.amountPaise),
    p_description: f.description.trim(),
    p_splits: splitsPayload(split),
    p_payer_id: f.payerId,
    p_emoji: f.emoji,
    p_category: categoryNow(f),
    p_split_mode: f.mode,
    p_expense_date: f.date,
    p_notes: f.note.trim() || null,
    p_payers: f.payers
      ? Object.entries(f.payers)
          .filter(([, v]) => v > 0)
          .map(([user_id, v]) => ({ user_id, amount: rupees(v) }))
      : null,
    // Always sent: null is "not in a group", so changing it really moves it.
    p_group_id: f.groupId,
  }
  if (f.items !== undefined) args.p_items = f.items
  if (f.id) args.p_expense_id = f.id
  return { args }
}
