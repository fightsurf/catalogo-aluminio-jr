'use strict';

const https = require('node:https');
const sax = require('sax');
const { getSefazUrl } = require('@brasil-fiscal/nfe');
const { cadeiaSefaz } = require('./fiscalSefazTrust');
const { verificar } = require('./fiscalXmlAssinatura');

const NS = 'http://www.portalfiscal.inf.br/nfe';
const SOAP = 'http://www.w3.org/2003/05/soap-envelope';
const DS = 'http://www.w3.org/2000/09/xmldsig#';
const SERVICOS = Object.freeze({
  autorizar: Object.freeze({ url: 'https://nfe-homologacao.svrs.rs.gov.br/ws/NfeAutorizacao/NFeAutorizacao4.asmx', wsdl: NS+'/wsdl/NFeAutorizacao4', metodo:'nfeAutorizacaoLote', servico:'NFeAutorizacao', retorno:'retEnviNFe' }),
  consultar: Object.freeze({ url: 'https://nfe-homologacao.svrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx', wsdl: NS+'/wsdl/NFeConsultaProtocolo4', metodo:'nfeConsultaNF', servico:'NFeConsultaProtocolo', retorno:'retConsSitNFe' }),
});
const SERVICOS_PRODUCAO = Object.freeze(Object.fromEntries(Object.entries(SERVICOS).map(([k,v])=>[k,Object.freeze({...v,url:v.url.replace('nfe-homologacao.svrs.rs.gov.br','nfe.svrs.rs.gov.br')})])));
function servicos(ambiente) { if(ambiente==='2')return SERVICOS; if(ambiente==='1')return SERVICOS_PRODUCAO; falha(); }
const LIMITE = 512 * 1024;
function falha() { throw new Error('XML fiscal inválido ou resposta inconclusiva.'); }

// Árvore XML estrita, limitada, sem entidades externas ou DTD.
function arvore(xml) {
  if (typeof xml !== 'string' || Buffer.byteLength(xml) > LIMITE || /<!DOCTYPE|<!ENTITY/i.test(xml)) falha();
  const p = sax.parser(true,{xmlns:true,trim:false}); let raiz, stack=[], n=0;
  p.ondoctype=falha; p.onerror=falha;
  p.onopentag=t=>{
    if (++n>18000 || stack.length>=64) falha();
    const a={local:t.local,uri:t.uri,attrs:t.attributes,texto:'',filhos:[]};
    if(stack.length) stack.at(-1).filhos.push(a);
    else { if(raiz) falha(); raiz=a; }
    stack.push(a);
  };
  p.ontext=t=>{if(stack.length)stack.at(-1).texto+=t;else if(t.trim())falha();};
  p.oncdata=falha;
  p.onclosetag=()=>stack.pop();
  p.write(xml).close();
  if(!raiz||stack.length)falha();
  return raiz;
}
function unico(obj, local, ns=NS, opcional=false) {
  const list=obj.filhos.filter(x=>x.local===local&&x.uri===ns);
  if(list.length===0&&opcional)return null;
  if(list.length!==1)falha();return list[0];
}
function texto(obj,local,ns=NS,opcional=false) {
  const node=unico(obj,local,ns,opcional);
  if(!node)return null;
  if(node.filhos.length)falha();return node.texto.trim();
}
function atributo(obj,name) { return obj.attrs[name]?.value; }
function chaveValida(chave,cnpj) {
  if(!/^25\d{42}$/.test(chave)||chave.slice(6,20)!==cnpj||chave.slice(20,22)!=='55') return false;
  let soma=0;for(let i=0;i<43;i++)soma+=Number(chave[42-i])*(2+i%8);
  return Number(chave[43])===(soma%11<2?0:11-soma%11);
}
function dadosNfe(xml,cnpj,chave,certPem,ambiente='2') {
  servicos(ambiente);
  if(!chaveValida(chave,cnpj))falha();
  const raiz=arvore(xml);
  if(raiz.local!=='NFe'||raiz.uri!==NS||raiz.filhos.length!==2)falha();
  const inf=unico(raiz,'infNFe'),ide=unico(inf,'ide'),emit=unico(inf,'emit'),dest=unico(inf,'dest');
  const infAdic=unico(inf,'infAdic',NS,true);
  if(atributo(inf,'Id')!=='NFe'+chave||atributo(inf,'versao')!=='4.00'||texto(ide,'tpAmb')!==ambiente||
    texto(ide,'cUF')!=='25'||texto(ide,'mod')!=='55'||texto(emit,'CNPJ')!==cnpj||texto(ide,'tpEmis')!=='1'||
    String(Number(texto(ide,'serie')))!==String(Number(chave.slice(22,25)))||
    String(Number(texto(ide,'nNF')))!==String(Number(chave.slice(25,34)))||
    (ambiente==='2' && (texto(dest,'xNome')!=='NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL'||
    !infAdic || texto(infAdic,'infCpl')!=='ENSAIO DE AUTORIZACAO EM HOMOLOGACAO - SEM VALOR FISCAL - TRIBUTOS NAO APROVADOS')) ||
    (ambiente==='1' && (/SEM VALOR FISCAL|TRIBUTOS NAO APROVADOS|MERCADORIA TESTE/.test(xml) || !texto(dest,'xNome'))))falha();
  const sig=unico(raiz,'Signature',DS),info=unico(sig,'SignedInfo',DS),ref=unico(info,'Reference',DS);
  const digest=texto(ref,'DigestValue',DS);
  if(atributo(ref,'URI')!=='#NFe'+chave||!/^[A-Za-z0-9+/]{27}=$/.test(digest)||!verificar(xml,certPem))falha();
  return { digest };
}
function resumoNfe(xml) {
  const root=arvore(xml),inf=unico(root,'infNFe'),dest=unico(inf,'dest'),ender=unico(dest,'enderDest');
  return {documento:texto(dest,'CNPJ',NS,true)||texto(dest,'CPF'),municipio:texto(ender,'xMun'),uf:texto(ender,'UF'),
    itens:inf.filhos.filter(n=>n.local==='det'&&n.uri===NS).length,total:texto(unico(unico(inf,'total'),'ICMSTot'),'vNF')};
}
function montarRequisicao({tipo,cnpj,chave,xml,certPem,lote,ambiente='2'}) {
  const serv=servicos(ambiente);
  if(!Object.hasOwn(serv,tipo)||!chaveValida(chave,cnpj))falha();
  const s=serv[tipo];
  if(getSefazUrl('PB',ambiente==='1'?'producao':'homologacao',s.servico)!==s.url)falha();
  let interno;
  if(tipo==='autorizar'){
    if(!/^\d{1,15}$/.test(lote))falha();
    dadosNfe(xml,cnpj,chave,certPem,ambiente);
    interno='<enviNFe xmlns="'+NS+'" versao="4.00"><idLote>'+lote+'</idLote><indSinc>1</indSinc>'+xml.replace(/^<\?xml[^?]*\?>/,'')+'</enviNFe>';
  }else{
    if(xml!==undefined)falha();
    interno='<consSitNFe xmlns="'+NS+'" versao="4.00"><tpAmb>'+ambiente+'</tpAmb><xServ>CONSULTAR</xServ><chNFe>'+chave+'</chNFe></consSitNFe>';
  }
  return {interno,url:s.url,acao:s.wsdl+'/'+s.metodo,corpo:'<soap:Envelope xmlns:soap="'+SOAP+'"><soap:Body><nfeDadosMsg xmlns="'+s.wsdl+'">'+interno+'</nfeDadosMsg></soap:Body></soap:Envelope>'};
}
function interpretarResposta(xml,tipo,chave,digest,ambiente='2') {
  const serv=servicos(ambiente);
  if(!Object.hasOwn(serv,tipo))falha();
  const spec=serv[tipo],root=arvore(xml);
  if(root.local!=='Envelope'||root.uri!==SOAP)falha();
  const body=unico(root,'Body',SOAP);
  if(body.filhos.length!==1)falha();
  const wrapper=body.filhos[0];
  // ASMX document/literal: nfeResultMsg, ou resposta direta no Body.
  let ret;
  if(wrapper.local===spec.retorno&&wrapper.uri===NS)ret=wrapper;
  else if(wrapper.local==='nfeResultMsg'&&wrapper.uri===spec.wsdl&&wrapper.filhos.length===1)ret=unico(wrapper,spec.retorno);
  else falha();
  if(atributo(ret,'versao')!=='4.00'||texto(ret,'tpAmb')!==ambiente)falha();
  const cStatLote=texto(ret,'cStat'),motivoLote=texto(ret,'xMotivo');
  if(!/^\d{3}$/.test(cStatLote)||!motivoLote||motivoLote.length>255)falha();
  const prot=unico(ret,'protNFe',NS,true);
  if(!prot){
    // 104 sem protocolo e qualquer retorno transitório/duplicidade jamais são autorização.
    return { situacao:tipo==='autorizar'&&['215','225','242','243','452'].includes(cStatLote)?'rejeitado':'incerto',cStat:cStatLote,cStatLote,motivo:motivoLote,protocolo:null,recebidoEm:null };
  }
  if(atributo(prot,'versao')!=='4.00')falha();
  const inf=unico(prot,'infProt');
  if(texto(inf,'tpAmb')!==ambiente||texto(inf,'chNFe')!==chave)falha();
  const cStat=texto(inf,'cStat'),motivo=texto(inf,'xMotivo');
  if(!/^\d{3}$/.test(cStat)||!motivo||motivo.length>255)falha();
  if(['100','150'].includes(cStat)){
    const protocolo=texto(inf,'nProt'),recebidoEm=texto(inf,'dhRecbto'),dig=texto(inf,'digVal');
    if((tipo==='autorizar'&&cStatLote!=='104')||(tipo==='consultar'&&!['100','150'].includes(cStatLote))||
        !/^\d{15}$/.test(protocolo)||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(recebidoEm)||
        !Number.isFinite(Date.parse(recebidoEm))||dig!==digest)falha();
    return {situacao:'autorizado',cStat,cStatLote,motivo,protocolo,recebidoEm};
  }
  return {situacao:tipo==='autorizar'&&cStatLote==='104'&&Number(cStat)>=200&&!['204','539','105','106','217','101','110','301','302','303','656','999'].includes(cStat)?'rejeitado':'incerto',
    cStat,cStatLote,motivo,protocolo:null,recebidoEm:null};
}
// TLS autenticado e fixo. Nenhuma URL, ação SOAP ou XML arbitrário vem da web.
async function enviarRequisicao({tipo,cnpj,chave,xml,certPem,lote,pfx,password,ambiente='2'}, request=https.request) {
  const req=montarRequisicao({tipo,cnpj,chave,xml,certPem,lote,ambiente});
  if(tipo==='autorizar')await require('./fiscalXmlHomologacao.service').validarXsd(req.interno,'enviNFe_v4.00.xsd');
  return new Promise((resolve,reject)=>{
    let terminou=false,timer,conexao;
    function finish(e,value){if(terminou)return;terminou=true;clearTimeout(timer);if(e)reject(new Error('Não foi possível confirmar a resposta da SEFAZ.'));else resolve(value);}
    try {
      conexao=request(req.url,{method:'POST',pfx,passphrase:password,ca:cadeiaSefaz(),rejectUnauthorized:true,allowPartialTrustChain:false,minVersion:'TLSv1.2',agent:false,
        headers:{'Content-Type':'application/soap+xml; charset=UTF-8; action="'+req.acao+'"',SOAPAction:req.acao,'Content-Length':Buffer.byteLength(req.corpo)}},res=>{
        const chunks=[];let size=0;
        res.on('error',finish);res.on('aborted',()=>finish(true));
        res.on('data',c=>{size+=c.length;if(size>LIMITE){finish(true);res.destroy();conexao.destroy();}else if(!terminou)chunks.push(c);});
        res.on('end',()=>res.statusCode===200?finish(null,Buffer.concat(chunks).toString('utf8')):finish(true));
      });
      conexao.on('error',finish);
      timer=setTimeout(()=>{finish(true);conexao.destroy();},20000);
      conexao.end(req.corpo);
    }catch{finish(true);conexao?.destroy();}
  });
}
module.exports={SERVICOS,SERVICOS_PRODUCAO,chaveValida,dadosNfe,resumoNfe,montarRequisicao,interpretarResposta,enviarRequisicao};
