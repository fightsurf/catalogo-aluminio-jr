'use strict';

const express = require('express');
const crypto = require('node:crypto');
const { safeError } = require('../../services/admin/migracao-firebird/service');

const DEFAULT_ORIGIN = 'https://catalogo-aluminio-jr.onrender.com';
function createRouter({ getService = () => require('../../services/admin/migracao-firebird').getService(),
  sessionSecret = () => process.env.ADMIN_SESSION_SECRET,
  allowedOrigins = () => [DEFAULT_ORIGIN, process.env.APP_PUBLIC_URL].filter(Boolean).map(value => new URL(value).origin) } = {}) {
  const router = express.Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  function csrfToken(req) {
    const cookie = String(req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith('ajr_admin_session='));
    const secret = sessionSecret();
    if (!req.adminUser || !cookie || !secret) { const err = new Error(); err.code = 'SESSAO_OBRIGATORIA'; throw err; }
    return crypto.createHmac('sha256', secret).update('ajr-firebird-web-v1\0').update(cookie).digest('hex');
  }
  function mutationGuard(req, res, next) {
    try {
      const origin = req.get('origin');
      const incoming = req.get('x-csrf-token') || '';
      const expected = csrfToken(req);
      if (!origin || !allowedOrigins().includes(origin) || !/^[a-f0-9]{64}$/.test(incoming) ||
          !crypto.timingSafeEqual(Buffer.from(incoming), Buffer.from(expected)) ||
          !/^application\/json\b/i.test(req.get('content-type') || '') ||
          !req.body || Array.isArray(req.body) || Object.keys(req.body).length !== 0) {
        return res.status(403).json({ ok: false, erro: 'Solicitação não autorizada. Atualize a página e tente novamente.' });
      }
      return next();
    } catch (_) { return res.status(403).json({ ok: false, erro: 'Solicitação não autorizada. Atualize a página e tente novamente.' }); }
  }
  async function reply(req, res, action) {
    try {
      const service = getService();
      const data = action ? await service[action](req.adminUser) : await service.status();
      return res.status(action ? 202 : 200).json({ ...data, csrfToken: csrfToken(req) });
    } catch (err) {
      const error = safeError(err);
      const conflict = /STATE|ESTADO|EXISTS|EXISTE|ACTIVE|ATIVO|PAUSED|PAUSADO|CONCLUIDO|LEASE|BUSY|RUNNING/.test(error.codigo);
      return res.status(conflict ? 409 : 503).json({ ok: false, erro: error });
    }
  }
  router.get('/status', (req, res) => reply(req, res));
  for (const [path, action] of [['/iniciar', 'start'], ['/pausar', 'pause'], ['/retomar', 'resume'], ['/verificar', 'verify']]) {
    router.post(path, mutationGuard, (req, res) => reply(req, res, action));
  }
  return router;
}

module.exports = createRouter();
module.exports.createRouter = createRouter;
