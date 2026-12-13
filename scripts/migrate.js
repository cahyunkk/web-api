#!/usr/bin/env node
'use strict';
/**
 * MIGRASI sistem lama -> WANGHOST. HANYA BACA data lama (readOnly).
 *
 * Pakai:
 *   node scripts/migrate.js            # dry-run: laporan saja, tidak menulis apa pun
 *   node scripts/migrate.js --apply    # tulis DB baru (DB_PATH), lalu verifikasi
 *   node scripts/migrate.js --force    # timpa DB baru yang sudah ada
 *
 * Sumber (baca):
 *   /opt/api-store/one-api.db   — akun, hash password, token key lama, harga, kanal, log, order
 *   /opt/duasaldo/data.json     — token pendamping + (bila ada) saldo dua kategori
 *   /opt/duasaldo/kategori.json — peta model -> murmer/hype
 *
 * Jaminan:
 *   - Token/key upstream TIDAK pernah dicetak.
 *   - Saldo per akun dicatat sebelum & sesudah; laporan verifikasi membuktikan kesamaan.
 *   - Akun khusus (wang, wangpay, bansos, nopal-gratis, pembeliuji, wangmin) dipertahankan.
 *   - Token pendamping = token utama pembeli, scope dua kategori, tanpa kedaluwarsa.
 *   - Key panel lama = scope murmer, kedaluwarsa 2026-12-18 16:30 WITA.
 */
const fs = require('fs');
const path = require('path');
const old = require('./lib/old');

const APPLY = process.argv.includes('--apply');
const FORCE = process.argv.includes('--force');

// Batas key lama: 2026-12-18 16:30 WITA — DALAM DETIK (kolom expires_at = detik)
const TRANSITION_SEC = Math.floor(Date.parse('2026-12-18T16:30:00+08:00') / 1000);
const SPECIAL = {
  wang: 'layanan', wangpay: 'layanan', wangmin: 'layanan',
  bansos: 'gratisan', 'nopal-gratis': 'gratisan', pembeliuji: 'uji',
};
const SHADOW_RE = /^ds(\d+)h$/i;

const cfg = (() => {
  try { return require('../src/config'); } catch (_) { return null; }
})();

const L = [];
const p = (...a) => L.push(a.join(' '));
const warn = (...a) => L.push('PERINGATAN: ' + a.join(' '));

function normTime(v) {
  let n = Number(v);
  // -1 / 0 / tidak valid = tidak ada waktu (new-api memakai -1 untuk "tak pernah")
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > 1e12) n = Math.floor(n / 1000); // ms -> detik
  return n;
}

(async function main() {
  p('MIGRASI WANGHOST —', new Date().toISOString());
  p('mode:', APPLY ? 'APPLY (menulis DB baru)' : 'DRY-RUN (tidak menulis)');
  p('');

  // ================= BACA SUMBER =================
  const panel = old.openPanelDb(old.DEFAULT.panelDb);
  const usersOld = old.safeAll(panel, 'users',
    ['id', 'username', 'email', 'password', 'role', 'status', 'quota', 'used_quota',
      'group', 'inviter_id', 'aff_code', 'aff_quota', 'created_at', 'deleted_at']);
  const tokensOld = old.safeAll(panel, 'tokens',
    ['id', 'user_id', 'name', 'key', 'status', 'expired_time', 'remain_quota',
      'unlimited_quota', 'model_limits_enabled', 'model_limits', 'group', 'used_quota', 'created_time']);
  const redsOld = old.safeAll(panel, 'redemptions',
    ['id', 'key', 'status', 'name', 'quota', 'used_user_id', 'created_time', 'expired_time']);
  const chansOld = old.safeAll(panel, 'channels',
    ['id', 'name', 'status', 'base_url', 'key', 'models', 'group', 'priority', 'weight', 'model_mapping']);
  const absOld = old.safeAll(panel, 'abilities', ['group', 'model', 'channel_id', 'enabled']);
  const optsOld = old.safeAll(panel, 'options', ['key', 'value']);
  const opt = Object.fromEntries(optsOld.map((o) => [o.key, o.value]));
  const dataJson = old.loadJson(old.DEFAULT.dataJson);
  const kategoriJson = old.loadJson(old.DEFAULT.kategoriJson);
  panel.close();

  const entries = old.extractEntries(dataJson);
  const kategoriMap = old.extractKategori(kategoriJson);

  // peta grup -> daftar model (dari abilities panel) untuk token ber-group khusus
  const groupAbilities = new Map();
  for (const a of absOld) {
    const g = String(a.group || 'default');
    if (g === 'default') continue;
    if (!groupAbilities.has(g)) groupAbilities.set(g, new Set());
    groupAbilities.get(g).add(a.model);
  }

  // ================= SIAPKAN DB BARU =================
  const dbPath = (cfg && cfg.dbPath) || process.env.DB_PATH || path.join(__dirname, '..', 'data', 'wanghost.db');
  if (APPLY && fs.existsSync(dbPath)) {
    if (!FORCE) {
      p(`DB baru sudah ada: ${dbPath}. Jalankan dengan --force untuk menimpa (atau hapus manual).`);
      return selesai(2);
    }
    for (const suf of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbPath + suf); } catch (_) {} }
  }

  let db = null;
  let txAktif = false; // transaksional: gagal di tengah = ROLLBACK penuh (bukan DB setengah jadi)
  if (APPLY) {
    const { open } = require('../src/db');
    db = open(dbPath);
    db.exec(fs.readFileSync(path.join(__dirname, '..', 'src', 'schema.sql'), 'utf8'));
    p('DB baru:', dbPath);
    db.txBegin();
    txAktif = true;
  }

  // ================= HARGA DARI PANEL =================
  const parseJsonOpt = (k, d) => { try { return JSON.parse(opt[k]); } catch (_) { return d; } };
  const modelRatio = parseJsonOpt('ModelRatio', {});
  const modelPrice = parseJsonOpt('ModelPrice', {});
  const compRatio = parseJsonOpt('CompletionRatio', {});
  const cacheRatio = parseJsonOpt('CacheRatio', {});
  const groupRatio = parseJsonOpt('GroupRatio', { default: 1 });
  const quotaPerUnit = Number(opt.QuotaPerUnit) || 500000;

  // ================= PETA USER LAMA -> BARU =================
  const aktif = usersOld.filter((u) => !u.deleted_at);
  const byId = new Map(aktif.map((u) => [u.id, u]));
  const byName = new Map(aktif.map((u) => [String(u.username).toLowerCase(), u]));

  // akun bayangan ds<id>h -> user utama
  const shadowOf = new Map(); // shadowUserId -> mainUserId
  const shadowByName = new Map();
  for (const u of aktif) {
    const m = SHADOW_RE.exec(u.username || '');
    if (m) {
      const mainId = Number(m[1]);
      if (byId.has(mainId)) {
        shadowOf.set(u.id, mainId);
        shadowByName.set(u.id, u.username);
        continue;
      }
      // fallback: cari utama dengan id terdekat / username identik tanpa ds..h
      warn(`bayangan ${u.username} tidak cocok dengan id ${mainId} — coba pencarian nama`);
    }
  }

  // ================= SALDO PER AKUN (SEBELUM) =================
  // Sumber A: field eksplisit di data.json; Sumber B: quota panel (utama= murmer, bayangan= hype)
  const saldoBefore = new Map(); // mainUserId -> {murmer, hype, source}
  for (const u of aktif) {
    if (SHADOW_RE.test(u.username || '')) continue; // bayangan digabung ke utama
    saldoBefore.set(u.id, {
      murmer: Number(u.quota) || 0,
      hype: 0,
      source: 'panel',
    });
  }
  for (const [shadowId, mainId] of shadowOf) {
    const s = byId.get(shadowId);
    const b = saldoBefore.get(mainId);
    if (s && b) { b.hype = Number(s.quota) || 0; b.source = 'panel+bayangan'; }
  }
  // timpa dengan data.json bila ada field saldo eksplisit
  let dataJsonSaldoUsed = 0;
  for (const e of entries) {
    if (e._murmer === null && e._hype === null) continue;
    const u = byName.get(String(e._username || '').toLowerCase());
    if (!u) { warn(`entri data.json "${e._username}" tidak ada di panel — dilewati`); continue; }
    if (SHADOW_RE.test(u.username)) continue;
    const b = saldoBefore.get(u.id);
    if (!b) continue;
    if (e._murmer !== null) b.murmer = e._murmer;
    if (e._hype !== null) b.hype = e._hype;
    b.source = 'data.json';
    dataJsonSaldoUsed++;
  }
  p(`saldo: ${saldoBefore.size} akun utama; sumber data.json untuk ${dataJsonSaldoUsed}; bayangan tergabung: ${shadowOf.size}`);

  // ============ PENYESUAIAN KEBIJAKAN (dibuka untuk tinjauan) ============
  // 1) aff_quota (saldo referral lama) -> saldo_murmer; saldo_referral = 0
  //    (keputusan: konversi ke murmer — saldo_referral lama tak bisa dibelanjakan)
  // 2) akun uji (nopal-gratis, pembeliuji) kini DIPOTONG saldo seperti buyer
  //    biasa (bug kritis #2) -> diberi saldo awal murmer secukupnya
  //    (env UJI_SALDO_MURMER, default 5.000.000 unit ≈ Rp160.000)
  // Angka "sebelum" di bawah sudah mencakup penyesuaian ini; tiap baris dicetak
  // terpisah supaya auditor bisa merekonstruksi nilai mentah sistem lama.
  const UJI_SALDO = Number(process.env.UJI_SALDO_MURMER) > 0
    ? Math.floor(Number(process.env.UJI_SALDO_MURMER)) : 5000000;
  const UJI_AKUN = ['nopal-gratis', 'pembeliuji'];
  const penyesuaian = [];
  for (const u of aktif) {
    if (SHADOW_RE.test(u.username || '')) continue;
    const b = saldoBefore.get(u.id);
    if (!b) continue;
    const un = String(u.username);
    const aff = Number(u.aff_quota) || 0;
    if (aff > 0) {
      penyesuaian.push({ un, alasan: 'aff_quota->murmer', dari: b.murmer, ke: b.murmer + aff });
      b.murmer += aff;
      b.source += '+aff';
    }
    if (UJI_AKUN.includes(un.toLowerCase())) {
      const akhir = Math.max(b.murmer, UJI_SALDO);
      if (akhir > b.murmer) {
        penyesuaian.push({ un, alasan: 'saldo-awal-akun-uji', dari: b.murmer, ke: akhir });
        b.murmer = akhir;
        b.source += '+uji';
      }
    }
  }
  p(`penyesuaian kebijakan: ${penyesuaian.length} baris`);
  for (const x of penyesuaian) {
    p(`  - ${x.un}: murmer ${x.dari} -> ${x.ke} (+${x.ke - x.dari}, ${x.alasan})`);
  }

  // anti akun kembar: username beda huruf besar-kecil (Wang vs wang) = fatal
  const ciSeen = new Map();
  const ciDup = [];
  for (const u of aktif) {
    if (SHADOW_RE.test(u.username || '')) continue;
    const l = String(u.username).toLowerCase();
    if (ciSeen.has(l)) ciDup.push(`${ciSeen.get(l)} <> ${u.username}`);
    else ciSeen.set(l, String(u.username));
  }
  if (ciDup.length) {
    p('FATAL: username kembar (beda huruf besar-kecil) di sistem lama — perbaiki dulu sebelum migrasi:');
    for (const d of ciDup) p('  - ' + d);
    return selesai(3);
  }

  // ================= PERKIRAAN ISI DB BARU (untuk laporan dry-run) =================
  const report = {
    users: [], tokens: { pendamping: 0, legacy: 0, special: 0, paket: 0, lain: 0 },
    models: { murmer: 0, hype: 0, khusus: 0 }, channels: 0,
    redemptions: 0, logs: 0, topups: 0, issues: [],
  };

  // ---------- USERS ----------
  const newUserId = new Map(); // oldId -> newId
  let skippedShadow = 0, specialCount = 0;
  const orderedUsers = [...aktif].sort((a, b) => a.id - b.id);

  const insertUser = (u) => {
    const isShadow = SHADOW_RE.test(u.username || '');
    if (isShadow) { skippedShadow++; return; }

    const username = String(u.username);
    const unameL = username.toLowerCase();
    const specialNote = SPECIAL[unameL] || '';
    const isSpecial = specialNote ? 1 : 0;
    if (isSpecial) specialCount++;

    // saldo
    const sb = saldoBefore.get(u.id) || { murmer: 0, hype: 0, source: 'default' };

    // diskon: ratio grup panel (mis. seller 0.65) -> diskon_murmer & diskon_hype
    let diskon = 1.0;
    const gr = groupRatio[String(u.group || 'default')];
    if (typeof gr === 'number' && gr > 0) diskon = gr;
    if (/auravezly/i.test(username)) diskon = 0.65; // seller diskon 35% (kepastian)

    // referral: inviter id lama -> baru (diisi setelah semua user terinsert? inviter mungkin id lebih besar)
    // untuk efisiensi: insert dulu dengan inviter 0, lalu UPDATE setelah peta lengkap.
    const role = Number(u.role) >= 100 ? 'admin' : 'buyer';
    const status = Number(u.status) === 1 ? 'active' : 'disabled';
    const created = normTime(u.created_at);
    const aff = String(u.aff_code || '');
    const referralUnits = Number(u.aff_quota) || 0;
    // aff_quota sudah dikonversi ke saldo_murmer di penyesuaian kebijakan —
    // kolom saldo_referral dikosongkan (tidak bisa dibelanjakan -> jangan nyangkut)

    if (!APPLY) {
      report.users.push({
        oldId: u.id, username, role, isSpecial, specialNote,
        murmer: sb.murmer, hype: sb.hype, source: sb.source,
        diskon, referral: 0, affConverted: referralUnits, aff: aff || null,
      });
      return;
    }

    const r = db.run(
      `INSERT INTO users (username, email, password_hash, role, status, created_at, display_name,
         saldo_murmer, saldo_hype, saldo_referral, inviter_id, aff_code, is_special, special_note,
         group_name, diskon_murmer, diskon_hype)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      username, String(u.email || ''), String(u.password || ''), role, status, created, username,
      sb.murmer, sb.hype, 0, 0, aff, isSpecial, specialNote,
      String(u.group || 'default'), diskon, diskon
    );
    newUserId.set(u.id, r.lastInsertRowid);
    report.users.push({
      oldId: u.id, newId: r.lastInsertRowid, username, role, isSpecial, specialNote,
      murmer: sb.murmer, hype: sb.hype, source: sb.source,
      diskon, referral: 0, affConverted: referralUnits,
    });
  };

  for (const u of orderedUsers) insertUser(u);
  p(`users: ${report.users.length} dimasukkan, ${skippedShadow} bayangan digabung, ${specialCount} akun khusus`);

  // update inviter_id setelah peta id lengkap
  if (APPLY) {
    for (const u of orderedUsers) {
      if (!u.inviter_id || !newUserId.has(u.id)) continue;
      const newInv = newUserId.get(u.inviter_id);
      if (newInv) db.run('UPDATE users SET inviter_id = ? WHERE id = ?', newInv, newUserId.get(u.id));
    }
  } else {
    for (const row of report.users) {
      const u = byId.get(row.oldId);
      row.inviter = u && u.inviter_id ? (byId.get(u.inviter_id) || {}).username || ('#' + u.inviter_id) : '';
    }
  }

  // ---------- TOKENS ----------
  // 1) token pendamping dari data.json -> utama, scope dua, tanpa kedaluwarsa
  let tokenDipakai = new Set();
  for (const e of entries) {
    const tokVal = e._tokenValue;
    if (!tokVal) continue;
    const u = byName.get(String(e._username || '').toLowerCase());
    if (!u || SHADOW_RE.test(u.username)) {
      report.issues.push(`token data.json untuk "${e._username}" tidak punya padanan user utama`);
      continue;
    }
    tokenDipakai.add(String(tokVal));
    report.tokens.pendamping++;
    if (!APPLY) continue;
    const newUid = newUserId.get(u.id);
    if (!newUid) continue;
    try {
      db.run(
        `INSERT INTO tokens (user_id, name, token, kind, scope, model_limits, quota_cap, expires_at, created_at, status)
         VALUES (?,?,?,?,?,?,0,0,?, 'active')`,
        newUid, 'Token pendamping', String(tokVal), 'pendamping', 'dua', '',
        normTime(e.created_at || Date.now() / 1000)
      );
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) report.issues.push(`token pendamping duplikat untuk ${u.username} (dilewati)`);
      else throw err;
    }
  }

  // 2) token panel lama
  for (const t of tokensOld) {
    if (t.status !== 1) continue; // hanya aktif
    const key = String(t.key || '');
    if (!key) continue;

    let oldUid = t.user_id;
    let scope = 'dua';
    let kind = 'umum';
    let expires = normTime(t.expired_time) || 0;

    // plafon & model_limits (mis. paket UNLI 10H: 17 model murmer + plafon)
    let limits = '';
    let cap = 0;
    if (t.model_limits_enabled && t.model_limits) {
      const arr = String(t.model_limits).split(',').map((s) => s.trim()).filter(Boolean);
      if (arr.length) limits = JSON.stringify(arr);
    }
    // panel: remain_quota = SISA, used_quota = TERPAKAI. Sisa efektif sistem baru
    // = cap - used -> cap = remain + used (jangan potong kuota dua kali).
    // remain=0 & used>0 dulu jatuh ke cap=0 = TANPA BATAS (token habis jadi gratis!)
    if (!t.unlimited_quota) {
      const remain = Math.max(0, Number(t.remain_quota) || 0);
      const used = Math.max(0, Number(t.used_quota) || 0);
      if (remain > 0 || used > 0) cap = remain + used;
    }
    // token ber-group khusus (mis. coa-nopal) tanpa model_limits eksplisit:
    // pertahankan perilaku lama dengan membatasi ke model abilities grup tsb
    if (!limits && t.group && t.group !== 'default' && groupAbilities.has(t.group)) {
      limits = JSON.stringify([...groupAbilities.get(t.group)]);
    }

    if (shadowOf.has(oldUid)) {
      // token bayangan -> user utama, khusus hype
      oldUid = shadowOf.get(oldUid);
      scope = 'hype';
      kind = 'legacy';
    } else {
      const ou = byId.get(oldUid);
      if (!ou) continue;
      if (SHADOW_RE.test(ou.username)) continue;
      const unameL = String(ou.username).toLowerCase();
      if (SPECIAL[unameL]) {
        // akun khusus: pertahankan perilaku (scope dua, kedaluwarsa apa adanya)
        kind = 'special';
        scope = 'dua';
      } else if (limits || cap > 0) {
        // paket langganan (mis. UNLI 10H: model_limits + plafon) — kedaluwarsa & plafon SENDIRI,
        // tidak ikut ditahan tanggal transisi key lama
        kind = 'paket';
        scope = 'murmer';
      } else {
        // pembeli biasa: key lama = murmer saja, mati di tanggal transisi
        kind = 'legacy';
        scope = 'murmer';
        if (!expires || expires > TRANSITION_SEC) expires = TRANSITION_SEC;
      }
    }

    // plafon & model_limits sudah dihitung di atas

    if (kind === 'pendamping') continue; // sudah ditangani data.json
    // token yang nilainya sama dengan token pendamping? (jarang) lewati UNIQUE
    if (tokenDipakai.has(key)) { report.tokens.lain++; continue; }

    if (kind === 'legacy') report.tokens.legacy++;
    else if (kind === 'special') report.tokens.special++;
    else if (kind === 'paket') report.tokens.paket = (report.tokens.paket || 0) + 1;
    else report.tokens.lain++;

    if (!APPLY) continue;
    const newUid = newUserId.get(oldUid);
    if (!newUid) continue;
    try {
      db.run(
        `INSERT INTO tokens (user_id, name, token, kind, scope, model_limits, quota_cap, quota_used, expires_at, created_at, status)
         VALUES (?,?,?,?,?,?,?,?,?,?, 'active')`,
        newUid, String(t.name || (kind === 'legacy' ? 'Key lama' : 'Token')), key,
        kind, scope, limits, cap, Number(t.used_quota) || 0,
        expires, normTime(t.created_time) || 0
      );
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) report.issues.push(`token duplikat id lama #${t.id} (dilewati)`);
      else throw err;
    }
  }
  p(`tokens: pendamping=${report.tokens.pendamping}, legacy=${report.tokens.legacy}, special=${report.tokens.special}, paket=${report.tokens.paket}, lain=${report.tokens.lain}`);

  // ---------- MODELS (harga dari panel, kategori dari kategori.json) ----------
  // katalog publik = kategori.json (130). Model abilities di luar kategori.json = khusus grup.
  const abilitiesByGroup = new Map(); // model -> Set(groups)
  for (const a of absOld) {
    if (!abilitiesByGroup.has(a.model)) abilitiesByGroup.set(a.model, new Set());
    abilitiesByGroup.get(a.model).add(a.group);
  }
  const allModels = new Set([...kategoriMap.keys(), ...abilitiesByGroup.keys(), ...Object.keys(modelRatio), ...Object.keys(modelPrice)]);

  const hargaRows = [];
  for (const name of [...allModels].sort()) {
    const cat = kategoriMap.get(name);
    const inKatalog = Boolean(cat);
    const groups = [...(abilitiesByGroup.get(name) || [])];
    const khususGrup = !inKatalog && groups.length ? groups : [];

    // billing: flat bila ada ModelPrice, selain itu token (rasio)
    const flatUsd = modelPrice[name];
    const billing = flatUsd !== undefined ? 'flat' : 'token';
    const priceFlat = billing === 'flat' ? Math.round(Number(flatUsd) * quotaPerUnit) : 0;
    const ratio = Number(modelRatio[name]) || 0;
    const cr = Number(compRatio[name]) || 1;
    const crCache = Number(cacheRatio[name]) || 1;

    if (!inKatalog && !khususGrup.length && ratio === 0 && billing === 'flat') {
      // model asing tanpa harga & tanpa kategori — catat, tidak dimasukkan
      report.issues.push(`model "${name}" di luar kategori.json & tanpa harga — dilewati`);
      continue;
    }

    // model TANPA HARGA jangan dipublikasikan/gratiskan (pemilik tetap bayar
    // upstream) — nonaktifkan (bug sedang #13)
    const tanpaHarga = billing === 'flat'
      ? (priceFlat <= 0 && ratio <= 0)
      : ratio <= 0;
    const enabled = tanpaHarga ? 0 : 1;
    if (tanpaHarga) {
      report.issues.push(`model "${name}" tanpa harga (ModelPrice & ModelRatio kosong) — dinonaktifkan, tidak dipublikasikan`);
    }

    const category = cat || 'murmer'; // khusus grup defaultkan murmer (dibatasi allowed_groups)
    const isPublic = inKatalog ? 1 : 0;
    const allowedGroups = khususGrup.length ? JSON.stringify(khususGrup) : '';

    // hitung hanya yang benar-benar tampil (enabled) supaya laporan == isi DB
    if (inKatalog && enabled) { if (category === 'murmer') report.models.murmer++; else report.models.hype++; }
    else if (!inKatalog) report.models.khusus++;

    hargaRows.push({ name, category, billing, ratio, cr, priceFlat, isPublic, allowedGroups, enabled });

    if (APPLY) {
      db.run(
        `INSERT INTO models (name, category, billing, price_ratio, completion_ratio, cache_ratio, price_flat, enabled, is_public, allowed_groups, sort_order)
         VALUES (?,?,?,?,?,?,?,?,?,?,0)`,
        name, category, billing, ratio, cr, crCache, priceFlat, enabled, isPublic, allowedGroups
      );
    }
  }
  p(`models: murmer=${report.models.murmer}, hype=${report.models.hype}, khusus=${report.models.khusus}`);

  // contoh harga 3 model per kategori (harga tampil = rumus potongan)
  for (const k of ['murmer', 'hype']) {
    const contoh = hargaRows.filter((h) => h.category === k && h.isPublic).slice(0, 3);
    p(`  contoh harga ${k}: ` + contoh.map((h) =>
      h.billing === 'flat'
        ? `${h.name}=flat ${h.priceFlat}unit/req`
        : `${h.name}=ratio ${h.ratio} (comp ${h.cr})`
    ).join(' | '));
  }

  // ---------- CHANNELS ----------
  for (const c of chansOld) {
    report.channels++;
    if (!APPLY) continue;
    const models = String(c.models || '').split(',').map((s) => s.trim()).filter(Boolean);
    db.run(
      `INSERT INTO channels (name, base_url, api_key, models, model_mapping, category, priority, weight, status, created_at, other_headers)
       VALUES (?,?,?,?,?,'dua',?,?,?,?,'{}')`,
      String(c.name || 'kanal-' + c.id), String(c.base_url || ''), String(c.key || ''),
      JSON.stringify(models), String(c.model_mapping || '{}'),
      Number(c.priority) || 0, Number(c.weight) || 1,
      Number(c.status) === 1 ? 'active' : 'disabled', Math.floor(Date.now() / 1000)
    );
  }
  p(`channels: ${report.channels} (key tidak dicetak)`);

  // ---------- REDEMPTIONS (yang belum dipakai) ----------
  for (const r of redsOld) {
    if (Number(r.status) !== 1) continue; // hanya unused
    report.redemptions++;
    if (!APPLY) continue;
    try {
      db.run(
        `INSERT INTO redemptions (code, value_units, category, status, created_at, source)
         VALUES (?,?,'murmer','unused',?, 'panel')`,
        String(r.key), Number(r.quota) || 0, normTime(r.created_time) || 0
      );
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) report.issues.push(`kode redeem duplikat (dilewati)`);
      else throw err;
    }
  }
  p(`redemptions unused: ${report.redemptions}`);

  // ---------- LOGS (riwayat pemakaian terbaik mungkin) ----------
  let logRows = [];
  try {
    const p2 = old.openPanelDb(old.DEFAULT.panelDb);
    logRows = p2.prepare(
      `SELECT user_id, created_at, model_name, prompt_tokens, completion_tokens, quota, is_stream, token_id, username
       FROM logs WHERE type = 2 ORDER BY id`
    ).all();
    p2.close();
  } catch (e) {
    warn('gagal membaca logs:', e.message);
  }
  report.logs = logRows.length;
  if (APPLY && logRows.length) {
    const insertLog = db.raw.prepare(
      `INSERT INTO usage_logs (user_id, token_id, model, category, prompt_tokens, completion_tokens,
        cost_units, balance_after, is_stream, status, message, request_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,'ok','migrasi',?,?)`
    );
    db.tx(() => {
      for (const l of logRows) {
        let uid = l.user_id;
        if (shadowOf.has(uid)) uid = shadowOf.get(uid);
        const nu = newUserId.get(uid);
        if (!nu) continue;
        const cat = kategoriMap.get(l.model_name) || 'murmer';
        insertLog.run(nu, l.token_id || 0, l.model_name || '', cat,
          l.prompt_tokens || 0, l.completion_tokens || 0, l.quota || 0, 0,
          l.is_stream ? 1 : 0, 'migrasi-' + (l.request_id || ''), normTime(l.created_at));
      }
    });
  }
  p(`logs pemakaian: ${report.logs} (category dari kategori.json)`);

  // ---------- TOPUPS (order lama) ----------
  let topupRows = [];
  try {
    const p3 = old.openPanelDb(old.DEFAULT.panelDb);
    topupRows = p3.prepare(
      `SELECT user_id, amount, money, trade_no, payment_method, status, create_time, complete_time FROM topups`
    ).all();
    p3.close();
  } catch (_) {}
  report.topups = topupRows.length;
  if (APPLY && topupRows.length) {
    db.tx(() => {
      for (const t of topupRows) {
        let uid = t.user_id;
        let cat = 'murmer';
        if (shadowOf.has(uid)) { cat = 'hype'; uid = shadowOf.get(uid); }
        const nu = newUserId.get(uid);
        if (!nu) continue;
        let status = 'pending';
        const s = String(t.status || '').toLowerCase();
        if (['success', 'paid', 'complete', 'completed', 'settled'].includes(s)) status = 'lunas';
        else if (['fail', 'failed', 'canceled', 'cancelled'].includes(s)) status = 'gagal';
        db.run(
          `INSERT OR IGNORE INTO topup_orders (order_id, user_id, category, nominal_units, nominal_rupiah,
             kode_unik, total_bayar, status, qris_ref, paid_at, created_at)
           VALUES (?,?,?,?,?,0,?,?,?,?,?)`,
          'M' + String(t.trade_no || t.create_time || Math.random()).replace(/[^A-Za-z0-9]/g, '').slice(0, 30),
          nu, cat, Number(t.amount) || 0, Math.round(Number(t.money) || 0),
          Math.round(Number(t.money) || 0), status, String(t.payment_method || ''),
          normTime(t.complete_time) || 0, normTime(t.create_time) || 0
        );
      }
    });
  }
  p(`topups: ${report.topups}`);

  // ---------- NOTICE awal ----------
  if (APPLY) {
    db.run(`INSERT INTO notices (body, active, updated_at) VALUES ('', 1, ?)`, Math.floor(Date.now() / 1000));
    // semua tulisan selesai -> COMMIT (verifikasi di bawah membaca data final)
    db.txCommit();
    txAktif = false;
  }

  // ================= LAPORAN VERIFIKASI (SEBELUM vs SESUDAH) =================
  p('');
  p('================ VERIFIKASI SALDO PER AKUN ================');
  p('username | sebelum_murmer | sesudah_murmer | sebelum_hype | sesudah_hype | sumber | cocok');

  let sumBM = 0, sumAM = 0, sumBH = 0, sumAH = 0, mismatch = 0;
  const afterMap = new Map();
  if (APPLY) {
    for (const r of db.all('SELECT username, saldo_murmer, saldo_hype FROM users')) {
      afterMap.set(r.username.toLowerCase(), r);
    }
  } else {
    for (const row of report.users) {
      afterMap.set(row.username.toLowerCase(), { saldo_murmer: row.murmer, saldo_hype: row.hype });
    }
  }

  for (const [oldId, before] of [...saldoBefore.entries()].sort((a, b) => a[0] - b[0])) {
    const u = byId.get(oldId);
    if (!u) continue;
    const after = afterMap.get(String(u.username).toLowerCase()) || { saldo_murmer: -1, saldo_hype: -1 };
    const ok = after.saldo_murmer === before.murmer && after.saldo_hype === before.hype;
    if (!ok) mismatch++;
    sumBM += before.murmer; sumAM += after.saldo_murmer;
    sumBH += before.hype; sumAH += after.saldo_hype;
    p(`${u.username} | ${before.murmer} | ${after.saldo_murmer} | ${before.hype} | ${after.saldo_hype} | ${before.source} | ${ok ? 'OK' : 'SELISIH'}`);
  }
  p('');
  p(`TOTAL sebelum: murmer=${sumBM} hype=${sumBH} | sesudah: murmer=${sumAM} hype=${sumAH}`);
  p(`Total gabungan sebelum=${sumBM + sumBH} sesudah=${sumAM + sumAH} -> ${sumBM + sumBH === sumAM + sumAH ? 'SAMA (lulus)' : 'BERBEDA (GAGAL)'}`);
  p(`akun cocok: ${saldoBefore.size - mismatch}/${saldoBefore.size}`);

  // verifikasi hash password identik (tanpa mencetak hash)
  if (APPLY) {
    let hashOk = 0, hashBad = 0;
    const baru = db.all('SELECT username, password_hash FROM users');
    const lamaMap = new Map(aktif.map((u) => [String(u.username).toLowerCase(), String(u.password || '')]));
    for (const b of baru) {
      if (lamaMap.get(String(b.username).toLowerCase()) === String(b.password_hash)) hashOk++;
      else hashBad++;
    }
    p(`hash password identik: ${hashOk}/${baru.length}${hashBad ? ` (BERBEDA: ${hashBad})` : ' (lulus)'}`);
  }

  // katalog
  p('');
  p(`katalog publik: murmer=${report.models.murmer} (target 50), hype=${report.models.hype} (target 80)`);
  if (report.models.murmer !== 50) warn(`jumlah model murmer ${report.models.murmer} ≠ 50`);
  if (report.models.hype !== 80) warn(`jumlah model hype ${report.models.hype} ≠ 80`);

  // akun khusus
  p('');
  p('akun khusus dipertahankan:');
  for (const [name, note] of Object.entries(SPECIAL)) {
    const found = aktif.find((u) => String(u.username).toLowerCase() === name);
    p(`  ${name}: ${found ? 'ADA' : 'tidak ditemukan'} (${note})${found ? ` quota=${found.quota}` : ''}`);
  }

  // issues
  if (report.issues.length) {
    p('');
    p('ISU:');
    for (const i of report.issues.slice(0, 40)) p('  - ' + i);
    if (report.issues.length > 40) p(`  …+${report.issues.length - 40} lainnya`);
  }

  if (APPLY && db) db.close();

  p('');
  p(APPLY ? 'MIGRASI SELESAI (DB baru ditulis).' : 'DRY-RUN SELESAI (tidak ada yang ditulis). Tambah --apply untuk menulis.');
  return selesai(mismatch ? 3 : 0);

  function selesai(code) {
    // batal di tengah transaksi -> buang semua tulisan (jangan tinggal DB setengah jadi)
    if (APPLY && db && txAktif) {
      try { db.txRollback(); } catch (_) {}
      txAktif = false;
      p('TRANSaksi DIBATALKAN (rollback) — tidak ada tulisan yang tersimpan.');
    }
    fs.mkdirSync(path.join(__dirname, '..', 'data'), { recursive: true });
    const out = L.join('\n') + '\n';
    const file = path.join(__dirname, '..', 'data', `laporan-migrasi-${APPLY ? 'apply' : 'dryrun'}-${Date.now()}.txt`);
    try { fs.writeFileSync(file, out); } catch (_) {}
    process.stdout.write(out);
    if (code) process.exit(code);
  }
})().catch((e) => {
  console.error('MIGRASI ERROR:', e);
  process.stdout.write(L.join('\n') + '\nERROR: ' + (e.stack || e.message) + '\n');
  process.exit(1);
});
