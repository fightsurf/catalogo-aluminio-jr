
const path = require('path');

async function abrirPaginaPagamentos(req, res, next) {
  const filtros = req.query || {};
  if (['empresa', 'saida', 'pdv'].some(campo => campo in filtros)) {
    try {
      const { numeroDoLinkAntigo } = require('../../../services/legado/postgres-leitura/pagamentos.service');
      const numero = typeof filtros.numero === 'string' && filtros.numero.trim() || await numeroDoLinkAntigo(filtros);
      if (!numero) return res.status(404).send('Pedido não encontrado. Confira o número do pedido.');
      return res.redirect(302, '/pagamentos?numero=' + encodeURIComponent(numero));
    } catch (error) {
      return next(error);
    }
  }
  return res.sendFile(
    path.resolve(__dirname, '../../../../views/legado/pagamentos/pagamentos.html')
  );
}

function abrirPaginaDistribuirPagamento(req, res) {
  return res.sendFile(
    path.resolve(__dirname, '../../../../views/legado/pagamentos/pagamentos-distribuir.html')
  );
}

function abrirPaginaPagamentosRealizados(req, res) {
  return res.sendFile(
    path.resolve(__dirname, '../../../../views/legado/pagamentos/pagamentos-realizados.html')
  );
}

function abrirPaginaPagamentosMobile(req, res) {
  return res.sendFile(
    path.resolve(__dirname, '../../../../views/legado/pagamentos/pagamentos-mobile.html')
  );
}

module.exports = {
  abrirPaginaPagamentos,
  abrirPaginaDistribuirPagamento,
  abrirPaginaPagamentosRealizados,
  abrirPaginaPagamentosMobile
};
