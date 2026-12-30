'use strict';

const express = require('express');
const multer = require('multer');
const { requireAuth } = require('../../../middlewares/adminAuth.middleware');
const { MAX_IMAGES, MAX_BYTES, ChequesIaError, extrairCheques } = require('../../../services/legado/clientes-creditos/cheques-ia.service');

function criarRouter({ extrair = extrairCheques, autenticar = requireAuth } = {}) {
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_BYTES, files: MAX_IMAGES, fields: 0, parts: MAX_IMAGES + 1 }
  }).array('images', MAX_IMAGES);
  const falha = (res, status, error) => res.status(status).json({ success: false, error, gravacaoNaoEfetuada: true });
  let ocupado = null;
  router.post('/:favorecido/cheques/ia', autenticar, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('Origin');
    // Cabeçalho não simples impede envio via formulário de outro site; comparar host é
    // compatível com o proxy HTTPS usado pelo sistema, que termina TLS antes do Express.
    let origemValida = true;
    if (origin) {
      try {
        const url = new URL(origin);
        origemValida = ['http:', 'https:'].includes(url.protocol) && url.host === req.get('host');
      } catch { origemValida = false; }
    }
    if (req.get('X-Cheques-IA') !== '1' || req.get('Sec-Fetch-Site') === 'cross-site' || !origemValida) {
      return falha(res, 403, 'Origem não autorizada.');
    }
    if (!/^\d{1,10}$/.test(req.params.favorecido) || Number(req.params.favorecido) <= 0 || Number(req.params.favorecido) > 2147483647) {
      return falha(res, 400, 'Cliente inválido.');
    }
    if (!req.is('multipart/form-data')) return falha(res, 415, 'Envie fotos no formato multipart.');
    if (ocupado) return falha(res, 429, 'Aguarde a conclusão da leitura em andamento e tente novamente.');
    const leitura = Symbol();
    ocupado = leitura;
    let recebendo = true;
    const liberar = () => { if (ocupado === leitura) ocupado = null; };
    // Se o cliente desconectar durante o upload, não deixe a fila bloqueada.
    req.once('aborted', () => { if (recebendo) liberar(); });
    upload(req, res, async erro => {
      recebendo = false;
      try {
        if (req.aborted || res.destroyed) return;
        if (erro || !req.files?.length) return falha(res, 400, 'Envie de 1 a ' + MAX_IMAGES + ' fotos de até 8 MB cada.');
        const data = await extrair(req.files.map(f => f.buffer));
        return res.json({ success: true, data });
      } catch (e) {
        if (e instanceof ChequesIaError) return falha(res, e.statusCode, e.message);
        return falha(res, 500, 'Não foi possível ler as fotos dos cheques.');
      } finally {
        liberar();
        // Libera referências às imagens assim que a requisição termina.
        req.files = undefined;
      }
    });
  });
  return router;
}

module.exports = criarRouter();
module.exports.criarRouter = criarRouter;
