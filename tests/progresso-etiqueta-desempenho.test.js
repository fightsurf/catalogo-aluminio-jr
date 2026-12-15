'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const ler = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const service = ler('src/services/legado/carradas-progresso/carradas-progresso.service.js');
const status = ler('src/services/legado/carradas-progresso/carradas-status-resumo.service.js');
const view = ler('views/legado/carradas/carradas-progresso.html');
const trecho = (fonte, inicio, fim) => fonte.slice(fonte.indexOf(inicio), fonte.indexOf(fim, fonte.indexOf(inicio) + inicio.length));

function ambienteStatus({ pendente = false, pago = true, posVenda = true } = {}) {
  let consultas = 0, consultasCarrada = 0;
  const pedidos = [{ numero: '01', saida: 1, dataExpedicao: '2026-12-15' }, { numero: '02', saida: 2, dataExpedicao: '2026-12-15' }];
  const carrada = { codigo: 7, pedidos };
  const chaves = pedidos.map(p => String(p.saida));
  const booleanMap = new Map(chaves.map(id => [id, new Set(['EM_PRODUCAO','PEDIDO_PRONTO','QTDE_VOLUMES','VIDEO_FEITO','QUER_NOTA_FISCAL', ...(posVenda ? ['LIGACAO_POS_VENDA'] : [])])]));
  const deps = {
    parseCodigoCarrada: Number, buscarCarradaDoLegado: async () => { consultasCarrada++; return carrada; },
    tabelasProgressoExistem: async () => true,
    buscarResumoBooleanosConcluidosDosPedidos: async () => booleanMap,
    buscarResumoEtiquetasConfirmadasDosPedidos: async () => new Set(pendente ? ['1'] : chaves),
    buscarResumoLocalEntregaDosPedidos: async () => new Set(chaves),
    criarChavePedido: p => String(p.saida), limparTexto: v => String(v || ''),
    pagamentosService: { buscarPedidoComPagamentos: async () => { consultas++; return { pago }; } },
    calcularPagamentoQuitado: v => v.pago,
    STATUS_INCOMPLETA: 'incompleta', STATUS_SEMICOMPLETA: 'semicompleta', STATUS_COMPLETA: 'completa'
  };
  const fn = new Function(...Object.keys(deps), trecho(status, 'async function calcularStatusCarrada(', 'async function recalcularStatusCarrada(') + '\nreturn calcularStatusCarrada;')(...Object.values(deps));
  return { fn, carrada, get consultas() { return consultas; }, get consultasCarrada() { return consultasCarrada; } };
}
test('carrada incompleta não consulta pagamentos e reaproveita a carrada carregada', async () => {
  const a = ambienteStatus({ pendente: true });
  assert.equal((await a.fn(7, { carrada: a.carrada })).statusLinha, 'incompleta');
  assert.equal(a.consultas, 0);
  assert.equal(a.consultasCarrada, 0);
});
test('carrada potencialmente completa mantém verificação dos pagamentos e pós-venda', async () => {
  for (const [opts, esperado] of [[{}, 'completa'], [{ pago: false }, 'incompleta'], [{ posVenda: false }, 'semicompleta']]) {
    const a = ambienteStatus(opts);
    assert.equal((await a.fn(7)).statusLinha, esperado);
    assert.equal(a.consultas, 2);
    assert.equal(a.consultasCarrada, 1);
  }
});
test('cache de PNG reutiliza somente o mesmo conteúdo e limita a compressão sem perdas', async () => {
  let geradas = 0;
  const gerar = new Function('createHash', 'montarSvgEtiquetaImpressao', 'sharp',
    trecho(service, 'const cacheImagensEtiqueta = new Map();', 'async function montarDadosEtiquetaImpressao(') + '\nreturn gerarImagemEtiquetaImpressao;')(
    createHash, data => data.svg, buffer => ({ png: ({ compressionLevel }) => {
      assert.equal(compressionLevel, 5);
      return { toBuffer: async () => { geradas++; return buffer; } };
    }}));
  assert.equal(String(await gerar({svg: 'A'})), 'A');
  assert.equal(String(await gerar({svg: 'A'})), 'A');
  assert.equal(geradas, 1);
  assert.equal(String(await gerar({svg: 'B'})), 'B');
  assert.equal(geradas, 2);
});
function ambienteEnvio({ timeout = false, erroRegistro = false } = {}) {
  let chamadas = 0, updates = 0;
  const registros = [];
  const deps = {
    montarDadosEtiquetaImpressao: async () => ({ codigoCarrada: 7, numeroPedido: '01', telefoneWhatsapp: '123', nomeClientePedido: 'Teste' }),
    gerarImagemEtiquetaImpressao: async () => Buffer.from('imagem'),
    whatsappService: { enviarImagem: async (_, options) => {
      chamadas++; assert.equal(options.timeoutMs, 30000);
      if (timeout) throw Object.assign(new Error('timeout'), { code: 'ZAPI_TIMEOUT' });
      return { telefone: '123', zapi: { id: 'teste' } };
    }},
    registrarNotificacao: async v => { registros.push(v); if (erroRegistro) throw new Error('db'); },
    pool: { query: async sql => { updates++; assert.match(sql, /RETURNING enviado_em/); return { rows: [{ enviado_em: 'agora', confirmado_boolean: false }] }; } },
    recalcularStatusAposSalvarEtiqueta: async () => {},
    console: { warn() {}, info() {} }
  };
  const fn = new Function(...Object.keys(deps), trecho(service, 'async function enviarEtiquetaImpressaoWhatsapp(', 'async function buscarDadosEtiquetaPedido(') + '\nreturn enviarEtiquetaImpressaoWhatsapp;')(...Object.values(deps));
  return { fn, registros, get chamadas() { return chamadas; }, get updates() { return updates; } };
}
test('envio bem sucedido retorna estado suficiente para atualizar a linha', async () => {
  const a = ambienteEnvio();
  const data = await a.fn({ mensagemResumida: true });
  assert.equal(data.notificacao.success, true);
  assert.equal(data.atualizacaoEtiqueta.enviadoEm, 'agora');
  assert.equal(a.chamadas, 1);
  assert.equal(a.updates, 1);
});
test('timeout não reenvia nem marca como enviado', async () => {
  const a = ambienteEnvio({ timeout: true });
  const data = await a.fn({});
  assert.equal(data.notificacao.incerto, true);
  assert.equal(data.notificacao.success, false);
  assert.equal(a.chamadas, 1);
  assert.equal(a.updates, 0);
});
test('falha do registro após aceitação não transforma envio em falha', async () => {
  const a = ambienteEnvio({ erroRegistro: true });
  const data = await a.fn({});
  assert.equal(data.notificacao.success, true);
  assert.equal(data.notificacao.registroPendente, true);
  assert.equal(a.chamadas, 1);
  assert.equal(a.updates, 1);
});
test('salvar, enviar e confirmar não recarregam a matriz nem o histórico do pedido', () => {
  for (const [ini, fim] of [['async function salvarPerfilEtiquetaModal(', 'async function excluirPerfilEtiquetaModal('], ['async function enviarEtiquetaModal(', 'async function confirmarEtiquetaModal('], ['async function confirmarEtiquetaModal(', 'async function carregarTransportadoras(']]) {
    const bloco = trecho(view, ini, fim);
    assert.ok(bloco.length);
    assert.doesNotMatch(bloco, /carregarMatriz\(/);
    assert.match(bloco, /aplicarEtiquetaNoEstado\(/);
  }
  assert.doesNotMatch(trecho(view, 'async function enviarEtiquetaModal(', 'async function confirmarEtiquetaModal('), /\/etiqueta-volumes`/);
});


test('atualização local da confirmação altera a impressora e preserva os dados e outras fases', () => {
  const pedido = { numero: '01', fases: { ETIQUETA_VOLUMES: { apelido: 'Perfil', concluido: false }, PAGAMENTO_QUITADO: { concluido: true } } };
  const link = {};
  const botao = { dataset: { numeroPedido: '01' }, classList: { toggle() {} }, parentElement: { querySelector: () => link } };
  const impressora = { dataset: { imprimirPedido: '01' }, setAttribute() {} };
  const el = { tbodyMatriz: { querySelectorAll: seletor => seletor.includes('imprimir') ? [impressora] : [botao] } };
  let totais = 0;
  const aplicar = new Function('obterPedido','el','tituloCelulaEspecial','subtituloCelulaEspecial','escapeHtml','recalcularTotaisFasesLocalmente','renderCardsFases',
    trecho(view, '    function aplicarEtiquetaNoEstado(', '    function perfilEtiquetaSemAlteracoes(') + '\nreturn aplicarEtiquetaNoEstado;')(
    () => pedido, el, () => 'Confirmado', () => 'Data', String, () => totais++, () => {});
  aplicar('01', { confirmadoBoolean: true, confirmadoPeloCliente: true, confirmadoEm: 'agora' }, { parcial: true });
  assert.equal(pedido.fases.ETIQUETA_VOLUMES.apelido, 'Perfil');
  assert.equal(pedido.fases.ETIQUETA_VOLUMES.concluido, true);
  assert.equal(impressora.disabled, false);
  assert.equal(pedido.fases.PAGAMENTO_QUITADO.concluido, true);
  aplicar('01', { confirmadoBoolean: true, confirmadoPeloCliente: false }, { parcial: true });
  assert.equal(pedido.fases.ETIQUETA_VOLUMES.concluido, true);
  assert.equal(impressora.disabled, true);
  assert.equal(totais, 2);
});
