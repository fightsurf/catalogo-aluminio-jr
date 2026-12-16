'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DefaultXmlBuilder } = require('@brasil-fiscal/nfe');
const { montarNota, gerarXml, validarXsd } = require('../src/services/fiscal/fiscalXmlHomologacao.service');
const { verificar } = require('../src/services/fiscal/fiscalXmlAssinatura');
const { criarServico } = require('../src/services/fiscal/fiscalCertificado.service');

const CNPJ = '12345678000195', SENHA = 'apenas-senha-ficticia';
function contexto() {
  return {
    emitente: { cnpj:CNPJ, razaoSocial:'EMITENTE FICTICIO DE TESTE', nomeFantasia:null, ie:'123456789', crt:'1',
      endereco:{logradouro:'RUA TESTE',numero:'10',complemento:null,bairro:'CENTRO',cep:'58884000',municipio:'Catole do Rocha',codigoMunicipio:'2504306',uf:'PB'},
      serieHomologacao:'99', numeroInicialHomologacao:'1', regimeIbsCbs:'simples', vigenciaInicio:'2020-01-01' },
    rascunho: { revisaoXml:'hash-teste', ambiente:'2', modelo:'55', operacao:'interestadual',
      pedido:{id:'123',numero:'0001',situacao:'A',cancelado:false,cliente:{cidade:'Senador La Rocque',uf:'MA',codigoMunicipio:'2111763'}},
      totais:{conciliado:true,totalPedido:'3600.00'},
      itens:[{linha:1,itemLegado:'1',descricao:'PANELA FICTICIA',status:'pendente_revisao',perfil:{codigoExterno:'T001'},
        quantidade:'120.0000',preco:'30.0000000000',subtotal:'3600.00',subtotalCalculado:'3600.00'}] }
  };
}
function entrada() {
  return {revisaoXml:'hash-teste',confirmado:true,destinatario:{documento:'98765432000198',indicadorIE:'1',ie:'123456789',logradouro:'RUA TESTE',numero:'1',bairro:'CENTRO',cep:'65935000'},
    itens:[{linha:1,ncm:'76151000',cfop:'6101',origem:'0',unidade:'UN'}],consumidorFinal:'0',presenca:'2',frete:'0',pagamento:'14',prazo:'1'};
}
let dir, svc;
test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(),'nfexml-'));
  const key=path.join(dir,'a.key'),crt=path.join(dir,'a.crt'),pfx=path.join(dir,'a.pfx'),arquivo=path.join(dir,'a.b64');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',crt,'-days','2','-subj','/CN=FICTICIO',
    '-addext','basicConstraints=critical,CA:FALSE','-addext','subjectAltName=otherName:2.16.76.1.3.3;UTF8:'+CNPJ],{stdio:'ignore'});
  execFileSync('openssl',['pkcs12','-export','-inkey',key,'-in',crt,'-out',pfx,'-passout','pass:'+SENHA],{stdio:'ignore'});
  fs.writeFileSync(arquivo,fs.readFileSync(pfx).toString('base64'));
  svc=criarServico({arquivo,obterSenha:()=>SENHA,obterEmitente:async()=>contexto().emitente,enviar:async()=>assert.fail('Sem transmissão')});
});
test.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
test('pedido fictício assinado com A1 fictício e XSD oficial, sem autorizar ou consumir número', async ()=>{
  const c=contexto(), e=entrada();
  const result=await gerarXml({contexto:c,entrada:e,certificado:svc});
  assert.equal(result.schema,'PL_010i_v1.02');
  assert.equal(result.assinaturaVerificada,true); assert.equal(result.xsdValidado,true);
  for (const k of ['autorizado','transmitido','persistido','emissaoHabilitada']) assert.equal(result[k],false);
  assert.match(result.xml,/<tpAmb>2<\/tpAmb>/); assert.match(result.xml,/<vNF>3600.00<\/vNF>/);
  assert.match(result.xml,/<NCM>76151000<\/NCM>/); assert.match(result.xml,/<CSOSN>102<\/CSOSN>/);
  assert.doesNotMatch(result.xml,/<protNFe|<IBSCBS|PRIVATE KEY/);
  const cert=fs.readFileSync(path.join(dir,'a.crt'),'utf8');
  assert.equal(verificar(result.xml,cert),true);
  assert.equal(verificar(result.xml.replace('3600.00','3601.00'),cert),false);
  await assert.rejects(validarXsd(result.xml.replace('<NCM>76151000</NCM>','<NCM>ABC</NCM>')), e=>e.code==='XML_XSD_INVALIDO');
  assert.equal(c.emitente.numeroInicialHomologacao,'1');
});
test('canonicalização com acentos, aspas, apóstrofo e & em dados do pedido',async()=>{
  const c=contexto();c.rascunho.itens[0].descricao='PANELA DE PRESSÃO 3L & TAMPA "ESPECIAL" D\'ÁGUA';
  const r=await gerarXml({contexto:c,entrada:entrada(),certificado:svc});
  assert.equal(r.assinaturaVerificada,true);assert.equal(r.xsdValidado,true);
  assert.match(r.xml,/PRESSÃO/);assert.match(r.xml,/&amp;/);
});
test('rejeita produção, número fornecido pelo usuário, XML arbitrário, revisão desatualizada e não confirmação',()=>{
  for(const edit of [e=>e.ambiente='1', e=>e.numero='505', e=>e.xml='<NFe/>', e=>e.revisaoXml='velha', e=>e.confirmado=false]){
    const e=entrada();edit(e);assert.throws(()=>montarNota(contexto(),e));
  }
  const c=contexto();c.rascunho.ambiente='1';assert.throws(()=>montarNota(c,entrada()));
});
test('bloqueia dados comerciais inconsistentes, perfil ambíguo, regime não suportado e configuração incompleta',()=>{
  for(const edit of [c=>c.rascunho.pedido.cancelado=true,c=>c.rascunho.totais.conciliado=false,c=>c.rascunho.itens[0].subtotalCalculado='1.00',c=>c.rascunho.itens[0].status='ambiguo',
    c=>c.emitente.crt='3',c=>c.emitente.regimeIbsCbs='nao_definido',c=>c.emitente.serieHomologacao=null,c=>c.emitente.vigenciaInicio='2099-01-01']){
    const c=contexto();edit(c);assert.throws(()=>montarNota(c,entrada()));
  }
});
test('exige documento, endereço, indicador IE e classificações coerentes com operação',()=>{
  for(const edit of [e=>e.destinatario.documento='123',e=>e.destinatario.cep='',e=>e.destinatario.indicadorIE='9',e=>e.itens[0].cfop='5101',
    e=>e.itens[0].ncm='',e=>e.itens[0].origem='',e=>e.itens[0].linha=2]){
    const e=entrada();edit(e);assert.throws(()=>montarNota(contexto(),e));
  }
});
test('assinador local rejeita ambiente produção e XML de outro CNPJ',async ()=>{
  const n=montarNota(contexto(),entrada());const xml=new DefaultXmlBuilder().build(n);
  await assert.rejects(svc.assinarXmlHomologacao(xml.replace('<tpAmb>2</tpAmb>','<tpAmb>1</tpAmb>'),CNPJ),e=>e.codigo==='XML_BLOQUEADO');
  await assert.rejects(svc.assinarXmlHomologacao(xml,'98765432000198'),e=>e.codigo==='XML_BLOQUEADO');
});
test('rota autenticada exige origem, relê pedido e devolve exclusivamente XML de homologação', async ()=>{
  const express=require('express');
  const {authRoutes,requireAuth}=require('../src/middlewares/adminAuth.middleware');
  const {criarRouter}=require('../src/routes/fiscal/rascunho.routes');
  const keys=['ADMIN_USER','ADMIN_PASSWORD','ADMIN_SESSION_SECRET'];
  const old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  Object.assign(process.env,{ADMIN_USER:'ficticio',ADMIN_PASSWORD:'senha-local',ADMIN_SESSION_SECRET:'segredo-local'});
  let server, calls=0;
  try {
    const app=express(); app.use(express.json()); app.use(authRoutes);
    app.use('/fiscal',requireAuth,criarRouter({service:{gerarContexto:async(id,numero)=>{calls++;assert.equal(id,'123');assert.equal(numero,'0001');return contexto();}},certificado:svc,cooldownMs:0}));
    await new Promise(resolve=>{server=app.listen(0,'127.0.0.1',resolve);});
    const base='http://127.0.0.1:'+server.address().port, url=base+'/fiscal/pedidos/123/xml-homologacao?numero=0001';
    const headers={'Content-Type':'application/json',Accept:'application/json','X-Fiscal-Request':'1'};
    const post=(h,body=entrada())=>fetch(url,{method:'POST',headers:h,body:JSON.stringify(body)});
    assert.equal((await post(headers)).status,401); assert.equal(calls,0);
    const login=await fetch(base+'/auth/login',{method:'POST',headers,body:JSON.stringify({usuario:'ficticio',senha:'senha-local'})});
    assert.equal(login.status,200); headers.Cookie=login.headers.get('set-cookie').split(';')[0];
    assert.equal((await post({...headers,Origin:'https://example.invalid'})).status,403);
    assert.equal((await post({...headers,'X-Fiscal-Request':'0'})).status,403);
    assert.equal(calls,0);
    assert.equal((await post(headers,{...entrada(),xml:'<NFe/>'})).status,422);
    const res=await post(headers);assert.equal(res.status,200);
    assert.equal(res.headers.get('cache-control'),'no-store');
    const r=(await res.json()).resultado;assert.equal(r.transmitido,false);assert.equal(r.autorizado,false);assert.equal(r.xsdValidado,true);
    assert.equal(calls,2); assert.doesNotMatch(JSON.stringify(r),/PRIVATE KEY|apenas-senha-ficticia/);
  } finally {
    if(server)await new Promise(resolve=>server.close(resolve));
    for(const k of keys) old[k]===undefined?delete process.env[k]:process.env[k]=old[k];
  }
});
