'use strict';
/**
 * Fixture SISTEMA LAMA untuk uji lokal:
 *   tmp-lama/one-api.db  — meniru skema new-api (users, tokens, options, channels, abilities, logs, topups, redemptions)
 *   tmp-lama/data.json   — data token pendamping dua saldo
 *   tmp-lama/kategori.json — 50 murmer (wh-nut-*) + 80 hype (wh-gk-*)
 *
 * Isi:
 *   - 22 pembeli dua saldo: akun utama (quota=murmer) + bayangan ds<id>h (quota=hype)
 *   - akun khusus: wang, wangpay, bansos, nopal-gratis, pembeliuji, wangmin
 *   - seller AuraVeZly (grup seller, ratio 0.65)
 *   - UNLI 10H: token dengan 17 model murmer + plafon
 *   - coa-nopal: 4 model khusus di luar katalog
 *   - key lama pembeli: expired_time = 18 Des 2026 16:30 WITA (atau tidak pernah -> dipaksa transisi)
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');

const TRANSITION = Math.floor(Date.parse('2026-12-18T16:30:00+08:00') / 1000);

function buatFixture(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const db = new DatabaseSync(path.join(dir, 'one-api.db'));
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT UNIQUE, email TEXT, password TEXT,
      role INTEGER DEFAULT 1, status INTEGER DEFAULT 1, quota INTEGER DEFAULT 0, used_quota INTEGER DEFAULT 0,
      "group" TEXT DEFAULT 'default', inviter_id INTEGER DEFAULT 0, aff_code TEXT, aff_quota INTEGER DEFAULT 0,
      created_at INTEGER, deleted_at INTEGER);
    CREATE TABLE tokens (id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT, key TEXT UNIQUE,
      status INTEGER DEFAULT 1, expired_time INTEGER DEFAULT -1, remain_quota INTEGER DEFAULT 0,
      unlimited_quota INTEGER DEFAULT 0, model_limits_enabled INTEGER DEFAULT 0, model_limits TEXT DEFAULT '',
      "group" TEXT DEFAULT '', used_quota INTEGER DEFAULT 0, created_time INTEGER);
    CREATE TABLE redemptions (id INTEGER PRIMARY KEY, key TEXT UNIQUE, status INTEGER DEFAULT 1,
      name TEXT, quota INTEGER DEFAULT 0, used_user_id INTEGER DEFAULT 0, created_time INTEGER, expired_time INTEGER DEFAULT 0);
    CREATE TABLE channels (id INTEGER PRIMARY KEY, name TEXT, type INTEGER DEFAULT 1, status INTEGER DEFAULT 1,
      base_url TEXT, key TEXT, models TEXT, "group" TEXT DEFAULT 'default', priority INTEGER DEFAULT 0,
      weight INTEGER DEFAULT 1, model_mapping TEXT DEFAULT '{}');
    CREATE TABLE abilities ("group" TEXT, model TEXT, channel_id INTEGER, enabled INTEGER DEFAULT 1);
    CREATE TABLE options (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE logs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, created_at INTEGER, type INTEGER,
      content TEXT, username TEXT, token_name TEXT, model_name TEXT, quota INTEGER DEFAULT 0,
      prompt_tokens INTEGER DEFAULT 0, completion_tokens INTEGER DEFAULT 0, is_stream INTEGER DEFAULT 0,
      token_id INTEGER DEFAULT 0, request_id TEXT DEFAULT '');
    CREATE TABLE topups (id INTEGER PRIMARY KEY, user_id INTEGER, amount INTEGER, money REAL,
      trade_no TEXT UNIQUE, payment_method TEXT, status TEXT, create_time INTEGER, complete_time INTEGER);
  `);

  // ---- katalog 130 model ----
  const murmer = Array.from({ length: 50 }, (_, i) => `wh-nut-${String(i + 1).padStart(3, '0')}`);
  const hype = Array.from({ length: 80 }, (_, i) => `wh-gk-${String(i + 1).padStart(3, '0')}`);
  const khusus = ['wh-coa-a', 'wh-coa-b', 'wh-coa-c', 'wh-coa-d']; // coa-nopal
  fs.writeFileSync(path.join(dir, 'kategori.json'), JSON.stringify({ murmer, hype }, null, 1));

  // ---- harga (ModelRatio 1 = $0.002/1K; QuotaPerUnit 500000) ----
  const ratio = {}; const price = {}; const comp = {};
  murmer.forEach((m, i) => { ratio[m] = Number((0.5 + (i % 7) * 0.25).toFixed(2)); comp[m] = 2; });
  hype.forEach((m, i) => { ratio[m] = Number((1 + (i % 5) * 0.5).toFixed(2)); comp[m] = 2; });
  khusus.forEach((m) => { ratio[m] = 1; comp[m] = 1; });
  // 3 model flat per kategori contoh (model gambar tetap flat)
  price[murmer[0]] = 0.02; price[murmer[1]] = 0.05; price[hype[0]] = 0.1;
  const insOpt = db.prepare('INSERT INTO options (key, value) VALUES (?,?)');
  insOpt.run('ModelRatio', JSON.stringify(ratio));
  insOpt.run('ModelPrice', JSON.stringify(price));
  insOpt.run('CompletionRatio', JSON.stringify(comp));
  insOpt.run('GroupRatio', JSON.stringify({ default: 1, seller: 0.65 }));
  insOpt.run('QuotaPerUnit', '500000');

  // ---- users: 22 pembeli + bayangan + khusus + admin + seller ----
  const insUser = db.prepare(`INSERT INTO users (id, username, email, password, role, status, quota, used_quota,
    "group", inviter_id, aff_code, aff_quota, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const hashCache = {};
  const hash = (pw) => (hashCache[pw] = hashCache[pw] || bcrypt.hashSync(pw, 10));

  let id = 1;
  const pembeli = [];
  for (let i = 1; i <= 22; i++) {
    const uname = `pembeli${String(i).padStart(2, '0')}`;
    const quota = 100000 + i * 1375; // unit, tidak bulat rupiah — menguji presisi
    const inviter = i > 5 ? 1 : 0; // pembeli01 jadi pengundang
    insUser.run(id, uname, `${uname}@uji.id`, hash('password-lama-123'), 1, 1, quota, 5000,
      'default', inviter, 'aff' + uname, i > 5 ? 5000 : 0, 1700000000 + i * 1000);
    pembeli.push({ id, uname, quota });
    id++;
    // bayangan ds<id>h -> saldo hype
    const qHype = 20000 + i * 777;
    insUser.run(id, `ds${id - 1}h`, '', hash('shadow-pass-xyz'), 1, 1, qHype, 0, 'default', 0, '', 0, 1700000000);
    pembeli[pembeli.length - 1].hype = qHype;
    pembeli[pembeli.length - 1].shadowId = id;
    id++;
  }

  // akun khusus
  const specials = [
    ['wang', 9999999, 'admin'], ['wangpay', 8888888, 'layanan'], ['wangmin', 7777777, 'layanan'],
    ['bansos', 6666666, 'gratisan'], ['nopal-gratis', 5555555, 'gratisan'], ['pembeliuji', 4444444, 'uji'],
  ];
  const specialIds = [];
  for (const [uname, q] of specials) {
    insUser.run(id, uname, `${uname}@uji.id`, hash('khusus-pass-999'), uname === 'wang' ? 100 : 1, 1,
      q, 0, 'default', 0, 'aff' + uname, 0, 1690000000);
    specialIds.push(id);
    id++;
  }
  // seller (diskon 35% via grup seller)
  insUser.run(id, 'AuraVeZly', 'seller@uji.id', hash('seller-pass-777'), 1, 1, 500000, 10000,
    'seller', 0, 'affseller', 12000, 1690000001);
  const sellerId = id; id++;
  // anggota coa-nopal
  insUser.run(id, 'nopalcore', 'nopal@uji.id', hash('nopal-pass-555'), 1, 1, 300000, 0,
    'coa-nopal', 0, 'affnopal', 0, 1690000002);
  const nopalId = id; id++;
  // admin baru? tidak perlu — wang sudah admin

  // ---- tokens ----
  const insTok = db.prepare(`INSERT INTO tokens (id, user_id, name, key, status, expired_time, remain_quota,
    unlimited_quota, model_limits_enabled, model_limits, "group", used_quota, created_time)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  let tid = 1;
  // key lama tiap pembeli (murmer, expired transisi) — beberapa tanpa expired (harus dipaksa)
  for (const b of pembeli) {
    const exp = (b.id % 3 === 0) ? -1 : TRANSITION; // sebagian tidak pernah kedaluwarsa
    insTok.run(tid++, b.id, 'key-lama', `sk-lama-${String(b.id).padStart(4, '0')}-abcdefghijklmnop`, 1,
      exp, 0, 1, 0, '', '', 1000, 1690000000);
  }
  // token pendamping ada di data.json (bukan di panel)
  // akun khusus: token normal
  specials.forEach(([uname], i) => {
    insTok.run(tid++, specialIds[i], 'token-khusus',
      `sk-khusus-${uname}-abcdefghijkl`, 1, -1, 0, 1, 0, '', '', 0, 1690000000);
  });
  // paket UNLI 10H: 17 model murmer + plafon 500000 unit, kedaluwarsa 10 hari
  const unliLimits = murmer.slice(0, 17).join(',');
  insTok.run(tid++, pembeli[0].id, 'UNLI 10H', `sk-unli-10h-abcdefghijklmn`, 1,
    Math.floor(Date.now() / 1000) + 10 * 86400, 500000, 0, 1, unliLimits, '', 0, 1690000000);
  // token coa-nopal (model khusus)
  insTok.run(tid++, nopalId, 'coa-nopal', `sk-coa-nopal-abcdefghijkl`, 1, -1, 0, 1, 1,
    khusus.join(','), 'coa-nopal', 0, 1690000000);

  // ---- channels: 2 kanal (murmer & hype) ke mock upstream ----
  const insChan = db.prepare(`INSERT INTO channels (id, name, type, status, base_url, key, models, "group", priority, weight, model_mapping)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  insChan.run(1, 'kanal-murmer', 1, 1, 'http://127.0.0.1:3098', 'sk-upstream-murmer-RAHASIA-0001',
    murmer.concat(khusus.slice(0, 2)).join(','), 'default', 10, 1,
    JSON.stringify({ [murmer[0]]: 'upstream-nama-asli-murmer' }));
  insChan.run(2, 'kanal-hype', 1, 1, 'http://127.0.0.1:3098', 'sk-upstream-hype-RAHASIA-0002',
    hype.concat(khusus.slice(2)).join(','), 'default', 5, 1, '{}');

  // ---- abilities ----
  const insAb = db.prepare('INSERT INTO abilities ("group", model, channel_id, enabled) VALUES (?,?,?,1)');
  for (const m of murmer) insAb.run('default', m, 1);
  for (const m of hype) insAb.run('default', m, 2);
  for (const m of khusus) insAb.run('coa-nopal', m, m === khusus[0] || m === khusus[1] ? 1 : 2);

  // ---- logs lama (500 baris tipe 2) ----
  const insLog = db.prepare(`INSERT INTO logs (user_id, created_at, type, username, model_name, quota,
    prompt_tokens, completion_tokens, is_stream, token_id) VALUES (?,?,2,?,?,?,?,?,?,?)`);
  for (let i = 0; i < 500; i++) {
    const b = pembeli[i % pembeli.length];
    const m = i % 2 ? murmer[i % 50] : hype[i % 80];
    insLog.run(b.id, 1700000000 + i * 60, b.uname, m, 100 + i, 500, 250, i % 2, 1);
  }

  // ---- topups lama ----
  const insTp = db.prepare(`INSERT INTO topups (id, user_id, amount, money, trade_no, payment_method, status, create_time, complete_time)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  insTp.run(1, pembeli[0].id, 31250, 1000, 'TR1001', 'qris', 'success', 1700000000, 1700000100);
  insTp.run(2, pembeli[1].shadowId, 62500, 2000, 'TR1002', 'qris', 'success', 1700000200, 1700000300);
  insTp.run(3, pembeli[2].id, 156250, 5000, 'TR1003', 'qris', 'pending', 1700000400, 0);

  // ---- redemptions: 3 unused, 2 used ----
  const insRed = db.prepare('INSERT INTO redemptions (id, key, status, name, quota, created_time) VALUES (?,?,?,?,?,?)');
  insRed.run(1, 'REDEEM-UNUSED-AAAA', 1, 'promo-a', 31250, 1700000000);
  insRed.run(2, 'REDEEM-UNUSED-BBBB', 1, 'promo-b', 62500, 1700000001);
  insRed.run(3, 'REDEEM-UNUSED-CCCC', 1, 'promo-c', 10000, 1700000002);
  insRed.run(4, 'REDEEM-USED-DDDD', 3, 'promo-d', 1000, 1700000003);
  insRed.run(5, 'REDEEM-USED-EEEE', 3, 'promo-e', 1000, 1700000004);

  db.close();

  // ---- data.json (token pendamping; nilai token RAHASIA tapi fixture boleh) ----
  const data = pembeli.map((b) => ({
    username: b.uname,
    token: `sk-pendamping-${String(b.id).padStart(4, '0')}-TOKENDUA SALDO-xyz`,
    saldo_murmer: b.quota,   // sumber saldo eksplisit (harus identik dengan panel utama)
    saldo_hype: b.hype,
    created_at: 1700000000,
  }));
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(data, null, 1));

  return { dir, murmer, hype, khusus, pembeli, TRANSITION, sellerId, nopalId };
}

module.exports = { buatFixture, TRANSITION };
