const legadoBridgeService = require('../legadoBridge.service');
const pool = require('../../../../db/connection');
const envioWhatsappService = require('../../whatsapp/envio-whatsapp.service');
const pedidoPdfService = require('./pedidoPdf.service');
const prestacaoContasService = require('../../prestacao_contas/prestacao_contas.service');
const clientesCreditosService = require('../clientes-creditos/clientes-creditos.service');
const volumeService = require('../../volume/volume.service');
const valorEmbutidoService = require('./valor-embutido.service');

function limparTexto(valor) {
  if (typeof valor !== 'string') {
    return '';
  }

  return valor.trim();
}

function normalizarNumeroPedido(valor) {
  return String(valor || '').trim();
}

function numeroSeguro(valor, fallback = 0) {
  const numero = Number(valor);
  return Number.isFinite(numero) ? numero : fallback;
}

function normalizarTelefonePedido(pedido) {
  return limparTexto(
    pedido?.cliente?.telefonePrincipal
      || pedido?.cliente?.telefone1
      || pedido?.cliente?.fone1
      || pedido?.telefonePrincipal
      || pedido?.telefone
      || ''
  );
}

function montarNomeArquivoPedido(pedido) {
  const numeroPedido = normalizarNumeroPedido(pedido?.numero) || String(pedido?.idMestre || 'pedido');
  const numeroLimpo = numeroPedido.replace(/[^a-zA-Z0-9_-]+/g, '_');
  return `Pedido_${numeroLimpo}_Aluminio_JR.pdf`;
}

function montarLegendaPdfPedido(pedido) {
  const numeroPedido = normalizarNumeroPedido(pedido?.numero) || '-';
  return `Pedido Alumínio JR ${numeroPedido}`;
}

function normalizarCarrada(item) {
  if (!item) {
    return null;
  }

  const codigo = item.codigo ?? item.CODIGO ?? null;

  if (!codigo) {
    return null;
  }

  return {
    codigo,
    data: item.data ?? item.DATA ?? null,
    descricao: item.descricao ?? item.DESCRICAO ?? ''
  };
}


function formatarDataParaMensagem(valor) {
  if (!valor) {
    return '';
  }

  const data = new Date(valor);

  if (Number.isNaN(data.getTime())) {
    return limparTexto(valor).slice(0, 10);
  }

  return data.toLocaleDateString('pt-BR', {
    timeZone: 'America/Fortaleza'
  });
}

function montarMensagemCarrada({ tipo, pedido, carrada }) {
  const numeroPedido = limparTexto(pedido?.numero);
  const nomeCliente = limparTexto(pedido?.cliente?.nome);
  const dataCarrada = formatarDataParaMensagem(carrada?.data);
  const descricaoCarrada = limparTexto(carrada?.descricao);
  const textoMovimentacao = tipo === 'saida'
    ? `O pedido saiu da carrada do dia ${dataCarrada}`
    : `Seu pedido entrou na produção da carrada do dia ${dataCarrada}`;

  return [
    `🚚 Pedido: ${numeroPedido}`,
    `Cliente: ${nomeCliente}`,
    '',
    textoMovimentacao,
    descricaoCarrada
  ]
    .filter((linha, indice, linhas) => {
      if (indice === linhas.length - 1) {
        return Boolean(linha);
      }
      return true;
    })
    .join('\n');
}

async function enviarNotificacaoCarrada({ tipo, pedido, carrada }) {
  const telefone = limparTexto(pedido?.cliente?.telefonePrincipal);

  if (!telefone) {
    return { enviado: false, motivo: 'sem_telefone' };
  }

  const mensagem = montarMensagemCarrada({ tipo, pedido, carrada });

  try {
    await require('../../whatsapp/central-controle.service').comFuncionalidade(
      tipo === 'entrada' ? 'pedidos_entrada_carrada' : 'pedidos_saida_carrada',
      () => envioWhatsappService.enviarMensagem({ telefone, mensagem })
    );
    return { enviado: true };
  } catch (error) {
    return { enviado: false, motivo: 'erro_envio', detalhe: error.message };
  }
}

function carradasSaoDiferentes(carradaA, carradaB) {
  return String(carradaA?.codigo || '') !== String(carradaB?.codigo || '');
}

async function enviarNotificacoesAlteracaoCarrada({ pedido, carradaAnterior, carradaAtual }) {
  const notificacoes = [];

  if (!carradasSaoDiferentes(carradaAnterior, carradaAtual)) {
    return notificacoes;
  }

  if (carradaAnterior?.codigo) {
    notificacoes.push({
      tipo: 'saida',
      resultado: await enviarNotificacaoCarrada({ tipo: 'saida', pedido, carrada: carradaAnterior })
    });
  }

  if (carradaAtual?.codigo) {
    notificacoes.push({
      tipo: 'entrada',
      resultado: await enviarNotificacaoCarrada({ tipo: 'entrada', pedido, carrada: carradaAtual })
    });
  }

  return notificacoes;
}

function normalizarPedido(item) {
  const camposExpedicao = ['dataExpedicao', 'DATA_EXPEDICAO', 'data_expedicao', 'CAMPO01', 'campo01'];
  const campoExpedicao = camposExpedicao.find((campo) => Object.prototype.hasOwnProperty.call(item, campo)
    && item[campo] !== undefined);
  return {
    idMestre: item.idMestre ?? item.IDMESTRE ?? item.idmestre ?? null,
    numero: item.numero ?? item.NUMERO ?? null,
    data: item.data ?? item.DATA ?? null,
    dataExpedicao: campoExpedicao === undefined ? null : item[campoExpedicao],
    // null informado pelo bridge significa sem data; campo omitido significa desconhecido.
    dataExpedicaoDisponivel: item.dataExpedicaoDisponivel === false ? false : campoExpedicao !== undefined,
    total: Number(item.total ?? item.TOTAL ?? 0),
    totalPago: Number(item.totalPago ?? item.TOTAL_PAGO ?? 0),
    saldoRestante: Number(item.saldoRestante ?? item.SALDO_RESTANTE ?? 0),
    empresa: item.empresa ?? item.EMPRESA ?? -1,
    saida: item.saida ?? item.SAIDA ?? item.idMestre ?? item.IDMESTRE ?? item.idmestre ?? null,
    pdv: item.pdv ?? item.PDV ?? 0,
    obs: item.obs ?? item.OBS ?? '',
    situacao: item.situacao ?? item.SITUACAO ?? '',
    motivoCancelamento: item.motivoCancelamento ?? item.MOTIVOCANCELAMENTO ?? item.motivocancelamento ?? '',
    funcCancelamento: item.funcCancelamento ?? item.FUNCCANCELAMENTO ?? item.funccancelamento ?? null,
    dataCancelamento: item.dataCancelamento ?? item.DATACANCELAMENTO ?? item.datacancelamento ?? null,
    volumes: Number(item.volumes ?? item.VOLUMES ?? 0),
    carradaAtual: normalizarCarrada(item.carradaAtual ?? item.CARRADA_ATUAL ?? null),
    vendedor: {
      favorecido:
        item?.vendedor?.favorecido ??
        item?.VENDEDOR ??
        item?.vendedor ??
        null,
      nome:
        item?.vendedor?.nome ??
        item?.V_NOME ??
        item?.v_nome ??
        ''
    },
    cliente: {
      favorecido:
        item?.cliente?.favorecido ??
        item?.FAVORECIDO ??
        item?.favorecido ??
        null,
      nome:
        item?.cliente?.nome ??
        item?.F_NOME ??
        item?.f_nome ??
        '',
      cidade:
        item?.cliente?.cidade ??
        item?.F_CIDADE ??
        item?.f_cidade ??
        '',
      uf:
        item?.cliente?.uf ??
        item?.F_UF ??
        item?.f_uf ??
        '',
      telefonePrincipal:
        item?.cliente?.telefonePrincipal ??
        item?.F_TELEFONE_PRINCIPAL ??
        item?.f_telefone_principal ??
        item?.F_FONE1 ??
        item?.f_fone1 ??
        ''
    }
  };
}

function normalizarResumoPagamento(item, numeroPedidoOriginal) {
  return {
    numero: normalizarNumeroPedido(item?.numero ?? item?.NUMERO ?? numeroPedidoOriginal),
    totalPago: numeroSeguro(item?.totalPago ?? item?.TOTAL_PAGO ?? 0),
    saldoRestante: numeroSeguro(item?.saldoRestante ?? item?.SALDO_RESTANTE ?? 0),
    empresa: item?.empresa ?? item?.EMPRESA ?? -1,
    saida: item?.saida ?? item?.SAIDA ?? null,
    pdv: item?.pdv ?? item?.PDV ?? 0
  };
}

function chaveFinanceira(item) {
  const numero = normalizarNumeroPedido(item?.numero ?? item?.NUMERO);
  const campos = [item?.empresa ?? item?.EMPRESA, item?.saida ?? item?.SAIDA ?? item?.idMestre,
    item?.pdv ?? item?.PDV];
  if (!numero || campos.some(v => v == null || !/^-?\d+$/.test(String(v).trim()) || !Number.isSafeInteger(Number(v)))) return null;
  return JSON.stringify([numero, ...campos.map(Number)]);
}

function escolherResumoPagamento(resumos, pedidoBase) {
  const chave = chaveFinanceira(pedidoBase);
  if (!chave || !Array.isArray(resumos)) return null;
  const cliente = pedidoBase?.cliente?.favorecido;
  const exatos = resumos.filter(item => {
    if (chaveFinanceira(item) !== chave) return false;
    const clienteResumo = item?.cliente?.favorecido ?? item?.favorecido ?? item?.FAVORECIDO;
    return clienteResumo == null || cliente == null || String(clienteResumo).trim() === String(cliente).trim();
  });
  return exatos.length === 1 ? normalizarResumoPagamento(exatos[0], pedidoBase.numero) : null;
}

async function buscarResumosPagamentoPorNumero(numeroPedido) {
  try {
    const response = await legadoBridgeService.get('/api/pagamentos/pedidos/por-numero', {
      numero: numeroPedido
    });
    return Array.isArray(response?.dados) ? response.dados : [];
  } catch (error) {
    return [];
  }
}

async function enriquecerPedidosComPagamentos(pedidos, resumoFinanceiro = null) {
  const consultasPorNumero = new Map();
  const pedidosNormalizados = Array.isArray(pedidos) ? pedidos : [];

  return Promise.all(pedidosNormalizados.map(async pedido => {
    const numero = normalizarNumeroPedido(pedido?.numero);
    // Reutilize apenas a resposta da consulta, nunca o resumo selecionado de outro pedido.
    let resumo = pedidosNormalizados.length === 1
      ? escolherResumoPagamento([resumoFinanceiro], pedido) : null;
    if (!resumo && numero && chaveFinanceira(pedido)) {
      if (!consultasPorNumero.has(numero)) {
        consultasPorNumero.set(numero, buscarResumosPagamentoPorNumero(numero));
      }
      resumo = escolherResumoPagamento(await consultasPorNumero.get(numero), pedido);
    }
    return {
      ...pedido,
      totalPago: numeroSeguro(resumo?.totalPago, 0),
      saldoRestante: numeroSeguro(resumo?.saldoRestante,
        Math.max(numeroSeguro(pedido?.total, 0) - numeroSeguro(resumo?.totalPago, 0), 0)),
      resumoFinanceiroDisponivel: resumo !== null
    };
  }));
}

async function pesquisarPedidos(filtros = {}) {
  const response = await legadoBridgeService.get('/api/legado/pedidos', {
    numero: filtros.numero,
    cliente: filtros.cliente,
    data: filtros.data,
    comResumoFinanceiro: true
  });

  const dados = Array.isArray(response.data) ? response.data : [];
  const pedidos = dados.map(normalizarPedido);

  return enriquecerPedidosComPagamentos(pedidos, response.resumoFinanceiro);
}

async function buscarItensPedido(idMestre) {
  const response = await legadoBridgeService.get(
    `/api/legado/pedidos/${idMestre}/itens`
  );

  return normalizarItensPedido(idMestre, response.data || null);
}

async function abrirPedidoPorNumero(numero) {
  const response = await legadoBridgeService.get('/api/legado/pedidos/abrir', {
    numero: normalizarNumeroPedido(numero)
  });
  const bases = Array.isArray(response.data) ? response.data.map(normalizarPedido) : [];
  const [pedidos, detalhe] = await Promise.all([
    bases.length > 1
      ? Promise.all(bases.map(async base => (await enriquecerPedidosComPagamentos([base]))[0]))
      : enriquecerPedidosComPagamentos(bases, response.resumoFinanceiro),
    bases.length === 1 && response.itensPedido
      ? normalizarItensPedido(bases[0].idMestre, response.itensPedido, { incluirVersaoCopia:false }) : null
  ]);
  if (pedidos.length === 1 && !detalhe) throw new Error('Não foi possível confirmar o detalhe do pedido.');
  return { pedidos, detalhe };
}

// A abertura direta não precisa consultar o token de cópia: o modal de cópia
// reabre os itens e obtém a versão atual antes da confirmação.
async function normalizarItensPedido(idMestre, pedido, { incluirVersaoCopia=true } = {}) {
  if (!pedido) return null;
  const versaoCopia=incluirVersaoCopia&&process.env.PEDIDOS_V2_PROJECAO==='1'&&process.env.PEDIDOS_V2_COPIA_LEITURA==='1'
    ? await require('../../pedidos/pedidos-v2-leitura.service').consultarVersaoCopia(idMestre,pedido.itens) : undefined;
  if (pedido.origemPostgresV2 === true) return {
    versaoCopia, origemPostgresV2:true, versao:pedido.versao, carradaAtual:normalizarCarrada(pedido.carradaAtual),
    itens:pedido.itens, valorEmbutido:pedido.valorEmbutido, pedido:pedido.pedido
  };

  const resultado = {
    versaoCopia, carradaAtual: normalizarCarrada(pedido.carradaAtual),
    itens: Array.isArray(pedido.itens)
      ? pedido.itens.map((item) => ({
          saidaItem: item?.saidaItem ?? item?.SAIDAITEM ?? null,
          sequencia: item?.sequencia ?? item?.SEQUENCIA ?? null,
          item: item?.item ?? item?.ITEM ?? null,
          descricao: limparTexto(item?.descricao),
          quantidade: Number(item?.quantidade ?? 0),
          preco: Number(item?.preco ?? 0),
          subtotal: Number(item?.subtotal ?? 0)
        }))
      : []
  };
  // Comparação paralela: não troca a fonte enquanto houver diferenças.
  if (process.env.PEDIDOS_V2_AUDITORIA === '1') {
    try {
      const novo = await require('../../pedidos/pedidos-v2-leitura.service').consultarItensLegado(idMestre);
      const chave = itens => itens.map(i => JSON.stringify([Number(i.saidaItem),i.sequencia == null ? null : Number(i.sequencia),Number(i.item),limparTexto(i.descricao),Number(i.quantidade),Number(i.preco),Number(i.subtotal)])).sort().join('|');
      const igual = Boolean(novo && chave(novo.itens) === chave(resultado.itens));
      console.log('[pedidos-v2-comparacao]', igual ? 'igual' : 'divergente');
      if (igual && process.env.PEDIDOS_V2_LEITURA === '1') resultado.itens = novo.itens;
    } catch (_) { console.warn('[pedidos-v2-comparacao] falha'); }
  }
  resultado.valorEmbutido = await valorEmbutidoService.obterValorEmbutido(idMestre, resultado.itens);
  return resultado;
}

async function buscarDetalhePedido(idMestre) {
  const response = await legadoBridgeService.get(
    `/api/legado/pedidos/${idMestre}/detalhe`
  );

  const pedido = response.data || null;

  if (!pedido) {
    return null;
  }
  if (pedido.origemPostgresV2 === true) return {
    ...normalizarPedido(pedido), origemPostgresV2:true, versao:pedido.versao, totalLiquidado:pedido.totalLiquidado,
    itens:pedido.itens, valorEmbutido:pedido.valorEmbutido
  };

  const resultado = {
    ...(await enriquecerPedidosComPagamentos([normalizarPedido({
      ...pedido,
      carradaAtual: pedido?.carradaAtual || null
    })]))[0],
    itens: Array.isArray(pedido?.itens)
      ? pedido.itens.map((item) => ({
          saidaItem: item?.saidaItem ?? item?.SAIDAITEM ?? null,
          sequencia: item?.sequencia ?? item?.SEQUENCIA ?? null,
          item: item?.item ?? item?.ITEM ?? null,
          descricao: limparTexto(item?.descricao),
          quantidade: Number(item?.quantidade ?? 0),
          preco: Number(item?.preco ?? 0),
          subtotal: Number(item?.subtotal ?? item?.subtotalitem ?? 0)
        }))
      : []
  };
  resultado.valorEmbutido = await valorEmbutidoService.obterValorEmbutido(idMestre, resultado.itens);
  return resultado;
}

async function enviarPdfWhatsappPedido(idMestre) {
  const pedido = await buscarDetalhePedido(idMestre);

  if (!pedido) {
    throw new Error('Pedido não encontrado.');
  }

  const telefone = normalizarTelefonePedido(pedido);

  if (!telefone) {
    throw new Error('Telefone do cliente não encontrado no pedido.');
  }

  const pdfBuffer = pedidoPdfService.gerarPdfPedido(pedido);
  const documentoBase64 = pdfBuffer.toString('base64');
  const nomeArquivo = montarNomeArquivoPedido(pedido);
  const legenda = montarLegendaPdfPedido(pedido);

  const envio = await envioWhatsappService.enviarDocumentoPdf({
    telefone,
    documentoBase64,
    nomeArquivo,
    legenda
  });

  return {
    success: true,
    pedido: {
      idMestre: pedido.idMestre,
      numero: pedido.numero,
      cliente: pedido.cliente,
      total: pedido.total
    },
    telefone: envio.telefone,
    nomeArquivo,
    zapi: envio.zapi
  };
}

async function listarCarradasDisponiveis(idMestre) {
  const response = await legadoBridgeService.get(
    `/api/legado/pedidos/${idMestre}/carradas-disponiveis`
  );

  const data = response?.data || {};

  return {
    carradaAtual: normalizarCarrada(data.carradaAtual),
    carradas: Array.isArray(data.carradas)
      ? data.carradas.map(normalizarCarrada).filter(Boolean)
      : []
  };
}

async function alterarCarradaPedido(idMestre, codigoCarrada) {
  const writer=require('../carradas/carradas-escrita.service');
  if(writer.transferenciaHabilitada()){
    const antes=await buscarDetalhePedido(idMestre);
    if(!antes)throw new Error('Pedido não encontrado.');
    const r=await writer.alterarPorSaida(idMestre,codigoCarrada);
    const pedido={...antes,carradaAtual:r.carradaAtual,...(r.versao?{versao:r.versao}:{})};
    const notificacoes=r.alterada?await enviarNotificacoesAlteracaoCarrada({pedido,carradaAnterior:r.carradaAnterior,carradaAtual:r.carradaAtual}):[];
    if(r.alterada){
      const status=require('../carradas-progresso/carradas-status-resumo.service');
      for(const c of [r.carradaAnterior,r.carradaAtual].filter(Boolean)){
        try{await status.recalcularStatusCarrada(c.codigo);}
        catch(error){console.error('[carradas-status] falha após alteração',{codigo:c.codigo,erro:error.code||'ERRO'});}
      }
    }
    return {pedido,carradaAnterior:r.carradaAnterior,carradaAtual:r.carradaAtual,notificacoes,reutilizada:!r.alterada};
  }
  // Não procure outra fonte de escrita quando a transferência estiver desabilitada.
  throw Object.assign(new Error('Escrita V2 de carradas ainda não liberada. Nenhuma alteração realizada.'),{statusCode:409});
}

async function calcularESalvarVolumesPedido(idMestre, payload={}) {
  const pedido = await buscarDetalhePedido(idMestre);

  if (!pedido) {
    throw new Error('Pedido não encontrado.');
  }

  if (!Array.isArray(pedido.itens) || !pedido.itens.length) {
    throw new Error('O pedido não possui itens para calcular volumes.');
  }

  const calculo = await volumeService.calcular({
    itens: pedido.itens.map((item) => ({
      item: item.item,
      nome: item.descricao,
      quantidade: Number(item.quantidade || 0)
    }))
  });

  if (edicaoNativaHabilitada()) {
    exigirCamposNativos(payload,['versao']);
    if (!pedido.origemPostgresV2 || !payload.versao || payload.versao!==pedido.versao) throw new Error('Reabra o pedido antes de calcular volumes.');
    const r=await require('../../pedidos/pedidos-escrita.service').mutarComDetalhe(idMestre,'editar',{versao:payload.versao,volumes:calculo.total_volumes});
    return {idMestre:r.detalhe.idMestre,saida:r.detalhe.saida,numero:r.detalhe.numero,volumes:r.detalhe.volumes,totalVolumes:r.detalhe.volumes,versao:r.detalhe.versao,itens:calculo.itens};
  }
  if (payload.versao !== undefined) throw new Error('Gravação nativa ainda não habilitada. Nenhum dado gravado.');
  const response = await legadoBridgeService.put(
    `/api/legado/pedidos/${idMestre}/volumes`,
    { volumes: calculo.total_volumes }
  );

  const salvo = response?.data || {};
  const volumes = Number(salvo?.volumes ?? calculo.total_volumes ?? 0);

  return {
    idMestre: salvo?.idMestre ?? pedido.idMestre,
    saida: salvo?.saida ?? pedido.saida,
    numero: salvo?.numero ?? pedido.numero,
    volumes,
    totalVolumes: volumes,
    itens: calculo.itens
  };
}


// O PostgreSQL possui lançamentos de crédito vinculados ao pedido. É obrigatório
// bloqueá-los antes de tentar qualquer gravação no Firebird; falha na consulta
// também impede a alteração (fail closed).
async function verificarLancamentosCreditoPedido(pedido) {
  const pool = require('../../../../db/connection');
  const existe = await pool.query("SELECT to_regclass('cliente_credito_lancamentos') AS tabela");
  if (!existe.rows[0]?.tabela) return;
  const resposta = await pool.query(`
    SELECT id FROM cliente_credito_lancamentos
    WHERE (origem_empresa = $1 AND origem_saida = $2 AND origem_pdv = $3)
       OR (origem_saida IS NULL AND favorecido = $4 AND numero_pedido = $5)
    LIMIT 1
  `, [pedido.empresa, pedido.saida ?? pedido.idMestre, pedido.pdv,
      pedido.cliente?.favorecido, String(pedido.numero || '')]);
  if (resposta.rows.length) {
    throw new Error('Troca bloqueada: há lançamentos de crédito do cliente vinculados a este pedido.');
  }
}

async function alterarClientePedido(idMestre, payload = {}) {
  if (mutacoesNativasHabilitadas()) {
    exigirCamposNativos(payload,['versao','novoFavorecido','favorecidoAtual']);
    return (await require('../../pedidos/pedidos-escrita.service').mutarComDetalhe(idMestre,'trocar_cliente',payload)).detalhe;
  }
  if (payload.versao !== undefined) throw new Error('Troca de cliente nativa ainda não habilitada. Nenhum dado gravado.');
  const pedido = await buscarDetalhePedido(idMestre);
  if (!pedido) throw new Error('Pedido não encontrado.');
  const favorecidoAtual = Number(pedido.cliente?.favorecido);
  if (!Number.isInteger(favorecidoAtual) || favorecidoAtual <= 0) {
    throw new Error('Não foi possível identificar o cliente atual do pedido.');
  }
  if (Number(payload.favorecidoAtual) !== favorecidoAtual) {
    throw new Error('O pedido foi atualizado. Recarregue-o antes de trocar o cliente.');
  }
  await verificarLancamentosCreditoPedido(pedido);

  const response = await legadoBridgeService.put(
    `/api/legado/pedidos/${idMestre}/cliente`,
    { novoFavorecido: payload?.novoFavorecido, favorecidoAtual }
  );
  return normalizarPedido(response?.data || {});
}

// Conferência adicional para os consumidores antigos de valor embutido.
function itensIguaisParaRateio(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const chaves = itens => itens.map(i => JSON.stringify([
    Number(i.item ?? i.ITEM), Number(i.quantidade ?? i.QUANTIDADE),
    Number(i.preco ?? i.PRECO)
  ])).sort();
  return JSON.stringify(chaves(a)) === JSON.stringify(chaves(b));
}

function mutacoesNativasHabilitadas(){
  return ['PEDIDOS_V2_ESCRITA','PEDIDOS_V2_PROJECAO','PEDIDOS_V2_MUTACOES'].every(k=>process.env[k]==='1');
}
function exigirCamposNativos(payload,campos){
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(k=>!campos.includes(k))) {
    throw Object.assign(new Error('Campos não suportados nesta etapa.'),{pedidoNaoGravado:true,status:400});
  }
}
// Liberação da edição e do cálculo de volumes independente das demais operações.
function edicaoNativaHabilitada(){
  return mutacoesNativasHabilitadas() ||
    (process.env.PEDIDOS_V2_EDICAO_POSTGRES==='1' && process.env.PEDIDOS_V2_PROJECAO==='1');
}
function recusarRateioNativo(mensagem) {
  throw Object.assign(new Error(mensagem), { pedidoNaoGravado:true, status:409 });
}
async function conferirRateioNativo(idMestre, payload, esperados) {
  if (!payload.valorEmbutido || !Array.isArray(esperados) || !esperados.length ||
      typeof payload.versao !== 'string' || !payload.versao) {
    recusarRateioNativo('Gere uma nova prévia do valor embutido antes de confirmar.');
  }
  const atual = await buscarDetalhePedido(idMestre);
  if (!atual || atual.origemPostgresV2 !== true || atual.versao !== payload.versao ||
      atual.valorEmbutido || atual.avisoValorEmbutido) {
    recusarRateioNativo('O pedido ou o valor embutido mudou. Gere uma nova prévia.');
  }
  const identidade = itens => Array.isArray(itens) && itens.length === esperados.length &&
    itens.every(i => i && typeof i === 'object' && Number.isSafeInteger(Number(i.saidaItem)) && Number(i.saidaItem) > 0) &&
    new Set(itens.map(i => Number(i.saidaItem))).size === itens.length;
  const chave = itens => itens.map(i => JSON.stringify([
    Number(i.saidaItem), Number(i.item), String(i.descricao || '').trim(),
    Number(i.quantidade), Number(i.preco)
  ])).join('|');
  if (!identidade(esperados) || !identidade(atual.itens) || !identidade(payload.itens) ||
      chave(esperados) !== chave(atual.itens) ||
      payload.itens.some((i,k) => Number(i.saidaItem) !== Number(esperados[k].saidaItem) ||
        Number(i.item) !== Number(esperados[k].item) || Number(i.quantidade) !== Number(esperados[k].quantidade))) {
    recusarRateioNativo('Os itens do pedido mudaram. Gere uma nova prévia.');
  }
  // O escritor confere novamente a mesma versão e as dependências sob lock,
  // e grava itens, cabeçalho e valor embutido numa única transação PostgreSQL.
}
async function atualizarPedido(idMestre, payload = {}, opcoes = {}) {
  const rateioEmLote = Object.hasOwn(opcoes, 'itensEsperados');
  // O lote aguarda a liberação global; a edição individual já liberada
  // continua independente pela flag PEDIDOS_V2_EDICAO_POSTGRES.
  if (rateioEmLote && !mutacoesNativasHabilitadas()) {
    recusarRateioNativo('Rateio em lote no PostgreSQL ainda não habilitado. Nenhum pedido gravado.');
  }
  if (edicaoNativaHabilitada()) {
    exigirCamposNativos(payload,['versao','obs','volumes','itens','data','vendedor','carrada_codigo','valorEmbutido']);
    if (rateioEmLote) await conferirRateioNativo(idMestre, payload, opcoes.itensEsperados);
    return (await require('../../pedidos/pedidos-escrita.service').mutarComDetalhe(idMestre,'editar',payload)).detalhe;
  }
  if (payload.versao !== undefined) throw new Error('Edição nativa ainda não habilitada. Nenhum dado gravado.');
  const possuiValorEmbutido = Object.prototype.hasOwnProperty.call(payload, 'valorEmbutido');
  const estadoAtual = possuiValorEmbutido
    ? await legadoBridgeService.get(`/api/legado/pedidos/${idMestre}/itens`) : null;
  if (possuiValorEmbutido && !Array.isArray(estadoAtual?.data?.itens)) {
    throw new Error('Não foi possível conferir os itens atuais. Reabra o pedido antes de salvar.');
  }
  const valorPreservado = await valorEmbutidoService.obterValorEmbutido(idMestre, estadoAtual?.data?.itens);
  if (opcoes.itensEsperados && (!possuiValorEmbutido || valorPreservado ||
      !itensIguaisParaRateio(opcoes.itensEsperados, estadoAtual?.data?.itens))) {
    const erro = new Error('Os itens ou o valor embutido do pedido mudaram. Gere nova prévia.');
    erro.pedidoNaoGravado = true;
    throw erro;
  }
  if (!possuiValorEmbutido) valorEmbutidoService.conferirPreservacao(valorPreservado, payload.itens);
  const operacao = possuiValorEmbutido && (payload.valorEmbutido !== null || valorPreservado !== null)
    ? await valorEmbutidoService.prepararOperacao({ pedidoId: idMestre, valorEmbutido: payload.valorEmbutido,
      itens: payload.itens, valorEmbutidoAnterior: valorPreservado, itensAnteriores: estadoAtual.data.itens })
    : null;
  const payloadLegado = { ...payload };
  delete payloadLegado.valorEmbutido;

  let response;
  try {
    response = await legadoBridgeService.put(`/api/legado/pedidos/${idMestre}`, payloadLegado);
    if (operacao && !response?.data) throw new Error('O bridge não retornou o pedido salvo.');
    if (opcoes.itensEsperados && !itensIguaisParaRateio(payload.itens, response?.data?.itens)) {
      throw new Error('Os itens gravados não puderam ser confirmados pelo bridge.');
    }
  } catch (error) {
    if (!operacao) throw error;
    await valorEmbutidoService.marcarIncerto(operacao);
    return valorEmbutidoService.resultadoIncerto(operacao);
  }

  const pedido = response?.data || null;

  if (!pedido) {
    return null;
  }

  const resultadoValor = operacao
    ? await valorEmbutidoService.concluirOperacao(operacao, { ...pedido, idMestre })
    : { valorEmbutido: valorPreservado };

  return {
    ...normalizarPedido({
      ...pedido,
      carradaAtual: pedido?.carradaAtual || null
    }),
    itens: Array.isArray(pedido?.itens)
      ? pedido.itens.map((item) => ({
          saidaItem: item?.saidaItem ?? item?.SAIDAITEM ?? null,
          sequencia: item?.sequencia ?? item?.SEQUENCIA ?? null,
          item: item?.item ?? item?.ITEM ?? null,
          descricao: limparTexto(item?.descricao),
          quantidade: Number(item?.quantidade ?? 0),
          preco: Number(item?.preco ?? 0),
          subtotal: Number(item?.subtotal ?? item?.subtotalitem ?? 0)
        }))
      : [],
    ...resultadoValor
  };
}


// Liberação isolada do cancelamento e da cópia, mantendo os demais
// escritores (inserção geral, troca de cliente, partição etc.) sob suas flags.
function operacoesPedidoHabilitadas(){
  return mutacoesNativasHabilitadas() ||
    (process.env.PEDIDOS_V2_OPERACOES_POSTGRES==='1' && process.env.PEDIDOS_V2_PROJECAO==='1');
}
async function cancelarPedido(idMestre, payload = {}) {
  if (operacoesPedidoHabilitadas()) {
    exigirCamposNativos(payload,['versao','motivo']);
    return (await require('../../pedidos/pedidos-escrita.service').mutarComDetalhe(idMestre,'cancelar',payload)).detalhe;
  }
  if (process.env.PEDIDOS_V2_OPERACOES_POSTGRES==='1' || payload.versao !== undefined) throw new Error('Cancelamento nativo ainda não habilitado. Nenhum dado gravado.');
  const response = await legadoBridgeService.post(
    `/api/legado/pedidos/${idMestre}/cancelar`,
    { motivo: limparTexto(payload?.motivo) }
  );

  const pedido = normalizarPedido(response?.data || {});
  const [pedidoEnriquecido] = await enriquecerPedidosComPagamentos([pedido]);
  return pedidoEnriquecido || pedido;
}

async function copiarPedido(idMestre, payload = {}) {
  if (operacoesPedidoHabilitadas()) {
    if(process.env.PEDIDOS_V2_OPERACOES_POSTGRES==='1' && process.env.PEDIDOS_V2_COPIA_LEITURA!=='1') throw new Error('Leitura nativa de origem da cópia não habilitada. Nenhum dado gravado.');
    exigirCamposNativos(payload,['versao','codigoCarrada','requisicaoId']);
    if(typeof payload.requisicaoId!=='string'||!payload.requisicaoId)throw new Error('Identificador de requisição obrigatório. Atualize a tela.');
    const r=await require('../../pedidos/pedidos-escrita.service').mutarComDetalhe(idMestre,'copiar',{versao:payload.versao,carrada_codigo:payload.codigoCarrada,requisicaoId:payload.requisicaoId});
    return {pedidoNovo:r.detalhe,carradaDestino:r.detalhe.carradaAtual,precosAtualizados:r.precosAtualizados,itensSemPrecoAtual:r.itensSemPrecoAtual,reutilizada:r.reutilizada===true};
  }
  if (process.env.PEDIDOS_V2_OPERACOES_POSTGRES==='1' || payload.versao !== undefined) throw new Error('Cópia nativa ainda não habilitada. Nenhum dado gravado.');
  // O cadastro do Render é a mesma fonte de preço usada no botão
  // "Atualizar preços" da tela de edição de pedidos.
  const pedidoOrigem = await buscarItensPedido(idMestre);
  const codigos = [...new Set(
    (pedidoOrigem?.itens || [])
      .map((item) => Number(item?.item))
      .filter((codigo) => Number.isSafeInteger(codigo) && codigo > 0)
  )];

  let precosAtuais = [];
  if (codigos.length) {
    const { rows } = await pool.query(
      `SELECT item_legado, preco
       FROM produtos
       WHERE ativo = TRUE AND item_legado = ANY($1::bigint[])`,
      [codigos]
    );

    precosAtuais = rows
      .filter((produto) => produto.preco !== null && produto.preco !== undefined
        && Number.isFinite(Number(produto.preco)) && Number(produto.preco) >= 0)
      .map((produto) => ({
        item: Number(produto.item_legado),
        preco: Number(produto.preco)
      }));
  }

  // Ignora eventuais preços enviados pelo navegador: preços devem vir do banco.
  const response = await legadoBridgeService.post(
    `/api/legado/pedidos/${idMestre}/copiar`,
    { codigoCarrada: payload?.codigoCarrada, precosAtuais }
  );

  const data = response?.data || {};
  const pedidoNovo = normalizarPedidoComItensParticao(data.pedidoNovo);

  if (!pedidoNovo) {
    throw new Error('A API local não retornou o novo pedido copiado.');
  }

  return {
    ...data,
    pedidoNovo: {
      ...pedidoNovo,
      totalPago: 0,
      saldoRestante: Number(pedidoNovo.total || 0),
      volumes: 0
    },
    carradaDestino: normalizarCarrada(data.carradaDestino)
  };
}


function normalizarPedidoComItensParticao(pedido) {
  if (!pedido) return null;

  return {
    ...normalizarPedido({
      ...pedido,
      carradaAtual: pedido?.carradaAtual || null
    }),
    itens: Array.isArray(pedido?.itens)
      ? pedido.itens.map((item) => ({
          saidaItem: item?.saidaItem ?? item?.SAIDAITEM ?? null,
          sequencia: item?.sequencia ?? item?.SEQUENCIA ?? null,
          item: item?.item ?? item?.ITEM ?? null,
          descricao: limparTexto(item?.descricao),
          quantidade: Number(item?.quantidade ?? 0),
          preco: Number(item?.preco ?? 0),
          subtotal: Number(item?.subtotal ?? item?.subtotalitem ?? 0)
        }))
      : []
  };
}

async function particionarPedido(idMestre, payload = {}) {
  if(mutacoesNativasHabilitadas()&&process.env.PEDIDOS_V2_PARTICAO_SEM_PAGAMENTO==='1'){
    exigirCamposNativos(payload,['versao','codigoCarrada','itens','requisicaoId']);
    return require('../../pedidos/pedidos-escrita.service').particionar(idMestre,payload);
  }
  if(payload.versao!==undefined)throw new Error('Divisão ainda não liberada. Nenhum pedido gravado.');
  const valorEmbutido = await valorEmbutidoService.obterValorEmbutido(idMestre);
  if (valorEmbutido) {
    throw new Error('Retire o valor embutido na edição antes de dividir o pedido. Isso preserva a possibilidade de desfazer o acréscimo.');
  }
  const response = await legadoBridgeService.post(
    `/api/legado/pedidos/${idMestre}/particionar`,
    payload
  );

  const data = response?.data || {};
  let sincronizacaoPrestacoes = null;
  let avisoSincronizacaoPrestacoes = null;

  try {
    sincronizacaoPrestacoes = await prestacaoContasService.sincronizarParticaoPagamentosPedido({
      pagamentos: data.pagamentos || {},
      pedidoOriginal: data.pedidoOriginal || {},
      pedidoNovo: data.pedidoNovo || {}
    });
  } catch (error) {
    avisoSincronizacaoPrestacoes = `A divisão foi concluída, mas os vínculos com prestações precisam ser conferidos: ${error.message}`;
    console.error(avisoSincronizacaoPrestacoes);
  }

  let sincronizacaoBaixaCredito = null;
  let avisoSincronizacaoBaixaCredito = null;

  try {
    sincronizacaoBaixaCredito = await clientesCreditosService.sincronizarParticaoBaixaCredito({
      pagamentos: data.pagamentos || {},
      pedidoOriginal: data.pedidoOriginal || {},
      pedidoNovo: data.pedidoNovo || {}
    });
  } catch (error) {
    avisoSincronizacaoBaixaCredito = `A divisão foi concluída, mas a baixa para crédito precisa ser conferida: ${error.message}`;
    console.error(avisoSincronizacaoBaixaCredito);
  }

  const originalBase = normalizarPedidoComItensParticao(data.pedidoOriginal);
  const novoBase = normalizarPedidoComItensParticao(data.pedidoNovo);
  const enriquecidos = await enriquecerPedidosComPagamentos(
    [originalBase, novoBase].filter(Boolean)
  );
  const porSaida = new Map(
    enriquecidos.map((pedido) => [String(pedido?.saida ?? pedido?.idMestre ?? ''), pedido])
  );

  return {
    ...data,
    sincronizacaoPrestacoes,
    avisoSincronizacaoPrestacoes,
    sincronizacaoBaixaCredito,
    avisoSincronizacaoBaixaCredito,
    pedidoOriginal: originalBase
      ? {
          ...originalBase,
          ...(porSaida.get(String(originalBase.saida ?? originalBase.idMestre ?? '')) || {})
        }
      : null,
    pedidoNovo: novoBase
      ? {
          ...novoBase,
          ...(porSaida.get(String(novoBase.saida ?? novoBase.idMestre ?? '')) || {})
        }
      : null
  };
}

module.exports = {
  pesquisarPedidos,
  abrirPedidoPorNumero,
  buscarItensPedido,
  buscarDetalhePedido,
  listarCarradasDisponiveis,
  alterarCarradaPedido,
  calcularESalvarVolumesPedido,
  atualizarPedido,
  alterarClientePedido,
  cancelarPedido,
  copiarPedido,
  particionarPedido,
  enviarPdfWhatsappPedido
};
