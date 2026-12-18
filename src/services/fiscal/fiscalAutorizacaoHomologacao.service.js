'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {FiscalPreparacaoError}=require('./fiscalPreparacao.validator');
const {gerarXml,validarXsd}=require('./fiscalXmlHomologacao.service');
const {aplicarAjustes}=require('./fiscalRascunho.service');
const {dadosNfe,resumoNfe,montarRequisicao,interpretarResposta}=require('./fiscalSefazAutorizacao');
const SQL=fs.readFileSync(path.join(__dirname,'../../../db/sql/20261217_fiscal_autorizacao_homologacao.sql'),'utf8');
const T='public.fiscal_nfe_autorizacao_homologacao';
const LOCK=67491029;
function erro(msg,codigo='AUTORIZACAO_INVALIDA',status=409){throw new FiscalPreparacaoError(msg,status,codigo);}
const hash=x=>createHash('sha256').update(x).digest('hex');
function ator(v){if(typeof v!=='string'||!v.trim()||v.length>200)erro('Sessão administrativa obrigatória.','SESSAO',401);return v;}
function id(v){if(typeof v!=='string'||!/^\d{1,15}$/.test(v)||/^0+$/.test(v))erro('Pedido inválido.','PEDIDO',400);return v.replace(/^0+/,'');}
function codigo(v){if(typeof v!=='string'||!/^25\d{42}$/.test(v))erro('Chave de teste inválida.','CHAVE',400);return v;}
function resumo(r,comXml=false){
  if(!r)return null;
  return {chave:r.chave,ambiente:'2',emissaoProducao:false,serie:r.serie,numero:r.numero,estado:r.estado,
    autorizado:r.estado==='autorizado',cStat:r.cstat,cStatLote:r.cstat_lote,motivo:r.motivo,protocolo:r.protocolo,recebidoEm:r.recebido_em,
    criadoEm:r.criado_em,enviadoEm:r.enviado_em,consultadoEm:r.consultado_em,
    ...(comXml?{xml:r.xml,retornoXml:r.retorno_xml,pedido:r.pedido_numero,resumoXml:resumoNfe(r.xml)}: {})};
}
function criarServico({pool,rascunho,certificado,agora=()=>new Date()}={}){
  let schema;
  async function transacao(fn){
    const c=await pool.connect();
    try{await c.query('BEGIN');const result=await fn(c);await c.query('COMMIT');return result;}
    catch(e){try{await c.query('ROLLBACK');}catch{}throw e;}finally{c.release();}
  }
  async function iniciar(){
    if(!schema)schema=transacao(async c=>{await c.query('SELECT pg_advisory_xact_lock($1)',[LOCK]);await c.query(SQL);}).catch(e=>{schema=null;throw e;});
    return schema;
  }
  async function preparar(pedidoId,numero,entrada,autor){
    ator(autor);id(pedidoId);id(numero);
    if(!entrada||entrada.confirmado!==true)erro('Confirme o cenário de homologação.','CONFIRMACAO',400);
    const original=await rascunho.gerarContexto(pedidoId,numero);
    const ctx=aplicarAjustes(original,entrada.ajustes);
    if(ctx.rascunho.revisaoXml!==entrada.revisaoXml)erro('Prévia desatualizada. Gere novamente.','REVISAO_XML');
    const e=ctx.emitente;
    if(!e||!/^\d{14}$/.test(e.cnpj)||!/^\d{1,3}$/.test(e.serieHomologacao||'')||
        !/^\d{1,9}$/.test(e.numeroInicialHomologacao||'')||!Number(e.numeroInicialHomologacao))erro('Configure série e número inicial de homologação.','NUMERACAO');
    // Chave determinística por pedido, revisão e campos. A ordem dos campos é normalizada.
    const canon=x=>Array.isArray(x)?x.map(canon):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canon(x[k])])):x;
    const token=hash(JSON.stringify(canon({pedido:ctx.rascunho.pedido.id,entrada})));
    await iniciar();
    return transacao(async c=>{
      await c.query('SELECT pg_advisory_xact_lock($1)',[LOCK]);
      const existing=(await c.query('SELECT * FROM '+T+' WHERE cnpj=$1 AND idempotencia=$2',[e.cnpj,token])).rows[0];
      if(existing)return resumo(existing,true);
      // Nunca gera outra nota para o mesmo pedido enquanto houver tentativa preparada,
      // pendente de resposta ou autorizada. Uma rejeição definitiva permite corrigir campos.
      const bloqueada=(await c.query('SELECT * FROM '+T+" WHERE cnpj=$1 AND pedido_id=$2 AND estado IN ('preparado','enviando','incerto','autorizado') ORDER BY criado_em DESC LIMIT 1",[e.cnpj,ctx.rascunho.pedido.id])).rows[0];
      if(bloqueada)erro('Já existe uma tentativa para este pedido. Consulte o histórico antes de prosseguir.','TENTATIVA_EXISTENTE');
      const max=(await c.query('SELECT MAX(numero) AS ultimo FROM '+T+' WHERE cnpj=$1 AND serie=$2',[e.cnpj,Number(e.serieHomologacao)])).rows[0].ultimo;
      const num=Math.max(Number(e.numeroInicialHomologacao),Number(max||0)+1);
      const r=await gerarXml({contexto:ctx,entrada,certificado,numeroAutorizacao:num,agora:agora()});
      const pem=r.xml.match(/<X509Certificate>([A-Za-z0-9+/=\s]+)<\/X509Certificate>/)?.[1];
      const certPem='-----BEGIN CERTIFICATE-----\n'+pem+'\n-----END CERTIFICATE-----';
      const {digest}=dadosNfe(r.xml,e.cnpj,r.chave,certPem);
      const lote=String(r.serie).padStart(3,'0')+String(r.numero).padStart(9,'0');
      const req=montarRequisicao({tipo:'autorizar',cnpj:e.cnpj,chave:r.chave,xml:r.xml,certPem,lote});
      await validarXsd(req.interno,'enviNFe_v4.00.xsd');
      const q=await c.query('INSERT INTO '+T+' (chave,cnpj,serie,numero,pedido_id,pedido_numero,revisao,idempotencia,xml,digest,estado,criado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,\'preparado\',$11) RETURNING *',
        [r.chave,e.cnpj,r.serie,r.numero,ctx.rascunho.pedido.id,ctx.rascunho.pedido.numero,original.rascunho.revisaoXml,token,r.xml,digest,autor]);
      return resumo(q.rows[0],true);
    });
  }
  async function listar(pedidoId,numero,autor){
    ator(autor);await iniciar();
    const rows=(await pool.query('SELECT * FROM '+T+' WHERE pedido_id=$1 AND ltrim(pedido_numero,\'0\')=$2 ORDER BY criado_em DESC LIMIT 30',[id(pedidoId),id(numero)])).rows;
    return rows.map(r=>resumo(r));
  }
  async function detalhe(chave,autor){
    ator(autor);await iniciar();const r=(await pool.query('SELECT * FROM '+T+' WHERE chave=$1',[codigo(chave)])).rows[0];
    if(!r)erro('Tentativa não localizada.','NAO_ENCONTRADO',404);return resumo(r,true);
  }
  async function registrar(r,tipo,retorno){
    let resultado, resposta=null;
    try{
      resultado=interpretarResposta(retorno,tipo,r.chave,r.digest);resposta=retorno;
    }catch{resultado={situacao:'incerto',cStat:null,cStatLote:null,motivo:'Não foi possível confirmar o resultado. Consulte a chave; não reenvie.',protocolo:null,recebidoEm:null};}
    // Nunca rebaixa autorização já confirmada. A alteração é atômica por chave.
    const rows=(await pool.query('UPDATE '+T+" SET estado=$2,cstat=$3,cstat_lote=$4,motivo=$5,protocolo=$6,recebido_em=$7,retorno_xml=COALESCE($8,retorno_xml) WHERE chave=$1 AND estado<>'autorizado' RETURNING *",
      [r.chave,resultado.situacao,resultado.cStat,resultado.cStatLote,resultado.motivo,resultado.protocolo,resultado.recebidoEm,resposta])).rows;
    return rows[0]?resumo(rows[0],true):detalhe(r.chave,r.enviado_por||r.criado_por);
  }
  async function transmitir(chave,confirmacao,autor){
    ator(autor);codigo(chave);if(confirmacao!=='TRANSMITIR_HOMOLOGACAO')erro('Confirme o envio de teste à SEFAZ.','CONFIRMACAO',400);
    await iniciar();
    const r=(await pool.query('SELECT * FROM '+T+' WHERE chave=$1',[chave])).rows[0];
    if(!r)erro('Tentativa não localizada.','NAO_ENCONTRADO',404);
    if(r.estado!=='preparado')return resumo(r,true);
    if(+agora()-Date.parse(r.criado_em)>86400000)erro('XML preparado há mais de 24 horas. Descarte sem enviar e prepare dados atualizados.','XML_ANTIGO');
    // Confere versão do pedido e configuração antes de reservar a tentativa irreversível.
    const ctx=await rascunho.gerarContexto(r.pedido_id,r.pedido_numero);
    if(ctx.rascunho.revisaoXml!==r.revisao||ctx.emitente?.cnpj!==r.cnpj)erro('Pedido ou cadastro mudou. Não transmita esta tentativa.','REVISAO_XML');
    await validarXsd(r.xml);
    // Commit ANTES da rede: clique duplo, queda ou resposta perdida nunca reenviam.
    const claimed=(await pool.query('UPDATE '+T+" SET estado='enviando',enviado_em=NOW(),enviado_por=$2 WHERE chave=$1 AND estado='preparado' RETURNING *",[chave,autor])).rows[0];
    if(!claimed)return detalhe(chave,autor);
    let retorno;
    try{retorno=await certificado.enviarNfeHomologacao({tipo:'autorizar',cnpj:r.cnpj,chave:r.chave,lote:String(r.serie).padStart(3,'0')+String(r.numero).padStart(9,'0'),xml:r.xml});}catch{}
    return registrar(claimed,'autorizar',retorno);
  }
  async function consultar(chave,autor){
    ator(autor);codigo(chave);await iniciar();
    // Evita corrida com envio ativo (timeout de rede de 20 s + abertura do PFX).
    const r=(await pool.query('UPDATE '+T+" SET consultado_em=NOW() WHERE chave=$1 AND estado IN ('enviando','incerto') AND enviado_em < NOW()-INTERVAL '35 seconds' AND (consultado_em IS NULL OR consultado_em < NOW()-INTERVAL '35 seconds') RETURNING *",[chave])).rows[0];
    if(!r)erro('Aguarde 35 segundos após o envio/consulta. Só tentativas transmitidas podem ser consultadas.','CONSULTA_AGUARDE');
    let retorno;
    try{retorno=await certificado.enviarNfeHomologacao({tipo:'consultar',cnpj:r.cnpj,chave:r.chave});}catch{}
    // Para resposta de consulta não conclusiva, não converte rejeição já conhecida em autorização.
    return registrar(r,'consultar',retorno);
  }
  async function descartar(chave,autor){
    ator(autor);codigo(chave);await iniciar();
    const r=(await pool.query('UPDATE '+T+" SET estado='descartado',motivo='Descartado antes do envio. Número não reutilizado.' WHERE chave=$1 AND estado='preparado' RETURNING *",[chave])).rows[0];
    if(!r)erro('Somente XML que não foi transmitido pode ser descartado.','DESCARTE_BLOQUEADO');
    return resumo(r,true);
  }
  return {preparar,listar,detalhe,transmitir,consultar,descartar};
}
module.exports={criarServico};

