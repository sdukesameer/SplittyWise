// The expected numbers below are read off the reference app's own split
// screens, so this is a like-for-like check rather than a guess at what the
// maths should be.
import { describe, it } from 'vitest'
import { SPLIT_MODES, computeSplit, type SplitState } from './splits'
import { same } from './test-helpers'
import type { SplitMode } from './types'

const P = ['sameer', 'ashutosh', 'shriyansh']
const blank = (): Required<Pick<SplitState, 'included' | 'exact' | 'percent' | 'shares' | 'adjust'>> => ({
  included: {},
  exact: {},
  percent: {},
  shares: {},
  adjust: {},
})
const amounts = (r: { byUser: Record<string, number> }) => P.map((id) => r.byUser[id])

describe('split modes', () => {
  it('equally, all three (₹20)', () => {
    const r = computeSplit('equal', 2000, P, blank())
    same(amounts(r), [667, 667, 666], '₹6.67 / ₹6.67 / ₹6.66')
    same(r.assigned, 2000, 'sums to the total')
    same(r.valid, true, 'valid')
    same(r.hint, '₹6.67/person (3 people)', 'hint')
  })

  it('equally, two ticked out (the app shows "(1 person)")', () => {
    const s1 = blank()
    s1.included = { ashutosh: false, shriyansh: false }
    const r = computeSplit('equal', 2000, P, s1)
    same(amounts(r), [2000, 0, 0], 'all ₹20 on one person')
    same(r.hint, '₹20.00/person (1 of 3)', 'hint names the count')
    same(r.assigned, 2000, 'still sums')
  })

  it('an expense only you are in ("paid for yourself")', () => {
    const r = computeSplit('equal', 4000, ['me'], blank())
    same(r.byUser.me, 4000, 'you owe all of it')
    same(r.valid, true, 'valid with one person')
  })

  it('nobody ticked', () => {
    const s2 = blank()
    P.forEach((id) => {
      s2.included[id] = false
    })
    const r = computeSplit('equal', 2000, P, s2)
    same(r.valid, false, 'refused')
    same(r.message, 'Tick at least one person', 'says why')
  })

  it('exact amounts, part-way through (app: "₹9.00 of ₹20.00, ₹11.00 left")', () => {
    const s3 = blank()
    s3.exact = { sameer: 900 }
    let r = computeSplit('exact', 2000, P, s3)
    same(r.valid, false, 'not valid yet')
    same(r.message, '₹11.00 left to assign', 'remaining stated')
    s3.exact = { sameer: 900, ashutosh: 600, shriyansh: 500 }
    r = computeSplit('exact', 2000, P, s3)
    same([r.valid, r.message], [true, 'Adds up'], 'completed')
    s3.exact = { sameer: 2500 }
    r = computeSplit('exact', 2000, P, s3)
    same(r.message, '₹5.00 over', 'over the total')
  })

  it('percentages (app: 33 / 33 / 0 => "66% of 100%", "34% left")', () => {
    const s4 = blank()
    s4.percent = { sameer: 33, ashutosh: 33, shriyansh: 0 }
    let r = computeSplit('percent', 2000, P, s4)
    same(r.valid, false, 'refused until 100')
    same(r.hint, '66% of 100%', 'progress hint')
    same(r.message, '34% left', 'shortfall')

    s4.percent = { sameer: 33.34, ashutosh: 33.33, shriyansh: 33.33 }
    r = computeSplit('percent', 2000, P, s4)
    same(r.valid, true, 'two decimal places total exactly 100')
    same(r.assigned, 2000, 'amounts sum to ₹20')

    s4.percent = { sameer: 50, ashutosh: 30, shriyansh: 20 }
    r = computeSplit('percent', 120000, P, s4)
    same(amounts(r), [60000, 36000, 24000], '50/30/20 of ₹1200')
  })

  it('shares (app: 2/1/1 of ₹20 => ₹10 / ₹5 / ₹5)', () => {
    const s5 = blank()
    s5.shares = { sameer: 2, ashutosh: 1, shriyansh: 1 }
    let r = computeSplit('shares', 2000, P, s5)
    same(amounts(r), [1000, 500, 500], 'weighted amounts')
    same(r.hint, '4 total shares', 'total shares stated')

    s5.shares = { sameer: 1, ashutosh: 1, shriyansh: 1 }
    r = computeSplit('shares', 2000, P, s5)
    same(r.assigned, 2000, '1/1/1 sums to ₹20')
    same(r.hint, '3 total shares', 'hint')

    s5.shares = {}
    r = computeSplit('shares', 2000, P, s5)
    same([r.valid, r.message], [false, 'Give at least one share'], 'no shares given')
  })

  it('adjustments', () => {
    // App: ₹20 with +₹5 and +₹5 => ₹8.34 / ₹8.33 / ₹3.33
    const s6 = blank()
    s6.adjust = { sameer: 500, ashutosh: 500 }
    let r = computeSplit('adjust', 2000, P, s6)
    same(amounts(r), [834, 833, 333], '₹8.34 / ₹8.33 / ₹3.33')
    same(r.assigned, 2000, 'sums to ₹20')

    // App: ₹20 with +₹5, +₹5, +₹12 => ₹4.33 / ₹4.33 / ₹11.34
    // The adjustments exceed the total, so the remainder is negative.
    s6.adjust = { sameer: 500, ashutosh: 500, shriyansh: 1200 }
    r = computeSplit('adjust', 2000, P, s6)
    same(amounts(r), [433, 433, 1134], '₹4.33 / ₹4.33 / ₹11.34')
    same(r.assigned, 2000, 'still sums to ₹20')
    same(r.valid, true, 'valid')

    // But nobody may end up owing less than nothing: expense_splits forbids it.
    s6.adjust = { sameer: 5000 }
    r = computeSplit('adjust', 2000, P, s6)
    same(r.valid, false, 'refused when someone would go negative')
  })

  it('every mode lands on the total exactly, over many amounts', () => {
    let bad: unknown = null
    for (let amt = 1; amt <= 20000 && !bad; amt += 37) {
      const cases: [SplitMode, SplitState][] = [
        ['equal', blank()],
        ['exact', Object.assign(blank(), { exact: { sameer: amt } })],
        ['percent', Object.assign(blank(), { percent: { sameer: 33.34, ashutosh: 33.33, shriyansh: 33.33 } })],
        ['shares', Object.assign(blank(), { shares: { sameer: 2, ashutosh: 1, shriyansh: 4 } })],
        ['adjust', blank()],
      ]
      for (const [mode, st] of cases) {
        const res = computeSplit(mode, amt, P, st)
        if (res.valid && res.assigned !== amt) {
          bad = { mode, amt, assigned: res.assigned }
          break
        }
        if (Object.keys(res.byUser).some((k) => res.byUser[k] < 0)) {
          bad = { mode, amt, neg: res.byUser }
          break
        }
      }
    }
    same(bad, null, 'no mode ever loses or invents a paise')
  })

  it('mode metadata', () => {
    same(SPLIT_MODES.map((m) => m.key), ['equal', 'exact', 'percent', 'shares', 'adjust'], 'five modes offered')
    same(SPLIT_MODES.every((m) => m.blurb && m.label), true, 'each has a blurb')
  })
})
