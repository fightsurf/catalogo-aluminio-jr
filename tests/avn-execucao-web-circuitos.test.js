'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVM, fixture, padrao } = require('./helpers/avn-execucao-web-harness');
const { validarSnapshot } = require('../src/services/avn/avn-treino-snapshot');
const circuito = (extra={}) => ({tipo:'circuito',nome:'Circuito',voltas:1,tempo:4,descanso:0,entreVoltas:0,apos:0,exercicios:[11,12],...extra});
const tradicional = (id=13) => ({tipo:'exercicio',exercicio_id:id,series:2,repeticoes:'10',descanso_seg:2});
const eventos = h => [...h.sessions.values()][0].eventos;
const plain = x => JSON.parse(JSON.stringify(x));

test('snapshot conserva ordem híbrida, voltas, imagens e três intervalos, e passa no validador real', () => {
 const h=createVM({plan:fixture([tradicional(),...padrao().blocos_montador[0].blocos])});
 const itens=plain(h.run('webItensPlano()'));
 assert.deepEqual(itens.map(x=>x.exercicio_id),[13,11,12,11,12,11]);
 assert.deepEqual(itens.map(x=>x.descanso_seg),[2,2,3,2,5,0]);
 assert.deepEqual(itens.slice(1).map(x=>x.circuito_volta),[1,1,2,2,1]);
 assert.deepEqual(itens.slice(1).map(x=>x.circuito_descanso_tipo),['exercicios','voltas','exercicios','circuitos','circuitos']);
 assert.equal(itens[5].circuito_tempo_seg,6);
 assert.ok(itens.every(x=>x.midia_url));
 const snapshot=validarSnapshot({snapshot_exercicios:itens.map(x=>x.exercicio_id),snapshot_itens:itens},true);
 assert.equal(snapshot.itens.length,6);
 assert.equal(snapshot.itens[5].circuito_tempo_seg,6);
});

test('dois circuitos completam em 34 segundos com intervalos 2/3/2/5 e final automático', async () => {
 const h=createVM();await h.run('iniciarExecucaoWeb()');await h.advance(34000);await h.flush();
 assert.equal(h.exec.etapa,'finalizado');assert.equal(h.exec.salvoFinal,true);
 const concluidas=eventos(h).filter(x=>x.tipo==='SERIE_CONCLUIDA');
 assert.deepEqual(concluidas.map(x=>x.posicao_exercicio),[1,2,3,4,5]);
 assert.deepEqual(concluidas.map(x=>Date.parse(x.ocorrido_em)-h.exec.comeco),[4000,10000,17000,23000,34000]);
 assert.deepEqual(eventos(h).filter(x=>x.tipo==='DESCANSO_INICIADO').map(x=>x.descanso_seg),[2,3,2,5]);
 assert.equal(eventos(h).filter(x=>x.tipo==='TREINO_FINALIZADO').length,1);
 assert.equal(h.sounds.filter(x=>x.tipo==='sino'&&x.batidas===2).length,5);
 assert.equal(h.sounds.filter(x=>x.tipo==='sino'&&x.batidas===3).length,5);
 await h.advance(10000);assert.equal(h.node('webTempoTotal').textContent,'00:34');
});

test('um bip por segundo em 3/2/1, sem repetir por renderização', async () => {
 const h=createVM();await h.run('iniciarExecucaoWeb()');
 await h.advance(1000);h.run('webRender();webRender();webAtualizarRelogios()');
 await h.advance(2000);
 assert.deepEqual(h.sounds.filter(x=>x.tipo==='bip').map(x=>x.em-h.exec.comeco),[1000,2000,3000]);
});

test('descansos zero entre exercícios, voltas e circuitos não recebem tempo padrão', async () => {
 const h=createVM({plan:fixture([circuito({voltas:2,exercicios:[11]}),circuito({exercicios:[12]})])});
 await h.run('iniciarExecucaoWeb()');await h.advance(12000);
 assert.equal(h.exec.etapa,'finalizado');
 assert.equal(eventos(h).filter(x=>x.tipo.startsWith('DESCANSO_')).length,0);
 assert.deepEqual(eventos(h).filter(x=>x.tipo==='SERIE_CONCLUIDA').map(x=>x.posicao_exercicio),[1,2,3]);
});

test('sinos de fim e início são agendados como 2 + 3 batidas distintas com intervalo zero', async () => {
 const h=createVM({plan:fixture([circuito()]),realSound:true}),notas=[];
 const param=()=>({value:0,setValueAtTime(v){this.value=v;},exponentialRampToValueAtTime(){}});
 h.ctx.window.AudioContext=class {
  constructor(){this.state='running';this.destination={};}
  get currentTime(){return h.now/1000;}
  createGain(){return {gain:param(),connect(){},disconnect(){}};}
  createDynamicsCompressor(){return {threshold:param(),knee:param(),ratio:param(),attack:param(),release:param(),connect(){}};}
  createOscillator(){const osc={frequency:param(),connect(){},disconnect(){},start(at){notas.push({freq:osc.frequency.value,at});},stop(){}};return osc;}
 };
 await h.run('iniciarExecucaoWeb()');await h.advance(4000);
 const batidas=notas.filter(x=>x.freq===585&&x.at>=h.now/1000).map(x=>x.at);
 assert.equal(batidas.length,5);assert.equal(new Set(batidas).size,5);
 assert.ok(batidas[2]>batidas[1]);
 assert.equal(h.exec.indice,1);assert.equal(h.exec.faseAte-h.now,4000);
});

test('descanso tradicional retorna à série seguinte do mesmo exercício', async () => {
 const h=createVM({plan:fixture([tradicional(),circuito({exercicios:[11]})])});
 await h.run('iniciarExecucaoWeb()');await h.run('webAcao(webConcluirSerie)');
 assert.equal(h.exec.etapa,'descanso');assert.equal(h.exec.indice,0);
 await h.advance(2000);assert.equal(h.exec.etapa,'serie');assert.equal(h.exec.indice,0);
 assert.equal(h.exec.concluidas[0],1);
 await h.run('webAcao(webConcluirSerie)');assert.equal(h.exec.etapa,'proximo');
 await h.run('webMover(1)');assert.equal(h.exec.etapa,'exercicio');assert.equal(h.exec.indice,1);
 await h.advance(4000);assert.equal(h.exec.etapa,'finalizado');
});

test('Anterior nunca circula ao final e continua desabilitado após ações', async () => {
 const h=createVM();await h.run('iniciarExecucaoWeb()');
 assert.equal(h.node('webAnterior').disabled,true);
 await h.run('webMover(-1)');assert.equal(h.exec.indice,0);assert.equal(h.node('webAnterior').disabled,true);
 await h.run('webMover(1)');assert.equal(h.exec.indice,1);assert.equal(h.node('webAnterior').disabled,false);
 await h.run('webMover(-1)');assert.equal(h.exec.indice,0);assert.equal(h.node('webAnterior').disabled,true);
});

test('rede lenta não segura relógios nem duplica conclusões', async () => {
 let liberar;const rede=new Promise(resolve=>{liberar=resolve;});
 const h=createVM({plan:fixture([circuito()]),waitForEvents:()=>rede});
 await h.run('iniciarExecucaoWeb()');await h.advance(8000);
 assert.equal(h.exec.etapa,'finalizado');assert.equal(h.exec.concluidas[0],1);assert.equal(h.exec.concluidas[1],1);
 assert.equal(h.exec.filaEventos.filter(x=>x.tipo==='SERIE_CONCLUIDA').length,2);
 liberar();await h.flush();await h.run('webSincronizar()');
 assert.equal(eventos(h).filter(x=>x.tipo==='SERIE_CONCLUIDA').length,2);
 assert.equal(h.exec.salvoFinal,true);
});

test('resposta perdida depois de gravar evento reenvia o mesmo UUID', async () => {
 const h=createVM({failures:[{afterSave:true,matches:r=>r.url.endsWith('/eventos')&&r.body.eventos.some(x=>x.tipo==='SERIE_CONCLUIDA')}]});
 await h.run('iniciarExecucaoWeb()');await h.advance(4000);await h.flush();
 await h.run('webSincronizar()');await h.flush();
 const enviados=h.requests.filter(x=>x.url.endsWith('/eventos')).flatMap(x=>x.body.eventos).filter(x=>x.tipo==='SERIE_CONCLUIDA');
 assert.ok(enviados.length>=2);assert.equal(new Set(enviados.map(x=>x.id)).size,1);
 assert.equal(eventos(h).filter(x=>x.tipo==='SERIE_CONCLUIDA').length,1);
 assert.equal(h.exec.indice,0);assert.equal(h.exec.etapa,'descanso');
});

test('resposta perdida na criação reutiliza UUID também após recarregar página', async () => {
 const h=createVM({failures:[{afterSave:true,matches:r=>r.url==='/mobile/web/execucoes'}]});
 await assert.rejects(h.run('iniciarExecucaoWeb()'),/perdida/);assert.equal(h.sessions.size,1);
 const segunda=createVM({storage:Object.fromEntries(h.storage),sessions:[...h.sessions.values()]});
 await segunda.run('iniciarExecucaoWeb()');assert.equal(segunda.sessions.size,1);
 assert.equal(segunda.exec.id,[...h.sessions.keys()][0]);
});

test('fechar/retomar mantém segundos restantes e snapshot da ocorrência apesar de plano alterado', async () => {
 const h=createVM();await h.run('iniciarExecucaoWeb()');h.run('webTrocarIndice(4)');await h.advance(1000);
 const id=h.exec.id;h.run('webFecharModal()');await h.flush();await h.advance(10000);
 h.state.treino=fixture([circuito({tempo:99,exercicios:[11]})]);
 await h.run('buscarExecucaoWeb();');await h.run('retomarExecucaoWeb()');
 assert.equal(h.exec.id,id);assert.equal(h.exec.indice,4);assert.equal(h.exec.itens[4].circuito_tempo_seg,6);
 assert.equal(h.exec.itens[4].circuito_volta,1);assert.equal(h.exec.faseAte-h.now,5000);
});

test('sessão antiga sem snapshot recupera ocorrências repetidas por ordem', () => {
 const h=createVM();h.ctx.snapshot={snapshot_exercicios:[11,12,11,12,11]};
 const itens=plain(h.run('webItensRetomada(snapshot,null)'));
 assert.deepEqual(itens.map(x=>x.circuito_volta),[1,1,2,2,1]);
 assert.deepEqual(itens.map(x=>x.circuito_tempo_seg),[4,4,4,4,6]);
});

test('pagehide/pageshow BFCache pausa e retoma contagem em vez de congelar modal', async () => {
 const h=createVM();await h.run('iniciarExecucaoWeb()');await h.advance(1000);
 h.listeners.get('pagehide')();await h.advance(10000);assert.equal(h.exec.concluidas[0],undefined);
 h.listeners.get('pageshow')({persisted:true});assert.equal(h.exec.faseAte-h.now,3000);
 await h.advance(3000);assert.equal(h.exec.concluidas[0],1);assert.equal(h.exec.etapa,'descanso');
});

test('envio antigo não sobrescreve cache da execução que acabou de ser retomada', async () => {
 const h=createVM();await h.run('iniciarExecucaoWeb()');h.ctx.antiga=h.exec;
 h.run('webFecharModal()');await h.flush();await h.run('retomarExecucaoWeb()');h.run('webTrocarIndice(4)');
 const antes=h.storage.get(h.exec.chave);h.run('webSalvarPosicao(antiga)');
 assert.equal(h.storage.get(h.exec.chave),antes);
});

test('prévia apresenta circuitos e musculação na ordem do plano com todos os tempos', () => {
 const h=createVM({plan:fixture([circuito({nome:'Circuito inicial',descanso:7,entreVoltas:13,apos:19}),tradicional(),circuito({nome:'Circuito final',exercicios:[11]})])});
 h.node('treinoItens');h.node('salvarSessao');h.loadPreview();h.run('renderTreinoItens()');
 const html=h.node('treinoItens').innerHTML;
 assert.ok(html.indexOf('Circuito inicial')<html.indexOf('data-realizado="0"'));
 assert.ok(html.indexOf('data-realizado="0"')<html.indexOf('Circuito final'));
 for(const trecho of ['Entre exercícios','Entre voltas','Entre circuitos','7 s','13 s','19 s','Agachamento QA','Polichinelo QA'])assert.ok(html.includes(trecho),trecho);
 assert.equal(h.node('iniciarExecucaoWeb').disabled,false);
});

test('limite de 5000 ocorrências é explícito e nunca trunca plano', () => {
 const h=createVM({plan:fixture([circuito({voltas:999,exercicios:[11,12,13,11,12,13]})])});
 assert.throws(()=>h.run('webItensPlano()'),/5.000/);
});
