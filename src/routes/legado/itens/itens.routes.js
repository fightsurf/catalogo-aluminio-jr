'use strict';
const router=require('express').Router();
const controller=require('../../../controllers/legado/itens/itens.controller');
const { requireAuth }=require('../../../middlewares/adminAuth.middleware');
function mesmaOrigem(req,res,next){
 const origin=req.get('origin');
 if(origin){try{if(new URL(origin).host!==req.get('host'))return res.status(403).json({erro:'Origem não autorizada.'});}catch(_){return res.status(403).json({erro:'Origem inválida.'});}}
 if(req.get('sec-fetch-site')==='cross-site')return res.status(403).json({erro:'Origem não autorizada.'});
 if(req.method!=='DELETE'&&!req.is('application/json'))return res.status(415).json({erro:'Envie JSON.'});
 return next();
}
router.get('/',controller.listarItens);
router.get('/:item',controller.buscarItem);
router.put('/:item/descricao',requireAuth,mesmaOrigem,controller.atualizarDescricao);
router.post('/sincronizar-descricao',requireAuth,mesmaOrigem,controller.sincronizarDescricaoProduto);
router.post('/associar',requireAuth,mesmaOrigem,controller.associarProdutoAoItemLegado);
router.post('/transferir-associacao',requireAuth,mesmaOrigem,controller.transferirAssociacaoProdutoAoItemLegado);
router.delete('/associacao/:produtoId',requireAuth,mesmaOrigem,controller.desassociarProdutoDoItemLegado);
module.exports=router;
