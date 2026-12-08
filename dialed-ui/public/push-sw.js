// Loaded into the generated Workbox service worker with importScripts.
// The server sends a Declarative Web Push payload ({ web_push: 8030, notification }).
// Safari 18.4+ can show it without this code; other browsers (and older iOS) run this.
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const notification = data.notification || { title: 'Dialed', body: '' };
  // iOS requires every push to show a notification (userVisibleOnly), or it may revoke the subscription.
  event.waitUntil(self.registration.showNotification(notification.title || 'Dialed', {
    body: notification.body || '',
    tag: notification.tag || 'dialed',
    renotify: true,
    silent: Boolean(notification.silent),
    icon: '/icon-192.png',
    data: { navigate: notification.navigate || '/' },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data?.navigate || '/', self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find(client => new URL(client.url).origin === target.origin);
    if (open) { await open.focus(); if ('navigate' in open && open.url !== target.href) await open.navigate(target.href).catch(() => {}); return; }
    await self.clients.openWindow(target.href);
  })());
});
