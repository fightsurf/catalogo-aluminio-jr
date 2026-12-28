'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// A consulta real do serviço é executada em um banco isolado. No CI, PGlite
// usa o engine PostgreSQL; no workspace sem dependências, SQLite executa o
// subconjunto SQL compatível. Não acessa produção nem o Firebird.
function loadService(executor = { query() { throw new Error('Conexão não autorizada no teste'); } }) {
  const filename = path.join(__dirname, '../src/services/legado/postgres-leitura/cheques.service.js');
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', fs.readFileSync(filename, 'utf8'))(
    name => { if (name === 'node:crypto') return require(name); assert.equal(name, './query'); return executor; }, mod, mod.exports
  );
  return mod.exports;
}

async function createDatabase() {
  let PGlite;
  try { ({ PGlite } = require('@electric-sql/pglite')); }
  catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  if (PGlite) {
    const db = new PGlite();
    return {
      exec: sql => db.exec(sql),
      query: async (sql, parameters) => {
        let i = 0;
        return (await db.query(sql.replace(/\?/g, () => '$' + ++i), parameters)).rows;
      },
      close: () => db.close()
    };
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  return {
    exec: async sql => db.exec(sql),
    // PostgreSQL folds unquoted result column names to lower-case.
    query: async (sql, parameters) => db.prepare(sql).all(...parameters).map(row =>
      Object.fromEntries(Object.entries(row).map(([key,value]) => [key.toLowerCase(),value]))),
    close: () => db.close()
  };
}

const schema = `
CREATE TABLE GEORGE_VENDAS_PGTO(
  codigo int, versao_operacao text, classificacao_v2 text, historico_encaminhavel boolean DEFAULT false,
  cod_venda int, condicao text, data_vencimento date, pago text,
  data_pgto date, valor decimal(15,2), titular_cheque text, numero_cheque text,
  cliente_id_credito int, empresa int, saida int, pdv int
);
CREATE TABLE GEORGE_VENDAS(codigo int, numero text, favorecido int, vendedor int);
CREATE TABLE SAIDAS(empresa int, saida int, pdv int, numero text, favorecido int, vendedor int, situacao text);
CREATE TABLE FAVORECIDOS(favorecido int, nome text);
CREATE TABLE GEORGE_CHEQUES_ESCOLHA(carrada_pedidos_pgto_cod int, cheque_encaminha_cod int);
CREATE TABLE GEORGE_CHEQUES_ENCAMINHA(codigo int, favorecido int, fornecedor_nome_nativo text, descricao text, data date);

INSERT INTO FAVORECIDOS VALUES(10,'Cliente'),(20,'Vendedor'),(30,'Fornecedor');
INSERT INTO GEORGE_VENDAS VALUES(100,'000100',10,20),(101,'000101',99,20),(102,'000102',10,99);
INSERT INTO SAIDAS VALUES(-1,200,0,'000200',10,20,'N'),(-1,201,0,'000201',10,20,'C'),
  (-1,202,0,'000202',99,20,'N');
INSERT INTO GEORGE_CHEQUES_ESCOLHA VALUES(9,300);
INSERT INTO GEORGE_CHEQUES_ENCAMINHA VALUES(300,30,NULL,'Encaminhado','2026-12-10');

INSERT INTO GEORGE_VENDAS_PGTO
  (codigo,versao_operacao,classificacao_v2,cod_venda,condicao,data_vencimento,pago,data_pgto,
  valor,titular_cheque,numero_cheque,cliente_id_credito,empresa,saida,pdv)
VALUES
 (1,NULL,'direto',100,'C','2027-01-01','N',NULL,0.10,'Titular','01',NULL,NULL,NULL,NULL),
 (2,NULL,'revisar',999,'C','2027-01-01','N',NULL,9.99,'Titular','02',NULL,NULL,NULL,NULL),
 (3,NULL,'direto',101,'C','2027-01-01','N',NULL,9.99,'Titular','03',NULL,NULL,NULL,NULL),
 (4,NULL,'direto',102,'C','2027-01-01','N',NULL,9.99,'Titular','04',NULL,NULL,NULL,NULL),
 (5,NULL,'direto',100,'C','2027-01-01','S',NULL,9.99,'Titular','05',NULL,NULL,NULL,NULL),
 (6,NULL,'direto',100,'C','2027-01-01','C',NULL,9.99,'Titular','06',NULL,NULL,NULL,NULL),
 (7,NULL,'direto',100,'C','2027-01-01','D',NULL,9.99,'Titular','07',NULL,NULL,NULL,NULL),
 (8,NULL,'direto',100,'C','2027-01-01','N','2026-12-10',9.99,'Titular','08',NULL,NULL,NULL,NULL),
 (9,NULL,'direto',100,'C','2027-01-01','N',NULL,9.99,'Titular','09',NULL,NULL,NULL,NULL),
 (10,NULL,'direto',100,'V','2027-01-01','N',NULL,9.99,'Titular','10',NULL,NULL,NULL,NULL),
 (11,'versao-nativa','financeiro_cliente',NULL,'C','2027-01-01','N',NULL,0.20,'Titular','11',10,NULL,NULL,NULL),
 (12,'versao-nativa','financeiro_cliente',NULL,'C','2027-01-01','N',NULL,9.99,'Titular','12',99,NULL,NULL,NULL),
 (13,'versao-nativa','direto',NULL,'C','2027-01-01','N',NULL,1.23,'Titular','13',NULL,-1,200,0),
 (14,'versao-nativa','direto',NULL,'C','2027-01-01','N',NULL,9.99,'Titular','14',NULL,-1,201,0),
 (15,'versao-nativa','revisar',NULL,'C','2027-01-01','N',NULL,9.99,'Titular','15',10,NULL,NULL,NULL),
 (16,NULL,'financeiro_cliente',100,'C','2027-01-01','N',NULL,2.34,'Titular','16',10,NULL,NULL,NULL),
 (17,'versao-nativa','direto',NULL,'C','2027-01-01','N',NULL,9.99,'Titular','17',NULL,-1,202,0),
 (18,'versao-nativa','direto',NULL,'C','2027-01-01','N',NULL,9.99,'Titular','18',NULL,-1,999,0),
 (19,NULL,'financeiro_cliente',101,'C','2027-01-01','N',NULL,9.99,'Titular','19',10,NULL,NULL,NULL);
UPDATE GEORGE_VENDAS_PGTO SET historico_encaminhavel=true WHERE codigo IN (1,16);
`;

test('disponibilidade replica venda/cliente/vendedor do legado, preserva novas origens válidas e exclui órfãos', async t => {
  const db = await createDatabase();
  t.after(() => db.close());
  await db.exec(schema);
  const service = loadService(db);
  const { dados, total, valorTotal } = await service.listarChequesDisponiveis(db);
  assert.deepEqual(dados.map(c => c.codigo).sort((a,b) => a-b), [1,11,13,16]);
  assert.equal(total, 4);
  assert.equal(valorTotal, 3.87);
  for (const codigo of [1,16]) {
    const historico = dados.find(c => c.codigo === codigo);
    assert.equal(historico.disponivelEncaminhamento, true);
    assert.equal(historico.versaoOperacao, null);
    assert.match(historico.versaoEncaminhamento, /^[a-f0-9-]{36}$/);
  }
  assert.notEqual(dados.find(c => c.codigo === 1).versaoEncaminhamento, dados.find(c => c.codigo === 16).versaoEncaminhamento);
  const repetido = await service.listarChequesDisponiveis(db);
  assert.deepEqual(repetido.dados.map(c => c.versaoEncaminhamento), dados.map(c => c.versaoEncaminhamento));
  assert.equal(dados.find(c => c.codigo === 11).disponivelEncaminhamento, true);
  assert.equal(dados.find(c => c.codigo === 13).disponivelEncaminhamento, true);
  const consultaGeral = await service.listarCheques({}, db);
  assert.equal(consultaGeral.length, 18);
  assert.ok(consultaGeral.some(c => c.codigo === 2), 'histórico não desaparece da consulta geral');
  const noPedido = consultaGeral.find(c => c.codigo === 14);
  assert.ok(noPedido, 'pedido cancelado não integra estoque, mas permanece consultável');
});

test('estoque não informa total parcial nem duplica código em resultado ambíguo', async () => {
  const service = loadService();
  const row = { codigo: 1, valor: '10.01', condicao: 'C', pago: 'N' };
  await assert.rejects(() => service.listarChequesDisponiveis({query: async () => [row, row]}), /duplicado/i);
  await assert.rejects(() => service.listarChequesDisponiveis({query: async () => [{...row, valor:'invalido'}]}), /inválido/i);
  await assert.rejects(() => service.listarChequesDisponiveis({query: async () => { throw Error('consulta falhou'); }}), /consulta falhou/);
  assert.deepEqual(await service.listarChequesDisponiveis({query: async () => []}), {dados:[],total:0,valorTotal:0});
});
