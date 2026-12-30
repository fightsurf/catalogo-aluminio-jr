'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{PGlite}=require('@electric-sql/pglite');
const dbPath=require.resolve('../db/connection');
const servicePath=require.resolve('../src/services/pedidos/pagamentos-v2-escrita.service');
const schema='fbw_9d6c6c740c584d28';
const uuid=()=>crypto.randomUUID();

test('lote de cheques confirmado no PostgreSQL é atômico, preserva o extrato e os recibos individuais',async t=>{
 const db=new PGlite();
 t.after(async()=>{delete require.cache[dbPath];delete require.cache[servicePath];await db.close();});
 await db.exec(`
  CREATE SCHEMA erp_operacional; CREATE SCHEMA ${schema};
  CREATE TABLE public.clientes(id integer PRIMARY KEY,nome text,tipofavorecido integer,desativado text);
  INSERT INTO public.clientes VALUES(42,'CLIENTE TESTE',1,'N'),(43,'OUTRO CLIENTE',1,'N'),(44,'INATIVO',1,'S');
  CREATE TABLE public.fornecedores(id integer PRIMARY KEY);
  CREATE TABLE public.prestacao_pagamentos(origem_pagamento_codigo bigint);
  CREATE TABLE public.prestacao_pagamento_origens(origem_pagamento_codigo bigint);
  CREATE TABLE public.cliente_credito_lancamentos(id bigserial PRIMARY KEY,favorecido integer,cliente_nome_snapshot text,data_lancamento date,descricao text,numero_pedido text,valor_debito numeric(14,2),valor_credito numeric(14,2),observacao text,origem_tipo text,origem_id text,tipo text,cancelado_em timestamp,origem_empresa integer,origem_saida bigint,origem_pdv integer,created_at timestamp DEFAULT now(),updated_at timestamp DEFAULT now());
  INSERT INTO public.cliente_credito_lancamentos(favorecido,tipo,valor_debito,valor_credito) VALUES(42,'DIVIDA_AVULSA',100,0);
  CREATE TABLE erp_operacional.pagamentos_v2(codigo integer PRIMARY KEY,numero_pedido integer,cliente_id integer,condicao text,data_vencimento timestamp,pago text,data_pgto timestamp,valor numeric(20,2),titular_cheque text,observacao text,numero_cheque text,classificacao text);
  CREATE TABLE ${schema}."GEORGE_VENDAS_PGTO"("CODIGO" integer PRIMARY KEY);
  CREATE TABLE ${schema}."GEORGE_CHEQUES_ENCAMINHA"("CODIGO" integer PRIMARY KEY);
  CREATE TABLE ${schema}."GEORGE_CHEQUES_ESCOLHA"("CODIGO" integer PRIMARY KEY);
 `);
 const query=async(sql,params=[])=>{const r=await db.query(sql,params);return {...r,rowCount:r.rows.length};};
 require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:{query,connect:async()=>({query,release(){}})}};
 const svc=require(servicePath);
 await svc.prepararSequencia();
 const cheque=(numeroCheque,titularCheque,valor='10.00',dataVencimento='2027-02-01')=>({numeroCheque,titularCheque,valor,dataVencimento});
 const itens=[cheque('000001','João da Silva'),cheque('000001','MARIA'),cheque('000002','João da Silva','20.30'),cheque('000003','João da Silva','19.70')];
 const base={requisicaoId:uuid(),saldoEsperado:'100.00',autorizarExcedente:false,cheques:itens};
 const estado=async()=>{const {rows:[r]}=await query(`SELECT
  (SELECT count(*)::int FROM erp_operacional.pagamentos_v2) AS pagamentos,
  (SELECT count(*)::int FROM public.cliente_credito_lancamentos WHERE tipo='PAGAMENTO_CLIENTE') AS lancamentos,
  (SELECT count(*)::int FROM erp_operacional.pagamentos_v2_operacoes) AS recibos,
  (SELECT sum(valor_debito-valor_credito) FROM public.cliente_credito_lancamentos WHERE favorecido=42 AND cancelado_em IS NULL) AS saldo`);return {...r,saldo:Number(r.saldo)};};
 assert.deepEqual(await estado(),{pagamentos:0,lancamentos:0,recibos:0,saldo:100});

 const a=await svc.operarChequesLote(42,base);
 assert.equal(a.requisicaoId,base.requisicaoId);assert.equal(a.favorecido,42);assert.equal(a.valorTotal,60);
 assert.equal(a.saldoAntes,100);assert.equal(a.saldoApos,40);assert.equal(a.reutilizada,false);
 assert.equal(a.cheques.length,4);assert.equal(new Set(a.cheques.map(x=>x.codigo)).size,4);
 for(const [i,x] of a.cheques.entries()){
  const q=itens[i];assert.equal(x.pagamento.cliente_id,42);assert.equal(x.pagamento.numero_pedido,null);
  assert.equal(x.pagamento.condicao,'C');assert.equal(x.pagamento.pago,'N');assert.equal(x.pagamento.data_pgto,null);
  assert.equal(x.pagamento.numero_cheque,q.numeroCheque);assert.equal(x.pagamento.titular_cheque,q.titularCheque);
  assert.equal(Number(x.lancamento.valor_credito),Number(q.valor));assert.equal(Number(x.lancamento.valor_debito),0);
  assert.equal(x.lancamento.favorecido,42);assert.equal(x.lancamento.origem_id,String(x.codigo));assert.equal(x.lancamento.tipo,'PAGAMENTO_CLIENTE');
  const r=await query("SELECT recibo FROM erp_operacional.pagamentos_v2_operacoes WHERE acao='credito_cliente_incluir' AND codigo=$1",[x.codigo]);
  assert.equal(r.rowCount,1);assert.equal(r.rows[0].recibo.lancamento.id,x.lancamento.id);
 }
 const antes=await estado();assert.deepEqual(antes,{pagamentos:4,lancamentos:4,recibos:5,saldo:40});
 const re=await svc.operarChequesLote(42,base);assert.equal(re.reutilizada,true);
 assert.deepEqual(re.cheques.map(x=>x.codigo),a.cheques.map(x=>x.codigo));
 assert.deepEqual(await estado(),antes);
 await assert.rejects(()=>svc.operarChequesLote(42,{...base,cheques:[cheque('999','OUTRO')]}),e=>e.code==='REQUISICAO_CONFLITANTE'&&e.pagamentoNaoGravado===false);

 const novo=(cheques,extras={})=>({requisicaoId:uuid(),saldoEsperado:'40.00',autorizarExcedente:false,cheques,...extras});
 // Mesmo titular/número, incluindo acentos, zeros e espaços de apresentação,
 // data e valor: evita reapresentação inclusive em extrato de outro cliente.
 await assert.rejects(()=>svc.operarChequesLote(42,novo([cheque('1',' joao  da SILVA ')])),e=>e.statusCode===409&&e.pagamentoNaoGravado===true&&/já consta/.test(e.message));
 await assert.rejects(()=>svc.operarChequesLote(43,novo([cheque('1','Joao da Silva')],{saldoEsperado:'0',autorizarExcedente:true})),/já consta/);
 await assert.rejects(()=>svc.operarChequesLote(42,novo([cheque('0005','José'),cheque('5','JOSE')])),/duplicado no lote/);
 await assert.rejects(()=>svc.operarChequesLote(42,novo([cheque('','José')])),/informe número/);
 await assert.rejects(()=>svc.operarChequesLote(42,novo([cheque('5','José','10.00','2027-02-30')])),/Data inválida/);
 await assert.rejects(()=>svc.operarChequesLote(42,novo(Array.from({length:25},(_,i)=>cheque(String(i),'José')))),/1 a 24/);
 await assert.rejects(()=>svc.operarChequesLote(42,novo([cheque('999','OUTRO')],{saldoEsperado:'100.00'})),/Saldo do cliente mudou/);
 await assert.rejects(()=>svc.operarChequesLote(42,novo([cheque('999','OUTRO','41.00')])),/Confirme o excedente/);
 await assert.rejects(()=>svc.operarChequesLote(44,novo([cheque('999','OUTRO')],{saldoEsperado:'0',autorizarExcedente:true})),/inativo/);
 assert.deepEqual(await estado(),antes);

 // Falha real de SQL no segundo cheque: nenhuma inserção, crédito
 // ou recibo do primeiro cheque do lote pode sobreviver.
 await query("ALTER TABLE erp_operacional.pagamentos_v2 ADD CONSTRAINT teste_falha_cheque CHECK(numero_cheque <> 'FALHA')");
 await assert.rejects(()=>svc.operarChequesLote(42,novo([cheque('999','OUTRO'),cheque('FALHA','OUTRO')])),/teste_falha_cheque/);
 assert.deepEqual(await estado(),antes);
 // A rotina manual ainda pode editar o cheque gravado em lote,
 // provando a compatibilidade dos recibos individuais.
 const primeiro=a.cheques[0],hoje=(await query("SELECT (now() AT TIME ZONE 'America/Fortaleza')::date::text AS hoje")).rows[0].hoje;
 const editado=await svc.operarCreditoCliente(42,primeiro.lancamento.id,{requisicaoId:uuid(),versaoOperacao:primeiro.pagamento.versao_operacao,valor:'11.00',saldoEsperado:'40.00',dataLancamento:hoje,descricao:'Conferido',observacao:''});
 assert.equal(editado.saldoApos,39);assert.equal(editado.pagamento.pago,'N');
 // Excedente explícito ao total funciona e cada cheque é abatido só uma vez.
 const excedente=await svc.operarChequesLote(42,novo([cheque('4','OUTRO','40.00')],{saldoEsperado:'39.00',autorizarExcedente:true}));
 assert.equal(excedente.saldoApos,-1);
 assert.deepEqual(await estado(),{pagamentos:5,lancamentos:5,recibos:8,saldo:-1});

 // A API real combina autenticação, proteção de origem, gates e recibos
 // do mesmo PostgreSQL isolado. Nenhuma gravação atinge o banco de produção.
 const express=require('express');
 const {authRoutes}=require('../src/middlewares/adminAuth.middleware');
 const rotas=require('../src/routes/legado/clientes-creditos/clientes-creditos.routes');
 const envs={ADMIN_USER:'teste',ADMIN_PASSWORD:'senha-teste',ADMIN_SESSION_SECRET:'segredo-teste',PEDIDOS_V2_PROJECAO:'1',PAGAMENTOS_V2_ESCRITA:'1'};
 const anteriores=Object.fromEntries(Object.keys(envs).map(k=>[k,process.env[k]]));
 Object.assign(process.env,envs);
 const app=express();app.use(express.json());app.use(authRoutes);app.use('/api/legado/clientes-creditos',rotas);
 const servidor=app.listen(0,'127.0.0.1');await new Promise(r=>servidor.once('listening',r));
 try{
  const origem='http://127.0.0.1:'+servidor.address().port,url=origem+'/api/legado/clientes-creditos/42/cheques/lote';
  const login=await fetch(origem+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({usuario:'teste',senha:'senha-teste'})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const payload=novo([cheque('000006','TESTE API','2.00'),cheque('000007','TESTE API','3.00')],{saldoEsperado:'-1.00',autorizarExcedente:true});
  const post=(auth={})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...auth},body:JSON.stringify(payload)});
  assert.equal((await post()).status,401);
  assert.equal((await post({Cookie:cookie,Origin:'https://outro.invalid'})).status,403);
  const auth={Cookie:cookie,Origin:origem};
  const response=await post(auth);assert.equal(response.status,201);
  const json=await response.json();assert.equal(json.success,true);
  assert.equal(json.data.requisicaoId,payload.requisicaoId);assert.equal(json.data.favorecido,42);
  assert.equal(json.data.valorTotal,5);assert.equal(json.data.saldoApos,-6);
  assert.equal(json.data.cheques.length,2);
  for(const [i,x] of json.data.cheques.entries()){
   assert.equal(x.pagamento.numero_cheque,payload.cheques[i].numeroCheque);
   assert.equal(String(x.pagamento.data_vencimento).slice(0,10),payload.cheques[i].dataVencimento);
   assert.equal(x.lancamento.origem_id,String(x.codigo));
   assert.equal(x.lancamento.valor_credito,Number(payload.cheques[i].valor));
  }
  const novamente=await post(auth);assert.equal(novamente.status,200);
  assert.equal((await novamente.json()).data.reutilizada,true);
  assert.deepEqual(await estado(),{pagamentos:7,lancamentos:7,recibos:11,saldo:-6});
 }finally{
  servidor.closeAllConnections();await new Promise(r=>servidor.close(r));
  for(const [k,v] of Object.entries(anteriores)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
 }
});
