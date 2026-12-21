// ---------------------------------------------------------------------------
//  Email digests and the weekly push
//
//  A Netlify Scheduled Function, run at five past every hour (UTC). Each run
//  asks netlify/lib/digest.mjs who is due something now, in the app's own
//  timezone (app_settings 'timezone', Asia/Kolkata unless an admin changed
//  it), and for each of them:
//
//    daily / weekly / monthly email   one mail batching every notification
//                                     not yet emailed since their last digest,
//                                     plus where they stand (weekly, monthly)
//    weekly push (Sundays)            what they owe and are owed, and how much
//                                     happened this week
//
//  Each send is claimed first in public.notification_log, keyed on (user,
//  kind, period): the insert ignores duplicates, and only a caller whose
//  insert returned a row sends. Two runs in one hour, or a retry, cannot mail
//  anybody twice. A failed send deletes its claim so a later run can retry.
//
//  Talks to Supabase over REST with the service key, the same as the other
//  functions. Balances come from public.digest_snapshot(), which only the
//  service role may call. Setup is in README 4.12. Without SUPABASE_URL and
//  the service key, or with neither mail nor push configured, it does nothing.
// ---------------------------------------------------------------------------

import { mailConfigured, sendMail, siteUrl } from '../lib/mail.mjs';
import { vapidFromEnv, pushToUser } from '../lib/webpush.mjs';
import {
  planDigests, periodsToday, digestWindow, localParts,
  buildDigestEmail, buildWeeklyPush,
} from '../lib/digest.mjs';

export const config = { schedule: '5 * * * *' };

// How many people are worked on at once. Netlify gives a scheduled function
// thirty seconds; a handful in parallel keeps a few hundred well inside it
// without hammering Brevo.
const CONCURRENCY = 4;

async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]).catch((e) => ({ error: String(e && e.message || e) }));
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

export function makeHandler({ now: clock = () => new Date() } = {}) {
  return async (request) => {
    if (request.method !== 'POST') return new Response('POST only', { status: 405 });

    // Netlify invokes a scheduled function with a POST whose JSON body
    // carries next_run. Anything else is somebody who found the URL.
    // (Published scheduled functions cannot be called by URL at all; this is
    // the second lock, for deploy previews and local dev.)
    let body = null;
    try { body = await request.json(); } catch (e) { body = null; }
    if (!body || typeof body !== 'object' || !body.next_run) {
      return new Response('Forbidden', { status: 403 });
    }

    const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return new Response(null, { status: 204 });

    const mail = mailConfigured();
    const vapid = vapidFromEnv(request);
    if (!mail && !vapid) return new Response(null, { status: 204 });

    const now = clock();
    const nowIso = new Date(now).toISOString();
    const rest = SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1';
    const headers = {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: 'Bearer ' + SUPABASE_SERVICE_ROLE_KEY,
      'Content-Type': 'application/json',
    };
    const get = async (path) => {
      const r = await fetch(rest + path, { headers });
      if (!r.ok) throw new Error('GET ' + path.split('?')[0] + ' ' + r.status);
      return r.json();
    };

    // The app's timezone, which decides what "8 a.m." and "Sunday" mean.
    let tz = 'Asia/Kolkata';
    try {
      const rows = await get('/app_settings?key=eq.timezone&select=value');
      if (rows[0] && rows[0].value && rows[0].value.tz) tz = rows[0].value.tz;
    } catch (e) { /* the default is right for this app */ }
    const local = localParts(now, tz);
    const sunday = local.weekday === 0;

    // Only people who could be due something. On a Sunday with push set up
    // that is everybody with a device as well.
    let pushers = new Set();
    let users;
    try {
      if (sunday && vapid) {
        const subs = await get('/push_subscriptions?select=user_id');
        pushers = new Set(subs.map((s) => s.user_id));
      }
      const select = 'select=id,email,full_name,email_cadence,email_hour,notify_prefs';
      users = await get('/profiles?' + select +
        (pushers.size ? '' : '&email_cadence=in.(daily,weekly,monthly)'));
    } catch (e) {
      return new Response('Lookup failed: ' + e.message, { status: 502 });
    }

    // What has already gone out today, in one read, so a run late in the day
    // is mostly no-ops rather than a claim attempt per person.
    const sent = new Set();
    try {
      const periods = periodsToday(now, tz).map(encodeURIComponent).join(',');
      for (const r of await get('/notification_log?period=in.(' + periods + ')' +
                                '&select=user_id,kind,period')) {
        sent.add(r.user_id + '|' + r.kind + '|' + r.period);
      }
    } catch (e) { /* the claim still stops a duplicate */ }

    const jobs = planDigests(users, now, { tz, pushers, sent, mail, push: !!vapid });
    const byId = new Map(users.map((u) => [u.id, u]));
    const appUrl = siteUrl(request);

    const claim = async (job) => {
      const r = await fetch(rest + '/notification_log', {
        method: 'POST',
        headers: Object.assign({}, headers, {
          Prefer: 'resolution=ignore-duplicates,return=representation',
        }),
        body: JSON.stringify({ user_id: job.userId, kind: job.kind, period: job.period }),
      });
      if (!r.ok) return false;
      const rows = await r.json().catch(() => []);
      return Array.isArray(rows) && rows.length > 0;
    };
    const release = (job) => fetch(rest + '/notification_log?user_id=eq.' +
      encodeURIComponent(job.userId) + '&kind=eq.' + job.kind +
      '&period=eq.' + encodeURIComponent(job.period), {
      method: 'DELETE',
      headers: Object.assign({}, headers, { Prefer: 'return=minimal' }),
    }).catch(() => {});

    const snapshot = async (userId, since) => {
      const r = await fetch(rest + '/rpc/digest_snapshot', {
        method: 'POST', headers,
        body: JSON.stringify({ p_user: userId, p_since: since }),
      });
      if (!r.ok) throw new Error('digest_snapshot ' + r.status);
      return r.json();
    };

    const run = async (job) => {
      const user = byId.get(job.userId);
      if (!(await claim(job))) return { job, outcome: 'already claimed' };

      try {
        if (job.channel === 'push') {
          const balances = await snapshot(job.userId, digestWindow(job.kind, now, null));
          const payload = buildWeeklyPush({ balances, period: job.period });
          if (!payload) return { job, outcome: 'nothing to say' };
          const res = await pushToUser(job.userId, payload, vapid, {
            supabaseUrl: SUPABASE_URL, serviceKey: SUPABASE_SERVICE_ROLE_KEY,
          });
          if (res.sent === 0 && (res.failed || res.lookupFailed)) {
            await release(job);
            return { job, outcome: 'failed', reason: res.reasons.join('; ') };
          }
          return { job, outcome: res.sent ? 'pushed' : 'no devices' };
        }

        // Where the last digest of this kind left off.
        const last = await get('/notification_log?user_id=eq.' + encodeURIComponent(job.userId) +
          '&kind=eq.' + job.kind + '&period=neq.' + encodeURIComponent(job.period) +
          '&order=sent_at.desc&limit=1&select=sent_at');
        const since = digestWindow(job.kind, now, last[0] && last[0].sent_at);

        // Everything not yet emailed since then — read or not, because
        // having seen it in the app is no reason to leave it out of the
        // record — except the person's own actions and muted types.
        const uid = encodeURIComponent(job.userId);
        const rows = await get('/notifications?user_id=eq.' + uid +
          '&emailed_at=is.null&created_at=gte.' + encodeURIComponent(since) +
          '&or=(actor_id.is.null,actor_id.neq.' + uid + ')' +
          '&order=created_at.desc&limit=200' +
          '&select=id,type,title,body,actor_id,group_id,expense_id,created_at,' +
          'actor:profiles!notifications_actor_id_fkey(full_name),' +
          'group:groups(name),expense:expenses(amount)');
        const prefs = (user && user.notify_prefs) || {};
        const notifications = rows
          .filter((n) => prefs[n.type] !== false)
          .map((n) => ({
            id: n.id, type: n.type, title: n.title, body: n.body,
            actor_id: n.actor_id, group_id: n.group_id, expense_id: n.expense_id,
            created_at: n.created_at,
            actor_name: n.actor && n.actor.full_name || '',
            group_name: n.group && n.group.name || '',
            amount: n.expense && n.expense.amount != null ? Number(n.expense.amount) : null,
          }));

        const balances = await snapshot(job.userId, since);
        const built = buildDigestEmail({
          kind: job.kind, period: job.period, name: user && user.full_name,
          notifications, balances, appUrl,
        });
        // Nothing worth a mail: the claim stays, so the period is done.
        if (!built) return { job, outcome: 'nothing to say' };

        const res = await sendMail({
          to: user.email, name: user.full_name,
          subject: built.subject, html: built.html, text: built.text,
        });
        if (!res.ok) {
          await release(job);
          return { job, outcome: 'failed', reason: res.reason };
        }

        // Stamp what it covered, so the next digest starts after it and an
        // 'instant' switch later does not re-send it.
        if (built.ids.length) {
          await fetch(rest + '/notifications?id=in.(' + built.ids.map(encodeURIComponent).join(',') + ')' +
            '&emailed_at=is.null', {
            method: 'PATCH',
            headers: Object.assign({}, headers, { Prefer: 'return=minimal' }),
            body: JSON.stringify({ emailed_at: nowIso }),
          }).catch(() => {});
        }
        await fetch(rest + '/profiles?id=eq.' + uid, {
          method: 'PATCH',
          headers: Object.assign({}, headers, { Prefer: 'return=minimal' }),
          body: JSON.stringify({ last_email_at: nowIso }),
        }).catch(() => {});
        return { job, outcome: 'emailed', count: built.ids.length };
      } catch (e) {
        await release(job);
        return { job, outcome: 'failed', reason: String(e && e.message || e) };
      }
    };

    const results = await pool(jobs, CONCURRENCY, run);
    const summary = {
      at: nowIso, tz, local: local.date + ' ' + local.hour + 'h', due: jobs.length,
      results: results.map((r) => ({
        user: r.job && r.job.userId, kind: r.job && r.job.kind,
        outcome: r.outcome || 'failed', reason: r.reason || r.error || undefined,
      })),
    };
    // Failures go to the function log with their reason, the same as the
    // webhooks: a spent Brevo quota should be findable.
    const failed = summary.results.filter((r) => r.outcome === 'failed');
    if (failed.length) console.error('digest failures', JSON.stringify(failed));
    return new Response(JSON.stringify(summary), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };
}

export default makeHandler();
