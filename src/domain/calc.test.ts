// The amount field accepts arithmetic. It must never produce a wrong total
// silently, and must never be a way to run something other than a sum.
import { describe, expect, it } from 'vitest'
import { cleanAmountText, evalAmount, isExpression } from './calc'

function check(input: string, want: number | null) {
  expect(evalAmount(input), JSON.stringify(input)).toBe(want)
}

describe('evalAmount', () => {
  it('sums people actually type', () => {
    check('240+80*2', 40000) // precedence: 240 + 160
    check('1200/3', 40000)
    check('(100+50)*2', 30000)
    check('12.5*4', 5000)
    check('450', 45000)
    check('₹1,200', 120000)
    check('99.99', 9999)
    check('100-40', 6000)
    check('100+0.50', 10050)
    check('2*3*4', 2400)
    check('1000/8', 12500)
  })

  it('rounded to paise, never a fraction of one', () => {
    check('10/3', 333) // 3.3333... -> ₹3.33
    check('0.005', 1) // rounds up
    check('0.004', 0)
  })

  it('rejected rather than guessed at', () => {
    ;([['', null], ['   ', null], ['abc', null], ['1.2.3', null], ['5/0', null],
      ['100+', null], ['*5', null], ['(1+2', null], ['1+2)', null], ['--', null],
      ['1e5', null], ['0x10', null], ['-50', null], ['1+alert(1)', null],
      ['999999999', null]] as [string, null][]).forEach((c) => check(c[0], c[1]))
  })

  it('unary signs inside a sum are fine', () => {
    check('100+-40', 6000)
    check('100*-1', null) // a negative total is not an expense
  })
})

describe('isExpression: is it a sum, or just a number?', () => {
  it.each([['240+80', true], ['1200/3', true], ['(5)', true], ['450', false],
    ['99.99', false], ['', false]] as [string, boolean][])('%j -> %s', (text, want) => {
    expect(isExpression(text)).toBe(want)
  })
})

describe('cleanAmountText: what the field lets in as it is typed', () => {
  // Only digits, a point and + - * / ( ) survive. A letter never reaches the
  // field, so "1e5" or "0x10" cannot even be typed, let alone mis-totalled.
  it.each([['240+80*2', '240+80*2'], ['abc', ''], ['12a3', '123'], ['₹1,200', '1200'],
    ['1 200.50', '1200.50'], ['2×3', '2*3'], ['10÷4', '10/4'], ['50−20', '50-20'],
    ['(100+50)*2', '(100+50)*2'], ['1e5', '15'], ['0x10', '010'],
    ['Rent 15000', '15000'], ['alert(1)', '(1)'], ['', ''], [null, '']] as [string | null, string][])(
    '%j -> %j',
    (text, want) => {
      expect(cleanAmountText(text)).toBe(want)
    },
  )

  // Anything cleaned is something evalAmount accepts or refuses on its own
  // terms; cleaning never turns a refusal into a different total.
  it('cleaning never changes the total', () => {
    check(cleanAmountText('2×3+4'), 1000)
    check(cleanAmountText('₹1,200'), 120000)
  })
})
