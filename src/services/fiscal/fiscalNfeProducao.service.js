'use strict';

// Emissão de produção isolada. Não presume que um perfil de homologação seja válido.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {FiscalPreparacaoError}=require('./fiscalPreparacao.validator');
const {montarNota,validarXsd}=require('./fiscalXmlHomologacao.service');
const {DefaultXmlBuilder,GerarDanfeUseCase}=require('@brasil-fiscal/nfe');
const {DOMParser,XMLSerializer}=require('@xmldom/xmldom');
const {dadosNfe,resumoNfe,montarRequisicao,interpretarResposta}=require('./fiscalSefazAutorizacao');
const SQL=fs.readFileSync(path.join(__dirname,'../../../db/sql/20261231_fiscal_autorizacao_producao.sql'),'utf8');
const T='public.fiscal_nfe_autorizacao_producao', LOCK=67491030, NS='http://www.portalfiscal.inf.br/nfe';
const hash=x=>createHash('sha256').update(x).digest('hex');
const hoje=d=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Fortaleza'}).format(d);
function erro(msg,codigo='PRODUCAO_INVALIDA',status=409){throw new FiscalPreparacaoError(msg,status,codigo);}
function ator(v){if(typeof v!=='string'||!v.trim()||v.length>200)erro('Sessão administrativa obrigatória.','SESSAO',401);return v;}
function id(v){if(typeof v!=='string'||!/^\d{1,15}$/.test(v)||/^0+$/.test(v))erro('Pedido inválido.','PEDIDO',400);return v.replace(/^0+/,'');}
function chaveValida(v){if(typeof v!=='string'||!/^25\d{42}$/.test(v))erro('Chave inválida.','CHAVE',400);return v;}
function canon(x){return Array.isArray(x)?x.map(canon):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canon(x[k])])):x;}
function objeto(v,keys){return v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));}
function data(v){return typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;}
function configValidada(raw,agora){
  let c;
  try{c=JSON.parse(raw||'null');}catch{}
  // Primeira versão somente para Simples puro, venda de produção própria para revenda,
  // sem ST, sem crédito, sem frete cobrado, pagamento integral à vista.
  // Fim de vigência obrigatório antes da mudança prevista da RTC.
  if(!objeto(c,['cnpj','serie','numeroInicial','vigenciaInicio','vigenciaFim','referenciaContabil','informacoesComplementares','serieExclusiva','perfis'])||
    !/^\d{14}$/.test(c.cnpj)||!Number.isInteger(c.serie)||c.serie<0||c.serie>889||
    !Number.isInteger(c.numeroInicial)||c.numeroInicial<1||c.numeroInicial>999999999||
    c.serieExclusiva!==true||typeof c.referenciaContabil!=='string'||c.referenciaContabil.trim().length<4||
    c.referenciaContabil.length>200||typeof c.informacoesComplementares!=='string'||!c.informacoesComplementares.trim()||c.informacoesComplementares.length>4900||/[\x00-\x1f\x7f]/.test(c.informacoesComplementares)||!data(c.vigenciaInicio)||!data(c.vigenciaFim)||c.vigenciaInicio>hoje(agora)||
    c.vigenciaFim<hoje(agora)||c.vigenciaFim>'2027-02-28'||!Array.isArray(c.perfis)||!c.perfis.length)
    erro('Emissão real bloqueada: confirme série exclusiva, próximo número, vigência e regras fiscais com a contabilidade.','PRODUCAO_CONFIG_PENDENTE');
  const vistos=new Set();
  for(const p of c.perfis){
    if(!objeto(p,['codigoExterno','ufDestino','ncm','cfop','origem','unidade','csosn','cstIpi','cEnqIpi','cstPis','cstCofins','gtin','semST','semCredito','semIbsCbs','tributosPercentual'])||
      typeof p.codigoExterno!=='string'||!p.codigoExterno.trim()||p.codigoExterno.length>60||
      !/^(AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$/.test(p.ufDestino)||
      !/^\d{8}$/.test(p.ncm)||p.cfop!==(p.ufDestino==='PB'?'5101':'6101')||!/^[0-8]$/.test(p.origem)||
      !/^[A-Za-z0-9]{1,6}$/.test(p.unidade)||p.csosn!=='102'||p.cstIpi!=='99'||p.cEnqIpi!=='999'||
      p.cstPis!=='49'||p.cstCofins!=='49'||p.gtin!=='SEM GTIN'||p.semST!==true||p.semCredito!==true||p.semIbsCbs!==true||
      typeof p.tributosPercentual!=='string'||!/^\d{1,3}(?:\.\d{1,4})?$/.test(p.tributosPercentual)||Number(p.tributosPercentual)>100)
      erro('Há perfil de produção ausente ou fora do cenário fiscal implementado. Revise com a contabilidade.','PRODUCAO_PERFIL');
    const k=p.codigoExterno+'|'+p.ufDestino;
    if(vistos.has(k))erro('Perfis fiscais de produção duplicados.','PRODUCAO_PERFIL');
    vistos.add(k);
  }
  return c;
}
function condicoes(v){
  if(!objeto(v,['pagamento','presenca','frete','volumes','especie','pesoBruto','pesoLiquido','semNotaAnterior'])||
    !['01','20'].includes(v.pagamento)||!['1','2','3','9'].includes(v.presenca)||!['1','4'].includes(v.frete)||
    !Number.isSafeInteger(v.volumes)||v.volumes<1||v.volumes>999999999999999||
    typeof v.especie!=='string'||!v.especie.trim()||v.especie.length>60||/[\x00-\x1f\x7f]/.test(v.especie)||
    !/^\d{1,9}(?:\.\d{1,3})?$/.test(v.pesoBruto)||!/^\d{1,9}(?:\.\d{1,3})?$/.test(v.pesoLiquido)||
    Number(v.pesoBruto)<=0||Number(v.pesoLiquido)<=0||Number(v.pesoBruto)<Number(v.pesoLiquido)||v.semNotaAnterior!==true)
    erro('Informe as condições reais da venda, volumes, pesos e confirme que o pedido não possui outra NF-e.','CONDICOES_PRODUCAO',422);
  return v;
}
function criarNota(ctx,c,entrada,agora,numero=c.numeroInicial){
  const v=condicoes(entrada), r=ctx.rascunho, e=ctx.emitente, d=r.destinatarioFiscal?.dados;
  if(e?.cnpj!==c.cnpj||e.crt!=='1'||e.regimeIbsCbs!=='simples'||e.endereco?.uf!=='PB')
    erro('Emitente fora do regime fiscal configurado para produção.','PRODUCAO_EMITENTE');
  if(r.destinatarioFiscal?.status!=='disponivel'||d.indicadorIE!=='1'||!/^\d{14}$/.test(d.documento)||
    (r.pedido.cliente.uf&&r.pedido.cliente.uf!==d.uf))
    erro('Emissão inicial restrita a cliente contribuinte com CNPJ, IE e destino fiscal compatível.','PRODUCAO_DESTINATARIO');
  const perfis=r.itens.map(i=>{
    const p=c.perfis.find(p=>p.codigoExterno===i.perfil?.codigoExterno&&p.ufDestino===d.uf);
    if(!p||i.status!=='pendente_revisao'||p.ncm!==i.perfil.ncmCadastro)
      erro('Perfil fiscal aprovado não encontrado para '+(i.descricao||i.linha)+' / '+d.uf+'.','PRODUCAO_PERFIL');
    return p;
  });
  const dadosDest=Object.fromEntries(['documento','indicadorIE','ie','logradouro','numero','bairro','cep'].map(k=>[k,d[k]||'']));
  // Reutiliza a validação dimensional e cadastral do gerador já testado, mas
  // cada código tributário é explicitamente aprovado no perfil de produção.
  const nota=montarNota({...ctx,emitente:{...e,serieHomologacao:String(c.serie),numeroInicialHomologacao:String(numero),vigenciaInicio:c.vigenciaInicio}},
    {revisaoXml:r.revisaoXml,confirmado:true,destinatario:dadosDest,itens:r.itens.map((i,k)=>({linha:i.linha,ncm:perfis[k].ncm,cfop:perfis[k].cfop,origem:perfis[k].origem,unidade:perfis[k].unidade})),
      consumidorFinal:'0',presenca:v.presenca,frete:v.frete,pagamento:v.pagamento,prazo:'0'},agora);
  nota.identificacao.ambiente=1;nota.identificacao.naturezaOperacao='VENDA DE PRODUCAO DO ESTABELECIMENTO';
  nota.destinatario.nome=d.razaoSocial.trim();
  nota.transporte.volumes=[{quantidade:v.volumes,especie:v.especie.trim(),pesoBruto:Number(v.pesoBruto),pesoLiquido:Number(v.pesoLiquido)}];
  for(const [k,p] of perfis.entries()){
    const prod=nota.produtos[k];
    prod.icms.csosn=p.csosn;prod.ipi.cst=p.cstIpi;prod.ipi.cEnq=p.cEnqIpi;
    prod.pis.cst=p.cstPis;prod.cofins.cst=p.cstCofins;prod.ean=p.gtin;
    const [a,b='']=p.tributosPercentual.split('.');
    const fator=BigInt(a)*10000n+BigInt(b.padEnd(4,'0'));
    const centavos=BigInt(r.itens[k].subtotal.replace('.',''));
    prod.tributosAproximados=Number((centavos*fator+500000n)/1000000n)/100;
  }
  nota.informacoesComplementares=c.informacoesComplementares.trim()+' Pedido '+r.pedido.numero+'.';
  return nota;
}
function resumo(r,comXml=false){
  if(!r)return null;
  return {chave:r.chave,ambiente:'1',serie:r.serie,numero:r.numero,estado:r.estado,autorizado:r.estado==='autorizado',
    cStat:r.cstat,motivo:r.motivo,protocolo:r.protocolo,recebidoEm:r.recebido_em,criadoEm:r.criado_em,
    autorizadoXml:r.estado==='autorizado'&&Boolean(r.xml_processado),
    ...(comXml?{resumoXml:resumoNfe(r.xml),pedido:r.pedido_numero}: {})};
}
async function processarXml(xml,retorno,chave,digest,tipo){
  const resultado=interpretarResposta(retorno,tipo,chave,digest,'1');
  if(resultado.situacao!=='autorizado')erro('Sem protocolo de autorização válido.','PROTOCOLO');
  if(/<!DOCTYPE|<!ENTITY/i.test(retorno))erro('Protocolo inválido.','PROTOCOLO');
  const doc=new DOMParser({errorHandler:{warning(){},error(){throw new Error('XML inválido');},fatalError(){throw new Error('XML inválido');}}}).parseFromString(retorno,'application/xml');
  const prot=doc.getElementsByTagNameNS(NS,'protNFe');
  if(prot.length!==1)erro('Protocolo divergente.','PROTOCOLO');
  const protocolo=new XMLSerializer().serializeToString(prot[0]);
  const proc='<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="'+NS+'" versao="4.00">'+xml.replace(/^<\?xml[^?]*\?>/,'')+protocolo+'</nfeProc>';
  await validarXsd(proc,'procNFe_v4.00.xsd');
  return proc;
}
function criarServico({pool,rascunho,certificado,agora=()=>new Date(),obterConfig=()=>process.env.FISCAL_NFE_PRODUCAO_CONFIG,habilitado=()=>process.env.FISCAL_NFE_PRODUCAO_HABILITADA==='true'}={}){
  let schema;
  function config(){if(!habilitado())erro('Emissão real ainda desabilitada. A homologação permanece disponível.','PRODUCAO_DESABILITADA');return configValidada(obterConfig(),agora());}
  async function tx(fn){const c=await pool.connect();try{await c.query('BEGIN');const out=await fn(c);await c.query('COMMIT');return out;}catch(e){try{await c.query('ROLLBACK');}catch{}throw e;}finally{c.release();}}
  async function iniciar(){if(!schema)schema=tx(async c=>{await c.query('SELECT pg_advisory_xact_lock($1)',[LOCK]);await c.query(SQL);}).catch(e=>{schema=null;throw e;});return schema;}
  async function listar(pid,num,autor){ator(autor);id(pid);await iniciar();const rows=(await pool.query('SELECT * FROM '+T+' WHERE pedido_numero=$1 ORDER BY criado_em DESC LIMIT 30',[id(num)])).rows;return rows.map(r=>resumo(r));}
  async function buscar(chave,autor){ator(autor);await iniciar();const r=(await pool.query('SELECT * FROM '+T+' WHERE chave=$1',[chaveValida(chave)])).rows[0];if(!r)erro('NF-e não localizada.','NAO_ENCONTRADA',404);return r;}
  async function status(pid,num,autor){
    const tentativas=await listar(pid,num,autor);let disponivel=false,motivo='';
    try{config();disponivel=true;}catch(e){motivo=e.message;}
    return {disponivel,motivo,tentativas};
  }
  async function previa(pid,num,entrada,autor){
    ator(autor);id(pid);id(num);const c=config(), ctx=await rascunho.gerarContexto(pid,num);
    const nota=criarNota(ctx,c,entrada,agora());
    const revisao=hash(JSON.stringify(canon({config:c,origem:ctx.rascunho.revisaoXml,entrada})));
    return {revisao,serie:c.serie,cliente:nota.destinatario.nome,documento:nota.destinatario.cnpj,uf:nota.destinatario.endereco.uf,
      emitente:nota.emitente.razaoSocial,ie:nota.destinatario.inscricaoEstadual,endereco:nota.destinatario.endereco,total:ctx.rascunho.totais.totalPedido,referenciaContabil:c.referenciaContabil,informacoesComplementares:nota.informacoesComplementares,
      itens:nota.produtos.map((p,k)=>({descricao:p.descricao,ncm:p.ncm,cfop:p.cfop,origem:p.icms.origem,csosn:p.icms.csosn,ipi:p.ipi.cst,cEnqIpi:p.ipi.cEnq,pis:p.pis.cst,cofins:p.cofins.cst,unidade:p.unidade,
        quantidade:ctx.rascunho.itens[k].quantidade,preco:ctx.rascunho.itens[k].preco,subtotal:ctx.rascunho.itens[k].subtotal,tributos:p.tributosAproximados})),
      condicoes:entrada};
  }
  async function preparar(pid,num,entrada,revisao,autor){
    ator(autor);id(pid);const numNorm=id(num),c=config(),ctx=await rascunho.gerarContexto(pid,num);
    const cfgHash=hash(JSON.stringify(canon(c))), token=hash(JSON.stringify(canon({config:c,origem:ctx.rascunho.revisaoXml,entrada})));
    if(revisao!==token)erro('Prévia mudou. Confira novamente.','REVISAO_XML');
    await iniciar();
    return tx(async db=>{
      await db.query('SELECT pg_advisory_xact_lock($1)',[LOCK]);
      const existente=(await db.query('SELECT * FROM '+T+' WHERE cnpj=$1 AND idempotencia=$2',[c.cnpj,token])).rows[0];if(existente)return resumo(existente,true);
      const ativa=(await db.query('SELECT * FROM '+T+" WHERE cnpj=$1 AND pedido_numero=$2 AND estado IN ('preparado','enviando','incerto','autorizado')",[c.cnpj,numNorm])).rows[0];
      if(ativa)erro('Já existe tentativa ativa. Consulte a NF-e do pedido.','TENTATIVA_EXISTENTE');
      const max=(await db.query('SELECT MAX(numero) AS ultimo FROM '+T+' WHERE cnpj=$1 AND serie=$2',[c.cnpj,c.serie])).rows[0].ultimo;
      if(max!=null&&c.numeroInicial>Number(max)+1)erro('A configuração salta a sequência existente. Revise a numeração antes de continuar.','NUMERACAO');
      const numero=Math.max(c.numeroInicial,Number(max||0)+1);
      if(numero>999999999)erro('Numeração esgotada.','NUMERACAO');
      const nota=criarNota(ctx,c,entrada,agora(),numero);
      const xml=new DefaultXmlBuilder().build(nota);
      const chave=xml.match(/Id="NFe(\d{44})"/)?.[1];
      if(!chave||!xml.includes('<tpAmb>1</tpAmb>')||!xml.includes('<vNF>'+ctx.rascunho.totais.totalPedido+'</vNF>'))erro('XML divergente.','XML_GERACAO');
      const assinado=await certificado.assinarXmlProducao(xml,c.cnpj);await validarXsd(assinado);
      const pem='-----BEGIN CERTIFICATE-----\n'+assinado.match(/<X509Certificate>([A-Za-z0-9+/=\s]+)<\/X509Certificate>/)?.[1]+'\n-----END CERTIFICATE-----';
      const {digest}=dadosNfe(assinado,c.cnpj,chave,pem,'1');
      const req=montarRequisicao({tipo:'autorizar',cnpj:c.cnpj,chave,xml:assinado,certPem:pem,lote:String(c.serie).padStart(3,'0')+String(numero).padStart(9,'0'),ambiente:'1'});
      await validarXsd(req.interno,'enviNFe_v4.00.xsd');
      const q=await db.query('INSERT INTO '+T+" (chave,cnpj,serie,numero,pedido_id,pedido_numero,revisao,idempotencia,xml,digest,estado,criado_por,config_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'preparado',$11,$12) RETURNING *",
        [chave,c.cnpj,c.serie,numero,ctx.rascunho.pedido.id,numNorm,ctx.rascunho.revisaoXml,token,assinado,digest,autor,cfgHash]);
      return resumo(q.rows[0],true);
    });
  }
  async function registrar(r,tipo,retorno){
    let ret,proc=null;
    try{ret=interpretarResposta(retorno,tipo,r.chave,r.digest,'1');}catch{ret={situacao:'incerto',cStat:null,cStatLote:null,motivo:'Resultado inconclusivo. Consulte a chave; não reenvie.',protocolo:null,recebidoEm:null};retorno=null;}
    if(ret.situacao==='autorizado'){try{proc=await processarXml(r.xml,retorno,r.chave,r.digest,tipo);}catch{/* Protocolo confirmado: nunca reenviar mesmo se houver falha de montagem do nfeProc. */}}
    const q=await pool.query('UPDATE '+T+" SET estado=$2,cstat=$3,cstat_lote=$4,motivo=$5,protocolo=$6,recebido_em=$7,retorno_xml=COALESCE($8,retorno_xml),xml_processado=COALESCE($9,xml_processado) WHERE chave=$1 AND estado<>'autorizado' RETURNING *",
      [r.chave,ret.situacao,ret.cStat,ret.cStatLote,ret.motivo,ret.protocolo,ret.recebidoEm,retorno,proc]);
    return resumo(q.rows[0]||await buscar(r.chave,r.criado_por),true);
  }
  async function transmitir(chave,autor){
    const c=config(),r=await buscar(chave,autor);if(r.estado!=='preparado')return resumo(r,true);
    if(r.cnpj!==c.cnpj||r.config_hash!==hash(JSON.stringify(canon(c))))erro('Configuração fiscal mudou; não transmita a tentativa antiga.','REVISAO_XML');
    const ctx=await rascunho.gerarContexto(r.pedido_id,r.pedido_numero);
    if(ctx.rascunho.revisaoXml!==r.revisao||ctx.emitente?.cnpj!==r.cnpj||+agora()-Date.parse(r.criado_em)>86400000)erro('Pedido, cadastro ou data mudou; não transmita a tentativa antiga.','REVISAO_XML');
    await validarXsd(r.xml);
    const claimed=(await pool.query('UPDATE '+T+" SET estado='enviando',enviado_em=NOW(),enviado_por=$2 WHERE chave=$1 AND estado='preparado' RETURNING *",[chave,autor])).rows[0];
    if(!claimed)return resumo(await buscar(chave,autor),true);
    let retorno;try{retorno=await certificado.enviarNfeProducao({tipo:'autorizar',cnpj:r.cnpj,chave:r.chave,lote:String(r.serie).padStart(3,'0')+String(r.numero).padStart(9,'0'),xml:r.xml});}catch{}
    return registrar(claimed,'autorizar',retorno);
  }
  async function consultar(chave,autor){
    const atual=await buscar(chave,autor);
    if(atual.estado==='autorizado')return resumo(atual,true);
    const r=(await pool.query('UPDATE '+T+" SET consultado_em=NOW() WHERE chave=$1 AND estado IN ('enviando','incerto') AND enviado_em < NOW()-INTERVAL '35 seconds' AND (consultado_em IS NULL OR consultado_em < NOW()-INTERVAL '35 seconds') RETURNING *",[chave])).rows[0];
    if(!r)erro('Aguarde 35 segundos após a transmissão/consulta.','CONSULTA_AGUARDE');
    let retorno;try{retorno=await certificado.enviarNfeProducao({tipo:'consultar',cnpj:r.cnpj,chave:r.chave});}catch{}
    return registrar(r,'consultar',retorno);
  }
  async function descartar(chave,autor){await buscar(chave,autor);const r=(await pool.query('UPDATE '+T+" SET estado='descartado',motivo='Descartado antes do envio. Revise a inutilização do número com a contabilidade.' WHERE chave=$1 AND estado='preparado' RETURNING *",[chave])).rows[0];if(!r)erro('Só é permitido descartar XML não transmitido.','DESCARTE_BLOQUEADO');return resumo(r,true);}
  async function documento(chave,tipo,autor){
    const r=await buscar(chave,autor);
    if(r.estado!=='autorizado')erro('Documento fiscal disponível somente após autorização da SEFAZ.','NAO_AUTORIZADA');
    let proc=r.xml_processado;
    if(!proc&&r.retorno_xml){
      for(const t of ['autorizar','consultar']){try{proc=await processarXml(r.xml,r.retorno_xml,r.chave,r.digest,t);break;}catch{}}
      if(proc)await pool.query('UPDATE '+T+' SET xml_processado=$2 WHERE chave=$1',[chave,proc]);
    }
    if(!proc)erro('NF-e autorizada, mas XML processado indisponível. Solicite revisão; não reenvie.','PROCESSAMENTO_XML');
    if(tipo==='xml')return Buffer.from(proc);
    if(tipo==='danfe')return Buffer.from(await new GerarDanfeUseCase().execute(proc));
    erro('Documento desconhecido.','DOCUMENTO',400);
  }
  return {status,previa,preparar,transmitir,consultar,descartar,documento};
}
module.exports={criarServico,configValidada,criarNota,processarXml};
