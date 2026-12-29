'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { calcularHoras } = require('../src/services/funcionario/salarios-calculo');
const html = fs.readFileSync(path.resolve(__dirname, '../views/funcionario/salarios.html'), 'utf8');
const dia = '2026-12-29';
const pausa = () => new Promise(resolve => setImmediate(resolve));

test('salários • navegação e lançamentos pelas seis etapas do WAR', async t => {
  const funcionario = { funcionario:7, nome:'Ana <b>Silva</b>', ativo:true };
  const pedido = { numero:'0020201', cliente:'<img src=x>', data:dia, total:100.50 };
  const gravacoes = [];
  let folha = null;
  async function responder(url, opcoes) {
    let dados;
    if (opcoes.method === 'POST') {
      const op = JSON.parse(opcoes.body);
      gravacoes.push(op);
      if (url === '/api/salarios/7/abrir') {
        folha = { data:dia, versao:1, itens:[{ tipo:'base', descricao:'Salário bruto', valor:1800 }], horas:null, total:1800 };
      } else {
        assert.equal(url, '/api/salarios/7/' + dia);
        assert.equal(op.versao, folha.versao);
        if (op.operacao === 'insereRegistro') folha.itens.push(op.item);
        if (op.operacao === 'excluiRegistro') folha.itens.splice(op.indice,1);
        if (op.operacao === 'calculaHoras') folha.horas = calcularHoras(op.horas);
        if (op.operacao === 'excluiRegistroSalarioHoras') folha.horas = null;
        folha.total = folha.itens.reduce((s,i) => s + i.valor, 0);
        folha.versao++;
      }
      dados = folha;
    } else if (url === '/api/funcionarios?ativo=true') dados = [funcionario];
    else if (url === '/api/funcionarios/7') dados = funcionario;
    else if (url === '/api/salarios/pedidos/' + pedido.numero) dados = pedido;
    else if (url === '/api/salarios/7') dados = { hoje:dia, datas:folha ? [folha] : [] };
    else if (url === '/api/salarios/7/' + dia) dados = folha;
    else throw new Error('Rota inesperada: ' + url);
    return { ok:true, json:async () => structuredClone(dados) };
  }
  let doc;
  const campo = nome => doc.querySelector('[name="' + nome + '"]');
  const link = texto => [...doc.links].find(a => a.textContent === texto);
  const conferir = async () => {
    await pausa();
    assert.equal(doc.querySelector('#erro').textContent, '');
  };
  async function abrir(url) {
    const dom = new JSDOM(html, { url, runScripts:'outside-only' });
    t.after(() => dom.window.close());
    doc = dom.window.document;
    dom.window.fetch = responder;
    dom.window.eval(doc.querySelector('script').textContent);
    await conferir();
  }
  await abrir('https://test.invalid/salarios');
  assert.equal(campo('funcionarioSelect').options.length, 1);
  assert.equal(campo('funcionarioSelect').value, '7');
  assert.equal(campo('funcionarioSelect').selectedOptions[0].text, funcionario.nome);
  await abrir('https://test.invalid/salarios?etapa=etapa2&funcionarioSelect=7');
  const abrirData = link('Abrir nova data para salário');
  abrirData.click();
  abrirData.click();
  await conferir();
  assert.equal(gravacoes.length, 1);
  await abrir(link('29/12/2026').href);
  campo('descricaoRegistro').value = '<img src=x>';
  campo('valorRegistro').value = '-20,50';
  campo('formSalario').requestSubmit();
  await conferir();
  assert.deepEqual(gravacoes.at(-1).item, { tipo:'manual', descricao:'<img src=x>', valor:-20.5 });
  assert.equal(doc.querySelector('img'), null);
  [...doc.links].filter(a => a.textContent === 'Excluir')[1].click();
  await conferir();
  assert.equal(gravacoes.at(-1).indice, 1);
  await abrir(link('Próximo').href);
  campo('numeroPedido').value = pedido.numero;
  campo('formNumeroPedido').requestSubmit();
  await conferir();
  assert.equal(doc.querySelector('img'), null);
  link('Adicionar pedido').click();
  await conferir();
  assert.deepEqual(gravacoes.at(-1).item, { tipo:'pedido', numero:pedido.numero, descricao:'Compra ' + pedido.numero, valor:-100.5 });
  await abrir(link('Próximo').href);
  campo('valorDesconto').value = '120.55';
  campo('formSalario').requestSubmit();
  await conferir();
  assert.deepEqual(gravacoes.at(-1).item, { tipo:'inss', descricao:'INSS', valor:-120.55 });
  await abrir(link('Próximo').href);
  for (const nome of ['dataInicialInput','dataFinalInput']) {
    campo(nome).value = '29122026';
    campo(nome).dispatchEvent(new doc.defaultView.Event('input'));
    assert.equal(campo(nome).value, '29/12/2026');
  }
  campo('horasTrabalhadasInput').value = '9';
  campo('minutosTrabalhadosInput').value = '10';
  campo('minutosExtras1TrabalhadosInput').value = '20';
  campo('valorHoraExtraInput').value = '20';
  campo('formCalculaHoras').requestSubmit();
  await conferir();
  assert.equal(folha.horas.valorExtra,10);
  assert.match(doc.body.textContent, /Hora extra a ser paga/);
  const totalGravacoes = gravacoes.length;
  campo('formCalculaHoras').requestSubmit();
  await conferir();
  assert.equal(campo('formCalculaHoras'), null);
  assert.equal(gravacoes.length, totalGravacoes);
  await abrir(link('Finalizar').href);
  assert.match(doc.body.textContent, /Resumo do pagamento de Salário/);
  assert.match(doc.body.textContent, /9\.17 h/);
  assert.match(doc.body.textContent, /Ana <b>Silva<\/b>/);
  assert.match(doc.body.textContent, /1\.578,95/);
  assert.equal(link('Excluir'), undefined);
  await abrir(doc.links[1].href);
  assert.equal(gravacoes.length, totalGravacoes);
  assert.equal(campo('formCalculaHoras'), null);
  link('Excluir e recalcular horas').click();
  await conferir();
  assert.ok(campo('formCalculaHoras'));
});
