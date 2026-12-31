'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { setImmediate: proximoTurno } = require('node:timers/promises');

const html = readFileSync(join(__dirname, '../views/legado/pagamentos/pagamentos-distribuir.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function abrirTela(responder, search = '?favorecido=123') {
  const chamadas = [];
  const elementos = {};
  const contexto = {
    URLSearchParams,
    window: { location: { search }, scrollTo() {} },
    document: {
      querySelectorAll: () => [],
      getElementById: id => elementos[id] ??= {
        style: {}, value: '', innerHTML: '', addEventListener() {}, querySelectorAll: () => []
      }
    },
    PedidoRequisicao: { criar: () => ({ obter: () => null }) },
    fetch: async (url, opcoes) => {
      chamadas.push([opcoes?.method || 'GET', url]);
      return responder(url);
    }
  };
  vm.runInNewContext(script, contexto);
  return { chamadas, elementos, selecionarCliente: contexto.selecionarCliente };
}

function resposta(dados, status = 200) {
  return { ok: status < 400, status, json: async () => dados };
}

function pedidos(favorecido, nome, saldoRestante) {
  const cliente = { favorecido, nome };
  return resposta({ success: true, data: [
    { cliente, favorecido, numero: 'PED-' + favorecido, saida: favorecido, saldoRestante }
  ] });
}

test('link direto consulta uma vez e identifica o cliente mesmo com todos os pedidos quitados', async () => {
  const { chamadas, elementos } = abrirTela(() => pedidos(123, 'Ana', 0));
  await proximoTurno();
  assert.deepEqual(chamadas, [['GET', '/api/legado/pagamentos/pedidos/por-cliente/123']]);
  assert.match(elementos.clienteSelecionado.innerHTML, /Ana/);
  assert.doesNotMatch(elementos.tbodyPedidos.innerHTML, /PED-123/);
});

test('mostra a mensagem de erro recebida no formato legado', async () => {
  const { elementos } = abrirTela(() => resposta({ sucesso: false, mensagem: 'Consulta indisponível' }, 500));
  await proximoTurno();
  assert.match(elementos.status.textContent, /Consulta indisponível/);
});

test('ao receber pedidos de outro cliente mantém a confirmação bloqueada', async () => {
  const { elementos } = abrirTela(() => pedidos(456, 'Bia', 10));
  await proximoTurno();
  assert.match(elementos.status.textContent, /não correspondem/);
  assert.equal(elementos.btnConfirmar.disabled, true);
  assert.equal(elementos.painelPagamento.style.display, 'none');
});

test('resposta atrasada do primeiro cliente não substitui os pedidos do segundo', async () => {
  let liberar;
  const primeira = new Promise(resolve => { liberar = resolve; });
  const { elementos, selecionarCliente } = abrirTela(url => url.endsWith('/123') ? primeira : pedidos(456, 'Bia', 10), '');
  const pendente = selecionarCliente({ favorecido: 123, nome: 'Ana' });
  await selecionarCliente({ favorecido: 456, nome: 'Bia' });
  liberar(pedidos(123, 'Ana', 10));
  await pendente;
  assert.match(elementos.clienteSelecionado.innerHTML, /Bia/);
  assert.match(elementos.tbodyPedidos.innerHTML, /PED-456/);
  assert.doesNotMatch(elementos.tbodyPedidos.innerHTML, /PED-123/);
});
