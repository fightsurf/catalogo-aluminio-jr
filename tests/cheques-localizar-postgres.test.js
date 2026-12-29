'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createFixture } = require('./helpers/favorecidosPg.fixture');

test('localização de cheques consulta os filtros, encaminhamento atual, páginas e totais no PostgreSQL', async t => {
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
  assert.equal(numero.dados[0].numeroPedido, '0010');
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
  const faixa = await localizar({ valorInicial: '10,00', valorFinal: '1.234,56' });
  assert.deepEqual(codigos(faixa).sort(), [901, 990]);
  assert.equal(faixa.total, 2);
  assert.equal(faixa.valorTotal, 1244.56);
  assert.deepEqual(codigos(await localizar({ valorInicial: '1.234,56', valorFinal: '1234.56' })), [990]);
  assert.deepEqual(codigos(await localizar({ clienteId: '101' })), [901]);
  assert.deepEqual(codigos(await localizar({ clienteId: '102' })), [990]);
  assert.equal(arredondado.dados[0].situacao, 'Encaminhado');
  assert.equal(arredondado.dados[0].fornecedorEncaminhamento, '');
  assert.equal(arredondado.dados[0].chequeEncaminhadoData, null);
  assert.deepEqual(codigos(await localizar({ encaminhamentoInicial: fixture.today })), [901]);
  assert.deepEqual(codigos(await localizar({ encaminhamentoInicial: '2000-01-01', encaminhamentoFinal: fixture.today })), [901]);
  assert.deepEqual(codigos(await localizar({ encaminhamentoInicial: '2000-01-01' })), []);
  const first = await localizar({ numeroCheque: 'CH%_', limite: '1' });
  assert.equal(first.dados.length, 1);
  assert.equal(first.nextOffset, 1);
  assert.equal(first.total, 2);
  assert.equal(first.valorTotal, 1244.56);
  const second = await localizar({ numeroCheque: 'CH%_', limite: '1', offset: String(first.nextOffset) });
  assert.equal(second.dados.length, 1);
  assert.equal(second.nextOffset, null);
  assert.equal(second.total, 2);
  assert.equal(second.valorTotal, 1244.56);
  const beyond = await localizar({ numeroCheque: 'CH%_', limite: '1', offset: '99' });
  assert.equal(beyond.dados.length, 0);
  assert.equal(beyond.total, 2);
  assert.equal(beyond.valorTotal, 1244.56);
  assert.equal(beyond.nextOffset, null);
  const empty = await localizar({ numeroCheque: 'inexistente' });
  assert.equal(empty.total, 0);
  assert.equal(empty.valorTotal, 0);
  const exported = await cheques.exportarCheques({ numeroCheque: 'CH%_', limite: '1', offset: '99' });
  assert.deepEqual(codigos(exported).sort(), [901, 990]);
  assert.equal(exported.total, 2);
  assert.equal(exported.valorTotal, 1244.56);
  assert.deepEqual([...codigos(first), ...codigos(second)].sort(), [901, 990]);
  assert.deepEqual(codigos(await localizar({ numeroCheque: "' OR 1=1 --" })), []);
  await fixture.insert('GEORGE_VENDAS_PGTO', { CODIGO: 992, COD_VENDA: null, CONDICAO: 'C',
    NUMERO_CHEQUE: 'SEM-PEDIDO', PAGO: 'N', VALOR: '5', DATA_VENCIMENTO: fixture.today });
  const semPedido = await localizar({ numeroCheque: 'SEM-PEDIDO' });
  assert.equal(semPedido.dados[0].numeroPedido, '');
  const calls = fixture.calls.length;
  for (const invalid of [{}, { cliente: 'João', valor: '10' }, { valor: '1e3' },
    { encaminhamentoInicial: '2026-02-30' }, { encaminhamentoInicial: '2026-02-02', encaminhamentoFinal: '2026-02-01' },
    { titularCheque: ['João', 'Maria'] }, { limite: '101', cliente: 'José' }, { offset: '-1', cliente: 'José' },
    { valorInicial: '10' }, { valorFinal: '20' }, { valorInicial: '20', valorFinal: '10' },
    { valorInicial: '1e3', valorFinal: '2000' }, { valorInicial: '10', valorFinal: '20', valor: '15' },
    { clienteId: '101', cliente: 'José' }, { clienteId: '1 OR 1=1' }, { clienteId: '2147483648' }]) {
    await assert.rejects(localizar(invalid), error => error.status === 400);
  }
  assert.equal(fixture.calls.length, calls, 'filtro inválido deve falhar antes de acessar o banco');
  assert.ok(fixture.calls.some(call => call.sql === 'BEGIN READ ONLY'));
});

test('rota de localização exige autenticação e usa apenas o serviço PostgreSQL', async () => {
  let route, clientRoute, pdfRoute;
  const requireAuth = () => {};
  const router = Object.fromEntries(['get', 'post'].map(method => [method, (url, ...handlers) => {
    if (method === 'get' && url === '/localizar') route = handlers;
    if (method === 'get' && url === '/localizar/clientes') clientRoute = handlers;
    if (method === 'get' && url === '/localizar/pdf') pdfRoute = handlers;
  }]));
  const mod = { exports: {} };
  const deps = {
    express: { Router: () => router },
    '../../../controllers/legado/cheques/cheques.controller': { listarCheques() {} },
    '../../../services/legado/postgres-leitura/query': {},
    '../../../services/legado/postgres-leitura/cadastros.service': {
      async listarClientesPorNome(nome) { return [{ favorecido: 101, nome }]; }
    },
    '../../../services/pedidos/pagamentos-v2-escrita.service': {},
    '../../../middlewares/adminAuth.middleware': { requireAuth },
    '../../../services/legado/postgres-leitura/cheques.service': {
      async localizarCheques(query) {
        if (!query.numeroCheque) throw Object.assign(Error('Filtro inválido'), { status: 400 });
        return { dados: [{ numeroCheque: query.numeroCheque }], nextOffset: null };
      },
      async exportarCheques(query) {
        if (!query.numeroCheque) throw Object.assign(Error('Filtro inválido'), { status: 400 });
        return { dados: [{ numeroCheque: query.numeroCheque }], total: 1, valorTotal: 10 };
      }
    },
    '../../../services/legado/cheques/chequesPdf.service': {
      gerarPdfCheques({ dados, filtros, quantidade, valorTotal }) {
        assert.equal(dados[0].numeroCheque, filtros.numeroCheque);
        assert.equal(quantidade, 1);
        assert.equal(valorTotal, 10);
        return Buffer.from('%PDF-1.4');
      }
    }
  };
  new Function('require', 'module', 'exports', 'console', fs.readFileSync(path.join(__dirname,
    '../src/routes/legado/cheques/cheques.routes.js'), 'utf8'))(name => {
    assert.ok(deps[name], 'dependência inesperada'); return deps[name];
  }, mod, mod.exports, { info() {}, error() {} });
  assert.equal(route[0], requireAuth);
  assert.equal(clientRoute[0], requireAuth);
  assert.equal(pdfRoute[0], requireAuth);
  async function request(query, selectedRoute = route) {
    const result = { status: 200, body: null };
    await selectedRoute[1]({ query }, {
      json(body) { result.body = body; },
      status(code) { result.status = code; return this; },
      set(key, value) { result[key] = value; return this; },
      type(type) { result.type = type; return this; },
      attachment(filename) { result.filename = filename; return this; },
      send(body) { result.body = body; return this; }
    });
    return result;
  }
  const valid = await request({ numeroCheque: '123' });
  assert.equal(valid.status, 200);
  assert.deepEqual(valid.body, { success: true, dados: [{ numeroCheque: '123' }], nextOffset: null });
  const invalid = await request({});
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.success, false);
  const clients = await request({ nome: 'Jo' }, clientRoute);
  assert.deepEqual(clients.body, { success: true, dados: [{ favorecido: 101, nome: 'Jo' }] });
  assert.equal((await request({ nome: ['Jo', 'Ma'] }, clientRoute)).status, 400);
  const pdf = await request({ numeroCheque: '123' }, pdfRoute);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.type, 'application/pdf');
  assert.equal(pdf.filename, 'cheques-localizados.pdf');
  assert.equal(pdf.body.toString(), '%PDF-1.4');
  assert.equal(pdf['Cache-Control'], 'no-store');
  assert.equal((await request({}, pdfRoute)).status, 400);
});
