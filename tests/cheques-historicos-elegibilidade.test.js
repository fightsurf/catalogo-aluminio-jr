'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { origemValida, semDependencias } = require('../src/services/pedidos/cheques-historicos.sql');

// Isolated PostgreSQL engine, using the same source column types as the
// Firebird copy. No production DB or Firebird access.
const schema = 'fbw_9d6c6c740c584d28';

async function preparar(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE SCHEMA "${schema}";
    CREATE SCHEMA erp_operacional;
    -- PGlite WASM does not load LATIN1 conversion extension in this
    -- runtime. All source strings in this fixture are ASCII (same bytes in
    -- UTF-8 and LATIN1); this local shim preserves their decoding only.
    CREATE FUNCTION public.convert_from(b bytea, enc name) RETURNS text
      LANGUAGE SQL IMMUTABLE AS $$ SELECT pg_catalog.convert_from(b,'UTF8') $$;
    SET search_path TO public, pg_catalog;
    CREATE TABLE "${schema}"."GEORGE_VENDAS_PGTO"(
      "CODIGO" int PRIMARY KEY, "COD_VENDA" int, "CONDICAO" bytea, "PAGO" bytea,
      "DATA_PGTO" timestamp, "VALOR" real
    );
    CREATE TABLE "${schema}"."GEORGE_VENDAS"(
      "CODIGO" int PRIMARY KEY, "NUMERO" bytea, "FAVORECIDO" integer, "VENDEDOR" integer
    );
    CREATE TABLE "${schema}"."GEORGE_CHEQUES_ESCOLHA"("CARRADA_PEDIDOS_PGTO_COD" integer);
    CREATE TABLE erp_operacional.pagamentos_v2(
      codigo integer PRIMARY KEY, numero_pedido integer, cliente_id integer,
      condicao text, pago text, data_pgto timestamp, valor numeric(20,2), classificacao text,
      versao_operacao uuid
    );
    CREATE TABLE erp_operacional.mapa_numero_pedido(
      numero_pedido integer, numero_original text, empresa_origem integer,
      saida_origem integer, pdv_origem integer
    );
    CREATE TABLE public.prestacao_pagamentos(origem_pagamento_codigo integer);
    CREATE TABLE public.prestacao_pagamento_origens(origem_pagamento_codigo integer,prestacao_pagamento_id integer);
    CREATE TABLE public.cliente_credito_lancamentos(
      origem_tipo text, origem_id text, tipo text, cancelado_em timestamp,
      origem_empresa integer, origem_saida integer, origem_pdv integer
    );
    INSERT INTO "${schema}"."GEORGE_VENDAS"
      SELECT n,convert_to(lpad(n::text,7,'0'),'UTF8'),10,20 FROM generate_series(101,115) n;
    INSERT INTO "${schema}"."GEORGE_VENDAS_PGTO"
      SELECT n,n+100,convert_to('C','UTF8'),convert_to('N','UTF8'),NULL,10.23::real
      FROM generate_series(1,15) n;
    INSERT INTO erp_operacional.pagamentos_v2
      SELECT n,n,10,'C','N',NULL,10.23,'via_venda',NULL
      FROM generate_series(1,15) n;
  `);
  return db;
}

async function consultar(db, prestacaoParam = false, prestacaoId = null) {
  return (await db.query(`
    SELECT p.codigo,
      ${origemValida('p','o',schema)} AS origem,
      ${semDependencias('p','o',schema,prestacaoParam ? 1 : null)} AS livre
    FROM erp_operacional.pagamentos_v2 p
    LEFT JOIN "${schema}"."GEORGE_VENDAS_PGTO" o ON o."CODIGO"=p.codigo
    ORDER BY p.codigo
  `, prestacaoParam ? [prestacaoId] : [])).rows;
}

test('origem histórica exige cheque aberto verdadeiro, venda existente e valor intacto', async t => {
  const db = await preparar(t);
  await db.exec(`
    UPDATE "${schema}"."GEORGE_VENDAS_PGTO" SET "PAGO"=convert_to('S','UTF8') WHERE "CODIGO"=2;
    UPDATE "${schema}"."GEORGE_VENDAS_PGTO" SET "PAGO"=convert_to('C','UTF8') WHERE "CODIGO"=3;
    UPDATE "${schema}"."GEORGE_VENDAS_PGTO" SET "PAGO"=convert_to('D','UTF8') WHERE "CODIGO"=4;
    UPDATE "${schema}"."GEORGE_VENDAS_PGTO" SET "DATA_PGTO"='2026-12-15' WHERE "CODIGO"=5;
    UPDATE "${schema}"."GEORGE_VENDAS_PGTO" SET "CONDICAO"=convert_to('V','UTF8') WHERE "CODIGO"=6;
    UPDATE erp_operacional.pagamentos_v2 SET valor=11 WHERE codigo=7;
    UPDATE "${schema}"."GEORGE_VENDAS_PGTO" SET "COD_VENDA"=9999 WHERE "CODIGO"=8;
    DELETE FROM "${schema}"."GEORGE_VENDAS_PGTO" WHERE "CODIGO"=9;
    UPDATE "${schema}"."GEORGE_VENDAS_PGTO" SET "COD_VENDA"=NULL WHERE "CODIGO"=10;
    UPDATE erp_operacional.pagamentos_v2 SET valor=0 WHERE codigo=11;
    UPDATE erp_operacional.pagamentos_v2 SET cliente_id=99 WHERE codigo=12;
    UPDATE erp_operacional.pagamentos_v2 SET cliente_id=NULL WHERE codigo=13;
    UPDATE erp_operacional.pagamentos_v2 SET cliente_id=0 WHERE codigo=14;
  `);
  const rows = await consultar(db);
  assert.deepEqual(rows.filter(r => r.origem).map(r => r.codigo), [1,15]);
});

test('dependências históricas bloqueiam duplicidade, inclusive créditos por via venda; exceção só para a prestação do próprio encaminhamento', async t => {
  const db = await preparar(t);
  await db.exec(`
    INSERT INTO "${schema}"."GEORGE_CHEQUES_ESCOLHA" VALUES (2);
    INSERT INTO public.prestacao_pagamentos VALUES (3);
    INSERT INTO public.prestacao_pagamento_origens VALUES (4,44),(5,99),(6,99),(6,44);
    INSERT INTO public.cliente_credito_lancamentos (origem_tipo,origem_id,tipo)
      VALUES ('GEORGE_VENDAS_PGTO','7','PAGAMENTO_CLIENTE');
    -- A venda histórica 108 tem número na origem; o vínculo operacional
    -- ainda não foi definido. Mesmo assim uma baixa ativa bloqueia o cheque.
    UPDATE erp_operacional.pagamentos_v2 SET numero_pedido=NULL WHERE codigo=8;
    INSERT INTO erp_operacional.mapa_numero_pedido VALUES
      (800,'0000108',1,800,0),(9,'outra referência',1,900,0),(10,'0000110',1,1000,0);
    INSERT INTO public.cliente_credito_lancamentos (tipo,cancelado_em,origem_empresa,origem_saida,origem_pdv)
      VALUES ('BAIXA_PARA_CREDITO',NULL,1,800,0),
             ('BAIXA_PARA_CREDITO',NULL,1,900,0),
             ('BAIXA_PARA_CREDITO','2026-12-15',1,1000,0);
  `);
  const rows = await consultar(db);
  assert.deepEqual(rows.filter(r => r.origem && r.livre).map(r => r.codigo), [1,10,11,12,13,14,15]);
  const movimento = await consultar(db, true, 99);
  assert.deepEqual(movimento.filter(r => r.origem && r.livre).map(r => r.codigo), [1,5,10,11,12,13,14,15]);
  const semPrestacao = await consultar(db, true, null);
  assert.deepEqual(semPrestacao,rows);
});
