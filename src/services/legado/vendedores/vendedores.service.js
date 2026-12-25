'use strict';
const service = require('../postgres-leitura/cadastros.service');
module.exports = {
  listarVendedores: service.listarVendedores,
  buscarVendedor: service.buscarVendedor,
  criarVendedor: service.alteracaoIndisponivel,
  atualizarVendedor: service.alteracaoIndisponivel,
  desativarVendedor: service.alteracaoIndisponivel
};
