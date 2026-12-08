'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { analisarNfeXml } = require('../src/services/fiscal/nfeXml.service');
const { criarXmlFicticio } = require('./helpers/fiscalNfe.fixture');

const html = fs.readFileSync(path.join(__dirname, '../views/fiscal/nfe.html'), 'utf8');
const script = fs.readFileSync(path.join(__dirname, '../public/js/fiscal-preparacao.js'), 'utf8');
const BASE = '/api/fiscal/nfe/preparacao';
const clone = value => JSON.parse(JSON.stringify(value));
const flush = async () => { await new Promise(setImmediate); await new Promise(setImmediate); };
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => clone(body) });

function empresaFicticia() {
  return { id: 1, versao: 3, ambiente: '2', status: 'rascunho', atualizadoEm: '2026-12-01T12:00:00Z', dados: {
    cnpj: '11111111111111', razaoSocial: 'EMPRESA FICTICIA SALVA', nomeFantasia: 'EXEMPLO', ie: '000000000000', crt: '1',
    endereco: { logradouro: 'RUA FICTICIA', numero: '10', complemento: null, bairro: 'EXEMPLO', codigoMunicipio: '3550308', municipio: 'São Paulo', uf: 'SP', cep: '00000000' },
    serieHomologacao: '17', numeroInicialHomologacao: '900', regimeIbsCbs: 'regular', vigenciaInicio: '2027-01-01',
  } };
}

async function mount(t, options = {}) {
  const dom = new JSDOM(html, { url: 'https://app.exemplo.test/fiscal/nfe', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom;
  window.HTMLElement.prototype.scrollIntoView = function () {};
  const store = { emitente: options.emitente === undefined ? empresaFicticia() : options.emitente, vinculos: options.vinculos || [] };
  const calls = [];
  window.fetch = async (url, request = {}) => {
    const call = { url: String(url), ...request, payload: request.body ? JSON.parse(request.body) : null };
    calls.push(call);
    if (options.handle) { const custom = await options.handle(call, store); if (custom) return custom; }
    if (call.url === BASE + '/' && (!call.method || call.method === 'GET')) return response({ ok: true, ...store, pendencias: [{ codigo: 'EMISSAO', mensagem: 'Emissão ainda indisponível.' }], limites: { emissaoHabilitada: false, certificadoConfigurado: false } });
    if (call.url.startsWith(BASE + '/produtos?')) return response({ ok: true, produtos: options.produtos || [{ id: 88, nome: 'PRODUTO FICTICIO DO CATALOGO', itemLegado: '501' }] });
    if (call.url === BASE + '/emitente' && call.method === 'PUT') {
      store.emitente = { ...empresaFicticia(), versao: (store.emitente?.versao ?? 0) + 1, dados: call.payload.dados };
      return response({ ok: true, emitente: store.emitente });
    }
    if (call.url.startsWith(BASE + '/vinculos/') && call.method === 'PUT') {
      const codigoExterno = decodeURIComponent(call.url.slice((BASE + '/vinculos/').length));
      const item = { id: 1, versao: call.payload.versao + 1, codigoExterno, produtoId: call.payload.produtoId,
        produtoNome: 'PRODUTO FICTICIO DO CATALOGO', itemLegado: '501', produtoDisponivel: true, perfil: call.payload.perfil, status: 'pendente_revisao' };
      store.vinculos = [...store.vinculos.filter(v => v.codigoExterno !== codigoExterno), item];
      return response({ ok: true, vinculo: item });
    }
    throw new Error('Requisição inesperada: ' + call.url);
  };
  window.eval(script);
  await flush();
  return {
    window, document: window.document, calls, store,
    field: name => window.document.getElementById('empresaFiscalForm').elements.namedItem(name),
    emitXml: value => window.dispatchEvent(new window.CustomEvent('fiscal:xml-analisado', { detail: value })),
    clearXml: () => window.dispatchEvent(new window.CustomEvent('fiscal:xml-limpo')),
    submit: () => window.document.getElementById('empresaFiscalForm').dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true })),
  };
}
function analiseFicticia() { return analisarNfeXml(Buffer.from(criarXmlFicticio())); }
function writes(ui) { return ui.calls.filter(call => call.method === 'PUT'); }

test('preparação carrega rascunho salvo sem gravar e mantém emissão indisponível', async t => {
  const ui = await mount(t);
  assert.equal(ui.field('razaoSocial').value, 'EMPRESA FICTICIA SALVA');
  assert.equal(ui.field('serieHomologacao').value, '17');
  assert.equal(ui.field('numeroInicialHomologacao').value, '900');
  assert.equal(ui.document.getElementById('empresaFiscalCampos').disabled, false);
  assert.equal(writes(ui).length, 0);
  assert.match(ui.document.getElementById('preparacaoPendencias').textContent, /indisponível/);
});

test('XML só preenche empresa por ação explícita e preserva série, numeração e regime IBS/CBS', async t => {
  const ui = await mount(t);
  const a = analiseFicticia();
  a.intermediador = { CNPJ: '22222222222222' };
  a.responsavelTecnico = { CNPJ: '33333333333333' };
  ui.emitXml(a);
  assert.equal(ui.field('razaoSocial').value, 'EMPRESA FICTICIA SALVA');
  assert.equal(writes(ui).length, 0);
  ui.document.getElementById('preencherEmpresaXml').click();
  assert.equal(ui.field('razaoSocial').value, 'EMITENTE FICTICIO');
  assert.equal(ui.field('serieHomologacao').value, '17');
  assert.equal(ui.field('numeroInicialHomologacao').value, '900');
  assert.equal(ui.field('regimeIbsCbs').value, 'regular');
  assert.equal(writes(ui).length, 0);
  ui.submit(); await flush();
  const write = writes(ui)[0];
  assert.equal(write.payload.versao, 3);
  assert.equal(write.payload.dados.razaoSocial, 'EMITENTE FICTICIO');
  assert.equal(write.headers['X-Fiscal-Request'], '1');
  assert.equal(write.credentials, 'same-origin');
  assert.equal('intermediador' in write.payload.dados, false);
  assert.equal('responsavelTecnico' in write.payload.dados, false);
  assert.equal('ambiente' in write.payload.dados, false);
});

test('vínculo exige busca e seleção do catálogo e envia só perfil observado com versões', async t => {
  const ui = await mount(t);
  ui.emitXml(analiseFicticia());
  const row = ui.document.querySelector('.fiscal-product');
  const save = row.querySelector('.actions button');
  assert.equal(save.disabled, true);
  row.querySelector('input').value = 'produto';
  row.querySelector('.fiscal-product-search button').click(); await flush();
  assert.equal(save.disabled, true);
  row.querySelector('.fiscal-product-results button').click();
  assert.equal(save.disabled, false);
  assert.equal(writes(ui).length, 0);
  save.click(); await flush();
  const write = writes(ui)[0];
  assert.equal(write.url, BASE + '/vinculos/000123');
  assert.equal(write.payload.produtoId, 88);
  assert.equal(write.payload.emitenteVersao, 3);
  assert.equal(write.payload.versao, 0);
  assert.equal(write.payload.perfil.ncm, '00000000');
  assert.equal(write.payload.perfil.cClassTribObservada, '000001');
  assert.equal(write.payload.perfil.fonteSha256.length, 64);
  assert.equal('valorUnitario' in write.payload.perfil, false);
  assert.equal('destinatario' in write.payload.perfil, false);
  assert.match(row.textContent, /pendentes de revisão/);
});

test('409 preserva edição e recarregar mostra mudanças sem apagar os campos do usuário', async t => {
  let first = true;
  const ui = await mount(t, { handle(call, store) {
    if (call.url === BASE + '/emitente' && first) {
      first = false;
      store.emitente = { ...store.emitente, versao: 4, dados: { ...store.emitente.dados, razaoSocial: 'EDICAO CONCORRENTE FICTICIA' } };
      return response({ ok: false, erro: 'Versão alterada.' }, 409);
    }
  } });
  ui.field('razaoSocial').value = 'MINHA EDICAO FICTICIA';
  ui.field('razaoSocial').dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  ui.submit(); await flush();
  assert.equal(ui.field('razaoSocial').value, 'MINHA EDICAO FICTICIA');
  assert.match(ui.document.getElementById('empresaFiscalMensagem').textContent, /preservados/);
  ui.document.getElementById('recarregarPreparacao').click(); await flush();
  assert.equal(ui.field('razaoSocial').value, 'MINHA EDICAO FICTICIA');
  assert.match(ui.document.getElementById('empresaAlteracoesLista').textContent, /EDICAO CONCORRENTE FICTICIA/);
  ui.submit(); await flush();
  assert.equal(writes(ui)[1].payload.versao, 4);
});

test('XML de CNPJ diferente impede vínculo mesmo quando já havia produto selecionado', async t => {
  const ui = await mount(t, { vinculos: [{ id: 1, versao: 2, codigoExterno: '000123', produtoId: 88, produtoNome: 'FICTICIO', produtoDisponivel: true, perfil: {} }] });
  const a = analiseFicticia(); a.emitente.cnpj = '22222222222222';
  ui.emitXml(a);
  const row = ui.document.querySelector('.fiscal-product');
  assert.match(row.querySelector('.fiscal-product-selection').textContent, /FICTICIO/);
  assert.equal(row.querySelector('.actions button').disabled, true);
  assert.match(ui.document.getElementById('vinculosFiscalMensagem').textContent, /CNPJ.*diferente/);
  assert.equal(writes(ui).length, 0);
});

test('trocar ou limpar XML descarta resultados de busca antigos e preserva o cadastro da empresa', async t => {
  let complete;
  let searchCount = 0;
  const ui = await mount(t, { handle(call) {
    if (call.url.startsWith(BASE + '/produtos?') && searchCount++ === 0) return new Promise(resolve => { complete = resolve; });
  } });
  ui.emitXml(analiseFicticia());
  const old = ui.document.querySelector('.fiscal-product');
  old.querySelector('input').value = 'produto'; old.querySelector('.fiscal-product-search button').click();
  await flush();
  const next = analiseFicticia(); next.itens[0].codigo = '000999'; next.itens[0].descricao = 'OUTRO PRODUTO FICTICIO';
  ui.emitXml(next);
  complete(response({ ok: true, produtos: [{ id: 55, nome: 'RESULTADO ANTIGO', itemLegado: null }] }));
  await flush();
  assert.equal(ui.document.getElementById('produtosXmlPreparacao').textContent.includes('RESULTADO ANTIGO'), false);
  assert.match(ui.document.getElementById('produtosXmlPreparacao').textContent, /OUTRO PRODUTO/);
  ui.clearXml();
  assert.equal(ui.document.querySelectorAll('.fiscal-product').length, 0);
  assert.equal(ui.field('razaoSocial').value, 'EMPRESA FICTICIA SALVA');
  assert.equal(ui.document.getElementById('preencherEmpresaXml').disabled, true);
  assert.equal(writes(ui).length, 0);
});

test('nomes vindos de XML e catálogo são texto, sem criar HTML executável', async t => {
  const hostile = '<img src=x onerror="window.fiscalXss=true">';
  const ui = await mount(t, { produtos: [{ id: 88, nome: hostile, itemLegado: null }] });
  const a = analiseFicticia(); a.itens[0].descricao = hostile; a.emitente.nome = hostile;
  ui.emitXml(a); ui.document.getElementById('preencherEmpresaXml').click();
  assert.equal(ui.field('razaoSocial').value, hostile);
  const row = ui.document.querySelector('.fiscal-product');
  assert.equal(row.querySelector('h3').textContent, hostile);
  row.querySelector('input').value = 'produto'; row.querySelector('.fiscal-product-search button').click(); await flush();
  assert.match(row.querySelector('.fiscal-product-results').textContent, /<img/);
  assert.equal(ui.document.querySelectorAll('img').length, 0);
  assert.equal(ui.window.fiscalXss, undefined);
});

test('vínculo antigo com produto indisponível não é selecionado automaticamente', async t => {
  const ui = await mount(t, { vinculos: [{ id: 1, versao: 5, codigoExterno: '000123', produtoId: null, produtoNome: null, produtoDisponivel: false, perfil: {} }] });
  ui.emitXml(analiseFicticia());
  const row = ui.document.querySelector('.fiscal-product');
  assert.equal(row.querySelector('.actions button').disabled, true);
  assert.match(row.querySelector('.fiscal-product-selection').textContent, /Nenhum produto/);
  assert.match(ui.document.getElementById('vinculosSalvosLista').textContent, /indisponível/);
});
