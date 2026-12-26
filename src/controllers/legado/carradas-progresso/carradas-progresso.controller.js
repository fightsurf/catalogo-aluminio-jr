const service = require('../../../services/legado/carradas-progresso/carradas-progresso.service');

function responderErro(res, error, fallbackMessage) {
  const status = Number(error?.statusCode || 500);
  return res.status(status).json({
    success: false,
    message: error?.message || fallbackMessage,
    error: error?.message || fallbackMessage
  });
}


async function buscarResumoListaCarradas(req, res) {
  try {
    const codigos = String(req.query?.codigos || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    const data = await service.buscarResumoListaCarradas(codigos);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao carregar o resumo das carradas.');
  }
}

async function buscarMatriz(req, res) {
  try {
    const data = req.query?.indicadores === '1'
      ? await service.buscarIndicadoresDetalhe(req.params.codigo)
      : await service.buscarMatriz(req.params.codigo);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao carregar o progresso da carrada.');
  }
}

async function calcularQuantidadeVolumesPedido(req, res) {
  try {
    const data = await service.calcularQuantidadeVolumesPedido({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      identidade: req.body?.identidade
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao calcular a quantidade de volumes.');
  }
}

async function salvarQuantidadeVolumesManual(req, res) {
  try {
    const data = await service.salvarQuantidadeVolumesManual({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      quantidade: req.body?.quantidade,
      identidade: req.body?.identidade
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao salvar a quantidade de volumes.');
  }
}

async function salvarDataExpedicao(req, res) {
  try {
    const data = await service.salvarDataExpedicao({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      dataExpedicao: req.body?.dataExpedicao,
      identidade: req.body?.identidade,
      silencioso: req.body?.silencioso === true || req.body?.silencioso === 'true'
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao salvar a data de expedição.');
  }
}

async function buscarHistoricoPosVenda(req, res) {
  try {
    const data = await service.buscarHistoricoPosVenda({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao carregar o histórico de pós-venda do cliente.');
  }
}

async function salvarFaseBooleana(req, res) {
  try {
    const data = await service.salvarFaseBooleana({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      faseCodigo: req.params.faseCodigo,
      valor: req.body?.valor,
      silencioso: req.body?.silencioso === true || req.body?.silencioso === 'true'
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao salvar a fase booleana.');
  }
}

async function enviarInicioProducaoPedido(req, res) {
  try {
    const data = await service.enviarInicioProducaoPedido({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      audioLoteToken: req.body?.audioLoteToken || null
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao enviar aviso de início de produção do pedido.');
  }
}

async function enviarNotaFiscalPedido(req, res) {
  try {
    const data = await service.enviarNotaFiscalPedido({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao enviar mensagem de nota fiscal do pedido.');
  }
}

async function buscarDadosEtiquetaImpressao(req, res) {
  try {
    const data = await service.buscarDadosEtiquetaImpressao({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao montar a etiqueta de impressão.');
  }
}

async function gerarPreviewEtiquetaImpressao(req, res) {
  try {
    const data = await service.gerarPreviewEtiquetaImpressao({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      nomeImpressao: req.body?.nomeImpressao,
      telefoneImpressao: req.body?.telefoneImpressao,
      cidadeImpressao: req.body?.cidadeImpressao,
      ufImpressao: req.body?.ufImpressao
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao gerar a prévia da etiqueta.');
  }
}

async function enviarEtiquetaImpressaoWhatsapp(req, res) {
  try {
    const data = await service.enviarEtiquetaImpressaoWhatsapp({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      mensagemResumida: req.body?.mensagemResumida === true
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao enviar a imagem da etiqueta pelo WhatsApp.');
  }
}

async function buscarDadosEtiquetaPedido(req, res) {
  try {
    const data = await service.buscarDadosEtiquetaPedido({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao carregar os dados da etiqueta de volumes.');
  }
}

async function salvarPerfilEtiquetaPedido(req, res) {
  try {
    const data = await service.salvarPerfilEtiquetaPedido({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      etiquetaClienteId: req.body?.etiquetaClienteId,
      apelido: req.body?.apelido,
      textoEtiqueta: req.body?.textoEtiqueta,
      nomeImpressao: req.body?.nomeImpressao,
      telefoneImpressao: req.body?.telefoneImpressao,
      cidadeImpressao: req.body?.cidadeImpressao,
      ufImpressao: req.body?.ufImpressao
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao salvar o perfil da etiqueta.');
  }
}

async function excluirPerfilEtiquetaPedido(req, res) {
  try {
    const data = await service.excluirPerfilEtiquetaPedido({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      etiquetaClienteId: req.params.etiquetaClienteId
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao excluir o perfil da etiqueta.');
  }
}

async function selecionarPerfilEtiquetaPedido(req, res) {
  try {
    const data = await service.selecionarPerfilEtiquetaPedido({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      etiquetaClienteId: req.params.etiquetaClienteId
    });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao aplicar o perfil da etiqueta ao pedido.');
  }
}

async function enviarEtiquetaVolumes(req, res) {
  try {
    const data = await service.enviarEtiquetaVolumes({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      etiquetaClienteId: req.body?.etiquetaClienteId,
      apelido: req.body?.apelido,
      textoEtiqueta: req.body?.textoEtiqueta
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao enviar a etiqueta de volumes.');
  }
}

async function confirmarEtiquetaVolumes(req, res) {
  try {
    const data = await service.confirmarEtiquetaVolumes({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      confirmado: req.body?.confirmado
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao confirmar a etiqueta de volumes.');
  }
}

async function salvarLocalEntrega(req, res) {
  try {
    const data = await service.salvarLocalEntrega({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido,
      transportadoraId: req.body?.transportadoraId,
      redespachoTransportadoraId: req.body?.redespachoTransportadoraId,
      agenciaRecebimentoCodigo: req.body?.agenciaRecebimentoCodigo
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao salvar o local de entrega.');
  }
}

async function buscarUltimaEntregaTransportadora(req, res) {
  try {
    const data = await service.buscarUltimaEntregaTransportadora(req.params.transportadoraId);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao buscar a última entrega da transportadora.');
  }
}

async function buscarHistoricoLocalEntrega(req, res) {
  try {
    const data = await service.buscarHistoricoLocalEntrega({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao buscar o histórico de locais de entrega.');
  }
}

async function perguntarRepeticaoLocalEntrega(req, res) {
  try {
    const data = await service.perguntarRepeticaoLocalEntrega({
      codigoCarrada: req.params.codigo,
      numeroPedido: req.params.numeroPedido
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao perguntar o local de entrega ao cliente.');
  }
}

async function enviarWhatsappCarradaLote(req, res) {
  try {
    const data = await service.enviarWhatsappCarradaLote({
      codigoCarrada: req.params.codigo,
      mensagemPersonalizada: req.body?.mensagemPersonalizada,
      ignorarPedidosProntos: req.body?.ignorarPedidosProntos
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return responderErro(res, error, 'Erro ao enviar WhatsApp da carrada.');
  }
}

module.exports = {
  buscarResumoListaCarradas,
  buscarMatriz,
  calcularQuantidadeVolumesPedido,
  salvarQuantidadeVolumesManual,
  salvarDataExpedicao,
  buscarHistoricoPosVenda,
  salvarFaseBooleana,
  enviarNotaFiscalPedido,
  enviarInicioProducaoPedido,
  buscarDadosEtiquetaPedido,
  buscarDadosEtiquetaImpressao,
  gerarPreviewEtiquetaImpressao,
  enviarEtiquetaImpressaoWhatsapp,
  salvarPerfilEtiquetaPedido,
  selecionarPerfilEtiquetaPedido,
  excluirPerfilEtiquetaPedido,
  enviarEtiquetaVolumes,
  confirmarEtiquetaVolumes,
  salvarLocalEntrega,
  buscarHistoricoLocalEntrega,
  buscarUltimaEntregaTransportadora,
  perguntarRepeticaoLocalEntrega,
  enviarWhatsappCarradaLote
};

