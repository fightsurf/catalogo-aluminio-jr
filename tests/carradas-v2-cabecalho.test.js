'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const dbPath = require.resolve('../db/connection');
const servicePath = require.resolve('../src/services/legado/carradas/carradas-v2-cabecalho.service');

test('cabeçalho v2 reserva códigos, preserva origem, repete UUID e não cria origem paralela', async t => {
  const db = new PGlite();
  t.after(async () => { delete require.cache[dbPath]; delete require.cache[servicePath]; await db.close(); });
  await db.exec(`CREATE SCHEMA erp_operacional;
    CREATE SCHEMA fbw_9d6c6c740c584d28;
    CREATE TABLE fbw_9d6c6c740c584d28."GEORGE_CARRADA" ("CODIGO" integer PRIMARY KEY);
    INSERT INTO fbw_9d6c6c740c584d28."GEORGE_CARRADA" VALUES (1729),(1731);
    CREATE TABLE erp_operacional.carradas_v2 (codigo integer PRIMARY KEY,data timestamp,motorista bytea,analisado bytea);
    INSERT INTO erp_operacional.carradas_v2 VALUES (1729,'2026-12-25',decode('414e5449474f','hex'),decode('4e','hex'));
    CREATE TABLE erp_operacional.carradas_pedidos_v2(codigo integer PRIMARY KEY,codigo_carrada integer,numero_pedido integer);
    INSERT INTO erp_operacional.carradas_pedidos_v2 VALUES (1,1729,20),(2,1729,20);`);
  const query = (sql,params) => db.query(sql,params || []);
  require.cache[dbPath] = {id:dbPath,filename:dbPath,loaded:true,exports:{connect:async()=>({query,release(){}})}};
  const service = require(servicePath);
  const payload = {data:'2026-12-26',descricao:'João',requisicaoId:randomUUID()};
  await assert.rejects(()=>service.criar({...payload,data:'2026-02-30'}),/Data inválida/);
  await assert.rejects(()=>service.criar({...payload,descricao:'🚚'}),/LATIN1/);
  await assert.rejects(()=>service.criar({...payload,pedidos:[]}),/Somente cabeçalho/);
  const revertido = await service.criar(payload,{testeReversao:true});
  assert.equal(revertido.codigo,1732);
  assert.equal((await query('SELECT count(*)::int AS n FROM erp_operacional.carradas_v2')).rows[0].n,1);
  await service.preparar();
  const criado = await service.criar(payload);
  assert.ok(criado.codigo > revertido.codigo);
  assert.deepEqual(await service.criar(payload),{codigo:criado.codigo,reutilizada:true});
  await assert.rejects(()=>service.criar({...payload,descricao:'Outro'}),/dados diferentes/);
  const novo = (await query('SELECT encode(motorista,\'hex\') AS nome,encode(analisado,\'hex\') AS status FROM erp_operacional.carradas_v2 WHERE codigo=$1',[criado.codigo])).rows[0];
  assert.deepEqual(novo,{nome:'4a6fe36f',status:'4e'});
  assert.equal((await query('SELECT count(*)::int AS n FROM erp_operacional.carradas_pedidos_v2')).rows[0].n,2);
  assert.equal((await query('SELECT encode(motorista,\'hex\') AS nome FROM erp_operacional.carradas_v2 WHERE codigo=1729')).rows[0].nome,'414e5449474f');
  assert.equal((await query('SELECT count(*)::int AS n FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA"')).rows[0].n,2);
  assert.equal((await query("SELECT to_regclass('erp_operacional.carradas_operacionais') AS tabela")).rows[0].tabela,null);
  await db.exec('CREATE TABLE public.semanas(id serial PRIMARY KEY,data_inicial date NOT NULL,data_final date NOT NULL,descricao varchar(255)); CREATE TABLE public.semana_carradas(id serial PRIMARY KEY,semana_id int NOT NULL REFERENCES public.semanas(id),codigo_carrada int NOT NULL UNIQUE,ordem int NOT NULL CHECK(ordem < 3));');
  const semana = {requisicaoId:randomUUID(),dataInicial:'2026-12-21',dataFinal:'2026-12-27',descricao:'Semana de teste',dias:Array.from({length:7},(_,i)=>({data:'2026-12-'+(21+i),descricao:'Dia '+i}))};
  await assert.rejects(()=>service.criarSemana({...semana,dataInicial:'2026-12-22'}),/sete datas/);
  await assert.rejects(()=>service.criarSemana(semana),/check constraint/i);
  assert.equal((await query('SELECT count(*)::int AS n FROM public.semanas')).rows[0].n,0);
  assert.equal((await query('SELECT count(*)::int AS n FROM public.semana_carradas')).rows[0].n,0);
  assert.equal((await query('SELECT count(*)::int AS n FROM erp_operacional.carradas_v2')).rows[0].n,2);
  await db.exec('ALTER TABLE public.semana_carradas DROP CONSTRAINT semana_carradas_ordem_check');
  const semanaRevertida=await service.criarSemana(semana,{testeReversao:true});
  assert.equal(semanaRevertida.codigos[4],1729);
  assert.equal(semanaRevertida.codigos[5],criado.codigo);
  assert.equal((await query('SELECT count(*)::int AS n FROM public.semanas')).rows[0].n,0);
  assert.equal((await query('SELECT count(*)::int AS n FROM erp_operacional.carradas_v2')).rows[0].n,2);
  const semanaCriada=await service.criarSemana(semana);
  assert.equal(semanaCriada.codigos.length,7);
  assert.equal(semanaCriada.codigos[4],1729);
  assert.equal(semanaCriada.codigos[5],criado.codigo);
  assert.ok(semanaCriada.codigos[0]>Math.max(...semanaRevertida.codigos));
  assert.equal((await query('SELECT count(*)::int AS n FROM public.semana_carradas')).rows[0].n,7);
  assert.equal((await query('SELECT count(*)::int AS n FROM erp_operacional.carradas_v2')).rows[0].n,7);
  assert.deepEqual(await service.testarCicloSemana(),{semana:true,carradas:7,vinculos:7,reversao:true,semPersistencia:true});
  assert.equal((await query('SELECT count(*)::int AS n FROM erp_operacional.carradas_v2')).rows[0].n,7);
  assert.deepEqual(await service.criarSemana(semana),{id:semanaCriada.id,codigos:semanaCriada.codigos,reutilizada:true});
  await assert.rejects(()=>service.criarSemana({...semana,descricao:'Conflito'}),/dados diferentes/);
  await assert.rejects(()=>service.criarSemana({...semana,requisicaoId:randomUUID()}),/Intervalo já cadastrado/);
  await assert.rejects(()=>service.criarSemana({...semana,requisicaoId:undefined}),/UUID/);
  assert.equal((await query('SELECT count(*)::int AS n FROM public.semanas WHERE requisicao_resultado IS NOT NULL')).rows[0].n,1);
  assert.equal((await query('SELECT count(*)::int AS n FROM public.semanas')).rows[0].n,1);
  assert.equal((await query('SELECT count(*)::int AS n FROM erp_operacional.carradas_pedidos_v2')).rows[0].n,2);
  // Fixture de duplicidade futura: não se escolhe um código por aproximação.
  await db.exec("INSERT INTO erp_operacional.carradas_v2(codigo,data) VALUES (2001,'2026-12-28'),(2002,'2026-12-28')");
  const outra={requisicaoId:randomUUID(),dataInicial:'2026-12-28',dataFinal:'2027-01-03',descricao:'Outra',dias:['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03'].map(data=>({data,descricao:'Dia'}))};
  await assert.rejects(()=>service.criarSemana(outra),/Mais de uma carrada/);
  assert.equal((await query('SELECT count(*)::int AS n FROM public.semanas')).rows[0].n,1);
  await db.exec('CREATE TABLE erp_operacional.carradas_operacionais(codigo int)');
  await assert.rejects(()=>service.criar({...payload,requisicaoId:randomUUID()}),/Origem paralela/);
  assert.equal((await query('SELECT count(*)::int AS n FROM erp_operacional.carradas_v2')).rows[0].n,9);
});


test('rota de semanas v2: login, origem, flags, intervalo confirmado, replay e proteção do recibo', async t => {
  const db = new PGlite();
  const query=(sql,params)=>db.query(sql,params||[]);
  const express=require('express');
  const flags=['CARRADAS_V2_ESCRITA','PEDIDOS_V2_PROJECAO','PEDIDOS_V2_ESCRITA','ADMIN_USER','ADMIN_PASSWORD','ADMIN_SESSION_SECRET'];
  const originais=Object.fromEntries(flags.map(k=>[k,process.env[k]]));
  const mocks=[
    [dbPath,{query,connect:async()=>({query,release(){}})}],
    [require.resolve('../src/services/legado/carradas/carradas.service'),{listarCarradas:async()=>[{codigo:1729}]}],
    [require.resolve('../src/services/whatsapp/envio-whatsapp.service'),{enviarMensagem:async()=>{throw Error('Não enviar WhatsApp em teste');}}],
    [require.resolve('../src/services/legado/semanas/semanas-fornecedores.service'),{}]
  ];
  const paths=[servicePath,require.resolve('../src/services/legado/semanas/semanas.service'),require.resolve('../src/controllers/legado/semanas/semanas.controller'),require.resolve('../src/routes/legado/semanas/semanas.routes'),require.resolve('../src/middlewares/adminAuth.middleware'),...mocks.map(([p])=>p)];
  let server;
  t.after(async()=>{
    if(server)await new Promise(resolve=>server.close(resolve));
    for(const p of paths)delete require.cache[p];
    for(const k of flags){if(originais[k]===undefined)delete process.env[k];else process.env[k]=originais[k];}
    await db.close();
  });
  await db.exec("CREATE SCHEMA erp_operacional; CREATE SCHEMA fbw_9d6c6c740c584d28; CREATE TABLE fbw_9d6c6c740c584d28.\"GEORGE_CARRADA\"(\"CODIGO\" int PRIMARY KEY); INSERT INTO fbw_9d6c6c740c584d28.\"GEORGE_CARRADA\" VALUES (1729); CREATE TABLE erp_operacional.carradas_v2(codigo int PRIMARY KEY,data timestamp,motorista bytea,analisado bytea); INSERT INTO erp_operacional.carradas_v2 VALUES(1729,'2026-12-25',decode('414e5449474f','hex'),decode('4e','hex')); CREATE TABLE public.semanas(id serial PRIMARY KEY,data_inicial date NOT NULL,data_final date NOT NULL,descricao varchar(255),created_at timestamp DEFAULT now(),updated_at timestamp DEFAULT now()); CREATE TABLE public.semana_carradas(id serial PRIMARY KEY,semana_id int NOT NULL REFERENCES public.semanas(id),codigo_carrada int NOT NULL UNIQUE,ordem int NOT NULL,created_at timestamp DEFAULT now()); INSERT INTO public.semanas(data_inicial,data_final,descricao) VALUES ('2026-12-21','2026-12-27','Histórica'); INSERT INTO public.semana_carradas(semana_id,codigo_carrada,ordem) VALUES(1,1729,4);");
  for(const [p,exports] of mocks)require.cache[p]={id:p,filename:p,loaded:true,exports};
  process.env.ADMIN_USER='teste';
  process.env.ADMIN_PASSWORD='senha-isolada';
  process.env.ADMIN_SESSION_SECRET='segredo-ficticio-do-teste';
  for(const k of flags.slice(0,3))process.env[k]='0';
  const app=express();
  app.use(express.json());
  app.use(require('../src/middlewares/adminAuth.middleware').authRoutes);
  app.use('/api/legado/semanas',require('../src/routes/legado/semanas/semanas.routes'));
  server=await new Promise(resolve=>{const x=app.listen(0,'127.0.0.1',()=>resolve(x));});
  const base='http://127.0.0.1:'+server.address().port;
  const url=base+'/api/legado/semanas/proxima-v2';
  const payload={dataInicial:'2026-12-28',dataFinal:'2027-01-03',requisicaoId:randomUUID()};
  const post=(dest,body,headers={})=>fetch(dest,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  assert.equal((await post(url,payload)).status,401);
  assert.equal((await fetch(url)).status,401);
  const login=await post(base+'/auth/login',{usuario:'teste',senha:'senha-isolada'});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  assert.equal((await post(url,payload,{cookie,origin:'https://externo.invalid'})).status,403);
  assert.equal((await post(url,payload,{cookie})).status,503);
  assert.equal((await fetch(url,{headers:{cookie}})).status,503);
  for(const k of flags.slice(0,3))process.env[k]='1';
  const previsao=await fetch(url,{headers:{cookie}});
  assert.equal(previsao.status,200);
  assert.deepEqual((await previsao.json()).data,{dataInicial:payload.dataInicial,dataFinal:payload.dataFinal});
  assert.equal((await post(url,{...payload,dataInicial:'2027-01-04',dataFinal:'2027-01-10'},{cookie})).status,409);
  assert.equal((await post(url,{...payload,dataFinal:'2027-02-30'},{cookie})).status,400);
  assert.equal((await post(base+'/api/legado/semanas/proxima',{}, {cookie})).status,409);
  const response=await post(url,payload,{cookie,origin:base});
  assert.equal(response.status,201);
  const primeira=(await response.json()).data;
  assert.equal(primeira.codigos.length,7);
  const novaPrevisao=await fetch(url,{headers:{cookie}});
  assert.deepEqual((await novaPrevisao.json()).data,{dataInicial:'2027-01-04',dataFinal:'2027-01-10'});
  const retry=await post(url,payload,{cookie});
  assert.equal(retry.status,200);
  assert.deepEqual((await retry.json()).data,{...primeira,reutilizada:true});
  assert.equal((await post(url,{...payload,requisicaoId:randomUUID()},{cookie})).status,409);
  assert.equal((await post(url,{...payload,dataInicial:'2027-01-04',dataFinal:'2027-01-10'},{cookie})).status,409);
  const editar=await fetch(base+'/api/legado/semanas/'+primeira.id,{method:'PUT',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({data_inicial:'2026-12-28',data_final:'2027-01-03',descricao:'Alterada',carradas:[1729]})});
  assert.equal(editar.status,409);
  assert.equal((await fetch(base+'/api/legado/semanas/'+primeira.id,{method:'DELETE',headers:{cookie}})).status,409);
  assert.equal((await query('SELECT count(*)::int n FROM public.semanas')).rows[0].n,2);
  assert.equal((await query('SELECT count(*)::int n FROM public.semana_carradas')).rows[0].n,8);
  assert.equal((await query('SELECT count(*)::int n FROM erp_operacional.carradas_v2')).rows[0].n,8);
  assert.equal((await query('SELECT count(*)::int n FROM public.semanas WHERE requisicao_id IS NULL')).rows[0].n,1);
});

test('botão semanas v2 conserva intervalo e UUID após resposta perdida', async()=>{
  const {readFileSync}=require('node:fs');
  const vm=require('node:vm');
  const html=readFileSync(require('node:path').join(__dirname,'../views/legado/semanas/semanas.html'),'utf8');
  const inicio=html.indexOf('    async function criarProximaSemana() {');
  const fim=html.indexOf('    async function salvarSemana()',inicio);
  assert.ok(inicio>=0 && fim>inicio);
  const store=new Map(),calls=[],alerts=[];
  let perder=true,aceitar=true;
  const ctx={el:{btnNovo:{disabled:false}},window:{location:{href:''}},crypto:{randomUUID},confirm:()=>aceitar,alert:m=>alerts.push(m),
    sessionStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    request:async(url,opts)=>{
      calls.push({url,opts});
      assert.equal(url,'/api/legado/semanas/proxima-v2');
      if(!opts)return {dataInicial:'2026-12-28',dataFinal:'2027-01-03'};
      if(perder)throw Error('Resposta perdida');
      return {id:10,codigos:[1,2,3,4,5,6,7],reutilizada:true};
    }};
  vm.createContext(ctx);
  vm.runInContext(html.slice(inicio,fim),ctx);
  aceitar=false;
  await ctx.criarProximaSemana();
  assert.equal(store.size,0);
  assert.equal(calls.length,1);
  aceitar=true;
  await ctx.criarProximaSemana();
  assert.equal(store.size,1);
  assert.equal(alerts.length,1);
  const original=calls.at(-1).opts.body;
  perder=false;
  await ctx.criarProximaSemana();
  assert.equal(calls.at(-1).opts.body,original);
  assert.equal(calls.length,4);
  assert.equal(store.size,0);
  assert.equal(ctx.window.location.href,'/legado/semanas/detalhe?id=10');
  assert.equal(ctx.el.btnNovo.disabled,false);
});
