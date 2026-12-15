const crypto = require('crypto');
const express = require('express');
const { rid, bad, HttpError, str, rateLimit, wrap } = require('./util');

const COOKIE = 'ip_session';
const SESSION_MS = 30 * 86400000;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64);
  return crypto.timingSafeEqual(expected, actual);
}

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

function authRoutes(db) {
  const r = express.Router();
  const limiter = rateLimit(20, 15 * 60000);

  const startSession = (req, res, userId) => {
    const token = rid(32);
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, Date.now() + SESSION_MS);
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_MS, path: '/' });
  };
  const signupOpen = () =>
    process.env.ALLOW_SIGNUP === 'true' || db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;

  r.get('/me', (req, res) => {
    res.json({ user: req.user ? { id: req.user.id, email: req.user.email } : null, signupOpen: signupOpen() });
  });

  r.post('/signup', limiter, wrap((req, res) => {
    if (!signupOpen()) throw new HttpError(403, 'Sign-up is closed on this server');
    const email = str(req.body.email, 200).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a valid email address');
    if (password.length < 8 || password.length > 200) throw bad('Password must be at least 8 characters');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw bad('An account with this email already exists');
    const { lastInsertRowid } = db.prepare('INSERT INTO users (email, password_hash, created_at) VALUES (?, ?, ?)')
      .run(email, hashPassword(password), Date.now());
    startSession(req, res, Number(lastInsertRowid));
    res.json({ ok: true });
  }));

  r.post('/login', limiter, wrap((req, res) => {
    const email = str(req.body.email, 200).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '';
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user || !checkPassword(password, user.password_hash)) throw new HttpError(401, 'Wrong email or password');
    startSession(req, res, user.id);
    res.json({ ok: true });
  }));

  r.post('/logout', (req, res) => {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(readCookie(req, COOKIE));
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  return r;
}

// Attaches req.user when a valid session cookie is present.
function sessionMiddleware(db) {
  return (req, res, next) => {
    const token = readCookie(req, COOKIE);
    if (token) {
      req.user = db.prepare(`SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token = ? AND s.expires_at > ?`).get(token, Date.now());
    }
    next();
  };
}

function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in' });
  next();
}

module.exports = { authRoutes, sessionMiddleware, requireUser };
