'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { authRoutes, requireAuth } = require('../src/middlewares/adminAuth.middleware');
const { criarRouter } = require('../src/routes/fiscal/rascunho.routes');
const { FiscalPreparacaoError } = require('../src/services/fiscal/fiscalPreparacao.validator');

test('prévia fiscal só aceita consultas autenticadas, sem cache e sem rotas de emissão', async () => {
  const keys = ['ADMIN_USER','ADMIN_PASSWORD','ADMIN_SESSION_SECRET'];
  const old = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  Object.assign(process.env, { ADMIN_USER: 'ficticio', ADMIN_PASSWORD: 'ficticio-teste-local', ADMIN_SESSION_SECRET: 'segredo-ficticio-local' });
  const calls = [];
  const svc = {
    async pesquisar(numero) { calls.push(['pesquisar', numero]); return []; },
    async gerar(id, numero) {
      calls.push(['gerar', id, numero]);
      if (id === '999') throw new FiscalPreparacaoError('Pedido não encontrado.', 404, 'PEDIDO_NAO_ENCONTRADO');
      return { emissaoHabilitada: false, xmlDisponivel: false, persistido: false };
    },
  };
  let server;
  try {
    const app = express();
    app.use(express.json());
    app.use(authRoutes);
    app.use('/api/fiscal/nfe/rascunho', requireAuth, criarRouter({ service: svc }));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    const base = 'http://127.0.0.1:' + server.address().port;
    const url = base + '/api/fiscal/nfe/rascunho';
    const headers = { Accept: 'application/json' };
    const unauth = await fetch(url + '/pedidos?numero=1', { headers });
    assert.equal(unauth.status, 401);
    assert.deepEqual(calls, []);
    const login = await fetch(base + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario: 'ficticio', senha: 'ficticio-teste-local' }),
    });
    assert.equal(login.status, 200);
    headers.Cookie = login.headers.get('set-cookie').split(';')[0];
    const pesquisa = await fetch(url + '/pedidos?numero=0001', { headers });
    assert.equal(pesquisa.status, 200);
    assert.equal(pesquisa.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await pesquisa.json(), { ok: true, pedidos: [] });
    const previa = await fetch(url + '/pedidos/123?numero=0001', { headers });
    assert.equal(previa.status, 200);
    assert.equal(previa.headers.get('cache-control'), 'no-store');
    assert.equal((await previa.json()).rascunho.emissaoHabilitada, false);
    const erro = await fetch(url + '/pedidos/999?numero=1', { headers });
    assert.equal(erro.status, 404);
    assert.equal((await erro.json()).codigo, 'PEDIDO_NAO_ENCONTRADO');
    const emitir = await fetch(url + '/pedidos/123', { method: 'POST', headers });
    assert.equal(emitir.status, 404);
    assert.deepEqual(calls, [['pesquisar','0001'], ['gerar','123','0001'], ['gerar','999','1']]);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    for (const k of keys) old[k] === undefined ? delete process.env[k] : process.env[k] = old[k];
  }
});
