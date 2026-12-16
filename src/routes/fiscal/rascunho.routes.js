'use strict';

const express = require('express');
const { FiscalPreparacaoError } = require('../../services/fiscal/fiscalPreparacao.validator');
const { criarServico } = require('../../services/fiscal/fiscalRascunho.service');

const { gerarXml } = require('../../services/fiscal/fiscalXmlHomologacao.service');
const { criarServico: criarCertificado, CertificadoError } = require('../../services/fiscal/fiscalCertificado.service');
let padrao, certificadoPadrao;
function obterCertificado() {
  if (!certificadoPadrao) {
    const prep = require('../../services/fiscal/fiscalPreparacao.service').criarServico({ pool: require('../../../db/connection') });
    certificadoPadrao = criarCertificado({ obterEmitente: async () => (await prep.obterPreparacao()).emitente?.dados });
  }
  return certificadoPadrao;
}
function obterPadrao() {
  if (!padrao) {
    const preparacao = require('../../services/fiscal/fiscalPreparacao.service').criarServico({
      pool: require('../../../db/connection'),
    });
    const { getMunicipiosDaUf } = require('@brasil-fiscal/nfe');
    padrao = criarServico({
      bridge: require('../../services/legado/legadoBridge.service'),
      obterPreparacao: preparacao.obterPreparacao,
      municipiosDaUf: getMunicipiosDaUf,
    });
  }
  return padrao;
}
function responderErro(res, e) {
  if (e instanceof FiscalPreparacaoError || e instanceof CertificadoError) {
    return res.status(e.status).json({ ok: false, erro: e.message, codigo: e.code || e.codigo });
  }
  return res.status(500).json({ ok: false, erro: 'Não foi possível preparar a prévia fiscal.', codigo: 'FALHA_INTERNA' });
}
function criarRouter({ service, certificado, cooldownMs = 5000 } = {}) {
  const router = express.Router();
  const svc = () => service || obterPadrao();
  // Montado somente depois de requireAuth no server.js.
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/pedidos', async (req, res) => {
    try { return res.json({ ok: true, pedidos: await svc().pesquisar(req.query.numero) }); }
    catch (e) { return responderErro(res, e); }
  });
  router.get('/pedidos/:id', async (req, res) => {
    try { return res.json({ ok: true, rascunho: await svc().gerar(req.params.id, req.query.numero) }); }
    catch (e) { return responderErro(res, e); }
  });
  let ocupado = false, proximo = 0;
  router.post('/pedidos/:id/xml-homologacao', async (req, res) => {
    const origin = req.get('Origin');
    if (req.get('X-Fiscal-Request') !== '1' || req.get('Sec-Fetch-Site') === 'cross-site' ||
        (origin && origin !== req.protocol + '://' + req.get('host'))) {
      return res.status(403).json({ ok: false, erro: 'Origem da requisição não permitida.' });
    }
    if (!req.is('application/json') || !req.body || typeof req.body !== 'object' ||
        Array.isArray(req.body) || JSON.stringify(req.body).length > 40000) {
      return res.status(400).json({ ok: false, erro: 'Dados de teste inválidos.' });
    }
    if (ocupado || Date.now() < proximo) return res.status(429).json({ ok: false, erro: 'Aguarde antes de gerar outro XML.' });
    ocupado = true; proximo = Date.now() + cooldownMs;
    try {
      const contexto = await svc().gerarContexto(req.params.id, req.query.numero);
      const resultado = await gerarXml({ contexto, entrada: req.body, certificado: certificado || obterCertificado() });
      return res.json({ ok: true, resultado });
    } catch (e) { return responderErro(res, e); }
    finally { ocupado = false; }
  });
  return router;
}
module.exports = criarRouter();
module.exports.criarRouter = criarRouter;
