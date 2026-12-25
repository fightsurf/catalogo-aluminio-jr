'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const dbPath = require.resolve('../db/connection');
const servicePath = require.resolve('../src/services/pedidos/pedidos-escrita.service');
const contrato = require('../src/services/admin/migracao-firebird/contrato.json');
const compatPath = require.resolve('../src/services/pedidos/identificadores-compat.service');
const leituraPath = require.resolve('../src/services/pedidos/pedidos-v2-leitura.service');

test('pedido nativo guarda número comercial, move carrada sem mudar o vínculo e nunca altera histórico', async (t)=>{
 const db = new PGlite();
 t.after(async()=>{for(const p of [dbPath,servicePath,compatPath,leituraPath])delete require.cache[p];await db.close();});
 await db.exec(`
 CREATE SCHEMA erp_operacional;
 CREATE SCHEMA fbw_9d6c6c740c584d28;
 CREATE TABLE public.clientes(id integer PRIMARY KEY, ativo boolean, nome text, cidade text, uf text, telefone_principal text);
 CREATE TABLE public.vendedores(id integer PRIMARY KEY, ativo boolean, nome text);
 CREATE TABLE public.produtos(item_legado integer, preco numeric, ativo boolean);
 INSERT INTO public.produtos VALUES(104635,36,true);
 CREATE TABLE erp_operacional.pedido_valor_embutido_v2(numero_pedido integer,valor_embutido jsonb);
 CREATE TABLE public.cliente_credito_lancamentos(origem_saida bigint,numero_pedido varchar);
 CREATE TABLE public.prestacao_pagamentos(origem_saida bigint);
 CREATE TABLE public.prestacao_pagamento_origens(origem_saida bigint);
 CREATE TABLE public.carradas_pedidos_fases(numero_pedido varchar,saida integer);
 CREATE TABLE public.carradas_pedidos_etiquetas_volumes(numero_pedido varchar,saida integer);
 CREATE TABLE public.carradas_pedidos_local_entrega(numero_pedido varchar,saida integer);
 CREATE TABLE public.carradas_pedidos_fases_notificacoes(numero_pedido varchar);
 CREATE TABLE public.pedido_promocoes_posvenda(pedido_ref bigint,pedido_numero text);
 CREATE TABLE public.pedido_valor_embutido_operacoes(pedido_ref bigint,pedido_numero text);
 CREATE TABLE fbw_9d6c6c740c584d28."ITENS"("ITEM" integer PRIMARY KEY);
 CREATE TABLE fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS"("CODIGO" integer PRIMARY KEY);
 CREATE TABLE fbw_9d6c6c740c584d28."SAIDAS"("SAIDA" integer);
 CREATE TABLE fbw_9d6c6c740c584d28."SAIDASITENS"("SAIDAITEM" integer);
 CREATE TABLE fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO"("CODIGO" integer,"COD_VENDA" integer,"EMPRESA" integer,"SAIDA" integer,"PDV" integer);
 CREATE TABLE erp_operacional.mapa_numero_pedido(numero_pedido integer PRIMARY KEY,saida_origem integer,empresa_origem integer,pdv_origem integer,numero_original text);
 CREATE TABLE erp_operacional.mapa_itens_pedido(numero_pedido integer,sequencia_nova integer,saidaitem_origem integer,sequencia_original integer,linha_origem integer);
 CREATE TABLE erp_operacional.pagamentos_v2(codigo integer PRIMARY KEY,numero_pedido integer,condicao text,data_vencimento date,pago text,data_pgto date,valor numeric,titular_cheque text,observacao text,numero_cheque text);
 CREATE TABLE erp_operacional.pedidos_v2(numero_pedido integer PRIMARY KEY,numero text,data date,favorecido integer,vendedor integer,obs text,volumes numeric,total numeric,totalitens numeric,totalprodutos numeric,situacao text,tipopadrao integer,dataentregue date,datacancelamento date);
 CREATE TABLE erp_operacional.pedidos_itens_v2(numero_pedido integer REFERENCES erp_operacional.pedidos_v2,sequencia integer,item integer,descricao text,quantidade numeric,preco numeric,subtotalitem numeric,situacao text,PRIMARY KEY(numero_pedido,sequencia));
 CREATE TABLE erp_operacional.carradas_v2(codigo integer PRIMARY KEY,data timestamp,motorista bytea);
 CREATE TABLE erp_operacional.carradas_pedidos_v2(codigo integer PRIMARY KEY,codigo_carrada integer REFERENCES erp_operacional.carradas_v2,numero_pedido integer REFERENCES erp_operacional.pedidos_v2,qtde_volume integer,classificacao text,observacao text,entrega bytea,obs_entrega text);
 INSERT INTO public.clientes VALUES (257436,true,'CLIENTE TESTE','CIDADE','PB','');
 INSERT INTO public.vendedores VALUES (42742,true,'VENDEDOR TESTE');
 INSERT INTO fbw_9d6c6c740c584d28."ITENS" VALUES (104635);
 INSERT INTO erp_operacional.pedidos_v2(numero_pedido,numero,situacao) VALUES (20215,'0020215','N');
 INSERT INTO erp_operacional.mapa_numero_pedido VALUES(20215,20216,5,3,'0020215');
 INSERT INTO erp_operacional.pedidos_itens_v2(numero_pedido,sequencia,item,descricao,quantidade,preco,subtotalitem,situacao) VALUES(20215,1,104635,'HISTÓRICO',2,35,70,'N');
 INSERT INTO erp_operacional.mapa_itens_pedido VALUES(20215,1,271976,4,1);
 INSERT INTO fbw_9d6c6c740c584d28."SAIDAS" VALUES(20216),(271974);
 INSERT INTO fbw_9d6c6c740c584d28."SAIDASITENS" VALUES(271976);
 INSERT INTO erp_operacional.carradas_v2 VALUES (1718,'2026-12-25',decode('4a6fe36f','hex')),(1717,'2026-12-26',decode('4a6f73e9','hex'));
 INSERT INTO fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS" VALUES(16283);
 INSERT INTO erp_operacional.carradas_pedidos_v2(codigo,codigo_carrada,numero_pedido,qtde_volume,classificacao) VALUES (16283,1718,20215,1,'direto');
 `);
 // Reproduz todas as colunas projetadas pelo contrato no banco isolado.
 for(const [logical,table] of [['SAIDAS','pedidos_v2'],['SAIDASITENS','pedidos_itens_v2']]){
  const skip=new Set(['EMPRESA','SAIDA','PDV','SAIDAITEM','NUMERO','SEQUENCIA']);
  const sql=contrato.tabelas.find(x=>x.nome===logical).colunas.filter(x=>!skip.has(x.nome)).map(x=>'ADD COLUMN IF NOT EXISTS "'+x.nome.toLowerCase()+'" '+(x.codec==='bytes'?'text':x.tipo_pg)).join(',');
  await db.exec('ALTER TABLE erp_operacional.'+table+' '+sql);
 }
 const query=async(sql,params)=>{const r=await db.query(sql,params??[]);return {...r,rowCount:r.rows.length};};
 require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:{query,connect:async()=>({query,release(){}})}};
 delete require.cache[servicePath];
 const service=require(servicePath);
 const payload={data:'2026-12-25',favorecido:257436,vendedor:42742,volumes:1,carrada_codigo:1718,itens:[{item:104635,descricao:'TESTE',quantidade:2,preco:35}]};
 const ids=require(compatPath);
 const leitor=require(leituraPath);
 const preparar=require('../src/services/legado/postgres-leitura/query').prepare;
 await ids.preparar();
 await service.prepararSequenciaVinculos();
 const antes=await leitor.consultarItensLegado(20216);
 assert.equal(antes.numero_pedido,20215);
 assert.equal(antes.itens[0].saidaItem,271976);
 assert.equal(antes.itens[0].sequencia,4);
 const testResult=await service.testarCicloCarradas(payload,1717,20215);
 assert.ok(testResult.sequenciaSemReuso && testResult.numeroComercial && testResult.historicoProtegido);
 const impreciso=await service.inserir({...payload,itens:[{item:104635,descricao:'TESTE',quantidade:1,preco:1.005}]},{testeReversao:true});
 assert.equal(impreciso.pedido.total,1.01);
 await assert.rejects(()=>service.inserir({...payload,itens:[{item:104635,descricao:'TESTE',quantidade:0.0000001,preco:35}]},{testeReversao:true}),/Precisão/);
 const mutacoes=await service.testarCicloMutacoes(payload,20216);
 assert.ok(mutacoes.edicao && mutacoes.copia && mutacoes.cancelamento && mutacoes.semPersistencia && mutacoes.versaoProtegida);
 assert.equal((await query('SELECT count(*) AS total FROM erp_operacional.pedidos_v2')).rows[0].total,1);
 await ids.preparar(); // Não reinicia os identificadores.
 await service.prepararSequenciaVinculos(); // Não reinicia o contador.
 const pedido=await service.inserir(payload);
 assert.equal(pedido.pedido.numero,20216);
 assert.ok(pedido.pedido.saidaCompat>testResult.saidaAposRollback);
 const lido=await leitor.consultarItensLegado(pedido.pedido.saidaCompat);
 assert.equal(lido.numero_pedido,20216);
 assert.equal(lido.itens[0].saidaItem,pedido.pedido.itens[0].saidaItem);
 assert.equal((await leitor.consultarItensLegado(20216)).numero_pedido,20215);
 const detalhe=await leitor.consultarDetalheNativo(pedido.pedido.saidaCompat);
 assert.equal(detalhe.versao,pedido.pedido.versao);
 assert.equal(detalhe.cliente.nome,'CLIENTE TESTE');
 assert.equal(detalhe.vendedor.nome,'VENDEDOR TESTE');
 assert.equal(detalhe.carradaAtual.descricao,'João');
 assert.equal(await leitor.consultarDetalheNativo(20216),null);
 const {createDispatcher}=require('../src/services/legado/postgres-leitura/dispatcher');
 const flagAnterior=process.env.PEDIDOS_V2_PROJECAO;
 let leiturasAntigas=0;
 const dispatcher=createDispatcher({services:{pedidosV2:leitor,pedidos:{buscarDetalheEdicaoPedido:async()=>{leiturasAntigas++;return {itens:[],origem:'historico'};}}}});
 try{
  process.env.PEDIDOS_V2_PROJECAO='1';
  const resposta=await dispatcher.dispatch('GET','/api/legado/pedidos/'+pedido.pedido.saidaCompat+'/detalhe');
  assert.equal(resposta.data.idMestre,pedido.pedido.saidaCompat);
  assert.equal(resposta.data.versao,pedido.pedido.versao);
  const itens=await dispatcher.dispatch('GET','/api/legado/pedidos/'+pedido.pedido.saidaCompat+'/itens');
  assert.equal(itens.data.itens[0].saidaItem,pedido.pedido.itens[0].saidaItem);
  assert.equal(itens.data.versao,pedido.pedido.versao);
  assert.equal(leiturasAntigas,0);
  assert.equal((await dispatcher.dispatch('GET','/api/legado/pedidos/20216/detalhe')).data.origem,'historico');
  assert.equal(leiturasAntigas,1);
  process.env.PEDIDOS_V2_PROJECAO='0';
  assert.equal((await dispatcher.dispatch('GET','/api/legado/pedidos/'+pedido.pedido.saidaCompat+'/detalhe')).data.origem,'historico');
  assert.equal(leiturasAntigas,2);
 }finally{if(flagAnterior===undefined)delete process.env.PEDIDOS_V2_PROJECAO;else process.env.PEDIDOS_V2_PROJECAO=flagAnterior;}
 const outro=await service.inserir(payload);
 assert.equal(outro.pedido.numero,20217);
 assert.ok(outro.pedido.saidaCompat>pedido.pedido.saidaCompat);
 assert.ok(outro.pedido.itens[0].saidaItem>pedido.pedido.itens[0].saidaItem);
 await ids.preparar(); // Aceita registros nativos válidos sem renumerá-los.
 // Cada classe de dependência bloqueia uma mutação; nada é apagado.
 const alvo=outro.pedido;
 const casos=[
  ["INSERT INTO public.cliente_credito_lancamentos VALUES ($1,NULL)","DELETE FROM public.cliente_credito_lancamentos WHERE origem_saida=$1",alvo.saidaCompat],
  ["INSERT INTO public.prestacao_pagamento_origens VALUES ($1)","DELETE FROM public.prestacao_pagamento_origens WHERE origem_saida=$1",alvo.saidaCompat],
  ["INSERT INTO public.carradas_pedidos_fases VALUES ($1,NULL)","DELETE FROM public.carradas_pedidos_fases WHERE numero_pedido=$1",alvo.numeroFormatado],
  ["INSERT INTO public.carradas_pedidos_fases_notificacoes VALUES ($1)","DELETE FROM public.carradas_pedidos_fases_notificacoes WHERE numero_pedido=$1",String(alvo.numero)],
  ["INSERT INTO public.pedido_promocoes_posvenda VALUES ($1,NULL)","DELETE FROM public.pedido_promocoes_posvenda WHERE pedido_ref=$1",alvo.saidaCompat],
  ["INSERT INTO erp_operacional.pedido_valor_embutido_v2 VALUES ($1,'{}')","DELETE FROM erp_operacional.pedido_valor_embutido_v2 WHERE numero_pedido=$1",alvo.numero],
  ["INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,valor) VALUES(99,$1,1)","DELETE FROM erp_operacional.pagamentos_v2 WHERE codigo=99 AND numero_pedido=$1",alvo.numero]
 ];
 for(const [inserir,limpar,ref] of casos){
  await query(inserir,[ref]);
  await assert.rejects(()=>service.editar(alvo.saidaCompat,{versao:alvo.versao,volumes:4}),/dependências/);
  await assert.rejects(()=>service.copiar(alvo.saidaCompat,{versao:alvo.versao,carrada_codigo:1718}),/dependências/);
  await assert.rejects(()=>service.cancelar(alvo.saidaCompat,{versao:alvo.versao,motivo:'TESTE'}),/dependências/);
  await query(limpar,[ref]);
 }
 const mudanca=await service.editar(alvo.saidaCompat,{versao:alvo.versao,volumes:3});
 assert.notEqual(mudanca.versao,alvo.versao);
 const cancelado=await service.cancelar(alvo.saidaCompat,{versao:mudanca.versao,motivo:'TESTE'});
 assert.equal(cancelado.situacao,'C');
 await assert.rejects(()=>service.copiar(alvo.saidaCompat,{versao:cancelado.versao,carrada_codigo:1718}),/cancelado/);
 // Uma nova associação financeira usa o mesmo ID técnico do cabeçalho.
 await query("INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,valor) VALUES(1,20216,10),(2,20215,20),(3,20215,30)");
 await query('INSERT INTO fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" VALUES(3,77,8,999,9)');
 const detalheComPagamento=await leitor.consultarDetalheNativo(pedido.pedido.saidaCompat);
 assert.equal(detalheComPagamento.totalPago,10);
 assert.equal(detalheComPagamento.totalLiquidado,0);
 assert.equal(detalheComPagamento.saldoRestante,60);
 const proj=preparar('SELECT CODIGO,SAIDA,EMPRESA,PDV FROM GEORGE_VENDAS_PGTO ORDER BY CODIGO',[],'fbw_9d6c6c740c584d28',{v2:true});
 assert.deepEqual((await query(proj.text,proj.values)).rows,[{codigo:1,saida:pedido.pedido.saidaCompat,empresa:-1,pdv:0},{codigo:2,saida:20216,empresa:5,pdv:3},{codigo:3,saida:999,empresa:8,pdv:9}]);
 assert.equal(pedido.carradaVinculada.descricao,'João');
 assert.ok(pedido.carradaVinculada.codigoVinculo>testResult.codigoAposRollback);
 const movido=await service.moverCarrada(20216,1717);
 assert.equal(movido.codigoVinculo,pedido.carradaVinculada.codigoVinculo);
 assert.equal(movido.descricao,'José');
 const links=await query('SELECT codigo,codigo_carrada,qtde_volume FROM erp_operacional.carradas_pedidos_v2 WHERE numero_pedido=20216');
 assert.deepEqual(links.rows,[{codigo:movido.codigoVinculo,codigo_carrada:1717,qtde_volume:1}]);
 await assert.rejects(()=>service.moverCarrada(20215,1717),/histórico/);
 await assert.rejects(()=>service.moverCarrada(20216,9999),/inexistente/);
 await query("UPDATE erp_operacional.pedidos_v2 SET dataentregue='2026-12-25' WHERE numero_pedido=20216");
 await assert.rejects(()=>service.moverCarrada(20216,1718),/já entregue/);
 // Duas chaves de origem idênticas continuam ambíguas: não escolher um pedido arbitrário.
 await query("INSERT INTO erp_operacional.mapa_numero_pedido VALUES(99999,20216,7,8,'HIST')");
 assert.equal(await leitor.consultarItensLegado(20216),null);
});
