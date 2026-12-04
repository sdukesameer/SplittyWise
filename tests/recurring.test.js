// Run from the repo root:  node tests/recurring.test.js
//
// Repeating expenses: where a new rule's first repeat lands and what it is
// called, the start and the end of the month, where a paused rule picks up,
// how a changed amount carries its shares with it, and who a rule may be
// split between.
//
// The posting loop below is a copy of run_due_recurring()'s, step for step:
// post the rule's description on its date, step the date, then move the
// month in the title by the months between. sw.shift_month_words and
// next_occurrence are held to the same cases by ./scripts/db months.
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

// What the server would post, n times, starting from a stored rule.
function postings(rule, n) {
  const out = [];
  let r = Object.assign({}, rule);
  for (let i = 0; i < n; i++) {
    out.push(r.next_run + ' ' + r.description);
    const due = r.next_run;
    r.next_run = SW.nextOccurrence(r.next_run, r.cadence, r.day_of_month);
    r.description = SW.shiftMonthWords(r.description, SW.monthsBetween(due, r.next_run));
  }
  return out;
}

function startRule(date, cadence, anchor, title) {
  const first = SW.firstRepeat(date, cadence, anchor, title);
  return Object.assign({ cadence: cadence }, first);
}

console.log('--- the end of the month, from the 30th of August ---');
// Exactly as asked for: rent started on 30 August with "end of month" is
// posted on 30 Sep as September's, then on 31 Oct as October's.
check('every repeat lands on the last day, and is named for its month',
  postings(startRule('2026-08-30', 'monthly', 'end', 'August flat rent'), 7), [
    '2026-09-30 September flat rent',
    '2026-10-31 October flat rent',
    '2026-11-30 November flat rent',
    '2026-12-31 December flat rent',
    '2027-01-31 January flat rent',
    '2027-02-28 February flat rent',
    '2027-03-31 March flat rent',
  ]);
check('a leap February ends on the 29th',
  postings(startRule('2028-01-10', 'monthly', 'end', 'Rent'), 2),
  ['2028-02-29 Rent', '2028-03-31 Rent']);
check('the year in a title follows December into January',
  postings(startRule('2026-11-30', 'monthly', 'end', 'Rent November 2026'), 2),
  ['2026-12-31 Rent December 2026', '2027-01-31 Rent January 2027']);

console.log('\n--- the same date each month is not the end of the month ---');
check('the 30th stays the 30th, and February takes its last day',
  postings(startRule('2026-08-30', 'monthly', null, 'August flat rent'), 7), [
    '2026-09-30 September flat rent',
    '2026-10-30 October flat rent',
    '2026-11-30 November flat rent',
    '2026-12-30 December flat rent',
    '2027-01-30 January flat rent',
    '2027-02-28 February flat rent',
    '2027-03-30 March flat rent',
  ]);
check('but the 31st already is the end of the month',
  startRule('2026-08-31', 'monthly', null, 'Rent').day_of_month, SW.MONTH_END);

console.log('\n--- the start of the month ---');
check('started on the 5th, it repeats on the 1st',
  postings(startRule('2026-11-05', 'monthly', 'start', 'Wifi Nov'), 3),
  ['2026-12-01 Wifi Dec', '2027-01-01 Wifi Jan', '2027-02-01 Wifi Feb']);

console.log('\n--- the first repeat is named for its own month ---');
// The bug this guards: the form stored this month's title against next
// month's date, and the server posts the title as stored. "Rent August"
// went out in September still called "Rent August", a month behind forever.
check('created in August, the rule already reads September',
  SW.firstRepeat('2026-08-01', 'monthly', null, 'Rent August'),
  { day_of_month: 1, next_run: '2026-09-01', description: 'Rent September' });
check('a title with no month is left exactly as written',
  SW.firstRepeat('2026-08-14', 'monthly', null, 'Maid').description, 'Maid');
check('a month that is not this one keeps its distance',
  postings(startRule('2026-11-30', 'monthly', 'end', 'October rent'), 2),
  ['2026-12-31 November rent', '2027-01-31 December rent']);
check('weekly keeps no day of the month, and moves the month only across one',
  SW.firstRepeat('2026-09-28', 'weekly', 'end', 'Gym September'),
  { day_of_month: null, next_run: '2026-10-05', description: 'Gym October' });
check('yearly keeps the month and moves the year',
  SW.firstRepeat('2026-03-15', 'yearly', null, 'Dues March 2026'),
  { day_of_month: null, next_run: '2027-03-15', description: 'Dues March 2027' });

console.log('\n--- what a rule says about itself ---');
check('1 is the start', SW.monthAnchor(1), 'start');
check('31 is the end', SW.monthAnchor(31), 'end');
check('30 is just a day', SW.monthAnchor(30), 'day');
check('labels', [
  SW.repeatLabel('monthly', 31), SW.repeatLabel('monthly', 1),
  SW.repeatLabel('monthly', 15), SW.repeatLabel('monthly', 22),
  SW.repeatLabel('monthly', null), SW.repeatLabel('weekly', null),
  SW.repeatLabel('yearly', 12),
], [
  'End of every month', 'Start of every month',
  'Every month on the 15th', 'Every month on the 22nd',
  'Every month', 'Every week', 'Every year',
]);

console.log('\n--- a day within the same month ---');
check('the end of November', SW.onDayOfMonth('2026-11-10', 31), '2026-11-30');
check('the end of a short February', SW.onDayOfMonth('2027-02-03', 31), '2027-02-28');
check('the start', SW.onDayOfMonth('2026-11-10', 1), '2026-11-01');
check('a 30th in February clamps', SW.onDayOfMonth('2027-02-01', 30), '2027-02-28');

console.log('\n--- where a paused rule picks up ---');
// Stepping once from today skipped the one still to come this month:
// resumed on 4 December, an end-of-month rule went straight to 31 January.
check('this month’s end is not skipped',
  SW.firstDueFrom('2026-08-31', 'monthly', 31, '2026-12-04'), '2026-12-31');
check('nor this month’s 1st once it has gone, which moves to the next',
  SW.firstDueFrom('2026-09-01', 'monthly', 1, '2026-12-04'), '2027-01-01');
check('a weekly rule keeps its weekday',
  SW.firstDueFrom('2026-11-02', 'weekly', null, '2026-12-04'), '2026-12-07');
check('due today is due today',
  SW.firstDueFrom('2026-11-04', 'monthly', 4, '2026-12-04'), '2026-12-04');
check('a date still ahead is left alone',
  SW.firstDueFrom('2027-01-31', 'monthly', 31, '2026-12-04'), '2027-01-31');
check('a yearly rule keeps its date',
  SW.firstDueFrom('2025-03-15', 'yearly', null, '2026-12-04'), '2027-03-15');

console.log('\n--- a new amount carries the shares with it ---');
function rows(map) {
  return Object.keys(map).map(function (id) { return { user_id: id, amount: map[id] }; });
}
function sum(list) {
  return list.reduce(function (t, r) { return t + SW.toPaise(r.amount); }, 0);
}
check('equal stays equal',
  SW.rescaleRows(rows({ a: '500.00', b: '500.00', c: '500.00' }), 300000, { equal: true }),
  rows({ a: '1000.00', b: '1000.00', c: '1000.00' }));
check('equal lands on the paise',
  SW.rescaleRows(rows({ a: '1.00', b: '1.00', c: '1.00' }), 10000, { equal: true }),
  rows({ a: '33.34', b: '33.33', c: '33.33' }));
check('exact amounts keep their proportions',
  SW.rescaleRows(rows({ a: '600.00', b: '400.00' }), 150000, {}),
  rows({ a: '900.00', b: '600.00' }));
check('a cash group goes back to whole rupees, the payer taking the drift',
  SW.rescaleRows(rows({ a: '1.00', b: '1.00', c: '1.00' }), 100000,
    { equal: true, rounding: 'rupee', payerId: 'a' }),
  rows({ a: '334.00', b: '333.00', c: '333.00' }));
check('nobody is left on nothing',
  SW.rescaleRows(rows({ a: '999.99', b: '0.01' }), 100, {}),
  rows({ a: '1.00' }));
check('no rows, no rows', SW.rescaleRows([], 5000, {}), []);

// Every rescale adds back up to the total, whatever the split looked like.
let off = 0;
let seed = 7;
function rnd(n) { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; }
for (let i = 0; i < 2000; i++) {
  const n = 1 + rnd(6);
  const map = {};
  for (let k = 0; k < n; k++) map['u' + k] = SW.rupees(1 + rnd(500000));
  const total = 1 + rnd(5000000);
  const equal = rnd(2) === 0;
  const got = SW.rescaleRows(rows(map), total, { equal: equal });
  if (sum(got) !== total) off++;
}
check('2,000 random rescales all land on the total exactly', off, 0);

console.log('\n--- who a rule may split between ---');
// Exactly who create_expense() accepts: the group's members, or you and your
// friends. Anyone else on the rule is listed, and named as gone.
const L = { me: 'me', friendIds: ['asha', 'ravi'],
            members: { flat: ['me', 'asha', 'neel'] } };
check('a group rule offers the group, you first',
  SW.ruleSplitPeople(L, 'flat', ['asha', 'me']),
  { ids: ['me', 'asha', 'neel'], gone: [] });
check('somebody who left the group is still listed, and named',
  SW.ruleSplitPeople(L, 'flat', ['me', 'ravi']),
  { ids: ['me', 'ravi', 'asha', 'neel'], gone: ['ravi'] });
check('a rule outside a group offers you and your friends',
  SW.ruleSplitPeople(L, null, ['me', 'asha']),
  { ids: ['me', 'asha', 'ravi'], gone: [] });
check('an unfriended person is gone',
  SW.ruleSplitPeople(L, null, ['me', 'neel']),
  { ids: ['me', 'neel', 'asha', 'ravi'], gone: ['neel'] });
check('a group you have left offers nobody, and you are gone from it',
  SW.ruleSplitPeople(L, 'old', ['me', 'asha']),
  { ids: ['me', 'asha'], gone: ['me', 'asha'] });
check('you are not added to a group you are not in',
  SW.ruleSplitPeople({ me: 'me', friendIds: [], members: { g: ['x', 'y'] } }, 'g', ['x']),
  { ids: ['x', 'y'], gone: [] });

console.log('\n' + (fails ? fails + ' FAILURE(S)' : 'all checks passed'));
process.exit(fails ? 1 : 0);
