const fs = require('fs');
const path = require('path');
const express = require('express');
const { bad, HttpError, str, strList, parseUA, isPushEndpoint, rateLimit, wrap } = require('./util');
const { sendWelcome, eventToken, loadSite } = require('./push');

const SDK_DIR = path.join(__dirname, '..', 'sdk');
const SW_TEMPLATE = fs.readFileSync(path.join(SDK_DIR, 'sw.js'), 'utf8');

// Public endpoints called by the SDK and service worker running on customer sites.
function sdkRoutes(db, baseUrl) {
  const r = express.Router();
  const scope = ['/sdk', '/api/sdk'];
  r.use(scope, (req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  // Bodies arrive as text/plain so browsers skip the CORS preflight.
  r.use('/api/sdk', express.json({ type: ['application/json', 'text/plain'], limit: '20kb' }));

  const siteByKey = (key) => {
    const row = db.prepare('SELECT id FROM sites WHERE app_key = ?').get(String(key));
    if (!row) throw new HttpError(404, 'Unknown site key');
    return loadSite(db, row.id);
  };
  const subByEndpoint = (site, endpoint) =>
    db.prepare('SELECT * FROM subscribers WHERE endpoint = ? AND site_id = ?').get(String(endpoint || ''), site.id);

  r.get('/sdk/push.js', (req, res) => {
    res.set('Cache-Control', 'public, max-age=3600');
    res.sendFile(path.join(SDK_DIR, 'push.js'));
  });

  r.get('/sdk/sw.js', (req, res) => {
    res.set('Cache-Control', 'public, max-age=3600');
    res.type('application/javascript').send(SW_TEMPLATE.replace('__BASE__', baseUrl(req)));
  });

  r.get('/api/sdk/:key/config', wrap((req, res) => {
    const site = siteByKey(req.params.key);
    res.set('Cache-Control', 'public, max-age=300');
    res.json({
      vapidPublicKey: site.vapid_public,
      swPath: site.config.swPath,
      prompt: site.config.prompt,
      siteName: site.name,
      icon: site.icon_url,
    });
  }));

  r.post('/api/sdk/:key/subscribe', rateLimit(60, 60000), wrap((req, res) => {
    const site = siteByKey(req.params.key);
    const sub = req.body.subscription || {};
    const p256dh = str(sub.keys?.p256dh, 200), auth = str(sub.keys?.auth, 100);
    if (!isPushEndpoint(sub.endpoint) || !p256dh || !auth) throw bad('Invalid push subscription');

    const ua = parseUA(req.get('user-agent'));
    const country = str(req.get('cf-ipcountry') || req.get('x-vercel-ip-country'), 2).toUpperCase();
    const language = str(req.body.language, 20), timezone = str(req.body.timezone, 60), pageUrl = str(req.body.url, 500);
    const now = Date.now();

    // Browsers rotate endpoints; keep the same subscriber row when the SDK reports the old one.
    let row = subByEndpoint(site, sub.endpoint);
    if (!row && req.body.oldEndpoint && req.body.oldEndpoint !== sub.endpoint) row = subByEndpoint(site, req.body.oldEndpoint);

    let isNew = false;
    if (row) {
      isNew = row.status !== 'active';
      db.prepare(`UPDATE subscribers SET endpoint = ?, p256dh = ?, auth = ?, browser = ?, os = ?, device = ?, language = ?,
        timezone = ?, country = CASE WHEN ? = '' THEN country ELSE ? END, status = 'active', unsubscribed_at = NULL, last_seen_at = ? WHERE id = ?`)
        .run(sub.endpoint, p256dh, auth, ua.browser, ua.os, ua.device, language, timezone, country, country, now, row.id);
    } else {
      if (db.prepare('SELECT 1 FROM subscribers WHERE endpoint = ?').get(sub.endpoint)) throw bad('Subscription belongs to another site');
      const { lastInsertRowid } = db.prepare(`INSERT INTO subscribers
        (site_id, endpoint, p256dh, auth, browser, os, device, language, timezone, country, page_url, created_at, last_seen_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(site.id, sub.endpoint, p256dh, auth, ua.browser, ua.os, ua.device, language, timezone, country, pageUrl, now, now);
      row = { id: Number(lastInsertRowid) };
      isNew = true;
    }
    const addTag = db.prepare('INSERT OR IGNORE INTO subscriber_tags (subscriber_id, tag) VALUES (?, ?)');
    for (const tag of strList(req.body.tags, 50, 60)) addTag.run(row.id, tag);

    if (isNew) sendWelcome(db, site, { id: row.id, endpoint: sub.endpoint, p256dh, auth }).catch(() => {});
    res.json({ ok: true, new: isNew });
  }));

  r.post('/api/sdk/:key/unsubscribe', wrap((req, res) => {
    const site = siteByKey(req.params.key);
    db.prepare("UPDATE subscribers SET status = 'unsubscribed', unsubscribed_at = ? WHERE endpoint = ? AND site_id = ?")
      .run(Date.now(), String(req.body.endpoint || ''), site.id);
    res.json({ ok: true });
  }));

  r.post('/api/sdk/:key/tags', rateLimit(120, 60000), wrap((req, res) => {
    const site = siteByKey(req.params.key);
    const row = subByEndpoint(site, req.body.endpoint);
    if (!row) throw new HttpError(404, 'Subscriber not found');
    const add = db.prepare('INSERT OR IGNORE INTO subscriber_tags (subscriber_id, tag) VALUES (?, ?)');
    const del = db.prepare('DELETE FROM subscriber_tags WHERE subscriber_id = ? AND tag = ?');
    for (const tag of strList(req.body.add, 50, 60)) add.run(row.id, tag);
    for (const tag of strList(req.body.remove, 50, 60)) del.run(row.id, tag);
    res.json({ ok: true });
  }));

  // Delivery and click tracking from the service worker. Each event is counted once per subscriber.
  r.post('/api/sdk/event', wrap((req, res) => {
    const { type } = req.body;
    const c = Number(req.body.c), s = Number(req.body.s);
    if (!Number.isInteger(c) || !Number.isInteger(s) || req.body.k !== eventToken(db, c, s)) throw bad('Invalid event');
    const col = type === 'delivered' ? 'delivered' : type === 'clicked' ? 'clicked' : null;
    if (!col) throw bad('Invalid event');
    const hit = db.prepare(`UPDATE deliveries SET ${col}_at = ? WHERE campaign_id = ? AND subscriber_id = ? AND ${col}_at IS NULL`)
      .run(Date.now(), c, s);
    if (hit.changes) db.prepare(`UPDATE campaigns SET ${col} = ${col} + 1 WHERE id = ?`).run(c);
    res.json({ ok: true });
  }));

  return r;
}

module.exports = { sdkRoutes };
