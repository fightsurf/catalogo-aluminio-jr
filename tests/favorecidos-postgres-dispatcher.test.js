'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDispatcher, assertReadOnly } = require('../src/services/legado/postgres-leitura/dispatcher');

test('cadastros usam o contrato PostgreSQL com query e parâmetros da URL', async () => {
  const calls = [];
  const { dispatch } = createDispatcher({ services: {
    clientes: { async listarClientes(q) { calls.push(q); return [{ favorecido: 12, nome: 'João' }]; } },
    cadastros: { async listarClientesPorNome(nome) { calls.push(nome); return [{ favorecido: 12, nome }]; },
      async listarVendedores() { return [{ favorecido: 14, nome: 'Vendedor' }]; } }
  } });
  assert.deepEqual(await dispatch('GET', '/api/clientes?nome=Jo%C3%A3o', { query: { status: 'todos' } }),
    { sucesso: true, total: 1, dados: [{ favorecido: 12, nome: 'João' }] });
  assert.deepEqual(calls[0], { nome: 'João', status: 'todos' });
  const r = await dispatch('GET', '/api/pagamentos/clientes?nome=Ana');
  assert.equal(r.dados[0].nome, 'Ana');
  assert.equal((await dispatch('GET', '/api/vendedores')).dados[0].favorecido, 14);
});

test('histórico mantém cancelados e datas serializadas como na API anterior', async () => {
  const { dispatch } = createDispatcher({ services: { 'pedidos-cliente': {
    async buscarClientePorFavorecido(id) { return [{ favorecido: id, nome: 'Cliente' }]; },
    async listarPedidosPorCliente(id, options) {
      assert.equal(id, 12); assert.equal(options.incluirCancelados, true);
      return [{ numero: '000001', data: new Date('2026-12-25T00:00:00Z'), cancelado: true }];
    }
  } } });
  const r = await dispatch('GET', '/api/pedidos-cliente/12', { query: { incluirCancelados: '1' } });
  assert.equal(r.cliente.favorecido, 12);
  assert.equal(r.total, 1);
  assert.equal(r.dados[0].data, '2026-12-25T00:00:00.000Z');
  assert.equal(r.dados[0].cancelado, true);
});

test('POST de compradores é consulta permitida; gravações no Firebird são bloqueadas', async () => {
  const { dispatch } = createDispatcher({ services: { 'mala-direta': {
    async compradoresCarradas(ids) { assert.deepEqual(ids, [7, 8]); return [{ favorecido: 12 }]; }
  } } });
  assert.deepEqual(await dispatch('POST', '/api/mala-direta/compradores-carradas', { body: { codigos: [7, 8] } }), { dados: [{ favorecido: 12 }] });
  for (const [method, url] of [['POST', '/api/clientes'], ['PUT', '/api/vendedores/12'],
    ['POST', '/api/pedidos-insercao-v2'], ['PUT', '/api/legado/pedidos/3/cliente'], ['POST', '/api/pagamentos'], ['DELETE', '/api/carradas/4']]) {
    assert.throws(() => assertReadOnly(method, url), error => error.status === 409 && error.pedidoNaoGravado === true);
  }
  assert.doesNotThrow(() => assertReadOnly('POST', '/api/sql-terminal/query'));
});

test('erro de PostgreSQL nunca aciona fetch nem depende da URL Cloudflare', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/services/legado/legadoBridge.service.js'), 'utf8');
  let fetchCount = 0;
  const failure = Object.assign(new Error('Consulta indisponível'), { status: 503 });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', 'fetch', 'process', 'URL', source)(
    dep => {
      assert.equal(dep, './postgres-leitura/dispatcher');
      return { dispatch: async (method, url) => {
        if (url === '/api/clientes') return { dados: [] };
        throw failure;
      } };
    }, mod, mod.exports, async () => { fetchCount++; throw Error('Rede proibida'); }, { env: {} }, URL
  );
  assert.deepEqual(await mod.exports.get('/api/clientes'), { dados: [] });
  await assert.rejects(mod.exports.get('/api/vendedores'), error => error === failure);
  assert.equal(fetchCount, 0);
});

test('clientes inexistentes preservam 404 e endpoints alheios seguem outro módulo', async () => {
  const { dispatch } = createDispatcher({ services: { clientes: { buscarCliente: async () => null } } });
  await assert.rejects(dispatch('GET', '/api/clientes/9'), error => error.status === 404);
  assert.equal(await dispatch('GET', '/api/outro-modulo'), undefined);
});
