'use strict';

// Destination and credentials are server configuration, never browser input.
function falha(code) { const err = new Error(code); err.code = code; return err; }

function criarConsulta({ baseUrl = process.env.LEGADO_BRIDGE_URL,
  apiKey = process.env.LEGADO_BRIDGE_API_KEY, fetchImpl = global.fetch,
  timeoutMs = 25000, maxBytes = 4 * 1024 * 1024 } = {}) {
  let endpoint;
  try {
    const base = new URL(baseUrl);
    if (base.protocol !== 'https:' || base.username || base.password || base.hash) throw new Error();
    endpoint = new URL('/api/sql-terminal/query', base);
  } catch (_) { endpoint = null; }
  return async function consultar(sql) {
    if (!endpoint || typeof apiKey !== 'string' || !apiKey) throw falha('PONTE_NAO_CONFIGURADA');
    if (typeof sql !== 'string' || sql.length > 12000 || !/^SELECT\b/i.test(sql) || /;|--|\/\*/.test(sql)) {
      throw falha('CONSULTA_NAO_PERMITIDA');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST', redirect: 'manual', signal: controller.signal,
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({ sql })
      });
      if (response.status === 401 || response.status === 403) throw falha('PONTE_ACESSO_RECUSADO');
      // Gateways can return HTML when the bridge is offline or times out.
      // Only these transport failures are eligible for the existing safe retry.
      if ([408, 504, 522, 524].includes(response.status)) throw falha('PONTE_TEMPO_ESGOTADO');
      if ([502, 503, 520, 521, 523].includes(response.status)) throw falha('PONTE_INDISPONIVEL');
      if (!response.ok) throw falha('PONTE_RESPOSTA_INVALIDA');
      if (!/^application\/json\b/i.test(response.headers.get('content-type') || '')) throw falha('PONTE_RESPOSTA_INVALIDA');
      const declared = response.headers.get('content-length');
      if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw falha('PONTE_RESPOSTA_GRANDE');
      const chunks = []; let length = 0;
      if (!response.body) throw falha('PONTE_RESPOSTA_INVALIDA');
      for await (const chunk of response.body) {
        length += chunk.length;
        if (length > maxBytes) { controller.abort(); throw falha('PONTE_RESPOSTA_GRANDE'); }
        chunks.push(Buffer.from(chunk));
      }
      let payload;
      try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch (_) { throw falha('PONTE_RESPOSTA_INVALIDA'); }
      const data = payload?.dados;
      if (payload?.success !== true || data?.somente_leitura !== true || data?.truncado !== false ||
          !Array.isArray(data?.linhas) || data.linhas.length > 500 || data.quantidade_linhas !== data.linhas.length) {
        throw falha('PONTE_CONTRATO_INVALIDO');
      }
      // sql_executado and raw errors never reach the UI, database journal or log.
      return { linhas: data.linhas, somente_leitura: true, truncado: false,
        quantidade_linhas: data.linhas.length, colunas: data.colunas };
    } catch (err) {
      if (typeof err?.code === 'string' && /^(PONTE_|CONSULTA_)/.test(err.code)) throw err;
      throw falha(controller.signal.aborted ? 'PONTE_TEMPO_ESGOTADO' : 'PONTE_INDISPONIVEL');
    } finally { clearTimeout(timer); }
  };
}

module.exports = { criarConsulta };
