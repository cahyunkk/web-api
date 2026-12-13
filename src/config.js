'use strict';
const fs = require('fs');
const path = require('path');

// muat .env sederhana (tanpa dependensi)
function loadEnv(file) {
  try {
    const txt = fs.readFileSync(file, 'utf8');
    for (const line of txt.split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) {
        let v = m[2];
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
        process.env[m[1]] = v;
      }
    }
  } catch (_) { /* .env opsional */ }
}
loadEnv(path.join(__dirname, '..', '.env'));

const num = (k, d) => {
  const v = process.env[k];
  if (v === undefined || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

const cfg = {
  port: num('PORT', 3020),
  host: process.env.HOST || '0.0.0.0',
  dbPath: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'wanghost.db'),
  sessionSecret: process.env.SESSION_SECRET || '',
  internalApiKey: process.env.INTERNAL_API_KEY || '',
  turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || '',
  turnstileSecretKey: process.env.TURNSTILE_SECRET_KEY || '',
  wangpay: {
    baseUrl: (process.env.WANGPAY_BASE_URL || 'http://127.0.0.1:3010').replace(/\/+$/, ''),
    adminToken: process.env.WANGPAY_ADMIN_TOKEN || '',
    dryRun: process.env.WANGPAY_DRY_RUN !== '0',
    createOrderPath: process.env.WANGPAY_CREATE_ORDER_PATH || '/api/admin/order',
    orderStatusPath: process.env.WANGPAY_ORDER_STATUS_PATH || '/api/admin/order',
    callbackSecret: process.env.WANGPAY_CALLBACK_SECRET || '',
  },
  unitsPerRupiah: num('UNITS_PER_RUPIAH', 31.25),
  topupMinRupiah: num('TOPUP_MIN_RUPIAH', 1000),
  topupManualLimitRupiah: num('TOPUP_MANUAL_LIMIT_RUPIAH', 100000),
  referralRate: num('REFERRAL_REBATE_RATE', 0.05),
  legacyKeyExpiresAt: process.env.LEGACY_KEY_EXPIRES_AT || '2026-12-18T08:30:00Z',
  upstreamTimeoutMs: num('UPSTREAM_TIMEOUT_MS', 120000),
  logLevel: process.env.LOG_LEVEL || 'info',
};

module.exports = cfg;
