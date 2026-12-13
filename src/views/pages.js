'use strict';
const { layout, esc, saldoCard, flashHtml } = require('./layout');
const { fmtRp, fmtUnits, unitsToRupiah } = require('../util');
const cfg = require('../config');

// ---------- publik ----------
function beranda({ user, notice, stats }) {
  const body = `
<div class="hero">
  <h1>API model untuk kebutuhan harian</h1>
  <p class="tag">Dua kategori terpisah: <strong>murmer</strong> untuk pemakaian ringan,
  <strong>hype</strong> untuk model populer. Saldo terpisah, harga transparan.</p>
  <div class="rowbtns" style="justify-content:center">
    ${user ? '<a class="btn amber" href="/dompet">Buka dompet</a>' : '<a class="btn amber" href="/daftar">Daftar sekarang</a>'}
    <a class="btn ghost" href="/harga">Lihat harga</a>
  </div>
  <div class="kategori-dua">
    <div class="kat murmer">
      <h3>murmer</h3>
      <p class="muted small">${stats.murmer} model tersedia</p>
      <p class="price">${fmtRp(stats.hargaMulaiMurmer)}</p>
      <p class="muted small">mulai dari, per 1.000 token masuk</p>
      <a class="btn small" href="/katalog?kategori=murmer">Katalog murmer</a>
    </div>
    <div class="kat hype">
      <h3>hype</h3>
      <p class="muted small">${stats.hype} model tersedia</p>
      <p class="price">${fmtRp(stats.hargaMulaiHype)}</p>
      <p class="muted small">mulai dari, per 1.000 token masuk</p>
      <a class="btn small" href="/katalog?kategori=hype">Katalog hype</a>
    </div>
  </div>
</div>
<section class="card mt">
  <h3>Cara pakai</h3>
  <ol class="muted">
    <li>Daftar dan masuk ke dompet.</li>
    <li>Top up saldo kategori yang Anda butuhkan (murmer atau hype) lewat QRIS.</li>
    <li>Buat token API di halaman <a href="/token">Token API</a>.</li>
    <li>Pakai endpoint <code class="mono">/v1/chat/completions</code> dengan token Anda.</li>
  </ol>
</section>`;
  return layout({ title: 'Beranda', user, notice, body, active: '' });
}

function harga({ user, notice, models }) {
  const baris = (m) => {
    const per1k = m.billing === 'flat'
      ? `<span class="pill ${m.category}">flat ${fmtUnits(m.price_flat)} / request</span>`
      : `${fmtRp(unitsToRupiah(Math.round(m.price_ratio * 1000)))} <span class="muted small">/ 1K masuk &middot; ${fmtRp(unitsToRupiah(Math.round(m.price_ratio * 1000 * (m.completion_ratio || 1))))} / 1K keluar</span>`;
    return `<tr>
      <td><span class="mono">${esc(m.name)}</span></td>
      <td><span class="pill ${m.category}">${m.category}</span></td>
      <td>${baris}</td>
    </tr>`;
  };
  const murmer = models.filter((m) => m.category === 'murmer');
  const hype = models.filter((m) => m.category === 'hype');
  const body = `
<h1>Harga</h1>
<p class="muted">Harga yang tampil di sini = harga yang dipotong dari saldo. Tanpa biaya tersembunyi.</p>
${flashHtml(user && user.__flash)}
<h2 class="mt">murmer (${murmer.length} model)</h2>
<div class="card"><table>
  <thead><tr><th>Model</th><th>Kategori</th><th>Harga</th></tr></thead>
  <tbody>${murmer.map(baris).join('')}</tbody>
</table></div>
<h2 class="mt">hype (${hype.length} model)</h2>
<div class="card"><table>
  <thead><tr><th>Model</th><th>Kategori</th><th>Harga</th></tr></thead>
  <tbody>${hype.map(baris).join('')}</tbody>
</table></div>`;
  return layout({ title: 'Harga', user, notice, body, active: 'harga' });
}

function katalog({ user, notice, models, kategori }) {
  const tab = (k) => `<a href="/katalog?kategori=${k}" class="${kategori === k ? 'on' : ''}">${k}</a>`;
  const rows = models.map((m) => `<tr>
    <td><span class="mono">${esc(m.name)}</span></td>
    <td><span class="pill ${m.category}">${m.category}</span></td>
    <td>${m.billing === 'flat'
      ? `flat ${fmtUnits(m.price_flat)} / request`
      : fmtRp(unitsToRupiah(Math.round(m.price_ratio * 1000))) + ' / 1K token'}</td>
    <td class="muted small">${esc(m.note || '')}</td>
  </tr>`).join('');
  const body = `
<h1>Katalog model</h1>
<p class="muted">Nama model memakai awalan <span class="mono">wh-</span>. Kategori murmer dan hype terpisah.</p>
<div class="tabs">${tab('murmer')}${tab('hype')}</div>
<div class="card"><table>
  <thead><tr><th>Model</th><th>Kategori</th><th>Harga</th><th>Catatan</th></tr></thead>
  <tbody>${rows || '<tr><td colspan="4" class="muted">Belum ada model.</td></tr>'}</tbody>
</table></div>`;
  return layout({ title: 'Katalog', user, notice, body, active: 'katalog' });
}

// ---------- auth ----------
function daftar({ notice, flash, turnstileSiteKey }) {
  const body = `
<div class="card" style="max-width:460px;margin:2rem auto">
  <h2>Daftar</h2>
  ${flashHtml(flash)}
  <form method="post" action="/daftar" id="frm">
    <label>Username</label>
    <input name="username" required maxlength="20" autocomplete="username" pattern="[A-Za-z0-9_-]+">
    <label>Email</label>
    <input name="email" type="email" required autocomplete="email">
    <label>Password</label>
    <input name="password" type="password" required minlength="8" autocomplete="new-password">
    <label>Kode undangan (opsional)</label>
    <input name="aff" maxlength="32" autocomplete="off">
    <div class="hp" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
    ${turnstileSiteKey ? `<div class="cf-turnstile mt" data-sitekey="${esc(turnstileSiteKey)}" data-language="id"></div>` : ''}
    <button class="btn amber mt" type="submit" style="width:100%">Daftar</button>
  </form>
  <p class="muted small mt">Sudah punya akun? <a href="/masuk">Masuk</a></p>
</div>`;
  return layout({ title: 'Daftar', user: null, notice, body, active: 'daftar' });
}

function masuk({ notice, flash, next, turnstileSiteKey }) {
  const body = `
<div class="card" style="max-width:460px;margin:2rem auto">
  <h2>Masuk</h2>
  ${flashHtml(flash)}
  <form method="post" action="/masuk" id="frm">
    <input type="hidden" name="next" value="${esc(next || '')}">
    <label>Username</label>
    <input name="username" required autocomplete="username">
    <label>Password</label>
    <input name="password" type="password" required autocomplete="current-password">
    <div class="hp" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
    ${turnstileSiteKey ? `<div class="cf-turnstile mt" data-sitekey="${esc(turnstileSiteKey)}" data-language="id"></div>` : ''}
    <button class="btn amber mt" type="submit" style="width:100%">Masuk</button>
  </form>
  <p class="muted small mt">Belum punya akun? <a href="/daftar">Daftar</a></p>
</div>`;
  return layout({ title: 'Masuk', user: null, notice, body, active: 'masuk' });
}

// ---------- dompet ----------
function dompet({ user, notice, flash, orders }) {
  const pesanRef = user.saldo_referral > 0
    ? `<p class="muted small">Saldo referral: ${fmtUnits(user.saldo_referral)} (rebate 5% otomatis masuk saat Anda mengundang teman top up)</p>`
    : `<p class="muted small">Saldo referral: belum ada. Ajak teman daftar dengan kode Anda, dapat rebate 5% dari top up mereka.</p>`;
  const body = `
<h1>Dompet</h1>
${flashHtml(flash)}
<div class="grid">
  ${saldoCard('murmer', user.saldo_murmer, fmtUnits)}
  ${saldoCard('hype', user.saldo_hype, fmtUnits)}
  <section class="card">
    <h3>Referral</h3>
    <p class="big">${user.aff_code ? `<span class="mono">${esc(user.aff_code)}</span>` : '—'}</p>
    <p class="muted small">Bagikan tautan: <span class="mono">${esc((typeof location !== 'undefined' ? location.origin : '') || '')}/daftar?aff=${esc(user.aff_code)}</span></p>
    ${pesanRef}
  </section>
</div>
<section class="card">
  <h3>Top up terakhir</h3>
  ${orders.length ? `<table><thead><tr><th>Waktu</th><th>Kategori</th><th>Nominal</th><th>Status</th></tr></thead><tbody>
  ${orders.slice(0, 5).map((o) => `<tr>
    <td>${new Date(o.created_at * 1000).toLocaleString('id-ID')}</td>
    <td><span class="pill ${o.category}">${o.category}</span></td>
    <td>${fmtRp(o.nominal_rupiah)}</td>
    <td>${statusPill(o.status)}</td>
  </tr>`).join('')}</tbody></table>` : '<p class="muted">Belum ada.</p>'}
  <a class="btn small mt" href="/topup">Top up sekarang</a>
</section>`;
  return layout({ title: 'Dompet', user, notice, body, active: 'dompet' });
}

function statusPill(s) {
  const map = {
    lunas: 'ok', gagal: 'bad', kedaluwarsa: 'bad',
    menunggu_konfirmasi: 'wait', pending: 'wait',
  };
  const label = {
    lunas: 'Lunas', gagal: 'Gagal', kedaluwarsa: 'Kedaluwarsa',
    menunggu_konfirmasi: 'Menunggu konfirmasi', pending: 'Menunggu bayar',
  };
  return `<span class="pill ${map[s] || 'wait'}">${label[s] || esc(s)}</span>`;
}

// ---------- top up ----------
function topup({ user, notice, flash, kategori, order }) {
  const kat = kategori === 'hype' ? 'hype' : 'murmer';
  let qrSection = '';
  if (order) {
    const menunggu = order.status === 'menunggu_konfirmasi';
    qrSection = `
<section class="card" ${order.status === 'pending' || menunggu ? `data-poll-order="${esc(order.order_id)}"` : ''}>
  <h3>Bayar QRIS — kategori <span class="pill ${order.category}">${order.category}</span></h3>
  ${flashHtml(order.__flash)}
  <div class="qrwrap">
    ${order.qrImage ? `<img class="qr" src="${order.qrImage}" alt="Kode QRIS">` : '<div class="qrwrap"><div class="card muted">Memuat QRIS…</div></div>'}
    <div>
      <p>Total bayar: <strong>${fmtRp(order.total_bayar)}</strong>
        <span class="muted small">(nominal ${fmtRp(order.nominal_rupiah)} + kode unik ${order.kode_unik})</span></p>
      <p>Yang dikredit ke saldo ${order.category}: <strong>${fmtRp(order.nominal_rupiah)}</strong></p>
      <p>Status: <span data-poll-order-text>${statusPill(order.status)}</span></p>
      ${menunggu ? '<p class="muted small">Order di atas Rp100.000 antre konfirmasi manual. Saldo masuk setelah lunas.</p>' : ''}
      <p class="muted small mono">${esc(order.qris_ref || '')}</p>
      <div class="rowbtns mt">
        <button class="btn ghost small" data-copy="${esc(order.qris_ref || order.order_id)}">Salin ref</button>
        <a class="btn ghost small" href="/topup">Buat order baru</a>
      </div>
    </div>
  </div>
</section>`;
  }
  const body = `
<h1>Top up</h1>
${flashHtml(flash)}
${qrSection}
${order && order.status === 'lunas' ? `<div class="flash ok">Pembayaran lunas. Saldo ${order.category} sudah bertambah ${fmtRp(order.nominal_rupiah)}.</div>` : ''}
${!order ? `
<div class="card" style="max-width:520px">
  <h3>Buat order baru</h3>
  <form method="post" action="/topup">
    <label>Kategori tujuan</label>
    <select name="kategori">
      <option value="murmer" ${kat === 'murmer' ? 'selected' : ''}>murmer</option>
      <option value="hype" ${kat === 'hype' ? 'selected' : ''}>hype</option>
    </select>
    <label>Nominal (Rupiah, minimum ${fmtRp(cfg.topupMinRupiah)}, maksimum ${fmtRp(cfg.topupMaxRupiah)})</label>
    <input name="nominal" type="number" min="${cfg.topupMinRupiah}" max="${cfg.topupMaxRupiah}" step="1000" value="10000" required>
    <p class="muted small">QRIS menampilkan kode unik 1&ndash;99 di atas nominal. Anda membayar total, yang masuk ke saldo hanya nominalnya.</p>
    <button class="btn amber" type="submit" style="width:100%">Lanjut — tampilkan QRIS</button>
  </form>
</div>` : ''}`;
  return layout({ title: 'Top up', user, notice, body, active: 'topup' });
}

// ---------- token API ----------
function tokenPage({ user, notice, flash, tokens, newToken }) {
  const body = `
<h1>Token API</h1>
${flashHtml(flash)}
${newToken ? `<div class="flash ok">Token dibuat. Salin sekarang — hanya tampil sekali ini:
  <div class="tokenbox mt"><span class="mono">${esc(newToken)}</span>
  <button class="btn small amber" data-copy="${esc(newToken)}">Salin</button></div></div>` : ''}
<section class="card">
  <h3>Buat token</h3>
  <form method="post" action="/token" class="formrow">
    <div><label>Nama</label><input name="name" placeholder="mis. bot-utama" required maxlength="40"></div>
    <div><label>Scope</label>
      <select name="scope">
        <option value="dua">Dua kategori (murmer + hype)</option>
        <option value="murmer">murmer saja</option>
      </select></div>
    <div><button class="btn amber" type="submit">Buat</button></div>
  </form>
</section>
<section class="card">
  <h3>Token Anda</h3>
  ${tokens.length ? `<table><thead><tr><th>Nama</th><th>Token</th><th>Scope</th><th>Status</th><th></th></tr></thead><tbody>
  ${tokens.map((t) => `<tr>
    <td>${esc(t.name || '-')}</td>
    <td><span class="mono">${esc(t.token.slice(0, 14))}…</span>
      <button class="btn ghost small" data-copy="${esc(t.token)}">Salin</button></td>
    <td>${t.scope === 'murmer' ? '<span class="pill murmer">murmer</span>' : '<span class="pill hype">dua</span>'}</td>
    <td>${t.status === 'active' ? '<span class="pill ok">aktif</span>' : '<span class="pill bad">nonaktif</span>'}</td>
    <td>${t.expires_at ? `<span class="muted small">s/d ${new Date(t.expires_at * 1000).toLocaleString('id-ID')}</span>` : ''}</td>
    <td>${t.status === 'active'
      ? `<form method="post" action="/token/${t.id}/nonaktif" class="inline"><button class="btn ghost small" type="submit">Nonaktifkan</button></form>`
      : `<form method="post" action="/token/${t.id}/aktifkan" class="inline"><button class="btn ghost small" type="submit">Aktifkan</button></form>`}</td>
  </tr>`).join('')}</tbody></table>` : '<p class="muted">Belum ada token.</p>'}
</section>
<section class="card">
  <h3>Cara pakai</h3>
  <code class="block">curl ${'${BASE_URL}'}/v1/chat/completions \\
  -H "Authorization: Bearer TOKEN_ANDA" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"NAMA_MODEL","messages":[{"role":"user","content":"halo"}]}'</code>
  <p class="muted small">Ganti <span class="mono">BASE_URL</span> dengan alamat situs ini dan <span class="mono">TOKEN_ANDA</span> dengan token Anda.</p>
</section>`;
  return layout({ title: 'Token API', user, notice, body, active: 'token' });
}

// ---------- riwayat ----------
function riwayat({ user, notice, logs, orders, tab }) {
  const t = (id, label) => `<a href="/riwayat?tab=${id}" class="${tab === id ? 'on' : ''}">${label}</a>`;
  const isi = tab === 'topup'
    ? `<div class="card"><table><thead><tr>
        <th>Waktu</th><th>ID order</th><th>Kategori</th><th>Nominal</th><th>Kode unik</th><th>Status</th>
       </tr></thead><tbody>
       ${orders.length ? orders.map((o) => `<tr>
         <td>${new Date(o.created_at * 1000).toLocaleString('id-ID')}</td>
         <td class="mono small">${esc(o.order_id)}</td>
         <td><span class="pill ${o.category}">${o.category}</span></td>
         <td>${fmtRp(o.nominal_rupiah)}</td>
         <td>${o.kode_unik}</td>
         <td>${statusPill(o.status)}</td>
       </tr>`).join('') : '<tr><td colspan="6" class="muted">Belum ada.</td></tr>'}
       </tbody></table></div>`
    : `<div class="card"><table><thead><tr>
        <th>Waktu</th><th>Model</th><th>Kategori</th><th>Token</th><th>Biaya</th><th>Saldo sisa</th><th>Status</th>
       </tr></thead><tbody>
       ${logs.length ? logs.map((l) => `<tr>
         <td>${new Date(l.created_at * 1000).toLocaleString('id-ID')}</td>
         <td class="mono small">${esc(l.model)}</td>
         <td><span class="pill ${l.category}">${l.category}</span></td>
         <td>${l.prompt_tokens}+${l.completion_tokens}</td>
         <td>${fmtUnits(l.cost_units)}</td>
         <td>${fmtUnits(l.balance_after)}</td>
         <td>${l.status === 'ok' ? '<span class="pill ok">ok</span>' : l.status === 'tolak' ? '<span class="pill bad">ditolak</span>' : '<span class="pill wait">error</span>'}</td>
       </tr>`).join('') : '<tr><td colspan="7" class="muted">Belum ada.</td></tr>'}
       </tbody></table></div>`;
  const body = `
<h1>Riwayat</h1>
<div class="tabs">${t('pemakaian', 'Pemakaian')}${t('topup', 'Top up')}</div>
${isi}`;
  return layout({ title: 'Riwayat', user, notice, body, active: 'riwayat' });
}

module.exports = {
  beranda, harga, katalog, daftar, masuk, dompet, topup, tokenPage, riwayat, statusPill,
};
