'use strict';
const express = require('express');
const { criarServico, CertificadoError } = require('../../services/fiscal/fiscalCertificado.service');

let padrao;
function obterServico() {
  if (!padrao) {
    const preparacao = require('../../services/fiscal/fiscalPreparacao.service').criarServico({ pool: require('../../../db/connection') });
    padrao = criarServico({ obterEmitente: async () => (await preparacao.obterPreparacao()).emitente?.dados });
  }
  return padrao;
}

function criarRouter({ service, cooldownMs = 30000 } = {}) {
  const router = express.Router();
  const svc = () => service || obterServico();
  let ocupado = false, proximaConsulta = 0;
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  function responderErro(res, e) {
    if (e instanceof CertificadoError) return res.status(e.status).json({ ok: false, codigo: e.codigo, erro: e.message });
    // Nunca devolve erros brutos de OpenSSL, TLS, banco ou configuração.
    return res.status(500).json({ ok: false, codigo: 'FALHA_INTERNA', erro: 'Não foi possível concluir o diagnóstico do certificado.' });
  }
  router.get('/', async (_req, res) => {
    try { res.json({ ok: true, ...await svc().configuracao() }); } catch (e) { responderErro(res, e); }
  });
  function proteger(req, res, next) {
    const origin = req.get('Origin');
    if (req.get('X-Fiscal-Request') !== '1' || req.get('Sec-Fetch-Site') === 'cross-site' ||
        (origin && origin !== req.protocol + '://' + req.get('host'))) {
      return res.status(403).json({ ok: false, erro: 'Origem da requisição não permitida.' });
    }
    if (!req.is('application/json') || !req.body || typeof req.body !== 'object' ||
        Array.isArray(req.body) || Object.keys(req.body).length) {
      return res.status(400).json({ ok: false, erro: 'O diagnóstico não recebe certificados, senhas ou outros dados pela web.' });
    }
    return next();
  }
  function executar(sefaz) {
    return async (_req, res) => {
      if (ocupado || (sefaz && Date.now() < proximaConsulta)) {
        return res.status(429).json({ ok: false, erro: 'Aguarde antes de repetir o diagnóstico.' });
      }
      ocupado = true;
      if (sefaz) proximaConsulta = Date.now() + cooldownMs;
      try {
        const result = sefaz ? await svc().consultarSefaz() : await svc().validar();
        res.json({ ok: true, resultado: result });
      } catch (e) { responderErro(res, e); }
      finally { ocupado = false; }
    };
  }
  // Montado no server.js sob requireAuth; endpoints não recebem documento ou destino.
  router.post('/validar', proteger, executar(false));
  router.post('/status-sefaz', proteger, executar(true));
  return router;
}
module.exports = criarRouter();
module.exports.criarRouter = criarRouter;
