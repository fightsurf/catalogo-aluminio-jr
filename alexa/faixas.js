'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { rm, mkdtemp } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { renderizar } = require('./audio');

const aleatorio = () => randomBytes(24).toString('base64url');
const hash = obj => createHash('sha256').update(JSON.stringify(obj)).digest('hex');

// Uma execução por dispositivo. A chave pública da faixa não é a credencial do AVN.
function criarFaixas({ vinculo, voz, ffmpeg, musica = null, limite = 4, gerar = renderizar }) {
  const emUso = new Map(), midias = new Map();
  function remover(f) {
    if (!f) return;
    if (emUso.get(f.token) === f) emUso.delete(f.token);
    midias.delete(f.id);
    f.controle.abort();
    if (f.pasta) rm(f.pasta, { recursive: true, force: true }).catch(() => {});
  }
  function limpar() {
    for (const f of emUso.values()) if (f.ate < Date.now()) remover(f);
  }
  const timer = setInterval(limpar, 60000);
  timer.unref();
  function encerrar() {
    clearInterval(timer);
    for (const f of emUso.values()) remover(f);
  }
  function preparar(token, dono, data, treino) {
    limpar();
    const chave = hash([dono, data, treino.eventos, treino.duracaoMs]);
    const atual = emUso.get(token);
    if (atual?.chave === chave && !atual.erro) return atual;
    remover(atual);
    if (emUso.size >= limite) throw Error('Sem espaço para outra execução.');
    const f = {
      id: aleatorio(), token, dono, chave, treino, controle: new AbortController(),
      ate: Date.now() + 15 * 60000, offset: 0, pronto: false, stream: null
    };
    emUso.set(token, f);
    f.preparo = (async () => {
      f.pasta = await mkdtemp(path.join(tmpdir(), 'avn-voz-'));
      f.controle.signal.throwIfAborted();
      f.arquivo = path.join(f.pasta, 'treino.mp3');
      f.relatorio = await gerar(treino, f.arquivo, voz, { ffmpeg, musica, signal: f.controle.signal });
      f.controle.signal.throwIfAborted();
      f.pronto = true;
    })().catch(() => {
      f.erro = true;
      if (f.pasta) return rm(f.pasta, { recursive: true, force: true }).catch(() => {});
    });
    return f;
  }
  function obter(token) {
    limpar();
    return emUso.get(token);
  }
  function iniciar(f, offset) {
    if (!f.pronto || obter(f.token) !== f) throw Error('Execução indisponível.');
    f.offset = offset;
    f.stream = aleatorio(); // Ignorar eventos atrasados do áudio anterior após um salto.
    f.ate = Date.now() + f.treino.duracaoMs + 60 * 60000;
    midias.set(f.id, f);
    return { token: f.stream, url: '/avn-alexa/audio/' + f.id + '.mp3', offsetInMilliseconds: offset };
  }
  async function servir(req, res) {
    limpar();
    const f = midias.get(req.params.id);
    res.set('Cache-Control','private, no-store');
    try {
      if (!f || await vinculo.verificar(f.token) !== f.dono || midias.get(f.id) !== f) {
        if (f) remover(f);
        return res.sendStatus(404);
      }
      // sendFile atende HEAD e Range para a retomada do MP3.
      res.type('audio/mpeg').sendFile(f.arquivo, { cacheControl: false }, erro => {
        if (erro && !res.headersSent) res.sendStatus(erro.status === 416 ? 416 : 404);
      });
    } catch { res.sendStatus(503); }
  }
  return { preparar, obter, iniciar, remover, servir, encerrar };
}
module.exports = { criarFaixas };
