// Speech comes back as words at least as often as digits, and getting an
// amount wrong here writes the wrong number into the ledger.
import { describe, expect, it } from 'vitest'
import { parseSpokenAmount, stripSpokenAmount } from './voice'

function amount(said: string, want: number | null) {
  expect(parseSpokenAmount(said), JSON.stringify(said)).toBe(want)
}
function desc(said: string, want: string) {
  expect(stripSpokenAmount(said), JSON.stringify(said)).toBe(want)
}

describe('spoken amounts', () => {
  it('digits', () => {
    amount('chai 40', 4000)
    amount('groceries 1250', 125000)
    amount('auto 87.50', 8750)
  })

  it('words, which is what speech usually returns', () => {
    amount('chai forty rupees', 4000)
    amount('chai fourty rupees', 4000) // a common misrecognition
    amount('lunch two hundred fifty', 25000)
    amount('rent fifteen thousand', 1500000)
    amount('petrol one thousand two hundred', 120000)
    amount('gift five hundred rupees only', 50000)
    amount('deposit two lakh', 20000000)
    amount('twenty', 2000)
    amount('hundred rupees', 10000)
    amount('nineteen', 1900)
    amount('ninety nine', 9900)
  })

  it('nothing to take', () => {
    amount('', null)
    amount('chai', null)
    amount('groceries and vegetables', null)
    amount('zero', null)
    amount('ten crore', null)
  })

  it('the description is what is left', () => {
    desc('chai forty rupees', 'Chai')
    desc('lunch two hundred fifty', 'Lunch')
    desc('groceries 1250', 'Groceries')
    desc('rent fifteen thousand', 'Rent')
    desc('petrol for the bike 900', 'Petrol the bike')
    desc('two hundred', '')
  })

  it('an amount is never invented', () => {
    const invented = ['hello there', 'the quick brown fox', 'no numbers at all'].filter(
      (s) => parseSpokenAmount(s) !== null,
    )
    expect(invented, 'plain speech yields no amount').toEqual([])
  })
})
