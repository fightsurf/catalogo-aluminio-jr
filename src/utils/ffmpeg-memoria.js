'use strict';

// Fila única para todos os FFmpeg de vídeo no mesmo processo Node do Render.
// Evita somar múltiplos transcodificadores na instância de 512 MiB.
const fs = require('node:fs');

let ultimoTurno = Promise.resolve();
let aguardando = 0;

function miB(bytes) {
  return Math.round(Number(bytes || 0) / 1048576 * 10) / 10;
}

function lerCgroup(caminhos) {
  for (const caminho of caminhos) {
    try {
      const texto = fs.readFileSync(caminho, 'utf8').trim();
      if (!/^[0-9]+$/.test(texto)) continue;
      const bytes = Number(texto);
      // O cgroup v1 pode informar um "limite infinito" muito grande.
      if (Number.isFinite(bytes) && bytes >= 0 && bytes < 2 ** 50) return bytes;
    } catch (_) {
      // Ambiente local/CI sem cgroup: usa apenas a RAM do Node.
    }
  }
  return null;
}

function memoria() {
  const node = process.memoryUsage();
  const atual = lerCgroup(['/sys/fs/cgroup/memory.current', '/sys/fs/cgroup/memory/memory.usage_in_bytes']);
  const limite = lerCgroup(['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']);
  return {
    node_rss_mib: miB(node.rss),
    node_heap_mib: miB(node.heapUsed),
    node_external_mib: miB(node.external),
    container_mib: atual === null ? null : miB(atual),
    limite_mib: limite === null ? null : miB(limite)
  };
}

// Reserva margem para o Node, cache e picos entre amostras. Não é um limite
// físico do kernel; o processo filho é encerrado preventivamente.
function acimaDoLimite(amostra, fracao) {
  return amostra.container_mib !== null && amostra.limite_mib !== null &&
    amostra.limite_mib > 0 && amostra.container_mib >= amostra.limite_mib * fracao;
}
function erroMemoria() {
  const erro = new Error('FFmpeg interrompido preventivamente por falta de margem de memória. Tente outro vídeo ou use menor resolução.');
  erro.code = 'FFMPEG_MEMORY_GUARD';
  return erro;
}

async function comFfmpegUnico(rotulo, executar, { medir = memoria, intervalo = 100 } = {}) {
  if (typeof executar !== 'function') throw new TypeError('O trabalho de FFmpeg precisa ser uma função.');
  aguardando++;
  let liberar;
  const meuTurno = new Promise(resolve => { liberar = resolve; });
  const anterior = ultimoTurno;
  ultimoTurno = meuTurno;
  await anterior;
  aguardando--;

  const inicio = Date.now();
  let antes, picoContainer = null, monitor, filho, interrompido = false, ok = false;
  function verificar(fracao = 0.75) {
    const amostra = medir();
    if (amostra.container_mib !== null) {
      picoContainer = Math.max(picoContainer ?? 0, amostra.container_mib);
    }
    if (acimaDoLimite(amostra, fracao)) {
      interrompido = true;
      if (filho && filho.exitCode === null && filho.signalCode === null) {
        filho.kill('SIGKILL');
      }
    }
  }
  // O callback deve registrar o filho logo após spawn e resolver somente
  // após seu fechamento, para não liberar a fila enquanto ele ainda roda.
  function registrarProcesso(processo) {
    filho = processo;
    verificar();
  }
  try {
    antes = medir();
    picoContainer = antes.container_mib;
    console.info('[FFmpeg memoria]', JSON.stringify({ etapa: 'antes', rotulo, aguardando, ...antes }));
    if (acimaDoLimite(antes, 0.65)) {
      interrompido = true;
      throw erroMemoria();
    }
    monitor = setInterval(() => verificar(), intervalo);
    monitor.unref?.();
    const resultado = await executar(registrarProcesso);
    if (interrompido) throw erroMemoria();
    ok = true;
    return resultado;
  } catch (erro) {
    if (interrompido) throw erroMemoria();
    throw erro;
  } finally {
    clearInterval(monitor);
    try {
      const depois = medir();
      if (depois.container_mib !== null) picoContainer = Math.max(picoContainer ?? 0, depois.container_mib);
      console.info('[FFmpeg memoria]', JSON.stringify({
        etapa: 'depois', rotulo, sucesso: ok, interrompido_memoria: interrompido,
        duracao_ms: Date.now() - inicio, pico_container_mib: picoContainer, ...depois
      }));
    } finally {
      liberar();
    }
  }
}

// Lê apenas os metadados exibidos pelo FFmpeg, sem iniciar a conversão.
function identificarVideo(texto) {
  const linha = String(texto).split(/\r?\n/).find(l => /Stream #0:.*Video:/i.test(l) && !/attached pic/i.test(l));
  const codec = linha?.match(/Video:\s*([a-z0-9_]+)/i)?.[1];
  const dimensoes = linha?.match(/(?:^|[,\s])(\d{1,5})x(\d{1,5})(?=[\s,\[]|$)/);
  const d = String(texto).match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!codec || !dimensoes || !d) throw new Error('Não foi possível identificar a resolução, o codec e a duração do vídeo.');
  const duracao = Number(d[1])*3600 + Number(d[2])*60 + Number(d[3]);
  const largura = Number(dimensoes[1]), altura = Number(dimensoes[2]);
  if (!(duracao > 0 && largura > 0 && altura > 0)) throw new Error('Metadados do vídeo inválidos.');
  const formato = String(texto).match(/Input #0,\s*(.+?), from/)?.[1] || 'desconhecido';
  return { largura, altura, codec, formato, duracao };
}

function validarResolucaoVideo(video) {
  // Full HD horizontal ou vertical; evita decodificação de 2K/4K no Render de 512 MiB.
  if (Math.max(video.largura, video.altura) > 1920 || Math.min(video.largura, video.altura) > 1080) {
    throw new Error('Vídeo original acima de Full HD (' + video.largura + 'x' + video.altura +
      '). Converta o arquivo para 720p no computador local antes de publicar.');
  }
  return video;
}

module.exports = { comFfmpegUnico, memoria, identificarVideo, validarResolucaoVideo };
