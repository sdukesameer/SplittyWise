// Run from the repo root:  node tests/server-digest.test.mjs
//
// Email digests and the weekly push. The rules — who is due what, when, and
// what the mail says — are pure functions in netlify/lib/digest.mjs and are
// checked against fixed dates. Then the scheduled function itself is run
// against a stubbed Supabase, Brevo and push service: claim before send,
// one mail per person, a duplicate run sending nothing, a failed send
// releasing its claim, and only the scheduler being let in.

import crypto from 'node:crypto';

let fails = 0;
function check(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  const ok = g === w;
  if (!ok) fails++;
  console.log((ok ? '  PASS  ' : '  FAIL  ') + label +
    (ok ? '' : '\n         got  ' + g + '\n         want ' + w));
}

const D = await import('../netlify/lib/digest.mjs');

// Sunday 20 December 2026, 09:05 in India (03:35 UTC).
const SUNDAY_9 = new Date('2026-12-20T03:35:00Z');
// Tuesday 22 December 2026, 08:35 IST.
const TUESDAY_8 = new Date('2026-12-22T03:05:00Z');
// Friday 1 January 2027, 08:35 IST.
const FIRST_8 = new Date('2027-01-01T03:05:00Z');
const TZ = 'Asia/Kolkata';

console.log('--- local time ---');
check('Sunday morning in India', D.localParts(SUNDAY_9, TZ),
  { date: '2026-12-20', year: 2026, month: 12, day: 20, hour: 9, weekday: 0 });
check('late UTC evening is already tomorrow in India',
  D.localParts(new Date('2026-12-21T20:00:00Z'), TZ).date, '2026-12-22');
check('another timezone is honoured',
  D.localParts(SUNDAY_9, 'America/New_York').date, '2026-12-19');
check('period keys: a day, a Sunday, a month',
  ['digest_daily', 'digest_weekly', 'digest_monthly', 'weekly_push']
    .map((k) => D.periodKey(k, D.localParts(SUNDAY_9, TZ))),
  ['2026-12-20', 'W2026-12-20', '2026-12', 'W2026-12-20']);

console.log('\n--- who is due ---');
const U = (id, cadence, hour, extra = {}) => Object.assign(
  { id, email: id + '@example.com', email_cadence: cadence, email_hour: hour, notify_prefs: {} }, extra);
const kinds = (jobs) => jobs.map((j) => j.userId + ':' + j.kind).sort();

check('daily at their hour, any day',
  kinds(D.planDigests([U('a', 'daily', 8)], TUESDAY_8, { tz: TZ })), ['a:digest_daily']);
check('not before their hour',
  kinds(D.planDigests([U('a', 'daily', 9)], TUESDAY_8, { tz: TZ })), []);
check('caught up after their hour, if a run was missed',
  kinds(D.planDigests([U('a', 'daily', 7)], TUESDAY_8, { tz: TZ })), ['a:digest_daily']);
check('weekly only on Sunday',
  [kinds(D.planDigests([U('w', 'weekly', 8)], SUNDAY_9, { tz: TZ })),
   kinds(D.planDigests([U('w', 'weekly', 8)], TUESDAY_8, { tz: TZ }))],
  [['w:digest_weekly'], []]);
check('monthly only on the 1st',
  [kinds(D.planDigests([U('m', 'monthly', 8)], FIRST_8, { tz: TZ })),
   kinds(D.planDigests([U('m', 'monthly', 8)], TUESDAY_8, { tz: TZ }))],
  [['m:digest_monthly'], []]);
check('off and instant never get a digest',
  kinds(D.planDigests([U('o', 'off', 0), U('i', 'instant', 0)], TUESDAY_8, { tz: TZ })), []);
check('nobody without an address',
  kinds(D.planDigests([U('a', 'daily', 8, { email: '' })], TUESDAY_8, { tz: TZ })), []);
check('a period already in notification_log is skipped',
  kinds(D.planDigests([U('a', 'daily', 8)], TUESDAY_8,
    { tz: TZ, sent: new Set(['a|digest_daily|2026-12-22']) })), []);
check('no email planned when mail is not configured',
  kinds(D.planDigests([U('a', 'daily', 8)], TUESDAY_8, { tz: TZ, mail: false })), []);
check('a bad hour falls back to 8',
  kinds(D.planDigests([U('a', 'daily', 99)], TUESDAY_8, { tz: TZ })), ['a:digest_daily']);

const pushers = new Set(['o', 'w', 'mute', 'late']);
check('the Sunday push: everybody with a device, at their hour or 9',
  kinds(D.planDigests([
    U('o', 'off', 23),                          // off: 9 a.m., so due
    U('w', 'weekly', 8),                        // email and push both
    U('mute', 'off', 0, { notify_prefs: { weekly_summary: false } }),
    U('late', 'daily', 10),                     // their hour is 10: not yet
    U('nodevice', 'off', 0),
  ], SUNDAY_9, { tz: TZ, pushers })),
  ['o:weekly_push', 'w:digest_weekly', 'w:weekly_push']);
check('no push on a weekday',
  kinds(D.planDigests([U('o', 'off', 0)], TUESDAY_8, { tz: TZ, pushers })), []);
check('no push when push is not configured',
  kinds(D.planDigests([U('o', 'off', 0)], SUNDAY_9, { tz: TZ, pushers, push: false })), []);

console.log('\n--- the window a digest covers ---');
check('a first daily digest covers a day',
  D.digestWindow('digest_daily', TUESDAY_8, null), '2026-12-21T03:05:00.000Z');
check('a first weekly one covers a week',
  D.digestWindow('digest_weekly', SUNDAY_9, null), '2026-12-13T03:35:00.000Z');
check('otherwise it starts where the last one left off',
  D.digestWindow('digest_daily', TUESDAY_8, '2026-12-19T03:00:00Z'), '2026-12-19T03:00:00.000Z');
check('but never more than 35 days back',
  D.digestWindow('digest_monthly', TUESDAY_8, '2026-01-01T00:00:00Z'), '2026-11-17T03:05:00.000Z');
check('periods to look up today',
  D.periodsToday(SUNDAY_9, TZ), ['2026-12-20', 'W2026-12-20', '2026-12']);

console.log('\n--- money ---');
check('Indian grouping, no paise when whole',
  [D.rupees(2340), D.rupees(100000), D.rupees(12.5), D.rupees(-300), D.rupees(0)],
  ['₹2,340', '₹1,00,000', '₹12.50', '₹300', '₹0']);

const BAL = {
  net: 850,
  groups: [{ id: 'g1', name: 'Flat 4B', emoji: '🏠', net: 1159.5 },
           { id: 'g2', name: 'Goa trip', emoji: '🏖', net: -159 }],
  friends: [{ id: 'f1', name: 'Ravi', net: -208 }, { id: 'f2', name: 'Asha', net: 57.5 }],
  other: 0,
  activity: { expenses: 5, settlements: 1, share: 1234.5 },
};
check('owed and owing add up bucket by bucket',
  D.totals(BAL), { owed: 1217, owe: 367, net: 850 });
check('one line per group or friend not square, biggest first',
  D.balanceLines(BAL), [
    'Flat 4B — you are owed ₹1,159.50',
    'Ravi — you owe ₹208',
    'Goa trip — you owe ₹159',
    'Asha — owes you ₹57.50',
  ]);

console.log('\n--- batching ---');
const N = (id, type, actor, group, at, extra = {}) => Object.assign({
  id, type, title: type + ' ' + id, actor_id: actor && 'id-' + actor, actor_name: actor,
  group_id: group && 'id-' + group, group_name: group, created_at: at, amount: null,
}, extra);
const rows = [
  N('n1', 'expense_added', 'Asha', 'Flat 4B', '2026-12-22T01:00:00Z', { amount: 1000 }),
  N('n2', 'expense_added', 'Asha', 'Flat 4B', '2026-12-22T02:00:00Z', { amount: 840 }),
  N('n3', 'expense_added', 'Asha', 'Flat 4B', '2026-12-22T03:00:00Z', { amount: 500 }),
  N('n4', 'settlement', 'Ravi', null, '2026-12-21T10:00:00Z', { title: 'Ravi paid you ₹500' }),
  N('n5', 'settlement', 'Ravi', null, '2026-12-21T11:00:00Z', { title: 'Ravi paid you ₹1,250.50' }),
  N('n6', 'comment', 'Asha', 'Flat 4B', '2026-12-20T09:00:00Z', { title: 'Asha commented on "Rent"' }),
  N('n7', 'recurring_posted', null, null, '2026-12-21T00:01:00Z', { amount: 999 }),
  N('n8', 'recurring_posted', null, null, '2026-12-21T00:02:00Z', { amount: 1 }),
  N('n9', 'expense_added', 'Ravi', null, '2026-12-21T12:00:00Z',
    { title: 'Ravi added "Dinner"', amount: 600 }),
];
const g = D.groupNotifications(rows);
check('many rows become a few lines, newest first', g.map((l) => l.text), [
  'Asha added 3 expenses in Flat 4B · ₹2,340',
  'Ravi added "Dinner" · ₹600',
  'Ravi recorded 2 payments · ₹1,750.50',
  '2 repeating expenses were added automatically · ₹1,000',
  'Asha commented on "Rent"',
]);
check('every row is accounted for', g.reduce((n, l) => n + l.count, 0), rows.length);

console.log('\n--- the email ---');
const APP = 'https://splitty.example';
check('a quiet day sends nothing',
  D.buildDigestEmail({ kind: 'digest_daily', period: '2026-12-22', notifications: [],
                       balances: BAL, appUrl: APP }), null);
check('a quiet, square week sends nothing',
  D.buildDigestEmail({ kind: 'digest_weekly', period: 'W2026-12-20', notifications: [],
    balances: { net: 0, groups: [], friends: [], other: 0, activity: { expenses: 0, settlements: 0 } },
    appUrl: APP }), null);

const daily = D.buildDigestEmail({ kind: 'digest_daily', period: '2026-12-22', name: 'Md Sameer',
  notifications: rows, balances: BAL, appUrl: APP });
check('daily subject counts the updates and says where you stand',
  daily.subject, 'Your day on SplittyWise: 9 updates · you are owed ₹850');
check('the batched line is in the mail', daily.html.includes('Asha added 3 expenses in Flat 4B · ₹2,340'), true);
// mail.mjs sets "Flat 4B" and the coloured verdict on two lines of one row.
check('so are the balances, coloured as the app colours them',
  /Flat 4B<\/div><div class="m-good"[^>]*>you are owed ₹1,159.50/.test(daily.html), true);
check('it links to the notification settings',
  daily.html.includes('href="https://splitty.example/settings/notifications"'), true);
check('and the plain-text part does too',
  daily.text.includes('Change how often: https://splitty.example/settings/notifications'), true);
check('it greets by first name and dates the day', daily.html.includes('Tue 22 Dec. Hi Md, here'), true);
check('it returns the rows it covered, to stamp emailed_at', daily.ids, rows.map((r) => r.id));
check('it is one whole document with a charset', /^<!doctype html>.*<meta charset="utf-8">/.test(daily.html), true);

const hostile = D.buildDigestEmail({ kind: 'digest_daily', period: '2026-12-22',
  notifications: [N('x', 'expense_added', '<img src=x onerror=alert(1)>', null,
    '2026-12-22T01:00:00Z', { title: '<script>alert(1)</script>' })],
  balances: BAL, appUrl: APP });
check('names and titles are escaped', /<script>|<img src=x/.test(hostile.html), false);

const many = Array.from({ length: 20 }, (_, i) =>
  N('m' + i, 'expense_added', 'P' + i, null, '2026-12-22T01:' + String(i).padStart(2, '0') + ':00Z'));
const long = D.buildDigestEmail({ kind: 'digest_daily', period: '2026-12-22',
  notifications: many, balances: BAL, appUrl: APP });
check('a long day is capped, with the rest counted', long.html.includes('…and 8 more updates'), true);

const weekly = D.buildDigestEmail({ kind: 'digest_weekly', period: 'W2026-12-20',
  notifications: rows.slice(0, 3), balances: BAL, appUrl: APP });
check('weekly subject', weekly.subject, 'Your week on SplittyWise: 3 updates · you are owed ₹850');
check('weekly gives the numbers', weekly.html.includes('5 expenses and 1 payment — your share ₹1,234.50'), true);

const square = { net: 0, groups: [], friends: [], other: 0, activity: { expenses: 2, settlements: 0, share: 10 } };
const monthly = D.buildDigestEmail({ kind: 'digest_monthly', period: '2026-12',
  notifications: [], balances: square, appUrl: APP });
check('monthly on the 1st reports the month that ended',
  monthly.subject, 'November on SplittyWise — where you stand');
check('square shows as all square', monthly.html.includes('All square'), true);
check('January reports last December, with its year',
  D.buildDigestEmail({ kind: 'digest_monthly', period: '2027-01', notifications: [],
                       balances: BAL, appUrl: APP }).subject,
  'December 2026 on SplittyWise — where you stand · you are owed ₹850');

console.log('\n--- the weekly push ---');
check('what you owe and are owed, and how busy the week was',
  D.buildWeeklyPush({ balances: BAL, period: 'W2026-12-20' }), {
    title: 'Your week on SplittyWise',
    body: 'You are owed ₹1,217 · you owe ₹367\n6 things happened this week',
    url: '/',
    tag: 'weekly-W2026-12-20',
  });
check('square and quiet: no push',
  D.buildWeeklyPush({ balances: { net: 0, groups: [], friends: [], other: 0,
                                  activity: { expenses: 0, settlements: 0 } } }), null);
check('square but busy still says so',
  D.buildWeeklyPush({ balances: square, period: 'W' }).body, 'You are all square\n2 things happened this week');

// ---------------------------------------------------------------------------
//  The scheduled function, against stubs
// ---------------------------------------------------------------------------

const { generateVapidKeys } = await import('../netlify/lib/webpush.mjs');
const vapid = generateVapidKeys();
Object.assign(process.env, {
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  BREVO_API_KEY: 'brevo-key',
  EMAIL_FROM: 'sw@example.com',
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: 'mailto:sw@example.com',
  APP_URL: 'https://splitty.example',
});

const browser = crypto.createECDH('prime256v1');
browser.generateKeys();
const DEVICE = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/device-1',
  p256dh: browser.getPublicKey().toString('base64url'),
  auth: crypto.randomBytes(16).toString('base64url'),
};

const { makeHandler, config } = await import('../netlify/functions/digest.mjs');
check('scheduled at five past every hour', config, { schedule: '5 * * * *' });

const PEOPLE = [
  { id: 'u-daily', email: 'd@example.com', full_name: 'Dee', email_cadence: 'daily', email_hour: 8, notify_prefs: { comment: false } },
  { id: 'u-weekly', email: 'w@example.com', full_name: 'Wes', email_cadence: 'weekly', email_hour: 9, notify_prefs: {} },
  { id: 'u-monthly', email: 'm@example.com', full_name: 'Mo', email_cadence: 'monthly', email_hour: 8, notify_prefs: {} },
  { id: 'u-off', email: 'o@example.com', full_name: 'Oz', email_cadence: 'off', email_hour: 8, notify_prefs: {} },
];

function world({ claimable = true, brevoOk = true, logged = [], notes = null } = {}) {
  const seen = { mails: [], claims: [], releases: [], stamps: [], pushes: [], urls: [], snapshots: [] };
  globalThis.fetch = async (url, opts = {}) => {
    const u = decodeURIComponent(String(url));
    const method = opts.method || 'GET';
    const body = opts.body && typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
    seen.urls.push(method + ' ' + u);
    const json = (v, status = 200) => new Response(JSON.stringify(v), { status });

    if (u.includes('api.brevo.com')) {
      seen.mails.push({ to: body.to[0].email, subject: body.subject, html: body.htmlContent, text: body.textContent });
      return brevoOk ? json({}, 201) : new Response('quota exceeded', { status: 402 });
    }
    if (u.startsWith('https://fcm.googleapis.com/')) {
      seen.pushes.push(u);
      return new Response(null, { status: 201 });
    }
    if (u.includes('/app_settings?')) return json([{ value: { tz: 'Asia/Kolkata' } }]);
    if (u.includes('/push_subscriptions?select=user_id')) return json([{ user_id: 'u-off' }, { user_id: 'u-weekly' }]);
    if (u.includes('/push_subscriptions?user_id=eq.')) return json([DEVICE]);
    if (u.includes('/profiles?select=')) {
      const filtered = u.includes('email_cadence=in.');
      return json(PEOPLE.filter((p) => !filtered || ['daily', 'weekly', 'monthly'].includes(p.email_cadence)));
    }
    if (u.includes('/profiles?id=eq.') && method === 'PATCH') { seen.stamps.push(u); return new Response(null, { status: 204 }); }
    if (u.includes('/notification_log?period=in.')) return json(logged);
    if (u.includes('/notification_log?user_id=eq.') && method === 'GET') return json([]);
    if (u.endsWith('/notification_log') && method === 'POST') {
      seen.claims.push(body.user_id + ':' + body.kind + ':' + body.period + ':' + (opts.headers.Prefer || ''));
      return json(claimable ? [body] : [], 201);
    }
    if (u.includes('/notification_log?') && method === 'DELETE') { seen.releases.push(u); return new Response(null, { status: 204 }); }
    if (u.endsWith('/rpc/digest_snapshot')) { seen.snapshots.push(body); return json(BAL); }
    if (u.includes('/notifications?user_id=eq.') && method === 'GET') {
      if (notes) return json(notes);
      return json([
        { id: 'a1', type: 'expense_added', title: 'Asha added "Rent"', actor_id: 'x', group_id: 'g', created_at: '2026-12-20T01:00:00Z',
          actor: { full_name: 'Asha' }, group: { name: 'Flat 4B' }, expense: { amount: '1000.00' } },
        { id: 'a2', type: 'expense_added', title: 'Asha added "Wifi"', actor_id: 'x', group_id: 'g', created_at: '2026-12-20T02:00:00Z',
          actor: { full_name: 'Asha' }, group: { name: 'Flat 4B' }, expense: { amount: '840.00' } },
        { id: 'a3', type: 'comment', title: 'Asha commented', actor_id: 'x', group_id: 'g', created_at: '2026-12-20T02:30:00Z',
          actor: { full_name: 'Asha' }, group: { name: 'Flat 4B' }, expense: null },
      ]);
    }
    if (u.includes('/notifications?id=in.') && method === 'PATCH') { seen.stamps.push(u + ' ' + JSON.stringify(body)); return new Response(null, { status: 204 }); }
    throw new Error('unexpected call: ' + method + ' ' + u);
  };
  return seen;
}

const tick = (body = { next_run: '2026-12-20T04:05:00Z' }, method = 'POST') =>
  new Request('https://site.netlify.app/.netlify/functions/digest',
    method === 'POST' ? { method, body: JSON.stringify(body) } : { method });
const handler = makeHandler({ now: () => SUNDAY_9 });

console.log('\n--- only the scheduler gets in ---');
let seen = world();
check('a GET is refused', (await handler(tick(null, 'GET'))).status, 405);
check('a POST without next_run is refused', (await handler(tick({}))).status, 403);
check('a POST that is not JSON is refused',
  (await handler(new Request('https://x/', { method: 'POST', body: 'hi' }))).status, 403);
check('having sent nothing', seen.mails.length + seen.claims.length, 0);

console.log('\n--- Sunday, 9 a.m. in India ---');
seen = world();
let res = await handler(tick());
let out = await res.json();
check('the run succeeds', res.status, 200);
check('every job is claimed first, ignoring duplicates', seen.claims.sort(), [
  'u-daily:digest_daily:2026-12-20:resolution=ignore-duplicates,return=representation',
  'u-off:weekly_push:W2026-12-20:resolution=ignore-duplicates,return=representation',
  'u-weekly:digest_weekly:W2026-12-20:resolution=ignore-duplicates,return=representation',
  'u-weekly:weekly_push:W2026-12-20:resolution=ignore-duplicates,return=representation',
]);
check('the monthly person gets nothing on the 20th',
  seen.claims.some((c) => c.startsWith('u-monthly')), false);
check('one email each to the daily and weekly person',
  seen.mails.map((m) => m.to).sort(), ['d@example.com', 'w@example.com']);
const dmail = seen.mails.find((m) => m.to === 'd@example.com');
check('the expenses are batched into one line',
  dmail.html.includes('Asha added 2 expenses in Flat 4B · ₹1,840'), true);
check('a type they muted is left out', dmail.html.includes('Asha commented'), false);
check('two pushes, one per person with a device', seen.pushes.length, 2);
// The daily person muted comments; the weekly person did not.
check('the included notifications are stamped emailed_at, only while still null',
  seen.stamps.filter((s) => s.includes('/notifications?')).map((s) => s.split(' ')[0]).sort(), [
    'https://project.supabase.co/rest/v1/notifications?id=in.(a1,a2)&emailed_at=is.null',
    'https://project.supabase.co/rest/v1/notifications?id=in.(a1,a2,a3)&emailed_at=is.null',
  ]);
check('the snapshot RPC is asked with the window start',
  seen.snapshots.find((s) => s.p_user === 'u-daily'),
  { p_user: 'u-daily', p_since: '2026-12-19T03:35:00.000Z' });
check('the outcome is reported',
  out.results.map((r) => r.user + ':' + r.kind + ':' + r.outcome).sort(), [
    'u-daily:digest_daily:emailed',
    'u-off:weekly_push:pushed',
    'u-weekly:digest_weekly:emailed',
    'u-weekly:weekly_push:pushed',
  ]);

console.log('\n--- the same hour run twice ---');
seen = world({ claimable: false });
await handler(tick());
check('every claim finds the period taken, so nothing is sent',
  seen.mails.length + seen.pushes.length, 0);
check('and nothing is stamped', seen.stamps.length, 0);

seen = world({ logged: [
  { user_id: 'u-daily', kind: 'digest_daily', period: '2026-12-20' },
  { user_id: 'u-weekly', kind: 'digest_weekly', period: 'W2026-12-20' },
  { user_id: 'u-weekly', kind: 'weekly_push', period: 'W2026-12-20' },
  { user_id: 'u-off', kind: 'weekly_push', period: 'W2026-12-20' },
] });
await handler(tick());
check('what the log already shows is not even claimed again', seen.claims.length, 0);

console.log('\n--- the mail provider refuses ---');
seen = world({ brevoOk: false });
res = await handler(tick());
out = await res.json();
check('the claims for the failed mails are released, so a later run retries',
  seen.releases.map((u) => u.split('kind=eq.')[1].split('&')[0]).sort(), ['digest_daily', 'digest_weekly']);
check('nothing is stamped emailed_at',
  seen.stamps.filter((s) => s.includes('/notifications?')).length, 0);
check('the failures are reported with their reason',
  out.results.filter((r) => r.outcome === 'failed').every((r) => /quota exceeded/.test(r.reason)), true);

console.log('\n--- a day with only muted news ---');
seen = world({ notes: [
  { id: 'c1', type: 'comment', title: 'Asha commented', actor_id: 'x', created_at: '2026-12-20T02:30:00Z',
    actor: { full_name: 'Asha' }, group: null, expense: null },
] });
await handler(tick());
check('the daily person gets no mail', seen.mails.some((m) => m.to === 'd@example.com'), false);
check('and the day stays claimed, so it is not retried every hour',
  seen.releases.some((u) => u.includes('u-daily')), false);

console.log('\n--- unconfigured ---');
const keep = { ...process.env };
delete process.env.BREVO_API_KEY;
delete process.env.VAPID_PUBLIC_KEY;
seen = world();
check('with neither mail nor push set up it does nothing', (await handler(tick())).status, 204);
check('and calls nobody', seen.urls.length, 0);
Object.assign(process.env, keep);
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
check('nor without the service key', (await handler(tick())).status, 204);
Object.assign(process.env, keep);

console.log('\n' + (fails ? fails + ' FAILURE(S)' : 'all checks passed'));
process.exit(fails ? 1 : 0);
