'use strict';

const express = require('express');
const { FiscalPreparacaoError } = require('../../services/fiscal/fiscalPreparacao.validator');
const { criarServico, aplicarAjustes } = require('../../services/fiscal/fiscalRascunho.service');

const { gerarXml } = require('../../services/fiscal/fiscalXmlHomologacao.service');
const { criarServico: criarCertificado, CertificadoError } = require('../../services/fiscal/fiscalCertificado.service');
let padrao, certificadoPadrao, autorizacaoPadrao, producaoPadrao;
function obterProducao(){
  if(!producaoPadrao) producaoPadrao=require('../../services/fiscal/fiscalNfeProducao.service').criarServico({pool:require('../../../db/connection'),rascunho:obterPadrao(),certificado:obterCertificado()});
  return producaoPadrao;
}
function obterAutorizacao() {
  if (!autorizacaoPadrao) autorizacaoPadrao = require('../../services/fiscal/fiscalAutorizacaoHomologacao.service').criarServico({
    pool:require('../../../db/connection'),rascunho:obterPadrao(),certificado:obterCertificado()
  });
  return autorizacaoPadrao;
}
function obterCertificado() {
  if (!certificadoPadrao) {
    const prep = require('../../services/fiscal/fiscalPreparacao.service').criarServico({ pool: require('../../../db/connection') });
    certificadoPadrao = criarCertificado({ obterEmitente: async () => (await prep.obterPreparacao()).emitente?.dados });
  }
  return certificadoPadrao;
}
function obterPadrao() {
  if (!padrao) {
    const preparacao = require('../../services/fiscal/fiscalPreparacao.service').criarServico({
      pool: require('../../../db/connection'),
    });
    const { getMunicipiosDaUf } = require('@brasil-fiscal/nfe');
    padrao = criarServico({
      bridge: require('../../services/legado/legadoBridge.service'),
      obterPreparacao: preparacao.obterPreparacao,
      municipiosDaUf: getMunicipiosDaUf,
      obterCadastroFiscal: codigo => require('../../services/fiscal/fiscalClientes.service').obterPadrao().obterCadastro(codigo),
    });
  }
  return padrao;
}
function responderErro(res, e) {
  if (e instanceof FiscalPreparacaoError || e instanceof CertificadoError) {
    return res.status(e.status).json({ ok: false, erro: e.message, codigo: e.code || e.codigo });
  }
  return res.status(500).json({ ok: false, erro: 'Não foi possível preparar a prévia fiscal.', codigo: 'FALHA_INTERNA' });
}
function criarRouter({ service, certificado, autorizacao, producao, cooldownMs = 5000 } = {}) {
  const router = express.Router();
  const svc = () => service || obterPadrao();
  // Montado somente depois de requireAuth no server.js.
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/pedidos', async (req, res) => {
    try { return res.json({ ok: true, pedidos: await svc().pesquisar(req.query.numero) }); }
    catch (e) { return responderErro(res, e); }
  });
  router.get('/pedidos/:id', async (req, res) => {
    try { return res.json({ ok: true, rascunho: await svc().gerar(req.params.id, req.query.numero) }); }
    catch (e) { return responderErro(res, e); }
  });
  router.post('/pedidos/:id/previa-ajustada', protegerAut, async (req,res) => {
    try {
      const contexto = await svc().gerarContexto(req.params.id, req.query.numero);
      if (!req.body.ajustes || Object.keys(req.body).length !== 1) {
        return res.status(400).json({ok:false,erro:'Informe os ajustes do pedido.'});
      }
      return res.json({ok:true,rascunho:aplicarAjustes(contexto,req.body.ajustes).rascunho});
    } catch(e) { return responderErro(res,e); }
  });
  let ocupado = false, proximo = 0;
  router.post('/pedidos/:id/xml-homologacao', async (req, res) => {
    const origin = req.get('Origin');
    if (req.get('X-Fiscal-Request') !== '1' || req.get('Sec-Fetch-Site') === 'cross-site' ||
        (origin && origin !== req.protocol + '://' + req.get('host'))) {
      return res.status(403).json({ ok: false, erro: 'Origem da requisição não permitida.' });
    }
    if (!req.is('application/json') || !req.body || typeof req.body !== 'object' ||
        Array.isArray(req.body) || JSON.stringify(req.body).length > 40000) {
      return res.status(400).json({ ok: false, erro: 'Dados de teste inválidos.' });
    }
    if (ocupado || Date.now() < proximo) return res.status(429).json({ ok: false, erro: 'Aguarde antes de gerar outro XML.' });
    ocupado = true; proximo = Date.now() + cooldownMs;
    try {
      const contexto = aplicarAjustes(await svc().gerarContexto(req.params.id, req.query.numero), req.body.ajustes);
      const resultado = await gerarXml({ contexto, entrada: req.body, certificado: certificado || obterCertificado() });
      return res.json({ ok: true, resultado });
    } catch (e) { return responderErro(res, e); }
    finally { ocupado = false; }
  });
  const aut=()=>autorizacao||obterAutorizacao();
  function protegerAut(req,res,next) {
    const origin=req.get('Origin');
    if(req.get('X-Fiscal-Request')!=='1'||req.get('Sec-Fetch-Site')==='cross-site'||(origin&&origin!==req.protocol+'://'+req.get('host'))) {
      return res.status(403).json({ok:false,erro:'Origem não permitida.'});
    }
    if(!req.is('application/json')||!req.body||typeof req.body!=='object'||Array.isArray(req.body)||JSON.stringify(req.body).length>40000) {
      return res.status(400).json({ok:false,erro:'Dados de teste inválidos.'});
    }
    next();
  }
  router.get('/pedidos/:id/autorizacoes',async(req,res)=>{
    try{return res.json({ok:true,tentativas:await aut().listar(req.params.id,req.query.numero,req.adminUser)});}catch(e){return responderErro(res,e);}
  });
  router.post('/pedidos/:id/autorizacoes',protegerAut,async(req,res)=>{
    if(req.body.confirmacaoDestinatario!==true||!req.body.entrada||Object.keys(req.body).some(k=>!['confirmacaoDestinatario','entrada'].includes(k))) {
      return res.status(400).json({ok:false,erro:'Confirme que os dados fiscais do destinatário foram conferidos. Não envie XML ou credenciais.'});
    }
    if(ocupado||Date.now()<proximo)return res.status(429).json({ok:false,erro:'Aguarde antes de preparar outra tentativa.'});
    ocupado=true;proximo=Date.now()+cooldownMs;
    try{return res.json({ok:true,resultado:await aut().preparar(req.params.id,req.query.numero,req.body.entrada,req.adminUser)});}
    catch(e){return responderErro(res,e);}finally{ocupado=false;}
  });
  router.get('/autorizacoes/:chave',async(req,res)=>{
    try{return res.json({ok:true,resultado:await aut().detalhe(req.params.chave,req.adminUser)});}catch(e){return responderErro(res,e);}
  });
  router.post('/autorizacoes/:chave/:acao',protegerAut,async(req,res)=>{
    const {acao,chave}=req.params;
    try {
      if(acao==='transmitir'&&Object.keys(req.body).length===1&&req.body.confirmacao==='TRANSMITIR_HOMOLOGACAO') {
        return res.json({ok:true,resultado:await aut().transmitir(chave,req.body.confirmacao,req.adminUser)});
      }
      if(acao==='consultar'&&!Object.keys(req.body).length)return res.json({ok:true,resultado:await aut().consultar(chave,req.adminUser)});
      if(acao==='descartar'&&Object.keys(req.body).length===1&&req.body.confirmacao==='DESCARTAR_HOMOLOGACAO')return res.json({ok:true,resultado:await aut().descartar(chave,req.adminUser)});
      return res.status(400).json({ok:false,erro:'Ação de homologação inválida.'});
    }catch(e){return responderErro(res,e);}
  });
  // Produção utiliza rotas e registros próprios. Nunca aceita XML, números ou credenciais do navegador.
  const prod=()=>producao||obterProducao();
  router.get('/pedidos/:id/producao',async(req,res)=>{
    try{return res.json({ok:true,...await prod().status(req.params.id,req.query.numero,req.adminUser)});}catch(e){return responderErro(res,e);}
  });
  router.post('/pedidos/:id/producao/previa',protegerAut,async(req,res)=>{
    try{return res.json({ok:true,resultado:await prod().previa(req.params.id,req.query.numero,req.body,req.adminUser)});}catch(e){return responderErro(res,e);}
  });
  router.post('/pedidos/:id/producao/preparar',protegerAut,async(req,res)=>{
    try{
      if(Object.keys(req.body).length!==3||req.body.confirmacao!=='PREPARAR_NFE_REAL'||typeof req.body.revisao!=='string'||!req.body.entrada) return res.status(400).json({ok:false,erro:'Confirme a prévia da NF-e real.'});
      return res.json({ok:true,resultado:await prod().preparar(req.params.id,req.query.numero,req.body.entrada,req.body.revisao,req.adminUser)});
    }catch(e){return responderErro(res,e);}
  });
  router.post('/producao/:chave/:acao',protegerAut,async(req,res)=>{
    try{
      const {acao,chave}=req.params;
      if(acao==='transmitir'&&Object.keys(req.body).length===1&&req.body.confirmacao==='TRANSMITIR_NFE_REAL')return res.json({ok:true,resultado:await prod().transmitir(chave,req.adminUser)});
      if(acao==='consultar'&&!Object.keys(req.body).length)return res.json({ok:true,resultado:await prod().consultar(chave,req.adminUser)});
      if(acao==='descartar'&&Object.keys(req.body).length===1&&req.body.confirmacao==='DESCARTAR_NFE_REAL')return res.json({ok:true,resultado:await prod().descartar(chave,req.adminUser)});
      return res.status(400).json({ok:false,erro:'Ação de produção inválida.'});
    }catch(e){return responderErro(res,e);}
  });
  router.get('/producao/:chave/documento/:tipo',async(req,res)=>{
    try{
      const {chave,tipo}=req.params;
      if(!['xml','danfe'].includes(tipo))return res.status(400).json({ok:false,erro:'Documento inválido.'});
      const buf=await prod().documento(chave,tipo,req.adminUser);
      return res.type(tipo==='xml'?'application/xml':'application/pdf').attachment(chave+(tipo==='xml'?'.xml':'-danfe.pdf')).send(buf);
    }catch(e){return responderErro(res,e);}
  });
  return router;
}
module.exports = criarRouter();
module.exports.criarRouter = criarRouter;

