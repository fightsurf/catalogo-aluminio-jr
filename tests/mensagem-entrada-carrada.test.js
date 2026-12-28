'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { montarMensagemEntradaCarrada } = require('../src/services/legado/pedidos-insercao-v2/mensagem-entrada-carrada');

test('aviso preserva o sábado civil e exibe apenas pedido, cliente e data – descrição', () => {
  for (const data of ['2026-12-26', '2026-12-26T00:00:00.000Z', new Date('2026-12-26T00:00:00.000Z')]) {
    assert.equal(montarMensagemEntradaCarrada({
      cliente: { nome: 'Cliente de Teste' },
      numeroPedido: '0020216',
      carrada: { data, descricao: 'SÁBADO' }
    }), '📦 Pedido: 0020216\nCliente: Cliente de Teste\n26/12/2026 – SÁBADO');
  }
});
