'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../src/services/avn/avn-treinos-validacao');

const source = fs.readFileSync(path.join(__dirname, '../src/routes/avn/avn-treinos.routes.js'), 'utf8');
const tableStart = source.indexOf('async function garantirBlocosMontador(');
const tableEnd = source.indexOf('function validarBlocosMontador(', tableStart);
const start = source.indexOf('async function alterarBlocosDiaMontador(');
const end = source.indexOf("router.post('/planos',route", start);
assert.ok(tableStart >= 0 && tableEnd > tableStart && start >= 0 && end > start);
const insertPath = '/planos/:id/dias/:dia/exercicios';
const movePath = insertPath + '/mover';
const copy = value => JSON.parse(JSON.stringify(value));

function exercicio(id, extra = {}) {
  return {tipo:'exercicio',exercicio_id:id,series:3,repeticoes:'10',carga_kg:null,descanso_seg:60,...extra};
}
function circuito(nome) {
  return {tipo:'circuito',nome,voltas:3,tempo:45,descanso:15,entreVoltas:70,apos:100,exercicios:[5,6,5],extraPreservado:{valor:nome}};
}

function mount({blocos = [exercicio(1), circuito('A'), exercicio(2), circuito('B')], itens, failInsert = false} = {}) {
  const dias = blocos === null ? null : Array.from({length:7}, (_, dia_semana) => ({dia_semana,blocos:dia_semana === 0 ? copy(blocos) : dia_semana === 1 ? [circuito('Outro dia')] : []}));
  let state = {
    dias,
    itens: copy(itens || (blocos || [exercicio(1), exercicio(2)]).filter(b => b.tipo === 'exercicio').map((b, i) => ({id:101+i,posicao:i,exercicio_id:b.exercicio_id}))),
    updated:false,
  };
  let before;
  let released = false;
  const queries = [];
  const rows = values => ({rows:copy(values),rowCount:values.length});
  const client = {
    async query(sql, params = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      queries.push({sql:q,params:copy(params)});
      if (q === 'BEGIN') { before = copy(state); return rows([]); }
      if (q === 'ROLLBACK') { state = before; return rows([]); }
      if (q === 'COMMIT') { before = null; return rows([]); }
      assert.ok(before, 'Todas as consultas e gravações permanecem na transação');
      if (q.startsWith('CREATE TABLE IF NOT EXISTS public.avn_plano_blocos_montador')) return rows([]);
      if (q.startsWith('SELECT id FROM public.avn_planos_treino')) return rows(String(params[0]) === '10' && String(params[1]) === '7' ? [{id:10}] : []);
      if (q.startsWith('SELECT id FROM public.avn_exercicios')) return rows([{id:Number(params[0])}]);
      if (q.startsWith('SELECT id FROM public.avn_plano_dias')) return rows([{id:20}]);
      if (q.startsWith('SELECT id,posicao,exercicio_id FROM public.avn_plano_itens')) {
        const sorted = [...state.itens].sort((a, b) => a.posicao - b.posicao);
        return rows(q.includes('DESC') ? sorted.reverse() : sorted);
      }
      if (q.startsWith('SELECT dias FROM public.avn_plano_blocos_montador')) return rows(state.dias === null ? [] : [{dias:state.dias}]);
      if (q.startsWith('UPDATE public.avn_plano_blocos_montador SET dias=')) { state.dias = JSON.parse(params[1]); return rows([]); }
      if (q.startsWith('UPDATE public.avn_plano_itens SET posicao=posicao+1')) {
        const item = state.itens.find(i => i.id === params[0]);
        assert.ok(!state.itens.some(i => i !== item && i.posicao === item.posicao + 1), 'Posição única preservada');
        item.posicao++;
        return rows([]);
      }
      if (q.startsWith('UPDATE public.avn_plano_itens SET posicao=$1')) {
        const item = state.itens.find(i => i.id === params[1]);
        assert.ok(!state.itens.some(i => i !== item && i.posicao === Number(params[0])), 'Posição única preservada');
        item.posicao = Number(params[0]);
        return rows([]);
      }
      if (q.startsWith('INSERT INTO public.avn_plano_itens')) {
        if (failInsert) throw new Error('Falha simulada na gravação do item');
        const id = 1000 + state.itens.length;
        assert.ok(!state.itens.some(i => i.posicao === params[2]), 'Posição única preservada');
        state.itens.push({id,posicao:params[2],exercicio_id:Number(params[1]),series:3,repeticoes:'10',carga_kg:null,carga_unidade:'kg',carga_placas:null,descanso_seg:60,observacoes:''});
        return rows([{id}]);
      }
      if (q.startsWith('UPDATE public.avn_planos_treino SET atualizado_em')) { state.updated = true; return rows([]); }
      throw new Error('Consulta inesperada: ' + q);
    },
    release() { released = true; },
  };
  const routes = new Map();
  const router = {post:(url, handler) => routes.set(url, handler)};
  new Function('router', 'route', 'pool', 'V', 'ensureCarga', source.slice(tableStart, tableEnd) + source.slice(start, end))(
    router, fn => fn, {connect:async() => client}, V, async() => {}
  );
  async function request(url, body) {
    const response = {code:200,status(code){this.code=code;return this;},json(value){this.body=value;return this;}};
    await routes.get(url)({params:{id:'10',dia:'0'},body:{usuario_id:7,...body}}, response);
    return response;
  }
  return {request,queries,get state(){return copy(state);},get released(){return released;}};
}

test('inserção mantém nova posição tradicional, circuitos intactos e demais dias', async () => {
  const app = mount();
  const before = app.state;
  const response = await app.request(insertPath, {exercicio_id:9,posicao:1});
  assert.equal(response.code, 201);
  const blocos = app.state.dias[0].blocos;
  assert.deepEqual(blocos.map(b => b.tipo === 'exercicio' ? b.exercicio_id : b.nome), [1,9,'A',2,'B']);
  assert.deepEqual(blocos.filter(b => b.tipo === 'circuito'), before.dias[0].blocos.filter(b => b.tipo === 'circuito'));
  assert.deepEqual(app.state.dias.slice(1), before.dias.slice(1));
  assert.deepEqual(app.state.itens.sort((a,b) => a.posicao-b.posicao).map(i => i.exercicio_id), [1,9,2]);
  assert.equal(blocos[1].descanso_seg, 60);
  assert.equal(blocos[1].series, 3);
  assert.equal(app.queries.at(-1).sql, 'COMMIT');
  assert.equal(app.released, true);
});

test('inserção na posição zero preserva circuito inicial e entra antes do primeiro tradicional', async () => {
  const app = mount({blocos:[circuito('Inicial'),exercicio(1),circuito('Final')]});
  await app.request(insertPath, {exercicio_id:9,posicao:0});
  assert.deepEqual(app.state.dias[0].blocos.map(b => b.tipo === 'exercicio' ? b.exercicio_id : b.nome), ['Inicial',9,1,'Final']);
});

test('dia somente de circuitos aceita primeiro tradicional sem remover circuitos', async () => {
  const app = mount({blocos:[circuito('A'),circuito('B')]});
  const before = app.state;
  await app.request(insertPath, {exercicio_id:9,posicao:0});
  assert.deepEqual(app.state.dias[0].blocos.slice(1), before.dias[0].blocos);
  assert.equal(app.state.dias[0].blocos[0].exercicio_id, 9);
});

test('mover troca blocos tradicionais completos e conserva slots dos circuitos', async () => {
  const app = mount({blocos:[circuito('Inicial'),exercicio(1,{series:2,observacoes:'Primeiro'}),circuito('Meio'),exercicio(2,{series:5,observacoes:'Segundo'}),circuito('Final')]});
  const before = app.state;
  const response = await app.request(movePath, {indice:0,direcao:1,plano_item_id:101,posicao_atual:0});
  assert.equal(response.code, 200);
  const blocos = app.state.dias[0].blocos;
  for (const index of [0,2,4]) assert.deepEqual(blocos[index], before.dias[0].blocos[index]);
  assert.deepEqual(blocos[1], before.dias[0].blocos[3]);
  assert.deepEqual(blocos[3], before.dias[0].blocos[1]);
  assert.deepEqual(app.state.dias.slice(1), before.dias.slice(1));
  assert.deepEqual(app.state.itens.sort((a,b) => a.posicao-b.posicao).map(i => i.exercicio_id), [2,1]);
});

test('movimento de exercícios repetidos preserva parâmetros de cada ocorrência', async () => {
  const app = mount({blocos:[exercicio(1,{series:2}),circuito('A'),exercicio(1,{series:5})]});
  await app.request(movePath, {indice:1,direcao:-1,plano_item_id:102,posicao_atual:1});
  assert.deepEqual(app.state.dias[0].blocos.filter(b => b.tipo === 'exercicio').map(b => b.series), [5,2]);
  assert.deepEqual(app.state.itens.sort((a,b) => a.posicao-b.posicao).map(i => i.id), [102,101]);
});

test('limite de cinquenta inclui circuitos e rejeita inserção sem gravar parcialmente', async () => {
  const app = mount({blocos:[exercicio(1),...Array.from({length:49}, (_, i) => circuito('C'+i))]});
  const before = app.state;
  await assert.rejects(app.request(insertPath, {exercicio_id:9,posicao:1}), error => error.status === 400 && error.message.includes('50 blocos'));
  assert.deepEqual(app.state, before);
  assert.equal(app.queries.at(-1).sql, 'ROLLBACK');
  assert.equal(app.released, true);
});

test('falha de gravação do item reverte também atualização dos blocos', async () => {
  const app = mount({failInsert:true});
  const before = app.state;
  await assert.rejects(app.request(insertPath, {exercicio_id:9,posicao:1}), /Falha simulada/);
  assert.ok(app.queries.some(q => q.sql.startsWith('UPDATE public.avn_plano_blocos_montador')));
  assert.deepEqual(app.state, before);
  assert.equal(app.queries.at(-1).sql, 'ROLLBACK');
});

test('planos legados permanecem sem blocos ao inserir e reordenar', async () => {
  const app = mount({blocos:null});
  await app.request(insertPath, {exercicio_id:9,posicao:1});
  await app.request(movePath, {indice:0,direcao:1,plano_item_id:101,posicao_atual:0});
  assert.equal(app.state.dias, null);
  assert.deepEqual(app.state.itens.sort((a,b) => a.posicao-b.posicao).map(i => i.exercicio_id), [9,1,2]);
  assert.ok(!app.queries.some(q => q.sql.startsWith('UPDATE public.avn_plano_blocos_montador')));
});

test('blocos previamente inconsistentes e ordem concorrente retornam conflito sem alteração', async () => {
  const app = mount({itens:[{id:101,posicao:0,exercicio_id:2},{id:102,posicao:1,exercicio_id:1}]});
  const before = app.state;
  await assert.rejects(app.request(insertPath, {exercicio_id:9,posicao:1}), error => error.status === 409);
  assert.deepEqual(app.state, before);
  await assert.rejects(app.request(movePath, {indice:0,direcao:1,plano_item_id:102,posicao_atual:0}), error => error.status === 409);
  assert.deepEqual(app.state, before);
});
