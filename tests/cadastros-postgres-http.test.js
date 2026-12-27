'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

test('escrita de clientes e vendedores exige sessão e mesma origem; leitura e reativação sem corpo são preservadas', async t => {
  const chaves = ['ADMIN_USER', 'ADMIN_PASSWORD', 'ADMIN_SESSION_SECRET'];
  const envAnterior = Object.fromEntries(chaves.map(k => [k, process.env[k]]));
  Object.assign(process.env, { ADMIN_USER: 'cadastro-teste', ADMIN_PASSWORD: 'senha-somente-teste', ADMIN_SESSION_SECRET: 'segredo-local-testes-cadastros' });
  const caches = new Map();
  function substituir(caminho, exports) {
    const id = require.resolve(caminho);
    caches.set(id, require.cache[id]);
    require.cache[id] = { id, filename: id, loaded: true, exports };
  }
  function recarregar(caminho) {
    const id = require.resolve(caminho);
    caches.set(id, require.cache[id]);
    delete require.cache[id];
    return require(id);
  }
  t.after(() => {
    for (const [id, anterior] of caches) {
      if (anterior) require.cache[id] = anterior; else delete require.cache[id];
    }
    for (const [k, v] of Object.entries(envAnterior)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  const escritas = [];
  const registro = { favorecido: 1001, nome: 'Cadastro teste', ativo: true };
  let falhaVendedor;
  const gravar = nome => async (...args) => {
    if (nome.startsWith('vendedor') && falhaVendedor) throw falhaVendedor;
    escritas.push({ nome, args }); return registro;
  };
  substituir('../src/services/legado/clientes/clientes.service', {
    listarClientes: async () => [registro], buscarCliente: async () => registro,
    criarCliente: gravar('cliente-criar'), atualizarCliente: gravar('cliente-editar'),
    desativarCliente: gravar('cliente-desativar'), reativarCliente: gravar('cliente-reativar')
  });
  substituir('../src/services/legado/vendedores/vendedores.service', {
    listarVendedores: async () => { if (falhaVendedor) throw falhaVendedor; return [registro]; },
    buscarVendedor: async () => { if (falhaVendedor) throw falhaVendedor; return registro; },
    criarVendedor: gravar('vendedor-criar'), atualizarVendedor: gravar('vendedor-editar'),
    desativarVendedor: gravar('vendedor-desativar')
  });
  recarregar('../src/controllers/legado/clientes/clientes.controller');
  recarregar('../src/controllers/legado/vendedores/vendedores.controller');
  const app = express();
  app.use(express.json());
  app.use(require('../src/middlewares/adminAuth.middleware').authRoutes);
  app.use('/api/legado/clientes', recarregar('../src/routes/legado/clientes/clientes.routes'));
  app.use('/api/legado/vendedores', recarregar('../src/routes/legado/vendedores/vendedores.routes'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ usuario: 'cadastro-teste', senha: 'senha-somente-teste' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const operacoes = [
    ['POST', '/clientes', 'cliente-criar'], ['PUT', '/clientes/1001', 'cliente-editar'],
    ['DELETE', '/clientes/1001', 'cliente-desativar'], ['PATCH', '/clientes/1001/reativar', 'cliente-reativar'],
    ['POST', '/vendedores', 'vendedor-criar'], ['PUT', '/vendedores/1001', 'vendedor-editar'],
    ['DELETE', '/vendedores/1001', 'vendedor-desativar']
  ];
  async function enviar(method, rota, headers = {}, corpo = ['POST', 'PUT'].includes(method)) {
    return fetch(`${base}/api/legado${rota}`, { method, headers: { accept: 'application/json', ...(corpo ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(corpo ? { body: JSON.stringify({ nome: 'Cadastro teste' }) } : {}) });
  }
  for (const [method, rota] of operacoes) {
    const r = await enviar(method, rota);
    assert.equal(r.status, 401, `${method} ${rota} não pode gravar sem sessão`);
  }
  assert.equal(escritas.length, 0);
  for (const [method, rota] of operacoes) {
    const r = await enviar(method, rota, { cookie, origin: 'https://fora-do-sistema.invalid' });
    assert.equal(r.status, 403, `${method} ${rota} precisa rejeitar outra origem`);
  }
  assert.equal((await enviar('POST', '/clientes', { cookie, 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await enviar('POST', '/vendedores', { cookie, origin: 'origem invalida' })).status, 403);
  assert.equal((await enviar('POST', '/clientes', { cookie, 'content-type': 'text/plain' })).status, 415);
  assert.equal(escritas.length, 0);
  for (const [method, rota, operacao] of operacoes) {
    const r = await enviar(method, rota, { cookie, origin: base });
    assert.equal(r.status, method === 'POST' ? 201 : 200, `${method} ${rota} autenticado deve funcionar`);
    assert.equal((await r.json()).sucesso, true);
    assert.equal(escritas.at(-1).nome, operacao);
  }
  assert.equal(escritas.length, operacoes.length);
  for (const rota of ['/clientes', '/clientes/1001', '/vendedores', '/vendedores/1001']) {
    assert.equal((await enviar('GET', rota)).status, 200);
  }
  await t.test('falhas internas de vendedores não expõem detalhes em leitura, criação, edição ou desativação', async t => {
    const sentinela = 'CONEXAO_SQL_FICTICIA_PRIVADA';
    falhaVendedor = new Error(sentinela);
    const erros = [];
    t.mock.method(console, 'error', (...args) => erros.push(args));
    for (const [method, rota] of [['GET', '/vendedores'], ['GET', '/vendedores/1001'], ['POST', '/vendedores'], ['PUT', '/vendedores/1001'], ['DELETE', '/vendedores/1001']]) {
      const r = await enviar(method, rota, { cookie, origin: base });
      assert.equal(r.status, 503, `${method} ${rota} deve usar erro público de indisponibilidade`);
      const texto = await r.text();
      assert.ok(!texto.includes(sentinela));
      assert.deepEqual(JSON.parse(texto), { sucesso: false, erro: 'Não foi possível acessar os vendedores. Tente novamente.' });
    }
    assert.ok(!JSON.stringify(erros).includes(sentinela), 'o log também deve excluir SQL e detalhes de conexão');
    falhaVendedor = Object.assign(new Error('Nome obrigatório.'), { status: 400, code: 'VENDEDOR_DADOS_INVALIDOS' });
    const invalido = await enviar('PUT', '/vendedores/1001', { cookie, origin: base });
    assert.equal(invalido.status, 400);
    assert.deepEqual(await invalido.json(), { sucesso: false, erro: 'Nome obrigatório.' });
    assert.equal(escritas.length, operacoes.length);
  });
});
