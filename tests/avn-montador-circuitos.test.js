'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../public/js/avn-montador-novo.js'), 'utf8');
const start = source.indexOf('let grupoCircuito=');
const end = source.indexOf("$('formAdicionarExercicio').onsubmit", start);
assert.ok(start >= 0 && end > start, 'Controlador de circuitos encontrado');

class Element {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.value = '';
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.hidden = false;
    this.textContent = '';
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name.startsWith('data-')) {
      this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(value);
    }
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  hasAttribute(name) { return name in this.attributes; }
  replaceChildren(...children) { this.children = children; }
  append(...children) { this.children.push(...children); }
  focus() { this.focused = true; }
  scrollIntoView() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  reset() {}
  set innerHTML(html) {
    this.html = html;
    this.children = [...html.matchAll(/<button\b([^>]*)>(.*?)<\/button>/g)].map(([, attrs, text]) => {
      const button = new Element('button');
      for (const [, name, value] of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) button.setAttribute(name, value);
      button.textContent = text;
      return button;
    });
  }
  get innerHTML() { return this.html || ''; }
  querySelectorAll(selector) {
    if (selector === 'button') return this.children.filter(child => child.tagName === 'button');
    const [, name, value] = selector.match(/(?:button)?\[([\w-]+)="([^"]*)"\]/) || [];
    return this.children.filter(child => child.getAttribute(name) === value);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function mount(extras = []) {
  const nodes = new Map();
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  };
  const submit = new Element('button');
  submit.setAttribute('type', 'submit');
  $('formCircuito').append(submit);
  const grupos = [{id:1,nome:'Peito'}, {id:2,nome:'Pernas'}, {id:3,nome:'Bíceps'}];
  const exercicios = [
    {id:1,grupo_id:1,grupo:'Peito',nome:'Supino reto'},
    {id:2,grupo_id:2,grupo:'Pernas',nome:'Elevação de panturrilha'},
    {id:3,grupo_id:3,grupo:'Bíceps',nome:'Rosca direta'},
    {id:4,grupo_id:2,grupo:'Pernas',nome:'Rosca de pernas'},
    ...extras,
  ];
  const circuitos = [];
  const ordem = [];
  const statuses = [];
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const control = new Function('$', 'document', 'grupos', 'exercicios', 'circuitos', 'ordem', 'esc', 'render', 'status',
    source.slice(start, end) + '\nreturn { abrirCircuito, get selected(){return [...escolhidos];}, get group(){return grupoCircuito;} };'
  )($, {createElement:tag => new Element(tag)}, grupos, exercicios, circuitos, ordem, esc, () => {}, (...args) => statuses.push(args));
  const search = value => { $('buscarExercicioCircuito').value = value; $('buscarExercicioCircuito').oninput(); };
  const key = (name, extra = {}) => {
    const event = {key:name, preventDefault(){this.prevented = true;}, stopPropagation(){this.stopped = true;}, ...extra};
    $('buscarExercicioCircuito').onkeydown(event);
    return event;
  };
  return {$, control, search, key, submit, circuitos, ordem, statuses};
}

test('busca incremental ignora acentos e encontra exercícios em todos os grupos', () => {
  const {$, search} = mount();
  search('ROSCA');
  assert.deepEqual($('resultadosBuscaCircuito').children.map(el => el.textContent), ['Rosca direta — Bíceps', 'Rosca de pernas — Pernas']);
  search('elevacao');
  assert.equal($('resultadosBuscaCircuito').children[0].textContent, 'Elevação de panturrilha — Pernas');
  assert.equal($('buscarExercicioCircuito').getAttribute('aria-expanded'), 'true');
  assert.equal($('resultadosBuscaCircuito').children[0].getAttribute('aria-selected'), 'true');
});

test('setas e Enter selecionam o resultado ativo e seu grupo, sem repetir ao pressionar Enter vazio', () => {
  const {$, control, search, key} = mount();
  search('rosca');
  key('ArrowDown');
  assert.equal($('resultadosBuscaCircuito').children[1].getAttribute('aria-selected'), 'true');
  assert.equal(key('Enter').prevented, true);
  assert.deepEqual(control.selected, [4]);
  assert.equal(control.group, 2);
  assert.equal($('gruposCircuito').querySelector('[data-g="2"]').getAttribute('aria-selected'), 'true');
  assert.equal($('listaCircuito').querySelector('[data-e="4"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('buscarExercicioCircuito').value, '');
  assert.equal($('buscarExercicioCircuito').getAttribute('aria-activedescendant'), null);
  assert.equal($('resultadosBuscaCircuito').hidden, true);
  key('Enter');
  assert.deepEqual(control.selected, [4]);
  search('rosca');
  key('ArrowDown');
  key('ArrowUp');
  key('Enter');
  assert.deepEqual(control.selected, [4, 3]);
  assert.equal(control.group, 3);
});

test('limpar campo, busca sem resultado e Escape não inserem exercícios obsoletos', () => {
  const {$, control, search, key} = mount();
  search('supino');
  search('');
  key('Enter');
  assert.deepEqual(control.selected, []);
  search('inexistente');
  assert.equal($('resultadosBuscaCircuito').children[0].textContent, 'Nenhum exercício encontrado.');
  key('Enter');
  assert.deepEqual(control.selected, []);
  search('rosca');
  const event = key('Escape');
  assert.equal(event.prevented, true);
  assert.equal(event.stopped, true);
  assert.equal($('resultadosBuscaCircuito').hidden, true);
  assert.equal($('buscarExercicioCircuito').value, '');
  key('Enter');
  assert.deepEqual(control.selected, []);
});

test('seleção por clique mantém repetições intencionais e composição de texto não seleciona antes da hora', () => {
  const {$, control, search, key} = mount();
  search('supino');
  key('Enter', {isComposing:true});
  assert.deepEqual(control.selected, []);
  $('resultadosBuscaCircuito').children[0].onclick();
  search('supino');
  key('Enter');
  assert.deepEqual(control.selected, [1, 1]);
});

test('resultados permanecem acessíveis além dos primeiros vinte exercícios', () => {
  const extra = Array.from({length:30}, (_, i) => ({id:100+i,grupo_id:1,grupo:'Peito',nome:'Variação '+i}));
  const {$, search, key, control} = mount(extra);
  search('variacao');
  assert.equal($('resultadosBuscaCircuito').children.length, 30);
  for (let i = 0; i < 40; i++) key('ArrowDown');
  key('Enter');
  assert.deepEqual(control.selected, [129]);
});

test('alterar circuito substitui o bloco e atualiza rótulos, sem perder a ordem do plano', () => {
  const {$, control, search, key, submit, circuitos, ordem, statuses} = mount();
  $('adicionarCircuito').onclick();
  assert.equal($('tituloCircuito').textContent, 'Criar circuito');
  assert.equal(submit.textContent, 'Adicionar circuito ao plano');
  search('supino'); key('Enter');
  $('nomeCircuito').value = 'Circuito A';
  for (const [id, value] of Object.entries({voltasCircuito:2, tempoCircuito:30, descansoCircuito:10, descansoVoltas:50, descansoApos:70})) $(id).value = String(value);
  $('formCircuito').onsubmit({preventDefault(){}});
  assert.equal(circuitos.length, 1);
  assert.deepEqual(ordem, [{tipo:'circuito',index:0}]);
  assert.match(statuses.at(-1)[0], /Clique em Salvar plano para gravar/);
  search('rosca');
  control.abrirCircuito(0);
  assert.equal($('tituloCircuito').textContent, 'Alterar circuito');
  assert.equal(submit.textContent, 'Salvar circuito');
  assert.equal($('buscarExercicioCircuito').value, '');
  assert.equal($('resultadosBuscaCircuito').hidden, true);
  $('nomeCircuito').value = 'Circuito alterado';
  search('elevacao'); key('Enter');
  $('formCircuito').onsubmit({preventDefault(){}});
  assert.equal(circuitos.length, 1);
  assert.equal(circuitos[0].nome, 'Circuito alterado');
  assert.deepEqual(circuitos[0].exercicios, [1, 2]);
  assert.deepEqual([circuitos[0].voltas,circuitos[0].tempo,circuitos[0].descanso,circuitos[0].entreVoltas,circuitos[0].apos], [2,30,10,50,70]);
  assert.deepEqual(ordem, [{tipo:'circuito',index:0}]);
  assert.match(statuses.at(-1)[0], /Circuito alterado/);
  $('adicionarCircuito').onclick();
  assert.equal(submit.textContent, 'Adicionar circuito ao plano');
  assert.deepEqual(control.selected, []);
});
