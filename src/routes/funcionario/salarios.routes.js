'use strict';

const router = require('express').Router();
const { requireAuth } = require('../../middlewares/adminAuth.middleware');
const salarios = require('../../services/funcionario/salarios.service');

router.use(requireAuth);
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST') return next();
  if (!req.is('application/json')) return res.status(415).json({ error: 'Envie JSON.' });
  const origem = req.get('origin');
  if (origem) {
    try {
      const url = new URL(origem);
      if (!['http:', 'https:'].includes(url.protocol) || url.host !== req.get('host')) {
        return res.status(403).json({ error: 'Origem não autorizada.' });
      }
    } catch {
      return res.status(403).json({ error: 'Origem inválida.' });
    }
  }
  next();
});

function responder(operacao) {
  return async (req, res) => {
    try {
      res.json(await operacao(req));
    } catch (e) {
      if ([400, 404, 409].includes(e.status)) return res.status(e.status).json({ error: e.message });
      // Não registrar nomes, salários, parâmetros ou mensagens SQL.
      console.error('[salarios]', e.code || 'ERRO');
      res.status(503).json({ error: 'Não foi possível concluir o cálculo no PostgreSQL. Tente novamente.' });
    }
  };
}

router.get('/pedidos/:numero', responder(req => salarios.pedido(req.params.numero)));
router.get('/:id', responder(req => salarios.listar(req.params.id)));
router.get('/:id/:data', responder(req => salarios.detalhar(req.params.id, req.params.data)));
router.post('/:id/abrir', responder(req => salarios.abrir(req.params.id, req.adminUser)));
router.post('/:id/:data', responder(req => salarios.alterar(req.params.id, req.params.data, req.body, req.adminUser)));

module.exports = router;
