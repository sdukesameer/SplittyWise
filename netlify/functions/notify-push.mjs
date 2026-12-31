// ---------------------------------------------------------------------------
//  Phone notifications
//
//  The push twin of notify-email. A second Supabase Database Webhook on
//  INSERT into public.notifications POSTs each new row here, and this sends
//  it to every device that person has switched notifications on for —
//  Android, desktop, and iPhone (iOS 16.4+, app added to the Home Screen).
//
//  GET returns the VAPID public key, which the app needs to subscribe. It is
//  public by design, and serving it from here keeps the whole setup in
//  Netlify's environment rather than half of it in js/config.js.
//
//  What it sends: every notification the bell would show, minus the types
//  muted under Account → Notifications. Unlike email there is no "important
//  ones only" filter — a push is the bell, just on the lock screen, and
//  being on a device at all is the opt-in. Your own actions arrive already
//  read and are skipped, same as email.
//
//  Setup is in README section 4.11. Without the environment variables this
//  replies 204 and does nothing.
// ---------------------------------------------------------------------------

import { vapidFromEnv, pushToUser } from '../lib/webpush.mjs';

// Lock-screen text has a few lines at most, and the whole encrypted message
// must stay under the push services' 4 KB.
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export function message(row) {
  return {
    title: clip(String(row.title || 'SplittyWise'), 120),
    // A reminder's facts are joined with " · " for the feed; on a lock
    // screen they read better a line each.
    body: clip(String(row.body || '').split(' · ').filter(Boolean).join('\n'), 400),
    // A rule that could not post is fixed on the rules page, not on any
    // one expense.
    url: row.type === 'recurring_failed' ? '/recurring'
      // Straight to the form for that bill's amount.
      : row.bill_id ? '/bill/' + row.bill_id
      : row.expense_id ? '/expense/' + row.expense_id
      : row.group_id ? '/groups/' + row.group_id
      : '/activity',
    // Each morning's reminder replaces yesterday's on the lock screen.
    // Without renotify a replacement makes no sound.
    tag: row.bill_id ? 'bill-' + row.bill_id : 'n-' + row.id,
    ...(row.bill_id && { renotify: true }),
  };
}

// The unread count for the app icon, by the same rule as the bell
// (showsNotification in src/lib/app-data.tsx). Undefined when it cannot be
// read: the phone then keeps the number it has, and is still notified.
async function unreadCount(rest, headers, userId, prefs) {
  try {
    const res = await fetch(
      rest + '/notifications?user_id=eq.' + encodeURIComponent(userId) +
        '&is_read=eq.false&select=type,actor_id&limit=500',
      { headers }
    );
    if (!res.ok) return undefined;
    return (await res.json()).filter((n) => prefs[n.type] !== false &&
      (n.actor_id !== userId || prefs.own_actions !== false)).length;
  } catch (e) {
    return undefined;
  }
}

export default async (request) => {
  const vapid = vapidFromEnv(request);

  if (request.method === 'GET') {
    return new Response(JSON.stringify({ publicKey: vapid ? vapid.publicKey : null }), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }
  if (request.method !== 'POST') return new Response('GET or POST only', { status: 405 });

  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, WEBHOOK_SECRET } = process.env;

  // Not configured yet: succeed quietly so the webhook does not retry.
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !vapid) {
    return new Response(null, { status: 204 });
  }

  // A public URL that sends notifications must prove the caller is the
  // database, or anyone could buzz anyone's phone.
  if (!WEBHOOK_SECRET || request.headers.get('x-webhook-secret') !== WEBHOOK_SECRET) {
    return new Response('Forbidden', { status: 403 });
  }

  let payload;
  try {
    payload = await request.json();
  } catch (e) {
    return new Response('Bad payload', { status: 400 });
  }

  // New rows only — see notify-email for why an UPDATE carries nothing new.
  if (payload.type && payload.type !== 'INSERT') return new Response(null, { status: 204 });

  const row = payload.record;
  if (!row || !row.user_id || !row.id) return new Response(null, { status: 204 });
  if (row.is_read) return new Response(null, { status: 204 });

  const rest = SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1';
  const headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: 'Bearer ' + SUPABASE_SERVICE_ROLE_KEY,
    'Content-Type': 'application/json',
  };

  const who = await fetch(
    rest + '/profiles?id=eq.' + encodeURIComponent(row.user_id) + '&select=notify_prefs',
    { headers }
  );
  if (!who.ok) return new Response('Lookup failed', { status: 502 });
  const profile = (await who.json())[0];
  if (!profile) return new Response(null, { status: 204 });

  // The same per-type switches as the bell and email.
  if ((profile.notify_prefs || {})[row.type] === false) return new Response(null, { status: 204 });

  // Claim the row first: a webhook can be delivered twice, and two
  // deliveries must not mean two buzzes. Only one caller can move
  // pushed_at off null.
  const claim = await fetch(
    rest + '/notifications?id=eq.' + encodeURIComponent(row.id) + '&pushed_at=is.null',
    {
      method: 'PATCH',
      headers: Object.assign({}, headers, { Prefer: 'return=representation' }),
      body: JSON.stringify({ pushed_at: new Date().toISOString() }),
    }
  );
  const claimed = claim.ok ? await claim.json().catch(() => []) : [];
  if (!Array.isArray(claimed) || !claimed.length) return new Response(null, { status: 204 });

  const badge = await unreadCount(rest, headers, row.user_id, profile.notify_prefs || {});
  const result = await pushToUser(row.user_id, { ...message(row), badge }, vapid, {
    supabaseUrl: SUPABASE_URL,
    serviceKey: SUPABASE_SERVICE_ROLE_KEY,
  });

  if (result.sent === 0) {
    // Nothing reached a device — no devices, or every send failed. Put the
    // claim back so pushed_at only ever means "a phone actually got it",
    // and so a retry can have another go.
    await fetch(rest + '/notifications?id=eq.' + encodeURIComponent(row.id), {
      method: 'PATCH',
      headers: Object.assign({}, headers, { Prefer: 'return=minimal' }),
      body: JSON.stringify({ pushed_at: null }),
    }).catch(() => {});

    if (result.failed || result.lookupFailed) {
      // Surfaced in Netlify's function log rather than swallowed.
      return new Response(result.reasons.join('; '), { status: 502 });
    }
  }

  return new Response(null, { status: 204 });
};
