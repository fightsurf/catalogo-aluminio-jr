'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '../src/services/legado/pedido/pedidosLegado.service.js'), 'utf8');
const base = { numero: '0001864', empresa: -1, pdv: 0, situacao: 'N' };
const a = { ...base, idMestre: -297, saida: -297, cliente: { favorecido: 28705 }, total: 179.88 };
const b = { ...base, idMestre: 1864, saida: 1864, cliente: { favorecido: 28792 }, total: 25.30 };
const ra = { ...a, totalPago: 0, saldoRestante: 179.88 };
const rb = { ...b, totalPago: 25.30, saldoRestante: 0 };
function montar({ pedidos = [a,b], resumos = [ra,rb], rapido, falhar = false } = {}) {
  let consultas = 0;
  const bridge = { get: async (rota) => {
    if (rota === '/api/legado/pedidos') return { data: pedidos, resumoFinanceiro: rapido };
    assert.equal(rota, '/api/pagamentos/pedidos/por-numero');
    consultas++;
    if (falhar) throw new Error('indisponível');
    return { dados: resumos };
  } };
  const mod = { exports: {} };
  vm.runInNewContext(source, { module: mod, require: id => id === '../legadoBridge.service' ? bridge : {}, process: { env: {} } });
  return { consultar: () => mod.exports.pesquisarPedidos({ numero: base.numero }), consultas: () => consultas };
}
test('número comercial repetido mantém os dois identificadores e saldos independentes', async () => {
  for (const resumos of [[ra,rb],[rb,ra]]) {
    const m = montar({ resumos });
    const [p,q] = await m.consultar();
    assert.equal(p.saida,-297); assert.equal(p.totalPago,0); assert.equal(p.saldoRestante,179.88);
    assert.equal(q.saida,1864); assert.equal(q.totalPago,25.30); assert.equal(q.saldoRestante,0);
    assert.equal(m.consultas(),1);
  }
});
test('não usa outro pedido com mesmo número ou prefixo quando falta o exato', async () => {
  for (const resumo of [rb, {...ra, numero:'00018640', totalPago:100}]) {
    const m = montar({ pedidos:[a], resumos:[resumo] });
    const [p] = await m.consultar();
    assert.equal(p.saida,-297); assert.equal(p.totalPago,0); assert.equal(p.resumoFinanceiroDisponivel,false);
  }
});
test('empresa, PDV e cliente divergentes não substituem a identidade', async () => {
  for (const resumo of [{...ra, empresa:2},{...ra,pdv:8},{...ra,cliente:{favorecido:28792}}]) {
    const [p] = await montar({ pedidos:[a],resumos:[{...resumo,totalPago:100}] }).consultar();
    assert.equal(p.saida,-297); assert.equal(p.empresa,-1); assert.equal(p.pdv,0);
    assert.equal(p.totalPago,0); assert.equal(p.resumoFinanceiroDisponivel,false);
  }
});
test('rejeita múltiplos resumos com a mesma identidade', async () => {
  const [p] = await montar({ pedidos:[a],resumos:[ra,{...ra,totalPago:100}] }).consultar();
  assert.equal(p.resumoFinanceiroDisponivel,false);
});
test('reutiliza resumo interno exato sem repetir consulta', async () => {
  const m = montar({ pedidos:[b],rapido:{numero:b.numero,empresa:-1,saida:1864,pdv:0,totalPago:25.30,saldoRestante:0} });
  const [p] = await m.consultar();
  assert.equal(p.saldoRestante,0); assert.equal(p.resumoFinanceiroDisponivel,true); assert.equal(m.consultas(),0);
});
test('resumo interno divergente exige nova consulta; falha sinaliza ausência', async () => {
  const m = montar({ pedidos:[b],rapido:ra,falhar:true });
  const [p] = await m.consultar();
  assert.equal(p.saida,1864); assert.equal(p.resumoFinanceiroDisponivel,false); assert.equal(m.consultas(),1);
});

// Regressão da mesma distinção financeira no progresso de carradas (issue #152).
const progressoSource = fs.readFileSync(path.join(__dirname, '../src/services/legado/carradas-progresso/carradas-progresso.service.js'), 'utf8');
const progressoMod = { exports: {} };
const progresso = new Function('require', 'module', 'exports', progressoSource +
  '\nreturn { calcularPagamentoQuitado, montarResumoPedido, montarFasesDoPedido };')(
    id => id === 'crypto' ? require('node:crypto') : {}, progressoMod, progressoMod.exports);
test('progresso: ausência e valores inválidos não implicam quitação nem saldo zero', () => {
  const invalidos = [null, undefined, '', ' ', false, true, [], {}, NaN, Infinity, -Infinity, '0'];
  const detalhes = [null, {}, { resumo: {} }, ...invalidos.map(saldoRestante => ({ resumo: { saldoRestante } })),
    { resumo: { saldoRestante: 0, saldoConfirmado: false } },
    { resumo: { saldoRestante: 0, resumoFinanceiroDisponivel: false } }];
  for (const detalhePagamento of detalhes) {
    assert.equal(progresso.calcularPagamentoQuitado(detalhePagamento), false);
    const resumo = progresso.montarResumoPedido({}, detalhePagamento);
    assert.equal(resumo.saldoRestante, null);
    assert.equal(resumo.saldoConfirmado, false);
    const fase = progresso.montarFasesDoPedido({ pedido: {}, detalhePagamento }).PAGAMENTO_QUITADO;
    assert.equal(fase.concluido, false);
    assert.equal(fase.automaticoQuitado, false);
    assert.equal(fase.saldoRestante, null);
    assert.equal(fase.saldoConfirmado, false);
  }
});
test('progresso: saldo numérico, excedente, baixa e marcação manual mantêm semântica', () => {
  for (const [saldoRestante, quitado] of [[0, true], [-10, true], [33.44, false]]) {
    const detalhePagamento = { resumo: { saldoRestante, totalPago: 100 } };
    const fase = progresso.montarFasesDoPedido({ pedido: {}, detalhePagamento }).PAGAMENTO_QUITADO;
    assert.equal(fase.automaticoQuitado, quitado);
    assert.equal(fase.concluido, quitado);
    assert.equal(fase.saldoConfirmado, true);
    assert.equal(fase.saldoRestante, saldoRestante);
  }
  const baixa = progresso.montarFasesDoPedido({ pedido: {}, detalhePagamento: { resumo: {
    saldoRestante: 0, saldoRestanteReal: 80, baixadoParaCredito: true, valorBaixadoParaCredito: 80
  } } }).PAGAMENTO_QUITADO;
  assert.equal(baixa.baixadoParaCredito, true);
  assert.equal(baixa.saldoRestanteReal, 80);
  const manual = progresso.montarFasesDoPedido({ pedido: {}, booleanRows: {
    PAGAMENTO_QUITADO: { valorBoolean: true }
  } }).PAGAMENTO_QUITADO;
  assert.equal(manual.concluido, true);
  assert.equal(manual.marcadoManual, true);
  assert.equal(manual.automaticoQuitado, false);
  assert.equal(manual.saldoConfirmado, false);
});

 
// A leitura de baixas não pode transformar divergências históricas em quitação.
const creditoSource = fs.readFileSync(path.join(__dirname, '../src/services/legado/clientes-creditos/clientes-creditos.service.js'), 'utf8');
const creditoMod = { exports: {} };
vm.runInNewContext(creditoSource, { module: creditoMod, require: () => ({ query: () => { throw Error('teste não acessa banco'); } }), process: { env: {} } });
const credito = creditoMod.exports;
const pedidoBaixa = { empresa: -1, saida: 19485, pdv: 0, favorecido: 103068, cliente: { favorecido: 103068 }, saldoRestante: 33.44 };
const baixaBase = { id: 129, origem_empresa: -1, origem_saida: 19485, origem_pdv: 0, favorecido: 103068, valor_debito: 33.44, valor_credito: 0 };
test('baixa: cliente e chave exatos com saldo integral permitem quitação por transferência', async () => {
  const detalhes = credito._aplicarBaixaNoResumo({ pedido: pedidoBaixa, resumo: { saldoRestante: 33.44 } }, baixaBase);
  assert.equal(detalhes.resumo.saldoRestante, 0);
  assert.equal(detalhes.resumo.saldoRestanteReal, 33.44);
  assert.equal(detalhes.resumo.baixadoParaCredito, true);
  assert.equal(detalhes.resumo.saldoConfirmado, true);
  credito.buscarBaixasPedidos = async () => new Map([['-1|19485|0', baixaBase]]);
  const [p] = await credito.aplicarBaixasEmPedidos([pedidoBaixa]);
  assert.equal(p.saldoRestante, 0);
  assert.equal(p.baixaCreditoEmRevisao, false);
  assert.equal(pedidoBaixa.saldoRestante, 33.44);
});
test('baixa: divergência de identidade, excesso, pagamento integral e saldo ausente ficam em revisão', async () => {
  const casos = [
    [pedidoBaixa, {...baixaBase, favorecido:100004}, 'CLIENTE_DIVERGENTE'],
    [pedidoBaixa, {...baixaBase, origem_pdv:1}, 'IDENTIDADE_PEDIDO_DIVERGENTE'],
    [{...pedidoBaixa, empresa:null}, baixaBase, 'IDENTIDADE_PEDIDO_DIVERGENTE'],
    [{...pedidoBaixa, favorecido:null, cliente:{}}, baixaBase, 'CLIENTE_DIVERGENTE'],
    [pedidoBaixa, {...baixaBase, valor_debito:334.40}, 'VALOR_BAIXA_DIVERGENTE'],
    [pedidoBaixa, {...baixaBase, valor_debito:10}, 'VALOR_BAIXA_DIVERGENTE'],
    [{...pedidoBaixa, saldoRestante:0}, baixaBase, 'VALOR_BAIXA_DIVERGENTE'],
    [{...pedidoBaixa, saldoRestante:null}, baixaBase, 'SALDO_NAO_CONFIRMADO'],
    [{...pedidoBaixa, saldoRestante:''}, baixaBase, 'SALDO_NAO_CONFIRMADO'],
    [{...pedidoBaixa, saldoRestante:false}, baixaBase, 'SALDO_NAO_CONFIRMADO'],
    [{...pedidoBaixa, saldoRestante:Infinity}, baixaBase, 'SALDO_NAO_CONFIRMADO'],
    [{...pedidoBaixa, saldoConfirmado:false}, baixaBase, 'SALDO_NAO_CONFIRMADO']
  ];
  for (const [pedido, baixa, motivo] of casos) {
    const d = credito._aplicarBaixaNoResumo({ pedido, resumo: { saldoRestante:pedido.saldoRestante, saldoConfirmado:pedido.saldoConfirmado } }, baixa);
    assert.equal(d.resumo.saldoRestante,null);
    assert.equal(d.resumo.saldoConfirmado,false);
    assert.equal(d.resumo.baixadoParaCredito,false);
    assert.equal(d.resumo.baixaCreditoId,baixa.id);
    assert.equal(d.resumo.motivoRevisaoBaixa,motivo);
    credito.buscarBaixasPedidos = async () => new Map([[credito._chavePedido(pedido), baixa]]);
    const [p] = await credito.aplicarBaixasEmPedidos([pedido]);
    assert.equal(p.saldoRestante,null);
    assert.equal(p.motivoRevisaoBaixa,motivo);
    assert.equal(p.baixadoParaCredito,false);
    const fase = progresso.montarFasesDoPedido({ pedido, detalhePagamento:d }).PAGAMENTO_QUITADO;
    assert.equal(fase.automaticoQuitado,false);
  }
});
test('baixa: preserva chave histórica negativa e valores decimais válidos', () => {
  const pedido={...pedidoBaixa, saida:-297, saldoRestante:'33.44'};
  const baixa={...baixaBase, origem_saida:'-297', valor_debito:'33.44', valor_credito:'0.00'};
  const d=credito._aplicarBaixaNoResumo({pedido,resumo:pedido},baixa);
  assert.equal(d.resumo.saldoRestante,0);
  assert.equal(d.resumo.baixadoParaCredito,true);
});


test('resumo de carradas: só saldo financeiro confirmado conclui automaticamente', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/services/legado/carradas-progresso/carradas-status-resumo.service.js'), 'utf8');
  const mod = { exports: {} };
  const calcular = new Function('require', 'module', 'exports', source + '\nreturn calcularPagamentoQuitado;')(() => ({}), mod, mod.exports);
  for (const saldoRestante of [null, undefined, '', ' ', false, true, [], {}, NaN, Infinity, -Infinity, '0']) {
    assert.equal(calcular({ resumo: { saldoRestante } }), false);
  }
  for (const detalhe of [null, {}, { resumo: {} }, { resumo: { saldoRestante: 0, saldoConfirmado: false } },
    { resumo: { saldoRestante: 0, resumoFinanceiroDisponivel: false } },
    { resumoFinanceiroDisponivel: false, resumo: { saldoRestante: 0 } },
    { resumo: { saldoRestante: 0, baixaCreditoEmRevisao: true } }]) {
    assert.equal(calcular(detalhe), false);
  }
  for (const [saldoRestante, esperado] of [[0, true], [-10, true], [33.44, false]]) {
    assert.equal(calcular({ resumo: { saldoRestante } }), esperado);
  }
});
