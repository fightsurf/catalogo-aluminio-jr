'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createFixture } = require('./helpers/favorecidosPg.fixture');

test('localização de cheques consulta os cinco filtros, encaminhamento atual e páginas no PostgreSQL', async t => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const cheques = fixture.loadService('cheques', { 'node:crypto': crypto });
  // Dois vínculos históricos não devem resultar em duas linhas do mesmo cheque.
  await fixture.insert('GEORGE_CHEQUES_ESCOLHA', { CODIGO: 71, CARRADA_PEDIDOS_PGTO_COD: 901, CHEQUE_ENCAMINHA_COD: 60 });
  await fixture.insert('GEORGE_VENDAS_PGTO', { CODIGO: 990, COD_VENDA: 501, CONDICAO: 'C', PAGO: 'C',
    NUMERO_CHEQUE: 'CH%_002', TITULAR_CHEQUE: 'Outro Titular', VALOR: '1234.559999', DATA_VENCIMENTO: fixture.today });
  await fixture.insert('GEORGE_VENDAS_PGTO', { CODIGO: 991, COD_VENDA: 501, CONDICAO: 'P', PAGO: 'S',
    NUMERO_CHEQUE: 'CH%_001', TITULAR_CHEQUE: 'Titular João', VALOR: '10', DATA_VENCIMENTO: fixture.today });
  const localizar = filtros => cheques.localizarCheques(filtros);
  const codigos = result => Array.from(result.dados, row => row.codigo);
  const numero = await localizar({ numeroCheque: 'ch%_001' });
  assert.deepEqual(codigos(numero), [901]);
  assert.equal(numero.dados[0].cliente, "José %_D'Ávila");
  assert.equal(numero.dados[0].fornecedorEncaminhamento, 'Fornecedor inativo com cheque');
  assert.ok(String(numero.dados[0].chequeEncaminhadoData).includes(fixture.today) || numero.dados[0].chequeEncaminhadoData.toISOString().startsWith(fixture.today));
  assert.equal(numero.dados[0].titularCheque, 'Titular João');
  assert.equal(numero.dados[0].valor, 10);
  assert.deepEqual(codigos(await localizar({ cliente: "%_D'ÁVILA" })), [901]);
  assert.deepEqual(codigos(await localizar({ titularCheque: 'titular joão' })), [901]);
  assert.deepEqual(codigos(await localizar({ valor: '10,00' })), [901]);
  const arredondado = await localizar({ valor: '1.234,56' });
  assert.deepEqual(codigos(arredondado), [990]);
  assert.equal(arredondado.dados[0].situacao, 'Encaminhado');
  assert.equal(arredondado.dados[0].fornecedorEncaminhamento, '');
  assert.equal(arredondado.dados[0].chequeEncaminhadoData, null);
  assert.deepEqual(codigos(await localizar({ encaminhamentoInicial: fixture.today })), [901]);
  assert.deepEqual(codigos(await localizar({ encaminhamentoInicial: '2000-01-01', encaminhamentoFinal: fixture.today })), [901]);
  assert.deepEqual(codigos(await localizar({ encaminhamentoInicial: '2000-01-01' })), []);
  const first = await localizar({ numeroCheque: 'CH%_', limite: '1' });
  assert.equal(first.dados.length, 1);
  assert.equal(first.nextOffset, 1);
  const second = await localizar({ numeroCheque: 'CH%_', limite: '1', offset: String(first.nextOffset) });
  assert.equal(second.dados.length, 1);
  assert.equal(second.nextOffset, null);
  assert.deepEqual([...codigos(first), ...codigos(second)].sort(), [901, 990]);
  assert.deepEqual(codigos(await localizar({ numeroCheque: "' OR 1=1 --" })), []);
  const calls = fixture.calls.length;
  for (const invalid of [{}, { cliente: 'João', valor: '10' }, { valor: '1e3' },
    { encaminhamentoInicial: '2026-02-30' }, { encaminhamentoInicial: '2026-02-02', encaminhamentoFinal: '2026-02-01' },
    { titularCheque: ['João', 'Maria'] }, { limite: '101', cliente: 'José' }, { offset: '-1', cliente: 'José' }]) {
    await assert.rejects(localizar(invalid), error => error.status === 400);
  }
  assert.equal(fixture.calls.length, calls, 'filtro inválido deve falhar antes de acessar o banco');
  assert.ok(fixture.calls.some(call => call.sql === 'BEGIN READ ONLY'));
});

test('rota de localização exige autenticação e usa apenas o serviço PostgreSQL', async () => {
  let route;
  const requireAuth = () => {};
  const router = Object.fromEntries(['get', 'post'].map(method => [method, (url, ...handlers) => {
    if (method === 'get' && url === '/localizar') route = handlers;
  }]));
  const mod = { exports: {} };
  const deps = {
    express: { Router: () => router },
    '../../../controllers/legado/cheques/cheques.controller': { listarCheques() {} },
    '../../../services/legado/postgres-leitura/query': {},
    '../../../services/legado/postgres-leitura/cadastros.service': {},
    '../../../services/pedidos/pagamentos-v2-escrita.service': {},
    '../../../middlewares/adminAuth.middleware': { requireAuth },
    '../../../services/legado/postgres-leitura/cheques.service': {
      async localizarCheques(query) {
        if (!query.numeroCheque) throw Object.assign(Error('Filtro inválido'), { status: 400 });
        return { dados: [{ numeroCheque: query.numeroCheque }], nextOffset: null };
      }
    }
  };
  new Function('require', 'module', 'exports', 'console', fs.readFileSync(path.join(__dirname,
    '../src/routes/legado/cheques/cheques.routes.js'), 'utf8'))(name => {
    assert.ok(deps[name], 'dependência inesperada'); return deps[name];
  }, mod, mod.exports, { info() {}, error() {} });
  assert.equal(route[0], requireAuth);
  async function request(query) {
    const result = { status: 200, body: null };
    await route[1]({ query }, { json(body) { result.body = body; }, status(code) { result.status = code; return this; } });
    return result;
  }
  const valid = await request({ numeroCheque: '123' });
  assert.equal(valid.status, 200);
  assert.deepEqual(valid.body, { success: true, dados: [{ numeroCheque: '123' }], nextOffset: null });
  const invalid = await request({});
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.success, false);
});
