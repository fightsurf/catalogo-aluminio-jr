'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const catalogo = [
  { id: 11, nome: 'Agachamento QA', grupo: 'Pernas', grupo_id: 1, midia_tipo: 'imagem', midia_url: '/avn/sistema/midias/agachamento/frame-1.svg' },
  { id: 12, nome: 'Polichinelo QA', grupo: 'Pernas', grupo_id: 1, midia_tipo: 'imagem', midia_url: '/avn/sistema/midias/agachamento/frame-1.svg' },
  { id: 13, nome: 'Supino QA', grupo: 'Peito', grupo_id: 2, midia_tipo: 'imagem', midia_url: '/avn/sistema/midias/agachamento/frame-1.svg' },
];
function fixture(blocos) {
  const usados = [...new Set(blocos.filter(b => b.tipo === 'exercicio').map(b => b.exercicio_id))];
  return { id: 27, usuario_id: 1, nome: 'Plano QA de circuitos', descricao: '',
    dias: Array.from({ length: 7 }, (_, dia_semana) => ({ dia_semana, exercicios: dia_semana === 0 ? usados.map(id => ({
      ...catalogo.find(x => x.id === id), exercicio_id: id, exercicio_nome: catalogo.find(x => x.id === id)?.nome,
      series: 2, repeticoes: '10', carga_unidade: 'kg', carga_kg: null, descanso_seg: 2,
    })) : [] })),
    blocos_montador: [{ dia_semana: 0, blocos }],
  };
}
const padrao = () => fixture([
  { tipo: 'circuito', id: 'qa1', nome: 'Circuito Um QA', voltas: 2, tempo: 4, descanso: 2, entreVoltas: 3, apos: 5, exercicios: [11, 12] },
  { tipo: 'circuito', id: 'qa2', nome: 'Circuito Dois QA', voltas: 1, tempo: 6, descanso: 1, entreVoltas: 0, apos: 0, exercicios: [11] },
]);

const sourcePath = require('node:path').join(__dirname, '../../public/js/avn-treinos.js');

function createVM(options = {}) {
  let now = Date.parse('2026-11-29T22:22:00Z'), intervalId = 0;
  const intervals = new Map(), nodes = new Map(), storage = new Map(Object.entries(options.storage || {}));
  const requests = [], sounds = [], messages = [], listeners = new Map(), failures = options.failures || [];
  const sessions = new Map((options.sessions || []).map(s => [s.id, structuredClone(s)]));
  class Element {
    constructor(tag = 'div', id = '') { this.tagName = tag.toUpperCase(); this.id = id; this.children = []; this.disabled = false; this.hidden = false; this.value = ''; this.open = false; this.isConnected = true; this._html = ''; this.textContent = ''; this.dataset = {}; this.attributes = new Map(); if (id) nodes.set(id, this); }
    set innerHTML(value) {
      this._html = value;
      for (const n of this.children) if (nodes.get(n.id) === n) nodes.delete(n.id);
      this.children = [];
      for (const match of value.matchAll(/<([a-z][a-z0-9]*)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
        const n = new Element(match[1], match[3]); this.children.push(n);
        for (const attribute of match[2].matchAll(/([\w:-]+)="([^"]*)"/g)) n.setAttribute(attribute[1], attribute[2]);
        n.disabled = /\bdisabled(?:\s|$|=)/.test(match[2]); n.hidden = /\bhidden(?:\s|$|=)/.test(match[2]);
        n.value = /\bvalue="([^"]*)"/.exec(match[2])?.[1] || '';
        if (n.tagName === 'SELECT') { const rest = value.slice(match.index + match[0].length); const opts = rest.slice(0, rest.indexOf('</select>')); n.value = /<option\b[^>]*value="([^"]*)"[^>]*selected/.exec(opts)?.[1] || /<option\b[^>]*value="([^"]*)"/.exec(opts)?.[1] || ''; }
      }
    }
    get innerHTML() { return this._html; }
    querySelector(selector) { return selector.startsWith('#') ? nodes.get(selector.slice(1)) || null : null; }
    querySelectorAll(selector) { if (selector === 'button,select') return this.children.filter(n => ['BUTTON', 'SELECT'].includes(n.tagName)); return []; }
    appendChild(n) { this.children.push(n); if (n.id) nodes.set(n.id, n); }
    showModal() { this.open = true; }
    close() { this.open = false; }
    addEventListener() {}
    setAttribute(name, value) { this.attributes.set(name, String(value)); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
  }
  const node = id => nodes.get(id) || new Element('div', id);
  new Element('button', 'iniciarExecucaoWeb'); new Element('button', 'retomarExecucaoWeb');
  const plan = options.plan || padrao();
  const state = { usuarioId: '1', treinoDia: 0, treino: plan, exercicios: catalogo };
  const date = class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } };
  const fetchJSON = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const record = { url, body, method: init.method || 'GET', time: now }; requests.push(record);
    const failure = failures.find(f => !f.used && f.matches(record));
    if (failure && !failure.afterSave) { failure.used = true; throw Error('Falha QA antes de gravar'); }
    if (url.startsWith('/mobile/execucoes?')) return [...sessions.values()].map(s => ({ ...s, series_concluidas: s.eventos.filter(e => e.tipo === 'SERIE_CONCLUIDA').length }));
    if (url === '/mobile/web/execucoes') {
      const session = { ...body, id: body.execucao_id, status: 'em_andamento', eventos: [] };
      if (!sessions.has(session.id)) sessions.set(session.id, session);
      if (failure) { failure.used = true; throw Error('Resposta QA perdida após criação'); }
      return { ok: true, id: session.id };
    }
    const match = url.match(/^\/mobile\/web\/execucoes\/([^/?]+)(?:\/(eventos|cancelar))?/);
    if (match) {
      const s = sessions.get(match[1]); if (!s) throw Error('Execução mock ausente');
      if (match[2] === 'eventos') {
        if (options.waitForEvents) await options.waitForEvents(record);
        for (const e of body.eventos) { if (!s.eventos.some(x => x.id === e.id)) s.eventos.push(e); if (e.tipo === 'TREINO_FINALIZADO') s.status = 'finalizada'; }
        if (failure) { failure.used = true; throw Error('Resposta QA perdida após eventos'); }
        return { ok: true };
      }
      if (match[2] === 'cancelar') { sessions.delete(s.id); return { ok: true }; }
      return structuredClone(s);
    }
    throw Error('Rota VM não simulada ' + url);
  };
  const ctx = vm.createContext({
    state, Date: date, crypto, console, fetchJSON, $, document: { createElement: tag => new Element(tag), body: new Element('body') },
    window: { crypto, addEventListener: (type, fn) => listeners.set(type, fn) },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    setInterval: (fn, ms) => { const id = ++intervalId; intervals.set(id, { fn, ms, next: now + ms }); return id; },
    clearInterval: id => intervals.delete(id),
    toast: (text, error) => messages.push({ text, error }), confirm: () => true,
    cargaParaSessao: x => ({ ...x }), buscarNome: id => catalogo.find(x => x.id === Number(id))?.nome || 'Exercício ' + id,
    esc: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
    media: (ex = {}) => '<img class="thumb" src="'+String(ex.midia_url || '/qa/exercicio.svg').replaceAll('"', '&quot;')+'" alt="'+String(ex.nome || '').replaceAll('"', '&quot;')+'">', NOMES: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'], abrirHistoricoTreinos: () => {},
  });
  function $(id) { return nodes.get(id) || null; }
  const source = fs.readFileSync(sourcePath, 'utf8');
  vm.runInContext(source.slice(source.indexOf('function cargaParaSessao('), source.indexOf('const isAnimated')), ctx);
  vm.runInContext(source.slice(source.indexOf('/* Execução Web:'), source.indexOf('function abrirHistoricoTreinos(')), ctx);
  ctx.qaSounds = sounds;
  if (!options.realSound) vm.runInContext('webSino = batidas => qaSounds.push({ tipo: "sino", batidas, em: Date.now() }); webBip = () => qaSounds.push({ tipo: "bip", em: Date.now() });', ctx);
  const run = code => vm.runInContext(code, ctx);
  const loadPreview = () => vm.runInContext(source.slice(source.indexOf('function webCircuitoPreview('), source.indexOf('function obterCamposSessao(')), ctx);
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  const advance = async ms => {
    const until = now + ms;
    while (now < until) {
      let nearest = until; for (const timer of intervals.values()) nearest = Math.min(nearest, timer.next);
      now = nearest;
      for (const timer of [...intervals.values()]) if (timer.next <= now) { timer.next += timer.ms; timer.fn(); }
      await flush();
    }
  };
  return { ctx, run, loadPreview, node, nodes, state, plan, requests, sounds, messages, sessions, storage, listeners, advance, flush, get now() { return now; }, get exec() { return run('webExec'); } };
}
module.exports = { createVM, fixture, catalogo, padrao };
