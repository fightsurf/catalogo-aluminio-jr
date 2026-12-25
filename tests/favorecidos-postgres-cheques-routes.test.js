'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFixture } = require('./helpers/favorecidosPg.fixture');
const { assertReadOnly } = require('../src/services/legado/postgres-leitura/dispatcher');

test('encaminhamentos consultam fornecedor e cliente no PostgreSQL, com paginação e proteção de escrita', async t => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const handlers = new Map();
  const router = Object.fromEntries(['get', 'post'].map(method => [method, (url, ...callbacks) => handlers.set(method + ' ' + url, callbacks.at(-1))]));
  const deps = {
    express: { Router: () => router },
    '../../../controllers/legado/cheques/cheques.controller': { listarCheques() {} },
    '../../../services/legado/postgres-leitura/query': fixture.executor,
    '../../../services/legado/postgres-leitura/cadastros.service': fixture.loadService('cadastros'),
    '../../../services/legado/legadoBridge.service': { post: async (url) => assertReadOnly('POST', url) },
    '../../../middlewares/adminAuth.middleware': { requireAuth() {} }
  };
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', 'console', fs.readFileSync(path.join(__dirname,
    '../src/routes/legado/cheques/cheques.routes.js'), 'utf8'))(
    name => { assert.ok(deps[name], 'dependência conhecida, sem terminal remoto'); return deps[name]; },
    mod, mod.exports, { info() {}, error() {} }
  );
  async function request(method, url, { params = {}, query = {}, body = {} } = {}) {
    const response = { statusCode: 200, body: null };
    const res = { status(code) { response.statusCode = code; return this; }, json(body) { response.body = body; return this; } };
    await handlers.get(method + ' ' + url)({ params, query, body, is: () => true }, res);
    return response;
  }
  const suppliers = await request('get', '/encaminhamentos/fornecedores');
  assert.equal(suppliers.statusCode, 200);
  assert.deepEqual(suppliers.body.dados.map(row => row.id), [301]);
  const groups = await request('get', '/encaminhamentos');
  assert.equal(groups.statusCode, 200, JSON.stringify(groups.body));
  assert.equal(groups.body.success, true);
  assert.ok(groups.body.dados.length > 0);
  const group = groups.body.dados[0];
  assert.equal(typeof group.supplier, 'string');
  assert.equal(typeof group.total, 'number');
  const details = await request('get', '/encaminhamentos/:codigo', { params: { codigo: group.id }, query: { offset: '0' } });
  assert.equal(details.statusCode, 200, JSON.stringify(details.body));
  assert.equal(details.body.success, true);
  const invalid = await request('get', '/encaminhamentos/:codigo', { params: { codigo: '1 OR 1=1' } });
  assert.equal(invalid.statusCode, 400);
  const blocked = await request('post', '/encaminhamentos', { body: {
    data: '2026-12-25', fornecedorId: 301, observacao: '', cheques: [1]
  } });
  assert.equal(blocked.statusCode, 409);
  assert.match(blocked.body.message, /suspensas/);
});
