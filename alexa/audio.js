'use strict';

const { spawn } = require('node:child_process');
const { mkdtemp, link, rm, stat } = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

// A voz vem em PCM mono de 16 kHz. Os sinais e as falas usam o mesmo relógio.
const HZ = 16000;
const amostra = ms => Math.round(ms * HZ / 1000);
const seno = (hz, t) => Math.sin(2 * Math.PI * hz * t);

function sinal(batidas) {
  const som = new Float32Array(amostra(batidas ? 960 + (batidas - 1) * 380 : 190));
  if (!batidas) {
    for (let i = 0; i < som.length; i++) {
      const t = i / HZ;
      const fase = 990 * Math.min(t, .07) + 1250 * Math.max(0, t - .07);
      som[i] = .43 * Math.min(1, t / .014) * Math.exp(-25 * Math.max(0, t - .014)) * seno(1, fase);
    }
  } else {
    for (let n = 0; n < batidas; n++) {
      for (let i = 0; i < amostra(960); i++) {
        const t = i / HZ;
        const env = Math.min(1, t / .008) * Math.exp(-7.8 * t);
        const fase = t * (1 - .0034 * t);
        som[amostra(n * 380) + i] += env * (.17 * seno(585, fase) + .12 * seno(874, fase)
          + .10 * seno(1172, fase) + .055 * seno(1648, fase));
      }
    }
  }
  return som;
}
const sons = { bip: sinal(0), 2: sinal(2), 3: sinal(3) };

async function converter({ ffmpeg, signal }, entrada, args, capturar = false) {
  signal.throwIfAborted();
  const proc = spawn(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], {
    stdio: ['pipe', capturar ? 'pipe' : 'ignore', 'pipe']
  });
  const saida = [];
  let log = '';
  proc.stdout?.on('data', b => saida.push(b));
  proc.stderr.on('data', b => { log = (log + b).slice(-1024); });
  const fim = new Promise((resolve, reject) => {
    proc.once('error', reject);
    proc.once('close', code => code === 0 ? resolve() : reject(new Error('FFmpeg ' + code + ' ' + log)));
  });
  const parar = () => proc.kill('SIGKILL');
  signal.addEventListener('abort', parar, { once: true });
  try {
    await Promise.all([fim, pipeline(entrada, proc.stdin, { signal })]);
    return capturar ? Buffer.concat(saida) : null;
  } catch (erro) {
    parar();
    await fim.catch(() => {});
    signal.throwIfAborted();
    throw erro;
  } finally {
    signal.removeEventListener('abort', parar);
  }
}

const entradaPCM = ['-f', 's16le', '-ar', String(HZ), '-ac', '1', '-i', 'pipe:0'];

// Compartilha as promessas entre voltas. A cache morre com esta renderização.
function prepararVoz(config, sintetizar, relatorio) {
  const cache = new Map();
  let bytes = 0;
  function obter(chave, produzir) {
    if (cache.has(chave)) return cache.get(chave);
    const promessa = produzir().then(pcm => {
      if (!Buffer.isBuffer(pcm) || !pcm.length || pcm.length % 2 || pcm.length > HZ * 2 * 120)
        throw new Error('PCM de voz inválido.');
      bytes += pcm.length;
      for (const [id, item] of cache) {
        if (bytes <= 16 * 1024 * 1024) break;
        if (item.bytes) { bytes -= item.bytes; cache.delete(id); }
      }
      promessa.bytes = pcm.length;
      return pcm;
    });
    cache.set(chave, promessa);
    return promessa;
  }

  return async fala => {
    const max = amostra(fala.limiteMs) - amostra(fala.emMs);
    for (const texto of new Set([fala.texto, fala.curta, fala.minima])) {
      if (!texto || max <= 0) continue;
      config.signal.throwIfAborted();
      let pcm = await obter('voz:' + texto, async () => sintetizar(texto, config.signal));
      // Aceleração moderada com preservação de tom. Nunca cortar a palavra final.
      if (pcm.length > 2 * max && pcm.length <= 2 * max * 1.2) {
        const fator = Math.min(1.2, pcm.length / (2 * max) * 1.03).toFixed(4);
        pcm = await obter(fator + ':' + texto, () => converter(config, [pcm],
          [...entradaPCM, '-af', 'atempo=' + fator, '-f', 's16le', 'pipe:1'], true));
      }
      if (pcm.length > 2 * max) continue;
      if (texto !== fala.texto) relatorio.falasAbreviadas++;
      const voz = new Float32Array(pcm.length / 2);
      for (let i = 0; i < voz.length; i++) voz[i] = pcm.readInt16LE(i * 2) / 32768;
      return voz;
    }
    relatorio.falasOmitidas++;
    return null;
  };
}

// Antecipar quatro sínteses reduz a latência sem alocar o treino inteiro em memória.
async function* blocos(treino, preparar, signal) {
  const falas = treino.eventos.filter(e => e.tipo === 'fala');
  const fila = [];
  let pos = 0, proxima = 0, ativos = [];
  function antecipar() {
    while (proxima < falas.length && fila.length < 4) {
      fila.push(preparar(falas[proxima++]).then(som => ({ som }), erro => ({ erro })));
    }
  }
  antecipar();
  const total = amostra(treino.duracaoMs);
  for (let t = 0; t < total; t += HZ) {
    signal.throwIfAborted();
    const fim = Math.min(total, t + HZ);
    while (pos < treino.eventos.length && amostra(treino.eventos[pos].emMs) < fim) {
      const e = treino.eventos[pos++];
      let som;
      if (e.tipo === 'fala') {
        const resultado = await fila.shift();
        if (resultado.erro) throw resultado.erro;
        som = resultado.som;
        antecipar();
      } else {
        som = sons[e.tipo === 'bip' ? 'bip' : e.batidas];
      }
      if (som) ativos.push({ inicio: amostra(e.emMs), som });
    }
    const mix = new Float32Array(fim - t);
    for (const { inicio, som } of ativos) {
      const ate = Math.min(fim, inicio + som.length);
      for (let i = Math.max(t, inicio); i < ate; i++) mix[i - t] += som[i - inicio];
    }
    ativos = ativos.filter(a => a.inicio + a.som.length > fim);
    yield Buffer.from(mix.buffer);
  }
}

function argumentos(arquivo, musica) {
  const args = ['-f', 'f32le', '-ar', String(HZ), '-ac', '1', '-i', 'pipe:0'];
  const limiter = 'alimiter=limit=0.92:level=0:latency=1';
  if (musica) {
    // Áudio local do servidor. O volume da trilha cai durante a voz e os sinais.
    args.push('-protocol_whitelist', 'file', '-stream_loop', '-1', '-i', path.resolve(musica),
      '-filter_complex',
      '[0:a]aresample=32000,asplit=2[guia][ref];' +
      '[1:a]aformat=sample_rates=32000:channel_layouts=mono,volume=0.38[fundo];' +
      '[fundo][ref]sidechaincompress=threshold=0.024:ratio=6:attack=6:release=700[trilha];' +
      '[guia][trilha]amix=inputs=2:duration=first:normalize=0,' + limiter + '[out]', '-map', '[out]');
  } else args.push('-af', limiter);
  return [...args, '-map_metadata', '-1', '-vn', '-c:a', 'libmp3lame', '-b:a', '80k',
    '-ar', '32000', '-ac', '1', '-f', 'mp3', '-n', arquivo];
}

async function renderizar(treino, destino, sintetizar, options = {}) {
  const { signal, timeoutMs = 180000, ffmpeg = 'ffmpeg', musica = null } = options;
  if (!Number.isSafeInteger(treino?.duracaoMs) || treino.duracaoMs < 1 || treino.duracaoMs > 10800000 ||
      !Array.isArray(treino.eventos) || !treino.eventos.length) throw new Error('Treino sem duração válida.');
  const controle = new AbortController();
  const sinais = [controle.signal, AbortSignal.timeout(timeoutMs)];
  if (signal) sinais.push(signal);
  const config = { signal: AbortSignal.any(sinais), ffmpeg };
  config.signal.throwIfAborted();
  const pasta = await mkdtemp(path.join(path.dirname(destino), '.avn-'));
  const arquivo = path.join(pasta, 'guia.mp3');
  const relatorio = { falasOmitidas: 0, falasAbreviadas: 0 };
  try {
    const fonte = blocos(treino, prepararVoz(config, sintetizar, relatorio), config.signal);
    await converter(config, fonte, argumentos(arquivo, musica));
    config.signal.throwIfAborted();
    if (!(await stat(arquivo)).size) throw new Error('Áudio vazio.');
    await link(arquivo, destino);
    return relatorio;
  } finally {
    controle.abort();
    await rm(pasta, { recursive: true, force: true });
  }
}

module.exports = { renderizar };
