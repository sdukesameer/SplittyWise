// Shared by the domain tests only. The legacy suites compared results with
// JSON.stringify, which also checks key order; same() keeps that exactness.

import { expect } from 'vitest'
import type { Expense, Ledger, Settlement } from './types'

export function same(got: unknown, want: unknown, label?: string): void {
  expect(JSON.stringify(got), label).toBe(JSON.stringify(want))
}

/** Test fixtures are partial rows; the engine only reads what they carry. */
export function ex(o: object): Expense {
  return o as Expense
}

export function st(o: object): Settlement {
  return o as Settlement
}

/** A whole Ledger from the parts a test cares about; the rest start empty. */
export function ledgerOf(p: Record<string, unknown> & { me: string }): Ledger {
  return {
    people: {},
    friendIds: [],
    groups: {},
    members: {},
    memberRows: [],
    expenses: [],
    settlements: [],
    categories: [],
    nicknames: {},
    presets: [],
    ...p,
  } as unknown as Ledger
}
