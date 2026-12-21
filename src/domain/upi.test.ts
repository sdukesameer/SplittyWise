import { describe, expect, it } from 'vitest'
import { CADENCES, cadenceLabel, nextOccurrence } from './recurring'
import { isUpiId, upiUri } from './upi'
import { same } from './test-helpers'

describe('UPI ids', () => {
  it.each(['asha.rao@okhdfcbank', 'ravi.k@ybl', 'a-b_c@paytm', '9876543210@upi', 'name@okaxis'])(
    'valid: %s',
    (v) => {
      expect(isUpiId(v)).toBe(true)
    },
  )
  it.each(['', 'nope', '@ybl', 'a@', 'a@b', 'has space@ybl', 'two@@ybl', 'x@1bank'])('rejected: "%s"', (v) => {
    expect(isUpiId(v)).toBe(false)
  })
})

describe('the deep link', () => {
  it('upiUri', () => {
    const uri = upiUri({
      vpa: 'asha.rao@okhdfcbank',
      name: 'Asha',
      amountPaise: 45000,
      note: 'Grocery & Utilities: settle up!',
    })
    same(uri.indexOf('upi://pay?pa=asha.rao%40okhdfcbank') === 0, true, 'scheme and payee')
    same(uri.indexOf('&am=450.00') > -1, true, 'amount is rupees, two decimals')
    same(uri.indexOf('&cu=INR') > -1, true, 'currency is fixed to INR')
    same(uri.indexOf('&tn=Grocery%20Utilities%20settle%20up') > -1, true, 'note stripped to alphanumerics')
    same(upiUri({ vpa: 'a@b', name: 'Md Sameer', amountPaise: 100 }).indexOf('pn=Md%20Sameer') > -1, true, 'payee name encoded')
    same(upiUri({ vpa: 'a@b', name: 'X', amountPaise: 100 }).indexOf('&tn=') === -1, true, 'no note, no tn param')
    same(upiUri({ vpa: 'a@b', name: 'X', amountPaise: 1 }).indexOf('&am=0.01') > -1, true, 'paise render exactly')
  })
})

describe('recurrence', () => {
  it('the day of the month must not drift', () => {
    // The classic bug: 31 Jan clamps to 28 Feb, and every later month sticks there.
    let d = '2026-01-31'
    const monthly: string[] = []
    for (let i = 0; i < 5; i++) {
      d = nextOccurrence(d, 'monthly', 31)
      monthly.push(d)
    }
    same(monthly, ['2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30'], '31st is restored after February')

    d = '2026-01-15'
    same(nextOccurrence(d, 'monthly', 15), '2026-02-15', 'mid-month is simple')
    same(nextOccurrence('2026-12-05', 'monthly', 5), '2027-01-05', 'December rolls the year')
    same(nextOccurrence('2026-01-30', 'monthly', 30), '2026-02-28', '30th in February clamps')
    same(nextOccurrence('2028-01-31', 'monthly', 31), '2028-02-29', 'leap February takes the 29th')
  })

  it('weekly and yearly', () => {
    same(nextOccurrence('2026-09-02', 'weekly'), '2026-09-09', 'weekly')
    same(nextOccurrence('2026-09-28', 'weekly'), '2026-10-05', 'weekly across a month end')
    same(nextOccurrence('2026-12-29', 'weekly'), '2027-01-05', 'weekly across a year end')
    same(nextOccurrence('2026-03-01', 'yearly'), '2027-03-01', 'yearly')
    same(nextOccurrence('2028-02-29', 'yearly'), '2029-02-28', '29 Feb clamps to 28 the next year')
  })

  it('catching up never goes backwards', () => {
    let cur = '2026-01-01'
    let bad: unknown = null
    for (let i = 0; i < 400; i++) {
      const next = nextOccurrence(cur, 'monthly', 1)
      if (next <= cur) {
        bad = { cur, next }
        break
      }
      cur = next
    }
    same(bad, null, 'always strictly forward')
  })

  it('cadence labels', () => {
    same(CADENCES.map((c) => c.key), ['weekly', 'monthly', 'yearly'], 'three cadences')
    same(cadenceLabel('monthly'), 'Every month', 'label')
    same(cadenceLabel('nonsense'), 'Never', 'unknown reads as Never')
  })
})
