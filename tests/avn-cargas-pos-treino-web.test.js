'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createVM, fixture } = require('./helpers/avn-execucao-web-harness');
const plain = x => JSON.parse(JSON.stringify(x));
const circuito = (extra={}) => ({tipo:'circuito',nome:'Circuito',voltas:2,tempo:1,descanso:0,entreVoltas:0,apos:0,exercicios:[11,12],...extra});

function cargasAPI(h, options={}) {
 const fetchOriginal=h.ctx.fetchJSON, requests=[];
 let saves=0;
 h.ctx.fetchJSON=async(url,init={})=>{
  if(!url.includes('/cargas'))return fetchOriginal(url,init);
  const body=init.body?JSON.parse(init.body):undefined;
  requests.push({url,body,method:init.method||'GET'});
  const id=url.match(/execucoes\/([^/]+)\/cargas/)[1],s=h.sessions.get(id);
  assert.equal(s.status,'finalizada','cargas consultadas somente depois de finalizar');
  if(init.method==='POST'){
   saves++;
   if(options.failSave&&saves===1)throw Error('Falha de rede nas cargas');
   if(options.waitSave)await options.waitSave;
   for(const c of body.cargas){const ev=s.eventos.find(e=>e.tipo==='SERIE_CONCLUIDA'&&e.posicao_exercicio===c.posicao_exercicio&&e.numero_serie===c.numero_serie);Object.assign(ev,c);}
   return {ok:true,atualizados:body.cargas.length};
  }
  if(options.failLoad&&requests.filter(r=>r.method==='GET').length===1)throw Error('Consulta indisponível');
  return {ok:true,cargas:s.eventos.filter(e=>e.tipo==='SERIE_CONCLUIDA'&&s.snapshot_itens[e.posicao_exercicio-1].circuito_tempo_seg).map(e=>({
   exercicio_id:e.exercicio_id,posicao_exercicio:e.posicao_exercicio,numero_serie:e.numero_serie,carga_unidade:'kg',carga_kg:null,carga_placas:null,origem:null,...options.defaults?.[e.posicao_exercicio],
  }))};
 };
 return requests;
}
async function concluir(h,ms=4000){await h.run('iniciarExecucaoWeb()');await h.advance(ms);await h.flush();}
function preencher(h,pos,valor,prefix='webCargas'){
 const input=h.node(prefix+'Campo'+pos+'_1');input.value=valor;input.oninput();
}

test('planilha separa circuitos, exercícios repetidos e voltas; preserva zero, placas e ausência de histórico',async()=>{
 const h=createVM({plan:fixture([circuito(),circuito({nome:'Segundo',voltas:1,exercicios:[11]})])});
 cargasAPI(h,{defaults:{1:{carga_kg:20,origem:'historico'},2:{carga_kg:0,origem:'historico'},3:{carga_unidade:'placas',carga_placas:4,origem:'historico'}}});
 await concluir(h,5000);
 assert.equal(h.node('webConclusaoTitulo').textContent,'Treino salvo no histórico');
 const grupos=h.run('webGruposCargas(webExec.editorCargas)');
 assert.equal(grupos.length,2);assert.equal(grupos[0].linhas.size,2);assert.equal(grupos[1].linhas.size,1);
 assert.deepEqual([...grupos[0].voltas],[1,2]);
 assert.equal(h.node('webCargasCampo1_1').value,'20');assert.equal(h.node('webCargasCampo2_1').value,'0');
 assert.equal(h.node('webCargasCampo3_1').value,'4');assert.equal(h.node('webCargasCampo4_1').value,'');
 assert.match(h.node('webCargas').innerHTML,/Volta 2/);assert.match(h.node('webCargas').innerHTML,/placas/);
});

test('rede lenta mantém aviso de gravação pendente e não libera carga antes de confirmação',async()=>{
 let liberar;const rede=new Promise(r=>{liberar=r;});
 const h=createVM({plan:fixture([circuito({voltas:1})]),waitForEvents:()=>rede}),requests=cargasAPI(h);
 await concluir(h,2000);
 assert.equal(h.exec.salvoFinal,false);assert.equal(h.node('webConclusaoTitulo').textContent,'Salvando treino…');
 assert.equal(requests.length,0);assert.equal(h.node('webCargas').innerHTML,'');
 liberar();await h.flush();await h.run('webSincronizar()');await h.flush();
 assert.equal(h.exec.salvoFinal,true);assert.equal(requests[0].method,'GET');
});

test('salvar cargas atualiza as mesmas ocorrências sem criar treino nem evento e aceita zero/vazio',async()=>{
 const h=createVM({plan:fixture([circuito()])}),requests=cargasAPI(h);await concluir(h);
 const session=h.sessions.get(h.exec.id),before=session.eventos.length;
 preencher(h,1,'22.5');preencher(h,2,'0');preencher(h,3,'');preencher(h,4,'17.25');
 assert.ok(h.storage.get(h.run('webChaveCargas(webExec.editorCargas)')));
 await h.node('webCargasSalvar').onclick();
 const post=requests.find(r=>r.method==='POST');
 assert.deepEqual(post.body.cargas.map(c=>c.carga_kg),[22.5,0,null,17.25]);
 assert.deepEqual(post.body.cargas.map(c=>c.posicao_exercicio),[1,2,3,4]);
 assert.equal(post.body.usuario_id,1);assert.equal(h.sessions.size,1);assert.equal(session.eventos.length,before);
 assert.equal(h.exec.editorCargas.salvas,true);assert.equal(h.storage.has(h.run('webChaveCargas(webExec.editorCargas)')),false);
});

test('falha nas cargas mantém rascunho e retry usa mesma sessão com valores editados',async()=>{
 const h=createVM({plan:fixture([circuito()])}),requests=cargasAPI(h,{failSave:true});await concluir(h);
 preencher(h,1,'37.5');await h.node('webCargasSalvar').onclick();
 assert.equal(h.exec.editorCargas.salvas,false);assert.match(h.node('webCargas').innerHTML,/Falha de rede/);
 assert.equal(h.node('webCargasCampo1_1').value,'37.5');
 const id=h.exec.id,editor=h.exec;
 await h.run(`webAbrirCargasHistorico('${id}',1)`);
 assert.equal(h.exec,editor,'editor do histórico não substitui execução atual');
 assert.equal(h.node('historicoCargasCampo1_1').value,'37.5');
 await h.node('historicoCargasSalvar').onclick();
 const posts=requests.filter(r=>r.method==='POST');assert.equal(posts.length,2);
 assert.deepEqual(posts[0].body,posts[1].body);assert.equal(h.sessions.size,1);
});

test('duplo clique e cargas inválidas não geram gravações duplicadas',async()=>{
 let liberar;const espera=new Promise(r=>{liberar=r;});
 const h=createVM({plan:fixture([circuito()])}),requests=cargasAPI(h,{waitSave:espera});await concluir(h);
 preencher(h,1,'-1');await h.node('webCargasSalvar').onclick();assert.equal(requests.filter(r=>r.method==='POST').length,0);
 preencher(h,1,'10');const primeira=h.node('webCargasSalvar').onclick();await h.flush();
 const segunda=h.node('webCargasSalvar').onclick();await segunda;
 assert.equal(requests.filter(r=>r.method==='POST').length,1);liberar();await primeira;
});

test('finalização parcial oferece apenas exercícios concluídos e consulta pode ser repetida',async()=>{
 const h=createVM({plan:fixture([circuito()])}),requests=cargasAPI(h,{failLoad:true});
 await h.run('iniciarExecucaoWeb()');await h.advance(1000);await h.run('webAcao(()=>webFinalizar(false))');await h.flush();
 assert.match(h.node('webCargas').innerHTML,/Consulta indisponível/);
 await h.node('webCargasTentar').onclick();
 assert.equal(h.exec.editorCargas.cargas.length,1);assert.equal(h.exec.editorCargas.cargas[0].posicao_exercicio,1);
 assert.equal(requests.filter(r=>r.method==='POST').length,0);
});

test('histórico mistura sessões e execuções por data sem indicar lista vazia quando há circuito',async()=>{
 const h=createVM();const source=fs.readFileSync(path.join(__dirname,'../public/js/avn-treinos.js'),'utf8');
 h.run(source.slice(source.indexOf('async function renderHistorico(){'),source.indexOf('async function salvarSessao(){')));
 h.node('historico');
 h.ctx.fetchJSON=async url=>url.startsWith('/sessoes?')?[{id:8,plano_nome:'Musculação anterior',dia_semana:0,realizado_em:'2026-11-29T10:00:00Z',total_exercicios:5}]:[{id:'circuito-ontem',plano_nome:'Circuito de ontem',dia_semana:0,iniciada_em:'2026-11-30T08:22:00Z',series_concluidas:42,status:'finalizada'}];
 await h.run('renderHistorico()');const html=h.node('historico').innerHTML;
 assert.ok(html.indexOf('Circuito de ontem')<html.indexOf('Musculação anterior'));
 assert.match(html,/42 etapas concluídas/);assert.match(html,/data-historico-cargas="circuito-ontem"/);assert.doesNotMatch(html,/Nenhum treino registrado/);
});

test('falha em uma origem do histórico preserva os registros da outra e mostra o erro',async()=>{
 const h=createVM();const source=fs.readFileSync(path.join(__dirname,'../public/js/avn-treinos.js'),'utf8');
 h.run(source.slice(source.indexOf('async function renderHistorico(){'),source.indexOf('async function salvarSessao(){')));h.node('historico');
 h.ctx.fetchJSON=async url=>{if(url.startsWith('/sessoes?'))throw Error('Falha temporária');return [{id:'execucao',plano_nome:'Circuito salvo',dia_semana:0,iniciada_em:'2026-11-30T08:22:00Z',series_concluidas:42,status:'finalizada'}];};
 await h.run('renderHistorico()');const html=h.node('historico').innerHTML;
 assert.match(html,/Circuito salvo/);assert.match(html,/Falha temporária/);assert.doesNotMatch(html,/Nenhum treino registrado/);
});

test('musculação tradicional mantém conclusão simples, sem abrir formulário de circuito',async()=>{
 const h=createVM({plan:fixture([{tipo:'exercicio',exercicio_id:13,series:1,repeticoes:'10',descanso_seg:0}])});
 const requests=cargasAPI(h);await h.run('iniciarExecucaoWeb()');await h.run('webAcao(webConcluirSerie)');
 await h.run('webAcao(()=>webFinalizar(false))');await h.flush();
 assert.equal(h.exec.salvoFinal,true);assert.equal(requests.length,0);assert.equal(h.node('webCargas').innerHTML,'');
 assert.equal(h.node('webConclusaoStatus').textContent,'Você pode consultar os exercícios e as cargas no histórico.');
});

function mudarUnidade(h,bloco,posicao,unidade,prefix='webCargas'){
 const select=h.node(prefix+'Unidade'+bloco+'_'+posicao);select.value=unidade;select.onchange();
}

test('seletor muda todas as voltas apenas da linha escolhida, sem converter kg em placas',async()=>{
 const h=createVM({plan:fixture([circuito(),circuito({nome:'Outro circuito',voltas:1,exercicios:[11]})])});
 const requests=cargasAPI(h,{defaults:{1:{carga_kg:20},2:{carga_kg:0},3:{carga_kg:25},4:{carga_kg:15},5:{carga_kg:30}}});
 await concluir(h,5000);
 assert.equal(h.node('webCargasUnidade0_0').value,'kg');
 mudarUnidade(h,0,0,'placas');
 assert.equal(h.node('webCargasUnidade0_0').value,'placas');
 assert.equal(h.node('webCargasCampo1_1').value,'');assert.equal(h.node('webCargasCampo3_1').value,'');
 assert.equal(h.node('webCargasCampo1_1').getAttribute('step'),'1');
 assert.equal(h.node('webCargasCampo1_1').getAttribute('inputmode'),'numeric');
 assert.match(h.node('webCargasCampo1_1').getAttribute('aria-label'),/placas/);
 assert.equal(h.node('webCargasCampo2_1').value,'0');assert.equal(h.node('webCargasCampo4_1').value,'15');
 assert.equal(h.node('webCargasCampo5_1').value,'30');assert.equal(h.node('webCargasUnidade1_0').value,'kg');
 preencher(h,1,'6');preencher(h,3,'7');
 mudarUnidade(h,0,0,'kg');
 assert.equal(h.node('webCargasCampo1_1').value,'20');assert.equal(h.node('webCargasCampo3_1').value,'25');
 assert.equal(h.node('webCargasCampo1_1').getAttribute('step'),'any');
 mudarUnidade(h,0,0,'placas');
 assert.equal(h.node('webCargasCampo1_1').value,'6');assert.equal(h.node('webCargasCampo3_1').value,'7');
 await h.node('webCargasSalvar').onclick();
 const post=requests.find(r=>r.method==='POST');
 assert.deepEqual(post.body.cargas.filter(x=>[1,3].includes(x.posicao_exercicio)).map(x=>[x.carga_unidade,x.carga_kg,x.carga_placas]),[['placas',null,6],['placas',null,7]]);
 assert.deepEqual(post.body.cargas.filter(x=>[2,4,5].includes(x.posicao_exercicio)).map(x=>x.carga_unidade),['kg','kg','kg']);
 assert.equal(h.sessions.size,1);
});

test('rascunho restaura seletor e valores separados por unidade no editor do histórico',async()=>{
 const h=createVM({plan:fixture([circuito()])});cargasAPI(h,{defaults:{1:{carga_kg:22.5},3:{carga_kg:27.5}}});await concluir(h);
 mudarUnidade(h,0,0,'placas');preencher(h,1,'0');preencher(h,3,'8');
 const exec=h.exec;await h.run(`webAbrirCargasHistorico('${exec.id}',1)`);
 assert.equal(h.exec,exec);assert.equal(h.node('historicoCargasUnidade0_0').value,'placas');
 assert.equal(h.node('historicoCargasCampo1_1').value,'0');assert.equal(h.node('historicoCargasCampo3_1').value,'8');
 mudarUnidade(h,0,0,'kg','historicoCargas');
 assert.equal(h.node('historicoCargasCampo1_1').value,'22.5');assert.equal(h.node('historicoCargasCampo3_1').value,'27.5');
 mudarUnidade(h,0,0,'placas','historicoCargas');
 assert.equal(h.node('historicoCargasCampo1_1').value,'0');assert.equal(h.node('historicoCargasCampo3_1').value,'8');
});

test('legado com unidades diferentes por volta conserva valores até escolha explícita',async()=>{
 const h=createVM({plan:fixture([circuito()])});
 const requests=cargasAPI(h,{defaults:{1:{carga_kg:30,origem:'atual'},3:{carga_unidade:'placas',carga_placas:5,origem:'atual'}}});
 await concluir(h);
 assert.equal(h.node('webCargasUnidade0_0').value,'mista');
 assert.match(h.node('webCargas').innerHTML,/<option value="mista" selected disabled>Unidades por volta/);
 assert.equal(h.node('webCargasCampo1_1').value,'30');assert.equal(h.node('webCargasCampo3_1').value,'5');
 mudarUnidade(h,0,0,'kg');
 assert.equal(h.node('webCargasCampo1_1').value,'30');assert.equal(h.node('webCargasCampo3_1').value,'');
 mudarUnidade(h,0,0,'placas');
 assert.equal(h.node('webCargasCampo1_1').value,'');assert.equal(h.node('webCargasCampo3_1').value,'5');
 assert.equal(requests.filter(r=>r.method==='POST').length,0);
});

test('unidade histórica placas é selecionada; validação rejeita fracionário e aceita zero e vazio',async()=>{
 const h=createVM({plan:fixture([circuito()])});
 const requests=cargasAPI(h,{defaults:{1:{carga_unidade:'placas',carga_placas:4,unidade_exercicio:'placas'},3:{carga_unidade:'placas',carga_placas:5,unidade_exercicio:'placas'}}});
 await concluir(h);assert.equal(h.node('webCargasUnidade0_0').value,'placas');
 preencher(h,1,'4.5');await h.node('webCargasSalvar').onclick();
 assert.equal(requests.filter(r=>r.method==='POST').length,0);assert.match(h.node('webCargas').innerHTML,/placas inteiras/);
 preencher(h,1,'0');preencher(h,3,'');preencher(h,2,'12.75');await h.node('webCargasSalvar').onclick();
 const post=requests.find(r=>r.method==='POST');
 assert.deepEqual(post.body.cargas.map(x=>[x.carga_unidade,x.carga_kg,x.carga_placas]),[['placas',null,0],['kg',12.75,null],['placas',null,null],['kg',null,null]]);
});
