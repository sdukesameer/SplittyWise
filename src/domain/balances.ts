// ---------------------------------------------------------------------------
//  The balance engine
//
//  Balances are never stored. They are derived from expenses minus
//  settlements on every load, so a row can always be corrected without a
//  stored total drifting out of sync with the rows it summarises.
//
//  Every function here is pure over the Ledger it is given. The old app
//  memoised friendBalances/groupSummary against a global ledger; here the
//  caller memoises (useMemo on the ledger object) instead.
// ---------------------------------------------------------------------------

import { toPaise } from './money'
import { isWaiting } from './payments'
import type { Expense, Group, Ledger, Paise, Uuid } from './types'

/** One debt: `from` owes `to` this much. */
export interface Edge {
  from: Uuid
  to: Uuid
  amount: Paise
}

/** net > 0 → they owe me; net < 0 → I owe them. byGroup keys are group ids, or 'none'. */
export interface FriendNet {
  net: Paise
  byGroup: Record<string, Paise>
}

/** The byGroup key for expenses outside any group. */
export const NO_GROUP = 'none'

type ExpenseMoney = Pick<Expense, 'payer_id' | 'amount'> & {
  expense_splits?: Expense['expense_splits'] | null
  expense_payers?: Expense['expense_payers'] | null
}

/**
 * Who paid what on one expense. Written for every expense since phase 12,
 * but rows created before that have no expense_payers, so the primary
 * payer is treated as having covered the whole thing.
 */
export function paidMap(e: ExpenseMoney): Record<Uuid, Paise> {
  const paid: Record<Uuid, Paise> = {}
  const rows = e.expense_payers || []
  if (rows.length) {
    rows.forEach((r) => {
      paid[r.user_id] = (paid[r.user_id] || 0) + toPaise(r.amount)
    })
  } else {
    paid[e.payer_id] = toPaise(e.amount)
  }
  return paid
}

export function owedMap(e: ExpenseMoney): Record<Uuid, Paise> {
  const owed: Record<Uuid, Paise> = {}
  ;(e.expense_splits || []).forEach((r) => {
    owed[r.user_id] = (owed[r.user_id] || 0) + toPaise(r.amount)
  })
  return owed
}

/** Everyone an expense touches, payers first, without repeats. */
export function peopleOn(e: ExpenseMoney): Uuid[] {
  const ids = Object.keys(paidMap(e)).concat((e.expense_splits || []).map((s) => s.user_id))
  return ids.filter((id, i) => ids.indexOf(id) === i)
}

/**
 * Turn a set of member nets into the fewest payments that clear them all.
 * Repeatedly send the largest debtor's money to the largest creditor: with
 * n people carrying a balance this settles in at most n-1 transfers,
 * against up to n(n-1)/2 if everyone pays everyone individually.
 */
export function simplifyDebts(nets: Record<Uuid, Paise>): Edge[] {
  const creditors: { id: Uuid; amt: Paise }[] = []
  const debtors: { id: Uuid; amt: Paise }[] = []

  Object.keys(nets).forEach((id) => {
    const v = nets[id]
    if (v > 0) creditors.push({ id, amt: v })
    else if (v < 0) debtors.push({ id, amt: -v })
  })

  // Sort by size, then id, so the result is stable rather than depending
  // on object key order.
  const bySize = (a: { id: Uuid; amt: Paise }, b: { id: Uuid; amt: Paise }) =>
    b.amt - a.amt || (a.id < b.id ? -1 : 1)
  creditors.sort(bySize)
  debtors.sort(bySize)

  const transfers: Edge[] = []
  let i = 0
  let j = 0
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].amt, creditors[j].amt)
    if (pay > 0) {
      transfers.push({ from: debtors[i].id, to: creditors[j].id, amount: pay })
    }
    debtors[i].amt -= pay
    creditors[j].amt -= pay
    if (debtors[i].amt === 0) i++
    if (creditors[j].amt === 0) j++
  }
  return transfers
}

/**
 * The debts one expense creates, as pairwise edges.
 *
 * With a single payer this is trivially "everyone owes the payer their
 * share". With several payers there is no such shortcut: the only honest
 * answer is each person's net for that expense, resolved into the fewest
 * transfers. For one payer the two agree exactly, so this stays one code
 * path rather than a special case.
 */
export function expenseEdges(e: ExpenseMoney): Edge[] {
  const paid = paidMap(e)
  const owed = owedMap(e)

  const nets: Record<Uuid, Paise> = {}
  Object.keys(paid).forEach((id) => {
    nets[id] = 0
  })
  Object.keys(owed).forEach((id) => {
    nets[id] = 0
  })
  Object.keys(nets).forEach((id) => {
    nets[id] = (paid[id] || 0) - (owed[id] || 0)
  })

  return simplifyDebts(nets)
}

/** My side of one expense: + when it left others owing me. */
export function myDeltaOn(e: ExpenseMoney, me: Uuid): Paise {
  let delta = 0
  expenseEdges(e).forEach((edge) => {
    if (edge.to === me) delta += edge.amount
    else if (edge.from === me) delta -= edge.amount
  })
  return delta
}

/**
 * Every friend (and anyone else I share a balance with), keyed by id.
 * net > 0 → they owe me; net < 0 → I owe them.
 */
export function friendBalances(L: Pick<Ledger, 'me' | 'expenses' | 'settlements' | 'friendIds'>): Record<Uuid, FriendNet> {
  const me = L.me
  const nets: Record<Uuid, FriendNet> = {}

  function bucket(friendId: Uuid): FriendNet {
    if (!nets[friendId]) nets[friendId] = { net: 0, byGroup: {} }
    return nets[friendId]
  }

  function add(friendId: Uuid, groupId: Uuid | null | undefined, paise: Paise) {
    const b = bucket(friendId)
    const key = groupId || NO_GROUP
    b.net += paise
    b.byGroup[key] = (b.byGroup[key] || 0) + paise
  }

  L.expenses.forEach((e) => {
    expenseEdges(e).forEach((edge) => {
      // An edge between two other people says nothing about my balance.
      if (edge.to === me) add(edge.from, e.group_id, edge.amount)
      else if (edge.from === me) add(edge.to, e.group_id, -edge.amount)
    })
  })

  L.settlements.forEach((s) => {
    if (isWaiting(s)) return
    const paise = toPaise(s.amount)
    if (s.from_user === me) {
      // I paid them, which cancels that much of what I owed.
      add(s.to_user, s.group_id, paise)
    } else if (s.to_user === me) {
      // They paid me, cancelling that much of what they owed.
      add(s.from_user, s.group_id, -paise)
    }
  })

  // Every friend appears, including those at zero, so the list can show
  // them greyed as settled rather than dropping them silently.
  ;(L.friendIds || []).forEach((id) => {
    bucket(id)
  })

  // Drop group buckets that netted to zero — they carry no information.
  Object.keys(nets).forEach((id) => {
    const b = nets[id]
    Object.keys(b.byGroup).forEach((g) => {
      if (b.byGroup[g] === 0) delete b.byGroup[g]
    })
  })

  return nets
}

export function overallNet(nets: Record<Uuid, FriendNet>): Paise {
  return Object.keys(nets).reduce((sum, id) => sum + nets[id].net, 0)
}

/** One person's overall net from friendBalances(); 0 when absent. */
export function friendNet(nets: Record<Uuid, FriendNet>, id: Uuid): Paise {
  return (nets[id] || { net: 0 }).net
}

/* ======================= group maths =============================== */

export interface MemberNets {
  nets: Record<Uuid, Paise>
  paid: Record<Uuid, Paise>
  owed: Record<Uuid, Paise>
}

/**
 * Each member's position inside one group, from the group's point of view:
 *   net > 0  -> the member is owed this much (they overpaid)
 *   net < 0  -> the member owes this much
 * The nets always sum to zero, because every expense's splits sum to its
 * total and every settlement cancels itself out.
 *
 * Pass null for the non-group bucket.
 */
export function groupMemberNets(
  L: Pick<Ledger, 'expenses' | 'settlements' | 'members'>,
  groupId: Uuid | null,
): MemberNets {
  const paid: Record<Uuid, Paise> = {}
  const owed: Record<Uuid, Paise> = {}

  const bump = (map: Record<Uuid, Paise>, id: Uuid, paise: Paise) => {
    map[id] = (map[id] || 0) + paise
  }

  L.expenses.forEach((e) => {
    if ((e.group_id || null) !== groupId) return
    const pm = paidMap(e)
    const om = owedMap(e)
    Object.keys(pm).forEach((id) => bump(paid, id, pm[id]))
    Object.keys(om).forEach((id) => bump(owed, id, om[id]))
  })

  L.settlements.forEach((st) => {
    if (isWaiting(st)) return
    if ((st.group_id || null) !== groupId) return
    const paise = toPaise(st.amount)
    // Paying someone back behaves like having paid that much more.
    bump(paid, st.from_user, paise)
    bump(owed, st.to_user, paise)
  })

  const nets: Record<Uuid, Paise> = {}
  Object.keys(paid).forEach((id) => {
    nets[id] = 0
  })
  Object.keys(owed).forEach((id) => {
    nets[id] = 0
  })
  // Anyone in the group counts, even with no activity yet.
  if (groupId !== null) {
    ;((L.members || {})[groupId] || []).forEach((id) => {
      nets[id] = 0
    })
  }

  Object.keys(nets).forEach((id) => {
    nets[id] = (paid[id] || 0) - (owed[id] || 0)
  })

  return { nets, paid, owed }
}

export interface GroupSummary extends MemberNets {
  groupId: Uuid | null
  myNet: Paise
  total: Paise
  memberIds: Uuid[]
}

/** My own position in a group, every member's, and the total spent in it. */
export function groupSummary(
  L: Pick<Ledger, 'me' | 'expenses' | 'settlements' | 'members'>,
  groupId: Uuid | null,
): GroupSummary {
  const { nets, paid, owed } = groupMemberNets(L, groupId)

  let total = 0
  L.expenses.forEach((e) => {
    if ((e.group_id || null) === groupId) total += toPaise(e.amount)
  })

  return {
    groupId,
    myNet: nets[L.me] || 0,
    nets,
    paid,
    owed,
    total,
    memberIds: Object.keys(nets),
  }
}

export interface GroupListEntry {
  id: Uuid | null
  /** The real group, or a stand-in { id: null, name: 'Non-group expenses', emoji: '🧾' }. */
  group: Group | { id: null; name: string; emoji: string }
  summary: GroupSummary
}

/** Every group I am in, plus the pseudo-group for non-group expenses. */
export function groupList(L: Pick<Ledger, 'me' | 'expenses' | 'settlements' | 'members' | 'groups'>): GroupListEntry[] {
  const out: GroupListEntry[] = Object.keys(L.groups).map((gid) => ({
    id: gid,
    group: L.groups[gid],
    summary: groupSummary(L, gid),
  }))

  const loose = groupSummary(L, null)
  if (loose.total !== 0 || loose.myNet !== 0) {
    out.push({
      id: null,
      group: { id: null, name: 'Non-group expenses', emoji: '🧾' },
      summary: loose,
    })
  }
  return out
}

/**
 * The people in a group you have not added as a friend. Pure, and
 * separate from the view, because the first version read a `me` that was
 * scoped inside the render function — a ReferenceError that no syntax
 * check would have found and no static check would have looked for.
 */
export function groupStrangers(L: Pick<Ledger, 'me' | 'members' | 'friendIds'>, groupId: Uuid): Uuid[] {
  const members = (L.members && L.members[groupId]) || []
  const friends = L.friendIds || []
  return members.filter((id) => id !== L.me && friends.indexOf(id) === -1)
}

/** What I owe / am owed inside a group, member by member, without netting. */
export function myGroupPairs(
  L: Pick<Ledger, 'me' | 'expenses' | 'settlements' | 'friendIds'>,
  groupId: Uuid | null,
): { id: Uuid; amount: Paise }[] {
  const all = friendBalances(L)
  const out: { id: Uuid; amount: Paise }[] = []
  Object.keys(all).forEach((id) => {
    const v = all[id].byGroup[groupId === null ? NO_GROUP : groupId]
    if (v) out.push({ id, amount: v })
  })
  out.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))
  return out
}

/** Groups the two of us are both in, with my net against them in each. */
export function sharedGroups(
  L: Pick<Ledger, 'me' | 'expenses' | 'settlements' | 'friendIds' | 'groups' | 'members'>,
  friendId: Uuid,
): { id: Uuid; group: Group; net: Paise }[] {
  const nets = friendBalances(L)
  const mine = (nets[friendId] || { byGroup: {} }).byGroup

  return Object.keys(L.groups)
    .filter((gid) => {
      const m = L.members[gid] || []
      return m.indexOf(L.me) > -1 && m.indexOf(friendId) > -1
    })
    .map((gid) => ({ id: gid, group: L.groups[gid], net: mine[gid] || 0 }))
    .sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || a.group.name.localeCompare(b.group.name))
}

/**
 * Twelve months of my own share with one friend, oldest first, for a
 * sparkline. Whether a balance is growing matters more than today's value.
 * A running balance reads better than per-month deltas.
 */
export function friendTrend(
  L: Pick<Ledger, 'me' | 'expenses'>,
  friendId: Uuid,
  months?: number,
  now: Date = new Date(),
): { key: string; paise: Paise }[] {
  const span = months || 12
  const buckets: { key: string; paise: Paise }[] = []
  const index: Record<string, { key: string; paise: Paise }> = {}

  for (let i = span - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
    const entry = { key, paise: 0 }
    index[key] = entry
    buckets.push(entry)
  }

  L.expenses.forEach((e) => {
    const bucket = index[String(e.expense_date).slice(0, 7)]
    if (!bucket) return
    expenseEdges(e).forEach((edge) => {
      if (edge.from === friendId && edge.to === L.me) bucket.paise += edge.amount
      else if (edge.from === L.me && edge.to === friendId) bucket.paise -= edge.amount
    })
  })

  let running = 0
  return buckets.map((b) => {
    running += b.paise
    return { key: b.key, paise: running }
  })
}
