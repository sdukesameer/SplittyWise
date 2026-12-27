/* ---------------------------------------------------------------------------
   Sending something once

   When the connection drops after the server has saved a row but before its
   answer arrives, the app cannot tell that it was saved and sends it again.
   So the phone picks the row's id. The same row sent twice has the same id,
   and the second one changes nothing.
   --------------------------------------------------------------------------- */

import { useCallback, useRef } from 'react'

/** crypto.randomUUID() is missing on plain http, which is how a phone reaches the dev server. */
export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

/** The id for these values: the same until they change, so pressing save again
 *  is a repeat, and an edited form is something new. */
export function idKeeper(): (values: unknown) => string {
  let last = { values: '', id: '' }
  return (values) => {
    const now = JSON.stringify(values)
    if (now !== last.values) last = { values: now, id: newId() }
    return last.id
  }
}

export function useSendId(): (values: unknown) => string {
  const keep = useRef<ReturnType<typeof idKeeper> | null>(null)
  return useCallback((values) => (keep.current ??= idKeeper())(values), [])
}

const codeOf = (error: unknown) => String((error as { code?: string } | null)?.code ?? '')

/** A payment that arrived the first time. create_expense() handles its own repeats. */
export function alreadySaved(error: unknown): boolean {
  return codeOf(error) === '23505' && /settlements_pkey/.test(String((error as { message?: string }).message))
}

/** The database looked at it and said no, so sending it again cannot help. A
 *  timeout, an expired session or a server error is not a no. */
export function refused(error: unknown): boolean {
  return /^(P0001|42501|2[23]...)$/.test(codeOf(error))
}
