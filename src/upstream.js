'use strict';
/**
 * Kanal upstream: pemilihan + penerusan request (stream & non-stream).
 * Nama penyedia TIDAK PERNAH muncul di respons publik (white-label mutlak).
 */
const cfg = require('./config');
const { publicError } = require('./util');

/** normalisasi base URL -> path chat/completions */
function chatUrl(baseUrl) {
  const b = baseUrl.replace(/\/+$/, '');
  if (b.endsWith('/v1')) return b + '/chat/completions';
  return b + '/v1/chat/completions';
}

/** pilih kanal aktif yang melayani model (prioritas lalu bobot acak) */
function pilihKanal(db, modelName) {
  const kanals = db.all(
    `SELECT * FROM channels WHERE status = 'active' ORDER BY priority DESC, id ASC`
  );
  const cocok = [];
  for (const k of kanals) {
    let models = [];
    try { models = JSON.parse(k.models || '[]'); } catch (_) {}
    if (models.includes(modelName)) cocok.push(k);
  }
  if (!cocok.length) return null;
  // bobot: kumpulkan prioritas tertinggi dulu
  const top = cocok.filter((c) => c.priority === cocok[0].priority);
  const totalWeight = top.reduce((s, c) => s + (c.weight || 1), 0);
  let r = Math.random() * (totalWeight || 1);
  for (const c of top) {
    r -= (c.weight || 1);
    if (r <= 0) return c;
  }
  return top[top.length - 1];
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
 * Teruskan request ke upstream.
 * @param {object} opts { db, model, body, stream }
 * @returns {Promise<{status:number, json?:object, upstream?:Response}>}
 */
async function teruskan(db, { model, body, stream }) {
  const kanal = pilihKanal(db, model.name);
  if (!kanal) {
    throw publicError(`Model ${model.name} sedang tidak tersedia. Coba lagi nanti.`);
  }
  const namaUpstream = mappingUntuk(kanal, model.name);
  const payload = { ...body, model: namaUpstream };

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
    // pesan generik tanpa identitas penyedia
    throw publicError(`Model ${model.name} sedang mengalami gangguan. Coba lagi nanti.`);
  }

  if (!res.ok) {
    clearTimeout(timer);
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
    throw err;
  }

  if (!stream) {
    clearTimeout(timer);
    const json = await res.json();
    return { status: res.status, json, kanal };
  }
  return { status: res.status, upstream: res, kanal, timer };
}

module.exports = { pilihKanal, teruskan, chatUrl, mappingUntuk };
