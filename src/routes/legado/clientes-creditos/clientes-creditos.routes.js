const express = require('express');
const controller = require('../../../controllers/legado/clientes-creditos/clientes-creditos.controller');
const chequesIaRoutes = require('./cheques-ia.routes');

const { requireAuth } = require('../../../middlewares/adminAuth.middleware');

const router = express.Router();
function jsonMesmoSite(req,res,next){
 if(!req.is('application/json'))return res.status(415).json({success:false,error:'Envie JSON.',gravacaoNaoEfetuada:true});
 const origin=req.get('origin');
 if(origin){try{if(new URL(origin).host!==req.get('host'))return res.status(403).json({success:false,error:'Origem não autorizada.',gravacaoNaoEfetuada:true});}catch(_){return res.status(403).json({success:false,error:'Origem inválida.',gravacaoNaoEfetuada:true});}}
 next();
}


router.get('/', controller.listarClientes);
router.get('/:favorecido/extrato', controller.buscarExtrato);
router.get('/:favorecido/extrato/whatsapp/previa', requireAuth, controller.prepararWhatsappExtrato);
router.post('/:favorecido/extrato/whatsapp', requireAuth, controller.enviarWhatsappExtrato);
router.put('/:favorecido/lancamentos/:lancamentoId', requireAuth,jsonMesmoSite,controller.atualizarLancamento);
router.post('/:favorecido/ajustes', controller.registrarAjusteCliente);
router.post('/:favorecido/dividas', controller.registrarDividaAvulsa);
router.post('/:favorecido/pagamentos',requireAuth,jsonMesmoSite,controller.registrarPagamentoCliente);

router.post('/:favorecido/cheques/lote',requireAuth,jsonMesmoSite,controller.registrarChequesLote);
router.use(chequesIaRoutes);

module.exports = router;
