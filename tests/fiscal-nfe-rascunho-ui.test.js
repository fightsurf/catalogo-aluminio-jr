'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const raiz = path.join(__dirname, '..');
const html = readFileSync(path.join(raiz, 'views/fiscal/nfe.html'), 'utf8');
const js = readFileSync(path.join(raiz, 'public/js/fiscal-rascunho.js'), 'utf8');
const esperado = {id:'123',numero:'0000123',total:'123.45',cliente:{nome:'<img src=x onerror=alert(1)>',cidade:'Teste',uf:'PB'},cancelado:false};
function resposta(data) { return { ok: true, json: async () => data }; }
function fixture() {
  return {
    ok: true, rascunho: { emissaoHabilitada:false, pedido:{numero:'0000123',cliente:{...esperado.cliente,codigoMunicipio:'2504306'}},
      emitente:{razaoSocial:'Empresa fictícia'}, operacao:'interna',
      totais:{totalPedido:'123.45',somaItens:'123.45',conciliado:true,valorNfe:null},
      itens:[{linha:1,descricao:'<img src=x onerror=alert(1)>',quantidade:'3.0000',preco:'41.1500000000',subtotal:'123.45',subtotalCalculado:'123.45',
        status:'sem_vinculo',alertas:['Sem vínculo explícito']}],
      pendencias:[{mensagem:'Revisar regras fiscais'}],
    }
  };
}
const tick = () => new Promise(r => setImmediate(r));
function criarDOM(fetch) {
  const dom = new JSDOM(html, { runScripts:'outside-only', url:'https://example.invalid/fiscal/nfe' });
  dom.window.fetch = fetch;
  dom.window.eval(js);
  const $ = id => dom.window.document.getElementById(id);
  function digitar(n) {
    $('rascunhoNumero').value = n;
    $('rascunhoNumero').dispatchEvent(new dom.window.Event('input'));
  }
  function enviar() { $('rascunhoBusca').dispatchEvent(new dom.window.Event('submit', {bubbles:true,cancelable:true})); }
  return {dom,$,digitar,enviar};
}
test('fluxo da interface pesquisa, seleciona e mostra rascunho sem interpretar HTML externo', async () => {
  const calls = [];
  const {dom,$,digitar,enviar} = criarDOM(async url => {
    calls.push(url);
    return resposta(url.includes('/pedidos/') ? fixture() : {ok:true,pedidos:[esperado]});
  });
  try {
    digitar('123'); enviar(); await tick();
    assert.equal($('rascunhoEscolha').hidden,false);
    assert.equal($('rascunhoPedido').value,'123');
    assert.equal($('rascunhoGerar').disabled,false);
    $('rascunhoGerar').click(); await tick();
    assert.equal($('rascunhoResultado').hidden,false);
    assert.match($('rascunhoResumo').textContent,/R\$ 123,45/);
    assert.match($('rascunhoItens').textContent,/Sem vínculo/);
    assert.equal($('rascunhoResultado').querySelectorAll('img').length,0);
    assert.match($('rascunhoMensagem').textContent,/Nenhuma nota foi emitida/);
    assert.deepEqual(calls, ['/api/fiscal/nfe/rascunho/pedidos?numero=123','/api/fiscal/nfe/rascunho/pedidos/123?numero=0000123']);
    digitar('124');
    assert.equal($('rascunhoResultado').hidden,true);
    assert.equal($('rascunhoGerar').disabled,true);
  } finally { dom.window.close(); }
});
test('consulta antiga é ignorada quando o usuário muda o número', async () => {
  let resolveAntiga;
  const {dom,$,digitar,enviar} = criarDOM(() => new Promise(resolve => {resolveAntiga = resolve;}));
  try {
    digitar('123'); enviar(); digitar('456');
    resolveAntiga(resposta({ok:true,pedidos:[esperado]})); await tick();
    assert.equal($('rascunhoEscolha').hidden,true);
    assert.equal($('rascunhoResultado').hidden,true);
    assert.equal($('rascunhoPesquisar').disabled,false);
  } finally {dom.window.close();}
});
test('pedido cancelado não habilita geração e pedido ambíguo exige seleção', async () => {
  for (const pedidos of [[{...esperado,cancelado:true}],[esperado,{...esperado,id:'456'}]]) {
    const {dom,$,digitar,enviar} = criarDOM(async () => resposta({ok:true,pedidos}));
    try {
      digitar('123'); enviar(); await tick();
      assert.equal($('rascunhoGerar').disabled,true);
      if (pedidos.length === 2) {
        $('rascunhoPedido').value = '456';
        $('rascunhoPedido').dispatchEvent(new dom.window.Event('change'));
        assert.equal($('rascunhoGerar').disabled,false);
      }
    } finally {dom.window.close();}
  }
});
