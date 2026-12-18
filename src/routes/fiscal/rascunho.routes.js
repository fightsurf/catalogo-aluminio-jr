'use strict';

const express = require('express');
const { FiscalPreparacaoError } = require('../../services/fiscal/fiscalPreparacao.validator');
const { criarServico, aplicarAjustes } = require('../../services/fiscal/fiscalRascunho.service');

const { gerarXml } = require('../../services/fiscal/fiscalXmlHomologacao.service');
const { criarServico: criarCertificado, CertificadoError } = require('../../services/fiscal/fiscalCertificado.service');
let padrao, certificadoPadrao, autorizacaoPadrao;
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
function criarRouter({ service, certificado, autorizacao, cooldownMs = 5000 } = {}) {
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
  return router;
}
module.exports = criarRouter();
module.exports.criarRouter = criarRouter;

