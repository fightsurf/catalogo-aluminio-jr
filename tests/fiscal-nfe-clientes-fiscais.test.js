'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const sharp = require('sharp');
const {JSDOM} = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const {criarBancoFiscalFicticio} = require('./helpers/fiscalPg.fixture');
const {criarServico,validarDados,idCliente} = require('../src/services/fiscal/fiscalClientes.service');
const {extrairImagem,CAMPOS_IA} = require('../src/services/fiscal/fiscalClientesIa.service');
const {criarRouter} = require('../src/routes/fiscal/clientes.routes');
const {criarServico:criarRascunho} = require('../src/services/fiscal/fiscalRascunho.service');
const {getMunicipiosDaUf}=require('@brasil-fiscal/nfe');
const dados={documento:'12.345.678/0001-95',razaoSocial:'EMPRESA FICTÍCIA',indicadorIE:'1',ie:'012.345.678',logradouro:'RUA EXEMPLO',numero:'2',bairro:'CENTRO',municipio:'Senador La Rocque',uf:'MA',cep:'65935-000'};
test('valida CPF/CNPJ inclusive alfanumérico, códigos e município; aceita dados parciais',()=>{
  const d=validarDados(dados);
  assert.equal(d.documento,'12345678000195');assert.equal(d.ie,'012345678');assert.equal(d.codigoMunicipio,'2111763');assert.equal(d.cep,'65935000');
  assert.equal(validarDados({documento:'529.982.247-25'}).documento,'52998224725');
  assert.equal(validarDados({documento:'12ABC34501DE35'}).documento,'12ABC34501DE35');
  assert.equal(validarDados({}).documento,null);
  for(const x of [{documento:'11111111111'},{documento:'12345678000190'},{uf:'XX'},{cep:'123'},{ie:'ISENTO'},{ie:'123',indicadorIE:'9'},{...dados,codigoMunicipio:'3550308'},{injetado:'x'}])assert.throws(()=>validarDados(x));
  assert.equal(idCliente('00040'),'40');assert.throws(()=>idCliente(''));
});
test('PostgreSQL: isolamento por favorecido, versão otimista, validação de existência no legado',async()=>{
  const db=await criarBancoFiscalFicticio();
  try {
    const svc=criarServico({pool:db.pool,buscarCliente:async id=>['40','41'].includes(id)?{favorecido:id}:null});
    assert.equal(await svc.obterCadastro('40'),null);
    const c=await svc.salvar('00040',{versao:0,dados},'admin');
    assert.equal(c.favorecido,'40');assert.equal(c.versao,1);assert.equal(c.dados.codigoMunicipio,'2111763');
    assert.equal(await svc.obterCadastro('41'),null);
    await svc.salvar('41',{versao:0,dados:{razaoSocial:'OUTRO'}},'admin');
    assert.equal((await svc.obterCadastro('40')).dados.razaoSocial,'EMPRESA FICTÍCIA');
    await assert.rejects(svc.salvar('40',{versao:0,dados},'admin'),e=>e.status===409);
    assert.equal((await svc.salvar('40',{versao:1,dados:{...dados,ie:null}},'admin')).versao,2);
    await assert.rejects(svc.salvar('42',{versao:0,dados},'admin'),e=>e.status===404);
    await assert.rejects(svc.salvar('40',{versao:2,dados},''),e=>e.status===401);
  }finally{await db.close();}
});
const png=()=>sharp({create:{width:20,height:20,channels:3,background:'white'}}).png().toBuffer();
const iaDados=Object.fromEntries(CAMPOS_IA.map(k=>[k,dados[k]??null]));
function mockAI(resultado) { return async(url,opts)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');
  const b=JSON.parse(opts.body);assert.equal(b.store,false);assert.equal(b.text.format.strict,true);
  assert.match(b.input[1].content[1].image_url,/^data:image\/jpeg;base64,/);
  return {ok:true,json:async()=>({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(resultado)}]}]})};
};}
test('IA recebe imagem validada, retorna somente dados normalizados, sem salvar',async()=>{
  const buffer=await png();
  const r=await extrairImagem(buffer,{apiKey:'ficticio',fetchFn:mockAI({ambigua:false,dados:{...iaDados,documento:'12345678000190'}})});
  assert.equal(r.dados.documento,undefined);assert.equal(r.dados.razaoSocial,'EMPRESA FICTÍCIA');assert.equal(r.dados.cep,'65935000');assert.match(r.avisos.join(' '),/CPF\/CNPJ/);
  const amb=await extrairImagem(buffer,{apiKey:'ficticio',fetchFn:mockAI({ambigua:true,dados:iaDados})});
  assert.deepEqual(amb.dados,{});
  await assert.rejects(extrairImagem(Buffer.from('falso'),{apiKey:'ficticio',fetchFn:()=>{throw Error('não chamar');}}),e=>e.status===400);
  await assert.rejects(extrairImagem(buffer,{apiKey:'',fetchFn:()=>{throw Error('não chamar');}}),e=>e.status===503);
  await assert.rejects(extrairImagem(buffer,{apiKey:'ficticio',fetchFn:mockAI({ambigua:false,dados:{...iaDados,documento:123}})}),e=>e.status===502);
});
test('API exige sessão e cabeçalho, faz upload multipart real e não grava ao extrair',async()=>{
  let committed=0,uploads=0;
  const app=express();app.use(express.json());
  app.use((req,_res,next)=>{if(req.get('Authorization')==='ficticio')req.adminUser='admin';next();});
  app.use('/api/fiscal/clientes',criarRouter({service:{obterCadastro:async()=>null,salvar:async()=>{committed++;return {versao:1};}},extrair:async b=>{uploads++;assert.ok(Buffer.isBuffer(b));return{dados:{razaoSocial:'Teste'},avisos:[]};}}));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  try {
    const base='http://127.0.0.1:'+server.address().port+'/api/fiscal/clientes';
    const headers={Authorization:'ficticio','X-Fiscal-Request':'1'};
    assert.equal((await fetch(base+'/40')).status,401);
    assert.equal((await fetch(base+'/40',{headers:{Authorization:'ficticio'}})).status,403);
    assert.equal((await fetch(base+'/40',{headers:{...headers,Origin:'https://evil.invalid'}})).status,403);
    assert.equal((await fetch(base+'/40',{headers})).status,200);
    const form=new FormData();form.append('imagem',new Blob([await png()],{type:'image/png'}),'ficticio.png');
    const res=await fetch(base+'/extrair-imagem',{method:'POST',headers,body:form});
    assert.equal(res.status,200,JSON.stringify(await res.clone().json()));assert.equal(uploads,1);assert.equal(committed,0);
    assert.equal((await fetch(base+'/40',{method:'PUT',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({versao:0,dados})})).status,200);
    assert.equal(committed,1);
  }finally{await new Promise(r=>server.close(r));}
});
test('prévia usa Estreito fiscal mesmo com pedido em Senador La Rocque, e atualização muda a revisão',async()=>{
  const p={idMestre:1,numero:'0001',situacao:'A',total:'5.00',cliente:{favorecido:40,cidade:'Senador La Rocque',uf:'MA',nome:'Exemplo'},itens:[{item:2,descricao:'Teste',quantidade:1,preco:5,subtotal:5}]};
  let fiscal={versao:1,dados:validarDados({...dados,municipio:'Estreito'})};
  const svc=criarRascunho({bridge:{get:async()=>({data:p})},
    obterPreparacao:async()=>({emitente:{versao:1,dados:{crt:'1',endereco:{uf:'PB'}}},vinculos:[{codigoExterno:'T',itemLegado:'2',produtoId:1,produtoDisponivel:true,perfil:{ncm:'76151000',unidadeComercial:'UN',ufOrigemObservada:'PB',ufDestinoObservado:'PB',crtObservado:'1'}}]}),
    municipiosDaUf:getMunicipiosDaUf,obterCadastroFiscal:async id=>{assert.equal(id,'40');return fiscal;}});
  const r=await svc.gerar('1','1');
  assert.equal(r.destinatarioFiscal.status,'disponivel');
  assert.equal(r.destinatarioFiscal.dados.codigoMunicipio,'2104057');
  assert.equal(r.pedido.cliente.cidade,'Senador La Rocque');assert.equal(r.pedido.cliente.codigoMunicipio,'2111763');
  assert.equal(r.operacao,'interestadual');assert.ok(r.pendencias.some(x=>x.codigo==='ENDERECO_FISCAL_DIFERENTE'));
  assert.ok(r.itens[0].alertas.some(x=>x.includes('Contexto fiscal')));
  fiscal={versao:2,dados:validarDados({...dados,municipio:'Catolé do Rocha',uf:'PB'})};
  const r2=await svc.gerar('1','1');
  assert.equal(r2.operacao,'interna');assert.equal(r2.destinatarioFiscal.dados.codigoMunicipio,'2504306');
  assert.equal(r2.itens[0].alertas.some(x=>x.includes('Contexto fiscal')),false);
  assert.notEqual(r.revisaoXml,r2.revisaoXml);
  assert.ok(r2.pendencias.some(x=>x.codigo==='UF_FISCAL_DIFERENTE'));
  fiscal={versao:3,dados:{...fiscal.dados,municipio:'Inexistente',codigoMunicipio:null}};
  const r3=await svc.gerar('1','1');
  assert.equal(r3.destinatarioFiscal.status,'incompleto');assert.equal(r3.operacao,null);
  fiscal=null;
  const r4=await svc.gerar('1','1');assert.equal(r4.destinatarioFiscal.status,'ausente');assert.equal(r4.operacao,null);
});
test('UI carrega dados de cliente, ignora retorno antigo, preserva conflitos e salva só mediante ação',async()=>{
  const dom=new JSDOM('<button id="btnAbrirClienteFiscal">Dados fiscais para NFE</button><dialog id="clienteFiscal"></dialog>',{runScripts:'outside-only',url:'https://example.invalid'});
  const {window:w}=dom, calls=[];
  let resolveAntigo;
  w.fetch=async(url,opts)=>{
    calls.push([url,opts]);
    if(url.endsWith('/40')&&opts.method!=='PUT')return new Promise(r=>resolveAntigo=r);
    if(url.endsWith('/41')&&opts.method!=='PUT')return {ok:true,json:async()=>({ok:true,cadastro:{versao:3,dados:{razaoSocial:'ATUAL'}}})};
    if(url.endsWith('/extrair-imagem'))return {ok:true,json:async()=>({ok:true,dados:{razaoSocial:'EXTRAÍDO',cep:'65935000'},avisos:[]})};
    return {ok:true,json:async()=>({ok:true,cadastro:{versao:4,dados:JSON.parse(opts.body).dados}})};
  };
  try{
    w.eval(fs.readFileSync(path.join(__dirname,'../public/js/cliente-fiscal.js'),'utf8'));
    const api=w.ClienteFiscal, doc=w.document, $=id=>doc.getElementById(id);
    const antigo=api.selecionar('40');await api.selecionar('41');
    resolveAntigo({ok:true,json:async()=>({ok:true,cadastro:{versao:1,dados:{razaoSocial:'ANTIGO'}}})});await antigo;
    assert.equal($('cf-razaoSocial').value,'ATUAL');
    assert.equal($('clienteFiscal').hasAttribute('open'),false);
    $('btnAbrirClienteFiscal').click();
    assert.equal($('clienteFiscal').hasAttribute('open'),true);
    const input=doc.querySelector('input[type=file]');
    Object.defineProperty(input,'files',{value:[new w.File(['imagem'],'imagem.png',{type:'image/png'})]});
    input.dispatchEvent(new w.Event('change'));await new Promise(r=>setImmediate(r));
    assert.equal($('cf-razaoSocial').value,'ATUAL');assert.equal($('cf-cep').value,'');
    assert.equal(calls.some(([,o])=>o.method==='PUT'),false);
    const apply=[...doc.querySelectorAll('button')].find(b=>b.textContent==='Aplicar dados selecionados');apply.click();
    assert.equal($('cf-razaoSocial').value,'ATUAL');assert.equal($('cf-cep').value,'65935000');
    await api.salvarPara('41',api.capturar());
    assert.equal(JSON.parse(calls.at(-1)[1].body).versao,3);assert.equal(api.capturar(),null);
    // Colar imagem usa a mesma rota de IA, sem gravar automaticamente.
    const paste=$('cf-colar-imagem');
    const event=new w.Event('paste',{bubbles:true,cancelable:true});
    Object.defineProperty(event,'clipboardData',{value:{items:[{kind:'file',type:'image/png',getAsFile:()=>new w.File(['imagem'],'clipboard.png',{type:'image/png'})}]}});
    const puts=calls.filter(([,o])=>o.method==='PUT').length;
    paste.dispatchEvent(event);await new Promise(r=>setImmediate(r));
    assert.equal(event.defaultPrevented,true);
    assert.equal(calls.at(-1)[0],'/api/fiscal/clientes/extrair-imagem');
    assert.equal(calls.filter(([,o])=>o.method==='PUT').length,puts);
    assert.equal($('cf-razaoSocial').value,'ATUAL');
    [...doc.querySelectorAll('button')].find(b=>b.textContent==='Descartar leitura').click();
    api.reset();assert.equal($('cf-razaoSocial').value,'');
    assert.equal($('clienteFiscal').hasAttribute('open'),false);assert.equal(api.capturar(),null);
    $('btnAbrirClienteFiscal').click();$('cf-razaoSocial').value='NOVO';
    $('cf-razaoSocial').dispatchEvent(new w.Event('input',{bubbles:true}));
    [...doc.querySelectorAll('button')].find(b=>b.textContent==='Aplicar ao cadastro do cliente').click();
    assert.equal($('clienteFiscal').hasAttribute('open'),false);
    assert.equal(api.capturar().dados.razaoSocial,'NOVO');
    assert.equal(calls.filter(([,o])=>o.method==='PUT').length,puts);
  }finally{w.close();}
});
