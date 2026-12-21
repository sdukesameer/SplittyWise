import { describe, expect, it } from 'vitest'
import { EMOJI_GROUPS, guessEmoji } from './emoji'

function check(desc: string, want: string) {
  expect(guessEmoji(desc), JSON.stringify(desc)).toBe(want)
}

describe('guessEmoji', () => {
  it('the ones from the plan', () => {
    check('chai', '☕')
    check('petrol', '⛽')
    check('rent', '🏠')
  })

  it('realistic descriptions', () => {
    check('Morning chai for everyone', '☕')
    check('Big grocery run at DMart', '🛒')
    check('Swiggy dinner', '🍽️')
    check('Ola to airport', '🛺')
    check('Jio Fiber monthly', '🌐')
    check('electricity bill august', '💡')
    check('Gas cylinder refill', '🔥')
    check('PVR tickets for the movie', '🎬')
    check('Medicines from Apollo', '💊')
    check('maid salary', '🧹')
    check('Goa trip hotel', '🏨')
    check('Amazon shopping', '🛍️')
    check('birthday cake', '🎂')
    check('beer at the pub', '🍻')
    check('paneer and milk', '🥛')
    check('IRCTC train booking', '🚆')
    check('gym membership', '🏋️')
  })

  it('specificity: earlier rules must win', () => {
    check('chai and snacks', '☕') // chai before snacks
    check('pizza dinner', '🍕') // pizza before generic dinner
    check('petrol pump', '⛽')
  })

  it('fallback', () => {
    check('', '🧾')
    check('   ', '🧾')
    check('xyzzy misc thing', '🧾')
    check('Settlement', '🧾')
  })

  it('picker groups are well formed', () => {
    let bad = 0
    EMOJI_GROUPS.forEach((g) => {
      if (!g.label || !Array.isArray(g.items) || !g.items.length) bad++
      g.items.forEach((e) => {
        if (!e || e.length > 6) bad++
      })
    })
    expect(bad).toBe(0)
  })
})
