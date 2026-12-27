'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { PGlite } = require('@electric-sql/pglite');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');
const confirmado = {
  empresa: -1, saida: 9, pdv: 0, numero: '00009', favorecido: 10,
  total: 100, totalPago: 40, saldoRestante: 60,
  saldoConfirmado: true, resumoFinanceiroDisponivel: true,
  clienteNome: 'Cliente teste', clienteTelefone1: '5584999999999', situacao: 'N'
};

function carregarServico(relative, dependencias) {
  const filename = path.join(root, relative);
  const instance = new Module(filename, module);
  instance.filename = filename;
  instance.require = dependency => {
    assert.ok(Object.prototype.hasOwnProperty.call(dependencias, dependency), dependency);
    return dependencias[dependency];
  };
  instance._compile(fs.readFileSync(filename, 'utf8'), filename);
  return instance.exports;
}

async function normalizar(dados) {
  const service = carregarServico('src/services/legado/pedidos-cliente/pedidos-cliente.service.js', {
    sharp: () => assert.fail('não gerar imagem neste teste'),
    '../../integracoes/zapi.service': {},
    '../clientes-creditos/clientes-creditos.service': { aplicarBaixasEmPedidos: async pedidos => pedidos },
    '../legadoBridge.service': {
      get: async (rota, parametros) => {
        assert.equal(rota, '/api/pedidos-cliente/10');
        assert.equal(parametros.incluirCancelados, 1);
        return { cliente: { favorecido: 10 }, dados };
      }
    }
  });
  return (await service.listarPedidosPorCliente(10)).dados;
}

test('histórico: normalização preserva nulos, revisão e a baixa, sem fabricar saldo', async () => {
  const [pedido] = await normalizar([{
    ...confirmado, totalPago: null, TOTAL_PAGO: 70, saldoRestante: null, SALDO_RESTANTE: 30,
    saldoConfirmado: false, resumoFinanceiroDisponivel: false, baixaCreditoEmRevisao: true,
    motivoRevisaoBaixa: 'CLIENTE_DIVERGENTE', baixaCreditoId: 2
  }]);
  assert.equal(pedido.total, 100);
  assert.equal(pedido.totalPago, null);
  assert.equal(pedido.saldoRestante, null);
  assert.equal(pedido.saldoConfirmado, false);
  assert.equal(pedido.resumoFinanceiroDisponivel, false);
  assert.equal(pedido.baixaCreditoEmRevisao, true);
  assert.equal(pedido.motivoRevisaoBaixa, 'CLIENTE_DIVERGENTE');
  assert.equal(pedido.baixaCreditoId, 2);
});

test('histórico: ausência, vazio e valores inválidos não se tornam zero; valores confirmados permanecem iguais', async () => {
  const invalidos = [null, undefined, '', ' ', false, {}, [], NaN, Infinity, 'NaN'];
  const pedidos = await normalizar(invalidos.map(valor => ({ ...confirmado, totalPago: valor, saldoRestante: valor })));
  for (const pedido of pedidos) {
    assert.equal(pedido.totalPago, null);
    assert.equal(pedido.saldoRestante, null);
    assert.equal(pedido.saldoConfirmado, false);
  }
  const [pedido, zero, revisao] = await normalizar([
    confirmado,
    { ...confirmado, totalPago: '0.00', saldoRestante: '100.00' },
    { ...confirmado, saldoConfirmado: false }
  ]);
  assert.deepEqual([pedido.total, pedido.totalPago, pedido.saldoRestante, pedido.saldoConfirmado], [100, 40, 60, true]);
  assert.deepEqual([zero.totalPago, zero.saldoRestante, zero.saldoConfirmado], [0, 100, true]);
  assert.equal(revisao.saldoRestante, null, 'um número não anula o indicador de revisão');
});

test('histórico: SQL real distingue ausência, valor nulo e vínculo histórico ambíguo', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE saidas(empresa int,saida int,pdv int,numero text,situacao text,data date,
      total double precision,favorecido int,vendedor int,tipopadrao int);
    CREATE TABLE george_vendas(codigo int,numero text,data date,favorecido int,vendedor int,total double precision);
    CREATE TABLE george_vendas_pgto(codigo int,cod_venda int,empresa int,saida int,pdv int,valor double precision);
    CREATE TABLE favorecidos(favorecido int,nome text,fone1 text);
    CREATE TABLE george_carrada_pedidos(codigo int,numero text,codigo_carrada int);
    CREATE TABLE george_carrada(codigo int,data date,motorista text);
    INSERT INTO favorecidos VALUES (10,'Cliente teste','5584999999999'),(20,'Vendedor',NULL);
    INSERT INTO saidas VALUES
      (-1,1,0,'001','N','2026-12-27',100,10,20,1),
      (-1,2,0,'002','N','2026-12-27',100,10,20,1),
      (-1,3,0,'003','N','2026-12-27',100,10,20,1),
      (-1,4,0,'004','N','2026-12-27',NULL,10,20,1),
      (-1,5,0,'005','N','2026-12-27',100,10,20,1),
      (-1,6,0,'005','C','2026-12-27',100,10,20,1),
      (-1,7,0,'007','N','2026-12-27',100,10,20,1),
      (-1,8,0,'008','N','2026-12-27',100,10,20,1);
    INSERT INTO george_vendas VALUES
      (50,'005','2026-12-27',10,20,100),(70,'007','2026-12-27',10,20,100);
    INSERT INTO george_vendas_pgto VALUES
      (1,NULL,-1,2,0,40),(2,NULL,-1,3,0,NULL),(3,NULL,-1,3,0,5),
      (4,NULL,-1,4,0,10),(5,50,NULL,NULL,NULL,20),(6,70,NULL,NULL,NULL,25),
      (7,NULL,-1,8,0,'NaN');
  `);
  const service = carregarServico('src/services/legado/postgres-leitura/pedidos-cliente.service.js', {
    './query': { query: async (sql, params) => (await db.query(sql.replace('?', '$1'), params)).rows }
  });
  const dados = await service.listarPedidosPorCliente(10);
  const porSaida = new Map(dados.map(p => [p.saida, p]));
  assert.deepEqual([porSaida.get(1).totalPago, porSaida.get(1).saldoRestante, porSaida.get(1).saldoConfirmado], [0, 100, true]);
  assert.deepEqual([porSaida.get(2).totalPago, porSaida.get(2).saldoRestante], [40, 60]);
  assert.deepEqual([porSaida.get(3).totalPago, porSaida.get(3).saldoRestante], [null, null]);
  assert.deepEqual([porSaida.get(4).total, porSaida.get(4).totalPago, porSaida.get(4).saldoRestante], [null, 10, null]);
  assert.equal(porSaida.has(6), false);
  assert.equal(porSaida.get(5).saldoConfirmado, false, 'candidato cancelado fora da lista não torna o vínculo único');
  assert.equal(porSaida.get(5).totalPago, null);
  assert.deepEqual([porSaida.get(7).totalPago, porSaida.get(7).saldoRestante], [25, 75]);
  assert.equal(porSaida.get(8).saldoRestante, null);
  const cancelado = (await service.listarPedidosPorCliente(10, { incluirCancelados: true })).find(p => p.saida === 6);
  assert.equal(cancelado.cancelado, true);
  assert.equal(cancelado.saldoConfirmado, false);

  await db.exec("ALTER TABLE george_vendas_pgto ADD COLUMN classificacao_v2 text DEFAULT 'direto'; UPDATE george_vendas_pgto SET classificacao_v2='revisar' WHERE codigo=1");
  const serviceV2 = carregarServico('src/services/legado/postgres-leitura/pedidos-cliente.service.js', {
    './query': {
      projecaoV2Ativa: () => true,
      query: async (sql, params) => (await db.query(sql.replace('?', '$1'), params)).rows
    },
    './pedidos-cliente-financeiro-v2.service': {
      conferir: async pedidos => pedidos.map(p => ({
        ...p, totalPago: 0, saldoRestante: p.total, saldoConfirmado: true, resumoFinanceiroDisponivel: true
      }))
    }
  });
  const v2 = new Map((await serviceV2.listarPedidosPorCliente(10)).map(p => [p.saida, p]));
  assert.equal(v2.get(1).saldoConfirmado, true, 'ausência real de pagamentos continua conhecida');
  for (const saida of [2, 3, 5, 8]) {
    assert.equal(v2.get(saida).saldoRestante, null);
    assert.equal(v2.get(saida).motivoRevisaoFinanceiro, 'VINCULO_HISTORICO_EM_REVISAO',
      'a falta de pagamento atribuído na fotografia V2 não elimina a pendência antiga');
  }
});

test('histórico V2: usa o mapa e a auditoria; cliente divergente, vínculo pendente e valor nulo não confirmam saldo', async t => {
  const { conferir } = require('../src/services/legado/postgres-leitura/pedidos-cliente-financeiro-v2.service');
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE SCHEMA erp_operacional;
    CREATE TABLE erp_operacional.pedidos_v2(numero_pedido int,numero text,data date,favorecido int,
      situacao text,tipopadrao int,total numeric,saida_compat int);
    CREATE TABLE erp_operacional.mapa_numero_pedido(empresa_origem int,saida_origem int,pdv_origem int,numero_pedido int,numero_original text);
    CREATE TABLE erp_operacional.pagamentos_v2(codigo int,numero_pedido int,cliente_id int,valor numeric,classificacao text);
    CREATE TABLE erp_operacional.auditoria_vinculos_financeiros_v2(codigo int,revisao_cliente text);
    INSERT INTO erp_operacional.pedidos_v2 VALUES
      (19,'9','2026-12-27',10,'N',1,100,90),
      (20,'00010','2026-12-27',10,'N',1,50,10),
      (21,'00011','2026-12-27',10,'N',1,100,11),
      (22,'00012','2026-12-27',10,'N',1,100,12),
      (23,'00013','2026-12-27',10,'N',1,100,13),
      (24,'00014','2026-12-27',10,'N',1,100,14),
      (25,'00015','2026-12-27',10,'N',1,100,15),
      (26,'00016','2026-12-27',10,'N',1,100,16);
    INSERT INTO erp_operacional.mapa_numero_pedido VALUES(-1,9,0,19,'00009');
    INSERT INTO erp_operacional.pagamentos_v2 VALUES
      (1,19,10,40,'direto'),(2,21,10,20,'via_venda'),(3,22,11,20,'direto'),
      (4,23,10,20,'vinculo_pendente'),(5,24,10,20,'via_venda'),
      (6,25,10,20,'direto'),(7,26,10,NULL,'direto');
    INSERT INTO erp_operacional.auditoria_vinculos_financeiros_v2 VALUES
      (2,'cliente_coincidente'),(6,'cliente_distinto_revisar');
  `);
  const pedidos = Array.from({ length: 8 }, (_, i) => ({
    ...confirmado, saida: i + 9, numero: String(i + 9).padStart(5, '0'), total: i === 1 ? 50 : 100,
    totalPago: null, saldoRestante: null, saldoConfirmado: false, carradaDescricao: 'Metadado visual preservado'
  }));
  const conferidos = await conferir(pedidos, db);
  assert.deepEqual(conferidos.slice(0, 3).map(p => [p.total, p.totalPago, p.saldoRestante, p.saldoConfirmado]), [
    [100, 40, 60, true], [50, 0, 50, true], [100, 20, 80, true]
  ]);
  assert.equal(conferidos[0].numero, '00009');
  assert.equal(conferidos[0].carradaDescricao, 'Metadado visual preservado');
  for (const pedido of conferidos.slice(3)) {
    assert.equal(pedido.total, 100);
    assert.equal(pedido.totalPago, null);
    assert.equal(pedido.saldoRestante, null);
    assert.equal(pedido.saldoConfirmado, false);
    assert.equal(pedido.motivoRevisaoFinanceiro, 'VINCULO_OU_VALOR_PAGAMENTO_EM_REVISAO');
  }

  await db.exec('UPDATE erp_operacional.pedidos_v2 SET total=110 WHERE numero_pedido=19');
  const [alterado] = await conferir([pedidos[0]], db);
  assert.equal(alterado.total, 110, 'total e pagamentos são consultados na mesma fotografia');
  assert.equal(alterado.saldoRestante, null, 'edição concorrente não confirma silenciosamente outra versão');
  assert.equal(alterado.motivoRevisaoFinanceiro, 'TOTAL_PEDIDO_ALTERADO_OU_INVALIDO');
  await db.exec('UPDATE erp_operacional.pedidos_v2 SET total=100 WHERE numero_pedido=19');

  const [outroCliente] = await conferir([{ ...pedidos[0], favorecido: 11 }], db);
  assert.equal(outroCliente.motivoRevisaoFinanceiro, 'IDENTIDADE_PEDIDO_DIVERGENTE');
  const [ausente] = await conferir([{ ...pedidos[0], saida: 999 }], db);
  assert.equal(ausente.motivoRevisaoFinanceiro, 'IDENTIDADE_PEDIDO_NAO_CONFIRMADA');
  await db.exec(`
    INSERT INTO erp_operacional.pedidos_v2 VALUES(27,'NEG','2026-12-27',10,'N',1,100,27);
    INSERT INTO erp_operacional.mapa_numero_pedido VALUES(-1,-9,0,27,'NEG');
  `);
  const [historicoNegativo] = await conferir([{ ...pedidos[0], saida: -9, numero: 'NEG' }], db);
  assert.equal(historicoNegativo.saldoConfirmado, true, 'a chave histórica negativa exata é preservada');
  assert.equal(historicoNegativo.saldoRestante, 100);
  await db.exec(`
    INSERT INTO erp_operacional.pedidos_v2 VALUES(-309,'00070','2026-12-27',10,'N',1,100,70);
    INSERT INTO erp_operacional.mapa_numero_pedido VALUES(-1,7000,0,-309,'00070');
    INSERT INTO erp_operacional.pagamentos_v2 VALUES(8,-309,10,30,'direto');
  `);
  const [tecnicoNegativo] = await conferir([{ ...pedidos[0], saida: 7000, numero: '00070' }], db);
  assert.equal(tecnicoNegativo.saldoConfirmado, true, 'ID técnico negativo válido usa o mapa exato');
  assert.equal(tecnicoNegativo.saldoRestante, 70);
  await db.exec("INSERT INTO erp_operacional.mapa_numero_pedido VALUES(-1,9,0,20,'00009')");
  const [ambiguo] = await conferir([pedidos[0]], db);
  assert.equal(ambiguo.totalPago, null);
  assert.equal(ambiguo.motivoRevisaoFinanceiro, 'IDENTIDADE_PEDIDO_NAO_CONFIRMADA');
});

test('histórico V2: a listagem encaminha a conferência e não utiliza a soma histórica como saldo', async () => {
  let conferencias = 0;
  const service = carregarServico('src/services/legado/postgres-leitura/pedidos-cliente.service.js', {
    './query': {
      projecaoV2Ativa: () => true,
      query: async sql => {
        assert.match(sql, /NULL::numeric As Total_Pago/);
        assert.match(sql, /PAGAMENTO_HISTORICO_EM_REVISAO/);
        const preparado = require('../src/services/legado/postgres-leitura/query').prepare(sql, [10], 'fbw_9d6c6c740c584d28', { v2: true });
        assert.match(preparado.text, /erp_operacional\.pedidos_v2/);
        assert.deepEqual(preparado.values, [10]);
        return [{ empresa: -1, saida: 9, pdv: 0, numero: '00009', favorecido: 10, total: 100, total_pago: null, situacao: 'N' }];
      }
    },
    './pedidos-cliente-financeiro-v2.service': {
      conferir: async pedidos => {
        conferencias++;
        assert.equal(pedidos[0].saldoRestante, null);
        return [{ ...pedidos[0], total: 100, totalPago: 40, saldoRestante: 60, saldoConfirmado: true }];
      }
    }
  });
  assert.equal((await service.listarPedidosPorCliente(10))[0].saldoRestante, 60);
  assert.equal(conferencias, 1);
});

const html = fs.readFileSync(path.join(root, 'views/legado/pedidos-cliente/pedidos-cliente.html'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

async function abrirTela(t, pedidos, detalhe) {
  const chamadas = [];
  const dom = new JSDOM(html, {
    url: 'https://teste.invalid/legado/pedidos-cliente?favorecido=10', runScripts: 'dangerously',
    beforeParse(window) {
      window.fetch = async (url, options = {}) => {
        chamadas.push({ url, options });
        let payload;
        if (url === '/api/legado/pedidos-cliente/10') payload = { sucesso: true, cliente: { nome: 'Cliente teste', favorecido: 10 }, dados: pedidos };
        else if (url.startsWith('/api/legado/pagamentos/pedido?')) payload = { success: true, data: detalhe };
        else if (url === '/api/whatsapp/enviar-cliente-financeiro') payload = { success: true };
        else assert.fail('consulta inesperada: ' + url);
        return { ok: true, json: async () => payload };
      };
      window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new window.Event('close')); };
    }
  });
  t.after(() => dom.window.close());
  await flush();
  return { window: dom.window, document: dom.window.document, chamadas };
}

const detalheConfirmado = {
  pedido: { ...confirmado, cliente: { favorecido: 10, nome: 'Cliente teste', telefone1: '5584999999999' } },
  resumo: { totalVenda: 100, totalPago: 40, saldoRestante: 60, saldoConfirmado: true, resumoFinanceiroDisponivel: true },
  pagamentos: [{ codigo: 1, valor: 40, pago: 'S', condicao: 'V', dataPgto: '2026-12-27' }]
};

test('histórico: tela e totalizadores exibem revisão, sem somar desconhecido como zero', async t => {
  const { window, document } = await abrirTela(t, [
    confirmado,
    { ...confirmado, saida: 10, numero: '00010', totalPago: null, saldoRestante: null, saldoConfirmado: false },
    { ...confirmado, saida: 11, numero: '00011', total: 999, situacao: 'C', cancelado: true }
  ], detalheConfirmado);
  assert.ok(document.querySelector('.saldo-revisao'));
  assert.equal(document.querySelector('.saldo-revisao').textContent, 'Em revisão');
  const rodape = document.querySelector('#rodapePedidos').textContent.replace(/\s/g, ' ');
  assert.match(rodape, /R\$ 200,00/);
  assert.equal((rodape.match(/Em revisão/g) || []).length, 2);
  assert.equal(window.obterValorOrdenacao({ ...confirmado, saldoRestante: null }, 'saldoRestante'), null);
  document.querySelector('#selecionarTodos').click();
  document.querySelector('#btnResumoSelecionados').click();
  assert.equal(document.querySelector('#resumoTotalRestante').textContent, 'Em revisão');
  assert.ok(document.querySelector('#resumoTotalRestante').classList.contains('saldo-revisao'));
});

test('histórico: resumo detalhado nulo impede os dois envios individuais e o relatório selecionado', async t => {
  const detalhe = { ...detalheConfirmado, resumo: { ...detalheConfirmado.resumo, saldoRestante: null, saldoConfirmado: false } };
  const { document, chamadas } = await abrirTela(t, [confirmado], detalhe);
  for (const acao of ['saldo', 'historico']) {
    document.querySelector(`[data-acao="${acao}"]`).click();
    await flush();
    assert.match(document.querySelector('#status').textContent, /financeiro em revisão/);
  }
  document.querySelector('#selecionarTodos').click();
  document.querySelector('#btnPagamentosSelecionados').click();
  await flush();
  assert.match(document.querySelector('#avisoPagamentosSelecionados').textContent, /financeiro em revisão/);
  assert.equal(document.querySelector('#textoPagamentosSelecionados').value, '');
  assert.equal(document.querySelector('#enviarPagamentosSelecionados').disabled, true);
  assert.equal(chamadas.some(c => c.options.method === 'POST'), false, 'nenhuma solicitação de envio pode ocorrer');
});

test('histórico: resumo confirmado conserva os valores e a mensagem; revisão explícita continua bloqueada', async t => {
  const { window, document, chamadas } = await abrirTela(t, [confirmado], detalheConfirmado);
  assert.deepEqual(JSON.parse(JSON.stringify(window.obterResumoDetalhe(detalheConfirmado, confirmado))), {
    totalVenda: 100, totalPago: 40, saldoRestante: 60
  });
  for (const parcial of [
    { ...detalheConfirmado, resumo: { ...detalheConfirmado.resumo, baixaCreditoEmRevisao: true } },
    { ...detalheConfirmado, pagamentos: [{ valor: null }] },
    { ...detalheConfirmado, resumo: { ...detalheConfirmado.resumo, totalPago: '' } },
    { ...detalheConfirmado, resumo: null }
  ]) assert.throws(() => window.obterResumoDetalhe(parcial, confirmado), /revisão/);
  document.querySelector('[data-acao="saldo"]').click();
  await flush();
  const envios = chamadas.filter(c => c.options.method === 'POST');
  assert.equal(envios.length, 1, 'o único envio é atendido pelo mock local');
  const mensagem = JSON.parse(envios[0].options.body).mensagem.replace(/\s/g, ' ');
  assert.match(mensagem, /Valor do pedido: \*R\$ 100,00\*/);
  assert.match(mensagem, /Valor pago: \*R\$ 40,00\*/);
  assert.match(mensagem, /Restante a pagar: \*R\$ 60,00\*/);
});
