// Typing an expense: what the description field suggests, and when adding
// one asks "Already added?" first. Both are pure functions of the ledger.
import { describe, it } from 'vitest'
import { findDuplicate, pastDescriptions } from './templates'
import { ex, same } from './test-helpers'

function exp(id: string, o: object) {
  return ex(Object.assign({
    id, group_id: null, payer_id: 'me', amount: '100.00', description: 'Thing',
    emoji: '🧾', category: null, split_mode: 'equal', expense_date: '2026-12-08',
    created_at: '2026-12-08T10:00:00Z', created_by: 'me',
    expense_splits: [{ user_id: 'me', amount: '50.00' }, { user_id: 'asha', amount: '50.00' }],
  }, o))
}

const L = { me: 'me', expenses: [
  exp('1', { description: 'Swiggy', amount: '450.00', emoji: '🍔', expense_date: '2026-12-01' }),
  exp('2', { description: 'swiggy ', amount: '520.00', emoji: '🍔', expense_date: '2026-12-05' }),
  exp('3', { description: 'Rent December', amount: '45000.00', group_id: 'flat',
             expense_date: '2026-12-01', created_by: 'ravi', emoji: '🏠', split_mode: 'exact' }),
  exp('4', { description: 'Wifi', amount: '999.00', expense_date: '2026-11-01' }),
  exp('5', { description: '   ', amount: '10.00' }),
] }

describe('what the description field suggests', () => {
  it('pastDescriptions', () => {
    const past = pastDescriptions(L, 10)
    same(past.map((t) => t.description), ['swiggy', 'Rent December', 'Wifi'],
      'one entry per description, case and spaces ignored, most used first')
    same([past[0].amountPaise, past[0].emoji, past[0].times], [52000, '🍔', 2],
      'carrying the latest one’s amount and icon')
    same([past[1].groupId, past[1].splitMode], ['flat', 'exact'],
      'somebody else’s entry counts, with its group and split')
    same(past[2].people, ['me', 'asha'], 'and the people on it')
    same(pastDescriptions(L, 1).length, 1, 'limited')
    same(pastDescriptions(null), [], 'no ledger, no suggestions')
  })
})

describe('"Already added?"', () => {
  it('findDuplicate', () => {
    const base = { amountPaise: 45000, date: '2026-12-01', groupId: null, people: ['asha', 'me'] }
    same(findDuplicate(L, base)?.id, '1', 'same amount, day and people is a duplicate')
    same(findDuplicate(L, Object.assign({}, base, { description: 'Dinner' }))?.id, '1',
      'whatever it was called')
    same(findDuplicate(L, Object.assign({}, base, { date: '2026-12-02' })), null, 'another day is not')
    same(findDuplicate(L, Object.assign({}, base, { amountPaise: 45001 })), null, 'another amount is not')
    same(findDuplicate(L, Object.assign({}, base, { people: ['me', 'ravi'] })), null, 'other people are not')
    same(findDuplicate(L, Object.assign({}, base, { people: ['me', 'asha', 'ravi'] })), null,
      'nor the same people plus one more')
    same(findDuplicate(L, { amountPaise: 4500000, date: '2026-12-01', groupId: 'flat', people: ['me'] })?.id,
      '3', 'in a group, the group is what must match')
    same(findDuplicate(L, { amountPaise: 4500000, date: '2026-12-01', groupId: null, people: ['me', 'asha'] }), null,
      'the same amount outside that group is not it')
    same(findDuplicate(L, Object.assign({}, base, { exceptId: '1' })), null,
      'the expense being edited is never its own duplicate')
    same(findDuplicate({ expenses: [exp('9', {
      payer_id: 'ravi', expense_payers: [{ user_id: 'ravi', amount: '100.00' }],
      expense_splits: [{ user_id: 'me', amount: '100.00' }] })] },
    { amountPaise: 10000, date: '2026-12-08', groupId: null, people: ['me', 'ravi'] })?.id, '9',
      'a payer who is not in the split still counts as on it')
    same(findDuplicate(L, Object.assign({}, base, { amountPaise: 0 })), null,
      'nothing to compare against an empty amount')
  })
})
