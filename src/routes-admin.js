'use strict';
/** Admin: pembeli+saldo, model/harga, kanal upstream, order top up, notice. */
const express = require('express');
const auth = require('./auth');
const billing = require('./billing');
const util = require('./util');
const V = require('./views/admin');

function router(deps) {
  const { db } = deps;
  const r = express.Router();
  r.use(auth.requireLogin, auth.requireAdmin);

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  // flash berbasis cookie (lihat auth.js) — req.sessionFlash tidak selamat dari redirect
  const { getFlash, setFlash } = auth;

  // jejak audit permanen di DB (bukan hanya console) — jalur uang
  const audit = (req, action, detail) => {
    try {
      db.run('INSERT INTO audit_log (at, actor, action, detail) VALUES (?,?,?,?)',
        util.now(), (req.user && req.user.username) || '?', action, String(detail || '').slice(0, 500));
    } catch (e) { console.error('[audit]', e.message); }
  };

  // ---------- pembeli & saldo ----------
  r.get('/pembeli', wrap((req, res) => {
    const q = String(req.query.q || '').trim();
    let rows;
    if (q) {
      rows = db.all(
        `SELECT * FROM users WHERE username LIKE ? OR email LIKE ? ORDER BY id LIMIT 200`,
        `%${q}%`, `%${q}%`
      );
    } else {
      rows = db.all('SELECT * FROM users ORDER BY id LIMIT 200');
    }
    res.send(V.pembeli({
      user: req.user, notice: '', flash: getFlash(req), rows, q,
    }));
  }));

  r.post('/saldo', wrap((req, res) => {
    const { username, kategori, op } = req.body;
    const nominal = Math.floor(Number(req.body.nominal));
    if (!['murmer', 'hype'].includes(kategori)) {
      setFlash(req, 'bad', 'Kategori tidak valid.'); return res.redirect('/admin/pembeli');
    }
    if (!Number.isFinite(nominal) || nominal <= 0) {
      setFlash(req, 'bad', 'Nominal tidak valid.'); return res.redirect('/admin/pembeli');
    }
    const u = db.get('SELECT * FROM users WHERE username = ?', String(username || '').trim());
    if (!u) { setFlash(req, 'bad', 'Pengguna tidak ditemukan.'); return res.redirect('/admin/pembeli'); }

    const unit = util.rupiahToUnits(nominal);
    if (op === 'kurang') {
      db.run(`UPDATE users SET saldo_${kategori} = MAX(0, saldo_${kategori} - ?) WHERE id = ?`, unit, u.id);
    } else {
      billing.tambahSaldo(db, u.id, kategori, unit);
    }
    audit(req, op === 'kurang' ? 'saldo.kurang' : 'saldo.tambah',
      `${u.username} ${kategori} ${util.fmtRp(nominal)} (${unit} unit)`);
    console.log(`[admin] ${req.user.username} ${op} saldo ${kategori} ${util.fmtRp(nominal)} untuk ${u.username}`);
    setFlash(req, 'ok', `Saldo ${kategori} ${u.username} ${op === 'kurang' ? 'dikurangi' : 'ditambah'} ${util.fmtRp(nominal)}.`);
    res.redirect('/admin/pembeli?q=' + encodeURIComponent(u.username));
  }));

  // ---------- model & harga ----------
  r.get('/model', wrap((req, res) => {
    const models = billing.listModels(db, null, false, false);
    const channels = db.all('SELECT id, name FROM channels');
    res.send(V.model({ user: req.user, notice: '', flash: getFlash(req), models, channels }));
  }));

  r.post('/model', wrap((req, res) => {
    const b = req.body;
    const name = String(b.name || '').trim();
    if (!/^wh-[A-Za-z0-9._-]+$/.test(name)) {
      setFlash(req, 'bad', 'Nama model harus diawali wh-.');
      return res.redirect('/admin/model');
    }
    const category = b.category === 'hype' ? 'hype' : 'murmer';
    const billingMode = b.billing === 'flat' ? 'flat' : 'token';
    const priceRatio = Math.max(0, Number(b.price_ratio) || 0);
    const completionRatio = Math.max(0.01, Number(b.completion_ratio) || 1);
    const priceFlat = Math.max(0, Math.floor(Number(b.price_flat) || 0));

    const existing = db.get('SELECT * FROM models WHERE name = ?', name);
    if (existing) {
      db.run(
        `UPDATE models SET category = ?, billing = ?, price_ratio = ?, completion_ratio = ?, price_flat = ?
         WHERE id = ?`,
        category, billingMode, priceRatio, completionRatio, priceFlat, existing.id
      );
      setFlash(req, 'ok', `Model ${name} diperbarui.`);
    } else {
      db.run(
        `INSERT INTO models (name, category, billing, price_ratio, completion_ratio, price_flat, enabled, sort_order)
         VALUES (?,?,?,?,?,?,1,0)`,
        name, category, billingMode, priceRatio, completionRatio, priceFlat
      );
      setFlash(req, 'ok', `Model ${name} ditambahkan.`);
    }
    console.log(`[admin] ${req.user.username} simpan model ${name} (${category}, ${billingMode})`);
    res.redirect('/admin/model');
  }));

  r.post('/model/:id/toggle', wrap((req, res) => {
    const m = db.get('SELECT * FROM models WHERE id = ?', req.params.id);
    if (m) {
      db.run('UPDATE models SET enabled = ? WHERE id = ?', m.enabled ? 0 : 1, m.id);
      console.log(`[admin] ${req.user.username} toggle model ${m.name} -> ${m.enabled ? 0 : 1}`);
    }
    res.redirect('/admin/model');
  }));

  r.post('/model/:id/hapus', wrap((req, res) => {
    const m = db.get('SELECT * FROM models WHERE id = ?', req.params.id);
    if (m) {
      db.run('DELETE FROM models WHERE id = ?', m.id);
      console.log(`[admin] ${req.user.username} hapus model ${m.name}`);
    }
    res.redirect('/admin/model');
  }));

  // ---------- kanal upstream ----------
  r.get('/kanal', wrap((req, res) => {
    const channels = db.all('SELECT * FROM channels ORDER BY id');
    const models = billing.listModels(db, null, false, false);
    res.send(V.kanal({ user: req.user, notice: '', flash: getFlash(req), channels, models }));
  }));

  r.post('/kanal', wrap((req, res) => {
    const b = req.body;
    const name = String(b.name || '').trim();
    const baseUrl = String(b.base_url || '').trim().replace(/\/+$/, '');
    if (!name || !/^https?:\/\//.test(baseUrl)) {
      setFlash(req, 'bad', 'Nama dan base URL (http/https) wajib.');
      return res.redirect('/admin/kanal');
    }
    const modelsList = String(b.models || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!modelsList.length) {
      setFlash(req, 'bad', 'Daftar model wajib (pisah koma).');
      return res.redirect('/admin/kanal');
    }
    let mapping = '{}';
    if (b.model_mapping && String(b.model_mapping).trim()) {
      try { JSON.parse(b.model_mapping); mapping = String(b.model_mapping); }
      catch (_) { setFlash(req, 'bad', 'Pemetaan model bukan JSON valid.'); return res.redirect('/admin/kanal'); }
    }
    const category = ['murmer', 'hype', 'dua'].includes(b.category) ? b.category : 'murmer';
    const priority = Math.floor(Number(b.priority) || 0);
    const weight = Math.max(1, Math.floor(Number(b.weight) || 1));
    const apiKey = String(b.api_key || '');

    if (b.id && String(b.id).trim()) {
      const id = Math.floor(Number(b.id));
      const old = db.get('SELECT * FROM channels WHERE id = ?', id);
      if (!old) { setFlash(req, 'bad', 'Kanal tidak ditemukan.'); return res.redirect('/admin/kanal'); }
      db.run(
        `UPDATE channels SET name = ?, base_url = ?, api_key = ?, models = ?, model_mapping = ?,
          category = ?, priority = ?, weight = ? WHERE id = ?`,
        name, baseUrl, apiKey || old.api_key, JSON.stringify(modelsList), mapping,
        category, priority, weight, id
      );
      setFlash(req, 'ok', `Kanal ${name} diperbarui.`);
    } else {
      if (!apiKey) { setFlash(req, 'bad', 'API key upstream wajib untuk kanal baru.'); return res.redirect('/admin/kanal'); }
      db.run(
        `INSERT INTO channels (name, base_url, api_key, models, model_mapping, category, priority, weight, status, created_at)
         VALUES (?,?,?,?,?,?,?,?,'active',?)`,
        name, baseUrl, apiKey, JSON.stringify(modelsList), mapping, category, priority, weight, util.now()
      );
      setFlash(req, 'ok', `Kanal ${name} ditambahkan.`);
    }
    // catat TANPA api key
    console.log(`[admin] ${req.user.username} simpan kanal ${name} (${baseUrl}, ${modelsList.length} model)`);
    res.redirect('/admin/kanal');
  }));

  r.post('/kanal/:id/toggle', wrap((req, res) => {
    const c = db.get('SELECT * FROM channels WHERE id = ?', req.params.id);
    if (c) {
      const next = c.status === 'active' ? 'disabled' : 'active';
      db.run('UPDATE channels SET status = ? WHERE id = ?', next, c.id);
      console.log(`[admin] ${req.user.username} toggle kanal ${c.name} -> ${next}`);
    }
    res.redirect('/admin/kanal');
  }));

  // ---------- order top up ----------
  r.get('/order', wrap((req, res) => {
    const orders = db.all(
      `SELECT o.*, u.username FROM topup_orders o
       LEFT JOIN users u ON u.id = o.user_id
       ORDER BY o.created_at DESC LIMIT 200`
    );
    res.send(V.order({ user: req.user, notice: '', flash: getFlash(req), orders }));
  }));

  r.post('/order/:orderId/lunas', wrap((req, res) => {
    const o = db.get('SELECT * FROM topup_orders WHERE order_id = ?', req.params.orderId);
    if (!o) { setFlash(req, 'bad', 'Order tidak ditemukan.'); return res.redirect('/admin/order'); }
    if (o.status === 'lunas') { setFlash(req, 'bad', 'Order sudah lunas.'); return res.redirect('/admin/order'); }
    deps.lunasiOrder(db, o.id);
    audit(req, 'order.lunas', `${o.order_id} ${o.category} ${util.fmtRp(o.nominal_rupiah)}`);
    console.log(`[admin] ${req.user.username} tandai lunas order ${o.order_id} (${o.category}, ${util.fmtRp(o.nominal_rupiah)})`);
    setFlash(req, 'ok', `Order ${o.order_id} lunas — saldo ${o.category} dikredit.`);
    res.redirect('/admin/order');
  }));

  r.post('/order/:orderId/gagal', wrap((req, res) => {
    const o = db.get('SELECT * FROM topup_orders WHERE order_id = ?', req.params.orderId);
    if (o && o.status !== 'lunas') {
      db.run("UPDATE topup_orders SET status = 'gagal' WHERE id = ?", o.id);
      audit(req, 'order.gagal', o.order_id);
      console.log(`[admin] ${req.user.username} gagalkan order ${o.order_id}`);
      setFlash(req, 'ok', `Order ${o.order_id} digagalkan.`);
    }
    res.redirect('/admin/order');
  }));

  // ---------- notice ----------
  r.get('/notice', wrap((req, res) => {
    const notices = db.all('SELECT * FROM notices WHERE active = 1 ORDER BY updated_at DESC');
    res.send(V.notice({ user: req.user, notice: '', flash: getFlash(req), notices }));
  }));

  r.post('/notice', wrap((req, res) => {
    const body = String(req.body.body || '').slice(0, 1000);
    db.run('UPDATE notices SET active = 0 WHERE active = 1');
    db.run('INSERT INTO notices (body, active, updated_at) VALUES (?, 1, ?)', body, util.now());
    audit(req, 'notice.set', `${body.length} karakter`);
    console.log(`[admin] ${req.user.username} perbarui notice (${body.length} karakter)`);
    setFlash(req, 'ok', 'Notice diperbarui.');
    res.redirect('/admin/notice');
  }));

  return r;
}

module.exports = router;
