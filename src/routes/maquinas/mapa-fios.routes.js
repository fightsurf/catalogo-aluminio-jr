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
    }
    next();
  });

  const run = (callback, status = 200) => async (req, res, next) => {
    try { await router.preparar(); res.status(status).json(await callback(req)); }
    catch (error) { next(error); }
  };
  const fotos = '/:maquinaId/diagramas/:diagramaId/fotos';
  router.post(fotos, (req, res, next) => {
    if (!req.is('image/jpeg', 'image/png', 'image/webp'))
      return res.status(415).json({ erro: 'Use uma imagem JPG, PNG ou WebP.' });
    next();
  }, express.raw({ type: 'image/*', limit: '10mb', inflate: false }), run(req =>
    service.enviarFoto(req.params.maquinaId, req.params.diagramaId, req.query.componente,
      req.body, req.get('content-type').split(';')[0].trim().toLowerCase()), 201));
  router.get(fotos + '/:fotoId', async (req, res, next) => {
    try {
      await router.preparar();
      const { maquinaId, diagramaId, fotoId } = req.params;
      const bytes = await service.obterFoto(maquinaId, diagramaId, fotoId);
      res.set('X-Content-Type-Options', 'nosniff').type('image/jpeg').send(bytes);
    } catch (error) { next(error); }
  });

  router.use((req, res, next) => {
    if (['POST', 'PUT', 'PATCH'].includes(req.method) && !req.is('application/json'))
      return res.status(415).json({ erro: 'Envie JSON.' });
    next();
  });
  router.use(express.json({ limit: '1100kb' }));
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
    if (err.type === 'encoding.unsupported') return res.status(415).json({ erro: 'Codificação inválida.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ erro: 'Arquivo muito grande.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ erro: 'JSON inválido.' });
    console.error('[mapa-fios]', err.code || 'ERRO');
    return res.status(503).json({ erro: 'Não foi possível acessar os diagramas. Tente novamente.' });
  });
  return router;
};
