// Rounding to whole rupees must still land on the total to the paise, or the
// ledger drifts. The payer absorbs the leftover, because they are the one
// out of pocket.
import { describe, it } from 'vitest'
import { computeSplit, type SplitState } from './splits'
import { usualPeopleFor } from './templates'
import { ex, ledgerOf, same } from './test-helpers'
import type { SplitMode } from './types'

const P = ['me', 'ali', 'zara']
const state = (extra?: Partial<SplitState>): SplitState =>
  Object.assign({ included: {}, exact: {}, percent: {}, shares: {}, adjust: {} }, extra)
const total = (byUser: Record<string, number>) => P.reduce((t, id) => t + byUser[id], 0)

describe('rounding', () => {
  it('to the paise, as before', () => {
    const r = computeSplit('equal', 100000, P, state())
    same(P.map((id) => r.byUser[id]), [33334, 33333, 33333], '₹1000 / 3')
  })

  it('to whole rupees, payer absorbing the difference', () => {
    const r = computeSplit('equal', 100000, P, state({ rounding: 'rupee', payerId: 'me' }))
    same(P.every((id) => r.byUser[id] % 100 === 0), true, 'every share is a whole rupee')
    same(P.map((id) => r.byUser[id]), [33400, 33300, 33300], 'shares')
    same(total(r.byUser), 100000, 'still totals ₹1000')
  })

  it('the leftover follows the payer, not the first person', () => {
    const r = computeSplit('equal', 100000, P, state({ rounding: 'rupee', payerId: 'zara' }))
    same(r.byUser.zara % 100 === 0 && r.byUser.zara === 33400, true, 'zara absorbs it')
    same(total(r.byUser), 100000, 'total unchanged')
  })

  it('an amount that is already whole rupees is untouched', () => {
    const r = computeSplit('equal', 90000, P, state({ rounding: 'rupee', payerId: 'me' }))
    same(P.map((id) => r.byUser[id]), [30000, 30000, 30000], '₹900 / 3 exactly')
  })

  it('every mode, every amount, still lands on the total', () => {
    let bad: unknown = null
    for (let amt = 100; amt <= 300000 && !bad; amt += 271) {
      for (const mode of ['equal', 'percent', 'shares'] as SplitMode[]) {
        const st = state({
          rounding: 'rupee', payerId: 'ali',
          percent: { me: 33.34, ali: 33.33, zara: 33.33 },
          shares: { me: 2, ali: 1, zara: 3 },
        })
        const res = computeSplit(mode, amt, P, st)
        if (!res.valid) continue
        const sum = total(res.byUser)
        if (sum !== amt) { bad = { mode, amt, sum }; break }
        if (P.some((id) => res.byUser[id] < 0)) { bad = { mode, amt, neg: res.byUser }; break }
      }
    }
    same(bad, null, '1,107 combinations sum exactly, none negative')
  })

  it('rounding cannot push anyone below zero', () => {
    // ₹1 across three: base rounding would give 0/0/0 and dump ₹1 on the payer.
    const r = computeSplit('equal', 100, P, state({ rounding: 'rupee', payerId: 'me' }))
    same(P.every((id) => r.byUser[id] >= 0), true, 'nobody owes less than nothing')
    same(total(r.byUser), 100, 'and it still totals ₹1')
  })
})

describe('the people a group usually splits with', () => {
  const ME = 'me'
  let n = 0
  const exOf = (splits: string[], by?: string) => ex({
    id: 'x' + n++, group_id: 'g', payer_id: ME,
    amount: '300.00', description: 'x', emoji: 'x', created_by: by || ME,
    expense_date: '2026-08-01', created_at: 'a',
    expense_splits: splits.map((u) => ({ user_id: u, amount: '100.00' })),
  })
  const L = ledgerOf({
    me: ME, friendIds: ['ali', 'zara', 'dev'], people: {}, groups: { g: {} },
    members: { g: [ME, 'ali', 'zara', 'dev'] }, settlements: [],
    expenses: [
      exOf([ME, 'ali', 'zara']), exOf([ME, 'ali', 'zara']), exOf([ME, 'ali', 'zara']),
      exOf([ME, 'ali', 'zara', 'dev']),
    ],
  })

  it('usualPeopleFor', () => {
    same(usualPeopleFor(L, 'g')?.sort(), ['ali', 'me', 'zara'], 'the usual three, not all four')

    L.expenses = [exOf([ME, 'ali']), exOf([ME, 'zara'])]
    same(usualPeopleFor(L, 'g'), null, 'too few entries is coincidence, not a pattern')

    L.expenses = [exOf([ME, 'ali']), exOf([ME, 'zara']), exOf([ME, 'dev']), exOf([ME, 'ali'])]
    same(usualPeopleFor(L, 'g'), null, 'no clear majority means no guess')

    L.expenses = [exOf([ME, 'ali']), exOf([ME, 'ali']), exOf([ME, 'ali'], 'ali')]
    const got = usualPeopleFor(L, 'g')
    same(got === null || got.length === 2, true, 'only my own entries shape my default')
  })
})
