'use strict';

// Contratos internos substituídos. undefined significa outro módulo do legado;
// erro de um caminho listado sempre propaga, sem fallback à fábrica.
const load = name => require('./' + name + '.service');
const list = dados => ({ total: dados.length, dados });
function missing(value, message) {
  if (value == null) throw Object.assign(new Error(message), { status: 404, statusCode: 404 });
  return value;
}
function assertReadOnly(method, path) {
  if (['GET', 'HEAD'].includes(method)) return;
  if (/^\/api\/(?:clientes|vendedores|funcionarios|itens|carradas|pagamentos|pedidos-insercao(?:-v2)?|legado\/pedidos|cheques\/encaminhamentos)(?:\/|$)/.test(path)) {
    throw Object.assign(new Error('Gravações no Firebird estão suspensas durante a migração. As consultas continuam disponíveis no PostgreSQL.'),
      { status: 409, statusCode: 409, code: 'FIREBIRD_SOMENTE_LEITURA', pedidoNaoGravado: true });
  }
}

function createDispatcher({ services = {} } = {}) {
  const service = name => services[name] || load(name);
  async function resumoFinanceiroConfirmado(rows, numero, referenciaFinanceira) {
    const r = rows[0];
    if (referenciaFinanceira && rows.length === 1 && Number.isInteger(r.chave_pedido_v2) &&
        r.empresa === -1 && r.pdv === 0 && r.situacao === 'N' &&
        Number.isSafeInteger(r.saida) && r.saida > 0 && String(r.numero || '').trim() === numero) {
      try {
        const [resumo] = await service('pagamentos').enriquecerPedidosComResumo([{
          chavePedidoV2: r.chave_pedido_v2, empresa: r.empresa, saida: r.saida, pdv: r.pdv,
          numero, data: r.data, favorecido: r.favorecido ?? null, vendedor: r.vendedor ?? null,
          total: Number(r.total ?? 0)
        }]);
        if (resumo) return { numero, empresa: resumo.empresa, saida: resumo.saida, pdv: resumo.pdv,
          totalPago: resumo.totalPago, saldoRestante: resumo.saldoRestante };
      } catch (_) { /* O consumidor mantém a busca financeira anterior. */ }
    }
    return undefined;
  }

  async function detalhePedido(id, tipo, referencia = null) {
    const module = service('pedidos');
    if (tipo !== 'carradas-disponiveis' && process.env.PEDIDOS_V2_PROJECAO === '1') {
      const leituraV2=services.pedidosV2 || require('../../pedidos/pedidos-v2-leitura.service');
      const nativo = await (process.env.PEDIDOS_V2_HISTORICO_EDICAO==='1' && typeof leituraV2.consultarDetalheEditavel==='function' ? leituraV2.consultarDetalheEditavel(id) : leituraV2.consultarDetalheNativo(id));
      if (nativo) return tipo === 'itens' ? { origemPostgresV2:true, versao:nativo.versao, carradaAtual:nativo.carradaAtual, itens:nativo.itens, valorEmbutido:nativo.valorEmbutido, pedido:nativo } : nativo;
    }
    if (tipo === 'carradas-disponiveis') return module.listarCarradasDisponiveisParaPedido(id);
    // A referência só é criada pelo ramo interno de abertura exata, após
    // consultar um cabeçalho único. Nunca vem de parâmetros enviados pelo cliente.
    const detalhe = missing(await (tipo === 'itens' && referencia !== null
      ? module.buscarItensDaReferencia(id, referencia)
      : module.buscarDetalheEdicaoPedido(id, undefined, { somenteItens: tipo === 'itens' })), 'Pedido não encontrado.');
    return tipo === 'itens' ? { carradaAtual: detalhe.carradaAtual || null, itens: detalhe.itens || [] } : detalhe;
  }

  async function execute(method, rawPath, { query = {}, body = {} } = {}) {
    const url = new URL(rawPath, 'http://legado.internal');
    const path = url.pathname.replace(/\/$/, '') || '/';
    const filters = { ...Object.fromEntries(url.searchParams), ...query };
    const verb = String(method).toUpperCase();
    let match;
    if (verb === 'POST' && path === '/api/mala-direta/compradores-carradas') {
      return { dados: await service('mala-direta').compradoresCarradas(body.codigos) };
    }
    if (verb === 'POST' && path === '/api/vendas/termometro-vendas/painel-carradas') {
      return { dados: await service('termometro-vendas').carregarPainelCarradas(body) };
    }
    if ((verb==='POST' && path==='/api/pagamentos') || (['PUT','DELETE'].includes(verb) && /^\/api\/pagamentos\/\d+$/.test(path))) {
      if(process.env.PAGAMENTOS_V2_ESCRITA!=='1'||process.env.PEDIDOS_V2_PROJECAO!=='1')throw Object.assign(new Error('A gravação financeira no PostgreSQL ainda não está habilitada.'),{status:409,statusCode:409,code:'PAGAMENTOS_V2_DESABILITADO',pagamentoNaoGravado:true});
      const acao=verb==='POST'?'incluir':verb==='PUT'?'editar':'excluir';
      const resultado=await (services.pagamentosV2Escrita||require('../../pedidos/pagamentos-v2-escrita.service')).operarDireto(acao,acao==='incluir'?null:path.split('/').at(-1),verb==='DELETE'?filters:body);
      return {dado:{...resultado.detalhe,codigo:resultado.recibo.codigo,reciboOperacao:resultado.recibo,reutilizada:resultado.reutilizada}};
    }
    assertReadOnly(verb, path);
    if (verb !== 'GET') return undefined;

    if (path === '/api/itens') return list(await service('itens').listarItens(filters));
    if ((match = path.match(/^\/api\/itens\/([^/]+)$/))) return { dado: await service('itens').buscarItem(decodeURIComponent(match[1])) };
    if (path === '/api/funcionarios') return service('funcionarios').listar(filters);
    if ((match = path.match(/^\/api\/funcionarios\/([^/]+)$/))) {
      return missing(await service('funcionarios').buscarPorId(decodeURIComponent(match[1])), 'Funcionário não encontrado.');
    }
    if (path === '/api/custos/salarios') return { success: true, data: await service('custos').listarUltimosSalarios() };
    if (path === '/api/fechamento-mensal/itens-vendidos') return { dados: await service('fechamento-mensal').itensVendidosPorMes(filters) };
    if (path === '/api/vendas/termometro-vendas/itens-mes') return { dados: await service('termometro-vendas').carregarVendasMensaisPorItem(filters) };
    if (path === '/api/vendas/termometro-vendas/historico-item') return { dados: await service('termometro-vendas').carregarHistoricoItem(filters) };

    if (path === '/api/clientes') {
      const dados = await (services.clientes || require('../clientes/clientes.service')).listarClientes(filters);
      return { sucesso: true, ...list(dados) };
    }
    if ((match = path.match(/^\/api\/clientes\/([^/]+)$/))) {
      return { sucesso: true, dado: missing(await (services.clientes || require('../clientes/clientes.service')).buscarCliente(decodeURIComponent(match[1])), 'Cliente não encontrado.') };
    }
    if (path === '/api/vendedores') return { sucesso: true, ...list(await service('cadastros').listarVendedores(filters)) };
    if ((match = path.match(/^\/api\/vendedores\/([^/]+)$/))) return { sucesso: true, dado: missing(await service('cadastros').buscarVendedor(decodeURIComponent(match[1])), 'Vendedor não encontrado.') };
    if (['/api/carradas/clientes', '/api/pagamentos/clientes'].includes(path)) return list(await service('cadastros').listarClientesPorNome(filters.nome));
    if (path === '/api/cheques/encaminhamentos/fornecedores') return { success: true, versao: 1, dados: await service('cadastros').listarFornecedoresEncaminhamento() };

    if (path === '/api/legado/pedidos') {
      if (![filters.numero, filters.cliente, filters.data].some(value => String(value || '').trim())) {
        throw Object.assign(new Error('Informe pelo menos um filtro: número, cliente ou data.'), { status: 400 });
      }
      const module = service('pedidos');
      const numero = String(filters.numero || '').trim();
      const referenciaFinanceira = filters.comResumoFinanceiro === true && /^\d+$/.test(numero);
      const rows = await module.pesquisarPedidos(filters, { referenciaFinanceira });
      const data = rows.map(module.mapPedidoBase);
      const resultado = { success: true, data };
      const resumo = await resumoFinanceiroConfirmado(rows, numero, referenciaFinanceira);
      if (resumo) resultado.resumoFinanceiro = resumo;
      return resultado;
    }
    if (path === '/api/legado/pedidos/abrir') {
      const numero = String(filters.numero || '').trim();
      if (!numero) throw Object.assign(new Error('Informe o número do pedido.'), { status: 400 });
      const module = service('pedidos');
      const rows = await module.consultarPorNumeroExato(numero);
      const resultado = { success: true, data: rows.map(module.mapPedidoBase) };
      // Não escolher arbitrariamente quando o número histórico é duplicado.
      if (rows.length !== 1) return resultado;
      const r = rows[0], id = String(r.saida ?? '');
      if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
        throw Object.assign(new Error('Identidade do pedido não confirmada.'), { status: 409 });
      }
      const [resumo, itensPedido] = await Promise.all([
        resumoFinanceiroConfirmado(rows, numero, /^\d+$/.test(numero)),
        detalhePedido(id, 'itens', numero)
      ]);
      if (resumo) resultado.resumoFinanceiro = resumo;
      resultado.itensPedido = itensPedido;
      return resultado;
    }
    if ((match = path.match(/^\/api\/legado\/pedidos\/([^/]+)\/(detalhe|itens|carradas-disponiveis)$/))) {
      const id = decodeURIComponent(match[1]);
      return { success: true, data: await detalhePedido(id, match[2]) };
    }
    if ((match = path.match(/^\/api\/pedidos-cliente\/([^/]+)(\/perfil-compras)?$/))) {
      const id = Number(decodeURIComponent(match[1]));
      if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('Favorecido inválido.'), { status: 400 });
      const module = service('pedidos-cliente');
      if (match[2]) return { sucesso: true, dados: await module.buscarPerfilComprasCliente(id) };
      const incluirCancelados = ['1', 'true', 'sim'].includes(String(filters.incluirCancelados || '').trim().toLowerCase());
      const [rows, dados] = await Promise.all([module.buscarClientePorFavorecido(id), module.listarPedidosPorCliente(id, { incluirCancelados })]);
      return { sucesso: true, cliente: { favorecido: rows[0]?.favorecido ?? id, nome: rows[0]?.nome ?? '' }, ...list(dados) };
    }
    if ((match = path.match(/^\/api\/(carradas|pagamentos)\/pedidos\/por-cliente\/([^/]+)$/))) return list(await service(match[1]).listarPedidosPorCliente(decodeURIComponent(match[2])));
    if ((match = path.match(/^\/api\/(carradas|pagamentos)\/pedidos\/por-(data|numero)$/))) {
      const module = service(match[1]);
      return list(await (match[2] === 'data' ? module.listarPedidosPorData(filters.data) : module.listarPedidosPorNumero(filters.numero)));
    }
    if (path === '/api/carradas/detalhes-producao-lista') return list(await service('carradas').listarCarradasDetalhesProducao(filters));
    if (path === '/api/carradas/resumo-producao-lista') return list(await service('carradas').listarCarradasComResumoProducao(filters));
    if (path === '/api/carradas/selecao-pedido') return list(await service('carradas').listarSelecaoPedido(filters.codigo));
    if (path === '/api/carradas') return list(await service('carradas').listarCarradas());
    if ((match = path.match(/^\/api\/carradas\/([0-9]+)\/carradas-disponiveis$/))) return list(await service('carradas').listarCarradasDisponiveis(match[1], filters.dias));
    if ((match = path.match(/^\/api\/carradas\/([0-9]+)$/))) return { dado: missing(await service('carradas').buscarDetalheCarrada(match[1]), 'Carrada não encontrada.') };
    if (path === '/api/pagamentos/realizados') {
      const dados = await service('pagamentos').listarPagamentosRealizados(filters);
      return { ...list(dados), valorTotal: Number(dados.reduce((sum, item) => sum + Number(item.valor || 0), 0).toFixed(2)) };
    }
    if (path === '/api/pagamentos/pedido') return { dado: missing(await service('pagamentos').buscarDetalhePedidoComPagamentos(filters), 'Pedido não encontrado.') };
    if (path === '/api/dashboard-pedidos') return { dado: await service('dashboard-pedidos').obterDashboardPedidos() };
    if (path === '/api/cheques') {
      const dados = await service('cheques').listarCheques(filters);
      return { ...list(dados), valorTotal: Number(dados.reduce((sum, item) => sum + Number(item.valor || 0), 0).toFixed(2)) };
    }
    if ((match = path.match(/^\/api\/mala-direta\/(compradores|primeira-compra)\/([^/]+)$/))) {
      return { dados: await (match[1] === 'compradores' ? service('mala-direta').compradores(match[2], filters.meses || 0) : service('mala-direta').inicioHistorico(match[2])) };
    }
    if (path === '/api/mala-direta/carradas') return { dados: await service('mala-direta').carradas() };
    if ((match = path.match(/^\/api\/vendas\/(performance-vendas|performance-expedicao)(?:\/(pedidos-dia|sem-data-expedicao-semanas))?$/))) {
      const module = service(match[1]);
      const fn = !match[2] ? 'carregarPerformanceMensal' : match[2] === 'pedidos-dia' ? 'listarPedidosDoDia' : 'listarPedidosSemExpedicaoSemanas';
      if (typeof module[fn] !== 'function') return undefined;
      return { dados: await module[fn](filters) };
    }
    if (path === '/api/vendas/expedidos-pendentes') return { dados: await service('performance-expedicao').listarExpedidosPagamentoPendente() };
    return undefined;
  }
  async function dispatch(...args) {
    const result = await execute(...args);
    // O consumidor recebia JSON pela rede. Preserve esse contrato para datas.
    return result === undefined ? undefined : JSON.parse(JSON.stringify(result));
  }
  return { dispatch };
}

module.exports = { ...createDispatcher(), createDispatcher, assertReadOnly };
