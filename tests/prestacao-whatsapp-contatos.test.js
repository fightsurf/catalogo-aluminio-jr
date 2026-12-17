'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function carregar(file, deps) {
  const m = { exports: {} };
  new Function('require', 'module', 'exports', fs.readFileSync(path.join(__dirname, '..', file), 'utf8'))(
    nome => {
      if (!(nome in deps)) throw new Error('Dependência não simulada: ' + nome);
      return deps[nome];
    }, m, m.exports
  );
  return m.exports;
}

const principal = '5583999990001';
const secundario = '5583999990002';
const normalizarTelefone = telefone => String(telefone || '').replace(/\D+/g, '');
const ambos = { incluirSecundario: true };

function ambiente({ telefone = principal, telefoneSecundario = secundario, status = 'ABERTA', falhas = [], naoConfirmados = [] } = {}) {
  const chamadas = [], logs = [];
  const pool = {
    query: async (sql, args) => {
      assert.deepEqual(args, [9]);
      if (sql.includes('LEFT JOIN fornecedores')) {
        assert.match(sql, /f\.telefone_secundario AS fornecedor_telefone_secundario/);
        return { rows: [{
          id: 9, fornecedor_id: 3, fornecedor_nome: 'Fornecedor Teste',
          titulo: 'Dezembro', data_referencia: '2026-12-01', status,
          fornecedor_telefone: telefone, fornecedor_telefone_secundario: telefoneSecundario
        }] };
      }
      if (sql.includes('FROM prestacao_pagamentos')) {
        assert.match(sql, /LIMIT 5/);
        return { rows: [{ data_pagamento: '2026-12-02', valor: 20 }] };
      }
      throw new Error('Consulta inesperada');
    }
  };
  const svc = carregar('src/services/prestacao_contas/prestacao_contas.service.js', {
    '../../../db/connection': pool,
    '../whatsapp/envio-whatsapp.service': {
      normalizarTelefone,
      enviarMensagem: async args => {
        chamadas.push(args);
        const numero = normalizarTelefone(args.telefone);
        if (falhas.includes(numero)) throw new Error('Falha simulada');
        if (naoConfirmados.includes(numero)) return { success: false };
        return { success: true, telefone: numero };
      }
    },
    './prestacaoPdf.service': {},
    './prestacao-pagamentos-validacao': {}
  });
  svc._ensureSchema = async () => {};
  svc._recalcular = async () => {};
  svc._calcularTotais = async () => ({ total_material: 100, total_pago: 20, saldo_restante: 80 });
  svc._registrarLog = async (...args) => { logs.push(args); };
  const ctrl = carregar('src/controllers/prestacao_contas/prestacao_contas.controller.js', {
    '../../services/prestacao_contas/prestacao_contas.service': svc,
    '../../services/prestacao_contas/prestacaoNotaIa.service': {}
  });
  return { svc, ctrl, chamadas, logs };
}

async function clicar(ctrl) {
  const res = {
    codigo: 200,
    status(codigo) { this.codigo = codigo; return this; },
    json(dados) { this.dados = dados; return this; }
  };
  await ctrl.enviarResumoWhatsapp({ params: { id: 9 } }, res);
  return res;
}

test('botão envia exatamente o mesmo resumo aos contatos principal e secundário', async () => {
  const a = ambiente();
  const res = await clicar(a.ctrl);
  assert.equal(res.codigo, 200);
  assert.equal(res.dados.success, true);
  assert.equal(res.dados.data.quantidade_enviados, 2);
  assert.match(res.dados.message, /2 contato/);
  assert.deepEqual(a.chamadas.map(x => x.telefone), [principal, secundario]);
  assert.equal(a.chamadas[0].mensagem, a.chamadas[1].mensagem);
  assert.match(a.chamadas[0].mensagem, /Saldo restante/);
  assert.match(a.logs[0][2], /2 de 2/);
});

test('sem secundário cadastrado tenta somente principal; equivalente fica deduplicado', async () => {
  for (const telefoneSecundario of [null, '', '  ', '+55 (83) 99999-0001']) {
    const a = ambiente({ telefoneSecundario });
    const res = await clicar(a.ctrl);
    assert.equal(res.dados.data.quantidade_enviados, 1);
    assert.deepEqual(a.chamadas.map(x => x.telefone), [principal]);
  }
});

test('contato secundário ainda recebe se telefone principal estiver vazio', async () => {
  const a = ambiente({ telefone: null });
  const res = await clicar(a.ctrl);
  assert.equal(res.dados.success, true);
  assert.deepEqual(a.chamadas.map(x => x.telefone), [secundario]);
});

test('tenta ambos mesmo com falha de um e identifica o contato sem confirmação', async () => {
  for (const [numero, contato] of [[principal, 'principal'], [secundario, 'secundário']]) {
    const a = ambiente({ falhas: [numero] });
    const res = await clicar(a.ctrl);
    assert.equal(res.codigo, 502);
    assert.equal(res.dados.success, false);
    assert.equal(res.dados.data.quantidade_enviados, 1);
    assert.match(res.dados.message, /1 de 2/);
    assert.match(res.dados.message, new RegExp('Sem confirmação para: ' + contato));
    assert.deepEqual(a.chamadas.map(x => x.telefone), [principal, secundario]);
    assert.match(a.logs[0][2], /1 de 2/);
  }
});

test('não declara sucesso quando o provedor não confirma nenhum envio', async () => {
  const a = ambiente({ naoConfirmados: [principal, secundario] });
  const res = await clicar(a.ctrl);
  assert.equal(res.codigo, 502);
  assert.equal(res.dados.data.quantidade_enviados, 0);
  assert.match(res.dados.message, /0 de 2/);
  assert.equal(a.chamadas.length, 2);
});

test('sem telefones ou com prestação concluída não envia mensagens', async () => {
  for (const a of [ambiente({ telefone: null, telefoneSecundario: ' ' }), ambiente({ status: 'CONCLUIDA' })]) {
    const res = await clicar(a.ctrl);
    assert.equal(res.codigo, 400);
    assert.deepEqual(a.chamadas, []);
  }
});

test('fluxo de confirmação existente mantém apenas principal e valida antes de enviar', async () => {
  const a = ambiente();
  const previa = await a.svc.prepararResumoWhatsapp(9);
  assert.equal(previa.telefone, principal);
  assert.equal(previa.destinatarios.length, 1);
  await assert.rejects(a.svc.enviarResumoWhatsapp(9, {
    validarResumo: () => { throw new Error('Resumo mudou'); }
  }), /Resumo mudou/);
  assert.equal(a.chamadas.length, 0);
  await a.svc.enviarResumoWhatsapp(9, {
    validarResumo: atual => assert.equal(atual.telefone, previa.telefone)
  });
  assert.deepEqual(a.chamadas.map(x => x.telefone), [principal]);
});

test('a tela exibe a confirmação real ou a falha parcial e desbloqueia o botão', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'views/prestacao_contas/prestacao.js'), 'utf8');
  const fn = source.slice(source.indexOf('async function enviarResumoWhatsappPrestacao('), source.indexOf('const btnWhatsappResumo ='));
  for (const success of [true, false]) {
    const msg = success ? 'Resumo aceito para 2 contatos' : 'Aceito para 1 de 2; sem confirmação do secundário';
    const feedback = [];
    const btn = { disabled: false, textContent: 'WhatsApp resumo' };
    const ctx = {
      prestacaoAtualId: 9, API_BASE: '/api/prestacoes', console,
      showMsg: (...args) => feedback.push(args),
      fetch: async (url, options) => {
        assert.equal(url, '/api/prestacoes/9/whatsapp/resumo');
        assert.equal(options.method, 'POST');
        assert.equal(btn.disabled, true);
        return { json: async () => ({ success, message: msg }) };
      }
    };
    await vm.runInNewContext(fn + '\nenviarResumoWhatsappPrestacao(btn)', { ...ctx, btn });
    assert.deepEqual(feedback, [[msg, success ? 'sucesso' : 'erro']]);
    assert.equal(btn.disabled, false);
    assert.equal(btn.textContent, 'WhatsApp resumo');
  }
});
