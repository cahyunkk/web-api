'use strict';
/** Server utama WANGHOST: website pembeli + relay API + admin + API internal. */
const path = require('path');
const express = require('express');
const cfg = require('./config');
const dbmod = require('./db');
const auth = require('./auth');
const { isPublicError } = require('./util');

const SCHEMA = path.join(__dirname, 'schema.sql');

function bukaDatabase() {
  const db = dbmod.open(cfg.dbPath);
  db.exec(require('fs').readFileSync(SCHEMA, 'utf8'));
  return db;
}

function buatApp(db) {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
  app.use(auth.sessionMiddleware(db));

  // request id untuk pelacakan
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  const deps = { db };

  // Relay API (Bearer token)
  app.use('/v1', require('./routes-relay')(deps));

  // API internal bot
  app.use('/internal', require('./routes-internal')(deps));

  // Admin (sebelum web supaya /admin tidak tertimpa)
  app.use('/admin', require('./routes-admin')(deps));

  // Website pembeli
  app.use('/', require('./routes-web')(deps));

  // 404
  app.use((req, res) => {
    if (req.path.startsWith('/v1/') || req.path.startsWith('/internal/')) {
      return res.status(404).json({ error: { message: 'Endpoint tidak ditemukan.', type: 'invalid_request_error' } });
    }
    res.status(404).send('<!doctype html><meta charset="utf-8"><title>404</title>' +
      '<body style="font-family:system-ui;padding:3rem;text-align:center">' +
      '<h1>404 — halaman tidak ditemukan</h1><p><a href="/">Kembali ke beranda</a></p></body>');
  });

  // error handler global (white-label)
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (isPublicError(err) || err.public) {
      const status = err.status || 400;
      if (req.path.startsWith('/v1/')) {
        return res.status(status).json({
          error: {
            message: err.message,
            type: status >= 500 ? 'server_error' : 'invalid_request_error',
            code: err.code || null, param: null,
          },
        });
      }
      auth.setFlash(req, 'bad', err.message);
      return res.redirect(req.path.startsWith('/') ? req.path : '/');
    }
    if (err && err.type === 'entity.parse.failed') {
      if (req.path.startsWith('/v1/')) {
        return res.status(400).json({ error: { message: 'Body JSON tidak valid.', type: 'invalid_request_error' } });
      }
    }
    console.error('[server] error:', err);
    if (req.path.startsWith('/v1/') || req.path.startsWith('/internal/')) {
      return res.status(500).json({ error: { message: 'Terjadi kesalahan server.', type: 'server_error' } });
    }
    res.status(500).send('<!doctype html><meta charset="utf-8"><h1>500</h1><p>Terjadi kesalahan server.</p>');
  });

  return app;
}

function main() {
  const db = bukaDatabase();
  const app = buatApp(db);
  const server = app.listen(cfg.port, cfg.host, () => {
    console.log(`[wanghost] berjalan di http://${cfg.host}:${cfg.port} (db: ${cfg.dbPath}, driver: ${dbmod.kind})`);
    if (!cfg.sessionSecret) console.warn('[wanghost] PERINGATAN: SESSION_SECRET kosong — isi di .env untuk produksi.');
    if (!cfg.turnstileSecretKey) console.warn('[wanghost] Turnstile tidak dikonfigurasi — memakai proteksi setara (rate-limit + honeypot).');
    if (cfg.wangpay.dryRun) console.warn('[wanghost] WangPay DRY RUN — pembayaran tidak nyata.');
  });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;

  const tutup = () => { console.log('\n[wanghost] berhenti...'); db.close(); process.exit(0); };
  process.on('SIGINT', tutup);
  process.on('SIGTERM', tutup);
}

if (require.main === module) main();

module.exports = { buatApp, bukaDatabase };
