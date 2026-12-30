'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const dbPath = require.resolve('../db/connection');
const servicePath = require.resolve('../src/services/pedidos/pedidos-escrita.service');
const contrato = require('../src/services/admin/migracao-firebird/contrato.json');
const compatPath = require.resolve('../src/services/pedidos/identificadores-compat.service');
const leituraPath = require.resolve('../src/services/pedidos/pedidos-v2-leitura.service');
test('sintaxe exata dos arquivos da leitura de itens',()=>{
 const {execFileSync}=require('node:child_process');
 for(const path of [leituraPath,__filename])execFileSync(process.execPath,['--check',path]);
});

test('pedido nativo guarda número comercial, move carrada sem mudar o vínculo e nunca altera histórico', async (t)=>{
 const db = new PGlite();
 t.after(async()=>{for(const p of [dbPath,servicePath,compatPath,leituraPath])delete require.cache[p];await db.close();});
 await db.exec(`
 CREATE SCHEMA erp_operacional;
 CREATE SCHEMA fbw_9d6c6c740c584d28;
 CREATE TABLE public.clientes(id integer PRIMARY KEY, ativo boolean, nome text, cidade text, uf text, telefone_principal text);
 CREATE TABLE public.vendedores(id integer PRIMARY KEY, ativo boolean, nome text);
 CREATE TABLE public.produtos(id integer PRIMARY KEY,nome text,item_legado integer, preco numeric, ativo boolean,capacidade_caixa numeric DEFAULT 2);
 INSERT INTO public.produtos(id,nome,item_legado,preco,ativo) VALUES(1,'PRODUTO',104635,36,true);
 CREATE TABLE erp_operacional.pedido_valor_embutido_v2(numero_pedido integer PRIMARY KEY,valor_embutido jsonb NOT NULL,atualizado_em timestamptz NOT NULL DEFAULT now());
 CREATE TABLE public.cliente_credito_lancamentos(origem_saida bigint,numero_pedido varchar);
 CREATE TABLE public.prestacao_pagamentos(origem_saida bigint);
 CREATE TABLE public.prestacao_pagamento_origens(origem_saida bigint);
 CREATE TABLE public.carradas_pedidos_fases(numero_pedido varchar,saida integer,codigo_carrada integer,fase_codigo text,valor_boolean boolean,updated_at timestamp,UNIQUE(codigo_carrada,numero_pedido,fase_codigo));
 CREATE TABLE public.carradas_pedidos_etiquetas_volumes(numero_pedido varchar,saida integer,confirmado_boolean boolean,enviado_em timestamp);
 CREATE TABLE public.carradas_pedidos_local_entrega(numero_pedido varchar,saida integer);
 CREATE TABLE public.carradas_pedidos_fases_notificacoes(numero_pedido varchar);
 CREATE TABLE public.pedido_promocoes_posvenda(pedido_ref bigint,pedido_numero text);
 CREATE TABLE public.pedido_valor_embutido_operacoes(pedido_ref bigint,pedido_numero text);
 CREATE TABLE fbw_9d6c6c740c584d28."ITENS"("ITEM" integer PRIMARY KEY);
 CREATE TABLE fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS"("CODIGO" integer PRIMARY KEY,"NUMERO" bytea,"SAIDA" integer,"EMPRESA" integer,"PDV" integer);
 CREATE TABLE fbw_9d6c6c740c584d28."SAIDAS"("SAIDA" integer);
 CREATE TABLE fbw_9d6c6c740c584d28."SAIDASITENS"("SAIDAITEM" integer, "__fb_linha" bigint PRIMARY KEY);
 CREATE TABLE fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO"("CODIGO" integer,"COD_VENDA" integer,"EMPRESA" integer,"SAIDA" integer,"PDV" integer);
 CREATE TABLE erp_operacional.mapa_numero_pedido(numero_pedido integer PRIMARY KEY,saida_origem integer,empresa_origem integer,pdv_origem integer,numero_original text);
 CREATE TABLE erp_operacional.mapa_itens_pedido(numero_pedido integer,sequencia_nova integer,saidaitem_origem integer,sequencia_original integer,linha_origem integer,saida_origem integer);
 CREATE TABLE erp_operacional.pagamentos_v2(codigo integer PRIMARY KEY,numero_pedido integer,condicao text,data_vencimento date,pago text,data_pgto date,valor numeric,titular_cheque text,observacao text,numero_cheque text);
 CREATE TABLE erp_operacional.pedidos_v2(numero_pedido integer PRIMARY KEY,numero text,data date,favorecido integer,vendedor integer,obs text,volumes numeric,total numeric,totalitens numeric,totalprodutos numeric,situacao text,tipopadrao integer,dataentregue date,datacancelamento date);
 CREATE TABLE erp_operacional.pedidos_itens_v2(numero_pedido integer REFERENCES erp_operacional.pedidos_v2,sequencia integer,item integer,descricao text,quantidade numeric,preco numeric,subtotalitem numeric,situacao text,PRIMARY KEY(numero_pedido,sequencia));
 CREATE TABLE erp_operacional.carradas_v2(codigo integer PRIMARY KEY,data timestamp,motorista bytea);
 CREATE TABLE public.carradas_status_resumo(codigo_carrada int PRIMARY KEY,vendas_bloqueadas boolean);
 CREATE TABLE erp_operacional.carradas_pedidos_v2(codigo integer PRIMARY KEY,codigo_carrada integer REFERENCES erp_operacional.carradas_v2,numero_pedido integer REFERENCES erp_operacional.pedidos_v2,qtde_volume integer,classificacao text,observacao text,entrega bytea,obs_entrega text);
 INSERT INTO public.clientes VALUES (257436,true,'CLIENTE TESTE','CIDADE','PB',''),(257437,true,'OUTRO CLIENTE','CIDADE','PB',''),(257438,false,'INATIVO','CIDADE','PB','');
 INSERT INTO public.vendedores VALUES (42742,true,'VENDEDOR TESTE');
 INSERT INTO fbw_9d6c6c740c584d28."ITENS" VALUES (104635);
 INSERT INTO erp_operacional.pedidos_v2(numero_pedido,numero,situacao) VALUES (20215,'0020215','N');
 INSERT INTO erp_operacional.mapa_numero_pedido VALUES(20215,20216,5,3,'0020215');
 INSERT INTO erp_operacional.pedidos_itens_v2(numero_pedido,sequencia,item,descricao,quantidade,preco,subtotalitem,situacao) VALUES(20215,1,104635,'HISTÓRICO',2,35,70,'N');
 INSERT INTO erp_operacional.mapa_itens_pedido VALUES(20215,1,271976,4,1,20216);
 INSERT INTO fbw_9d6c6c740c584d28."SAIDAS" VALUES(20216),(271974);
 INSERT INTO fbw_9d6c6c740c584d28."SAIDASITENS" VALUES(271976,1);
 INSERT INTO erp_operacional.carradas_v2 VALUES (1718,'2026-12-25',decode('4a6fe36f','hex')),(1717,'2026-12-26',decode('4a6f73e9','hex'));
 INSERT INTO fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS" VALUES(16283,decode('30303230323135','hex'),999999,7,8);
 INSERT INTO erp_operacional.carradas_pedidos_v2(codigo,codigo_carrada,numero_pedido,qtde_volume,classificacao) VALUES (16283,1718,20215,1,'direto');
 `);
 // Reproduz todas as colunas projetadas pelo contrato no banco isolado.
 for(const [logical,table] of [['SAIDAS','pedidos_v2'],['SAIDASITENS','pedidos_itens_v2']]){
  const skip=new Set(['EMPRESA','SAIDA','PDV','SAIDAITEM','NUMERO','SEQUENCIA']);
  const sql=contrato.tabelas.find(x=>x.nome===logical).colunas.filter(x=>!skip.has(x.nome)).map(x=>'ADD COLUMN IF NOT EXISTS "'+x.nome.toLowerCase()+'" '+(x.codec==='bytes'?'text':x.tipo_pg)).join(',');
  await db.exec('ALTER TABLE erp_operacional.'+table+' '+sql);
 }
 // A projeção deve manter até os itens sem cabeçalho, com todos os campos originais.
 const origemCols=contrato.tabelas.find(x=>x.nome==='SAIDASITENS').colunas.filter(x=>x.nome!=='SAIDAITEM').map(x=>'ADD COLUMN IF NOT EXISTS "'+x.nome+'" '+x.tipo_pg).join(',');
 await db.exec('ALTER TABLE fbw_9d6c6c740c584d28."SAIDASITENS" '+origemCols);
 await db.exec('INSERT INTO fbw_9d6c6c740c584d28."SAIDASITENS"("__fb_linha","SAIDAITEM","SAIDA","EMPRESA","PDV","SEQUENCIA","ITEM","DESCRICAO","QUANTIDADE","PRECO","SUBTOTALITEM") VALUES(2,271975,999999,7,8,3,104635,decode(\'4f5246414f\',\'hex\'),2,10,20)');
 await db.exec('INSERT INTO erp_operacional.mapa_itens_pedido(numero_pedido,sequencia_nova,saidaitem_origem,sequencia_original,linha_origem,saida_origem) VALUES(NULL,NULL,271975,3,2,999999)');
 // PGlite não disponibiliza a conversão LATIN1. A fixture contém somente bytes ASCII
 // nos itens de origem; o SQL exato com LATIN1 é validado no PostgreSQL do Render.
 const consultas=[];
 const query=async(sql,params)=>{consultas.push(sql);const r=await db.query(sql.replace(/convert_from\((src\."[^"]+"), 'LATIN1'\)/g,"convert_from($1, 'UTF8')"),params??[]);return {...r,rowCount:r.rows.length};};
 require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:{query,connect:async()=>({query,release(){}})}};
 delete require.cache[servicePath];
 const service=require(servicePath);
 const payload={data:'2026-12-25',favorecido:257436,vendedor:42742,volumes:1,carrada_codigo:1718,itens:[{item:104635,descricao:'TESTE',quantidade:2,preco:35}]};
 const ids=require(compatPath);
 const leitor=require(leituraPath);
 const preparar=require('../src/services/legado/postgres-leitura/query').prepare;
 await ids.preparar();
 await service.prepararSequenciaVinculos();
 await db.exec('INSERT INTO public.carradas_status_resumo VALUES(1718,true)');
 await assert.rejects(()=>service.inserir(payload,{testeReversao:true}),/bloqueada para vendas/);
 await db.exec('DELETE FROM public.carradas_status_resumo');
 
 const orfao=preparar('SELECT SAIDAITEM,SAIDA,EMPRESA,PDV,QUANTIDADE,PRECO,SUBTOTALITEM FROM SAIDASITENS WHERE SAIDAITEM=?',[271975],'fbw_9d6c6c740c584d28',{v2:true});
 const linhaOrfa=(await query(orfao.text,orfao.values)).rows;
 assert.deepEqual(linhaOrfa,[{saidaitem:271975,saida:999999,empresa:7,pdv:8,quantidade:'2.000000',preco:'10.00000',subtotalitem:'20.000000'}]);
 const vinculoHistorico=preparar('SELECT CODIGO,NUMERO,SAIDA,EMPRESA,PDV FROM GEORGE_CARRADA_PEDIDOS WHERE CODIGO=?',[16283],'fbw_9d6c6c740c584d28',{v2:true});
 assert.deepEqual((await query(vinculoHistorico.text,vinculoHistorico.values)).rows,[{codigo:16283,numero:'0020215',saida:999999,empresa:7,pdv:8}]);
 

 consultas.length=0;
 const antes=await leitor.consultarItensLegado(20216);
 assert.equal(consultas.filter(sql=>/FROM erp_operacional\.pedidos_itens_v2/i.test(sql)).length,1);
 assert.ok(!consultas.some(sql=>/pagamentos_v2|pedido_valor_embutido_v2/.test(sql)));
 assert.equal(antes.carradas[0].codigo,16283);
 await db.exec('INSERT INTO erp_operacional.mapa_itens_pedido VALUES(20215,1,271977,5,3,20216)');
 assert.equal(await leitor.consultarItensLegado(20216),null);
 await db.exec('DELETE FROM erp_operacional.mapa_itens_pedido WHERE linha_origem=3');
 assert.equal(antes.numero_pedido,20215);
 assert.equal(antes.itens[0].saidaItem,271976);
 assert.equal(antes.itens[0].sequencia,4);
 const testResult=await service.testarCicloCarradas(payload,1717,20215);
 assert.ok(testResult.sequenciaSemReuso && testResult.numeroComercial && testResult.historicoProtegido);
 const idempotencia=await service.testarCicloInsercaoIdempotente(payload);
 assert.ok(idempotencia.reenvioMesmaChave && idempotencia.conflitoBloqueado && idempotencia.comprovanteImutavel && idempotencia.semPersistencia);
 const impreciso=await service.inserir({...payload,itens:[{item:104635,descricao:'TESTE',quantidade:1,preco:1.005}]},{testeReversao:true});
 assert.equal(impreciso.pedido.total,1.01);
 await assert.rejects(()=>service.inserir({...payload,itens:[{item:104635,descricao:'TESTE',quantidade:0.0000001,preco:35}]},{testeReversao:true}),/Precisão/);
 const mutacoes=await service.testarCicloMutacoes(payload,20216);
 const oper=await service.testarCicloOperacional(payload);assert.ok(oper.particao && oper.particaoIdempotente && oper.automatico && oper.confirmacaoVolumes && oper.expedicao && oper.copia && oper.copiaIdempotente && oper.semPersistencia);
 assert.ok(mutacoes.edicao && mutacoes.remocao && mutacoes.trocaCliente && mutacoes.valorEmbutido && mutacoes.copia && mutacoes.cancelamento && mutacoes.semPersistencia && mutacoes.versaoProtegida);
 assert.equal((await query('SELECT count(*) AS total FROM erp_operacional.pedidos_v2')).rows[0].total,1);
 await ids.preparar(); // Não reinicia os identificadores.
 await service.prepararSequenciaVinculos(); // Não reinicia o contador.
 const pedido=await service.inserir(payload);
 assert.equal(pedido.pedido.numero,20216);
 assert.ok(pedido.pedido.saidaCompat>testResult.saidaAposRollback);
 consultas.length=0;
 const lido=await leitor.consultarItensLegado(pedido.pedido.saidaCompat);
 assert.equal(consultas.filter(sql=>/FROM erp_operacional\.pedidos_itens_v2/i.test(sql)).length,1);
 assert.ok(!consultas.some(sql=>/pagamentos_v2|pedido_valor_embutido_v2/.test(sql)));
 assert.equal(lido.carradas[0].codigo_carrada,1718);
 assert.equal(lido.numero_pedido,20216);
 assert.equal(lido.itens[0].saidaItem,pedido.pedido.itens[0].saidaItem);
 // O filtro deve selecionar a chave V2 antes de ler itens e a linha física
 // para órfãos. Compare o contrato inteiro contra a projeção não otimizada.
 const sqlItens='SELECT T.SAIDAITEM,T.SEQUENCIA,T.ITEM,T.DESCRICAO,T.QUANTIDADE,T.PRECO,T.SUBTOTALITEM FROM SAIDASITENS T WHERE T.SAIDA = ? ORDER BY T.SEQUENCIA NULLS FIRST';
 for(const id of [20216,999999,pedido.pedido.saidaCompat,999998]){
  const antiga=preparar(sqlItens,[id],'fbw_9d6c6c740c584d28',{v2:true});
  const nova=preparar(sqlItens,[id],'fbw_9d6c6c740c584d28',{v2:true,porSaidaPedido:true});
  assert.match(nova.text,/v\.numero_pedido IN/);
  assert.match(nova.text,/mi\.linha_origem=src\."__fb_linha"/);
  assert.deepEqual((await query(nova.text,nova.values)).rows,(await query(antiga.text,antiga.values)).rows);
 }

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
 // Cada classe de dependência bloqueia edição e cópia, mas não o cancelamento.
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
  await assert.rejects(()=>service.mutarComDetalhe(alvo.saidaCompat,'trocar_cliente',{versao:alvo.versao,favorecidoAtual:257436,novoFavorecido:257437}),/dependências/);
  await assert.rejects(()=>service.copiar(alvo.saidaCompat,{versao:alvo.versao,carrada_codigo:1718}),/dependências/);
  const cancelamento=await service.mutarComDetalhe(alvo.saidaCompat,'cancelar',{versao:alvo.versao,motivo:'TESTE'},{testeReversao:true});
  assert.equal(cancelamento.detalhe.situacao,'C');
  assert.equal(cancelamento.detalhe.motivoCancelamento,'TESTE');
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
 // Contrato HTTP real, com banco PGlite e apenas integrações externas substituídas.
 const Module=require('node:module'),express=require('express'),{once}=require('node:events');
 const legacyPath=require.resolve('../src/services/legado/pedido/pedidosLegado.service');
 const routePath=require.resolve('../src/routes/legado/pedido/pedidosLegado.routes');
 const insercaoPath=require.resolve('../src/routes/legado/pedidos-insercao-v2/pedidos-insercao-v2.routes');
 const insercaoServicePath=require.resolve('../src/services/legado/pedidos-insercao-v2/pedidos-insercao-v2.service');
 let avisosInsercao=0;
 const antigoLoad=Module._load;
 let router,legado,routerInsercao;
 const mocked={
  '../../whatsapp/envio-whatsapp.service':{},'./pedidoPdf.service':{},
  '../../prestacao_contas/prestacao_contas.service':{},'../clientes-creditos/clientes-creditos.service':{},
  '../../volume/volume.service':{calcular:async()=>({total_volumes:5,itens:[]})},
  './valor-embutido.service':{}
 };
 try{
  Module._load=function(request,parent,isMain){
   if(parent?.filename===legacyPath&&Object.hasOwn(mocked,request))return mocked[request];
   if(parent?.filename===routePath&&/resumo-pedido-(ia|voz-config)\.service/.test(request))return {};
   if(parent?.filename===insercaoServicePath){
     if(request==='../../produto/produto.service')return {};
     if(request==='../clientes/clientes.service')return {buscarCliente:async()=>({nome:'CLIENTE TESTE',telefonePrincipal:'5583999999999'})};
     if(request==='../../whatsapp/envio-whatsapp.service')return {enviarMensagem:async()=>{avisosInsercao++;}};
     if(request==='../../whatsapp/central-controle.service')return {comFuncionalidade:async(_f,fn)=>fn()};
   }
   return antigoLoad.call(this,request,parent,isMain);
  };
  legado=require(legacyPath);router=require(routePath);routerInsercao=require(insercaoPath);
 }finally{Module._load=antigoLoad;}
 const vars={ADMIN_USER:'teste-mutacoes',ADMIN_PASSWORD:'senha-ficticia-testes',ADMIN_SESSION_SECRET:'chave-ficticia-testes-ajr',PEDIDOS_V2_ESCRITA:'1',PEDIDOS_V2_PROJECAO:'1',CARRADAS_V2_ESCRITA:'1',PEDIDOS_V2_MUTACOES:'0',PEDIDOS_V2_EDICAO_POSTGRES:'0',PEDIDOS_V2_OPERACOES_POSTGRES:'0',PEDIDOS_V2_COPIA_LEITURA:'0'};
 const ambiente=Object.fromEntries(Object.keys(vars).map(k=>[k,process.env[k]]));
 Object.assign(process.env,vars);
 t.after(()=>{for(const [k,v] of Object.entries(ambiente)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 const apiPedido=(await service.inserir(payload)).pedido,id=apiPedido.saidaCompat;
 await assert.rejects(()=>legado.atualizarPedido(id,{versao:apiPedido.versao,obs:'NÃO GRAVAR'}),/ainda não habilitada/);
 await assert.rejects(()=>legado.alterarClientePedido(id,{versao:apiPedido.versao,favorecidoAtual:257436,novoFavorecido:257437}),/não habilitada/);
 process.env.PEDIDOS_V2_MUTACOES='1';
 const app=express();app.use(express.json());app.use(require('../src/middlewares/adminAuth.middleware').authRoutes);app.use('/api/legado',router);app.use('/api/legado/pedidos-insercao-v2',routerInsercao);
 const servidor=app.listen(0,'127.0.0.1');await once(servidor,'listening');
 t.after(()=>{servidor.closeAllConnections();servidor.close();});
 const base='http://127.0.0.1:'+servidor.address().port;
 const path='/api/legado/pedidos/'+id;
 const req=(path,method='GET',body,headers={})=>fetch(base+path,{method,headers:{'Content-Type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
 let res=await req(path,'PUT',{versao:apiPedido.versao,obs:'NÃO GRAVAR'});
 assert.equal(res.status,401);
 res=await req('/auth/login','POST',{usuario:vars.ADMIN_USER,senha:vars.ADMIN_PASSWORD});
 assert.equal(res.status,200);
 const cookie=res.headers.get('set-cookie').split(';')[0];
 res=await req(path,'PUT',{versao:apiPedido.versao,obs:'NÃO GRAVAR'},{cookie,origin:'https://outro.dominio'});
 assert.equal(res.status,403);
 const auth={cookie,origin:base};
 res=await req('/api/legado/pedidos-insercao-v2','POST',{});assert.equal(res.status,401);
 res=await req('/api/legado/pedidos-insercao-v2','POST',{},{cookie,origin:'https://outro.dominio'});assert.equal(res.status,403);
 res=await req('/api/legado/pedidos-insercao-v2','POST',{},auth);assert.equal(res.status,400);
 const rateioNativo={versao:1,produto:{id:1,itemLegado:104635,nome:'PRODUTO'},valor:2,quantidadeTotal:2,acrescimoUnitario:1,totalDistribuido:2,diferenca:0,linhas:[{item:104635,quantidade:2,precoBase:34,precoAplicado:35,acrescimoUnitario:1}]};
 const insercao={...payload,itens:[{produto_id:1,quantidade:2,preco:35}],valorEmbutido:rateioNativo,requisicaoId:require('node:crypto').randomUUID(),aviso_whatsapp_carrada:true};
 const antesFlags=(await query('SELECT count(*) AS n FROM erp_operacional.pedidos_v2')).rows[0].n;
 process.env.PEDIDOS_V2_PROJECAO='0';
 res=await req('/api/legado/pedidos-insercao-v2','POST',insercao,auth);assert.equal(res.status,400);
 process.env.PEDIDOS_V2_PROJECAO='1';process.env.CARRADAS_V2_ESCRITA='0';
 res=await req('/api/legado/pedidos-insercao-v2','POST',insercao,auth);assert.equal(res.status,400);
 assert.equal((await query('SELECT count(*) AS n FROM erp_operacional.pedidos_v2')).rows[0].n,antesFlags);
 process.env.CARRADAS_V2_ESCRITA='1';
 res=await req('/api/legado/pedidos-insercao-v2','POST',insercao,auth);assert.equal(res.status,201);
 const original=await res.json();assert.equal(original.avisoWhatsappCarrada.status,'aceito_pelo_provedor');
 process.env.CARRADAS_V2_ESCRITA='0';
 res=await req('/api/legado/pedidos-insercao-v2','POST',insercao,auth);assert.equal(res.status,200);
 assert.equal((await res.json()).reutilizada,true);
 process.env.CARRADAS_V2_ESCRITA='1';
 assert.equal(avisosInsercao,1);
 const meta=(await query('SELECT v.valor_embutido FROM erp_operacional.pedido_valor_embutido_v2 v JOIN erp_operacional.pedidos_v2 p USING(numero_pedido) WHERE p.saida_compat=$1',[original.pedido.idMestre])).rows;
 assert.equal(meta.length,1);assert.equal(meta[0].valor_embutido.totalDistribuido,2);assert.equal(original.pedido.valorEmbutido.totalDistribuido,2);
 const totalInsercao=(await query('SELECT count(*) AS n FROM erp_operacional.pedidos_v2')).rows[0].n;
 await query("UPDATE public.produtos SET ativo=false WHERE id=1");
 res=await req('/api/legado/pedidos-insercao-v2','POST',insercao,auth);assert.equal(res.status,200);
 const reenvio=await res.json();assert.equal(reenvio.reutilizada,true);assert.deepEqual(reenvio.pedido,original.pedido);
 assert.equal(avisosInsercao,1);
 assert.equal((await query('SELECT count(*) AS n FROM erp_operacional.pedidos_v2')).rows[0].n,totalInsercao);
 res=await req('/api/legado/pedidos-insercao-v2','POST',{...insercao,obs:'OUTRO'},auth);assert.equal(res.status,409);
 await query("UPDATE public.produtos SET ativo=true WHERE id=1");
 res=await req('/api/legado/pedidos-insercao-v2','POST',{...insercao,requisicaoId:require('node:crypto').randomUUID(),valorEmbutido:{...rateioNativo,totalDistribuido:3}},auth);
 assert.equal(res.status,400);assert.equal((await res.json()).codigo,'REQUISICAO_NAO_GRAVADA');assert.equal(avisosInsercao,1);
 assert.equal((await query('SELECT count(*) AS n FROM erp_operacional.pedidos_v2')).rows[0].n,totalInsercao);
 assert.equal((await query('SELECT count(*) AS n FROM erp_operacional.pedido_valor_embutido_v2')).rows[0].n,1);
 res=await req(path+'/itens');
 assert.equal(res.status,200);
 const consulta=(await res.json()).data;
 assert.equal(consulta.pedido.idMestre,id);
 assert.equal(consulta.versao,apiPedido.versao);
 await query("INSERT INTO public.vendedores VALUES (42743,true,'OUTRO VENDEDOR')");
 res=await req(path,'PUT',{versao:consulta.versao,obs:'EDIÇÃO HTTP',data:'2026-12-26',vendedor:42743,carrada_codigo:1717,valorEmbutido:null,itens:consulta.itens.map(({saidaItem,item,descricao,quantidade,preco})=>({saidaItem,item,descricao,quantidade,preco}))},auth);
 assert.equal(res.status,200);
 const editadoApi=(await res.json()).data;
 assert.equal(editadoApi.carradaAtual.codigo,1717);
 assert.equal(editadoApi.vendedor.favorecido,42743);
 assert.match(String(editadoApi.data),/^2026-12-26/);
 assert.equal(editadoApi.itens[0].saidaItem,apiPedido.itens[0].saidaItem);
 assert.notEqual(editadoApi.versao,consulta.versao);
 const trocaPayload={versao:editadoApi.versao,favorecidoAtual:257436,novoFavorecido:257437};
 res=await req(path+'/cliente','PUT',trocaPayload);assert.equal(res.status,401);
 res=await req(path+'/cliente','PUT',trocaPayload,{cookie,origin:'https://outro.dominio'});assert.equal(res.status,403);
 res=await req(path+'/cliente','PUT',{...trocaPayload,novoFavorecido:257438},auth);assert.equal(res.status,400);
 res=await req(path+'/cliente','PUT',trocaPayload,auth);assert.equal(res.status,200);
 const trocadoApi=(await res.json()).data;assert.equal(trocadoApi.cliente.favorecido,257437);
 res=await req(path+'/cliente','PUT',trocaPayload,auth);assert.equal(res.status,400);
 const atual=await leitor.consultarDetalheNativo(id);
 assert.equal(atual.cliente.favorecido,257437);assert.equal(atual.itens[0].saidaItem,editadoApi.itens[0].saidaItem);
 const comMais=await service.mutarComDetalhe(id,'editar',{versao:trocadoApi.versao,itens:[...atual.itens.map(({saidaItem,item,descricao,quantidade,preco})=>({saidaItem,item,descricao,quantidade,preco})),{item:104635,descricao:'ITEM EXTRA',quantidade:1,preco:2}]});
 const excluirId=comMais.detalhe.itens[1].saidaItem;
 res=await req(path,'PUT',{versao:comMais.versao,itens:[]},auth);assert.equal(res.status,400);
 res=await req(path,'PUT',{versao:comMais.versao,itens:comMais.detalhe.itens.slice(0,1).map(({saidaItem,item,descricao,quantidade,preco})=>({saidaItem,item,descricao,quantidade,preco}))},auth);
 assert.equal(res.status,200);const removidoApi=(await res.json()).data;
 assert.equal(removidoApi.itens.length,1);assert.equal(removidoApi.total,atual.total);
 assert.equal(Number((await query('SELECT count(*) AS n FROM erp_operacional.pedido_itens_excluidos_v2 WHERE saidaitem=$1',[excluirId])).rows[0].n),1);
 res=await req(path,'PUT',{versao:consulta.versao,obs:'NÃO GRAVAR'},auth);
 assert.equal(res.status,400);
 res=await req(path+'/calcular-volumes','POST',{versao:removidoApi.versao},auth);
 assert.equal(res.status,200);
 const vol=(await res.json()).data;
 assert.equal(vol.volumes,5);
 assert.notEqual(vol.versao,editadoApi.versao);
 res=await req(path+'/copiar','POST',{versao:vol.versao,codigoCarrada:1717},auth);
 assert.equal(res.status,400);
 const copiaPayload={versao:vol.versao,codigoCarrada:1717,requisicaoId:require('node:crypto').randomUUID()};
 res=await req(path+'/copiar','POST',copiaPayload,auth);
 assert.equal(res.status,200);
 const copiadoApi=(await res.json()).data.pedidoNovo;
 const contagemAntes=(await query('SELECT count(*) AS n FROM erp_operacional.pedidos_v2')).rows[0].n;
 res=await req(path+'/copiar','POST',copiaPayload,auth);
 assert.equal(res.status,200);
 const repetido=(await res.json()).data;
 assert.equal(repetido.reutilizada,true);
 assert.equal(repetido.pedidoNovo.idMestre,copiadoApi.idMestre);
 assert.equal((await query('SELECT count(*) AS n FROM erp_operacional.pedidos_v2')).rows[0].n,contagemAntes);
 res=await req(path+'/copiar','POST',{...copiaPayload,codigoCarrada:1718},auth);
 assert.equal(res.status,400);
 assert.notEqual(copiadoApi.idMestre,id);
 assert.equal(copiadoApi.carradaAtual.codigo,1717);
 assert.equal(copiadoApi.volumes,0);
 assert.equal(copiadoApi.itens[0].preco,36);
 res=await req('/api/legado/pedidos/'+copiadoApi.idMestre+'/cancelar','POST',{versao:copiadoApi.versao,motivo:'TESTE HTTP'},auth);
 assert.equal(res.status,200);
 const canceladoApi=(await res.json()).data;
 assert.equal(canceladoApi.situacao,'C');
 assert.equal(canceladoApi.motivoCancelamento,'TESTE HTTP');
 res=await req('/api/legado/pedidos/20216/cancelar','POST',{versao:'hist',motivo:'NÃO CANCELAR'},auth);
 assert.equal(res.status,400);
 assert.equal((await query('SELECT situacao FROM erp_operacional.pedidos_v2 WHERE numero_pedido=20215')).rows[0].situacao,'N');
 // Histórico: identidade original preservada, edição somente com gate,
 // e a sequência nova não reutiliza a associação de uma linha removida.
 await db.exec(`
 ALTER TABLE fbw_9d6c6c740c584d28."SAIDAS" ADD COLUMN "EMPRESA" integer,ADD COLUMN "PDV" integer,ADD COLUMN "NUMERO" bytea;
 INSERT INTO fbw_9d6c6c740c584d28."SAIDAS" VALUES(10001,5,3,decode('30303330303030','hex'));
 INSERT INTO erp_operacional.mapa_numero_pedido VALUES(30000,10001,5,3,'0030000');
 INSERT INTO erp_operacional.pedidos_v2(numero_pedido,numero,data,favorecido,vendedor,volumes,total,totalitens,totalprodutos,situacao,tipopadrao,dtmodificacao)
 VALUES(30000,'0030000','2026-12-26',257436,42742,1,70,70,0,'N',1,'2026-12-26 10:00:00');
 INSERT INTO erp_operacional.pedidos_itens_v2(numero_pedido,sequencia,item,descricao,quantidade,preco,subtotalitem,situacao) VALUES
 (30000,1,104635,'HIST 1',1,35,35,'N'),(30000,2,104635,'HIST 2',1,35,35,'N');
 INSERT INTO erp_operacional.mapa_itens_pedido VALUES(30000,1,15001,4,10),(30000,2,15002,5,11);
 INSERT INTO fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS" VALUES(16000,decode('30303330303030','hex'),10001,5,3);
 INSERT INTO erp_operacional.carradas_pedidos_v2(codigo,codigo_carrada,numero_pedido,qtde_volume,classificacao) VALUES(16000,1718,30000,1,'direto');
 `);
 const flagHist=process.env.PEDIDOS_V2_HISTORICO_EDICAO;
 try{
  delete process.env.PEDIDOS_V2_HISTORICO_EDICAO;
  await assert.rejects(()=>service.editar(10001,{versao:'2026-12-26 10:00:00',obs:'NÃO'}),/histórico/);
  process.env.PEDIDOS_V2_HISTORICO_EDICAO='1';
  const h=await leitor.consultarDetalheEditavel(10001);
  assert.equal(h.historicoPostgresV2,true);assert.equal(h.empresa,5);assert.equal(h.pdv,3);assert.equal(h.numero,'0030000');
  // A edição individual inclui a troca de cliente, sem liberar inserção, cancelamento ou cópia.
  Object.assign(process.env,{PEDIDOS_V2_ESCRITA:'0',PEDIDOS_V2_MUTACOES:'0',PEDIDOS_V2_EDICAO_POSTGRES:'1'});
  try{
   const histPath='/api/legado/pedidos/10001';
   const leituraHttp=await req(histPath+'/itens');
   assert.equal(leituraHttp.status,200);
   const atual=(await leituraHttp.json()).data;
   assert.equal(atual.origemPostgresV2,true);
   res=await req(histPath+'/cancelar','POST',{versao:atual.versao,motivo:'NÃO CANCELAR'},auth);
   assert.equal(res.status,400);
   res=await req(histPath,'PUT',{versao:atual.versao,data:'2026-12-26',vendedor:42742,obs:'EDIÇÃO POSTGRES',valorEmbutido:null,itens:atual.itens.map(({saidaItem,item,descricao,quantidade,preco})=>({saidaItem,item,descricao,quantidade,preco}))});
   assert.equal(res.status,401);
   res=await req(histPath,'PUT',{versao:atual.versao,data:'2026-12-26',vendedor:42742,obs:'EDIÇÃO POSTGRES',valorEmbutido:null,itens:atual.itens.map(({saidaItem,item,descricao,quantidade,preco})=>({saidaItem,item,descricao,quantidade,preco}))},auth);
   assert.equal(res.status,200);
   const salvo=(await res.json()).data;
   assert.equal(salvo.obs,'EDIÇÃO POSTGRES');
   assert.equal(salvo.historicoPostgresV2,true);
   assert.notEqual(salvo.versao,atual.versao);
   res=await req(histPath,'PUT',{versao:atual.versao,obs:'VERSÃO ANTIGA'},auth);
   assert.equal(res.status,400);
   assert.equal((await leitor.consultarDetalheEditavel(10001)).obs,'EDIÇÃO POSTGRES');
   res=await req(histPath+'/calcular-volumes','POST',{versao:salvo.versao},auth);
   assert.equal(res.status,200);
   const volumes=(await res.json()).data;
   assert.equal(volumes.volumes,5);
   const troca={versao:volumes.versao,favorecidoAtual:257436,novoFavorecido:257437};
   res=await req(histPath+'/cliente','PUT',{...troca,versao:undefined},auth);
   assert.equal(res.status,400);
   assert.match((await res.json()).message,/sem versão de edição/);
   res=await req(histPath+'/cliente','PUT',{...troca,favorecidoAtual:257438},auth);
   assert.equal(res.status,400);
   assert.match((await res.json()).message,/Cliente atual divergente/);
   res=await req(histPath+'/cliente','PUT',troca,auth);
   const resposta=await res.json();
   assert.equal(res.status,200,resposta.message);
   const novo=resposta.data;
   assert.equal(novo.cliente.favorecido,257437);
   assert.notEqual(novo.versao,volumes.versao);
   assert.equal(novo.numero,salvo.numero);
   assert.equal(novo.total,salvo.total);
   assert.equal(novo.volumes,5);
   assert.deepEqual(novo.itens,salvo.itens);
   assert.deepEqual(novo.carradaAtual,salvo.carradaAtual);
   assert.equal((await leitor.consultarDetalheEditavel(10001)).cliente.favorecido,257437);
   const voltar={versao:novo.versao,favorecidoAtual:257437,novoFavorecido:257436};
   res=await req(histPath+'/cliente','PUT',{...voltar,versao:troca.versao},auth);
   assert.equal(res.status,400);
   assert.match((await res.json()).message,/Versão desatualizada/);
   res=await req(histPath+'/cliente','PUT',voltar,auth);
   assert.equal(res.status,200);
  }finally{Object.assign(process.env,{PEDIDOS_V2_ESCRITA:'1',PEDIDOS_V2_MUTACOES:'1',PEDIDOS_V2_EDICAO_POSTGRES:'0'});}
  const atualHist=await leitor.consultarDetalheEditavel(10001);
  const alterar={versao:atualHist.versao,itens:[{saidaItem:15001,item:104635,descricao:'HIST 1',quantidade:2,preco:35},{item:104635,descricao:'NOVO',quantidade:1,preco:2}]};
  const revertido=await service.mutarComDetalhe(10001,'editar',alterar,{testeReversao:true});
  assert.equal(revertido.detalhe.total,72);assert.equal(revertido.detalhe.itens.length,2);
  assert.equal(revertido.detalhe.itens[0].saidaItem,15001);
  assert.ok(revertido.detalhe.itens[1].saidaItem>271976);assert.ok(revertido.detalhe.itens[1].sequencia>5);
  assert.deepEqual(await leitor.consultarDetalheEditavel(10001),atualHist);
  const edit=await service.mutarComDetalhe(10001,'editar',alterar);
  assert.equal(edit.detalhe.total,72);
  assert.equal(Number((await query('SELECT totalprodutos FROM erp_operacional.pedidos_v2 WHERE numero_pedido=30000')).rows[0].totalprodutos),0);
  assert.equal((await query('SELECT count(*) AS n FROM erp_operacional.mapa_itens_pedido WHERE numero_pedido=30000')).rows[0].n.toString(),'2');
  const histProj=preparar('SELECT SAIDAITEM,SAIDA,EMPRESA,PDV FROM SAIDASITENS WHERE SAIDA=? ORDER BY SAIDAITEM',[10001],'fbw_9d6c6c740c584d28',{v2:true});
  assert.deepEqual((await query(histProj.text,histProj.values)).rows,[{saidaitem:15001,saida:10001,empresa:5,pdv:3},{saidaitem:edit.detalhe.itens[1].saidaItem,saida:10001,empresa:5,pdv:3}]);
  await ids.preparar();
  await assert.rejects(()=>service.editar(10001,alterar),/Versão desatualizada/);
  const trocado=await service.mutarComDetalhe(10001,'trocar_cliente',{versao:edit.versao,favorecidoAtual:257436,novoFavorecido:257437});
  assert.equal(trocado.detalhe.cliente.favorecido,257437);assert.equal(trocado.detalhe.idMestre,10001);
  // Expedição histórica com progresso e notificação, sem dependências financeiras.
  await query("UPDATE erp_operacional.pedidos_v2 SET campo01='26/12/2026' WHERE numero_pedido=30000");
  await query('INSERT INTO public.carradas_pedidos_fases(numero_pedido,saida) VALUES ($1,$2)',['0030000',10001]);
  await query('INSERT INTO public.carradas_pedidos_fases_notificacoes VALUES ($1)',['0030000']);
  const expedido=await leitor.consultarDetalheEditavel(10001);
  assert.equal(expedido.dataExpedicao,'26/12/2026');
  res=await req('/api/legado/pedidos/10001/itens');assert.equal(res.status,200);
  const detalheExpedido=(await res.json()).data;
  assert.equal(detalheExpedido.versao,expedido.versao);
  assert.equal(detalheExpedido.origemPostgresV2,true);
  const payloadExpedido={versao:expedido.versao,favorecidoAtual:257437,novoFavorecido:257436};
  await assert.rejects(()=>service.editar(10001,{versao:expedido.versao,obs:'NÃO'}),/movimentação/);
  await assert.rejects(()=>service.cancelar(10001,{versao:expedido.versao,motivo:'NÃO'}),/movimentação/);
  // Mesmo expedido, pagamento e crédito continuam impedindo a troca.
  await query('INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,valor) VALUES(100,30000,10)');
  await assert.rejects(()=>service.mutarComDetalhe(10001,'trocar_cliente',payloadExpedido),/dependências/);
  await query('DELETE FROM erp_operacional.pagamentos_v2 WHERE codigo=100');
  await query('INSERT INTO public.cliente_credito_lancamentos(origem_saida,numero_pedido) VALUES ($1,$2)',[10001,'0030000']);
  await assert.rejects(()=>service.mutarComDetalhe(10001,'trocar_cliente',payloadExpedido),/dependências/);
  await query('DELETE FROM public.cliente_credito_lancamentos WHERE origem_saida=10001');
  res=await req('/api/legado/pedidos/10001/cliente','PUT',payloadExpedido,auth);
  const respostaExpedida=await res.json();
  assert.equal(res.status,200,respostaExpedida.message);
  const trocaExpedida=respostaExpedida.data;
  assert.equal(trocaExpedida.cliente.favorecido,257436);
  assert.notEqual(trocaExpedida.versao,expedido.versao);
  assert.equal(trocaExpedida.dataExpedicao,expedido.dataExpedicao);
  assert.deepEqual(trocaExpedida.itens,expedido.itens);
  assert.deepEqual(trocaExpedida.carradaAtual,JSON.parse(JSON.stringify(expedido.carradaAtual)));
  assert.equal(trocaExpedida.total,expedido.total);
  assert.equal(trocaExpedida.volumes,expedido.volumes);
  assert.equal(Number((await query('SELECT count(*) AS n FROM public.carradas_pedidos_fases WHERE saida=10001')).rows[0].n),1);
  assert.equal(Number((await query("SELECT count(*) AS n FROM public.carradas_pedidos_fases_notificacoes WHERE numero_pedido='0030000'")).rows[0].n),1);
  await assert.rejects(()=>service.mutarComDetalhe(10001,'trocar_cliente',payloadExpedido),/Versão desatualizada/);
  // Restaura o cliente original do cenário antes dos testes de cópia/cancelamento.
  const restaurado=await service.mutarComDetalhe(10001,'trocar_cliente',{versao:trocaExpedida.versao,favorecidoAtual:257436,novoFavorecido:257437});
  trocado.versao=restaurado.versao;
  await query('UPDATE erp_operacional.pedidos_v2 SET campo01=NULL WHERE numero_pedido=30000');
  await assert.rejects(()=>service.mutarComDetalhe(10001,'trocar_cliente',{versao:trocado.versao,favorecidoAtual:257437,novoFavorecido:257436}),/dependências/);
  await query('DELETE FROM public.carradas_pedidos_fases WHERE saida=10001');
  await query("DELETE FROM public.carradas_pedidos_fases_notificacoes WHERE numero_pedido='0030000'");
  await query('INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,valor) VALUES(100,30000,10)');
  await assert.rejects(()=>service.editar(10001,{versao:trocado.versao,obs:'NÃO GRAVAR'}),/dependências/);
  await assert.rejects(()=>service.mutarComDetalhe(10001,'trocar_cliente',{versao:trocado.versao,favorecidoAtual:257437,novoFavorecido:257436}),/dependências/);
  const flagCopia=process.env.PEDIDOS_V2_COPIA_LEITURA;
  const escopoAnterior={PEDIDOS_V2_ESCRITA:process.env.PEDIDOS_V2_ESCRITA,PEDIDOS_V2_MUTACOES:process.env.PEDIDOS_V2_MUTACOES,CARRADAS_V2_ESCRITA:process.env.CARRADAS_V2_ESCRITA,PEDIDOS_V2_OPERACOES_POSTGRES:process.env.PEDIDOS_V2_OPERACOES_POSTGRES};
  try{
   Object.assign(process.env,{PEDIDOS_V2_ESCRITA:'0',PEDIDOS_V2_MUTACOES:'0',CARRADAS_V2_ESCRITA:'0',PEDIDOS_V2_OPERACOES_POSTGRES:'1',PEDIDOS_V2_COPIA_LEITURA:'1'});
   // A origem expedida/com pagamentos pode ser copiada, mas não cancelada.
   await query("UPDATE erp_operacional.pedidos_v2 SET campo01='26/12/2026' WHERE numero_pedido=30000");
   const origem=await leitor.consultarVersaoCopia(10001);
   assert.match(origem,/^copia-v2:/);
   const cp={versao:origem,codigoCarrada:1718,requisicaoId:require('node:crypto').randomUUID()};
   const histPath='/api/legado/pedidos/10001';
   res=await req(histPath+'/copiar','POST',cp);
   assert.equal(res.status,401);
   res=await req(histPath+'/copiar','POST',cp,{cookie,origin:'https://outro.dominio'});
   assert.equal(res.status,403);
   res=await req(histPath+'/copiar','POST',cp,auth);
   assert.equal(res.status,200);
   const cop=(await res.json()).data;
   assert.equal(cop.pedidoNovo.cliente.favorecido,257437);
   assert.equal(cop.pedidoNovo.totalPago,0);assert.equal(cop.pedidoNovo.dataExpedicao,null);assert.equal(cop.pedidoNovo.volumes,0);
   assert.equal(cop.pedidoNovo.carradaAtual.codigo,1718); // mesma carrada é válida
   assert.equal(Number((await query('SELECT valor FROM erp_operacional.pagamentos_v2 WHERE codigo=100')).rows[0].valor),10);
   res=await req(histPath+'/copiar','POST',cp,auth);assert.equal(res.status,200);
   const re=(await res.json()).data;assert.equal(re.reutilizada,true);assert.equal(re.pedidoNovo.idMestre,cop.pedidoNovo.idMestre);
   res=await req(histPath+'/copiar','POST',{...cp,requisicaoId:require('node:crypto').randomUUID(),versao:'desatualizada'},auth);assert.equal(res.status,400);
   res=await req(histPath+'/cancelar','POST',{versao:trocado.versao,motivo:'NÃO CANCELAR'},auth);assert.equal(res.status,400);
   await query("UPDATE erp_operacional.pedidos_v2 SET campo01=NULL WHERE numero_pedido=30000");
   // O endpoint de itens devolve o token que o modal de cópia efetivamente utiliza.
   res=await req(histPath+'/itens');assert.equal(res.status,200);
   assert.match((await res.json()).data.versaoCopia,/^copia-v2:/);
   // Nenhum pedido geral pode ser inserido só por causa da nova flag.
   res=await req('/api/legado/pedidos-insercao-v2','POST',{...insercao,requisicaoId:require('node:crypto').randomUUID()},auth);assert.equal(res.status,409);
  }finally{Object.assign(process.env,escopoAnterior);if(flagCopia===undefined)delete process.env.PEDIDOS_V2_COPIA_LEITURA;else process.env.PEDIDOS_V2_COPIA_LEITURA=flagCopia;}
  // Mantém pagamento e registro de expedição preparatória durante o cancelamento.
  await query('INSERT INTO public.carradas_pedidos_fases VALUES ($1,$2)',['0030000',10001]);
  await assert.rejects(()=>service.editar(10001,{versao:trocado.versao,obs:'NÃO GRAVAR'}),/dependências/);
  const antesCancelamento=await leitor.consultarDetalheEditavel(10001);
  await assert.rejects(()=>service.cancelar(10001,{versao:'desatualizada',motivo:'NÃO'}),/Versão desatualizada/);
  const cancelar=await service.mutarComDetalhe(10001,'cancelar',{versao:antesCancelamento.versao,motivo:'TESTE'},{testeReversao:true});
  assert.equal(cancelar.detalhe.situacao,'C');assert.equal(cancelar.detalhe.idMestre,10001);assert.equal(cancelar.detalhe.motivoCancelamento,'TESTE');
  assert.deepEqual(await leitor.consultarDetalheEditavel(10001),antesCancelamento);
  Object.assign(process.env,{PEDIDOS_V2_ESCRITA:'0',PEDIDOS_V2_MUTACOES:'0',CARRADAS_V2_ESCRITA:'0',PEDIDOS_V2_OPERACOES_POSTGRES:'1'});
  let cancelado;
  try{
   const histPath='/api/legado/pedidos/10001';
   res=await req(histPath+'/cancelar','POST',{versao:antesCancelamento.versao,motivo:'TESTE'});assert.equal(res.status,401);
   res=await req(histPath+'/cancelar','POST',{versao:'ANTIGA',motivo:'NÃO'},auth);assert.equal(res.status,400);
   res=await req(histPath+'/cancelar','POST',{versao:antesCancelamento.versao,motivo:'TESTE'},auth);assert.equal(res.status,200);
   cancelado=(await res.json()).data;
  }finally{Object.assign(process.env,escopoAnterior);}
  assert.equal(cancelado.situacao,'C');assert.equal(Number((await query('SELECT count(*) AS n FROM erp_operacional.mapa_numero_pedido WHERE saida_origem=10001')).rows[0].n),1);
  assert.equal(Number((await query('SELECT valor FROM erp_operacional.pagamentos_v2 WHERE codigo=100')).rows[0].valor),10);
  assert.equal(Number((await query('SELECT count(*) AS n FROM public.carradas_pedidos_fases WHERE saida=10001')).rows[0].n),1);
  assert.equal(await leitor.consultarDetalheEditavel(10001),null);
  await assert.rejects(()=>service.cancelar(10001,{versao:cancelado.versao,motivo:'REPETIR'}),/cancelado/);
 }finally{if(flagHist===undefined)delete process.env.PEDIDOS_V2_HISTORICO_EDICAO;else process.env.PEDIDOS_V2_HISTORICO_EDICAO=flagHist;}

});
