const express = require('express');
const controller = require('../../../controllers/legado/pedido/pedidosLegado.controller');
const router = express.Router();
const { requireAuth } = require('../../../middlewares/adminAuth.middleware');
const resumoIA = require('../../../services/legado/pedido/resumo-pedido-ia.service');
const vozResumoIA = require('../../../services/legado/pedido/resumo-pedido-voz-config.service');
// As operações de escrita não podem ficar públicas quando o PostgreSQL for ativado.
function exigirOrigemLocal(req,res,next){
  const origin=req.get('origin');
  if(origin){
    try{if(new URL(origin).host!==req.get('host'))return res.status(403).json({success:false,erro:'Origem não autorizada.'});}
    catch(_){return res.status(403).json({success:false,erro:'Origem inválida.'});}
  }
  return next();
}

// Preferência de voz exclusiva para a apresentação de pedidos, compartilhada entre telas e sessões.
router.get('/pedidos/resumo-ia/config-voz', requireAuth, async (req, res) => {
  try { return res.json({success:true,data:await vozResumoIA.obter()}); }
  catch (error) {
    console.error('Consultar voz do resumo:', error);
    return res.status(error.status || 500).json({success:false,erro:error.status ? error.message : 'Não foi possível consultar a configuração de voz.'});
  }
});
router.put('/pedidos/resumo-ia/config-voz', requireAuth, async (req, res) => {
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) return res.status(403).json({success:false,erro:'Origem não autorizada.'});
    } catch (_) { return res.status(403).json({success:false,erro:'Origem inválida.'}); }
  }
  try { return res.json({success:true,data:await vozResumoIA.salvar(req.body)}); }
  catch (error) {
    if (!error.status || error.status >= 500) console.error('Salvar voz do resumo:', error);
    return res.status(error.status || 500).json({success:false,erro:error.status ? error.message : 'Não foi possível salvar a configuração de voz.'});
  }
});
router.get('/pedidos', controller.pesquisarPedidos);
router.get('/pedidos/abrir', controller.abrirPedidoPorNumero);
router.post('/pedidos/:idMestre/resumo-ia', requireAuth, async (req, res) => {
  try {
    const data = await resumoIA.gerarResumo(req.params.idMestre, req.body?.tipo || 'automatico');
    return res.json({ success: true, data });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error('Resumo pedido IA:', error);
    return res.status(status).json({ success: false, erro: status === 500 ? 'Erro ao gerar resumo do pedido.' : error.message });
  }
});
router.get('/pedidos/:idMestre/itens', controller.buscarItensPedido);
router.get('/pedidos/:idMestre/carradas-disponiveis', controller.listarCarradasDisponiveis);
router.post('/pedidos/:idMestre/whatsapp/pdf', controller.enviarPdfWhatsappPedido);
router.post('/pedidos/:idMestre/calcular-volumes', requireAuth, exigirOrigemLocal, controller.calcularVolumesPedido);
router.post('/pedidos/:idMestre/copiar', requireAuth, exigirOrigemLocal, controller.copiarPedido);
router.post('/pedidos/:idMestre/particionar', requireAuth, exigirOrigemLocal, controller.particionarPedido);
router.post('/pedidos/:idMestre/cancelar', requireAuth, exigirOrigemLocal, controller.cancelarPedido);
router.put('/pedidos/:idMestre/carrada', requireAuth, exigirOrigemLocal, controller.alterarCarradaPedido);
router.put('/pedidos/:idMestre/cliente', requireAuth, exigirOrigemLocal, controller.alterarClientePedido);
router.put('/pedidos/:idMestre', requireAuth, exigirOrigemLocal, controller.atualizarPedido);

// Consulta paralela administrativa; não substitui as rotas existentes.
router.get('/pedidos-v2/:numero', requireAuth, async (req,res) => {
  try {
    const data=await require('../../../services/pedidos/pedidos-v2-leitura.service').consultar(req.params.numero);
    if(!data) return res.status(404).json({success:false,erro:'Pedido não encontrado.'});
    return res.json({success:true,data});
  } catch(error) {
    return res.status(error.status || 500).json({success:false,erro:error.status===400?error.message:'Falha na consulta do pedido.'});
  }
});
module.exports = router;
