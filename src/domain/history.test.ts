// Folding away settled history is easy to get subtly wrong: fold one entry
// too many and the balance on screen stops matching the entries shown.
import { describe, it } from 'vitest'
import { sharedGroups } from './balances'
import { settledCutoff } from './history'
import { buildCsv, monthsWithSpending, periodTotals, spendByCategory, spendByMonth } from './insights'
import { ledgerOf, same } from './test-helpers'

type Item = { delta: number; clearsBalance?: boolean }

describe('folding away settled history (items are newest-first)', () => {
  it('only the unsettled tail', () => {
    // Oldest to newest: +500, -500 (square), +300.
    // Only the newest entry is live; the first two are finished business.
    const items: Item[] = [{ delta: 30000 }, { delta: -50000 }, { delta: 50000 }]
    same(settledCutoff(items), 1, 'shows only the unsettled tail')
    same(items.map((i) => i.clearsBalance), [false, true, false], 'marks the entry that squared it')
  })

  it('everything settled', () => {
    const items: Item[] = [{ delta: -50000 }, { delta: 50000 }]
    same(settledCutoff(items), 0, 'nothing to show')
  })

  it('never settled', () => {
    const items: Item[] = [{ delta: 20000 }, { delta: 30000 }]
    same(settledCutoff(items), 2, 'shows everything')
    same(items.some((i) => i.clearsBalance), false, 'nothing marked')
  })

  it('squared more than once: only the last point counts', () => {
    // +100, -100 (square), +200, -200 (square), +50
    const items: Item[] = [{ delta: 5000 }, { delta: -20000 }, { delta: 20000 },
      { delta: -10000 }, { delta: 10000 }]
    same(settledCutoff(items), 1, 'folds both earlier settlements')
    same(items.filter((i) => i.clearsBalance).length, 2, 'both squaring points marked')
  })

  it('the shown entries must sum to the live balance', () => {
    let bad: unknown = null
    for (let trial = 0; trial < 300 && !bad; trial++) {
      const n = 1 + (trial % 9)
      const seq: Item[] = []
      for (let i = 0; i < n; i++) {
        seq.push({ delta: (((trial * 37 + i * 13) % 21) - 10) * 100 })
      }
      const total = seq.reduce((t, x) => t + x.delta, 0)
      const show = settledCutoff(seq)
      const shown = seq.slice(0, show).reduce((t, x) => t + x.delta, 0)
      if (shown !== total) bad = { seq: seq.map((x) => x.delta), show, shown, total }
    }
    same(bad, null, 'folded entries always net to zero')
  })
})

describe('shared groups, and scoped totals', () => {
  const ME = 'me', A = 'ali', B = 'bina'
  const L = ledgerOf({
    me: ME, friendIds: [A, B],
    people: { ali: { id: A, full_name: 'Ali' }, bina: { id: B, full_name: 'Bina' } },
    groups: { g1: { id: 'g1', name: 'Flat', emoji: '🏠' },
              g2: { id: 'g2', name: 'Trip', emoji: '🧳' } },
    members: { g1: [ME, A], g2: [ME, B] },
    expenses: [
      { id: 'x1', group_id: 'g1', payer_id: ME, amount: '1000.00', description: 'Rent',
        emoji: '🏠', category: 'Home & bills', notes: null,
        expense_date: '2026-08-10', created_at: 'a',
        expense_splits: [{ user_id: ME, amount: '500.00' }, { user_id: A, amount: '500.00' }] },
      { id: 'x2', group_id: 'g2', payer_id: B, amount: '600.00', description: 'Hotel',
        emoji: '🏨', category: 'Travel', notes: null,
        expense_date: '2026-09-02', created_at: 'b',
        expense_splits: [{ user_id: ME, amount: '300.00' }, { user_id: B, amount: '300.00' }] },
    ],
    settlements: [],
  })

  it('shared groups', () => {
    same(sharedGroups(L, A).map((x) => x.id), ['g1'], 'groups shared with Ali')
    same(sharedGroups(L, B).map((x) => x.id), ['g2'], 'groups shared with Bina')
    same(sharedGroups(L, A)[0].net, 50000, 'Ali owes me ₹500 in the flat')
  })

  it('period totals and the percentage', () => {
    let t = periodTotals(L, {})
    same([t.total, t.mine], [160000, 80000], 'all time: ₹1600 spent, ₹800 mine')
    same(t.pct, 50, 'my percentage')
    same(t.count, 2, 'expense count')

    t = periodTotals(L, { groupId: 'g1' })
    same([t.total, t.mine, t.pct], [100000, 50000, 50], 'one group only')

    t = periodTotals(L, { month: '2026-09' })
    same([t.total, t.mine], [60000, 30000], 'one month only')

    t = periodTotals(L, { withFriend: A })
    same(t.total, 100000, 'only what Ali and I share')
    t = periodTotals(L, { withFriend: B })
    same(t.total, 60000, 'only what Bina and I share')

    same(monthsWithSpending(L, {}), ['2026-09', '2026-08'], 'months with spending, newest first')
    same(monthsWithSpending(L, { groupId: 'g2' }), ['2026-09'], 'months within one group')
  })

  it('category charts respect the same scope', () => {
    same(spendByCategory(L, { withFriend: A }), [{ label: 'Home & bills', paise: 50000 }], 'scoped to a friend')
    same(spendByCategory(L, { month: '2026-09' }), [{ label: 'Travel', paise: 30000 }], 'scoped to a month')
  })

  it('monthly bars ignore the month filter, being the navigator', () => {
    const bars = spendByMonth(L, { month: '2026-09', months: 6 })
    same(bars.length, 6, 'six buckets regardless')
  })

  it('export honours the scope', () => {
    const all = buildCsv(L, {}).trim().split('\r\n')
    const one = buildCsv(L, { groupId: 'g1' }).trim().split('\r\n')
    same(all.length, 3, 'everything: header + 2')
    same(one.length, 2, 'one group: header + 1')
    same(one[1].indexOf('Rent') > -1, true, 'the right row')
  })
})
