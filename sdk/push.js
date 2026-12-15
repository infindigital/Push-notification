/* InfinPush site SDK.
 * <script src="https://YOUR-SERVER/sdk/push.js" data-key="APP_KEY" async></script>
 * Commands can be queued before the script loads:
 *   window.InfinPush = window.InfinPush || []; InfinPush.push(['addTags', ['sports']]);
 */
(function () {
  'use strict';
  var queued = window.InfinPush;
  if (queued && queued._loaded) return;
  var script = document.currentScript;
  if (!script) return;
  var src = new URL(script.src);
  var BASE = src.origin;
  var KEY = script.getAttribute('data-key') || src.searchParams.get('key');
  if (!KEY) return console.warn('[InfinPush] missing data-key');

  var LS = 'infinpush_' + KEY + '_';
  var store = {
    get: function (k) { try { return localStorage.getItem(LS + k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(LS + k, v); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem(LS + k); } catch (e) {} },
  };
  var supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  var config = null;

  function post(path, body) {
    return fetch(BASE + '/api/sdk/' + KEY + path, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' }, // avoids a CORS preflight
      body: JSON.stringify(body),
    }).then(function (r) { return r.json(); });
  }

  var configPromise = null;
  function loadConfig() {
    if (!configPromise) {
      configPromise = fetch(BASE + '/api/sdk/' + KEY + '/config').then(function (r) {
        if (!r.ok) throw new Error('InfinPush: unknown site key');
        return r.json();
      }).then(function (c) { config = c; return c; });
    }
    return configPromise;
  }

  function keyBytes(b64) {
    var s = atob((b64 + '===='.slice(b64.length % 4 || 4)).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function sameKey(buf, bytes) {
    if (!buf) return false;
    var a = new Uint8Array(buf);
    if (a.length !== bytes.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== bytes[i]) return false;
    return true;
  }

  function localTags() { try { return JSON.parse(store.get('tags') || '[]'); } catch (e) { return []; } }

  function registration() {
    return navigator.serviceWorker.register(config.swPath).then(function () { return navigator.serviceWorker.ready; });
  }

  // Makes sure a push subscription exists for this site's key and the server knows about it.
  function sync(force) {
    return loadConfig().then(registration).then(function (reg) {
      var key = keyBytes(config.vapidPublicKey);
      return reg.pushManager.getSubscription().then(function (sub) {
        if (sub && !sameKey(sub.options.applicationServerKey, key)) return sub.unsubscribe().then(function () { return null; });
        return sub;
      }).then(function (sub) {
        return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      });
    }).then(function (sub) {
      var known = store.get('endpoint');
      var fresh = Date.now() - Number(store.get('synced') || 0) < 86400000;
      if (!force && known === sub.endpoint && fresh) return true;
      return post('/subscribe', {
        subscription: sub.toJSON(),
        oldEndpoint: known || undefined,
        tags: localTags(),
        language: navigator.language,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        url: location.href,
      }).then(function (res) {
        if (!res.ok) throw new Error(res.error || 'subscribe failed');
        store.set('endpoint', sub.endpoint);
        store.set('synced', String(Date.now()));
        return true;
      });
    });
  }

  function subscribe() {
    if (!supported) return Promise.resolve(false);
    return Notification.requestPermission().then(function (p) {
      if (p !== 'granted') {
        if (p === 'default') store.set('snooze', String(Date.now()));
        return false;
      }
      return sync(true);
    });
  }

  function unsubscribe() {
    if (!supported) return Promise.resolve(false);
    return navigator.serviceWorker.getRegistration().then(function (reg) {
      return reg ? reg.pushManager.getSubscription() : null;
    }).then(function (sub) {
      if (!sub) return false;
      var endpoint = sub.endpoint;
      return sub.unsubscribe().then(function () {
        store.del('endpoint');
        return post('/unsubscribe', { endpoint: endpoint }).then(function () { return true; });
      });
    });
  }

  function isSubscribed() {
    if (!supported || Notification.permission !== 'granted') return Promise.resolve(false);
    return navigator.serviceWorker.getRegistration().then(function (reg) {
      return reg ? reg.pushManager.getSubscription() : null;
    }).then(function (sub) { return !!sub; });
  }

  function changeTags(add, remove) {
    add = [].concat(add || []).map(String); remove = [].concat(remove || []).map(String);
    var tags = localTags().filter(function (t) { return remove.indexOf(t) < 0; });
    add.forEach(function (t) { if (tags.indexOf(t) < 0) tags.push(t); });
    store.set('tags', JSON.stringify(tags));
    var endpoint = store.get('endpoint');
    if (!endpoint) return Promise.resolve(true); // sent with the subscription later
    return post('/tags', { endpoint: endpoint, add: add, remove: remove }).then(function () { return true; });
  }

  function showPrompt() {
    if (!supported || Notification.permission !== 'default') return Promise.resolve(false);
    return loadConfig().then(function (c) {
      var p = c.prompt;
      if (p.type === 'native') return subscribe();
      return new Promise(function (resolve) {
        if (document.getElementById('infinpush-box')) return resolve(false);
        var host = document.createElement('div');
        host.id = 'infinpush-box';
        var root = host.attachShadow({ mode: 'open' });
        var style = document.createElement('style');
        style.textContent =
          '.box{position:fixed;z-index:2147483647;top:12px;left:50%;transform:translateX(-50%);width:min(420px,calc(100vw - 24px));' +
          'box-sizing:border-box;background:#fff;color:#111827;border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,.25);padding:16px;' +
          'font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;animation:in .25s ease-out}' +
          '@keyframes in{from{opacity:0;transform:translate(-50%,-12px)}}' +
          '.row{display:flex;gap:12px;align-items:flex-start}img{width:48px;height:48px;border-radius:8px;object-fit:cover;flex:none}' +
          '.t{font-weight:600;font-size:15px;margin:0 0 4px}.m{margin:0;color:#4b5563}' +
          '.btns{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}' +
          'button{font:inherit;font-weight:600;border:0;border-radius:8px;padding:8px 18px;cursor:pointer}' +
          '.no{background:transparent;color:#6b7280}.yes{color:#fff}';
        var box = document.createElement('div');
        box.className = 'box';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-label', p.title);
        var row = document.createElement('div');
        row.className = 'row';
        if (c.icon) { var img = document.createElement('img'); img.src = c.icon; img.alt = ''; row.appendChild(img); }
        var text = document.createElement('div');
        var t = document.createElement('p'); t.className = 't'; t.textContent = p.title;
        var m = document.createElement('p'); m.className = 'm'; m.textContent = p.message;
        text.appendChild(t); text.appendChild(m); row.appendChild(text);
        var btns = document.createElement('div'); btns.className = 'btns';
        var no = document.createElement('button'); no.className = 'no'; no.textContent = p.denyText;
        var yes = document.createElement('button'); yes.className = 'yes'; yes.textContent = p.allowText;
        yes.style.background = p.color;
        btns.appendChild(no); btns.appendChild(yes);
        box.appendChild(row); box.appendChild(btns);
        root.appendChild(style); root.appendChild(box);
        document.body.appendChild(host);
        no.onclick = function () { host.remove(); store.set('snooze', String(Date.now())); resolve(false); };
        yes.onclick = function () { host.remove(); resolve(subscribe()); };
      });
    });
  }

  function init() {
    if (!supported) return;
    if (Notification.permission === 'granted') {
      sync(false).catch(function (e) { console.warn('[InfinPush]', e); });
    } else if (Notification.permission === 'default') {
      loadConfig().then(function (c) {
        var snoozed = Number(store.get('snooze') || 0);
        if (snoozed && Date.now() - snoozed < c.prompt.repromptDays * 86400000) return;
        setTimeout(function () {
          showPrompt().catch(function (e) { console.warn('[InfinPush]', e); });
        }, c.prompt.delay * 1000);
      }).catch(function (e) { console.warn('[InfinPush]', e); });
    }
  }

  var api = {
    _loaded: true,
    isSupported: function () { return supported; },
    subscribe: subscribe,
    unsubscribe: unsubscribe,
    isSubscribed: isSubscribed,
    showPrompt: showPrompt,
    addTags: function (tags) { return changeTags(tags, []); },
    removeTags: function (tags) { return changeTags([], tags); },
    // InfinPush.push(['addTags', ['news']]) works before and after the SDK loads.
    push: function (cmd) {
      if (Array.isArray(cmd) && typeof api[cmd[0]] === 'function' && cmd[0] !== 'push') return api[cmd[0]].apply(api, cmd.slice(1));
    },
  };
  window.InfinPush = api;
  if (Array.isArray(queued)) queued.forEach(api.push);

  if (document.body) init(); else document.addEventListener('DOMContentLoaded', init);
})();
