// The "fill in the last one for me" rule, and the ordinal day used by the
// monthly settle-up reminder.
import { describe, expect, it } from 'vitest'
import { deriveBlank, type BlankField } from './splits'
import { ordinalDay } from './recurring'
import { same } from './test-helpers'

// Shorthand: 'a:5000' is a filled field, 'a:' is blank, 'a*:5000' is one we
// filled ourselves last time.
function fields(spec: string): BlankField[] {
  return spec.split(' ').map((s) => {
    const auto = s.indexOf('*') > -1
    const bits = s.replace('*', '').split(':')
    return { id: bits[0], value: bits[1] ? Number(bits[1]) : 0, filled: bits[1] !== '', auto }
  })
}

describe('deriveBlank', () => {
  it('the one figure that has to follow', () => {
    // The example from the request: ₹300 across three, 50 and 100 typed.
    same(deriveBlank(30000, fields('a:5000 b:10000 c:')), { id: 'c', value: 15000 }, '₹300, two of three typed → the third is forced')
    same(deriveBlank(30000, fields('a:5000 b: c:')), null, 'two still blank → nothing is guessed')
    same(deriveBlank(30000, fields('a:5000 b:10000 c:15000')), null, 'all three typed → nothing to fill')
    same(deriveBlank(30000, fields('a:6000 b:10000 c*:15000')), { id: 'c', value: 14000 }, 'the field we filled keeps tracking the others')
    same(deriveBlank(30000, fields('a:12000 b:')), { id: 'b', value: 18000 }, 'two people, one typed')
  })

  it('when it must keep its hands off', () => {
    same(deriveBlank(30000, fields('a:15000 b:15000 c:')), null, 'the others already cover the total')
    same(deriveBlank(30000, fields('a:20000 b:20000 c:')), null, 'the others overshoot the total')
    same(deriveBlank(0, fields('a:5000 b:')), null, 'no total yet')
    same(deriveBlank(30000, fields('a:')), null, 'a single field is not a remainder')
    same(deriveBlank(30000, fields('a:5000 b*:10000 c*:15000')), null, 'two auto fields cannot both be derived')
  })

  it('percentages use the same rule', () => {
    same(deriveBlank(100, fields('a:50 b:20 c:')), { id: 'c', value: 30 }, '100% across three, two typed')
    same(deriveBlank(100, fields('a:33.33 b:33.33 c:')), { id: 'c', value: 33.34 }, 'fractional percents do not drift')
    same(deriveBlank(100, fields('a:60 b:40 c:')), null, 'already at 100%')
  })

  it('paise are exact, because they are integers', () => {
    // ₹1000 three ways: the remainder must be the exact paise left, never a
    // rounded rupee that leaves the split a paisa short.
    same(deriveBlank(100000, fields('a:33333 b:33333 c:')), { id: 'c', value: 33334 }, '₹1000 less 333.33 twice is exactly 333.34')
    const answer = deriveBlank(100000, fields('a:33333 b:33333 c:'))
    same(33333 + 33333 + (answer ? answer.value : NaN), 100000, 'the derived figure closes the split exactly')
  })
})

describe('ordinal days, matching sw.ordinal_day()', () => {
  const pairs: [number, string][] = [[1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th'], [5, '5th'],
    [11, '11th'], [12, '12th'], [13, '13th'],
    [21, '21st'], [22, '22nd'], [23, '23rd'], [30, '30th'], [31, '31st']]
  it.each(pairs)('%i is the %s', (n, want) => {
    expect(ordinalDay(n)).toBe(want)
  })
})
