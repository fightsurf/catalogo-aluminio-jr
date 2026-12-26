'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFixture } = require('./helpers/favorecidosPg.fixture');

test('detalhe, referências e navegação da carrada V2', async t => {
  const f = await createFixture();
  const anterior = process.env.PEDIDOS_V2_PROJECAO;
  t.after(async () => {
    if (anterior === undefined) delete process.env.PEDIDOS_V2_PROJECAO;
    else process.env.PEDIDOS_V2_PROJECAO = anterior;
    await f.close();
  });
  process.env.PEDIDOS_V2_PROJECAO = '1';
  const { buscarDetalheCarrada, buscarVizinhas, listarReferenciasDaCarrada } = f.loadService('carradas');
  await f.pg.exec(`
    CREATE SCHEMA erp_operacional;
    CREATE TABLE erp_operacional.carradas_v2 (
      codigo int PRIMARY KEY, data timestamp, motorista bytea, analisado bytea,
      km_final bytea, km_inicial bytea, tipo bytea
    );
    INSERT INTO erp_operacional.carradas_v2 (codigo, data, motorista, analisado)
      SELECT "CODIGO", "DATA", "MOTORISTA", "ANALISADO" FROM ${f.SCHEMA}."GEORGE_CARRADA";
    INSERT INTO erp_operacional.carradas_v2 (codigo, data) VALUES
      (15, '${f.today} 22:00'::timestamp - interval '1 day'), (18, '${f.today}'::date - 1),
      (22, '${f.today} 22:00'::timestamp + interval '1 day'), (25, '${f.today}'::date + 1);
    CREATE TABLE erp_operacional.carradas_pedidos_v2 (
      codigo int PRIMARY KEY, codigo_carrada int, numero_pedido int, classificacao text,
      qtde_volume int, observacao text, entrega bytea, obs_entrega text
    );
    INSERT INTO erp_operacional.carradas_pedidos_v2 (codigo, codigo_carrada, numero_pedido, classificacao) VALUES
      (30,20,-7,'direto'), (32,20,42,'direto'), (33,20,43,'direto'), (34,20,44,'via_numero');
    CREATE TABLE erp_operacional.mapa_numero_pedido (
      numero_pedido int PRIMARY KEY, numero_original text, empresa_origem int, saida_origem int, pdv_origem int
    );
    INSERT INTO erp_operacional.mapa_numero_pedido VALUES (-7,'10',-1,10,0);
    CREATE TABLE erp_operacional.pedidos_v2 (
      numero_pedido int PRIMARY KEY, numero text, saida_compat int, total numeric, situacao text,
      favorecido int DEFAULT 101, vendedor int DEFAULT 201, data timestamp DEFAULT CURRENT_TIMESTAMP, obs text, campo01 text
    );
    INSERT INTO erp_operacional.pedidos_v2 (numero_pedido, numero, saida_compat, total, situacao) VALUES
      (-7,'10',NULL,100,'N'), (42,'0042',142,45,'N'), (43,'0043',143,50,' c '), (44,'0044',144,60,'N');
    CREATE TABLE erp_operacional.pedidos_itens_v2 (
      numero_pedido int, sequencia int, item int, descricao text, quantidade numeric,
      preco numeric, subtotalitem numeric, situacao text, PRIMARY KEY(numero_pedido, sequencia)
    );
    INSERT INTO erp_operacional.pedidos_itens_v2 VALUES
      (-7,1,14,'3 L',2,30,60,'N'), (-7,2,19,'4,5 L',1,40,40,'N'), (-7,3,14,'Cancelado',1,30,30,' C '),
      (42,2,19,'Segundo',1,15,15,'N'), (42,1,14,'Primeiro',1.5,20,30,'N');
    CREATE TABLE erp_operacional.mapa_itens_pedido (
      linha_origem bigint PRIMARY KEY, numero_pedido int, sequencia_nova int, sequencia_original int
    );
    INSERT INTO erp_operacional.mapa_itens_pedido VALUES (1,-7,1,9), (2,-7,2,3);
  `);

  await t.test('agrupa por pedido e preserva a ordem original dos itens históricos e a sequência nativa', async () => {
    const detalhe = await buscarDetalheCarrada(20);
    assert.equal(detalhe.totalPedidos, 2);
    const [historico, nativo] = detalhe.pedidos;
    assert.equal(historico.numero, '0010');
    assert.equal(historico.saida, 10);
    assert.equal(historico.cliente.nome, "José %_D'Ávila");
    assert.deepEqual(Array.from(historico.itens, i => i.item), [19, 14]);
    assert.equal(historico.itens[0].descricaoOriginal, 'Panela pressão 4,5 L');
    assert.equal(nativo.numero, '0042');
    assert.equal(nativo.saida, 142);
    assert.deepEqual(Array.from(nativo.itens, i => i.descricao), ['Primeiro', 'Segundo']);
    assert.equal(nativo.itens[0].quantidade, 1.5);
    assert.doesNotMatch(JSON.stringify(detalhe), /"chave_?itens"|"numero_?pedido"/i);
    assert.equal((await buscarDetalheCarrada(21)).pedidos.length, 0);
    assert.equal(await buscarDetalheCarrada(999), null);
  });

  await t.test('distingue o número financeiro do número exibido no vínculo histórico', async () => {
    const referencias = await listarReferenciasDaCarrada(20);
    assert.deepEqual(Array.from(referencias, r => [r.numero, r.numeroCarrada, r.saida, r.total]), [
      ['10', '0010', 10, 100], ['0042', '0042', 142, 45]
    ]);
    assert.equal((await listarReferenciasDaCarrada(21)).length, 0);
    const interno = await buscarDetalheCarrada(20, undefined, { comReferenciasFinanceiras: true });
    assert.deepEqual(interno.referenciasFinanceiras, referencias);
    const { referenciasFinanceiras, ...publico } = interno;
    assert.deepEqual(JSON.parse(JSON.stringify(publico)), JSON.parse(JSON.stringify(await buscarDetalheCarrada(20))));
    assert.deepEqual((await buscarDetalheCarrada(21, undefined, { comReferenciasFinanceiras: true })).referenciasFinanceiras, []);
    assert.equal(await buscarDetalheCarrada(999, undefined, { comReferenciasFinanceiras: true }), null);
  });

  await t.test('ignora o próprio dia e desempata por código, independentemente do horário', async () => {
    assert.deepEqual(await buscarVizinhas(20), { anterior: 18, proxima: 22 });
    assert.deepEqual(await buscarVizinhas(18), { anterior: null, proxima: 20 });
    assert.deepEqual(await buscarVizinhas(22), { anterior: 21, proxima: null });
    assert.equal(await buscarVizinhas(999), null);
  });

  await t.test('saldos em lote mantêm pagamento histórico, nativo e conferência por venda', async () => {
    const financeiro = f.loadService('pagamentos');
    await f.pg.exec(`
      CREATE TABLE erp_operacional.pagamentos_v2 (
        codigo int PRIMARY KEY, numero_pedido int, condicao text, data_vencimento timestamp, pago text,
        data_pgto timestamp, valor numeric, titular_cheque text, observacao text, numero_cheque text
      );
      INSERT INTO erp_operacional.pagamentos_v2 (codigo, numero_pedido, valor) VALUES
        (900, -7, 40), (901, -7, 10), (902, -7, 80), (999, 42, 45);
    `);
    const referencias = await listarReferenciasDaCarrada(20);
    assert.deepEqual(Array.from(referencias, r => r.chavePedidoV2), [-7, 42]);
    // 901 tem vínculo parcial e depende do número do pedido, data e cliente.
    // 902 também tem vínculo parcial, mas pertence a outro cliente.
    const conferir = async (pedidos, esperado) => {
      const atual = await financeiro.enriquecerPedidosComResumo(pedidos);
      const legado = await financeiro.enriquecerPedidosComResumo(pedidos.map(({ chavePedidoV2, ...p }) => p));
      assert.deepEqual(Array.from(atual, p => p.saldoRestante), esperado);
      assert.deepEqual(Array.from(legado, p => p.saldoRestante), esperado);
    };
    await conferir(referencias, [60, 0]);
    await conferir(referencias.map(p => ({ ...p, numero: p.numeroCarrada, data: f.today })), [50, 0]);
  });
});

test('indicadores preservam quitação manual, baixa para crédito e saldo parcial', async t => {
  const creditos = require('../src/services/legado/clientes-creditos/clientes-creditos.service');
  const refs = [1, 2, 3].map(saida => ({
    numero: String(saida), numeroCarrada: String(saida).padStart(4, '0'),
    empresa: -1, saida, pdv: 0, dataExpedicao: saida === 2 ? '24/12/2026' : ''
  }));
  t.mock.method(creditos, 'buscarBaixasPedidos', async () => new Map([
    [creditos._chavePedido(refs[1]), { id: 10, valor_debito: 35 }]
  ]));
  const financeiro = {
    enriquecerPedidosComResumo: async lista => lista.map(p => ({ ...p, saldoRestante: 35 }))
  };
  const deps = {
    crypto: require('node:crypto'),
    '../../../../db/connection': { query: async () => ({ rows: [
      { saida: 1, numero_pedido: '0001', fase_codigo: 'PAGAMENTO_QUITADO', valor_boolean: true },
      { saida: 2, numero_pedido: '0002', fase_codigo: 'PEDIDO_PRONTO', valor_boolean: true }
    ] }) },
    '../postgres-leitura/carradas.service': { listarReferenciasDaCarrada: async () => refs },
    '../postgres-leitura/pagamentos.service': financeiro,
    '../clientes-creditos/clientes-creditos.service': creditos
  };
  const modulo = { exports: {} };
  const caminho = require.resolve('../src/services/legado/carradas-progresso/carradas-progresso.service');
  const carregar = new Function('require', 'module', 'exports', require('node:fs').readFileSync(caminho, 'utf8'));
  carregar(nome => deps[nome] || {}, modulo, modulo.exports);
  const { buscarIndicadoresDetalhe } = modulo.exports;
  const { pedidos } = await buscarIndicadoresDetalhe(20);
  assert.deepEqual(pedidos.map(p => p.fases.PAGAMENTO_QUITADO), [
    { concluido: true, saldoRestante: 35 },
    { concluido: true, saldoRestante: 0 },
    { concluido: false, saldoRestante: 35 }
  ]);
  assert.equal(pedidos[1].numero, '0002');
  assert.equal(pedidos[1].fases.PEDIDO_PRONTO.concluido, true);
  assert.equal(pedidos[1].fases.DATA_EXPEDICAO.dataExpedicao, '24/12/2026');
  financeiro.enriquecerPedidosComResumo = async () => [];
  await assert.rejects(buscarIndicadoresDetalhe(20), { statusCode: 503, message: /saldo/ });
});
