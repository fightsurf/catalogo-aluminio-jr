'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {consultarCargasFinais,salvarCargasFinais}=require('../src/services/avn/avn-treino-cargas-finais.service');

const execution='4a3de00c-37b8-4caf-b4a5-7fb27167120c';
const start='2026-12-01T09:00:00Z';
const circuit=(id,volta)=>({exercicio_id:id,circuito_tempo_seg:30,circuito_volta:volta,carga_kg:999});
const event=(position,exercise,kg=null)=>({id:'event-'+position,posicao_exercicio:position,numero_serie:1,
 exercicio_id:exercise,carga_unidade:'kg',carga_kg:kg,carga_placas:null});
const input=(position,kg)=>({posicao_exercicio:position,numero_serie:1,carga_unidade:'kg',carga_kg:kg,carga_placas:null});

function database({status='finalizada',history=[],events=[event(1,10),event(2,20),event(3,10),event(4,30),event(6,40)],failUpdate=0}={}){
 const session={id:execution,usuario_id:7,status,iniciada_em:start,snapshot_exercicios:[10,20,10,30,50,40],
  snapshot_itens:[circuit(10,1),circuit(20,1),circuit(10,2),{exercicio_id:30},circuit(50,1),circuit(40,1)]};
 const state={events:structuredClone(events),calls:[],releases:0,updates:0};
 let backup=null;
 const rows=values=>({rows:structuredClone(values),rowCount:values.length});
 const query=async(sql,args=[])=>{
  state.calls.push({sql,args});
  if(sql==='BEGIN'){backup=structuredClone(state.events);return rows([]);}
  if(sql==='ROLLBACK'){state.events=backup;return rows([]);}
  if(sql==='COMMIT'){backup=null;return rows([]);}
  if(sql.startsWith('SELECT id,status,snapshot_exercicios'))return rows(args[0]===execution&&args[1]===session.usuario_id?[session]:[]);
  if(sql.startsWith('SELECT e.id,e.posicao_exercicio')){
   assert.match(sql,/e\.tipo='SERIE_CONCLUIDA'/);
   assert.match(sql,/NOT EXISTS[\s\S]*EXERCICIO_PULADO/);
   return rows(state.events.filter(item=>!item.pulado));
  }
  if(sql.startsWith('WITH cargas AS')){
   assert.deepEqual(args.slice(0,3),[7,execution,start]);
   assert.match(sql,/x\.usuario_id=\$1 AND x\.id<>\$2/);
   assert.match(sql,/s\.usuario_id=\$1 AND s\.realizado_em<\$3/);
   assert.match(sql,/DISTINCT ON \(exercicio_id,carga_unidade,volta,tem_carga\)/);
   assert.match(sql,/FROM cargas WHERE carga_registrada_em IS NOT NULL/);
   return rows(history.filter(item=>args[3].includes(Number(item.exercicio_id))&&
    (item.carga_registrada_em!=null||(item.carga_unidade==='placas'?item.carga_placas!=null:item.carga_kg!=null))));
  }
  if(sql.startsWith('UPDATE public.avn_treino_execucao_eventos')){
   state.updates++;
   if(state.updates===failUpdate)throw new Error('Banco indisponível durante o lote');
   assert.match(sql,/WHERE id=\$1 AND execucao_id=\$2 AND tipo='SERIE_CONCLUIDA'/);
   const item=state.events.find(item=>item.id===args[0]);
   if(!item||args[1]!==execution)return rows([]);
   assert.match(sql,/carga_registrada_em=NOW\(\)/);
   Object.assign(item,{carga_unidade:args[2],carga_kg:args[3],carga_placas:args[4],carga_registrada_em:'2026-12-01T10:00:00Z'});
   return rows([{id:item.id}]);
  }
  throw new Error('SQL não previsto: '+sql);
 };
 return {state,query,connect:async()=>({query,release(){state.releases++;}})};
}

test('consulta mantém volta, carga atual zero e unidade do histórico sem usar a carga planejada',async()=>{
 const db=database({events:[event(1,10),{...event(2,20),carga_kg:0},event(3,10),event(4,30),event(6,40)],history:[
  {exercicio_id:10,carga_unidade:'kg',carga_kg:'20.50',carga_placas:null,volta:1,data_carga:'2026-11-30T09:00:00Z'},
  {exercicio_id:10,carga_unidade:'placas',carga_kg:null,carga_placas:4,volta:2,data_carga:'2026-11-30T09:01:00Z'},
  {exercicio_id:10,carga_unidade:'kg',carga_kg:'50.00',carga_placas:null,volta:null,data_carga:'2026-11-30T12:00:00Z'}
 ]});
 const result=await consultarCargasFinais(db,execution,7);
 assert.deepEqual(result.cargas.map(item=>[item.posicao_exercicio,item.carga_unidade,item.carga_kg,item.carga_placas,item.origem]),[
  [1,'kg',20.5,null,'historico'],[2,'kg',0,null,'atual'],[3,'kg',50,null,'historico'],[6,'kg',null,null,null]
 ]);
 assert.equal(db.state.updates,0);
});

test('sem histórico da mesma volta utiliza a última carga real do exercício',async()=>{
 const db=database({history:[
  {exercicio_id:10,carga_unidade:'kg',carga_kg:12,volta:3,data_carga:'2026-11-28T10:00:00Z'},
  {exercicio_id:10,carga_unidade:'kg',carga_kg:14.5,volta:null,data_carga:'2026-11-30T10:00:00Z'}
 ]});
 const result=await consultarCargasFinais(db,execution,7);
 assert.equal(result.cargas.find(item=>item.posicao_exercicio===1).carga_kg,14.5);
 assert.equal(result.cargas.find(item=>item.posicao_exercicio===3).carga_kg,14.5);
});

test('consulta e salvamento não expõem eventos de outro usuário nem aceitam execução pendente',async()=>{
 for(const save of [false,true]){
  const db=database();
  await assert.rejects(()=>save?salvarCargasFinais(db,execution,8,[input(1,10)]):consultarCargasFinais(db,execution,8),error=>error.status===404);
  assert.equal(db.state.calls.some(call=>/FROM public\.avn_treino_execucao_eventos/.test(call.sql)),false);
  assert.equal(db.state.updates,0);
  const pending=database({status:'em_andamento'});
  await assert.rejects(()=>save?salvarCargasFinais(pending,execution,7,[input(1,10)]):consultarCargasFinais(pending,execution,7),error=>error.status===409);
  assert.equal(pending.state.updates,0);
 }
});

test('salvar duas voltas atualiza os mesmos eventos e repetir o envio não duplica o treino',async()=>{
 const db=database(),payload=[input(1,25.5),input(3,22.5)];
 const before=db.state.events.map(item=>item.id);
 for(let attempt=0;attempt<2;attempt++)assert.deepEqual(await salvarCargasFinais(db,execution,7,payload),{ok:true,atualizados:2});
 assert.deepEqual(db.state.events.map(item=>item.id),before);
 assert.equal(db.state.events[0].carga_kg,25.5);
 assert.equal(db.state.events[2].carga_kg,22.5);
 assert.equal(db.state.events[1].carga_kg,null);
 assert.equal(db.state.calls.filter(call=>call.sql.includes('FOR UPDATE')).length,2);
 assert.equal(db.state.releases,2);
 assert.equal(db.state.calls.some(call=>call.sql.startsWith('INSERT')),false);
});

test('cargas zero, nula e placas são preservadas sem conversão entre unidades',async()=>{
 const db=database();
 await salvarCargasFinais(db,execution,7,[input(1,0),input(2,null),{...input(3,null),carga_unidade:'placas',carga_placas:8}]);
 assert.equal(db.state.events[0].carga_kg,0);
 assert.equal(db.state.events[1].carga_kg,null);
 assert.equal(db.state.events[2].carga_kg,null);
 assert.equal(db.state.events[2].carga_placas,8);
 assert.equal(db.state.events[2].carga_unidade,'placas');
});

test('lote rejeita exercício não concluído, pulado, tradicional ou de outra posição antes de alterar',async()=>{
 const invalid=[input(5,20),input(4,20),input(7,20),{...input(2,20),exercicio_id:999},{...input(2,20),numero_serie:2}];
 for(const item of invalid){
  const db=database();
  await assert.rejects(()=>salvarCargasFinais(db,execution,7,[input(1,10),item]),error=>error.status===409);
  assert.equal(db.state.updates,0);
  assert.equal(db.state.events[0].carga_kg,null);
 }
 const skipped=database({events:[event(1,10),{...event(2,20),pulado:true}]});
 await assert.rejects(()=>salvarCargasFinais(skipped,execution,7,[input(1,10),input(2,20)]),error=>error.status===409);
 assert.equal(skipped.state.updates,0);
});

test('valida números, unidades e ocorrências duplicadas antes de iniciar transação',async()=>{
 const invalid=[[],null,[input(1,-1)],[input(1,Infinity)],[input(1,2001)],[input(1,'')],[input(1,'10')],[input(1,false)],
  [input(1,10),input(1,20)],[{...input(1,10),carga_unidade:'lb'}],[{...input(1,10),carga_placas:5}],
  [{...input(1,null),carga_unidade:'placas',carga_placas:2.5}],[{...input(1,null),carga_unidade:'placas',carga_placas:201}],
  [{...input(1,10),posicao_exercicio:'1'}]];
 for(const payload of invalid){
  const db=database();
  await assert.rejects(()=>salvarCargasFinais(db,execution,7,payload),error=>error.status===400);
  assert.equal(db.state.calls.length,0);
 }
});

test('falha de banco no meio do salvamento desfaz todo o lote e mantém a sessão disponível',async()=>{
 const db=database({failUpdate:2});
 await assert.rejects(()=>salvarCargasFinais(db,execution,7,[input(1,25),input(3,30)]),/Banco indisponível/);
 assert.equal(db.state.events[0].carga_kg,null);
 assert.equal(db.state.events[2].carga_kg,null);
 assert.equal(db.state.calls.at(-1).sql,'ROLLBACK');
 assert.equal(db.state.releases,1);
 assert.deepEqual(await salvarCargasFinais(db,execution,7,[input(1,25),input(3,30)]),{ok:true,atualizados:2});
});

test('última escolha de placas governa todas as voltas e não ressuscita kg antigo',async()=>{
 const db=database({history:[
  {exercicio_id:10,carga_unidade:'kg',carga_kg:80,carga_placas:null,volta:2,data_carga:'2026-11-29T10:00:00Z'},
  {exercicio_id:10,carga_unidade:'placas',carga_kg:null,carga_placas:7,volta:1,data_carga:'2026-11-30T10:00:00Z',carga_registrada_em:start},
  {exercicio_id:10,carga_unidade:'placas',carga_kg:null,carga_placas:null,volta:2,data_carga:'2026-11-30T10:01:00Z',carga_registrada_em:start},
  {exercicio_id:10,carga_unidade:'kg',carga_kg:null,carga_placas:null,volta:3,data_carga:'2026-11-30T10:02:00Z'}
 ]});
 const result=await consultarCargasFinais(db,execution,7);
 assert.deepEqual(result.cargas.filter(item=>item.exercicio_id===10).map(item=>[item.carga_unidade,item.carga_kg,item.carga_placas]),[
  ['placas',null,7],['placas',null,7]
 ]);
});

test('escolha posterior de kg substitui placas sem conversão e mantém valores kg por volta',async()=>{
 const db=database({history:[
  {exercicio_id:10,carga_unidade:'placas',carga_kg:null,carga_placas:7,volta:1,data_carga:'2026-11-29T10:00:00Z'},
  {exercicio_id:10,carga_unidade:'kg',carga_kg:27.5,carga_placas:null,volta:1,data_carga:'2026-11-30T10:00:00Z'},
  {exercicio_id:10,carga_unidade:'kg',carga_kg:25,carga_placas:null,volta:2,data_carga:'2026-11-28T10:01:00Z'},
  {exercicio_id:10,carga_unidade:'kg',carga_kg:null,carga_placas:null,volta:2,data_carga:'2026-11-30T10:01:00Z',carga_registrada_em:start}
 ]});
 const result=await consultarCargasFinais(db,execution,7);
 assert.deepEqual(result.cargas.filter(item=>item.exercicio_id===10).map(item=>[item.carga_unidade,item.carga_kg,item.carga_placas]),[
  ['kg',27.5,null],['kg',25,null]
 ]);
});

test('unidade escolhida com todas as cargas vazias é preservada ao reabrir e sugerida no próximo treino',async()=>{
 for(const unidade of ['placas','kg']){
  const outra=unidade==='placas'?'kg':'placas';
  const previous={exercicio_id:10,carga_unidade:outra,carga_kg:outra==='kg'?70:null,carga_placas:outra==='placas'?8:null,
   volta:1,data_carga:'2026-11-28T10:00:00Z'};
  const db=database({history:[previous]});
  const payload=[1,3].map(position=>({...input(position,null),carga_unidade:unidade}));
  await salvarCargasFinais(db,execution,7,payload);
  const reopened=await consultarCargasFinais(db,execution,7);
  assert.deepEqual(reopened.cargas.filter(item=>item.exercicio_id===10).map(item=>[item.carga_unidade,item.carga_kg,item.carga_placas,item.origem]),[
   [unidade,null,null,'atual'],[unidade,null,null,'atual']
  ]);
  const history=[previous,...db.state.events.filter(item=>item.exercicio_id===10).map((item,index)=>({...item,volta:index+1,data_carga:'2026-11-30T10:0'+index+':00Z'}))];
  const next=await consultarCargasFinais(database({history}),execution,7);
  assert.deepEqual(next.cargas.filter(item=>item.exercicio_id===10).map(item=>[item.carga_unidade,item.carga_kg,item.carga_placas]),[
   [unidade,null,null],[unidade,null,null]
  ]);
 }
});

test('branco confirmado não volta a receber valor histórico da mesma unidade',async()=>{
 const db=database({history:[
  {exercicio_id:10,carga_unidade:'kg',carga_kg:50,carga_placas:null,volta:1,data_carga:'2026-11-30T10:00:00Z'}
 ]});
 assert.equal((await consultarCargasFinais(db,execution,7)).cargas[0].carga_kg,50);
 await salvarCargasFinais(db,execution,7,[input(1,null)]);
 const reopened=await consultarCargasFinais(db,execution,7);
 assert.equal(reopened.cargas[0].carga_kg,null);
 assert.equal(reopened.cargas[0].origem,'atual');
});
