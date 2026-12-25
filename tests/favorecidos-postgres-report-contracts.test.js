'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Synthetic records only: importing a report cannot load an HTTP transport,
// Firebird connection or a production PostgreSQL pool in these contract tests.
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : ['2026-12-25T15:00:00Z'])); }
  static now() { return Date.parse('2026-12-25T15:00:00Z'); }
}

function loadReport(name, responses) {
  const filename = path.join(__dirname, '../src/services/legado/postgres-leitura', name + '.service.js');
  const calls = [];
  const query = async (sql, params = []) => {
    assert.match(sql.trimStart(), /^(?:SELECT|WITH)\b/i);
    assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE|DROP)\b/i);
    const index = calls.length;
    calls.push({ sql, params });
    if (typeof responses === 'function') return responses(sql, params, index);
    assert.ok(index < responses.length, 'Unexpected extra query');
    return responses[index];
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, exports: module.exports, Date: FixedDate, Intl,
    require(id) {
      assert.equal(id, './query', 'Reports must use the PostgreSQL-only query adapter');
      return { query, queryReadOnly: query };
    }
  }, { filename });
  return { service: module.exports, calls };
}

const plain = value => JSON.parse(JSON.stringify(value));

test('dashboard preserves negative company IDs, nested identities and settled-payment tolerance', async () => {
  const { service, calls } = loadReport('dashboard-pedidos', [
    [{ empresa: -1, saida: 10, pdv: 0, numero: ' 0010 ', favorecido: 201001,
      cliente_nome: ' Cliente teste ', cliente_cidade: ' Cidade teste ', cliente_uf: ' PB ',
      vendedor: 300001, vendedor_nome: ' Vendedor teste ', total_pedido: '100.00',
      total_pago: '99.99995', codigo_carrada: 20, carrada_data: '2026-12-25',
      carrada_descricao: ' Carrada teste ' }],
    [{ codigo: 20, data: '2026-12-25', descricao: ' Carrada teste ', qtde_pedidos: '1',
      valor_total_pedidos: '100.00', valor_pago_pedidos: '99.99995' }]
  ]);
  const result = plain(await service.obterDashboardPedidos());
  assert.deepEqual(result.filtros, { diasPedidos: 30, diasCarradas: 60 });
  assert.equal(result.pedidos[0].empresa, -1);
  assert.equal(result.pedidos[0].quitado, true);
  assert.deepEqual(result.pedidos[0].cliente, {
    favorecido: 201001, nome: 'Cliente teste', cidade: 'Cidade teste', uf: 'PB'
  });
  assert.deepEqual(result.pedidos[0].vendedor, { favorecido: 300001, nome: 'Vendedor teste' });
  assert.equal(result.carradas[0].qtdePedidos, 1);
  assert.equal(result.carradas[0].valorTotalPedidos, 100);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => !/DATEADD/i.test(call.sql)));
});

test('cheque filters keep percent and underscore literal, with parameters and unchanged response names', async () => {
  const { service, calls } = loadReport('cheques', [[{
    codigo: 1, cod_venda: 2, condicao: ' C ', data_vencimento: '2026-12-25',
    pago: ' N ', valor: '123.45', titular_cheque: ' Titular teste ', numero_cheque: ' 001 ',
    numero: ' 002 ', favorecido: ' Cliente teste ', vendedor: ' Vendedor teste ',
    fornecedor_encaminhamento: ' Fornecedor teste ', cheque_encaminha_cod: 7,
    cheque_encaminhado_descricao: ' Destino teste '
  }]]);
  const result = plain(await service.listarCheques({
    cliente: "50%_O'Brien", fornecedorEncaminhamento: '25%_teste',
    vencimentoInicial: '2026-12-01', vencimentoFinal: '2026-12-25'
  }));
  assert.equal(result[0].cliente, 'Cliente teste');
  assert.equal(result[0].fornecedorEncaminhamento, 'Fornecedor teste');
  assert.equal(result[0].chequeEncaminhaCod, 7);
  assert.equal(result[0].valor, 123.45);
  assert.match(calls[0].sql, /STRPOS\(UPPER\(/);
  assert.doesNotMatch(calls[0].sql, /CONTAINING|50%|O'Brien/);
  assert.deepEqual(plain(calls[0].params), ["50%_O'Brien", '2026-12-01', '2026-12-25', '25%_teste']);
});

test('invalid cheque dates and inverted ranges fail before querying', async () => {
  const { service, calls } = loadReport('cheques', []);
  await assert.rejects(service.listarCheques({ vencimentoInicial: '2026-02-31' }), /Campo inválido/);
  await assert.rejects(service.listarCheques({ vencimentoInicial: '2026-12-25', vencimentoFinal: '2026-12-24' }), /data inicial/);
  await assert.rejects(service.listarCheques({ valorMin: '20', valorMax: '10' }), /valor mínimo/);
  assert.equal(calls.length, 0);
});

test('mala direta keeps aggregate numbers and deduplicates selected carradas', async () => {
  const response = { favorecido: '201001', nome: ' Cliente teste ', telefone: ' 000 ',
    cidade: ' Cidade teste ', quantidade: '6.5', pedidos: '2', ultima_compra: '2026-12-24' };
  const { service, calls } = loadReport('mala-direta', [[response], [response]]);
  const byItem = plain(await service.compradores(14, 0));
  const byLoads = plain(await service.compradoresCarradas([10, '10', 11]));
  assert.deepEqual(byLoads, byItem);
  assert.deepEqual(byItem, [{ favorecido: 201001, nome: 'Cliente teste', telefone: '000',
    cidade: 'Cidade teste', quantidade: 6.5, pedidos: 2, ultimaCompra: '2026-12-24' }]);
  assert.deepEqual(plain(calls[0].params), [14]);
  assert.deepEqual(plain(calls[1].params), [10, 11]);
  await assert.rejects(service.compradores(14, 7), /Período inválido/);
  await assert.rejects(service.compradoresCarradas([]), /carradas válidas/);
  assert.equal(calls.length, 2);
});

test('daily sales accepts Brazilian and ISO dates using an unambiguous PostgreSQL parameter', async () => {
  const row = { empresa: -1, saida: 10, pdv: 0, numero: ' 0010 ', data: '2026-12-25',
    total: '100.25', favorecido: 201001, vendedor: 300001, cliente_nome: ' Cliente teste ',
    cliente_cidade: ' Cidade teste ', cliente_uf: ' PB ', cliente_telefone: ' 000 ',
    vendedor_nome: ' Vendedor teste ' };
  const { service, calls } = loadReport('performance-vendas', [[row], [row]]);
  const br = plain(await service.listarPedidosDoDia({ data: '25/12/2026' }));
  const iso = plain(await service.listarPedidosDoDia({ data: '2026-12-25' }));
  assert.deepEqual(br, iso);
  assert.equal(br.data, '2026-12-25');
  assert.equal(br.total, 100.25);
  assert.equal(br.quantidade_pedidos, 1);
  assert.equal(br.pedidos[0].cliente_nome, 'Cliente teste');
  assert.deepEqual(plain(calls[0].params), [-1, 0, '2026-12-25']);
  await assert.rejects(service.listarPedidosDoDia({ data: '31/02/2026' }), /Data para busca inválida/);
  assert.equal(calls.length, 2);
});

test('daily expedition retains the DD/MM/YYYY CAMPO01 query and ISO API response', async () => {
  const { service, calls } = loadReport('performance-expedicao', [[{
    empresa: -1, saida: 10, pdv: 0, numero: '0010', data: '2026-12-01',
    data_expedicao: '25/12/2026', total: '31.50', favorecido: 201001,
    vendedor: 300001, cliente_nome: ' Cliente teste '
  }]]);
  const result = plain(await service.listarPedidosDoDia({ data: '2026-12-25' }));
  assert.deepEqual(plain(calls[0].params), [-1, 0, '25/12/2026']);
  assert.equal(result.data, '2026-12-25');
  assert.equal(result.pedidos[0].data_expedicao, '2026-12-25');
  assert.equal(result.total, 31.5);
  assert.equal(result.quantidade_pedidos, 1);
});

test('pending expedition combines linked and legacy payments without matching a different client', async () => {
  const candidate = (saida, total, overrides = {}) => ({
    empresa: -1, saida, pdv: 0, numero: String(saida), data: '2026-12-01', total,
    favorecido: 201001, vendedor: 300001, cliente_nome: 'Cliente teste',
    data_expedicao: '24/12/2026', ...overrides
  });
  const { service, calls } = loadReport('performance-expedicao', [
    [candidate(10, '100'), candidate(11, '50'), candidate(12, '20'),
      candidate(13, '20'), candidate(14, '999', { data_expedicao: '01/05/2026' })],
    [{ empresa: -1, saida: 10, pdv: 0, codigo_carrada: 22, data_carrada: '2026-12-23' },
      { empresa: -1, saida: 10, pdv: 0, codigo_carrada: 21, data_carrada: '2026-12-22' }],
    [{ empresa: -1, saida: 10, pdv: 0, total_pago: '40' },
      { empresa: -1, saida: 11, pdv: 0, total_pago: '50' },
      { empresa: -1, saida: 12, pdv: 0, total_pago: '25' }],
    [{ numero: '10', data: '2026-12-01', favorecido: 201001, vendedor: 300001,
      total: '100', total_pago: '10' },
      { numero: '13', data: '2026-12-01', favorecido: 999999, vendedor: 300001,
        total: '20', total_pago: '20' }]
  ]);
  const [a, b] = await Promise.all([
    service.listarExpedidosPagamentoPendente(), service.listarExpedidosPagamentoPendente()
  ]);
  assert.equal(a, b, 'Concurrent requests share the same read');
  const result = plain(a);
  assert.equal(result.quantidade_pedidos, 2);
  assert.equal(result.total_pendente, 70);
  assert.deepEqual(result.periodo, { data_inicial: '2026-06-25', data_final: '2026-12-25', meses: 6 });
  const first = result.pedidos.find(pedido => pedido.saida === 10);
  assert.equal(first.total_pago, 50);
  assert.equal(first.valor, 50);
  assert.equal(first.codigo_carrada, 22);
  assert.equal(result.pedidos.find(pedido => pedido.saida === 13).total_pago, 0);
  assert.ok(!calls[1].params.includes(14), 'An expedition older than the period must not enter payment reads');
  assert.equal(calls.length, 4);
  assert.equal(await service.listarExpedidosPagamentoPendente(), a);
  assert.equal(calls.length, 4, 'The short report cache prevents repeated finance queries');
});

test('a PostgreSQL failure propagates instead of becoming an empty cheque list', async () => {
  const failure = new Error('Synthetic database failure');
  const { service } = loadReport('cheques', () => { throw failure; });
  await assert.rejects(service.listarCheques(), error => error === failure);
});

test('dashboard SQL preserves direct/fallback matching and does not count a payment twice', async t => {
  const { PGlite } = require('@electric-sql/pglite');
  const { inspect } = require('../src/services/legado/postgres-leitura/query');
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    SET TIME ZONE 'America/Fortaleza';
    CREATE TABLE SAIDAS (
      EMPRESA integer, SAIDA integer, PDV integer, NUMERO text, DATA timestamp,
      TOTAL numeric, FAVORECIDO integer, VENDEDOR integer, SITUACAO text
    );
    CREATE TABLE GEORGE_VENDAS (
      CODIGO integer, NUMERO text, DATA timestamp, TOTAL numeric,
      FAVORECIDO integer, VENDEDOR integer
    );
    CREATE TABLE GEORGE_VENDAS_PGTO (
      CODIGO integer, EMPRESA integer, SAIDA integer, PDV integer,
      COD_VENDA integer, VALOR real
    );
    CREATE TABLE GEORGE_CARRADA (CODIGO integer, DATA timestamp, MOTORISTA text);
    CREATE TABLE GEORGE_CARRADA_PEDIDOS (
      CODIGO integer, EMPRESA integer, SAIDA integer, PDV integer, CODIGO_CARRADA integer
    );
    CREATE TABLE FAVORECIDOS (FAVORECIDO integer, NOME text, CIDADE text, UF text);
    INSERT INTO FAVORECIDOS VALUES (1,'Cliente teste','Cidade teste','PB'), (2,'Vendedor teste',NULL,NULL);
    INSERT INTO SAIDAS VALUES
      (-1,10,0,'0010',current_date,100,1,2,'N'),
      (-1,11,0,'0011',current_date,50,1,2,'N'),
      (-1,12,0,'0012',current_date,20,1,NULL,'N'),
      (-1,13,0,'0013',current_date,1000,1,2,'N');
    INSERT INTO GEORGE_VENDAS VALUES
      (500,'0010',current_date,100,1,2),
      (500,'0010',current_date,100,1,2),
      (501,'0010',current_date,100,99,2),
      (502,'0011',current_date,50,1,2),
      (503,'0012',current_date,20,1,NULL);
    INSERT INTO GEORGE_VENDAS_PGTO VALUES
      (1,-1,10,0,500,10),
      (2,NULL,NULL,NULL,500,20),
      (3,-1,10,NULL,500,5),
      (4,-1,999,0,500,100),
      (5,NULL,10,0,501,100),
      (6,-1,11,0,500,7),
      (7,-1,NULL,0,502,13),
      (8,-1,12,NULL,503,2.55),
      (9,-1,12,0,503,1.45),
      (10,NULL,NULL,NULL,503,NULL),
      (11,NULL,NULL,NULL,500,20);
    -- Repeated real amounts catch float32 accumulation that changes cents.
    INSERT INTO GEORGE_VENDAS_PGTO
      SELECT 1000+n,-1,13,0,NULL,0.1::real FROM generate_series(1,10000) n;
    INSERT INTO GEORGE_CARRADA VALUES (20,current_date,'Carrada teste');
    INSERT INTO GEORGE_CARRADA_PEDIDOS VALUES
      (1,-1,10,0,20),(2,-1,11,0,20),(3,-1,12,0,20),(4,-1,13,0,20);
  `);
  const { service } = loadReport('dashboard-pedidos', async (sql, params) => {
    return (await db.query(inspect(sql, params).sql, plain(params))).rows;
  });
  const result = plain(await service.obterDashboardPedidos());
  const byId = new Map(result.pedidos.map(pedido => [pedido.saida, pedido]));
  // Two distinct legacy payments of 20 count separately, each only once.
  assert.equal(byId.get(10).totalPago, 55);
  // A complete direct key wins even when cod_venda points at another order.
  assert.equal(byId.get(11).totalPago, 20);
  assert.equal(byId.get(12).totalPago, 4);
  assert.ok(Math.abs(byId.get(13).totalPago - 1000) < 0.00001);
  assert.equal(byId.get(13).quitado, true);
  assert.equal(result.carradas[0].qtdePedidos, 4);
  assert.equal(result.carradas[0].valorTotalPedidos, 1170);
  assert.ok(Math.abs(result.carradas[0].valorPagoPedidos - 1079) < 0.00001);
});
