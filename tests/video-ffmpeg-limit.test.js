'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { comFfmpegUnico, memoria } = require('../src/utils/ffmpeg-memoria');

test('somente um FFmpeg roda de cada vez, entre produtores diferentes', async () => {
  const iniciados = [];
  let soltarPrimeiro;
  let simultaneos = 0;
  let pico = 0;
  const opcoes = { medir: () => ({ container_mib: null, limite_mib: null }) };
  const primeiro = comFfmpegUnico('status', async () => {
    iniciados.push('status');
    pico = Math.max(pico, ++simultaneos);
    await new Promise(resolve => { soltarPrimeiro = resolve; });
    simultaneos--;
    return 'primeiro';
  }, opcoes);
  const segundo = comFfmpegUnico('republicador', async () => {
    iniciados.push('republicador');
    pico = Math.max(pico, ++simultaneos);
    simultaneos--;
    return 'segundo';
  }, opcoes);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(iniciados, ['status']);
  soltarPrimeiro();
  assert.deepEqual(await Promise.all([primeiro, segundo]), ['primeiro', 'segundo']);
  assert.equal(pico, 1);
  assert.deepEqual(iniciados, ['status', 'republicador']);
});

test('falha não bloqueia o próximo trabalho', async () => {
  const opcoes = { medir: () => ({ container_mib: null, limite_mib: null }) };
  await assert.rejects(
    comFfmpegUnico('erro', async () => { throw new Error('falha simulada'); }, opcoes),
    /falha simulada/
  );
  assert.equal(await comFfmpegUnico('recuperado', async () => 42, opcoes), 42);
});

test('a memória do Node é medida mesmo fora do Render', () => {
  const resultado = memoria();
  assert.ok(resultado.node_rss_mib > 0);
  assert.ok(resultado.node_heap_mib >= 0);
  assert.ok(resultado.container_mib === null || resultado.container_mib >= 0);
});

test('recusa iniciar quando a RAM já está acima de 65%', async () => {
  let iniciou = false;
  await assert.rejects(comFfmpegUnico('admissao', async () => { iniciou = true; }, {
    medir: () => ({ container_mib: 340, limite_mib: 512 })
  }), { code: 'FFMPEG_MEMORY_GUARD' });
  assert.equal(iniciou, false);
});

test('encerra o filho ao atingir 75% e só então libera a fila', async () => {
  let memoriaAtual = 200;
  let sinal, resolver;
  const medir = () => ({ container_mib: memoriaAtual, limite_mib: 512 });
  const filho = { exitCode: null, signalCode: null, kill(s) { sinal = s; this.signalCode = s; } };
  const primeiro = comFfmpegUnico('pico', registrar => new Promise(resolve => {
    resolver = resolve;
    registrar(filho);
  }), { medir, intervalo: 5 });
  const falha = assert.rejects(primeiro, { code: 'FFMPEG_MEMORY_GUARD' });
  await new Promise(resolve => setImmediate(resolve));
  memoriaAtual = 400;
  let iniciouSegundo = false;
  const segundo = comFfmpegUnico('seguinte', async () => { iniciouSegundo = true; return 42; }, { medir });
  for (let n=0; n<100 && !sinal; n++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(sinal, 'SIGKILL');
  assert.equal(iniciouSegundo, false);
  memoriaAtual = 200;
  resolver('fechado');
  await falha;
  assert.equal(await segundo, 42);
});
