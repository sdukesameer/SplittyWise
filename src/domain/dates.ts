// ---------------------------------------------------------------------------
//  Display dates. Every stored date is an ISO 'YYYY-MM-DD' in local time.
// ---------------------------------------------------------------------------

import type { IsoDate } from './types'

/** "5 Sept" style day and short month, en-IN. */
export function formatDate(iso: IsoDate): string {
  const d = new Date(iso + 'T00:00:00')
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

/** "September 2026". */
export function monthLabel(iso: IsoDate): string {
  const d = new Date(iso + 'T00:00:00')
  return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
}
