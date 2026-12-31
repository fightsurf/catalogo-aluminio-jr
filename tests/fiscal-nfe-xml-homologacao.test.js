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
      destinatarioFiscal:{status:'disponivel',versao:1,dados:{...entrada().destinatario,razaoSocial:'DESTINATARIO FICTICIO',municipio:'Estreito',uf:'MA',codigoMunicipio:'2104057',complemento:'SALA 2',emailNfe:'teste@example.invalid'}},
      totais:{conciliado:true,totalPedido:'3600.00'},
      itens:[{linha:1,itemLegado:'1',descricao:'PANELA FICTICIA',status:'pendente_revisao',perfil:{codigoExterno:'T001',ncmCadastro:'76151000'},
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
  assert.match(result.xml,/<enderDest>[\s\S]*?<cMun>2104057<\/cMun><xMun>Estreito<\/xMun><UF>MA<\/UF>/);
  assert.match(result.xml,/<xCpl>SALA 2<\/xCpl>/);
  assert.match(result.xml,/<email>teste@example.invalid<\/email>/);
  assert.doesNotMatch(result.xml,/<cMun>2111763<\/cMun>/);
  assert.match(result.xml,/<NCM>76151000<\/NCM>/); assert.match(result.xml,/<CSOSN>102<\/CSOSN>/);
  assert.doesNotMatch(result.xml,/<protNFe|<IBSCBS|PRIVATE KEY/);
  const cert=fs.readFileSync(path.join(dir,'a.crt'),'utf8');
  assert.equal(verificar(result.xml,cert),true);
  assert.equal(verificar(result.xml.replace('3600.00','3601.00'),cert),false);
  await assert.rejects(validarXsd(result.xml.replace('<NCM>76151000</NCM>','<NCM>ABC</NCM>')), e=>e.code==='XML_XSD_INVALIDO');
  assert.equal(c.emitente.numeroInicialHomologacao,'1');
});
test('ajustes de valores mantêm pedido original e alimentam quantidade, preço, vNF e vPag do XML fictício',async()=>{
  const {aplicarAjustes}=require('../src/services/fiscal/fiscalRascunho.service');
  const base=contexto();Object.assign(base.rascunho,{emissaoHabilitada:false,pendencias:[],revisaoXml:'a'.repeat(64)});
  const ajustes={revisaoOriginal:base.rascunho.revisaoXml,itens:[{linha:1,quantidade:'100',preco:'27.50'}]};
  const ctx=aplicarAjustes(base,ajustes);
  assert.equal(base.rascunho.itens[0].quantidade,'120.0000');
  assert.equal(ctx.rascunho.totais.totalPedido,'3600.00');
  assert.equal(ctx.rascunho.totais.totalAjustado,'2750.00');
  assert.notEqual(ctx.rascunho.revisaoXml,base.rascunho.revisaoXml);
  const ent={...entrada(),ajustes:ctx.rascunho.ajustes,revisaoXml:ctx.rascunho.revisaoXml};
  const r=await gerarXml({contexto:ctx,entrada:ent,certificado:svc});
  assert.match(r.xml,/<qCom>100.0000<\/qCom>/);assert.match(r.xml,/<vUnCom>27.5000000000<\/vUnCom>/);
  assert.match(r.xml,/<vNF>2750.00<\/vNF>/);assert.match(r.xml,/<vPag>2750.00<\/vPag>/);
  assert.equal(r.transmitido,false);
  for(const a of [{...ajustes,revisaoOriginal:'velha'},{...ajustes,itens:[]},
    {...ajustes,itens:[{linha:2,quantidade:'100',preco:'27.50'}]},
    {...ajustes,itens:[{linha:1,quantidade:'0',preco:'27.50'}]},
    {...ajustes,itens:[{linha:1,quantidade:'1',preco:'-1'}]},
    {...ajustes,itens:[{linha:1,quantidade:'1.00001',preco:'1'}]},
    {...ajustes,itens:[{linha:1,quantidade:'1',preco:'1',subtotal:'1'}]}]) {
    assert.throws(()=>aplicarAjustes(base,a));
  }
  const banco=await criarBancoFiscalFicticio();
  try {
    const cert=fs.readFileSync(path.join(dir,'a.crt'),'utf8');
    let chamadas=0;
    const aut=criarAutorizacao({pool:banco.pool,rascunho:{gerarContexto:async()=>base},certificado:{
      assinarXmlHomologacao:svc.assinarXmlHomologacao,enviarNfeHomologacao:async req=>{
        chamadas++;const {digest}=sefaz.dadosNfe(req.xml,CNPJ,req.chave,cert);
        return respostaNfe({chave:req.chave,digest});
      }
    }});
    const preparado=await aut.preparar('123','0001',ent,'admin-teste');
    assert.equal(chamadas,0);assert.equal(preparado.resumoXml.total,'2750.00');
    const enviado=await aut.transmitir(preparado.chave,'TRANSMITIR_HOMOLOGACAO','admin-teste');
    assert.equal(enviado.estado,'autorizado');assert.equal(chamadas,1);
  } finally {await banco.close();}
});
test('Pix chave/QR estático e QR dinâmico não integrado: ambos geram XML assinado, com valor e prazo corretos',async()=>{
  for(const codigo of ['20','17']){
    const e={...entrada(),pagamento:codigo,prazo:'0',frete:'1'};
    const r=await gerarXml({contexto:contexto(),entrada:e,certificado:svc});
    const pag=r.xml.match(/<detPag>[\s\S]*?<\/detPag>/)?.[0];
    assert.ok(pag);
    assert.match(pag,new RegExp('<tPag>'+codigo+'</tPag>'));
    assert.match(pag,/<indPag>0<\/indPag>/);
    assert.match(pag,/<vPag>3600.00<\/vPag>/);
    if(codigo==='17')assert.match(pag,/<card><tpIntegra>2<\/tpIntegra><\/card>/);
    else assert.doesNotMatch(pag,/<card>/);
    assert.match(r.xml,/<modFrete>1<\/modFrete>/);
    assert.equal(r.xsdValidado,true);assert.equal(r.assinaturaVerificada,true);assert.equal(r.transmitido,false);
  }
  assert.throws(()=>montarNota(contexto(),{...entrada(),pagamento:'PIX'}));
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
test('XML utiliza exclusivamente o NCM cadastrado e bloqueia ausência ou alteração da classificação',()=>{
  const c=contexto();
  const e=entrada();
  assert.equal(montarNota(c,e).produtos[0].ncm,'76151000');
  e.itens[0].ncm='73239300';
  assert.throws(()=>montarNota(c,e),z=>z.code==='NCM_CADASTRO');
  c.rascunho.itens[0].perfil.ncmCadastro=null;
  assert.throws(()=>montarNota(c,entrada()),z=>z.code==='NCM_CADASTRO');
});
test('XML bloqueia substituição de dados fiscais e ausência de cadastro; operação considera UF fiscal',()=>{
  for(const status of ['ausente','incompleto','indisponivel']){
    const c=contexto();c.rascunho.destinatarioFiscal={status};
    assert.throws(()=>montarNota(c,entrada()),e=>e.code==='DESTINATARIO_FISCAL_PENDENTE');
  }
  const sem=contexto();delete sem.rascunho.destinatarioFiscal;
  assert.throws(()=>montarNota(sem,entrada()),e=>e.code==='DESTINATARIO_FISCAL_PENDENTE');
  const alterado=entrada();alterado.destinatario.logradouro='OUTRO ENDERECO';
  assert.throws(()=>montarNota(contexto(),alterado),e=>e.code==='DESTINATARIO_FISCAL_DIVERGENTE');
  const c=contexto();Object.assign(c.rascunho.destinatarioFiscal.dados,{municipio:'Catolé do Rocha',uf:'PB',codigoMunicipio:'2504306'});
  assert.throws(()=>montarNota(c,entrada()),e=>e.code==='DESTINATARIO_FISCAL_DIVERGENTE');
  c.rascunho.operacao='interna';const e=entrada();e.itens[0].cfop='5101';
  const n=montarNota(c,e);assert.equal(n.identificacao.destinoOperacao,1);assert.equal(n.destinatario.endereco.uf,'PB');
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

const {criarServico:criarAutorizacao}=require('../src/services/fiscal/fiscalAutorizacaoHomologacao.service');
const {criarBancoFiscalFicticio}=require('./helpers/fiscalPg.fixture');
const sefaz=require('../src/services/fiscal/fiscalSefazAutorizacao');
const NS='http://www.portalfiscal.inf.br/nfe';
function respostaNfe({tipo='autorizar',chave,digest,cStat='100',lote=tipo==='autorizar'?'104':'100',amb='2',protocolo='225260000000001'}){
  const ret=tipo==='autorizar'?'retEnviNFe':'retConsSitNFe';
  const wsdl=sefaz.SERVICOS[tipo].wsdl;
  return '<soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeResultMsg xmlns="'+wsdl+'"><'+ret+' xmlns="'+NS+'" versao="4.00"><tpAmb>'+amb+'</tpAmb><verAplic>TESTE</verAplic><cStat>'+lote+'</cStat><xMotivo>Lote teste</xMotivo><protNFe versao="4.00"><infProt><tpAmb>'+amb+'</tpAmb><verAplic>TESTE</verAplic><chNFe>'+chave+'</chNFe><dhRecbto>2026-12-17T08:00:00-03:00</dhRecbto><nProt>'+protocolo+'</nProt><digVal>'+digest+'</digVal><cStat>'+cStat+'</cStat><xMotivo>Resposta simulada</xMotivo></infProt></protNFe></'+ret+'></nfeResultMsg></soap12:Body></soap12:Envelope>';
}
test('autorização de homologação: prepara, reserva, envia uma vez, valida protocolo/digest e persiste no banco', async()=>{
  const banco=await criarBancoFiscalFicticio();
  const c=contexto(),e=entrada();c.rascunho.revisaoXml=e.revisaoXml='a'.repeat(64);
  let chamadas=0,modo='autorizar',ultima;
  const cert=fs.readFileSync(path.join(dir,'a.crt'),'utf8');
  const certificado={assinarXmlHomologacao:svc.assinarXmlHomologacao,enviarNfeHomologacao:async req=>{
    chamadas++;
    const o=sefaz.montarRequisicao({...req,certPem:cert});
    assert.match(o.url,/^https:\/\/nfe-homologacao\.svrs\.rs\.gov\.br\//);
    if(req.tipo==='autorizar'){
      assert.match(o.corpo,/<indSinc>1<\/indSinc>/);
      assert.equal((o.corpo.match(/<NFe xmlns=/g)||[]).length,1);
      await validarXsd(o.interno,'enviNFe_v4.00.xsd');
      const {digest}=sefaz.dadosNfe(req.xml,CNPJ,req.chave,cert);ultima={chave:req.chave,digest};
      if(modo==='timeout')throw new Error('timeout artificial');
      if(modo==='rejeitar')return respostaNfe({...ultima,cStat:'778'});
      return respostaNfe(ultima);
    }
    assert.match(o.corpo,/<tpAmb>2<\/tpAmb><xServ>CONSULTAR<\/xServ>/);
    return respostaNfe({...ultima,tipo:'consultar'});
  }};
  const service=criarAutorizacao({pool:banco.pool,rascunho:{gerarContexto:async()=>c},certificado});
  try{
    const preparar=()=>service.preparar(c.rascunho.pedido.id,c.rascunho.pedido.numero,e,'admin-teste');
    const a=await preparar();assert.equal(a.estado,'preparado');assert.equal(a.numero,1);assert.equal(chamadas,0);
    assert.equal((await preparar()).chave,a.chave);
    assert.match(a.xml,/ENSAIO DE AUTORIZACAO EM HOMOLOGACAO/);
    await assert.rejects(service.transmitir(a.chave,'INVALIDA','admin-teste'),z=>z.code==='CONFIRMACAO');
    const result=await Promise.all([service.transmitir(a.chave,'TRANSMITIR_HOMOLOGACAO','admin-teste'),service.transmitir(a.chave,'TRANSMITIR_HOMOLOGACAO','admin-teste')]);
    assert.equal(chamadas,1);assert.ok(result.some(r=>r.autorizado));const persistido=await service.detalhe(a.chave,'admin-teste');
    assert.equal(persistido.estado,'autorizado');assert.equal(persistido.protocolo,'225260000000001');assert.equal(persistido.emissaoProducao,false);assert.ok(persistido.retornoXml);
    assert.equal((await service.transmitir(a.chave,'TRANSMITIR_HOMOLOGACAO','admin-teste')).autorizado,true);assert.equal(chamadas,1);
    const list=await service.listar('123','0001','admin-teste');assert.equal(list.length,1);assert.equal(list[0].xml,undefined);
    const outra={...e,prazo:'0'};await assert.rejects(service.preparar('123','0001',outra,'admin-teste'),z=>z.code==='TENTATIVA_EXISTENTE');
    // Nova tentativa para OUTRO pedido. Falha de rede não repete e exige consulta.
    c.rascunho.pedido.id='124';c.rascunho.pedido.numero='0002';c.rascunho.revisaoXml=e.revisaoXml='b'.repeat(64);modo='timeout';
    const b=await preparar();assert.equal(b.numero,2);
    assert.equal((await service.transmitir(b.chave,'TRANSMITIR_HOMOLOGACAO','admin-teste')).estado,'incerto');
    assert.equal(chamadas,2);assert.equal((await service.transmitir(b.chave,'TRANSMITIR_HOMOLOGACAO','admin-teste')).estado,'incerto');assert.equal(chamadas,2);
    await assert.rejects(service.consultar(b.chave,'admin-teste'),z=>z.code==='CONSULTA_AGUARDE');
    await banco.pool.query("UPDATE fiscal_nfe_autorizacao_homologacao SET enviado_em=NOW()-INTERVAL '60 seconds' WHERE chave=$1",[b.chave]);
    assert.equal((await service.consultar(b.chave,'admin-teste')).estado,'autorizado');assert.equal(chamadas,3);
    // Nova nota preparada pode ser descartada antes do envio, sem reutilizar o número.
    c.rascunho.pedido.id='125';c.rascunho.pedido.numero='0003';c.rascunho.revisaoXml=e.revisaoXml='c'.repeat(64);
    const d=await preparar();assert.equal(d.numero,3);assert.equal((await service.descartar(d.chave,'admin-teste')).estado,'descartado');
    assert.equal((await service.transmitir(d.chave,'TRANSMITIR_HOMOLOGACAO','admin-teste')).estado,'descartado');assert.equal(chamadas,3);
    c.rascunho.revisaoXml=e.revisaoXml='d'.repeat(64);const next=await preparar();assert.equal(next.numero,4);
    // Alteração da prévia bloqueia o envio.
    c.rascunho.revisaoXml='e'.repeat(64);await assert.rejects(service.transmitir(next.chave,'TRANSMITIR_HOMOLOGACAO','admin-teste'),z=>z.code==='REVISAO_XML');assert.equal(chamadas,3);
  }finally{await banco.close();}
});
test('parser rejeita produção, chave/digest/protocolo divergentes, XML duplicado e falso lote autorizado',async()=>{
  const c=contexto(),e=entrada(),r=await gerarXml({contexto:c,entrada:e,certificado:svc,numeroAutorizacao:99});
  const cert=fs.readFileSync(path.join(dir,'a.crt'),'utf8');
  const {digest}=sefaz.dadosNfe(r.xml,CNPJ,r.chave,cert);
  const good=respostaNfe({chave:r.chave,digest});
  assert.equal(sefaz.interpretarResposta(good,'autorizar',r.chave,digest).situacao,'autorizado');
  for(const xml of [good.replaceAll('<tpAmb>2</tpAmb>','<tpAmb>1</tpAmb>'),good.replace(r.chave,'1'.repeat(44)),good.replace(digest,'A'.repeat(27)+'='),good.replace('225260000000001','1'),good.replace('<cStat>104</cStat>','<cStat>103</cStat>'),good.replace('<cStat>104</cStat>','<cStat>104</cStat><cStat>100</cStat>'),good.replace('<soap12:Envelope','<!DOCTYPE x><soap12:Envelope')]){
    assert.throws(()=>sefaz.interpretarResposta(xml,'autorizar',r.chave,digest));
  }
  const semProt=good.replace(/<protNFe[\s\S]*?<\/protNFe>/,'');
  assert.equal(sefaz.interpretarResposta(semProt,'autorizar',r.chave,digest).situacao,'incerto');
  assert.equal(sefaz.interpretarResposta(respostaNfe({chave:r.chave,digest,cStat:'204'}),'autorizar',r.chave,digest).situacao,'incerto');
  assert.equal(sefaz.interpretarResposta(respostaNfe({chave:r.chave,digest,cStat:'778'}),'autorizar',r.chave,digest).situacao,'rejeitado');
  assert.throws(()=>sefaz.montarRequisicao({tipo:'autorizar',cnpj:CNPJ,chave:r.chave,xml:r.xml.replace('<tpAmb>2</tpAmb>','<tpAmb>1</tpAmb>'),certPem:cert,lote:'1'}));
  const offline=await gerarXml({contexto:c,entrada:e,certificado:svc});
  assert.throws(()=>sefaz.montarRequisicao({tipo:'autorizar',cnpj:CNPJ,chave:offline.chave,xml:offline.xml,certPem:cert,lote:'1'}));
});
test('A1 e transporte SOAP real isolado: usa TLS obrigatório, destino fixo, 1 NF-e e não revela senha',async()=>{
  const {EventEmitter}=require('node:events');
  const c=contexto(),e=entrada(),r=await gerarXml({contexto:c,entrada:e,certificado:svc,numeroAutorizacao:15});
  const cert=fs.readFileSync(path.join(dir,'a.crt'),'utf8');
  const {digest}=sefaz.dadosNfe(r.xml,CNPJ,r.chave,cert);
  let calls=0,pfxRef;
  const s=criarServico({arquivo:path.join(dir,'a.b64'),obterSenha:()=>SENHA,obterEmitente:async()=>c.emitente,
    enviarNfe:async req=>{
      pfxRef=req.pfx;
      return sefaz.enviarRequisicao(req,(url,opts,callback)=>{
        calls++;
        assert.equal(url,sefaz.SERVICOS.autorizar.url);assert.equal(opts.rejectUnauthorized,true);assert.equal(opts.allowPartialTrustChain,false);
        assert.equal(opts.minVersion,'TLSv1.2');assert.ok(opts.ca.length);assert.equal(opts.passphrase,SENHA);
        assert.ok(Buffer.isBuffer(opts.pfx));assert.equal(opts.headers.SOAPAction,NS+'/wsdl/NFeAutorizacao4/nfeAutorizacaoLote');
        const request=new EventEmitter();request.destroy=()=>{};
        request.end=corpo=>{
          assert.match(corpo,/<indSinc>1<\/indSinc>/);assert.doesNotMatch(corpo,/PRIVATE KEY|apenas-senha-ficticia/);
          const res=new EventEmitter();res.statusCode=200;res.destroy=()=>{};
          const xml=respostaNfe({chave:r.chave,digest});
          setImmediate(()=>{callback(res);res.emit('data',Buffer.from(xml));res.emit('end');});
        };
        return request;
      });
    }});
  const resp=await s.enviarNfeHomologacao({tipo:'autorizar',cnpj:CNPJ,chave:r.chave,xml:r.xml,lote:'15'});
  assert.equal(calls,1);assert.equal(sefaz.interpretarResposta(resp,'autorizar',r.chave,digest).situacao,'autorizado');assert.ok(pfxRef.every(v=>v===0));
  await assert.rejects(s.enviarNfeHomologacao({tipo:'autorizar',cnpj:CNPJ,chave:r.chave,xml:r.xml.replace('<tpAmb>2</tpAmb>','<tpAmb>1</tpAmb>'),lote:'15'}));assert.equal(calls,1);
});
test('rotas de autorização exigem sessão, confirmação e origem; não aceitam XML arbitrário no envio',async()=>{
  const express=require('express'),{authRoutes,requireAuth}=require('../src/middlewares/adminAuth.middleware'),{criarRouter}=require('../src/routes/fiscal/rascunho.routes');
  const keys=['ADMIN_USER','ADMIN_PASSWORD','ADMIN_SESSION_SECRET'];const old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  Object.assign(process.env,{ADMIN_USER:'ficticio',ADMIN_PASSWORD:'senha-local',ADMIN_SESSION_SECRET:'segredo-local'});
  let server;const calls=[],chave='25'+'1'.repeat(42);
  try{
    const app=express();app.use(express.json());app.use(authRoutes);
    app.use('/fiscal',requireAuth,criarRouter({autorizacao:{preparar:async(...args)=>{calls.push(['preparar',...args]);return {estado:'preparado'};},transmitir:async(...args)=>{calls.push(['transmitir',...args]);return {estado:'incerto'};},listar:async()=>[]},cooldownMs:0}));
    await new Promise(r=>{server=app.listen(0,'127.0.0.1',r);});
    const base='http://127.0.0.1:'+server.address().port, prep=base+'/fiscal/pedidos/123/autorizacoes?numero=0001',send=base+'/fiscal/autorizacoes/'+chave+'/transmitir';
    const headers={'Content-Type':'application/json',Accept:'application/json','X-Fiscal-Request':'1'};
    const post=(url,body,h=headers)=>fetch(url,{method:'POST',headers:h,body:JSON.stringify(body)});
    assert.equal((await post(send,{confirmacao:'TRANSMITIR_HOMOLOGACAO'})).status,401);
    const login=await post(base+'/auth/login',{usuario:'ficticio',senha:'senha-local'});headers.Cookie=login.headers.get('set-cookie').split(';')[0];
    assert.equal((await post(send,{confirmacao:'TRANSMITIR_HOMOLOGACAO'},{...headers,Origin:'https://example.invalid'})).status,403);
    assert.equal((await post(send,{confirmacao:'TRANSMITIR_HOMOLOGACAO',xml:'<NFe/>'})).status,400);
    assert.equal((await post(send,{confirmacao:'PRODUCAO'})).status,400);
    assert.equal((await post(prep,{entrada:entrada(),confirmacaoDestinatario:false})).status,400);
    assert.equal(calls.length,0);
    assert.equal((await post(prep,{entrada:entrada(),confirmacaoDestinatario:true})).status,200);
    assert.equal((await post(send,{confirmacao:'TRANSMITIR_HOMOLOGACAO'})).status,200);
    assert.equal(calls.length,2);assert.equal(calls[1][1],chave);assert.equal(calls[1][2],'TRANSMITIR_HOMOLOGACAO');
  }finally{if(server)await new Promise(r=>server.close(r));for(const k of keys)old[k]===undefined?delete process.env[k]:process.env[k]=old[k];}
});

const nfeProd=require('../src/services/fiscal/fiscalNfeProducao.service');
function configProducao(){
  return {cnpj:CNPJ,serie:2,numeroInicial:506,vigenciaInicio:'2026-12-01',vigenciaFim:'2027-02-28',
    referenciaContabil:'PERFIL FICTICIO EXCLUSIVO PARA TESTE',informacoesComplementares:'INFORMACAO CONTABIL FICTICIA',serieExclusiva:true,perfis:[{
      codigoExterno:'T001',ufDestino:'MA',ncm:'76151000',cfop:'6101',origem:'0',unidade:'UN',csosn:'102',cstIpi:'99',
      cEnqIpi:'999',cstPis:'49',cstCofins:'49',gtin:'SEM GTIN',semST:true,semCredito:true,semIbsCbs:true,tributosPercentual:'5.0000'
    }]};
}
const agoraProd=()=>new Date('2026-12-31T12:00:00-03:00');
function condicoesProd(){return {pagamento:'20',presenca:'2',frete:'1',volumes:4,especie:'CAIXAS',pesoBruto:'25.500',pesoLiquido:'24.500',semNotaAnterior:true};}
test('produção: configuração explícita e perfil por UF obrigatórios; dados de teste não são reutilizados automaticamente',()=>{
  const config=configProducao(),ctx=contexto(),entrada=condicoesProd();
  assert.throws(()=>nfeProd.configValidada(null,agoraProd()),e=>e.code==='PRODUCAO_CONFIG_PENDENTE');
  assert.throws(()=>nfeProd.configValidada(JSON.stringify({...config,serieExclusiva:false}),agoraProd()));
  assert.throws(()=>nfeProd.configValidada(JSON.stringify({...config,perfis:[{...config.perfis[0],csosn:'500'}]}),agoraProd()));
  assert.throws(()=>nfeProd.criarNota(ctx,{...config,perfis:[]},entrada,agoraProd()),e=>e.code==='PRODUCAO_PERFIL');
  assert.throws(()=>nfeProd.criarNota(ctx,config,{...entrada,semNotaAnterior:false},agoraProd()));
  const nota=nfeProd.criarNota(ctx,config,entrada,agoraProd());
  assert.equal(nota.identificacao.ambiente,1);
  assert.equal(nota.destinatario.nome,'DESTINATARIO FICTICIO');
  assert.equal(nota.produtos[0].tributosAproximados,180);
  assert.equal(nota.transporte.volumes[0].quantidade,4);
  assert.equal(nota.transporte.volumes[0].pesoBruto,25.5);
});
test('produção: prévia, reserva isolada, confirmação, protocolo e DANFE; sem chamada real; protege contra envio duplicado',async()=>{
  const banco=await criarBancoFiscalFicticio();
  try{
    const ctx=contexto();ctx.rascunho.revisaoXml='a'.repeat(64);const config=configProducao();let habilitado=false,calls=0;
    const pem=fs.readFileSync(path.join(dir,'a.crt'),'utf8');
    const certificado={assinarXmlProducao:svc.assinarXmlProducao,enviarNfeProducao:async req=>{
      calls++;
      const {digest}=sefaz.dadosNfe(req.xml,CNPJ,req.chave,pem,'1');
      const soap=sefaz.montarRequisicao({...req,certPem:pem,ambiente:'1'});
      assert.match(soap.url,/^https:\/\/nfe\.svrs\.rs\.gov\.br\//);
      assert.match(soap.interno,/<tpAmb>1<\/tpAmb>/);
      return respostaNfe({chave:req.chave,digest,amb:'1'});
    }};
    const prod=nfeProd.criarServico({pool:banco.pool,rascunho:{gerarContexto:async()=>ctx},certificado,obterConfig:()=>JSON.stringify(config),habilitado:()=>habilitado,agora:agoraProd});
    const ent=condicoesProd();
    await assert.rejects(prod.previa('123','0001',ent,'admin'),e=>e.code==='PRODUCAO_DESABILITADA');
    habilitado=true;
    const p=await prod.previa('123','0001',ent,'admin');assert.equal(p.total,'3600.00');assert.equal(calls,0);
    await assert.rejects(prod.preparar('123','0001',ent,'desatualizado','admin'),e=>e.code==='REVISAO_XML');
    const r=await prod.preparar('123','0001',ent,p.revisao,'admin');
    assert.equal(r.numero,506);assert.equal(r.estado,'preparado');assert.equal(calls,0);
    assert.equal((await prod.preparar('123','0001',ent,p.revisao,'admin')).chave,r.chave);
    await assert.rejects(prod.documento(r.chave,'danfe','admin'),e=>e.code==='NAO_AUTORIZADA');
    const out=await prod.transmitir(r.chave,'admin');assert.equal(out.estado,'autorizado');assert.equal(calls,1);
    assert.equal((await prod.transmitir(r.chave,'admin')).estado,'autorizado');assert.equal(calls,1);
    const xml=(await prod.documento(r.chave,'xml','admin')).toString();
    assert.match(xml,/<nfeProc /);assert.match(xml,/<tpAmb>1<\/tpAmb>/);assert.match(xml,/<nProt>225260000000001<\/nProt>/);
    assert.match(xml,/<qVol>4<\/qVol>/);assert.match(xml,/<pesoB>25.500<\/pesoB>/);assert.doesNotMatch(xml,/SEM VALOR FISCAL/);
    await validarXsd(xml,'procNFe_v4.00.xsd');
    const danfe=await prod.documento(r.chave,'danfe','admin');assert.equal(danfe.subarray(0,4).toString(),'%PDF');
    const hist=await prod.status('123','0001','admin');assert.equal(hist.tentativas.length,1);assert.equal(hist.tentativas[0].autorizado,true);
    const nova=await prod.previa('123','0001',{...ent,volumes:5},'admin');
    await assert.rejects(prod.preparar('123','0001',{...ent,volumes:5},nova.revisao,'admin'),e=>e.code==='TENTATIVA_EXISTENTE');
    assert.equal(calls,1);
  }finally{await banco.close();}
});

test('produção: resposta perdida não permite segunda emissão nem confirma protocolo de homologação',async()=>{
  const banco=await criarBancoFiscalFicticio();
  try{
    const ctx=contexto();ctx.rascunho.revisaoXml='a'.repeat(64);const config=configProducao(),ent=condicoesProd();
    const pem=fs.readFileSync(path.join(dir,'a.crt'),'utf8');let calls=0,digest;
    const prod=nfeProd.criarServico({pool:banco.pool,rascunho:{gerarContexto:async()=>ctx},certificado:{
      assinarXmlProducao:svc.assinarXmlProducao,
      enviarNfeProducao:async req=>{
        calls++;
        if(req.tipo==='autorizar'){digest=sefaz.dadosNfe(req.xml,CNPJ,req.chave,pem,'1').digest;throw new Error('Timeout simulado');}
        return respostaNfe({tipo:'consultar',chave:req.chave,digest,amb:'2'});
      }
    },obterConfig:()=>JSON.stringify(config),habilitado:()=>true,agora:agoraProd});
    const p=await prod.previa('123','0001',ent,'admin'),r=await prod.preparar('123','0001',ent,p.revisao,'admin');
    assert.equal((await prod.transmitir(r.chave,'admin')).estado,'incerto');
    assert.equal((await prod.transmitir(r.chave,'admin')).estado,'incerto');assert.equal(calls,1);
    const outra={...ent,volumes:5},p2=await prod.previa('123','0001',outra,'admin');
    await assert.rejects(prod.preparar('123','0001',outra,p2.revisao,'admin'),e=>e.code==='TENTATIVA_EXISTENTE');
    await assert.rejects(prod.consultar(r.chave,'admin'),e=>e.code==='CONSULTA_AGUARDE');
    await banco.pool.query("UPDATE public.fiscal_nfe_autorizacao_producao SET enviado_em=NOW()-INTERVAL '40 seconds' WHERE chave=$1",[r.chave]);
    assert.equal((await prod.consultar(r.chave,'admin')).estado,'incerto');assert.equal(calls,2);
    await assert.rejects(prod.documento(r.chave,'xml','admin'),e=>e.code==='NAO_AUTORIZADA');
  }finally{await banco.close();}
});
