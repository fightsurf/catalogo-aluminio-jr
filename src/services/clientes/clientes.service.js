'use strict';
// Compatibilidade com importações antigas: a única implementação é PostgreSQL.
const clientes = require('../legado/clientes/clientes.service');
module.exports = { ...clientes, buscarClientePorId: clientes.buscarCliente };
