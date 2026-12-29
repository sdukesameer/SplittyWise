import { describe, expect, it } from 'vitest'
import { closes, speedometer } from './drag'

describe('speedometer', () => {
  it('uses the last move, so a flick back reads as going back', () => {
    const s = speedometer(0, 0)
    s.move(100, 100)
    s.move(80, 110)
    expect(s.speed(112)).toBe(-2)
  })
  it('is zero once the finger has rested', () => {
    const s = speedometer(0, 0)
    s.move(50, 10)
    expect(s.speed(11)).toBe(5)
    expect(s.speed(100)).toBe(0)
  })
})

describe('closes', () => {
  it('on a short flick or a long pull', () => {
    expect(closes(30, 500, 0.9)).toBe(true)
    expect(closes(260, 500, 0)).toBe(true)
  })
  it('not on a short pull, a flick back, or a push up', () => {
    expect(closes(120, 500, 0)).toBe(false)
    expect(closes(300, 500, -0.6)).toBe(false)
    expect(closes(0, 500, 2)).toBe(false)
  })
})
