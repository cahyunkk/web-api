'use strict';
/**
 * VERIFIKASI PASCA-MIGRASI — jalankan SETELAH `node scripts/migrate.js --apply`
 * di server yang sama, dengan env yang sama (OLD_PANEL_DB, OLD_DATA_JSON,
 * OLD_KATEGORI_JSON, DB_PATH).
 *
 * Cara kerja:
 *   1. menjalankan ulang `migrate.js` (dry-run, read-only) untuk mendapat
 *      angka "sebelum" dan aturan perhitungan dari sumber yang sama
 *      (tidak ada duplikasi aturan di sini);
 *   2. membandingkan angka itu dengan isi DB baru yang sebenarnya;
 *   3. memeriksa hal-hal lain: hash password, token, katalog, redeem,
 *      akun khusus, konversi unit.
 *
 * Keluar kode 0 = semua lulus, 1 = ada gagal. Salin SELURUH output sebagai
 * bukti migrasi (tidak ada rahasia yang dicetak).
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const old = require('./lib/old');
const cfg = require('../src/config');
const { open } = require('../src/db');
// path sumber lama: env OLD_* (lihat scripts/lib/old.js DEFAULT)
const LAMA = old.DEFAULT;

const SHADOW_RE = /^ds\d+h$/i;
const SPECIAL = ['wang', 'wangpay', 'bansos', 'nopal-gratis', 'pembeliuji', 'wangmin'];
const TRANSITION = Math.floor(Date.parse('2026-12-18T16:30:00+08:00') / 1000);

let lulus = 0;
let gagal = 0;
function ok(name, cond, detail = '') {
  if (cond) { lulus++; console.log(`  LULUS  ${name}${detail ? ' — ' + detail : ''}`); }
  else { gagal++; console.log(`  GAGAL  ${name}${detail ? ' — ' + detail : ''}`); }
}

function main() {
  console.log('VERIFIKASI PASCA-MIGRASI');
  console.log(`  DB baru     : ${cfg.dbPath}`);
  console.log(`  panel lama  : ${LAMA.panelDb}`);
  console.log(`  data.json   : ${LAMA.dataJson}`);
  console.log(`  kategori    : ${LAMA.kategoriJson}`);
  console.log('');

  if (!fs.existsSync(cfg.dbPath)) {
    console.error('DB baru tidak ditemukan. Jalankan: node scripts/migrate.js --apply');
    process.exit(1);
  }

  // ===== 1. dry-run migrasi = sumber aturan & angka "sebelum" =====
  console.log('== 1. ANGKA SEBELUM (dry-run migrasi, read-only) ==');
  let out = '';
  try {
    out = execFileSync(process.execPath, [path.join(__dirname, 'migrate.js')], {
      env: process.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    console.error('Dry-run migrasi gagal:');
    console.error((e.stdout || '') + (e.stderr || ''));
    process.exit(1);
  }
  const sebelum = new Map(); // username -> {m, h}
  for (const line of out.split('\n')) {
    const m = line.match(/^(\S+)\s+\|\s+(-?\d+)\s+\|\s+(-?\d+)\s+\|\s+(-?\d+)\s+\|\s+(-?\d+)\s+\|.*\|\s+(OK|SELISIH)$/);
    if (m) sebelum.set(m[1].toLowerCase(), { m: Number(m[2]), h: Number(m[4]) });
  }
  const totalLine = out.match(/Total gabungan sebelum=(\d+) sesudah=(\d+) -> (\S+)/);
  const katalogLine = out.match(/katalog publik: murmer=(\d+).*hype=(\d+)/);
  ok('dry-run menghasilkan tabel saldo', sebelum.size > 0, `${sebelum.size} akun`);
  ok('dry-run: total gabungan SAMA (lulus)',
    Boolean(totalLine) && totalLine[1] === totalLine[2] && totalLine[3].startsWith('SAMA'),
    totalLine ? totalLine[0] : 'baris tidak ditemukan');

  // ===== 2. isi DB baru vs angka sebelum =====
  console.log('== 2. DB BARU vs ANGKA SEBELUM ==');
  const db = open(cfg.dbPath);
  let cocok = 0;
  const salah = [];
  for (const [un, b] of sebelum) {
    const row = db.get('SELECT username, saldo_murmer, saldo_hype FROM users WHERE lower(username) = ?', un);
    if (!row) { salah.push(`${un}: tidak ada`); continue; }
    if (row.saldo_murmer !== b.m || row.saldo_hype !== b.h) {
      salah.push(`${un}: (${row.saldo_murmer},${row.saldo_hype}) != (${b.m},${b.h})`);
    } else cocok++;
  }
  ok(`saldo aktual DB == sebelum (${cocok}/${sebelum.size})`, cocok === sebelum.size,
    salah.slice(0, 6).join('; '));

  const t = db.get('SELECT COALESCE(SUM(saldo_murmer),0) AS m, COALESCE(SUM(saldo_hype),0) AS h FROM users');
  const sumSebelum = [...sebelum.values()].reduce((a, b) => ({ m: a.m + b.m, h: a.h + b.h }), { m: 0, h: 0 });
  ok('total gabungan aktual == sebelum',
    t.m === sumSebelum.m && t.h === sumSebelum.h,
    `murmer ${t.m} vs ${sumSebelum.m}, hype ${t.h} vs ${sumSebelum.h}`);

  // ===== 3. password =====
  console.log('== 3. PASSWORD (hash identik — login lama tetap berlaku) ==');
  const src = old.openPanelDb(LAMA.panelDb);
  const panelUsers = old.safeAll(src, 'users', ['id', 'username', 'password'])
    .filter((u) => u.id < 100000 && !SHADOW_RE.test(String(u.username)));
  let hashCocok = 0;
  const hashSalah = [];
  for (const u of panelUsers) {
    const row = db.get('SELECT password_hash FROM users WHERE lower(username) = ?', String(u.username).toLowerCase());
    if (row && row.password_hash === u.password) hashCocok++;
    else hashSalah.push(String(u.username));
  }
  ok('hash password identik 1:1', hashCocok === panelUsers.length,
    `${hashCocok}/${panelUsers.length}${hashSalah.length ? ' | beda: ' + hashSalah.slice(0, 5).join(',') : ''}`);

  // ===== 4. token =====
  console.log('== 4. TOKEN ==');
  const pendamping = db.all("SELECT * FROM tokens WHERE kind = 'pendamping'");
  const dataEntries = old.extractEntries(old.loadJson(LAMA.dataJson));
  ok('token pendamping == entri data.json', pendamping.length === dataEntries.length,
    `${pendamping.length} vs ${dataEntries.length}`);
  const pendBaik = pendamping.filter((t) => t.scope === 'dua' && t.expires_at === 0 && t.status === 'active');
  ok('pendamping: scope dua, tanpa kedaluwarsa, aktif', pendBaik.length === pendamping.length,
    `${pendBaik.length}/${pendamping.length}`);

  const legacy = db.all("SELECT * FROM tokens WHERE kind = 'legacy'");
  const legacyBaik = legacy.filter((t) => t.scope === 'murmer' && t.expires_at === TRANSITION && t.status === 'active');
  ok(`key lama: scope murmer + kedaluwarsa tepat (${new Date(TRANSITION * 1000).toISOString()})`,
    legacy.length > 0 && legacyBaik.length === legacy.length,
    `${legacyBaik.length}/${legacy.length}`);

  const paket = db.all("SELECT * FROM tokens WHERE kind = 'paket'");
  const paketBaik = paket.filter((t) => t.model_limits && JSON.parse(t.model_limits).length > 0);
  ok('token paket: model_limits terjaga (plafon bila ada)', paket.length > 0 && paketBaik.length === paket.length,
    `${paketBaik.length}/${paket.length} (${paket.map((x) => x.name + ': ' + JSON.parse(x.model_limits || '[]').length + ' model, cap=' + x.quota_cap).join('; ')})`);

  const spesial = db.all("SELECT * FROM tokens WHERE kind = 'special'");
  ok('token akun khusus scope dua', spesial.length >= 6 &&
    spesial.every((t) => t.scope === 'dua'), `${spesial.length} token`);

  // ===== 5. katalog & harga =====
  console.log('== 5. KATALOG & HARGA ==');
  const murmer = db.all("SELECT * FROM models WHERE category = 'murmer' AND is_public = 1 AND enabled = 1");
  const hype = db.all("SELECT * FROM models WHERE category = 'hype' AND is_public = 1 AND enabled = 1");
  ok('katalog murmer 50 (wh-nut-*)', murmer.length === 50 && murmer.every((m) => m.name.startsWith('wh-nut-')),
    `${murmer.length}`);
  ok('katalog hype 80 (wh-gk-*)', hype.length === 80 && hype.every((m) => m.name.startsWith('wh-gk-')),
    `${hype.length}`);
  if (katalogLine) ok('laporan dry-run cocok dengan DB', Number(katalogLine[1]) === murmer.length && Number(katalogLine[2]) === hype.length);
  const hargaKosong = [...murmer, ...hype].filter((m) =>
    (m.billing === 'token' && !(m.price_ratio > 0)) || (m.billing === 'flat' && !(m.price_flat > 0)));
  ok('semua model publik punya harga', hargaKosong.length === 0,
    hargaKosong.slice(0, 3).map((m) => m.name).join(','));
  const adaNamaPenyedia = [...murmer, ...hype].filter((m) => /openai|anthropic|gemini|claude|gpt-|deepseek|llama/i.test(m.name));
  ok('tanpa nama penyedia di katalog', adaNamaPenyedia.length === 0);

  // ===== 6. akun khusus =====
  console.log('== 6. AKUN KHUSUS ==');
  const spesialAda = SPECIAL.filter((s) => db.get('SELECT id FROM users WHERE username = ?', s));
  ok('6 akun khusus tetap ada', spesialAda.length === SPECIAL.length,
    `${spesialAda.length}/6${spesialAda.length < 6 ? ' hilang: ' + SPECIAL.filter((s) => !spesialAda.includes(s)).join(',') : ''}`);
  for (const s of SPECIAL) {
    const u = db.get('SELECT role, status, is_special FROM users WHERE username = ?', s);
    if (u && u.is_special !== 1) ok(`akun ${s} tetap special`, false, `is_special=${u.is_special}`);
  }
  ok('akun khusus ditandai is_special', SPECIAL.every((s) => {
    const u = db.get('SELECT is_special FROM users WHERE username = ?', s);
    return u && u.is_special === 1;
  }));

  // ===== 7. redeem =====
  console.log('== 7. KODE REDEEM ==');
  const red = db.all('SELECT * FROM redemptions');
  const redAktif = red.filter((r) => r.status === 'unused' || r.status === 'used');
  const redUnused = red.filter((r) => r.status === 'unused');
  ok('redeem terigrasi (status unused/used)', red.length > 0 && redAktif.length === red.length,
    `${red.length} kode, ${redUnused.length} belum terpakai`);

  // ===== 8. konfigurasi =====
  console.log('== 8. KONFIGURASI ==');
  ok('Rp1 = 31,25 unit (dari .env)', Number(cfg.unitsPerRupiah) === 31.25, String(cfg.unitsPerRupiah));
  const kanal = db.all('SELECT * FROM channels');
  ok('kanal upstream terpasang (key tidak dicetak)', kanal.length > 0, `${kanal.length} kanal`);
  const cutoffDetik = Math.floor(Date.parse(cfg.legacyKeyExpiresAt) / 1000);
  ok('batas key lama = 2026-12-18 16:30 WITA', cutoffDetik === TRANSITION,
    `${cfg.legacyKeyExpiresAt} = ${cutoffDetik} (target ${TRANSITION})`);

  // ===== 9. keamanan: tidak ada rahasia bocor di output =====
  console.log('== 9. SANITASI ==');
  ok('DB baru ada', fs.existsSync(cfg.dbPath));
  const ukuran = fs.statSync(cfg.dbPath).size;
  ok('DB baru terisi (bukan kosong)', ukuran > 50000, `${ukuran} byte`);

  src.close();
  db.close();

  console.log('');
  console.log(`RINGKASAN VERIFIKASI: ${lulus} lulus, ${gagal} gagal`);
  if (gagal) {
    console.log('ADA YANG GAGAL — jangan lakukan cutover. Salin output ini dan laporkan.');
    process.exit(1);
  }
  console.log('SEMUA LULUS — bukti migrasi lengkap. Lanjutkan ke cutover bila sudah siap.');
  process.exit(0);
}

main();
