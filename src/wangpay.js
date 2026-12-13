'use strict';
/**
 * Klien WangPay (sistem QRIS di server yang sama).
 *
 * KONTRAK (dari tinjauan Aruna 13 Des 2026 — VERIFIKASI AKHIR menyusul saat
 * dokumentasi / server.mjs WangPay tersedia):
 *   - create : POST /pay/admin/orders/create  (path bisa di-override .env)
 *   - status : GET  /pay/admin/orders/<ref>   (endpoint admin WangPay)
 *   - amount yang dikirim = NOMINAL BERSIH. WangPay yang menambahkan kode unik
 *     1–99 sendiri; total QR & kode unik diambil dari RESPONS WangPay.
 *   - kredit saldo tetap memakai nominal bersih (kode unik tak pernah dikredit).
 *
 * Mode dry-run (WANGPAY_DRY_RUN=1, default MATI) menghasilkan QRIS palsu untuk
 * uji tanpa bayar — mensimulasikan perilaku WangPay (kode unik dari "WangPay").
 *
 * Alur top up:
 *   1. buatOrder  -> dapat qris payload + ref + total + kode unik (dari WangPay)
 *   2. (GoBiz auto-settle; order besar antre konfirmasi di WangPay)
 *   3. cekStatus  -> 'lunas' | 'menunggu_konfirmasi' | 'pending' | 'gagal'
 *   4. saat lunas -> kredit saldo kategori + rebate referral
 */
const cfg = require('./config');

class WangPayError extends Error {
  constructor(msg) { super(msg); this.public = true; }
}

async function panggil(pathname, { method = 'POST', body } = {}) {
  const url = cfg.wangpay.baseUrl + pathname;
  const headers = { 'content-type': 'application/json' };
  if (cfg.wangpay.adminToken) {
    headers.authorization = `Bearer ${cfg.wangpay.adminToken}`;
    headers['x-admin-token'] = cfg.wangpay.adminToken;
  }
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new WangPayError(`WangPay merespons ${res.status}: ${t.slice(0, 200)}`);
  }
  return res.json();
}

/**
 * Buat order QRIS — kirim NOMINAL BERSIH, terima total + kode unik dari WangPay.
 * @param {object} o { nominalRupiah, kategori, username, orderId }
 * @returns {Promise<{ref:string, qrPayload:string, totalRupiah:number,
 *   kodeUnik:number, manual:boolean, dryRun?:boolean}>}
 */
async function buatOrder({ nominalRupiah, kategori, username, orderId }) {
  if (cfg.wangpay.dryRun) {
    // simulasi WangPay: kode unik 1–99 DITAMBAHKAN di sini (bukan di pengirim)
    const kodeUnik = 1 + Math.floor(Math.random() * 99);
    const total = nominalRupiah + kodeUnik;
    return {
      ref: 'dry-' + orderId,
      qrPayload: `00020101021226670016ID.CO.QRIS.WWW011893600914212345670210WANGHOST0303UMI51440014ID.CO.QRIS.WWW0215ID10200123456780303UMI5204581253033605802ID5909WANGHOST6007JAKARTA61051211062070703A016304ABCD${String(orderId).slice(-6)}`,
      totalRupiah: total,
      kodeUnik,
      manual: total > cfg.topupManualLimitRupiah,
      dryRun: true,
    };
  }
  const data = await panggil(cfg.wangpay.createOrderPath, {
    method: 'POST',
    body: {
      amount: nominalRupiah, // NOMINAL BERSIH — WangPay menambah kode uniknya sendiri
      remark: `wanghost:${kategori}:${username}:${orderId}`,
      order_id: orderId,
      external_id: orderId,
    },
  });
  const ref = data.id || data.ref || data.order_id || data.qris_id || '';
  const qrPayload = data.qr || data.qr_payload || data.qr_string || data.qr_url || data.link || '';
  if (!ref || !qrPayload) {
    throw new WangPayError('Respons WangPay tidak memuat ref/QRIS: ' + JSON.stringify(data).slice(0, 200));
  }
  // total & kode unik dari respons WangPay (fallback: hitung dari nominal)
  const kodeUnikRes = Number(data.unique_code ?? data.kode_unik ?? data.unique ?? NaN);
  const totalRes = Number(data.total ?? data.total_amount ?? data.grand_total ?? NaN);
  let kodeUnik = Number.isFinite(kodeUnikRes) ? kodeUnikRes : 0;
  let totalRupiah = Number.isFinite(totalRes) ? totalRes : 0;
  if (!totalRupiah) totalRupiah = nominalRupiah + kodeUnik;
  if (!kodeUnik && totalRupiah > nominalRupiah) kodeUnik = totalRupiah - nominalRupiah;
  const manual = Boolean(data.manual || data.needs_confirmation
    || totalRupiah > cfg.topupManualLimitRupiah);
  return { ref, qrPayload, totalRupiah, kodeUnik, manual };
}

/**
 * Cek status order.
 * @returns {Promise<'pending'|'menunggu_konfirmasi'|'lunas'|'gagal'|'kedaluwarsa'>}
 */
async function cekStatus(ref) {
  if (cfg.wangpay.dryRun) {
    return 'pending'; // dibayar lewat bayarDryRun() hanya untuk uji
  }
  const data = await panggil(`${cfg.wangpay.orderStatusPath}/${encodeURIComponent(ref)}`, { method: 'GET' });
  const s = String(data.status || data.state || '').toLowerCase();
  if (['paid', 'settle', 'settled', 'lunas', 'success', 'completed'].includes(s)) return 'lunas';
  if (['manual', 'menunggu_konfirmasi', 'pending_manual', 'awaiting_confirmation'].includes(s)) return 'menunggu_konfirmasi';
  if (['expired', 'kedaluwarsa', 'cancel', 'cancelled'].includes(s)) return 'kedaluwarsa';
  if (['failed', 'gagal', 'error'].includes(s)) return 'gagal';
  return 'pending';
}

/**
 * Simulasi pembayaran (HANYA mode dry-run / uji lokal).
 * Dipakai skrip uji agar top up bisa "lunas" tanpa bayar sungguhan.
 */
function bayarDryRun(ref) {
  if (!cfg.wangpay.dryRun) throw new WangPayError('Simulasi hanya di mode dry-run.');
  dryRunPaid.add(String(ref));
  return true;
}
const dryRunPaid = new Set();

// cekStatus dry-run menghormati set bayarDryRun
const cekStatusAsli = cekStatus;
async function cekStatusWrap(ref) {
  if (cfg.wangpay.dryRun && dryRunPaid.has(String(ref))) return 'lunas';
  return cekStatusAsli(ref);
}

module.exports = { buatOrder, cekStatus: cekStatusWrap, bayarDryRun, WangPayError };
