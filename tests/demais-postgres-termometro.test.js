'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFixture } = require('./helpers/favorecidosPg.fixture');
const plain = value => JSON.parse(JSON.stringify(value));

async function sale(f, id, date, quantity, price, options = {}) {
  const empresa = options.empresa ?? -1, pdv = options.pdv ?? 0;
  await f.insert('SAIDAS', { EMPRESA: empresa, SAIDA: id, PDV: pdv,
    NUMERO: String(id), DATA: date, FAVORECIDO: 101, VENDEDOR: 201,
    TOTAL: quantity * price, TIPOPADRAO: options.tipo ?? 1, SITUACAO: options.situacao ?? 'N' });
  await f.insert('SAIDASITENS', { EMPRESA: empresa, SAIDA: id, PDV: pdv,
    SAIDAITEM: id * 10 + pdv, ITEM: options.item ?? 14, QUANTIDADE: quantity,
    PRECO: price, SUBTOTALITEM: quantity * price, SEQUENCIA: 1,
    DESCRICAO: options.descricao ?? 'Café Ç Teste', SITUACAO: options.situacaoItem ?? 'N' });
}

async function load(f, code, date, links) {
  await f.insert('GEORGE_CARRADA', { CODIGO: code, DATA: date, MOTORISTA: 'Rota sintética', ANALISADO: 'N' });
  for (const [link, saida, empresa = -1, pdv = 0] of links) {
    await f.insert('GEORGE_CARRADA_PEDIDOS', { CODIGO: link, CODIGO_CARRADA: code,
      EMPRESA: empresa, PDV: pdv, SAIDA: saida, NUMERO: String(saida), ENTREGA: 'N' });
  }
}

test('termômetro mensal preserva totais, descrições, cancelamentos e calendário padrão', async t => {
  const f = await createFixture(); t.after(() => f.close());
  const service = f.loadService('termometro-vendas');
  const result = plain(await service.carregarVendasMensaisPorItem());
  const [ano, mes] = f.today.split('-').map(Number);
  assert.deepEqual(result.periodo, { mes, ano, data_inicial: f.today.slice(0, 8) + '01' });
  assert.deepEqual(result.totais, { itens_distintos: 2, quantidade_vendida: 4, valor_total: 150 });
  assert.deepEqual(result.itens, [
    { item: 14, descricao: 'Panela pressão', quantidade: 3, valor_total: 110, quantidade_pedidos: 2 },
    // A descrição vazia é distinta de NULL no contrato legado.
    { item: 19, descricao: '', quantidade: 1, valor_total: 40, quantidade_pedidos: 1 },
  ]);
  assert.match(result.regra, /SAIDAS\.DATA/);
  assert.equal(f.errors.length, 0);
});

test('vendas mensais incluem pedidos sem carrada e respeitam limites exatos do mês', async t => {
  const f = await createFixture(); t.after(() => f.close());
  const service = f.loadService('termometro-vendas');
  await sale(f, 5010, '2019-12-31', 10, 10);
  await sale(f, 5011, '2020-01-01', 2, 10);
  await sale(f, 5012, '2020-01-31', 3, 20);
  await sale(f, 5013, '2020-02-01', 20, 10);
  await sale(f, 5014, '2020-01-15', 100, 10, { empresa: 2 });
  await sale(f, 5015, '2020-01-15', 100, 10, { pdv: 1 });
  await sale(f, 5016, '2020-01-15', 100, 10, { tipo: 2 });
  await sale(f, 5017, '2020-01-15', 100, 10, { situacao: 'C' });
  await sale(f, 5018, '2020-01-15', 100, 10, { situacaoItem: 'C' });
  const result = plain(await service.carregarVendasMensaisPorItem({ mes: '1', ano: '2020' }));
  assert.deepEqual(result.totais, { itens_distintos: 1, quantidade_vendida: 5, valor_total: 80 });
  assert.deepEqual(result.itens, [{ item: 14, descricao: 'Café Ç Teste', quantidade: 5,
    valor_total: 80, quantidade_pedidos: 2 }]);
  const executed = f.calls.find(call => call.sql.includes('AS QUANTIDADE_PEDIDOS'));
  assert.deepEqual(Array.from(executed.params), [-1, 0, '2020-01-01', '2020-02-01']);
  assert.equal(f.errors.length, 0);
});

test('histórico agrega meses e preço ponderado sem depender de carrada', async t => {
  const f = await createFixture(); t.after(() => f.close());
  const service = f.loadService('termometro-vendas');
  await sale(f, 5100, '2019-10-31', 20, 10);
  await sale(f, 5101, '2019-11-01', 2, 10);
  await sale(f, 5102, '2019-12-31', 4, 20);
  await sale(f, 5103, '2020-01-01', 1, 50);
  await sale(f, 5104, '2020-01-31', 3, 30);
  await sale(f, 5105, '2020-02-01', 20, 10);
  await sale(f, 5106, '2020-01-15', 500, 10, { situacaoItem: 'C' });
  await sale(f, 5107, '2020-01-15', 500, 10, { item: 19 });
  const result = plain(await service.carregarHistoricoItem({ item: 14, mes: 1, ano: 2020, meses: 3 }));
  assert.deepEqual(result, { item: 14, periodo: { mes: 1, ano: 2020, meses: 3 }, meses: [
    { ano: 2019, mes: 11, quantidade: 2, valor_total: 20, preco_medio: 10, preco_min: 10, preco_max: 10, quantidade_pedidos: 1 },
    { ano: 2019, mes: 12, quantidade: 4, valor_total: 80, preco_medio: 20, preco_min: 20, preco_max: 20, quantidade_pedidos: 1 },
    { ano: 2020, mes: 1, quantidade: 4, valor_total: 140, preco_medio: 35, preco_min: 30, preco_max: 50, quantidade_pedidos: 2 },
  ] });
  const executed = f.calls.find(call => call.sql.includes('AS PRECO_MEDIO'));
  assert.deepEqual(Array.from(executed.params), [-1, 0, 14, '2019-11-01', '2020-02-01']);
  assert.equal(f.errors.length, 0);
});

test('painel usa mês da carrada e somente vínculo mais recente, inclusive fora do período', async t => {
  const f = await createFixture(); t.after(() => f.close());
  const service = f.loadService('termometro-vendas');
  await sale(f, 5200, '2020-05-01', 2, 10); // Data da venda fora; carrada em janeiro.
  await sale(f, 5201, '2020-01-15', 3, 10); // Movido de dezembro para fevereiro.
  await sale(f, 5202, '2020-01-15', 4, 10); // Movido de janeiro para março: fora.
  await sale(f, 5203, '2020-01-15', 77, 10); // Sem carrada: não entra neste painel.
  await sale(f, 5204, '2020-01-15', 100, 10, { situacao: 'C' });
  await sale(f, 5205, '2020-01-15', 100, 10, { situacaoItem: 'C' });
  await sale(f, 5206, '2020-01-15', 5, 10, { item: 19 });
  await load(f, 800, '2019-12-31 23:59:59.9999', [[8000, 5201], [8001, 5206]]);
  await load(f, 801, '2020-01-01 00:00:00', [[8010, 5200], [8011, 5202], [8012, 5204], [8013, 5205]]);
  await load(f, 802, '2020-02-29 23:59:59.9999', [[8020, 5201]]);
  await load(f, 803, '2020-03-01 00:00:00', [[8030, 5202]]);
  // Um vínculo mais alto em outra empresa não pode esconder o pedido correto.
  await load(f, 804, '2020-03-01 00:00:00', [[8040, 5200, 99, 0]]);
  const result = plain(await service.carregarPainelCarradas({ mes: 1, ano: 2020, itens: [14, '14', 19] }));
  assert.deepEqual(result.periodos, [{ ano: 2019, mes: 12 }, { ano: 2020, mes: 1 }, { ano: 2020, mes: 2 }]);
  assert.deepEqual(result.itens.sort((a, b) => a.mes - b.mes), [
    { item: 14, mes: 1, ano: 2020, quantidade: 2 },
    { item: 14, mes: 2, ano: 2020, quantidade: 3 },
    { item: 19, mes: 12, ano: 2019, quantidade: 5 },
  ]);
  assert.match(result.regra, /vínculo mais recente/);
  const executed = f.calls.find(call => call.sql.includes('ultimo_vinculo AS'));
  assert.deepEqual(Array.from(executed.params), [-1, 0, '2019-12-01', '2020-03-01', 14, 19]);
  assert.equal(f.errors.length, 0);
});

test('filtros inválidos e lista vazia são resolvidos antes de abrir consulta', async t => {
  const f = await createFixture(); t.after(() => f.close());
  const service = f.loadService('termometro-vendas');
  await assert.rejects(service.carregarVendasMensaisPorItem({ mes: 13 }), /Mês inválido/);
  await assert.rejects(service.carregarHistoricoItem({ item: 0 }), /Item inválido/);
  await assert.rejects(service.carregarHistoricoItem({ item: 14, ano: 1999 }), /Ano inválido/);
  await assert.rejects(service.carregarHistoricoItem({ item: 14, meses: 37 }), /Quantidade de meses inválida/);
  await assert.rejects(service.carregarPainelCarradas({ itens: '14' }), /até 500/);
  await assert.rejects(service.carregarPainelCarradas({ itens: Array(501).fill(14) }), /até 500/);
  assert.deepEqual(plain(await service.carregarPainelCarradas({ mes: 12, ano: 2020, itens: [] })),
    { periodos: [{ ano: 2020, mes: 11 }, { ano: 2020, mes: 12 }, { ano: 2021, mes: 1 }], itens: [] });
  assert.equal(f.calls.length, 0);
});

test('termômetro falha quando a cópia necessária está incompleta, sem resultado vazio', async t => {
  const f = await createFixture(); t.after(() => f.close());
  const service = f.loadService('termometro-vendas');
  const states = f.tableStates.map(row => row.nome === 'SAIDASITENS' ? { ...row, copied: 0 } : row);
  await f.pg.query('UPDATE migracao_web_firebird_v1.jobs SET tables = $1', [states]);
  await assert.rejects(service.carregarVendasMensaisPorItem(), error => error.code === 'COPIA_POSTGRES_INCOMPLETA');
  await assert.rejects(service.carregarHistoricoItem({ item: 14 }), error => error.code === 'COPIA_POSTGRES_INCOMPLETA');
  await assert.rejects(service.carregarPainelCarradas({ itens: [14] }), error => error.code === 'COPIA_POSTGRES_INCOMPLETA');
});
