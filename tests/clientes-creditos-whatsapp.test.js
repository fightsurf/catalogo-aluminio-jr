'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

function criarCenario() {
  const estado = {
    cliente: { favorecido: 123, nome: 'Cliente de teste', telefone1: '(83) 99999-8888' },
    extrato: {
      favorecido: 123,
      clienteNome: 'Cliente de teste',
      resumo: { saldo: 240 },
      lancamentos: [
        { id: 6, data_lancamento: '2026-11-25', valor_debito: 20, valor_credito: 0, descricao: 'Compra balcão' },
        { id: 5, data_lancamento: '2026-11-24', valor_debito: 0, valor_credito: 40, descricao: 'Pagamento PIX' },
        { id: 4, data_lancamento: '2026-11-22', valor_debito: 80, valor_credito: 0, descricao: 'Pedido 100' },
        { id: 3, data_lancamento: '2026-11-20', valor_debito: 0, valor_credito: 10, descricao: 'Pagamento' },
        { id: 2, data_lancamento: '2026-11-19', valor_debito: 150, valor_credito: 0, descricao: 'Venda antiga' },
        { id: 1, data_lancamento: '2026-11-18', valor_debito: 40, valor_credito: 0, descricao: 'Não incluir no resumo' }
      ]
    },
    envios: [], categorias: []
  };
  const arquivo = fs.readFileSync(path.resolve(__dirname, '../src/services/legado/clientes-creditos/clientes-creditos-whatsapp.service.js'), 'utf8');
  const modulo = { exports: {} };
  new Function('require', 'module', 'exports', arquivo)(nome => {
    if (nome === 'node:crypto') return require('node:crypto');
    if (nome === '../clientes/clientes.service') return { buscarCliente: async () => estado.cliente };
    if (nome === './clientes-creditos.service') return { buscarExtrato: async () => estado.extrato };
    if (nome === '../../whatsapp/envio-whatsapp.service') return {
      normalizarTelefone: valor => String(valor || '').replace(/\D/g, ''),
      enviarMensagem: async payload => {
        estado.envios.push(payload);
        return { telefone: payload.telefone };
      }
    };
    if (nome === '../../whatsapp/central-controle.service') return {
      comFuncionalidade: async (id, executar) => {
        estado.categorias.push(id);
        return executar();
      }
    };
    throw new Error('Dependência inesperada: ' + nome);
  }, modulo, modulo.exports);
  return { service: modulo.exports, estado };
}

test('prévia tem data, cliente, cinco últimas movimentações e saldo completo', async () => {
  const { service, estado } = criarCenario();
  const previa = await service.preparar(123);
  const linhas = previa.mensagem.split('\n');
  assert.equal(linhas[0], 'Cliente: *Cliente de teste*');
  assert.match(linhas[1], /^Data: \*\d{2}\/\d{2}\/\d{4}\*$/);
  assert.equal(linhas[2], '');
  assert.equal(linhas[3], '*Últimas movimentações financeiras (até 5):*');
  assert.equal(linhas[4], '');
  assert.match(linhas[5], /^1\. 19\/11\/2026 - \*\+ R\$ 150,00\* - Venda antiga$/);
  assert.match(linhas[7], /^2\. 20\/11\/2026 - \*− R\$ 10,00\* - Pagamento$/);
  assert.match(linhas[9], /^3\. 22\/11\/2026 - \*\+ R\$ 80,00\* - Pedido 100$/);
  assert.match(linhas[11], /^4\. 24\/11\/2026 - \*− R\$ 40,00\* - Pagamento PIX$/);
  assert.match(linhas[13], /^5\. 25\/11\/2026 - \*\+ R\$ 20,00\* - Compra balcão$/);
  assert.deepEqual([6, 8, 10, 12, 14].map(i => linhas[i]), ['', '', '', '', '']);
  assert.equal(linhas[15], 'Total da dívida: *R$ 240,00*');
  assert.doesNotMatch(previa.mensagem, /Não incluir no resumo/);
  assert.match(previa.mensagem, /Total da dívida: \*R\$ 240,00\*$/);
  assert.equal(previa.telefone, '5583999998888');
  assert.equal(previa.quantidadeMovimentacoes, 5);
  assert.equal(estado.envios.length, 0);
});

test('envia só após confirmação e usa o WhatsApp já existente', async () => {
  const { service, estado } = criarCenario();
  const previa = await service.preparar(123);
  const resultado = await service.enviar(123, previa.confirmacao);
  assert.equal(resultado.solicitado, true);
  assert.equal(estado.envios.length, 1);
  assert.deepEqual(estado.envios[0], { telefone: previa.telefone, mensagem: previa.mensagem });
  assert.deepEqual(estado.categorias, ['pedidos_historico_financeiro']);
});

test('impede envio quando saldo ou telefone muda depois da prévia', async () => {
  const { service, estado } = criarCenario();
  const previa = await service.preparar(123);
  estado.extrato.resumo.saldo = 310;
  await assert.rejects(service.enviar(123, previa.confirmacao), /O extrato ou o telefone mudou/);
  estado.extrato.resumo.saldo = 240;
  estado.cliente.telefone1 = '83888887777';
  await assert.rejects(service.enviar(123, previa.confirmacao), /O extrato ou o telefone mudou/);
  assert.equal(estado.envios.length, 0);
});

test('recusa telefone inválido e cliente de outro código', async () => {
  const { service, estado } = criarCenario();
  estado.cliente.telefone1 = '123';
  await assert.rejects(service.preparar(123), /telefone válido/);
  estado.cliente.telefone1 = '83999998888';
  estado.cliente.favorecido = 321;
  await assert.rejects(service.preparar(123), /não correspondem ao mesmo cliente/);
});

test('saldo negativo apresenta crédito, não dívida negativa', () => {
  const { service } = criarCenario();
  const mensagem = service.formatarMensagem({
    nome: 'Cliente com crédito', dataEnvio: '25/11/2026', lancamentos: [], saldo: -10
  });
  assert.match(mensagem, /Crédito do cliente: \*R\$ 10,00\*$/);
});

test('HTML mantém dívida na terceira aba e WhatsApp junto ao título de Movimentações, com confirmação no modal', t => {
  const html = fs.readFileSync(path.resolve(__dirname, '../views/legado/clientes-creditos/clientes-creditos-extrato.html'), 'utf8');
  const dom = new JSDOM(html);
  t.after(() => dom.window.close());
  const document = dom.window.document;
  const acoes = document.querySelector('#formPagamento .actions');
  assert.ok(acoes, 'o formulário deve manter a área de ações');
  assert.equal(acoes.querySelector('#btnRegistrarDivida'), null);
  assert.equal(acoes.querySelector('#btnWhatsappExtrato'), null);
  const divida = document.querySelector('.pagamento-cabecalho .tabs #btnRegistrarDivida');
  const whatsapp = document.querySelector('.movimentacoes-cabecalho #btnWhatsappExtrato');
  assert.ok(divida, 'Registrar dívida deve permanecer na terceira aba');
  assert.ok(whatsapp, 'WhatsApp deve estar junto ao cabeçalho Movimentações');
  assert.equal(divida.type, 'button');
  assert.equal(divida.textContent.trim(), 'Registrar dívida');
  assert.equal(whatsapp.type, 'button', 'abrir a prévia não deve submeter o pagamento');
  assert.ok(whatsapp.classList.contains('btn-whatsapp'));
  assert.ok(whatsapp.getAttribute('aria-label')?.includes('WhatsApp'));
  const modal = document.querySelector('#modalWhatsappExtrato[role="dialog"][aria-modal="true"]');
  assert.ok(modal, 'a confirmação deve ocorrer no diálogo de WhatsApp');
  assert.ok(modal.querySelector('#whatsappDestino'), 'o diálogo deve mostrar o destinatário');
  assert.ok(modal.querySelector('#whatsappMensagem'), 'o diálogo deve mostrar a prévia da mensagem');
  const confirmar = modal.querySelector('.modal-actions button#btnConfirmarWhatsappExtrato');
  assert.ok(confirmar, 'a ação de confirmar deve pertencer ao modal');
  assert.equal(confirmar.type, 'button');
  assert.equal(confirmar.textContent.trim(), 'Confirmar e enviar');
  assert.ok(modal.querySelector('.modal-actions button#btnCancelarWhatsappExtrato'));
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script);
  assert.doesNotThrow(() => new vm.Script(script[1]));
});

test('rotas de prévia e envio têm autorização administrativa', () => {
  const rotas = fs.readFileSync(path.resolve(__dirname, '../src/routes/legado/clientes-creditos/clientes-creditos.routes.js'), 'utf8');
  assert.match(rotas, /router\.get\('\/:favorecido\/extrato\/whatsapp\/previa', requireAuth/);
  assert.match(rotas, /router\.post\('\/:favorecido\/extrato\/whatsapp', requireAuth/);
});


test('erro 401 da prévia orienta login administrativo e preserva retorno ao extrato', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../views/legado/clientes-creditos/clientes-creditos-extrato.html'), 'utf8');
  const auth = fs.readFileSync(path.resolve(__dirname, '../src/middlewares/adminAuth.middleware.js'), 'utf8');
  assert.match(html, /credentials:\s*'same-origin'/);
  assert.match(html, /json\.error\s*\|\|\s*json\.erro\s*\|\|\s*json\.message/);
  assert.match(html, /falha\.status\s*=\s*response\.status/);
  assert.match(html, /if\s*\(error\.status\s*===\s*401\)/);
  assert.match(html, /window\.location\.assign\(\s*`\/login\?next=\$\{encodeURIComponent\(retorno\)\}`\s*\)/);
  assert.match(html, /Nenhuma mensagem foi enviada/);
  assert.match(auth, /router\.post\('\/auth\/login'/);
  assert.match(auth, /req\.body\.next/);
  assert.match(auth, /setSessionCookie/);
});
