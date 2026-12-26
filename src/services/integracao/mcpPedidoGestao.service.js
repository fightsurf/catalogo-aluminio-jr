'use strict';

// Adaptadores: as gravações continuam nas mesmas rotinas da tela de pedidos
// e da tela Progresso. A prévia apenas lê e descreve seus efeitos.
const crypto = require('crypto');
const pedidos = require('../legado/pedido/pedidosLegado.service');
const vendedores = require('../legado/vendedores/vendedores.service');
const produtos = require('../produto/produto.service');
const carradas = require('../legado/carradas/carradas.service');
const progresso = require('../legado/carradas-progresso/carradas-progresso.service');
const controleWhatsapp = require('../whatsapp/central-controle.service');
const pagamentos = require('../legado/pagamentos/pagamentos.service');

function falhar(mensagem) { const e = new Error(mensagem); e.isValidation = true; throw e; }
function texto(v) { return String(v ?? '').trim(); }
function inteiro(v, nome) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) falhar(`Informe ${nome} como código inteiro real.`);
  return v;
}
function decimal(v, nome, minimo = 0) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < minimo || v > 10000000) falhar(`Valor inválido: ${nome}.`);
  return v;
}
function dataCivil(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) falhar('Data inválida. Use AAAA-MM-DD.');
  const d = new Date(v + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== v) falhar('Data inválida.');
  return v;
}
function dataBR(v) { const s = dataCivil(v); return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`; }
function resumoPedido(p) {
  return {
    id_mestre: Number(p.idMestre), numero: texto(p.numero), cliente: p.cliente,
    vendedor: p.vendedor, data: p.data, situacao: p.situacao,
    observacao: texto(p.obs), total: Number(p.total),
    total_pago: p.financeiroVerificado ? Number(p.totalPago) : null,
    financeiro_verificado: p.financeiroVerificado === true, carrada: p.carradaAtual || null,
    itens: (p.itens || []).map(i => ({ item_legado: Number(i.item), descricao: i.descricao,
      quantidade: Number(i.quantidade), preco: Number(i.preco), subtotal: Number(i.subtotal) }))
  };
}
function assinatura(p) {
  return crypto.createHash('sha256').update(JSON.stringify({
    ...resumoPedido(p), total_pago: Number(p.totalPago || 0),
    data_expedicao: p.dataExpedicao, data_cancelamento: p.dataCancelamento,
    ...(p.origemPostgresV2 ? {versao:p.versao,ids_itens:(p.itens||[]).map(i=>i.saidaItem)}:{})
  })).digest('hex');
}
function avisoSeguro(aviso) {
  if (!aviso) return null;
  const aceito = aviso.success === true || aviso.enviado === true;
  return {
    success: aceito, enviado: aceito,
    status: aceito ? 'aceito_pelo_provedor' : 'envio_nao_confirmado',
    motivo: aceito ? null : aviso.motivo === 'sem_telefone' ? 'sem_telefone' : 'conferir_aviso_sem_repetir',
    idMensagem: typeof aviso.idMensagem === 'string' ? aviso.idMensagem : null,
    entrega_confirmada: false
  };
}
function notificacoesSeguras(lista) {
  return (Array.isArray(lista) ? lista : []).map(n => ({
    tipo: ['entrada', 'saida'].includes(n.tipo) ? n.tipo : 'aviso', resultado: avisoSeguro(n.resultado)
  }));
}
async function carregarPedido(id, verificarFinanceiro = false) {
  inteiro(id, 'id_mestre');
  const p = await pedidos.buscarDetalhePedido(id);
  if (!p || Number(p.idMestre) !== id || !texto(p.numero)) falhar('Pedido não encontrado. Consulte o id_mestre antes da ação.');
  if (['C', 'CANCELADO', 'CANCELADA'].includes(texto(p.situacao).toUpperCase()) || p.dataCancelamento) falhar('O pedido está cancelado.');
  const pedido = { ...p, idMestre: id };
  if (verificarFinanceiro) {
    // Usa a mesma consulta financeira da tela, incluindo baixas/créditos.
    // Campo omitido ou erro de leitura nunca é interpretado como pagamento zero.
    let rows;
    try { rows = await pagamentos.listarPedidosPorNumero(texto(p.numero)); }
    catch (_) { falhar('Não foi possível verificar os pagamentos. Nenhuma alteração foi preparada.'); }
    const exatos = (Array.isArray(rows) ? rows : []).filter(r =>
      Number(r.saida ?? r.SAIDA ?? r.idMestre ?? r.IDMESTRE) === id
      && texto(r.numero ?? r.NUMERO) === texto(p.numero));
    if (exatos.length !== 1) falhar('Não foi possível verificar os pagamentos deste pedido. Confira a tela de pagamentos antes da alteração.');
    if (exatos[0].baixadoParaCredito === true || texto(exatos[0].statusFinanceiro).toUpperCase() === 'BAIXA_PARA_CREDITO') {
      falhar('Pedido com baixa para crédito não pode ser alterado ou cancelado pelo MCP. Revise o vínculo financeiro no sistema.');
    }
    const bruto = exatos[0].totalPago ?? exatos[0].total_pago ?? exatos[0].TOTAL_PAGO;
    if (bruto === undefined || bruto === null || texto(bruto) === '' ||
        !Number.isFinite(Number(bruto)) || Number(bruto) < 0) falhar('O resumo financeiro não informou um valor pago válido.');
    pedido.totalPago = Number(bruto);
    pedido.financeiroVerificado = true;
  }
  return pedido;
}
async function revalidar(payload) {
  const p = await carregarPedido(payload.id_mestre, payload.financeiro === true);
  if (assinatura(p) !== payload.assinatura) falhar('O pedido mudou depois da prévia. Prepare uma nova ação e confirme o novo resumo.');
  return p;
}

async function montarItens(entradas) {
  if (!Array.isArray(entradas) || !entradas.length || entradas.length > 100) falhar('Informe de 1 a 100 itens na lista completa do pedido.');
  const vistos = new Set();
  const itens = [];
  const referencias = [];
  for (const entrada of entradas) {
    if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada) ||
        Object.keys(entrada).some(k => !['produto_id', 'quantidade', 'preco'].includes(k))) falhar('Item de alteração inválido.');
    const id = inteiro(entrada.produto_id, 'produto_id');
    if (vistos.has(id)) falhar('Agrupe produtos repetidos em uma única linha.');
    vistos.add(id);
    const quantidade = decimal(entrada.quantidade, 'quantidade', 0.000001);
    const produto = await produtos.buscar(id);
    if (!produto || produto.ativo === false || !produto.item_legado) falhar('Produto inativo, inexistente ou sem vínculo com o legado.');
    const referencia = Number(produto.preco);
    if (!Number.isFinite(referencia) || referencia <= 0) falhar('Produto sem preço de referência válido.');
    const preco = entrada.preco === undefined ? referencia : decimal(entrada.preco, 'preco');
    if (Math.abs(preco * 100 - Math.round(preco * 100)) > 0.000001) falhar('Informe preço com até duas casas decimais.');
    itens.push({ item: Number(produto.item_legado), descricao: texto(produto.nome), quantidade, preco });
    referencias.push({ produto_id: id, item_legado: Number(produto.item_legado), preco });
  }
  return { itens, referencias };
}

async function prepararAlteracao(args = {}) {
  const p = await carregarPedido(args.id_mestre, true);
  const campos = ['data', 'vendedor', 'observacao', 'itens', 'carrada_codigo'];
  if (!campos.some(k => Object.prototype.hasOwnProperty.call(args, k))) falhar('Informe ao menos uma alteração.');
  const payload = { id_mestre: p.idMestre, financeiro: true, assinatura: assinatura(p), referencias: [] };
  const gravar = {
    vendedor: Number(p.vendedor?.favorecido), obs: texto(p.obs),
    itens: (p.itens || []).map(i => ({ item: Number(i.item), descricao: texto(i.descricao),
      quantidade: Number(i.quantidade), preco: Number(i.preco) }))
  };
  if (p.origemPostgresV2) {
    if (!p.versao || p.itens.some(i=>!Number.isSafeInteger(Number(i.saidaItem))||Number(i.saidaItem)<=0)) falhar('Identidade ou versão do pedido não disponível. Reabra o pedido.');
    if (p.valorEmbutido) falhar('Pedido com valor embutido: use a edição da tela para conferir o rateio.');
    gravar.versao=p.versao;
    gravar.itens=gravar.itens.map((i,k)=>({...i,saidaItem:Number(p.itens[k].saidaItem)}));
  }
  if (args.data !== undefined) gravar.data = dataCivil(args.data);
  if (args.vendedor !== undefined) {
    const id = inteiro(args.vendedor, 'vendedor');
    const vendedor = await vendedores.buscarVendedor(id);
    if (!vendedor) falhar('Vendedor não encontrado.');
    gravar.vendedor = id;
    payload.vendedor_nome = texto(vendedor.nome || vendedor.razao_social);
  }
  if (!Number.isSafeInteger(gravar.vendedor) || gravar.vendedor < 1) falhar('O pedido não informa o vendedor. Consulte e informe um código de vendedor.');
  if (args.observacao !== undefined) {
    if (typeof args.observacao !== 'string' || args.observacao.length > 1000) falhar('Observação inválida (máximo 1000 caracteres).');
    gravar.obs = args.observacao.trim();
  }
  if (args.itens !== undefined) {
    const novo = await montarItens(args.itens);
    gravar.itens = novo.itens;
    if (p.origemPostgresV2) {
      gravar.itens=novo.itens.map(i=>{
        const anteriores=p.itens.filter(a=>Number(a.item)===i.item);
        if(anteriores.length>1)falhar('Produto com mais de uma linha existente. Edite pela tela para preservar a identidade de cada item.');
        return {...i,saidaItem:anteriores.length?Number(anteriores[0].saidaItem):null};
      });
    }
    payload.referencias = novo.referencias;
  }
  if (!gravar.itens.length || gravar.itens.some(i => !Number.isSafeInteger(i.item) || i.item < 1 ||
      !Number.isFinite(i.quantidade) || i.quantidade <= 0 || !Number.isFinite(i.preco) || i.preco < 0)) falhar('O pedido contém itens sem dados válidos para edição.');
  const total = Math.round(gravar.itens.reduce((s, i) => s + i.quantidade * i.preco, 0) * 100) / 100;
  if (!Number.isFinite(total) || total > 10000000) falhar('Total da alteração fora do limite.');
  if (Number(p.totalPago) > total) falhar('O novo total ficaria abaixo do valor já pago. Revise o pedido no sistema.');
  if (Object.prototype.hasOwnProperty.call(args, 'carrada_codigo')) {
    const codigo = args.carrada_codigo === null ? null : inteiro(args.carrada_codigo, 'carrada_codigo');
    if (String(codigo || '') !== String(p.carradaAtual?.codigo || '')) {
      const disponiveis = await pedidos.listarCarradasDisponiveis(p.idMestre);
      const destino = codigo === null ? null : (disponiveis.carradas || []).find(c => Number(c.codigo) === codigo);
      if (codigo !== null && !destino) falhar('Carrada indisponível para este pedido.');
      payload.alterar_carrada = true;
      payload.carrada_codigo = codigo;
      payload.carrada_destino = destino;
    }
  }
  payload.gravar = gravar;
  return { payload, resumo: {
    acao: 'alterar_pedido', pedido_atual: resumoPedido(p),
    proposto: { data: gravar.data || p.data, vendedor: gravar.vendedor,
      vendedor_nome: payload.vendedor_nome || p.vendedor?.nome, observacao: gravar.obs,
      itens: gravar.itens, total,
      carrada: payload.alterar_carrada ? payload.carrada_destino : p.carradaAtual || null },
    lista_de_itens_substituida: args.itens !== undefined,
    aviso_whatsapp: payload.alterar_carrada
      ? 'A mudança de carrada também usa os avisos automáticos de saída/entrada da tela de pedidos.' : null,
    regra: 'A gravação usa a rotina existente de edição e preserva seus bloqueios.'
  }};
}

async function executarAlteracao(payload, { registrarProgresso }) {
  await revalidar(payload);
  for (const r of payload.referencias) {
    const produto = await produtos.buscar(r.produto_id);
    if (!produto || produto.ativo === false || Number(produto.item_legado) !== r.item_legado ||
        !Number.isFinite(Number(produto.preco)) || Number(produto.preco) > r.preco) falhar('Produto ou preço mudou depois da prévia. Refaça a alteração.');
  }
  if (payload.alterar_carrada && payload.carrada_codigo !== null) {
    const atuais = await pedidos.listarCarradasDisponiveis(payload.id_mestre);
    if (!(atuais.carradas || []).some(c => Number(c.codigo) === payload.carrada_codigo)) falhar('A carrada deixou de estar disponível.');
  }
  await registrarProgresso({ etapa: 'alterar_pedido', estado: 'iniciando' });
  const atualizado = await pedidos.atualizarPedido(payload.id_mestre, payload.gravar);
  if (!atualizado || Number(atualizado.idMestre) !== payload.id_mestre) throw new Error('Alteração sem retorno identificável.');
  await registrarProgresso({ etapa: 'alterar_pedido', estado: 'confirmado', numero: atualizado.numero });
  let carrada = null;
  if (payload.alterar_carrada) {
    await registrarProgresso({ etapa: 'alterar_carrada_e_avisos', estado: 'iniciando' });
    carrada = await pedidos.alterarCarradaPedido(payload.id_mestre, payload.carrada_codigo);
    if (String(carrada?.carradaAtual?.codigo || '') !== String(payload.carrada_codigo || '')) throw new Error('Vínculo de carrada não confirmado.');
    carrada.notificacoes = notificacoesSeguras(carrada.notificacoes);
    await registrarProgresso({ etapa: 'alterar_carrada_e_avisos', estado: 'confirmado', notificacoes: carrada.notificacoes });
  }
  const avisosFalharam = (carrada?.notificacoes || []).some(n => n.resultado?.success !== true);
  return { status: avisosFalharam ? 'parcial' : 'alterado', pedido_alterado: true,
    pedido: resumoPedido({ ...atualizado,
    carradaAtual: carrada ? carrada.carradaAtual : atualizado.carradaAtual }),
    notificacoes: carrada?.notificacoes || [], entrega_whatsapp_confirmada: false };
}

async function prepararCancelamento(args = {}) {
  const p = await carregarPedido(args.id_mestre, true);
  if (typeof args.motivo !== 'string' || !args.motivo.trim() || args.motivo.length > 250) falhar('Informe o motivo do cancelamento (até 250 caracteres).');
  return { payload: { id_mestre: p.idMestre, financeiro: true, assinatura: assinatura(p), motivo: args.motivo.trim() },
    resumo: { acao: 'cancelar_pedido', pedido: resumoPedido(p), motivo: args.motivo.trim(),
      efeito: 'Cancelar este pedido usando a mesma rotina do sistema. Os bloqueios do legado continuam aplicados.' } };
}
async function executarCancelamento(payload, { registrarProgresso }) {
  const atual=await revalidar(payload);
  await registrarProgresso({ etapa: 'cancelar_pedido', estado: 'iniciando' });
  const p = await pedidos.cancelarPedido(payload.id_mestre, { motivo: payload.motivo,...(atual.origemPostgresV2?{versao:atual.versao}:{}) });
  if (!p || Number(p.idMestre) !== payload.id_mestre ||
      !['C', 'CANCELADO', 'CANCELADA'].includes(texto(p.situacao).toUpperCase())) throw new Error('Cancelamento sem estado final confirmado.');
  await registrarProgresso({ etapa: 'cancelar_pedido', estado: 'confirmado', numero: p.numero });
  return { status: 'cancelado', pedido: resumoPedido(p), motivo: payload.motivo };
}

async function carregarExpedicao(p, codigo) {
  const c = await carradas.buscarResumoCarrada(codigo);
  if (!c) falhar('Carrada não encontrada.');
  const encontrados = (c.pedidos || []).filter(i => String(i.numero) === String(p.numero));
  if (encontrados.length !== 1) falhar('O número do pedido está ausente ou ambíguo na carrada. Confira os identificadores na tela Progresso.');
  const encontrado = encontrados[0];
  const saida = encontrado.saida ?? encontrado.idMestre ?? encontrado.id_mestre;
  if (saida != null && Number(saida) !== Number(p.idMestre)) falhar('Os identificadores do pedido e da carrada não conferem.');
  if (!Object.prototype.hasOwnProperty.call(encontrado, 'dataExpedicao') || encontrado.dataExpedicao === undefined || encontrado.dataExpedicaoDisponivel === false) falhar('O legado não informou a data atual de expedição. Confira a tela Progresso.');
  const identidade=await progresso.buscarIdentidadeExpedicao({codigoCarrada:codigo,numeroPedido:p.numero,saida:Number(p.idMestre)});
  if(identidade.dataAnterior!==texto(encontrado.dataExpedicao))falhar('Data de expedição mudou durante a consulta. Prepare nova ação.');
  return { data_atual: texto(encontrado.dataExpedicao), identidade, carrada: { codigo, data: c.data, descricao: c.descricao } };
}
async function prepararExpedicao(args = {}) {
  const p = await carregarPedido(args.id_mestre);
  const codigo = args.carrada_codigo === undefined ? Number(p.carradaAtual?.codigo) : inteiro(args.carrada_codigo, 'carrada_codigo');
  if (!Number.isSafeInteger(codigo) || codigo < 1) falhar('O pedido precisa estar vinculado a uma carrada.');
  if (p.carradaAtual?.codigo && Number(p.carradaAtual.codigo) !== codigo) falhar('A carrada informada difere da carrada do pedido.');
  const atual = await carregarExpedicao(p, codigo);
  const proposta = dataBR(args.data_expedicao);
  if (atual.data_atual === proposta) falhar('Essa data já está registrada. A mesma ação não será preparada para reenviar avisos.');
  return { payload: { id_mestre: p.idMestre, numero: p.numero, assinatura: assinatura(p),
      carrada_codigo: codigo, data_atual: atual.data_atual, data_expedicao: proposta, identidade: atual.identidade },
    resumo: { acao: 'expedicao_pedido', pedido: resumoPedido(p), carrada: atual.carrada,
      data_atual: atual.data_atual || null, data_proposta: proposta,
      aviso_whatsapp: 'A confirmação executa a ação completa da tela Progresso: registra a data e tenta enviar a notificação e o áudio automáticos conforme a configuração existente.',
      envio_em_lote: false } };
}
async function executarExpedicao(payload, { registrarProgresso }) {
  const p = await revalidar(payload);
  const atual = await carregarExpedicao(p, payload.carrada_codigo);
  if (atual.data_atual !== payload.data_atual) falhar('A data de expedição mudou depois da prévia. Prepare uma nova ação.');
  if(!payload.identidade || ['saida','empresa','pdv','versao','dataAnterior'].some(k=>payload.identidade[k]!==atual.identidade[k]))
    falhar('A identidade ou versão do pedido mudou depois da prévia. Prepare uma nova ação.');
  await registrarProgresso({ etapa: 'registrar_expedicao_e_aviso', estado: 'iniciando' });
  const resultado = await controleWhatsapp.comFuncionalidade('progresso_producao', () => progresso.salvarDataExpedicao({
    codigoCarrada: payload.carrada_codigo, numeroPedido: payload.numero,
    dataExpedicao: payload.data_expedicao, silencioso: false, identidade: payload.identidade
  }));
  if (resultado?.dataExpedicao !== payload.data_expedicao || !resultado.concluido) throw new Error('Data de expedição não confirmada pelo legado.');
  const seguro = { numeroPedido: payload.numero, concluido: true, dataExpedicao: resultado.dataExpedicao,
    notificacao: avisoSeguro(resultado.notificacao), audio: avisoSeguro(resultado.audio) };
  const avisoFalhou = [seguro.notificacao, seguro.audio].some(a => a && a.success !== true);
  await registrarProgresso({ etapa: 'registrar_expedicao_e_aviso', estado: 'confirmado', resultado: seguro });
  return { status: avisoFalhou ? 'parcial' : 'expedicao_registrada', data_registrada: true,
    id_mestre: payload.id_mestre, numero: payload.numero, carrada_codigo: payload.carrada_codigo, ...seguro,
    entrega_whatsapp_confirmada: false,
    observacao: avisoFalhou
      ? 'A data foi registrada, mas há aviso sem envio confirmado. Não repetir a ação; conferir notificacao/audio.'
      : 'A data foi registrada. Consulte notificacao/audio para o resultado dos avisos; aceitação não comprova entrega.' };

}


function normalizarBuscaEntrega(v) {
  return texto(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}
async function buscarAgenciasRecebimento(args = {}) {
  const agencias = require('../logistica/agenciaRecebimentoService');
  const nome = normalizarBuscaEntrega(args.nome), cidade = normalizarBuscaEntrega(args.cidade);
  const pagina = args.pagina === undefined ? 1 : inteiro(args.pagina, 'pagina');
  const limite = args.limite === undefined ? 20 : inteiro(args.limite, 'limite');
  if (limite > 50 || pagina > 100000) falhar('Paginação inválida.');
  const rows = (await agencias.listarAgencias()).filter(a =>
    (!nome || normalizarBuscaEntrega(a.nome).includes(nome)) &&
    (!cidade || normalizarBuscaEntrega(a.cidade_nome).includes(cidade)) &&
    (!args.uf || texto(a.cidade_estado).toUpperCase() === texto(args.uf).toUpperCase()));
  const inicio = (pagina - 1) * limite;
  const selecionadas = rows.slice(inicio, inicio + limite).map(a => ({
    codigo: Number(a.codigo), nome: texto(a.nome), cidade: texto(a.cidade_nome) || null,
    uf: texto(a.cidade_estado) || null
  }));
  return { total_encontrado: rows.length, pagina, limite, exibindo: selecionadas.length,
    proxima_pagina: inicio + limite < rows.length ? pagina + 1 : null, agencias: selecionadas };
}
function idEntrega(v) {
  if (v === null || v === undefined || v === '') return null;
  return inteiro(Number(v), 'código de entrega cadastrado');
}
function resumirLocalEntrega(atual) {
  const l = atual.local || {};
  return { transportadora_id: idEntrega(l.transportadoraId), transportadora_nome: texto(l.transportadoraNome),
    redespacho_transportadora_id: idEntrega(l.redespachoTransportadoraId),
    redespacho_nome: texto(l.redespachoTransportadoraNome),
    agencia_recebimento_codigo: idEntrega(l.agenciaRecebimentoCodigo),
    agencia_nome: texto(l.agenciaRecebimentoNome), marcado_silencioso: atual.marcadoSilencioso === true,
    atualizado_em: l.updatedAt ? new Date(l.updatedAt).toISOString() : null,
    fase_atualizada_em: atual.faseAtualizadaEm ? new Date(atual.faseAtualizadaEm).toISOString() : null };
}
async function carregarEntrega(p, codigoInformado) {
  const codigo = inteiro(Number(p.carradaAtual?.codigo), 'carrada do pedido');
  if (codigoInformado !== undefined && inteiro(codigoInformado, 'carrada_codigo') !== codigo) falhar('A carrada informada não é a carrada atual do pedido.');
  return progresso.buscarLocalEntregaPedido({ codigoCarrada: codigo, numeroPedido: p.numero, idMestre: p.idMestre });
}
async function consultarLocalEntrega(args = {}) {
  const p = await carregarPedido(args.id_mestre);
  const atual = await carregarEntrega(p, args.carrada_codigo);
  return { pedido: resumoPedido(p), carrada: atual.carrada, local_entrega: resumirLocalEntrega(atual) };
}
const camposEntrega = ['transportadora_id', 'redespacho_transportadora_id', 'agencia_recebimento_codigo'];
function idsEntrega(obj) { return Object.fromEntries(camposEntrega.map(k => [k, obj[k] ?? null])); }
async function resolverDestinosEntrega(ids) {
  const transportadoras = require('../logistica/transportadoraService');
  const agencias = require('../logistica/agenciaRecebimentoService');
  const rows = await transportadoras.listarTransportadoras();
  const t = rows.find(r => Number(r.id) === ids.transportadora_id);
  const r = ids.redespacho_transportadora_id === null ? null : rows.find(x => Number(x.id) === ids.redespacho_transportadora_id);
  const a = ids.agencia_recebimento_codigo === null ? null : await agencias.buscarAgenciaPorCodigo(ids.agencia_recebimento_codigo);
  if (!t || (ids.redespacho_transportadora_id !== null && !r) || (ids.agencia_recebimento_codigo !== null && !a)) falhar('Excursão, redespacho ou agência não encontrado no cadastro.');
  const proposto = { ...ids, transportadora_nome: texto(t.nome), redespacho_nome: texto(r?.nome),
    agencia_nome: texto(a?.nome), agencia_cidade: texto(a?.cidade_nome), agencia_uf: texto(a?.cidade_estado) };
  const assinaturaDestinos = crypto.createHash('sha256').update(JSON.stringify({
    proposto, telefone_transportadora: texto(t.telefone_principal), telefone_redespacho: texto(r?.telefone_principal),
    telefone_agencia: texto(a?.telefone)
  })).digest('hex');
  return { proposto, assinaturaDestinos };
}
async function prepararLocalEntrega(args = {}) {
  if (!camposEntrega.some(k => Object.prototype.hasOwnProperty.call(args, k))) falhar('Informe ao menos um vínculo para alterar.');
  const p = await carregarPedido(args.id_mestre);
  const atual = await carregarEntrega(p, args.carrada_codigo);
  const antes = resumirLocalEntrega(atual);
  const ids = idsEntrega(antes);
  for (const k of camposEntrega) {
    if (Object.prototype.hasOwnProperty.call(args, k)) ids[k] = args[k] === null ? null : inteiro(args[k], k);
  }
  if (!ids.transportadora_id) falhar('A coluna Entrega exige uma transportadora/excursão principal cadastrada.');
  if (antes.agencia_nome && antes.agencia_recebimento_codigo === null && !Object.prototype.hasOwnProperty.call(args, 'agencia_recebimento_codigo')) falhar('A agência anterior não possui código; informe a agência cadastrada para preservá-la.');
  if (JSON.stringify(ids) === JSON.stringify(idsEntrega(antes))) falhar('Os vínculos já estão registrados. Nenhuma nova gravação ou aviso foi preparado.');
  const { proposto, assinaturaDestinos } = await resolverDestinosEntrega(ids);
  return { payload: { id_mestre: p.idMestre, assinatura: assinatura(p), carrada_codigo: atual.carrada.codigo,
    antes, ids, assinaturaDestinos },
    resumo: { acao: 'local_entrega_pedido', pedido: resumoPedido(p), carrada: atual.carrada,
      local_entrega_atual: antes, local_entrega_proposto: proposto,
      aviso_whatsapp: 'A confirmação usa a ação da coluna Entrega e pode enviar texto e áudio configurados ao cliente. Não envia avisos automáticos aos destinos nem altera volumes.',
      envio_em_lote: false } };
}
async function executarLocalEntrega(payload, { registrarProgresso }) {
  const p = await revalidar(payload);
  const atual = await carregarEntrega(p, payload.carrada_codigo);
  if (JSON.stringify(resumirLocalEntrega(atual)) !== JSON.stringify(payload.antes)) falhar('O local de entrega mudou após a prévia. Prepare novamente.');
  const destinos = await resolverDestinosEntrega(payload.ids);
  if (destinos.assinaturaDestinos !== payload.assinaturaDestinos) falhar('O cadastro dos destinos mudou após a prévia.');
  await registrarProgresso({ etapa: 'salvar_local_entrega', estado: 'iniciando' });
  const r = await controleWhatsapp.comFuncionalidade('progresso_local_entrega', () => progresso.salvarLocalEntrega({
    codigoCarrada: payload.carrada_codigo, numeroPedido: p.numero,
    transportadoraId: payload.ids.transportadora_id, redespachoTransportadoraId: payload.ids.redespacho_transportadora_id,
    agenciaRecebimentoCodigo: payload.ids.agencia_recebimento_codigo
  }));
  if (!r?.concluido || texto(r.numeroPedido) !== texto(p.numero) ||
      idEntrega(r.transportadoraId) !== payload.ids.transportadora_id ||
      idEntrega(r.redespachoTransportadoraId) !== payload.ids.redespacho_transportadora_id ||
      idEntrega(r.agenciaRecebimentoCodigo) !== payload.ids.agencia_recebimento_codigo) throw new Error('Vínculos sem confirmação de gravação.');
  const notificacao = avisoSeguro(r.notificacao), audio = avisoSeguro(r.audio);
  const parcial = [notificacao, audio].some(a => a && !a.success);
  await registrarProgresso({ etapa: 'salvar_local_entrega', estado: 'confirmado', notificacao, audio });
  return { status: parcial ? 'parcial' : 'entrega_associada', local_entrega_gravado: true,
    id_mestre: p.idMestre, numero: texto(p.numero), carrada_codigo: payload.carrada_codigo,
    local_entrega: destinos.proposto, notificacao, audio, volumes_alterados: false,
    entrega_whatsapp_confirmada: false,
    observacao: parcial ? 'Vínculos gravados; aviso não confirmado. Não repetir a gravação.' : 'Vínculos gravados pela rotina original.' };
}

module.exports = { buscarAgenciasRecebimento, consultarLocalEntrega, prepararLocalEntrega, executarLocalEntrega, prepararAlteracao, executarAlteracao, prepararCancelamento, executarCancelamento,
  prepararExpedicao, executarExpedicao };

