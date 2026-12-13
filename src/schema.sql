-- Skema WANGHOST (sistem baru). Saldo disimpan dalam UNIT (kurs lama: Rp1 = 31,25 unit).

CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  username        TEXT NOT NULL UNIQUE,
  email           TEXT NOT NULL DEFAULT '',
  password_hash   TEXT NOT NULL,            -- bcrypt dari sistem lama (dipertahankan)
  role            TEXT NOT NULL DEFAULT 'buyer',   -- buyer | admin
  status          TEXT NOT NULL DEFAULT 'active',  -- active | disabled
  created_at      INTEGER NOT NULL DEFAULT 0,
  display_name    TEXT NOT NULL DEFAULT '',
  -- saldo dua kategori, terpisah mutlak (unit)
  saldo_murmer    INTEGER NOT NULL DEFAULT 0,
  saldo_hype      INTEGER NOT NULL DEFAULT 0,
  saldo_referral  INTEGER NOT NULL DEFAULT 0,
  -- referral
  inviter_id      INTEGER NOT NULL DEFAULT 0,
  aff_code        TEXT NOT NULL DEFAULT '',
  -- akun khusus dipertahankan dari sistem lama
  is_special      INTEGER NOT NULL DEFAULT 0,   -- 1 = akun khusus (layanan/uji). YANG BEBAS SALDO hanya
                                                -- akun layanan (lihat config.serviceAccounts) — uji/gratis tetap dipotong
  special_note    TEXT NOT NULL DEFAULT '',     -- keterangan: wangpay, bansos, nopal-gratis, dsb.
  group_name      TEXT NOT NULL DEFAULT 'default', -- grup (mis. coa-nopal untuk model khusus)
  -- kategori diskon khusus (mis. seller diskon 35%) : 1.0 = normal
  diskon_murmer   REAL NOT NULL DEFAULT 1.0,
  diskon_hype     REAL NOT NULL DEFAULT 1.0,
  wa_bind         TEXT NOT NULL DEFAULT '',     -- nomor WA terikat (untuk bot)
  last_login_at   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tokens (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL,
  name            TEXT NOT NULL DEFAULT '',
  token           TEXT NOT NULL UNIQUE,         -- key API yang dipakai pembeli (dipertahankan dari lama)
  kind            TEXT NOT NULL DEFAULT 'umum', -- pendamping | umum | legacy
  scope           TEXT NOT NULL DEFAULT 'dua',  -- dua | murmer  (legacy = murmer saja, kedaluwarsa)
  model_limits    TEXT NOT NULL DEFAULT '',     -- JSON array model yang diizinkan; '' = semua dalam scope
  quota_cap       INTEGER NOT NULL DEFAULT 0,   -- plafon pemakaian (0 = tanpa batas) mis. paket UNLI
  quota_used      INTEGER NOT NULL DEFAULT 0,
  expires_at      INTEGER NOT NULL DEFAULT 0,   -- 0 = tidak pernah kedaluwarsa
  created_at      INTEGER NOT NULL DEFAULT 0,
  last_used_at    INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'active' -- active | disabled
);

CREATE TABLE IF NOT EXISTS channels (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL DEFAULT '',     -- label internal (tidak tampil publik)
  base_url        TEXT NOT NULL,
  api_key         TEXT NOT NULL,                -- key upstream (tidak pernah dicetak ke chat/laporan)
  models          TEXT NOT NULL DEFAULT '[]',   -- JSON array nama model wh-* yang dilayani kanal ini
  model_mapping   TEXT NOT NULL DEFAULT '{}',   -- JSON: {"wh-nut-x":"nama-upstream"}
  category        TEXT NOT NULL DEFAULT 'murmer', -- murmer | hype | dua
  other_headers   TEXT NOT NULL DEFAULT '{}',    -- JSON header tambahan (opsional)
  priority        INTEGER NOT NULL DEFAULT 0,
  weight          INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'active',
  created_at      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS models (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL UNIQUE,        -- wh-* (satu-satunya nama yang tampil publik)
  category          TEXT NOT NULL,               -- murmer | hype
  billing           TEXT NOT NULL DEFAULT 'token', -- token | flat (per request) | gambar (flat)
  price_ratio       REAL NOT NULL DEFAULT 0,     -- rasio harga (dari DB panel)
  completion_ratio  REAL NOT NULL DEFAULT 1,
  cache_ratio       REAL NOT NULL DEFAULT 1,     -- rasio token cache (CacheRatio panel)
  price_flat        INTEGER NOT NULL DEFAULT 0,  -- harga flat per request, dalam UNIT
  enabled           INTEGER NOT NULL DEFAULT 1,
  is_public         INTEGER NOT NULL DEFAULT 1,  -- 0 = khusus (mis. grup coa-nopal), tidak tampil di katalog publik
  allowed_groups    TEXT NOT NULL DEFAULT '',    -- '' = semua grup; selain itu: JSON array grup yang boleh (coa-nopal)
  sort_order        INTEGER NOT NULL DEFAULT 0,
  note              TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS topup_orders (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id        TEXT NOT NULL UNIQUE,          -- id order internal
  user_id         INTEGER NOT NULL,
  category        TEXT NOT NULL,                 -- murmer | hype
  nominal_units   INTEGER NOT NULL,              -- yang dikredit ke saldo (tanpa kode unik)
  nominal_rupiah  INTEGER NOT NULL,
  kode_unik       INTEGER NOT NULL DEFAULT 0,    -- 1-99, dibayar pembeli, TIDAK dikredit
  total_bayar     INTEGER NOT NULL DEFAULT 0,    -- nominal + kode unik
  status          TEXT NOT NULL DEFAULT 'pending', -- pending | menunggu_konfirmasi | lunas | gagal | kedaluwarsa
  qris_ref        TEXT NOT NULL DEFAULT '',      -- referensi order di WangPay
  paid_at         INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL DEFAULT 0,
  referral_granted INTEGER NOT NULL DEFAULT 0    -- rebate referral yang sudah masuk (unit)
);

CREATE TABLE IF NOT EXISTS usage_logs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL,
  token_id        INTEGER NOT NULL DEFAULT 0,
  model           TEXT NOT NULL,
  category        TEXT NOT NULL,
  prompt_tokens   INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cost_units      INTEGER NOT NULL DEFAULT 0,
  balance_after   INTEGER NOT NULL DEFAULT 0,    -- saldo kategori SETELAH potong
  is_stream       INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'ok',    -- ok | error | tolak
  message         TEXT NOT NULL DEFAULT '',
  request_id      TEXT NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS redemptions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  code            TEXT NOT NULL UNIQUE,
  value_units     INTEGER NOT NULL DEFAULT 0,
  category        TEXT NOT NULL DEFAULT 'murmer', -- kategori tujuan saat dipakai
  status          TEXT NOT NULL DEFAULT 'unused',  -- unused | used
  used_by         INTEGER NOT NULL DEFAULT 0,
  used_at         INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL DEFAULT 0,
  source          TEXT NOT NULL DEFAULT ''         -- asal migrasi
);

CREATE TABLE IF NOT EXISTS notices (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  body            TEXT NOT NULL DEFAULT '',
  active          INTEGER NOT NULL DEFAULT 1,
  updated_at      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  sid             TEXT PRIMARY KEY,
  user_id         INTEGER NOT NULL,
  created_at      INTEGER NOT NULL DEFAULT 0,
  expires_at      INTEGER NOT NULL DEFAULT 0,
  ip              TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS settings (
  key             TEXT PRIMARY KEY,
  value           TEXT NOT NULL DEFAULT ''
);

-- indeks
CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_logs_user ON usage_logs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_user ON topup_orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_users_aff ON users(aff_code);
CREATE INDEX IF NOT EXISTS idx_users_inviter ON users(inviter_id);
-- anti akun kembar: Wang == wang (SQLite UNIQUE biasa peka-huruf)
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username_ci ON users(lower(username));
-- satu nomor WA = satu akun (bagian kosong dikecualikan)
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_wa_bind ON users(wa_bind) WHERE wa_bind != '';

-- jejak audit perubahan penting (saldo admin, order lunas, notice)
CREATE TABLE IF NOT EXISTS audit_log (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  at              INTEGER NOT NULL DEFAULT 0,
  actor           TEXT NOT NULL DEFAULT '',     -- username pelaku
  action          TEXT NOT NULL,                -- saldo.tambah | saldo.kurang | order.lunas | notice.set ...
  detail          TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
