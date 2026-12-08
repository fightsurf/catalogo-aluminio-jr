'use strict';

const express = require('express');
const multer = require('multer');
const { analisarNfeXml, NfeXmlError, MAX_XML_BYTES } = require('../../services/fiscal/nfeXml.service');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_XML_BYTES, files: 1, fields: 0, parts: 2, fieldNameSize: 40 },
  fileFilter(_req, file, done) {
    if (!/\.xml$/i.test(file.originalname || '') && !['application/xml', 'text/xml'].includes(file.mimetype)) {
      const error = new Error('Envie um arquivo XML de NF-e.');
      error.code = 'FORMATO_ARQUIVO';
      return done(error);
    }
    return done(null, true);
  },
}).single('arquivo');

// O mount no server.js exige sessão administrativa antes de receber o arquivo.
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

function responderErro(res, error) {
  if (error.code === 'FORMATO_ARQUIVO') {
    return res.status(400).json({ ok: false, erro: 'Envie um arquivo XML de NF-e.', codigo: error.code });
  }
  if (error instanceof multer.MulterError) {
    const grande = error.code === 'LIMIT_FILE_SIZE';
    return res.status(grande ? 413 : 400).json({
      ok: false,
      erro: grande ? 'O XML deve ter no máximo 5 MB.' : 'Envie somente um arquivo XML, no campo arquivo, sem outros campos.',
      codigo: error.code,
    });
  }
  if (error instanceof NfeXmlError) {
    return res.status(error.status || 400).json({ ok: false, erro: error.message, codigo: error.code });
  }
  return res.status(500).json({ ok: false, erro: 'Não foi possível analisar o XML. Tente novamente.' });
}

router.post('/analisar-xml', (req, res) => {
  upload(req, res, async error => {
    if (error) return responderErro(res, error);
    if (!req.file?.buffer?.length) {
      return res.status(400).json({ ok: false, erro: 'Selecione um arquivo XML de NF-e para analisar.' });
    }
    try {
      const analise = await analisarNfeXml(req.file.buffer);
      return res.json({ ok: true, analise });
    } catch (failure) {
      return responderErro(res, failure);
    }
  });
});

module.exports = router;
