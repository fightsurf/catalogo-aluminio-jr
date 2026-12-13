'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { comFfmpegUnico, memoria } = require('../src/utils/ffmpeg-memoria');

test('somente um FFmpeg roda de cada vez, entre produtores diferentes', async () => {
  const iniciados = [];
  let soltarPrimeiro;
  let simultaneos = 0;
  let pico = 0;
  const primeiro = comFfmpegUnico('status', async () => {
    iniciados.push('status');
    pico = Math.max(pico, ++simultaneos);
    await new Promise(resolve => { soltarPrimeiro = resolve; });
    simultaneos--;
    return 'primeiro';
  });
  const segundo = comFfmpegUnico('republicador', async () => {
    iniciados.push('republicador');
    pico = Math.max(pico, ++simultaneos);
    simultaneos--;
    return 'segundo';
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(iniciados, ['status']);
  soltarPrimeiro();
  assert.deepEqual(await Promise.all([primeiro, segundo]), ['primeiro', 'segundo']);
  assert.equal(pico, 1);
  assert.deepEqual(iniciados, ['status', 'republicador']);
});

test('falha não bloqueia o próximo trabalho', async () => {
  await assert.rejects(
    comFfmpegUnico('erro', async () => { throw new Error('falha simulada'); }),
    /falha simulada/
  );
  assert.equal(await comFfmpegUnico('recuperado', async () => 42), 42);
});

test('a memória do Node é medida mesmo fora do Render', () => {
  const resultado = memoria();
  assert.ok(resultado.node_rss_mib > 0);
  assert.ok(resultado.node_heap_mib >= 0);
  assert.ok(resultado.container_mib === null || resultado.container_mib >= 0);
});
