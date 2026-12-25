const express = require('express');
const pedidosInsercaoV2Controller = require('../../../controllers/legado/pedidos-insercao-v2/pedidos-insercao-v2.controller');

const router = express.Router();

const {requireAuth}=require('../../../middlewares/adminAuth.middleware');
// A entrada nativa não deve ser habilitada em uma rota pública.
router.post('/', (req,res,next)=>{
  if(process.env.PEDIDOS_V2_ESCRITA!=='1')return next();
  return requireAuth(req,res,()=>{
    const origin=req.get('origin');
    if(origin){
      try{if(new URL(origin).host!==req.get('host'))return res.status(403).json({success:false,erro:'Origem não autorizada.'});}
      catch(_){return res.status(403).json({success:false,erro:'Origem inválida.'});}
    }
    return next();
  });
}, pedidosInsercaoV2Controller.inserirPedido);

module.exports = router;
