'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFixture } = require('./helpers/favorecidosPg.fixture');
const { CONTRACT_HASH } = require('../src/services/legado/postgres-leitura/query');

const plain = value => JSON.parse(JSON.stringify(value));

test('FAVORECIDOS read services execute against a real PostgreSQL engine', async t => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const services = Object.fromEntries(['cadastros', 'pedidos', 'pedidos-cliente', 'carradas', 'pagamentos',
    'cheques', 'dashboard-pedidos', 'mala-direta', 'performance-vendas', 'performance-expedicao']
    .map(name => [name, fixture.loadService(name, { 'node:crypto': require('node:crypto') })]));
  const { executor, today, dateBR } = fixture;
  const [ano, mes] = today.split('-').map(Number);
  async function sqlTest(name, run) {
    await t.test(name, async () => {
      const firstError = fixture.errors.length;
      try { await run(); }
      catch (error) {
        for (const detail of fixture.errors.slice(firstError)) t.diagnostic(JSON.stringify({ code: detail.code, message: detail.message, position: detail.position }));
        throw error;
      }
    });
  }

  await sqlTest('native client projection, Latin1 fallback, null geography and negative IDs', async () => {
    const rows = await executor.query('SELECT F.* FROM FAVORECIDOS F ORDER BY F.FAVORECIDO');
    assert.equal(rows.length, 9);
    assert.equal(rows[0].favorecido, -9);
    assert.equal(rows.find(row => row.favorecido === 101).nome, "José %_D'Ávila");
    assert.equal(rows.find(row => row.favorecido === 102).cidade, null);
    assert.equal(rows.find(row => row.favorecido === 201).nome, 'João Vendedor');
    assert.equal(rows.find(row => row.favorecido === 301).nome, 'Fábrica Ç Teste');
    assert.equal(rows.find(row => row.favorecido === 201).comissao, 5.5);
    assert.ok(rows.every(row => !Object.hasOwn(row, 'dados') && !Object.hasOwn(row, 'senha')));
  });

  await sqlTest('customer, salesperson and supplier filters preserve their distinct categories', async () => {
    const s = services.cadastros;
    assert.deepEqual(plain(await s.listarVendedores()).map(row => row.favorecido), [201]);
    assert.deepEqual(plain(await s.listarVendedores({ status: 'todos', nome: 'Vendedor', limite: 10 })).map(row => row.favorecido), [201, 202]);
    assert.equal((await s.buscarVendedor(201)).comissao, 5.5);
    assert.equal(await s.buscarVendedor(301), null);
    assert.equal((await s.listarClientesPorNome('José'))[0].favorecido, 101);
    assert.deepEqual(plain(await s.listarFornecedores()).map(row => row.codigo), [301, 302]);
    assert.equal((await s.listarFornecedores({ codigo: 302 }))[0].ativo, false);
    assert.deepEqual(plain(await s.listarFornecedores({ apos: 301, limite: 1 })).map(row => row.codigo), [302]);
    assert.deepEqual(plain(await s.listarFornecedoresEncaminhamento()).map(row => row.id), [301]);
    assert.deepEqual(plain(await s.listarClientesPorNome("' OR 1=1 --")), []);
  });

  await sqlTest('orders with number, client and date filters keep joined identities', async () => {
    const s = services.pedidos;
    const rows = await s.pesquisarPedidos({ numero: '0010', cliente: 'José', data: today });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].favorecido, 101);
    assert.equal(rows[0].v_nome, 'João Vendedor');
    const detail = await s.buscarDetalheEdicaoPedido(10);
    assert.equal(detail.cliente.favorecido, 101);
    assert.equal(detail.carradaAtual.codigo, 20);
    assert.equal(detail.total, 100);
    const first = fixture.calls.length;
    const somenteItens = await s.buscarDetalheEdicaoPedido(10, undefined, { somenteItens: true });
    assert.deepEqual(plain(somenteItens), plain({ itens: detail.itens, carradaAtual: detail.carradaAtual }));
    assert.equal(fixture.calls.slice(first).filter(c => /^WITH /.test(c.sql)).length, 2);
    assert.ok(fixture.calls.slice(first).filter(c => /^WITH /.test(c.sql)).every(c => !c.sql.includes('favorecidos AS')));
    assert.equal(await s.buscarDetalheEdicaoPedido(999, undefined, { somenteItens: true }), null);

    assert.equal((await s.buscarPedidoPorId(999)), null);
    assert.ok((await s.listarCarradasDisponiveisParaPedido(10)).carradas.some(item => item.codigo === 20));
  });

  await sqlTest('customer order history and purchase profile exclude cancelled records', async () => {
    const s = services['pedidos-cliente'];
    assert.equal((await s.buscarClientePorFavorecido(101))[0].nome, "José %_D'Ávila");
    const orders = await s.listarPedidosPorCliente(101);
    assert.deepEqual(orders.map(row => row.saida).sort((a, b) => a - b), [10, 11]);
    assert.equal(orders.find(row => row.saida === 10).totalPago, 50);
    assert.equal((await s.listarPedidosPorCliente(101, { incluirCancelados: true })).length, 3);
    const profile = await s.buscarPerfilComprasCliente(101);
    assert.equal(profile.totalPedidos, 2);
    assert.equal(profile.totalUnidades, 4);
    assert.equal(profile.itemMaisComprado.item, 14);
    assert.equal(profile.itemMaisComprado.quantidade, 3);
  });

  await sqlTest('load selection, production summaries and detail execute their SQL', async () => {
    const s = services.carradas;
    assert.deepEqual(plain(await s.listarPedidosPorCliente(101)), [], 'Already assigned orders are not offered again');
    assert.ok((await s.listarPedidosPorCliente(102)).length);
    assert.ok((await s.listarPedidosPorData(today)).length);
    assert.ok((await s.listarPedidosPorNumero('0014')).length);
    assert.equal((await s.listarCarradas()).length, 2);
    assert.ok(Array.isArray(await s.listarCarradasDisponiveis(20, 120)));
    assert.ok((await s.listarCarradasComResumoProducao({ codigos: [20], dias: 120 })).length);
    assert.ok((await s.listarCarradasDetalhesProducao({ codigos: [20] })).length);
    const detail = await s.buscarDetalheCarrada(20);
    assert.ok(detail);
  });

  await sqlTest('payment links combine direct and legacy payments without mixing another customer', async () => {
    const s = services.pagamentos;
    const detail = await s.buscarDetalhePedidoComPagamentos({ empresa: -1, saida: 10, pdv: 0 });
    const linkAntigo = { empresa: '-1', saida: '10', pdv: '0' };
    assert.equal(await s.numeroDoLinkAntigo(linkAntigo), '0010');
    assert.equal(await s.numeroDoLinkAntigo({ ...linkAntigo, pdv: '1' }), null);
    assert.equal(await s.numeroDoLinkAntigo({ ...linkAntigo, saida: '10x' }), null);
    const direto = await s.buscarDetalhePedidoComPagamentos({ numero: '0010' });
    assert.deepEqual(plain(direto), plain(detail));
    assert.equal(await s.buscarDetalhePedidoComPagamentos({ numero: '001' }), null);
    assert.equal(await s.buscarDetalhePedidoComPagamentos({ numero: '10' }), null);
    assert.equal(detail.pedido.favorecido, 101);
    assert.equal(detail.resumo.totalPago, 50);
    assert.equal(detail.resumo.saldoRestante, 50);
    assert.equal(detail.pagamentos.length, 2);
    assert.ok((await s.listarPedidosPorCliente(101)).length);
    assert.ok((await s.listarPedidosPorData(today)).length);
    assert.ok((await s.listarPedidosPorNumero('0010')).length);
    const settled = await s.listarPagamentosRealizados({ dataInicial: today, dataFinal: today, cliente: 'José', valorInicial: '39,00', valorFinal: '41,00' });
    assert.equal(settled.length, 1);
    assert.equal(settled[0].valor, 40);
  });

  await sqlTest('cheques preserve literal percent, underscore, apostrophes and all date/value filters', async () => {
    const rows = await services.cheques.listarCheques({ codigo: 901, codVenda: 500, numeroPedido: '0010',
      cliente: "José %_D'Ávila", vendedor: 'João', titularCheque: 'Titular João', numeroCheque: 'CH%_001',
      pago: 'N', vencimentoInicial: today, vencimentoFinal: today, pagamentoInicial: today, pagamentoFinal: today,
      valorMin: '9,99', valorMax: '10,01', fornecedorEncaminhamento: 'inativo com cheque',
      chequeEncaminhaCod: 60, chequeEncaminhadoDescricao: 'Repasse Ç', encaminhamentoInicial: today, encaminhamentoFinal: today });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].codigo, 901);
    assert.equal(rows[0].fornecedorEncaminhamento, 'Fornecedor inativo com cheque');
    assert.deepEqual(plain(await services.cheques.listarCheques({ cliente: "' OR 1=1 --" })), []);
  });

  await sqlTest('dashboard and mail audience aggregates use numeric results and migrated relationships', async () => {
    const dashboard = await services['dashboard-pedidos'].obterDashboardPedidos();
    const order = dashboard.pedidos.find(item => item.saida === 10);
    assert.equal(order.totalPago, 50);
    assert.equal(order.cliente.favorecido, 101);
    assert.equal(order.vendedor.favorecido, 201);
    assert.equal(dashboard.carradas.find(item => item.codigo === 20).qtdePedidos, 2);
    const s = services['mala-direta'];
    assert.ok(await s.inicioHistorico(14));
    for (const months of [0, 6]) {
      const audience = await s.compradores(14, months);
      assert.equal(audience.length, 1);
      assert.equal(audience[0].favorecido, 101);
      assert.equal(audience[0].quantidade, 3);
      assert.equal(audience[0].pedidos, 2);
    }
    assert.equal((await s.carradas()).length, 2);
    const loads = await s.compradoresCarradas([20, 20]);
    assert.equal(loads.length, 1);
    assert.equal(loads[0].quantidade, 4);
  });

  await sqlTest('daily and monthly sales and expedition reports execute all read branches', async () => {
    const sales = services['performance-vendas'];
    const expedition = services['performance-expedicao'];
    assert.equal((await sales.listarPedidosDoDia({ data: today })).data, today);
    assert.equal((await sales.listarPedidosDoDia({ data: dateBR })).data, today);
    assert.ok((await sales.carregarPerformanceMensal({ mes, ano })).atual);
    assert.equal((await expedition.listarPedidosDoDia({ data: today })).data, today);
    assert.ok((await expedition.carregarPerformanceMensal({ mes, ano })).atual);
    for (const periodo of ['semana_corrente', 'semana_passada']) assert.ok(await expedition.listarPedidosSemExpedicaoSemanas({ periodo }));
    // Os saldos agora exigem o mapa e a auditoria operacionais. A venda
    // sintética de outro cliente deve permanecer em revisão, sem quitação.
    await fixture.pg.exec(`
      CREATE SCHEMA erp_operacional;
      CREATE TABLE erp_operacional.pedidos_v2(numero_pedido int,numero text,data date,favorecido int,situacao text,tipopadrao int,total numeric,saida_compat int);
      CREATE TABLE erp_operacional.mapa_numero_pedido(empresa_origem int,saida_origem int,pdv_origem int,numero_pedido int,numero_original text);
      CREATE TABLE erp_operacional.pagamentos_v2(codigo int,numero_pedido int,cliente_id int,valor numeric,classificacao text);
      CREATE TABLE erp_operacional.auditoria_vinculos_financeiros_v2(codigo int,revisao_cliente text);
      INSERT INTO erp_operacional.pedidos_v2 VALUES(10,'0010',CURRENT_DATE,101,'N',1,100,NULL),(13,'0013',CURRENT_DATE,103,'N',1,10,NULL);
      INSERT INTO erp_operacional.mapa_numero_pedido VALUES(-1,10,0,10,'0010'),(-1,13,0,13,'0013');
      INSERT INTO erp_operacional.pagamentos_v2 VALUES(900,10,101,40,'direto'),(901,10,101,10,'via_venda'),(902,10,102,80,'via_venda');
      INSERT INTO erp_operacional.auditoria_vinculos_financeiros_v2 VALUES(901,'cliente_coincidente'),(902,'cliente_distinto_revisar');
    `);
    const financeiro = require('../src/services/legado/postgres-leitura/pedidos-cliente-financeiro-v2.service');
    const expeditionV2 = fixture.loadService('performance-expedicao', {
      './pedidos-cliente-financeiro-v2.service': {conferir: lista => financeiro.conferir(lista,fixture.pg)},
      '../clientes-creditos/clientes-creditos.service': {aplicarBaixasEmPedidos:async lista => lista}
    });
    const pending = await expeditionV2.listarExpedidosPagamentoPendente();
    const order = pending.pedidos.find(item => item.saida === 10);
    assert.ok(order);
    assert.equal(order.total_pago, null);
    assert.equal(order.valor, null);
    assert.equal(order.em_revisao, true);
    assert.equal(pending.pedidos.find(item => item.saida === 13).valor, 10);
    assert.equal(pending.total_pendente, null);
  });

  await sqlTest('incomplete related copy fails closed and the next complete query recovers', async () => {
    const states = fixture.tableStates.map(state => state.nome === 'SAIDAS' ? { ...state, copied: 0 } : state);
    await fixture.pg.query('UPDATE migracao_web_firebird_v1.jobs SET tables=$1 WHERE contract_hash=$2', [states, CONTRACT_HASH]);
    await assert.rejects(executor.query('SELECT COUNT(*) FROM SAIDAS'), error => error.code === 'COPIA_POSTGRES_INCOMPLETA');
    await fixture.pg.query('UPDATE migracao_web_firebird_v1.jobs SET tables=$1 WHERE contract_hash=$2', [fixture.tableStates, CONTRACT_HASH]);
    assert.equal((await executor.query('SELECT COUNT(*) AS total FROM SAIDAS'))[0].total, 5);
    assert.ok(fixture.calls.some(call => call.sql === 'BEGIN READ ONLY'));
    assert.ok(fixture.calls.some(call => call.sql === 'ROLLBACK'));
  });
});
