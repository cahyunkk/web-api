'use strict';
/**
 * Pembaca data SISTEMA LAMA (hanya-baca, tidak pernah menulis/menghapus).
 * Sumber:
 *   1. /opt/api-store/one-api.db   — panel new-api (users, tokens, options, channels, logs, ...)
 *   2. /opt/duasaldo/data.json     — data token pembeli (RAHASIA: tidak pernah dicetak)
 *   3. /opt/duasaldo/kategori.json — peta kategori model (murmer/hype)
 *
 * ATURAN: fungsi di sini TIDAK PERNAH mencetak nilai token/key/password hash
 * ke stdout. Field rahasia disamarkan lewat mask().
 */
const fs = require('fs');
const path = require('path');

const { DatabaseSync } = require('node:sqlite');

const DEFAULT = {
  panelDb: process.env.OLD_PANEL_DB || '/opt/api-store/one-api.db',
  dataJson: process.env.OLD_DATA_JSON || '/opt/duasaldo/data.json',
  kategoriJson: process.env.OLD_KATEGORI_JSON || '/opt/duasaldo/kategori.json',
};

/** samarkan nilai rahasia: simpan 4 karakter pertama saja */
function mask(v) {
  if (v === null || v === undefined || v === '') return '';
  const s = String(v);
  if (s.length <= 8) return '***';
  return s.slice(0, 4) + '***(' + s.length + ')';
}

function openPanelDb(file) {
  if (!fs.existsSync(file)) throw new Error('DB panel tidak ditemukan: ' + file);
  const db = new DatabaseSync(file, { readOnly: true });
  return db;
}

function panelTables(db) {
  const rows = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all();
  return rows.map((r) => r.name);
}

function panelCount(db, table) {
  try { return db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c; }
  catch (_) { return null; }
}

function panelColumns(db, table) {
  try { return db.prepare(`PRAGMA table_info("${table}")`).all().map((r) => r.name); }
  catch (_) { return []; }
}

/** aman: hanya ambil kolom yang ada */
function safeAll(db, table, cols) {
  const have = panelColumns(db, table);
  const use = cols.filter((c) => have.includes(c));
  if (!use.length) return [];
  try { return db.prepare(`SELECT ${use.map((c) => `"${c}"`).join(', ')} FROM "${table}"`).all(); }
  catch (_) { return []; }
}

function loadJson(file) {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Deteksi struktur data.json tanpa membocorkan nilai.
 * Kembalikan ringkasan: tipe, jumlah entri, daftar field per entri (nama saja),
 * serta jumlah token (tanpa nilai).
 */
function describeDataJson(data) {
  if (data === null || data === undefined) return { exists: false };
  const out = { exists: true, tipe: Array.isArray(data) ? 'array' : typeof data };
  if (Array.isArray(data)) {
    out.jumlah = data.length;
    out.field = data.length ? Object.keys(data[0] || {}) : [];
    out.contoh_field_types = data.length ? Object.fromEntries(
      Object.entries(data[0] || {}).map(([k, v]) => [k, Array.isArray(v) ? 'array' : typeof v])
    ) : {};
  } else if (typeof data === 'object') {
    const keys = Object.keys(data);
    out.jumlah_top_level = keys.length;
    out.top_level_keys = keys.slice(0, 30);
    // nilai pertama yang objek/array -> deskripsikan
    const first = data[keys[0]];
    if (Array.isArray(first)) {
      out.struktur = 'object-of-arrays';
      out.jumlah = first.length;
      out.field = first.length ? Object.keys(first[0] || {}) : [];
    } else if (first && typeof first === 'object') {
      out.struktur = 'object-of-objects';
      out.jumlah = keys.length;
      out.field = Object.keys(first || {});
      out.sample_keys = keys.slice(0, 10); // username boleh (bukan rahasia)
    } else {
      out.struktur = 'flat';
      out.jumlah = keys.length;
    }
  }
  return out;
}

/**
 * Ekstrak entri token pembeli dari data.json ( nilai token TIDAK dikembalikan
 * kecuali lewat kolom `_tokenValue` yang HANYA boleh dipakai oleh migrate.js
 * untuk disimpan ke DB baru — dilarang dicetak ).
 * Bentuk yang didukung:
 *   A) array entri: [{username, token, saldo_murmer, saldo_hype, ...}]
 *   B) object map : { username: {token, ...} }
 *   C) {users:[...]} / {tokens:[...]} / {data:[...]}
 */
function extractEntries(data) {
  if (data === null || data === undefined) return [];
  let arr = null;
  let keyStyle = 'array'; // 'array' | 'map'

  if (Array.isArray(data)) arr = data;
  else if (typeof data === 'object') {
    for (const k of ['users', 'tokens', 'data', 'pembeli', 'list', 'entries']) {
      if (Array.isArray(data[k])) { arr = data[k]; break; }
    }
    if (!arr) {
      // object map username -> entri
      arr = Object.entries(data).map(([k, v]) => (v && typeof v === 'object' ? { username: k, ...v } : null)).filter(Boolean);
      keyStyle = 'map';
    }
  }
  if (!arr) return [];

  const out = [];
  for (const raw of arr) {
    if (!raw || typeof raw !== 'object') continue;
    const e = { ...raw };
    // normalisasi nama field umum
    e._username = e.username || e.user || e.name || e.username_ || e.uname || (keyStyle === 'map' ? raw.username : '') || '';
    e._tokenValue = e.token || e.token_key || e.api_key || e.key || e.tokenKey || '';
    e._murmer = firstNumber(e, ['saldo_murmer', 'murmer', 'saldoMurmer', 'balance_murmer', 'saldo_m', 'murmer_balance']);
    e._hype = firstNumber(e, ['saldo_hype', 'hype', 'saldoHype', 'balance_hype', 'saldo_h', 'hype_balance']);
    out.push(e);
  }
  return out;
}

function firstNumber(obj, names) {
  for (const n of names) {
    if (obj[n] !== undefined && obj[n] !== null && obj[n] !== '') {
      const v = Number(obj[n]);
      if (Number.isFinite(v)) return v;
    }
  }
  return null;
}

/**
 * Peta kategori: dukung {murmer:[...], hype:[...]} ATAU {model:'murmer'} ATAU [{name,category}].
 */
function extractKategori(kj) {
  const map = new Map(); // model -> 'murmer'|'hype'
  if (!kj) return map;
  if (Array.isArray(kj)) {
    for (const e of kj) {
      const n = e.name || e.model || e.id;
      const c = (e.category || e.kategori || e.type || '').toLowerCase();
      if (n && (c === 'murmer' || c === 'hype')) map.set(n, c);
    }
    return map;
  }
  if (typeof kj === 'object') {
    // bentuk A: {murmer:[], hype:[]}
    if (Array.isArray(kj.murmer) || Array.isArray(kj.hype)) {
      for (const m of kj.murmer || []) map.set(String(m), 'murmer');
      for (const m of kj.hype || []) map.set(String(m), 'hype');
      return map;
    }
    // bentuk B: {model: 'murmer'}
    for (const [k, v] of Object.entries(kj)) {
      const c = String(v).toLowerCase();
      if (c === 'murmer' || c === 'hype') map.set(k, c);
    }
  }
  return map;
}

module.exports = {
  DEFAULT, mask, openPanelDb, panelTables, panelCount, panelColumns,
  safeAll, loadJson, describeDataJson, extractEntries, extractKategori,
};
