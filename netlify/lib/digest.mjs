// ---------------------------------------------------------------------------
//  Digests: who is due one, and what it says
//
//  Everything here is pure — no clock, no network, no environment. The
//  scheduled function netlify/functions/digest.mjs does the fetching and the
//  sending, and hands this module plain data; tests/server-digest.test.mjs
//  runs every rule below against fixed dates.
//
//  How somebody is told, per person (profiles.email_cadence):
//
//    off       the bell and the phone only, no email at all
//    instant   one email per important event (notify-email.mjs, unchanged)
//    daily     one email a day at email_hour, the day's activity batched
//    weekly    one email on Sunday at email_hour: the week, and the balances
//    monthly   one email on the 1st at email_hour: the month, and the balances
//
//  Plus, for everybody with a phone registered, a weekly push on Sunday
//  saying what they owe and are owed — unless notify_prefs.weekly_summary is
//  false. Per-event pushes (notify-push.mjs) are untouched by any of this.
// ---------------------------------------------------------------------------

import { shell } from './mail.mjs';

export const CADENCES = ['off', 'instant', 'daily', 'weekly', 'monthly'];
export const DIGEST_CADENCES = ['daily', 'weekly', 'monthly'];

// Where the links in a digest go, relative to the site. The React app's
// routes; the push payload's `url` is opened by the service worker.
export const APP_PATHS = {
  home: '/',
  activity: '/activity',
  settings: '/settings/notifications',
};

// The weekly push goes out at the person's email_hour if they chose an email
// cadence, and at this hour otherwise.
export const WEEKLY_PUSH_HOUR = 9;
export const DEFAULT_EMAIL_HOUR = 8;

// A digest never reaches back further than this, however long ago the last
// one was: somebody switching from monthly to daily wants today, not May.
const MAX_LOOKBACK_DAYS = 35;
const WINDOW_DAYS = { digest_daily: 1, digest_weekly: 7, digest_monthly: 31, weekly_push: 7 };

// Lines in one email before the rest is summarised as "and N more".
const MAX_LINES = 12;

const DAY_MS = 24 * 3600 * 1000;

// ---- time ------------------------------------------------------------------

// The wall-clock date and hour in `tz` at the instant `now`. Intl does the
// zone arithmetic, so a zone with daylight saving works as well as India.
export function localParts(now, tz) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz || 'Asia/Kolkata',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23', weekday: 'short',
  });
  const p = {};
  for (const part of f.formatToParts(new Date(now))) p[part.type] = part.value;
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    date: p.year + '-' + p.month + '-' + p.day,
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24,
    weekday: weekdays[p.weekday],
  };
}

function clampHour(h, fallback) {
  const n = Number(h);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : fallback;
}

// The key a digest is deduplicated on in notification_log. One per day, per
// Sunday, or per month — so a run that fires twice, or a second run in the
// same hour, finds the period already claimed.
export function periodKey(kind, local) {
  if (kind === 'digest_monthly') return local.date.slice(0, 7);
  if (kind === 'digest_weekly' || kind === 'weekly_push') return 'W' + local.date;
  return local.date;
}

// Who is due what, right now.
//
//   users   [{ id, email, email_cadence, email_hour, notify_prefs }]
//   now     a Date or ISO string
//   opts    { tz, pushers: Set of user ids with a device, sent: Set of
//             'user|kind|period' already in notification_log,
//             mail: boolean, push: boolean }
//
// An email is due once the local hour has reached the person's email_hour on
// a day their cadence fires: daily every day, weekly on Sunday, monthly on
// the 1st. "Reached" rather than "equals" so a scheduled run that Netlify
// skips is caught up an hour later instead of losing the day; the claim in
// notification_log is what stops it going out twice.
//
// Returns [{ userId, kind, period, channel: 'email' | 'push' }].
export function planDigests(users, now, opts = {}) {
  const local = localParts(now, opts.tz);
  const pushers = opts.pushers || new Set();
  const sent = opts.sent || new Set();
  const mail = opts.mail !== false;
  const push = opts.push !== false;
  const out = [];

  for (const u of users || []) {
    if (!u || !u.id) continue;
    const cadence = u.email_cadence || 'off';
    const hour = clampHour(u.email_hour, DEFAULT_EMAIL_HOUR);
    const prefs = u.notify_prefs || {};

    if (mail && u.email && DIGEST_CADENCES.includes(cadence) && local.hour >= hour) {
      const kind = 'digest_' + cadence;
      const due = cadence === 'daily' ||
                  (cadence === 'weekly' && local.weekday === 0) ||
                  (cadence === 'monthly' && local.day === 1);
      const period = periodKey(kind, local);
      if (due && !sent.has(u.id + '|' + kind + '|' + period)) {
        out.push({ userId: u.id, kind, period, channel: 'email' });
      }
    }

    if (push && local.weekday === 0 && pushers.has(u.id) && prefs.weekly_summary !== false) {
      const at = DIGEST_CADENCES.includes(cadence) || cadence === 'instant'
        ? hour : WEEKLY_PUSH_HOUR;
      const period = periodKey('weekly_push', local);
      if (local.hour >= at && !sent.has(u.id + '|weekly_push|' + period)) {
        out.push({ userId: u.id, kind: 'weekly_push', period, channel: 'push' });
      }
    }
  }
  return out;
}

// The period keys that could be claimed today, so the caller can read back
// which are already in notification_log with one query.
export function periodsToday(now, tz) {
  const local = localParts(now, tz);
  return Array.from(new Set(
    ['digest_daily', 'digest_weekly', 'digest_monthly', 'weekly_push']
      .map((k) => periodKey(k, local))));
}

// Where a digest starts: the last one of this kind, or the cadence's natural
// window when there was none — never more than MAX_LOOKBACK_DAYS back.
export function digestWindow(kind, now, lastSentAt) {
  const t = new Date(now).getTime();
  const floor = t - MAX_LOOKBACK_DAYS * DAY_MS;
  const natural = t - (WINDOW_DAYS[kind] || 1) * DAY_MS;
  let since = natural;
  if (lastSentAt && kind !== 'weekly_push') {
    const last = new Date(lastSentAt).getTime();
    if (Number.isFinite(last)) since = last;
  }
  return new Date(Math.min(t, Math.max(since, floor))).toISOString();
}

// ---- money -----------------------------------------------------------------

// ₹2,340 or ₹1,00,000 or ₹12.50 — paise only when there are paise, Indian
// digit grouping, never a minus sign (the wording carries the direction).
export function rupees(v) {
  const n = Math.abs(Math.round(Number(v || 0) * 100) / 100);
  const whole = Number.isInteger(n);
  return '₹' + n.toLocaleString('en-IN', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

const cents = (v) => Math.round(Number(v || 0) * 100);

// owed: the sum of every bucket in your favour; owe: every bucket against
// you. Both positive. net is the snapshot's own overall figure.
export function totals(balances) {
  const b = balances || {};
  const buckets = []
    .concat((b.groups || []).map((g) => g.net))
    .concat((b.friends || []).map((f) => f.net))
    .concat([b.other || 0]);
  let owed = 0;
  let owe = 0;
  for (const v of buckets) {
    const c = cents(v);
    if (c > 0) owed += c; else owe -= c;
  }
  return { owed: owed / 100, owe: owe / 100, net: cents(b.net) / 100 };
}

function position(net) {
  const c = cents(net);
  if (c === 0) return 'you are square';
  return c > 0 ? 'you are owed ' + rupees(net) : 'you owe ' + rupees(net);
}

// One row per group or friend not square, biggest first, in the wording
// mail.mjs colours: "Flat 4B — you are owed ₹1,159.50".
export function balanceLines(balances) {
  const b = balances || {};
  const rows = [];
  for (const g of b.groups || []) {
    if (cents(g.net)) rows.push({ text: g.name + ' — ' + position(g.net), abs: Math.abs(g.net) });
  }
  for (const f of b.friends || []) {
    if (!cents(f.net)) continue;
    const name = f.name || 'A friend';
    rows.push({
      text: name + ' — ' + (f.net > 0 ? 'owes you ' + rupees(f.net) : 'you owe ' + rupees(f.net)),
      abs: Math.abs(f.net),
    });
  }
  if (cents(b.other)) {
    rows.push({ text: 'Other shared expenses — ' + position(b.other), abs: Math.abs(b.other) });
  }
  rows.sort((a, c) => c.abs - a.abs);
  return rows.map((r) => r.text);
}

// ---- batching --------------------------------------------------------------

const MONEY_IN_TITLE = /₹([\d,]+(?:\.\d{1,2})?)/g;

function amountOf(n) {
  if (n.amount != null && Number.isFinite(Number(n.amount))) return Number(n.amount);
  if (String(n.type).startsWith('settlement')) {
    const all = String(n.title || '').match(MONEY_IN_TITLE);
    if (all) return Number(all[all.length - 1].replace(/[₹,]/g, ''));
  }
  return null;
}

const plural = (n, one, many) => (n === 1 ? one : n + ' ' + many);

// What somebody did, N times. Only used when there is more than one: a
// single notification keeps its own title, which schema.sql already wrote
// for a person to read.
const VERB = {
  expense_added: (n) => 'added ' + plural(n, 'an expense', 'expenses'),
  added_to_expense: (n) => 'added you to ' + plural(n, 'an expense', 'expenses'),
  expense_updated: (n) => 'edited ' + plural(n, 'an expense', 'expenses'),
  expense_deleted: (n) => 'deleted ' + plural(n, 'an expense', 'expenses'),
  comment: (n) => 'left ' + plural(n, 'a comment', 'comments'),
  settlement: (n) => 'recorded ' + plural(n, 'a payment', 'payments'),
  settlement_confirmed: (n) => 'confirmed ' + plural(n, 'a payment', 'payments'),
  settlement_declined: (n) => 'did not receive ' + plural(n, 'a payment', 'payments'),
  settlement_undone: (n) => 'undid ' + plural(n, 'a payment', 'payments'),
  bill_skipped: (n) => 'skipped ' + plural(n, 'a bill', 'bills'),
  nudge: (n) => (n === 1 ? 'nudged you' : 'nudged you ' + n + ' times'),
  friend_added: () => 'added you as a friend',
  group_added: (n) => 'added you to ' + plural(n, 'a group', 'groups'),
};

// The same, for things nobody in particular did.
const SYSTEM = {
  recurring_posted: (n) => n + ' repeating expenses were added automatically',
  recurring_failed: (n) => n + ' repeating expenses could not be added',
  bill_waiting: (n) => n + ' reminders of bills waiting for an amount',
  settle_reminder: (n) => n + ' settle-up reminders',
  account_created: (n) => n + ' new accounts',
};

// Many notifications into a few lines. Rows of the same kind, by the same
// person, in the same group, become one: "Asha added 3 expenses in Flat 4B
// · ₹2,340". Newest first. Rows are
//   { id, type, title, actor_id, actor_name, group_id, group_name, amount,
//     created_at }
// Returns [{ text, count, ids, latest }].
export function groupNotifications(rows) {
  const buckets = new Map();
  for (const n of rows || []) {
    if (!n || !n.type) continue;
    const key = [n.type, n.actor_id || '', n.group_id || ''].join('|');
    let b = buckets.get(key);
    if (!b) {
      b = { type: n.type, actor: n.actor_name || '', group: n.group_name || '',
            rows: [], latest: '' };
      buckets.set(key, b);
    }
    b.rows.push(n);
    const at = String(n.created_at || '');
    if (at > b.latest) b.latest = at;
  }

  const lines = [];
  for (const b of buckets.values()) {
    b.rows.sort((x, y) => String(y.created_at || '').localeCompare(String(x.created_at || '')));
    const count = b.rows.length;
    const amounts = b.rows.map(amountOf).filter((v) => v != null);
    const sum = amounts.reduce((s, v) => s + v, 0);
    let text;

    if (count === 1) {
      text = String(b.rows[0].title || '');
      if (amounts.length && !/₹/.test(text)) text += ' · ' + rupees(sum);
    } else {
      const where = b.group ? ' in ' + b.group : '';
      if (VERB[b.type] && b.actor) {
        text = b.actor + ' ' + VERB[b.type](count) + where;
      } else if (SYSTEM[b.type]) {
        text = SYSTEM[b.type](count) + where;
      } else {
        text = String(b.rows[0].title || b.type) + ' (and ' + (count - 1) + ' more)';
      }
      if (amounts.length) text += ' · ' + rupees(sum);
    }
    lines.push({ text, count, ids: b.rows.map((r) => r.id), latest: b.latest });
  }
  lines.sort((a, c) => c.latest.localeCompare(a.latest));
  return lines;
}

// ---- the email -------------------------------------------------------------

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function dayLabel(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return DAYS[wd] + ' ' + d + ' ' + MONTHS[m - 1].slice(0, 3);
}

// The month a monthly digest reports on: the one that just ended.
function previousMonth(period) {
  const [y, m] = String(period).split('-').map(Number);
  return MONTHS[(m + 10) % 12] + (m === 1 ? ' ' + (y - 1) : '');
}

const KICKERS = { digest_daily: 'Your day', digest_weekly: 'Your week', digest_monthly: 'Your month' };

// One email for one person.
//
//   snapshot = {
//     kind:          'digest_daily' | 'digest_weekly' | 'digest_monthly'
//     period:        the notification_log period ('2026-12-22', 'W2026-12-20', '2026-12')
//     name:          the reader's name, for nothing but the greeting
//     notifications: rows as groupNotifications() takes them
//     balances:      public.digest_snapshot()'s result
//     appUrl:        the site's origin, no trailing slash
//   }
//
// Returns { subject, html, text, ids } — ids are the notifications it
// covered, to be stamped emailed_at — or null when there is nothing worth
// sending: a daily digest of a quiet day, or a weekly or monthly one with no
// activity and nothing outstanding.
export function buildDigestEmail(snapshot) {
  const s = snapshot || {};
  const kind = s.kind;
  const notes = s.notifications || [];
  const balances = s.balances || {};
  const activity = balances.activity || {};
  const grouped = groupNotifications(notes);
  const t = totals(balances);
  const owing = balanceLines(balances);
  const busy = notes.length > 0 || (activity.expenses || 0) + (activity.settlements || 0) > 0;

  if (kind === 'digest_daily' && !notes.length) return null;
  if (kind !== 'digest_daily' && !busy && t.owed === 0 && t.owe === 0) return null;

  const base = String(s.appUrl || '').replace(/\/+$/, '');
  const settingsUrl = base + APP_PATHS.settings;
  const updates = plural(notes.length, '1 update', 'updates');

  let heading;
  let subject;
  if (kind === 'digest_monthly') {
    const month = previousMonth(s.period);
    heading = month + ' is over — here is where you stand';
    subject = month + ' on SplittyWise — where you stand';
  } else if (kind === 'digest_weekly') {
    heading = 'Your week on SplittyWise';
    subject = 'Your week on SplittyWise: ' + updates;
  } else {
    heading = 'Today on SplittyWise';
    subject = 'Your day on SplittyWise: ' + updates;
  }
  if (t.net !== 0) subject += ' · ' + position(t.net);

  const hero = {
    label: 'Overall',
    value: t.net === 0 ? 'All square' : rupees(t.net),
    tone: t.net > 0 ? 'good' : t.net < 0 ? 'owe' : null,
  };
  const summary = [];
  if (t.owed) summary.push('You are owed ' + rupees(t.owed) + ' in total');
  if (t.owe) summary.push('You owe ' + rupees(t.owe) + ' in total');

  const shown = grouped.slice(0, MAX_LINES).map((l) => l.text);
  const hidden = grouped.slice(MAX_LINES).reduce((n, l) => n + l.count, 0);
  if (hidden) shown.push('…and ' + plural(hidden, '1 more update', 'more updates'));

  const sections = [];
  if (shown.length) {
    sections.push({
      heading: kind === 'digest_daily' ? 'What happened'
        : kind === 'digest_weekly' ? 'This week' : 'Since your last summary',
      lines: shown,
    });
  }
  if (kind !== 'digest_daily' && (activity.expenses || activity.settlements)) {
    const bits = [];
    if (activity.expenses) bits.push(plural(activity.expenses, '1 expense', 'expenses'));
    if (activity.settlements) bits.push(plural(activity.settlements, '1 payment', 'payments'));
    let line = bits.join(' and ');
    if (activity.share) line += ' — your share ' + rupees(activity.share);
    sections.push({ heading: 'In numbers', lines: [line] });
  }

  const body = (kind === 'digest_daily' ? dayLabel(s.period) + '. ' : '') +
    (s.name ? 'Hi ' + String(s.name).split(' ')[0] + ', here' : 'Here') +
    (kind === 'digest_daily' ? ' is what happened today.'
      : kind === 'digest_weekly' ? ' is your week.' : ' is your month.');

  const cta = { href: base + APP_PATHS.activity, label: 'Open SplittyWise' };
  const why = 'You are getting this because you chose a ' +
    (kind === 'digest_daily' ? 'daily' : kind === 'digest_weekly' ? 'weekly' : 'monthly') +
    ' email digest. Change how often, or switch email off, under ' +
    'Settings → Notifications.';

  const html = shell(heading, body, base ? cta : null, owing.length ? owing : summary, {
    kicker: KICKERS[kind] || 'Your summary',
    hero,
    sections,
    note: why,
    noteLink: base ? { href: settingsUrl, label: 'Change email settings' } : null,
  });

  const text = [heading, '', body, '',
    'Overall: ' + (t.net === 0 ? 'all square' : position(t.net)),
  ].concat(owing.length ? owing : summary)
    .concat(sections.flatMap((sec) => ['', sec.heading + ':'].concat(sec.lines.map((l) => '- ' + l))))
    .concat(base ? ['', cta.href, '', 'Change how often: ' + settingsUrl] : [])
    .join('\n');

  return { subject, html, text, ids: notes.map((n) => n.id).filter(Boolean) };
}

// ---- the weekly push ---------------------------------------------------------

const clip = (str, n) => (str.length > n ? str.slice(0, n - 1) + '…' : str);

// The Sunday push. { title, body, url, tag } — the shape notify-push.mjs
// sends and the service worker shows — or null when there is nothing to
// say: square everywhere and a quiet week.
export function buildWeeklyPush(snapshot) {
  const s = snapshot || {};
  const balances = s.balances || {};
  const activity = balances.activity || {};
  const t = totals(balances);
  const count = (activity.expenses || 0) + (activity.settlements || 0);
  if (!count && !t.owed && !t.owe) return null;

  const money = [];
  if (t.owed) money.push('You are owed ' + rupees(t.owed));
  if (t.owe) money.push((money.length ? 'you owe ' : 'You owe ') + rupees(t.owe));
  const first = money.length ? money.join(' · ') : 'You are all square';
  const second = count
    ? plural(count, '1 thing', 'things') + ' happened this week'
    : 'A quiet week';

  return {
    title: 'Your week on SplittyWise',
    body: clip(first + '\n' + second, 400),
    url: APP_PATHS.home,
    tag: 'weekly-' + String(s.period || ''),
  };
}
