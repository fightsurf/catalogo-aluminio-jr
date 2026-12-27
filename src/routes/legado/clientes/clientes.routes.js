const express = require('express');
const clientesController = require('../../../controllers/legado/clientes/clientes.controller');
const { requireAuth } = require('../../../middlewares/adminAuth.middleware');
const { mesmaOrigemCadastro } = require('../../../middlewares/cadastroEscrita.middleware');

const router = express.Router();

router.get('/', clientesController.listarClientes);
router.get('/:favorecido', clientesController.buscarCliente);
router.post('/', requireAuth, mesmaOrigemCadastro, clientesController.criarCliente);
router.put('/:favorecido', requireAuth, mesmaOrigemCadastro, clientesController.atualizarCliente);
router.delete('/:favorecido', requireAuth, mesmaOrigemCadastro, clientesController.desativarCliente);
router.patch('/:favorecido/reativar', requireAuth, mesmaOrigemCadastro, clientesController.reativarCliente);

module.exports = router;
