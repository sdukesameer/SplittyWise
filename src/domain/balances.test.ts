// Exercises the balance engine against a synthetic ledger. Worth having as a
// test rather than a manual check, because the failure mode of this code is
// silently wrong money rather than a crash.
import { describe, expect, it } from 'vitest'
import { friendBalances, overallNet } from './balances'
import { pairLedger } from './history'
import { money } from './money'
import { ledgerOf } from './test-helpers'

const ME = 'me', SHRI = 'shri', ASHU = 'ashu', DIVYAM = 'divyam', YASH = 'yash'
const G1 = 'g-grocery', G2 = 'g-flat'

const L = ledgerOf({
  me: ME,
  friendIds: [SHRI, ASHU, DIVYAM],
  people: {
    shri:   { id: SHRI,   full_name: 'Shriyansh',    avatar_emoji: '🙂' },
    ashu:   { id: ASHU,   full_name: 'Ashutosh',     avatar_emoji: '🙂' },
    divyam: { id: DIVYAM, full_name: 'Divyam Kumar', avatar_emoji: '🙂' },
    yash:   { id: YASH,   full_name: 'Yash',         avatar_emoji: '🙂' },
  },
  groups: { [G1]: { id: G1, name: 'Grocery & Utilities' }, [G2]: { id: G2, name: 'Flatmates' } },
  expenses: [
    // I paid; Shriyansh owes his share in a group.
    { id:'e1', group_id:G1, payer_id:ME, amount:'1923.00', description:'Big grocery run',
      emoji:'🛒', expense_date:'2026-08-20', created_at:'2026-08-20T10:00:00Z',
      expense_splits:[{user_id:ME,amount:'961.50'},{user_id:SHRI,amount:'961.50'}] },

    // I paid; Shriyansh owes his share outside any group.
    { id:'e2', group_id:null, payer_id:ME, amount:'396.00', description:'Auto fare',
      emoji:'🛺', expense_date:'2026-08-25', created_at:'2026-08-25T09:00:00Z',
      expense_splits:[{user_id:ME,amount:'198.00'},{user_id:SHRI,amount:'198.00'}] },

    // Ashutosh paid; I owe my share.
    { id:'e3', group_id:null, payer_id:ASHU, amount:'318.00', description:'Lunch',
      emoji:'🍜', expense_date:'2026-08-28', created_at:'2026-08-28T13:00:00Z',
      expense_splits:[{user_id:ME,amount:'159.00'},{user_id:ASHU,amount:'159.00'}] },

    // Divyam paid; cleared by a settlement below.
    { id:'e4', group_id:G2, payer_id:DIVYAM, amount:'1000.00', description:'Internet bill',
      emoji:'🌐', expense_date:'2026-07-05', created_at:'2026-07-05T08:00:00Z',
      expense_splits:[{user_id:ME,amount:'500.00'},{user_id:DIVYAM,amount:'500.00'}] },

    // A three-way expense I paid: my own split must NOT count as a debt.
    { id:'e5', group_id:G2, payer_id:ME, amount:'1200.00', description:'Gas cylinder',
      emoji:'🔥', expense_date:'2026-08-30', created_at:'2026-08-30T18:00:00Z',
      expense_splits:[{user_id:ME,amount:'400.00'},{user_id:ASHU,amount:'400.00'},
                      {user_id:DIVYAM,amount:'400.00'}] },

    // A group expense between two OTHER people. Must not touch my balance.
    { id:'e6', group_id:G2, payer_id:ASHU, amount:'600.00', description:'Cleaner',
      emoji:'🧹', expense_date:'2026-08-31', created_at:'2026-08-31T11:00:00Z',
      expense_splits:[{user_id:ASHU,amount:'300.00'},{user_id:YASH,amount:'300.00'}] },
  ],
  settlements: [
    // I paid Divyam back for the internet bill.
    { id:'s1', group_id:G2, from_user:ME, to_user:DIVYAM, amount:'500.00',
      note:'UPI', settled_on:'2026-07-10', created_at:'2026-07-10T12:00:00Z' },
    // Divyam paid me back for the gas cylinder.
    { id:'s2', group_id:G2, from_user:DIVYAM, to_user:ME, amount:'400.00',
      note:'cash', settled_on:'2026-09-01', created_at:'2026-09-01T12:00:00Z' },
  ],
})

const nets = friendBalances(L)

describe('balances', () => {
  it('net balances (paise; + = they owe me)', () => {
    expect(nets[SHRI].net, 'Shriyansh net').toBe(115950)
    expect(nets[SHRI].byGroup[G1], '..in Grocery group').toBe(96150)
    expect(nets[SHRI].byGroup['none'], '..non-group').toBe(19800)
    expect(nets[ASHU].net, 'Ashutosh net').toBe(-15900 + 40000)
    expect(nets[DIVYAM].net, 'Divyam net (all cleared)').toBe(0)
    expect(nets[YASH] === undefined, 'Yash absent (not friend)').toBe(true)
  })

  it('payer own-split exclusion', () => {
    // e5: I paid 1200, my own split 400. Only Ashutosh + Divyam owe me 400 each.
    expect(nets[ASHU].byGroup[G2], 'e5 gave Ashutosh +400').toBe(40000)
    // A group bucket that nets to zero is dropped, not kept at 0.
    expect(nets[DIVYAM].byGroup[G2], 'e5+s2 gave Divyam 0').toBe(undefined)
  })

  it('overall', () => {
    expect(overallNet(nets), 'overall net').toBe(115950 + 24100 + 0)
  })

  it("one friend's ledger (Shriyansh)", () => {
    const led = pairLedger(L, SHRI)
    expect(led.length, 'line count').toBe(2)
    expect(led[0].id, 'newest first').toBe('e2')
    expect(led[0].delta, 'e2 delta (+198)').toBe(19800)
    expect(led[1].delta, 'e1 delta (+961.50)').toBe(96150)
  })

  it("Divyam's ledger includes both settlements", () => {
    const dled = pairLedger(L, DIVYAM)
    expect(dled.length, 'line count').toBe(4)
    expect(dled.reduce((s, i) => s + i.delta, 0), 'sums to zero').toBe(0)
  })

  it('expense between two other people is invisible to me', () => {
    expect(pairLedger(L, ASHU).some((i) => i.id === 'e6'), 'e6 not in Ashutosh ledger').toBe(false)
  })

  it('formatting (Indian grouping)', () => {
    expect(money(100050)).toBe('₹1,000.50')
    expect(money(10000000)).toBe('₹1,00,000.00')
    expect(money(1)).toBe('₹0.01')
    expect(money(-15900), 'negative shown absolute').toBe('₹159.00')
  })
})
