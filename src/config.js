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
  // default localhost: port aplikasi jangan diekspos langsung (di belakang nginx).
  // trust proxy tetap aktif supaya req.ip benar di belakang nginx.
  host: process.env.HOST || '127.0.0.1',
  dbPath: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'wanghost.db'),
  sessionSecret: process.env.SESSION_SECRET || '',
  internalApiKey: process.env.INTERNAL_API_KEY || '',
  turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || '',
  turnstileSecretKey: process.env.TURNSTILE_SECRET_KEY || '',
  wangpay: {
    baseUrl: (process.env.WANGPAY_BASE_URL || 'http://127.0.0.1:3010').replace(/\/+$/, ''),
    adminToken: process.env.WANGPAY_ADMIN_TOKEN || '',
    // default MATI — nyalakan eksplisit WANGPAY_DRY_RUN=1 hanya untuk uji
    dryRun: process.env.WANGPAY_DRY_RUN === '1',
    // kontrak WangPay produksi (POST /pay/admin/orders/create; status lewat
    // endpoint admin-nya). SEMUA path bisa di-override di .env.
    // VERIFIKASI AKHIR: cocokkan dengan server.mjs WangPay sebelum go-live.
    createOrderPath: process.env.WANGPAY_CREATE_ORDER_PATH || '/pay/admin/orders/create',
    orderStatusPath: process.env.WANGPAY_ORDER_STATUS_PATH || '/pay/admin/orders',
    callbackSecret: process.env.WANGPAY_CALLBACK_SECRET || '',
  },
  unitsPerRupiah: num('UNITS_PER_RUPIAH', 31.25),
  topupMinRupiah: num('TOPUP_MIN_RUPIAH', 1000),
  topupMaxRupiah: num('TOPUP_MAX_RUPIAH', 10000000),
  topupManualLimitRupiah: num('TOPUP_MANUAL_LIMIT_RUPIAH', 100000),
  topupPollMs: num('TOPUP_POLL_MS', 45000),
  topupOrderTtlSec: num('TOPUP_ORDER_TTL_SEC', 1800),
  referralRate: num('REFERRAL_REBATE_RATE', 0.05),
  legacyKeyExpiresAt: process.env.LEGACY_KEY_EXPIRES_AT || '2026-12-18T08:30:00Z',
  upstreamTimeoutMs: num('UPSTREAM_TIMEOUT_MS', 120000),
  logLevel: process.env.LOG_LEVEL || 'info',
  // batas output per request (estimasi biaya + proteksi pemilik)
  maxTokensDefault: num('MAX_TOKENS_DEFAULT', 4096), // disuntik bila klien tidak kirim max_tokens
  maxTokensLimit: num('MAX_TOKENS_LIMIT', 32768),    // ditolak bila diminta lebih dari ini
  bodyLimit: process.env.BODY_LIMIT || '10mb',
  // akun layanan: TIDAK dipotong saldo (keputusan produk 13 Des 2026).
  // nopal-gratis & pembeliuji BUKAN layanan — dipotong saldo seperti buyer biasa.
  serviceAccounts: (process.env.SERVICE_ACCOUNTS || 'wang,wangpay,wangmin,bansos')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
};

module.exports = cfg;
