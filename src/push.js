const crypto = require('crypto');
const webpush = require('web-push');
const { bad, str, httpUrl, strList } = require('./util');

// Swappable in tests.
const transport = {
  send: (subscription, payload, options) => webpush.sendNotification(subscription, payload, options),
};

const DEVICES = ['desktop', 'mobile', 'tablet'];

function cleanRules(r) {
  r = r && typeof r === 'object' ? r : {};
  const days = Number(r.subscribedWithinDays);
  return {
    tags: strList(r.tags, 20, 60),
    devices: strList(r.devices, 3, 10).filter((d) => DEVICES.includes(d)),
    browsers: strList(r.browsers, 10, 30),
    os: strList(r.os, 10, 30),
    subscribedWithinDays: Number.isFinite(days) && days > 0 ? Math.min(Math.floor(days), 3650) : 0,
  };
}

function cleanTarget(db, siteId, t) {
  if (!t || t.type === 'all' || !t.type) return { type: 'all' };
  if (t.type === 'segment') {
    const seg = db.prepare('SELECT id FROM segments WHERE id = ? AND site_id = ?').get(Number(t.segmentId), siteId);
    if (!seg) throw bad('Segment not found');
    return { type: 'segment', segmentId: seg.id };
  }
  if (t.type === 'rules') return { type: 'rules', rules: cleanRules(t.rules) };
  throw bad('Invalid target');
}

// Builds the WHERE clause selecting the active subscribers a target reaches.
function audience(db, siteId, target) {
  let rules = {};
  if (target.type === 'segment') {
    const seg = db.prepare('SELECT rules FROM segments WHERE id = ? AND site_id = ?').get(target.segmentId, siteId);
    if (!seg) return { where: '0', params: [] }; // segment deleted since scheduling
    rules = cleanRules(JSON.parse(seg.rules));
  } else if (target.type === 'rules') {
    rules = cleanRules(target.rules);
  }
  let where = "s.site_id = ? AND s.status = 'active'";
  const params = [siteId];
  const inList = (col, list) => {
    where += ` AND ${col} IN (${list.map(() => '?').join(',')})`;
    params.push(...list);
  };
  if (rules.tags?.length) {
    where += ` AND EXISTS (SELECT 1 FROM subscriber_tags t WHERE t.subscriber_id = s.id AND t.tag IN (${rules.tags.map(() => '?').join(',')}))`;
    params.push(...rules.tags);
  }
  if (rules.devices?.length) inList('s.device', rules.devices);
  if (rules.browsers?.length) inList('s.browser', rules.browsers);
  if (rules.os?.length) inList('s.os', rules.os);
  if (rules.subscribedWithinDays) {
    where += ' AND s.created_at >= ?';
    params.push(Date.now() - rules.subscribedWithinDays * 86400000);
  }
  return { where, params };
}

function audienceCount(db, siteId, target) {
  const { where, params } = audience(db, siteId, target);
  return db.prepare(`SELECT COUNT(*) AS n FROM subscribers s WHERE ${where}`).get(...params).n;
}

// Validates notification content coming from the dashboard or the REST API.
function parseNotification(db, siteId, b) {
  b = b && typeof b === 'object' ? b : {};
  const title = str(b.title, 120);
  if (!title) throw bad('Title is required');
  const actions = (Array.isArray(b.actions) ? b.actions : []).slice(0, 2)
    .map((a, i) => ({ title: str(a?.title, 40), url: httpUrl(a?.url, `Button ${i + 1} link`) }))
    .filter((a) => a.title);
  let scheduledAt = null;
  if (b.scheduleAt != null && b.scheduleAt !== '') {
    scheduledAt = typeof b.scheduleAt === 'number' ? b.scheduleAt : Date.parse(b.scheduleAt);
    if (!Number.isFinite(scheduledAt)) throw bad('Invalid schedule time');
    if (scheduledAt < Date.now() - 60000) throw bad('Schedule time is in the past');
  }
  const ttl = Number(b.ttl);
  return {
    title,
    body: str(b.body, 500),
    url: httpUrl(b.url, 'Link'),
    icon: httpUrl(b.icon, 'Icon'),
    image: httpUrl(b.image, 'Image'),
    actions,
    target: cleanTarget(db, siteId, b.target),
    ttl: Number.isFinite(ttl) && ttl > 0 ? Math.min(Math.floor(ttl), 2419200) : 86400,
    requireInteraction: b.requireInteraction ? 1 : 0,
    scheduledAt,
  };
}

function createCampaign(db, site, n, source) {
  const now = Date.now();
  const scheduled = n.scheduledAt && n.scheduledAt > now;
  const r = db.prepare(`INSERT INTO campaigns
    (site_id, source, title, body, url, icon, image, actions, target, ttl, require_interaction, status, scheduled_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    site.id, source, n.title, n.body, n.url, n.icon, n.image, JSON.stringify(n.actions), JSON.stringify(n.target),
    n.ttl, n.requireInteraction, scheduled ? 'scheduled' : 'sending', scheduled ? n.scheduledAt : null, now);
  const id = Number(r.lastInsertRowid);
  if (!scheduled) sendCampaign(db, id).catch((e) => console.error('send failed', id, e));
  return id;
}

const eventToken = (db, campaignId, subscriberId) =>
  crypto.createHmac('sha256', db.secret).update(`${campaignId}:${subscriberId}`).digest('hex').slice(0, 20);

function withUtm(url, site, campaignId) {
  if (!url || site.config.utm === false) return url;
  try {
    const u = new URL(url);
    if (!u.searchParams.has('utm_source')) {
      u.searchParams.set('utm_source', 'infinpush');
      u.searchParams.set('utm_medium', 'push');
      if (campaignId) u.searchParams.set('utm_campaign', `push-${campaignId}`);
    }
    return u.toString();
  } catch { return url; }
}

function vapidFor(site) {
  return {
    subject: process.env.VAPID_SUBJECT || `https://${site.domain}`,
    publicKey: site.vapid_public,
    privateKey: site.vapid_private,
  };
}

// Returns 'ok', 'gone' (subscription expired and was deactivated) or 'fail'.
async function deliver(db, site, sub, payload, ttl) {
  try {
    await transport.send(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(payload),
      { vapidDetails: vapidFor(site), TTL: ttl },
    );
    return 'ok';
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) {
      db.prepare("UPDATE subscribers SET status = 'unsubscribed', unsubscribed_at = ? WHERE id = ?").run(Date.now(), sub.id);
      return 'gone';
    }
    return 'fail';
  }
}

function loadSite(db, id) {
  const site = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
  if (site) site.config = JSON.parse(site.config);
  return site;
}

const CONCURRENCY = 30;

async function sendCampaign(db, campaignId) {
  const c = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(campaignId);
  if (!c) return;
  const site = loadSite(db, c.site_id);
  const { where, params } = audience(db, c.site_id, JSON.parse(c.target));
  const total = db.prepare(`SELECT COUNT(*) AS n FROM subscribers s WHERE ${where}`).get(...params).n;
  db.prepare("UPDATE campaigns SET status = 'sending', total = ?, sent_at = ? WHERE id = ?").run(total, Date.now(), c.id);

  const actions = JSON.parse(c.actions);
  const base = {
    t: c.title, b: c.body, u: withUtm(c.url || `https://${site.domain}/`, site, c.id),
    i: c.icon || site.icon_url, im: c.image, ri: c.require_interaction,
    a: actions.map((a) => ({ t: a.title, u: withUtm(a.url, site, c.id) })),
    c: c.id,
  };
  const page = db.prepare(`SELECT s.id, s.endpoint, s.p256dh, s.auth FROM subscribers s WHERE ${where} AND s.id > ? ORDER BY s.id LIMIT 500`);
  const markSent = db.prepare('INSERT OR IGNORE INTO deliveries (campaign_id, subscriber_id) VALUES (?, ?)');
  const bump = db.prepare('UPDATE campaigns SET sent = sent + ?, failed = failed + ? WHERE id = ?');

  let lastId = 0;
  for (;;) {
    const subs = page.all(...params, lastId);
    if (!subs.length) break;
    lastId = subs[subs.length - 1].id;
    let sent = 0, failed = 0, next = 0;
    const worker = async () => {
      while (next < subs.length) {
        const sub = subs[next++];
        const result = await deliver(db, site, sub, { ...base, s: sub.id, k: eventToken(db, c.id, sub.id) }, c.ttl);
        if (result === 'ok') { sent++; markSent.run(c.id, sub.id); } else failed++;
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    bump.run(sent, failed, c.id);
  }
  db.prepare("UPDATE campaigns SET status = 'sent' WHERE id = ?").run(c.id);
}

async function sendWelcome(db, site, sub) {
  const w = site.config.welcome;
  if (!w?.enabled || !w.title) return;
  await deliver(db, site, sub, {
    t: w.title, b: w.body || '', u: withUtm(w.url || `https://${site.domain}/`, site, 0), i: site.icon_url, a: [],
  }, 3600);
}

function startScheduler(db) {
  // Sends that were cut off by a restart cannot be resumed safely without re-notifying people.
  db.prepare("UPDATE campaigns SET status = 'interrupted' WHERE status = 'sending'").run();
  const tick = () => {
    const due = db.prepare("SELECT id FROM campaigns WHERE status = 'scheduled' AND scheduled_at <= ?").all(Date.now());
    for (const { id } of due) {
      db.prepare("UPDATE campaigns SET status = 'sending' WHERE id = ?").run(id);
      sendCampaign(db, id).catch((e) => console.error('send failed', id, e));
    }
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  };
  const timer = setInterval(tick, 20000);
  timer.unref();
  tick();
  return timer;
}

module.exports = {
  transport, cleanRules, cleanTarget, audienceCount, parseNotification, createCampaign,
  sendCampaign, sendWelcome, startScheduler, eventToken, loadSite,
};
