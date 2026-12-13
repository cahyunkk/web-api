'use strict';
/** Relay OpenAI-compatible: /v1/models, /v1/chat/completions (SSE). */
const express = require('express');
const relay = require('./relay');
const { isPublicError } = require('./util');

function router(deps) {
  const { db } = deps;
  const r = express.Router();

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  r.get('/models', wrap((req, res) => relay.handleModels(db, req, res)));

  r.post('/chat/completions', wrap(async (req, res) => {
    await relay.handleChat(db, req, res);
  }));

  // (opsional) endpoint gaya legacy yang mungkin dipakai bot/lama
  r.get('/dashboard/billing', (req, res) => {
    try {
      const { tok } = relay.resolveToken(db, relay.authToken(req));
      const sisa = tok.quota_cap > 0 ? Math.max(0, tok.quota_cap - (tok.quota_used || 0)) : 0;
      res.json({ quota: sisa, used_quota: tok.quota_used || 0, unlimited_quota: tok.quota_cap === 0 });
    } catch (e) {
      res.status(401).json({ error: { message: 'API key tidak valid.' } });
    }
  });

  // error handler relay: white-label + format OpenAI
  r.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (isPublicError(err) || err.public) {
      const status = err.status || 400;
      return res.status(status).json({
        error: {
          message: err.message,
          type: status >= 500 ? 'server_error' : 'invalid_request_error',
          code: err.code || null, param: null,
        },
      });
    }
    console.error('[relay] error tak terduga:', err);
    res.status(500).json({
      error: { message: 'Terjadi kesalahan server. Coba lagi nanti.', type: 'server_error', code: null, param: null },
    });
  });

  return r;
}

module.exports = router;
