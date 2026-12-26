'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { createDispatcher } = require('../src/services/legado/postgres-leitura/dispatcher');
const { prepare } = require('../src/services/legado/postgres-leitura/query');

const base = { idMestre: 271974, saida: 271974, empresa: -1, pdv: 0, numero: '0020215', situacao: 'N',
  total: 100, totalPago: 40, saldoRestante: 60, cliente: { favorecido: 10, nome: 'Teste' } };
const linha = { saidaItem: 1, sequencia: 1, item: 14, descricao: 'Panela', quantidade: 2, preco: 50, subtotal: 100 };
const detalhe = { carradaAtual: { codigo: 1719, descricao: 'Carrada Teste' }, itens: [linha], valorEmbutido: null };

test('consulta pelo número exato não usa pesquisa por prefixo e preserva os zeros', async () => {
  const filename = path.resolve(__dirname, '../src/services/legado/postgres-leitura/pedidos.service.js');
  const mod = new Module(filename, module);
  const consultas = [];
  mod.require = id => {
    assert.equal(id, './query');
    return { projecaoV2Ativa: () => true, query: async (sql, params, opts) => {
      consultas.push({ sql, params, opts });
      const prepared = prepare(sql, params, 'fbw_9d6c6c740c584d28', { v2: true, ...opts });
      assert.match(prepared.text, /TRIM\(COALESCE\(m\.numero_original,v\.numero\)\) = \$1/);
      assert.match(prepared.text, /refs_favorecidos_pedido/);
      assert.doesNotMatch(sql, /LIKE/);
      return [];
    } };
  };
  mod._compile(fs.readFileSync(filename, 'utf8'), filename);
  await mod.exports.consultarPorNumeroExato('0020215');
  assert.deepEqual(consultas[0].params, ['0020215']);
  assert.equal(consultas[0].opts.porNumeroExato, true);
  assert.equal(consultas.length, 1);
});

test('abertura exata retorna cabeçalho, saldo e itens em uma chamada sem reler cabeçalho', async t => {
  const row = { ...base, chave_pedido_v2: 20215, favorecido: 10, vendedor: 11 };
  let rows = [row], calls = [];
  const dispatcher = createDispatcher({ services: {
    pedidos: {
      pesquisarPedidos: () => { throw new Error('Pesquisa geral proibida'); },
      consultarPorNumeroExato: async numero => { calls.push(['numero', numero]); return rows; },
      mapPedidoBase: ({ chave_pedido_v2, ...r }) => r,
      buscarItensDaReferencia: async (id, numero) => { calls.push(['itens', id, numero]); return detalhe; },
      buscarDetalheEdicaoPedido: () => { throw new Error('Cabeçalho não deve ser relido'); }
    },
    pagamentos: { enriquecerPedidosComResumo: async refs => {
      calls.push(['financeiro', refs[0].chavePedidoV2]); return [{ ...refs[0], totalPago: 40, saldoRestante: 60 }];
    } },
    pedidosV2: { consultarDetalheNativo: async () => null, consultarDetalheEditavel: async () => null }
  } });
  const abrir = () => dispatcher.dispatch('GET','/api/legado/pedidos/abrir', { query: { numero:'0020215' } });
  const resultado = await abrir();
  assert.equal(resultado.data.length, 1);
  assert.equal(resultado.resumoFinanceiro.saldoRestante, 60);
  assert.deepEqual(resultado.itensPedido.itens, [linha]);
  assert.deepEqual(calls, [['numero','0020215'], ['financeiro',20215], ['itens','271974','0020215']]);
  assert.doesNotMatch(JSON.stringify(resultado), /chave_pedido_v2|chavePedidoV2/);
  calls = []; rows = [row, { ...row, saida: 271975, idMestre: 271975 }];
  assert.equal((await abrir()).data.length, 2);
  assert.deepEqual(calls, [['numero','0020215']]);
  calls = []; rows = [];
  assert.equal((await abrir()).data.length, 0);
  assert.deepEqual(calls, [['numero','0020215']]);
});

test('serviço da tela normaliza o detalhe direto sem outra consulta', async () => {
  const filename = path.resolve(__dirname, '../src/services/legado/pedido/pedidosLegado.service.js');
  const mod = new Module(filename, module);
  const chamadas = [];
  const bridge = { get: async (url, filters) => {
    chamadas.push(url);
    assert.equal(url, '/api/legado/pedidos/abrir');
    assert.equal(filters.numero, '0020215');
    return { data:[base], resumoFinanceiro: { numero:base.numero, saida:base.saida, empresa:base.empresa,pdv:base.pdv,totalPago:40,saldoRestante:60 }, itensPedido:detalhe };
  } };
  mod.require = id => id === '../legadoBridge.service' ? bridge : id === './valor-embutido.service'
    ? { obterValorEmbutido: async () => null } : {};
  mod._compile(fs.readFileSync(filename,'utf8'),filename);
  const r = await mod.exports.abrirPedidoPorNumero('0020215');
  assert.equal(r.pedidos[0].saldoRestante,60);
  assert.deepEqual(r.detalhe.itens,[linha]);
  assert.deepEqual(chamadas,['/api/legado/pedidos/abrir']);
});

function tela(search, dados) {
  const html = fs.readFileSync(path.resolve(__dirname,'../views/legado/pedido/pedidos-legado.html'),'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const elementos = new Map(), eventos = new Map(), chamadas = [];
  const element = id => {
    if(!elementos.has(id)) elementos.set(id, {
      value:'',textContent:'',innerHTML:'',disabled:false,style:{},
      classList:{add(){},remove(){},toggle(){},contains(){return false}},
      addEventListener(){},querySelectorAll(){return[]},setAttribute(){},focus(){}
    });
    return elementos.get(id);
  };
  const sandbox = {
    PedidoValorEmbutido: require('../public/js/pedido-valor-embutido'),
    document:{getElementById:element,querySelectorAll:()=>[],addEventListener(){},body:{style:{}}},
    window:{location:{origin:'https://example.test',search},addEventListener:(tipo,fn)=>eventos.set(tipo,fn)},
    URL, URLSearchParams, setTimeout, clearTimeout, console, dados, chamadas
  };
  vm.createContext(sandbox);vm.runInContext(script,sandbox);
  vm.runInContext(`
    fetchJson = async (url) => {
      chamadas.push(url);
      if (url.startsWith('/api/legado/pedidos/abrir?')) return {data:dados};
      if (url.startsWith('/api/legado/pedidos?')) return {data:[]};
      throw new Error('Requisição inesperada: '+url);
    };
    renderizarPedidoCompleto = () => {};
    renderizarItens = () => {};
    buscarCatalogoAtualEdicao = async () => new Map();
  `,sandbox);
  return { abrir:()=>eventos.get('DOMContentLoaded')(), chamadas, ler:s=>JSON.parse(vm.runInContext(`JSON.stringify(${s})`,sandbox)) };
}

test('URL com número carrega o pedido completo sem pedir /itens, preserva busca manual', async () => {
  const ctx = tela('?numero=0020215',{pedidos:[base],detalhe});
  await ctx.abrir();
  assert.deepEqual(ctx.chamadas,['/api/legado/pedidos/abrir?numero=0020215']);
  assert.equal(ctx.ler('pedidoCarregado.numero'),'0020215');
  assert.equal(ctx.ler('pedidoCarregado.saldoRestante'),60);
  assert.deepEqual(ctx.ler('pedidoCarregado.itens'),[linha]);
  const duplicado = tela('?numero=0020215',{pedidos:[base,{...base,idMestre:271975}],detalhe:null});
  await duplicado.abrir();
  assert.equal(duplicado.ler('pedidoCarregado'),null);
  assert.equal(duplicado.ler('pedidosEncontrados.length'),2);
  const pesquisa = tela('?cliente=Teste',{});
  await pesquisa.abrir();
  assert.deepEqual(pesquisa.chamadas,['/api/legado/pedidos?cliente=Teste']);
});
