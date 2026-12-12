'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, rm, readdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { renderizar } = require('../audio');
const { montarTreino } = require('../treino');

async function local(t) {
  const pasta = await mkdtemp(join(tmpdir(), 'avn-audio-'));
  t.after(() => rm(pasta, { recursive: true, force: true }));
  return join(pasta, 'teste.mp3');
}

function voz(ms, hz = 400) {
  const pcm = Buffer.alloc(32 * ms);
  for (let i = 0; i < pcm.length / 2; i++) {
    pcm.writeInt16LE(Math.round(12500 * Math.sin(i * 2 * Math.PI * hz / 16000)), 2 * i);
  }
  return pcm;
}

function decodificar(arquivo) {
  return execFileSync('ffmpeg', ['-loglevel', 'error', '-i', arquivo, '-ar', '16000', '-ac', '1',
    '-f', 's16le', 'pipe:1'], { maxBuffer: 4 * 1024 * 1024 });
}

// Amplitude de uma frequência na janela, após codificar e decodificar o MP3.
function amplitude(pcm, hz, inicio, ms = 50) {
  let x = 0, y = 0;
  for (let i = inicio * 16; i < (inicio + ms) * 16; i++) {
    const a = pcm.readInt16LE(i * 2);
    const fase = 2 * Math.PI * hz * i / 16000;
    x += a * Math.cos(fase);
    y += a * Math.sin(fase);
  }
  return 2 * Math.hypot(x, y) / (16 * ms);
}

test('MP3 real preserva tempo, três bipes de cada fase e sinais de início e fim', async t => {
  const arquivo = await local(t);
  const treino = montarTreino({ plano: { nome: 'Sábado' }, catalogo: [{ id: 8, nome: 'Remada' }],
    exercicios: [], blocos: [{ tipo: 'circuito', voltas: 1, exercicios: [8, 8, 8], tempo: 8, descanso: 7 }] });
  const pedidos = [];
  const relatorio = await renderizar(treino, arquivo, texto => {
    pedidos.push(texto);
    return voz(550);
  });
  assert.equal(new Set(pedidos).size, pedidos.length);
  assert.deepEqual(relatorio, { falasOmitidas: 0, falasAbreviadas: 0 });
  const dados = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_entries',
    'stream=codec_name,bit_rate,sample_rate,channels', arquivo]));
  assert.deepEqual(dados.streams, [{ codec_name: 'mp3', sample_rate: '32000', channels: 1, bit_rate: '80000' }]);
  const pcm = decodificar(arquivo);
  assert.ok(Math.abs(pcm.length / 32 - treino.duracaoMs) < 10);
  for (const s of [27, 28, 29, 35, 36, 37, 42, 43, 44]) {
    assert.ok(amplitude(pcm, 990, s * 1000 + 12) > 2400, 'bip em ' + s);
    assert.ok(amplitude(pcm, 1250, s * 1000 + 75, 32) > 700);
    assert.ok(amplitude(pcm, 990, s * 1000 - 90) < 100);
  }
  for (const ms of [30000, 30380, 30760, 38000, 38380]) {
    assert.ok(amplitude(pcm, 585, ms + 12) > 2000, 'sino em ' + ms);
  }
  assert.ok(amplitude(pcm, 585, 38772) < 800);
  assert.ok(amplitude(pcm, 400, 38100) > 6000);
});

test('janelas curtas usam aceleração sem mudar o tom, abreviação ou omissão', async t => {
  const arquivo = await local(t);
  const treino = { duracaoMs: 4000, eventos: [
    { tipo: 'fala', emMs: 0, limiteMs: 1000, texto: 'A' },
    { tipo: 'fala', emMs: 1500, limiteMs: 2200, texto: 'A', curta: 'B' },
    { tipo: 'fala', emMs: 3000, limiteMs: 3200, texto: 'A', curta: 'B' }
  ] };
  const resultado = await renderizar(treino, arquivo, texto => texto === 'A' ? voz(1100) : voz(500, 800));
  assert.deepEqual(resultado, { falasAbreviadas: 1, falasOmitidas: 1 });
  const pcm = decodificar(arquivo);
  assert.ok(amplitude(pcm, 400, 805) > 4000);
  assert.ok(amplitude(pcm, 400, 1050) < 50);
  assert.ok(amplitude(pcm, 800, 1820) > 4000);
  assert.ok(amplitude(pcm, 800, 3020) < 50);
});

test('trilha local repete, abaixa na fala e volta ao volume inicial', async t => {
  const arquivo = await local(t);
  const musica = arquivo + '.trilha.mp3';
  await renderizar({ duracaoMs: 2000, eventos: [{ tipo: 'fala', texto: 'som', emMs: 0, limiteMs: 2000 }] },
    musica, () => voz(2000, 200));
  await renderizar({ duracaoMs: 6000, eventos: [{ tipo: 'fala', texto: 'voz', emMs: 1000, limiteMs: 3000 }] },
    arquivo, () => voz(2000), { musica });
  const pcm = decodificar(arquivo);
  assert.ok(Math.abs(pcm.length / 32 - 6000) < 10);
  const fundo = amplitude(pcm, 200, 500, 200);
  assert.ok(fundo > 1000);
  assert.ok(amplitude(pcm, 200, 1650, 200) < fundo * .4);
  assert.ok(amplitude(pcm, 400, 1650, 200) > 6000);
  assert.ok(amplitude(pcm, 200, 5000, 200) > fundo * .85);
});

test('falha na voz, tempo esgotado e cancelamento não publicam arquivos incompletos', async t => {
  const arquivo = await local(t);
  const treino = { duracaoMs: 6000, eventos: [{ tipo: 'fala', texto: 'voz', emMs: 0, limiteMs: 2000 }] };
  await assert.rejects(renderizar(treino, arquivo, () => Buffer.alloc(3)), /PCM/);
  await assert.rejects(renderizar(treino, arquivo, () => new Promise(() => {}), { timeoutMs: 100 }),
    { name: 'TimeoutError' });
  const controle = new AbortController();
  const pendente = renderizar(treino, arquivo, () => {
    controle.abort();
    return voz(300);
  }, { signal: controle.signal });
  await assert.rejects(pendente, { name: 'AbortError' });
  assert.deepEqual(await readdir(join(arquivo, '..')), []);
});
