'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const raiz = path.join(__dirname, '..');
const html = readFileSync(path.join(raiz, 'views/fiscal/nfe.html'), 'utf8');
const js = readFileSync(path.join(raiz, 'public/js/fiscal-rascunho.js'), 'utf8');
const fiscalDisponivel = () => ({status:'disponivel',versao:1,dados:{documento:'12345678000195',razaoSocial:'EMPRESA FICTÍCIA',indicadorIE:'1',ie:'123456789',logradouro:'RUA TESTE',numero:'1',bairro:'CENTRO',cep:'58884000',municipio:'Estreito',uf:'MA',codigoMunicipio:'2104057'}});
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
test('ensaio exige confirmação e envia somente campos de teste; editar ou trocar pedido invalida download', async ()=>{
  const f=fixture();const d=f.rascunho;
  d.revisaoXml='teste';d.emitente.crt='1';d.pedido.id='123';d.pedido.situacao='A';
  d.itens[0].status='pendente_revisao';d.itens[0].perfil={codigoExterno:'P1',ncm:'76151000',ncmCadastro:'76151000',unidade:'UN'};d.destinatarioFiscal=fiscalDisponivel();
  const posts=[];
  const {dom,$,digitar,enviar}=criarDOM(async (url,opts)=>{
    if(opts?.method==='POST'){
      posts.push({url,opts});
      return resposta({ok:true,resultado:{ambiente:'2',autorizado:false,transmitido:false,xsdValidado:true,assinaturaVerificada:true,emissaoHabilitada:false,xml:'<teste/>',chave:'1'.repeat(44),serie:99,numero:1,schema:'PL_010i_v1.02'}});
    }
    return resposta(url.includes('/pedidos/')?f:{ok:true,pedidos:[esperado]});
  });
  try{
    digitar('123');enviar();await tick();$('rascunhoGerar').click();await tick();
    assert.equal($('xmlTesteSecao').hidden,false); assert.equal($('xmlTesteForm').hidden,false);
    const form=$('xmlTesteForm'), campos=form.elements;
    assert.equal(campos.ncm_1.value,'76151000');assert.equal(campos.ncm_1.readOnly,true);assert.equal(campos.cfop_1.value,'');assert.equal($('xmlTesteBaixar').hidden,true);
    assert.ok([...campos.pagamento.options].some(o=>o.value==='17'));
    assert.ok([...campos.pagamento.options].some(o=>o.value==='20'));
    form.dispatchEvent(new dom.window.Event('submit',{cancelable:true})); await tick();assert.equal(posts.length,0);
    const valores={documento:'12345678000195',indicadorIE:'1',ie:'123456789',logradouro:'RUA TESTE',numero:'1',bairro:'CENTRO',cep:'58884000',cfop_1:'5101',origem_1:'0',unidade_1:'UN',consumidorFinal:'0',presenca:'1',frete:'1',pagamento:'20',prazo:'0'};
    for(const [k,v] of Object.entries(valores)) {campos[k].value=v; campos[k].dispatchEvent(new dom.window.Event('change',{bubbles:true}));}
    $('xmlTesteConfirmar').checked=true;
    form.dispatchEvent(new dom.window.Event('submit',{cancelable:true}));await tick();
    assert.equal(posts.length,1);const b=JSON.parse(posts[0].opts.body);assert.equal(b.confirmado,true);assert.equal(b.pagamento,'20');assert.equal(b.prazo,'0');assert.equal(b.itens[0].ncm,'76151000');assert.equal(b.revisaoXml,'teste');assert.equal(posts[0].opts.headers['X-Fiscal-Request'],'1');
    assert.equal($('xmlTesteBaixar').hidden,false);assert.match($('xmlTesteMensagem').textContent,/Nenhuma NF-e foi transmitida/);
    campos.ncm_1.dispatchEvent(new dom.window.Event('input',{bubbles:true}));assert.equal($('xmlTesteBaixar').hidden,true);
    digitar('456');assert.equal($('xmlTesteSecao').hidden,true);
  }finally{dom.window.close();}
});
test('autorização pela interface exige preparação e confirmação separada de transmissão',async()=>{
  const f=fixture(),d=f.rascunho;d.revisaoXml='a'.repeat(64);d.emitente.crt='1';d.pedido.id='123';d.pedido.situacao='A';
  d.itens[0].status='pendente_revisao';d.itens[0].perfil={codigoExterno:'P1',ncm:'76151000',ncmCadastro:'76151000',unidade:'UN'};d.destinatarioFiscal=fiscalDisponivel();
  const calls=[],chave='25'+'1'.repeat(42);
  const {dom,$,digitar,enviar}=criarDOM(async(url,opts)=>{
    if(opts?.method==='POST'){
      calls.push({url,body:JSON.parse(opts.body)});
      return resposta({ok:true,resultado:{ambiente:'2',emissaoProducao:false,chave,serie:99,numero:1,estado:url.endsWith('/transmitir')?'autorizado':'preparado',xml:'<teste/>',protocolo:url.endsWith('/transmitir')?'225260000000001':null}});
    }
    return resposta(url.includes('/pedidos/')?f:{ok:true,pedidos:[esperado]});
  });
  try{
    dom.window.confirm=()=>true;
    digitar('123');enviar();await tick();$('rascunhoGerar').click();await tick();
    const campos=$('xmlTesteForm').elements;
    const valores={documento:'12345678000195',indicadorIE:'1',ie:'123456789',logradouro:'RUA TESTE',numero:'1',bairro:'CENTRO',cep:'58884000',cfop_1:'5101',origem_1:'0',unidade_1:'UN',consumidorFinal:'0',presenca:'1',frete:'0',pagamento:'14',prazo:'1'};
    for(const [k,v] of Object.entries(valores)){campos[k].value=v;campos[k].dispatchEvent(new dom.window.Event('change',{bubbles:true}));}
    $('xmlTesteConfirmar').checked=true;
    $('autPreparar').click();await tick();assert.equal(calls.length,0);
    $('autConfirmarDest').checked=true;
    $('autPreparar').click();await tick();assert.equal(calls.length,1);assert.equal(calls[0].body.confirmacaoDestinatario,true);assert.equal(calls[0].body.entrada.itens[0].ncm,'76151000');assert.equal($('autEnviar').hidden,false);
    dom.window.confirm=()=>false;$('autEnviar').click();await tick();assert.equal(calls.length,1);
    dom.window.confirm=()=>true;$('autEnviar').click();await tick();assert.equal(calls.length,2);assert.deepEqual(calls[1].body,{confirmacao:'TRANSMITIR_HOMOLOGACAO'});
    assert.match($('autDados').textContent,/Autorizado em homologação/);assert.equal($('autEnviar').hidden,true);
    digitar('456');assert.equal($('autSecao').hidden,true);
  }finally{dom.window.close();}
});
test('dados fiscais aparecem como somente leitura, inclusive município diferente do comercial; ausências bloqueiam',async()=>{
  for(const status of ['disponivel','incompleto','ausente','indisponivel']){
    const f=fixture(), d=f.rascunho;
    d.revisaoXml='teste';d.emitente.crt='1';d.pedido.id='123';d.pedido.situacao='A';
    d.pedido.cliente.cidade='Senador La Rocque';d.pedido.cliente.uf='MA';d.pedido.cliente.codigoMunicipio='2111763';
    d.itens[0].status='pendente_revisao';d.itens[0].perfil={codigoExterno:'P1',ncm:'76151000',ncmCadastro:'76151000',unidade:'UN'};
    d.destinatarioFiscal=status==='disponivel'?fiscalDisponivel():{status};
    const {dom,$,digitar,enviar}=criarDOM(async url=>resposta(url.includes('/pedidos/')?f:{ok:true,pedidos:[esperado]}));
    try{
      digitar('123');enviar();await tick();$('rascunhoGerar').click();await tick();
      assert.equal($('xmlTesteForm').hidden,status!=='disponivel');
      if(status==='disponivel'){
        const fields=$('xmlTesteForm').elements;
        assert.equal(fields.documento.value,'12345678000195');assert.equal(fields.ie.value,'123456789');
        assert.equal(fields.cep.value,'58884000');assert.equal(fields.municipio.value,'Estreito');
        assert.equal(fields.codigoMunicipio.value,'2104057');assert.equal(fields.documento.readOnly,true);
        assert.match($('rascunhoResumo').textContent,/Senador La Rocque/);assert.match($('rascunhoResumo').textContent,/Estreito/);
      }
      assert.equal($('autConfirmarDest').checked,false);
    }finally{dom.window.close();}
  }
});


test('NCM automático usa o cadastro fixo de cada produto, não do XML observado',async()=>{
  for(const ncm of ['73239300',null,'7615','00000000']){
    const f=fixture(),d=f.rascunho;
    d.revisaoXml='teste';d.emitente.crt='1';d.pedido.id='123';d.pedido.situacao='A';d.destinatarioFiscal=fiscalDisponivel();
    d.itens[0].status='pendente_revisao';d.itens[0].perfil={codigoExterno:'P1',produtoId:101,ncm:'76151000',ncmCadastro:ncm,unidade:'UN'};
    const {dom,$,digitar,enviar}=criarDOM(async url=>resposta(url.includes('/pedidos/')?f:{ok:true,pedidos:[esperado]}));
    try{
      digitar('123');enviar();await tick();$('rascunhoGerar').click();await tick();
      const link=$('rascunhoItens').querySelector('a[href="/admin-produtos?produto_id=101"]');
      assert.ok(link);
      assert.equal($('xmlTesteForm').hidden,ncm!=='73239300');
      if(ncm==='73239300'){
        const field=$('xmlTesteForm').elements.ncm_1;
        assert.equal(field.value,'73239300');assert.equal(field.readOnly,true);
      } else {assert.match($('xmlTesteMensagem').textContent,/Cadastre o NCM/);}
    } finally {dom.window.close();}
  }
});
