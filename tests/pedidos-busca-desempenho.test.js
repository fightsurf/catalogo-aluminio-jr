'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { prepare } = require('../src/services/legado/postgres-leitura/query');
const schema = 'fbw_9d6c6c740c584d28';

function carregarFinanceiro(executor) {
  const filename = path.resolve(__dirname, '../src/services/legado/postgres-leitura/pagamentos.service.js');
  const mod = new Module(filename, module);
  mod.require = id => { assert.equal(id, './query'); return executor; };
  mod._compile(fs.readFileSync(filename, 'utf8'), filename);
  return mod.exports;
}

test('pesquisa financeira usa a chave V2 sem expor nem alterar o contrato', async () => {
  async function executar(v2) {
    const consultas = [];
    const service = carregarFinanceiro({
      projecaoV2Ativa: () => v2,
      async query(sql, params, options) {
        consultas.push({ sql, params, options });
        const preparada = prepare(sql, params, schema, { v2, ...options });
        if (consultas.length === 1) {
          assert.match(sql, /UPPER\(S\.NUMERO\) LIKE/);
          assert.deepEqual(params, [-1, 0, '0020215%']);
          if (v2) assert.match(preparada.text, /v\.numero_pedido AS chave_pedido_v2/);
          return [{ empresa: -1, saida: 271974, pdv: 0, numero: '0020215', total: 100, data: '2026-12-26', favorecido: 1, vendedor: 2, ...(v2 ? { chave_pedido_v2: 20215 } : {}) }];
        }
        assert.match(sql, /gvp\.COD_VENDA = gv\.CODIGO/);
        assert.match(sql, /gvp\.EMPRESA IS NULL OR gvp\.SAIDA IS NULL OR gvp\.PDV IS NULL/);
        assert.equal(sql.includes('gvp.NUMERO_PEDIDO = r.CHAVE_V2'), v2);
        if (v2) assert.equal(JSON.parse(params[0])[0].chave_v2, 20215);
        return [{ pedido_indice: 0, codigo: 1, valor: 30 }, { pedido_indice: 0, codigo: 2, valor: 10 }];
      }
    });
    const [pedido] = await service.listarPedidosPorNumero('0020215');
    assert.equal(consultas.length, 2);
    assert.equal(pedido.totalPago, 40);
    assert.equal(pedido.saldoRestante, 60);
    assert.equal(Object.hasOwn(pedido, 'chavePedidoV2'), false);
    return pedido;
  }
  assert.deepEqual(await executar(true), await executar(false));
});

test('escopo individual rejeita parâmetros de outros filtros', () => {
  assert.throws(() => prepare('SELECT T.SAIDA FROM SAIDAS T WHERE T.NUMERO = ?', ['0020215'], schema, { v2: true, porSaidaPedido: true }), /consultar os dados/);
});
