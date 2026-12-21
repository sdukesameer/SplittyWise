import { describe, it } from 'vitest'
import { frequentExpenses } from './templates'
import { ex, ledgerOf, same } from './test-helpers'

const ME = 'me', A = 'ali'
function exp(o: object) {
  return ex(
    Object.assign(
      {
        group_id: null, payer_id: ME, amount: '100.00', description: 'x', emoji: '🧾',
        category: 'general', split_mode: 'equal', created_by: ME,
        expense_date: '2026-08-01', created_at: 'a',
        expense_splits: [{ user_id: ME, amount: '50.00' }, { user_id: A, amount: '50.00' }],
      },
      o,
    ),
  )
}

const L = ledgerOf({
  me: ME, friendIds: [A], people: { ali: {} }, groups: {}, members: {},
  settlements: [],
  expenses: [
    exp({ id: '1', description: 'Morning chai', amount: '40.00', emoji: '☕', expense_date: '2026-08-01' }),
    exp({ id: '2', description: 'morning chai', amount: '40.00', emoji: '☕', expense_date: '2026-08-05' }),
    exp({ id: '3', description: 'Morning Chai', amount: '60.00', emoji: '☕', expense_date: '2026-08-20' }),
    exp({ id: '4', description: 'Groceries', amount: '900.00', emoji: '🛒', expense_date: '2026-08-10' }),
    exp({ id: '5', description: 'Groceries', amount: '820.00', emoji: '🛒', expense_date: '2026-08-18' }),
    // Entered once: a one-off, not a habit.
    exp({ id: '6', description: 'Cinema tickets', amount: '600.00', emoji: '🎬' }),
    // Somebody else's habit is not mine.
    exp({ id: '7', description: 'Their rent', created_by: A, payer_id: A }),
    exp({ id: '8', description: 'Their rent', created_by: A, payer_id: A }),
    // Not yet synced, so not yet a data point.
    exp({ id: '9', description: 'Morning chai', pending: true }),
  ],
})

describe('frequentExpenses', () => {
  const t = frequentExpenses(L, 5)

  it('built from habit, most-used first', () => {
    same(t.map((x) => x.description), ['Morning Chai', 'Groceries'], 'two templates')
    same(t[0].times, 3, 'counted case-insensitively')
    same(t[1].times, 2, 'groceries counted twice')
  })

  it('each carries the shape of the LAST time', () => {
    same(t[0].amountPaise, 6000, 'latest chai amount, not the first')
    same(t[1].amountPaise, 82000, 'latest groceries amount')
    same([t[0].emoji, t[1].emoji], ['☕', '🛒'], 'emoji carried')
    same(t[0].people.sort(), [A, ME].sort(), 'people carried')
  })

  it('what is deliberately left out', () => {
    same(t.some((x) => x.description === 'Cinema tickets'), false, 'a one-off is not a template')
    same(t.some((x) => x.description === 'Their rent'), false, "someone else's habit is not mine")
    same(t[0].times !== 4, true, 'an unsynced entry does not count yet')
  })

  it('limits and empty states', () => {
    same(frequentExpenses(L, 1).length, 1, 'limit respected')
    same(frequentExpenses(Object.assign({}, L, { expenses: [] }), 5), [], 'nothing entered yet')
    same(frequentExpenses(null, 5), [], 'no ledger at all')
  })
})
