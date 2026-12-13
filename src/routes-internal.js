'use strict';
/**
 * API internal untuk bot WhatsApp Senja (redeem + cek saldo + tautkan + top up).
 * Auth: header X-Internal-Key: <INTERNAL_API_KEY>
 * Bot dipasangkan terpisah oleh pemilik — endpoint ini hanya penyedia pengganti
 * API panel lama yang dipakai bot.
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const cfg = require('./config');
const billing = require('./billing');
const util = require('./util');

function router(deps) {
  const { db } = deps;
  const r = express.Router();

  r.use((req, res, next) => {
    // hanya header — ?key= di URL bocor ke log server/proxy
    const key = req.headers['x-internal-key'] || '';
    if (!cfg.internalApiKey || key !== cfg.internalApiKey) {
      return res.status(401).json({ error: 'Unauthorized.' });
    }
    next();
  });

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // .saldo — cek dua saldo
  r.get('/saldo', wrap((req, res) => {
    const u = cariPengguna(req.query.username || req.query.user);
    if (!u) return res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
    res.json({
      username: u.username,
      murmer: { unit: u.saldo_murmer, rupiah: util.unitsToRupiah(u.saldo_murmer) },
      hype: { unit: u.saldo_hype, rupiah: util.unitsToRupiah(u.saldo_hype) },
      referral: { unit: u.saldo_referral, rupiah: util.unitsToRupiah(u.saldo_referral) },
    });
  }));

  // .pemakaian — riwayat ringkas
  r.get('/pemakaian', wrap((req, res) => {
    const u = cariPengguna(req.query.username || req.query.user);
    if (!u) return res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
    const rows = db.all(
      `SELECT model, category, prompt_tokens, completion_tokens, cost_units, status, created_at
       FROM usage_logs WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
      u.id, limit
    );
    const hari = Math.min(30, Math.max(1, Number(req.query.hari) || 7));
    const sejak = util.now() - hari * 86400;
    const ringkas = db.all(
      `SELECT category, COUNT(*) AS jml, SUM(cost_units) AS total
       FROM usage_logs WHERE user_id = ? AND created_at >= ? GROUP BY category`,
      u.id, sejak
    );
    res.json({
      username: u.username,
      ringkas_hari: hari,
      ringkas: ringkas.map((x) => ({
        category: x.category, jumlah: x.jml, total_unit: x.total || 0,
        total_rupiah: util.unitsToRupiah(x.total || 0),
      })),
      log: rows.map((l) => ({
        model: l.model, category: l.category,
        prompt_tokens: l.prompt_tokens, completion_tokens: l.completion_tokens,
        biaya_unit: l.cost_units, biaya_rupiah: util.unitsToRupiah(l.cost_units),
        status: l.status, waktu: l.created_at,
      })),
    });
  }));

  // .tautkan — ikat nomor WA ke akun (satu nomor = satu akun)
  r.post('/tautkan', wrap((req, res) => {
    const u = cariPengguna(req.body.username);
    if (!u) return res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
    const wa = String(req.body.wa || req.body.nomor || '').replace(/[^0-9]/g, '');
    if (wa.length < 8) return res.status(400).json({ error: 'Nomor WA tidak valid.' });
    const pemilik = db.get('SELECT id, username FROM users WHERE wa_bind = ? AND id != ?', wa, u.id);
    if (pemilik) {
      return res.status(409).json({ error: `Nomor sudah terikat ke akun ${pemilik.username}.` });
    }
    db.run('UPDATE users SET wa_bind = ? WHERE id = ?', wa, u.id);
    res.json({ ok: true, username: u.username, wa });
  }));

  // kode redeem — tukar ke saldo kategori tertentu
  r.post('/redeem', wrap((req, res) => {
    const code = String(req.body.code || '').trim();
    const kategori = req.body.kategori === 'hype' ? 'hype' : 'murmer';
    const u = cariPengguna(req.body.username);
    if (!u) return res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
    if (!code) return res.status(400).json({ error: 'Kode kosong.' });

    const hasil = db.tx(() => {
      const red = db.get("SELECT * FROM redemptions WHERE code = ? AND status = 'unused'", code);
      if (!red) return { error: 'Kode tidak ditemukan atau sudah dipakai.' };
      db.run("UPDATE redemptions SET status = 'used', used_by = ?, used_at = ? WHERE id = ?",
        u.id, util.now(), red.id);
      billing.tambahSaldo(db, u.id, kategori, red.value_units);
      return { ok: true, value_unit: red.value_units, kategori };
    });
    if (hasil.error) return res.status(400).json({ error: hasil.error });
    console.log(`[internal] redeem ${code.slice(0, 4)}**** oleh ${u.username} -> ${kategori} ${hasil.value_unit} unit`);
    res.json({ ok: true, username: u.username, kategori: hasil.kategori, unit: hasil.value_unit,
      rupiah: util.unitsToRupiah(hasil.value_unit) });
  }));

  // daftar order top up per kategori (untuk bendahara/testimoni bot)
  r.get('/topup', wrap((req, res) => {
    const kategori = ['murmer', 'hype'].includes(req.query.kategori) ? req.query.kategori : null;
    const sejak = Number(req.query.sejak) || util.now() - 30 * 86400;
    let sql = `SELECT o.*, u.username FROM topup_orders o LEFT JOIN users u ON u.id = o.user_id
               WHERE o.status = 'lunas' AND o.paid_at >= ?`;
    const args = [sejak];
    if (kategori) { sql += ' AND o.category = ?'; args.push(kategori); }
    sql += ' ORDER BY o.paid_at DESC LIMIT 200';
    const rows = db.all(sql, ...args);
    res.json({
      total_murmer: rows.filter((x) => x.category === 'murmer').reduce((s, x) => s + x.nominal_rupiah, 0),
      total_hype: rows.filter((x) => x.category === 'hype').reduce((s, x) => s + x.nominal_rupiah, 0),
      order: rows.map((o) => ({
        order_id: o.order_id, username: o.username, kategori: o.category,
        nominal_rupiah: o.nominal_rupiah, paid_at: o.paid_at,
      })),
    });
  }));

  // info pengguna by WA (untuk bind otomatis)
  r.get('/pengguna', wrap((req, res) => {
    const wa = String(req.query.wa || '').replace(/[^0-9]/g, '');
    if (!wa) return res.status(400).json({ error: 'wa wajib.' });
    const u = db.get('SELECT * FROM users WHERE wa_bind = ?', wa);
    if (!u) return res.status(404).json({ error: 'Belum terikat.' });
    res.json({
      username: u.username,
      murmer: util.unitsToRupiah(u.saldo_murmer),
      hype: util.unitsToRupiah(u.saldo_hype),
    });
  }));

  function cariPengguna(x) {
    const s = String(x || '').trim();
    if (!s) return null;
    // peka-huruf-kecil: Wang == wang (akun kembar dilarang di migrasi & daftar)
    return db.get('SELECT * FROM users WHERE lower(username) = lower(?) OR lower(email) = lower(?)', s, s);
  }

  return r;
}

module.exports = router;
