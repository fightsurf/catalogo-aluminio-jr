'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const financeiro = require('../src/services/legado/postgres-leitura/pedidos-cliente-financeiro-v2.service');
function load(p, deps) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', p), 'utf8'), { module, require: deps, process: { env: {} } });
  return module.exports;
}
test('expedidos: valida todas as baixas antes do filtro de saldo e mantém revisão separada', async () => {
  const credito = load('src/services/legado/clientes-creditos/clientes-creditos.service.js', () => ({}));
  const data = new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Fortaleza'}).format(new Date());
  const pedidos = [1,2,3,4,5,6,7].map(saida => ({empresa:-1,pdv:0,saida,numero:String(saida),situacao:'N',total:100,favorecido:10,data_expedicao:data}));
  pedidos[5].total = null;
  credito.buscarBaixasPedidos = async lista => {
    assert.equal(lista.length,7);
    const baixa = (saida, valor, favorecido=10) => ({id:saida,origem_empresa:-1,origem_saida:saida,origem_pdv:0,favorecido,valor_debito:valor,valor_credito:0});
    return new Map([['-1|1|0',baixa(1,100)],['-1|2|0',baixa(2,100)],['-1|3|0',baixa(3,100,11)],['-1|4|0',baixa(4,60)]]);
  };
  const db = { query: async sql => {
    if(sql.includes('FROM SAIDAS S')) return pedidos;
    if(sql.includes('FROM GEORGE_CARRADA_PEDIDOS')) return [];
    if(sql.includes('FROM GEORGE_VENDAS GV')) return [];
    throw Error(sql);
  }};
  const operacionais = pedidos.map(p => ({ ...p,numero_pedido:p.saida,tipopadrao:1,
    pagamentos:[2,4,7].includes(p.saida) ? [{codigo:p.saida,cliente_id:10,valor:p.saida===2?100:p.saida===4?40:null,classificacao:'direto',revisao_cliente:null}] : [] }));
  const conferir = lista => financeiro.conferir(lista,{query:async()=>({rows:operacionais})});
  const service = load('src/services/legado/postgres-leitura/performance-expedicao.service.js', id => id === './query' ? db : id === './pedidos-cliente-financeiro-v2.service' ? {conferir} : credito);
  const resultado = await service.listarExpedidosPagamentoPendente();
  assert.equal(resultado.quantidade_pedidos,5);
  assert.equal(resultado.quantidade_em_revisao,4);
  assert.equal(resultado.total_pendente,null);
  assert.equal(resultado.total_pendente_confirmado,100);
  const porSaida = new Map(resultado.pedidos.map(p=>[p.saida,p]));
  assert.equal(porSaida.has(1),false);
  assert.equal(porSaida.has(4),false);
  assert.equal(porSaida.get(2).valor,null);
  assert.equal(porSaida.get(3).motivoRevisaoBaixa,'CLIENTE_DIVERGENTE');
  assert.equal(porSaida.get(5).valor,100);
  assert.equal(porSaida.get(6).valor,null);
  assert.equal(porSaida.get(7).valor,null);
  const wrapper = load('src/services/vendas/performance-expedicao.service.js', () => ({get:async()=>({dados:resultado})}));
  assert.equal(await wrapper.listarExpedidosPagamentoPendente(),resultado);
});

test('expedidos: pagamento sem chave direta e dois candidatos iguais exige revisão, não associação dupla', async () => {
  const credito = { aplicarBaixasEmPedidos: async lista => lista };
  const data = new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Fortaleza'}).format(new Date());
  const comum = {empresa:-1,pdv:0,numero:'00001',situacao:'N',total:100,favorecido:10,vendedor:20,data,data_expedicao:data};
  const db = { query: async sql => {
    if(sql.includes('FROM SAIDAS S')) return [{...comum,saida:1},{...comum,saida:2}];
    if(sql.includes('FROM GEORGE_CARRADA_PEDIDOS')) return [];
    if(sql.includes('FROM GEORGE_VENDAS GV')) return [{...comum,total_pago:100}];
    throw Error(sql);
  }};
  const conferir = lista => financeiro.conferir(lista,{query:async()=>({rows:[1,2].map(saida=>({...comum,saida,numero_pedido:saida,tipopadrao:1,pagamentos:[]}))})});
  const service = load('src/services/legado/postgres-leitura/performance-expedicao.service.js', id => id === './query' ? db : id === './pedidos-cliente-financeiro-v2.service' ? {conferir} : credito);
  const resultado = await service.listarExpedidosPagamentoPendente();
  assert.equal(resultado.quantidade_em_revisao,2);
  assert.equal(resultado.total_pendente,null);
  assert.equal(resultado.total_pendente_confirmado,0);
  assert.ok(resultado.pedidos.every(p=>p.valor===null));
});

test('expedidos: SQL operacional não quita pedido com cliente divergente, auditoria pendente ou valor nulo', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE SCHEMA erp_operacional;
    CREATE SCHEMA fbw_9d6c6c740c584d28;
    CREATE TABLE erp_operacional.pedidos_v2(numero_pedido int PRIMARY KEY,numero text,data date,favorecido int,situacao text,tipopadrao int,total numeric,saida_compat int);
    CREATE TABLE erp_operacional.mapa_numero_pedido(empresa_origem int,saida_origem int,pdv_origem int,numero_pedido int,numero_original text);
    CREATE TABLE erp_operacional.pagamentos_v2(codigo int PRIMARY KEY,numero_pedido int,cliente_id int,valor numeric,classificacao text,condicao text,data_vencimento timestamp,pago text,data_pgto timestamp,titular_cheque text,observacao text,numero_cheque text);
    CREATE TABLE erp_operacional.auditoria_vinculos_financeiros_v2(codigo int,revisao_cliente text);
    CREATE TABLE fbw_9d6c6c740c584d28."GEORGE_VENDAS"("CODIGO" int,"NUMERO" bytea,"DATA" date,"FAVORECIDO" int,"TOTAL" numeric,"VENDEDOR" int,"LUCRO" numeric,"QTDE_ITENS" int);
    CREATE TABLE fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO"("CODIGO" int,"COD_VENDA" int,"EMPRESA" int,"SAIDA" int,"PDV" int);
    INSERT INTO erp_operacional.pedidos_v2
      SELECT n,'0000'||n,CURRENT_DATE,10,'N',1,100,100+n FROM generate_series(1,9) n;
    UPDATE erp_operacional.pedidos_v2 SET saida_compat=NULL WHERE numero_pedido=3;
    INSERT INTO erp_operacional.mapa_numero_pedido VALUES(-1,103,0,3,'00003');
    INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,cliente_id,valor,classificacao) VALUES
      (1,1,10,100,'direto'),
      (2,2,11,100,'direto'),
      (3,3,10,100,'via_venda'),
      (4,4,10,100,'via_venda'),
      (5,5,10,NULL,'direto'),
      (6,6,10,40,'direto'),
      (7,7,10,100,'revisar'),
      (8,8,10,40,'via_venda'),
      (9,NULL,10,100,'revisar');
    INSERT INTO erp_operacional.auditoria_vinculos_financeiros_v2 VALUES
      (3,'cliente_distinto_revisar'),(8,'cliente_coincidente');
  `);
  const data = new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Fortaleza'}).format(new Date());
  await db.query('INSERT INTO fbw_9d6c6c740c584d28."GEORGE_VENDAS"("CODIGO","NUMERO","DATA","FAVORECIDO","TOTAL","VENDEDOR") VALUES(90,decode(\'3030303039\',\'hex\'),$1,10,100,20)',[data.split('/').reverse().join('-')]);
  await db.exec('INSERT INTO fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" VALUES(9,90,NULL,NULL,NULL)');
  const candidatos = [1,2,3,4,5,6,7,8,9].map(n => ({empresa:-1,pdv:0,saida:100+n,numero:'0000'+n,situacao:'N',total:100,favorecido:10,vendedor:20,data,data_expedicao:data}));
  const preparar = require('../src/services/legado/postgres-leitura/query').prepare;
  const origem = {query:async (sql,args) => {
    if(sql.includes('FROM SAIDAS S')) {
      assert.match(sql,/S\.SITUACAO/);
      return candidatos;
    }
    if(sql.includes('FROM GEORGE_CARRADA_PEDIDOS')) return [];
    if(sql.includes('FROM GEORGE_VENDAS GV')) {
      const consulta = preparar(sql,args,'fbw_9d6c6c740c584d28',{v2:true});
      // A fixture usa apenas ASCII. PGlite não inclui a conversão LATIN1;
      // conserva-se o SQL real, adaptando apenas essa codificação no teste.
      const rows = (await db.query(consulta.text.replaceAll("'LATIN1'","'UTF8'"),consulta.values)).rows;
      // PGlite entrega DATE como Date UTC; o valor civil não deve mudar
      // ao atravessar o contexto VM usado pelos testes do serviço.
      return rows.map(row => ({...row,data:row.data instanceof Date ? row.data.toISOString().slice(0,10) : row.data}));
    }
    assert.fail('Não deve calcular pagamentos pela projeção antiga: '+sql);
  }};
  let consultasFinanceiras = 0;
  const conferir = lista => financeiro.conferir(lista,{query:async (sql,args) => {
    consultasFinanceiras++;
    assert.match(sql,/auditoria_vinculos_financeiros_v2/);
    assert.ok(!/\b(?:INSERT|UPDATE|DELETE)\b/i.test(sql));
    return db.query(sql,args);
  }});
  const credito = load('src/services/legado/clientes-creditos/clientes-creditos.service.js', () => ({}));
  credito.buscarBaixasPedidos = async () => new Map();
  const service = load('src/services/legado/postgres-leitura/performance-expedicao.service.js', id => id === './query' ? origem : id === './pedidos-cliente-financeiro-v2.service' ? {conferir} : credito);
  const resultado = await service.listarExpedidosPagamentoPendente();
  assert.equal(consultasFinanceiras,1);
  assert.equal(resultado.quantidade_pedidos,8);
  assert.equal(resultado.quantidade_em_revisao,6);
  assert.equal(resultado.total_pendente,null);
  assert.equal(resultado.total_pendente_confirmado,120);
  const porSaida = new Map(resultado.pedidos.map(p=>[p.saida,p]));
  assert.equal(porSaida.has(101),false,'pagamento direto confirmado permite retirar o quitado');
  for(const saida of [102,103,104,105,107]) {
    const p = porSaida.get(saida);
    assert.equal(p.em_revisao,true);
    assert.equal(p.saldoConfirmado,false);
    assert.equal(p.valor,null);
    assert.equal(p.total_pago,null);
    assert.equal(p.motivoRevisaoFinanceiro,'VINCULO_OU_VALOR_PAGAMENTO_EM_REVISAO');
  }
  for(const saida of [106,108]) {
    assert.equal(porSaida.get(saida).valor,60);
    assert.equal(porSaida.get(saida).total_pago,40);
    assert.equal(porSaida.get(saida).saldoConfirmado,true);
  }
  assert.equal(porSaida.get(109).valor,null,'pagamento legado revisar sem vínculo impede confirmar saldo');
  assert.equal(porSaida.get(109).motivoRevisaoFinanceiro,'VINCULO_LEGADO_EM_REVISAO');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM erp_operacional.pagamentos_v2')).rows[0].n,9);
});

test('expedidos: resposta ausente ou incompleta não se transforma em saldo zero', async () => {
  for(const resposta of [null,{}, {dados:null},{dados:{}},{dados:{pedidos:[],quantidade_pedidos:1}}]) {
    const wrapper = load('src/services/vendas/performance-expedicao.service.js', () => ({get:async()=>resposta}));
    await assert.rejects(wrapper.listarExpedidosPagamentoPendente(),{code:'EXPEDIDOS_FINANCEIRO_INDISPONIVEL'});
  }
});
