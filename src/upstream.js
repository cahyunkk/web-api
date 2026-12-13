'use strict';
/**
 * Kanal upstream: pemilihan + penerusan request (stream & non-stream).
 * Nama penyedia TIDAK PERNAH muncul di respons publik (white-label mutlak).
 */
// VPS ini dikenal rawan hang pada koneksi IPv6 ke upstream (Cloudflare) —
// paksa resolusi IPv4 dulu sebelum fetch dipakai.
try { require('dns').setDefaultResultOrder('ipv4first'); } catch (_) {}
const cfg = require('./config');
const { publicError } = require('./util');

/** normalisasi base URL -> path chat/completions */
function chatUrl(baseUrl) {
  const b = baseUrl.replace(/\/+$/, '');
  if (b.endsWith('/v1')) return b + '/chat/completions';
  return b + '/v1/chat/completions';
}

/**
 * Daftar kanal aktif yang melayani model, terurut untuk FAILOVER:
 * prioritas tertinggi dulu; sesama prioritas diacak (beban tetap terbagi).
 * @returns {Array} kandidat kanal (kosong bila tak ada)
 */
function daftarKanal(db, modelName) {
  const kanals = db.all(
    `SELECT * FROM channels WHERE status = 'active' ORDER BY priority DESC, id ASC`
  );
  const cocok = [];
  for (const k of kanals) {
    let models = [];
    try { models = JSON.parse(k.models || '[]'); } catch (_) {}
    if (models.includes(modelName)) cocok.push(k);
  }
  // kelompokkan per prioritas, acak dalam kelompok
  const hasil = [];
  let i = 0;
  while (i < cocok.length) {
    let j = i;
    while (j < cocok.length && cocok[j].priority === cocok[i].priority) j++;
    const grup = cocok.slice(i, j);
    for (let x = grup.length - 1; x > 0; x--) {
      const y = Math.floor(Math.random() * (x + 1));
      [grup[x], grup[y]] = [grup[y], grup[x]];
    }
    hasil.push(...grup);
    i = j;
  }
  return hasil;
}

/** pilih satu kanal (kompatibilitas lama) */
function pilihKanal(db, modelName) {
  const list = daftarKanal(db, modelName);
  return list.length ? list[0] : null;
}

function mappingUntuk(kanal, modelName) {
  try {
    const m = JSON.parse(kanal.model_mapping || '{}');
    return m[modelName] || modelName;
  } catch (_) { return modelName; }
}

/** header upstream (key tidak pernah keluar dari server) */
function headerUpstream(kanal) {
  const h = { 'content-type': 'application/json' };
  if (kanal.api_key) h.authorization = `Bearer ${kanal.api_key}`;
  try {
    const extra = JSON.parse(kanal.other_headers || '{}');
    Object.assign(h, extra);
  } catch (_) {}
  return h;
}

/**
 * Teruskan request ke upstream DENGAN FAILOVER: kanal prioritas tinggi dicoba
 * lebih dulu; gagal jaringan/5xx/429 -> pindah kanal berikutnya. 4xx = request
 * bermasalah, langsung lempar (tak dicoba ulang ke kanal lain).
 * @param {object} opts { db, model, body, stream }
 * @returns {Promise<{status:number, json?:object, upstream?:Response}>}
 */
async function teruskan(db, { model, body, stream }) {
  const kandidat = daftarKanal(db, model.name);
  if (!kandidat.length) {
    throw publicError(`Model ${model.name} sedang tidak tersedia. Coba lagi nanti.`);
  }
  const payloadDasar = { ...body };
  if (stream) {
    // minta usage di akhir stream — billing memakai token asli, bukan tebakan
    payloadDasar.stream_options = { ...(body.stream_options || {}), include_usage: true };
  }
  let galatTerakhir = null;
  for (const kanal of kandidat) {
    try {
      return await cobaKanal(kanal, model, payloadDasar, stream);
    } catch (e) {
      galatTerakhir = e;
      if (!e.retryable) throw e;
      console.error(`[upstream] kanal ${kanal.name || kanal.id} gagal, mencoba kanal berikutnya...`);
    }
  }
  throw galatTerakhir
    || publicError(`Model ${model.name} sedang mengalami gangguan. Coba lagi nanti.`);
}

async function cobaKanal(kanal, model, payloadDasar, stream) {
  const payload = { ...payloadDasar, model: mappingUntuk(kanal, model.name) };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), cfg.upstreamTimeoutMs);
  let res;
  try {
    res = await fetch(chatUrl(kanal.base_url), {
      method: 'POST',
      headers: headerUpstream(kanal),
      body: JSON.stringify(payload),
      signal: ac.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    // pesan generik tanpa identitas penyedia; jaringan gagal = bisa dicoba ulang
    const err = publicError(`Model ${model.name} sedang mengalami gangguan. Coba lagi nanti.`);
    err.status = 502;
    err.retryable = true;
    throw err;
  }
  // timeout hanya membatasi waktu s/d header; stream panjang TIDAK dipotong
  clearTimeout(timer);

  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 500); } catch (_) {}
    console.error(`[upstream] ${model.name} -> HTTP ${res.status}:`, detail);
    // white-label: jangan teruskan detail mentah upstream
    const err = publicError(
      res.status === 429
        ? `Model ${model.name} sedang padat permintaan. Coba lagi sebentar.`
        : `Model ${model.name} mengembalikan gangguan. Coba lagi nanti.`
    );
    err.upstreamStatus = res.status;
    err.status = res.status === 429 ? 503 : 502; // gangguan penyedia = server_error, bukan kesalahan klien
    err.retryable = res.status === 429 || res.status >= 500;
    throw err;
  }

  if (!stream) {
    const json = await res.json();
    return { status: res.status, json, kanal };
  }
  return { status: res.status, upstream: res, kanal, timer };
}

module.exports = { pilihKanal, daftarKanal, teruskan, chatUrl, mappingUntuk };
