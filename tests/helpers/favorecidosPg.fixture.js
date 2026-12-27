'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const contract = require('../../src/services/admin/migracao-firebird/contrato.json');
const { createExecutor, CONTRACT_HASH } = require('../../src/services/legado/postgres-leitura/query');

const SCHEMA = 'fbw_0123456789abcdef';
const TABLES = ['SAIDAS', 'SAIDASITENS', 'GEORGE_CARRADA', 'GEORGE_CARRADA_PEDIDOS',
  'GEORGE_VENDAS', 'GEORGE_VENDAS_PGTO', 'GEORGE_VENDAS_PGTO_OBS',
  'GEORGE_CHEQUES_ENCAMINHA', 'GEORGE_CHEQUES_ESCOLHA', 'ITENS', 'PRODUTOSPRECO', 'TABELASPRECO'];
const quote = value => '"' + value.replace(/"/g, '""') + '"';
const envelope = value => value == null ? null : {
  tipo: 'texto_bytes', charset: 'NONE', tamanho_bytes: Buffer.byteLength(value, 'latin1'),
  base64: Buffer.from(value, 'latin1').toString('base64')
};

async function createFixture({ tables: extraTables = [] } = {}) {
  const fixtureTables = [...new Set([...TABLES, ...extraTables])];
  // Real PostgreSQL engine, entirely in memory. Never opens the production pool.
  const pg = new PGlite();
  const { rows: [{ today }] } = await pg.query("SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'America/Fortaleza', 'YYYY-MM-DD') AS today");
  const dateBR = today.split('-').reverse().join('/');
  const noon = `${today}T15:00:00Z`;
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [noon])); }
    static now() { return Date.parse(noon); }
  }
  await pg.exec(`CREATE SCHEMA erp_legado; CREATE SCHEMA migracao_web_firebird_v1; CREATE SCHEMA ${SCHEMA};
    CREATE TABLE erp_legado.favorecidos_origem (favorecido integer PRIMARY KEY, lote_id text, dados jsonb NOT NULL);
    CREATE TABLE public.clientes (id integer PRIMARY KEY, favorecido_firebird integer UNIQUE,
      nome text, razao text, codigo text, telefone_principal text, telefone_secundario text, celular text,
      cidade text, uf text, desativado text, isvendedor_origem text, tipofavorecido integer, vendedor_favorecido_firebird integer);
    CREATE TABLE migracao_web_firebird_v1.jobs (contract_hash text, target_schema text, tables jsonb);`);
  // PGlite 0.3.14's LATIN1 conversion shared object traps in WASM. This SQL
  // overload implements the exact ISO-8859-1 byte-to-codepoint mapping locally;
  // the production pg_catalog conversion is separately checked on Render.
  // The executor, SQL parser, joins, filters and parameter binding remain real.
  await pg.exec(`CREATE FUNCTION public.convert_from(bytes bytea, encoding text) RETURNS text
    LANGUAGE SQL IMMUTABLE STRICT AS $fixture$
      SELECT CASE WHEN upper(encoding) = 'LATIN1' THEN
        COALESCE((SELECT string_agg(chr(get_byte(bytes, pos)), '' ORDER BY pos)
          FROM generate_series(0, length(bytes) - 1) AS positions(pos)), '')
        ELSE pg_catalog.convert_from(bytes, encoding::name) END
    $fixture$`);
  for (const name of fixtureTables) {
    const definition = contract.tabelas.find(table => table.nome === name);
    assert.ok(definition, `Missing migration contract for ${name}`);
    const columns = definition.colunas.map(column => `${quote(column.nome)} ${column.tipo_pg}`).join(', ');
    await pg.exec(`CREATE TABLE ${SCHEMA}.${quote(name)} (__fb_linha bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, __fb_chave bytea, ${columns})`);
  }
  async function insert(table, record) {
    const definition = contract.tabelas.find(item => item.nome === table);
    const fields = Object.keys(record);
    const values = fields.map(field => {
      const column = definition.colunas.find(item => item.nome === field);
      assert.ok(column, `Unknown synthetic field ${table}.${field}`);
      return record[field] == null || column.codec !== 'bytes' ? record[field] : Buffer.from(record[field], 'latin1');
    });
    await pg.query(`INSERT INTO ${SCHEMA}.${quote(table)} (${fields.map(quote).join(',')}) VALUES (${values.map((_, i) => '$' + (i + 1)).join(',')})`, values);
  }
  async function favored(id, type, name, extra = {}, native = null) {
    const texts = { NOME: name, RAZAO: name, CODIGO: String(id), FONE1: '0000000000', FONE2: '', CELULAR: null,
      CIDADE: 'São João', UF: 'PB', DESATIVADO: 'N', ISVENDEDOR: 'N', ...extra };
    const numeric = { TIPOFAVORECIDO: String(type), VENDEDOR: '201', COMISSAO: '0' };
    for (const key of Object.keys(numeric)) if (Object.hasOwn(texts, key)) { numeric[key] = String(texts[key]); delete texts[key]; }
    const data = { ...numeric, ...Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, envelope(value)])),
      // A malformed opaque field must never be decoded or returned by a read.
      SENHA: { base64: 'INVALID_OPAQUE_FIXTURE', charset: 'NONE' } };
    await pg.query('INSERT INTO erp_legado.favorecidos_origem VALUES ($1, $2, $3)', [id, 'synthetic', data]);
    if (native) await pg.query(`INSERT INTO public.clientes
      (id,favorecido_firebird,nome,razao,codigo,telefone_principal,cidade,uf,desativado,isvendedor_origem,tipofavorecido,vendedor_favorecido_firebird)
      VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [id, native.nome, native.razao ?? native.nome, String(id), '0000000000', native.cidade, 'PB', texts.DESATIVADO,texts.ISVENDEDOR,Number(numeric.TIPOFAVORECIDO),Number(numeric.VENDEDOR)]);
  }
  await favored(101, 1, 'Nome antigo', {}, { nome: "José %_D'Ávila", cidade: 'São João' });
  await favored(102, 1, 'Cliente sem cidade', {}, { nome: 'Cliente sem cidade', cidade: null });
  await favored(103, 1, 'Cliente inativo', { DESATIVADO: 'S' }, { nome: 'Cliente inativo', cidade: 'São João' });
  await favored(201, 3, 'João Vendedor', { ISVENDEDOR: 'S', COMISSAO: '5.5' });
  await favored(202, 3, 'Vendedor inativo', { ISVENDEDOR: 'S', DESATIVADO: 'S' });
  await favored(301, 2, 'Fábrica Ç Teste');
  await favored(302, 2, 'Fornecedor inativo com cheque', { DESATIVADO: 'S' });
  await favored(303, 2, 'Fornecedor inativo sem cheque', { DESATIVADO: 'S' });
  await favored(-9, -1, 'Sentinela');
  const sale = (id, total, overrides = {}) => ({ EMPRESA: -1, SAIDA: id, PDV: 0, NUMERO: String(id).padStart(4, '0'),
    DATA: today, FAVORECIDO: 101, VENDEDOR: 201, TOTAL: total, TIPOPADRAO: 1, SITUACAO: 'N', VOLUMES: 4,
    CAMPO01: dateBR, OBS: 'Observação sintética', ...overrides });
  await insert('SAIDAS', sale(10, '100.00'));
  await insert('SAIDAS', sale(11, '50.00', { CAMPO01: '' }));
  await insert('SAIDAS', sale(12, '999.00', { SITUACAO: 'C' }));
  await insert('SAIDAS', sale(13, '10.00', { FAVORECIDO: 103 }));
  await insert('SAIDAS', sale(14, '40.00', { FAVORECIDO: 102, CAMPO01: '' }));
  await insert('GEORGE_CARRADA', { CODIGO: 20, DATA: `${today} 12:00:00`, MOTORISTA: 'Rota São José', ANALISADO: 'N' });
  await insert('GEORGE_CARRADA', { CODIGO: 21, DATA: `${today} 15:00:00`, MOTORISTA: 'Outra rota', ANALISADO: 'S' });
  await insert('GEORGE_CARRADA_PEDIDOS', { CODIGO: 30, CODIGO_CARRADA: 20, EMPRESA: -1, SAIDA: 10, PDV: 0, NUMERO: '0010', QTDE_VOLUME: 4, ENTREGA: 'S' });
  await insert('GEORGE_CARRADA_PEDIDOS', { CODIGO: 31, CODIGO_CARRADA: 20, EMPRESA: -1, SAIDA: 11, PDV: 0, NUMERO: '0011', QTDE_VOLUME: 1, ENTREGA: 'N' });
  await insert('ITENS', { ITEM: 14, EMPRESA: -1, CODIGO: '14', DESCRICAO: 'Panela pressão 3 L', GRUPO: 1, DESATIVADO: 'N' });
  await insert('ITENS', { ITEM: 19, EMPRESA: -1, CODIGO: '19', DESCRICAO: 'Panela pressão 4,5 L', GRUPO: 1, DESATIVADO: 'N' });
  const item = (id, saleId, code, quantity, price, overrides = {}) => ({ EMPRESA: -1, SAIDA: saleId, PDV: 0, SAIDAITEM: id,
    ITEM: code, QUANTIDADE: quantity, PRECO: price, SUBTOTALITEM: Number(quantity) * Number(price), SEQUENCIA: id,
    DESCRICAO: 'Panela pressão', SITUACAO: 'N', ...overrides });
  await insert('SAIDASITENS', item(200, 10, 14, '2', '30'));
  await insert('SAIDASITENS', item(201, 10, 19, '1', '40', { DESCRICAO: '' }));
  await insert('SAIDASITENS', item(202, 11, 14, '1', '50'));
  await insert('SAIDASITENS', item(203, 12, 14, '99', '1'));
  await insert('SAIDASITENS', item(204, 10, 14, '999', '1', { SITUACAO: 'C' }));
  await insert('TABELASPRECO', { TABELAPRECO: 1, DESCRICAO: 'Preço sintético' });
  await insert('PRODUTOSPRECO', { PRODUTOPRECO: 1, ITEM: 14, TABELAPRECO: 1, PRECO: '30' });
  await insert('GEORGE_VENDAS', { CODIGO: 500, NUMERO: '0010', DATA: today, FAVORECIDO: 101, VENDEDOR: 201, TOTAL: '100' });
  await insert('GEORGE_VENDAS', { CODIGO: 501, NUMERO: '0010', DATA: today, FAVORECIDO: 102, VENDEDOR: 201, TOTAL: '100' });
  await insert('GEORGE_VENDAS', { CODIGO: 502, NUMERO: '0011', DATA: today, FAVORECIDO: 101, VENDEDOR: 201, TOTAL: '50' });
  const payment = (id, venda, value, overrides = {}) => ({ CODIGO: id, COD_VENDA: venda, EMPRESA: -1, SAIDA: 10, PDV: 0,
    VALOR: value, PAGO: 'S', CONDICAO: 'P', DATA_PGTO: `${today} 12:00:00`, DATA_VENCIMENTO: `${today} 12:00:00`, ...overrides });
  await insert('GEORGE_VENDAS_PGTO', payment(900, 500, 40));
  await insert('GEORGE_VENDAS_PGTO', payment(901, 500, 10, { EMPRESA: null, SAIDA: null, PDV: null, CONDICAO: 'C', PAGO: 'N', TITULAR_CHEQUE: 'Titular João', NUMERO_CHEQUE: 'CH%_001' }));
  await insert('GEORGE_VENDAS_PGTO', payment(902, 501, 80, { EMPRESA: null, SAIDA: null, PDV: null }));
  await insert('GEORGE_VENDAS_PGTO', payment(903, 502, 50, { SAIDA: 11 }));
  await insert('GEORGE_VENDAS_PGTO_OBS', { CODIGO: 1, CODIGO_GEORGE_VENDAS_PGTO_OBS: 901, OBSERVACOES: 'Observação sintética', DATAOBS: `${today} 12:00:00` });
  await insert('GEORGE_CHEQUES_ENCAMINHA', { CODIGO: 60, DATA: today, FAVORECIDO: 302, DESCRICAO: 'Repasse Ç' });
  await insert('GEORGE_CHEQUES_ESCOLHA', { CODIGO: 70, CARRADA_PEDIDOS_PGTO_COD: 901, CHEQUE_ENCAMINHA_COD: 60 });
  const tableStates = [];
  for (const name of fixtureTables) {
    const { rows: [{ total }] } = await pg.query(`SELECT COUNT(*)::integer AS total FROM ${SCHEMA}.${quote(name)}`);
    tableStates.push({ nome: name, total, copied: total, verified: total, status: 'concluido' });
  }
  await pg.query('INSERT INTO migracao_web_firebird_v1.jobs VALUES ($1,$2,$3)', [CONTRACT_HASH, SCHEMA, tableStates]);

  let connectionQueue = Promise.resolve();
  const calls = [], errors = [];
  const pool = {
    async connect() {
      // PGlite has one connection. Serialize whole transactions, like a pool of size one.
      const previous = connectionQueue;
      let release;
      connectionQueue = new Promise(resolve => { release = resolve; });
      await previous;
      return {
        async query(sql, params = []) {
          calls.push({ sql, params });
          try { return await pg.query(sql, params); }
          catch (error) { errors.push({ code: error.code, message: error.message, position: error.position, sql }); throw error; }
        }, release
      };
    }
  };
  const executor = createExecutor({ pool, metadataTTL: 0 });
  function loadService(name, dependencies = {}) {
    const filename = path.join(__dirname, '../../src/services/legado/postgres-leitura', name + '.service.js');
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, Date: FixedDate, Intl, console, setTimeout, clearTimeout, process: { env: process.env },
      require(id) {
        if (Object.hasOwn(dependencies, id)) return dependencies[id];
        assert.equal(id, './query', 'Only explicitly injected dependencies and the PostgreSQL executor are available in this fixture');
        return executor;
      }
    }, { filename });
    return module.exports;
  }
  return { pg, executor, loadService, insert, calls, errors, today, dateBR, SCHEMA, tableStates, close: () => pg.close() };
}

module.exports = { createFixture };
