'use strict';
const router=require('express').Router();
const controller=require('../../controllers/funcionario/funcionario.controller');
const {requireAuth}=require('../../middlewares/adminAuth.middleware');
function jsonMesmoSite(req,res,next){
 if(!req.is('application/json'))return res.status(415).json({error:'Envie JSON.'});
 const origin=req.get('origin');
 if(origin){try{if(new URL(origin).host!==req.get('host'))return res.status(403).json({error:'Origem não autorizada.'});}catch(_){return res.status(403).json({error:'Origem inválida.'});}}
 return next();
}
router.use(requireAuth);
router.get('/',controller.listar);
router.get('/:id',controller.buscarPorId);
router.post('/',jsonMesmoSite,controller.criar);
router.put('/:id',jsonMesmoSite,controller.atualizar);
router.patch('/:id/status',jsonMesmoSite,controller.alterarStatus);
router.delete('/:id',controller.remover);
module.exports=router;
