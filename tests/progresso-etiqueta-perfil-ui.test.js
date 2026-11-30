'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../views/legado/carradas/carradas-progresso.html'), 'utf8');
const functions = [
  'abrirModal', 'fecharModal', 'setFeedback', 'agendarPreviewEtiqueta', 'atualizarPreviewEtiqueta',
  'mensagemValidacaoPerfilEtiqueta', 'perfilSelecionadoEVinculadoAoPedido', 'atualizarEstadoBotoesEtiqueta',
  'executarAcaoEtiqueta', 'atualizarResumoEntregaEtiqueta', 'alertarErroEtiqueta', 'popularSelectEtiquetas',
  'selecionarPerfilEtiquetaModal', 'preencherCamposEtiquetaPorSelect', 'abrirModalEtiqueta'
];

function extractFunction(name) {
  const start = source.search(new RegExp(`^    (?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, `Função ${name} localizada`);
  const end = source.indexOf('\n    }', start);
  return source.slice(start, end + '\n    }'.length);
}

function payload(id = 1, numero = '100') {
  const etiquetas = [1, 2].map(value => ({
    id: value, apelido: `Loja ${value}`, nomeImpressao: `Cliente ${value}`, telefoneImpressao: '83999999999',
    cidadeImpressao: `Cidade ${value}`, ufImpressao: 'PB', textoEtiqueta: `Caixas ${value}`, logisticaSalva: true
  }));
  const perfil = etiquetas.find(item => item.id === id);
  return {
    pedido: { numero, cliente: { nome: 'Cadastro', cidade: 'Catolé do Rocha', uf: 'PB', telefonePrincipal: '83988888888' } },
    etiquetas,
    atual: { ...perfil, etiquetaClienteId: id, textoSnapshot: perfil.textoEtiqueta, confirmadoBoolean: false },
    localEntrega: { transportadoraId: id * 10, transportadoraNome: `Excursão ${id}`, agenciaRecebimentoNome: `Agência ${id}` },
    localEntregaAplicado: true
  };
}

function harness() {
  const requests = [], alerts = [], timers = new Map(), nodes = {};
  let nextTimer = 1, matrixLoads = 0;
  function node(id) {
    if (nodes[id]) return nodes[id];
    const classes = new Set();
    return nodes[id] = {
      id, value: '', textContent: '', innerHTML: '', disabled: false, src: '',
      classList: { add: value => classes.add(value), remove: value => classes.delete(value), contains: value => classes.has(value) },
      querySelectorAll: () => [node('fecharEtiqueta')]
    };
  }
  const ids = [
    'selectEtiquetas', 'inputEtiquetaApelido', 'inputEtiquetaNome', 'inputEtiquetaTelefone', 'inputEtiquetaCidade',
    'inputEtiquetaUf', 'textareaEtiquetaTexto', 'modalEtiquetaBackdrop', 'modalEtiquetaTitulo', 'modalEtiquetaSubtitulo',
    'btnEtiquetaSalvar', 'btnEtiquetaEnviar', 'btnEtiquetaExcluir', 'btnEtiquetaConfirmar', 'btnEtiquetaDesconfirmar',
    'etiquetaLocalEntregaResumo', 'etiquetaLocalEntregaAjuda', 'feedbackEtiqueta', 'statusEtiquetaGerenciadorPreview',
    'imgEtiquetaGerenciadorPreview'
  ];
  ids.forEach(node);
  const estado = { etiquetaModal: { pedidoNumero: '100', payload: payload(), ocupado: false, perfilSelecionado: '1' } };
  const context = vm.createContext({
    estado, el: nodes, CODIGO_CARRADA: '77',
    timerPreviewEtiqueta: null, sequenciaPreviewEtiqueta: 0, sequenciaAberturaEtiqueta: 0,
    window: { alert: message => alerts.push(message) },
    fecharBuscaCidadeEtiqueta() {}, escapeHtml: value => String(value), obterPedido: () => null,
    formatarNomeClienteExibicao: value => value, formatarMoeda: value => String(value), formatarDataHora: value => String(value),
    carregarMatriz: async () => { matrixLoads++; },
    setTimeout: callback => { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
    request: (url, options = {}) => {
      const call = { url, method: options.method || 'GET', body: options.body };
      requests.push(call);
      if (url.endsWith('/preview')) return Promise.resolve({ imagemDataUrl: 'data:image/png;base64,preview' });
      return new Promise((resolve, reject) => { Object.assign(call, { resolve, reject }); });
    }
  });
  vm.runInContext(functions.map(extractFunction).join('\n'), context);
  const run = code => vm.runInContext(code, context);
  const initialize = () => run('popularSelectEtiquetas(estado.etiquetaModal.payload)');
  const select = value => { node('selectEtiquetas').value = String(value); return run('executarAcaoEtiqueta(selecionarPerfilEtiquetaModal)'); };
  const flushTimers = async () => {
    for (const [id, callback] of [...timers]) { timers.delete(id); await callback(); }
  };
  return { nodes, context, estado, requests, alerts, timers, run, initialize, select, flushTimers, matrixLoads: () => matrixLoads };
}

test('preencher o seletor ao abrir não aplica nem altera o perfil salvo', async () => {
  const h = harness();
  const opening = h.run("abrirModalEtiqueta('100')");
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].method, 'GET');
  h.requests[0].resolve(payload());
  await opening;
  assert.equal(h.nodes.selectEtiquetas.value, '1');
  assert.equal(h.nodes.inputEtiquetaNome.value, 'Cliente 1');
  assert.match(h.nodes.etiquetaLocalEntregaResumo.textContent, /Excursão 1/);
  await h.flushTimers();
  assert.equal(h.requests.filter(call => !call.url.endsWith('/preview') && call.method !== 'GET').length, 0);
});

test('selecionar Novo perfil usa cadastro e mantém destino sem gravar', async () => {
  const h = harness(); h.initialize();
  const original = h.estado.etiquetaModal.payload.localEntrega;
  await h.select('__novo__');
  assert.equal(h.nodes.inputEtiquetaNome.value, 'Cadastro');
  assert.equal(h.nodes.inputEtiquetaCidade.value, 'Catolé do Rocha');
  assert.equal(h.nodes.inputEtiquetaApelido.value, '');
  assert.equal(h.estado.etiquetaModal.payload.localEntrega, original);
  assert.equal(h.requests.length, 0);
});

test('seleção aplica o perfil, atualiza o destino e renova a prévia', async () => {
  const h = harness(); h.initialize();
  const applying = h.select('2');
  assert.match(h.requests[0].url, /\/pedidos\/100\/etiqueta-perfil\/2\/aplicar$/);
  assert.equal(h.requests[0].method, 'POST');
  h.requests[0].resolve(payload(2));
  await applying;
  assert.equal(h.estado.etiquetaModal.payload.atual.etiquetaClienteId, 2);
  assert.equal(h.nodes.inputEtiquetaNome.value, 'Cliente 2');
  assert.match(h.nodes.etiquetaLocalEntregaResumo.textContent, /Excursão 2/);
  assert.match(h.nodes.etiquetaLocalEntregaResumo.textContent, /Agência 2/);
  assert.equal(h.matrixLoads(), 1);
  await h.flushTimers();
  assert.equal(h.nodes.imgEtiquetaGerenciadorPreview.src, 'data:image/png;base64,preview');
  assert.equal(h.requests.some(call => /whatsapp|etiqueta-perfil$/.test(call.url)), false);
});

test('perfil antigo informa que manteve o Local de entrega do pedido', async () => {
  const h = harness(); h.initialize();
  const applying = h.select('2');
  const returned = payload(2);
  returned.localEntregaAplicado = false;
  returned.localEntrega = payload(1).localEntrega;
  h.requests[0].resolve(returned);
  await applying;
  assert.match(h.nodes.feedbackEtiqueta.textContent, /Local de entrega foi mantido/);
  assert.match(h.nodes.etiquetaLocalEntregaResumo.textContent, /Excursão 1/);
});

test('falha ao selecionar restaura seletor e preserva dados editados', async () => {
  const h = harness(); h.initialize();
  h.nodes.inputEtiquetaNome.value = 'Nome digitado ainda não salvo';
  h.nodes.textareaEtiquetaTexto.value = 'Cuidado com as caixas';
  const original = h.estado.etiquetaModal.payload;
  const applying = h.select('2');
  h.requests[0].reject(new Error('Perfil indisponível'));
  await applying;
  assert.equal(h.nodes.selectEtiquetas.value, '1');
  assert.equal(h.nodes.inputEtiquetaNome.value, 'Nome digitado ainda não salvo');
  assert.equal(h.nodes.textareaEtiquetaTexto.value, 'Cuidado com as caixas');
  assert.equal(h.estado.etiquetaModal.payload, original);
  assert.equal(h.nodes.selectEtiquetas.disabled, false);
  assert.deepEqual(h.alerts, ['Perfil indisponível']);
});

test('aplicação bloqueia duplicidade, edição e fechamento até resposta', async () => {
  const h = harness(); h.initialize();
  h.nodes.modalEtiquetaBackdrop.classList.add('open');
  const applying = h.select('2');
  for (const id of ['selectEtiquetas', 'inputEtiquetaNome', 'btnEtiquetaSalvar', 'btnEtiquetaEnviar', 'btnEtiquetaConfirmar', 'btnEtiquetaExcluir', 'fecharEtiqueta']) {
    assert.equal(h.nodes[id].disabled, true, id);
  }
  h.run('fecharModal(el.modalEtiquetaBackdrop)');
  assert.equal(h.nodes.modalEtiquetaBackdrop.classList.contains('open'), true);
  await h.run('executarAcaoEtiqueta(selecionarPerfilEtiquetaModal)');
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve(payload(2)); await applying;
  assert.equal(h.nodes.selectEtiquetas.disabled, false);
  assert.equal(h.nodes.btnEtiquetaSalvar.disabled, false);
  h.run('fecharModal(el.modalEtiquetaBackdrop)');
  assert.equal(h.nodes.modalEtiquetaBackdrop.classList.contains('open'), false);
});

test('abertura antiga não substitui o pedido enquanto o perfil novo é aplicado', async () => {
  const h = harness();
  const oldOpening = h.run("abrirModalEtiqueta('100')");
  const newOpening = h.run("abrirModalEtiqueta('200')");
  h.requests[1].resolve(payload(1, '200')); await newOpening;
  const applying = h.select('2');
  h.requests[0].resolve(payload(1, '100')); await oldOpening;
  assert.equal(h.estado.etiquetaModal.pedidoNumero, '200');
  assert.equal(h.nodes.selectEtiquetas.disabled, true);
  h.requests[2].resolve(payload(2, '200')); await applying;
  assert.equal(h.estado.etiquetaModal.payload.pedido.numero, '200');
  assert.equal(h.nodes.inputEtiquetaNome.value, 'Cliente 2');
});
