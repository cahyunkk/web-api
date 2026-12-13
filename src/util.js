'use strict';
const crypto = require('crypto');
const cfg = require('./config');

/** unit saldo -> tampilan Rupiah (bulatkan ke 2 desimal, buang nol) */
function unitsToRupiah(units) {
  const r = units / cfg.unitsPerRupiah;
  return Math.round(r * 100) / 100;
}

/** Rupiah -> unit saldo */
function rupiahToUnits(rupiah) {
  return Math.round(rupiah * cfg.unitsPerRupiah);
}

/** format Rupiah gaya Indonesia: 1000 -> "Rp1.000" */
function fmtRp(n) {
  const rounded = Math.round(n);
  const s = Math.abs(rounded).toLocaleString('id-ID');
  return (rounded < 0 ? '-Rp' : 'Rp') + s;
}

/** format unit -> Rupiah tampil */
function fmtUnits(units) {
  const r = unitsToRupiah(units);
  if (Number.isInteger(r)) return fmtRp(r);
  return 'Rp' + r.toLocaleString('id-ID', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function now() { return Math.floor(Date.now() / 1000); }

function randomHex(bytes) { return crypto.randomBytes(bytes).toString('hex'); }

/** token API acak gaya sk-... */
function newApiToken() {
  return 'sk-wh-' + crypto.randomBytes(24).toString('hex');
}

function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

/** kode unik QRIS 1-99 */
function uniqueCode() { return 1 + Math.floor(Math.random() * 99); }

/** aman: jangan pernah bocorkan nama upstream/penyedia di permukaan publik */
function publicError(message) {
  const err = new Error(message);
  err.public = true;
  return err;
}

function isPublicError(e) { return Boolean(e && e.public); }

module.exports = {
  unitsToRupiah, rupiahToUnits, fmtRp, fmtUnits,
  now, randomHex, newApiToken, sha256, uniqueCode,
  publicError, isPublicError,
};
