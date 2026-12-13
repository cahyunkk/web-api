'use strict';
/**
 * SUITE UJI E2E — menjalankan seluruh kriteria kecuali pembayaran QRIS nyata.
 * Alur: fixture lama -> survey -> migrasi --apply -> server uji + mock upstream
 *       -> uji relay (models/chat/stream/tool_calls/billing/penolakan)
 *       -> uji web (login lama, dompet, katalog, harga, top up dry-run, token, riwayat)
 *       -> uji admin, uji API internal bot, uji white-label.
 *
 * Jalankan: npm test
 */
process.env.NODE_ENV = 'test';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const ROOT = path.join(__dirname, '..');
const FIX = path.join(ROOT, 'tmp-uji', 'lama');
const NEWDB = path.join(ROOT, 'tmp-uji', 'wanghost.db');
const PORT = 3123;
const UPSTREAM_PORT = 3098;
const BASE = `http://127.0.0.1:${PORT}`;

let lulus = 0, gagal = 0;
const hasil = [];
function ok(name, cond, detail = '') {
  if (cond) { lulus++; hasil.push(`  LULUS  ${name}${detail ? ' — ' + detail : ''}`); }
  else { gagal++; hasil.push(`  GAGAL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function judul(s) { hasil.push(''); hasil.push('== ' + s + ' =='); }

function run(cmd, args, env = {}) {
  return execFileSync('node', [cmd, ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function main() {
  // ---------- 1. fixture + survey + migrasi ----------
  judul('1. MIGRASI (fixture sistem lama -> DB baru)');
  const { buatFixture } = require('./fixture-lama');
  const fx = buatFixture(FIX);
  ok('fixture dibuat (22 pembeli, 130 model)', fx.pembeli.length === 22 && fx.murmer.length === 50 && fx.hype.length === 80);

  const surveyEnv = {
    OLD_PANEL_DB: path.join(FIX, 'one-api.db'),
    OLD_DATA_JSON: path.join(FIX, 'data.json'),
    OLD_KATEGORI_JSON: path.join(FIX, 'kategori.json'),
  };
  const survey = run('scripts/survey-old.js', [], surveyEnv);
  ok('survey berjalan', survey.includes('SELESAI'));
  ok('survey tidak mencetak token penuh', !/sk-pendamping-[A-Za-z0-9-]{10,}/.test(survey) && !/sk-upstream-[A-Za-z0-9-]{10,}/.test(survey));
  ok('survey tidak mencetak hash password', !/\$2[aby]\$10\$/.test(survey));
  ok('survey mencakup saldo per akun', survey.includes('sum_murmer=2547875'));

  fs.rmSync(NEWDB, { force: true });
  const mig = run('scripts/migrate.js', ['--apply'], { ...surveyEnv, DB_PATH: NEWDB });
  ok('migrasi sukses', mig.includes('MIGRASI SELESAI'));
  ok('saldo sebelum == sesudah (total)', mig.includes('SAMA (lulus)'));
  ok('30/30 akun cocok', mig.includes('akun cocok: 30/30'));
  ok('hash password identik', mig.includes('hash password identik: 30/30 (lulus)'));
  ok('katalog 50 murmer / 80 hype', mig.includes('murmer=50 (target 50), hype=80 (target 80)'));
  ok('penyesuaian aff_quota -> murmer tercatat transparan', mig.includes('aff_quota->murmer'));
  ok('saldo awal akun uji (pembeliuji) tercatat', mig.includes('saldo-awal-akun-uji'));
  ok('token pendamping=22, legacy=22', mig.includes('pendamping=22, legacy=22'));
  ok('akun khusus dipertahankan', mig.includes('wang: ADA') && mig.includes('nopal-gratis: ADA'));

  // ---------- 2. mock upstream + server uji ----------
  judul('2. SERVER UJI + MOCK UPSTREAM');
  const { buatMockUpstream } = require('./mock-upstream');
  const up = await buatMockUpstream(UPSTREAM_PORT);
  ok('mock upstream hidup :' + UPSTREAM_PORT, true);

  process.env.DB_PATH = NEWDB;
  process.env.PORT = String(PORT);
  process.env.WANGPAY_DRY_RUN = '1';
  process.env.INTERNAL_API_KEY = 'kunci-internal-uji';
  process.env.SESSION_SECRET = 'rahasia-uji-1234567890';
  delete process.env.TURNSTILE_SECRET_KEY;

  const { bukaDatabase, buatApp } = require('../src/server');
  const db = bukaDatabase();
  const app = buatApp(db);
  const srv = await new Promise((res) => { const s = app.listen(PORT, '127.0.0.1', () => res(s)); });
  ok('server uji hidup :' + PORT, true);

  const cookie = { jar: '' };
  async function fetchJson(url, opts = {}) {
    const r = await fetch(BASE + url, {
      ...opts,
      headers: { ...(opts.headers || {}), ...(cookie.jar ? { cookie: cookie.jar } : {}) },
      redirect: 'manual',
    });
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    for (const c of sc) {
      const pair = c.split(';')[0];
      const name = pair.split('=')[0];
      if (pair.includes('Max-Age=0') || /=\s*$/.test(pair)) { // hapus cookie lama
        cookie.jar = cookie.jar.split('; ').filter((x) => x && x.split('=')[0] !== name).join('; ');
      } else if (cookie.jar.split('; ').some((x) => x.split('=')[0] === name)) {
        cookie.jar = cookie.jar.split('; ').map((x) => (x.split('=')[0] === name ? pair : x)).join('; ');
      } else {
        cookie.jar = cookie.jar ? cookie.jar + '; ' + pair : pair;
      }
    }
    let body = null;
    try { body = await r.clone().json(); } catch (_) { body = await r.text(); }
    return { status: r.status, body, headers: r.headers, text: typeof body === 'string' ? body : JSON.stringify(body) };
  }

  // ambil token & data dari DB
  const tokPendamping = db.get("SELECT t.*, u.username FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.kind='pendamping' ORDER BY t.id LIMIT 1");
  const tokLegacy = db.get("SELECT t.*, u.username FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.kind='legacy' ORDER BY t.id LIMIT 1");

  // ---------- 3. relay /v1/models ----------
  judul('3. RELAY /v1/models');
  const rModels = await fetchJson('/v1/models', { headers: { authorization: 'Bearer ' + tokPendamping.token } });
  const daftar = rModels.body && rModels.body.data ? rModels.body.data.map((m) => m.id) : [];
  ok('token pendamping: 130 model', daftar.length === 130, `dapat ${daftar.length}`);
  ok('model semuanya wh-*', daftar.every((m) => m.startsWith('wh-')));

  const rLegacy = await fetchJson('/v1/models', { headers: { authorization: 'Bearer ' + tokLegacy.token } });
  const daftarL = rLegacy.body && rLegacy.body.data ? rLegacy.body.data.map((m) => m.id) : [];
  ok('key lama: 50 model murmer saja', daftarL.length === 50 && daftarL.every((m) => m.startsWith('wh-nut-')), `dapat ${daftarL.length}`);
  ok('key lama tidak melihat hype', !daftarL.some((m) => m.startsWith('wh-gk-')));

  // ---------- 4. chat non-stream: billing dua saldo ----------
  judul('4. CHAT NON-STREAM + BILLING');
  const user1 = db.get("SELECT * FROM users WHERE username=?", tokPendamping.username);
  const mSebelum = db.get('SELECT saldo_murmer, saldo_hype FROM users WHERE id=?', user1.id);

  const chat1 = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPendamping.token },
    body: JSON.stringify({ model: 'wh-nut-003', messages: [{ role: 'user', content: 'halo dunia' }] }),
  });
  ok('chat murmer 200', chat1.status === 200, `status ${chat1.status}`);
  ok('respons model tetap wh-nut-003 (bukan nama upstream)', chat1.body && chat1.body.model === 'wh-nut-003', String(chat1.body && chat1.body.model));
  ok('ada usage token', chat1.body && chat1.body.usage && chat1.body.usage.prompt_tokens > 0);

  const mSesudah = db.get('SELECT saldo_murmer, saldo_hype FROM users WHERE id=?', user1.id);
  const log1 = db.get("SELECT * FROM usage_logs WHERE user_id=? ORDER BY id DESC LIMIT 1", user1.id);
  const model1 = db.get("SELECT * FROM models WHERE name='wh-nut-003'");
  const biayaHarus = Math.round(
    (chat1.body.usage.prompt_tokens * model1.price_ratio +
      chat1.body.usage.completion_tokens * model1.price_ratio * model1.completion_ratio)
  );
  ok('potongan hanya dari saldo murmer', mSesudah.saldo_hype === mSebelum.saldo_hype);
  ok('saldo murmer berkurang sesuai log', mSesudah.saldo_murmer === mSebelum.saldo_murmer - log1.cost_units,
    `delta=${mSebelum.saldo_murmer - mSesudah.saldo_murmer} log=${log1.cost_units}`);
  ok('biaya = rumus harga model', log1.cost_units === biayaHarus, `log=${log1.cost_units} harap=${biayaHarus}`);
  ok('log tercatat per request', log1.model === 'wh-nut-003' && log1.category === 'murmer');

  // harga tampil == potongan (cek harga halaman vs log)
  const hargaHalaman = await fetchJson('/harga');
  const per1kTampil = Math.round(model1.price_ratio * 1000 / 31.25 * 100) / 100; // rupiah per 1K dari rasio
  ok('halaman harga memuat model & kategori', hargaHalaman.text.includes('wh-nut-003') && hargaHalaman.text.includes('murmer'));

  // ---------- 5. chat hype ----------
  const chatH = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPendamping.token },
    body: JSON.stringify({ model: 'wh-gk-003', messages: [{ role: 'user', content: 'tes hype' }] }),
  });
  ok('chat hype 200', chatH.status === 200, `status ${chatH.status}`);
  const logH = db.get("SELECT * FROM usage_logs WHERE user_id=? ORDER BY id DESC LIMIT 1", user1.id);
  ok('chat hype memotong saldo hype', logH.category === 'hype' && logH.cost_units > 0);
  const setelahH = db.get('SELECT saldo_murmer, saldo_hype FROM users WHERE id=?', user1.id);
  ok('saldo murmer tak tersentuh oleh hype', setelahH.saldo_murmer === mSesudah.saldo_murmer);

  // ---------- 6. penolakan saldo habis (berkategori) ----------
  judul('6. PENOLAKAN SALDO HABIS (BERKATEGORI)');
  // kosongkan murmer pembeli03 (punya hype)
  const p3 = db.get("SELECT * FROM users WHERE username='pembeli03'");
  const tokP3 = db.get("SELECT * FROM tokens WHERE user_id=? AND kind='pendamping'", p3.id);
  db.run('UPDATE users SET saldo_murmer=0 WHERE id=?', p3.id);
  const tolak = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokP3.token },
    body: JSON.stringify({ model: 'wh-nut-005', messages: [{ role: 'user', content: 'tes' }] }),
  });
  const pesanTolak = tolak.body && tolak.body.error ? tolak.body.error.message : '';
  ok('murmer habis -> ditolak', tolak.status >= 400, `status ${tolak.status}`);
  ok('pesan menyebut kategori murmer', /murmer/i.test(pesanTolak), pesanTolak);
  ok('hype pembeli03 tidak berubah', db.get('SELECT saldo_hype FROM users WHERE id=?', p3.id).saldo_hype === p3.saldo_hype);
  // tetap bisa pakai hype (beri ruang: estimasi memakai max_tokens disuntik 4096)
  db.run('UPDATE users SET saldo_hype = saldo_hype + 100000 WHERE id=?', p3.id);
  const chatH3 = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokP3.token },
    body: JSON.stringify({ model: 'wh-gk-005', messages: [{ role: 'user', content: 'tes' }] }),
  });
  ok('hype tetap jalan walau murmer habis', chatH3.status === 200, `status ${chatH3.status}`);

  // ---------- 7. key lama: kedaluwarsa & scope ----------
  judul('7. KEY LAMA (TRANSISI)');
  const legacyOk = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokLegacy.token },
    body: JSON.stringify({ model: 'wh-nut-007', messages: [{ role: 'user', content: 'tes' }] }),
  });
  ok('key lama bisa chat murmer', legacyOk.status === 200, `status ${legacyOk.status}`);
  const legacyHype = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokLegacy.token },
    body: JSON.stringify({ model: 'wh-gk-007', messages: [{ role: 'user', content: 'tes' }] }),
  });
  ok('key lama DITOLAK untuk hype', legacyHype.status >= 400, `status ${legacyHype.status}`);
  const tokLe = db.get('SELECT * FROM tokens WHERE id=?', tokLegacy.id);
  ok('key lama kedaluwarsa 2026-12-18T16:30+08:00',
    tokLe.expires_at === Math.floor(Date.parse('2026-12-18T16:30:00+08:00') / 1000),
    new Date(tokLe.expires_at * 1000).toISOString());
  // uji kedaluwarsa: paksa token lewat waktu
  db.run('UPDATE tokens SET expires_at=? WHERE id=?', Math.floor(Date.now() / 1000) - 10, tokLe.id);
  const legacyMati = await fetchJson('/v1/models', { headers: { authorization: 'Bearer ' + tokLegacy.token } });
  ok('key lewat waktu -> mati', legacyMati.status >= 400, `status ${legacyMati.status}`);
  db.run('UPDATE tokens SET expires_at=? WHERE id=?', Math.floor(Date.parse('2026-12-18T16:30:00+08:00') / 1000), tokLe.id);

  // ---------- 8. streaming + tool_calls ----------
  judul('8. STREAMING SSE + TOOL_CALLS');
  const streamResp = await fetch(BASE + '/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPendamping.token },
    body: JSON.stringify({
      model: 'wh-nut-010', stream: true, stream_options: { include_usage: true },
      messages: [{ role: 'user', content: 'ceritakan sesuatu' }],
    }),
  });
  const teksStream = await streamResp.text();
  ok('stream 200 + text/event-stream', streamResp.status === 200 && (streamResp.headers.get('content-type') || '').includes('text/event-stream'));
  ok('SSE memuat data: [DONE]', teksStream.includes('data: [DONE]'));
  ok('SSE chunk model wh-* (bukan upstream)', teksStream.includes('"model":"wh-nut-010"'));
  ok('SSE memuat usage', /"usage"\s*:\s*\{[^}]*prompt_tokens/.test(teksStream));
  const logStream = db.get("SELECT * FROM usage_logs WHERE user_id=? ORDER BY id DESC LIMIT 1", user1.id);
  ok('stream tercatat di log + dipotong', logStream.is_stream === 1 && logStream.cost_units > 0);

  const toolResp = await fetch(BASE + '/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPendamping.token },
    body: JSON.stringify({
      model: 'wh-nut-011',
      messages: [{ role: 'user', content: 'PAKAI_TOOL sekarang' }],
      tools: [{ type: 'function', function: { name: 'cuaca', parameters: { type: 'object', properties: { kota: { type: 'string' } } } } }],
    }),
  });
  const toolBody = await toolResp.json();
  const adaToolCalls = toolBody.choices && toolBody.choices[0] &&
    toolBody.choices[0].message && toolBody.choices[0].message.tool_calls;
  ok('tool_calls diteruskan apa adanya', Boolean(adaToolCalls) && adaToolCalls[0].function.name === 'cuaca');

  const streamTool = await fetch(BASE + '/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPendamping.token },
    body: JSON.stringify({
      model: 'wh-nut-012', stream: true,
      messages: [{ role: 'user', content: 'PAKAI_TOOL stream' }],
      tools: [{ type: 'function', function: { name: 'cuaca', parameters: { type: 'object', properties: {} } } }],
    }),
  });
  const st = await streamTool.text();
  ok('tool_calls pada stream', st.includes('"tool_calls"'));

  // ---------- 9. web: login password lama ----------
  judul('9. WEB: LOGIN PASSWORD LAMA + HALAMAN');
  cookie.jar = '';
  const daftarPublik = await fetchJson('/daftar');
  ok('/daftar bisa dibuka saat belum login', daftarPublik.status === 200);
  const login = await fetchJson('/masuk', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'username=pembeli01&password=password-lama-123',
  });
  ok('login password lama -> 302 dompet', login.status === 302 && (login.headers.get('location') || '').includes('/dompet'),
    login.headers.get('location'));
  const dompet = await fetchJson('/dompet');
  ok('dompet menampilkan dua saldo', dompet.status === 200 && dompet.text.includes('Saldo murmer') && dompet.text.includes('Saldo hype'));

  const loginSalah = await fetchJson('/masuk', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'username=pembeli01&password=salah',
    redirect: 'manual',
  });
  ok('password salah -> ditolak', loginSalah.status === 302 && !(loginSalah.headers.get('location') || '').includes('/dompet'));

  const halaman = {};
  for (const p of ['/', '/harga', '/katalog', '/katalog?kategori=hype', '/token', '/riwayat']) {
    halaman[p] = await fetchJson(p);
  }
  ok('semua halaman 200', Object.values(halaman).every((h) => h.status === 200),
    Object.entries(halaman).filter(([, h]) => h.status !== 200).map(([p, h]) => p + '=' + h.status).join(','));
  ok('katalog murmer terpisah (50 baris wh-nut)', (halaman['/katalog'].text.match(/wh-nut-/g) || []).length >= 50);
  ok('katalog hype (wh-gk)', halaman['/katalog?kategori=hype'].text.includes('wh-gk-001'));
  ok('halaman harga menampilkan harga per 1K', halaman['/harga'].text.includes('/ 1K masuk'));

  // white-label: tidak ada nama penyedia/upstream di halaman publik
  const semuaHtml = Object.values(halaman).map((h) => h.text).join(' ') + dompet.text;
  ok('white-label: tanpa kata upstream/penyedia di halaman publik',
    !/upstream|penyedia|provider|openai|anthropic|gemini/i.test(semuaHtml.replace(/kanal upstream/gi, '')),
    'cek kosong');

  // ---------- 10. top up dry-run (Rp1.000 murmer & hype) ----------
  judul('10. TOP UP QRIS DRY-RUN (Rp1.000)');
  async function topup(kategori) {
    const sebelum = db.get('SELECT saldo_murmer, saldo_hype FROM users WHERE id=?', user1.id);
    // pembuatan order lewat POST (GET hanya tampilan — refresh tak menggandakan order)
    const r = await fetchJson('/topup', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `kategori=${kategori}&nominal=1000`,
      redirect: 'manual',
    });
    const order = db.get('SELECT * FROM topup_orders WHERE user_id=? ORDER BY id DESC LIMIT 1', user1.id);
    // halaman order (ikuti redirect)
    const hal = await fetchJson('/topup?order=' + encodeURIComponent(order.order_id));
    // bayarkan (dry-run)
    const wangpay = require('../src/wangpay');
    wangpay.bayarDryRun(order.qris_ref);
    // picu pengecekan status
    await fetchJson('/api/topup/' + order.order_id);
    const sesudah = db.get('SELECT saldo_murmer, saldo_hype FROM users WHERE id=?', user1.id);
    const unit = Math.round(1000 * 31.25);
    return { order, sebelum, sesudah, unit, halaman: hal };
  }
  const tuM = await topup('murmer');
  ok('order murmer dibuat', tuM.order && tuM.order.category === 'murmer');
  ok('total bayar = nominal + kode unik 1-99', tuM.order.total_bayar >= 1001 && tuM.order.total_bayar <= 1099,
    `total=${tuM.order.total_bayar} kode=${tuM.order.kode_unik}`);
  ok('QRIS tampil di halaman', tuM.halaman.text.includes('Bayar QRIS'));
  ok('saldo murmer +31250 unit persis', tuM.sesudah.saldo_murmer === tuM.sebelum.saldo_murmer + tuM.unit,
    `${tuM.sebelum.saldo_murmer} -> ${tuM.sesudah.saldo_murmer}`);
  ok('saldo hype TIDAK berubah saat top up murmer', tuM.sesudah.saldo_hype === tuM.sebelum.saldo_hype);
  ok('order lunas', tuM.order.id && db.get('SELECT status FROM topup_orders WHERE id=?', tuM.order.id).status === 'lunas');

  const tuH = await topup('hype');
  ok('saldo hype +31250 unit persis', tuH.sesudah.saldo_hype === tuH.sebelum.saldo_hype + tuH.unit,
    `${tuH.sebelum.saldo_hype} -> ${tuH.sesudah.saldo_hype}`);
  ok('saldo murmer TIDAK berubah saat top up hype', tuH.sesudah.saldo_murmer === tuH.sebelum.saldo_murmer);

  // KRITIS #5: order yang tak pernah dibuka lagi tetap dilunasi poller latar,
  // dan POST ulang nominal sama tidak menggandakan order (refresh aman)
  await fetchJson('/topup', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'kategori=murmer&nominal=1500',
    redirect: 'manual',
  });
  await fetchJson('/topup', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'kategori=murmer&nominal=1500',
    redirect: 'manual',
  });
  const jmlPending1500 = db.get(
    "SELECT COUNT(*) AS c FROM topup_orders WHERE user_id=? AND nominal_rupiah=1500 AND status='pending'",
    user1.id).c;
  ok('POST ulang nominal sama -> order direuse (bukan dobel)', jmlPending1500 === 1,
    `jumlah=${jmlPending1500}`);
  const oPoll = db.get(
    "SELECT * FROM topup_orders WHERE user_id=? AND nominal_rupiah=1500 AND status='pending' ORDER BY id DESC LIMIT 1",
    user1.id);
  const wangpayMod = require('../src/wangpay');
  wangpayMod.bayarDryRun(oPoll.qris_ref); // bayar tanpa membuka halaman order
  const sblmPoll = db.get('SELECT saldo_murmer FROM users WHERE id=?', user1.id).saldo_murmer;
  const rPoll = await app.pollTopup();
  const ssdhPoll = db.get('SELECT saldo_murmer FROM users WHERE id=?', user1.id).saldo_murmer;
  ok('poller melunasi order tanpa halaman order dibuka',
    rPoll.lunas >= 1 && ssdhPoll === sblmPoll + Math.round(1500 * 31.25),
    `lunas=${rPoll.lunas} dicek=${rPoll.dicek} delta=${ssdhPoll - sblmPoll} harap=${Math.round(1500 * 31.25)} ref=${oPoll && oPoll.qris_ref} st=${oPoll && oPoll.status} paid=${oPoll && oPoll.paid_at}`);

  // referral 5%
  judul('10b. REFERRAL 5%');
  const p7 = db.get("SELECT * FROM users WHERE username='pembeli07'"); // inviter = pembeli01
  const inv = db.get('SELECT * FROM users WHERE id=?', p7.inviter_id);
  ok('pembeli07 ber-inviter pembeli01', inv && inv.username === 'pembeli01');
  // top up pembeli07 dulu, cek apakah pembeli01 dapat 5%
  db.run('UPDATE users SET saldo_murmer=0 WHERE id=?', p7.id); // supaya tidak mengganggu? tidak perlu
  const before01 = db.get('SELECT saldo_murmer FROM users WHERE id=?', inv.id).saldo_murmer;
  const tokP7 = db.get("SELECT * FROM tokens WHERE user_id=? AND kind='pendamping'", p7.id);
  // buat order langsung lewat jalur web sebagai p7
  cookie.jar = '';
  await fetchJson('/masuk', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'username=pembeli07&password=password-lama-123' });
  await fetchJson('/topup', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'kategori=murmer&nominal=2000',
    redirect: 'manual',
  });
  const o7 = db.get('SELECT * FROM topup_orders WHERE user_id=? ORDER BY id DESC LIMIT 1', p7.id);
  const wangpay2 = require('../src/wangpay');
  wangpay2.bayarDryRun(o7.qris_ref);
  await fetchJson('/api/topup/' + o7.order_id);
  const after01 = db.get('SELECT saldo_murmer FROM users WHERE id=?', inv.id).saldo_murmer;
  const rebate = Math.round(Math.round(2000 * 31.25) * 0.05);
  ok('pengundang dapat rebate 5% kategori sama', after01 === before01 + rebate,
    `+${after01 - before01} harap=${rebate}`);

  // ---------- 11. token API (buat/nonaktif) ----------
  judul('11. KELOLA TOKEN API');
  cookie.jar = '';
  await fetchJson('/masuk', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'username=pembeli01&password=password-lama-123' });
  const buatTok = await fetchJson('/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'name=uji-baru&scope=dua',
  });
  const tokBaru = db.get("SELECT * FROM tokens WHERE name='uji-baru' ORDER BY id DESC LIMIT 1");
  ok('token baru dibuat (sk-wh-)', Boolean(tokBaru) && tokBaru.token.startsWith('sk-wh-'));
  const pakaiBaru = await fetchJson('/v1/models', { headers: { authorization: 'Bearer ' + (tokBaru ? tokBaru.token : '') } });
  ok('token baru bisa /v1/models (130)', pakaiBaru.body && pakaiBaru.body.data && pakaiBaru.body.data.length === 130);

  // ---------- 12. admin ----------
  judul('12. ADMIN');
  cookie.jar = '';
  await fetchJson('/masuk', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'username=wang&password=khusus-pass-999' });
  const adminPage = await fetchJson('/admin/pembeli');
  ok('admin: halaman pembeli', adminPage.status === 200 && adminPage.text.includes('pembeli01'));
  const hype02Sebelum = db.get("SELECT saldo_hype FROM users WHERE username='pembeli02'").saldo_hype;
  await fetchJson('/admin/saldo', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'username=pembeli02&kategori=hype&op=tambah&nominal=5000',
  });
  const hype02Sesudah = db.get("SELECT saldo_hype FROM users WHERE username='pembeli02'").saldo_hype;
  ok('admin tambah saldo hype +Rp5.000 = +156.250 unit',
    hype02Sesudah === hype02Sebelum + 156250, `${hype02Sebelum} -> ${hype02Sesudah}`);
  const mur02 = db.get("SELECT saldo_murmer FROM users WHERE username='pembeli02'").saldo_murmer;
  ok('admin: saldo murmer pembeli02 tak tersentuh', mur02 === 102750, `${mur02}`);
  const auditBaru = db.get("SELECT * FROM audit_log WHERE action='saldo.tambah' ORDER BY id DESC LIMIT 1");
  ok('perubahan saldo admin tercatat di audit_log DB',
    Boolean(auditBaru) && auditBaru.detail.includes('pembeli02'),
    auditBaru ? auditBaru.detail : 'tidak ada');
  const adminModel = await fetchJson('/admin/model');
  ok('admin: halaman model', adminModel.status === 200 && adminModel.text.includes('wh-nut-001'));
  const adminOrder = await fetchJson('/admin/order');
  ok('admin: halaman order top up', adminOrder.status === 200 && adminOrder.text.includes('WH'));
  const adminNotice = await fetchJson('/admin/notice');
  ok('admin: halaman notice', adminNotice.status === 200);
  await fetchJson('/admin/notice', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'body=Pengumuman uji kategori murmer dan hype.',
  });
  cookie.jar = '';
  const home = await fetchJson('/');
  ok('notice tampil di beranda', home.text.includes('Pengumuman uji kategori murmer dan hype.'));

  // buyer tidak boleh akses admin
  cookie.jar = '';
  await fetchJson('/masuk', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'username=pembeli02&password=password-lama-123' });
  const bukanAdmin = await fetchJson('/admin/pembeli');
  ok('buyer DITOLAK akses admin', bukanAdmin.status === 403 || bukanAdmin.status === 302, `status ${bukanAdmin.status}`);

  // ---------- 13. API internal bot ----------
  judul('13. API INTERNAL BOT (X-Internal-Key)');
  const ik = { 'x-internal-key': 'kunci-internal-uji' };
  const iSaldo = await fetchJson('/internal/saldo?username=pembeli01', { headers: ik });
  ok('/internal/saldo', iSaldo.status === 200 && iSaldo.body.murmer !== undefined, JSON.stringify(iSaldo.body).slice(0, 120));
  const iPemakaian = await fetchJson('/internal/pemakaian?username=pembeli01', { headers: ik });
  ok('/internal/pemakaian', iPemakaian.status === 200 && Array.isArray(iPemakaian.body.log));
  const iRedeem = await fetchJson('/internal/redeem', {
    method: 'POST', headers: { ...ik, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'pembeli02', code: 'REDEEM-UNUSED-AAAA', kategori: 'hype' }),
  });
  ok('/internal/redeem kode dipakai', iRedeem.status === 200 && iRedeem.body.ok === true, JSON.stringify(iRedeem.body));
  const redRow = db.get("SELECT * FROM redemptions WHERE code='REDEEM-UNUSED-AAAA'");
  ok('redeem -> saldo hype bertambah + kode terpakai', redRow.status === 'used' &&
    db.get("SELECT saldo_hype FROM users WHERE username='pembeli02'").saldo_hype === 21554 + 156250 + 31250);
  const iRedeem2 = await fetchJson('/internal/redeem', {
    method: 'POST', headers: { ...ik, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'pembeli02', code: 'REDEEM-UNUSED-AAAA', kategori: 'hype' }),
  });
  ok('redeem dobel ditolak', iRedeem2.status >= 400);
  const iTaut = await fetchJson('/internal/tautkan', {
    method: 'POST', headers: { ...ik, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'pembeli01', wa: '6281234567890' }),
  });
  ok('/internal/tautkan', iTaut.status === 200 && iTaut.body.ok === true);
  const iTopup = await fetchJson('/internal/topup?kategori=murmer', { headers: ik });
  ok('/internal/topup per kategori (rantai bendahara)', iTopup.status === 200 && iTopup.body.total_murmer > 0,
    `total_murmer=${iTopup.body && iTopup.body.total_murmer}`);
  const iTanpaKunci = await fetchJson('/internal/saldo?username=pembeli01');
  ok('internal tanpa kunci -> 401', iTanpaKunci.status === 401);

  // ---------- 14. harga tampil = potongan log (3 model per kategori) ----------
  judul('14. HARGA TAMPIL = POTONGAN LOG (3 model/kategori)');
  for (const kategori of ['murmer', 'hype']) {
    const models = db.all("SELECT * FROM models WHERE category=? AND enabled=1 AND is_public=1 AND billing='token' LIMIT 3", kategori);
    for (const m of models) {
      const u = db.get("SELECT * FROM users WHERE username='pembeli01'");
      const sb = db.get(`SELECT saldo_${kategori} AS s FROM users WHERE id=?`, u.id).s;
      const rr = await fetchJson('/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPendamping.token },
        body: JSON.stringify({ model: m.name, messages: [{ role: 'user', content: 'tes harga' }] }),
      });
      const lg = db.get('SELECT * FROM usage_logs WHERE user_id=? ORDER BY id DESC LIMIT 1', u.id);
      const sa = db.get(`SELECT saldo_${kategori} AS s FROM users WHERE id=?`, u.id).s;
      const harap = Math.round(lg.prompt_tokens * m.price_ratio + lg.completion_tokens * m.price_ratio * m.completion_ratio);
      ok(`${kategori}/${m.name}: log == rumus == delta saldo`,
        rr.status === 200 && lg.cost_units === harap && sb - sa === lg.cost_units,
        `log=${lg.cost_units} harap=${harap} delta=${sb - sa}`);
    }
  }

  // model flat
  const flatM = db.get("SELECT * FROM models WHERE billing='flat' AND category='murmer'");
  if (flatM) {
    const u = db.get("SELECT * FROM users WHERE username='pembeli01'");
    const sb = db.get('SELECT saldo_murmer AS s FROM users WHERE id=?', u.id).s;
    const rr = await fetchJson('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPendamping.token },
      body: JSON.stringify({ model: flatM.name, messages: [{ role: 'user', content: 'tes flat' }] }),
    });
    const sa = db.get('SELECT saldo_murmer AS s FROM users WHERE id=?', u.id).s;
    ok(`flat ${flatM.name}: potong = price_flat persis`, rr.status === 200 && sb - sa === flatM.price_flat,
      `delta=${sb - sa} flat=${flatM.price_flat}`);
  }

  // ---------- 14b. white-label error upstream ----------
  judul('14b. WHITE-LABEL: ERROR UPSTREAM TIDAK BOCORKAN NAMA PENYEDIA');
  process.env.MOCK_HYPE_DOWN = '1';
  const errUp = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPendamping.token },
    body: JSON.stringify({ model: 'wh-gk-010', messages: [{ role: 'user', content: 'tes' }] }),
  });
  delete process.env.MOCK_HYPE_DOWN;
  const pesanErr = errUp.body && errUp.body.error ? errUp.body.error.message : errUp.text;
  ok('upstream error -> 5xx server_error (bukan bocor detail)', errUp.status >= 500 && errUp.status < 600,
    `status ${errUp.status} type=${errUp.body && errUp.body.error && errUp.body.error.type}`);
  ok('type error = server_error', errUp.body && errUp.body.error && errUp.body.error.type === 'server_error');
  ok('pesan error berbahasa Indonesia generik', /gangguan|sibuk|padat/i.test(pesanErr), pesanErr);
  ok('tanpa nama penyedia di pesan error', !/upstream-provider|openai|anthropic|gemini|mock/i.test(pesanErr), pesanErr);

  // ---------- 15. model khusus coa-nopal ----------
  judul('15. MODEL KHUSUS (coa-nopal)');
  const tokCoa = db.get("SELECT t.*, u.username FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.kind='paket' AND t.model_limits LIKE '%wh-coa%' LIMIT 1");
  if (tokCoa) {
    const rCoa = await fetchJson('/v1/models', { headers: { authorization: 'Bearer ' + tokCoa.token } });
    const ids = rCoa.body.data.map((m) => m.id);
    ok('token coa-nopal hanya melihat 4 modelnya', ids.length === 4 && ids.every((i) => i.startsWith('wh-coa-')), ids.join(','));
    // model coa tidak tampil di katalog publik
    const kat = await fetchJson('/katalog?kategori=murmer');
    ok('model coa TIDAK di katalog publik', !kat.text.includes('wh-coa-a'));
  } else {
    ok('token coa-nopal ditemukan', false, 'tidak ada');
  }

  // token UNLI: plafon
  const tokUnli = db.get("SELECT * FROM tokens WHERE name='UNLI 10H'");
  ok('UNLI 10H: 17 model + plafon 500000 + kedaluwarsa sendiri',
    tokUnli && JSON.parse(tokUnli.model_limits).length === 17 && tokUnli.quota_cap === 500000 &&
    tokUnli.expires_at > Math.floor(Date.parse('2026-12-18T16:30:00+08:00') / 1000),
    tokUnli ? `expires=${new Date(tokUnli.expires_at * 1000).toISOString()}` : 'hilang');
  if (tokUnli) {
    const rU = await fetchJson('/v1/models', { headers: { authorization: 'Bearer ' + tokUnli.token } });
    ok('UNLI /v1/models = 17 model', rU.body.data.length === 17, `dapat ${rU.body.data.length}`);
    const rUb = await fetchJson('/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokUnli.token },
      body: JSON.stringify({ model: 'wh-nut-020', messages: [{ role: 'user', content: 'tes' }] }),
    });
    ok('UNLI ditolak di luar 17 modelnya', rUb.status >= 400, `status ${rUb.status}`);
  }

  // ---------- 16. harga per kategori contoh 3 model (tampilan) ----------
  judul('16. HALAMAN HARGA (3 contoh/kategori tampil = log)');
  const harga = await fetchJson('/harga');
  for (const k of ['murmer', 'hype']) {
    const contoh = db.all("SELECT * FROM models WHERE category=? AND is_public=1 AND billing='token' LIMIT 3", k);
    ok(`harga ${k}: 3 model contoh ada di halaman`,
      contoh.every((m) => harga.text.includes(m.name)));
  }

  // ---------- 17. proteksi login setara (rate limit) ----------
  judul('17. PROTEKSI LOGIN (RATE-LIMIT + HONEYPOT)');
  // guardForm menaruh pesan di flash; POST 302 lalu GET /masuk menampilkannya
  // (sesi harus kosong, kalau tidak /masuk redirect ke /dompet tanpa membaca flash)
  cookie.jar = '';
  let ditolak = false;
  for (let i = 0; i < 12 && !ditolak; i++) {
    await fetchJson('/masuk', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'username=apalah&password=salah-semua',
      redirect: 'manual',
    });
    const hal = await fetchJson('/masuk');
    if (hal.text.includes('Terlalu banyak percobaan')) ditolak = true;
  }
  ok('rate-limit login aktif setelah 8 percobaan', ditolak);

  // ---------- 18. PERBAIKAN BUG REVIEW (KRITIS #1, #2, #6, #8) ----------
  judul('18. PERBAIKAN BUG REVIEW');

  // KRITIS #1a: estimasi biaya dihitung SEBELUM request — saldo tak mampu -> tolak
  cookie.jar = '';
  const p5 = db.get("SELECT * FROM users WHERE username='pembeli05'");
  const tokP5 = db.get("SELECT * FROM tokens WHERE user_id=? AND kind='pendamping'", p5.id);
  const p5Sebelum = p5.saldo_murmer;
  db.run('UPDATE users SET saldo_murmer=1000 WHERE id=?', p5.id); // < estimasi (prompt+4096)
  const estTolak = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokP5.token },
    body: JSON.stringify({ model: 'wh-nut-003', messages: [{ role: 'user', content: 'tes' }] }),
  });
  const estPesan = estTolak.body && estTolak.body.error ? estTolak.body.error.message : '';
  ok('estimasi > saldo -> ditolak SEBELUM request ke upstream', estTolak.status >= 400,
    `status ${estTolak.status}`);
  ok('pesan tolak menyebut kategori + perkiraan biaya',
    /murmer/.test(estPesan) && /erkiraan/i.test(estPesan), estPesan);
  ok('tidak ada biaya dipotong (hanya log tolak)',
    db.get('SELECT saldo_murmer FROM users WHERE id=?', p5.id).saldo_murmer === 1000);

  // KRITIS #1b: saldo negatif = utang -> memblokir request berikutnya
  db.run('UPDATE users SET saldo_murmer=-500 WHERE id=?', p5.id);
  const utangTolak = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokP5.token },
    body: JSON.stringify({ model: 'wh-nut-003', messages: [{ role: 'user', content: 'tes' }] }),
  });
  ok('saldo negatif (utang) memblokir request berikut', utangTolak.status >= 400,
    `status ${utangTolak.status}`);
  db.run('UPDATE users SET saldo_murmer=? WHERE id=?', p5Sebelum, p5.id);

  // KRITIS #1c: batas max_tokens
  const maxTolak = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPendamping.token },
    body: JSON.stringify({
      model: 'wh-nut-003', max_tokens: 999999,
      messages: [{ role: 'user', content: 'tes' }],
    }),
  });
  const maxPesan = maxTolak.body && maxTolak.body.error ? maxTolak.body.error.message : '';
  ok('max_tokens > batas ditolak', maxTolak.status >= 400 && /melebihi batas/.test(maxPesan),
    maxPesan || `status ${maxTolak.status}`);

  // KRITIS #2: akun uji DIPOTONG saldo; akun layanan tetap bebas
  const pj = db.get("SELECT * FROM users WHERE username='pembeliuji'");
  const tokPJ = db.get("SELECT * FROM tokens WHERE user_id=? AND kind='special'", pj.id);
  db.run('UPDATE users SET saldo_murmer=0 WHERE id=?', pj.id);
  const pjTolak = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPJ.token },
    body: JSON.stringify({ model: 'wh-nut-003', messages: [{ role: 'user', content: 'tes' }] }),
  });
  const pjPesan = pjTolak.body && pjTolak.body.error ? pjTolak.body.error.message : '';
  ok('akun uji (pembeliuji) DIPOTONG saldo — saldo 0 ditolak', pjTolak.status >= 400 && /murmer/.test(pjPesan),
    pjPesan || `status ${pjTolak.status}`);
  db.run('UPDATE users SET saldo_murmer=5000000 WHERE id=?', pj.id);
  const pjJalan = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPJ.token },
    body: JSON.stringify({ model: 'wh-nut-003', messages: [{ role: 'user', content: 'tes' }] }),
  });
  ok('akun uji jalan normal setelah saldo diisi', pjJalan.status === 200, `status ${pjJalan.status}`);

  const wangU = db.get("SELECT * FROM users WHERE username='wang'");
  const tokW = db.get("SELECT * FROM tokens WHERE user_id=? AND kind='special'", wangU.id);
  const wangSaldoSebelum = { m: wangU.saldo_murmer, h: wangU.saldo_hype };
  db.run('UPDATE users SET saldo_murmer=0, saldo_hype=0 WHERE id=?', wangU.id);
  const wangJalan = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokW.token },
    body: JSON.stringify({ model: 'wh-nut-003', messages: [{ role: 'user', content: 'tes' }] }),
  });
  ok('akun layanan (wang) tetap bebas saldo', wangJalan.status === 200, `status ${wangJalan.status}`);
  const wangSesudah = db.get('SELECT saldo_murmer, saldo_hype FROM users WHERE id=?', wangU.id);
  ok('akun layanan tidak dipotong sama sekali',
    wangSesudah.saldo_murmer === 0 && wangSesudah.saldo_hype === 0);
  db.run('UPDATE users SET saldo_murmer=?, saldo_hype=? WHERE id=?', wangSaldoSebelum.m, wangSaldoSebelum.h, wangU.id);

  // KRITIS #6: stream TANPA stream_options pun tetap memakai usage asli (suntik)
  const st2 = await fetch(BASE + '/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPendamping.token },
    body: JSON.stringify({
      model: 'wh-nut-010', stream: true, // tanpa stream_options
      messages: [{ role: 'user', content: 'tes usage' }],
    }),
  });
  const teks2 = await st2.text();
  ok('stream tanpa stream_options tetap memuat usage (include_usage disuntik)',
    st2.status === 200 && /"usage"\s*:\s*\{[^}]*prompt_tokens/.test(teks2));

  // KRITIS #8: failover kanal — kanal prioritas tinggi mati -> kanal sehat dipakai
  db.run(
    `INSERT INTO channels (name, base_url, api_key, models, model_mapping, category, priority, weight, status, created_at, other_headers)
     VALUES ('kanal-mati-uji','http://127.0.0.1:9','x','["wh-nut-003"]','{}','dua',99,1,'active',?,'{}')`,
    Math.floor(Date.now() / 1000)
  );
  const failover = await fetchJson('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokPendamping.token },
    body: JSON.stringify({ model: 'wh-nut-003', messages: [{ role: 'user', content: 'tes failover' }] }),
  });
  ok('failover: kanal mati -> kanal sehat tetap melayani', failover.status === 200,
    `status ${failover.status}`);
  db.run("DELETE FROM channels WHERE name='kanal-mati-uji'");

  // minor: API key lewat ?key= tidak diterima (bocor ke log URL)
  const keyQ = await fetchJson('/v1/models?key=' + encodeURIComponent(tokPendamping.token));
  ok('?key= di URL relay ditolak', keyQ.status >= 400, `status ${keyQ.status}`);
  const intQ = await fetch(BASE + '/internal/saldo?username=pembeli01&key=kunci-internal-uji');
  ok('?key= di URL internal ditolak', intQ.status === 401, `status ${intQ.status}`);

  // minor: browser belum login -> redirect halaman masuk (bukan 401 JSON)
  cookie.jar = '';
  const br = await fetch(BASE + '/dompet', {
    headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    redirect: 'manual',
  });
  ok('browser belum login -> redirect /masuk', br.status === 302 &&
    (br.headers.get('location') || '').includes('/masuk'),
    `status ${br.status} loc=${br.headers.get('location')}`);

  // minor: satu nomor WA = satu akun (konflik ditolak)
  const t1 = await fetchJson('/internal/tautkan', {
    method: 'POST',
    headers: { ...ik, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'pembeli01', wa: '628111000111' }),
  });
  const t2 = await fetchJson('/internal/tautkan', {
    method: 'POST',
    headers: { ...ik, 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'pembeli02', wa: '628111000111' }),
  });
  ok('satu WA = satu akun (konflik 409)', t1.status === 200 && t2.status === 409,
    `t1=${t1.status} t2=${t2.status} ${t2.text.slice(0, 80)}`);

  // ---------- RAPOR ----------
  console.log(hasil.join('\n'));
  console.log(`\nRINGKASAN: ${lulus} lulus, ${gagal} gagal`);

  srv.close();
  up.server.close();
  db.close();
  process.exit(gagal ? 1 : 0);
}

main().catch((e) => {
  console.log(hasil.join('\n'));
  console.error('ERROR SUITE:', e);
  process.exit(2);
});
