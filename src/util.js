const crypto = require('crypto');

const rid = (bytes = 16) => crypto.randomBytes(bytes).toString('hex');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new HttpError(400, msg);

function str(v, max, fallback = '') {
  if (typeof v !== 'string') return fallback;
  return v.trim().slice(0, max);
}

// Returns '' for empty input, the URL for a valid http(s) URL, throws otherwise.
function httpUrl(v, field) {
  if (v == null || v === '') return '';
  if (typeof v !== 'string' || v.length > 1000) throw bad(`${field} is not a valid URL`);
  let u;
  try { u = new URL(v.trim()); } catch { throw bad(`${field} is not a valid URL`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw bad(`${field} must start with http:// or https://`);
  return u.toString();
}

function cleanDomain(v) {
  let d = str(v, 255).toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '');
  if (!/^(localhost|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)(:\d{1,5})?$/.test(d)) {
    throw bad('Enter a valid domain, for example example.com');
  }
  return d;
}

function strList(v, maxItems, maxLen) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const item of v) {
    const s = str(item, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function parseUA(ua = '') {
  let browser = 'Other';
  if (/Edg\//.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/.test(ua)) browser = 'Opera';
  else if (/SamsungBrowser/.test(ua)) browser = 'Samsung Internet';
  else if (/Firefox\//.test(ua)) browser = 'Firefox';
  else if (/Chrome\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua)) browser = 'Safari';

  let os = 'Other';
  if (/Android/.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/.test(ua)) os = 'iOS';
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (/Mac OS X/.test(ua)) os = 'macOS';
  else if (/Linux/.test(ua)) os = 'Linux';

  let device = 'desktop';
  if (/iPad|Tablet/.test(ua)) device = 'tablet';
  else if (/Mobi|Android|iPhone|iPod/.test(ua)) device = 'mobile';
  return { browser, os, device };
}

// The server posts to subscription endpoints, so only real browser push services are accepted.
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /\.push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/,
  /\.push\.apple\.com$/,
];
function isPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 2000) return false;
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  const extra = (process.env.EXTRA_PUSH_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return PUSH_HOSTS.some((re) => re.test(u.hostname)) || extra.includes(u.hostname);
}

function rateLimit(max, windowMs) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 50000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    let h = hits.get(req.ip);
    if (!h || h.reset < now) hits.set(req.ip, (h = { count: 0, reset: now + windowMs }));
    if (++h.count > max) return res.status(429).json({ error: 'Too many requests, try again later' });
    next();
  };
}

// Wraps an (optionally async) handler so thrown errors reach the error middleware.
const wrap = (fn) => (req, res, next) => {
  try {
    const r = fn(req, res, next);
    if (r && r.catch) r.catch(next);
  } catch (e) { next(e); }
};

module.exports = { rid, HttpError, bad, str, httpUrl, cleanDomain, strList, parseUA, isPushEndpoint, rateLimit, wrap };
