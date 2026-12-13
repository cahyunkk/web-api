'use strict';
const { layout, esc, flashHtml } = require('./layout');
const { fmtRp, fmtUnits } = require('../util');
const { statusPill } = require('./pages');

function adminNav(active) {
  const items = [
    ['pembeli', 'Pembeli & saldo'],
    ['model', 'Model & harga'],
    ['kanal', 'Kanal upstream'],
    ['order', 'Order top up'],
    ['notice', 'Notice'],
  ];
  return `<div class="tabs">${items.map(([id, label]) =>
    `<a href="/admin/${id}" class="${active === id ? 'on' : ''}">${label}</a>`).join('')}</div>`;
}

function pembeli({ user, notice, flash, rows, q }) {
  const body = `
<h1>Admin · Pembeli &amp; saldo</h1>
${adminNav('pembeli')}
${flashHtml(flash)}
<section class="card">
  <form method="get" action="/admin/pembeli" class="formrow">
    <div><label>Cari username/email</label><input name="q" value="${esc(q || '')}" placeholder="username"></div>
    <div style="flex:0"><button class="btn" type="submit">Cari</button></div>
  </form>
</section>
<div class="card"><table>
  <thead><tr><th>ID</th><th>Username</th><th>murmer</th><th>hype</th><th>Referral</th><th>Peran</th><th>Aksi</th></tr></thead>
  <tbody>
  ${rows.map((r) => `<tr>
    <td>${r.id}</td>
    <td>${esc(r.username)}${r.is_special ? ` <span class="pill wait">khusus</span>` : ''}</td>
    <td>${fmtUnits(r.saldo_murmer)}</td>
    <td>${fmtUnits(r.saldo_hype)}</td>
    <td>${fmtUnits(r.saldo_referral)}</td>
    <td>${esc(r.role)}</td>
    <td><button class="btn ghost small" data-act-saldo="${r.id}" data-username="${esc(r.username)}">Ubah saldo</button></td>
  </tr>`).join('')}
  </tbody>
</table></div>
<section class="card">
  <h3>Tambah / kurang saldo</h3>
  <form method="post" action="/admin/saldo" class="formrow">
    <div><label>Username</label><input name="username" required list="userlist">
      <datalist id="userlist">${rows.map((r) => `<option value="${esc(r.username)}">`).join('')}</datalist></div>
    <div><label>Kategori</label>
      <select name="kategori"><option value="murmer">murmer</option><option value="hype">hype</option></select></div>
    <div><label>Operasi</label>
      <select name="op"><option value="tambah">Tambah</option><option value="kurang">Kurang</option></select></div>
    <div><label>Nominal (Rupiah)</label><input name="nominal" type="number" min="1" required></div>
    <div style="flex:0"><button class="btn amber" type="submit">Terapkan</button></div>
  </form>
  <p class="muted small">Perubahan dicatat di log admin (siapa, berapa, kapan).</p>
</section>`;
  return layout({ title: 'Admin Pembeli', user, notice, body, active: 'admin' });
}

function model({ user, notice, flash, models, channels }) {
  const body = `
<h1>Admin · Model &amp; harga</h1>
${adminNav('model')}
${flashHtml(flash)}
<section class="card">
  <h3>Tambah / ubah model</h3>
  <form method="post" action="/admin/model" class="formrow">
    <div><label>Nama model (wh-*)</label><input name="name" required placeholder="wh-nut-baru"></div>
    <div><label>Kategori</label>
      <select name="category"><option value="murmer">murmer</option><option value="hype">hype</option></select></div>
    <div><label>Metode billing</label>
      <select name="billing"><option value="token">Token (rasio)</option><option value="flat">Flat per request</option></select></div>
    <div><label>Rasio harga (per token, unit)</label><input name="price_ratio" type="number" step="0.000001" min="0" value="0"></div>
    <div><label>Rasio completion</label><input name="completion_ratio" type="number" step="0.01" min="0" value="1"></div>
    <div><label>Harga flat (unit/request)</label><input name="price_flat" type="number" min="0" value="0"></div>
    <div style="flex:0"><button class="btn amber" type="submit">Simpan</button></div>
  </form>
  <p class="muted small">1.000 unit = Rp32 (Rp1 = 31,25 unit). Nama penyedia tidak boleh ditulis di kolom mana pun.</p>
</section>
<div class="card" style="max-height:480px;overflow:auto"><table>
  <thead><tr><th>Model</th><th>Kategori</th><th>Billing</th><th>Harga</th><th>Status</th><th></th></tr></thead>
  <tbody>
  ${models.map((m) => `<tr>
    <td class="mono">${esc(m.name)}</td>
    <td><span class="pill ${m.category}">${m.category}</span></td>
    <td>${m.billing}</td>
    <td>${m.billing === 'flat' ? fmtUnits(m.price_flat) + '/req'
      : fmtRp(m.price_ratio * 1000) + '/1K ×' + (m.completion_ratio || 1)}</td>
    <td>${m.enabled ? '<span class="pill ok">aktif</span>' : '<span class="pill bad">mati</span>'}</td>
    <td class="rowbtns">
      <form method="post" action="/admin/model/${m.id}/toggle" class="inline">
        <button class="btn ghost small" type="submit">${m.enabled ? 'Matikan' : 'Hidupkan'}</button></form>
      <form method="post" action="/admin/model/${m.id}/hapus" class="inline"
        onsubmit="return confirm('Hapus model ${esc(m.name)}?')">
        <button class="btn danger small" type="submit">Hapus</button></form>
    </td>
  </tr>`).join('')}
  </tbody>
</table></div>`;
  return layout({ title: 'Admin Model', user, notice, body, active: 'admin' });
}

function kanal({ user, notice, flash, channels, models }) {
  // nama kanal & base URL hanya tampil di halaman admin (permukaan internal)
  const body = `
<h1>Admin · Kanal upstream</h1>
${adminNav('kanal')}
${flashHtml(flash)}
<p class="muted small">Halaman internal. Key upstream tidak pernah ditampilkan utuh dan tidak pernah masuk ke laporan/log publik.</p>
<section class="card">
  <h3>Tambah / ubah kanal</h3>
  <form method="post" action="/admin/kanal" class="formrow">
    <div><label>ID (kosongkan untuk baru)</label><input name="id" placeholder="1"></div>
    <div><label>Nama internal</label><input name="name" required placeholder="kanal-a"></div>
    <div><label>Base URL</label><input name="base_url" required placeholder="https://..."></div>
    <div><label>API key upstream</label><input name="api_key" type="password" placeholder="biarkan kosong bila tidak berubah"></div>
    <div><label>Kategori</label>
      <select name="category">
        <option value="murmer">murmer</option><option value="hype">hype</option><option value="dua">dua</option>
      </select></div>
    <div><label>Model (pisah koma)</label><input name="models" required placeholder="wh-nut-a, wh-nut-b"></div>
    <div><label>Pemetaan (JSON, opsional)</label><input name="model_mapping" placeholder='{"wh-nut-a":"upstream-name"}'></div>
    <div><label>Prioritas</label><input name="priority" type="number" value="0"></div>
    <div><label>Bobot</label><input name="weight" type="number" value="1"></div>
    <div style="flex:0"><button class="btn amber" type="submit">Simpan</button></div>
  </form>
</section>
<div class="card"><table>
  <thead><tr><th>ID</th><th>Nama</th><th>Base URL</th><th>Model</th><th>Kategori</th><th>Prio</th><th>Status</th><th></th></tr></thead>
  <tbody>
  ${channels.map((c) => {
    let ms = []; try { ms = JSON.parse(c.models || '[]'); } catch (_) {}
    return `<tr>
      <td>${c.id}</td><td>${esc(c.name)}</td>
      <td class="mono small">${esc(c.base_url)}</td>
      <td class="small">${ms.length} model</td>
      <td><span class="pill ${c.category === 'dua' ? 'hype' : c.category}">${c.category}</span></td>
      <td>${c.priority}</td>
      <td>${c.status === 'active' ? '<span class="pill ok">aktif</span>' : '<span class="pill bad">mati</span>'}</td>
      <td class="rowbtns">
        <form method="post" action="/admin/kanal/${c.id}/toggle" class="inline">
          <button class="btn ghost small" type="submit">${c.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}</button></form>
      </td>
    </tr>`;
  }).join('')}
  </tbody>
</table></div>`;
  return layout({ title: 'Admin Kanal', user, notice, body, active: 'admin' });
}

function order({ user, notice, flash, orders }) {
  const body = `
<h1>Admin · Order top up</h1>
${adminNav('order')}
${flashHtml(flash)}
<div class="card"><table>
  <thead><tr><th>Waktu</th><th>ID</th><th>Pembeli</th><th>Kategori</th><th>Nominal</th><th>Total bayar</th><th>Status</th><th></th></tr></thead>
  <tbody>
  ${orders.length ? orders.map((o) => `<tr>
    <td>${new Date(o.created_at * 1000).toLocaleString('id-ID')}</td>
    <td class="mono small">${esc(o.order_id)}</td>
    <td>${esc(o.username || '')}</td>
    <td><span class="pill ${o.category}">${o.category}</span></td>
    <td>${fmtRp(o.nominal_rupiah)}</td>
    <td>${fmtRp(o.total_bayar)}</td>
    <td>${statusPill(o.status)}</td>
    <td class="rowbtns">
      ${o.status !== 'lunas' && o.status !== 'gagal' ? `
      <form method="post" action="/admin/order/${esc(o.order_id)}/lunas" class="inline">
        <button class="btn small amber" type="submit">Tandai lunas</button></form>
      <form method="post" action="/admin/order/${esc(o.order_id)}/gagal" class="inline">
        <button class="btn ghost small" type="submit">Gagalkan</button></form>` : '<span class="muted small">selesai</span>'}
    </td>
  </tr>`).join('') : '<tr><td colspan="8" class="muted">Belum ada order.</td></tr>'}
  </tbody>
</table></div>
<p class="muted small">Order di atas ${fmtRp(100000)} otomatis antre konfirmasi manual — konfirmasi lewat tombol di atas setelah pembayaran masuk di WangPay.</p>`;
  return layout({ title: 'Admin Order', user, notice, body, active: 'admin' });
}

function notice({ user, notice: n, flash, notices }) {
  const body = `
<h1>Admin · Notice pengumuman</h1>
${adminNav('notice')}
${flashHtml(flash)}
<section class="card">
  <h3>Notice aktif</h3>
  <form method="post" action="/admin/notice">
    <label>Teks pengumuman (tampil di semua halaman)</label>
    <textarea name="body" rows="3">${esc(notices[0] ? notices[0].body : '')}</textarea>
    <p class="muted small">White-label: hanya sebut kategori murmer/hype dan nama model wh-*. Jangan sebut nama penyedia.</p>
    <button class="btn amber" type="submit">Simpan</button>
  </form>
</section>`;
  return layout({ title: 'Admin Notice', user, notice: n, body, active: 'admin' });
}

module.exports = { pembeli, model, kanal, order, notice };
