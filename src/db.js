'use strict';
/**
 * Lapisan database SQLite.
 * Utama: node:sqlite (bawaan Node >= 22.5, tanpa native module).
 * Cadangan: better-sqlite3 bila terpasang.
 */
const fs = require('fs');
const path = require('path');

let impl = null;
try {
  const { DatabaseSync } = require('node:sqlite');
  impl = (file) => new DatabaseSync(file);
  impl.kind = 'node:sqlite';
} catch (e) {
  try {
    const Database = require('better-sqlite3');
    impl = (file) => new Database(file);
    impl.kind = 'better-sqlite3';
  } catch (e2) {
    throw new Error('Tidak ada driver SQLite. Butuh Node >= 22.5 (node:sqlite) atau better-sqlite3.');
  }
}

class DB {
  constructor(file) {
    this.file = file;
    if (file !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    }
    this.raw = impl(file);
    this.raw.exec('PRAGMA journal_mode=WAL;');
    this.raw.exec('PRAGMA foreign_keys=ON;');
    this.raw.exec('PRAGMA busy_timeout=5000;');
    this._stmts = new Map();
    this._txDepth = 0;
    this._txSeq = 0;
  }

  _stmt(sql) {
    let s = this._stmts.get(sql);
    if (!s) { s = this.raw.prepare(sql); this._stmts.set(sql, s); }
    return s;
  }

  exec(sql) { this.raw.exec(sql); }

  run(sql, ...params) {
    const r = this._stmt(sql).run(...params);
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  get(sql, ...params) { return this._stmt(sql).get(...params); }

  all(sql, ...params) { return this._stmt(sql).all(...params); }

  /** jalankan fn dalam transaksi — sadar nesting (SAVEPOINT bila sudah di dalam tx) */
  tx(fn) {
    if (this._txDepth > 0) {
      const sp = 'sp_' + (++this._txSeq);
      this.raw.exec('SAVEPOINT ' + sp);
      this._txDepth++;
      try {
        const r = fn();
        this.raw.exec('RELEASE ' + sp);
        return r;
      } catch (e) {
        try { this.raw.exec('ROLLBACK TO ' + sp); this.raw.exec('RELEASE ' + sp); } catch (_) {}
        throw e;
      } finally {
        this._txDepth--;
      }
    }
    this.raw.exec('BEGIN');
    this._txDepth = 1;
    try {
      const r = fn();
      this.raw.exec('COMMIT');
      return r;
    } catch (e) {
      try { this.raw.exec('ROLLBACK'); } catch (_) {}
      throw e;
    } finally {
      this._txDepth = 0;
    }
  }

  /** transaksi manual (untuk blok kode besar seperti migrasi) */
  txBegin() { this.raw.exec('BEGIN'); this._txDepth = 1; }
  txCommit() { this.raw.exec('COMMIT'); this._txDepth = 0; }
  txRollback() { try { this.raw.exec('ROLLBACK'); } catch (_) {} this._txDepth = 0; }

  close() {
    try { this.raw.close(); } catch (_) {}
  }
}

function open(file) { return new DB(file); }

module.exports = { open, DB, kind: impl && impl.kind };
