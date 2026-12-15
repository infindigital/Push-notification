/* InfinPush service worker. Loaded on a site through importScripts(). */
(function () {
  var BASE = '__BASE__';

  function track(type, d) {
    if (!d || !d.c) return Promise.resolve();
    return fetch(BASE + '/api/sdk/event', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ type: type, c: d.c, s: d.s, k: d.k }),
      keepalive: true,
    }).catch(function () {});
  }

  self.addEventListener('install', function () { self.skipWaiting(); });
  self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

  self.addEventListener('push', function (e) {
    var d = {};
    try { d = e.data.json(); } catch (err) { d = { t: e.data ? e.data.text() : 'Notification' }; }
    var options = {
      body: d.b || '',
      data: d,
      requireInteraction: !!d.ri,
      actions: (d.a || []).map(function (a, i) { return { action: 'a' + i, title: a.t }; }),
    };
    if (d.i) options.icon = d.i;
    if (d.im) options.image = d.im;
    e.waitUntil(Promise.all([self.registration.showNotification(d.t || '', options), track('delivered', d)]));
  });

  self.addEventListener('notificationclick', function (e) {
    var d = e.notification.data || {};
    e.notification.close();
    var url = d.u;
    var m = /^a(\d)$/.exec(e.action || '');
    if (m && d.a && d.a[m[1]] && d.a[m[1]].u) url = d.a[m[1]].u;
    var open = url ? self.clients.openWindow(url) : Promise.resolve();
    e.waitUntil(Promise.all([track('clicked', d), open]));
  });
})();
