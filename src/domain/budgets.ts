// ---------------------------------------------------------------------------
//  Categories and monthly budgets
// ---------------------------------------------------------------------------

import { CATEGORIES, categoryOf } from './emoji'
import { myShareOf } from './insights'
import type { Ledger, Paise, Uuid } from './types'

export interface CategoryEntry {
  name: string
  /** null for built-ins, which are identified by their emoji group. */
  emoji: string | null
  budget: Paise | null
  custom: boolean
  id: Uuid | null
}

/**
 * The built-in names from the emoji picker, plus anything you have added,
 * each with its budget if it has one. Built-ins always appear, so removing
 * a budget never removes the category.
 */
export function categoryList(L: Pick<Ledger, 'categories'> | null | undefined): CategoryEntry[] {
  const rows = (L && L.categories) || []
  const byName = new Map(rows.map((r) => [r.name, r]))

  const builtIn = CATEGORIES.map((name): CategoryEntry => {
    const row = byName.get(name)
    return {
      name,
      emoji: null,
      budget: row ? row.budget_paise : null,
      custom: false,
      id: row ? row.id : null,
    }
  })

  const custom = rows
    .filter((r) => r.is_custom && CATEGORIES.indexOf(r.name) === -1)
    .map((r): CategoryEntry => ({ name: r.name, emoji: r.emoji, budget: r.budget_paise, custom: true, id: r.id }))

  return builtIn.concat(custom)
}

export interface BudgetLine {
  name: string
  emoji: string | null
  budget: Paise
  spent: Paise
  left: Paise
  /** Capped at 100 for the bar; `over` carries the truth. */
  pct: number
  over: boolean
}

/**
 * Spend against budget for one month, for the categories that have one,
 * most-used first. month: 'YYYY-MM', defaulting to the current one (UTC,
 * as the old app did).
 */
export function budgetStatus(
  L: Pick<Ledger, 'me' | 'expenses' | 'categories'> | null | undefined,
  month?: string | null,
): BudgetLine[] {
  if (!L) return []
  const key = month || new Date().toISOString().slice(0, 7)
  const spend = new Map<string, Paise>()

  L.expenses.forEach((e) => {
    if (String(e.expense_date).slice(0, 7) !== key) return
    const mine = myShareOf(e, L.me)
    if (mine <= 0) return
    const cat = categoryOf(e, L.categories)
    spend.set(cat, (spend.get(cat) || 0) + mine)
  })

  return categoryList(L)
    .filter((c): c is CategoryEntry & { budget: Paise } => (c.budget ?? 0) > 0)
    .map((c) => {
      const spent = spend.get(c.name) || 0
      return {
        name: c.name,
        emoji: c.emoji,
        budget: c.budget,
        spent,
        left: c.budget - spent,
        pct: Math.min(100, Math.round((spent / c.budget) * 100)),
        over: spent > c.budget,
      }
    })
    .sort((a, b) => b.spent / b.budget - a.spent / a.budget)
}
