'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ler = arquivo => fs.readFileSync(path.join(__dirname, '..', arquivo), 'utf8');
const service = ler('src/services/legado/carradas-progresso/carradas-progresso.service.js');
const view = ler('views/legado/carradas/carradas-progresso.html');
const controller = ler('src/controllers/legado/carradas-progresso/carradas-progresso.controller.js');
const routes = ler('src/routes/legado/carradas-progresso/carradas-progresso.routes.js');

function ambienteService(rows) {
  const consultas = [];
  const pool = { query: async (sql, params) => {
    consultas.push({ sql, params });
    return { rows };
  }};
  const codigo = service.slice(service.indexOf('async function buscarUltimaEntregaTransportadora('),
    service.indexOf('async function buscarLocalEntregaPedido('));
  const buscar = new Function('pool', 'garantirTabelasModulo', 'criarErro',
    codigo + '\nreturn buscarUltimaEntregaTransportadora;')(
    pool, async () => {}, (m, statusCode) => Object.assign(new Error(m), { statusCode }));
  return { buscar, consultas };
}

test('consulta a combinação da entrega mais recente apenas da transportadora escolhida', async () => {
  const a = ambienteService([{ redespacho_transportadora_id: '40', agencia_recebimento_codigo: '55' }]);
  assert.deepEqual(await a.buscar('12'), { redespachoTransportadoraId: '40', agenciaRecebimentoCodigo: '55' });
  assert.equal(a.consultas.length, 1);
  assert.deepEqual(a.consultas[0].params, [12]);
  assert.match(a.consultas[0].sql, /WHERE transportadora_id = \$1/);
  assert.match(a.consultas[0].sql, /ORDER BY COALESCE\(updated_at, created_at\) DESC NULLS LAST/);
  assert.match(a.consultas[0].sql, /LIMIT 1/);
  assert.doesNotMatch(a.consultas[0].sql, /\b(?:INSERT|UPDATE|DELETE)\b/i);
});

test('preserva campos opcionais vazios da última entrega e lida com ausência de histórico', async () => {
  assert.deepEqual(await ambienteService([{ redespacho_transportadora_id: null, agencia_recebimento_codigo: 55 }]).buscar(12),
    { redespachoTransportadoraId: null, agenciaRecebimentoCodigo: 55 });
  assert.equal(await ambienteService([]).buscar(12), null);
  const a = ambienteService([]);
  await assert.rejects(a.buscar('12xyz'), { statusCode: 400 });
  assert.equal(a.consultas.length, 0);
});

function ambienteView() {
  const campo = (...opcoes) => ({ value: '', disabled: false, options: ['', ...opcoes].map(value => ({ value })) });
  const el = {
    selectTransportadora: campo('12', '13'),
    selectRedespachoTransportadora: campo('40', '41'),
    selectAgenciaRecebimento: campo('55', '56'),
    modalLocalEntregaBackdrop: { classList: { contains: () => true } },
    btnLocalEntregaSalvar: {}, btnLocalEntregaRemover: {}, feedbackLocalEntrega: {}
  };
  const estado = { localEntregaModal: { consultaUltimaEntrega: 0 } };
  const pendentes = [];
  const request = (url, options) => new Promise((resolve, reject) => pendentes.push({url, options, resolve, reject}));
  const codigo = view.slice(view.indexOf('    function bloquearSugestaoLocalEntrega('),
    view.indexOf('    async function exibirHistoricoLocalEntregaModal('));
  const sugerir = new Function('estado', 'el', 'request', 'setFeedback',
    codigo + '\nreturn sugerirUltimaEntregaTransportadora;')(
    estado, el, request, (campo, texto, tipo) => Object.assign(campo, { texto, tipo }));
  return { el, estado, pendentes, sugerir };
}

test('seleciona automaticamente os dois campos sem gravar e permite edição após a consulta', async () => {
  const a = ambienteView();
  a.el.selectTransportadora.value = '12';
  const p = a.sugerir();
  assert.equal(a.el.btnLocalEntregaSalvar.disabled, true);
  assert.match(a.pendentes[0].url, /\/transportadoras\/12\/ultima$/);
  a.pendentes[0].resolve({ redespachoTransportadoraId: 40, agenciaRecebimentoCodigo: '55' });
  await p;
  assert.equal(a.el.selectRedespachoTransportadora.value, '40');
  assert.equal(a.el.selectAgenciaRecebimento.value, '55');
  assert.equal(a.el.btnLocalEntregaSalvar.disabled, false);
  assert.equal(a.el.selectAgenciaRecebimento.disabled, false);
  assert.equal(a.pendentes.length, 1);
});

test('troca rápida de transportadora ignora a resposta anterior e remove opções obsoletas', async () => {
  const a = ambienteView();
  a.el.selectTransportadora.value = '12';
  const p1 = a.sugerir();
  a.el.selectTransportadora.value = '13';
  const p2 = a.sugerir();
  a.pendentes[1].resolve({ redespachoTransportadoraId: 41, agenciaRecebimentoCodigo: 999 });
  await p2;
  a.pendentes[0].resolve({ redespachoTransportadoraId: 40, agenciaRecebimentoCodigo: 55 });
  await p1;
  assert.equal(a.el.selectRedespachoTransportadora.value, '41');
  assert.equal(a.el.selectAgenciaRecebimento.value, '');
  assert.equal(a.el.btnLocalEntregaSalvar.disabled, false);
});

test('sem histórico ou em falha mantém campos vazios e permite preencher manualmente', async () => {
  const a = ambienteView();
  a.el.selectRedespachoTransportadora.value = '40';
  a.el.selectAgenciaRecebimento.value = '55';
  a.el.selectTransportadora.value = '12';
  const p1 = a.sugerir();
  a.pendentes[0].resolve(null);
  await p1;
  assert.equal(a.el.selectRedespachoTransportadora.value, '');
  assert.equal(a.el.selectAgenciaRecebimento.value, '');
  a.el.selectTransportadora.value = '13';
  const p2 = a.sugerir();
  a.pendentes[1].reject(new Error('offline'));
  await p2;
  assert.equal(a.el.feedbackLocalEntrega.tipo, 'error');
  assert.equal(a.el.btnLocalEntregaSalvar.disabled, false);
});

test('rota de consulta e evento de seleção estão conectados sem alterar a gravação', () => {
  assert.match(routes, /router\.get\('\/local-entrega\/transportadoras\/:transportadoraId\/ultima', controller\.buscarUltimaEntregaTransportadora\)/);
  assert.match(controller, /service\.buscarUltimaEntregaTransportadora\(req\.params\.transportadoraId\)/);
  assert.match(view, /el\.selectTransportadora\.addEventListener\('change', sugerirUltimaEntregaTransportadora\)/);
  assert.match(view, /if \(!numeroPedido \|\| estado\.localEntregaModal\.consultandoUltimaEntrega\) return;/);
});
