'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/services/legado/pagamentos/pagamentos.service.js'), 'utf8');
const antigo = { empresa: -1, saida: 9, pdv: 0, observacao: 'Baixa' };
const atual = { ...antigo, requisicaoId: 'ef2d73a0-1468-4e14-b34e-49611b887de8', saldoEsperado: '60.00' };

function carregar(env, escritor) {
  const dependencias = {
    '../clientes-creditos/clientes-creditos.service': {
      aplicarBaixaEmDetalhe: async detalhe => detalhe,
      criarBaixaParaCredito: () => assert.fail('baixa antiga não pode gravar'),
      buscarBaixaPedido: () => assert.fail('baixa antiga não pode consultar')
    },
    '../../prestacao_contas/prestacao_contas.service': {},
    '../../pedidos/pagamentos-v2-escrita.service': escritor,
    '../postgres-leitura/dispatcher': { dispatch: () => assert.fail('não consultar o caminho antigo') }
  };
  const modulo = { exports: {} };
  vm.runInNewContext(source, {
    module: modulo, exports: modulo.exports, process: { env }, URLSearchParams,
    require(nome) {
      assert.ok(Object.prototype.hasOwnProperty.call(dependencias, nome), nome);
      return dependencias[nome];
    }
  });
  return modulo.exports;
}

test('baixa: escrita desligada recusa payload antigo e novo antes de consultar ou gravar', async () => {
  for (const env of [
    { PAGAMENTOS_V2_ESCRITA: '0', PEDIDOS_V2_PROJECAO: '1' },
    { PAGAMENTOS_V2_ESCRITA: '1', PEDIDOS_V2_PROJECAO: '0' },
    {}
  ]) {
    const service = carregar(env, { baixarCredito: () => assert.fail('escritor não liberado') });
    for (const payload of [antigo, atual, {}]) {
      await assert.rejects(service.baixarPedidoParaCredito(payload), error =>
        error.code === 'PAGAMENTOS_V2_DESABILITADO' && error.statusCode === 409 && error.pagamentoNaoGravado === true);
    }
  }
});

test('baixa: escrita liberada usa somente escritor V2 e devolve o recibo confirmado', async () => {
  let chamadas = 0;
  const recibo = { requisicaoId: atual.requisicaoId, acao: 'baixa_credito', codigo: 1, valorBaixado: '60.00' };
  const service = carregar({ PAGAMENTOS_V2_ESCRITA: '1', PEDIDOS_V2_PROJECAO: '1' }, {
    baixarCredito: async payload => {
      chamadas++;
      assert.equal(payload, atual);
      return { detalhe: { pedido: { saida: 9 }, pagamentos: [] }, recibo, reutilizada: false };
    }
  });
  const resultado = await service.baixarPedidoParaCredito(atual);
  assert.equal(chamadas, 1);
  assert.equal(resultado.reciboOperacao, recibo);
  assert.equal(resultado.reutilizada, false);
  assert.equal(resultado.financeiroV2, true);
});

test('baixa: rejeição do escritor nativo não faz fallback para lançamento antigo', async () => {
  const erro = Object.assign(new Error('Identificador de requisição UUID obrigatório.'), {
    statusCode: 400, code: 'REQUISICAO_NAO_GRAVADA', pagamentoNaoGravado: true
  });
  const service = carregar({ PAGAMENTOS_V2_ESCRITA: '1', PEDIDOS_V2_PROJECAO: '1' }, {
    baixarCredito: async payload => { assert.equal(payload, antigo); throw erro; }
  });
  await assert.rejects(service.baixarPedidoParaCredito(antigo), error => error === erro);
});

test('baixa: escritor real rejeita payload antigo ou sem saldo esperado antes de qualquer DML', async () => {
  const sql = [];
  let liberadas = 0;
  const pool = {
    connect: async () => ({
      query: async texto => {
        assert.match(texto, /^(BEGIN|SET LOCAL |SELECT pg_advisory_xact_lock\(78219406\)$|ROLLBACK)/);
        sql.push(texto);
        return { rows: [], rowCount: 0 };
      },
      release: () => { liberadas++; }
    })
  };
  const modulo = { exports: {} };
  const nativo = fs.readFileSync(path.join(__dirname, '../src/services/pedidos/pagamentos-v2-escrita.service.js'), 'utf8');
  vm.runInNewContext(nativo, {
    module: modulo, exports: modulo.exports,
    require(nome) {
      if (nome === '../../../db/connection') return pool;
      if (nome === 'node:crypto') return require('node:crypto');
      if (nome === './cheques-historicos.sql') return require('../src/services/pedidos/cheques-historicos.sql');
      assert.fail('dependência inesperada: ' + nome);
    }
  });
  const service = carregar({ PAGAMENTOS_V2_ESCRITA: '1', PEDIDOS_V2_PROJECAO: '1' }, modulo.exports);
  for (const payload of [antigo, { ...antigo, requisicaoId: atual.requisicaoId }]) {
    await assert.rejects(service.baixarPedidoParaCredito(payload), error =>
      error.statusCode === 400 && error.pagamentoNaoGravado === true);
    assert.equal(sql.at(-1), 'ROLLBACK');
  }
  assert.equal(liberadas, 2);
});
