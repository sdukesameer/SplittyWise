// ---------------------------------------------------------------------------
//  Splitting a total between people, to the paise
// ---------------------------------------------------------------------------

import { money, rupees } from './money'
import type { Paise, Rounding, SplitMode, Uuid } from './types'

/**
 * Divide a total across n people so the parts sum to the total EXACTLY.
 * ₹1000 across 3 is 333.34 + 333.33 + 333.33, never 3 × 333.33 = ₹999.99.
 * The odd paise go to the earliest participants (largest-remainder).
 */
export function splitEqually(totalPaise: Paise, n: number): Paise[] {
  if (n <= 0) return []
  const sign = totalPaise < 0 ? -1 : 1
  const total = Math.abs(totalPaise)
  const base = Math.floor(total / n)
  let remainder = total - base * n

  const parts: Paise[] = []
  for (let i = 0; i < n; i++) {
    const extra = remainder > 0 ? 1 : 0
    if (remainder > 0) remainder--
    parts.push(sign * (base + extra))
  }
  return parts
}

export function splitEquallyAmong(totalPaise: Paise, ids: readonly Uuid[]): Record<Uuid, Paise> {
  const parts = splitEqually(totalPaise, ids.length)
  const out: Record<Uuid, Paise> = {}
  ids.forEach((id, i) => {
    out[id] = parts[i]
  })
  return out
}

/** Paise -> the JSON shape create_expense() expects. */
export function splitsPayload(byUser: Record<Uuid, Paise>): { user_id: Uuid; amount: string }[] {
  return Object.keys(byUser).map((id) => ({ user_id: id, amount: rupees(byUser[id]) }))
}

/**
 * Allocate a total across people in proportion to weights, landing on the
 * total EXACTLY. Used for handling and delivery fees: someone who ordered
 * 15% of the basket carries 15% of the fee. Odd paise go to the largest
 * fractional remainders, then by id so the result is deterministic.
 */
export function prorate(totalPaise: Paise, weights: Record<string, number>): Record<string, Paise> {
  const ids = Object.keys(weights)
  if (!ids.length) return {}

  const total = Math.max(0, Math.round(totalPaise))
  const sum = ids.reduce((s, id) => s + Math.max(0, weights[id]), 0)

  // Nobody has a share to weight against, so fall back to an even split.
  if (sum <= 0) {
    const even = splitEqually(total, ids.length)
    const flat: Record<string, Paise> = {}
    ids.forEach((id, i) => {
      flat[id] = even[i]
    })
    return flat
  }

  const out: Record<string, Paise> = {}
  const remainders: { id: string; frac: number }[] = []
  let allocated = 0

  ids.forEach((id) => {
    const exact = (total * Math.max(0, weights[id])) / sum
    const whole = Math.floor(exact)
    out[id] = whole
    allocated += whole
    remainders.push({ id, frac: exact - whole })
  })

  remainders.sort((a, b) => b.frac - a.frac || (a.id < b.id ? -1 : 1))

  const left = total - allocated
  for (let i = 0; i < left; i++) out[remainders[i].id] += 1

  return out
}

/* ======================= the five split modes ====================== */

//   equal    split evenly across whoever is ticked
//   exact    type each person's amount
//   percent  type each person's share of 100%
//   shares   weights — 2 nights is 2 shares, a family of 3 is 3 shares
//   adjust   type who owes extra; the remainder is split evenly

export interface SplitState {
  /** equal: absent or true means ticked; false means left out. */
  included?: Record<Uuid, boolean>
  /** exact: paise per person. */
  exact?: Record<Uuid, Paise>
  /** percent: a number like 33.33 per person. */
  percent?: Record<Uuid, number>
  /** shares: whole shares per person (parsed with parseInt, so strings work). */
  shares?: Record<Uuid, number | string>
  /** adjust: extra paise per person on top of the even remainder. */
  adjust?: Record<Uuid, Paise>
  rounding?: Rounding | null
  payerId?: Uuid | null
}

export interface SplitResult {
  /** Covers every participant, with 0 for anyone left out. */
  byUser: Record<Uuid, Paise>
  assigned: Paise
  valid: boolean
  message: string
  hint: string
}

/**
 * Cash groups do not deal in paise. Each share is rounded to a whole
 * rupee and the leftover goes to the payer, so the total still matches to
 * the paise while every figure is payable in notes. Mutates and returns
 * `byUser`.
 */
export function applyRounding(
  byUser: Record<Uuid, Paise>,
  ids: readonly Uuid[],
  totalPaise: Paise,
  payerId?: Uuid | null,
): Record<Uuid, Paise> {
  let assigned = 0
  ids.forEach((id) => {
    byUser[id] = Math.round((byUser[id] || 0) / 100) * 100
    assigned += byUser[id]
  })

  const drift = totalPaise - assigned
  if (drift === 0) return byUser

  // The payer absorbs it, since they are the one out of pocket.
  const absorber = payerId && byUser[payerId] !== undefined ? payerId : ids[0]
  byUser[absorber] += drift
  if (byUser[absorber] < 0) {
    // Rounding cannot be allowed to make somebody owe less than nothing.
    byUser[absorber] = 0
  }
  return byUser
}

/**
 * byUser always covers every participant, with 0 for anyone left out; the
 * caller drops the zeros when building the payload so nobody appears on an
 * expense owing nothing.
 */
export function computeSplit(
  mode: SplitMode,
  amountPaise: Paise,
  ids: readonly Uuid[],
  state: SplitState,
): SplitResult {
  const byUser: Record<Uuid, Paise> = {}
  ids.forEach((id) => {
    byUser[id] = 0
  })
  const included = state.included ?? {}
  const exact = state.exact ?? {}
  const percent = state.percent ?? {}
  const shares = state.shares ?? {}
  const adjust = state.adjust ?? {}

  const sum = () => ids.reduce((t, id) => t + byUser[id], 0)
  const done = (valid: boolean, message: string, hint: string): SplitResult => {
    // Rounding is applied last, and only to a split that already balances.
    if (valid && state.rounding === 'rupee') {
      applyRounding(byUser, ids, amountPaise, state.payerId)
    }
    return { byUser, assigned: sum(), valid, message, hint }
  }

  if (!ids.length) return done(false, 'Nobody to split between', '')
  if (amountPaise <= 0) return done(false, 'Enter an amount', '')

  /* ---- equally, across the ticked people ---- */
  if (mode === 'equal') {
    const on = ids.filter((id) => included[id] !== false)
    if (!on.length) return done(false, 'Tick at least one person', '')

    const parts = splitEqually(amountPaise, on.length)
    on.forEach((id, i) => {
      byUser[id] = parts[i]
    })

    return done(
      true,
      'Adds up',
      money(parts[0]) +
        '/person (' +
        (on.length === ids.length
          ? on.length + (on.length === 1 ? ' person' : ' people')
          : on.length + ' of ' + ids.length) +
        ')',
    )
  }

  /* ---- exact amounts ---- */
  if (mode === 'exact') {
    ids.forEach((id) => {
      byUser[id] = Math.max(0, exact[id] || 0)
    })
    const diff = amountPaise - sum()
    if (diff > 0) return done(false, money(diff) + ' left to assign', '')
    if (diff < 0) return done(false, money(diff) + ' over', '')
    return done(true, 'Adds up', '')
  }

  /* ---- percentages ---- */
  if (mode === 'percent') {
    // Compared in hundredths of a percent so 33.33 + 33.33 + 33.34 works.
    const weights: Record<Uuid, number> = {}
    let bp = 0
    ids.forEach((id) => {
      const v = Math.max(0, Math.round((percent[id] || 0) * 100))
      weights[id] = v
      bp += v
    })
    if (bp !== 10000) {
      const off = (10000 - bp) / 100
      return done(
        false,
        off > 0
          ? off.toFixed(2).replace(/\.00$/, '') + '% left'
          : Math.abs(off).toFixed(2).replace(/\.00$/, '') + '% over',
        (bp / 100).toFixed(2).replace(/\.00$/, '') + '% of 100%',
      )
    }
    const alloc = prorate(amountPaise, weights)
    ids.forEach((id) => {
      byUser[id] = alloc[id] || 0
    })
    return done(true, 'Adds up', '100% of 100%')
  }

  /* ---- shares ---- */
  if (mode === 'shares') {
    const weights: Record<Uuid, number> = {}
    let total = 0
    ids.forEach((id) => {
      const v = Math.max(0, parseInt(String(shares[id]), 10) || 0)
      weights[id] = v
      total += v
    })
    if (total <= 0) return done(false, 'Give at least one share', '')

    const alloc = prorate(amountPaise, weights)
    ids.forEach((id) => {
      byUser[id] = alloc[id] || 0
    })
    return done(true, 'Adds up', total + (total === 1 ? ' total share' : ' total shares'))
  }

  /* ---- adjustments: extras first, remainder split evenly ---- */
  if (mode === 'adjust') {
    let extra = 0
    ids.forEach((id) => {
      extra += adjust[id] || 0
    })

    // The remainder can go negative when the adjustments exceed the total,
    // and splitEqually handles that; what cannot happen is a person ending
    // up owing less than nothing, because expense_splits forbids it.
    const base = splitEqually(amountPaise - extra, ids.length)
    ids.forEach((id, i) => {
      byUser[id] = base[i] + (adjust[id] || 0)
    })

    const negative = ids.filter((id) => byUser[id] < 0)
    if (negative.length) {
      return done(false, 'Those adjustments leave someone owing less than nothing', '')
    }
    return done(true, 'Adds up', extra ? money(extra) + ' in adjustments' : 'no adjustments yet')
  }

  return done(false, 'Unknown split mode', '')
}

export const SPLIT_MODES: readonly { key: SplitMode; label: string; blurb: string }[] = [
  { key: 'equal', label: 'Equally', blurb: 'Select which people owe an equal share.' },
  { key: 'exact', label: 'Exact', blurb: 'Specify exactly how much each person owes.' },
  { key: 'percent', label: 'Percent', blurb: 'Enter the percentage split that is fair for your situation.' },
  {
    key: 'shares',
    label: 'Shares',
    blurb: 'Good for time-based splitting (2 nights is 2 shares) and for families (a family of 3 is 3 shares).',
  },
  { key: 'adjust', label: 'Adjust', blurb: 'Enter who owes extra; the remainder is split equally.' },
]

/* ======================= autofill ================================== */

export interface BlankField {
  id: string
  value: number
  /** The person has typed something here (or we filled it). */
  filled: boolean
  /** We filled it ourselves last time. */
  auto?: boolean
}

/**
 * Which field has to follow from the others, and what it has to be.
 *
 * ₹300 across three people: fill in 50 and 100 and the third can only be
 * 150. Returns null unless the answer is forced — two blanks could be
 * divided any number of ways, so nothing is guessed, and a total already
 * met or overshot leaves the field alone rather than writing a negative
 * share nobody asked for.
 *
 * A field we filled ourselves last time counts as available again, so it
 * keeps tracking the others until the person types in it. Works in paise or
 * in percent (values are rounded to two decimals).
 */
export function deriveBlank(
  total: number,
  fields: readonly BlankField[] | null | undefined,
): { id: string; value: number } | null {
  if (!(total > 0) || !fields || fields.length < 2) return null

  const open = fields.filter((x) => !x.filled || x.auto)
  if (open.length !== 1) return null

  const target = open[0]
  const others = fields.filter((x) => x !== target)
  if (others.some((x) => !x.filled)) return null

  const assigned = others.reduce((t, x) => t + (x.value || 0), 0)
  const left = Math.round((total - assigned) * 100) / 100
  if (left <= 0) return null

  return { id: target.id, value: left }
}
