'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { montarTreino } = require('../treino');

function circuito(extra = {}) {
  return {
    tipo: 'circuito', nome: 'A', tempo: 20, voltas: 2, descanso: 10,
    entreVoltas: 15, apos: 30, exercicios: [12, 11], ...extra
  };
}

function dia(extra = {}) {
  return {
    data: '2026-12-12', dia_semana: 5, plano: { id: '29', nome: 'Treino A' },
    preparacao_seg: 30, exercicios: [], blocos: [circuito()],
    catalogo: [
      { id: '11', nome: 'Remada' },
      { id: '12', nome: 'Supino', ultima_carga_unidade: 'kg', ultima_carga_kg: '7.50' }
    ],
    ...extra
  };
}

const filtrar = (treino, tipo) => treino.eventos.filter(e => e.tipo === tipo);

function validarRelogio(treino) {
  let ultimo = 0;
  let fimFala = 0;
  for (const e of treino.eventos) {
    assert.ok(e.emMs >= ultimo && e.emMs < treino.duracaoMs);
    ultimo = e.emMs;
    if (e.tipo === 'fala') {
      assert.ok(e.emMs >= fimFala && e.limiteMs > e.emMs && e.limiteMs <= treino.duracaoMs);
      fimFala = e.limiteMs;
    }
  }
  assert.equal(fimFala, treino.duracaoMs);
}

test('dia só de circuitos usa o catálogo, preserva a ordem e respeita os três descansos', () => {
  const dados = dia({ blocos: [circuito(), circuito({ voltas: 1, tempo: 12, exercicios: [11] })] });
  const original = structuredClone(dados);
  const treino = montarTreino(dados);
  assert.deepEqual(dados, original);
  assert.equal(treino.status, 'pronto');
  assert.equal(treino.primeiro, 'Supino');
  assert.equal(treino.nomePlano, 'Treino A');
  assert.deepEqual(treino.etapas.map(e => e.exercicioId), [12, 11, 12, 11, 11]);
  assert.deepEqual(treino.etapas.map(e => e.inicioMs), [30000, 60000, 95000, 125000, 175000]);
  assert.deepEqual(treino.etapas.map(e => e.descansoMs), [10000, 15000, 10000, 30000, 0]);
  assert.equal(treino.duracaoMs, 192000);
  const falas = filtrar(treino, 'fala');
  assert.match(falas[0].texto, /Prepare-se.*Supino.*7,5 quilos/);
  assert.match(falas.find(f => f.emMs === 50000).texto, /Próximo exercício, Remada/);
  assert.match(falas.find(f => f.emMs === 95000).texto, /Segunda de 2 voltas/);
  assert.match(falas.find(f => f.emMs === 145000).texto, /Circuito concluído.*Remada/);
  assert.match(falas.at(-1).texto, /Treino concluído/);
  assert.deepEqual(filtrar(treino, 'sino').map(e => e.batidas), [3, 2, 3, 2, 3, 2, 3, 2, 3, 2]);
  assert.deepEqual(filtrar(treino, 'bip').map(e => e.emMs / 1000), [
    27, 28, 29, 47, 48, 49, 57, 58, 59, 77, 78, 79, 92, 93, 94,
    112, 113, 114, 122, 123, 124, 142, 143, 144, 172, 173, 174, 184, 185, 186
  ]);
  validarRelogio(treino);
});

test('sem intervalo não cria tempo fictício, nem duplica sino no mesmo instante', () => {
  const treino = montarTreino(dia({
    preparacao_seg: 0,
    blocos: [circuito({ descanso: 0, entreVoltas: 0, tempo: 10 })]
  }));
  assert.equal(treino.etapas[0].inicioMs, 0);
  assert.deepEqual(treino.etapas.map(e => e.avisoMs), [0, 10000, 20000, 30000]);
  assert.deepEqual(filtrar(treino, 'sino').map(e => e.batidas), [3, 3, 3, 3, 2]);
  assert.match(filtrar(treino, 'fala')[1].texto, /Próximo exercício, Remada/);
  assert.equal(filtrar(treino, 'bip').length, 12);
  assert.equal(treino.duracaoMs, 45000);
  validarRelogio(treino);
});

test('intervalo menor que três segundos usa os segundos disponíveis sem deslocar a próxima etapa', () => {
  const treino = montarTreino(dia({
    preparacao_seg: undefined,
    blocos: [circuito({ tempo: 5, descanso: 2, voltas: 1 })]
  }));
  assert.deepEqual(filtrar(treino, 'bip').map(e => e.emMs / 1000), [27, 28, 29, 32, 33, 34, 35, 36, 39, 40, 41]);
  assert.equal(treino.etapas[1].inicioMs, 37000);
  assert.equal(filtrar(treino, 'fala').find(e => e.emMs === 35000).minima, 'Remada.');
  validarRelogio(treino);
});

test('carga mais recente tem prioridade, sem fabricar repetições em exercício por tempo', () => {
  const treino = montarTreino(dia({
    exercicios: [{ exercicio_id: '11', carga_kg: '8', carga_unidade: 'kg',
      ultima_carga_unidade: 'placas', ultima_carga_placas: 4, repeticoes: '99' }],
    blocos: [circuito({ exercicios: [11, { exercicio_id: 11, repeticoes: 8 }] })]
  }));
  assert.match(treino.eventos[0].texto, /4 placas/);
  assert.doesNotMatch(treino.eventos[0].texto, /quilos|99/);
  assert.match(treino.eventos.find(e => e.tipo === 'fala' && e.emMs === 50000).texto, /8 repetições/);
});

test('plano ausente, dia vazio ou treino sem duração não disparam áudio parcial', () => {
  for (const [status, dados] of [
    ['sem_plano', { plano: null, exercicios: [], blocos: [] }],
    ['sem_treino', dia({ blocos: [] })],
    ['sem_tempo', dia({ blocos: [], exercicios: [{ exercicio_id: 11, series: 3, repeticoes: '10' }] })],
    ['sem_tempo', dia({ blocos: [circuito(), { tipo: 'exercicio', exercicio_id: 11 }] })]
  ]) {
    const treino = montarTreino(dados);
    assert.equal(treino.status, status);
    assert.equal(treino.duracaoMs, 0);
    assert.deepEqual(treino.etapas, []);
    assert.deepEqual(treino.eventos, []);
  }
});

test('rejeita planos corrompidos e sequências grandes antes de renderizar', () => {
  assert.throws(() => montarTreino({}));
  for (const bloco of [
    circuito({ exercicios: [9] }), circuito({ tempo: 0 }), circuito({ entreVoltas: -1 }),
    circuito({ exercicios: [] }), circuito({ tempo: 999, voltas: 20 }),
    circuito({ voltas: 999, exercicios: Array(6).fill(11) })
  ]) assert.throws(() => montarTreino(dia({ blocos: [bloco] })));
});
