'use strict';
/** Halaman publik + akun pembeli (daftar, masuk, dompet, top up, token, riwayat, harga, katalog). */
const express = require('express');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const cfg = require('./config');
const dbmod = require('./db');
const auth = require('./auth');
const billing = require('./billing');
const wangpay = require('./wangpay');
const util = require('./util');
const V = require('./views/pages');
const { flashHtml } = require('./views/layout');

// flash berbasis cookie (lihat auth.js) — req.sessionFlash tidak selamat dari redirect
const { getFlash, setFlash } = auth;

function router(deps) {
  const { db } = deps;
  const r = express.Router();

  const noticeText = () => {
    const n = db.get('SELECT body FROM notices WHERE active = 1 ORDER BY updated_at DESC LIMIT 1');
    return n ? n.body : '';
  };

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // ---------- publik ----------
  r.get('/', wrap((req, res) => {
    const murmer = billing.listModels(db, 'murmer');
    const hype = billing.listModels(db, 'hype');
    const per1k = (arr) => arr.length ? Math.min(...arr.filter((m) => m.billing !== 'flat').map((m) => m.price_ratio * 1000), Infinity) : 0;
    const mulaiM = per1k(murmer);
    const mulaiH = per1k(hype);
    res.send(V.beranda({
      user: req.user, notice: noticeText(),
      stats: {
        murmer: murmer.length, hype: hype.length,
        hargaMulaiMurmer: Number.isFinite(mulaiM) ? util.unitsToRupiah(Math.round(mulaiM)) : 0,
        hargaMulaiHype: Number.isFinite(mulaiH) ? util.unitsToRupiah(Math.round(mulaiH)) : 0,
      },
    }));
  }));

  r.get('/harga', wrap((req, res) => {
    res.send(V.harga({
      user: req.user, notice: noticeText(),
      models: billing.listModels(db, null),
    }));
  }));

  r.get('/katalog', wrap((req, res) => {
    const kategori = req.query.kategori === 'hype' ? 'hype' : 'murmer';
    res.send(V.katalog({
      user: req.user, notice: noticeText(), kategori,
      models: billing.listModels(db, kategori),
    }));
  }));

  // ---------- daftar ----------
  r.get('/daftar', wrap((req, res) => {
    if (req.user) return res.redirect('/dompet');
    res.send(V.daftar({
      notice: noticeText(), flash: getFlash(req),
      turnstileSiteKey: cfg.turnstileSiteKey,
    }));
  }));

  r.post('/daftar', wrap(async (req, res) => {
    const g = auth.guardForm(req, { key: 'daftar', max: 6, windowSec: 900 });
    if (!g.ok) { setFlash(req, 'bad', g.reason); return res.redirect('/daftar'); }

    const ts = await auth.verifyTurnstile(req.body['cf-turnstile-response'], req.ip);
    if (!ts) { setFlash(req, 'bad', 'Verifikasi keamanan gagal. Coba lagi.'); return res.redirect('/daftar'); }

    const username = String(req.body.username || '').trim();
    const email = String(req.body.email || '').trim();
    const password = String(req.body.password || '');
    const aff = String(req.body.aff || '').trim();

    if (!/^[A-Za-z0-9_-]{3,20}$/.test(username)) {
      setFlash(req, 'bad', 'Username 3-20 karakter (huruf, angka, - atau _).');
      return res.redirect('/daftar');
    }
    if (!email.includes('@') || email.length > 50) {
      setFlash(req, 'bad', 'Email tidak valid.'); return res.redirect('/daftar');
    }
    if (password.length < 8) {
      setFlash(req, 'bad', 'Password minimal 8 karakter.'); return res.redirect('/daftar');
    }
    if (db.get('SELECT id FROM users WHERE username = ?', username)) {
      setFlash(req, 'bad', 'Username sudah dipakai.'); return res.redirect('/daftar');
    }

    let inviterId = 0;
    if (aff) {
      const inv = db.get('SELECT id FROM users WHERE aff_code = ?', aff);
      if (inv) inviterId = inv.id;
    }

    const hash = bcrypt.hashSync(password, 10);
    const affCode = util.randomHex(6);
    const info = db.run(
      `INSERT INTO users (username, email, password_hash, role, status, created_at,
        display_name, aff_code, inviter_id)
       VALUES (?,?,?,'buyer','active',?,?,?,?)`,
      username, email, hash, util.now(), username, affCode, inviterId
    );

    const sess = auth.createSession(db, info.lastInsertRowid, req.ip);
    auth.setSessionCookie(res, sess.sid, sess.expires);
    setFlash(req, 'ok', 'Pendaftaran berhasil. Selamat datang di WANGHOST.');
    res.redirect('/dompet');
  }));

  // ---------- masuk ----------
  r.get('/masuk', wrap((req, res) => {
    if (req.user) return res.redirect('/dompet');
    res.send(V.masuk({
      notice: noticeText(), flash: getFlash(req),
      next: req.query.next || '', turnstileSiteKey: cfg.turnstileSiteKey,
    }));
  }));

  r.post('/masuk', wrap(async (req, res) => {
    const g = auth.guardForm(req, { key: 'masuk', max: 8, windowSec: 900 });
    if (!g.ok) { setFlash(req, 'bad', g.reason); return res.redirect('/masuk'); }

    const ts = await auth.verifyTurnstile(req.body['cf-turnstile-response'], req.ip);
    if (!ts) { setFlash(req, 'bad', 'Verifikasi keamanan gagal. Coba lagi.'); return res.redirect('/masuk'); }

    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    const next = String(req.body.next || '');

    const user = db.get('SELECT * FROM users WHERE username = ? OR email = ?', username, username);
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      setFlash(req, 'bad', 'Username atau password salah.');
      return res.redirect('/masuk' + (next ? '?next=' + encodeURIComponent(next) : ''));
    }
    if (user.status !== 'active') {
      setFlash(req, 'bad', 'Akun tidak aktif. Hubungi admin.');
      return res.redirect('/masuk');
    }
    db.run('UPDATE users SET last_login_at = ? WHERE id = ?', util.now(), user.id);
    const sess = auth.createSession(db, user.id, req.ip);
    auth.setSessionCookie(res, sess.sid, sess.expires);
    if (next && next.startsWith('/') && !next.startsWith('//')) return res.redirect(next);
    res.redirect('/dompet');
  }));

  r.post('/keluar', wrap((req, res) => {
    auth.destroySession(db, req.sid);
    auth.clearSessionCookie(res);
    res.redirect('/');
  }));

  // ---------- dompet ----------
  r.get('/dompet', auth.requireLogin, wrap((req, res) => {
    const orders = db.all('SELECT * FROM topup_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 5', req.user.id);
    res.send(V.dompet({
      user: req.user, notice: noticeText(), flash: getFlash(req), orders,
    }));
  }));

  // ---------- top up ----------
  r.get('/topup', auth.requireLogin, wrap(async (req, res) => {
    const kategori = req.query.kategori === 'hype' ? 'hype' : 'murmer';

    // ada order aktif ditampilkan ulang?
    const orderId = req.query.order;
    if (orderId) {
      const o = db.get('SELECT * FROM topup_orders WHERE order_id = ? AND user_id = ?', orderId, req.user.id);
      if (o) return res.send(await renderTopupOrder(req, o));
    }

    const nominal = Math.floor(Number(req.query.nominal));
    if (!req.query.nominal) {
      return res.send(V.topup({
        user: req.user, notice: noticeText(), flash: getFlash(req),
        kategori, order: null,
      }));
    }
    if (!Number.isFinite(nominal) || nominal < cfg.topupMinRupiah) {
      setFlash(req, 'bad', `Nominal minimum ${util.fmtRp(cfg.topupMinRupiah)}.`);
      return res.redirect('/topup?kategori=' + kategori);
    }

    // buat order
    const kodeUnik = util.uniqueCode();
    const order_id = 'WH' + Date.now().toString(36).toUpperCase() + util.randomHex(3).toUpperCase();
    let qrisRef = '', qrPayload = '';
    try {
      const hasil = await wangpay.buatOrder({
        nominalRupiah: nominal, kodeUnik, kategori,
        username: req.user.username, orderId: order_id,
      });
      qrisRef = hasil.ref;
      qrPayload = hasil.qrPayload;
    } catch (e) {
      console.error('[topup] WangPay gagal:', e.message);
      setFlash(req, 'bad', 'Gateway pembayaran sedang tidak tersedia. Coba lagi nanti.');
      return res.redirect('/topup?kategori=' + kategori);
    }

    const units = util.rupiahToUnits(nominal);
    db.run(
      `INSERT INTO topup_orders
       (order_id, user_id, category, nominal_units, nominal_rupiah, kode_unik, total_bayar,
        status, qris_ref, created_at)
       VALUES (?,?,?,?,?,?,?, 'pending', ?, ?)`,
      order_id, req.user.id, kategori, units, nominal, kodeUnik,
      nominal + kodeUnik, qrisRef, util.now()
    );
    // simpan payload QRIS sementara di settings (bisa juga di order; cukup untuk render)
    db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
      'qr:' + order_id, qrPayload);

    const o = db.get('SELECT * FROM topup_orders WHERE order_id = ?', order_id);
    res.redirect('/topup?order=' + encodeURIComponent(order_id));
  }));

  async function renderTopupOrder(req, o) {
    const qrPayload = (db.get('SELECT value FROM settings WHERE key = ?', 'qr:' + o.order_id) || {}).value || '';
    let qrImage = '';
    if (qrPayload) {
      try { qrImage = await QRCode.toDataURL(qrPayload, { margin: 1, width: 440 }); } catch (_) {}
    }
    let status = o.status;
    // cek status ke WangPay bila masih pending
    if (status === 'pending' && o.qris_ref) {
      try {
        const s = await wangpay.cekStatus(o.qris_ref);
        if (s !== status) {
          db.run('UPDATE topup_orders SET status = ? WHERE id = ?', s, o.id);
          status = s;
        }
      } catch (_) {}
    }
    if (status === 'lunas' && !o.paid_at) {
      lunasiOrder(db, o.id);
      const fresh = db.get('SELECT * FROM topup_orders WHERE id = ?', o.id);
      return V.topup({
        user: req.user, notice: noticeText(), flash: null,
        kategori: fresh.category, order: { ...fresh, qrImage, __flash: { kind: 'ok', msg: 'Pembayaran diterima.' } },
      });
    }
    return V.topup({
      user: req.user, notice: noticeText(), flash: null,
      kategori: o.category, order: { ...o, status, qrImage },
    });
  }

  r.get('/api/topup/:orderId', auth.requireLogin, wrap(async (req, res) => {
    const o = db.get('SELECT * FROM topup_orders WHERE order_id = ? AND user_id = ?',
      req.params.orderId, req.user.id);
    if (!o) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    let status = o.status;
    if (status === 'pending' && o.qris_ref) {
      try {
        status = await wangpay.cekStatus(o.qris_ref);
        if (status !== o.status) db.run('UPDATE topup_orders SET status = ? WHERE id = ?', status, o.id);
      } catch (_) {}
    }
    if (status === 'lunas' && !o.paid_at) lunasiOrder(db, o.id);
    res.json({ status: status === 'lunas' ? 'lunas' : status });
  }));

  /**
   * Kredit order lunas: nominal saja (bukan kode unik) + rebate referral 5%
   * ke pengundang pada kategori yang sama. Idempoten.
   */
  function lunasiOrder(db, orderId) {
    db.tx(() => {
      const o = db.get('SELECT * FROM topup_orders WHERE id = ?', orderId);
      if (!o || o.paid_at) return;
      billing.tambahSaldo(db, o.user_id, o.category, o.nominal_units);

      // referral: 5% dari nominal masuk ke pengundang, kategori yang sama
      const buyer = db.get('SELECT * FROM users WHERE id = ?', o.user_id);
      let referralUnit = 0;
      if (buyer && buyer.inviter_id) {
        referralUnit = Math.round(o.nominal_units * cfg.referralRate);
        if (referralUnit > 0) {
          billing.tambahSaldo(db, buyer.inviter_id, o.category, referralUnit);
        }
      }
      db.run('UPDATE topup_orders SET status = ?, paid_at = ?, referral_granted = ? WHERE id = ?',
        'lunas', util.now(), referralUnit, orderId);
      // catat juga sebagai log topup di riwayat pemakaian? tidak — riwayat top up dari orders
    });
  }
  deps.lunasiOrder = lunasiOrder;

  // ---------- token API ----------
  r.get('/token', auth.requireLogin, wrap((req, res) => {
    const tokens = db.all('SELECT * FROM tokens WHERE user_id = ? ORDER BY created_at DESC', req.user.id);
    res.send(V.tokenPage({
      user: req.user, notice: noticeText(), flash: getFlash(req),
      tokens, newToken: req.newToken || null,
    }));
  }));

  r.post('/token', auth.requireLogin, wrap((req, res) => {
    const g = auth.guardForm(req, { key: 'token', max: 10, windowSec: 900 });
    if (!g.ok) { setFlash(req, 'bad', g.reason); return res.redirect('/token'); }
    const name = String(req.body.name || '').slice(0, 40);
    const scope = req.body.scope === 'murmer' ? 'murmer' : 'dua';
    const token = util.newApiToken();
    db.run(
      `INSERT INTO tokens (user_id, name, token, kind, scope, created_at)
       VALUES (?,?,?,?,?,?)`,
      req.user.id, name, token, 'umum', scope, util.now()
    );
    req.newToken = token;
    const tokens = db.all('SELECT * FROM tokens WHERE user_id = ? ORDER BY created_at DESC', req.user.id);
    res.send(V.tokenPage({
      user: req.user, notice: noticeText(), flash: { kind: 'ok', msg: 'Token berhasil dibuat.' },
      tokens, newToken: token,
    }));
  }));

  r.post('/token/:id/nonaktif', auth.requireLogin, wrap((req, res) => {
    db.run("UPDATE tokens SET status = 'disabled' WHERE id = ? AND user_id = ?",
      req.params.id, req.user.id);
    res.redirect('/token');
  }));
  r.post('/token/:id/aktifkan', auth.requireLogin, wrap((req, res) => {
    db.run("UPDATE tokens SET status = 'active' WHERE id = ? AND user_id = ?",
      req.params.id, req.user.id);
    res.redirect('/token');
  }));

  // ---------- riwayat ----------
  r.get('/riwayat', auth.requireLogin, wrap((req, res) => {
    const tab = req.query.tab === 'topup' ? 'topup' : 'pemakaian';
    const logs = db.all('SELECT * FROM usage_logs WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 100', req.user.id);
    const orders = db.all('SELECT * FROM topup_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', req.user.id);
    res.send(V.riwayat({ user: req.user, notice: noticeText(), logs, orders, tab }));
  }));

  return r;
}

module.exports = router;
