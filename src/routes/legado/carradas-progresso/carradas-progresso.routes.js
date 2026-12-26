const express = require('express');
const controller = require('../../../controllers/legado/carradas-progresso/carradas-progresso.controller');

const { requireAuth } = require('../../../middlewares/adminAuth.middleware');
const router = express.Router();
function mesmaOrigem(req,res,next) {
  const origin=req.get('origin');
  if(origin) {
    try { if(new URL(origin).host!==req.get('host')) return res.status(403).json({success:false,message:'Origem não autorizada.'}); }
    catch(_) { return res.status(403).json({success:false,message:'Origem inválida.'}); }
  }
  return next();
}

router.get('/resumo/lista', controller.buscarResumoListaCarradas);
router.get('/local-entrega/transportadoras/:transportadoraId/ultima', controller.buscarUltimaEntregaTransportadora);
router.get('/:codigo', controller.buscarMatriz);
router.post('/:codigo/whatsapp/lote', controller.enviarWhatsappCarradaLote);
router.post('/:codigo/pedidos/:numeroPedido/quantidade-volumes/calcular', requireAuth, mesmaOrigem, controller.calcularQuantidadeVolumesPedido);
router.put('/:codigo/pedidos/:numeroPedido/quantidade-volumes', requireAuth, mesmaOrigem, controller.salvarQuantidadeVolumesManual);
router.patch('/:codigo/pedidos/:numeroPedido/data-expedicao', requireAuth, mesmaOrigem, controller.salvarDataExpedicao);
router.patch('/:codigo/pedidos/:numeroPedido/fases/:faseCodigo', controller.salvarFaseBooleana);
router.post('/:codigo/pedidos/:numeroPedido/nota-fiscal/enviar', controller.enviarNotaFiscalPedido);
router.post('/:codigo/pedidos/:numeroPedido/producao/enviar', controller.enviarInicioProducaoPedido);
router.get('/:codigo/pedidos/:numeroPedido/pos-venda/historico', controller.buscarHistoricoPosVenda);
router.get('/:codigo/pedidos/:numeroPedido/etiqueta-impressao', controller.buscarDadosEtiquetaImpressao);
router.post('/:codigo/pedidos/:numeroPedido/etiqueta-impressao/preview', controller.gerarPreviewEtiquetaImpressao);
router.post('/:codigo/pedidos/:numeroPedido/etiqueta-impressao/whatsapp', controller.enviarEtiquetaImpressaoWhatsapp);
router.put('/:codigo/pedidos/:numeroPedido/etiqueta-perfil', controller.salvarPerfilEtiquetaPedido);
router.post('/:codigo/pedidos/:numeroPedido/etiqueta-perfil/:etiquetaClienteId/aplicar', controller.selecionarPerfilEtiquetaPedido);
router.delete('/:codigo/pedidos/:numeroPedido/etiqueta-perfil/:etiquetaClienteId', controller.excluirPerfilEtiquetaPedido);
router.get('/:codigo/pedidos/:numeroPedido/etiqueta-volumes', controller.buscarDadosEtiquetaPedido);
router.post('/:codigo/pedidos/:numeroPedido/etiqueta-volumes', controller.enviarEtiquetaVolumes);
router.patch('/:codigo/pedidos/:numeroPedido/etiqueta-volumes/confirmacao', controller.confirmarEtiquetaVolumes);
router.put('/:codigo/pedidos/:numeroPedido/local-entrega', controller.salvarLocalEntrega);
router.get('/:codigo/pedidos/:numeroPedido/local-entrega/historico', controller.buscarHistoricoLocalEntrega);
router.post('/:codigo/pedidos/:numeroPedido/local-entrega/perguntar-repeticao', controller.perguntarRepeticaoLocalEntrega);

module.exports = router;

