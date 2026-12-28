'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const html = read('views/legado/pedidos-insercao-v2/pedidos-insercao-v2.html');

test('exibe a data civil da carrada sem deslocamento de fuso e mantém o modo automático', () => {
  const formatar = html.match(/    function formatarData\(valor\) \{[\s\S]*?\n    \}/)[0];
  const iso = html.match(/    function obterDataIsoCarrada\(valor\) \{[\s\S]*?\n    \}/)[0];
  const fn = new Function(formatar + '\n' + iso + '\nreturn formatarData;')();
  assert.equal(fn('2026-12-28'), '28/12/2026');
  assert.equal(fn('2026-12-28T00:00:00.000Z'), '28/12/2026');
  assert.equal(fn(null), '-');
  assert.doesNotMatch(html, /tipoRelatorio|caixa-explicativa|Módulo paralelo da V1|Inserção de pedido no legado V2/);
  assert.match(html, /const kitFeirinhaDetectado = precosUniformes;/);
});

test('seletor de carradas faz uma leitura compacta da última semana e mantém código antigo selecionado', async () => {
  const source = read('src/services/legado/postgres-leitura/carradas.service.js');
  const chamadas = [];
  const modulo = { exports: {} };
  new Function('require', 'module', 'exports', source)(
    () => ({query: async (...args) => {
      chamadas.push(args);
      return [{codigo:1717,data:'2026-12-21',motorista:'TESTE',analisado:'N'}];
    }}), modulo, modulo.exports
  );
  const dados = await modulo.exports.listarSelecaoPedido();
  await modulo.exports.listarSelecaoPedido('1717');
  assert.equal(dados[0].data, '2026-12-21');
  assert.equal(chamadas.length, 2);
  assert.match(chamadas[0][0], /GC\.DATA >= CURRENT_DATE - 7/);
  assert.doesNotMatch(chamadas[0][0], /JOIN|SAIDAS|PEDIDOS/i);
  assert.deepEqual(chamadas[0][1], []);
  assert.match(chamadas[1][0], /OR GC\.CODIGO = \?/);
  assert.deepEqual(chamadas[1][1], [1717]);
  assert.deepEqual(chamadas[1][2], {leituraCompacta:true});
  const { prepare } = require('../src/services/legado/postgres-leitura/query');
  const prepared = prepare(chamadas[1][0], chamadas[1][1], 'fbw_0123456789abcdef', {carradas:true});
  assert.match(prepared.text, /CURRENT_DATE - 7/);
  assert.match(prepared.text, /GC\.CODIGO = \$1/);
  assert.deepEqual(prepared.values, [1717]);
});

test('consulta de produtos seleciona cinco campos e atualiza somente os IDs do pedido', async () => {
  const source = read('src/services/produto/produto.service.js');
  const func = source.match(/async function listarParaPedido\([\s\S]*?\n\}/)[0];
  const calls = [];
  const fn = new Function('pool', func + '\nreturn listarParaPedido;')({
    query:async (...args) => {
      calls.push(args);
      return { rows: [] };
    }
  });
  await fn();
  await fn({ ids:'1,3,3' });
  assert.match(calls[0][0], /SELECT id, nome, preco, item_legado, foto/);
  assert.doesNotMatch(calls[0][0], /JOIN/i);
  assert.match(calls[1][0], /id = ANY\(\$1::bigint\[\]\)/);
  assert.deepEqual(calls[1][1], [[1,3]]);
  await assert.rejects(fn({ids:'1,x'}), {status:400});
  assert.match(html, /carregarProdutosParaImportacao\(itensPedido\.map/);
});

test('endereço canônico preserva parâmetros de links antigos, sem alterar a API de gravação', () => {
  const server = read('server.js');
  assert.match(server, /app\.use\('\/pedidos-insercao-v2', pedidosInsercaoLegadoV2ViewRoutes\)/);
  const redirect = server.split('\n').find(l=>l.startsWith("app.use('/legado/pedidos-insercao-v2'"));
  let result;
  new Function('app', redirect)({use:(p,handler)=>handler(
    {originalUrl:'/legado/pedidos-insercao-v2?favorecido=10'},
    {redirect:(code,url)=>{result={code,url};}}
  )});
  assert.deepEqual(result,{code:308,url:'/pedidos-insercao-v2?favorecido=10'});
  assert.match(server, /app\.use\('\/api\/legado\/pedidos-insercao-v2', pedidosInsercaoLegadoV2Routes\)/);
});
