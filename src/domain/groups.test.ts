import { describe, it } from 'vitest'
import { groupStrangers, groupSummary, simplifyDebts } from './balances'
import { ledgerOf, same, st } from './test-helpers'
import type { Ledger } from './types'

const ME = 'me', A = 'ali', B = 'bina', C = 'chetan'
const G = 'flat'

const L = ledgerOf({
  me: ME,
  friendIds: [A, B, C],
  people: {},
  groups: { [G]: { id: G, name: 'Flatmates' } },
  members: { [G]: [ME, A, B, C] },
  expenses: [
    // I paid 1200, split four ways at 300 each.
    { id:'x1', group_id:G, payer_id:ME, amount:'1200.00', description:'Gas', emoji:'🔥',
      expense_date:'2026-08-01', created_at:'2026-08-01T00:00:00Z',
      expense_splits:[{user_id:ME,amount:'300.00'},{user_id:A,amount:'300.00'},
                      {user_id:B,amount:'300.00'},{user_id:C,amount:'300.00'}] },
    // Ali paid 800, split four ways at 200 each.
    { id:'x2', group_id:G, payer_id:A, amount:'800.00', description:'Water', emoji:'🚰',
      expense_date:'2026-08-02', created_at:'2026-08-02T00:00:00Z',
      expense_splits:[{user_id:ME,amount:'200.00'},{user_id:A,amount:'200.00'},
                      {user_id:B,amount:'200.00'},{user_id:C,amount:'200.00'}] },
  ],
  settlements: [],
})

const sum = (o: Record<string, number>) => Object.keys(o).reduce((s, k) => s + o[k], 0)

describe('groups', () => {
  const g = groupSummary(L, G)

  it('member nets inside the group', () => {
    // I paid 1200, consumed 500 -> owed 700. Ali paid 800, consumed 500 -> owed 300.
    // Bina and Chetan paid nothing, consumed 500 each -> owe 500 each.
    same(g.nets[ME], 70000, 'my net (+700)')
    same(g.nets[A], 30000, 'Ali net (+300)')
    same(g.nets[B], -50000, 'Bina net (-500)')
    same(g.nets[C], -50000, 'Chetan net (-500)')
    same(sum(g.nets), 0, 'nets sum to zero')
    same(g.total, 200000, 'group total')
  })

  it('who paid most vs who consumed most', () => {
    same(g.paid[ME], 120000, 'I paid the most')
    same([g.owed[ME], g.owed[A], g.owed[B], g.owed[C]], [50000, 50000, 50000, 50000], 'everyone consumed 500')
  })

  it('debt simplification', () => {
    const t = simplifyDebts(g.nets)
    same(t.length <= 3, true, 'transfer count (n-1 or fewer)')
    same(t.every((x) => x.amount > 0), true, 'every transfer positive')
    // Applying the plan must zero every net.
    const after = Object.assign({}, g.nets)
    t.forEach((x) => { after[x.from] += x.amount; after[x.to] -= x.amount })
    same(Object.keys(after).every((k) => after[k] === 0), true, 'plan clears all balances')
    // 4 people all carrying balances: pairwise worst case is 6 transfers.
    same(t.length, 3, 'at most 3 transfers for 4 people')
  })

  it('a settlement moves the nets', () => {
    L.settlements.push(st({ id:'s1', group_id:G, from_user:B, to_user:ME,
      amount:'500.00', note:'', settled_on:'2026-08-03', created_at:'2026-08-03T00:00:00Z' }))
    const g2 = groupSummary(L, G)
    same(g2.nets[B], 0, 'Bina now settled')
    same(g2.nets[ME], 20000, 'my net drops to +200')
    same(sum(g2.nets), 0, 'still sums to zero')
  })

  it('edge cases', () => {
    same(simplifyDebts({}), [], 'empty group')
    same(simplifyDebts({ a: 0, b: 0 }), [], 'already settled')
    same(simplifyDebts({ a: 1, b: -1 }), [{ from: 'b', to: 'a', amount: 1 }], 'one paise')
    same(JSON.stringify(simplifyDebts({ z: -100, a: -100, m: 200 })) ===
      JSON.stringify(simplifyDebts({ a: -100, m: 200, z: -100 })), true, 'deterministic order')
  })

  // The group settings screen states this in so many words: "If you owe
  // Ali ₹5 and Ali owes Bea ₹5, you pay Bea ₹5 and Ali is out of it. Nobody
  // ends up better or worse off." A claim printed in the UI belongs under
  // test, or the copy and the engine can drift apart.
  it('the example the UI promises', () => {
    const nets: Record<string, number> = { me: -500, ali: 0, bea: 500 }
    const out = simplifyDebts(nets)
    same(out.length, 1, 'one payment, not two')
    same(out[0] && out[0].from + '->' + out[0].to + '@' + out[0].amount, 'me->bea@500', 'and it goes straight to Bea')

    const after = Object.assign({}, nets)
    out.forEach((t) => { after[t.from] += t.amount; after[t.to] -= t.amount })
    same(after, { me: 0, ali: 0, bea: 0 }, 'nobody ends up better or worse off')

    // Ali is owed nothing and owes nothing, so Ali must not be asked to move
    // money at all — that is the whole point of the shortcut.
    same(out.some((t) => t.from === 'ali' || t.to === 'ali'), false, 'Ali is not involved in any transfer')
  })

  // The whole point of the card in group settings: A and B are both in the
  // group, so A should be offered B — and only there.
  it('who in this group is not a friend yet', () => {
    const ledgerWith = (friendIds: string[], members: string[]): Ledger =>
      Object.assign({}, L, { friendIds, members: Object.assign({}, L.members, { [G]: members }) })

    same(groupStrangers(ledgerWith([A, B, C], [ME, A, B, C]), G), [], 'nobody to add when everyone is already a friend')
    same(groupStrangers(ledgerWith([A], [ME, A, B, C]), G), [B, C], 'the co-members who are not friends yet')
    same(groupStrangers(ledgerWith([], [ME, A]), G).indexOf(ME), -1, 'never yourself')
    same(groupStrangers(ledgerWith([], [ME]), G), [], 'a group of one offers nothing')

    // Only ever this group's members. Somebody in another group entirely must
    // not turn up here, or the card would be offering strangers.
    const two = Object.assign({}, L, { friendIds: [], members: { [G]: [ME, A], other: [ME, B] } })
    same(groupStrangers(two, G), [A], 'only people in the group asked about')
    same(groupStrangers(two, 'other'), [B], 'and the other group has its own answer')
    same(groupStrangers(two, 'nope'), [], 'a group that does not exist is empty, not an error')
  })
})
