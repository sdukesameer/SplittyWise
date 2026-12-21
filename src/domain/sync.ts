// ---------------------------------------------------------------------------
//  Merging what changed into what this phone already has
//
//  sync_ledger() in the schema sends the rows touched since the last sync and
//  a checksum of every live row the person may see. Balances are built from
//  all of them, so a copy that does not match the checksum is never used: the
//  caller asks for everything instead.
// ---------------------------------------------------------------------------

import type { Expense, Settlement } from './types'

type Versioned<T> = T & { v: number; deleted_at?: string | null }
type Check = [count: number, sum: number]

export interface SyncResponse {
  /** Server time, to be sent back as p_since next time. */
  at: string
  full: boolean
  expenses: Versioned<Expense>[]
  settlements: Versioned<Settlement>[]
  check: { expenses: Check; settlements: Check }
}

export interface SyncBase {
  expenses: Expense[]
  settlements: Settlement[]
  syncedAt?: string
}

/** The same sum as sw.row_check() in the schema. */
export function rowsCheck(rows: { id: string; v?: number }[]): Check {
  let sum = 0
  for (const r of rows) sum += parseInt(r.id.slice(0, 8), 16) + ((r.v ?? 0) % 1_000_000_000)
  return [rows.length, sum]
}

function merge<T extends { id: string }>(old: T[], changed: (T & { deleted_at?: string | null })[]): T[] {
  const rows = new Map(old.map((r) => [r.id, r]))
  for (const r of changed) {
    if (r.deleted_at) rows.delete(r.id)
    else rows.set(r.id, r)
  }
  return [...rows.values()]
}

const matches = (rows: { id: string; v?: number }[], [count, sum]: Check) => {
  const mine = rowsCheck(rows)
  return mine[0] === count && mine[1] === Number(sum)
}

const newestFirst = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0)

/** The up-to-date rows, or null when they do not add up to what the server holds. */
export function applySync(base: SyncBase | null, res: SyncResponse): Required<SyncBase> | null {
  if (!res.full && !base) return null
  const expenses = merge(res.full ? [] : base!.expenses, res.expenses)
  const settlements = merge(res.full ? [] : base!.settlements, res.settlements)
  if (!matches(expenses, res.check.expenses) || !matches(settlements, res.check.settlements)) return null
  expenses.sort((a, b) => newestFirst(a.expense_date, b.expense_date) || newestFirst(a.created_at, b.created_at))
  settlements.sort((a, b) => newestFirst(a.settled_on, b.settled_on) || newestFirst(a.created_at, b.created_at))
  return { expenses, settlements, syncedAt: res.at }
}
