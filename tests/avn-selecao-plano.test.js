'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../public/js/avn-treinos.js'), 'utf8');
const selectionCode = source.slice(source.indexOf('let carregamentoTreino=0,'), source.indexOf('function webCircuitoPreview('));
const statusCode = source.slice(source.indexOf('async function buscarExecucaoWeb(){'), source.indexOf('function webMontarExecucao('));
function plan(id, user=1) {
 return {id,usuario_id:user,dias:[0,1].map(dia_semana=>({dia_semana,exercicios:[{exercicio_id:id,series:2}]}))};
}
function harness() {
 const nodes=new Map(),requests=[],messages=[];
 for(const id of ['selectPlano','selectDia','iniciarExecucaoWeb','retomarExecucaoWeb','iniciarCircuitoWeb','salvarSessao']) nodes.set(id,{id,value:'',disabled:false,hidden:false,isConnected:true});
 nodes.get('selectPlano').value='1';nodes.get('selectDia').value='0';
 const state={usuarioId:'1',treino:plan(1),treinoDia:0};
 const ctx=vm.createContext({state,webExecPendente:{id:'exec1',plano_id:1,dia_semana:0},webConsultaVersao:0,
  $:id=>nodes.get(id),
  fetchJSON:url=>new Promise((resolve,reject)=>requests.push({url,resolve,reject})),
  webItensPlano:()=>state.treino.dias.find(d=>d.dia_semana===state.treinoDia).exercicios,
  renderTreinoItens:()=>{nodes.get('iniciarExecucaoWeb').disabled=false;nodes.get('salvarSessao').disabled=false;},
  toast:message=>messages.push(message)
 });
 vm.runInContext(statusCode+selectionCode,ctx);
 const run=code=>vm.runInContext(code,ctx);
 const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
 const changePlan=id=>{nodes.get('selectPlano').value=String(id);return run('alterarSelecaoTreino(true)');};
 return {ctx,state,nodes,requests,messages,run,flush,changePlan};
}
test('resposta antiga não substitui a última seleção de plano',async()=>{
 const h=harness(),a=h.run('carregarTreino(2)'),b=h.run('carregarTreino(3)');
 h.requests[1].resolve(plan(3));await b;h.requests[0].resolve(plan(2));
 assert.equal(await a,false);assert.equal(h.state.treino.id,3);
});
test('resposta e erro do usuário anterior são ignorados',async()=>{
 const h=harness(),p=h.run('carregarTreino(2)');h.state.usuarioId='9';h.state.treino=plan(9,9);
 h.requests[0].resolve(plan(2));assert.equal(await p,false);assert.equal(h.state.treino.id,9);
 const h2=harness(),p2=h2.run('carregarTreino(2)');h2.state.usuarioId='9';h2.requests[0].reject(Error('Falha antiga'));
 assert.equal(await p2,false);
});
test('troca bloqueia todos os controles até consultar execução do plano correto',async()=>{
 const h=harness(),done=h.changePlan(2);
 for(const id of ['selectDia','iniciarExecucaoWeb','retomarExecucaoWeb','iniciarCircuitoWeb','salvarSessao'])assert.equal(h.nodes.get(id).disabled,true,id);
 assert.equal(h.ctx.webExecPendente,null);assert.equal(h.nodes.get('retomarExecucaoWeb').hidden,true);
 h.requests[0].resolve(plan(2));await h.flush();
 assert.equal(h.state.treino.id,2);assert.equal(h.nodes.get('iniciarExecucaoWeb').disabled,true);
 h.requests[1].resolve([{id:'exec2',plano_id:2,dia_semana:0,status:'em_andamento',series_concluidas:1}]);await done;
 assert.equal(h.ctx.webExecPendente.id,'exec2');assert.equal(h.nodes.get('retomarExecucaoWeb').hidden,false);
 assert.equal(h.nodes.get('retomarExecucaoWeb').disabled,false);assert.equal(h.nodes.get('selectDia').disabled,false);
});
test('troca rápida preserva controle bloqueado e ignora erro antigo',async()=>{
 const h=harness(),a=h.changePlan(2),b=h.changePlan(3);
 h.requests[0].reject(Error('Falha antiga'));await a;
 assert.equal(h.messages.length,0);assert.equal(h.nodes.get('iniciarExecucaoWeb').disabled,true);
 h.requests[1].resolve(plan(3));await h.flush();h.requests[2].resolve([]);await b;
 assert.equal(h.state.treino.id,3);assert.equal(h.nodes.get('selectPlano').value,'3');
 assert.equal(h.nodes.get('iniciarExecucaoWeb').disabled,false);
});
test('falha de plano restaura seletor coerente e impede iniciar sem status confirmado',async()=>{
 const h=harness(),done=h.changePlan(2);h.requests[0].reject(Error('Plano indisponível'));await done;
 assert.equal(h.nodes.get('selectPlano').value,'1');assert.equal(h.state.treino.id,1);
 assert.equal(h.nodes.get('iniciarExecucaoWeb').disabled,true);assert.equal(h.nodes.get('retomarExecucaoWeb').hidden,true);
 assert.equal(h.nodes.get('selectDia').disabled,false);assert.equal(h.messages[0],'Plano indisponível');
});
test('troca de dia limpa a execução anterior antes de permitir retomar',async()=>{
 const h=harness();h.nodes.get('selectDia').value='1';const done=h.run('alterarSelecaoTreino(false)');
 assert.equal(h.ctx.webExecPendente,null);assert.equal(h.state.treinoDia,1);
 assert.equal(h.nodes.get('iniciarExecucaoWeb').disabled,true);assert.equal(h.nodes.get('retomarExecucaoWeb').hidden,true);
 h.requests[0].resolve([{id:'exec0',plano_id:1,dia_semana:0,status:'em_andamento'}]);await done;
 assert.equal(h.ctx.webExecPendente,null);assert.equal(h.nodes.get('iniciarExecucaoWeb').disabled,false);
});
test('consulta de status anterior não desbloqueia seleção nova do mesmo plano',async()=>{
 const h=harness(),status=h.run('buscarExecucaoWeb()');const change=h.changePlan(1);
 h.requests[0].resolve([{id:'execantiga',plano_id:1,dia_semana:0,status:'em_andamento'}]);
 assert.equal(await status,false);assert.equal(h.ctx.webExecPendente,null);assert.equal(h.nodes.get('iniciarExecucaoWeb').disabled,true);
 h.requests[1].resolve(plan(1));await h.flush();h.requests[2].resolve([]);await change;
 assert.equal(h.nodes.get('iniciarExecucaoWeb').disabled,false);
});
