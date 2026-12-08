'use strict';

const express = require('express');
const { FiscalPreparacaoError } = require('../../services/fiscal/fiscalPreparacao.validator');
let servicoPadrao = null;
function obterServicoPadrao() {
  if (!servicoPadrao) servicoPadrao = require('../../services/fiscal/fiscalPreparacao.service').criarServico({ pool: require('../../../db/connection') });
  return servicoPadrao;
}

function protegerGravacao(req, res, next) {
  if (!req.is('application/json')) return res.status(415).json({ ok: false, erro: 'Envie os dados no formato JSON.', codigo: 'FORMATO_INVALIDO' });
  if (req.get('X-Fiscal-Request') !== '1') return res.status(403).json({ ok: false, erro: 'Reabra o cadastro fiscal e tente novamente.', codigo: 'ORIGEM_INVALIDA' });
  if (req.get('Sec-Fetch-Site') === 'cross-site') return res.status(403).json({ ok: false, erro: 'Origem da requisição não permitida.', codigo: 'ORIGEM_INVALIDA' });
  const origin = req.get('Origin');
  if (origin) {
    let valid = false;
    try {
      const parsed = new URL(origin);
      const expected = new URL(`${req.protocol}://${req.get('host')}`);
      valid = ['http:', 'https:'].includes(parsed.protocol) && parsed.origin === expected.origin && !parsed.username && !parsed.password;
    } catch {}
    if (!valid) return res.status(403).json({ ok: false, erro: 'Origem da requisição não permitida.', codigo: 'ORIGEM_INVALIDA' });
  }
  return next();
}

function responderErro(res, error) {
  if (error instanceof FiscalPreparacaoError) return res.status(error.status).json({ ok: false, erro: error.message, codigo: error.code });
  return res.status(500).json({ ok: false, erro: 'Não foi possível carregar ou salvar a preparação fiscal. Tente novamente.', codigo: 'FALHA_INTERNA' });
}

function criarRouter({ service } = {}) {
  const router = express.Router();
  const servico = () => service || obterServicoPadrao();
  // O server.js monta este router com requireAuth, antes de qualquer gravação.
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/', async (_req, res) => {
    try { res.json({ ok: true, ...await servico().obterPreparacao() }); } catch (error) { responderErro(res, error); }
  });
  router.get('/produtos', async (req, res) => {
    try { res.json({ ok: true, produtos: await servico().buscarProdutos(req.query.busca) }); } catch (error) { responderErro(res, error); }
  });
  router.put('/emitente', protegerGravacao, async (req, res) => {
    try { res.json({ ok: true, emitente: await servico().salvarEmitente(req.body, req.adminUser) }); } catch (error) { responderErro(res, error); }
  });
  router.put('/vinculos/:codigoExterno', protegerGravacao, async (req, res) => {
    try { res.json({ ok: true, vinculo: await servico().salvarVinculo(req.params.codigoExterno, req.body, req.adminUser) }); } catch (error) { responderErro(res, error); }
  });
  return router;
}

module.exports = criarRouter();
module.exports.criarRouter = criarRouter;
