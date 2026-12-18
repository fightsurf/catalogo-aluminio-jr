'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM,VirtualConsole}=require('jsdom');
const root=path.join(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const html=read('views/legado/pedido/pedidos-legado.html');
const modalJs=read('public/js/pedido-nfe.js');
const fiscalHtml=read('views/fiscal/nfe.html'),fiscalJs=read('public/js/fiscal-rascunho.js');
const tick=()=>new Promise(r=>setImmediate(r));
function fixture(){
  return {ambiente:'2',emissaoHabilitada:false,revisaoXml:'a'.repeat(64),
    pedido:{id:'123',numero:'0001',situacao:'A',cancelado:false,total:'3600.00',cliente:{nome:'Nome comercial',codigo:'10'}},
    destinatarioFiscal:{status:'disponivel',dados:{documento:'12345678000195',razaoSocial:'EMPRESA FISCAL',indicadorIE:'1',codigoMunicipio:'2104057',uf:'MA'}},
    totais:{totalPedido:'3600.00',somaItens:'3600.00',conciliado:true},
    itens:[{linha:1,itemLegado:'1',descricao:'<img src=x onerror=alert(1)>',quantidade:'120.0000',preco:'30.0000000000',subtotal:'3600.00',subtotalCalculado:'3600.00',status:'pendente_revisao',perfil:{codigoExterno:'1',ncm:'76151000',ncmCadastro:'76151000',unidade:'UN'}}],
    emitente:{crt:'1'},operacao:'interestadual',pendencias:[]};
}
test('botão do pedido abre modal usando dados fiscais, edita quantidades/preços e recalcula sem escrever no pedido',async()=>{
  const dom=new JSDOM(html,{url:'https://example.invalid/legado/pedidos',runScripts:'outside-only',virtualConsole:new VirtualConsole()});
  try {
    const w=dom.window,$=id=>w.document.getElementById(id),r=fixture(),calls=[];
    const dialog=$('modalPedidoNfe');
    dialog.showModal=()=>dialog.setAttribute('open','');dialog.close=()=>dialog.removeAttribute('open');
    w.fetch=async(url,opts)=>{calls.push([url,opts]);return {ok:true,json:async()=>({ok:true,rascunho:r})}};
    w.eval(modalJs);
    assert.ok($('btnGerarNfe'));
    await w.PedidoNfe.abrir({idMestre:123,numero:'0001'});
    assert.equal(dialog.open,true);assert.equal($('pedidoNfeCliente').textContent,'EMPRESA FISCAL');
    assert.equal($('pedidoNfeDocumento').textContent,'12345678000195');
    assert.equal($('pedidoNfeItens').querySelectorAll('img').length,0);
    const [q,p]=$('pedidoNfeItens').querySelectorAll('input');
    q.value='100';p.value='27,50';q.dispatchEvent(new w.Event('input'));
    assert.equal($('pedidoNfeTotal').textContent,'R$ 2.750,00');
    assert.equal($('pedidoNfeOriginal').textContent,'R$ 3.600,00');
    assert.equal($('pedidoNfeContinuar').disabled,false);
    q.value='0';q.dispatchEvent(new w.Event('input'));assert.equal($('pedidoNfeContinuar').disabled,true);
    q.value='100';q.dispatchEvent(new w.Event('input'));
    $('pedidoNfeForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
    const draft=JSON.parse(w.sessionStorage.getItem('aluminio-jr:nfe-pedido-v1'));
    assert.equal(draft.id,'123');assert.deepEqual(draft.ajustes.itens,[{linha:1,quantidade:'100.0000',preco:'27.5000000000'}]);
    assert.equal(calls.length,1);assert.equal(calls[0][1].method,undefined);
    assert.equal(r.itens[0].quantidade,'120.0000');
    $('pedidoNfeFechar').click();assert.equal(dialog.open,false);
  } finally {dom.window.close();}
});
test('cadastro fiscal ausente bloqueia continuar',async()=>{
  const dom=new JSDOM(html,{url:'https://example.invalid/legado/pedidos',runScripts:'outside-only',virtualConsole:new VirtualConsole()});
  try {
    const w=dom.window,$=id=>w.document.getElementById(id),r=fixture();
    $('modalPedidoNfe').showModal=()=>$('modalPedidoNfe').setAttribute('open','');
    r.destinatarioFiscal={status:'ausente'};
    w.fetch=async()=>({ok:true,json:async()=>({ok:true,rascunho:r})});
    w.eval(modalJs);await w.PedidoNfe.abrir({idMestre:123,numero:'0001'});
    assert.equal($('pedidoNfeCadastro').hidden,false);assert.equal($('pedidoNfeContinuar').disabled,true);
    assert.equal($('pedidoNfeDocumento').textContent,'Não cadastrado');
  } finally {dom.window.close();}
});
test('transferência prepara a prévia ajustada por POST autenticado e não gera XML',async()=>{
  const dom=new JSDOM(fiscalHtml,{url:'https://example.invalid/fiscal/nfe?pedidoFiscal=1#rascunhoTitulo',runScripts:'outside-only',virtualConsole:new VirtualConsole()});
  try{
    const w=dom.window,$=id=>w.document.getElementById(id),r=fixture(),calls=[];
    r.ajustes={revisaoOriginal:r.revisaoXml,itens:[{linha:1,quantidade:'100.0000',preco:'27.5000000000'}]};
    r.itens[0]={...r.itens[0],...r.ajustes.itens[0],original:{quantidade:'120.0000',preco:'30.0000000000',subtotal:'3600.00'},subtotal:'2750.00',subtotalCalculado:'2750.00'};
    r.totais.totalAjustado='2750.00';r.revisaoXml='b'.repeat(64);
    w.sessionStorage.setItem('aluminio-jr:nfe-pedido-v1',JSON.stringify({id:'123',numero:'0001',ajustes:r.ajustes}));
    w.fetch=async(url,opts)=>{calls.push([url,opts]);return {ok:true,json:async()=>({ok:true,rascunho:r})}};
    w.eval(fiscalJs);await tick();
    assert.equal($('rascunhoResultado').hidden,false);
    assert.match($('rascunhoResumo').textContent,/R\$ 2.750,00/);
    assert.match($('rascunhoResumo').textContent,/R\$ 3.600,00/);
    assert.equal($('xmlTesteConfirmar').checked,false);
    assert.equal(calls.length,1);assert.match(calls[0][0],/\/previa-ajustada\?/);
    assert.equal(calls[0][1].headers['X-Fiscal-Request'],'1');
    assert.equal(w.sessionStorage.getItem('aluminio-jr:nfe-pedido-v1'),null);
  }finally{dom.window.close();}
});
