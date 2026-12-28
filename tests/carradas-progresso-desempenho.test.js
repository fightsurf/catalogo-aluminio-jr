'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../src/services/legado/carradas-progresso/carradas-progresso.service.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../views/legado/carradas/carradas-progresso.html'), 'utf8');
const base = [1, 2, 3, 4].map((saida, i) => ({
  codigo: saida, numero: saida <= 2 ? '0001' : '000' + saida, empresa: -1, saida, pdv: 0,
  total: 100, data: '2026-12-24', dataExpedicao: '',
  qtdeVolume: 2, cliente: { nome: 'Cliente ' + saida, favorecido: saida, telefonePrincipal: '123' },
  itens: [{ item: 14, descricao: 'Panela', quantidade: i + 1, preco: 20 }]
}));
const refs = base.map(p => ({ chavePedidoV2: p.saida, numeroCarrada: p.numero, numero: String(p.saida),
  empresa: p.empresa, saida: p.saida, pdv: p.pdv, total: p.total, favorecido: p.cliente.favorecido }));

function ambiente({pedidos = base, erro = false} = {}) {
  const calls = { referencias: 0, pagamentos: 0, baixas: 0, status: 0, nomes: 0 };
  const deps = {
    '../../../../db/connection': { query: async sql => {
      if (sql.includes("to_regclass('public.carradas_pedidos_fases')")) return { rows: [{ fases: 1, etiquetas_clientes: 1, etiquetas_pedidos: 1, local_entrega: 1, notificacoes: 1 }] };
      if (sql.includes('SELECT codigo_carrada, numero_pedido, saida, fase_codigo')) return { rows: [{ saida: 1, numero_pedido: '0001', fase_codigo: 'PAGAMENTO_QUITADO', valor_boolean: true }] };
      return { rows: [] };
    }},
    crypto: require('node:crypto'),
    '../../logistica/agenciaRecebimentoService': { garantirEstruturaAgencias: async () => {} },
    '../carradas/carradas.service': { buscarResumoCarrada: async () => assert.fail('não deve montar resumo redundante') },
    '../pagamentos/pagamentos.service': { buscarPedidoComPagamentos: async () => assert.fail('não deve consultar por pedido') },
    '../postgres-leitura/carradas.service': {
      buscarDetalheCarrada: async (_, tx, opcoes) => {
        assert.equal(opcoes.comReferenciasFinanceiras, true);
        return { codigo: 20, data: '2026-12-24', descricao: 'Teste', pedidos,
          referenciasFinanceiras: refs.filter(r => pedidos.some(p => p.saida === r.saida)).reverse() };
      },
      listarReferenciasDaCarrada: async () => { calls.referencias++; assert.fail('não deve repetir a consulta dos pedidos'); }
    },
    '../postgres-leitura/pagamentos.service': {
      enriquecerPedidosComResumo: async lista => {
        calls.pagamentos++;
        assert.equal(lista.length, pedidos.length);
        const valores = [50, 110, 20, 100];
        const resultado = lista.map(r => ({ ...r, totalVenda: 100, totalPago: valores[r.saida-1], saldoRestante: 100-valores[r.saida-1] }));
        return erro ? resultado.slice(1) : resultado;
      }
    },
    '../clientes-creditos/clientes-creditos.service': {
      aplicarBaixasEmPedidos: async lista => { calls.baixas++; return lista.map(r => r.saida === 3 ? { ...r, saldoRestante: 0, saldoRestanteReal: 80, baixadoParaCredito: true, valorBaixadoParaCredito: 80, statusFinanceiroLabel: 'Baixa para crédito' } : r); }
    },
    '../produtos-nomes-resumo.service': { aplicarNomesPostgresEmCarradas: async lista => { calls.nomes++; return structuredClone(lista); } },
    './volumes-v2.service': { buscarVersoesDaCarrada: async () => [] },
    './carradas-status-resumo.service': { salvarStatusLinha: async () => { calls.status++; } }
  };
  const m = { exports: {} };
  new Function('require', 'module', 'exports', source)(nome => deps[nome] || {}, m, m.exports);
  return { service: m.exports, calls };
}
test('matriz consulta pagamentos e baixas uma única vez, mesmo para números comerciais repetidos', async () => {
  const {service, calls} = ambiente();
  const m = await service.buscarMatriz(20);
  assert.deepEqual(calls, { referencias: 0, pagamentos: 1, baixas: 1, status: 1, nomes: 1 });
  assert.equal(m.carrada.totalSaldoReceber, 50);
  assert.equal(m.carrada.totalItens, 10);
  assert.equal(m.carrada.totalValorPedidos, 400);
  const f = m.pedidos.map(p => p.fases.PAGAMENTO_QUITADO);
  assert.deepEqual(f.map(p => p.saldoRestante), [50, -10, 0, 0]);
  assert.deepEqual(f.map(p => p.concluido), [true, true, true, true]);
  assert.equal(f[0].marcadoManual, true);
  assert.equal(f[0].automaticoQuitado, false);
  assert.equal(f[2].saldoRestanteReal, 80);
  assert.equal(f[2].baixadoParaCredito, true);
  assert.equal(m.pedidos[3].resumoPedido.itens[0].item, 14);
});
test('resposta financeira incompleta não marca quitação nem persiste status', async () => {
  const {service, calls} = ambiente({erro: true});
  await assert.rejects(service.buscarMatriz(20), {statusCode: 503});
  assert.equal(calls.status, 0);
});
test('carrada vazia não consulta o financeiro', async () => {
  const {service, calls} = ambiente({pedidos: []});
  const m = await service.buscarMatriz(20);
  assert.equal(m.carrada.totalSaldoReceber, 0);
  assert.equal(calls.pagamentos, 0);
  assert.equal(calls.baixas, 0);
});
test('navegação usa apenas vizinhas e não impede o uso da matriz pronta', async t => {
  const {service} = ambiente();
  const matriz = await service.buscarMatriz(20);
  const calls = [], pendentes = new Map(), errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(html, {url: 'https://teste.invalid/legado/carradas/progresso?codigo=20',runScripts:'dangerously',virtualConsole:vc,
    beforeParse(win) { win.fetch = url => { calls.push(url); return new Promise(resolve => pendentes.set(url, resolve)); }; }});
  t.after(() => dom.window.close());
  const api = '/api/legado/carradas-progresso/20', nav = '/api/legado/carradas/20/vizinhas';
  const q = selector => dom.window.document.querySelector(selector);
  assert.deepEqual(calls.sort(), [api, nav].sort());
  pendentes.get(api)({ok:true,json:async()=>({success:true,data:matriz})});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(q('#tbodyMatriz').textContent, /Cliente 1/i);
  assert.equal(q('#btnMudarCarradaLote').disabled, false);
  assert.equal(q('#btnCarradaAnterior').disabled, true);
  pendentes.get(nav)({ok:true,json:async()=>({success:true,data:{anterior:19,proxima:21}})});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(q('#btnCarradaAnterior').disabled, false);
  assert.equal(q('#btnProximaCarrada').disabled, false);
  assert.deepEqual(errors, []);
});

test('clique na coluna de pagamento abre o pedido da linha em outra aba com uma única consulta por número', async t => {
  const matriz = await ambiente({ pedidos: base.slice(0, 2) }).service.buscarMatriz(20);
  // As duas linhas exibem o mesmo número na carrada. Os cabeçalhos financeiros são diferentes.
  assert.deepEqual(matriz.pedidos.map(p => [p.numero, p.numeroPagamento]), [['0001', '1'], ['0001', '2']]);
  matriz.pedidos[1].numeroPagamento = '0020216';
  const abas = [], consultas = [], erros = [];
  const virtualConsole = new VirtualConsole().on('jsdomError', e => erros.push(e.message));
  const resposta = data => ({ ok: true, json: async () => ({ success: true, data }) });
  const progresso = new JSDOM(html, {
    url: 'https://teste.invalid/legado/carradas/progresso?codigo=20',
    runScripts: 'dangerously', virtualConsole,
    beforeParse(win) {
      win.open = (url, destino) => abas.push([url, destino]);
      win.fetch = async url => resposta(url.endsWith('/vizinhas') ? {} : matriz);
    }
  });
  t.after(() => progresso.window.close());
  await new Promise(resolve => setImmediate(resolve));
  const botoes = progresso.window.document.querySelectorAll('#tbodyMatriz [data-fase-codigo="PAGAMENTO_QUITADO"]');
  assert.equal(botoes.length, 2);
  botoes[1].click();
  assert.deepEqual(abas, [['/pagamentos?numero=0020216', '_blank']]);

  const pagina = fs.readFileSync(path.join(__dirname, '../views/legado/pagamentos/pagamentos.html'), 'utf8');
  const pagamentos = new JSDOM(pagina, {
    url: new URL(abas[0][0], progresso.window.location.href).href,
    runScripts: 'dangerously', virtualConsole,
    beforeParse(win) {
      win.PedidoRequisicao = require('../public/js/pedido-requisicao');
      win.fetch = async (url, opcoes = {}) => {
        consultas.push([opcoes.method || 'GET', url]);
        return resposta({
          pedido: { ...base[1], numero: '0020216' }, pagamentos: [],
          resumo: { totalVenda: 100, totalPago: 0, saldoRestante: 100 }
        });
      };
    }
  });
  t.after(() => pagamentos.window.close());
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(erros, []);
  assert.deepEqual(consultas, [['GET', '/api/legado/pagamentos/pedido?numero=0020216']]);
  const painel = pagamentos.window.document.querySelector('#painelPedidoSelecionado');
  assert.match(painel.textContent, /0020216/);
  assert.match(painel.textContent, /Cliente 2/);
  assert.ok(painel.querySelector('#formPagamento'));
});
