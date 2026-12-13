# WANGHOST

Website pembeli + relay API kompatibel OpenAI dengan **dua kategori saldo: murmer & hype**.
Pengganti panel new-api + companion dua-saldo, dengan pemisahan kategori tegas di
katalog, saldo, top up QRIS, dan penagihan per request.

## Fitur

**Pembeli**

- Daftar / masuk (password lama panel tetap berlaku setelah migrasi)
- Katalog terpisah: 50 model murmer (`wh-nut-*`) / 80 model hype (`wh-gk-*`) — tanpa nama penyedia
- Dompet ganda (murmer + hype), top up QRIS per kategori via WangPay — nominal bersih
  (kode unik 1–99 hanya untuk pencocokan pembayaran, tidak ikut dikredit)
- Kelola token API (`sk-wh-…`), riwayat pemakaian & riwayat top up, halaman harga
- Referral 5% masuk saldo pengundang **kategori yang sama**

**Relay (kompatibel OpenAI)**

- `POST /v1/chat/completions` (stream SSE & non-stream, `tool_calls` diteruskan apa adanya)
- `GET /v1/models` (disaring per token: kategori + model paket + grup)
- Penagihan dari `usage` upstream: `tokens × rasio harga` (completion ikut rasio completion),
  model flat per request — persis seperti perhitungan panel lama
- Saldo kategori habis → ditolak dengan pesan yang menyebut kategorinya
- Setiap request tercatat di `usage_logs`

**Admin** (`/admin`, hanya akun `wang`)

- Saldo pembeli ± per kategori, CRUD model/harga/kanal, order top up, Notice

**API internal bot** (header `X-Internal-Key`) — rantai Senja/bendahara tetap jalan:

- `GET /internal/saldo?username=` · `GET /internal/pemakaian?username=`
- `POST /internal/redeem` (kode, kategori) · `POST /internal/tautkan` (username, wa)
- `GET /internal/topup?kategori=` (rekap top up per kategori)

## Instalasi (server produksi)

```bash
cp .env.example .env        # isi semua nilai — jangan pernah commit .env
npm install
npm start                   # port sesuai PORT (default 3020 — di belakang nginx)
```

Konversi baku: **Rp1 = 31,25 unit** (`UNITS_PER_RUPIAH=31.25`).
Lindungi dengan reverse proxy TLS (nginx) — cookie session `HttpOnly; SameSite=Lax`.

## Migrasi dari sistem lama

Tiga langkah, semua membaca sumber lama secara **read-only**:

```bash
# 1. survei — memetakan panel + companion (rahasia dimask, tidak dicetak)
npm run survey

# 2. dry-run — tabel saldo per akun sebelum vs sesudah, tanpa menulis apa pun
npm run migrate

# 3. apply — menulis DB baru (menolak menimpa tanpa --force), lalu VERIFIKASI
npm run migrate -- --apply
npm run verify
```

`npm run verify` mengecek: saldo 30/30 akun sebelum == sesudah, hash password
identik, token pendamping/key lama/paket/khusus, katalog 50/80, kode redeem,
konversi unit — keluar `0` hanya jika semua lulus. Salin seluruh output sebagai bukti.

**Key lama** (token panel) hanya bisa memakai kategori murmer dan otomatis
kedaluwarsa **18 Desember 2026 16:30 WITA** — pemindahan ke token baru ada di
halaman Token setelah masuk.

## Uji

```bash
npm test         # suite E2E: fixture sistem lama -> migrasi -> relay/billing/web/admin/bot
```

Bukti terakhir:

- `test/bukti-e2e-2026-12-13.txt` — 120 lulus, 0 gagal
- `test/bukti-verifikasi-2026-12-13.txt` — 23 lulus, 0 gagal (verifikasi migrasi)

## Struktur

```
src/
  config.js       # .env + default
  db.js           # driver SQLite (better-sqlite3 bila ada, fallback node:sqlite)
  schema.sql      # skema (saldo_murmer/saldo_hype, tokens, models, logs, orders)
  auth.js         # sesi, guardForm (honeypot+rate-limit), flash cookie
  billing.js      # daftar model, perhitungan biaya, penarikan saldo per kategori
  upstream.js     # pemilihan kanal + penerusan request (white-label)
  relay.js        # /v1/chat/completions, /v1/models, SSE, usage billing
  wangpay.js      # adapter pembayaran QRIS (dry-run bila belum diisi kredensial)
  routes-web.js   # halaman pembeli
  routes-admin.js # admin
  routes-internal.js # API bot (X-Internal-Key)
  routes-relay.js # endpoint relay + error handler OpenAI-style
  server.js       # perakitan aplikasi
scripts/
  lib/old.js      # akses read-only sistem lama (rahasia dimask)
  survey-old.js   # survei on-server
  migrate.js      # dry-run / --apply
  verify.js       # verifikasi pasca-migrasi
test/
  mock-upstream.js  # upstream tiruan (SSE, tool_calls, MOCK_HYPE_DOWN)
  fixture-lama.js   # sistem lama palsu untuk uji
  run-tests.js      # suite E2E
```

## Catatan

- White-label ketat: permukaan publik hanya menyebut *murmer*, *hype*, nama `wh-*`.
  Error upstream diterjemahkan ke pesan generik berbahasa Indonesia (`502/503 server_error`).
- **Turnstile wajib di produksi**: dengan `NODE_ENV=production` aplikasi menolak
  start bila `TURNSTILE_SECRET_KEY` kosong. Di luar produksi (uji) dipakai
  honeypot + rate-limit login (8 gagal / 15 menit / IP — hanya percobaan GAGAL
  yang dihitung, sukses mereset).
- **WangPay**: `WANGPAY_DRY_RUN` default **mati** (`0`) — isi `1` hanya untuk uji
  lokal (QRIS dummy). Path API mengikuti kontrak Aruna (`/pay/admin/orders/create`,
  status via `/pay/admin/orders/<ref>`); verifikasi akhir saat dokumentasi
  `server.mjs` WangPay tersedia. Kredit memakai **nominal bersih** — kode unik
  1–99 dari WangPay tidak pernah dikredit.
- **Top up**: order dibuat via POST (refresh halaman tidak menggandakan order);
  poller latar (45 dtk) melunasi order walau tab ditutup; QR kedaluwarsa 30 menit.
- **Relay**: estimasi biaya (max_tokens disuntik 4096, batas 32768) dihitung
  sebelum request — saldo tidak mampu = ditolak dengan menyebut kategori;
  kanal upstream otomatis failover (urut prioritas) bila mati/error jaringan;
  stream selalu menyertakan `usage` asli.
- **Akun layanan** (`SERVICE_ACCOUNTS`, default `wang,wangpay,wangmin,bansos`)
  tidak dipotong saldo; **akun uji** (`nopal-gratis`, `pembeliuji`) kini BERBAYAR
  dengan saldo murmer awal `UJI_SALDO_MURMER` (default 5 jt) yang dicatat transparan
  saat migrasi.
- **Audit**: setiap perubahan saldo admin, pelunasan/kegagalan order, dan notice
  tercatat di tabel `audit_log` (siapa, kapan, berapa — diperiksa langsung dari DB).
- Rollback: arahkan nginx kembali ke sistem lama — sistem lama tidak disentuh
  selama masa transisi.
