// ---------------------------------------------------------------------------
//  Insights: where my money goes, search, and CSV export
// ---------------------------------------------------------------------------

import { peopleOn } from './balances'
import { categoryOf } from './emoji'
import { rupees, toPaise } from './money'
import { isWaiting } from './payments'
import type { Expense, Ledger, Paise, Uuid } from './types'

/**
 * What I personally spent: my own share of every expense, which is the
 * only figure that means anything for "where does my money go". The
 * expense total would count other people's shares as mine.
 */
export function myShareOf(expense: Pick<Expense, 'expense_splits'>, me: Uuid): Paise {
  const mine = (expense.expense_splits || []).find((s) => s.user_id === me)
  return mine ? toPaise(mine.amount) : 0
}

/**
 * groupId: one group (null for the non-group bucket); leave the key out
 *          (or undefined) for every group.
 * withFriend: only expenses the two of us are both on.
 * month: 'YYYY-MM' to narrow to one month.
 */
export interface Scope {
  groupId?: Uuid | null
  withFriend?: Uuid | null
  month?: string | null
}

export function inScope(e: Expense, opts: Scope, me: Uuid): boolean {
  if (opts.groupId !== undefined && (e.group_id || null) !== opts.groupId) return false
  if (opts.month && String(e.expense_date).slice(0, 7) !== opts.month) return false
  if (opts.withFriend) {
    const people = peopleOn(e)
    if (people.indexOf(opts.withFriend) === -1) return false
    if (people.indexOf(me) === -1) return false
  }
  return true
}

type InsightLedger = Pick<Ledger, 'me' | 'expenses' | 'categories'>

/** My share by category, biggest first. */
export function spendByCategory(L: InsightLedger, opts?: Scope | null): { label: string; paise: Paise }[] {
  const scope = opts || {}
  // Keys are category names, some typed by people: no prototype to collide with.
  const totals: Record<string, Paise> = Object.create(null)
  L.expenses.forEach((e) => {
    if (!inScope(e, scope, L.me)) return
    const mine = myShareOf(e, L.me)
    if (mine <= 0) return
    const cat = categoryOf(e, L.categories)
    totals[cat] = (totals[cat] || 0) + mine
  })

  return Object.keys(totals)
    .map((k) => ({ label: k, paise: totals[k] }))
    .sort((a, b) => b.paise - a.paise)
}

export interface MonthBucket {
  key: string // 'YYYY-MM'
  label: string // 'Sept'
  year: number
  paise: Paise
}

/**
 * The last `months` calendar months, oldest first, including empty ones so
 * the bars show gaps rather than silently compressing time.
 *
 * The month filter is deliberately ignored here: the bars are how you
 * move between months, so narrowing them to one would leave one bar.
 */
export function spendByMonth(
  L: Pick<Ledger, 'me' | 'expenses'>,
  opts?: (Scope & { months?: number }) | null,
  now: Date = new Date(),
): MonthBucket[] {
  const o = opts || {}
  const months = o.months || 6
  const buckets: MonthBucket[] = []
  const index: Record<string, MonthBucket> = {}

  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
    const entry: MonthBucket = {
      key,
      label: d.toLocaleDateString('en-IN', { month: 'short' }),
      year: d.getFullYear(),
      paise: 0,
    }
    index[key] = entry
    buckets.push(entry)
  }

  const scope: Scope & { months?: number } = Object.assign({}, o)
  delete scope.month

  L.expenses.forEach((e) => {
    if (!inScope(e, scope, L.me)) return
    const key = String(e.expense_date).slice(0, 7)
    if (!index[key]) return
    index[key].paise += myShareOf(e, L.me)
  })

  return buckets
}

/**
 * What was spent in scope, and how much of it was mine. The percentage is
 * the figure the reference app calls "% of total group spending".
 */
export function periodTotals(
  L: Pick<Ledger, 'me' | 'expenses'>,
  opts?: Scope | null,
): { total: Paise; mine: Paise; count: number; pct: number | null } {
  const scope = opts || {}
  let total = 0
  let mine = 0
  let count = 0

  L.expenses.forEach((e) => {
    if (!inScope(e, scope, L.me)) return
    total += toPaise(e.amount)
    mine += myShareOf(e, L.me)
    count++
  })

  return {
    total,
    mine,
    count,
    pct: total ? Math.round((mine / total) * 1000) / 10 : null,
  }
}

/** Months that actually have something in them, newest first, for the period navigator. */
export function monthsWithSpending(L: Pick<Ledger, 'me' | 'expenses'>, opts?: Scope | null): string[] {
  const seen: Record<string, true> = {}
  L.expenses.forEach((e) => {
    if (!inScope(e, Object.assign({}, opts, { month: null }), L.me)) return
    seen[String(e.expense_date).slice(0, 7)] = true
  })
  return Object.keys(seen).sort().reverse()
}

/**
 * Matches description, category, notes, the people involved, the group
 * name, and the amount. "ali" finds what you split with Ali; "420" finds
 * ₹420. Newest first; fewer than two characters finds nothing.
 */
export function searchExpenses(
  L: Pick<Ledger, 'expenses' | 'groups' | 'people' | 'categories'>,
  query: string | null | undefined,
): Expense[] {
  const q = String(query || '').trim().toLowerCase()
  if (q.length < 2) return []

  const digits = q.replace(/[^0-9.]/g, '')
  const asPaise = digits ? toPaise(digits) : null

  return L.expenses
    .filter((e) => {
      if (String(e.description || '').toLowerCase().indexOf(q) > -1) return true
      if (categoryOf(e, L.categories).toLowerCase().indexOf(q) > -1) return true
      if (String(e.notes || '').toLowerCase().indexOf(q) > -1) return true

      const group = e.group_id ? L.groups[e.group_id] : null
      if (group && group.name.toLowerCase().indexOf(q) > -1) return true

      const people = [e.payer_id].concat((e.expense_splits || []).map((s) => s.user_id))
      for (let i = 0; i < people.length; i++) {
        const p = L.people[people[i]]
        if (p && String(p.full_name).toLowerCase().indexOf(q) > -1) return true
      }

      // An amount query matches the total or anybody's share.
      if (asPaise) {
        if (toPaise(e.amount) === asPaise) return true
        const hit = (e.expense_splits || []).some((s) => toPaise(s.amount) === asPaise)
        if (hit) return true
      }
      return false
    })
    .sort((a, b) => (a.expense_date + (a.created_at || '') < b.expense_date + (b.created_at || '') ? 1 : -1))
}

/* ======================= CSV export ================================ */

function csvCell(value: unknown): string {
  const text = value == null ? '' : String(value)
  // Quote anything that could break a cell, and double any inner quotes.
  // A leading =, +, - or @ is prefixed so a spreadsheet treats it as text
  // rather than a formula.
  // A plain number must stay a number, or Excel imports every negative
  // amount as text. Only genuinely formula-shaped cells get neutralised.
  const isNumber = /^-?\d+(\.\d+)?$/.test(text)
  const risky = !isNumber && /^[=+@\t\r-]/.test(text) ? "'" + text : text
  return /[",\n\r]/.test(risky) ? '"' + risky.replace(/"/g, '""') + '"' : risky
}

/** Expenses then settlements in scope, oldest first, as CSV text with a BOM and CRLF. */
export function buildCsv(
  L: Pick<Ledger, 'me' | 'expenses' | 'settlements' | 'groups' | 'people' | 'categories'>,
  opts?: Scope | null,
): string {
  const scope = opts || {}
  const header = ['Date', 'Description', 'Category', 'Group', 'Paid by',
    'Total (INR)', 'Your share (INR)', 'Your net (INR)', 'Note']
  const lines = [header.map(csvCell).join(',')]

  L.expenses
    .filter((e) => inScope(e, scope, L.me))
    .sort((a, b) => (a.expense_date < b.expense_date ? -1 : 1))
    .forEach((e) => {
      const total = toPaise(e.amount)
      const mine = myShareOf(e, L.me)
      // Net is what this row did to my balance: lent if I paid, owed if not.
      const net = e.payer_id === L.me ? total - mine : -mine
      const group = e.group_id ? L.groups[e.group_id]?.name : ''

      lines.push(
        [
          e.expense_date,
          e.description,
          categoryOf(e, L.categories),
          group || 'Non-group',
          e.payer_id === L.me ? 'You' : L.people[e.payer_id]?.full_name || 'Someone',
          rupees(total),
          rupees(mine),
          (net < 0 ? '-' : '') + rupees(net),
          e.notes || '',
        ]
          .map(csvCell)
          .join(','),
      )
    })

  L.settlements
    .filter((st) => {
      if (isWaiting(st)) return false
      if (scope.groupId !== undefined && (st.group_id || null) !== scope.groupId) return false
      if (scope.withFriend) {
        if (st.from_user !== scope.withFriend && st.to_user !== scope.withFriend) return false
      }
      if (scope.month && String(st.settled_on).slice(0, 7) !== scope.month) return false
      return true
    })
    .sort((a, b) => (a.settled_on < b.settled_on ? -1 : 1))
    .forEach((st) => {
      const paise = toPaise(st.amount)
      const iPaid = st.from_user === L.me
      const other = iPaid ? st.to_user : st.from_user
      const name = L.people[other]?.full_name || 'Someone'

      lines.push(
        [
          st.settled_on,
          iPaid ? 'Payment to ' + name : 'Payment from ' + name,
          'Settlement',
          st.group_id ? L.groups[st.group_id]?.name : 'Non-group',
          iPaid ? 'You' : name,
          rupees(paise),
          '0.00',
          (iPaid ? '' : '-') + rupees(paise),
          st.note || '',
        ]
          .map(csvCell)
          .join(','),
      )
    })

  // A BOM so Excel opens the ₹ and any Indian names as UTF-8.
  return '\ufeff' + lines.join('\r\n') + '\r\n'
}
