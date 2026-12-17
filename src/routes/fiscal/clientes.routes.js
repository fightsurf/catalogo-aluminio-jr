'use strict';
const express = require('express');
const multer = require('multer');
const { FiscalPreparacaoError } = require('../../services/fiscal/fiscalPreparacao.validator');
const { obterPadrao } = require('../../services/fiscal/fiscalClientes.service');
const { MAX_BYTES, extrairImagem } = require('../../services/fiscal/fiscalClientesIa.service');

function criarRouter({ service, extrair = extrairImagem } = {}) {
  const router = express.Router(), svc = () => service || obterPadrao();
  const erro = (res,e) => e instanceof FiscalPreparacaoError
    ? res.status(e.status).json({ok:false,erro:e.message,codigo:e.code})
    : res.status(500).json({ok:false,erro:'Não foi possível acessar os dados fiscais do cliente.'});
  // Somente após requireAuth no servidor.
  router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if (typeof req.adminUser !== 'string' || !req.adminUser.trim()) return res.status(401).json({ok:false,erro:'Entre no sistema para acessar os dados fiscais.'});
    const origin=req.get('Origin');
    if(req.get('X-Fiscal-Request')!=='1'||req.get('Sec-Fetch-Site')==='cross-site'||(origin&&origin!==req.protocol+'://'+req.get('host'))) return res.status(403).json({ok:false,erro:'Origem não permitida.'});
    next();
  });
  let ocupado=false, proximo=0;
  const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:MAX_BYTES,files:1,fields:0,parts:2}}).single('imagem');
  router.post('/extrair-imagem',(req,res)=>{
    if(!req.is('multipart/form-data'))return res.status(400).json({ok:false,erro:'Envie uma imagem.'});
    if(ocupado||Date.now()<proximo)return res.status(429).json({ok:false,erro:'Aguarde antes de analisar outra imagem.'});
    ocupado=true;proximo=Date.now()+3000;
    upload(req,res,async e=>{
      try {
        if(e||!req.file)return res.status(400).json({ok:false,erro:'Envie uma única imagem de até 8 MB.'});
        const resultado=await extrair(req.file.buffer);
        return res.json({ok:true,...resultado});
      } catch(e){return erro(res,e);}
      finally{ocupado=false;}
    });
  });
  router.get('/:id', async(req,res)=>{
    try{return res.json({ok:true,cadastro:await svc().obterCadastro(req.params.id)});}catch(e){return erro(res,e);}
  });
  router.put('/:id', async(req,res)=>{
    if(!req.is('application/json')||!req.body||JSON.stringify(req.body).length>15000)return res.status(400).json({ok:false,erro:'Dados fiscais inválidos.'});
    try{return res.json({ok:true,cadastro:await svc().salvar(req.params.id,req.body,req.adminUser)});}catch(e){return erro(res,e);}
  });
  return router;
}
module.exports=criarRouter();
module.exports.criarRouter=criarRouter;
