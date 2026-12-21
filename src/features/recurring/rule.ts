/* Changing a repeating expense: every rule about dates, names and shares,
   kept apart from the screen so it can be tested. */

import { formatDate } from '@/domain/dates'
import { money, rupees, toPaise } from '@/domain/money'
import {
  firstDueFrom, monthAnchor, monthsBetween, nextOccurrence, onDayOfMonth, repeatLabel, rescaleRows, ruleSplitPeople, shiftMonthWords,
} from '@/domain/recurring'
import { computeSplit, prorate, splitsPayload, type SplitResult } from '@/domain/splits'
import type { Cadence, IsoDate, Ledger, Paise, RecurringRule, Uuid } from '@/domain/types'

export const dayOf = (iso: IsoDate) => Number(iso.slice(8, 10))

/**
 * Where a paused rule picks up: its first date still to come, with a month in
 * its name moved on by however many it skipped. No backlog is posted.
 */
export function catchUp(rule: Pick<RecurringRule, 'next_run' | 'cadence' | 'day_of_month' | 'description'>, today: IsoDate): { next_run: IsoDate; description: string } {
  if (rule.next_run >= today) return { next_run: rule.next_run, description: rule.description }
  const next = firstDueFrom(rule.next_run, rule.cadence, rule.day_of_month, today)
  return { next_run: next, description: shiftMonthWords(rule.description, monthsBetween(rule.next_run, next)) }
}

export function payerIds(rule: Pick<RecurringRule, 'payer_id' | 'payers'>): Uuid[] {
  return [...new Set([rule.payer_id, ...(rule.payers ?? []).map((p) => p.user_id)])]
}

/**
 * Why a rule could not post, or ''. The server refuses anybody outside the
 * group (or, with no group, anybody who is not a friend).
 */
export function issueFor(L: Ledger, groupId: Uuid | null, splitIds: Uuid[], payers: Uuid[], firstName: (id: Uuid) => string): string {
  const { gone } = ruleSplitPeople(L, groupId, [...splitIds, ...payers])
  if (!gone.length) return ''
  const where = groupId ? `in ${L.groups[groupId]?.name ?? 'the group'}` : 'among your friends'
  const names = (ids: Uuid[]) => (ids.length > 1 ? `${ids.slice(0, -1).map(firstName).join(', ')} and ${firstName(ids[ids.length - 1])}` : firstName(ids[0]))
  const one = (ids: Uuid[]) => ids.length === 1 && ids[0] !== L.me
  const inSplit = gone.filter((id) => splitIds.includes(id))
  if (inSplit.length) return `${names(inSplit)} ${one(inSplit) ? 'is' : 'are'} no longer ${where}. Take them out of the split.`
  return `${names(gone)} ${one(gone) ? 'pays for this and is' : 'pay for this and are'} no longer ${where}, so it cannot post. Stop it and set it up again.`
}

/* ------------------------------- editing --------------------------------- */

export interface RuleDraft {
  name: string
  amountPaise: Paise
  amountText: string
  cadence: Cadence
  day: number
  date: IsoDate
  /** The month the person means. Start or end of the month snaps within it,
   *  even after the date itself has rolled on to the next one. */
  base: IsoDate
  active: boolean
  /** "Another day" was chosen and the date below has yet to say which. */
  pickingDay: boolean
  /** Until the split is touched, the stored shares stand. */
  touched: boolean
  mode: 'equal' | 'exact'
  included: Record<Uuid, boolean>
  exact: Record<Uuid, Paise>
}

export function draftOf(rule: RecurringRule, today: IsoDate): RuleDraft {
  const start = catchUp(rule, today)
  const amountPaise = toPaise(rule.amount)
  return {
    name: start.description,
    amountPaise,
    amountText: rupees(amountPaise),
    cadence: rule.cadence,
    day: rule.day_of_month || dayOf(start.next_run),
    date: start.next_run,
    base: start.next_run,
    active: rule.active,
    pickingDay: false,
    touched: false,
    mode: rule.split_mode === 'equal' ? 'equal' : 'exact',
    included: {},
    exact: {},
  }
}

/** Moving to another month moves a month in the name, as posting does. */
function movedTo(d: RuleDraft, date: IsoDate): RuleDraft {
  return { ...d, name: shiftMonthWords(d.name, monthsBetween(d.date, date)), date }
}

/** The rule's day in the month of a date, or the month after if it has gone. */
function onRuleDay(d: RuleDraft, iso: IsoDate, today: IsoDate): IsoDate {
  const at = onDayOfMonth(iso, d.day)
  return at < today ? nextOccurrence(at, 'monthly', d.day) : at
}

export function withCadence(d: RuleDraft, cadence: Cadence): RuleDraft {
  return { ...d, cadence, pickingDay: false, day: cadence === 'monthly' && d.cadence !== 'monthly' ? dayOf(d.date) : d.day }
}

export function withAnchor(d: RuleDraft, anchor: 'start' | 'end' | 'day', today: IsoDate): RuleDraft {
  if (anchor === 'day') {
    const own = dayOf(d.date)
    return monthAnchor(own) === 'day' ? { ...d, day: own, pickingDay: false } : { ...d, pickingDay: true }
  }
  const next = { ...d, day: anchor === 'start' ? 1 : 31, pickingDay: false }
  return movedTo(next, onRuleDay(next, d.base, today))
}

export function withDate(d: RuleDraft, picked: IsoDate, today: IsoDate): RuleDraft | { problem: string } {
  let next = d
  let target = picked
  if (d.cadence === 'monthly') {
    if (d.pickingDay || monthAnchor(d.day) === 'day') next = { ...d, day: dayOf(picked), pickingDay: false }
    // Start or end of the month: the date picks the month.
    else target = onRuleDay(d, picked, today)
  }
  if (target < today) return { problem: 'Pick today or a later date for the next one.' }
  return { ...movedTo(next, target), base: picked }
}

/** Exact shares that added up carry to a new amount in proportion. */
export function withAmount(d: RuleDraft, amountPaise: Paise, amountText: string): RuleDraft {
  const next = { ...d, amountPaise, amountText }
  if (!d.touched || d.mode !== 'exact' || amountPaise <= 0) return next
  const held = Object.fromEntries(Object.entries(d.exact).filter(([, v]) => v > 0))
  const sum = Object.values(held).reduce((t, v) => t + v, 0)
  return sum > 0 && sum === d.amountPaise ? { ...next, exact: prorate(amountPaise, held) } : next
}

const roundingOf = (rule: RecurringRule, L: Ledger) => (rule.group_id && L.groups[rule.group_id]?.rounding) || 'paise'

/** The stored shares, rescaled if the amount moved. The rule keeps its own
 *  split mode: a percentage split stays one. */
function storedRows(rule: RecurringRule, d: RuleDraft, L: Ledger) {
  if (d.amountPaise <= 0) return []
  if (d.amountPaise === toPaise(rule.amount)) return rule.splits ?? []
  return rescaleRows(rule.splits, d.amountPaise, { equal: rule.split_mode === 'equal', rounding: roundingOf(rule, L), payerId: rule.payer_id })
}

export function draftSplit(rule: RecurringRule, d: RuleDraft, people: Uuid[], L: Ledger): SplitResult {
  if (d.touched)
    return computeSplit(d.mode, d.amountPaise, people, { included: d.included, exact: d.exact, rounding: roundingOf(rule, L), payerId: rule.payer_id })
  const rows = storedRows(rule, d, L)
  const byUser = Object.fromEntries([...people.map((id) => [id, 0]), ...rows.map((r) => [r.user_id, toPaise(r.amount)])]) as Record<Uuid, Paise>
  return { byUser, assigned: Object.values(byUser).reduce((t, v) => t + v, 0), valid: rows.length > 0, message: rows.length ? 'Adds up' : 'Enter an amount', hint: '' }
}

/** The first change starts from what is on screen, so nothing jumps. */
export function touched(rule: RecurringRule, d: RuleDraft, people: Uuid[], L: Ledger): RuleDraft {
  if (d.touched) return d
  const now = draftSplit(rule, d, people, L).byUser
  return { ...d, touched: true, exact: { ...now }, included: Object.fromEntries(people.map((id) => [id, (now[id] ?? 0) > 0])) }
}

/** What will happen, two postings ahead: a short month and a month moving in
 *  the name both show. */
export function previewOf(d: RuleDraft, today: IsoDate): string {
  if (!d.active) return 'Paused. Nothing is added until it is switched back on.'
  const name = d.name.trim()
  if (!name || d.amountPaise <= 0) return ''
  const day = d.cadence === 'monthly' ? d.day : null
  const then = nextOccurrence(d.date, d.cadence, day)
  return (
    `${repeatLabel(d.cadence, day)}. Adds ${money(d.amountPaise)} as "${name}" ${d.date === today ? 'today' : `on ${formatDate(d.date)}`}, ` +
    `then "${shiftMonthWords(name, monthsBetween(d.date, then))}" on ${formatDate(then)}.`
  )
}

export function patchOf(rule: RecurringRule, d: RuleDraft, people: Uuid[], L: Ledger, today: IsoDate, firstName: (id: Uuid) => string): { patch: Partial<RecurringRule> } | { problem: string } {
  if (!d.name.trim()) return { problem: 'Give it a name.' }
  if (d.amountPaise <= 0) return { problem: 'Enter an amount greater than zero.' }
  if (d.date < today) return { problem: 'Pick today or a later date for the next one.' }

  const result = draftSplit(rule, d, people, L)
  if (d.touched && !result.valid) return { problem: result.message + '.' }
  const inIt = Object.keys(result.byUser).filter((id) => result.byUser[id] > 0)
  if (!inIt.length) return { problem: d.touched ? 'Nobody has been given a share yet.' : 'That amount is too small to split.' }
  const issue = issueFor(L, rule.group_id, inIt, payerIds(rule), firstName)
  if (issue) return { problem: issue }

  const moved = d.amountPaise !== toPaise(rule.amount)
  const patch: Partial<RecurringRule> = {
    description: d.name.trim(),
    amount: rupees(d.amountPaise),
    cadence: d.cadence,
    day_of_month: d.cadence === 'monthly' ? d.day : null,
    next_run: d.date,
    active: d.active,
    // An edit is a fresh start. The next run says if it still fails.
    last_error: null,
  }
  if (d.touched) {
    patch.splits = splitsPayload(Object.fromEntries(inIt.map((id) => [id, result.byUser[id]])))
    patch.split_mode = d.mode
  } else if (moved) patch.splits = storedRows(rule, d, L)
  if (moved && rule.payers?.length) patch.payers = rescaleRows(rule.payers, d.amountPaise, {})
  return { patch }
}
