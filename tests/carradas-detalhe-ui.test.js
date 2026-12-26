'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '../views/legado/carradas/carradas-detalhe.html'), 'utf8');
const detalhe = '/api/legado/carradas/1719';
const vizinhas = detalhe + '/vizinhas';
const destinos = detalhe + '/carradas-disponiveis?dias=120';
const indicadores = '/api/legado/carradas-progresso/1719?indicadores=1';
const identidade = { numero: '0010', saida: 52, empresa: -1, pdv: 0 };
const pedido = {
  ...identidade, cliente: { nome: 'Cliente de teste' }, total: 180, pedidoPronto: true,
  itens: [{ descricao: 'Panela', quantidade: 6, preco: 30, subtotal: 180 }]
};
const pagamento = { ...identidade, fases: { PAGAMENTO_QUITADO: { saldoRestante: 123, concluido: false } } };

async function abrir(t, pedidos = [pedido]) {
  const chamadas = [];
  const pendentes = new Map();
  const dom = new JSDOM(html, {
    url: 'https://teste.invalid/carradas/detalhe?codigo=1719',
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      window.fetch = (url, { method = 'GET' } = {}) => {
        chamadas.push(method === 'GET' ? url : method + ' ' + url);
        return new Promise(resolve => pendentes.set(url, resolve));
      };
    }
  });
  t.after(() => dom.window.close());
  async function responder(url, data, ok = true) {
    assert.ok(pendentes.has(url), 'Requisição esperada para ' + url);
    pendentes.get(url)({ ok, json: async () => ({ success: ok, data }) });
    pendentes.delete(url);
    await new Promise(resolve => setImmediate(resolve));
  }
  await responder(detalhe, { codigo: 1719, data: '2026-12-24T00:00:00Z', pedidos });
  return { chamadas, responder, buscar: seletor => dom.window.document.querySelector(seletor) };
}

test('detalhe mostra pedidos e totais imediatamente e preserva a seleção ao receber pagamentos', async t => {
  const { chamadas, responder, buscar } = await abrir(t);
  assert.match(buscar('#conteudo').textContent, /Pedido 0010/);
  assert.match(buscar('.resumo-grid').textContent, /Quantidade de itens\s+6/);
  assert.match(buscar('.resumo-grid').textContent, /R\$\s*180,00/);
  assert.deepEqual([...chamadas].sort(), [detalhe, indicadores, vizinhas].sort());

  buscar('.btn-mudar-carrada').click();
  await responder(destinos, [{ codigo: 1720, data: '2026-12-25T00:00:00Z' }]);
  const selecao = '.pedido-acoes select';
  const semMensagem = '.pedido-acoes input[type="checkbox"]';
  buscar(selecao).value = '1720';
  buscar(semMensagem).click();
  await responder(indicadores, { pedidos: [pagamento] });
  assert.match(buscar('.pedido-titulo').textContent, /FALTA PAGAR\s+R\$\s*123,00/);
  assert.equal(buscar(selecao).value, '1720');
  assert.equal(buscar(semMensagem).checked, true);

  await responder(vizinhas, { anterior: 1718, proxima: 1720 });
  assert.equal(buscar('#btnCarradaAnterior').disabled, false);
  assert.equal(buscar('#btnProximaCarrada').disabled, false);
  assert.deepEqual(chamadas.sort(), [detalhe, indicadores, vizinhas, destinos].sort());
});

test('falha ao consultar carradas vizinhas mantém pedidos e totais visíveis', async t => {
  const { responder, buscar } = await abrir(t);
  await responder(indicadores, { pedidos: [pagamento] });
  await responder(vizinhas, null, false);
  assert.match(buscar('#conteudo').textContent, /Pedido 0010/);
  assert.match(buscar('.resumo-grid').textContent, /R\$\s*180,00/);
  assert.equal(buscar('#btnCarradaAnterior').disabled, true);
  assert.equal(buscar('#btnProximaCarrada').disabled, true);
});

test('pedidos de mesmo número recebem seus próprios pagamentos mesmo fora de ordem', async t => {
  const { responder, buscar } = await abrir(t, [pedido, { ...pedido, saida: 53 }, { ...pedido, saida: 54 }]);
  const quitado = { ...identidade, saida: 53, fases: { PAGAMENTO_QUITADO: { saldoRestante: 0, concluido: true } } };
  await responder(indicadores, { pedidos: [quitado, pagamento] });
  const titulos = buscar('#conteudo').querySelectorAll('.pedido-titulo');
  assert.match(titulos[0].textContent, /123,00/);
  assert.match(titulos[1].textContent, /QUITADO/);
  assert.match(titulos[2].textContent, /Pagamento indisponível/i);
});
