import { describe, expect, it } from 'vitest'
import { friendBalances, groupMemberNets } from './balances'
import { pairLedger, undoableSettlement } from './history'
import { assumeConfirmed, groupPaybacks, paidTo, waitingPayments } from './payments'
import { applySync, rowsCheck, type SyncResponse } from './sync'
import { ex, ledgerOf, st } from './test-helpers'

const pay = (id: string, over: object = {}) =>
  st({ id, group_id: 'flat', from_user: 'ravi', to_user: 'me', amount: '100.00', note: null, settled_on: '2026-12-01', created_by: 'ravi', created_at: '2026-12-01T10:00:00Z', confirmed_at: '2026-12-01T10:00:00Z', ...over })
const rent = ex({ id: 'e', group_id: 'flat', payer_id: 'me', amount: '600.00', expense_date: '2026-11-30', created_at: '2026-11-30', expense_splits: [{ user_id: 'me', amount: '300' }, { user_id: 'ravi', amount: '300' }], expense_payers: [] })

describe('a payment counts once the receiver confirms it', () => {
  const L = ledgerOf({ me: 'me', expenses: [rent], settlements: [pay('a', { confirmed_at: null })] })
  it('moves no balance while it waits', () => {
    expect(friendBalances(L).ravi.net).toBe(30000)
    expect(groupMemberNets(L, 'flat').nets).toEqual({ me: 30000, ravi: -30000 })
    expect(undoableSettlement(L)).toBeNull()
    expect(paidTo(L, 'ravi', 'me').count).toBe(0)
  })
  it('but is not asked for again', () => {
    expect(friendBalances(assumeConfirmed(L)).ravi.net).toBe(20000)
  })
  it('counts when saved before confirmation existed', () => {
    expect(friendBalances({ ...L, settlements: [pay('a', { confirmed_at: undefined })] }).ravi.net).toBe(20000)
  })
})

describe('who paid how much, for which group', () => {
  const L = ledgerOf({
    me: 'me',
    settlements: [
      pay('a'),
      pay('b', { group_id: 'goa', amount: '50.00' }),
      pay('c', { created_at: '2026-12-02T10:00:00Z' }),
      pay('d', { from_user: 'me', to_user: 'ravi', amount: '7.00', group_id: null }),
      pay('w', { created_at: '2026-12-03', confirmed_at: null }),
    ],
  })
  it('adds up per person and per group', () => {
    expect(paidTo(L, 'ravi', 'me')).toEqual({ total: 25000, count: 3, byGroup: [{ groupId: 'flat', paise: 20000, count: 2 }, { groupId: 'goa', paise: 5000, count: 1 }] })
    expect(groupPaybacks(L, 'flat')).toEqual([{ from: 'ravi', to: 'me', paise: 20000, count: 2 }])
  })
  it('shows payments recorded together as one line with its parts', () => {
    const together = pairLedger(L, 'ravi').find((x) => x.id === 'a')
    expect(together).toMatchObject({ delta: -15000, parts: [{ groupId: 'flat', paise: 10000 }, { groupId: 'goa', paise: 5000 }] })
  })
  it('scopes what is waiting', () => {
    expect(waitingPayments(L, { friendId: 'ravi' }).length).toBe(1)
    expect(waitingPayments(L, { groupId: 'goa' }).length).toBe(0)
    expect(waitingPayments(L, { groupId: 'flat' }).length).toBe(1)
  })
})

describe('syncing only what changed', () => {
  const e = (n: number, v: number, over: object = {}) => ({ ...rent, id: `0000000${n}-0000-4000-8000-000000000000`, v, ...over }) as SyncResponse['expenses'][number]
  const answer = (expenses: SyncResponse['expenses'], live: SyncResponse['expenses'], full = false): SyncResponse => ({ at: 'T2', full, expenses, settlements: [], check: { expenses: rowsCheck(live), settlements: [0, 0] } })
  const base = { expenses: [e(1, 10), e(2, 10)], settlements: [], syncedAt: 'T1' }

  it('adds, replaces and drops rows', () => {
    const live = [e(1, 20, { amount: '5.00' }), e(3, 20)]
    const out = applySync(base, answer([...live, e(2, 20, { deleted_at: 'x' })], live))
    expect(out?.expenses.map((x) => [x.id[7], x.amount]).sort()).toEqual([['1', '5.00'], ['3', '600.00']])
    expect(out?.syncedAt).toBe('T2')
  })
  it('refuses a copy that is missing a row, or holds one too many', () => {
    expect(applySync(base, answer([], [e(1, 10), e(2, 10), e(3, 10)]))).toBeNull()
    expect(applySync(base, answer([], [e(1, 10)]))).toBeNull()
  })
  it('refuses a stale version of a row', () => {
    expect(applySync(base, answer([], [e(1, 10), e(2, 11)]))).toBeNull()
  })
  it('a full answer ignores the old copy', () => {
    expect(applySync(base, answer([e(3, 5)], [e(3, 5)], true))?.expenses.length).toBe(1)
  })
})
