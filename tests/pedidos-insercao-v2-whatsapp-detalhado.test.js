'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(
  path.join(__dirname, '../src/services/legado/pedidos-insercao-v2/pedidos-insercao-v2.service.js'), 'utf8'
);
const formatadorCarrada = require('../src/services/legado/pedidos-insercao-v2/mensagem-entrada-carrada');
const formatadorDetalhe = require('../public/js/pedido-mensagem-whatsapp');

function ambiente({ reutilizada = false, vinculado = true, aviso = true, falhaPrimeiro = false,
  falhaSegundo = false, telefone = '83900000000' } = {}) {
  const mensagens = [], chamadas = [], timers = [], avisos = [];
  const estado = {
    telefone, centralAtiva: true,
    detalhe: {
      origemPostgresV2: true, idMestre: 456, numero: '0020216', situacao: 'N',
      cliente: { favorecido: 123, nome: 'Cliente Teste' }, vendedor: { nome: 'Vendedor Teste' },
      itens: [{ descricao: 'Panela 3 L', quantidade: 20, preco: 30, subtotal: 600 }],
      total: 600, obs: 'Observação de teste'
    }
  };
  const deps = {
    '../../produto/produto.service': {},
    '../clientes/clientes.service': {
      buscarCliente: async id => {
        assert.equal(id, 123);
        return { nome: 'Cliente Teste', telefonePrincipal: estado.telefone };
      }
    },
    '../../whatsapp/envio-whatsapp.service': {
      enviarMensagem: async p => {
        mensagens.push(p);
        if ((mensagens.length === 1 && falhaPrimeiro) || (mensagens.length === 2 && falhaSegundo))
          throw new Error('Simulação de erro de transporte');
        return { success: true };
      }
    },
    '../../whatsapp/central-controle.service': {
      comFuncionalidade: (id, fn) => {
        assert.equal(id, 'pedidos_texto');
        if (!estado.centralAtiva) throw Object.assign(new Error('Bloqueado'), { codigo: 'WHATSAPP_ENVIO_DESATIVADO' });
        return fn();
      }
    },
    './mensagem-entrada-carrada': formatadorCarrada,
    '../../../../public/js/pedido-mensagem-whatsapp': formatadorDetalhe,
    '../../pedidos/pedidos-escrita.service': {
      inserirComRequisicao: async () => {
        chamadas.push('gravar');
        return { pedido: { saidaCompat: 456, numero: 20216, favorecido: 123 },
          carradaVinculada: { sucesso: vinculado, codigo: 1721, data: new Date('2026-12-26T00:00:00Z'), descricao: 'SÁBADO' },
          reutilizada };
      }
    },
    '../../pedidos/pedidos-v2-leitura.service': {
      consultarDetalheNativo: async id => {
        assert.equal(id, 456);
        chamadas.push('lerDetalhe');
        return estado.detalhe;
      }
    }
  };
  const modulo = { exports: {} };
  new Function('require', 'process', 'module', 'exports', 'setTimeout', 'console', source)(
    nome => {
      assert.ok(deps[nome], 'Dependência inesperada: ' + nome);
      return deps[nome];
    },
    { env: { PEDIDOS_V2_ESCRITA: '1' } }, modulo, modulo.exports,
    (fn, ms) => { timers.push({ fn, ms }); },
    { warn: (...args) => avisos.push(args.join(' ')) }
  );
  return {
    estado, mensagens, chamadas, timers, avisos,
    inserir: () => modulo.exports.inserirPedido({ aviso_whatsapp_carrada: aviso })
  };
}

test('aviso curto usa data civil, salva sem esperar, e agenda detalhe nativo para 10 segundos', async () => {
  const t = ambiente();
  const r = await t.inserir();
  assert.deepEqual(t.chamadas, ['gravar']);
  assert.equal(t.mensagens.length, 1);
  assert.equal(t.mensagens[0].mensagem, '📦 Pedido: 0020216\nCliente: Cliente Teste\n26/12/2026 – SÁBADO');
  assert.deepEqual(r.avisoWhatsappCarrada, {
    status: 'aceito_pelo_provedor', pedidoDetalhado: { status: 'agendado', atrasoSegundos: 10 }
  });
  assert.equal(t.timers.length, 1);
  assert.equal(t.timers[0].ms, 10000);
  await t.timers[0].fn();
  assert.equal(t.mensagens.length, 2);
  assert.equal(t.mensagens[0].telefone, t.mensagens[1].telefone);
  assert.equal(t.mensagens[1].mensagem, formatadorDetalhe.montarMensagem(t.estado.detalhe));
  assert.deepEqual(t.chamadas, ['gravar', 'lerDetalhe']);
});

test('replay, aviso desabilitado, vínculo ausente, falta de telefone e primeiro envio incerto não agendam detalhe', async () => {
  for (const options of [{ reutilizada: true }, { aviso: false }, { vinculado: false }, { telefone: '' }, { falhaPrimeiro: true }]) {
    const t = ambiente(options);
    await t.inserir();
    assert.equal(t.timers.length, 0);
    assert.deepEqual(t.chamadas, ['gravar']);
    assert.equal(t.mensagens.length, options.falhaPrimeiro ? 1 : 0);
  }
});

test('o envio detalhado não ocorre se mudar pedido, cliente, situação, itens ou telefone', async () => {
  for (const mudar of [
    e => { e.detalhe.idMestre = 457; },
    e => { e.detalhe.numero = '0020217'; },
    e => { e.detalhe.cliente.favorecido = 124; },
    e => { e.detalhe.situacao = 'C'; },
    e => { e.detalhe.dataCancelamento = '2026-12-28'; },
    e => { e.detalhe.itens = []; },
    e => { e.detalhe.origemPostgresV2 = false; },
    e => { e.telefone = '83900000001'; }
  ]) {
    const t = ambiente();
    await t.inserir();
    mudar(t.estado);
    await t.timers[0].fn();
    assert.equal(t.mensagens.length, 1);
    assert.equal(t.avisos.length, 1);
  }
});

test('central WhatsApp é reconferida no segundo envio', async () => {
  const t = ambiente();
  await t.inserir();
  t.estado.centralAtiva = false;
  await t.timers[0].fn();
  assert.equal(t.mensagens.length, 1);
  assert.equal(t.avisos.length, 1);
});

test('falha no segundo envio não causa reenvio nem nova gravação', async () => {
  const t = ambiente({ falhaSegundo: true });
  await t.inserir();
  await t.timers[0].fn();
  assert.equal(t.timers.length, 1);
  assert.equal(t.mensagens.length, 2);
  assert.deepEqual(t.chamadas, ['gravar', 'lerDetalhe']);
  assert.equal(t.avisos.length, 1);
});
