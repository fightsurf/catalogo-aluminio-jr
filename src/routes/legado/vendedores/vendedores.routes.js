const express = require('express');
const vendedoresController = require('../../../controllers/legado/vendedores/vendedores.controller');
const { requireAuth } = require('../../../middlewares/adminAuth.middleware');
const { mesmaOrigemCadastro } = require('../../../middlewares/cadastroEscrita.middleware');

const router = express.Router();

router.get('/', vendedoresController.listarVendedores);
router.get('/:favorecido', vendedoresController.buscarVendedor);
router.post('/', requireAuth, mesmaOrigemCadastro, vendedoresController.criarVendedor);
router.put('/:favorecido', requireAuth, mesmaOrigemCadastro, vendedoresController.atualizarVendedor);
router.delete('/:favorecido', requireAuth, mesmaOrigemCadastro, vendedoresController.desativarVendedor);

module.exports = router;
