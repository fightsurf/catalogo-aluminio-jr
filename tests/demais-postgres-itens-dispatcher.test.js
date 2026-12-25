'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFixture } = require('./helpers/favorecidosPg.fixture');
const { createDispatcher, assertReadOnly } = require('../src/services/legado/postgres-leitura/dispatcher');

test('itens e preços preservam preferência da tabela zero, filtros literais e item sem preço', async t => {
  const f = await createFixture(); t.after(() => f.close());
  await f.insert('PRODUTOSPRECO', { PRODUTOPRECO: 2, ITEM: 14, TABELAPRECO: 0, PRECO: '27.125', PRECOPROMOCAO: '25.5', UNIDADE: 'UN ' });
  await f.insert('PRODUTOSPRECO', { PRODUTOPRECO: 3, ITEM: 14, TABELAPRECO: 2, PRECO: '50' });
  await f.insert('ITENS', { ITEM: 99, DESCRICAO: "Peça %_D'Ávila", CODIGO: '00099 ', DESATIVADO: 'S ' });
  const service = f.loadService('itens');
  const item = await service.buscarItem('0014');
  assert.equal(item.item, 14); assert.equal(item.produtoPrecoId, 2); assert.equal(item.tabelaPrecoAtual, 0);
  assert.equal(item.precoAtual, 27.125); assert.equal(item.precoPromocionalAtual, 25.5); assert.equal(item.unidadePrecoAtual, 'UN');
  const noPrice = await service.buscarItem(99);
  assert.equal(noPrice.codigo, '00099'); assert.equal(noPrice.desativado, 'S'); assert.equal(noPrice.precoAtual, null);
  assert.equal(noPrice.produtoPrecoId, null); assert.equal(noPrice.unidadePrecoAtual, '');
  assert.equal((await service.listarItens({ descricao: '%_' })).length, 1);
  assert.equal((await service.listarItens({ descricao: "d'Ávila" }))[0].item, 99);
  assert.equal((await service.listarItens({ descricao: 'PANELA', limite: 1 })).length, 1);
  assert.deepEqual(await service.listarItens({ descricao: "' OR 1=1 --" }), []);
  await assert.rejects(service.buscarItem(9999), error => error.status === 404);
  await assert.rejects(service.buscarItem(-1), error => error.status === 400);
  assert.equal(f.errors.length, 0);
});

test('itens recusam cópia incompleta e não produzem lista vazia em falha de banco', async t => {
  const f = await createFixture(); t.after(() => f.close());
  const service = f.loadService('itens');
  await f.pg.query(`UPDATE migracao_web_firebird_v1.jobs SET tables =
    (SELECT jsonb_agg(CASE WHEN t->>'nome'='PRODUTOSPRECO' THEN jsonb_set(t,'{copied}','0') ELSE t END)
      FROM jsonb_array_elements(tables) t)`);
  await assert.rejects(service.listarItens({}), error => error.code === 'COPIA_POSTGRES_INCOMPLETA');
});

test('dispatcher entrega todos os contratos restantes e trata POST do painel como consulta', async () => {
  const calls = [];
  const record = (name, result) => async (...args) => { calls.push({ name, args }); return result; };
  const { dispatch } = createDispatcher({ services: {
    itens: { listarItens: record('items', [{ item: 14 }]), buscarItem: record('item', { item: 14 }) },
    funcionarios: { listar: record('employees', [{ id: 4, nome: 'José' }]), buscarPorId: record('employee', { id: 4, nome: 'José' }) },
    custos: { listarUltimosSalarios: record('cost', { total: 12.5 }) },
    'fechamento-mensal': { itensVendidosPorMes: record('month', { itens: [] }) },
    'termometro-vendas': { carregarVendasMensaisPorItem: record('sales', { itens: [] }),
      carregarHistoricoItem: record('history', { meses: [] }), carregarPainelCarradas: record('panel', { itens: [] }) },
  } });
  assert.deepEqual(await dispatch('GET', '/api/itens?descricao=panela&limite=20'), { total: 1, dados: [{ item: 14 }] });
  assert.deepEqual(calls.at(-1).args, [{ descricao: 'panela', limite: '20' }]);
  assert.deepEqual(await dispatch('GET', '/api/itens/0014'), { dado: { item: 14 } });
  assert.deepEqual(await dispatch('GET', '/api/funcionarios?ativo=S', { query: { nome: 'José' } }), [{ id: 4, nome: 'José' }]);
  assert.deepEqual(calls.at(-1).args, [{ ativo: 'S', nome: 'José' }]);
  assert.deepEqual(await dispatch('GET', '/api/funcionarios/4'), { id: 4, nome: 'José' });
  assert.deepEqual(await dispatch('GET', '/api/custos/salarios'), { success: true, data: { total: 12.5 } });
  assert.deepEqual(await dispatch('GET', '/api/fechamento-mensal/itens-vendidos?mes=12&ano=2026'), { dados: { itens: [] } });
  assert.deepEqual(calls.at(-1).args, [{ mes: '12', ano: '2026' }]);
  assert.deepEqual(await dispatch('GET', '/api/vendas/termometro-vendas/itens-mes', { query: { mes: 12, ano: 2026 } }), { dados: { itens: [] } });
  assert.deepEqual(await dispatch('GET', '/api/vendas/termometro-vendas/historico-item?item=14&meses=6'), { dados: { meses: [] } });
  const body = { mes: 12, ano: 2026, itens: [14, 19] };
  assert.deepEqual(await dispatch('POST', '/api/vendas/termometro-vendas/painel-carradas', { body }), { dados: { itens: [] } });
  assert.deepEqual(calls.at(-1).args, [body]);
  const missingEmployee = createDispatcher({ services: { funcionarios: { buscarPorId: async () => null } } });
  await assert.rejects(missingEmployee.dispatch('GET', '/api/funcionarios/999'), error => error.status === 404);
  for (const verb of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const url of ['/api/itens', '/api/funcionarios/4']) {
      await assert.rejects(dispatch(verb, url), error => error.code === 'FIREBIRD_SOMENTE_LEITURA');
    }
  }
});

test('bridge usa PostgreSQL para os novos acessos mesmo sem URL ou acesso à rede', async () => {
  const dispatcher = createDispatcher({ services: {
    funcionarios: { listar: async () => [] }, custos: { listarUltimosSalarios: async () => ({ total: 0 }) },
    'fechamento-mensal': { itensVendidosPorMes: async () => ({ itens: [] }) },
    'termometro-vendas': { carregarVendasMensaisPorItem: async () => ({ itens: [] }), carregarHistoricoItem: async () => ({ meses: [] }),
      carregarPainelCarradas: async () => { throw Object.assign(new Error('Banco indisponível'), { status: 503 }); } },
  } });
  const filename = path.join(__dirname, '../src/services/legado/legadoBridge.service.js');
  const module = { exports: {} }; let network = 0;
  new Function('require', 'module', 'exports', 'fetch', 'process', 'URL', fs.readFileSync(filename, 'utf8'))(
    () => dispatcher, module, module.exports, async () => { network++; throw Error('HTTP proibido'); }, { env: {} }, URL);
  assert.deepEqual(await module.exports.get('/api/funcionarios'), []);
  assert.deepEqual(await module.exports.get('/api/custos/salarios'), { success: true, data: { total: 0 } });
  assert.deepEqual(await module.exports.get('/api/fechamento-mensal/itens-vendidos', { mes: 12, ano: 2026 }), { dados: { itens: [] } });
  await module.exports.get('/api/vendas/termometro-vendas/itens-mes');
  await module.exports.get('/api/vendas/termometro-vendas/historico-item');
  await assert.rejects(module.exports.post('/api/vendas/termometro-vendas/painel-carradas', { itens: [14] }), error => error.status === 503);
  assert.equal(network, 0);
});

test('serviço de itens preserva DTO e bloqueia sincronismo antes de acessar Firebird ou mudar associação', async () => {
  const filename = path.join(__dirname, '../src/services/legado/itens/itens.service.js');
  const module = { exports: {} }; let network = 0, mutations = 0;
  const item = { item: 14, codigo: '014', descricao: 'Panela', precoAtual: 30, precoPromocionalAtual: null };
  new Function('require', 'module', 'exports', 'fetch', 'process', 'URL', fs.readFileSync(filename, 'utf8'))(
    name => {
      if (name.endsWith('/produto.service')) return { buscar: async () => ({ id: 1, nome: 'Panela', preco: 30 }),
        buscarPorItemLegado: async () => null, associarItemLegado: async () => { mutations++; }, transferirItemLegado: async () => { mutations++; } };
      if (name.endsWith('/itens.service')) return { listarItens: async () => [item], buscarItem: async () => item };
      if (name.endsWith('/dispatcher')) return { assertReadOnly };
      throw Error('Dependência inesperada: ' + name);
    }, module, module.exports, async () => { network++; throw Error('HTTP proibido'); }, { env: {} }, URL);
  const list = await module.exports.listarItens();
  assert.equal(list.total, 1); assert.equal(list.dados[0].item, 14); assert.equal(list.dados[0].precoAtual, 30);
  assert.equal((await module.exports.buscarItem('0014')).dado.codigo, '014');
  for (const action of [() => module.exports.atualizarDescricaoItem({ item: 14, descricao: 'Nova' }),
    () => module.exports.atualizarPrecoItem({ item: 14, preco: 40 }),
    () => module.exports.sincronizarDescricaoProduto({ produtoId: 1, item: 14 }),
    () => module.exports.associarProdutoAoItemLegado({ produtoId: 1, item: 14 }),
    () => module.exports.transferirAssociacaoProdutoAoItemLegado({ produtoId: 1, item: 14 })]) {
    await assert.rejects(action, error => error.code === 'FIREBIRD_SOMENTE_LEITURA');
  }
  assert.equal(network, 0); assert.equal(mutations, 0);
});
