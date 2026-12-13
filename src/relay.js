'use strict';
/**
 * Relay API kompatibel OpenAI:
 *   GET  /v1/models
 *   POST /v1/chat/completions  (streaming SSE + tool_calls diteruskan apa adanya)
 * Billing memotong saldo KATEGORI model (murmer/hype), bukan saldo campuran.
 */
const crypto = require('crypto');
const billing = require('./billing');
const upstream = require('./upstream');
const { publicError, isPublicError } = require('./util');

function authToken(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  return req.query.key || req.body?._key || '';
}

/**
 * Cari token valid: aktif, belum kedaluwarsa, punya akses ke model kategori tsb.
 * scope 'murmer' (key panel lama) hanya boleh model murmer & sebelum tanggal transisi.
 */
function resolveToken(db, key) {
  if (!key) throw publicError('API key tidak valid.');
  const tok = db.get('SELECT * FROM tokens WHERE token = ?', key);
  if (!tok || tok.status !== 'active') throw publicError('API key tidak valid.');
  // -1 / 0 = tidak pernah kedaluwarsa (new-api memakai -1; sistem baru memakai 0)
  const exp = Number(tok.expires_at);
  if (exp > 0 && exp < Math.floor(Date.now() / 1000)) {
    throw publicError('API key kedaluwarsa. Gunakan token aktif Anda.');
  }
  const user = db.get('SELECT * FROM users WHERE id = ?', tok.user_id);
  if (!user || user.status !== 'active') throw publicError('Akun tidak aktif.');
  return { tok, user };
}

/** bolehkah token ini memakai model? scope + model_limits + plafon + grup */
function izinkanModel(tok, user, model) {
  if (tok.scope === 'murmer' && model.category !== 'murmer') {
    const e = publicError('Token ini hanya dapat dipakai untuk kategori murmer.');
    e.status = 403;
    throw e;
  }
  // model khusus grup (mis. coa-nopal)
  if (model.allowed_groups) {
    let groups = [];
    try { groups = JSON.parse(model.allowed_groups); } catch (_) {}
    const ug = (user && user.group_name) || 'default';
    if (Array.isArray(groups) && groups.length && !groups.includes(ug)) {
      const e = publicError('Model tidak tersedia untuk akun Anda.');
      e.status = 403;
      throw e;
    }
  }
  if (tok.model_limits) {
    let limits = [];
    try { limits = JSON.parse(tok.model_limits); } catch (_) {}
    if (Array.isArray(limits) && limits.length && !limits.includes(model.name)) {
      const e = publicError('Model tidak termasuk dalam paket token ini.');
      e.status = 403;
      throw e;
    }
  }
  if (tok.quota_cap > 0 && tok.quota_used >= tok.quota_cap) {
    const e = publicError('Plafon pemakaian token ini sudah habis.');
    e.status = 403;
    throw e;
  }
}

// ---------- GET /v1/models ----------
function handleModels(db, req, res) {
  const key = authToken(req);
  const { tok, user } = resolveToken(db, key);

  // token dengan model_limits dapat melihat model khusus (is_public=0) yang masuk daftarnya
  let models = billing.listModels(db, null, true, !tok.model_limits);
  if (tok.scope === 'murmer') models = models.filter((m) => m.category === 'murmer');
  if (tok.model_limits) {
    let limits = [];
    try { limits = JSON.parse(tok.model_limits); } catch (_) {}
    if (Array.isArray(limits) && limits.length) {
      models = models.filter((m) => limits.includes(m.name));
    }
  }
  // batasi model khusus grup (mis. coa-nopal) sesuai grup pengguna
  models = models.filter((m) => {
    if (!m.allowed_groups) return true;
    let groups = [];
    try { groups = JSON.parse(m.allowed_groups); } catch (_) {}
    const ug = (user && user.group_name) || 'default';
    return !Array.isArray(groups) || !groups.length || groups.includes(ug);
  });
  // akun khusus tanpa katalog publik: tetap batasi ke model yang tersedia
  const data = models.map((m) => ({
    id: m.name,
    object: 'model',
    created: 0,
    owned_by: 'wanghost',
  }));
  res.json({ object: 'list', data });
}

// ---------- estimasi token bila upstream tidak mengirim usage ----------
function estimasiToken(body) {
  const s = JSON.stringify(body.messages || []);
  return Math.max(1, Math.ceil(s.length / 4));
}

// ---------- parse usage dari respons non-stream ----------
function usageDariJson(json) {
  if (json && json.usage && typeof json.usage.prompt_tokens === 'number') {
    return {
      prompt: json.usage.prompt_tokens,
      completion: json.usage.completion_tokens || 0,
    };
  }
  return null;
}

// ---------- POST /v1/chat/completions ----------
async function handleChat(db, req, res) {
  const key = authToken(req);
  const { tok, user } = resolveToken(db, key);

  const body = req.body || {};
  const modelName = body.model;
  if (!modelName || typeof modelName !== 'string') {
    throw publicError('Field "model" wajib diisi.');
  }
  const model = billing.getModel(db, modelName);
  if (!model || !model.enabled) {
    throw publicError(`Model ${modelName} tidak tersedia.`);
  }
  izinkanModel(tok, user, model);

  const stream = body.stream === true;
  const requestId = crypto.randomBytes(8).toString('hex');
  const kategori = model.category;

  // tolak bila saldo kategori HABIS (saldo kategori lain tidak disentuh)
  const saldoAwal = billing.getSaldo(db, user.id, kategori);
  if (user.is_special !== 1 && saldoAwal <= 0) {
    billing.catatLog(db, {
      userId: user.id, tokenId: tok.id, model: modelName, category: kategori,
      promptTokens: 0, completionTokens: 0, costUnits: 0, balanceAfter: 0,
      isStream: stream, status: 'tolak', message: 'saldo habis', requestId,
    });
    throw publicError(
      kategori === 'murmer'
        ? 'Saldo murmer Anda habis. Silakan top up kategori murmer untuk melanjutkan.'
        : 'Saldo hype Anda habis. Silakan top up kategori hype untuk melanjutkan.'
    );
  }

  const hasil = await upstream.teruskan(db, { model, body, stream });
  db.run('UPDATE tokens SET last_used_at = ? WHERE id = ?', Math.floor(Date.now() / 1000), tok.id);

  if (!stream) {
    return selesaikanNonStream(db, { tok, user, model, requestId, body, hasil, res });
  }
  return selesaikanStream(db, { tok, user, model, requestId, body, hasil, res });
}

async function selesaikanNonStream(db, ctx) {
  const { tok, user, model, requestId, body, hasil, res } = ctx;
  const json = hasil.json;

  // hitung usage dari respons upstream
  let usage = usageDariJson(json);
  let estimasi = false;
  if (!usage) {
    usage = { prompt: estimasiToken(body), completion: 0 };
    estimasi = true;
  }

  // putuskan identitas model tetap wh-* (white-label)
  if (json && typeof json === 'object') json.model = model.name;

  const biaya = billing.computeCost(db, user, model, usage.prompt, usage.completion);
  let balanceAfter = billing.getSaldo(db, user.id, model.category);
  let status = 'ok';
  let message = estimasi ? 'usage diestimasi' : '';

  try {
    if (user.is_special !== 1 && biaya > 0) {
      const r = billing.potongSaldo(db, user.id, model.category, biaya);
      balanceAfter = r.saldoBaru;
    }
  } catch (e) {
    status = e.code === 'SALDO_HABIS' ? 'tolak' : 'error';
    message = e.message;
    billing.catatLog(db, {
      userId: user.id, tokenId: tok.id, model: model.name, category: model.category,
      promptTokens: usage.prompt, completionTokens: usage.completion,
      costUnits: 0, balanceAfter, isStream: false, status, message, requestId,
    });
    throw e;
  }

  // plafon token
  if (tok.quota_cap > 0) {
    db.run('UPDATE tokens SET quota_used = quota_used + ? WHERE id = ?', biaya, tok.id);
  }

  billing.catatLog(db, {
    userId: user.id, tokenId: tok.id, model: model.name, category: model.category,
    promptTokens: usage.prompt, completionTokens: usage.completion,
    costUnits: biaya, balanceAfter, isStream: false, status, message, requestId,
  });

  res.status(hasil.status).json(json);
}

async function selesaikanStream(db, ctx) {
  const { tok, user, model, requestId, body, hasil, res } = ctx;
  const { upstream: upRes, timer } = hasil;

  res.status(200);
  res.setHeader('content-type', 'text/event-stream; charset=utf-8');
  res.setHeader('cache-control', 'no-cache');
  res.setHeader('connection', 'keep-alive');
  res.setHeader('x-request-id', requestId);

  let usage = null;
  let teksTerakumulasi = '';
  let upstreamError = false;

  const decoder = new TextDecoder();
  let buffer = '';

  try {
    for await (const chunk of upRes.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx + 1);
        buffer = buffer.slice(idx + 1);
        const diproses = prosesBarisSse(line, {
          model, user, body,
          onUsage: (u) => { usage = u; },
          onTeks: (t) => { teksTerakumulasi += t; },
          onError: () => { upstreamError = true; },
        });
        if (diproses !== null) res.write(diproses);
      }
    }
    if (buffer) {
      const diproses = prosesBarisSse(buffer, {
        model, user, body,
        onUsage: (u) => { usage = u; },
        onTeks: (t) => { teksTerakumulasi += t; },
        onError: () => { upstreamError = true; },
      });
      if (diproses !== null) res.write(diproses);
    }
  } catch (e) {
    console.error('[relay] stream error:', e.message);
  } finally {
    clearTimeout(timer);
    try { res.end(); } catch (_) {}
  }

  // billing setelah stream selesai
  if (!usage) {
    usage = { prompt: estimasiToken(body), completion: Math.max(1, Math.ceil(teksTerakumulasi.length / 4)) };
  }
  const biaya = billing.computeCost(db, user, model, usage.prompt, usage.completion);
  let balanceAfter = billing.getSaldo(db, user.id, model.category);
  let status = upstreamError ? 'error' : 'ok';
  let message = '';

  try {
    if (user.is_special !== 1 && biaya > 0) {
      const r = billing.potongSaldo(db, user.id, model.category, biaya);
      balanceAfter = r.saldoBaru;
    }
    if (tok.quota_cap > 0) {
      db.run('UPDATE tokens SET quota_used = quota_used + ? WHERE id = ?', biaya, tok.id);
    }
  } catch (e) {
    status = 'tolak';
    message = e.message;
  }

  billing.catatLog(db, {
    userId: user.id, tokenId: tok.id, model: model.name, category: model.category,
    promptTokens: usage.prompt, completionTokens: usage.completion,
    costUnits: biaya, balanceAfter, isStream: true, status, message, requestId,
  });
}

/**
 * Proses satu baris SSE. Mengganti field model dengan nama wh-* (white-label),
 * menangkap usage, meneruskan tool_calls apa adanya.
 * @returns {string|null} baris yang akan diteruskan ke klien (null = buang)
 */
function prosesBarisSse(line, cb) {
  if (!line.trim()) return line;
  if (!line.startsWith('data:')) return line;
  const data = line.slice(5).trim();
  if (data === '[DONE]') return 'data: [DONE]\n\n';

  let obj;
  try { obj = JSON.parse(data); } catch (_) { return line; }

  if (obj.usage && typeof obj.usage.prompt_tokens === 'number') {
    cb.onUsage({ prompt: obj.usage.prompt_tokens, completion: obj.usage.completion_tokens || 0 });
  }
  if (obj.error) {
    cb.onError();
    // ganti pesan error upstream jadi generik (white-label)
    return 'data: ' + JSON.stringify({
      error: { message: 'Terjadi gangguan pada model. Coba lagi nanti.', type: 'server_error', code: null }
    }) + '\n\n';
  }
  // white-label: identitas model selalu wh-*
  if (obj.model) obj.model = cb.model.name;
  // tool_calls diteruskan apa adanya (tidak disentuh)
  return 'data: ' + JSON.stringify(obj) + '\n\n';
}

module.exports = { handleModels, handleChat, resolveToken, authToken };
