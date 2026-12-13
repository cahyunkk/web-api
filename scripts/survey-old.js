#!/usr/bin/env node
'use strict';
/**
 * SURVEY data sistem lama — HANYA BACA, tidak menulis apa pun.
 * Jalankan di server lama:  node scripts/survey-old.js > /tmp/survey.txt
 *
 * Yang dicetak: struktur tabel, jumlah baris, ringkasan akun (username, saldo
 * per kategori), ringkasan harga model, model per kategori, jumlah token.
 * Yang TIDAK PERNAH dicetak: nilai token, API key upstream, hash password,
 * isi penuh data.json.
 *
 * Laporan ini aman ditempel ke chat agent untuk verifikasi sebelum migrasi.
 */
const old = require('./lib/old');

const out = [];
const p = (...a) => out.push(a.join(' '));

function table(name, cols, rows) {
  p('');
  p('=== ' + name + ' ===');
  if (!rows.length) { p('(kosong)'); return; }
  p(cols.join(' | '));
  for (const r of rows) p(cols.map((c) => String(r[c] ?? '')).join(' | '));
}

(async function main() {
  p('SURVEY SISTEMA LAMA —', new Date().toISOString());
  p('Catatan: token/key/password TIDAK dicetak (tersamarkan).');

  // ---------- 1. Panel DB ----------
  p('');
  p('########## 1. PANEL DB ##########');
  let db;
  try {
    db = old.openPanelDb(old.DEFAULT.panelDb);
  } catch (e) {
    p('GAGAL: ' + e.message);
    return selesai();
  }
  p('file:', old.DEFAULT.panelDb);

  const tables = old.panelTables(db);
  p('tabel:', tables.join(', '));
  p('');
  p('--- jumlah baris ---');
  for (const t of tables) p(`  ${t}: ${old.panelCount(db, t)}`);

  // users
  const users = old.safeAll(db, 'users',
    ['id', 'username', 'email', 'role', 'status', 'quota', 'used_quota', 'group',
      'inviter_id', 'aff_code', 'aff_quota', 'created_at', 'deleted_at']);
  const aktif = users.filter((u) => !u.deleted_at);
  p('');
  p('users (aktif):', aktif.length, '| terhapus:', users.length - aktif.length);
  p('  role!=1 (admin/khusus):', aktif.filter((u) => u.role !== 1).length);

  // identifikasi akun bayangan & khusus
  const shadow = aktif.filter((u) => /^ds\d+h$/i.test(u.username || ''));
  const SPECIAL = ['wang', 'wangpay', 'bansos', 'nopal-gratis', 'pembeliuji', 'wangmin'];
  const special = aktif.filter((u) => SPECIAL.includes((u.username || '').toLowerCase()));
  p('  akun bayangan ds<id>h:', shadow.length, '->', shadow.map((s) => s.username).join(', ') || '-');
  p('  akun khusus ditemukan:', special.map((s) => `${s.username}(q=${s.quota})`).join(', ') || '-');

  table('users ringkas',
    ['id', 'username', 'email', 'role', 'status', 'quota', 'used_quota', 'group', 'inviter_id', 'aff_quota', 'created_at'],
    aktif.map((u) => ({
      id: u.id, username: u.username, email: u.email, role: u.role, status: u.status,
      quota: u.quota, used_quota: u.used_quota, group: u.group || '',
      inviter_id: u.inviter_id || 0, aff_quota: u.aff_quota || 0, created_at: u.created_at,
    })));

  // hash password: hanya algoritma & panjang (bukan isinya)
  const pw = old.safeAll(db, 'users', ['id', 'username', 'password']);
  p('');
  p('password hash (algoritma/panjang saja):',
    pw.slice(0, 5).map((u) => `${u.username}:${String(u.password || '').slice(0, 4)}…len${String(u.password || '').length}`).join(', '),
    pw.length > 5 ? `…(+${pw.length - 5})` : '');

  // tokens
  const tokens = old.safeAll(db, 'tokens',
    ['id', 'user_id', 'name', 'key', 'status', 'expired_time', 'remain_quota',
      'unlimited_quota', 'model_limits_enabled', 'model_limits', 'group', 'used_quota', 'created_time']);
  p('');
  p('tokens:', tokens.length);
  p('  aktif:', tokens.filter((t) => t.status === 1).length,
    '| kedaluwarsa:', tokens.filter((t) => t.expired_time > 0 && t.expired_time * 1000 < Date.now()).length,
    '| model_limits:', tokens.filter((t) => t.model_limits_enabled).length,
    '| unlimited:', tokens.filter((t) => t.unlimited_quota).length);
  table('tokens ringkas',
    ['id', 'user_id', 'name', 'key(4)', 'status', 'expired_time', 'remain_quota', 'unlimited_quota', 'model_limits_enabled', 'model_limits', 'group'],
    tokens.map((t) => ({
      id: t.id, user_id: t.user_id, name: t.name || '',
      'key(4)': old.mask(t.key), status: t.status, expired_time: t.expired_time,
      remain_quota: t.remain_quota, unlimited_quota: t.unlimited_quota ? 1 : 0,
      model_limits_enabled: t.model_limits_enabled ? 1 : 0,
      model_limits: t.model_limits_enabled ? String(t.model_limits || '').slice(0, 120) : '',
      group: t.group || '',
    })));

  // redemptions
  const reds = old.safeAll(db, 'redemptions',
    ['id', 'key', 'status', 'name', 'quota', 'used_user_id', 'created_time', 'expired_time']);
  p('');
  p('redemptions:', reds.length,
    '| unused (status=1):', reds.filter((r) => r.status === 1).length,
    '| used (status=3):', reds.filter((r) => r.status === 3).length);
  p('  contoh unused:', reds.filter((r) => r.status === 1).slice(0, 3).map((r) => old.mask(r.key)).join(', ') || '-');

  // options harga
  const opts = old.safeAll(db, 'options', ['key', 'value']);
  const optMap = Object.fromEntries(opts.map((o) => [o.key, o.value]));
  p('');
  p('--- options terkait harga ---');
  for (const k of ['ModelRatio', 'ModelPrice', 'CompletionRatio', 'GroupRatio', 'QuotaPerUnit', 'GroupGroupRatio']) {
    if (optMap[k] !== undefined) {
      const v = optMap[k];
      let parsed = null;
      try { parsed = JSON.parse(v); } catch (_) {}
      if (parsed && typeof parsed === 'object') {
        const keys = Object.keys(parsed);
        p(`  ${k}: ${keys.length} entri`);
        // tampilkan sampel (nama model wh-* & harga — bukan rahasia)
        p('    sampel:', keys.slice(0, 8).map((kk) => `${kk}=${parsed[kk]}`).join(', '));
      } else {
        p(`  ${k}: ${v}`);
      }
    } else p(`  ${k}: (tidak ada)`);
  }

  // channels (key disamarkan, base_url perlu untuk verifikasi routing)
  const chans = old.safeAll(db, 'channels',
    ['id', 'name', 'type', 'status', 'base_url', 'key', 'models', 'group', 'priority', 'weight', 'model_mapping']);
  p('');
  p('channels:', chans.length);
  table('channels',
    ['id', 'name', 'type', 'status', 'base_url', 'key(4)', 'group', 'priority', 'weight', 'jumlah_model', 'mapping_json_len'],
    chans.map((c) => ({
      id: c.id, name: c.name, type: c.type, status: c.status, base_url: c.base_url || '',
      'key(4)': old.mask(c.key), group: c.group || '', priority: c.priority, weight: c.weight,
      jumlah_model: String(c.models || '').split(',').filter(Boolean).length,
      mapping_json_len: String(c.model_mapping || '').length,
    })));

  // abilities
  const abs = old.safeAll(db, 'abilities', ['group', 'model', 'channel_id', 'enabled']);
  const modelsUnik = [...new Set(abs.map((a) => a.model))];
  p('');
  p('abilities:', abs.length, '| model unik:', modelsUnik.length);
  const grp = {};
  for (const a of abs) { grp[a.group] = grp[a.group] || new Set(); grp[a.group].add(a.model); }
  for (const [g, s] of Object.entries(grp)) p(`  group "${g}": ${s.size} model`);

  // logs
  const logCols = old.panelColumns(db, 'logs');
  p('');
  p('logs kolom:', logCols.join(', '));
  if (logCols.length) {
    p('logs total:', old.panelCount(db, 'logs'));
    try {
      const byType = db.prepare('SELECT type, COUNT(*) AS c FROM logs GROUP BY type').all();
      p('  per tipe:', byType.map((r) => `tipe${r.type}=${r.c}`).join(', '));
      const span = db.prepare('SELECT MIN(created_at) AS a, MAX(created_at) AS b FROM logs').get();
      p('  rentang:', new Date(span.a * 1000).toISOString(), '->', new Date(span.b * 1000).toISOString());
    } catch (e) { p('  (gagal ringkas:', e.message, ')'); }
  }

  // topups
  if (tables.includes('topups')) {
    const tps = old.safeAll(db, 'topups', ['id', 'user_id', 'amount', 'money', 'trade_no', 'payment_method', 'status', 'create_time', 'complete_time']);
    p('');
    p('topups:', tps.length);
    const st = {};
    for (const t of tps) st[t.status] = (st[t.status] || 0) + 1;
    p('  per status:', JSON.stringify(st));
    p('  contoh:', tps.slice(0, 5).map((t) => `#${t.id} u${t.user_id} ${t.money}Rp/${t.amount}unit ${t.status}`).join('; '));
  }

  db.close();

  // ---------- 2. data.json ----------
  p('');
  p('########## 2. data.json (duasaldo) ##########');
  p('file:', old.DEFAULT.dataJson);
  let data = null;
  try { data = old.loadJson(old.DEFAULT.dataJson); }
  catch (e) { p('GAGAL membaca:', e.message); }
  if (data !== null) {
    const desc = old.describeDataJson(data);
    p('struktur:', JSON.stringify(desc, null, 1));
    const entries = old.extractEntries(data);
    p('entri terdeteksi:', entries.length);
    p('field per entri:', entries.length ? Object.keys(entries[0]).join(', ') : '-');
    // ringkasan saldo PER AKUN (angka ini yang jadi bukti "sebelum")
    p('');
    p('--- saldo per akun (sumber data.json) ---');
    p('username | ada_token | saldo_murmer | saldo_hype');
    let withToken = 0, sumM = 0, sumH = 0, noBal = 0;
    for (const e of entries) {
      const hasT = e._tokenValue ? 'Y' : 'N';
      if (e._tokenValue) withToken++;
      const m = e._murmer, h = e._hype;
      if (m === null && h === null) noBal++;
      sumM += m || 0; sumH += h || 0;
      p(`${e._username || '(tanpa username)'} | ${hasT} | ${m === null ? '-' : m} | ${h === null ? '-' : h}`);
    }
    p(`TOTAL: ${entries.length} entri, ${withToken} dengan token, sum_murmer=${sumM}, sum_hype=${sumH}, tanpa_saldo_field=${noBal}`);
  }

  // ---------- 3. kategori.json ----------
  p('');
  p('########## 3. kategori.json ##########');
  p('file:', old.DEFAULT.kategoriJson);
  let kj = null;
  try { kj = old.loadJson(old.DEFAULT.kategoriJson); }
  catch (e) { p('GAGAL membaca:', e.message); }
  if (kj !== null) {
    const map = old.extractKategori(kj);
    const mur = [...map.entries()].filter(([, v]) => v === 'murmer').map(([k]) => k);
    const hyp = [...map.entries()].filter(([, v]) => v === 'hype').map(([k]) => k);
    p('total model:', map.size, '| murmer:', mur.length, '| hype:', hyp.length);
    p('murmer:', mur.join(', '));
    p('hype:', hyp.join(', '));
    if (!map.size) p('struktur mentah (1000 char):', JSON.stringify(kj).slice(0, 1000));
  }

  p('');
  p('########## SELESAI ##########');
  return selesai();

  function selesai() {
    process.stdout.write(out.join('\n') + '\n');
  }
})().catch((e) => {
  console.error('SURVEY ERROR:', e);
  process.stdout.write(out.join('\n') + '\nERROR: ' + e.message + '\n');
  process.exit(1);
});
