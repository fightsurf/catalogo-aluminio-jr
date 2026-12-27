const sharp = require('sharp');
const zapiService = require('../../integracoes/zapi.service');
const clientesCreditosService = require('../clientes-creditos/clientes-creditos.service');
const legadoBridgeService = require('../legadoBridge.service');

function numeroSeguro(valor) {
  const numero = Number(valor);
  return Number.isFinite(numero) ? numero : 0;
}

// Valores financeiros ausentes nunca equivalem a zero. O contrato mantém
// a diferença entre saldo conhecido e uma consulta que exige revisão.
function valorFinanceiro(valor) {
  if (typeof valor !== 'number' &&
      (typeof valor !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(valor.trim()))) return null;
  const numero = Number(valor);
  const centavos = Math.round(numero * 100);
  return Number.isFinite(numero) && Number.isSafeInteger(centavos) ? centavos / 100 : null;
}

function primeiroCampo(item, campos) {
  const campo = campos.find(nome => Object.prototype.hasOwnProperty.call(item, nome)
    && item[nome] !== undefined);
  return campo === undefined ? undefined : item[campo];
}

function textoSeguro(valor) {
  if (valor === undefined || valor === null) {
    return '';
  }

  return String(valor).trim();
}

function normalizarPedido(item) {
  const camposExpedicao = ['dataExpedicao', 'DATA_EXPEDICAO', 'data_expedicao', 'CAMPO01', 'campo01'];
  const campoExpedicao = camposExpedicao.find((campo) => Object.prototype.hasOwnProperty.call(item, campo)
    && item[campo] !== undefined);
  const situacao = textoSeguro(item.situacao ?? item.SITUACAO ?? item.statusPedido ?? item.STATUS_PEDIDO).toUpperCase();
  const cancelado = ['C', 'CANCELADO', 'CANCELADA'].includes(situacao) ||
    item.cancelado === true || item.CANCELADO === true;
  const total = valorFinanceiro(primeiroCampo(item, ['total', 'TOTAL']));
  const totalPago = valorFinanceiro(primeiroCampo(item, ['totalPago', 'total_pago', 'TOTAL_PAGO']));
  const saldoInformado = valorFinanceiro(primeiroCampo(item, ['saldoRestante', 'saldo_restante', 'SALDO_RESTANTE']));
  const saldoConfirmado = item.saldoConfirmado !== false && item.resumoFinanceiroDisponivel !== false
    && item.baixaCreditoEmRevisao !== true && total !== null && totalPago !== null && saldoInformado !== null;
  const saldoRestante = saldoConfirmado ? saldoInformado : null;
  const metadadosFinanceiros = Object.fromEntries([
    'baixaCreditoId', 'baixadoParaCredito', 'baixaCreditoEmRevisao', 'motivoRevisaoBaixa',
    'valorBaixadoParaCredito', 'saldoRestanteReal', 'statusFinanceiro', 'statusFinanceiroLabel', 'motivoRevisaoFinanceiro'
  ].filter(campo => Object.prototype.hasOwnProperty.call(item, campo)).map(campo => [campo, item[campo]]));

  return {
    idMestre: item.idMestre ?? item.IDMESTRE ?? item.idmestre ?? item.saida ?? item.SAIDA ?? null,
    empresa: item.empresa ?? item.EMPRESA ?? -1,
    saida: item.saida ?? item.SAIDA ?? null,
    pdv: item.pdv ?? item.PDV ?? 0,
    numero: item.numero ?? item.NUMERO ?? null,
    situacao,
    cancelado,
    data: item.data ?? item.DATA ?? null,
    dataExpedicao: campoExpedicao === undefined ? null : item[campoExpedicao],
    dataExpedicaoDisponivel: item.dataExpedicaoDisponivel === false ? false : campoExpedicao !== undefined,
    total,
    totalPago,
    saldoRestante,
    ...metadadosFinanceiros,
    saldoConfirmado,
    resumoFinanceiroDisponivel: saldoConfirmado,
    favorecido: item.favorecido ?? item.FAVORECIDO ?? null,
    clienteNome: textoSeguro(item.clienteNome ?? item.cliente_nome ?? item.CLIENTE_NOME),
    clienteTelefone1: textoSeguro(item.clienteTelefone1 ?? item.cliente_telefone1 ?? item.CLIENTE_TELEFONE1),
    clienteTelefonePrincipal: textoSeguro(item.clienteTelefonePrincipal ?? item.cliente_telefone_principal ?? item.CLIENTE_TELEFONE_PRINCIPAL),
    carradaCodigo: item.carradaCodigo ?? item.carrada_codigo ?? item.CARRADA_CODIGO ?? null,
    carradaData: item.carradaData ?? item.carrada_data ?? item.CARRADA_DATA ?? null,
    carradaDescricao: textoSeguro(item.carradaDescricao ?? item.carrada_descricao ?? item.CARRADA_DESCRICAO),
    VendedorNome:
      item.VendedorNome ??
      item.VENDEDORNOME ??
      item.vendedornome ??
      ''
  };
}

function normalizarCliente(item, favorecido) {
  return {
    favorecido:
      item?.favorecido ??
      item?.FAVORECIDO ??
      Number(favorecido),
    nome:
      item?.nome ??
      item?.NOME ??
      ''
  };
}

async function listarPedidosPorCliente(favorecido) {
  // Solicita o histórico completo, inclusive os pedidos cancelados.
  // A bridge local precisa respeitar este parâmetro na consulta ao Firebird.
  // Usa o mesmo gateway do restante do legado, incluindo a chave de autenticação.
  const payload = await legadoBridgeService.get(
    `/api/pedidos-cliente/${encodeURIComponent(favorecido)}`, { incluirCancelados: 1 }
  );

  const dadosOriginais = Array.isArray(payload?.dados) ? payload.dados : [];
  const clienteOriginal = payload?.cliente || null;

  const pedidosNormalizados = dadosOriginais.map(normalizarPedido);
  const pedidosComBaixaCredito = await clientesCreditosService.aplicarBaixasEmPedidos(pedidosNormalizados);

  return {
    cliente: normalizarCliente(clienteOriginal, favorecido),
    dados: pedidosComBaixaCredito,
    // Preserva sinais de corte da origem; a consulta MCP nunca deve escondê-los.
    consultaIncompleta: payload?.hasMore === true || payload?.temMais === true
      || payload?.tem_mais === true || payload?.truncated === true
      || Number(payload?.totalRegistros ?? payload?.total_registros ?? payload?.paginacao?.total ?? 0) > dadosOriginais.length,
    totalOrigem: payload?.totalRegistros ?? payload?.total_registros ?? payload?.paginacao?.total ?? null
  };
}


async function buscarPerfilCompras(favorecido) {
  const response = await legadoBridgeService.get(
    `/api/pedidos-cliente/${encodeURIComponent(favorecido)}/perfil-compras`
  );

  return response?.dados || null;
}


function escaparXml(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatarMoedaImagem(valor) {
  return numeroSeguro(valor).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  });
}

function formatarDataImagem(valor) {
  if (!valor) return '-';

  const texto = String(valor);
  const iso = texto.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;

  const data = new Date(valor);
  if (Number.isNaN(data.getTime())) return texto;
  return data.toLocaleDateString('pt-BR');
}

function montarSvgResumo({ clienteNome, pedidos }) {
  const largura = 1200;
  const margem = 56;
  const topoTabela = 390;
  const alturaLinha = 58;
  const altura = topoTabela + 72 + (pedidos.length * alturaLinha) + 76;

  const totais = pedidos.reduce((acc, pedido) => {
    acc.total += pedido.total;
    acc.pago += pedido.totalPago;
    acc.restante += pedido.saldoRestante;
    return acc;
  }, { total: 0, pago: 0, restante: 0 });

  const colunas = {
    pedido: margem + 18,
    data: 300,
    total: 510,
    pago: 760,
    restante: 970
  };

  const linhas = pedidos.map((pedido, index) => {
    const y = topoTabela + 74 + (index * alturaLinha);
    const bg = index % 2 === 0 ? '#ffffff' : '#f8fafc';
    const saldoCor = pedido.saldoRestante < 0 ? '#047857' : pedido.saldoRestante > 0 ? '#b45309' : '#374151';

    return `
      <rect x="${margem}" y="${y}" width="${largura - (margem * 2)}" height="${alturaLinha}" fill="${bg}" />
      <text x="${colunas.pedido}" y="${y + 36}" class="linha forte">${escaparXml(pedido.numero)}</text>
      <text x="${colunas.data}" y="${y + 36}" class="linha">${escaparXml(formatarDataImagem(pedido.data))}</text>
      <text x="${colunas.total}" y="${y + 36}" class="linha forte">${escaparXml(formatarMoedaImagem(pedido.total))}</text>
      <text x="${colunas.pago}" y="${y + 36}" class="linha forte">${escaparXml(formatarMoedaImagem(pedido.totalPago))}</text>
      <text x="${colunas.restante}" y="${y + 36}" class="linha forte" style="fill:${saldoCor}">${escaparXml(formatarMoedaImagem(pedido.saldoRestante))}</text>
    `;
  }).join('');

  const cards = [
    { x: margem, label: 'SOMATÓRIO DOS PEDIDOS', valor: totais.total, cor: '#111827' },
    { x: 420, label: 'TOTAL PAGO', valor: totais.pago, cor: '#111827' },
    { x: 784, label: 'TOTAL RESTANTE', valor: totais.restante, cor: totais.restante < 0 ? '#047857' : totais.restante > 0 ? '#b45309' : '#374151' }
  ].map((card) => `
    <rect x="${card.x}" y="205" width="340" height="132" rx="18" fill="#f8fafc" stroke="#dbe3ee" stroke-width="2" />
    <text x="${card.x + 22}" y="244" class="card-label">${card.label}</text>
    <text x="${card.x + 22}" y="298" class="card-valor" fill="${card.cor}">${escaparXml(formatarMoedaImagem(card.valor))}</text>
  `).join('');

  return `
  <svg xmlns="http://www.w3.org/2000/svg" width="${largura}" height="${altura}" viewBox="0 0 ${largura} ${altura}">
    <rect width="100%" height="100%" fill="#ffffff" />
    <style>
      text { font-family: Arial, Helvetica, sans-serif; }
      .marca { font-size: 25px; font-weight: 800; fill: #2563eb; letter-spacing: .5px; }
      .titulo { font-size: 36px; font-weight: 800; fill: #111827; }
      .cliente { font-size: 23px; font-weight: 700; fill: #374151; }
      .card-label { font-size: 16px; font-weight: 800; fill: #64748b; }
      .card-valor { font-size: 29px; font-weight: 800; }
      .cabecalho { font-size: 17px; font-weight: 800; fill: #374151; }
      .linha { font-size: 18px; fill: #374151; }
      .forte { font-weight: 700; }
      .rodape { font-size: 15px; fill: #64748b; }
    </style>

    <text x="${margem}" y="68" class="marca">ALUMÍNIO JR</text>
    <text x="${margem}" y="122" class="titulo">Resumo dos pedidos selecionados</text>
    <text x="${margem}" y="164" class="cliente">Cliente: ${escaparXml(clienteNome || 'Cliente')}</text>

    ${cards}

    <rect x="${margem}" y="${topoTabela}" width="${largura - (margem * 2)}" height="72" rx="12" fill="#f1f5f9" />
    <text x="${colunas.pedido}" y="${topoTabela + 44}" class="cabecalho">PEDIDO</text>
    <text x="${colunas.data}" y="${topoTabela + 44}" class="cabecalho">DATA</text>
    <text x="${colunas.total}" y="${topoTabela + 44}" class="cabecalho">TOTAL</text>
    <text x="${colunas.pago}" y="${topoTabela + 44}" class="cabecalho">PAGO</text>
    <text x="${colunas.restante}" y="${topoTabela + 44}" class="cabecalho">RESTANTE</text>

    ${linhas}

    <line x1="${margem}" y1="${altura - 48}" x2="${largura - margem}" y2="${altura - 48}" stroke="#e5e7eb" stroke-width="2" />
    <text x="${margem}" y="${altura - 20}" class="rodape">Resumo gerado pelo sistema Alumínio JR</text>
  </svg>`;
}

async function enviarResumoImagemWhatsapp(payload = {}, favorecido) {
  const telefone = zapiService.normalizarTelefone(payload.telefone);
  const clienteNome = textoSeguro(payload.clienteNome) || 'Cliente';
  const pedidos = await require('./resumo-imagem-financeiro.service').conferir(favorecido, payload.pedidos);

  if (!telefone) {
    throw new Error('Telefone do cliente não encontrado.');
  }

  if (telefone.length < 10) {
    throw new Error('Telefone do cliente inválido para envio pelo WhatsApp.');
  }

  const svg = montarSvgResumo({ clienteNome, pedidos });
  const buffer = await sharp(Buffer.from(svg))
    .jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
    .toBuffer();

  const imagem = `data:image/jpeg;base64,${buffer.toString('base64')}`;
  const legenda = `Resumo dos pedidos selecionados - ${clienteNome}`;
  const envio = await zapiService.enviarImagem({ telefone, imagem, legenda });

  return {
    telefone: envio.telefone || telefone,
    quantidadePedidos: pedidos.length,
    legenda,
    zapi: envio.zapi || envio
  };
}

module.exports = {
  listarPedidosPorCliente,
  buscarPerfilCompras,
  enviarResumoImagemWhatsapp
};
