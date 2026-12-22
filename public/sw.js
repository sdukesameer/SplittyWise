/* ---------------------------------------------------------------------------
   Service worker

   - Precaches the built app (the list is written in at build time), so the app
     opens with no signal from the first visit after install.
   - Navigations go to the network first, so a deploy lands, and fall back to
     the cached shell offline.
   - Hashed /assets/* files are immutable: cache first.
   - Cross-origin traffic (Supabase) and /.netlify/ functions are never cached.
   - Web Push: the functions send { title, body, url, tag, badge }. A push must
     always show a notification, or browsers revoke the permission.
   --------------------------------------------------------------------------- */

const BUILD = '__BUILD_ID__';
const CACHE = 'splittywise-' + BUILD;
const PRECACHE = self.__PRECACHE__ || ['/'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      // Replacing the app from before the React rebuild (caches named
      // splittywise-v37 and the like): its pages have no "Reload" button to
      // wait for, so take over straight away.
      const old = (await caches.keys()).some((k) => /^splittywise-v\d+$/.test(k));
      await caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).catch(() => undefined);
      if (old) await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
      // A phone can keep the page from before the React rebuild open for
      // weeks, showing errors fixed long ago. It cannot reload itself.
      if (keys.some((k) => /^splittywise-v\d+$/.test(k))) {
        const open = await self.clients.matchAll({ type: 'window' });
        await Promise.all(open.map((c) => c.navigate(c.url).catch(() => undefined)));
      }
    })(),
  );
});

// The page asks for the update to apply when the person taps "Reload".
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/.netlify/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          // Only the app's own page may become the offline shell: opening
          // /manifest.webmanifest or an icon as a page must not replace it.
          if (res.ok && (res.headers.get('content-type') || '').startsWith('text/html')) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.match('/').then((hit) => hit || new Response(
          '<!doctype html><meta name=viewport content="width=device-width"><title>Offline</title>' +
          '<body style="font-family:system-ui;background:#0b0d17;color:#e6e8f2;display:grid;place-items:center;height:100vh">' +
          '<p>You are offline. Reconnect and reopen SplittyWise.</p>',
          { headers: { 'Content-Type': 'text/html' } }))),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })),
    );
    return;
  }

  // Everything else (icons, manifest): stale-while-revalidate.
  event.respondWith(
    caches.match(req).then((hit) => {
      const live = fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => hit);
      return hit || live;
    }),
  );
});

/* ------------------------------- push ------------------------------------ */

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const jobs = [
    self.registration.showNotification(String(data.title || 'SplittyWise').slice(0, 120), {
      body: String(data.body || '').slice(0, 300),
      icon: '/icons/bill-192.png',
      badge: '/icons/bill-badge-96.png',
      tag: String(data.tag || 'splittywise'),
      renotify: Boolean(data.renotify),
      data: { url: typeof data.url === 'string' ? data.url : '/activity' },
    }),
  ];
  // The app icon's badge: how many notifications are unread. A push that does
  // not say (the weekly summary, a test) leaves it as it is.
  if (typeof data.badge === 'number' && self.navigator && 'setAppBadge' in self.navigator) {
    jobs.push((data.badge > 0 ? self.navigator.setAppBadge(data.badge) : self.navigator.clearAppBadge()).catch(() => undefined));
  }
  event.waitUntil(Promise.all(jobs));
});

// Tapping a notification opens the app there, reusing an open window.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let url = new URL((event.notification.data && event.notification.data.url) || '/activity', self.location.origin);
  // Only ever this app: an absolute URL in a payload must not open elsewhere.
  url = url.origin === self.location.origin ? url.href : self.location.origin + '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => {
      const app = all[0];
      if (!app) return self.clients.openWindow(url);
      return app.focus().then(() => ('navigate' in app ? app.navigate(url).catch(() => undefined) : undefined));
    }),
  );
});
