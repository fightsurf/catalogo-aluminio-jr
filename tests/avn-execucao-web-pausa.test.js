'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVM, fixture } = require('./helpers/avn-execucao-web-harness');
const circuito = (extra = {}) => ({tipo:'circuito',nome:'Circuito QA',voltas:1,tempo:4,descanso:0,entreVoltas:0,apos:0,exercicios:[11,12],...extra});
const tradicional = () => ({tipo:'exercicio',exercicio_id:13,series:2,repeticoes:'10',descanso_seg:2});
const eventos = h => [...h.sessions.values()][0].eventos;
const pausa = h => h.node('webPausar').onclick();

test('pausa congela etapa, avanço e bips; tempo total segue e retomada usa os mesmos milissegundos', async () => {
 const h = createVM();
 await h.run('iniciarExecucaoWeb()');await h.advance(1200);
 const sons = h.sounds.length;
 pausa(h);
 assert.equal(h.exec.pausadoRestante,2800);
 assert.equal(h.node('webPausar').textContent,'Retomar exercício');
 assert.equal(h.node('webPausar').getAttribute('aria-pressed'),'true');
 assert.equal(h.node('webFaseNome').textContent,'PAUSADO');
 for (const id of ['webAnterior','webAvancar','webPular']) assert.equal(h.node(id).disabled,true,id);
 assert.equal(h.node('webFinalizar').disabled,false);
 assert.equal(h.node('webCancelar').disabled,false);
 await h.advance(10000);
 assert.equal(h.exec.indice,0);assert.equal(h.exec.etapa,'exercicio');
 assert.equal(h.node('webTempoFase').textContent,'00:03');
 assert.equal(h.node('webTempoTotal').textContent,'00:11');
 assert.equal(h.sounds.length,sons);
 assert.equal(eventos(h).filter(e=>e.tipo==='SERIE_CONCLUIDA').length,0);
 pausa(h);
 assert.equal(h.node('webPausar').textContent,'Pausar exercício');
 assert.equal(h.node('webFaseNome').textContent,'EXERCÍCIO');
 assert.equal(h.node('webAnterior').disabled,true);
 assert.equal(h.node('webAvancar').disabled,false);
 await h.advance(2800);await h.flush();
 assert.equal(h.exec.etapa,'descanso');
 assert.equal(eventos(h).filter(e=>e.tipo==='SERIE_CONCLUIDA').length,1);
 const bipsDoExercicio=h.sounds.filter(e=>e.tipo==='bip'&&e.em<h.exec.comeco+14000);
 assert.deepEqual(bipsDoExercicio.map(e=>e.em-h.exec.comeco),[1000,12000,13000]);
});

test('pausa no descanso não avança e retomada registra somente o descanso ativo', async () => {
 const h = createVM({plan:fixture([circuito({descanso:8})])});
 await h.run('iniciarExecucaoWeb()');await h.advance(6000);
 assert.equal(h.exec.etapa,'descanso');
 pausa(h);await h.advance(20000);
 assert.equal(h.exec.pausadoRestante,6000);assert.equal(h.exec.indice,0);
 assert.equal(h.node('webEncerrarDescanso').disabled,true);
 assert.equal(eventos(h).filter(e=>e.tipo==='DESCANSO_FINALIZADO').length,0);
 pausa(h);await h.advance(6000);await h.flush();
 assert.equal(h.exec.indice,1);assert.equal(h.exec.etapa,'exercicio');
 assert.equal(eventos(h).find(e=>e.tipo==='DESCANSO_FINALIZADO').descanso_seg,8);
});

test('finalizar durante pausa do descanso exclui os segundos pausados do registro', async () => {
 const h = createVM({plan:fixture([circuito({descanso:8})])});
 await h.run('iniciarExecucaoWeb()');await h.advance(6000);
 pausa(h);await h.advance(20000);
 await h.run('webAcao(()=>webFinalizar(false))');await h.flush();
 assert.equal(eventos(h).find(e=>e.tipo==='DESCANSO_FINALIZADO').descanso_seg,2);
 assert.equal(eventos(h).filter(e=>e.tipo==='TREINO_FINALIZADO').length,1);
 assert.equal(h.exec.salvoFinal,true);
 assert.equal(h.node('webTempoTotal').textContent,'00:26');
 assert.equal(h.node('webSyncStatus').hidden,false);
 assert.match(h.node('webSyncStatus').textContent,/finalizado e salvo/);
});

test('fechar e recarregar execução manualmente pausada preserva pausa e tempo restante', async () => {
 const h = createVM();await h.run('iniciarExecucaoWeb()');await h.advance(1000);
 pausa(h);await h.advance(10000);
 const id=h.exec.id,chave=h.exec.chave;
 h.run('webFecharModal()');await h.flush();
 const salvo=JSON.parse(h.storage.get(chave));
 assert.equal(salvo.pausaManual,true);assert.equal(salvo.pausadoRestante,3000);
 const recarregado=createVM({storage:Object.fromEntries(h.storage),sessions:[...h.sessions.values()]});
 await recarregado.advance(20000);
 await recarregado.run('buscarExecucaoWeb()');await recarregado.run('retomarExecucaoWeb()');
 assert.equal(recarregado.exec.id,id);assert.equal(recarregado.exec.pausaManual,true);
 assert.equal(recarregado.exec.pausadoRestante,3000);
 await recarregado.advance(7000);
 assert.equal(recarregado.node('webTempoFase').textContent,'00:03');
 assert.equal(recarregado.exec.concluidas[0],undefined);
 pausa(recarregado);await recarregado.advance(3000);
 assert.equal(recarregado.exec.concluidas[0],1);
});

test('pagehide e BFCache não desfazem pausa manual nem substituem restante congelado', async () => {
 const h=createVM();await h.run('iniciarExecucaoWeb()');await h.advance(1000);
 pausa(h);await h.advance(6000);
 h.listeners.get('pagehide')();await h.advance(5000);
 h.listeners.get('pageshow')({persisted:true});await h.advance(5000);
 assert.equal(h.exec.pausaManual,true);assert.equal(h.exec.pausadoRestante,3000);
 assert.equal(h.node('webTempoFase').textContent,'00:03');
 assert.equal(h.node('webPausar').textContent,'Retomar exercício');
 assert.equal(h.exec.concluidas[0],undefined);
 pausa(h);await h.advance(3000);assert.equal(h.exec.concluidas[0],1);
});

test('pausar e retomar musculação mantém os inputs e impede concluir série durante pausa', async () => {
 const h=createVM({plan:fixture([tradicional(),circuito()])});
 await h.run('iniciarExecucaoWeb()');
 const valores={webRepeticoes:'14',webUnidade:'placas',webCarga:'6',webRir:'2'};
 const campos={};for (const [id,valor] of Object.entries(valores)){campos[id]=h.node(id);campos[id].value=valor;}
 pausa(h);await h.advance(5000);
 assert.equal(h.node('webConcluirSerie').disabled,true);
 h.run('webConcluirSerie()');
 assert.equal(eventos(h).filter(e=>e.tipo==='SERIE_CONCLUIDA').length,0);
 pausa(h);
 for (const [id,valor] of Object.entries(valores)){assert.equal(h.node(id),campos[id]);assert.equal(h.node(id).value,valor);}
 assert.equal(h.node('webConcluirSerie').disabled,false);
 await h.run('webAcao(webConcluirSerie)');await h.flush();
 const serie=eventos(h).find(e=>e.tipo==='SERIE_CONCLUIDA');
 assert.equal(serie.repeticoes,14);assert.equal(serie.carga_placas,6);assert.equal(serie.rir,2);
});

test('sincronização oculta status rotineiro, exibe erro recuperável e não desfaz pausa', async () => {
 const h=createVM({failures:[{matches:r=>r.url.endsWith('/eventos')}]});
 await h.run('iniciarExecucaoWeb()');await h.flush();
 assert.equal(h.node('webSyncStatus').hidden,false);
 assert.match(h.node('webSyncStatus').textContent,/aguardando envio/);
 assert.equal(h.node('webTentarSalvar').hidden,false);
 pausa(h);
 await h.node('webTentarSalvar').onclick();await h.flush();
 assert.equal(h.exec.pausaManual,true);assert.equal(h.exec.pausadoRestante,4000);
 assert.equal(h.node('webSyncStatus').hidden,true);
 assert.equal(h.node('webSyncStatus').textContent,'');
 assert.equal(h.node('webTentarSalvar').hidden,true);
 assert.equal(eventos(h).filter(e=>e.tipo==='TREINO_INICIADO').length,1);
});

test('pausa interrompe sinos já agendados e bloqueia novos sons enquanto estiver pausado', async () => {
 const h=createVM({realSound:true}),osciladores=[];
 const param=()=>({value:0,setValueAtTime(v){this.value=v;},exponentialRampToValueAtTime(){}});
 h.ctx.window.AudioContext=class {
  constructor(){this.state='running';this.destination={};}
  get currentTime(){return h.now/1000;}
  createGain(){return {gain:param(),connect(){},disconnect(){}};}
  createDynamicsCompressor(){return {threshold:param(),knee:param(),ratio:param(),attack:param(),release:param(),connect(){}};}
  createOscillator(){const osc={frequency:param(),paradas:[],connect(){},disconnect(){},start(){},stop(at){this.paradas.push(at);}};osciladores.push(osc);return osc;}
 };
 await h.run('iniciarExecucaoWeb()');
 assert.equal(osciladores.length,12);
 pausa(h);
 assert.ok(osciladores.every(osc=>osc.paradas.at(-1)===undefined));
 h.run('webSino(3);webBip()');await h.advance(10000);
 assert.equal(osciladores.length,12);
 pausa(h);await h.advance(1000);assert.equal(osciladores.length,13);
});

test('prévia segue a próxima volta e mostra foto/nome da próxima ocorrência', async () => {
 const h=createVM({plan:fixture([circuito({voltas:2,descanso:1,entreVoltas:2})])});
 h.state.exercicios=h.state.exercicios.map(ex=>({...ex,midia_url:'/qa/exercicio-'+ex.id+'.svg'}));
 await h.run('iniciarExecucaoWeb()');
 let previa=h.run('webPreviaProximo()');
 assert.match(previa,/Polichinelo QA/);assert.match(previa,/exercicio-12\.svg/);assert.match(previa,/Volta 1 de 2/);
 await h.advance(9000);
 assert.equal(h.exec.etapa,'descanso');
 previa=h.run('webPreviaProximo()');
 assert.match(previa,/Agachamento QA/);assert.match(previa,/exercicio-11\.svg/);assert.match(previa,/Volta 2 de 2/);
});

test('prévia no descanso de musculação indica próxima série do mesmo exercício', async () => {
 const h=createVM({plan:fixture([tradicional(),circuito()])});
 await h.run('iniciarExecucaoWeb()');await h.run('webAcao(webConcluirSerie)');
 const previa=h.run('webPreviaProximo()');
 assert.match(previa,/Próxima série/);assert.match(previa,/Supino QA/);assert.match(previa,/Série 2 de 2/);
 assert.doesNotMatch(previa,/Agachamento QA/);
});

test('prévia ignora ocorrência pulada e último exercício apresenta fim sem foto inválida', async () => {
 const h=createVM({plan:fixture([circuito({exercicios:[11,12,13]})])});
 await h.run('iniciarExecucaoWeb()');h.run('webTrocarIndice(1);webPular();webTrocarIndice(0)');
 const previa=h.run('webPreviaProximo()');
 assert.match(previa,/Supino QA/);assert.doesNotMatch(previa,/Polichinelo QA/);
 h.run('webTrocarIndice(2)');
 assert.match(h.run('webPreviaProximo()'),/Fim do treino/);
 assert.doesNotMatch(h.run('webPreviaProximo()'),/<img/);
});
