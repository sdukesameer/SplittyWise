// ---------------------------------------------------------------------------
//  Timelines: one friend's ledger, a group's payments, what may be undone,
//  and folding away history that has already been squared up
// ---------------------------------------------------------------------------

import { expenseEdges, paidMap } from './balances'
import { toPaise } from './money'
import { batchPayments, isWaiting } from './payments'
import type { IsoDate, Ledger, Paise, Settlement, Uuid } from './types'

export interface PairExpenseItem {
  kind: 'expense'
  id: Uuid
  date: IsoDate
  sortKey: string
  emoji: string
  title: string
  groupId: Uuid | null
  total: Paise
  payerId: Uuid
  payerCount: number
  /** What it did to my balance with this friend: + they owe me more. */
  delta: Paise
  clearsBalance?: boolean
}

export interface PairSettlementItem {
  kind: 'settlement'
  id: Uuid
  date: IsoDate
  sortKey: string
  emoji: string
  title: string
  note: string
  /** What went to each group. Settling everything at once covers several. */
  parts: { id: Uuid; groupId: Uuid | null; paise: Paise }[]
  delta: Paise
  clearsBalance?: boolean
}

export type PairItem = PairExpenseItem | PairSettlementItem

/** Every line item between me and one friend, newest first. */
export function pairLedger(L: Pick<Ledger, 'me' | 'expenses' | 'settlements'>, friendId: Uuid): PairItem[] {
  const me = L.me
  const items: PairItem[] = []

  L.expenses.forEach((e) => {
    // Whatever this expense settled between the two of us specifically.
    let delta = 0
    expenseEdges(e).forEach((edge) => {
      if (edge.from === friendId && edge.to === me) delta += edge.amount
      else if (edge.from === me && edge.to === friendId) delta -= edge.amount
    })
    if (delta === 0) return

    items.push({
      kind: 'expense',
      id: e.id,
      date: e.expense_date,
      sortKey: e.expense_date + 'T' + (e.created_at || ''),
      emoji: e.emoji || '🧾',
      title: e.description,
      groupId: e.group_id,
      total: toPaise(e.amount),
      payerId: e.payer_id,
      payerCount: Object.keys(paidMap(e)).length,
      delta,
    })
  })

  const between = L.settlements.filter(
    (s) => !isWaiting(s) && ((s.from_user === me && s.to_user === friendId) || (s.from_user === friendId && s.to_user === me)),
  )
  batchPayments(between).forEach((b) => {
    const s = b.rows[0]
    items.push({
      kind: 'settlement',
      id: s.id,
      date: s.settled_on,
      sortKey: s.settled_on + 'T' + (s.created_at || ''),
      emoji: '✅',
      title: b.from === me ? 'You paid them' : 'They paid you',
      note: s.note || '',
      parts: b.rows.map((r) => ({ id: r.id, groupId: r.group_id ?? null, paise: toPaise(r.amount) })),
      delta: b.from === me ? b.total : -b.total,
    })
  })

  items.sort((a, b) => (a.sortKey < b.sortKey ? 1 : -1))
  return items
}

export interface GroupSettlementItem {
  kind: 'settlement'
  id: Uuid
  date: IsoDate
  sortKey: string
  emoji: string
  note: string
  fromUser: Uuid
  toUser: Uuid
  amount: Paise
  /**
   * What it did to *my* balance in this group; zero when the payment was
   * between two other members, which still belongs on the timeline but
   * must not move my figures.
   */
  delta: Paise
}

/**
 * Every payment touching one group, for the group's own timeline. The
 * group page used to list expenses only, so squaring up left no trace on
 * the screen where the group's balance is read.
 */
export function groupSettlements(L: Pick<Ledger, 'me' | 'settlements'>, gid: Uuid | null): GroupSettlementItem[] {
  const me = L.me

  return L.settlements
    .filter((s) => !s.deleted_at && !isWaiting(s) && (s.group_id || null) === gid)
    .map((s) => {
      const paise = toPaise(s.amount)
      const mine = s.from_user === me || s.to_user === me
      return {
        kind: 'settlement' as const,
        id: s.id,
        date: s.settled_on,
        sortKey: s.settled_on + 'T' + (s.created_at || ''),
        emoji: '✅',
        note: s.note || '',
        fromUser: s.from_user,
        toUser: s.to_user,
        amount: paise,
        delta: !mine ? 0 : s.from_user === me ? paise : -paise,
      }
    })
}

/**
 * The newest live payment in one scope — a pair, optionally within one
 * group. Mirrors undo_settlement() in the schema, which is the authority:
 * only this one may be undone, because undoing an older payment would
 * leave newer ones explaining a balance that no longer exists.
 *
 * opts.groupId present (even null) scopes to that group / the non-group
 * bucket; absent means any group. opts.friendId absent means any payment I
 * am part of.
 */
export function undoableSettlement(
  L: Pick<Ledger, 'me' | 'settlements'> | null | undefined,
  opts?: { friendId?: Uuid | null; groupId?: Uuid | null } | null,
): Settlement | null {
  if (!L) return null
  const me = L.me
  const other = opts && opts.friendId
  const gid = (opts && opts.groupId) || null
  const scoped = !!opts && Object.prototype.hasOwnProperty.call(opts, 'groupId')

  const live = L.settlements.filter((s) => {
    if (s.deleted_at || isWaiting(s)) return false
    if (scoped && (s.group_id || null) !== gid) return false
    if (other) {
      const between = (s.from_user === me && s.to_user === other) || (s.from_user === other && s.to_user === me)
      if (!between) return false
    } else if (s.from_user !== me && s.to_user !== me) {
      return false
    }
    return true
  })
  if (!live.length) return null

  live.sort((a, b) => {
    const ka = a.settled_on + 'T' + (a.created_at || '')
    const kb = b.settled_on + 'T' + (b.created_at || '')
    return ka < kb ? 1 : ka > kb ? -1 : 0
  })
  return live[0]
}

/**
 * Walking a two-person ledger oldest-first, the balance returns to zero
 * every time they square up. Everything at or before the LAST such point
 * is finished business and can be folded away.
 *
 * `items` arrive newest-first. Returns how many of the newest to show, and
 * marks (mutates) the entries that brought the balance back to zero with
 * `clearsBalance`.
 */
export function settledCutoff<T extends { delta: Paise; clearsBalance?: boolean }>(items: T[]): number {
  const oldestFirst = items.slice().reverse()
  let running = 0
  let lastZero = -1

  oldestFirst.forEach((it, i) => {
    running += it.delta
    it.clearsBalance = false
    if (running === 0) {
      lastZero = i
      it.clearsBalance = true
    }
  })

  // Never balanced, so nothing is settled history.
  if (lastZero < 0) return items.length
  return items.length - (lastZero + 1)
}
