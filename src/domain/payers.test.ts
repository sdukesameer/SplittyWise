// With several payers there is no "everyone owes the payer" shortcut, so the
// engine nets each expense and resolves it into the fewest transfers. The
// critical property is that one payer still behaves exactly as before.
import { describe, it } from 'vitest'
import { expenseEdges, friendBalances, groupSummary, overallNet } from './balances'
import { pairLedger } from './history'
import { ledgerOf, same } from './test-helpers'

const ME = 'me', A = 'ali', B = 'bina'
const base = (extra: Record<string, unknown>) => ledgerOf(Object.assign({
  me: ME, friendIds: [A, B], people: { ali: {}, bina: {} },
  groups: {}, members: {}, settlements: [],
}, extra))

describe('payers', () => {
  it('one payer, no expense_payers rows (a pre-phase-12 expense), then with one', () => {
    const L = base({ expenses: [
      { id: 'e1', group_id: null, payer_id: ME, amount: '1200.00', description: 'Gas',
        emoji: '🔥', expense_date: '2026-08-01', created_at: 'x',
        expense_splits: [{ user_id: ME, amount: '400.00' },
                         { user_id: A, amount: '400.00' },
                         { user_id: B, amount: '400.00' }] },
    ] })
    const edges = expenseEdges(L.expenses[0])
    same(edges.length, 2, 'two edges, both to me')
    same(edges.every((e) => e.to === ME && e.amount === 40000), true, 'each owes me their share')
    const nets = friendBalances(L)
    same(nets[A].net, 40000, 'Ali owes ₹400')
    same(nets[B].net, 40000, 'Bina owes ₹400')
    same(overallNet(nets), 80000, 'my own share is not a debt')

    // one payer, with an expense_payers row: identical result
    L.expenses[0].expense_payers = [{ user_id: ME, amount: '1200.00' }]
    const nets2 = friendBalances(L)
    same([nets2[A].net, nets2[B].net], [40000, 40000], 'unchanged')
  })

  it('two payers on one expense', () => {
    // ₹900 split three ways at ₹300. I put in ₹600, Ali put in ₹300.
    // Nets: me +300, Ali 0, Bina -300. So only Bina owes, and she owes me.
    const L = base({ expenses: [
      { id: 'e2', group_id: null, payer_id: ME, amount: '900.00', description: 'Dinner',
        emoji: '🍽️', expense_date: '2026-08-02', created_at: 'x',
        expense_splits: [{ user_id: ME, amount: '300.00' },
                         { user_id: A, amount: '300.00' },
                         { user_id: B, amount: '300.00' }],
        expense_payers: [{ user_id: ME, amount: '600.00' },
                         { user_id: A, amount: '300.00' }] },
    ] })
    const edges = expenseEdges(L.expenses[0])
    same(edges.length, 1, 'one transfer only')
    same(edges[0], { from: B, to: ME, amount: 30000 }, 'Bina pays me ₹300')
    const nets = friendBalances(L)
    same(nets[A].net, 0, 'Ali is square — he paid his own share')
    same(nets[B].net, 30000, 'Bina owes me ₹300')
  })

  it('a payer who paid more than their share is owed by me', () => {
    // ₹600 split two ways at ₹300. Ali paid all ₹600. I owe Ali ₹300.
    const L = base({ expenses: [
      { id: 'e3', group_id: null, payer_id: A, amount: '600.00', description: 'Cab',
        emoji: '🛺', expense_date: '2026-08-03', created_at: 'x',
        expense_splits: [{ user_id: ME, amount: '300.00' }, { user_id: A, amount: '300.00' }],
        expense_payers: [{ user_id: A, amount: '600.00' }] },
    ] })
    same(friendBalances(L)[A].net, -30000, 'I owe Ali ₹300')
  })

  it('three payers, awkward amounts; group totals also read the paid map', () => {
    // ₹1000 split three ways: 333.34 / 333.33 / 333.33
    // Paid: me 500, Ali 400, Bina 100.
    // Nets: me +166.66, Ali +66.67, Bina -233.33
    const L = base({ expenses: [
      { id: 'e4', group_id: null, payer_id: ME, amount: '1000.00', description: 'Trip',
        emoji: '🧳', expense_date: '2026-08-04', created_at: 'x',
        expense_splits: [{ user_id: ME, amount: '333.34' },
                         { user_id: A, amount: '333.33' },
                         { user_id: B, amount: '333.33' }],
        expense_payers: [{ user_id: ME, amount: '500.00' },
                         { user_id: A, amount: '400.00' },
                         { user_id: B, amount: '100.00' }] },
    ] })
    const edges = expenseEdges(L.expenses[0])
    same(edges.reduce((t, e) => t + e.amount, 0), 23333, 'edges clear exactly the debt')
    same(edges.every((e) => e.amount > 0), true, 'every edge is positive')
    const nets = friendBalances(L)
    same(nets[A].net + nets[B].net, 16666, 'nets are consistent with the paid/owed maths')

    // group totals also read the paid map
    L.groups = { g: { id: 'g', name: 'Trip' } as never }
    L.members = { g: [ME, A, B] }
    L.expenses[0].group_id = 'g'
    const g = groupSummary(L, 'g')
    same([g.paid[ME], g.paid[A], g.paid[B]], [50000, 40000, 10000], 'paid per member')
    same([g.owed[ME], g.owed[A], g.owed[B]], [33334, 33333, 33333], 'owed per member')
    same(Object.keys(g.nets).reduce((s, k) => s + g.nets[k], 0), 0, 'nets still sum to zero')
    same(g.total, 100000, 'group total is the expense, not the sum of payments')

    // one friend's ledger shows only what moved between us
    same(pairLedger(L, A).length <= 1, true, 'appears only if an edge exists between us')
  })
})
