'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/js/avn-circuito.js'), 'utf8');
function trecho(inicio, fim) {
  const start = source.indexOf(inicio), end = source.indexOf(fim, start);
  assert.ok(start >= 0 && end > start, 'Funções reais localizadas no script');
  return source.slice(start, end);
}

function entrada({unificada=false}={}) {
  const elements = new Map(), clicks = {normal: 0, retomar: 0, legado: 0};
  let preview = true, inserted = 0;
  const criar = () => ({disabled: false, hidden: false,
    click() {if (!this.disabled) this.onclick?.();}});
  const normal = criar(), retomar = criar(), selectDia = criar();
  normal.dataset = {execucaoUnificada: String(unificada)};
  normal.onclick = () => {clicks.normal++;};
  retomar.onclick = () => {clicks.retomar++;};
  retomar.hidden = true;
  normal.insertAdjacentElement = (where, button) => {
    assert.equal(where, 'afterend');
    inserted++; elements.set(button.id, button);
  };
  elements.set('iniciarExecucaoWeb', normal);
  elements.set('retomarExecucaoWeb', retomar);
  elements.set('selectDia', selectDia);
  elements.set('treinoItens', {querySelector(selector) {
    assert.equal(selector, '[data-circuito-preview]');
    return preview ? {} : null;
  }});
  const ctx = vm.createContext({byId: id => elements.get(id),
    document: {createElement: criar},
    abrirConfiguracao: () => {clicks.legado++;}});
  vm.runInContext(trecho('function instalarBotao()', 'function obterDialog()'), ctx);
  const instalar = () => vm.runInContext('instalarBotao()', ctx);
  instalar();
  return {clicks, normal, retomar, selectDia, instalar,
    button: elements.get('iniciarCircuitoWeb'),
    setPreview: value => {preview = value;}, get inserted() {return inserted;}};
}

test('entrada unificada não injeta um segundo botão nem abre configuração legada', () => {
  const h = entrada({unificada:true});
  h.instalar();
  assert.equal(h.inserted,0);
  assert.equal(h.button,undefined);
  h.normal.click();
  assert.deepEqual(h.clicks,{normal:1,retomar:0,legado:0});
});

test('botão de circuito do Montador inicia o fluxo Web corrigido sem abrir configuração legada', () => {
  const h = entrada();
  assert.match(h.button.textContent, /Iniciar treino em circuito/);
  h.instalar();
  assert.equal(h.inserted, 1);
  h.button.click();
  assert.deepEqual(h.clicks, {normal: 1, retomar: 0, legado: 0});
});

test('botão de circuito retoma execução existente e respeita controles bloqueados', () => {
  const h = entrada();
  h.retomar.hidden = false;
  h.button.click();
  assert.deepEqual(h.clicks, {normal: 0, retomar: 1, legado: 0});
  h.retomar.disabled = true;
  h.button.click();
  assert.deepEqual(h.clicks, {normal: 0, retomar: 1, legado: 0});
  h.retomar.hidden = true;
  h.normal.disabled = true;
  h.button.click();
  assert.deepEqual(h.clicks, {normal: 0, retomar: 1, legado: 0});
});

test('trocar para dia sem circuito preserva configuração legada e reavalia o dia a cada clique', () => {
  const h = entrada();
  h.button.click();
  h.setPreview(false);
  h.button.click();
  assert.deepEqual(h.clicks, {normal: 1, retomar: 0, legado: 1});
  h.selectDia.disabled = true;
  h.button.click();
  assert.equal(h.clicks.legado, 1);
  h.selectDia.disabled = false;
  h.setPreview(true);
  h.button.click();
  assert.deepEqual(h.clicks, {normal: 2, retomar: 0, legado: 1});
});

test('circuito legado não cria intervalo depois da última passagem', () => {
  const ctx = vm.createContext({});
  vm.runInContext(trecho('function descansoDepois(s)', 'function segundosExercicio(s)'), ctx);
  const descanso = vm.runInContext('descansoDepois', ctx);
  const exercises = [{restAfterSec: 0}, {restAfterSec: 27}];
  assert.equal(descanso({index: 0, exercises, rest: 15}), 0);
  assert.equal(descanso({index: 1, exercises, rest: 15}), 0);
  assert.equal(descanso({index: 0, exercises: [{}, {}], rest: 15}), 15);
});

test('foto de etapa final ausente não quebra a conclusão do circuito legado', () => {
  const ctx = vm.createContext({URL,
    window: {location: {origin: 'https://exemplo.test'}},
    escapeHtml: value => String(value ?? '').replaceAll('"', '&quot;')});
  vm.runInContext(trecho('function enderecoImagem(raw)', 'function desenhar()'), ctx);
  const foto = vm.runInContext('foto', ctx);
  assert.match(foto(undefined), /Treino concluído/);
  assert.match(foto(null), /Treino concluído/);
  assert.match(foto({mediaUrl: '', name: 'Teste'}), /Imagem não cadastrada/);
  assert.match(foto({mediaUrl: '/avn/sistema/midias/teste/frame-1.svg', mediaType: 'imagem', name: 'Teste'}), /<img/);
});
