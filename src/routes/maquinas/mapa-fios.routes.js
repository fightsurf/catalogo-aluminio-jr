'use strict';
const express = require('express');
const { criarServico, criarEstrutura, ErroMapa } = require('../../services/maquinas/mapa-fios.service');

// O servidor aplica requireAuth antes do parser e de todas as rotas deste módulo.
module.exports = function mapaFios(pool) {
  const router = express.Router();
  const service = criarServico(pool);
  let pronto;
  router.preparar = () => {
    if (!pronto) pronto = criarEstrutura(pool).catch(err => { pronto = null; throw err; });
    return pronto;
  };
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
      const origin = req.get('origin');
      if (req.get('sec-fetch-site') === 'cross-site' ||
          (origin && origin !== req.protocol + '://' + req.get('host')))
        return res.status(403).json({ erro: 'Origem não autorizada.' });
      if (!req.is('application/json')) return res.status(415).json({ erro: 'Envie JSON.' });
    }
    next();
  });
  router.use(express.json({ limit: '1100kb' }));

  const run = (callback, status = 200) => async (req, res, next) => {
    try { await router.preparar(); res.status(status).json(await callback(req)); }
    catch (error) { next(error); }
  };
  router.get('/', run(() => service.listar()));
  router.post('/', run(req => service.criarMaquina(req.body), 201));
  router.patch('/:maquinaId', run(req => service.renomearMaquina(req.params.maquinaId, req.body)));
  router.post('/:maquinaId/diagramas', run(req =>
    service.criarDiagrama(req.params.maquinaId, req.body, req.adminUser), 201));
  router.get('/:maquinaId/diagramas/:diagramaId', run(req =>
    service.abrir(req.params.maquinaId, req.params.diagramaId)));
  router.put('/:maquinaId/diagramas/:diagramaId', run(req =>
    service.salvar(req.params.maquinaId, req.params.diagramaId, req.body, req.adminUser)));

  router.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ErroMapa) return res.status(err.status).json({ erro: err.message, codigo: err.codigo });
    if (err.code === '23505') {
      const mapa = err.constraint === 'maquinas_diagramas_titulo_unico';
      return res.status(409).json({
        erro: mapa ? 'Já existe um diagrama com esse título nesta máquina.' : 'Já existe uma máquina com esse nome.',
        codigo: mapa ? 'TITULO_DUPLICADO' : 'MAQUINA_DUPLICADA'
      });
    }
    if (err.type === 'entity.too.large') return res.status(413).json({ erro: 'Arquivo muito grande.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ erro: 'JSON inválido.' });
    console.error('[mapa-fios]', err.code || 'ERRO');
    return res.status(503).json({ erro: 'Não foi possível acessar os diagramas. Tente novamente.' });
  });
  return router;
};
