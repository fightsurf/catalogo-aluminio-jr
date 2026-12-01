'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {validarSnapshot,MAX_WEB_ITENS}=require('../src/services/avn/avn-treino-snapshot');

const occurrence=(volta=1)=>({
 exercicio_id:10,exercicio_nome:'Agachamento',series:1,repeticoes:'30 s',descanso_seg:15,
 carga_unidade:'kg',carga_kg:null,carga_placas:null,
 imagem_url:'/avn/sistema/midias/squat/frame-1.svg',
 circuito_nome:'Circuito A',circuito_bloco:0,circuito_volta:volta,circuito_voltas:80,
 circuito_posicao:0,circuito_exercicios:1,circuito_tempo_seg:30,circuito_descanso_tipo:'voltas'
});
const payload=(count=61)=>({
 execucao_id:randomUUID(),plano_id:3,dia_semana:1,iniciada_em:new Date().toISOString(),
 snapshot_exercicios:Array(count).fill(10),
 snapshot_itens:Array.from({length:count},(_,i)=>occurrence(i+1))
});

function api(){
 const routers=[],sessions=new Map(),events=new Map();
 let schemaChecks=0;
 const result=rows=>({rows,rowCount:rows.length});
 const query=async(sql,p=[])=>{
  if(sql.startsWith('ALTER TABLE')||['BEGIN','COMMIT','ROLLBACK'].includes(sql)||sql.includes('pg_advisory_xact_lock'))return result([]);
  if(sql.startsWith('SELECT id FROM public.avn_planos_treino'))return result(p[0]===3&&p[1]===7?[{id:3}]:[]);
  if(sql.startsWith('SELECT id FROM public.avn_exercicios'))return result(p[0].filter(id=>id===10).map(id=>({id})));
  if(sql.includes('FROM public.avn_treino_mobile_descartes'))return result([]);
  if(sql.startsWith('INSERT INTO public.avn_treino_execucoes')){
   if(sessions.has(p[0]))return result([]);
   assert.match(sql,/snapshot_exercicios,snapshot_itens/);
   sessions.set(p[0],{id:p[0],usuario_id:p[1],plano_id:p[2],dia_semana:p[3],iniciada_em:p[4],snapshot_exercicios:JSON.parse(p[5]),snapshot_itens:p[6]===null?null:JSON.parse(p[6]),status:'em_andamento'});
   return result([{id:p[0]}]);
  }
  if(sql.startsWith('SELECT usuario_id,plano_id,dia_semana')||sql.startsWith('SELECT snapshot_exercicios,status')||sql.startsWith('SELECT id,plano_id,dia_semana')||sql.startsWith('SELECT id,status,snapshot_exercicios')){
   const session=sessions.get(p[0]);
   return result(session&&(p[1]===undefined||session.usuario_id===p[1])?[session]:[]);
  }
  if(sql.startsWith('INSERT INTO public.avn_treino_execucao_eventos')){
   if(events.has(p[0]))return result([]);
   if([...events.values()].some(e=>e.tipo==='SERIE_CONCLUIDA'&&p[2]===e.tipo&&p[1]===e.execucao_id&&p[4]===e.posicao_exercicio&&p[5]===e.numero_serie))
    throw Object.assign(new Error('Série duplicada'),{code:'23505'});
   events.set(p[0],{id:p[0],execucao_id:p[1],tipo:p[2],exercicio_id:p[3],posicao_exercicio:p[4],numero_serie:p[5],carga_kg:p[6],carga_unidade:p[7],carga_placas:p[8],ocorrido_em:p[12]});
   return result([{id:p[0]}]);
  }
  if(sql.startsWith('SELECT execucao_id FROM public.avn_treino_execucao_eventos'))return result(events.has(p[0])?[events.get(p[0])]:[]);
  if(sql.startsWith('SELECT id,tipo,exercicio_id'))return result([...events.values()].filter(e=>e.execucao_id===p[0]));
  if(sql.startsWith('SELECT e.id,e.posicao_exercicio'))return result([...events.values()].filter(e=>e.execucao_id===p[0]&&e.tipo==='SERIE_CONCLUIDA'));
  if(sql.startsWith('WITH cargas AS'))return result([]);
  if(sql.startsWith("UPDATE public.avn_treino_execucoes SET status='finalizada'")){
   sessions.get(p[0]).status='finalizada';return result([]);
  }
  if(sql.startsWith('UPDATE public.avn_treino_execucao_eventos')){
   const event=events.get(p[0]);
   if(!event||event.execucao_id!==p[1])return result([]);
   Object.assign(event,{carga_unidade:p[2],carga_kg:p[3],carga_placas:p[4],carga_registrada_em:new Date().toISOString()});return result([{id:event.id}]);
  }
  throw new Error('SQL não previsto no teste: '+sql);
 };
 const pool={query,connect:async()=>({query,release(){}})};
 const express={Router(){
  const routes=[];
  const router={routes};
  for(const method of ['get','post','delete','use'])router[method]=(...args)=>routes.push({method,args});
  routers.push(router);return router;
 }};
 const code=fs.readFileSync(path.join(__dirname,'../src/routes/avn/avn-treino-mobile.routes.js'),'utf8');
 const mod={exports:{}};
 const fakeRequire=name=>{
  if(name==='express')return express;
  if(name.startsWith('node:'))return require(name);
  if(name==='../../../db/connection')return pool;
  if(name.endsWith('/avn-treinos-validacao'))return require('../src/services/avn/avn-treinos-validacao');
  if(name.endsWith('/avn-treino-snapshot'))return {MAX_WEB_ITENS,validarSnapshot};
  if(name.endsWith('/avn-treinos-carga.service'))return async()=>{};
  if(name.endsWith('/avn-treino-circuitos-schema.service'))return async()=>{schemaChecks++;};
  if(name.endsWith('/avn-treinos-ultimas-cargas.service'))return {aplicarUltimasCargas:async()=>{}};
  if(name.endsWith('/avn-treino-cargas-finais.service'))return require('../src/services/avn/avn-treino-cargas-finais.service');
  if(name.endsWith('/avn-treinos-catalogo.service'))return {};
  if(name==='sharp')return ()=>{};
  if(name.startsWith('./avn-'))return {mobile:{}};
  throw new Error('Import não previsto no teste: '+name);
 };
 new Function('require','module','exports',code)(fakeRequire,mod,mod.exports);
 const invoke=async(method,route,{body={},id=body.execucao_id,web=true,usuario=7}={})=>{
  const handler=routers[2].routes.find(r=>r.method===method&&r.args[0]===route)?.args.at(-1);
  assert.ok(handler,'Rota disponível: '+route);
  const res={statusCode:200,headers:{},set(name,value){this.headers[name]=value;return this;},status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};
  await handler({body,params:{id},avnm:{usuario_id:usuario,web}},res);
  return res;
 };
 return {invoke,sessions,events,get schemaChecks(){return schemaChecks;}};
}

test('snapshot legado continua aceito e o limite ampliado é exclusivo da Web',()=>{
 assert.deepEqual(validarSnapshot({snapshot_exercicios:['10',10]}),{ids:[10,10],itens:null});
 assert.equal(validarSnapshot({snapshot_exercicios:Array(MAX_WEB_ITENS).fill(10)},true).ids.length,5000);
 assert.throws(()=>validarSnapshot({snapshot_exercicios:Array(51).fill(10)}),/Máximo de 50/);
 assert.throws(()=>validarSnapshot({snapshot_exercicios:Array(MAX_WEB_ITENS+1).fill(10)},true),/Máximo de 5000/);
});

test('snapshot preserva ocorrências repetidas com volta, duração e intervalo próprios',()=>{
 const b=payload(2);
 b.snapshot_itens[0].descanso_seg=17;
 b.snapshot_itens[1].circuito_descanso_tipo='circuitos';
 b.snapshot_itens[1].descanso_seg=39;
 const saved=validarSnapshot(b,true);
 assert.equal(saved.itens[0].circuito_volta,1);
 assert.equal(saved.itens[1].circuito_volta,2);
 assert.equal(saved.itens[0].descanso_seg,17);
 assert.equal(saved.itens[1].descanso_seg,39);
 assert.equal(saved.itens[1].circuito_tempo_seg,30);
});

test('snapshot rejeita metadados incompatíveis, tempos inválidos e mídia insegura',()=>{
 const mutations=[
  b=>b.snapshot_itens.pop(),
  b=>b.snapshot_itens[0].exercicio_id=11,
  b=>b.snapshot_itens[0].circuito_volta=81,
  b=>b.snapshot_itens[0].circuito_posicao=1,
  b=>b.snapshot_itens[0].circuito_tempo_seg=0,
  b=>b.snapshot_itens[0].circuito_descanso_tipo='aleatorio',
  b=>b.snapshot_itens[0].series=2,
  b=>delete b.snapshot_itens[0].circuito_voltas,
  b=>b.snapshot_itens[0].descanso_seg=3601,
  b=>b.snapshot_itens[0].imagem_url='javascript:alert(1)',
  b=>b.snapshot_itens[0].carga_placas=5
 ];
 for(const mutate of mutations){const b=payload(2);mutate(b);assert.throws(()=>validarSnapshot(b,true));}
});

test('API cria e retoma mais de 50 ocorrências com programação congelada',async()=>{
 const app=api(),b=payload();
 const created=await app.invoke('post','/execucoes',{body:b});
 assert.equal(created.statusCode,201);
 b.snapshot_itens[60].circuito_tempo_seg=99;
 const loaded=await app.invoke('get','/execucoes/:id',{id:b.execucao_id});
 assert.equal(loaded.statusCode,200);
 assert.equal(loaded.body.snapshot_exercicios.length,61);
 assert.equal(loaded.body.snapshot_itens[60].circuito_volta,61);
 assert.equal(loaded.body.snapshot_itens[60].circuito_tempo_seg,30);
 assert.ok(app.schemaChecks>=2);
});

test('API mantém clientes móveis legados e rejeita excesso antes de gravar',async()=>{
 const app=api();
 const tooMany=payload();
 assert.equal((await app.invoke('post','/execucoes',{body:tooMany,web:false})).statusCode,400);
 assert.equal(app.sessions.size,0);
 const legacy=payload(3);delete legacy.snapshot_itens;
 assert.equal((await app.invoke('post','/execucoes',{body:legacy,web:false})).statusCode,201);
 assert.equal(app.sessions.get(legacy.execucao_id).snapshot_itens,null);
});

test('eventos acima da posição 50 são idempotentes e vinculados à ocorrência correta',async()=>{
 const app=api(),b=payload();
 await app.invoke('post','/execucoes',{body:b});
 const event={id:randomUUID(),tipo:'SERIE_CONCLUIDA',exercicio_id:10,posicao_exercicio:61,numero_serie:1,repeticoes:0,ocorrido_em:new Date().toISOString()};
 const send=(e=event,web=true)=>app.invoke('post','/execucoes/:id/eventos',{id:b.execucao_id,body:{eventos:[e]},web});
 assert.deepEqual((await send()).body,{ok:true,inseridos:1,duplicados:0});
 assert.equal(app.events.get(event.id).posicao_exercicio,61);
 assert.deepEqual((await send()).body,{ok:true,inseridos:0,duplicados:1});
 assert.equal((await send({...event,id:randomUUID(),posicao_exercicio:62})).statusCode,409);
 assert.equal((await send(event,false)).statusCode,400);
 assert.equal((await send({...event,id:randomUUID()})).statusCode,409);
});

test('retry da criação não altera o snapshot e rejeita outro roteiro para o mesmo UUID',async()=>{
 const app=api(),b=payload(2);
 await app.invoke('post','/execucoes',{body:b});
 b.snapshot_itens=b.snapshot_itens.map(item=>Object.fromEntries(Object.entries(item).reverse()));
 const retry=await app.invoke('post','/execucoes',{body:b});
 assert.equal(retry.statusCode,200);
 assert.equal(retry.body.criada,false);
 b.snapshot_itens[0].circuito_tempo_seg=44;
 assert.equal((await app.invoke('post','/execucoes',{body:b})).statusCode,409);
 assert.equal(app.sessions.get(b.execucao_id).snapshot_itens[0].circuito_tempo_seg,30);
});

test('snapshot e eventos continuam restritos ao dono da execução',async()=>{
 const app=api(),b=payload(2);
 assert.equal((await app.invoke('post','/execucoes',{body:b,usuario:8})).statusCode,403);
 await app.invoke('post','/execucoes',{body:b});
 assert.equal((await app.invoke('get','/execucoes/:id',{id:b.execucao_id,usuario:8})).statusCode,404);
});

test('rotas de cargas esperam finalização, preservam o contrato e atualizam sem recriar eventos',async()=>{
 const app=api(),b=payload(2);
 await app.invoke('post','/execucoes',{body:b});
 const done={id:randomUUID(),tipo:'SERIE_CONCLUIDA',exercicio_id:10,posicao_exercicio:1,numero_serie:1,repeticoes:0,ocorrido_em:new Date().toISOString()};
 await app.invoke('post','/execucoes/:id/eventos',{id:b.execucao_id,body:{eventos:[done]}});
 const saveBody={cargas:[{posicao_exercicio:1,numero_serie:1,carga_unidade:'kg',carga_kg:0,carga_placas:null}]};
 assert.equal((await app.invoke('get','/execucoes/:id/cargas',{id:b.execucao_id})).statusCode,409);
 assert.equal((await app.invoke('post','/execucoes/:id/cargas',{id:b.execucao_id,body:saveBody})).statusCode,409);
 await app.invoke('post','/execucoes/:id/eventos',{id:b.execucao_id,body:{eventos:[{id:randomUUID(),tipo:'TREINO_FINALIZADO',ocorrido_em:new Date().toISOString()}]}});
 const before=app.events.size;
 const loaded=await app.invoke('get','/execucoes/:id/cargas',{id:b.execucao_id});
 assert.equal(loaded.statusCode,200);
 assert.equal(loaded.headers['Cache-Control'],'no-store');
 assert.deepEqual(loaded.body,{ok:true,cargas:[{posicao_exercicio:1,numero_serie:1,exercicio_id:10,carga_unidade:'kg',carga_kg:null,carga_placas:null,origem:null}]});
 for(let attempt=0;attempt<2;attempt++)assert.deepEqual((await app.invoke('post','/execucoes/:id/cargas',{id:b.execucao_id,body:saveBody})).body,{ok:true,atualizados:1});
 assert.equal(app.events.size,before);
 assert.equal(app.sessions.size,1);
 assert.equal(app.events.get(done.id).carga_kg,0);
 const saved=await app.invoke('get','/execucoes/:id/cargas',{id:b.execucao_id});
 assert.equal(saved.body.cargas[0].origem,'atual');
 assert.equal(saved.body.cargas[0].carga_kg,0);
});

test('rotas de cargas rejeitam outro usuário e ocorrências não executadas',async()=>{
 const app=api(),b=payload(2);
 await app.invoke('post','/execucoes',{body:b});
 app.sessions.get(b.execucao_id).status='finalizada';
 assert.equal((await app.invoke('get','/execucoes/:id/cargas',{id:b.execucao_id,usuario:8})).statusCode,404);
 const body={cargas:[{posicao_exercicio:2,numero_serie:1,carga_unidade:'kg',carga_kg:20}]};
 assert.equal((await app.invoke('post','/execucoes/:id/cargas',{id:b.execucao_id,body,usuario:8})).statusCode,404);
 assert.equal((await app.invoke('post','/execucoes/:id/cargas',{id:b.execucao_id,body})).statusCode,409);
 assert.equal(app.events.size,0);
});
