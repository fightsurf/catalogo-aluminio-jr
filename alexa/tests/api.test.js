'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const express = require('express');
const { vinculos, pagina } = require('../vinculo');
const { montarTreino } = require('../treino');

const raiz = join(__dirname, '../../src');
const base = '/api/avn/treinos-mobile';
const rota = base + '/alexa/treino-dia';
const cadastro = '/avn-alexa/vincular';

// No banco, este sábado tem apenas um circuito. O catálogo é retornado em ordem inversa.
function banco() {
  const resultado = rows => ({ rows, rowCount: rows.length });
  let dispositivo;
  const consultas = [];
  async function query(sql, p = []) {
    const q = sql.trim().replace(/\s+/g, ' ');
    consultas.push(q);
    if (q.startsWith('ALTER TABLE')) return resultado([]);
    if (q.startsWith('INSERT INTO public.avn_treino_mobile_dispositivos')) {
      assert.match(q, /'AVN-ALEXA:/);
      dispositivo = { hash: p[1], usuario_id: p[0], nome: 'AVN-ALEXA:Treino AVN', id: '25' };
      return resultado([dispositivo]);
    }
    if (q.startsWith('UPDATE public.avn_treino_mobile_dispositivos SET revogado_em')) {
      assert.match(q, /nome LIKE 'AVN-ALEXA:%'/);
      if (dispositivo?.id === p[0]) dispositivo.revogado = true;
      return resultado([]);
    }
    if (q.includes('FROM public.avn_treino_mobile_dispositivos')) {
      assert.match(q, /token_hash=\$1 AND revogado_em IS NULL/);
      return resultado(dispositivo && !dispositivo.revogado && dispositivo.hash === p[0] ? [dispositivo] : []);
    }
    if (q.includes('FROM public.avn_planos_treino ')) {
      assert.match(q, /usuario_id=\$1 AND ativo=TRUE/);
      assert.match(q, /ORDER BY atualizado_em DESC,id DESC LIMIT 1/);
      assert.equal(p[0], '7');
      return resultado(p[1] === null || p[1] === '4' ? [{ id: '4', nome: 'Meu circuito' }] : []);
    }
    if (q.includes('FROM public.avn_plano_dias ')) {
      assert.deepEqual(p, ['4', 5]);
      return resultado([]);
    }
    if (q.startsWith('SELECT to_regclass(')) return resultado([{ tabela: 'avn_plano_blocos_montador' }]);
    if (q.includes('FROM public.avn_plano_blocos_montador ')) {
      assert.deepEqual(p, ['4', '7']);
      return resultado([{ dias: [{ dia_semana: 0, blocos: [] }, { dia_semana: 5, blocos: [
        { tipo: 'circuito', nome: 'Sábado', voltas: 2, tempo: 40,
          descanso: 12, entreVoltas: 30, apos: 45, exercicios: [11, 12] }
      ] }] }]);
    }
    if (q.includes('FROM public.avn_exercicios ')) {
      assert.deepEqual(p, [[11, 12]]);
      return resultado([{ id: '12', nome: 'Puxada' }, { id: '11', nome: 'Remada' }]);
    }
    if (q.startsWith('WITH cargas AS')) {
      assert.deepEqual(p, ['7']);
      return resultado([
        { exercicio_id: '11', carga_unidade: 'kg', carga_kg: '12.5', carga_placas: null },
        { exercicio_id: '12', carga_unidade: 'placas', carga_kg: null, carga_placas: 5 },
        { exercicio_id: '95', carga_unidade: 'kg', carga_kg: 99 }
      ]);
    }
    throw new Error('SQL imprevisto ' + q);
  }
  return { query, consultas };
}

function carregar(arquivo, pool) {
  // Domingo em UTC, ainda sábado na Paraíba.
  class Relogio extends Date {
    constructor(...args) { super(...(args.length ? args : ['2026-12-13T02:59:59Z'])); }
  }
  const importar = nome => {
    if (nome === 'express' || nome.startsWith('node:')) return require(nome);
    if (nome === '../../../db/connection') return pool;
    if (nome.endsWith('/avn-treinos-validacao')) return require(join(raiz, 'services/avn/avn-treinos-validacao'));
    if (nome.endsWith('/avn-treinos-ultimas-cargas.service'))
      return carregar('services/avn/avn-treinos-ultimas-cargas.service.js', pool);
    if (nome.endsWith('/avn-treinos-carga.service')) return async () => {};
    if (nome === './avn-hidratacao.routes') return { mobile: express.Router() };
    if (nome.startsWith('./avn-')) return express.Router();
    if (nome === 'sharp' || nome.startsWith('../../services/avn/')) return {};
    throw new Error('Dependência inesperada ' + nome);
  };
  const mod = { exports: {} };
  const fonte = readFileSync(join(raiz, arquivo), 'utf8');
  new Function('require', 'module', 'exports', 'Date', fonte)(importar, mod, mod.exports, Relogio);
  return mod.exports;
}

async function iniciar(t) {
  const pool = banco();
  const app = express();
  const vinculo = vinculos(pool, 's'.repeat(32));
  const token = vinculo.chave({ application: { applicationId: 'skill' },
    user: { userId: 'conta' }, device: { deviceId: 'echo' } });
  app.use(base, carregar('routes/avn/avn-treino-mobile.routes.js', pool).mobile);
  const servidor = app.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  t.after(() => new Promise(resolve => servidor.close(resolve)));
  const origem = 'http://127.0.0.1:' + servidor.address().port;
  pagina(app, { pool, origem, vinculo, requireAuth: (_req, _res, next) => next() });
  const post = body => fetch(origem + cadastro, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Origin: origem } });
  const pedir = (caminho = rota, method = 'GET', chave = token) => fetch(origem + caminho,
    { method, headers: chave ? { Authorization: 'Bearer ' + chave } : {} });
  const registro = { codigo: vinculo.codigo(token), usuario: '7' };
  assert.equal((await post(registro)).status, 204);
  return { post, registro, pedir, pool, token, vinculo };
}

test('credencial do Echo permite apenas a consulta, e a revogação tem efeito imediato', async t => {
  const { pedir, post, registro, pool, token, vinculo } = await iniciar(t);
  assert.equal((await post(registro)).status, 400);
  assert.equal((await pedir(rota, 'GET', null)).status, 401);
  assert.equal((await pedir(rota, 'GET', 'z'.repeat(43))).status, 401);
  assert.equal((await pedir(rota, 'POST')).status, 403);
  for (const suffix of ['/execucoes', '/relogio/autorizar']) {
    assert.equal((await pedir(base + suffix, 'POST')).status, 403);
  }
  assert.equal((await pedir(base + '/planos')).status, 403);
  assert.equal((await pedir(base + '/nutricao')).status, 403);
  assert.ok(await vinculo.verificar(token));
  assert.equal((await post({ revogar: '25' })).status, 204);
  assert.equal(await vinculo.verificar(token), null);
  assert.equal((await pedir()).status, 401);
  assert.ok(!pool.consultas.some(q => q.includes('FROM public.avn_planos_treino')));
});

test('rota real e roteiro resolvem o dia local e as cargas de exercícios só de circuito', async t => {
  const { pedir } = await iniciar(t);
  const resposta = await pedir(rota + '?usuario_id=999');
  assert.equal(resposta.status, 200);
  assert.equal(resposta.headers.get('cache-control'), 'no-store');
  const dia = await resposta.json();
  assert.equal(dia.data, '2026-12-12');
  assert.equal(dia.dia_semana, 5);
  assert.deepEqual(dia.exercicios, []);
  assert.equal(dia.catalogo.length, 2);
  const roteiro = montarTreino(dia);
  assert.equal(roteiro.status, 'pronto');
  assert.deepEqual(roteiro.etapas.map(e => [e.nome, e.carga, e.inicioMs]), [
    ['Remada', '12,5 quilos', 30000], ['Puxada', '5 placas', 82000],
    ['Remada', '12,5 quilos', 152000], ['Puxada', '5 placas', 204000]
  ]);
  const falas = roteiro.eventos.filter(e => e.tipo === 'fala').map(e => e.texto).join(' ');
  assert.match(falas, /12,5 quilos/);
  assert.match(falas, /5 placas/);
  assert.doesNotMatch(falas, /99 quilos/);
});
