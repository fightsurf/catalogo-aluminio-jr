'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFixture } = require('./helpers/favorecidosPg.fixture');

test('resumo V2 filtra carradas e soma apenas os itens válidos dos vínculos diretos', async t => {
  const f = await createFixture();
  const anterior = process.env.PEDIDOS_V2_PROJECAO;
  t.after(async () => {
    if (anterior === undefined) delete process.env.PEDIDOS_V2_PROJECAO;
    else process.env.PEDIDOS_V2_PROJECAO = anterior;
    await f.close();
  });
  process.env.PEDIDOS_V2_PROJECAO = '1';
  const { listarCarradasComResumoProducao } = f.loadService('carradas');
  const query = t.mock.method(f.executor, 'query');
  await f.pg.exec(`
    CREATE SCHEMA erp_operacional;
    CREATE TABLE erp_operacional.carradas_v2 (
      codigo int PRIMARY KEY, data timestamp, motorista bytea, analisado bytea,
      km_final bytea, km_inicial bytea, tipo bytea
    );
    INSERT INTO erp_operacional.carradas_v2 (codigo, data, motorista, analisado)
      SELECT "CODIGO", "DATA", "MOTORISTA", "ANALISADO" FROM ${f.SCHEMA}."GEORGE_CARRADA";
    INSERT INTO erp_operacional.carradas_v2 (codigo, data) VALUES (19, CURRENT_DATE - 100);
    CREATE TABLE erp_operacional.carradas_pedidos_v2 (
      codigo int PRIMARY KEY, codigo_carrada int, numero_pedido int, classificacao text
    );
    INSERT INTO erp_operacional.carradas_pedidos_v2 VALUES
      (30,20,-7,'direto'), (32,20,42,'direto'), (33,20,43,'direto'),
      (34,20,44,'via_numero'), (35,20,45,'revisar');
    CREATE TABLE erp_operacional.mapa_numero_pedido (
      numero_pedido int PRIMARY KEY, numero_original text, empresa_origem int, saida_origem int, pdv_origem int
    );
    -- O vínculo histórico da fixture exibe '0010', embora o pedido registre '10'.
    INSERT INTO erp_operacional.mapa_numero_pedido VALUES (-7,'10',-1,10,0);
    CREATE TABLE erp_operacional.pedidos_v2 (
      numero_pedido int PRIMARY KEY, numero text, saida_compat int, total numeric, situacao text
    );
    INSERT INTO erp_operacional.pedidos_v2 VALUES
      (-7,'10',NULL,100,'N'), (42,'0042',142,25.50,'N'), (43,'0043',143,50,' c '),
      (44,'0044',144,60,'N'), (45,'0045',145,70,'N');
    CREATE TABLE erp_operacional.pedidos_itens_v2 (
      numero_pedido int, sequencia int, quantidade numeric, situacao text, PRIMARY KEY(numero_pedido,sequencia)
    );
    INSERT INTO erp_operacional.pedidos_itens_v2 VALUES
      (-7,1,2,'N'), (-7,2,0.75,NULL), (-7,3,100,' C '), (42,1,1.5,'N'),
      (43,1,99,'N'), (44,1,99,'N'), (45,1,99,'N');
  `);

  const lista = await listarCarradasComResumoProducao({ dias: 90 });
  assert.deepEqual(Array.from(lista, c => c.codigo), [21, 20]);
  const [vazia, rota] = lista;
  assert.equal(vazia.pedidosResumo.length, 0);
  assert.equal(vazia.quantidadeItens, 0);
  assert.equal(rota.descricao, 'Rota São José');
  assert.equal(rota.totalPedidos, 2);
  assert.equal(rota.valorTotalPedidos, 125.50);
  assert.equal(rota.quantidadeItens, 4.25);
  assert.deepEqual(Array.from(rota.pedidosResumo, p => [p.numero, p.saida, p.quantidadeItens]), [
    ['0010', 10, 2.75], ['0042', 142, 1.5]
  ]);
  assert.equal(query.mock.callCount(), 1);
  const filtradas = await listarCarradasComResumoProducao({ dias: 90, codigos: '19,20' });
  assert.deepEqual([...filtradas], [rota]);
});
