'use strict';
const cfg = require('./config');
const { randomHex, sha256, now } = require('./util');

// --- rate limit sederhana in-memory ---
const attempts = new Map(); // key -> [timestamps]
function rateLimit(key, max, windowSec) {
  const t = now();
  let arr = attempts.get(key) || [];
  arr = arr.filter((x) => t - x < windowSec);
  if (arr.length >= max) return false;
  arr.push(t);
  attempts.set(key, arr);
  return true;
}
/** cek saja (tanpa mencatat) — dipakai login supaya percobaan SUKSES tidak dihitung */
function rateLimitCek(key, max, windowSec) {
  const t = now();
  const arr = (attempts.get(key) || []).filter((x) => t - x < windowSec);
  attempts.set(key, arr);
  return arr.length < max;
}
/** catat satu percobaan GAGAL */
function rateLimitCatat(key) {
  const arr = attempts.get(key) || [];
  arr.push(now());
  attempts.set(key, arr);
}
/** hapus jejak (login berhasil -> IP/NAT bersama tidak terkunci) */
function rateLimitReset(key) {
  attempts.delete(key);
}
/** kunci rate-limit berbasis IP request */
function kunciIp(req, key) {
  const ip = req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  return `${key}:${ip}`;
}

// --- Turnstile (Cloudflare) ---
async function verifyTurnstile(token, ip) {
  if (!cfg.turnstileSecretKey) return true; // tidak dikonfigurasi -> proteksi setara yang aktif
  if (!token) return false;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: cfg.turnstileSecretKey, response: token, remoteip: ip || '' }),
    });
    const data = await res.json();
    return data.success === true;
  } catch (e) {
    console.error('[auth] turnstile verify gagal:', e.message);
    return false;
  }
}

// --- sesi ---
function createSession(db, userId, ip) {
  const sid = randomHex(32);
  const exp = now() + 30 * 24 * 3600;
  db.run('INSERT INTO sessions (sid, user_id, created_at, expires_at, ip) VALUES (?,?,?,?,?)',
    sid, userId, now(), exp, ip || '');
  return { sid, expires: exp };
}

function getSession(db, sid) {
  if (!sid) return null;
  const row = db.get('SELECT * FROM sessions WHERE sid = ?', sid);
  if (!row) return null;
  if (row.expires_at && row.expires_at < now()) {
    db.run('DELETE FROM sessions WHERE sid = ?', sid);
    return null;
  }
  return row;
}

function destroySession(db, sid) {
  if (sid) db.run('DELETE FROM sessions WHERE sid = ?', sid);
}

function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie;
  if (!h) return out;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** Middleware: lampirkan req.user bila sesi valid */
function sessionMiddleware(db) {
  return (req, res, next) => {
    const cookies = parseCookies(req);
    req.cookies = cookies;
    const row = getSession(db, cookies.sid);
    if (row) {
      const user = db.get('SELECT * FROM users WHERE id = ?', row.user_id);
      if (user && user.status === 'active') {
        req.user = user;
        req.sid = cookies.sid;
      } else {
        destroySession(db, cookies.sid);
      }
    }
    next();
  };
}

function setSessionCookie(res, sid, expiresAt) {
  const secure = res.req && res.req.headers['x-forwarded-proto'] === 'https';
  res.append('Set-Cookie',
    `sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${expiresAt - now()}${secure ? '; Secure' : ''}`);
}

function clearSessionCookie(res) {
  res.append('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

function requireLogin(req, res, next) {
  if (!req.user) {
    // browser (Accept: text/html) -> redirect ke halaman masuk;
    // klien API (Accept: application/json) -> 401 JSON.
    const accept = String(req.headers.accept || '');
    const wantsJson = req.path.startsWith('/api/')
      || req.headers['x-requested-with']
      || (accept.includes('application/json') && !accept.includes('text/html'));
    if (wantsJson) {
      return res.status(401).json({ error: 'Silakan masuk terlebih dahulu.' });
    }
    return res.redirect('/masuk?next=' + encodeURIComponent(req.originalUrl));
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Akses ditolak.' });
  }
  next();
}

/**
 * Proteksi form: honeypot + rate-limit.
 * - hit:true (default) mencatat SETIAP percobaan (daftar: anti mass-register).
 * - hit:false hanya MENCEK — pencatatan dilakukan route setelah gagal
 *   (login: percobaan sukses tidak menghitung; lihat catatGagalLogin).
 */
function guardForm(req, { key, max = 8, windowSec = 900, hit = true }) {
  const k = kunciIp(req, key);
  if (req.body && req.body.website && String(req.body.website).trim() !== '') {
    return { ok: false, reason: 'Permintaan ditolak.' };
  }
  if (hit) {
    if (!rateLimit(k, max, windowSec)) {
      return { ok: false, reason: 'Terlalu banyak percobaan. Coba lagi beberapa menit.' };
    }
  } else if (!rateLimitCek(k, max, windowSec)) {
    return { ok: false, reason: 'Terlalu banyak percobaan. Coba lagi beberapa menit.' };
  }
  return { ok: true, key: k };
}
/** catat satu login/daftar GAGAL */
function catatGagal(req, key) {
  rateLimitCatat(kunciIp(req, key));
}
/** panggil saat login/daftar berhasil -> reset hitungan IP tsb */
function resetGagal(req, key) {
  rateLimitReset(kunciIp(req, key));
}

// --- flash (pesan sekali-tampil setelah redirect; disimpan di cookie) ---
// catatan lama: req.sessionFlash hilang saat redirect — flash tidak pernah tampil
const FLASH_COOKIE = 'wh_flash';
function setFlash(req, kind, msg) {
  const res = req && req.res;
  if (!res || res.headersSent) return;
  res.cookie(FLASH_COOKIE, encodeURIComponent(`${kind}\n${msg}`), {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: 5 * 60 * 1000,
  });
}
function getFlash(req) {
  const res = req && req.res;
  const raw = req.cookies && req.cookies[FLASH_COOKIE];
  if (!raw) return null;
  if (res && !res.headersSent) res.clearCookie(FLASH_COOKIE, { path: '/' });
  try {
    const s = decodeURIComponent(raw);
    const i = s.indexOf('\n');
    if (i < 0) return null;
    return { kind: s.slice(0, i), msg: s.slice(i + 1) };
  } catch (_) {
    return null;
  }
}

module.exports = {
  verifyTurnstile, createSession, getSession, destroySession,
  sessionMiddleware, setSessionCookie, clearSessionCookie,
  requireLogin, requireAdmin, guardForm, rateLimit,
  catatGagal, resetGagal,
  setFlash, getFlash,
};
