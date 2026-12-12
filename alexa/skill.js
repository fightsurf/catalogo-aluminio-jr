'use strict';

const Alexa = require('ask-sdk-core');
const { montarTreino } = require('./treino');

const dizer = (text, pergunta = false) => ({
  outputSpeech: { type: 'PlainText', text },
  shouldEndSession: !pergunta,
  ...(pergunta ? {reprompt: {outputSpeech: {type:'PlainText',text:'Diga iniciar treino ou cancelar.'}}} : {})
});
const controle = {
  'PlaybackController.PlayCommandIssued': 'AMAZON.ResumeIntent',
  'PlaybackController.PauseCommandIssued': 'AMAZON.PauseIntent',
  'PlaybackController.NextCommandIssued': 'AMAZON.NextIntent',
  'PlaybackController.PreviousCommandIssued': 'AMAZON.PreviousIntent'
};
const posicao = (ms, f) => Number.isSafeInteger(ms) && ms >= 0 && ms < f.treino.duracaoMs ? ms : f.offset;

function criarSkill({ id, origem, vinculo, faixas, consultar, esperaMs = 5200 }) {
  async function atender({ requestEnvelope: envelope, attributesManager: atributos }) {
    const { request: req, context: ctx } = envelope;
    const tipo = req.type, botao = !!controle[tipo];
    const intencao = botao ? controle[tipo] : req.intent?.name;
    const resposta = (...args) => botao ? {} : dizer(...args);
    const podeTocar = ctx.System.device?.supportedInterfaces?.AudioPlayer != null;
    if (tipo === 'SessionEndedRequest' || tipo === 'System.ExceptionEncountered') return {};
    const token = vinculo.chave(ctx.System);
    const atual = faixas.obter(token);
    if (tipo.startsWith('AudioPlayer.')) {
      if (!atual?.stream || req.token !== atual.stream) return {};
      if (tipo === 'AudioPlayer.PlaybackFinished' || tipo === 'AudioPlayer.PlaybackFailed') faixas.remover(atual);
      if (tipo === 'AudioPlayer.PlaybackStopped' || tipo === 'AudioPlayer.PlaybackStarted')
        atual.offset = posicao(req.offsetInMilliseconds, atual);
      return {};
    }
    if (tipo !== 'IntentRequest' && tipo !== 'LaunchRequest' && !botao) return {};
    if (intencao === 'AMAZON.HelpIntent' || intencao === 'AMAZON.FallbackIntent')
      return dizer('Diga treino de hoje ou iniciar treino. Durante o circuito, diga Alexa, pausar, continuar, próximo ou anterior.', true);
    const player = ctx.AudioPlayer;
    const nosso = atual?.stream && atual.stream === player?.token;
    const outroAudio = !nosso && ['PLAYING','BUFFER_UNDERRUN','PAUSED'].includes(player?.playerActivity);
    if (['AMAZON.PauseIntent','AMAZON.CancelIntent','AMAZON.StopIntent','AMAZON.NoIntent'].includes(intencao)) {
      if (intencao === 'AMAZON.NoIntent') return dizer('Tudo bem.');
      if (nosso) atual.offset = posicao(player.offsetInMilliseconds, atual);
      if (intencao !== 'AMAZON.PauseIntent') faixas.remover(atual);
      if (!nosso) return resposta('Tudo bem.');
      return { directives: [{type:'AudioPlayer.Stop'}], ...(!botao && {shouldEndSession:true}) };
    }

    const dono = await vinculo.verificar(token);
    if (!dono) {
      faixas.remover(atual);
      if (botao) return {};
      const codigo = vinculo.codigo(token);
      return { ...dizer('Vincule este Echo na página da Alexa no AVN. Seu código vale cinco minutos. ' +
          codigo.split('').join(', ') + '.'),
        card: { type:'Simple', title:'Vincular Treino AVN', content: origem + '/avn-alexa/vincular\nCódigo ' + codigo + ' · válido por 5 minutos.' } };
    }
    if (atual && atual.dono !== dono) faixas.remover(atual);
    function tocar(f, offset, texto) {
      const stream = faixas.iniciar(f, offset);
      stream.url = origem + stream.url;
      return { ...(!botao && (texto ? dizer(texto) : {shouldEndSession:true})),
        directives:[{type:'AudioPlayer.Play', playBehavior:'REPLACE_ALL', audioItem:{ stream }}] };
    }

    const consulta = tipo === 'LaunchRequest' || intencao === 'ConsultarTreinoIntent';
    const inicio = intencao === 'IniciarTreinoIntent' || intencao === 'AMAZON.YesIntent';
    if (consulta || inicio) {
      const ate = Date.now() + esperaMs;
      const dados = await consultar(token);
      const treino = montarTreino(dados);
      if (treino.status === 'sem_plano') return dizer('Você ainda não tem um plano ativo no AVN.');
      if (treino.status === 'sem_treino') return dizer('Hoje não há exercícios no seu plano do AVN.');
      if (treino.status === 'sem_tempo') return dizer('O treino começa com ' + treino.primeiro +
        '. Há séries sem tempo definido. Ainda não consigo conduzir esse treino inteiro por voz.');
      if (!podeTocar) return dizer('O primeiro exercício é ' + treino.primeiro + '. Use um Echo com reprodução de áudio para iniciar.');
      if (consulta && atual?.stream && atual.dono === dono) {
        return dizer('Hoje o primeiro exercício é ' + treino.primeiro + '. Você já tem um treino em andamento. Diga continuar para retomar.');
      }
      // A consulta precede a preparação. Um “sim” também verifica alterações de última hora.
      const f = faixas.preparar(token, dono, dados.data, treino);
      const anterior = envelope.session?.attributes;
      const sim = intencao === 'AMAZON.YesIntent' && anterior?.confirmar === f.chave;
      // A Alexa não identifica o serviço que toca por fora da skill.
      // Só substituir esse som depois de um "sim" informado para o mesmo plano.
      if (consulta || (intencao === 'AMAZON.YesIntent' && !sim) ||
          (outroAudio && !(sim && anterior.avisou))) {
        atributos.setSessionAttributes({ confirmar: f.chave, avisou: outroAudio });
        const n = dados.blocos.length;
        const aviso = outroAudio ? ' O treino vai substituir o outro áudio deste Echo.' : '';
        return dizer('Hoje você tem ' + n + (n === 1 ? ' circuito.' : ' circuitos.') +
          ' Primeiro exercício, ' + treino.primeiro + '.' + aviso + ' Quer começar?', true);
      }
      if (!f.pronto) {
        let timer;
        try { await Promise.race([f.preparo, new Promise(r => { timer = setTimeout(r, Math.max(0, ate - Date.now())); })]); }
        finally { clearTimeout(timer); }
      }
      if (f.erro) return dizer('Não consegui preparar o áudio do treino. Tente de novo.');
      if (!f.pronto) {
        atributos.setSessionAttributes({ confirmar: f.chave, avisou: outroAudio });
        return dizer('Ainda estou preparando os avisos. Daqui a alguns segundos, diga sim para começar.', true);
      }
      if (await vinculo.verificar(token) !== dono) { faixas.remover(f); return dizer('O vínculo com o AVN mudou. Abra a skill novamente.'); }
      if (f.relatorio.falasOmitidas) return dizer('Há avisos que não cabem nos tempos deste circuito. Revise os intervalos no AVN.');
      return tocar(f, 0);
    }

    if (outroAudio) return resposta('Há outro áudio neste Echo. Diga abrir treino A V N para escolher se quer iniciar.');
    if (!atual?.stream || atual.dono !== dono || !podeTocar || (player?.token && !nosso))
      return resposta('Não encontrei um treino para retomar.');
    const offset = nosso ? posicao(player.offsetInMilliseconds, atual) : atual.offset;
    if (intencao === 'AMAZON.ResumeIntent') return tocar(atual, offset);
    if (intencao === 'AMAZON.StartOverIntent') return tocar(atual, 0);
    const etapas = atual.treino.etapas;
    const i = etapas.findLastIndex(e => e.inicioMs <= offset);
    let destino;
    if (intencao === 'AMAZON.NextIntent') destino = i + 1;
    else if (intencao === 'AMAZON.PreviousIntent') destino = Math.max(0, i - 1);
    else if (intencao === 'AMAZON.RepeatIntent') destino = Math.max(0, i);
    else return resposta('Diga iniciar treino para começar.',true);
    const etapa = etapas[destino];
    if (!etapa) return resposta('Este é o último exercício.');
    const fala = [etapa.nome, etapa.carga, etapa.repeticoes].filter(Boolean).join('. ') + '.';
    return tocar(atual, botao ? etapa.avisoMs : etapa.inicioMs, fala);
  }

  return Alexa.SkillBuilders.custom().withSkillId(id).addRequestHandlers({
    canHandle: () => true,
    async handle(input) {
      const tipo = input.requestEnvelope.request.type;
      const falha = () => ['IntentRequest','LaunchRequest'].includes(tipo)
        ? dizer('Não consegui carregar seu treino agora. Tente novamente em instantes.') : {};
      let timer;
      try {
        return await Promise.race([atender(input),new Promise(resolve => {
          timer = setTimeout(() => resolve(falha()), 6400);
        })]);
      } catch { return falha(); }
      finally { clearTimeout(timer); }
    }
  }).create();
}
module.exports = { criarSkill };
