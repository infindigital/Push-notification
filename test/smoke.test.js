const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createApp } = require('../server');
const push = require('../src/push');

// A subscription with real P-256 keys, as a browser would produce.
function fakeSubscription(id) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
    keys: { p256dh: ecdh.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
  };
}

test('end to end: site, subscribers, segments, sending and tracking', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infinpush-'));
  const app = createApp({ dbFile: path.join(dir, 'test.db') });
  const server = app.listen(0);
  t.after(() => { server.close(); app.locals.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://localhost:${server.address().port}`;

  // Capture pushes instead of contacting a push service; one endpoint reports itself expired.
  const pushed = [];
  push.transport.send = async (sub, payload, options) => {
    if (sub.endpoint.endsWith('/gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    assert.ok(options.vapidDetails.publicKey && options.vapidDetails.privateKey);
    pushed.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
  };

  let cookie = '';
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json() };
  };
  const waitSent = async (siteId, id) => {
    for (let i = 0; i < 100; i++) {
      const c = (await call('GET', `/api/sites/${siteId}/campaigns`)).body.campaigns.find((x) => x.id === id);
      if (c.status === 'sent') return c;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('campaign did not finish');
  };

  // Auth
  assert.equal((await call('GET', '/api/sites')).status, 401);
  assert.equal((await call('POST', '/api/auth/signup', { email: 'a@example.com', password: 'short' })).status, 400);
  assert.equal((await call('POST', '/api/auth/signup', { email: 'a@example.com', password: 'longenough' })).status, 200);
  const closed = await fetch(`${base}/api/auth/signup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'b@example.com', password: 'longenough' }),
  });
  assert.equal(closed.status, 403, 'sign-up closes after the first account');

  // Site
  assert.equal((await call('POST', '/api/sites', { name: 'Shop', domain: 'not a domain' })).status, 400);
  const { site } = (await call('POST', '/api/sites', { name: 'Shop', domain: 'https://shop.example.com/path' })).body;
  assert.equal(site.domain, 'shop.example.com');
  assert.ok(!('vapid_private' in site) && !('vapidPrivate' in site));
  const patched = await call('PATCH', `/api/sites/${site.id}`, { config: { welcome: { enabled: true, title: 'Welcome!' } } });
  assert.equal(patched.body.site.config.welcome.enabled, true);

  // SDK
  const cfg = (await call('GET', `/api/sdk/${site.appKey}/config`)).body;
  assert.ok(cfg.vapidPublicKey && cfg.prompt.title);
  assert.equal((await call('GET', '/api/sdk/nope/config')).status, 404);
  const sw = await (await fetch(`${base}/sdk/sw.js`)).text();
  assert.ok(sw.includes(`'${base}'`), 'service worker has the server address baked in');

  const chrome = { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36' };
  const firefox = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0' };
  const subA = fakeSubscription('a'), subB = fakeSubscription('b'), subGone = fakeSubscription('gone');
  const first = await call('POST', `/api/sdk/${site.appKey}/subscribe`, { subscription: subA, tags: ['sports'] }, chrome);
  assert.deepEqual(first.body, { ok: true, new: true });
  await call('POST', `/api/sdk/${site.appKey}/subscribe`, { subscription: subB }, firefox);
  await call('POST', `/api/sdk/${site.appKey}/subscribe`, { subscription: subGone }, firefox);
  assert.equal((await call('POST', `/api/sdk/${site.appKey}/subscribe`, { subscription: subA }, chrome)).body.new, false);
  const evil = await call('POST', `/api/sdk/${site.appKey}/subscribe`, { subscription: { ...subA, endpoint: 'https://169.254.169.254/latest' } });
  assert.equal(evil.status, 400, 'only real push services are accepted as endpoints');

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(pushed.filter((p) => p.payload.t === 'Welcome!').length, 2, 'welcome notification sent to each new subscriber');
  pushed.length = 0;

  await call('POST', `/api/sdk/${site.appKey}/tags`, { endpoint: subB.endpoint, add: ['news'] });
  const list = (await call('GET', `/api/sites/${site.id}/subscribers`)).body;
  assert.equal(list.total, 2, 'expired subscription was removed by the welcome send');
  assert.deepEqual(list.subscribers.find((s) => s.browser === 'Firefox').tags, ['news']);
  assert.equal(list.subscribers.find((s) => s.browser === 'Chrome').device, 'mobile');

  // Segments
  const seg = await call('POST', `/api/sites/${site.id}/segments`, { name: 'Sports on mobile', rules: { tags: ['sports'], devices: ['mobile'] } });
  assert.equal(seg.status, 201);
  assert.equal((await call('GET', `/api/sites/${site.id}/segments`)).body.segments[0].count, 1);
  assert.equal((await call('POST', `/api/sites/${site.id}/segments`, { name: 'Empty', rules: {} })).status, 400);

  // Send to everyone
  assert.equal((await call('POST', `/api/sites/${site.id}/campaigns`, { title: 'x', url: 'javascript:alert(1)' })).status, 400);
  const all = await call('POST', `/api/sites/${site.id}/campaigns`, {
    title: 'Sale', body: 'Today only', url: 'https://shop.example.com/sale', actions: [{ title: 'Shop', url: 'https://shop.example.com/a' }],
  });
  const sentAll = await waitSent(site.id, all.body.id);
  assert.equal(sentAll.total, 2);
  assert.equal(sentAll.sent, 2);
  assert.equal(pushed.length, 2);
  const p = pushed[0].payload;
  assert.equal(p.t, 'Sale');
  assert.match(p.u, /utm_source=infinpush/);
  assert.equal(p.a[0].t, 'Shop');

  // Tracking counts once per subscriber and rejects forged tokens
  const ev = (type, k = p.k) => call('POST', '/api/sdk/event', { type, c: p.c, s: p.s, k });
  assert.equal((await ev('delivered')).status, 200);
  await ev('delivered');
  await ev('clicked');
  assert.equal((await ev('clicked', 'forged')).status, 400);
  const tracked = await waitSent(site.id, all.body.id);
  assert.equal(tracked.delivered, 1);
  assert.equal(tracked.clicked, 1);

  // Send to a segment
  pushed.length = 0;
  const toSeg = await call('POST', `/api/sites/${site.id}/campaigns`, { title: 'Match tonight', target: { type: 'segment', segmentId: seg.body.id } });
  assert.equal((await waitSent(site.id, toSeg.body.id)).sent, 1);
  assert.equal(pushed[0].endpoint, subA.endpoint);

  // Scheduling
  const later = await call('POST', `/api/sites/${site.id}/campaigns`, { title: 'Later', scheduleAt: Date.now() + 3600000 });
  const scheduled = (await call('GET', `/api/sites/${site.id}/campaigns`)).body.campaigns.find((c) => c.id === later.body.id);
  assert.equal(scheduled.status, 'scheduled');
  assert.equal((await call('DELETE', `/api/sites/${site.id}/campaigns/${later.body.id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/sites/${site.id}/campaigns/${all.body.id}`)).status, 409);

  // REST API
  assert.equal((await fetch(`${base}/api/v1/subscribers/count`)).status, 401);
  const key = { Authorization: `Bearer ${site.apiKey}` };
  cookie = '';
  assert.equal((await call('GET', '/api/v1/subscribers/count', null, key)).body.count, 2);
  const viaApi = await call('POST', '/api/v1/notifications', { title: 'From API', target: { type: 'rules', rules: { tags: ['news'] } } }, key);
  assert.equal(viaApi.status, 201);
  await new Promise((r) => setTimeout(r, 50));
  const got = (await call('GET', `/api/v1/notifications/${viaApi.body.id}`, null, key)).body;
  assert.equal(got.status, 'sent');
  assert.equal(got.sent, 1);

  // Unsubscribe
  await call('POST', `/api/sdk/${site.appKey}/unsubscribe`, { endpoint: subA.endpoint });
  assert.equal((await call('GET', '/api/v1/subscribers/count', null, key)).body.count, 1);
});
