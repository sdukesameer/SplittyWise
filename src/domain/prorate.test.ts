// Fees are prorated by what each person actually ordered. The allocation must
// land on the fee exactly, or the expense will not sum and the RPC rejects it.
import { describe, it } from 'vitest'
import { prorate } from './splits'
import { same } from './test-helpers'

describe('prorate', () => {
  it('the case from the request: 15% of the basket, 15% of the fee', () => {
    // Basket ₹100: me ₹15, ali ₹35, zara ₹50. Handling fee ₹20.
    const fee = prorate(2000, { me: 1500, ali: 3500, zara: 5000 })
    same(fee, { me: 300, ali: 700, zara: 1000 }, '₹20 fee split by share')
    same(fee.me + fee.ali + fee.zara, 2000, 'sums to the fee')
  })

  it('awkward fee that cannot divide cleanly', () => {
    const f2 = prorate(1000, { a: 3333, b: 3333, c: 3334 })
    same(f2.a + f2.b + f2.c, 1000, '₹10 across near-equal shares')
  })

  it('exact-sum invariant over many shapes', () => {
    let bad: unknown = null
    for (let total = 0; total <= 20000 && !bad; total += 13) {
      const shapes: Record<string, number>[] = [
        { a: 1 }, { a: 1, b: 1 }, { a: 1, b: 2, c: 3 },
        { a: 100, b: 7, c: 993, d: 1 }, { a: 5000, b: 5000 },
        { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1 },
      ]
      for (const w of shapes) {
        const out = prorate(total, w)
        const sum = Object.keys(out).reduce((s, k) => s + out[k], 0)
        if (sum !== total) { bad = { total, w, sum }; break }
        if (Object.keys(out).some((k) => out[k] < 0)) { bad = { total, w, negative: out }; break }
      }
    }
    same(bad, null, 'every allocation sums exactly and stays non-negative')
  })

  it('degenerate inputs', () => {
    same(prorate(500, {}), {}, 'no people')
    same(prorate(0, { a: 10, b: 20 }), { a: 0, b: 0 }, 'zero fee')
    same(prorate(300, { a: 0, b: 0 }), { a: 150, b: 150 }, 'all weights zero')
    same(prorate(301, { a: 0, b: 0 }), { a: 151, b: 150 }, 'all zero, odd paise')
    same(prorate(999, { solo: 4200 }), { solo: 999 }, 'one person takes all')
    same(prorate(100, { a: 100, b: -50 }), { a: 100, b: 0 }, 'negative weight ignored')
  })

  it('deterministic regardless of key order', () => {
    // Compare by value, not by key insertion order: Object.keys follows the order
    // the weights were given in, so the two results are the same allocation even
    // when their JSON text differs.
    const normalise = (o: Record<string, number>) =>
      Object.keys(o).sort().map((k) => k + '=' + o[k]).join(',')
    same(normalise(prorate(1000, { z: 1, a: 1, m: 1 })), normalise(prorate(1000, { a: 1, m: 1, z: 1 })),
      'same allocation either way')
    same(normalise(prorate(1000, { z: 1, a: 1, m: 1 })), 'a=334,m=333,z=333', 'which is')
  })
})
