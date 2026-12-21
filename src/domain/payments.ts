// ---------------------------------------------------------------------------
//  Payments: which ones count, and who has paid whom in which group
//
//  A payment counts once the person who received the money says so. Until
//  then it is shown as waiting and moves no balance.
// ---------------------------------------------------------------------------

import { toPaise } from './money'
import type { Ledger, Paise, Settlement, Uuid } from './types'

/** Undefined means a copy saved before confirmation existed: those all count. */
export const isWaiting = (s: Pick<Settlement, 'confirmed_at'>): boolean => s.confirmed_at === null

/** The ledger as it will be once everyone confirms, so nobody is asked to pay twice. */
export function assumeConfirmed<T extends Pick<Ledger, 'settlements'>>(L: T): T {
  if (!L.settlements.some(isWaiting)) return L
  return { ...L, settlements: L.settlements.map((s) => (isWaiting(s) ? { ...s, confirmed_at: s.created_at } : s)) }
}

/** Payments recorded together: settling everything writes one for each group. */
export interface PaymentBatch {
  key: string
  from: Uuid
  to: Uuid
  total: Paise
  rows: Settlement[]
}

export function batchPayments(rows: Settlement[]): PaymentBatch[] {
  const out = new Map<string, PaymentBatch>()
  for (const s of rows) {
    // One insert shares one created_at, to the microsecond.
    const key = [s.created_at || s.id, s.from_user, s.to_user].join('|')
    const b = out.get(key) ?? { key, from: s.from_user, to: s.to_user, total: 0, rows: [] }
    b.total += toPaise(s.amount)
    b.rows.push(s)
    out.set(key, b)
  }
  return [...out.values()]
}

/** Payments nobody has confirmed yet, in one scope. groupId absent means any group. */
export function waitingPayments(L: Pick<Ledger, 'me' | 'settlements'>, scope: { friendId?: Uuid; groupId?: Uuid | null } = {}): PaymentBatch[] {
  return batchPayments(
    L.settlements.filter((s) => {
      if (!isWaiting(s)) return false
      const mine = s.from_user === L.me || s.to_user === L.me
      if (scope.friendId) return mine && (s.from_user === scope.friendId || s.to_user === scope.friendId)
      if ('groupId' in scope) return (s.group_id ?? null) === (scope.groupId ?? null)
      return mine
    }),
  )
}

export interface PaidTotal {
  total: Paise
  count: number
  byGroup: { groupId: Uuid | null; paise: Paise; count: number }[]
}

/** Everything one person has paid another so far, group by group. */
export function paidTo(L: Pick<Ledger, 'settlements'>, from: Uuid, to: Uuid): PaidTotal {
  const groups = new Map<Uuid | null, { groupId: Uuid | null; paise: Paise; count: number }>()
  let total = 0
  let count = 0
  for (const s of L.settlements) {
    if (isWaiting(s) || s.from_user !== from || s.to_user !== to) continue
    const gid = s.group_id ?? null
    const g = groups.get(gid) ?? { groupId: gid, paise: 0, count: 0 }
    const paise = toPaise(s.amount)
    g.paise += paise
    g.count++
    total += paise
    count++
    groups.set(gid, g)
  }
  return { total, count, byGroup: [...groups.values()].sort((a, b) => b.paise - a.paise) }
}

/** Who has paid whom inside one group, biggest first. */
export function groupPaybacks(L: Pick<Ledger, 'settlements'>, groupId: Uuid | null): { from: Uuid; to: Uuid; paise: Paise; count: number }[] {
  const pairs = new Map<string, { from: Uuid; to: Uuid; paise: Paise; count: number }>()
  for (const s of L.settlements) {
    if (isWaiting(s) || (s.group_id ?? null) !== groupId) continue
    const key = s.from_user + '|' + s.to_user
    const p = pairs.get(key) ?? { from: s.from_user, to: s.to_user, paise: 0, count: 0 }
    p.paise += toPaise(s.amount)
    p.count++
    pairs.set(key, p)
  }
  return [...pairs.values()].sort((a, b) => b.paise - a.paise)
}
