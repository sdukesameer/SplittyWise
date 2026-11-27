// ---------------------------------------------------------------------------
//  "Send a test notification"
//
//  Like email-test: your own actions never notify you, so adding an expense
//  yourself proves nothing. This sends one to every device of the signed-in
//  caller — and only theirs, identified from their session token, never
//  from anything in the request body.
//
//  Its own function rather than an action on notify-push, so a webhook path
//  and a user-authenticated path never share an entry point.
// ---------------------------------------------------------------------------

import { vapidFromEnv, pushToUser } from '../lib/webpush.mjs';

export default async (request) => {
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

  const bearer = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!bearer) return json({ error: 'Not signed in' }, 401);

  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY } = process.env;
  const vapid = vapidFromEnv(request);
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !vapid) {
    return json({ error: 'Phone notifications are not set up on this site. See README 4.11.' }, 501);
  }

  const who = await fetch(SUPABASE_URL.replace(/\/+$/, '') + '/auth/v1/user', {
    headers: {
      apikey: SUPABASE_ANON_KEY || SUPABASE_SERVICE_ROLE_KEY,
      Authorization: 'Bearer ' + bearer,
    },
  });
  if (!who.ok) return json({ error: 'Your session has expired — sign in again' }, 401);
  const me = await who.json();
  if (!me || !me.id) return json({ error: 'Could not identify you' }, 401);

  const r = await pushToUser(me.id, {
    title: 'Notifications are working 🎉',
    body: 'You will get one here when somebody adds an expense with you in it.',
    url: '/#/activity',
    tag: 'test',
  }, vapid, { supabaseUrl: SUPABASE_URL, serviceKey: SUPABASE_SERVICE_ROLE_KEY });

  if (!r.devices) return json({ error: 'No device of yours has notifications on' }, 404);
  if (!r.sent) return json({ error: 'The push service refused it: ' + r.reasons.join('; ') }, 502);
  return json({ ok: true, sent: r.sent, devices: r.devices });
};

function json(payload, status) {
  return new Response(JSON.stringify(payload), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json' },
  });
}
