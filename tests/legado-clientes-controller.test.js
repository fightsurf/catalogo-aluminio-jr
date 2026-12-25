'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { criarControlador } = require('../src/controllers/legado/clientes/clientes.controller');

function resposta() {
  return {
    statusCode: 200,
    payload: undefined,
    status(value) { this.statusCode = value; return this; },
    json(value) { this.payload = value; return this; }
  };
}

test('lista mantém envelope e repassa os filtros; detalhe mantém o identificador solicitado', async () => {
  const cliente = { favorecido: 42, nome: 'CLIENTE FICTÍCIO', razao: '', codigo: '00042', telefonePrincipal: '', cidade: '', uf: '', ativo: true, desativado: 'N' };
  const filtros = { nome: 'ficticio', status: 'todos' };
  const controller = criarControlador({ service: {
    listarClientes: async recebido => { assert.strictEqual(recebido, filtros); return [cliente]; },
    buscarCliente: async id => { assert.equal(id, '00042'); return cliente; }
  } });
  const lista = resposta();
  await controller.listarClientes({ query: filtros }, lista);
  assert.equal(lista.statusCode, 200);
  assert.deepEqual(lista.payload, { sucesso: true, total: 1, dados: [cliente] });
  const detalhe = resposta();
  await controller.buscarCliente({ params: { favorecido: '00042' } }, detalhe);
  assert.equal(detalhe.statusCode, 200);
  assert.deepEqual(detalhe.payload, { sucesso: true, dado: cliente });
});

test('cliente ausente retorna 404; identificador inválido retorna 400', async () => {
  const controller = criarControlador({ service: {
    buscarCliente: async id => {
      if (id === 'inválido') throw Object.assign(new Error('detalhe interno'), { code: 'CLIENTE_ID_INVALIDO' });
      return null;
    }
  } });
  const ausente = resposta();
  await controller.buscarCliente({ params: { favorecido: '43' } }, ausente);
  assert.equal(ausente.statusCode, 404);
  assert.equal(ausente.payload.erro, 'Cliente não encontrado.');
  const invalido = resposta();
  await controller.buscarCliente({ params: { favorecido: 'inválido' } }, invalido);
  assert.equal(invalido.statusCode, 400);
  assert.equal(invalido.payload.erro, 'Favorecido inválido.');
});

test('indisponibilidade do banco retorna 503 sem revelar exceção nem valores no log', async () => {
  const logs = [];
  const secreto = 'VALOR_PRIVADO_FICTICIO';
  const falhar = async () => { throw Object.assign(new Error(secreto), { code: 'CLIENTES_INDISPONIVEIS', detail: secreto }); };
  const controller = criarControlador({ service: { listarClientes: falhar, buscarCliente: falhar }, logger: { error: (...args) => logs.push(args) } });
  for (const metodo of ['listarClientes', 'buscarCliente']) {
    const res = resposta();
    await controller[metodo]({ params: { favorecido: '42' }, query: {} }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.payload.codigo, 'CLIENTES_INDISPONIVEIS');
    assert.ok(!JSON.stringify(res.payload).includes(secreto));
  }
  assert.equal(logs.length, 2);
  assert.ok(!JSON.stringify(logs).includes(secreto));
});

test('erros inesperados retornam 500 sem expor mensagem, SQL ou código interno', async () => {
  const logs = [];
  const controller = criarControlador({ service: {
    buscarCliente: async () => { throw Object.assign(new Error('SQL COM VALOR FICTICIO'), { code: '23505', query: 'SQL FICTICIO' }); }
  }, logger: { error: (...args) => logs.push(args) } });
  const res = resposta();
  await controller.buscarCliente({ params: { favorecido: '42' } }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.payload.codigo, 'CLIENTES_ERRO_INTERNO');
  assert.doesNotMatch(JSON.stringify([res.payload, logs]), /23505|SQL COM|SQL FICTICIO/);
});

test('as quatro operações de alteração retornam 409 com aviso de migração', async () => {
  const service = {};
  for (const metodo of ['criarCliente', 'atualizarCliente', 'desativarCliente', 'reativarCliente']) {
    service[metodo] = async () => { throw Object.assign(new Error('não expor'), { code: 'CLIENTES_SOMENTE_LEITURA' }); };
  }
  const controller = criarControlador({ service });
  for (const metodo of Object.keys(service)) {
    const res = resposta();
    await controller[metodo]({ body: {}, params: { favorecido: '42' } }, res);
    assert.equal(res.statusCode, 409);
    assert.equal(res.payload.codigo, 'CLIENTES_SOMENTE_LEITURA');
    assert.match(res.payload.erro, /consulta continua disponível/);
  }
});
