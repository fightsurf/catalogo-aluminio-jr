'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { PGlite } = require('@electric-sql/pglite');

const serviceRoot = path.join(__dirname, '../src/services/legado/postgres-leitura');
const contract = require('../src/services/admin/migracao-firebird/contrato.json');

// O teste executa o SQL dos serviços em PostgreSQL local com dados sintéticos.
// O adaptador de produção resolve as relações importadas; aqui elas já estão
// projetadas como texto/números, permitindo testar JOINs, filtros e os DTOs.
function markers(sql) {
  let quoted = false;
  let count = 0;
  let result = '';
  for (let index = 0; index < sql.length; index++) {
    const char = sql[index];
    if (char === "'") {
      if (quoted && sql[index + 1] === "'") {
        result += "''";
        index++;
        continue;
      }
      quoted = !quoted;
    }
    result += !quoted && char === '?' ? `$${++count}` : char;
  }
  return result;
}

function loadService(name, executor) {
  const filename = path.join(serviceRoot, `${name}.service.js`);
  const instance = new Module(filename, module);
  instance.filename = filename;
  instance.require = dependency => {
    assert.equal(dependency, './query', 'os serviços só devem depender da consulta PostgreSQL');
    return executor;
  };
  instance._compile(fs.readFileSync(filename, 'utf8'), filename);
  return instance.exports;
}

async function fixture() {
  const db = new PGlite();
  const tables = new Set([
    'SAIDAS', 'SAIDASITENS', 'ITENS', 'GEORGE_CARRADA',
    'GEORGE_CARRADA_PEDIDOS', 'GEORGE_VENDAS', 'GEORGE_VENDAS_PGTO'
  ]);
  for (const table of contract.tabelas.filter(item => tables.has(item.nome))) {
    const columns = table.colunas.map(column =>
      `"${column.nome.toLowerCase()}" ${column.tipo_pg === 'bytea' ? 'text' : column.tipo_pg}`);
    await db.exec(`CREATE TABLE "${table.nome.toLowerCase()}" (${columns.join(', ')})`);
  }
  await db.exec(`
    ALTER TABLE george_vendas_pgto ADD COLUMN versao_operacao text;
    CREATE TABLE favorecidos (
      favorecido integer, nome text, razao text, cidade text, uf text, fone1 text
    );
    INSERT INTO favorecidos VALUES
      (11, 'Ana d''Água', 'Comércio Água', 'Catolé do Rocha', 'PB', '(83) 99999-0000'),
      (12, 'Beatriz', 'Beatriz', 'Assú', 'RN', NULL),
      (31, 'George', 'George', NULL, NULL, NULL);
    INSERT INTO saidas
      (empresa, saida, pdv, numero, data, favorecido, vendedor, total, tipopadrao, situacao, obs, campo01, volumes)
    VALUES
      (-1, 501, 0, '0000501', '2026-12-25', 11, 31, 100, 1, 'N', 'Pedido principal', '2026-12-26', 3),
      (-1, 502, 0, '0000502', '2026-12-25', 11, 31, 50, 1, 'C', 'Cancelado', NULL, 1),
      (-1, 503, 0, '0000503', '2026-12-24', 11, 31, 80, 1, 'N', '', NULL, 2),
      (-1, 504, 0, '0000504', '2026-12-25', 12, 31, 40, 1, 'N', '', NULL, 1),
      (-1, 505, 0, '0000505', '2026-12-25', 999, NULL, 20, 1, 'N', '', NULL, 1),
      (-1, 506, 0, '0000506', '2026-12-23', 12, 31, 20, 1, 'N', '', NULL, 1);
    INSERT INTO itens (item, descricao) VALUES (14, 'Panela 3 L'), (19, 'Panela 4,5 L');
    INSERT INTO saidasitens
      (empresa, saida, pdv, saidaitem, sequencia, item, descricao, quantidade, preco, subtotalitem, situacao)
    VALUES
      (-1, 501, 0, 1, 1, 14, 'Panela A', 2, 30, 60, 'N'),
      (-1, 501, 0, 2, 2, 19, 'Panela B', 1, 40, 40, 'N'),
      (-1, 501, 0, 3, 3, 14, 'Linha cancelada', 99, 30, 2970, 'C'),
      (-1, 502, 0, 4, 1, 14, 'Pedido cancelado', 20, 30, 600, 'N'),
      (-1, 503, 0, 5, 1, 14, 'Panela A', 3, 30, 90, 'N'),
      (-1, 506, 0, 6, 1, 19, 'Panela B', 1, 20, 20, 'N');
    INSERT INTO george_carrada (codigo, data, motorista, analisado) VALUES
      (1001, '2026-12-24 00:00:00', 'Carrada anterior', 'N'),
      (1002, '2026-12-25 00:00:00', 'Carrada atual', 'S'),
      (1003, '2026-12-26 00:00:00', 'Somente cancelados', 'N');
    INSERT INTO george_carrada_pedidos
      (codigo, codigo_carrada, numero, empresa, saida, pdv, qtde_volume, observacao)
    VALUES
      (9001, 1001, '0000501', -1, 501, 0, 3, 'Anterior'),
      (9002, 1002, '0000501', -1, 501, 0, 3, 'Atual'),
      (9003, 1003, '0000502', -1, 502, 0, 1, 'Cancelado'),
      (9004, 1002, '0000506', -1, 506, 0, 1, 'Outro pedido');
    INSERT INTO george_vendas (codigo, numero, data, favorecido, vendedor, total) VALUES
      (701, '0000501', '2026-12-25', 11, 31, 100),
      (702, '0000501', '2026-12-25', 11, 31, 999),
      (703, '0000501', '2026-12-25', 11, 32, 100);
    INSERT INTO george_vendas_pgto
      (codigo, cod_venda, empresa, saida, pdv, valor, pago, condicao, data_pgto, data_vencimento)
    VALUES
      (801, 701, NULL, NULL, NULL, 30, 'S', 'V', '2026-12-25', '2026-12-25'),
      (802, NULL, -1, 501, 0, 20, 'S', 'V', '2026-12-25', '2026-12-25'),
      (803, 702, NULL, NULL, NULL, 90, 'S', 'V', '2026-12-25', '2026-12-25'),
      (804, 703, NULL, NULL, NULL, 90, 'S', 'V', '2026-12-25', '2026-12-25'),
      (805, NULL, -1, 502, 0, 10, 'S', 'V', '2026-12-25', '2026-12-25'),
      (806, NULL, -1, 501, 0, 2.5, 'N', 'C', NULL, '2027-01-01'),
      (807, 701, -1, 501, 0, 1.25, 'S', 'V', '2026-12-25', '2026-12-25'),
      (808, 701, 123, NULL, 999, 3, 'N', 'C', NULL, '2027-01-02');
  `);
  const queries = [];
  const executor = {
    async query(sql, params = []) {
      assert.match(sql.trim(), /^(SELECT|WITH)\b/i);
      queries.push({ sql, params });
      const result = await db.query(markers(sql), params);
      return result.rows;
    }
  };
  return { db, queries, executor };
}

test('leituras de pedidos mantêm filtros, relações e valores no PostgreSQL', async t => {
  const { db, queries, executor } = await fixture();
  t.after(() => db.close());
  const pedidos = loadService('pedidos', executor);
  const carradas = loadService('carradas', executor);
  const pagamentos = loadService('pagamentos', executor);
  const historico = loadService('pedidos-cliente', executor);

  await t.test('pedido preserva código, cliente, vendedor e carrada mais recente', async () => {
    const result = await pedidos.buscarDetalheEdicaoPedido(501);
    assert.equal(result.numero, '0000501');
    assert.equal(result.cliente.nome, "Ana d'Água");
    assert.equal(result.cliente.favorecido, 11);
    assert.equal(result.vendedor.favorecido, 31);
    assert.equal(result.vendedor.nome, 'George');
    assert.equal(result.carradaAtual.codigo, 1002);
    assert.equal(result.total, 100);
    assert.equal(result.itens.length, 3, 'o detalhe mantém o contrato que inclui linhas canceladas');
    assert.equal(await pedidos.buscarDetalheEdicaoPedido(99999), null);
  });

  await t.test('pesquisa parametrizada preserva número com zeros e texto literal', async () => {
    const found = await pedidos.pesquisarPedidos({ numero: '000050', cliente: "Ana d'Água", data: '2026-12-25' });
    assert.deepEqual(found.map(row => row.saida), [502, 501]);
    const notFound = await pedidos.pesquisarPedidos({ cliente: "' OR 1=1 --" });
    assert.equal(notFound.length, 0);
    const last = queries.at(-1);
    assert.equal(last.sql.includes("' OR 1=1 --"), false);
    assert.equal(last.params[0], "%' OR 1=1 --%");
  });

  await t.test('histórico controla cancelados e não duplica pedido por carradas antigas', async () => {
    const current = await historico.listarPedidosPorCliente(11);
    assert.deepEqual(current.map(row => row.saida), [501, 503]);
    assert.equal(current[0].carradaCodigo, 1002);
    assert.equal(current[0].clienteTelefonePrincipal, '(83) 99999-0000');
    assert.equal(current[0].VendedorNome, 'George');
    assert.equal(current[0].totalPago, 56.75);
    assert.equal(current[0].saldoRestante, 43.25);
    const complete = await historico.listarPedidosPorCliente(11, { incluirCancelados: true });
    assert.equal(complete.length, 3);
    assert.equal(complete.find(row => row.saida === 502).cancelado, true);
  });

  await t.test('pagamentos distinguem o vínculo direto de vendas antigas incompatíveis', async () => {
    const result = await pagamentos.buscarDetalhePedidoComPagamentos({ saida: 501 });
    assert.deepEqual(result.pagamentos.map(row => row.codigo).sort(), [801, 802, 806, 807, 808]);
    assert.equal(result.resumo.totalPago, 56.75);
    assert.equal(result.resumo.saldoRestante, 43.25);
    assert.equal(result.resumo.quantidadePagamentos, 5);
    assert.equal(result.pedido.cliente.nome, "Ana d'Água");
    const before = queries.length;
    const byDate = await pagamentos.listarPedidosPorData('25/12/2026');
    assert.deepEqual(byDate.map(row => row.saida), [501, 504, 505]);
    assert.equal(byDate[0].totalPago, 56.75);
    assert.equal(queries.length - before, 2, 'a lista usa uma consulta de pedidos e uma consulta conjunta de pagamentos');
    assert.equal(byDate.at(-1).cliente.nome, '', 'LEFT JOIN conserva favorecido ausente');
  });

  await t.test('filtros de pagamentos realizados aceitam formato brasileiro e excluem pendentes', async () => {
    const result = await pagamentos.listarPagamentosRealizados({
      dataInicial: '2026-12-25', dataFinal: '2026-12-25',
      cliente: "Ana d'Água", valorInicial: '20,00', valorFinal: '30,00'
    });
    assert.deepEqual(result.map(row => row.codigo), [802, 801]);
    assert.equal(result.every(row => row.nomeCliente === "Ana d'Água"), true);
    const before = queries.length;
    await assert.rejects(() => pagamentos.listarPagamentosRealizados({ valorInicial: 40, valorFinal: 10 }), /valor inicial/);
    assert.equal(queries.length, before);
  });

  await t.test('carradas excluem cancelados dos totais e preservam carrada vazia', async () => {
    const detail = await carradas.listarCarradasDetalhesProducao({ codigos: [1002, 1003] });
    assert.equal(detail.length, 2);
    assert.equal(detail.find(row => row.codigo === 1003).pedidos.length, 0);
    const current = detail.find(row => row.codigo === 1002);
    assert.equal(current.totalPedidos, 2);
    assert.equal(current.pedidos[0].cliente.favorecido, 11);
    assert.equal(current.pedidos[0].itens.length, 2);
    const summary = await carradas.listarCarradasComResumoProducao({ codigos: [1002, 1003] });
    assert.equal(summary.find(row => row.codigo === 1002).quantidadeItens, 4);
    assert.equal(summary.find(row => row.codigo === 1003).totalPedidos, 0);
    const before = queries.length;
    const single = await carradas.buscarDetalheCarrada(1002);
    assert.equal(single.totalPedidos, 2);
    assert.equal(single.pedidos[0].itens.length, 2);
    assert.equal(single.pedidos[1].itens.length, 1);
    assert.equal(queries.length - before, 3, 'cabeçalho, pedidos e itens usam três consultas para a carrada inteira');
  });

  await t.test('seleção de pedidos para carrada mantém regras específicas de cada filtro', async () => {
    const byClient = await carradas.listarPedidosPorCliente(11);
    assert.deepEqual(byClient.map(row => row.saida), [503]);
    const byNumber = await carradas.listarPedidosPorNumero('000050');
    assert.deepEqual(byNumber.map(row => row.saida), [503, 504, 505]);
    const byDate = await carradas.listarPedidosPorData('2026-12-25');
    assert.deepEqual(byDate.map(row => row.saida), [501, 504, 505]);
    await assert.rejects(() => carradas.listarPedidosPorCliente(0), /inválido/);
  });

  await t.test('perfil de compras exclui linhas e pedidos cancelados', async () => {
    const result = await historico.buscarPerfilComprasCliente(11);
    assert.equal(result.totalPedidos, 2);
    assert.equal(result.totalUnidades, 6);
    assert.equal(result.totalItensDistintos, 2);
    assert.equal(result.itemMaisComprado.item, 14);
    assert.equal(result.itemMaisComprado.quantidade, 5);
    assert.equal(result.cliente.nome, "Ana d'Água");
  });

  await t.test('demais variantes de leitura compilam e conservam resultados ausentes', async () => {
    assert.equal((await pagamentos.listarPedidosPorNumero('0000501'))[0].saida, 501);
    assert.deepEqual((await pagamentos.listarPedidosPorCliente(11)).map(row => row.saida), [501, 503]);
    assert.equal((await carradas.listarCarradas()).length, 3);
    assert.equal((await carradas.listarCarradasDisponiveis(1002, 36500)).some(row => row.codigo === 1002), false);
    const choices = await pedidos.listarCarradasDisponiveisParaPedido(501);
    assert.equal(choices.carradaAtual.codigo, 1002);
    assert.equal(choices.carradas.some(row => row.codigo === 1002), true);
    assert.equal(await pagamentos.buscarDetalhePedidoComPagamentos({ saida: 99999 }), null);
    assert.equal(await carradas.buscarDetalheCarrada(99999), null);
  });
});
