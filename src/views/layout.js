'use strict';
/** Layout dasar: Bahasa Indonesia, tema terang/gelap ikut perangkat, logo W amber di navy. */

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function layout({ title, user, notice, body, active }) {
  const nav = user
    ? `
      <a href="/dompet" class="${active === 'dompet' ? 'on' : ''}">Dompet</a>
      <a href="/topup" class="${active === 'topup' ? 'on' : ''}">Top Up</a>
      <a href="/katalog" class="${active === 'katalog' ? 'on' : ''}">Katalog</a>
      <a href="/harga" class="${active === 'harga' ? 'on' : ''}">Harga</a>
      <a href="/token" class="${active === 'token' ? 'on' : ''}">Token API</a>
      <a href="/riwayat" class="${active === 'riwayat' ? 'on' : ''}">Riwayat</a>
      ${user.role === 'admin' ? `<a href="/admin" class="${active === 'admin' ? 'on' : ''}">Admin</a>` : ''}
      <form method="post" action="/keluar" class="inline"><button class="linkbtn" type="submit">Keluar</button></form>
      <span class="who">${esc(user.display_name || user.username)}</span>`
    : `
      <a href="/harga" class="${active === 'harga' ? 'on' : ''}">Harga</a>
      <a href="/katalog" class="${active === 'katalog' ? 'on' : ''}">Katalog</a>
      <a href="/masuk" class="${active === 'masuk' ? 'on' : ''}">Masuk</a>
      <a href="/daftar" class="cta ${active === 'daftar' ? 'on' : ''}">Daftar</a>`;

  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · WANGHOST</title>
<meta name="description" content="WANGHOST - katalog model murmer dan hype, dua saldo terpisah.">
<link rel="stylesheet" href="/static/style.css">
<link rel="icon" href="/static/logo.svg" type="image/svg+xml">
</head>
<body>
<header class="bar">
  <a class="brand" href="/">
    <span class="logo" aria-hidden="true">W</span>
    <span class="brandname">WANGHOST</span>
  </a>
  <nav>${nav}</nav>
</header>
${notice ? `<div class="notice" role="status">${notice}</div>` : ''}
<main>
${body}
</main>
<footer class="foot">
  <span>WANGHOST &middot; layanan API model</span>
  <span class="muted">Kategori: murmer &amp; hype</span>
</footer>
<script src="/static/app.js" defer></script>
</body>
</html>`;
}

function saldoCard(kategori, units, fmtRp, extra = '') {
  const label = kategori === 'murmer' ? 'Saldo murmer' : 'Saldo hype';
  return `<section class="card saldo ${kategori}">
    <h3>${label}</h3>
    <p class="big">${fmtRp(units)}</p>
    ${extra}
    <a class="btn small" href="/topup?kategori=${kategori}">Top up ${kategori}</a>
  </section>`;
}

function flashHtml(flash) {
  if (!flash) return '';
  const kind = flash.kind || 'ok';
  return `<div class="flash ${kind}" role="alert">${esc(flash.msg)}</div>`;
}

module.exports = { layout, esc, saldoCard, flashHtml };
