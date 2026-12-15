const { DatabaseSync } = require('node:sqlite');
const crypto = require('crypto');

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sites (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      domain TEXT NOT NULL,
      app_key TEXT NOT NULL UNIQUE,
      api_key TEXT NOT NULL UNIQUE,
      vapid_public TEXT NOT NULL,
      vapid_private TEXT NOT NULL,
      icon_url TEXT NOT NULL DEFAULT '',
      config TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscribers (
      id INTEGER PRIMARY KEY,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      browser TEXT NOT NULL DEFAULT '',
      os TEXT NOT NULL DEFAULT '',
      device TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT '',
      timezone TEXT NOT NULL DEFAULT '',
      country TEXT NOT NULL DEFAULT '',
      page_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      unsubscribed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_subscribers_site ON subscribers(site_id, status, id);

    CREATE TABLE IF NOT EXISTS subscriber_tags (
      subscriber_id INTEGER NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      PRIMARY KEY (subscriber_id, tag)
    );
    CREATE INDEX IF NOT EXISTS idx_tags_tag ON subscriber_tags(tag);

    CREATE TABLE IF NOT EXISTS segments (
      id INTEGER PRIMARY KEY,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      rules TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY,
      site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      source TEXT NOT NULL DEFAULT 'dashboard',
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT '',
      image TEXT NOT NULL DEFAULT '',
      actions TEXT NOT NULL DEFAULT '[]',
      target TEXT NOT NULL DEFAULT '{"type":"all"}',
      ttl INTEGER NOT NULL DEFAULT 86400,
      require_interaction INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      scheduled_at INTEGER,
      sent_at INTEGER,
      total INTEGER NOT NULL DEFAULT 0,
      sent INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      delivered INTEGER NOT NULL DEFAULT 0,
      clicked INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_campaigns_site ON campaigns(site_id, id);
    CREATE INDEX IF NOT EXISTS idx_campaigns_due ON campaigns(status, scheduled_at);

    CREATE TABLE IF NOT EXISTS deliveries (
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      subscriber_id INTEGER NOT NULL,
      delivered_at INTEGER,
      clicked_at INTEGER,
      PRIMARY KEY (campaign_id, subscriber_id)
    );
  `);

  let secret = db.prepare("SELECT value FROM meta WHERE key='secret'").get();
  if (!secret) {
    secret = { value: crypto.randomBytes(32).toString('hex') };
    db.prepare("INSERT INTO meta (key, value) VALUES ('secret', ?)").run(secret.value);
  }
  db.secret = secret.value;
  return db;
}

module.exports = { openDb };
