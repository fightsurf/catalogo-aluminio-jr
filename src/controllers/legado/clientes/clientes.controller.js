const clientesService = require('../../../services/legado/clientes/clientes.service');

const ERROS_PUBLICOS = new Map([
  ['CLIENTE_ID_INVALIDO', {
    status: 400,
    mensagem: 'Favorecido inválido.'
  }],
  ['CLIENTES_SOMENTE_LEITURA', {
    status: 409,
    mensagem: 'Alterações de clientes estão temporariamente indisponíveis durante a migração. A consulta continua disponível.'
  }],
  ['CLIENTES_INDISPONIVEIS', {
    status: 503,
    mensagem: 'Não foi possível consultar os clientes. Tente novamente.'
  }]
]);

function criarControlador({ service = clientesService, logger = console } = {}) {
  function responderErro(res, error, operacao) {
    const conhecido = ERROS_PUBLICOS.get(error?.code);
    const status = conhecido?.status || 500;
    const codigo = conhecido ? error.code : 'CLIENTES_ERRO_INTERNO';
    const mensagem = conhecido?.mensagem || 'Não foi possível concluir a operação de clientes. Tente novamente.';

    // Exceções do driver podem conter SQL ou valores de cadastro.
    // O log e a resposta recebem apenas códigos e mensagens definidos aqui.
    if (status >= 500) logger.error('Falha no serviço de clientes:', { operacao, codigo });
    return res.status(status).json({ sucesso: false, erro: mensagem, codigo });
  }

  async function listarClientes(req, res) {
    try {
      const dados = await service.listarClientes(req.query || {});
      return res.json({ sucesso: true, total: dados.length, dados });
    } catch (error) {
      return responderErro(res, error, 'listar');
    }
  }

  async function buscarCliente(req, res) {
    try {
      const dado = await service.buscarCliente(req.params.favorecido);
      if (!dado) return res.status(404).json({ sucesso: false, erro: 'Cliente não encontrado.' });
      return res.json({ sucesso: true, dado });
    } catch (error) {
      return responderErro(res, error, 'buscar');
    }
  }

  async function criarCliente(req, res) {
    try {
      const dado = await service.criarCliente(req.body || {});
      return res.status(201).json({ sucesso: true, dado });
    } catch (error) {
      return responderErro(res, error, 'criar');
    }
  }

  async function atualizarCliente(req, res) {
    try {
      const dado = await service.atualizarCliente(req.params.favorecido, req.body || {});
      if (!dado) return res.status(404).json({ sucesso: false, erro: 'Cliente não encontrado.' });
      return res.json({ sucesso: true, dado });
    } catch (error) {
      return responderErro(res, error, 'atualizar');
    }
  }

  async function desativarCliente(req, res) {
    try {
      const dado = await service.desativarCliente(req.params.favorecido);
      if (!dado) return res.status(404).json({ sucesso: false, erro: 'Cliente não encontrado.' });
      return res.json({ sucesso: true, mensagem: 'Cliente desativado com sucesso.', dado });
    } catch (error) {
      return responderErro(res, error, 'desativar');
    }
  }

  async function reativarCliente(req, res) {
    try {
      const dado = await service.reativarCliente(req.params.favorecido);
      if (!dado) return res.status(404).json({ sucesso: false, erro: 'Cliente não encontrado.' });
      return res.json({ sucesso: true, mensagem: 'Cliente reativado com sucesso.', dado });
    } catch (error) {
      return responderErro(res, error, 'reativar');
    }
  }

  return { listarClientes, buscarCliente, criarCliente, atualizarCliente, desativarCliente, reativarCliente };
}

module.exports = { ...criarControlador(), criarControlador };
