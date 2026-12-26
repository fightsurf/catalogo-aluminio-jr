const express = require('express');
const controller = require('../../../controllers/legado/pedido/pedidosLegadoPage.controller');

const router = express.Router();

router.get('/pedidos', controller.abrirPaginaPedidosLegado);
router.get('/pedidos/mobile', controller.abrirPaginaPedidosMobile);

// Compatibilidade com favoritos, mensagens e links compartilhados.
function redirecionarPara(destino) {
  return (req, res) => {
    const inicio = req.originalUrl.indexOf('?');
    return res.redirect(302, destino + (inicio === -1 ? '' : req.originalUrl.slice(inicio)));
  };
}
router.get('/legado/pedidos', redirecionarPara('/pedidos'));
router.get('/legado/pedidos/mobile', redirecionarPara('/pedidos/mobile'));

module.exports = router;
