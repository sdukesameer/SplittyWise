import { describe, expect, it } from 'vitest'
import type { Ledger, RecurringRule } from '@/domain/types'
import { askNames, catchUp, draftOf, draftSplit, issueFor, patchOf, previewOf, touched, withAmount, withAnchor, withDate, withFirstDate, whoIsIn, type RuleDraft } from './rule'

const TODAY = '2026-12-22'
const rule = (over: Partial<RecurringRule> = {}): RecurringRule => ({
  id: 'r', group_id: null, payer_id: 'me', amount: '300.00', description: 'December rent', emoji: '🏠', category: null, split_mode: 'equal',
  splits: [{ user_id: 'me', amount: '150.00' }, { user_id: 'a', amount: '150.00' }], payers: null, notes: null, cadence: 'monthly', day_of_month: 31,
  next_run: '2026-12-31', last_run: null, runs: 0, active: true, created_by: 'me', last_error: null, ...over,
})
const L = { me: 'me', friendIds: ['a', 'b'], groups: {}, members: {}, memberRows: [], expenses: [], settlements: [], categories: [], nicknames: {}, presets: [], people: {} } as unknown as Ledger
const name = (id: string) => (id === 'me' ? 'You' : id.toUpperCase())
const ok = (d: RuleDraft | { problem: string }): RuleDraft => {
  if ('problem' in d) throw new Error(d.problem)
  return d
}

describe('resuming', () => {
  it('skips the backlog and takes the month in the name with it', () => {
    expect(catchUp(rule({ next_run: '2026-08-31', description: 'August rent' }), TODAY)).toEqual({ next_run: '2026-12-31', description: 'December rent' })
  })
  it('leaves a date still to come alone', () => {
    expect(catchUp(rule(), TODAY).next_run).toBe('2026-12-31')
  })
})

describe('moving the date', () => {
  it('start then end of the month comes back to this month', () => {
    const start = withAnchor(draftOf(rule(), TODAY), 'start', TODAY)
    expect([start.date, start.name]).toEqual(['2027-01-01', 'January rent'])
    const end = withAnchor(start, 'end', TODAY)
    expect([end.date, end.name]).toEqual(['2026-12-31', 'December rent'])
  })
  it('a date picks the month when the day is the last', () => {
    expect(ok(withDate(draftOf(rule(), TODAY), '2027-02-10', TODAY)).date).toBe('2027-02-28')
  })
  it('a past date is refused', () => {
    expect('problem' in withDate(draftOf(rule({ day_of_month: 15 }), TODAY), '2026-12-10', TODAY)).toBe(true)
  })
  it('says the next two postings', () => {
    expect(previewOf(draftOf(rule(), TODAY), TODAY)).toContain('then "January rent"')
  })
})

describe('a bill that changes', () => {
  const people = ['me', 'a', 'b']
  const blank = rule({ amount: null, ask: ['a'], splits: [{ user_id: 'me', amount: '0' }, { user_id: 'a', amount: '0' }] })
  const patch = (r: RecurringRule, d: RuleDraft) => {
    const out = patchOf(r, d, people, L, TODAY, name)
    if (!('patch' in out)) throw new Error(out.problem)
    return out.patch
  }
  it('needs no amount, and keeps who is in it', () => {
    const d = draftOf(blank, TODAY)
    expect(d.amountText).toBe('')
    expect(whoIsIn(blank, d, people)).toEqual(['me', 'a'])
    expect(patch(blank, d)).toMatchObject({ amount: null, ask: ['a'], split_mode: 'equal', splits: [{ user_id: 'me' }, { user_id: 'a' }] })
  })
  it('somebody can be added without an amount to divide', () => {
    const d = touched(blank, draftOf(blank, TODAY), people, L)
    expect(patch(blank, { ...d, included: { ...d.included, b: true } }).splits).toHaveLength(3)
  })
  it('will not be saved with nobody to remind, or nobody in it', () => {
    const d = draftOf(blank, TODAY)
    expect(patchOf(blank, { ...d, ask: [] }, people, L, TODAY, name)).toEqual({ problem: 'Choose who to remind.' })
    expect('problem' in patchOf(blank, { ...d, touched: true, included: { me: false, a: false, b: false } }, people, L, TODAY, name)).toBe(true)
  })
  it('an ordinary one switched over keeps its proportions', () => {
    const r = rule({ split_mode: 'percent', splits: [{ user_id: 'me', amount: '100.00' }, { user_id: 'a', amount: '200.00' }] })
    const p = patch(r, { ...draftOf(r, TODAY), ask: ['me'] })
    expect(p.ask).toEqual(['me'])
    expect('splits' in p || 'amount' in p).toBe(false)
  })
  it('switched back, it needs an amount and splits it', () => {
    const d = { ...draftOf(blank, TODAY), ask: null }
    expect('problem' in patchOf(blank, d, people, L, TODAY, name)).toBe(true)
    expect(patch(blank, withAmount(d, 10000, '100'))).toMatchObject({ ask: null, amount: '100.00', splits: [{ user_id: 'me', amount: '50.00' }, { user_id: 'a', amount: '50.00' }] })
  })
  it('an ordinary one never mentions it', () => {
    expect('ask' in patch(rule(), draftOf(rule(), TODAY))).toBe(false)
  })
  it('set up on the 1st for the 2nd, it lands on the 2nd', () => {
    const d = draftOf(rule({ amount: null, ask: ['me'], day_of_month: null, next_run: '2027-01-01' }), '2027-01-01')
    const second = ok(withFirstDate(d, '2027-01-02', '2027-01-01'))
    expect([second.date, second.day]).toEqual(['2027-01-02', 2])
    expect(ok(withFirstDate({ ...d, name: 'Electricity February' }, '2027-02-02', '2027-01-01')).name).toBe('Electricity February')
    const end = withAnchor(d, 'end', '2027-01-01')
    expect(ok(withFirstDate(end, '2027-02-28', '2027-01-01')).day).toBe(31)
  })
  it('says who is reminded', () => {
    expect(askNames(['me', 'a'], 'me', name)).toBe('You and A')
    expect(previewOf(draftOf(blank, TODAY), TODAY, 'you and A')).toContain('you and A will be reminded every morning')
  })
})

describe('the split', () => {
  it('rescales stored shares and keeps the mode', () => {
    const d = withAmount(draftOf(rule({ split_mode: 'percent', splits: [{ user_id: 'me', amount: '100.00' }, { user_id: 'a', amount: '200.00' }] }), TODAY), 60000, '600')
    const r = rule({ split_mode: 'percent', splits: [{ user_id: 'me', amount: '100.00' }, { user_id: 'a', amount: '200.00' }] })
    const out = patchOf(r, d, ['me', 'a'], L, TODAY, name)
    if (!('patch' in out)) throw new Error(out.problem)
    expect(out.patch.splits).toEqual([{ user_id: 'me', amount: '200.00' }, { user_id: 'a', amount: '400.00' }])
    expect(out.patch.split_mode).toBe(undefined)
  })
  it('touching starts from what is on screen', () => {
    const d = touched(rule(), draftOf(rule(), TODAY), ['me', 'a', 'b'], L)
    expect(d.included).toEqual({ me: true, a: true, b: false })
    const added = { ...d, included: { ...d.included, b: true } }
    expect(draftSplit(rule(), added, ['me', 'a', 'b'], L).byUser).toEqual({ me: 10000, a: 10000, b: 10000 })
  })
  it('names somebody it can no longer split with', () => {
    expect(issueFor(L, null, ['me', 'gone'], ['me'], name)).toContain('no longer among your friends')
    expect('problem' in patchOf(rule({ splits: [{ user_id: 'gone', amount: '300.00' }] }), draftOf(rule(), TODAY), ['me', 'gone'], L, TODAY, name)).toBe(true)
  })
  it('an untouched edit leaves the shares out and clears the last failure', () => {
    const out = patchOf(rule({ last_error: 'x' }), draftOf(rule(), TODAY), ['me', 'a'], L, TODAY, name)
    expect('patch' in out && [out.patch.splits, out.patch.last_error]).toEqual([undefined, null])
  })
})
