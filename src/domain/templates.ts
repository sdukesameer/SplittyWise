// ---------------------------------------------------------------------------
//  What you enter over and over: templates, suggestions, duplicates, and
//  the people a group's expenses usually involve
// ---------------------------------------------------------------------------

import { peopleOn } from './balances'
import { toPaise } from './money'
import type { Expense, IsoDate, Ledger, Paise, SplitMode, Uuid } from './types'

export interface ExpenseTemplate {
  description: string
  amountPaise: Paise
  emoji: string
  category: string | null
  groupId: Uuid | null
  splitMode: SplitMode
  /** Payers first, then the people on the split, without repeats. */
  people: Uuid[]
  times: number
}

/**
 * Templates built from habit rather than configured by hand: the things
 * you have entered more than once, most-used first, each carrying the
 * shape of the last time you entered it.
 *
 * Only your own entries count — someone else's rent is not your habit.
 */
export function frequentExpenses(
  L: Pick<Ledger, 'me' | 'expenses'> | null | undefined,
  limit?: number,
): ExpenseTemplate[] {
  if (!L) return []
  const me = L.me
  // Keys are typed descriptions: no prototype for "constructor" to hit.
  const groups: Record<string, { count: number; latest: Expense | null }> = Object.create(null)

  L.expenses.forEach((e) => {
    if (e.created_by !== me) return
    if (e.pending) return
    const key = String(e.description || '').trim().toLowerCase()
    if (!key) return

    if (!groups[key]) groups[key] = { count: 0, latest: null }
    groups[key].count++

    const stamp = e.expense_date + (e.created_at || '')
    const best = groups[key].latest
    if (!best || stamp > best.expense_date + (best.created_at || '')) {
      groups[key].latest = e
    }
  })

  return (
    Object.keys(groups)
      .map((k) => groups[k])
      // Once is not a habit. Twice is.
      .filter((g): g is { count: number; latest: Expense } => g.count >= 2 && !!g.latest)
      .sort((a, b) => b.count - a.count || (b.latest.expense_date < a.latest.expense_date ? -1 : 1))
      .slice(0, limit || 5)
      .map((g) => {
        const e = g.latest
        return {
          description: e.description,
          amountPaise: toPaise(e.amount),
          emoji: e.emoji || '🧾',
          category: e.category,
          groupId: e.group_id || null,
          splitMode: e.split_mode || 'equal',
          people: peopleOn(e),
          times: g.count,
        }
      })
  )
}

/**
 * Everything you have called an expense before, for the description
 * field's suggestions. Most-used first, then most recent, each carrying
 * the shape of the last time — so picking one can fill the rest of the
 * form. Unlike the templates above, once is enough to be suggested, and
 * anybody's entry counts: "Dinner at Toit" typed by a flatmate is a name
 * you might reach for too. Spelling and case come from the latest one.
 */
export function pastDescriptions(
  L: Pick<Ledger, 'expenses'> | null | undefined,
  limit?: number,
): ExpenseTemplate[] {
  if (!L || !L.expenses) return []
  const seen: Record<string, { count: number; stamp: string; e: Expense }> = Object.create(null)
  L.expenses.forEach((e) => {
    const text = String(e.description || '').trim()
    const key = text.toLowerCase()
    if (!key) return
    const stamp = (e.expense_date || '') + (e.created_at || '')
    const had = seen[key]
    if (!had) {
      seen[key] = { count: 1, stamp, e }
      return
    }
    had.count++
    if (stamp > had.stamp) {
      had.stamp = stamp
      had.e = e
    }
  })
  return Object.keys(seen)
    .map((k) => seen[k])
    .sort((a, b) => b.count - a.count || (b.stamp < a.stamp ? -1 : b.stamp > a.stamp ? 1 : 0))
    .slice(0, limit || 200)
    .map((g) => {
      const e = g.e
      return {
        description: String(e.description).trim(),
        amountPaise: toPaise(e.amount),
        emoji: e.emoji || '🧾',
        category: e.category || null,
        groupId: e.group_id || null,
        splitMode: e.split_mode || 'equal',
        people: peopleOn(e),
        times: g.count,
      }
    })
}

export interface DuplicateCandidate {
  amountPaise: Paise
  date: IsoDate
  groupId?: Uuid | null
  people?: readonly Uuid[]
  /** The expense being edited, never its own duplicate. */
  exceptId?: Uuid | null
}

/**
 * An expense already on the ledger that looks like the one about to be
 * added: the same amount, on the same date, between the same people —
 * the same group, or outside a group the very same set of people. The
 * description is deliberately not compared: "Dinner" and "dinner at Toit"
 * for ₹2,400 on one evening are one dinner entered twice, usually by two
 * people. Returns that expense, or null.
 */
export function findDuplicate(
  L: Pick<Ledger, 'expenses'> | null | undefined,
  cand: DuplicateCandidate,
): Expense | null {
  if (!L || !L.expenses || !(cand.amountPaise > 0)) return null
  const wanted = (cand.people || []).slice().sort().join(',')
  const group = cand.groupId || null
  return (
    L.expenses.filter((e) => {
      if (cand.exceptId && e.id === cand.exceptId) return false
      if ((e.expense_date || '') !== cand.date) return false
      if (toPaise(e.amount) !== cand.amountPaise) return false
      if ((e.group_id || null) !== group) return false
      if (group) return true
      return peopleOn(e).sort().join(',') === wanted
    })[0] || null
  )
}

/**
 * The set of people a group's expenses usually involve. If groceries in
 * the flat are always three ways excluding Dev, the form should open that
 * way rather than making you untick him every time. Only your own entries
 * count. Pass null for non-group expenses.
 */
export function usualPeopleFor(
  L: Pick<Ledger, 'me' | 'expenses'> | null | undefined,
  groupId: Uuid | null,
): Uuid[] | null {
  if (!L) return null
  const me = L.me
  const counts: Record<string, number> = Object.create(null)
  let total = 0

  L.expenses.forEach((e) => {
    if ((e.group_id || null) !== groupId) return
    if (e.created_by !== me) return
    const key = (e.expense_splits || [])
      .map((sp) => sp.user_id)
      .sort()
      .join(',')
    if (!key) return
    counts[key] = (counts[key] || 0) + 1
    total++
  })

  // Below three entries there is no pattern, only coincidence.
  if (total < 3) return null

  const best = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || (a < b ? -1 : 1))[0]

  // And it has to actually be the usual case, not merely the most common.
  if (!best || counts[best] / total < 0.6) return null
  return best.split(',')
}
