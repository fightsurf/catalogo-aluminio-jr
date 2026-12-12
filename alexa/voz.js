'use strict';

// Síntese local por padrão. A fala nunca é interpretada como SSML.
async function iniciarLocal() {
  const { default: criar } = await import('@echogarden/espeak-ng-emscripten');
  const motor = await criar();
  const voz = new motor.eSpeakNGWorker();
  if (voz.set_voice('pt-br', '') !== 0) throw Error('Voz brasileira indisponível.');
  voz.set_rate(168);
  const passo = voz.get_samplerate() / 16000;
  return texto => {
    const partes = [];
    voz.synthesize(texto.replace(/[<>\[\]]/g, ' '), dados => { if (dados.length) partes.push(dados); });
    const pc = new Int16Array(partes.reduce((n, x) => n + x.length, 0));
    let pos = 0;
    for (const p of partes) { pc.set(p, pos); pos += p.length; }
    // Reamostragem da voz mono para a frequência do guia.
    const pcm = Buffer.alloc(Math.floor(pc.length / passo) * 2);
    for (let i = 0; i < pcm.length / 2; i++) {
      const k = i * passo, j = Math.floor(k);
      const v = pc[j] + (k - j) * ((pc[j + 1] ?? pc[j]) - pc[j]);
      pcm.writeInt16LE(Math.round(v), i * 2);
    }
    return pcm;
  };
}

function criarVoz(modo = 'local') {
  if (modo === 'local') {
    let motor;
    return async (texto, sinal) => {
      const voz = await (motor ??= iniciarLocal());
      sinal?.throwIfAborted();
      return voz(texto);
    };
  }
  if (modo !== 'polly') throw Error('AVN_ALEXA_VOZ deve ser local ou polly.');
  const { PollyClient, SynthesizeSpeechCommand } = require('@aws-sdk/client-polly');
  const cliente = new PollyClient({ region: process.env.AWS_REGION || 'us-east-1', maxAttempts: 2 });
  return async (texto, sinal) => {
    const comando = new SynthesizeSpeechCommand({
      VoiceId: 'Camila', LanguageCode: 'pt-BR', Text: texto, TextType: 'text',
      SampleRate: '16000', OutputFormat: 'pcm', Engine: 'standard'
    });
    const { AudioStream } = await cliente.send(comando, { abortSignal: sinal });
    return Buffer.from(await AudioStream.transformToByteArray());
  };
}
module.exports = { criarVoz };
