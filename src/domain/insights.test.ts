import { describe, expect, it } from 'vitest'
import { budgetStatus, categoryList } from './budgets'
import { CATEGORIES, EMOJI_GROUPS, categoryOf, guessCategory } from './emoji'
import { buildCsv, myShareOf, searchExpenses, spendByCategory, spendByMonth } from './insights'
import { ex, ledgerOf, same } from './test-helpers'

describe('categories', () => {
  it('every emoji belongs to exactly one category', () => {
    const seen: Record<string, string> = {}
    const dupes: string[] = []
    EMOJI_GROUPS.forEach((g) => g.items.forEach((e) => {
      if (seen[e]) dupes.push(e + ' (' + seen[e] + ' & ' + g.label + ')')
      seen[e] = g.label
    }))
    same(dupes, [], 'no emoji in two groups')
    expect(CATEGORIES.length).toBe(EMOJI_GROUPS.length)
  })

  it('the guesser and the categories agree', () => {
    same(guessCategory('chai'), 'Food & drink', 'chai is Food & drink')
    same(guessCategory('big grocery run'), 'Groceries', 'grocery is Groceries')
    same(guessCategory('petrol'), 'Travel', 'petrol is Travel')
    same(guessCategory('rent'), 'Home & bills', 'rent is Home & bills')
    same(guessCategory('PVR movie'), 'Life & fun', 'movie is Life & fun')
    same(guessCategory('xyzzy'), 'Home & bills', 'unknown falls to Home & bills via 🧾')
  })
})

const ME = 'me', A = 'ali'
const G = 'flat'
const thisMonth = new Date()
const iso = (d: Date) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-05'
const monthsAgo = (n: number) => iso(new Date(thisMonth.getFullYear(), thisMonth.getMonth() - n, 5))

const L = ledgerOf({
  me: ME,
  friendIds: [A],
  people: { ali: { id: A, full_name: 'Ali Khan' } },
  groups: { [G]: { id: G, name: 'Flatmates' } },
  members: { [G]: [ME, A] },
  expenses: [
    { id:'e1', group_id:G, payer_id:ME, amount:'1000.00', description:'Big grocery run',
      emoji:'🛒', category:'Groceries', notes:null, expense_date:monthsAgo(0),
      created_at:'2026-09-01T00:00:00Z',
      expense_splits:[{user_id:ME,amount:'600.00'},{user_id:A,amount:'400.00'}] },
    { id:'e2', group_id:null, payer_id:A, amount:'200.00', description:'Morning chai',
      emoji:'☕', category:'Food & drink', notes:null, expense_date:monthsAgo(0),
      created_at:'2026-09-02T00:00:00Z',
      expense_splits:[{user_id:ME,amount:'100.00'},{user_id:A,amount:'100.00'}] },
    { id:'e3', group_id:G, payer_id:ME, amount:'500.00', description:'Petrol',
      emoji:'⛽', category:'Travel', notes:'full tank', expense_date:monthsAgo(1),
      created_at:'2026-08-10T00:00:00Z',
      expense_splits:[{user_id:ME,amount:'500.00'}] },
    // Legacy row with no category — must fall back to its emoji.
    { id:'e4', group_id:null, payer_id:ME, amount:'300.00', description:'Old one',
      emoji:'🎬', category:'general', notes:null, expense_date:monthsAgo(1),
      created_at:'2026-08-11T00:00:00Z',
      expense_splits:[{user_id:ME,amount:'150.00'},{user_id:A,amount:'150.00'}] },
  ],
  settlements: [
    { id:'s1', group_id:G, from_user:ME, to_user:A, amount:'250.00', note:'UPI',
      settled_on:monthsAgo(0), created_at:'2026-09-03T00:00:00Z' },
  ],
})

describe('insights', () => {
  it('my share, not the whole expense', () => {
    same(myShareOf(L.expenses[0], ME), 60000, 'e1 total 1000, my share 600')
    same(myShareOf(L.expenses[2], ME), 50000, 'e3 all mine')
  })

  it('spend by category uses my share', () => {
    same(spendByCategory(L),
      [{label:'Groceries',paise:60000},{label:'Travel',paise:50000},
       {label:'Life & fun',paise:15000},{label:'Food & drink',paise:10000}], 'categories, biggest first')
    same(categoryOf(L.expenses[3], L.categories), 'Life & fun', 'legacy row categorised by emoji')
    same(spendByCategory(L, { groupId: G }),
      [{label:'Groceries',paise:60000},{label:'Travel',paise:50000}], 'scoped to one group')
    same(spendByCategory(L, { groupId: null }),
      [{label:'Life & fun',paise:15000},{label:'Food & drink',paise:10000}], 'scoped to non-group')
  })

  it('spend by month keeps empty months', () => {
    const months = spendByMonth(L, { months: 6 })
    same(months.length, 6, 'six buckets')
    same(months[0].paise, 0, 'oldest first')
    same(months[5].paise, 70000, 'this month = 600 + 100')
    same(months[4].paise, 65000, 'last month = 500 + 150')
  })

  it('search', () => {
    same(searchExpenses(L, 'chai').map((e) => e.id), ['e2'], 'by description')
    same(searchExpenses(L, 'ali').map((e) => e.id).sort(), ['e1','e2','e4'], 'by person')
    same(searchExpenses(L, 'flatmates').map((e) => e.id).sort(), ['e1','e3'], 'by group')
    same(searchExpenses(L, 'travel').map((e) => e.id), ['e3'], 'by category')
    same(searchExpenses(L, 'full tank').map((e) => e.id), ['e3'], 'by note')
    same(searchExpenses(L, '500').map((e) => e.id), ['e3'], 'by total')
    same(searchExpenses(L, '400').map((e) => e.id), ['e1'], "by someone's share")
    same(searchExpenses(L, 'a'), [], 'too short is ignored')
    same(searchExpenses(L, 'zzzz'), [], 'no match')
    const ordered = searchExpenses(L, 'ali')
    same(ordered.map((e) => e.expense_date)[0] >= ordered.map((e) => e.expense_date)[1], true, 'newest first')
  })

  it('CSV', () => {
    const csv = buildCsv(L)
    const rows = csv.replace(/^\ufeff/, '').trim().split('\r\n')
    same(rows.length, 6, 'header + 4 expenses + 1 settlement')
    same(csv.charCodeAt(0), 0xfeff, 'starts with a BOM so Excel reads UTF-8')
    same(csv.indexOf('\r\n') > -1, true, 'CRLF line endings')
    const groceryRow = rows.find((r) => r.indexOf('Big grocery run') > -1)!
    same(groceryRow.split(',')[7], '400.00', 'my net when I paid (1000 - 600)')
    same(rows[1].indexOf('Petrol') > -1, true, 'rows are date-ordered, oldest first')
    const chaiRow = rows.find((r) => r.indexOf('Morning chai') > -1)!
    same(chaiRow.split(',')[7], '-100.00', 'my net when they paid')
    same(rows.some((r) => r.indexOf('Payment to Ali Khan') > -1), true, 'settlement present')
  })

  it('CSV injection is neutralised', () => {
    L.expenses.push(ex({
      id:'bad', group_id:null, payer_id:ME, amount:'1.00',
      description:'=cmd|calc', emoji:'🧾', category:'general',
      notes:'has "quotes", a comma and\na newline', expense_date:monthsAgo(0),
      created_at:'2026-09-09T00:00:00Z',
      expense_splits:[{user_id:ME,amount:'1.00'}],
    }))
    const csv2 = buildCsv(L)
    same(csv2.indexOf("'=cmd|calc") > -1, true, 'formula prefixed with an apostrophe')
    same(csv2.indexOf("'-") === -1, true, 'negative amounts stay numeric, not text')
    same(csv2.indexOf('""quotes""') > -1, true, 'inner quotes doubled')
    same(csv2.replace(/^\ufeff/, '').trim().split('\r\n').length, 7, 'embedded newline is quoted, not a new row')
  })

  it('categories of your own, and monthly caps', () => {
    // Reset to a known month so the budget maths is deterministic.
    const nowMonth = new Date().toISOString().slice(0, 7)
    L.categories = [
      { id: 'c1', user_id: ME, name: 'Groceries', emoji: null as unknown as string, budget_paise: 50000, is_custom: false, sort_order: 0 },
      { id: 'c2', user_id: ME, name: 'Cigarettes', emoji: '🚬', budget_paise: 20000, is_custom: true, sort_order: 1 },
      { id: 'c3', user_id: ME, name: 'Travel', emoji: null as unknown as string, budget_paise: null, is_custom: false, sort_order: 2 },
    ]
    L.expenses = [
      ex({ id: 'b1', group_id: null, payer_id: ME, amount: '600.00', description: 'Big shop',
        emoji: '🛒', category: 'Groceries', notes: null,
        expense_date: nowMonth + '-04', created_at: 'a',
        expense_splits: [{ user_id: ME, amount: '600.00' }] }),
      ex({ id: 'b2', group_id: null, payer_id: ME, amount: '250.00', description: 'Smokes',
        emoji: '🏷️', category: 'Cigarettes', notes: null,
        expense_date: nowMonth + '-06', created_at: 'b',
        expense_splits: [{ user_id: ME, amount: '250.00' }] }),
      // Last month: must not count against this month's cap.
      ex({ id: 'b3', group_id: null, payer_id: ME, amount: '900.00', description: 'Old shop',
        emoji: '🛒', category: 'Groceries', notes: null,
        expense_date: '2020-01-04', created_at: 'c',
        expense_splits: [{ user_id: ME, amount: '900.00' }] }),
    ]

    same(categoryOf(L.expenses[1], L.categories), 'Cigarettes', 'a category of your own resolves')
    same(categoryList(L).map((c) => c.name),
      ['Groceries', 'Food & drink', 'Home & bills', 'Travel', 'Life & fun', 'Other', 'Cigarettes'],
      'built-ins plus your own')
    same(categoryList(L).filter((c) => c.name === 'Groceries')[0].budget, 50000, 'a cap is attached to its category')

    const status = budgetStatus(L)
    same(status.map((s) => s.name), ['Cigarettes', 'Groceries'], 'only capped categories appear')
    same(status[0].over, true, 'over budget is flagged')
    same(status[0].left, -5000, 'by how much')
    same(status[0].pct, 100, 'and the bar is capped at 100')
    same([status[1].spent, status[1].left, status[1].over], [60000, -10000, true], 'within budget')
    // Sorted by how much of the cap is used, so the overspent one leads —
    // assert by name rather than by position.
    const byName: Record<string, number> = {}
    budgetStatus(L, '2020-01').forEach((s) => { byName[s.name] = s.spent })
    same(byName, { Groceries: 90000, Cigarettes: 0 }, 'another month counts only its own expenses')
    same(budgetStatus(L, '2020-01')[0].name, 'Groceries', 'worst overspend is listed first')
  })
})
