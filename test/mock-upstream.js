'use strict';
/**
 * Upstream mock kompatibel OpenAI untuk uji lokal:
 *   - POST /v1/chat/completions  (non-stream + stream SSE + tool_calls + usage)
 *   - model wh-gk-* bisa dipaksa error (simulasi saldo penyedia habis)
 *   - menghitung token secara deterministik dari panjang pesan
 */
const http = require('http');

function hitungToken(str) { return Math.max(1, Math.ceil(String(str).length / 4)); }

function buatMockUpstream(port) {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'not found' } }));
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed;
      try { parsed = JSON.parse(body); } catch (_) {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'bad json' } }));
      }
      const model = parsed.model || '';
      const messages = parsed.messages || [];
      const stream = parsed.stream === true;
      const auth = req.headers.authorization || '';

      // wajib ada Bearer key upstream (membuktikan key tidak bocor ke klien tapi dipakai ke upstream)
      if (!auth.startsWith('Bearer ') || auth.length < 10) {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'unauthorized' } }));
      }

      // simulasi hype error di upstream (saldo penyedia habis)
      if (model.startsWith('wh-gk-') && process.env.MOCK_HYPE_DOWN === '1') {
        res.writeHead(502, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'insufficient provider balance at upstream-provider-name' } }));
      }

      const lastMsg = messages[messages.length - 1];
      const promptStr = JSON.stringify(messages);
      const promptTokens = hitungToken(promptStr);
      const isiJawaban = 'Ini jawaban mock untuk ' + model + '.';
      const completionTokens = hitungToken(isiJawaban);

      // permintaan ber-tools: bila messages memuat tool, balas tool_calls
      const mintaTool = messages.some((m) => m.tool_calls) ||
        (lastMsg && lastMsg.role === 'user' && /PAKAI_TOOL/.test(lastMsg.content || ''));

      if (!stream) {
        const isi = {
          id: 'chatcmpl-mock', object: 'chat.completion', created: Math.floor(Date.now() / 1000),
          model,
          choices: mintaTool
            ? [{
                index: 0, finish_reason: 'tool_calls',
                message: {
                  role: 'assistant', content: null,
                  tool_calls: [{
                    id: 'call_mock1', type: 'function',
                    function: { name: 'cuaca', arguments: JSON.stringify({ kota: 'Banjarmasin' }) },
                  }],
                },
              }]
            : [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: isiJawaban } }],
          usage: { prompt_tokens: promptTokens, completion_tokens: mintaTool ? 12 : completionTokens, total_tokens: promptTokens + completionTokens },
        };
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(isi));
      }

      // streaming SSE
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const kirim = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n');
      const chunkBase = { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model };

      if (mintaTool) {
        kirim({ ...chunkBase, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_mock1', type: 'function', function: { name: 'cuaca', arguments: '' } }] }, finish_reason: null }] });
        kirim({ ...chunkBase, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ kota: 'Banjarmasin' }) } }] }, finish_reason: null }] });
        kirim({ ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
      } else {
        kirim({ ...chunkBase, choices: [{ index: 0, delta: { role: 'assistant', content: 'Ini ' }, finish_reason: null }] });
        kirim({ ...chunkBase, choices: [{ index: 0, delta: { content: 'jawaban stream untuk ' + model + '.' }, finish_reason: null }] });
        kirim({ ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      }
      // usage di chunk akhir bila klien minta
      if (parsed.stream_options && parsed.stream_options.include_usage) {
        kirim({ ...chunkBase, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: mintaTool ? 12 : completionTokens, total_tokens: promptTokens + (mintaTool ? 12 : completionTokens) } });
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({ server, port }));
  });
}

module.exports = { buatMockUpstream };
