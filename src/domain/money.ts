// ---------------------------------------------------------------------------
//  Money
//
//  All arithmetic happens in integer paise. Doing it in rupees with floats
//  makes ₹0.01 appear out of nowhere after a few dozen splits.
// ---------------------------------------------------------------------------

import type { Paise } from './types'

const inr = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/**
 * Postgres numeric arrives as a string, which is exactly what we want —
 * parsing it as a float first would already have lost precision.
 */
export function toPaise(value: string | number | null | undefined): Paise {
  if (value == null) return 0
  const s = String(value).trim()
  const neg = s.startsWith('-')
  const [whole, frac = ''] = s.replace(/^-/, '').split('.')
  const paise = parseInt(whole || '0', 10) * 100 + parseInt((frac + '00').slice(0, 2), 10)
  return neg ? -paise : paise
}

/** "₹1,00,000.00" — always the absolute value; the sign is the caller's to show. */
export function money(paise: Paise): string {
  return '₹' + inr.format(Math.abs(paise) / 100)
}

/** Absolute rupees with two decimals, as the RPCs expect: "333.34". */
export function rupees(paise: Paise): string {
  return (Math.abs(paise) / 100).toFixed(2)
}
