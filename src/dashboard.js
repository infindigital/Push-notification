const express = require('express');
const webpush = require('web-push');
const { rid, bad, HttpError, str, httpUrl, cleanDomain, wrap } = require('./util');
const { cleanRules, cleanTarget, audienceCount, parseNotification, createCampaign, loadSite } = require('./push');

const DEFAULT_CONFIG = {
  swPath: '/infinpush-sw.js',
  utm: true,
  prompt: {
    type: 'box', // 'box' = branded opt-in box first, 'native' = browser prompt directly
    delay: 3,
    title: 'Get our latest updates',
    message: 'Subscribe to notifications. You can turn them off at any time.',
    allowText: 'Allow',
    denyText: 'Later',
    color: '#4f46e5',
    repromptDays: 7,
  },
  welcome: { enabled: false, title: 'Thanks for subscribing!', body: 'We will keep you posted.', url: '' },
};

function cleanConfig(input, current) {
  const p = { ...current.prompt, ...(input?.prompt || {}) };
  const w = { ...current.welcome, ...(input?.welcome || {}) };
  const swPath = str(input?.swPath ?? current.swPath, 200);
  if (!/^\/[\w\-./]*\.js$/.test(swPath)) throw bad('Service worker path must look like /infinpush-sw.js');
  const num = (v, min, max, d) => (Number.isFinite(Number(v)) ? Math.min(Math.max(Math.floor(Number(v)), min), max) : d);
  return {
    swPath,
    utm: (input?.utm ?? current.utm) !== false,
    prompt: {
      type: p.type === 'native' ? 'native' : 'box',
      delay: num(p.delay, 0, 600, 3),
      title: str(p.title, 80),
      message: str(p.message, 200),
      allowText: str(p.allowText, 20) || 'Allow',
      denyText: str(p.denyText, 20) || 'Later',
      color: /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : '#4f46e5',
      repromptDays: num(p.repromptDays, 0, 365, 7),
    },
    welcome: { enabled: !!w.enabled, title: str(w.title, 120), body: str(w.body, 500), url: httpUrl(w.url, 'Welcome link') },
  };
}

const publicSite = (s) => ({
  id: s.id, name: s.name, domain: s.domain, appKey: s.app_key, apiKey: s.api_key,
  iconUrl: s.icon_url, config: s.config, createdAt: s.created_at,
});
const publicCampaign = (c) => ({
  id: c.id, source: c.source, title: c.title, body: c.body, url: c.url, icon: c.icon, image: c.image,
  actions: JSON.parse(c.actions), target: JSON.parse(c.target), status: c.status, scheduledAt: c.scheduled_at,
  sentAt: c.sent_at, total: c.total, sent: c.sent, failed: c.failed, delivered: c.delivered, clicked: c.clicked,
  createdAt: c.created_at,
});

function dashboardRoutes(db) {
  const r = express.Router();

  r.get('/sites', (req, res) => {
    const sites = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM subscribers b WHERE b.site_id = s.id AND b.status = 'active') AS subscribers
      FROM sites s WHERE s.user_id = ? ORDER BY s.id`).all(req.user.id);
    res.json({ sites: sites.map((s) => ({ ...publicSite({ ...s, config: JSON.parse(s.config) }), subscribers: s.subscribers })) });
  });

  r.post('/sites', wrap((req, res) => {
    const name = str(req.body.name, 80);
    if (!name) throw bad('Site name is required');
    const domain = cleanDomain(req.body.domain);
    const keys = webpush.generateVAPIDKeys();
    const { lastInsertRowid } = db.prepare(`INSERT INTO sites
      (user_id, name, domain, app_key, api_key, vapid_public, vapid_private, icon_url, config, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(req.user.id, name, domain, rid(12), `ipk_${rid(24)}`, keys.publicKey, keys.privateKey,
        httpUrl(req.body.iconUrl, 'Icon'), JSON.stringify(DEFAULT_CONFIG), Date.now());
    res.status(201).json({ site: publicSite(loadSite(db, Number(lastInsertRowid))) });
  }));

  // Everything below is scoped to a site the signed-in user owns.
  r.param('siteId', (req, res, next, id) => {
    const site = loadSite(db, Number(id));
    if (!site || site.user_id !== req.user.id) return res.status(404).json({ error: 'Site not found' });
    req.site = site;
    next();
  });

  r.get('/sites/:siteId', (req, res) => res.json({ site: publicSite(req.site) }));

  r.patch('/sites/:siteId', wrap((req, res) => {
    const s = req.site, b = req.body;
    const name = b.name != null ? str(b.name, 80) : s.name;
    if (!name) throw bad('Site name is required');
    db.prepare('UPDATE sites SET name = ?, domain = ?, icon_url = ?, config = ?, api_key = ? WHERE id = ?').run(
      name,
      b.domain != null ? cleanDomain(b.domain) : s.domain,
      b.iconUrl != null ? httpUrl(b.iconUrl, 'Icon') : s.icon_url,
      JSON.stringify(b.config ? cleanConfig(b.config, s.config) : s.config),
      b.rotateApiKey ? `ipk_${rid(24)}` : s.api_key,
      s.id);
    res.json({ site: publicSite(loadSite(db, s.id)) });
  }));

  r.delete('/sites/:siteId', (req, res) => {
    db.prepare('DELETE FROM sites WHERE id = ?').run(req.site.id);
    res.json({ ok: true });
  });

  r.get('/sites/:siteId/stats', (req, res) => {
    const id = req.site.id, now = Date.now(), day = 86400000;
    const one = (sql, ...p) => db.prepare(sql).get(...p);
    const totals = one(`SELECT
      SUM(status = 'active') AS active, SUM(status != 'active') AS unsubscribed,
      SUM(created_at >= ?) AS new24h, SUM(created_at >= ?) AS new7d
      FROM subscribers WHERE site_id = ?`, now - day, now - 7 * day, id);
    const camp = one(`SELECT COUNT(*) AS campaigns, COALESCE(SUM(sent), 0) AS sent, COALESCE(SUM(delivered), 0) AS delivered,
      COALESCE(SUM(clicked), 0) AS clicked FROM campaigns WHERE site_id = ? AND status IN ('sent', 'sending', 'interrupted')`, id);
    const tz = Number(req.query.tz) || 0; // client's getTimezoneOffset(), minutes
    const offset = Math.max(-840, Math.min(840, tz)) * 60000;
    const rows = db.prepare(`SELECT CAST((created_at - ?) / 86400000 AS INTEGER) AS d, COUNT(*) AS n
      FROM subscribers WHERE site_id = ? AND created_at >= ? GROUP BY d`).all(offset, id, now - 30 * day);
    const today = Math.floor((now - offset) / day);
    const byDay = new Map(rows.map((x) => [x.d, x.n]));
    const daily = [];
    for (let d = today - 29; d <= today; d++) daily.push({ date: new Date(d * day).toISOString().slice(0, 10), count: byDay.get(d) || 0 });
    const group = (col) => db.prepare(`SELECT ${col} AS label, COUNT(*) AS count FROM subscribers
      WHERE site_id = ? AND status = 'active' GROUP BY ${col} ORDER BY count DESC LIMIT 8`).all(id);
    res.json({
      active: totals.active || 0, unsubscribed: totals.unsubscribed || 0, new24h: totals.new24h || 0, new7d: totals.new7d || 0,
      ...camp, daily, browsers: group('browser'), devices: group('device'), os: group('os'),
    });
  });

  r.get('/sites/:siteId/subscribers', (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1), size = 50;
    const status = req.query.status === 'unsubscribed' ? 'unsubscribed' : 'active';
    const total = db.prepare('SELECT COUNT(*) AS n FROM subscribers WHERE site_id = ? AND status = ?').get(req.site.id, status).n;
    const rows = db.prepare(`SELECT s.id, s.browser, s.os, s.device, s.language, s.timezone, s.country, s.page_url AS pageUrl,
      s.created_at AS createdAt, s.last_seen_at AS lastSeenAt,
      (SELECT GROUP_CONCAT(tag, ',') FROM subscriber_tags t WHERE t.subscriber_id = s.id) AS tags
      FROM subscribers s WHERE s.site_id = ? AND s.status = ? ORDER BY s.id DESC LIMIT ? OFFSET ?`)
      .all(req.site.id, status, size, (page - 1) * size);
    res.json({ total, page, pageSize: size, subscribers: rows.map((x) => ({ ...x, tags: x.tags ? x.tags.split(',') : [] })) });
  });

  // Values offered in the segment builder.
  r.get('/sites/:siteId/facets', (req, res) => {
    const col = (c) => db.prepare(`SELECT DISTINCT ${c} AS v FROM subscribers WHERE site_id = ? AND ${c} != '' ORDER BY v`).all(req.site.id).map((x) => x.v);
    const tags = db.prepare(`SELECT t.tag, COUNT(*) AS count FROM subscriber_tags t JOIN subscribers s ON s.id = t.subscriber_id
      WHERE s.site_id = ? AND s.status = 'active' GROUP BY t.tag ORDER BY count DESC LIMIT 200`).all(req.site.id);
    res.json({ browsers: col('browser'), os: col('os'), tags });
  });

  r.get('/sites/:siteId/segments', (req, res) => {
    const rows = db.prepare('SELECT * FROM segments WHERE site_id = ? ORDER BY id').all(req.site.id);
    res.json({
      segments: rows.map((s) => ({
        id: s.id, name: s.name, rules: JSON.parse(s.rules),
        count: audienceCount(db, req.site.id, { type: 'segment', segmentId: s.id }),
      })),
    });
  });

  r.post('/sites/:siteId/segments', wrap((req, res) => {
    const name = str(req.body.name, 80);
    if (!name) throw bad('Segment name is required');
    const rules = cleanRules(req.body.rules);
    if (!rules.tags.length && !rules.devices.length && !rules.browsers.length && !rules.os.length && !rules.subscribedWithinDays) {
      throw bad('Pick at least one condition');
    }
    const { lastInsertRowid } = db.prepare('INSERT INTO segments (site_id, name, rules, created_at) VALUES (?, ?, ?, ?)')
      .run(req.site.id, name, JSON.stringify(rules), Date.now());
    res.status(201).json({ id: Number(lastInsertRowid) });
  }));

  r.delete('/sites/:siteId/segments/:segmentId', (req, res) => {
    db.prepare('DELETE FROM segments WHERE id = ? AND site_id = ?').run(Number(req.params.segmentId), req.site.id);
    res.json({ ok: true });
  });

  r.post('/sites/:siteId/audience-count', wrap((req, res) => {
    res.json({ count: audienceCount(db, req.site.id, cleanTarget(db, req.site.id, req.body.target)) });
  }));

  r.get('/sites/:siteId/campaigns', (req, res) => {
    const rows = db.prepare('SELECT * FROM campaigns WHERE site_id = ? ORDER BY id DESC LIMIT 200').all(req.site.id);
    res.json({ campaigns: rows.map(publicCampaign) });
  });

  r.post('/sites/:siteId/campaigns', wrap((req, res) => {
    const id = createCampaign(db, req.site, parseNotification(db, req.site.id, req.body), 'dashboard');
    res.status(201).json({ id });
  }));

  // Only campaigns that have not started sending can be removed.
  r.delete('/sites/:siteId/campaigns/:campaignId', wrap((req, res) => {
    const hit = db.prepare("DELETE FROM campaigns WHERE id = ? AND site_id = ? AND status = 'scheduled'")
      .run(Number(req.params.campaignId), req.site.id);
    if (!hit.changes) throw new HttpError(409, 'Only scheduled notifications can be cancelled');
    res.json({ ok: true });
  }));

  return r;
}

// REST API for sending from other systems, authenticated with a site's API key.
function apiV1Routes(db) {
  const r = express.Router();
  r.use((req, res, next) => {
    const m = /^Bearer\s+(\S+)$/.exec(req.get('authorization') || '');
    const row = m && db.prepare('SELECT id FROM sites WHERE api_key = ?').get(m[1]);
    if (!row) return res.status(401).json({ error: 'Missing or invalid API key' });
    req.site = loadSite(db, row.id);
    next();
  });

  r.post('/notifications', wrap((req, res) => {
    const id = createCampaign(db, req.site, parseNotification(db, req.site.id, req.body), 'api');
    res.status(201).json({ id });
  }));

  r.get('/notifications/:id', wrap((req, res) => {
    const c = db.prepare('SELECT * FROM campaigns WHERE id = ? AND site_id = ?').get(Number(req.params.id), req.site.id);
    if (!c) throw new HttpError(404, 'Notification not found');
    res.json(publicCampaign(c));
  }));

  r.get('/subscribers/count', (req, res) => {
    res.json({ count: audienceCount(db, req.site.id, { type: 'all' }) });
  });

  return r;
}

module.exports = { dashboardRoutes, apiV1Routes };
