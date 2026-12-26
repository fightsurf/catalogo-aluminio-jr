const pedidosLegadoService = require('../../../services/legado/pedido/pedidosLegado.service');

function textoOuVazio(valor) {
  return String(valor || '').trim();
}

async function pesquisarPedidos(req, res) {
  try {
    const numero = textoOuVazio(req.query.numero);
    const cliente = textoOuVazio(req.query.cliente);
    const data = textoOuVazio(req.query.data);

    if (!numero && !cliente && !data) {
      return res.status(400).json({
        success: false,
        message: 'Informe pelo menos um filtro: número, cliente ou data.'
      });
    }

    const pedidos = await pedidosLegadoService.pesquisarPedidos({
      numero,
      cliente,
      data
    });

    return res.json({
      success: true,
      data: pedidos
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Erro ao pesquisar pedidos do legado.',
      error: error.message
    });
  }
}

async function abrirPedidoPorNumero(req, res) {
  try {
    const numero = textoOuVazio(req.query.numero);
    if (!numero) return res.status(400).json({ success: false, message: 'Informe o número do pedido.' });
    const data = await pedidosLegadoService.abrirPedidoPorNumero(numero);
    if (!data.pedidos.length) return res.status(404).json({ success: false, message: 'Pedido não encontrado.' });
    return res.json({ success: true, data });
  } catch (error) {
    return res.status(error.status || 500).json({ success: false, message: 'Erro ao abrir pedido.', error: error.message });
  }
}

async function buscarItensPedido(req, res) {
  try {
    const { idMestre } = req.params;

    if (!idMestre) {
      return res.status(400).json({
        success: false,
        message: 'Informe o id do pedido.'
      });
    }

    const pedido = await pedidosLegadoService.buscarItensPedido(idMestre);

    if (!pedido) {
      return res.status(404).json({
        success: false,
        message: 'Pedido não encontrado.'
      });
    }

    return res.json({
      success: true,
      data: pedido
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Erro ao buscar itens do pedido do legado.',
      error: error.message
    });
  }
}


async function listarCarradasDisponiveis(req, res) {
  try {
    const { idMestre } = req.params;

    if (!idMestre) {
      return res.status(400).json({
        success: false,
        message: 'Informe o id do pedido.'
      });
    }

    const data = await pedidosLegadoService.listarCarradasDisponiveis(idMestre);

    return res.json({
      success: true,
      data
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Erro ao listar carradas disponíveis do pedido.',
      error: error.message
    });
  }
}

async function alterarCarradaPedido(req, res) {
  try {
    const { idMestre } = req.params;

    if (!idMestre) {
      return res.status(400).json({
        success: false,
        message: 'Informe o id do pedido.'
      });
    }

    const data = await pedidosLegadoService.alterarCarradaPedido(
      idMestre,
      req.body?.codigoCarrada ?? null
    );

    return res.json({
      success: true,
      message: 'Carrada do pedido atualizada com sucesso.',
      data
    });
  } catch (error) {
    return res.status(Number(error.statusCode || 400)).json({
      success: false,
      message: error.message || 'Erro ao alterar carrada do pedido.',
      error: error.message
    });
  }
}

async function calcularVolumesPedido(req, res) {
  try {
    const { idMestre } = req.params;

    if (!idMestre) {
      return res.status(400).json({
        success: false,
        message: 'Informe o id do pedido.'
      });
    }

    const data = await pedidosLegadoService.calcularESalvarVolumesPedido(idMestre, req.body || {});

    return res.json({
      success: true,
      message: 'Quantidade de volumes calculada e salva com sucesso.',
      data
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message || 'Erro ao calcular a quantidade de volumes.',
      error: error.message
    });
  }
}


async function alterarClientePedido(req, res) {
  try {
    const data = await pedidosLegadoService.alterarClientePedido(req.params.idMestre, req.body || {});
    return res.json({ success: true, message: 'Cliente do pedido alterado com sucesso.', data });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || 'Erro ao trocar cliente.' });
  }
}

async function atualizarPedido(req, res) {
  try {
    const { idMestre } = req.params;

    if (!idMestre) {
      return res.status(400).json({
        success: false,
        message: 'Informe o id do pedido.'
      });
    }

    const pedido = await pedidosLegadoService.atualizarPedido(idMestre, req.body || {});

    if (pedido?.salvamentoIncerto) {
      return res.status(202).json({ success: true, data: null, ...pedido });
    }

    return res.json({
      success: true,
      message: 'Pedido atualizado com sucesso.',
      data: pedido
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message || 'Erro ao atualizar pedido do legado.',
      error: error.message
    });
  }
}

async function cancelarPedido(req, res) {
  try {
    const { idMestre } = req.params;

    if (!idMestre) {
      return res.status(400).json({
        success: false,
        message: 'Informe o id do pedido.'
      });
    }

    const data = await pedidosLegadoService.cancelarPedido(idMestre, req.body || {});

    return res.json({
      success: true,
      message: 'Pedido cancelado com sucesso.',
      data
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message || 'Erro ao cancelar pedido.',
      error: error.message
    });
  }
}

async function enviarPdfWhatsappPedido(req, res) {
  try {
    const { idMestre } = req.params;

    if (!idMestre) {
      return res.status(400).json({
        success: false,
        message: 'Informe o id do pedido.'
      });
    }

    const data = await pedidosLegadoService.enviarPdfWhatsappPedido(idMestre);

    return res.json({
      success: true,
      message: 'PDF do pedido enviado com sucesso pelo WhatsApp.',
      data
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message || 'Erro ao enviar PDF do pedido pelo WhatsApp.',
      error: error.message
    });
  }
}


async function particionarPedido(req, res) {
  try {
    const { idMestre } = req.params;

    if (!idMestre) {
      return res.status(400).json({
        success: false,
        message: 'Informe o id do pedido.'
      });
    }

    const data = await pedidosLegadoService.particionarPedido(idMestre, req.body || {});

    return res.json({
      success: true,
      message: 'Pedido particionado com sucesso.',
      data
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message || 'Erro ao particionar pedido.',
      error: error.message
    });
  }
}

async function copiarPedido(req, res) {
  try {
    const { idMestre } = req.params;

    if (!idMestre) {
      return res.status(400).json({
        success: false,
        message: 'Informe o id do pedido.'
      });
    }

    const data = await pedidosLegadoService.copiarPedido(idMestre, req.body || {});

    return res.json({
      success: true,
      message: 'Pedido copiado com sucesso.',
      data
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message || 'Erro ao copiar pedido.',
      error: error.message
    });
  }
}

module.exports = {
  pesquisarPedidos,
  abrirPedidoPorNumero,
  buscarItensPedido,
  listarCarradasDisponiveis,
  alterarCarradaPedido,
  calcularVolumesPedido,
  atualizarPedido,
  alterarClientePedido,
  cancelarPedido,
  copiarPedido,
  particionarPedido,
  enviarPdfWhatsappPedido
};
