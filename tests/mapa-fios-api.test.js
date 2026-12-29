'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const rotas = require('../src/routes/maquinas/mapa-fios.routes');
const { criarEstrutura } = require('../src/services/maquinas/mapa-fios.service');

// O mesmo formato do arquivo JSON exportado pelo protótipo.
function mapa() {
  return {
    title: 'Comando principal',
    nodes: [
      { id: 'c1', name: 'CLP1', desc: 'Controlador', L: [], R: ['Q0.0', 'Q0.1'], x: -125, y: 13 },
      { id: 'c2', name: 'K1', desc: 'Módulo de relés', L: ['IN1', 'IN2'], R: ['OUT1'], x: 330, y: 67 }
    ],
    wires: [
      { id: 'f1', name: 'F01', c: 3, a: { id: 'c1', s: 'R', i: 1 }, b: { id: 'c2', s: 'L', i: 0 } }
    ]
  };
}

test('Mapa de fios — API com PostgreSQL em memória', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const pool = {
    query: async (sql, args) => {
      if (!args && sql.trim().replace(/;$/, '').includes(';')) return db.exec(sql);
      const result = await db.query(sql, args);
      return { ...result, rowCount: result.affectedRows || result.rows.length };
    }
  };
  await criarEstrutura(pool);
  const app = express();
  app.use('/api/maquinas', (req, res, next) => {
    req.adminUser = 'teste';
    next();
  }, rotas(pool));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;

  async function api(method, path, body, status = 200, headers = {}) {
    const response = await fetch(base + '/api/maquinas' + path, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await response.text();
    assert.equal(response.status, status, method + ' ' + path + ': ' + text.slice(0, 300));
    return JSON.parse(text);
  }
  const nova = nome => api('POST', '', { nome }, 201);
  const criar = (m, titulo) => api('POST', '/' + m.id + '/diagramas', { titulo }, 201);
  const url = (m, d) => '/' + m.id + '/diagramas/' + d.id;
  const obter = path => api('GET', path);

  await t.test('recusa gravações sem JSON, de outra origem e com nome vazio', async () => {
    const dados = { nome: 'Máquina' };
    await api('POST', '', dados, 403, { Origin: 'https://outra-origem.invalid' });
    await api('POST', '', dados, 415, { 'Content-Type': 'text/plain' });
    await api('POST', '', { nome: '   ' }, 400);
    assert.deepEqual((await obter('')).maquinas, []);
  });

  await t.test('mantém diagramas isolados por máquina e sobrevive à reinicialização do esquema', async () => {
    const a = await nova('Laminador');
    const b = await nova('Prensa');
    await api('POST', '', { nome: a.nome }, 409);
    const da = await criar(a, 'Comando');
    const db = await criar(b, 'Comando');
    const extra = await criar(a, 'Potência');
    const duplicado = await api('POST', '/' + a.id + '/diagramas', { titulo: 'comando' }, 409);
    assert.equal(duplicado.codigo, 'TITULO_DUPLICADO');
    assert.equal(da.versao, 1);
    const path = url(a, da);
    const outro = await obter(url(b, db));
    const inicial = await obter(path);
    assert.deepEqual(inicial.documento, { title: 'Comando', nodes: [], wires: [] });
    assert.equal(inicial.maquina_nome, 'Laminador');
    assert.equal(inicial.maquina_id, a.id);
    const documento = mapa();
    const salvo = await api('PUT', path, { versao: 1, documento });
    assert.equal(salvo.versao, 2);
    await api('GET', url(b, da), undefined, 404);
    await api('PUT', url(b, da), { versao: 2, documento: outro.documento }, 404);
    await api('PATCH', '/' + a.id, { nome: 'Laminador quente' });
    await criarEstrutura(pool);
    const atual = await obter(path);
    assert.equal(atual.maquina_nome, 'Laminador quente');
    assert.equal(atual.versao, 2);
    assert.deepEqual(atual.documento, documento);
    assert.deepEqual((await obter(url(b, db))).documento, outro.documento);
    assert.deepEqual((await obter(url(a, extra))).documento, { title: 'Potência', nodes: [], wires: [] });
    const { maquinas } = await obter('');
    const diagramas = maquinas.find(m => m.id === a.id).diagramas;
    assert.equal(diagramas.length, 2);
    const resumo = diagramas.find(d => d.id === da.id);
    assert.equal(resumo.titulo, documento.title);
    assert.equal(resumo.versao, 2);
    assert.equal(Number(resumo.componentes), 2);
    assert.equal(Number(resumo.fios), 1);
    assert.ok(resumo.atualizado_em);
    assert.equal(maquinas.find(m => m.id === b.id).diagramas.length, 1);
  });

  await t.test('aceita mapas maiores que o limite padrão de 100 KB do Express', async () => {
    const m = await nova('Linha de corte');
    const d = await criar(m, 'Painel');
    const path = url(m, d);
    const terminais = prefixo => Array.from({ length: 48 }, (_, i) => prefixo + String(i).padStart(3, '0'));
    const nodes = Array.from({ length: 145 }, (_, i) => ({
      id: 'bloco-' + i, name: 'X' + i, desc: 'Borne', x: i * 325, y: 0,
      L: terminais('IN'), R: terminais('OUT')
    }));
    const documento = { title: 'Painel', nodes, wires: [] };
    assert.ok(Buffer.byteLength(JSON.stringify(documento)) > 100 * 1024);
    await api('PUT', path, { versao: 1, documento });
    const atual = await obter(path);
    assert.deepEqual(atual.documento, documento);
  });

  await t.test('repetir um PUT já confirmado devolve a versão salva sem incrementá-la', async () => {
    const m = await nova('Calandra');
    const d = await criar(m, 'Painel');
    const path = url(m, d);
    const pedido = { versao: 1, documento: mapa() };
    const primeira = await api('PUT', path, pedido);
    const repetida = await api('PUT', path, pedido);
    assert.equal(primeira.versao, 2);
    assert.deepEqual(repetida, primeira);
    const atual = await obter(path);
    assert.equal(atual.versao, 2);
    assert.equal(atual.atualizado_em, primeira.atualizado_em);
    assert.deepEqual(atual.documento, pedido.documento);
  });

  await t.test('duas edições da mesma versão não sobrescrevem uma à outra', async () => {
    const m = await nova('Refiladora');
    const d = await criar(m, 'Painel');
    const path = url(m, d);
    const documento = mapa();
    await api('PUT', path, { versao: 1, documento });
    const atrasado = { ...documento, title: 'Alteração de outra aba' };
    const conflito = await api('PUT', path, { versao: 1, documento: atrasado }, 409);
    assert.equal(conflito.codigo, 'VERSAO_DIVERGENTE');
    const atual = await obter(path);
    assert.equal(atual.versao, 2);
    assert.deepEqual(atual.documento, documento);
  });

  await t.test('rejeita conexões inválidas sem modificar a última versão salva', async () => {
    const m = await nova('Torno');
    const d = await criar(m, 'Painel');
    const path = url(m, d);
    await api('PUT', path, { versao: 1, documento: mapa() });
    const mutacoes = [
      doc => { doc.nodes[1].id = doc.nodes[0].id; },
      doc => { doc.wires[0].a.id = 'inexistente'; },
      doc => { doc.wires[0].a.s = 'X'; },
      doc => { doc.wires[0].a.i = -1; },
      doc => { doc.wires[0].b.i = 2; },
      doc => { doc.wires[0].b = doc.wires[0].a; },
      doc => { doc.wires[0].c = 8; },
      doc => { const { a, b } = doc.wires[0]; doc.wires.push({ id: 'f2', name: 'F02', c: 1, a: b, b: a }); }
    ];
    for (const alterar of mutacoes) {
      const documento = mapa();
      alterar(documento);
      await api('PUT', path, { versao: 2, documento }, 400);
    }
    const atual = await obter(path);
    assert.equal(atual.versao, 2);
    assert.deepEqual(atual.documento, mapa());
  });
});
