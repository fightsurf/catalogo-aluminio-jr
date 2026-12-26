const express = require('express');
const controller = require('../../../controllers/legado/carradas/carradas.controller');

const { requireAuth } = require('../../../middlewares/adminAuth.middleware');
const router = express.Router();
function mesmaOrigem(req,res,next) {
  const origin=req.get('origin');
  if(origin){
    try { if(new URL(origin).host!==req.get('host'))return res.status(403).json({success:false,message:'Origem não autorizada.'}); }
    catch(_) { return res.status(403).json({success:false,message:'Origem inválida.'}); }
  }
  return next();
}

router.get('/clientes', controller.listarClientes);
router.get('/pedidos/por-cliente/:favorecido', controller.listarPedidosPorCliente);
router.get('/pedidos/por-data', controller.listarPedidosPorData);
router.get('/pedidos/por-numero', controller.listarPedidosPorNumero);
router.get('/', controller.listarCarradas);
router.get('/resumo-selecionado', controller.buscarResumoCarradasSelecionadas);
router.get('/:codigo/vizinhas', controller.buscarVizinhas);
router.get('/:codigo/carradas-disponiveis', controller.listarCarradasDisponiveis);
router.put('/:codigo/bloqueio-vendas', controller.atualizarBloqueioVendas);
router.get('/:codigo', controller.buscarCarrada);
router.post('/', controller.criarCarrada);
router.put('/:codigo', requireAuth, mesmaOrigem, controller.atualizarCarrada);
router.post('/:codigo/pedidos/mover', requireAuth, mesmaOrigem, controller.moverPedidoEntreCarradas);
router.delete('/:codigo', requireAuth, mesmaOrigem, controller.excluirCarrada);

module.exports = router;
