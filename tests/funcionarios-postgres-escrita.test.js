'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {CONTRACT_HASH}=require('../src/services/legado/postgres-leitura/query');
const contrato=require('../src/services/admin/migracao-firebird/contrato.json');
const dbPath=require.resolve('../db/connection');
const schema='fbw_0123456789abcdef';
test('funcionários: escrita nativa isolada, colisão de códigos, salários, replay, versão, auth e reversão',async t=>{
 const pg=new PGlite();
 const query=async(sql,params=[])=>{const r=await pg.query(sql.replace(/'LATIN1'/g,"'UTF8'"),params);return {...r,rowCount:r.rows.length};};
 const pool={query,connect:async()=>({query,release(){}})};
 require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:pool};
 const settings=['ADMIN_USER','ADMIN_PASSWORD','ADMIN_SESSION_SECRET','FUNCIONARIOS_POSTGRES_ESCRITA'];
 const previous=Object.fromEntries(settings.map(k=>[k,process.env[k]]));
 t.after(async()=>{for(const k of settings){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}delete require.cache[dbPath];await pg.close();});
 await pg.exec(`CREATE SCHEMA migracao_web_firebird_v1;CREATE SCHEMA ${schema};
 CREATE TABLE migracao_web_firebird_v1.jobs(contract_hash text,target_schema text,tables jsonb);
 CREATE TABLE public.funcionarios(id integer PRIMARY KEY,nome text);
 INSERT INTO public.funcionarios VALUES(1,'Pessoa nativa distinta');`);
 for(const table of ['FUNCIONARIOS','GEORGE_FUNC_SAL_REG']){
  const cols=contrato.tabelas.find(t=>t.nome===table).colunas.map(c=>'"'+c.nome+'" '+c.tipo_pg).join(',');
  await pg.exec('CREATE TABLE '+schema+'."'+table+'"('+cols+')');
 }
 await query('INSERT INTO '+schema+'."FUNCIONARIOS"("FUNCIONARIO","CODIGO","NOME","ATIVO","CARGO","CUSTOHORA") VALUES(1,$1,$2,1,7,15.25),(108,$3,$4,0,NULL,NULL)',[Buffer.from('1'),Buffer.from('Histórico A'),Buffer.from('108'),Buffer.from('Histórico B')]);
 await query('INSERT INTO '+schema+'."GEORGE_FUNC_SAL_REG"("FUNCIONARIO","DATA","VALOR_PGTO") VALUES(1,$1,123.45)',['2026-12-01']);
 await query('INSERT INTO migracao_web_firebird_v1.jobs VALUES($1,$2,$3)',[CONTRACT_HASH,schema,JSON.stringify([{nome:'FUNCIONARIOS',total:2,copied:2},{nome:'GEORGE_FUNC_SAL_REG',total:1,copied:1}])]);
 const s=require('../src/services/funcionario/funcionario-escrita.service');
 const read=require('../src/services/legado/postgres-leitura/funcionarios.service'),costs=require('../src/services/legado/postgres-leitura/custos.service');
 assert.equal((await read.listar()).length,2);
 assert.deepEqual(await s.preparar(),{historicos:2,maximo:108,copiaPreservada:true});
 const smoke=await s.testarCiclo();
 assert.ok(smoke.semPersistencia&&smoke.reenvioIdempotente&&smoke.identidadeHistoricaPreservada);
 assert.equal((await query('SELECT count(*)::int AS n FROM erp_operacional.funcionarios_edicoes')).rows[0].n,0);
 await s.preparar(); // never rewind the reservation sequence
 await assert.rejects(s.criar({nome:'Novo',requisicaoId:crypto.randomUUID()}),{code:'FUNCIONARIOS_ESCRITA_DESABILITADA'});
 process.env.FUNCIONARIOS_POSTGRES_ESCRITA='1';
 const payload={nome:'Novo funcionário',requisicaoId:crypto.randomUUID()};
 const novo=await s.criar(payload);
 assert.ok(novo.funcionario>smoke.codigoTeste);
 assert.equal(novo.codigo,String(novo.funcionario));
 assert.equal((await s.criar(payload)).reutilizada,true);
 await assert.rejects(s.criar({...payload,nome:'Outro'}),{code:'REQUISICAO_CONFLITANTE'});
 const historico=await s.atualizar(1,{nome:'Nome atualizado',ativo:true,versao:null});
 assert.equal(historico.codigo,'1');
 assert.equal((await read.buscarPorId(1,true)).nome,'Nome atualizado');
 assert.equal((await read.buscarPorId(1,true)).versao,historico.versao);
 await assert.rejects(s.atualizar(1,{nome:'Não alterar',ativo:true,versao:null}),{code:'VERSAO_DIVERGENTE'});
 const editado=await s.alterarStatus(novo.funcionario,{ativo:false,versao:novo.versao});
 assert.equal(editado.ativo,false);
 assert.equal((await s.criar(payload)).versao,novo.versao); // immutable creation receipt
 assert.equal((await read.listar({ativo:true})).length,1);
 const salarios=await costs.listarUltimosSalarios();
 assert.equal(salarios.total,123.45);assert.equal(salarios.quantidade_funcionarios,3);
 assert.equal(salarios.funcionarios.find(x=>x.funcionario===1).nome,'Nome atualizado');
 assert.equal(salarios.funcionarios.find(x=>x.funcionario===novo.funcionario).calculado,false);
 assert.equal((await query('SELECT nome FROM public.funcionarios WHERE id=1')).rows[0].nome,'Pessoa nativa distinta');
 assert.equal((await query('SELECT convert_from("NOME",\'UTF8\') AS nome,"CARGO" AS cargo,"CUSTOHORA" AS custo FROM '+schema+'."FUNCIONARIOS" WHERE "FUNCIONARIO"=1')).rows[0].nome,'Histórico A');
 await assert.rejects(s.remover(1),{code:'EXCLUSAO_FUNCIONARIO_BLOQUEADA'});
 // HTTP auth plus same-origin guard and native write.
 process.env.ADMIN_USER='tester';process.env.ADMIN_PASSWORD='senha-teste';process.env.ADMIN_SESSION_SECRET='segredo-do-teste-local';
 const express=require('express');
 const auth=require('../src/middlewares/adminAuth.middleware');
 const app=express();app.use(express.json());app.use('/api/funcionarios',require('../src/routes/funcionario/funcionario.routes'));
 app.use(auth.authRoutes);
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));t.after(()=>server.close());
 const url='http://127.0.0.1:'+server.address().port;
 const result=await fetch(url+'/api/funcionarios',{method:'POST',redirect:'manual',headers:{'content-type':'application/json'},body:JSON.stringify({nome:'Sem login',requisicaoId:crypto.randomUUID()})});
 assert.equal(result.status,401);
 const login=await fetch(url+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({usuario:'tester',senha:'senha-teste'})});
 assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const httpPayload={nome:'Funcionário HTTP',requisicaoId:crypto.randomUUID()};
 const post=(origin)=>fetch(url+'/api/funcionarios',{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify(httpPayload)});
 assert.equal((await post('https://outro.site')).status,403);
 const criado=await post(url);assert.equal(criado.status,201);const registro=await criado.json();
 const retry=await post(url);assert.equal(retry.status,200);assert.equal((await retry.json()).funcionario,registro.funcionario);
 const lista=await fetch(url+'/api/funcionarios',{headers:{cookie}});
 assert.equal(lista.headers.get('X-Funcionarios-Escrita'),'1');assert.ok((await lista.json()).some(f=>f.funcionario===registro.funcionario));
 const patch=await fetch(url+'/api/funcionarios/'+registro.funcionario+'/status',{method:'PATCH',headers:{cookie,origin:url,'content-type':'application/json'},body:JSON.stringify({ativo:false,versao:registro.versao})});
 assert.equal(patch.status,200);assert.equal((await patch.json()).ativo,false);
 process.env.FUNCIONARIOS_POSTGRES_ESCRITA='0';assert.equal((await post(url)).status,409);

});

test('tela de funcionários conserva a requisição de criação se a resposta for perdida',async t=>{
 const {JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
 const root=path.resolve(__dirname,'..');
 const html=fs.readFileSync(path.join(root,'views/funcionario/admin-funcionario.html'),'utf8');
 const helper=fs.readFileSync(path.join(root,'public/js/pedido-requisicao.js'),'utf8');
 const script=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
 const posts=[];
 const response=(data,enabled='1')=>({ok:true,status:200,headers:{get:()=>enabled},json:async()=>data});
 const tick=()=>new Promise(resolve=>setTimeout(resolve,20));
 let fail=true;
 function open(pending){
  const dom=new JSDOM(html,{url:'https://test.invalid/admin-funcionarios',runScripts:'outside-only'});
  const w=dom.window;
  Object.defineProperty(w.crypto,'randomUUID',{value:()=>crypto.randomUUID()});
  if(pending)w.sessionStorage.setItem('ajr.funcionarios.criacao.pendente',pending);
  w.fetch=async(url,opts)=>{
   if(!opts)return response([]);
   const body=JSON.parse(opts.body);posts.push(body);
   if(fail)throw new Error('Resposta perdida');
   return response({funcionario:110,codigo:'110',nome:body.nome,ativo:true,requisicaoId:body.requisicaoId});
  };
  w.eval(helper);w.eval(script);
  return dom;
 }
 const first=open();t.after(()=>first.window.close());await tick();
 first.window.document.getElementById('nome').value='Teste de reenvio';
 first.window.document.getElementById('formFuncionario').dispatchEvent(new first.window.Event('submit',{cancelable:true}));
 await tick();
 const pending=first.window.sessionStorage.getItem('ajr.funcionarios.criacao.pendente');
 assert.ok(pending);assert.equal(posts.length,1);
 fail=false;
 const second=open(pending);t.after(()=>second.window.close());await tick();
 assert.equal(second.window.document.getElementById('nome').value,'Teste de reenvio');
 assert.equal(second.window.document.getElementById('nome').readOnly,true);
 second.window.document.getElementById('formFuncionario').dispatchEvent(new second.window.Event('submit',{cancelable:true}));
 await tick();
 assert.equal(posts.length,2);assert.deepEqual(posts[0],posts[1]);
 assert.equal(second.window.sessionStorage.getItem('ajr.funcionarios.criacao.pendente'),null);
});
