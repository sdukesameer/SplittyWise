// ---------------------------------------------------------------------------
//  Phone notifications (Web Push)
//
//  Free, no app store. Works on:
//    Android  Chrome / Edge / Samsung Internet, installed or not
//    iPhone   iOS 16.4+, and ONLY when opened from the Home Screen icon —
//             Safari in a tab has no push at all, so the switch explains
//             how to install instead of failing
//    Desktop  Chrome, Edge, Firefox, Safari
//
//  A device subscribes in the browser, and the subscription is stored with
//  save_push_subscription(). From then on netlify/functions/notify-push.mjs
//  sends it every notification the bell would show. Per device, not per
//  account: switching it on here says nothing about your other phone.
// ---------------------------------------------------------------------------

window.SW = window.SW || {};

(function () {
  const KEY_URL = '/.netlify/functions/notify-push';

  const supported = 'serviceWorker' in navigator && 'PushManager' in window &&
    'Notification' in window;
  const standalone = window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  function bytes(b64) {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  async function registration() {
    if (!supported) return null;
    // getRegistration rather than .ready: .ready never resolves where the
    // worker did not register (plain http), and the switch would hang.
    return navigator.serviceWorker.getRegistration();
  }

  async function current() {
    const reg = await registration();
    return reg ? reg.pushManager.getSubscription() : null;
  }

  // 'on' | 'off' | 'denied' | 'ios-install' | 'unsupported'
  async function status() {
    if (isIOS && !standalone) return 'ios-install';
    if (!supported) return 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    try {
      return (await current()) ? 'on' : 'off';
    } catch (e) {
      return 'off';
    }
  }

  async function save(sub) {
    const j = sub.toJSON();
    const { error } = await SW.db.rpc('save_push_subscription', {
      p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_ua: navigator.userAgent,
    });
    if (error) throw new Error(error.message);
  }

  // Must run from a tap: iOS only shows the permission sheet for one.
  async function enable() {
    const res = await fetch(KEY_URL).catch(function () { return null; });
    const body = res && res.ok ? await res.json().catch(function () { return {}; }) : {};
    if (!body.publicKey) throw new Error('Phone notifications are not set up on this site yet');

    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      throw new Error(perm === 'denied'
        ? 'Notifications are blocked — allow them for SplittyWise in your phone settings'
        : 'Permission was not given');
    }

    const reg = await registration();
    if (!reg) throw new Error('The app is still installing — try again in a moment');

    let sub = await reg.pushManager.getSubscription();
    // A subscription made under a different server key cannot be used, and
    // subscribe() refuses to replace it — so drop it first.
    if (sub && sub.options && sub.options.applicationServerKey) {
      const had = new Uint8Array(sub.options.applicationServerKey);
      const want = bytes(body.publicKey);
      if (had.length !== want.length || had.some(function (b, i) { return b !== want[i]; })) {
        await sub.unsubscribe();
        sub = null;
      }
    }
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: bytes(body.publicKey),
      });
    }
    await save(sub);
  }

  async function disable() {
    const sub = await current();
    if (!sub) return;
    await SW.db.rpc('remove_push_subscription', { p_endpoint: sub.endpoint });
    await sub.unsubscribe();
  }

  // On sign-in: make sure the server knows this device belongs to whoever is
  // signed in now. Covers a browser that quietly rotated its subscription,
  // and a phone handed from one person to another.
  async function sync() {
    try {
      const sub = await current();
      if (sub && SW.user) await save(sub);
    } catch (e) { /* the switch shows the truth when it is next opened */ }
  }

  // Before signing out: this phone should stop receiving the last person's
  // notifications. Best effort — a sign-out must never be blocked by it.
  async function forget() {
    try { await disable(); } catch (e) { /* ignore */ }
  }

  /* ======================= the switch on Account ===================== */

  const SUB = {
    on: 'On for this device — expenses, payments and reminders, as they happen',
    off: 'Off on this device',
    denied: 'Blocked — allow notifications for this app in your phone settings',
    'ios-install': 'On iPhone, add SplittyWise to your Home Screen first (Share → Add to Home Screen), then open it from there',
    unsupported: 'This browser cannot receive notifications',
  };

  async function render() {
    const sw = document.getElementById('push-switch');
    if (!sw) return;
    const s = await status();
    const on = s === 'on';
    sw.classList.toggle('is-on', on);
    sw.setAttribute('aria-checked', String(on));
    sw.disabled = s === 'ios-install' || s === 'unsupported';
    document.getElementById('push-notify-sub').textContent = SUB[s];
    document.getElementById('row-push-test').hidden = !on;
  }

  document.getElementById('push-switch').addEventListener('click', async function () {
    const sw = this;
    const turnOn = !sw.classList.contains('is-on');
    sw.disabled = true;
    try {
      if (turnOn) await enable(); else await disable();
      SW.toast(turnOn ? 'Notifications on for this device' : 'Notifications off', 'ok');
    } catch (e) {
      SW.toast(e.message || 'Could not change that', 'error');
    }
    sw.disabled = false;
    render();
  });

  document.getElementById('row-push-test').addEventListener('click', async function () {
    const btn = this;
    SW.busy(btn, true);
    try {
      const { data: sess } = await SW.db.auth.getSession();
      const token = sess && sess.session && sess.session.access_token;
      const res = await fetch('/.netlify/functions/push-test', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token },
      });
      const body = await res.json().catch(function () { return {}; });
      if (res.ok) {
        SW.toast('Sent to ' + body.sent + (body.sent === 1 ? ' device' : ' devices'), 'ok');
      } else if (res.status === 404 && !body.error) {
        SW.toast('Notifications are not deployed yet on this site', 'error');
      } else {
        SW.toast(body.error || 'Could not send it', 'error');
      }
    } catch (e) {
      SW.toast('Could not reach the notification service', 'error');
    }
    SW.busy(btn, false);
  });

  SW.push = { status: status, render: render, sync: sync, forget: forget };
})();
