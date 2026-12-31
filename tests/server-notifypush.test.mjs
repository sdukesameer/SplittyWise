// Run from the repo root:  node tests/server-notifypush.test.mjs
//
// Phone notifications, actually run. Web Push is written out by hand with
// node:crypto (netlify/lib/webpush.mjs), so the encryption is checked by
// decrypting it the way a phone would, and the VAPID token by verifying its
// signature — a mistake in either would otherwise fail silently, as every
// push service simply drops what it cannot read.
import crypto from 'node:crypto';

let fails = 0;
function check(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  const ok = g === w;
  if (!ok) fails++;
  console.log((ok ? '  PASS  ' : '  FAIL  ') + label +
    (ok ? '' : '\n         got  ' + g + '\n         want ' + w));
}

const { generateVapidKeys, encryptPayload, vapidHeader } = await import('../netlify/lib/webpush.mjs');
const b64u = (b) => Buffer.from(b).toString('base64url');

// A phone: its key pair and auth secret, as PushManager.subscribe() makes.
function phone() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) } };
}

// RFC 8291 from the receiving side.
function decrypt(body, device) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const sealed = body.subarray(21 + idlen);
  const shared = device.ecdh.computeSecret(asPublic);
  const hkdf = (ikm, s, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n));
  const ikm = hkdf(shared, device.auth,
    Buffer.concat([Buffer.from('WebPush: info\0'), device.ecdh.getPublicKey(), asPublic]), 32);
  const cek = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
  check('the padding delimiter marks the last record', plain[plain.length - 1], 2);
  return plain.subarray(0, plain.length - 1).toString('utf8');
}

console.log('\n--- encryption ---');
{
  const device = phone();
  const text = JSON.stringify({ title: 'Ali added "Chai ☕"', body: 'Your share is ₹50.00' });
  const body = encryptPayload(text, device.keys);
  check('a phone can decrypt it, emoji and ₹ intact', decrypt(body, device), text);
  check('record size is 4096', body.readUInt32BE(16), 4096);
  check('the sender key is an uncompressed P-256 point', [body[20], body[21]], [65, 4]);

  const other = phone();
  let refused = false;
  try { decrypt(body, other); } catch (e) { refused = true; }
  check('a different phone cannot', refused, true);

  check('two sends of the same text differ (fresh salt and key)',
    encryptPayload(text, device.keys).equals(encryptPayload(text, device.keys)), false);

  let bad = false;
  try { encryptPayload('x', { p256dh: 'AAAA', auth: 'AAAA' }); } catch (e) { bad = true; }
  check('nonsense keys are refused rather than sent', bad, true);
}

console.log('\n--- VAPID ---');
const vapidKeys = generateVapidKeys();
const vapid = { ...vapidKeys, subject: 'https://splitty.example' };
{
  const endpoint = 'https://web.push.apple.com/QGuQyavXutnMH8ZB';
  const now = Date.UTC(2026, 10, 27);
  const h = vapidHeader(endpoint, vapid, now);
  const m = h.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  check('header shape is "vapid t=…, k=…"', Boolean(m), true);
  const [, head, claims, sig, k] = m;
  check('k is the public key', k, vapidKeys.publicKey);
  const c = JSON.parse(Buffer.from(claims, 'base64url'));
  check('audience is the push service origin', c.aud, 'https://web.push.apple.com');
  check('expires within 24 hours', c.exp - now / 1000 > 0 && c.exp - now / 1000 <= 86400, true);
  check('subject is passed through', c.sub, 'https://splitty.example');
  check('alg is ES256', JSON.parse(Buffer.from(head, 'base64url')).alg, 'ES256');

  const pub = Buffer.from(vapidKeys.publicKey, 'base64url');
  const key = crypto.createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) },
    format: 'jwk',
  });
  check('the signature verifies against the public key',
    crypto.verify('sha256', Buffer.from(head + '.' + claims),
      { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), true);
}

console.log('\n--- the webhook ---');

Object.assign(process.env, {
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  WEBHOOK_SECRET: 'shh',
  VAPID_PUBLIC_KEY: vapidKeys.publicKey,
  VAPID_PRIVATE_KEY: vapidKeys.privateKey,
});

const notify = (await import('../netlify/functions/notify-push.mjs')).default;

const NOTIF = {
  id: 'n-2', user_id: 'u-1', actor_id: 'u-9', type: 'expense_added',
  title: 'Ali added "Groceries"', body: 'Your share is ₹250.00 of ₹500.00',
  group_id: 'g-1', expense_id: 'e-7', is_read: false,
};

const good = phone();
const goneDevice = phone();

function world({ claimable = true, prefs = {}, devices = null, statusFor = {}, unread = [] } = {}) {
  const subs = devices || [
    { endpoint: 'https://fcm.googleapis.com/fcm/send/good', ...good.keys },
    { endpoint: 'https://fcm.googleapis.com/fcm/send/gone', ...goneDevice.keys },
  ];
  const seen = { pushes: [], deleted: [], claims: [], releases: [] };

  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const method = opts.method || 'GET';
    if (u.startsWith('https://fcm.googleapis.com/')) {
      seen.pushes.push({ url: u, headers: opts.headers, body: opts.body });
      const status = statusFor[u] || (u.endsWith('/gone') ? 410 : 201);
      return new Response(status < 300 ? null : 'nope', { status });
    }
    if (u.includes('/profiles?id=eq.')) {
      return new Response(JSON.stringify([{ notify_prefs: prefs }]), { status: 200 });
    }
    if (u.includes('/push_subscriptions?user_id=eq.')) {
      return new Response(JSON.stringify(subs), { status: 200 });
    }
    if (u.includes('/push_subscriptions?endpoint=eq.') && method === 'DELETE') {
      seen.deleted.push(decodeURIComponent(u.split('endpoint=eq.')[1]));
      return new Response(null, { status: 204 });
    }
    if (u.includes('/notifications?') && method === 'PATCH') {
      const body = JSON.parse(opts.body);
      if (body.pushed_at === null) { seen.releases.push(u); return new Response(null, { status: 204 }); }
      seen.claims.push(u);
      return new Response(JSON.stringify(claimable ? [{ id: NOTIF.id }] : []), { status: 200 });
    }
    if (u.includes('/notifications?user_id=eq.') && method === 'GET') {
      if (!unread) return new Response('down', { status: 500 });
      return new Response(JSON.stringify(unread), { status: 200 });
    }
    throw new Error('unexpected call: ' + method + ' ' + u);
  };
  return seen;
}

const post = (record, { secret = 'shh', type = 'INSERT' } = {}) => new Request(
  'https://splitty.example/.netlify/functions/notify-push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-webhook-secret': secret },
    body: JSON.stringify({ type, record }),
  });

{
  const res = await notify(new Request('https://splitty.example/.netlify/functions/notify-push'));
  check('GET hands out the public key', (await res.json()).publicKey, vapidKeys.publicKey);
}
{
  const seen = world();
  const res = await notify(post(NOTIF, { secret: 'wrong' }));
  check('a wrong secret is refused', [res.status, seen.pushes.length], [403, 0]);
}
{
  const seen = world();
  const res = await notify(post(NOTIF));
  check('an expense added reaches every device', [res.status, seen.pushes.length], [204, 2]);

  const p = seen.pushes.find((x) => x.url.endsWith('/good'));
  const msg = JSON.parse(decrypt(p.body, good));
  check('the phone reads the title and body', [msg.title, msg.body],
    ['Ali added "Groceries"', 'Your share is ₹250.00 of ₹500.00']);
  check('tapping it opens the expense', msg.url, '/expense/e-7');
  check('sent as aes128gcm with a TTL', [p.headers['Content-Encoding'], Number(p.headers.TTL) > 0],
    ['aes128gcm', true]);
  check('a device the push service reports gone is deleted', seen.deleted,
    ['https://fcm.googleapis.com/fcm/send/gone']);
  check('the row was claimed and kept', [seen.claims.length, seen.releases.length], [1, 0]);
}
{
  const read = async (opts) => {
    const seen = world(opts);
    await notify(post(NOTIF));
    return JSON.parse(decrypt(seen.pushes.find((x) => x.url.endsWith('/good')).body, good)).badge;
  };
  const unread = [{ type: 'expense_added', actor_id: 'u-9' }, { type: 'comment', actor_id: 'u-9' },
    { type: 'recurring_posted', actor_id: null }, { type: 'settlement', actor_id: 'u-1' }];
  check('it carries the unread count for the app icon', await read({ unread }), 4);
  check('counted as the bell does: muted kinds and own actions left out',
    await read({ unread, prefs: { comment: false, own_actions: false } }), 2);
  check('a count that cannot be read is left out, and the push still goes', await read({ unread: null }), undefined);
}
{
  // The service worker itself, with a stand-in for the browser around it.
  const { readFileSync } = await import('node:fs');
  const handlers = {}, set = [];
  let shown = 0;
  const self = {
    addEventListener: (k, f) => { handlers[k] = f; },
    registration: { showNotification: async () => { shown++; } },
    navigator: { setAppBadge: async (n) => { set.push(n); }, clearAppBadge: async () => { set.push('clear'); } },
  };
  new Function('self', readFileSync('public/sw.js', 'utf8'))(self);
  const push = async (data) => {
    let done;
    handlers.push({ data: { json: () => data }, waitUntil: (p) => { done = p; } });
    await done;
  };
  await push({ title: 'a', badge: 3 });
  await push({ title: 'b', badge: 0 });
  await push({ title: 'c' });
  check('the service worker sets, clears or leaves the icon badge', set, [3, 'clear']);
  delete self.navigator.setAppBadge;
  await push({ title: 'd', badge: 2 });
  check('and shows the notification either way', shown, 4);
}
{
  // A page from before the React rebuild cannot reload itself, so the new
  // service worker does it. Pages from any later build are left alone.
  const { readFileSync } = await import('node:fs');
  const activate = async (cached) => {
    const handlers = {}, moved = [], dropped = [];
    const self = {
      addEventListener: (k, f) => { handlers[k] = f; },
      clients: { claim: async () => {}, matchAll: async () => [{ url: '/x', navigate: async (u) => { moved.push(u); } }] },
    };
    const caches = { keys: async () => cached, delete: async (k) => { dropped.push(k); } };
    new Function('self', 'caches', readFileSync('public/sw.js', 'utf8'))(self, caches);
    let done;
    handlers.activate({ waitUntil: (p) => { done = p; } });
    await done;
    return [moved.length, dropped.length];
  };
  check('a page from the old app is reloaded into the new one', await activate(['splittywise-v37']), [1, 1]);
  check('a page from a recent build is not', await activate(['splittywise-abc123']), [0, 1]);
}
{
  const seen = world({ claimable: false });
  await notify(post(NOTIF));
  check('a webhook delivered twice buzzes once', seen.pushes.length, 0);
}
{
  const seen = world();
  await notify(post({ ...NOTIF, is_read: true }));
  check('your own action (already read) sends nothing', seen.pushes.length, 0);
}
{
  const seen = world({ prefs: { expense_added: false } });
  await notify(post(NOTIF));
  check('a muted type sends nothing', [seen.pushes.length, seen.claims.length], [0, 0]);
}
{
  const seen = world();
  await notify(post(NOTIF, { type: 'UPDATE' }));
  check('an UPDATE event sends nothing', seen.pushes.length, 0);
}
{
  const seen = world({ devices: [] });
  const res = await notify(post(NOTIF));
  check('nobody with a device: claim is put back, no error',
    [res.status, seen.releases.length], [204, 1]);
}
{
  const seen = world({
    devices: [{ endpoint: 'https://fcm.googleapis.com/fcm/send/broken', ...good.keys }],
    statusFor: { 'https://fcm.googleapis.com/fcm/send/broken': 500 },
  });
  const res = await notify(post(NOTIF));
  check('every send failing: claim put back and a 502 for the log',
    [res.status, seen.releases.length, seen.deleted.length], [502, 1, 0]);
}
{
  const seen = world();
  await notify(post({ ...NOTIF, type: 'settle_reminder', expense_id: null,
    body: 'You owe ₹120.00 · Ravi is not square · 3 new expenses' }));
  const msg = JSON.parse(decrypt(seen.pushes.find((x) => x.url.endsWith('/good')).body, good));
  check('a reminder\'s facts go one per line, and it opens the group',
    [msg.body, msg.url], ['You owe ₹120.00\nRavi is not square\n3 new expenses', '/groups/g-1']);
}
{
  // A rule posting itself at midnight: unread, no actor, so it does buzz —
  // unlike the read copy create_expense writes for whoever set it up.
  const seen = world();
  await notify(post({ ...NOTIF, type: 'recurring_posted', actor_id: null,
    title: 'Added for you: "December flat rent"',
    body: '₹45,000 in Flat 4B · your share ₹15,000 · next on 31 Jan' }));
  const msg = JSON.parse(decrypt(seen.pushes.find((x) => x.url.endsWith('/good')).body, good));
  check('a repeating expense posting itself buzzes, and opens the expense',
    [msg.title, msg.url], ['Added for you: "December flat rent"', '/expense/e-7']);
}
{
  const seen = world();
  await notify(post({ ...NOTIF, type: 'recurring_failed', actor_id: null, expense_id: null,
    title: 'Could not add "Gym December"', body: 'It was due on 1 Jan · Open Account' }));
  const msg = JSON.parse(decrypt(seen.pushes.find((x) => x.url.endsWith('/good')).body, good));
  check('one that could not post opens the rules, where it is fixed',
    msg.url, '/recurring');
}
{
  const seen = world();
  await notify(post({ ...NOTIF, type: 'bill_waiting', actor_id: null, expense_id: null, bill_id: 'b-1',
    title: 'How much was "Electricity"?', body: 'Due today · in Flat 4B' }));
  const msg = JSON.parse(decrypt(seen.pushes.find((x) => x.url.endsWith('/good')).body, good));
  check('a bill waiting opens its form, and replaces yesterday\'s reminder',
    [msg.url, msg.tag, msg.renotify], ['/bill/b-1', 'bill-b-1', true]);
}
{
  const seen = world({ prefs: { recurring_posted: false } });
  await notify(post({ ...NOTIF, type: 'recurring_posted', actor_id: null }));
  check('and can be muted like any other type', seen.pushes.length, 0);
}
{
  delete process.env.VAPID_PRIVATE_KEY;
  const seen = world();
  const res = await notify(post(NOTIF));
  check('unconfigured: quiet 204, nothing sent', [res.status, seen.pushes.length], [204, 0]);
}

console.log('\n' + (fails ? fails + ' FAILED' : 'all passed'));
process.exit(fails ? 1 : 0);
