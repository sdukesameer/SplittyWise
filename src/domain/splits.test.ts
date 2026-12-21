// The invariant that matters: an equal split must sum back to the exact
// total. If it ever does not, money quietly appears or vanishes from the
// ledger and no error is ever raised.
import { describe, it } from 'vitest'
import { toPaise } from './money'
import { splitEqually, splitEquallyAmong, splitsPayload } from './splits'
import { same } from './test-helpers'

describe('splitEqually', () => {
  it('the case from the plan', () => {
    same(splitEqually(100000, 3), [33334, 33333, 33333], '₹1000 / 3')
  })

  it('exact-sum invariant across many shapes', () => {
    let worst: unknown = null
    for (let total = 0; total <= 500000; total += 7) {
      for (let n = 1; n <= 9; n++) {
        const parts = splitEqually(total, n)
        const sum = parts.reduce((a, b) => a + b, 0)
        if (sum !== total || parts.length !== n) {
          worst = { total, n, sum, parts }
          break
        }
        // No part may differ from another by more than one paise.
        if (Math.max(...parts) - Math.min(...parts) > 1) {
          worst = { total, n, spread: parts }
          break
        }
      }
      if (worst) break
    }
    same(worst, null, '71,430 combinations sum exactly and stay within 1 paise')
  })

  it('edge cases', () => {
    same(splitEqually(1, 3), [1, 0, 0], '₹0.01 / 3')
    same(splitEqually(0, 4), [0, 0, 0, 0], '₹0 / 4')
    same(splitEqually(10000, 1), [10000], '₹100 / 1')
    same(splitEqually(10000, 0), [], 'n = 0')
    same(splitEqually(5, 7), [1, 1, 1, 1, 1, 0, 0], '₹0.05 / 7')
    same(splitEqually(100, 3), [34, 33, 33], '₹1 / 3')
  })

  it('among named people, and the payload sent to create_expense', () => {
    const among = splitEquallyAmong(100000, ['a', 'b', 'c'])
    same(among, { a: 33334, b: 33333, c: 33333 }, 'by user id')

    const payload = splitsPayload(among)
    same(
      payload,
      [
        { user_id: 'a', amount: '333.34' },
        { user_id: 'b', amount: '333.33' },
        { user_id: 'c', amount: '333.33' },
      ],
      'rupee strings',
    )
    // The RPC rejects the write unless these add up, so verify the round trip.
    same(payload.reduce((s, p) => s + toPaise(p.amount), 0), 100000, 'payload sums back to ₹1000')
  })
})
