// ---------------------------------------------------------------------------
//  Spoken amounts: "chai forty rupees" -> 4000 paise
// ---------------------------------------------------------------------------

import type { Paise } from './types'

const WORD_NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
}
const WORD_SCALES: Record<string, number> = {
  hundred: 100, thousand: 1000, lakh: 100000, lac: 100000, crore: 10000000,
}

// Own keys only, so a spoken "constructor" is a word and not Object's.
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/**
 * Speech comes back as words as often as digits, and "two hundred fifty"
 * has to add rather than concatenate. Returns paise, or null.
 */
export function parseSpokenAmount(text: unknown): Paise | null {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9. ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)

  let total = 0 // completed scales
  let current = 0 // the group being built
  let seen = false

  for (let i = 0; i < words.length; i++) {
    const w = words[i]

    if (/^\d+(\.\d{1,2})?$/.test(w)) {
      current += parseFloat(w)
      seen = true
      continue
    }
    if (has(WORD_NUMBERS, w)) {
      current += WORD_NUMBERS[w]
      seen = true
      continue
    }
    if (has(WORD_SCALES, w)) {
      const scale = WORD_SCALES[w]
      // "two hundred" multiplies what is pending; "hundred" alone is 100.
      if (scale === 100) current = (current || 1) * 100
      else {
        total += (current || 1) * scale
        current = 0
      }
      seen = true
      continue
    }
    // Anything else ends the number, so "chai forty rupees dinner" does
    // not quietly fold two amounts together.
    if (seen && total + current > 0 && /^(rupees?|rs|only)$/.test(w)) break
  }

  if (!seen) return null
  const rupees = total + current
  if (!(rupees > 0) || rupees > 5000000) return null
  return Math.round(rupees * 100)
}

/**
 * What is left once the amount and its filler words are taken out — that
 * is the description.
 */
export function stripSpokenAmount(text: unknown): string {
  const filler = new RegExp(
    '\\b(' +
      Object.keys(WORD_NUMBERS).join('|') +
      '|' +
      Object.keys(WORD_SCALES).join('|') +
      '|rupees?|rs|only|for|and)\\b',
    'gi',
  )

  return String(text || '')
    .replace(/\d+(\.\d{1,2})?/g, ' ')
    .replace(filler, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/^./, (c) => c.toUpperCase())
}
