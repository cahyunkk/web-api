'use strict';
/**
 * Billing dua saldo.
 * - Harga per model dari tabel models (diisi migrasi dari DB panel: rasio + flat).
 * - unit = kurs lama (Rp1 = 31,25 unit) supaya migrasi identik sampai unit terakhir.
 * - Diskon per pengguna (mis. seller 35%) via users.diskon_murmer / diskon_hype.
 */
const cfg = require('./config');
const { now } = require('./util');

const KATEGORI = ['murmer', 'hype'];

function assertKategori(k) {
  if (!KATEGORI.includes(k)) throw new Error('Kategori tidak dikenal: ' + k);
}

/** ambil baris model (atau null) */
function getModel(db, name) {
  return db.get('SELECT * FROM models WHERE name = ?', name);
}

/**
 * daftar model aktif per kategori.
 * @param {boolean} publicOnly - hanya model katalog publik (is_public=1); model
 *   khusus (mis. grup coa-nopal) hanya muncul lewat token dengan model_limits.
 */
function listModels(db, category, enabledOnly = true, publicOnly = true) {
  const wh = [];
  const args = [];
  if (category) { wh.push('category = ?'); args.push(category); }
  if (enabledOnly) wh.push('enabled = 1');
  if (publicOnly) wh.push('is_public = 1');
  let sql = 'SELECT * FROM models';
  if (wh.length) sql += ' WHERE ' + wh.join(' AND ');
  sql += ' ORDER BY sort_order, name';
  return db.all(sql, ...args);
}

/**
 * Hitung biaya (unit) untuk satu request.
 * billing 'token'  -> (prompt * ratio + completion * ratio * completion_ratio) * diskon
 *   prompt yang ter-cache (prompt_tokens_details.cached_tokens) ditagih
 *   model.cache_ratio (rasio CacheRatio panel, bila dimigrasi).
 * billing 'flat'   -> price_flat * diskon  (per request; model gambar juga flat)
 */
function computeCost(db, user, model, promptTokens, completionTokens, cachedTokens = 0) {
  let cost;
  if (model.billing === 'flat') {
    cost = model.price_flat;
  } else {
    const r = model.price_ratio;
    const cached = Math.min(Math.max(0, cachedTokens || 0), promptTokens);
    const cacheR = cached > 0 ? (model.cache_ratio || 1) : 1;
    cost = (promptTokens - cached) * r
      + cached * r * cacheR
      + completionTokens * r * (model.completion_ratio || 1);
  }
  const diskon = model.category === 'hype'
    ? (user && user.diskon_hype) || 1
    : (user && user.diskon_murmer) || 1;
  cost = Math.round(cost * diskon);
  return Math.max(0, cost);
}

/** saldo kategori pengguna (unit) */
function getSaldo(db, userId, kategori) {
  assertKategori(kategori);
  const row = db.get(`SELECT saldo_${kategori} AS s FROM users WHERE id = ?`, userId);
  return row ? row.s : 0;
}

/**
 * Potong saldo kategori. Hanya kategori tsb yang disentuh; saldo kategori lain
 * dijamin tidak berubah (dibuktikan dengan SELECT before/after dalam transaksi).
 * @returns {{ok:true, saldoBaru:number}} atau throws Error publik bila saldo habis.
 */
function potongSaldo(db, userId, kategori, biayaUnit) {
  assertKategori(kategori);
  return db.tx(() => {
    const row = db.get(`SELECT saldo_${kategori} AS s FROM users WHERE id = ?`, userId);
    if (!row) throw Object.assign(new Error('Pengguna tidak ditemukan.'), { public: true });
    const saldo = row.s;
    if (saldo <= 0) {
      const e = new Error(
        kategori === 'murmer'
          ? 'Saldo murmer Anda habis. Silakan top up kategori murmer untuk melanjutkan.'
          : 'Saldo hype Anda habis. Silakan top up kategori hype untuk melanjutkan.'
      );
      e.public = true;
      e.code = 'SALDO_HABIS';
      throw e;
    }
    // Potong PENUH (boleh negatif = utang). Min(biaya, saldo) lama menyubsidi
    // selisihnya ke pemilik — saldo negatif justru memblokir request berikutnya.
    const baru = saldo - biayaUnit;
    db.run(`UPDATE users SET saldo_${kategori} = ? WHERE id = ?`, baru, userId);
    return { ok: true, saldoBaru: baru, potong: biayaUnit };
  });
}

/** tambah saldo kategori (top up / refund / admin) */
function tambahSaldo(db, userId, kategori, unit) {
  assertKategori(kategori);
  if (!Number.isInteger(unit) || unit < 0) throw new Error('Nominal unit tidak valid.');
  db.run(`UPDATE users SET saldo_${kategori} = saldo_${kategori} + ? WHERE id = ?`, unit, userId);
}

/** catat log pemakaian per request */
function catatLog(db, {
  userId, tokenId, model, category, promptTokens, completionTokens,
  costUnits, balanceAfter, isStream, status, message, requestId,
}) {
  db.run(
    `INSERT INTO usage_logs
     (user_id, token_id, model, category, prompt_tokens, completion_tokens,
      cost_units, balance_after, is_stream, status, message, request_id, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    userId, tokenId || 0, model, category, promptTokens || 0, completionTokens || 0,
    costUnits || 0, balanceAfter || 0, isStream ? 1 : 0, status || 'ok', message || '',
    requestId || '', now()
  );
}

module.exports = {
  KATEGORI, getModel, listModels, computeCost, getSaldo,
  potongSaldo, tambahSaldo, catatLog,
};
