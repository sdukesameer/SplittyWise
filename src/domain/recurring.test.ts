// Repeating expenses: where a new rule's first repeat lands and what it is
// called, the start and the end of the month, where a paused rule picks up,
// how a changed amount carries its shares with it, and who a rule may be
// split between.
//
// The posting loop below is a copy of run_due_recurring()'s, step for step:
// post the rule's description on its date, step the date, then move the
// month in the title by the months between. sw.shift_month_words and
// next_occurrence are held to the same cases by ./scripts/db months.
import { describe, it } from 'vitest'
import { rupees, toPaise } from './money'
import {
  MONTH_END, firstDueFrom, firstRepeat, monthAnchor, monthsBetween, nextOccurrence,
  onDayOfMonth, repeatLabel, rescaleRows, ruleSplitPeople, shiftMonthWords, type MonthAnchor,
} from './recurring'
import { same } from './test-helpers'
import type { ShareRow } from './types'

interface Rule { cadence: string; day_of_month: number | null; next_run: string; description: string }

// What the server would post, n times, starting from a stored rule.
function postings(rule: Rule, n: number): string[] {
  const out: string[] = []
  const r = Object.assign({}, rule)
  for (let i = 0; i < n; i++) {
    out.push(r.next_run + ' ' + r.description)
    const due = r.next_run
    r.next_run = nextOccurrence(r.next_run, r.cadence, r.day_of_month)
    r.description = shiftMonthWords(r.description, monthsBetween(due, r.next_run))
  }
  return out
}

function startRule(date: string, cadence: string, anchor: MonthAnchor | null, title: string): Rule {
  const first = firstRepeat(date, cadence, anchor, title)
  return Object.assign({ cadence }, first)
}

describe('recurring', () => {
  it('the end of the month, from the 30th of August', () => {
    // Exactly as asked for: rent started on 30 August with "end of month" is
    // posted on 30 Sep as September's, then on 31 Oct as October's.
    same(postings(startRule('2026-08-30', 'monthly', 'end', 'August flat rent'), 7), [
      '2026-09-30 September flat rent',
      '2026-10-31 October flat rent',
      '2026-11-30 November flat rent',
      '2026-12-31 December flat rent',
      '2027-01-31 January flat rent',
      '2027-02-28 February flat rent',
      '2027-03-31 March flat rent',
    ], 'every repeat lands on the last day, and is named for its month')
    same(postings(startRule('2028-01-10', 'monthly', 'end', 'Rent'), 2),
      ['2028-02-29 Rent', '2028-03-31 Rent'], 'a leap February ends on the 29th')
    same(postings(startRule('2026-11-30', 'monthly', 'end', 'Rent November 2026'), 2),
      ['2026-12-31 Rent December 2026', '2027-01-31 Rent January 2027'],
      'the year in a title follows December into January')
  })

  it('the same date each month is not the end of the month', () => {
    same(postings(startRule('2026-08-30', 'monthly', null, 'August flat rent'), 7), [
      '2026-09-30 September flat rent',
      '2026-10-30 October flat rent',
      '2026-11-30 November flat rent',
      '2026-12-30 December flat rent',
      '2027-01-30 January flat rent',
      '2027-02-28 February flat rent',
      '2027-03-30 March flat rent',
    ], 'the 30th stays the 30th, and February takes its last day')
    same(startRule('2026-08-31', 'monthly', null, 'Rent').day_of_month, MONTH_END,
      'but the 31st already is the end of the month')
  })

  it('the start of the month', () => {
    same(postings(startRule('2026-11-05', 'monthly', 'start', 'Wifi Nov'), 3),
      ['2026-12-01 Wifi Dec', '2027-01-01 Wifi Jan', '2027-02-01 Wifi Feb'],
      'started on the 5th, it repeats on the 1st')
  })

  it('the first repeat is named for its own month', () => {
    // The bug this guards: the form stored this month's title against next
    // month's date, and the server posts the title as stored. "Rent August"
    // went out in September still called "Rent August", a month behind forever.
    same(firstRepeat('2026-08-01', 'monthly', null, 'Rent August'),
      { day_of_month: 1, next_run: '2026-09-01', description: 'Rent September' },
      'created in August, the rule already reads September')
    same(firstRepeat('2026-08-14', 'monthly', null, 'Maid').description, 'Maid',
      'a title with no month is left exactly as written')
    same(postings(startRule('2026-11-30', 'monthly', 'end', 'October rent'), 2),
      ['2026-12-31 November rent', '2027-01-31 December rent'],
      'a month that is not this one keeps its distance')
    same(firstRepeat('2026-09-28', 'weekly', 'end', 'Gym September'),
      { day_of_month: null, next_run: '2026-10-05', description: 'Gym October' },
      'weekly keeps no day of the month, and moves the month only across one')
    same(firstRepeat('2026-03-15', 'yearly', null, 'Dues March 2026'),
      { day_of_month: null, next_run: '2027-03-15', description: 'Dues March 2027' },
      'yearly keeps the month and moves the year')
  })

  it('what a rule says about itself', () => {
    same(monthAnchor(1), 'start', '1 is the start')
    same(monthAnchor(31), 'end', '31 is the end')
    same(monthAnchor(30), 'day', '30 is just a day')
    same([
      repeatLabel('monthly', 31), repeatLabel('monthly', 1),
      repeatLabel('monthly', 15), repeatLabel('monthly', 22),
      repeatLabel('monthly', null), repeatLabel('weekly', null),
      repeatLabel('yearly', 12),
    ], [
      'End of every month', 'Start of every month',
      'Every month on the 15th', 'Every month on the 22nd',
      'Every month', 'Every week', 'Every year',
    ], 'labels')
  })

  it('a day within the same month', () => {
    same(onDayOfMonth('2026-11-10', 31), '2026-11-30', 'the end of November')
    same(onDayOfMonth('2027-02-03', 31), '2027-02-28', 'the end of a short February')
    same(onDayOfMonth('2026-11-10', 1), '2026-11-01', 'the start')
    same(onDayOfMonth('2027-02-01', 30), '2027-02-28', 'a 30th in February clamps')
  })

  it('where a paused rule picks up', () => {
    // Stepping once from today skipped the one still to come this month:
    // resumed on 4 December, an end-of-month rule went straight to 31 January.
    same(firstDueFrom('2026-08-31', 'monthly', 31, '2026-12-04'), '2026-12-31', 'this month’s end is not skipped')
    same(firstDueFrom('2026-09-01', 'monthly', 1, '2026-12-04'), '2027-01-01',
      'nor this month’s 1st once it has gone, which moves to the next')
    same(firstDueFrom('2026-11-02', 'weekly', null, '2026-12-04'), '2026-12-07', 'a weekly rule keeps its weekday')
    same(firstDueFrom('2026-11-04', 'monthly', 4, '2026-12-04'), '2026-12-04', 'due today is due today')
    same(firstDueFrom('2027-01-31', 'monthly', 31, '2026-12-04'), '2027-01-31', 'a date still ahead is left alone')
    same(firstDueFrom('2025-03-15', 'yearly', null, '2026-12-04'), '2027-03-15', 'a yearly rule keeps its date')
  })

  it('a new amount carries the shares with it', () => {
    const rows = (map: Record<string, string>): ShareRow[] =>
      Object.keys(map).map((id) => ({ user_id: id, amount: map[id] }))
    const sum = (list: ShareRow[]) => list.reduce((t, r) => t + toPaise(r.amount), 0)

    same(rescaleRows(rows({ a: '500.00', b: '500.00', c: '500.00' }), 300000, { equal: true }),
      rows({ a: '1000.00', b: '1000.00', c: '1000.00' }), 'equal stays equal')
    same(rescaleRows(rows({ a: '1.00', b: '1.00', c: '1.00' }), 10000, { equal: true }),
      rows({ a: '33.34', b: '33.33', c: '33.33' }), 'equal lands on the paise')
    same(rescaleRows(rows({ a: '600.00', b: '400.00' }), 150000, {}),
      rows({ a: '900.00', b: '600.00' }), 'exact amounts keep their proportions')
    same(rescaleRows(rows({ a: '1.00', b: '1.00', c: '1.00' }), 100000,
      { equal: true, rounding: 'rupee', payerId: 'a' }),
      rows({ a: '334.00', b: '333.00', c: '333.00' }),
      'a cash group goes back to whole rupees, the payer taking the drift')
    same(rescaleRows(rows({ a: '999.99', b: '0.01' }), 100, {}), rows({ a: '1.00' }), 'nobody is left on nothing')
    same(rescaleRows([], 5000, {}), [], 'no rows, no rows')

    // Every rescale adds back up to the total, whatever the split looked like.
    let off = 0
    let seed = 7
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    for (let i = 0; i < 2000; i++) {
      const n = 1 + rnd(6)
      const map: Record<string, string> = {}
      for (let k = 0; k < n; k++) map['u' + k] = rupees(1 + rnd(500000))
      const total = 1 + rnd(5000000)
      const equal = rnd(2) === 0
      const got = rescaleRows(rows(map), total, { equal })
      if (sum(got) !== total) off++
    }
    same(off, 0, '2,000 random rescales all land on the total exactly')
  })

  it('who a rule may split between', () => {
    // Exactly who create_expense() accepts: the group's members, or you and your
    // friends. Anyone else on the rule is listed, and named as gone.
    const L = { me: 'me', friendIds: ['asha', 'ravi'], members: { flat: ['me', 'asha', 'neel'] } }
    same(ruleSplitPeople(L, 'flat', ['asha', 'me']),
      { ids: ['me', 'asha', 'neel'], gone: [] }, 'a group rule offers the group, you first')
    same(ruleSplitPeople(L, 'flat', ['me', 'ravi']),
      { ids: ['me', 'ravi', 'asha', 'neel'], gone: ['ravi'] }, 'somebody who left the group is still listed, and named')
    same(ruleSplitPeople(L, null, ['me', 'asha']),
      { ids: ['me', 'asha', 'ravi'], gone: [] }, 'a rule outside a group offers you and your friends')
    same(ruleSplitPeople(L, null, ['me', 'neel']),
      { ids: ['me', 'neel', 'asha', 'ravi'], gone: ['neel'] }, 'an unfriended person is gone')
    same(ruleSplitPeople(L, 'old', ['me', 'asha']),
      { ids: ['me', 'asha'], gone: ['me', 'asha'] }, 'a group you have left offers nobody, and you are gone from it')
    same(ruleSplitPeople({ me: 'me', friendIds: [], members: { g: ['x', 'y'] } }, 'g', ['x']),
      { ids: ['x', 'y'], gone: [] }, 'you are not added to a group you are not in')
  })
})
