// ---------------------------------------------------------------------------
//  Repeating expenses: month words in titles, and the dates rules land on
//
//  Several of these mirror functions in the schema (sw.shift_month_words,
//  next_occurrence, sw.ordinal_day). The server is the authority — these
//  only preview what it will do, and are held to the same cases.
// ---------------------------------------------------------------------------

import { toPaise, rupees } from './money'
import { applyRounding, prorate, splitEquallyAmong } from './splits'
import type { Cadence, IsoDate, Ledger, Paise, Rounding, ShareRow, Uuid } from './types'

const MONTHS_FULL = ['january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december']
const MONTHS_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun',
  'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/**
 * Mirrors sw.shift_month_words() in the schema, so the app can show what
 * a repeating expense will be called next time without asking the server.
 *
 * One pass over the text, copying everything that is not a letter and
 * testing each run of letters. Replacing month names one after another
 * would cascade: August becomes September, and that September becomes
 * October in the same pass.
 *
 * Also the way to ask "does this title name a month?": shift it by one and
 * see whether it changed, rather than keeping a second list of month names.
 */
export function shiftMonthWords<T extends string | null | undefined>(src: T, shift: number): T {
  if (src == null || !shift) return src

  let out = ''
  let carry = 0
  let carrySet = false

  // Split into letter runs and everything else, keeping both.
  ;(String(src).match(/[A-Za-z]+|[^A-Za-z]+/g) || []).forEach((part) => {
    if (!/^[A-Za-z]+$/.test(part)) {
      out += part
      return
    }

    const low = part.toLowerCase()
    let idx = MONTHS_FULL.indexOf(low)
    let abbr = false

    if (idx === -1) {
      // "Sept" is the one four-letter abbreviation people actually write.
      if (low === 'sept') {
        idx = 8
        abbr = true
      } else {
        idx = MONTHS_ABBR.indexOf(low)
        if (idx > -1) abbr = true
      }
    }

    if (idx === -1) {
      out += part
      return
    }

    const moved = idx + shift
    if (!carrySet) {
      carry = Math.floor(moved / 12)
      carrySet = true
    }
    const wrapped = ((moved % 12) + 12) % 12

    let name = abbr ? MONTHS_ABBR[wrapped] : MONTHS_FULL[wrapped]
    if (part === part.toUpperCase() && part !== part.toLowerCase()) {
      name = name.toUpperCase()
    } else if (part === part[0].toUpperCase() + part.slice(1).toLowerCase()) {
      name = name[0].toUpperCase() + name.slice(1)
    }
    out += name
  })

  // "Rent December 2026" rolling into January belongs in 2027. Only 19xx
  // and 20xx on a word boundary, so an amount or a flat number is safe.
  if (carry) {
    out = out.replace(/\b(19|20)\d{2}\b/g, (year) => String(Number(year) + carry))
  }

  return out as T
}

/**
 * How far a rule's title moves between two occurrences: 1 for monthly,
 * 12 for yearly, and 0 for a weekly one that stays inside its month.
 */
export function monthsBetween(fromIso: IsoDate, toIso: IsoDate): number {
  const a = new Date(fromIso + 'T00:00:00')
  const b = new Date(toIso + 'T00:00:00')
  return b.getFullYear() * 12 + b.getMonth() - (a.getFullYear() * 12 + a.getMonth())
}

/** Mirrors sw.ordinal_day() so reminder text reads the same either side. */
export function ordinalDay(day: number | string | null | undefined): string {
  const d = parseInt(String(day), 10) || 0
  const suffix =
    d % 100 >= 11 && d % 100 <= 13
      ? 'th'
      : d % 10 === 1 ? 'st' : d % 10 === 2 ? 'nd' : d % 10 === 3 ? 'rd' : 'th'
  return d + suffix
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** Days in a month; month is 1-12. */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/**
 * Mirrors next_occurrence() in the schema, for showing "next on 1 Oct"
 * without a round trip. Adding a month repeatedly would drift — 31 Jan
 * clamps to 28 Feb and every later month then sticks at the 28th — so the
 * intended day of the month is carried separately.
 */
export function nextOccurrence(fromIso: IsoDate, cadence: Cadence | string, dayOfMonth?: number | null): IsoDate {
  const parts = String(fromIso).split('-').map(Number)
  const y = parts[0], m = parts[1], d = parts[2]

  if (cadence === 'weekly') {
    const dt = new Date(Date.UTC(y, m - 1, d + 7))
    return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate())
  }

  if (cadence === 'yearly') {
    // 29 Feb only exists every fourth year; clamp rather than roll over.
    const daysIn = new Date(Date.UTC(y + 1, m, 0)).getUTCDate()
    return y + 1 + '-' + pad(m) + '-' + pad(Math.min(d, daysIn))
  }

  const nm = m === 12 ? 1 : m + 1
  const ny = m === 12 ? y + 1 : y
  const daysIn = new Date(Date.UTC(ny, nm, 0)).getUTCDate()
  const want = dayOfMonth || d
  return ny + '-' + pad(nm) + '-' + pad(Math.min(want, daysIn))
}

export const CADENCES: readonly { key: Cadence; label: string }[] = [
  { key: 'weekly', label: 'Every week' },
  { key: 'monthly', label: 'Every month' },
  { key: 'yearly', label: 'Every year' },
]

export function cadenceLabel(key: string | null | undefined): string {
  const found = CADENCES.filter((c) => c.key === key)[0]
  return found ? found.label : 'Never'
}

/**
 * A monthly rule's day_of_month, with two values that read as places in
 * the month rather than dates. 1 is the start. 31 is the end: both
 * next_occurrence() and nextOccurrence clamp the day to the month's
 * length, so asking for the 31st lands on 31 Jan, 28 Feb, 31 Mar, 30 Apr —
 * the last day, every month, with nothing new in the schema.
 */
export const MONTH_START = 1
export const MONTH_END = 31

export type MonthAnchor = 'start' | 'end' | 'day'

/** 'start', 'end', or 'day' for any other date in the month. */
export function monthAnchor(day: number | string | null | undefined): MonthAnchor {
  const d = parseInt(String(day), 10) || 0
  if (d === MONTH_START) return 'start'
  if (d >= MONTH_END) return 'end'
  return 'day'
}

/**
 * What a rule says about itself in the list: "End of every month",
 * "Every month on the 15th", or just the cadence for weekly and yearly.
 */
export function repeatLabel(cadence: Cadence | string, day: number | null | undefined): string {
  if (cadence !== 'monthly' || !day) return cadenceLabel(cadence)
  const anchor = monthAnchor(day)
  if (anchor === 'start') return 'Start of every month'
  if (anchor === 'end') return 'End of every month'
  return 'Every month on the ' + ordinalDay(day)
}

/**
 * The same month, on the rule's day: the 1st, the last day, or the wanted
 * day clamped to how long the month is.
 */
export function onDayOfMonth(iso: IsoDate, day: number | string | null | undefined): IsoDate {
  const p = String(iso).split('-').map(Number)
  const want = parseInt(String(day), 10) || p[2]
  return p[0] + '-' + pad(p[1]) + '-' + pad(Math.min(want, daysInMonth(p[0], p[1])))
}

/**
 * The first of a rule's dates on or after today, walked along the rule's
 * own rhythm from where it stood: a weekly rule keeps its weekday, a
 * monthly one its day. For a paused rule coming back — nothing it missed
 * is posted, and the one still to come this month is not skipped either.
 * (Stepping once from today would have: resumed on 4 Dec, an end-of-month
 * rule would have jumped straight to 31 Jan.)
 */
export function firstDueFrom(
  nextIso: IsoDate,
  cadence: Cadence | string,
  day: number | null | undefined,
  todayIso: IsoDate,
): IsoDate {
  let d = nextIso
  let guard = 0
  while (d < todayIso && guard < 2000) {
    d = nextOccurrence(d, cadence, day)
    guard++
  }
  return d
}

/**
 * What the add form stores when an expense starts repeating. The expense
 * just added is this period's; the rule holds the NEXT one — its date and
 * the title it will post under. The title has to be moved now: the server
 * posts the rule's description as it stands and only then rolls it on, so
 * storing "Rent August" against a September date would post "Rent August"
 * in September and stay a month behind from then on.
 *
 * anchor: 'start' | 'end' | 'day' (or null), for monthly rules only.
 */
export function firstRepeat(
  dateIso: IsoDate,
  cadence: Cadence | string,
  anchor: MonthAnchor | null | undefined,
  description: string,
): { day_of_month: number | null; next_run: IsoDate; description: string } {
  let day: number | null = null
  if (cadence === 'monthly') {
    day = anchor === 'start' ? MONTH_START
      : anchor === 'end' ? MONTH_END
      : parseInt(String(dateIso).slice(8, 10), 10)
  }
  const next = nextOccurrence(dateIso, cadence, day)
  return {
    day_of_month: day,
    next_run: next,
    description: shiftMonthWords(description, monthsBetween(dateIso, next)),
  }
}

/**
 * Who a repeating rule may split between: everyone in its group, or you
 * and your friends — exactly what create_expense() accepts when the rule
 * posts. Anyone already on the rule is listed as well, even after leaving
 * the group or being unfriended, so they can be seen and taken out.
 * `gone` names them: run_due_recurring posts every due rule in one go, so
 * a single rule naming somebody it may not stops all of them posting.
 *
 * Returns { ids: [me, then the rule's people, then everyone else allowed],
 *           gone: [ids on the rule who may not be] }.
 */
export function ruleSplitPeople(
  ledger: Pick<Ledger, 'me' | 'friendIds' | 'members'>,
  groupId: Uuid | null | undefined,
  currentIds: readonly Uuid[] | null | undefined,
): { ids: Uuid[]; gone: Uuid[] } {
  const me = ledger.me
  const current = currentIds || []
  const allowed = groupId ? (ledger.members[groupId] || []).slice() : [me].concat(ledger.friendIds || [])
  const ids: Uuid[] = []
  const add = (id: Uuid) => {
    if (id && ids.indexOf(id) === -1) ids.push(id)
  }

  if (allowed.indexOf(me) > -1 || current.indexOf(me) > -1) add(me)
  current.forEach(add)
  allowed.forEach(add)

  return { ids, gone: ids.filter((id) => allowed.indexOf(id) === -1) }
}

/**
 * A rule's amount changed, so its stored shares change with it and still
 * land on the total to the paise. An equal split stays equal between the
 * same people. Any other split keeps its proportions: that is exactly what
 * a percentage meant, and the nearest honest reading of exact amounts or
 * shares at a different total. A cash group rounds to whole rupees again,
 * with the payer absorbing the drift, as it does when the form saves.
 *
 * rows: [{ user_id, amount }] as stored. Returns the same shape, without
 * anyone left on nothing.
 */
export function rescaleRows(
  rows: readonly ShareRow[] | null | undefined,
  totalPaise: Paise,
  options?: { equal?: boolean; rounding?: Rounding | null; payerId?: Uuid | null } | null,
): ShareRow[] {
  const opts = options || {}
  const list = rows || []
  const ids = list.map((r) => r.user_id)
  if (!ids.length) return []

  let byUser: Record<Uuid, Paise>
  if (opts.equal) {
    byUser = splitEquallyAmong(totalPaise, ids)
  } else {
    const weights: Record<Uuid, number> = {}
    list.forEach((r) => {
      weights[r.user_id] = toPaise(r.amount)
    })
    byUser = prorate(totalPaise, weights)
  }
  if (opts.rounding === 'rupee') applyRounding(byUser, ids, totalPaise, opts.payerId)

  return ids.filter((id) => byUser[id] > 0).map((id) => ({ user_id: id, amount: rupees(byUser[id]) }))
}
