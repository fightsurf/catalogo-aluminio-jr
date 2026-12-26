'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { salvarNaTransacao, buscarVersoesDaCarrada } = require('../src/services/legado/carradas-progresso/volumes-v2.service');

test('volumes, vinculo e fase sao atomicos com identidade historica exata', async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(`
  CREATE SCHEMA erp_operacional;
  CREATE SCHEMA fbw_9d6c6c740c584d28;
  CREATE TABLE erp_operacional.pedidos_v2(numero_pedido int primary key, numero text, saida_compat int, situacao text, tipopadrao int, dataentregue date, datacancelamento date, campo01 text, volumes numeric, dtmodificacao timestamp);
  CREATE TABLE erp_operacional.mapa_numero_pedido(numero_pedido int primary key, numero_original text, saida_origem int, empresa_origem int, pdv_origem int);
  CREATE TABLE erp_operacional.carradas_pedidos_v2(codigo int primary key,codigo_carrada int,numero_pedido int,qtde_volume int,classificacao text,entrega bytea,obs_entrega text);
  CREATE TABLE fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS"("CODIGO" int primary key,"SAIDA" int,"EMPRESA" int,"PDV" int,"NUMERO" bytea,"QTDE_VOLUME" int);
  CREATE TABLE public.carradas_pedidos_fases(codigo_carrada int,numero_pedido text,saida int,fase_codigo text,valor_boolean boolean,updated_at timestamp default now(),unique(codigo_carrada,numero_pedido,fase_codigo));
  CREATE TABLE public.carradas_pedidos_etiquetas_volumes(saida int,numero_pedido text,confirmado_boolean boolean,enviado_em timestamp);
  CREATE TABLE erp_operacional.pedidos_itens_v2(numero_pedido int,sequencia int,item int,descricao text,quantidade numeric,situacao text);
  CREATE TABLE public.produtos(id int,nome text,item_legado int,capacidade_caixa int);
  INSERT INTO erp_operacional.pedidos_itens_v2 VALUES(1,1,33,'Panela',13,'N'),(1,2,34,'Cabo',99,'N'),(1,3,35,'Cancelado',500,'C'),(2,1,33,'Panela',999,'N');
  INSERT INTO public.produtos VALUES(1,'Panela',33,5),(2,'Cabo',34,0);

  INSERT INTO erp_operacional.pedidos_v2 VALUES (1,'0001',NULL,'N',1,NULL,NULL,NULL,4,'2026-12-25'),(2,'0002',700,'N',1,NULL,NULL,NULL,2,'2026-12-25');
  INSERT INTO erp_operacional.mapa_numero_pedido VALUES(1,'0001',500,5,3);
  INSERT INTO erp_operacional.carradas_pedidos_v2 VALUES(10,20,1,0,'direto',NULL,NULL),(11,20,2,2,'direto',NULL,NULL);
  INSERT INTO fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS" VALUES(10,500,5,3,decode('30303031','hex'),0);
  `);
  const p={codigoCarrada:20,numeroPedido:'0001',saida:500,empresa:5,pdv:3,quantidade:6,concluido:true,versao:'2026-12-25 00:00:00'};
  const snapshot=async()=> (await db.query('SELECT h.volumes,v.qtde_volume,f.valor_boolean FROM erp_operacional.pedidos_v2 h JOIN erp_operacional.carradas_pedidos_v2 v USING(numero_pedido) LEFT JOIN public.carradas_pedidos_fases f ON f.codigo_carrada=v.codigo_carrada AND f.numero_pedido=h.numero WHERE h.numero_pedido=1')).rows[0];
  const original=await snapshot();
  const versoes=await buscarVersoesDaCarrada(db,20);
  assert.deepEqual(versoes.sort((a,b)=>a.codigo-b.codigo).map(({codigo,numero,saida,empresa,pdv,versao})=>({codigo,numero,saida,empresa,pdv,versao})),[
    {codigo:10,numero:'0001',saida:500,empresa:5,pdv:3,versao:p.versao},
    {codigo:11,numero:'0002',saida:700,empresa:-1,pdv:0,versao:p.versao}
  ]);
  await db.exec('BEGIN');
  const calc=await salvarNaTransacao(db,{...p,quantidade:undefined,concluido:false,automatico:true});
  assert.equal(calc.quantidade,3);
  assert.equal(calc.confirmacaoNova,false);
  assert.equal(calc.itens.length,2);
  assert.deepEqual(await snapshot(),{volumes:'3',qtde_volume:3,valor_boolean:false});
  const manual=await salvarNaTransacao(db,{...p,quantidade:3,versao:calc.versao});
  assert.equal(manual.confirmacaoNova,true);
  assert.equal((await salvarNaTransacao(db,{...p,quantidade:3,versao:manual.versao})).confirmacaoNova,false);
  await db.exec('ROLLBACK');
  assert.deepEqual(await snapshot(),original);
  await db.exec("INSERT INTO public.produtos VALUES(4,'Duplicado',33,2)");
  await assert.rejects(()=>salvarNaTransacao(db,{...p,automatico:true,concluido:false}),/associação única/);
  await db.exec('DELETE FROM public.produtos WHERE id=4');
  await db.exec('UPDATE public.produtos SET capacidade_caixa=NULL WHERE id=1');
  await assert.rejects(()=>salvarNaTransacao(db,{...p,automatico:true,concluido:false}),/capacidade/);
  await db.exec('UPDATE public.produtos SET capacidade_caixa=5 WHERE id=1');
  assert.deepEqual(await snapshot(),original);
  for (const [changes,error] of [[{empresa:9},/inexistente/],[{numeroPedido:'0002'},/divergente/],[{versao:'antiga'},/desatualizada/],[{codigoCarrada:21},/Vinculo/]]) await assert.rejects(()=>salvarNaTransacao(db,{...p,...changes}),error);
  await db.exec('BEGIN');
  await db.exec('UPDATE erp_operacional.mapa_numero_pedido SET empresa_origem=NULL WHERE numero_pedido=1');
  await assert.rejects(()=>salvarNaTransacao(db,{...p,empresa:-1}),/inexistente/);
  await db.exec('ROLLBACK');
  await db.exec("INSERT INTO public.carradas_pedidos_fases(codigo_carrada,numero_pedido,saida,fase_codigo,valor_boolean) VALUES(20,'0001',500,'ETIQUETA_VOLUMES',true)");
  await assert.rejects(()=>salvarNaTransacao(db,p),/Etiqueta/);
  await db.exec("DELETE FROM public.carradas_pedidos_fases WHERE fase_codigo='ETIQUETA_VOLUMES'");
  await db.exec('BEGIN');
  const a=await salvarNaTransacao(db,p);
  assert.equal(a.alterado,true);
  assert.equal(a.confirmacaoNova,true);
  assert.deepEqual(await snapshot(),{volumes:'6',qtde_volume:6,valor_boolean:true});
  assert.equal((await salvarNaTransacao(db,{...p,versao:a.versao})).alterado,false);
  await db.exec('ROLLBACK');
  assert.deepEqual(await snapshot(),original);
  await db.exec('BEGIN');
  const falha={query:(sql,args)=>sql.startsWith('INSERT INTO public.carradas_pedidos_fases')?Promise.reject(Error('falha simulada')):db.query(sql,args)};
  await assert.rejects(()=>salvarNaTransacao(falha,p),/falha simulada/);
  await db.exec('ROLLBACK');
  assert.deepEqual(await snapshot(),original);
  await db.exec("INSERT INTO public.carradas_pedidos_etiquetas_volumes VALUES(500,'0001',true,NULL)");
  await assert.rejects(()=>salvarNaTransacao(db,p),/Etiqueta/);
  await db.exec("DELETE FROM public.carradas_pedidos_etiquetas_volumes; INSERT INTO public.carradas_pedidos_fases(codigo_carrada,numero_pedido,saida,fase_codigo,valor_boolean) VALUES(21,'0001',500,'QTDE_VOLUMES',true)");
  await assert.rejects(()=>salvarNaTransacao(db,p),/Fase de volumes/);
  await db.exec('DELETE FROM public.carradas_pedidos_fases; INSERT INTO erp_operacional.carradas_pedidos_v2 VALUES(12,21,1,0,\'direto\',NULL,NULL)');
  await assert.rejects(()=>salvarNaTransacao(db,p),/Vinculo/);
  await db.exec('BEGIN');
  const n=await salvarNaTransacao(db,{...p,numeroPedido:'0002',saida:700,empresa:-1,pdv:0,quantidade:3,concluido:false});
  assert.equal(n.alterado,true);
  await db.exec('ROLLBACK');
  assert.equal((await db.query('SELECT "QTDE_VOLUME" AS quantidade FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS"')).rows[0].quantidade,0);
});

