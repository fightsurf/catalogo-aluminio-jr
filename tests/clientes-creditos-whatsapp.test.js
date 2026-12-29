'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');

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
  assert.equal(linhas[15], 'Valor em aberto: *R$ 240,00*');
  assert.doesNotMatch(previa.mensagem, /Não incluir no resumo/);
  assert.match(previa.mensagem, /Valor em aberto: \*R\$ 240,00\*$/);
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

test('HTML mantém dívida na terceira aba e WhatsApp junto ao título de Movimentações, sem modal', t => {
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
  assert.equal(whatsapp.type, 'button', 'enviar o extrato não deve submeter o pagamento');
  assert.ok(whatsapp.classList.contains('btn-whatsapp'));
  assert.ok(whatsapp.getAttribute('aria-label')?.includes('WhatsApp'));
  assert.equal(document.querySelector('#modalWhatsappExtrato'), null);
  assert.equal(document.querySelector('#btnConfirmarWhatsappExtrato'), null);
  assert.equal(document.querySelector('#btnCancelarWhatsappExtrato'), null);
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script);
  assert.doesNotThrow(() => new vm.Script(script[1]));
});

test('rotas de prévia e envio têm autorização administrativa', () => {
  const rotas = fs.readFileSync(path.resolve(__dirname, '../src/routes/legado/clientes-creditos/clientes-creditos.routes.js'), 'utf8');
  assert.match(rotas, /router\.get\('\/:favorecido\/extrato\/whatsapp\/previa', requireAuth/);
  assert.match(rotas, /router\.post\('\/:favorecido\/extrato\/whatsapp', requireAuth/);
});


test('erro 401 do envio direto orienta login administrativo e preserva retorno ao extrato', () => {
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


async function prepararTela(t, responder) {
  const html = fs.readFileSync(path.resolve(__dirname, '../views/legado/clientes-creditos/clientes-creditos-extrato.html'), 'utf8');
  const virtualConsole = new VirtualConsole();
  const errosNavegacao = [];
  virtualConsole.on('jsdomError', erro => errosNavegacao.push(erro));
  const dom = new JSDOM(html, { url: 'https://teste.local/clientes-creditos/extrato?favorecido=123', runScripts: 'outside-only', virtualConsole });
  const w = dom.window, d = w.document;
  t.after(() => w.close());
  const chamadas = [];
  const extrato = '/api/legado/clientes-creditos/123/extrato';
  const previa = `${extrato}/whatsapp/previa`, envio = `${extrato}/whatsapp`;
  const sucesso = data => ({ ok: true, status: 200, json: async () => ({ success: true, data }) });
  const erro = (status, mensagem) => ({ ok: false, status, json: async () => ({ success: false, erro: mensagem }) });
  w.fetch = async (url, opcoes = {}) => {
    const chamada = { url, method: opcoes.method || 'GET', opcoes };
    chamadas.push(chamada);
    if (url === extrato && chamada.method === 'GET') {
      return sucesso({ clienteNome: 'Cliente Teste', escritaHabilitada: true,
        resumo: { saldo: 240, totalDebito: 240, totalCredito: 0 }, lancamentos: [] });
    }
    return responder(chamada, { previa, envio, sucesso, erro });
  };
  // O único transporte disponível neste teste é o fetch acima, completamente simulado.
  // Nenhum pagamento, dívida ou mensagem real pode sair do ambiente.
  w.eval(fs.readFileSync(path.resolve(__dirname, '../public/js/pedido-requisicao.js'), 'utf8'));
  w.eval([...d.querySelectorAll('script')].find(s => !s.src).textContent);
  const esperar = async fn => { for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); } throw Error('Estado da tela não confirmado'); };
  await esperar(() => d.querySelector('#titulo').textContent.includes('Cliente Teste'));
  return { w, d, chamadas, previa, envio, esperar, errosNavegacao,
    botao: d.querySelector('#btnWhatsappExtrato'), status: d.querySelector('#status') };
}

const previaValida = { confirmacao: 'a'.repeat(64), favorecido: 123, clienteNome: 'Cliente Teste', telefone: '5583999998888' };
const reciboValido = { solicitado: true, favorecido: 123, telefone: previaValida.telefone };

function adiar() {
  let liberar;
  const promessa = new Promise(resolve => { liberar = resolve; });
  return { promessa, liberar };
}

test('um clique envia diretamente por GET de prévia e POST com confirmação, sem modal', async t => {
  const getPendente = adiar(), postPendente = adiar();
  const tela = await prepararTela(t, async (c, { previa, envio, sucesso }) => {
    if (c.url === previa) { await getPendente.promessa; return sucesso(previaValida); }
    if (c.url === envio) { await postPendente.promessa; return sucesso(reciboValido); }
    throw new Error('Rota de escrita indevida: ' + c.url);
  });
  const { w, d, chamadas, botao, status, previa, envio, esperar } = tela;
  botao.click();
  assert.ok(botao.disabled, 'bloqueio imediato, antes de receber a prévia');
  await esperar(() => chamadas.some(c => c.url === previa));
  botao.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.equal(chamadas.filter(c => c.url === previa).length, 1, 'clique duplicado durante GET não faz outro pedido');
  assert.equal(chamadas.filter(c => c.url === envio).length, 0);
  getPendente.liberar();
  await esperar(() => chamadas.some(c => c.url === envio));
  assert.ok(botao.disabled, 'bloqueio permanece durante POST');
  botao.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.equal(chamadas.filter(c => c.url === previa).length, 1, 'clique duplicado durante POST não obtém nova prévia');
  assert.equal(chamadas.filter(c => c.url === envio).length, 1);
  const requisicoes = chamadas.filter(c => c.url === previa || c.url === envio);
  assert.deepEqual(requisicoes.map(c => [c.url, c.method]), [[previa, 'GET'], [envio, 'POST']]);
  assert.ok(requisicoes.every(c => c.opcoes.credentials === 'same-origin'));
  assert.deepEqual(JSON.parse(requisicoes[1].opcoes.body), { confirmacao: previaValida.confirmacao });
  assert.equal(d.querySelector('#modalWhatsappExtrato'), null);
  postPendente.liberar();
  await esperar(() => status.classList.contains('success') && !botao.disabled);
  assert.match(status.textContent, /WhatsApp.*envio|envio.*WhatsApp/i);
  assert.deepEqual(chamadas.filter(c => c.method === 'POST').map(c => c.url), [envio]);
});

test('falha ou ausência de confirmação na prévia impede POST e reabilita o botão', async t => {
  for (const caso of ['erro', 'sem-token', 'cliente-incorreto', 'telefone-invalido']) {
    await t.test(caso, async subt => {
      const tela = await prepararTela(subt, (c, { previa, sucesso, erro }) => {
        if (c.url !== previa) throw new Error('Rota de escrita indevida: ' + c.url);
        if (caso === 'erro') return erro(503, 'Prévia indisponível');
        const payload = { ...previaValida };
        if (caso === 'sem-token') delete payload.confirmacao;
        if (caso === 'cliente-incorreto') payload.favorecido = 456;
        if (caso === 'telefone-invalido') payload.telefone = '123';
        return sucesso(payload);
      });
      tela.botao.click();
      await tela.esperar(() => tela.status.classList.contains('error') && !tela.botao.disabled);
      assert.equal(tela.chamadas.filter(c => c.method === 'POST').length, 0);
      assert.equal(tela.chamadas.filter(c => c.url === tela.previa).length, 1);
      if (caso === 'erro') assert.match(tela.status.textContent, /Prévia indisponível/);
    });
  }
});

test('falha do POST não repete envio automaticamente e mostra erro', async t => {
  const tela = await prepararTela(t, (c, { previa, envio, sucesso, erro }) => {
    if (c.url === previa) return sucesso(previaValida);
    if (c.url === envio) return erro(503, 'Falha simulada no transporte');
    throw new Error('Rota de escrita indevida: ' + c.url);
  });
  tela.botao.click();
  await tela.esperar(() => tela.status.classList.contains('error') && !tela.botao.disabled);
  assert.match(tela.status.textContent, /Falha simulada no transporte/);
  assert.equal(tela.chamadas.filter(c => c.url === tela.previa).length, 1);
  assert.deepEqual(tela.chamadas.filter(c => c.method === 'POST').map(c => c.url), [tela.envio]);
});

test('recibo incompatível após POST sinaliza envio incerto sem retry', async t => {
  const tela = await prepararTela(t, (c, { previa, envio, sucesso }) => {
    if (c.url === previa) return sucesso(previaValida);
    if (c.url === envio) return sucesso({ ...reciboValido, telefone: '5583999999999' });
    throw new Error('Rota de escrita indevida: ' + c.url);
  });
  tela.botao.click();
  await tela.esperar(() => tela.status.classList.contains('error') && !tela.botao.disabled);
  assert.match(tela.status.textContent, /recibo.*não conferiu/i);
  assert.match(tela.status.textContent, /Verifique a situação antes de reenviar/i);
  assert.deepEqual(tela.chamadas.filter(c => c.method === 'POST').map(c => c.url), [tela.envio]);
});

test('401 na prévia ou no POST avisa login, sem reenvio/qualquer gravação real', async t => {
  for (const etapa of ['GET', 'POST']) {
    await t.test(etapa, async subt => {
      const tela = await prepararTela(subt, (c, { previa, envio, sucesso, erro }) => {
        if (c.url === previa) return etapa === 'GET' ? erro(401, 'Sessão administrativa obrigatória') : sucesso(previaValida);
        if (etapa === 'POST' && c.url === envio) return erro(401, 'Sessão administrativa obrigatória');
        throw new Error('Rota de escrita indevida: ' + c.url);
      });
      tela.botao.click();
      await tela.esperar(() => tela.status.classList.contains('error') && !tela.botao.disabled);
      assert.match(tela.status.textContent, /administrativ[ao]/i);
      assert.match(tela.status.textContent, /Nenhuma mensagem foi enviada/i);
      assert.equal(tela.chamadas.filter(c => c.url === tela.previa).length, 1);
      // O POST simulado pode ocorrer uma vez se a sessão vencer depois de GET; não há retry.
      assert.deepEqual(tela.chamadas.filter(c => c.method === 'POST').map(c => c.url), etapa === 'GET' ? [] : [tela.envio]);
      // JSDOM não implementa navegação, mas registra a tentativa do location.assign.
      assert.ok(tela.errosNavegacao.some(e => /navigation/i.test(e.message)));
    });
  }
});
