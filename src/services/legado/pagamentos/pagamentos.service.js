const clientesCreditosService = require('../clientes-creditos/clientes-creditos.service');
const prestacaoContasService = require('../../prestacao_contas/prestacao_contas.service');

async function request(path, options = {}) {
  const method = options.method || 'GET';
  const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
  const local = await require('../postgres-leitura/dispatcher').dispatch(method, path, { body });
  if (local !== undefined) return local;
  throw Object.assign(new Error('Operação ainda não implementada no PostgreSQL.'), {
    status: 501, statusCode: 501, code: 'POSTGRES_OPERACAO_NAO_IMPLEMENTADA'
  });
}

function criarErro(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function separarPayloadPrestacao(payload = {}) {
  const {
    prestacaoId,
    prestacao_id,
    adicionarPrestacao,
    adicionar_prestacao,
    ...payloadLegado
  } = payload || {};

  const valorId = prestacaoId ?? prestacao_id;
  let idPrestacao = null;

  if (valorId !== undefined && valorId !== null && String(valorId).trim() !== '') {
    const numero = Number(valorId);
    if (!Number.isInteger(numero) || numero <= 0) {
      throw criarErro('Selecione uma prestação de fornecedor válida.');
    }
    idPrestacao = numero;
  }

  const deveAdicionar = adicionarPrestacao === true
    || adicionar_prestacao === true
    || String(adicionarPrestacao || adicionar_prestacao || '').toLowerCase() === 'true'
    || idPrestacao !== null;

  if (deveAdicionar && idPrestacao === null) {
    throw criarErro('Selecione a prestação aberta que receberá este pagamento.');
  }

  return { payloadLegado, prestacaoId: idPrestacao };
}

function localizarPagamento(detalhe, codigo) {
  const pagamentos = Array.isArray(detalhe?.pagamentos) ? detalhe.pagamentos : [];
  return pagamentos.find((pagamento) => Number(pagamento.codigo) === Number(codigo)) || null;
}

function obterDataPrestacao(pagamento) {
  if (!pagamento) return null;
  return pagamento.condicao === 'C' ? pagamento.dataVencimento : pagamento.dataPgto;
}

function montarObservacaoPrestacao(detalhe, pagamento) {
  const numeroPedido = String(detalhe?.pedido?.numero || '').trim() || '-';
  const nomeCliente = String(detalhe?.pedido?.cliente?.nome || '').trim() || 'Cliente não identificado';
  const observacaoOriginal = String(pagamento?.observacao || '').trim();
  const partes = [`Pagamento do pedido ${numeroPedido} - ${nomeCliente}`];

  if (observacaoOriginal) {
    partes.push(observacaoOriginal);
  }

  return partes.join(' | ').slice(0, 500);
}

function montarDadosVinculo(prestacaoId, codigo, detalhe, pagamento) {
  if (!pagamento) {
    throw criarErro('O pagamento foi gravado no pedido, mas não foi localizado para vinculá-lo à prestação.', 500);
  }

  const dataPagamento = obterDataPrestacao(pagamento);
  if (!dataPagamento) {
    throw criarErro('O pagamento não possui uma data válida para lançamento na prestação.', 400);
  }

  return {
    prestacaoId,
    codigoPagamento: Number(codigo),
    empresa: detalhe?.pedido?.empresa ?? pagamento.empresa ?? -1,
    saida: detalhe?.pedido?.saida ?? pagamento.saida,
    pdv: detalhe?.pedido?.pdv ?? pagamento.pdv ?? 0,
    data: dataPagamento,
    valor: Number(pagamento.valor || 0),
    observacao: montarObservacaoPrestacao(detalhe, pagamento)
  };
}

function montarPayloadLegadoDoPagamento(pagamento, fallback = {}) {
  if (!pagamento) return null;

  return {
    empresa: pagamento.empresa ?? fallback.empresa ?? -1,
    saida: pagamento.saida ?? fallback.saida,
    pdv: pagamento.pdv ?? fallback.pdv ?? 0,
    condicao: pagamento.condicao,
    valor: pagamento.valor,
    dataVencimento: pagamento.dataVencimento || null,
    dataPgto: pagamento.dataPgto || null,
    numeroCheque: pagamento.numeroCheque || '',
    titularCheque: pagamento.titularCheque || '',
    observacao: pagamento.observacao || ''
  };
}

async function buscarDetalheLegado({ empresa = -1, saida, pdv = 0 }) {
  const params = new URLSearchParams({
    empresa: String(empresa),
    saida: String(saida),
    pdv: String(pdv)
  });
  const response = await request(`/api/pagamentos/pedido?${params.toString()}`);
  return response.dado || null;
}

async function excluirPagamentoLegado(codigo, filtros = {}) {
  const params = new URLSearchParams();
  Object.entries(filtros).forEach(([chave, valor]) => {
    if (valor !== undefined && valor !== null && `${valor}` !== '') {
      params.set(chave, String(valor));
    }
  });

  const sufixo = params.toString() ? `?${params.toString()}` : '';
  const response = await request(`/api/pagamentos/${encodeURIComponent(codigo)}${sufixo}`, {
    method: 'DELETE'
  });
  return response.dado || null;
}

async function listarPagamentosRealizados(filtros = {}) {
  const params = new URLSearchParams();

  const filtrosPermitidos = {
    dataInicial: filtros.dataInicial || filtros.data_inicial,
    dataFinal: filtros.dataFinal || filtros.data_final,
    cliente: filtros.cliente || filtros.nomeCliente || filtros.nome_cliente,
    valorInicial: filtros.valorInicial ?? filtros.valor_inicial,
    valorFinal: filtros.valorFinal ?? filtros.valor_final
  };

  Object.entries(filtrosPermitidos).forEach(([chave, valor]) => {
    if (valor !== undefined && valor !== null && String(valor).trim() !== '') {
      params.set(chave, String(valor).trim());
    }
  });

  const sufixo = params.toString() ? `?${params.toString()}` : '';
  const response = await request(`/api/pagamentos/realizados${sufixo}`);

  return {
    total: Number(response.total || 0),
    valorTotal: Number(response.valorTotal || 0),
    dados: Array.isArray(response.dados) ? response.dados : []
  };
}

async function listarClientes(nome) {
  const response = await request(`/api/pagamentos/clientes?nome=${encodeURIComponent(nome || '')}`);
  return response.dados || [];
}

async function listarPedidosPorCliente(favorecido) {
  const response = await request(`/api/pagamentos/pedidos/por-cliente/${encodeURIComponent(favorecido)}`);
  return clientesCreditosService.aplicarBaixasEmPedidos(response.dados || []);
}

async function listarPedidosPorData(data) {
  const response = await request(`/api/pagamentos/pedidos/por-data?data=${encodeURIComponent(data || '')}`);
  return clientesCreditosService.aplicarBaixasEmPedidos(response.dados || []);
}

async function listarPedidosPorNumero(numero) {
  const response = await request(`/api/pagamentos/pedidos/por-numero?numero=${encodeURIComponent(numero || '')}`);
  return clientesCreditosService.aplicarBaixasEmPedidos(response.dados || []);
}

async function enriquecerVinculosPrestacao(detalhe) {
  if (!detalhe || !Array.isArray(detalhe.pagamentos) || !detalhe.pagamentos.length) {
    return detalhe;
  }

  const codigos = detalhe.pagamentos
    .map((pagamento) => Number(pagamento.codigo))
    .filter((codigo) => Number.isInteger(codigo) && codigo > 0);

  if (!codigos.length) return detalhe;

  const vinculos = await prestacaoContasService.listarVinculosPagamentosPedido(codigos);
  const porCodigo = new Map(vinculos.map((vinculo) => [Number(vinculo.origem_pagamento_codigo), vinculo]));
  const distribuicoes=financeiroV2Ativo()?await require('../../pedidos/pagamentos-v2-escrita.service').buscarDistribuicoesPorCodigos(codigos):new Map();

  return {
    ...detalhe,
    pagamentos: detalhe.pagamentos.map((pagamento) => ({
      ...pagamento,
      prestacaoVinculada: porCodigo.get(Number(pagamento.codigo)) || null,
      distribuicaoNativa: distribuicoes.get(Number(pagamento.codigo))||null
    }))
  };
}

function financeiroV2Ativo(){
 return process.env.PAGAMENTOS_V2_ESCRITA==='1'&&process.env.PEDIDOS_V2_PROJECAO==='1';
}
function indicarFinanceiroV2(detalhe){return detalhe?{...detalhe,financeiroV2:financeiroV2Ativo()}:detalhe;}

async function buscarPedidoComPagamentos({ empresa = -1, saida, pdv = 0 }) {
  const detalhe = await buscarDetalheLegado({ empresa, saida, pdv });
  const comBaixa = await clientesCreditosService.aplicarBaixaEmDetalhe(detalhe);
  return indicarFinanceiroV2(await enriquecerVinculosPrestacao(comBaixa));
}

async function baixarPedidoParaCredito(payload = {}) {
  if(financeiroV2Ativo()){
    const r=await require('../../pedidos/pagamentos-v2-escrita.service').baixarCredito(payload);
    // O recibo foi confirmado; eventuais erros de leitura não podem indicar que nada foi gravado.
    const detalhe=await clientesCreditosService.aplicarBaixaEmDetalhe(r.detalhe);
    return indicarFinanceiroV2(await enriquecerVinculosPrestacao({...detalhe,reciboOperacao:r.recibo,reutilizada:r.reutilizada}));
  }
  if(payload.requisicaoId!=null||payload.saldoEsperado!=null)throw Object.assign(new Error('A baixa financeira nativa está temporariamente desabilitada.'),{status:409,statusCode:409,code:'PAGAMENTOS_V2_DESABILITADO',pagamentoNaoGravado:true});
  const empresa = payload.empresa ?? -1;
  const saida = payload.saida;
  const pdv = payload.pdv ?? 0;

  const detalhe = await buscarDetalheLegado({ empresa, saida, pdv });

  if (!detalhe?.pedido) {
    throw new Error('Pedido não encontrado para baixa para crédito.');
  }

  const baixaExistente = await clientesCreditosService.buscarBaixaPedido({ empresa, saida, pdv });
  if (baixaExistente) {
    return enriquecerVinculosPrestacao(await clientesCreditosService.aplicarBaixaEmDetalhe(detalhe));
  }

  const saldoRestante = Number(detalhe?.resumo?.saldoRestante || 0);
  if (!Number.isFinite(saldoRestante) || saldoRestante <= 0.009) {
    throw new Error('Este pedido não possui saldo devedor para baixa para crédito.');
  }

  await clientesCreditosService.criarBaixaParaCredito({
    detalhePedido: detalhe,
    valor: saldoRestante,
    observacao: payload.observacao || null
  });

  return enriquecerVinculosPrestacao(await clientesCreditosService.aplicarBaixaEmDetalhe(detalhe));
}

function montarObservacaoDistribuicaoPrestacao(data, aplicacoes = []) {
  const nomeCliente = String(data?.cliente?.nome || '').trim() || 'Cliente não identificado';
  const pedidos = Array.from(new Set(
    (Array.isArray(aplicacoes) ? aplicacoes : [])
      .map((aplicacao) => String(aplicacao?.numero || aplicacao?.saida || '').trim())
      .filter(Boolean)
  ));
  const observacaoOriginal = String(data?.observacao || '').trim();
  const referenciaPedidos = pedidos.length
    ? `Pedidos ${pedidos.join(', ')}`
    : 'Pedidos distribuídos';
  const partes = [`Pagamento de ${nomeCliente} - ${referenciaPedidos}`];

  if (observacaoOriginal) {
    partes.push(observacaoOriginal);
  }

  return partes.join(' | ').slice(0, 500);
}

function chavePedidoDistribuicao(item = {}) {
  return `${Number(item.empresa ?? -1)}|${Number(item.saida)}|${Number(item.pdv ?? 0)}`;
}

function dataCalendario(valor) {
  if (!valor) return '';
  if (valor instanceof Date && !Number.isNaN(valor.getTime())) {
    return valor.toISOString().slice(0, 10);
  }

  const texto = String(valor).trim();
  const iso = texto.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];

  const br = texto.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;

  const data = new Date(texto);
  return Number.isNaN(data.getTime()) ? '' : data.toISOString().slice(0, 10);
}

async function capturarCodigosAntesDistribuicao(pedidos = []) {
  const mapa = new Map();

  for (const pedido of Array.isArray(pedidos) ? pedidos : []) {
    const chave = chavePedidoDistribuicao(pedido);
    try {
      const detalhe = await buscarDetalheLegado({
        empresa: pedido.empresa ?? -1,
        saida: pedido.saida,
        pdv: pedido.pdv ?? 0
      });
      const codigos = new Set(
        (Array.isArray(detalhe?.pagamentos) ? detalhe.pagamentos : [])
          .map((pagamento) => Number(pagamento.codigo))
          .filter((codigo) => Number.isInteger(codigo) && codigo > 0)
      );
      mapa.set(chave, codigos);
    } catch (error) {
      // A captura é uma proteção adicional. O fluxo principal continua usando
      // o código devolvido pelo Firebird via RETURNING.
      console.error(`Não foi possível capturar os pagamentos anteriores do pedido ${pedido?.saida}:`, error);
      mapa.set(chave, null);
    }
  }

  return mapa;
}

function pagamentoCorrespondeAplicacao(pagamento, data, aplicacao) {
  const codigo = Number(pagamento?.codigo);
  if (!Number.isInteger(codigo) || codigo <= 0) return false;

  if (String(pagamento?.condicao || '').trim().toUpperCase() !== 'V') return false;
  if (String(pagamento?.pago || '').trim().toUpperCase() !== 'S') return false;

  const valorPagamento = Number(pagamento?.valor || 0);
  const valorAplicado = Number(aplicacao?.valorAplicado || 0);
  if (!Number.isFinite(valorPagamento) || Math.abs(valorPagamento - valorAplicado) > 0.009) return false;

  const dataEsperada = dataCalendario(data?.dataPgto);
  const dataPagamento = dataCalendario(pagamento?.dataPgto);
  if (dataEsperada && dataPagamento !== dataEsperada) return false;

  const observacaoEsperada = String(aplicacao?.observacao ?? data?.observacao ?? '').trim();
  const observacaoPagamento = String(pagamento?.observacao || '').trim();
  if (observacaoEsperada !== observacaoPagamento) return false;

  return true;
}

async function recuperarCodigosDistribuicao(data, codigosAntes = new Map()) {
  const aplicacoes = Array.isArray(data?.aplicacoes)
    ? data.aplicacoes.map((item) => ({ ...item }))
    : [];
  const usados = new Set(
    aplicacoes
      .map((item) => Number(item.codigo))
      .filter((codigo) => Number.isInteger(codigo) && codigo > 0)
  );

  for (const aplicacao of aplicacoes) {
    const atual = Number(aplicacao.codigo);
    if (Number.isInteger(atual) && atual > 0) continue;

    const detalhe = await buscarDetalheLegado({
      empresa: aplicacao.empresa ?? -1,
      saida: aplicacao.saida,
      pdv: aplicacao.pdv ?? 0
    });
    const chave = chavePedidoDistribuicao(aplicacao);
    const anteriores = codigosAntes.get(chave);

    const candidatos = (Array.isArray(detalhe?.pagamentos) ? detalhe.pagamentos : [])
      .filter((pagamento) => pagamentoCorrespondeAplicacao(pagamento, data, aplicacao))
      .filter((pagamento) => {
        const codigo = Number(pagamento.codigo);
        if (usados.has(codigo)) return false;
        // Quando foi possível tirar a fotografia anterior do pedido, somente um
        // código novo pode representar o pagamento que acabou de ser distribuído.
        return !(anteriores instanceof Set) || !anteriores.has(codigo);
      })
      .sort((a, b) => Number(b.codigo) - Number(a.codigo));

    if (candidatos.length) {
      aplicacao.codigo = Number(candidatos[0].codigo);
      usados.add(aplicacao.codigo);
    }
  }

  return aplicacoes;
}

async function desfazerDistribuicaoLegado(aplicacoes = []) {
  const falhas = [];

  for (const aplicacao of [...aplicacoes].reverse()) {
    const codigo = Number(aplicacao?.codigo);
    if (!Number.isInteger(codigo) || codigo <= 0) {
      falhas.push(`pedido ${aplicacao?.numero || aplicacao?.saida || '-'}`);
      continue;
    }

    try {
      await excluirPagamentoLegado(codigo, {
        empresa: aplicacao.empresa,
        saida: aplicacao.saida,
        pdv: aplicacao.pdv
      });
    } catch (error) {
      console.error(`Falha ao desfazer pagamento distribuído ${codigo}:`, error);
      falhas.push(`código ${codigo}`);
    }
  }

  return falhas;
}

async function distribuirPagamento(payload = {}) {
  if(!financeiroV2Ativo())throw Object.assign(new Error('A distribuição financeira no PostgreSQL ainda não está habilitada.'),{status:409,statusCode:409,code:'PAGAMENTOS_V2_DESABILITADO',pagamentoNaoGravado:true});
  const r=await require('../../pedidos/pagamentos-v2-escrita.service').distribuirDireto(payload);
  return {...r.recibo,reciboOperacao:r.recibo,reutilizada:r.reutilizada};
}

async function estornarDistribuicao(payload={}){
  if(!financeiroV2Ativo())throw Object.assign(new Error('Estorno de distribuição ainda não habilitado.'),{status:409,statusCode:409,code:'PAGAMENTOS_V2_DESABILITADO',pagamentoNaoGravado:true});
  const r=await require('../../pedidos/pagamentos-v2-escrita.service').estornarDistribuicao(payload);
  return indicarFinanceiroV2(await enriquecerVinculosPrestacao({...r.detalhe,reciboOperacao:r.recibo,aplicacoes:r.recibo.aplicacoes,reutilizada:r.reutilizada}));
}

async function criarPagamento(payload = {}) {
  const response=await request('/api/pagamentos',{method:'POST',body:JSON.stringify(payload)});
  return indicarFinanceiroV2(await enriquecerVinculosPrestacao(response.dado));
}

async function atualizarPagamento(codigo, payload = {}) {
  const response=await request('/api/pagamentos/'+encodeURIComponent(codigo),{method:'PUT',body:JSON.stringify(payload)});
  return indicarFinanceiroV2(await enriquecerVinculosPrestacao(response.dado));
}

async function excluirPagamento(codigo, filtros = {}) {
  return indicarFinanceiroV2(await enriquecerVinculosPrestacao(await excluirPagamentoLegado(codigo,filtros)));
}

module.exports = {
  listarPagamentosRealizados,
  listarClientes,
  listarPedidosPorCliente,
  listarPedidosPorData,
  listarPedidosPorNumero,
  buscarPedidoComPagamentos,
  baixarPedidoParaCredito,
  distribuirPagamento,
  estornarDistribuicao,
  criarPagamento,
  atualizarPagamento,
  excluirPagamento
};
