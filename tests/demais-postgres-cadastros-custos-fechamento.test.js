'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFixture } = require('./helpers/favorecidosPg.fixture');
const { CONTRACT_HASH } = require('../src/services/legado/postgres-leitura/query');
const plain = value => JSON.parse(JSON.stringify(value));

async function recount(fixture) {
  for (const state of fixture.tableStates) {
    const { rows: [{ total }] } = await fixture.pg.query(`SELECT COUNT(*)::integer AS total FROM ${fixture.SCHEMA}."${state.nome}"`);
    Object.assign(state, { total, copied: total, verified: total });
  }
  await fixture.pg.query('UPDATE migracao_web_firebird_v1.jobs SET tables=$1 WHERE contract_hash=$2', [fixture.tableStates, CONTRACT_HASH]);
}

test('funcionários e custos consultam as cópias privadas com os filtros e contratos originais', async t => {
  const f = await createFixture({ tables: ['FUNCIONARIOS', 'GEORGE_FUNC_SAL_REG'] });
  t.after(() => f.close());
  await f.pg.exec("CREATE TABLE public.funcionarios(id integer PRIMARY KEY,nome text); INSERT INTO public.funcionarios VALUES(1,'CADASTRO NATIVO PRESERVADO');");
  await f.insert('FUNCIONARIOS', { FUNCIONARIO: 1, CODIGO: '0001', NOME: " José %_D'Ávila ", ATIVO: 1 });
  await f.insert('FUNCIONARIOS', { FUNCIONARIO: 2, CODIGO: '0002', NOME: 'Ana inativa', ATIVO: 0 });
  await f.insert('FUNCIONARIOS', { FUNCIONARIO: 3, CODIGO: null, NOME: 'Sem cálculo', ATIVO: 1 });
  await f.insert('FUNCIONARIOS', { FUNCIONARIO: 4, CODIGO: null, NOME: null, ATIVO: null });
  await f.insert('FUNCIONARIOS', { FUNCIONARIO: 5, CODIGO: '0005', NOME: 'C:\\Estoque', ATIVO: 1 });
  const [year, month] = f.today.split('-').map(Number);
  const previous = `${month === 1 ? year - 1 : year}-${String(month === 1 ? 12 : month - 1).padStart(2, '0')}-15`;
  await f.insert('GEORGE_FUNC_SAL_REG', { CODIGO: 1, FUNCIONARIO: 1, DATA: previous, VALOR_PGTO: '999.99' });
  await f.insert('GEORGE_FUNC_SAL_REG', { CODIGO: 2, FUNCIONARIO: 1, DATA: f.today, VALOR_PGTO: '1200.00' });
  await f.insert('GEORGE_FUNC_SAL_REG', { CODIGO: 3, FUNCIONARIO: 1, DATA: f.today, VALOR_PGTO: '50.00' });
  await f.insert('GEORGE_FUNC_SAL_REG', { CODIGO: 4, FUNCIONARIO: 2, DATA: previous, VALOR_PGTO: '825.25' });
  await f.insert('GEORGE_FUNC_SAL_REG', { CODIGO: 5, FUNCIONARIO: 2, DATA: previous, VALOR_PGTO: null });
  await recount(f);
  const employees = f.loadService('funcionarios'), costs = f.loadService('custos');

  await t.test('nomes Latin1, código com zeros, NULL e funcionários inativos mantêm o DTO', async () => {
    const rows = plain(await employees.listar());
    assert.equal(rows.length, 5);
    assert.deepEqual(rows[0], { funcionario: 4, codigo: null, nome: '', ativo: false });
    assert.deepEqual(plain(await employees.buscarPorId('0001')), { funcionario: 1, codigo: '0001', nome: "José %_D'Ávila", ativo: true });
    assert.equal(await employees.buscarPorId(999), null);
    assert.deepEqual(plain(await employees.listar({ ativo: 'não' })).map(row => row.funcionario), [2]);
    assert.equal((await employees.listar({ ativo: 'sim' })).length, 3);
    assert.deepEqual((await f.pg.query('SELECT * FROM public.funcionarios')).rows, [{ id: 1, nome: 'CADASTRO NATIVO PRESERVADO' }]);
  });

  await t.test('filtros vinculados preservam LIKE legado, apóstrofo e barra invertida', async () => {
    assert.equal((await employees.listar({ nome: 'josé' })).length, 1);
    assert.equal((await employees.listar({ nome: "D'Ávila" })).length, 1);
    assert.equal((await employees.listar({ nome: 'C:\\Estoque' })).length, 1);
    assert.equal((await employees.listar({ nome: "%' OR 1=1 --" })).length, 0);
    const select = f.calls.filter(call => /^WITH /i.test(call.sql)).at(-1);
    assert.ok(select.params.includes("%%' OR 1=1 --%"));
    assert.ok(!select.sql.includes("OR 1=1 --"));
  });

  await t.test('custos somam somente a última referência por funcionário e incluem inativos', async () => {
    const result = plain(await costs.listarUltimosSalarios());
    assert.equal(result.total, 2075.25);
    assert.equal(result.quantidade_funcionarios, 5);
    assert.equal(result.atualizados_mes_atual, 1);
    assert.equal(result.referencia_anterior, 1);
    assert.equal(result.sem_calculo, 3);
    assert.equal(result.referencia_mais_recente, f.today);
    assert.deepEqual(result.funcionarios.find(row => row.funcionario === 1), {
      funcionario: 1, nome: "José %_D'Ávila", referencia: f.today, valor_salario: 1250, calculado: true
    });
    assert.equal(result.funcionarios.find(row => row.funcionario === 2).valor_salario, 825.25);
    assert.equal(result.funcionarios.find(row => row.funcionario === 3).referencia, null);
  });

  await t.test('entradas inválidas falham antes do SQL e cópia incompleta não consulta a fábrica', async () => {
    const calls = f.calls.length;
    await assert.rejects(employees.listar({ ativo: 'talvez' }), /Status ativo inválido/);
    await assert.rejects(employees.buscarPorId(0), /Código de funcionário inválido/);
    assert.equal(f.calls.length, calls);
    const state = f.tableStates.find(row => row.nome === 'GEORGE_FUNC_SAL_REG');
    state.copied--;
    await f.pg.query('UPDATE migracao_web_firebird_v1.jobs SET tables=$1', [f.tableStates]);
    await assert.rejects(costs.listarUltimosSalarios(), { code: 'COPIA_POSTGRES_INCOMPLETA' });
    assert.equal(f.errors.length, 0);
    assert.ok(f.calls.some(call => call.sql === 'BEGIN READ ONLY'));
  });
});

test('fechamento mensal mantém a regra por data da carrada e os totais do legado', async t => {
  const f = await createFixture();
  t.after(() => f.close());
  for (const name of ['GEORGE_CARRADA', 'GEORGE_CARRADA_PEDIDOS', 'SAIDAS', 'SAIDASITENS', 'ITENS']) {
    await f.pg.exec(`DELETE FROM ${f.SCHEMA}."${name}"`);
  }
  for (const [code, date] of [[1, '2026-01-01 00:00:00'], [2, '2026-01-31 23:59:59.9999'],
    [3, '2025-12-31 23:59:59'], [4, '2026-02-01 00:00:00'], [5, '2026-01-15 12:00:00']]) {
    await f.insert('GEORGE_CARRADA', { CODIGO: code, DATA: date, MOTORISTA: `São José ${code}` });
  }
  for (const [id, status, total] of [[100, 'N', 60], [101, 'C', 999], [102, null, 999], [103, 'N', 1000]]) {
    await f.insert('SAIDAS', { EMPRESA: -1, SAIDA: id, PDV: 0, NUMERO: String(id).padStart(5, '0'), SITUACAO: status, TOTAL: total, DATA: '2020-01-01' });
  }
  for (const [code, load, sale] of [[1, 1, 100], [2, 2, 101], [3, 2, 102], [4, 3, 103], [5, 4, 103]]) {
    await f.insert('GEORGE_CARRADA_PEDIDOS', { CODIGO: code, CODIGO_CARRADA: load, EMPRESA: -1, SAIDA: sale, PDV: 0 });
  }
  await f.insert('ITENS', { ITEM: 7, DESCRICAO: 'Caldeirão' });
  await f.insert('ITENS', { ITEM: 8, DESCRICAO: 'Descrição de cadastro' });
  await f.insert('SAIDASITENS', { SAIDAITEM: 1, SAIDA: 100, ITEM: 7, QUANTIDADE: '2.5', SUBTOTALITEM: '60', DESCRICAO: null, SITUACAO: 'N' });
  // O relatório antigo filtra o cancelamento do pedido, não dos itens.
  await f.insert('SAIDASITENS', { SAIDAITEM: 2, SAIDA: 100, ITEM: 8, QUANTIDADE: '1', SUBTOTALITEM: '5', DESCRICAO: '', SITUACAO: 'C' });
  await f.insert('SAIDASITENS', { SAIDAITEM: 3, SAIDA: 101, ITEM: 7, QUANTIDADE: '999', SUBTOTALITEM: '999', DESCRICAO: 'Pedido cancelado' });
  await f.insert('SAIDASITENS', { SAIDAITEM: 4, SAIDA: 102, ITEM: 7, QUANTIDADE: '999', SUBTOTALITEM: '999', DESCRICAO: 'Situação NULL' });
  await f.insert('SAIDASITENS', { SAIDAITEM: 5, SAIDA: 103, ITEM: 7, QUANTIDADE: '999', SUBTOTALITEM: '1000', DESCRICAO: 'Fora do mês' });
  await recount(f);
  const service = f.loadService('fechamento-mensal');
  const result = plain(await service.itensVendidosPorMes({ mes: 1, ano: 2026 }));
  assert.deepEqual(result.periodo, { mes: 1, ano: 2026, data_inicial: '2026-01-01', regra: 'Itens vendidos contados pela data da carrada.' });
  assert.deepEqual(result.totais, { quantidade_carradas: 3, quantidade_pedidos: 1, quantidade_itens_vendidos: 3.5, valor_total_itens: 65, valor_total_vendido: 60 });
  assert.deepEqual(result.carradas.map(row => row.codigo), [1, 5, 2]);
  assert.equal(result.carradas[1].quantidade_pedidos, 0);
  assert.deepEqual(result.itens, [
    { item: 7, descricao: 'Caldeirão', quantidade: 2.5, valor_total: 60, preco_medio: 24, quantidade_pedidos: 1 },
    { item: 8, descricao: '', quantidade: 1, valor_total: 5, preco_medio: 5, quantidade_pedidos: 1 }
  ]);
  const queries = f.calls.filter(call => /^WITH /i.test(call.sql));
  assert.equal(queries.length, 3);
  assert.ok(queries.every(call => call.params[0] === '2026-01-01' && call.params[1] === '2026-02-01'));
  const december = plain(await service.itensVendidosPorMes({ mes: 12, ano: 2025 }));
  assert.equal(december.totais.quantidade_carradas, 1);
  assert.equal(december.totais.valor_total_vendido, 1000);
  const empty = plain(await service.itensVendidosPorMes({ mes: 11, ano: 2025 }));
  assert.equal(empty.totais.quantidade_carradas, 0); assert.deepEqual(empty.itens, []);
  const count = f.calls.length;
  await assert.rejects(service.itensVendidosPorMes({ mes: 13, ano: 2026 }), /Mês inválido/);
  await assert.rejects(service.itensVendidosPorMes({ mes: 1, ano: 1999 }), /Ano inválido/);
  assert.equal(f.calls.length, count);
  assert.equal(f.errors.length, 0);
});
