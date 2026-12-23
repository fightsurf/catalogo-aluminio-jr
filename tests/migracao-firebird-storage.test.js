'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {createStore,StorageError}=require('../src/services/admin/migracao-firebird/storage');

function column(nome,codec,tipo_pg,extra={}){
  return {nome,codec,tipo_pg,nullable:false,calculada:false,dimensoes:null,escala:0,comprimento_bytes:8,...extra};
}
const table={nome:'DADOS',pk:[],colunas:[
  column('ID','inteiro','bigint'),column('VALOR','decimal','numeric(19,6)',{escala:-6}),
  column('BYTES','bytes','bytea',{comprimento_bytes:4096,nullable:true}),
  column('F32','float32','real'),column('F64','float64','double precision'),
  column('DATA','date','date'),column('HORA','time','time(4) without time zone'),
  column('MOMENTO','timestamp','timestamp(4) without time zone'),
]};
const empty={nome:'VAZIA',pk:['ID'],colunas:[column('ID','inteiro','integer')]};
const contract={tabelas:[table,empty]};
function row(n,changes={}){
  return {key:n.toString(16).padStart(16,'0'),values:[
    n===1?'-9223372036854775808':'9223372036854775807',n===1?'-9223372036854.775808':'9223372036854.775807',
    n===1?'':n===2?null:Buffer.from([0,128,255,32]).toString('base64'),
    n===1?'80000000':'00000001',n===1?'8000000000000000':'0000000000000001',
    '2000-02-29','23:59:59.9999','2000-02-29 12:34:56.1234',
  ],...changes};
}
async function fixture(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ajr-storage-'));
  let db=await PGlite.create({dataDir:dir,database:'postgres'});
  await db.exec('CREATE DATABASE jr_crm');await db.close();
  db=await PGlite.create({dataDir:dir,database:'jr_crm'});
  await db.exec("CREATE TABLE public.saidas(id integer primary key,marca text); INSERT INTO public.saidas VALUES(7,'SENTINELA'); CREATE TABLE public.clientes(id integer primary key,marca text); INSERT INTO public.clientes VALUES(1,'SENTINELA');");
  let tail=Promise.resolve(),inject=null;
  const pool={connect:async()=>{
    const old=tail;let unlock;tail=new Promise(r=>{unlock=r;});await old;
    return {query:async(sql,params=[])=>{
      if(inject)await inject('before',sql,params);
      const r=params.length?await db.query(sql,params):(await db.exec(sql)).at(-1)||{rows:[]};
      if(inject)await inject('after',sql,params);
      return r;
    },release:()=>unlock()};
  }};
  return {db,pool,inject:fn=>{inject=fn;},close:async()=>{await db.close();fs.rmSync(dir,{recursive:true,force:true});}};
}
async function rejectsCode(fn,code){
  let error;try{await fn();}catch(e){error=e;}
  assert.ok(error instanceof StorageError,'esperado erro sanitizado');assert.equal(error.code,code);
  assert.ok(!error.message.includes('VALOR_PRIVADO'));return error;
}
test('armazenamento transacional, retomada, integridade e proteção das tabelas nativas',async t=>{
  const f=await fixture();t.after(()=>f.close());const store=createStore({pool:f.pool,contract});
  assert.equal(await store.status(),null);
  assert.equal((await f.db.query("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname='migracao_web_firebird_v1'")).rows[0].n,0);
  await rejectsCode(()=>createStore({pool:f.pool,contract,limitBytes:1}).start('admin'),'CAPACIDADE_INSUFICIENTE');
  assert.equal(await store.status(),null);
  const started=await store.start('admin');assert.equal(started.state.phase,'preflight');
  assert.equal((await store.start('admin')).id,started.id);
  const leases=await Promise.all([store.claim('worker-a'),store.claim('worker-b')]);
  assert.equal(leases.filter(Boolean).length,1);let job=leases.find(Boolean);
  const old=job;job=await store.save(job,{state:{...job.state,sourceSnapshot:{fixture:'readonly'}}});
  await rejectsCode(()=>store.save(old,{status:'executando'}),'LEASE_PERDIDO');
  assert.equal((await store.renew(job)).version,job.version);
  await rejectsCode(()=>store.ensureTarget(job),'PREFLIGHT_INCOMPLETO');
  job=await store.save(job,{state:{...job.state,preflightIndex:2},tables:job.tables.map((v,i)=>({...v,total:i===0?3:0}))});
  await f.db.exec(`CREATE SCHEMA "${job.schema}"`);
  await rejectsCode(()=>store.ensureTarget(job),'SCHEMA_DESTINO_DESCONHECIDO');
  await f.db.exec(`DROP SCHEMA "${job.schema}"`);
  job=await store.ensureTarget(job);assert.equal(job.state.targetReady,true);
  job=await store.save(job,{status:'executando',state:{...job.state,phase:'copy'}});
  let failOnce=true;f.inject(async(when,sql)=>{if(when==='before'&&failOnce&&sql.startsWith('INSERT INTO "migracao_web_firebird_v1".pages')){failOnce=false;throw Error('VALOR_PRIVADO');}});
  await rejectsCode(()=>store.writePage(job,table,0,[row(1),row(2)]),'FALHA_PERSISTENCIA');f.inject(null);
  assert.equal((await f.db.query(`SELECT count(*)::int AS n FROM "${job.schema}"."DADOS"`)).rows[0].n,0);
  assert.equal((await store.status()).state.offset,0);
  job=await store.writePage(job,table,0,[row(1),row(2)]);
  assert.equal(job.state.offset,2);assert.equal(job.tables[0].copied,2);
  assert.deepEqual(await store.readPage(job,table,0,500),[row(1),row(2)]);
  assert.deepEqual(await store.readPage(job,table,1,1),[row(2)]);
  const same=await store.writePage(job,table,0,[row(1),row(2)]);assert.equal(same.version,job.version);
  await rejectsCode(()=>store.writePage(job,table,0,[row(1,{values:['7',...row(1).values.slice(1)]}),row(2)]),'PAGINA_JA_EXISTENTE_DIVERGENTE');
  await store.pause();job=await store.save(job,{status:'executando'});assert.equal(job.pauseRequested,true);assert.equal(job.status,'pausado');
  await rejectsCode(()=>store.writePage(job,table,2,[row(3)]),'PAUSA_SOLICITADA');
  job=await store.release(job);assert.equal(job.leaseToken,null);await store.resume();job=await store.claim('worker-c');
  let armed=false,uncertain=true;f.inject(async(when,sql)=>{
    if(when==='after'&&sql.startsWith('INSERT INTO "migracao_web_firebird_v1".pages'))armed=true;
    if(when==='after'&&sql==='COMMIT'&&armed&&uncertain){uncertain=false;throw Error('ACK perdido');}
  });
  await rejectsCode(()=>store.writePage(job,table,2,[row(3)]),'COMMIT_INDETERMINADO');f.inject(null);
  job=await store.status();assert.equal(job.state.offset,3);assert.deepEqual(await store.readPage(job,table,2,500),[row(3)]);
  assert.deepEqual(await store.verifyTable(job,table),{nome:'DADOS',total:3,copied:3,pages:2,complete:true});
  assert.deepEqual(await store.verifyTable(job,empty),{nome:'VAZIA',total:0,copied:0,pages:0,complete:true});
  await f.db.exec(`UPDATE "${job.schema}"."DADOS" SET "ID"=7 WHERE __fb_linha=1`);
  await rejectsCode(()=>store.readPage(job,table,0,500),'CONTEUDO_DESTINO_DIVERGENTE');
  await f.db.exec(`UPDATE "${job.schema}"."DADOS" SET "ID"=-9223372036854775808 WHERE __fb_linha=1`);
  const archive=(await f.db.query('SELECT gzip FROM migracao_web_firebird_v1.pages WHERE page_offset=0')).rows[0].gzip;
  await f.db.query('UPDATE migracao_web_firebird_v1.pages SET gzip=$1 WHERE page_offset=0',[Buffer.from('danificado')]);
  await rejectsCode(()=>store.readPage(job,table,0,500),'ARQUIVO_PERSISTIDO_DIVERGENTE');
  await f.db.query('UPDATE migracao_web_firebird_v1.pages SET gzip=$1 WHERE page_offset=0',[archive]);
  await f.db.exec(`CREATE TABLE "${job.schema}"."INDEVIDA"(id integer)`);
  await rejectsCode(()=>store.readPage(job,table,0,500),'ESTRUTURA_DESTINO_DIVERGENTE');
  await f.db.exec(`DROP TABLE "${job.schema}"."INDEVIDA"`);
  await rejectsCode(()=>store.save(job,{status:'concluido',state:{...job.state,phase:'complete'}}),'VERIFICACAO_INCOMPLETA');
  job=await store.release(job,{status:'concluido',state:{...job.state,phase:'complete'},tables:job.tables.map(v=>({...v,verified:v.total,status:'verificada'}))});
  assert.equal(job.status,'concluido');assert.equal(await store.claim('worker-d'),null);
  const checking=await store.requestVerify();assert.equal(checking.state.phase,'verify');assert.equal(checking.tables[0].verified,0);
  assert.deepEqual((await f.db.query('SELECT * FROM public.saidas')).rows,[{id:7,marca:'SENTINELA'}]);
  assert.deepEqual((await f.db.query('SELECT * FROM public.clientes')).rows,[{id:1,marca:'SENTINELA'}]);
});

test('banco incorreto não recebe DDL e números não finitos não são aceitos',async()=>{
  const db=await PGlite.create();let creates=0;
  const pool={connect:async()=>({query:async(sql,params=[])=>{if(/^CREATE/.test(sql))creates++;return params.length?db.query(sql,params):(await db.exec(sql)).at(-1)||{rows:[]};},release(){}})};
  const store=createStore({pool,contract});
  await rejectsCode(()=>store.start('admin'),'BANCO_DESTINO_INCORRETO');assert.equal(creates,0);
  await rejectsCode(()=>store.writePage({},table,0,[row(1,{values:[...row(1).values.slice(0,3),'7fc00000',...row(1).values.slice(4)]})]),'FLOAT_NAO_SUPORTADO');
  await db.close();
});

test('contrato real: 44 tabelas, 719 colunas e ordenação de prioridades do coordenador',async t=>{
  const realContract=require('../src/services/admin/migracao-firebird/contrato.json');
  const f=await fixture();t.after(()=>f.close());
  const store=createStore({pool:f.pool,contract:realContract});
  await store.start('admin');let job=await store.claim('worker-real');
  const sorted=[...realContract.tabelas].sort((a,b)=>a.prioridade-b.prioridade||a.nome.localeCompare(b.nome));
  assert.deepEqual(job.tables.map(t=>t.nome),sorted.map(t=>t.nome));
  assert.equal(sorted.length,44);assert.equal(sorted.reduce((n,t)=>n+t.colunas.length,0),719);
  for(const phase of ['preflight_snapshot','preflight_counts','prepare'])job=await store.save(job,{state:{...job.state,phase}});
  job=await store.save(job,{state:{...job.state,sourceSnapshot:{readOnly:true,identity:'synthetic'},preflightIndex:44},tables:job.tables.map(t=>({...t,total:0}))});
  job=await store.ensureTarget(job);
  const counts=await f.db.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema=$1`,[job.schema]);
  assert.equal(counts.rows[0].n,719+44*2);
  for(const table of sorted)assert.equal((await store.verifyTable(job,table)).total,0);
  job=await store.save(job,{state:{...job.state,phase:'final'}});
  assert.equal(job.state.phase,'final');
});
