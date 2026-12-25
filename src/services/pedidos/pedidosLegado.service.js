'use strict';
// Compatibilidade com importações antigas; consultas sem ponte Firebird.
const consultas = require('../legado/postgres-leitura/pedidos.service');
async function escritaIndisponivel() {
  require('../legado/postgres-leitura/dispatcher').assertReadOnly('POST', '/api/legado/pedidos');
}
module.exports = { ...consultas,
  alterarCarradaPedido: escritaIndisponivel, atualizarVolumesPedido: escritaIndisponivel,
  atualizarPedido: escritaIndisponivel, copiarPedido: escritaIndisponivel, particionarPedido: escritaIndisponivel
};
