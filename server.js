const fs = require('fs');
const path = require('path');
const express = require('express');
const { openDb } = require('./src/db');
const { authRoutes, sessionMiddleware, requireUser } = require('./src/auth');
const { sdkRoutes } = require('./src/sdk');
const { dashboardRoutes, apiV1Routes } = require('./src/dashboard');
const { startScheduler } = require('./src/push');

function createApp({ dbFile }) {
  const db = openDb(dbFile);
  const app = express();
  app.disable('x-powered-by');
  const proxies = process.env.TRUST_PROXY ?? '1';
  app.set('trust proxy', /^\d+$/.test(proxies) ? Number(proxies) : proxies);

  const baseUrl = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

  // Public SDK endpoints (own body parser and CORS).
  app.use(sdkRoutes(db, baseUrl));

  // Lets this server's own origin act as a test site (see /demo.html).
  app.get('/infinpush-sw.js', (req, res) => {
    res.type('application/javascript').send(`importScripts('${baseUrl(req)}/sdk/sw.js');\n`);
  });

  app.use('/api', express.json({ limit: '100kb' }));
  app.use('/api/v1', apiV1Routes(db));
  app.use('/api', sessionMiddleware(db));
  app.use('/api/auth', authRoutes(db));
  app.use('/api', requireUser, dashboardRoutes(db));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  app.use(express.static(path.join(__dirname, 'public')));

  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large' });
    if (!err.status) console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
  });

  app.locals.db = db;
  return app;
}

if (require.main === module) {
  const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const app = createApp({ dbFile: path.join(dataDir, 'infinpush.db') });
  startScheduler(app.locals.db);
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => console.log(`InfinPush running on http://localhost:${port}`));
}

module.exports = { createApp };
