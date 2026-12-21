// ---------------------------------------------------------------------------
//  UPI
// ---------------------------------------------------------------------------

import { rupees } from './money'
import type { Paise } from './types'

/**
 * A virtual payment address: something@bank. Deliberately permissive on the
 * handle, since banks and apps keep inventing new suffixes.
 */
export function isUpiId(value: unknown): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,255}@[a-zA-Z][a-zA-Z0-9.]{1,63}$/.test(String(value || '').trim())
}

export interface UpiPayment {
  vpa: string
  name?: string | null
  amountPaise: Paise
  note?: string | null
}

/**
 * The UPI deep link. Opening it hands the phone to GPay, PhonePe, Paytm or
 * whatever else is installed, with payee and amount already filled.
 */
export function upiUri(opts: UpiPayment): string {
  // The note field is fussy across apps: keep it short and alphanumeric.
  const note = String(opts.note || '')
    .replace(/[^a-zA-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)

  return (
    'upi://pay' +
    '?pa=' + encodeURIComponent(String(opts.vpa).trim()) +
    '&pn=' + encodeURIComponent(String(opts.name || '').trim()) +
    '&am=' + rupees(opts.amountPaise) +
    '&cu=INR' +
    (note ? '&tn=' + encodeURIComponent(note) : '')
  )
}
