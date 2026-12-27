const vendedoresService = require('../../../services/legado/vendedores/vendedores.service');

const VALIDACOES_PUBLICAS = new Set(['Vendedor inválido.', 'Nome obrigatório.', 'Comissão inválida.']);
function responderErro(res, error, operacao) {
  if (error?.code === 'VENDEDOR_DADOS_INVALIDOS' && VALIDACOES_PUBLICAS.has(error.message)) {
    return res.status(400).json({ sucesso: false, erro: error.message });
  }
  // O erro do driver pode conter SQL, dados do cadastro e detalhes da conexão.
  console.error('Falha no serviço de vendedores:', { operacao, codigo: 'VENDEDORES_INDISPONIVEIS' });
  return res.status(503).json({ sucesso: false, erro: 'Não foi possível acessar os vendedores. Tente novamente.' });
}

async function listarVendedores(req, res) {
  try {
    const dados = await vendedoresService.listarVendedores(req.query || {});

    return res.json({
      sucesso: true,
      total: dados.length,
      dados
    });
  } catch (error) {
    return responderErro(res, error, 'listar');
  }
}

async function buscarVendedor(req, res) {
  try {
    const dado = await vendedoresService.buscarVendedor(req.params.favorecido);

    if (!dado) {
      return res.status(404).json({
        sucesso: false,
        erro: 'Vendedor não encontrado.'
      });
    }

    return res.json({
      sucesso: true,
      dado
    });
  } catch (error) {
    return responderErro(res, error, 'buscar');
  }
}

async function criarVendedor(req, res) {
  try {
    const dado = await vendedoresService.criarVendedor(req.body || {});

    return res.status(201).json({
      sucesso: true,
      dado
    });
  } catch (error) {
    return responderErro(res, error, 'criar');
  }
}

async function atualizarVendedor(req, res) {
  try {
    const dado = await vendedoresService.atualizarVendedor(req.params.favorecido, req.body || {});

    if (!dado) {
      return res.status(404).json({
        sucesso: false,
        erro: 'Vendedor não encontrado.'
      });
    }

    return res.json({
      sucesso: true,
      dado
    });
  } catch (error) {
    return responderErro(res, error, 'atualizar');
  }
}

async function desativarVendedor(req, res) {
  try {
    const dado = await vendedoresService.desativarVendedor(req.params.favorecido);

    if (!dado) {
      return res.status(404).json({
        sucesso: false,
        erro: 'Vendedor não encontrado.'
      });
    }

    return res.json({
      sucesso: true,
      mensagem: 'Vendedor desativado com sucesso.',
      dado
    });
  } catch (error) {
    return responderErro(res, error, 'desativar');
  }
}

module.exports = {
  listarVendedores,
  buscarVendedor,
  criarVendedor,
  atualizarVendedor,
  desativarVendedor
};
