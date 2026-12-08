// Run from the repo root:  node tests/entry.test.js
//
// Typing an expense: what the description field suggests, and when adding
// one asks "Already added?" first. Both are pure functions of the ledger.
const fs = require('fs');
const path = require('path');
process.chdir(path.join(__dirname, '..'));

global.window = {};
global.window.SW = global.SW = {};
new Function('window', 'SW', fs.readFileSync('js/balances.js', 'utf8'))(global.window, global.SW);

let fails = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log((ok ? '  PASS  ' : '  FAIL  ') + label +
    (ok ? '' : '\n         got  ' + JSON.stringify(got) +
               '\n         want ' + JSON.stringify(want)));
}

function exp(id, o) {
  return Object.assign({
    id: id, group_id: null, payer_id: 'me', amount: '100.00', description: 'Thing',
    emoji: '🧾', category: null, split_mode: 'equal', expense_date: '2026-12-08',
    created_at: '2026-12-08T10:00:00Z', created_by: 'me',
    expense_splits: [{ user_id: 'me', amount: '50.00' }, { user_id: 'asha', amount: '50.00' }],
  }, o);
}

const L = { me: 'me', expenses: [
  exp('1', { description: 'Swiggy', amount: '450.00', emoji: '🍔', expense_date: '2026-12-01' }),
  exp('2', { description: 'swiggy ', amount: '520.00', emoji: '🍔', expense_date: '2026-12-05' }),
  exp('3', { description: 'Rent December', amount: '45000.00', group_id: 'flat',
             expense_date: '2026-12-01', created_by: 'ravi', emoji: '🏠', split_mode: 'exact' }),
  exp('4', { description: 'Wifi', amount: '999.00', expense_date: '2026-11-01' }),
  exp('5', { description: '   ', amount: '10.00' }),
] };

console.log('--- what the description field suggests ---');
const past = SW.pastDescriptions(L, 10);
check('one entry per description, case and spaces ignored, most used first',
  past.map((t) => t.description), ['swiggy', 'Rent December', 'Wifi']);
check('carrying the latest one’s amount and icon',
  [past[0].amountPaise, past[0].emoji, past[0].times], [52000, '🍔', 2]);
check('somebody else’s entry counts, with its group and split',
  [past[1].groupId, past[1].splitMode], ['flat', 'exact']);
check('and the people on it', past[2].people, ['me', 'asha']);
check('limited', SW.pastDescriptions(L, 1).length, 1);
check('no ledger, no suggestions', SW.pastDescriptions(null), []);

console.log('\n--- "Already added?" ---');
const base = { amountPaise: 45000, date: '2026-12-01', groupId: null, people: ['asha', 'me'] };
check('same amount, day and people is a duplicate',
  (SW.findDuplicate(L, base) || {}).id, '1');
check('whatever it was called',
  (SW.findDuplicate(L, Object.assign({}, base, { description: 'Dinner' })) || {}).id, '1');
check('another day is not', SW.findDuplicate(L, Object.assign({}, base, { date: '2026-12-02' })), null);
check('another amount is not', SW.findDuplicate(L, Object.assign({}, base, { amountPaise: 45001 })), null);
check('other people are not',
  SW.findDuplicate(L, Object.assign({}, base, { people: ['me', 'ravi'] })), null);
check('nor the same people plus one more',
  SW.findDuplicate(L, Object.assign({}, base, { people: ['me', 'asha', 'ravi'] })), null);
check('in a group, the group is what must match',
  (SW.findDuplicate(L, { amountPaise: 4500000, date: '2026-12-01', groupId: 'flat', people: ['me'] }) || {}).id, '3');
check('the same amount outside that group is not it',
  SW.findDuplicate(L, { amountPaise: 4500000, date: '2026-12-01', groupId: null, people: ['me', 'asha'] }), null);
check('the expense being edited is never its own duplicate',
  SW.findDuplicate(L, Object.assign({}, base, { exceptId: '1' })), null);
check('a payer who is not in the split still counts as on it',
  (SW.findDuplicate({ me: 'me', expenses: [exp('9', {
    payer_id: 'ravi', expense_payers: [{ user_id: 'ravi', amount: '100.00' }],
    expense_splits: [{ user_id: 'me', amount: '100.00' }] })] },
  { amountPaise: 10000, date: '2026-12-08', groupId: null, people: ['me', 'ravi'] }) || {}).id, '9');
check('nothing to compare against an empty amount', SW.findDuplicate(L, Object.assign({}, base, { amountPaise: 0 })), null);

console.log('\n' + (fails ? fails + ' FAILURE(S)' : 'all checks passed'));
process.exit(fails ? 1 : 0);
