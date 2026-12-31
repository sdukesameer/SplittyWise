import { describe, expect, it } from 'vitest'
import type { Bill, Expense, Ledger } from '@/domain/types'
import type { ExpenseTemplate } from '@/domain/templates'
import { asPercent, blankForm, fromBill, fromExpense, splitOf, toArgs, withFigure, withFriends, withGroup, withMode, withPayers, withPreset, withSuggestion, withTemplate } from './form'

const expense = (over: Partial<Expense>): Expense => ({
  id: 'e1', group_id: null, payer_id: 'me', amount: '90.00', description: 'Dinner', emoji: '🍕', category: 'Food', split_mode: 'equal',
  expense_date: '2026-12-01', notes: null, created_by: 'me', created_at: '2026-12-01T10:00:00Z',
  expense_splits: [{ user_id: 'me', amount: '45.00' }, { user_id: 'a', amount: '45.00' }], ...over,
})
const L = {
  me: 'me', people: {}, friendIds: ['a', 'b'], groups: { g: { id: 'g', name: 'Flat', rounding: 'paise' } }, members: { g: ['me', 'a', 'b'] },
  memberRows: [{ group_id: 'g', user_id: 'me', role: 'owner', default_split_mode: 'percent' }],
  expenses: [], settlements: [], categories: [], nicknames: {}, presets: [],
} as unknown as Ledger
const start = () => ({ ...withFriends(blankForm('me', '2026-12-22'), L, ['a', 'b']), description: 'Tea', amountPaise: 9000, amountText: '90.00' })
const template: ExpenseTemplate = { description: 'Rent', amountPaise: 500000, emoji: '🏠', category: null, groupId: 'g', splitMode: 'equal', people: ['me', 'a', 'gone'], times: 3 }

describe('choosing who', () => {
  it('opens a group on my own usual split', () => {
    const f = withGroup(blankForm('me', '2026-12-22'), L, 'g')
    expect(f.mode).toBe('percent')
    expect(f.people).toEqual(['me', 'a', 'b'])
  })
  it('puts the payer back to me when the payer is no longer involved', () => {
    expect(withFriends({ ...start(), payerId: 'a' }, L, ['b']).payerId).toBe('me')
  })
})

describe('a waiting bill', () => {
  const bill = (over: Partial<Bill> = {}): Bill => ({
    id: 'bill', rule_id: 'r', group_id: 'g', payer_id: 'a', amount: null, description: 'Electricity', emoji: '💡', category: 'Bills', split_mode: 'equal',
    splits: [{ user_id: 'me', amount: '0' }, { user_id: 'a', amount: '0' }], notes: null, due_on: '2026-12-02', ask: ['me'], created_by: 'a', ...over,
  })
  it('opens with everything but the amount', () => {
    const f = fromBill(bill(), L)
    expect([f.bill, f.date, f.payerId, f.groupId, f.amountPaise]).toEqual(['bill', '2026-12-02', 'a', 'g', 0])
    expect(splitOf({ ...f, amountPaise: 9000 }, L).byUser).toMatchObject({ me: 4500, a: 4500 })
    expect(splitOf({ ...f, amountPaise: 9000 }, L).byUser.b ?? 0).toBe(0)
  })
  it('keeps uneven proportions at the new amount', () => {
    const f = fromBill(bill({ amount: '300.00', split_mode: 'exact', splits: [{ user_id: 'me', amount: '100.00' }, { user_id: 'a', amount: '200.00' }] }), L)
    const { byUser, valid } = splitOf({ ...f, amountPaise: 60000 }, L)
    expect(valid).toBe(true)
    expect(Math.abs(byUser.me - 20000)).toBeLessThan(10)
    expect(byUser.me + byUser.a).toBe(60000)
  })
  it('leaves out somebody who has left, the payer included', () => {
    const f = fromBill(bill({ payer_id: 'gone', splits: [{ user_id: 'me', amount: '0' }, { user_id: 'gone', amount: '0' }] }), L)
    expect(f.payerId).toBe('me')
    expect(f.people).not.toContain('gone')
  })
})

describe('switching how it is split', () => {
  it('carries the shares into exact amounts', () => {
    expect(withMode(start(), L, 'exact').exact).toEqual({ me: 3000, a: 3000, b: 3000 })
  })
  it('starts shares at one each', () => {
    expect(withMode(start(), L, 'shares').shares).toEqual({ me: 1, a: 1, b: 1 })
  })
})

describe('filling in the last blank', () => {
  const blank = { ...start(), mode: 'exact' as const }
  it('works out the one figure left', () => {
    const f = withFigure(withFigure(blank, 'me', 2000, false), 'a', 3000, false)
    expect(f.exact.b).toBe(4000)
    expect(f.autofilled).toBe('b')
  })
  it('moves the filled one as the others change, and lets go once it is typed in', () => {
    let f = withFigure(withFigure(blank, 'me', 2000, false), 'a', 3000, false)
    f = withFigure(f, 'a', 1000, false)
    expect(f.exact.b).toBe(6000)
    f = withFigure(f, 'b', 5000, false)
    expect(f.autofilled).toBe(null)
    expect(f.exact).toEqual({ me: 2000, a: 1000, b: 5000 })
    // Emptying a field to retype it must not fill it straight back in.
    f = withFigure(f, 'b', 0, true)
    expect(f.exact.b).toBe(undefined)
  })
  it('counts percentages to a hundred', () => {
    const f = withFigure(withFigure({ ...start(), mode: 'percent' }, 'me', 50, false), 'a', 20, false)
    expect(f.percent.b).toBe(30)
  })
})

describe('past expenses', () => {
  it('a template replaces everything and drops whoever has gone', () => {
    const f = withTemplate(start(), L, template)
    expect([f.description, f.amountPaise, f.groupId, f.people]).toEqual(['Rent', 500000, 'g', ['me', 'a']])
  })
  it('a suggestion fills only what is empty', () => {
    const f = withSuggestion({ ...start(), emojiManual: true, emoji: '☕' }, L, template)
    expect([f.amountPaise, f.emoji, f.groupId]).toEqual([9000, '☕', null])
    const g = withSuggestion(blankForm('me', '2026-12-22'), L, template)
    expect([g.amountPaise, g.emoji, g.groupId]).toEqual([500000, '🏠', 'g'])
  })
  it('a group since left leaves the form alone', () => {
    expect(withTemplate(start(), L, { ...template, groupId: 'old' }).people).toEqual(['me', 'a', 'b'])
  })
  it('a saved split never brings back somebody who left', () => {
    const f = withPreset(start(), { id: 'p', user_id: 'me', group_id: null, name: 'x', mode: 'shares', config: { shares: { me: 2, gone: 1 } } })
    expect(f.shares).toEqual({ me: 2 })
  })
})

describe('editing', () => {
  it('keeps somebody left off left off', () => {
    const f = fromExpense(expense({ payer_id: 'b' }), 'me')
    expect(f.included).toEqual({ me: true, b: false, a: true })
    expect(splitOf(f, L).byUser.b ?? 0).toBe(0)
  })
  it('opens shares and adjustments as the amounts they came to', () => {
    expect(fromExpense(expense({ split_mode: 'shares' }), 'me').mode).toBe('exact')
  })
  it('sends no items unless they were touched', () => {
    const sent = toArgs(fromExpense(expense({}), 'me'), L)
    expect('args' in sent && 'p_items' in sent.args).toBe(false)
    expect('args' in sent && sent.args.p_expense_id).toBe('e1')
  })
})

describe('percentages', () => {
  it('three equal shares come to exactly 100, and can be saved', () => {
    const f = withMode(start(), L, 'percent')
    expect(f.percent).toEqual({ me: 33.34, a: 33.33, b: 33.33 })
    expect('args' in toArgs(f, L)).toBe(true)
  })
  it('gives the odd hundredth to the largest share', () => {
    expect(asPercent({ me: 100, a: 100, b: 400 }, 600)).toEqual({ me: 16.67, a: 16.67, b: 66.66 })
  })
  it('leaves shares that do not cover the total as they are', () => {
    expect(asPercent({ me: 100, a: 0 }, 400)).toEqual({ me: 25, a: 0 })
    expect(asPercent({}, 400)).toEqual({})
  })
})

describe('changing how it is split', () => {
  it('does not charge somebody who was just unticked', () => {
    const saved = fromExpense(expense({ split_mode: 'equal' }), 'me')
    const off = { ...saved, included: { ...saved.included, a: false } }
    for (const mode of ['percent', 'shares'] as const) expect(splitOf(withMode(off, L, mode), L).byUser.a ?? 0).toBe(0)
  })
  it('brings back what was typed while the same people are in', () => {
    const typed = { ...withMode(start(), L, 'percent'), percent: { me: 50, a: 30, b: 20 } }
    expect(withMode(withMode(typed, L, 'equal'), L, 'percent').percent).toEqual({ me: 50, a: 30, b: 20 })
  })
})

describe('saving', () => {
  it('sends a plain expense the simple way', () => {
    const sent = toArgs(start(), L)
    if (!('args' in sent)) throw new Error(sent.problem)
    expect(sent.args).toMatchObject({ p_amount: '90.00', p_payers: null, p_group_id: null, p_split_mode: 'equal' })
    expect(sent.args.p_splits).toHaveLength(3)
  })
  it('says what is missing', () => {
    expect(toArgs({ ...start(), description: ' ' }, L)).toEqual({ problem: 'Add a short description.' })
    expect(toArgs({ ...start(), amountPaise: 0 }, L)).toEqual({ problem: 'Enter an amount greater than zero.' })
  })
  it('refuses payments that do not add up', () => {
    expect('problem' in toArgs({ ...start(), payers: { me: 1000, a: 2000 } }, L)).toBe(true)
  })
  it('one payer after all is stored as one payer, and the largest leads', () => {
    expect(withPayers(start(), { a: 9000, b: 0 })).toMatchObject({ payers: null, payerId: 'a' })
    expect(withPayers(start(), { a: 3000, b: 6000 }).payerId).toBe('b')
  })
  it('leaves off anybody on nothing', () => {
    const sent = toArgs({ ...start(), included: { b: false } }, L)
    expect('args' in sent && sent.args.p_splits.map((s) => s.user_id)).toEqual(['me', 'a'])
  })
})
