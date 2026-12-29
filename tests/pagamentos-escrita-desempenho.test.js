'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createFixture } = require('./helpers/favorecidosPg.fixture');
const contrato = require('../src/services/admin/migracao-firebird/contrato.json');

test('gravação confere o saldo pela chave real antes e depois do INSERT e ao reenviar', async t => {
  const f = await createFixture();
  t.after(() => f.close());
  const colunas = contrato.tabelas.find(x => x.nome === 'SAIDAS').colunas
    .filter(x => !['EMPRESA', 'SAIDA', 'PDV', 'NUMERO'].includes(x.nome))
    .map(x => `"${x.nome.toLowerCase()}" ${x.codec === 'bytes' ? 'text' : x.tipo_pg}`).join(',');
  await f.pg.exec(`
    CREATE SCHEMA erp_operacional;
    CREATE TABLE erp_operacional.pedidos_v2(numero_pedido int PRIMARY KEY, numero text, saida_compat int, ${colunas});
    CREATE TABLE erp_operacional.mapa_numero_pedido(numero_pedido int, numero_original text, empresa_origem int, saida_origem int, pdv_origem int);
    CREATE TABLE erp_operacional.carradas_pedidos_v2(numero_pedido int, codigo_carrada int);
    CREATE TABLE erp_operacional.pagamentos_v2(codigo int PRIMARY KEY, numero_pedido int, cliente_id int,
      condicao text, data_vencimento date, pago text, data_pgto date, valor numeric, titular_cheque text,
      observacao text, numero_cheque text, classificacao text, versao_operacao uuid);
    CREATE SEQUENCE erp_operacional.pagamentos_v2_codigo_seq START WITH 30000;
    CREATE TABLE erp_operacional.pagamentos_v2_operacoes(requisicao_id uuid PRIMARY KEY, hash text, acao text,
      codigo int, numero_pedido int, recibo jsonb);
    CREATE TABLE erp_operacional.auditoria_vinculos_financeiros_v2(codigo int, revisao_cliente text);
    CREATE TABLE public.vendedores(id int, nome text, codigo text, comissao numeric, ativo boolean);
    CREATE TABLE public.prestacao_pagamentos(origem_pagamento_codigo int);
    CREATE TABLE public.prestacao_pagamento_origens(origem_pagamento_codigo int);
    CREATE TABLE public.cliente_credito_lancamentos(tipo text, cancelado_em timestamp, origem_tipo text,
      origem_id text, origem_empresa int, origem_saida int, origem_pdv int);
    INSERT INTO erp_operacional.pedidos_v2(numero_pedido,numero,saida_compat,situacao,favorecido,vendedor,total,data)
      VALUES (-87,'0010',NULL,'N',101,201,100,'${f.today}'), (10,'0010',20,'N',102,201,100,'${f.today}');
    INSERT INTO erp_operacional.mapa_numero_pedido VALUES (-87,'0010',-1,10,0);
    INSERT INTO erp_operacional.carradas_pedidos_v2 VALUES (-87,42);
    INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,cliente_id,condicao,pago,valor,classificacao)
      VALUES (900,-87,101,'V','S',40,'direto'), (901,-87,101,'C','N',10,'via_venda'),
             (902,10,102,'V','S',80,'via_venda');
  `);

  // Mesmo cliente SQL do BEGIN ao COMMIT. Nenhuma conexão externa.
  const chamadas = [];
  const cliente = {
    async query(sql, params = []) {
      chamadas.push({ sql, params });
      const result = await f.pg.query(sql.replaceAll(/fbw_[0-9a-f]{16}/g, f.SCHEMA), params);
      return { ...result, rowCount: result.rows.length };
    },
    release() {}
  };
  const arquivo = require.resolve('../src/services/pedidos/pagamentos-v2-escrita.service');
  const Module = require('node:module');
  const mod = new Module(arquivo, module);
  const carregar = Module.createRequire(arquivo);
  mod.require = id => id === '../../../db/connection' ? { connect: async () => cliente } : carregar(id);
  mod._compile(require('node:fs').readFileSync(arquivo, 'utf8'), arquivo);
  const incluir = payload => mod.exports.operarDireto('incluir', null, payload);
  const dados = { empresa: -1, saida: 10, pdv: 0, condicao: 'V', valor: '20.00', dataPgto: f.today, requisicaoId: randomUUID() };
  const r = await incluir(dados);
  assert.equal(r.recibo.numeroPedido, -87);
  assert.equal(r.detalhe.pedido.carradaAtual.codigo, 42);
  assert.equal(r.detalhe.resumo.saldoRestante, 30);
  assert.deepEqual(r.detalhe.pagamentos.map(p => p.codigo).sort((a, b) => a - b), [900, 901, 30000]);
  assert.equal(chamadas.filter(c => c.sql.includes('refs_favorecidos_pedido')).length, 2);
  const consultas = chamadas.filter(c => c.sql.includes('jsonb_to_recordset'));
  assert.equal(consultas.length, 2);
  for (const { sql, params } of consultas) {
    assert.match(sql, /gvp\.NUMERO_PEDIDO = r\.CHAVE_V2/i);
    assert.equal(JSON.parse(params[0])[0].chave_v2, -87);
  }
  const reenvio = await incluir(dados);
  assert.equal(reenvio.reutilizada, true);
  assert.deepEqual(reenvio.detalhe, r.detalhe);
  assert.equal(chamadas.filter(c => c.sql.includes('INSERT INTO erp_operacional.pagamentos_v2(')).length, 1);
  await assert.rejects(incluir({ ...dados, valor: '31.00', requisicaoId: randomUUID() }), /supera o saldo/);
  assert.equal(chamadas.at(-1).sql, 'ROLLBACK');

  // A mesma numeração comercial pode pertencer a outro pedido nativo.
  const outro = await incluir({ ...dados, saida: 20, requisicaoId: randomUUID() });
  assert.equal(outro.recibo.numeroPedido, 10);
  assert.equal(outro.detalhe.resumo.saldoRestante, 0);

  // Uma associação incorreta não pode sumir da conferência ao filtrar pela chave.
  await f.pg.exec('UPDATE erp_operacional.pagamentos_v2 SET numero_pedido = NULL WHERE codigo = 900');
  await assert.rejects(incluir({ ...dados, requisicaoId: randomUUID() }), /Saldo projetado diverge/);
  assert.equal(chamadas.at(-1).sql, 'ROLLBACK');
});
