
const express = require('express');
const controller = require('../../../controllers/legado/pagamentos/pagamentos.controller');

const router = express.Router();
const {requireAuth}=require('../../../middlewares/adminAuth.middleware');
router.use((req,res,next)=>{
  if(['GET','HEAD','OPTIONS'].includes(req.method))return next();
  return requireAuth(req,res,()=>{
    const origin=req.get('origin');
    if(origin){try{if(new URL(origin).host!==req.get('host'))return res.status(403).json({success:false,erro:'Origem não autorizada.'});}
    catch(_){return res.status(403).json({success:false,erro:'Origem inválida.'});}}
    return next();
  });
});

router.get('/realizados', controller.listarPagamentosRealizados);
router.get('/clientes', controller.listarClientes);
router.get('/pedidos/por-cliente/:favorecido', controller.listarPedidosPorCliente);
router.get('/pedidos/por-data', controller.listarPedidosPorData);
router.get('/pedidos/por-numero', controller.listarPedidosPorNumero);
router.get('/pedido', controller.buscarPedidoComPagamentos);
router.post('/baixa-credito', controller.baixarPedidoParaCredito);
router.post('/distribuir', controller.distribuirPagamento);
router.post('/distribuir/estornar', controller.estornarDistribuicao);
router.post('/', controller.criarPagamento);
router.put('/:codigo', controller.atualizarPagamento);
router.delete('/:codigo', controller.excluirPagamento);

module.exports = router;
