'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const express = require('express');
const { instalar } = require('../servidor');

async function preparar(t) {
  const dia = {
    data: '2026-12-12', plano: { nome: 'Sábado' }, exercicios: [],
    blocos: [{ tipo: 'circuito', tempo: 15, descanso: 12, voltas: 1, exercicios: [1, 2] }],
    catalogo: [{id:1, nome:'Remada', carga_unidade:'kg', carga_kg:10},
      {id:2, nome:'Puxada', carga_unidade:'placas', carga_placas:3}]
  };
  const app = express();
  const chamadas = [];
  const estado = { vinculado: true, dia, chamadas };
  app.get('/api/avn/treinos-mobile/alexa/treino-dia', (req, res) => {
    chamadas.push(req.get('Authorization'));
    res.json(dia);
  });
  const server = app.listen(0,'127.0.0.1');
  await once(server, 'listening');
  const porta = server.address().port;
  const local = 'http://127.0.0.1:' + porta;
  const id = 'amzn1.ask.skill.' + randomUUID();
  const pool = { query: async () => ({ rows: estado.vinculado ? [{id:2,usuario_id:4,versao:'v1'}] : [] }) };
  const { skill, faixas } = instalar(app, {
    pool, requireAuth: (_,res) => res.sendStatus(401),
    env: { PORT: porta, AVN_ALEXA_ORIGEM:'https://teste.invalid', AVN_ALEXA_SKILL_ID:id,
      AVN_ALEXA_SEGREDO:randomUUID() }
  });
  t.after(() => { faixas.encerrar(); server.close(); server.closeAllConnections(); });
  const application = {applicationId:id}, user = {userId:'teste'};
  const device = { deviceId:'eco', supportedInterfaces:{AudioPlayer:{}} };
  async function pedir(acao, player, attributes = {}, extras = {}) {
    const tipo = acao.endsWith('Intent') ? 'IntentRequest' : acao;
    const envelope = {
      version:'1.0',
      context: {System:{application, user, device}, AudioPlayer:player},
      request: { type:tipo, requestId:randomUUID(), locale:'pt-BR', timestamp:new Date().toISOString(), ...extras }
    };
    if (tipo === 'IntentRequest') envelope.request.intent = { name:acao, slots:{} };
    if (['LaunchRequest','IntentRequest'].includes(tipo)) {
      envelope.session = { new:!attributes.confirmar, sessionId:'teste', attributes, application, user };
    }
    const result = await skill.invoke(envelope);
    return { ...result.response, sessao:result.sessionAttributes };
  }
  return Object.assign(estado, { pedir, local, device });
}

test('vínculo prévio, assinatura do endpoint e aparelho com áudio são necessários', async t => {
  const x = await preparar(t);
  x.vinculado = false;
  const cadastro = await x.pedir('LaunchRequest');
  assert.match(cadastro.card.content, /Código \d{6}/);
  assert.equal(cadastro.directives, undefined);
  assert.equal(x.chamadas.length, 0);
  assert.equal((await fetch(x.local+'/avn-alexa/vincular')).status,401);
  const invalido = await fetch(x.local+'/avn-alexa/skill', {method:'POST',
    headers: {'Content-Type':'application/json'},body:'{}'});
  assert.ok([400,401,403].includes(invalido.status), 'HTTP ' + invalido.status);
  x.vinculado = true;
  x.device.supportedInterfaces = {};
  const resposta = await x.pedir('IniciarTreinoIntent');
  assert.match(resposta.outputSpeech.text, /Remada/);
  assert.equal(resposta.directives, undefined);
});

test('outro áudio no Echo exige confirmação explícita e recusar não envia Play ou Stop', async t => {
  const { pedir } = await preparar(t);
  const musica = {playerActivity:'PLAYING'};
  const pergunta = await pedir('IniciarTreinoIntent', musica);
  assert.match(pergunta.outputSpeech.text,/substituir o outro áudio/);
  assert.equal(pergunta.directives, undefined);
  const recusa = await pedir('AMAZON.NoIntent', musica, pergunta.sessao);
  assert.equal(recusa.directives, undefined);
  assert.equal(recusa.shouldEndSession,true);
  const anterior = await pedir('LaunchRequest', {playerActivity:'IDLE'});
  const mudou = await pedir('AMAZON.YesIntent', musica, anterior.sessao);
  assert.equal(mudou.directives, undefined);
  assert.match(mudou.outputSpeech.text,/substituir/);
  const sim = await pedir('AMAZON.YesIntent', musica, mudou.sessao);
  assert.equal(sim.directives?.[0].type,'AudioPlayer.Play',sim.outputSpeech?.text);
  for (const intent of ['AMAZON.ResumeIntent','AMAZON.NextIntent','AMAZON.PauseIntent']) {
    assert.equal((await pedir(intent, musica)).directives,undefined);
  }
});

test('consulta antes da execução, voz local real, MP3, pausa, retomada e próximo exercício', async t => {
  const x = await preparar(t);
  const { pedir, chamadas } = x;
  const plano = await pedir('LaunchRequest');
  assert.equal(chamadas.length,1);
  assert.match(chamadas[0],/^Bearer [\w-]{43}$/);
  assert.match(plano.outputSpeech.text,/Primeiro exercício, Remada/);
  assert.equal(plano.directives,undefined);
  x.dia.catalogo[0].nome = 'Remada baixa';
  const mudanca = await pedir('AMAZON.YesIntent',undefined,plano.sessao);
  assert.match(mudanca.outputSpeech.text,/Remada baixa/);
  assert.equal(mudanca.directives,undefined);
  const inicio = await pedir('AMAZON.YesIntent',undefined,mudanca.sessao);
  assert.equal(chamadas.length,3);
  const play = inicio.directives?.[0];
  assert.equal(play?.type,'AudioPlayer.Play',inicio.outputSpeech?.text);
  const { token, url, offsetInMilliseconds } = play.audioItem.stream;
  assert.equal(offsetInMilliseconds,0);
  assert.match(url,/^https:\/\/teste\.invalid\/avn-alexa\/audio\/[\w-]{32}\.mp3$/);
  assert.ok(!JSON.stringify(inicio).includes(chamadas[0].slice(7)));
  const arquivo = x.local + new URL(url).pathname;
  const trecho = await fetch(arquivo, { headers:{Range:'bytes=0-1023'} });
  assert.equal(trecho.status,206);
  assert.equal((await trecho.arrayBuffer()).byteLength,1024);
  const resposta = await fetch(arquivo);
  assert.match(resposta.headers.get('content-type'),/audio\/mpeg/);
  const mp3 = Buffer.from(await resposta.arrayBuffer());
  const pcm = spawnSync('ffmpeg',['-v','error','-i','pipe:0','-ac','1','-ar','16000','-f','s16le','pipe:1'],
    {input:mp3,maxBuffer:4000000});
  assert.equal(pcm.status,0);
  assert.ok(Math.abs(pcm.stdout.length / 32000 - 77) < 0.2);
  assert.ok(pcm.stdout.subarray(0,32000).some(v => v > 20));
  const player = {token,playerActivity:'PLAYING',offsetInMilliseconds:35000};
  const pausa = await pedir('AMAZON.PauseIntent',player);
  assert.equal(pausa.directives[0].type,'AudioPlayer.Stop');
  await pedir('AudioPlayer.PlaybackStopped',undefined,{}, {token, offsetInMilliseconds:35500});
  const retomar = await pedir('AMAZON.ResumeIntent', {token,playerActivity:'STOPPED'});
  const retomada = retomar.directives[0].audioItem.stream;
  assert.equal(retomada.offsetInMilliseconds,35500);
  assert.notEqual(retomada.token,token);
  await pedir('AudioPlayer.PlaybackFinished',undefined,{}, {token});
  const pular = await pedir('AMAZON.NextIntent',{...player,token:retomada.token});
  assert.match(pular.outputSpeech.text,/Puxada\. 3 placas/);
  assert.equal(pular.directives[0].audioItem.stream.offsetInMilliseconds,57000);
  x.vinculado = false;
  assert.equal((await fetch(arquivo)).status,404);
});

test('áudio pausado ou em carregamento também fica protegido ao cancelar ou recusar', async t => {
  const { pedir } = await preparar(t);
  for (const playerActivity of ['PAUSED','BUFFER_UNDERRUN','PLAYING']) {
    const player = {playerActivity};
    const consulta = await pedir('LaunchRequest',player);
    assert.match(consulta.outputSpeech.text,/substituir/);
    assert.equal(consulta.directives,undefined);
    for (const acao of ['AMAZON.NoIntent','AMAZON.CancelIntent','AMAZON.StopIntent']) {
      const desistir = await pedir(acao,player,consulta.sessao);
      assert.equal(desistir.directives,undefined);
      assert.equal(desistir.shouldEndSession,true);
    }
  }
});

test('botões sem sessão, voltar, repetir e encerrar invalidam apenas a faixa do treino', async t => {
  const { pedir, local } = await preparar(t);
  const inicio = await pedir('IniciarTreinoIntent',{playerActivity:'IDLE'});
  const stream = r => r.directives[0].audioItem.stream;
  const player = (r,ms) => ({token:stream(r).token,offsetInMilliseconds:ms,playerActivity:'PLAYING'});
  const botao = await pedir('PlaybackController.NextCommandIssued',player(inicio,32000));
  assert.equal(stream(botao).offsetInMilliseconds,45000);
  assert.equal(botao.outputSpeech,undefined);
  const repetir = await pedir('AMAZON.RepeatIntent',player(botao,61000));
  assert.equal(stream(repetir).offsetInMilliseconds,57000);
  const voltar = await pedir('AMAZON.PreviousIntent',player(repetir,64000));
  assert.equal(stream(voltar).offsetInMilliseconds,30000);
  const zerar = await pedir('AMAZON.StartOverIntent',player(voltar,34000));
  assert.equal(stream(zerar).offsetInMilliseconds,0);
  const arquivo = local + new URL(stream(zerar).url).pathname;
  const fim = await pedir('AMAZON.StopIntent',player(zerar,29000));
  assert.equal(fim.directives[0].type,'AudioPlayer.Stop');
  assert.equal((await fetch(arquivo,{method:'HEAD'})).status,404);
  assert.equal((await pedir('AMAZON.ResumeIntent',player(zerar,29000))).directives,undefined);
});

test('fim do guia e falha de reprodução liberam o MP3 e impedem retomada indevida', async t => {
  const { pedir, local } = await preparar(t);
  for (const tipo of ['AudioPlayer.PlaybackFinished','AudioPlayer.PlaybackFailed']) {
    const inicio = await pedir('IniciarTreinoIntent',{playerActivity:'IDLE'});
    const {token,url} = inicio.directives[0].audioItem.stream;
    const endereco = local + new URL(url).pathname;
    assert.equal((await fetch(endereco,{method:'HEAD'})).status,200);
    const evento = await pedir(tipo,undefined,{}, {token,offsetInMilliseconds:77000});
    assert.equal(evento.directives,undefined);
    assert.equal((await fetch(endereco,{method:'HEAD'})).status,404);
    assert.equal((await pedir('AMAZON.ResumeIntent',{token,playerActivity:'FINISHED'})).directives,undefined);
  }
});
