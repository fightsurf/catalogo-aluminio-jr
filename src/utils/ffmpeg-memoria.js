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

async function comFfmpegUnico(rotulo, executar) {
  if (typeof executar !== 'function') throw new TypeError('O trabalho de FFmpeg precisa ser uma função.');
  aguardando++;
  let liberar;
  const meuTurno = new Promise(resolve => { liberar = resolve; });
  const anterior = ultimoTurno;
  ultimoTurno = meuTurno;
  await anterior;
  aguardando--;

  const inicio = Date.now();
  const antes = memoria();
  let picoContainer = antes.container_mib;
  const monitor = setInterval(() => {
    const amostra = memoria();
    if (amostra.container_mib !== null) {
      picoContainer = Math.max(picoContainer ?? 0, amostra.container_mib);
    }
  }, 500);
  monitor.unref?.();

  console.info('[FFmpeg memoria]', JSON.stringify({ etapa: 'antes', rotulo, aguardando, ...antes }));
  let ok = false;
  try {
    const resultado = await executar();
    ok = true;
    return resultado;
  } finally {
    clearInterval(monitor);
    const depois = memoria();
    if (depois.container_mib !== null) picoContainer = Math.max(picoContainer ?? 0, depois.container_mib);
    console.info('[FFmpeg memoria]', JSON.stringify({
      etapa: 'depois', rotulo, sucesso: ok, duracao_ms: Date.now() - inicio,
      pico_container_mib: picoContainer, ...depois
    }));
    liberar(); // Também libera a fila em caso de erro do FFmpeg.
  }
}

module.exports = { comFfmpegUnico, memoria };
