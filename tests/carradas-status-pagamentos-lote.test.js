'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname,
  '../src/services/legado/carradas-progresso/carradas-status-resumo.service.js'), 'utf8');

async function executar({ v2 = true, manual = [1], alterarRefs = r => r, alterarSaldos = s => s } = {}) {
  const pedidos = [1, 2, 3].map(saida => ({
    saida, empresa: -1, pdv: 0, numero: '0001', cliente: { favorecido: 10 + saida },
    total: 20, dataExpedicao: '2026-12-28'
  }));
  const referencias = pedidos.map(p => ({
    empresa: p.empresa, saida: p.saida, pdv: p.pdv, numeroCarrada: p.numero,
    numero: '000' + p.saida, chavePedidoV2: p.saida + 20, total: p.total, favorecido: p.cliente.favorecido
  })).reverse();
  const chamadas = [];
  const fases = ['EM_PRODUCAO', 'PEDIDO_PRONTO', 'QTDE_VOLUMES', 'VIDEO_FEITO',
    'QUER_NOTA_FISCAL', 'LIGACAO_POS_VENDA'];
  const deps = {
    '../../../../db/connection': { async query(sql) {
      if (sql.includes('to_regclass')) return { rows: [{ fases: true, etiquetas_pedidos: true, local_entrega: true }] };
      if (sql.includes('fase_codigo = ANY')) return { rows: pedidos.flatMap(({ saida }) =>
        fases.concat(manual.includes(saida) ? ['PAGAMENTO_QUITADO'] : []).map(fase_codigo =>
          ({ saida, fase_codigo, valor_boolean: true }))) };
      return { rows: pedidos.map(({ saida }) => ({ saida, confirmado_boolean: true, concluido: true })) };
    } },
    '../pagamentos/pagamentos.service': { async buscarPedidoComPagamentos({ saida }) {
      chamadas.push(['individual', saida]);
      return { resumo: { saldoRestante: 0 } };
    } },
    '../postgres-leitura/carradas.service': { async listarReferenciasDaCarrada(codigo) {
      chamadas.push(['referencias', codigo]);
      return alterarRefs(referencias);
    } },
    '../postgres-leitura/pagamentos.service': { async enriquecerPedidosComResumo(lista) {
      chamadas.push(['pagamentos', ...lista.map(p => p.numero)]);
      return lista.map(p => ({ ...p, totalVenda: p.total, saldoRestante: p.saida === 3 ? 20 : 0 }));
    } },
    '../clientes-creditos/clientes-creditos.service': { async aplicarBaixasEmPedidos(lista) {
      chamadas.push(['baixas', ...lista.map(p => p.saida)]);
      return alterarSaldos(lista.map(p => p.saida === 3
        ? { ...p, saldoRestante: 0, baixadoParaCredito: true } : p));
    } }
  };
  const m = { exports: {} };
  const calcular = new Function('require', 'module', 'process', source + '\nreturn calcularStatusCarrada;')(
    id => deps[id] || {}, m, { env: { PEDIDOS_V2_PROJECAO: v2 ? '1' : '0' } });
  const resultado = await calcular(20, { carrada: { codigo: 20, pedidos } });
  return { chamadas, status: resultado.statusLinha };
}

test('status V2 lê saldos e baixas em lote e respeita a marcação manual com número repetido', async () => {
  assert.deepEqual(await executar(), { status: 'completa', chamadas: [
    ['referencias', 20], ['pagamentos', '0002', '0003'], ['baixas', 2, 3]
  ] });
  assert.deepEqual(await executar({ manual: [1, 2, 3] }), { status: 'completa', chamadas: [] });
  assert.deepEqual(await executar({ v2: false }), {
    status: 'completa', chamadas: [['individual', 2], ['individual', 3]]
  });
});

test('status não conclui com saldo em aberto, baixa em revisão ou identidade divergente', async () => {
  for (const alterarSaldos of [
    s => s.slice(1), s => s.reverse(), s => [{ ...s[0], saldoRestante: 1 }, s[1]],
    s => [s[0], { ...s[1], baixaCreditoEmRevisao: true }],
    s => [s[0], { ...s[1], chavePedidoV2: 22 }], () => { throw Error('indisponível'); }
  ]) {
    const { chamadas, status } = await executar({ alterarSaldos });
    assert.equal(status, 'incompleta');
    assert.equal(chamadas.some(c => c[0] === 'individual'), false);
  }
  const invalida = await executar({ alterarRefs: r => [r[0], r[0], r[2]] });
  assert.deepEqual(invalida, { status: 'incompleta', chamadas: [['referencias', 20]] });
});
